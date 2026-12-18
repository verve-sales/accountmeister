import { and, eq, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { getConfig } from "@/lib/config";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/identity/actor";
import { lineLeadsOf } from "@/modules/identity/line";
import { getMocoClient, isInternalMocoCompany, mocoEnabled, type MocoFullClient } from "@/modules/moco/client";
import { notify } from "@/modules/notifications/service";
import { todayIso } from "@/modules/work/calendar";
import { acceptDeadline, acceptPitch, CREDIT_EURO, CREDIT_HOURLY_RATE, CREDIT_HOURS, deciderIds, maxShare, mayDecide, membersOf, relationTo, shares, sharesOf, SPONSOR_MAX_CREDITS, type PitchRow, type Share } from "./pitches";

/**
 * e184: Credit-Projekte in Moco – anlegen nach der Freigabe, sperren bei 100 %, nach der Abnahme und zum Jahresende.
 * Geschrieben wird nur mit MOCO_WRITE=on und nur an Projekten, die der Accountmeister selbst angelegt hat.
 * Ins Projektteam kommen allein die einreichende Person und (e192) die weiteren Teilnehmer mit freigegebenen Credits –
 * jede Person mit eigenem Budget (= ihre Credits × 100 €) und eigener Sperre.
 */

export const CREDIT_PREFIX = "[Credit]";
export const creditProjectName = (title: string) => `${CREDIT_PREFIX} ${title.trim()}`;
export const mocoWriteOn = () => mocoEnabled() && getConfig().MOCO_WRITE === "on";

type Client = Pick<MocoFullClient, "companies" | "createProject" | "createProjectTask" | "createProjectContract" | "removeProjectContract" | "updateProjectContract" | "project">;

/**
 * Projekt in Moco anlegen: „[Credit] Name“, Kunde = eigene Firma, Stundensatz 12,50 € an der Person, Budget an der
 * Person und am Projekt = freigegebene Credits × 100 €, Ende 31.12. Jeder Schritt wird festgehalten – nach einem
 * Abbruch setzt ein zweiter Klick dort fort, ohne ein zweites Projekt anzulegen.
 */
export async function createInMoco(actor: Actor, pitchId: string, opts: { client?: Client; today?: string } = {}): Promise<PitchRow> {
  const pitch = await db.query.creditPitches.findFirst({ where: and(eq(schema.creditPitches.id, pitchId), eq(schema.creditPitches.workspaceId, actor.workspaceId)) });
  if (!pitch || !pitch.submittedAt || pitch.status === "ENTWURF") throw new NotFoundError("Pitch");
  const allMembers = await membersOf([pitch.id]);
  const relation = await relationTo(actor, pitch, allMembers.map((m) => m.userId));
  if (relation === "NONE") throw new NotFoundError("Pitch");
  const credits = pitch.approvedCredits ?? 0;
  if (relation === "OWN" || relation === "MEMBER" || relation === "LEAD" || !mayDecide(relation, maxShare(pitch, allMembers))) throw new ForbiddenError(`In Moco anlegen dürfen der Credit-Pate (bis ${SPONSOR_MAX_CREDITS} Credits je Teilnehmer) und die Geschäftsführung – nicht für den eigenen Pitch.`);
  // weitere Teilnehmer mit freigegebenen Credits – jede Person bekommt ihre eigene Zuordnung mit eigenem Budget
  const members = allMembers.filter((m) => (m.approvedCredits ?? 0) > 0);
  if (pitch.status !== "FREIGEGEBEN") throw new ConflictError(pitch.status === "ANGELEGT" ? "Das Projekt ist schon in Moco angelegt." : "Nur ein freigegebener Pitch wird in Moco angelegt.");
  if (!opts.client && !mocoWriteOn()) throw new ValidationError("Das Schreiben nach Moco ist nicht eingeschaltet – das Projekt kann erst danach angelegt werden.");
  const client = opts.client ?? getMocoClient();
  const today = opts.today ?? todayIso();
  const [owner, leader] = await Promise.all([
    db.query.users.findFirst({ where: eq(schema.users.id, pitch.userId), columns: { displayName: true, mocoUserId: true } }),
    db.query.users.findFirst({ where: eq(schema.users.id, actor.userId), columns: { mocoUserId: true } }),
  ]);
  if (!owner?.mocoUserId) throw new ValidationError(`${owner?.displayName ?? "Die Person"} ist nicht mit einem Moco-Nutzer verknüpft – ohne das kann sie nicht buchen.`);
  const memberUsers = members.length ? await db.query.users.findMany({ where: inArray(schema.users.id, members.map((m) => m.userId)), columns: { id: true, displayName: true, mocoUserId: true } }) : [];
  // vor dem ersten Schritt prüfen – sonst stünde ein halb besetztes Projekt in Moco
  const unlinked = members.map((m) => memberUsers.find((u) => u.id === m.userId)).filter((u) => !u?.mocoUserId).map((u) => u?.displayName ?? "eine Person");
  if (unlinked.length) throw new ValidationError(`Nicht mit einem Moco-Nutzer verknüpft: ${unlinked.join(", ")} – ohne das können sie nicht buchen. Das Projekt wird erst angelegt, wenn alle Teilnehmer verknüpft sind.`);
  // zwei Zugänge mit demselben Moco-Nutzer bekämen eine gemeinsame Zuordnung – die Stunden ließen sich nicht trennen
  const mocoIds = [owner.mocoUserId, ...memberUsers.map((u) => u.mocoUserId!)];
  if (new Set(mocoIds).size !== mocoIds.length) throw new ValidationError("Zwei Teilnehmer sind mit demselben Moco-Nutzer verknüpft – bitte die Verknüpfung prüfen, bevor das Projekt angelegt wird.");
  if (!leader?.mocoUserId) throw new ValidationError("Du bist nicht mit einem Moco-Nutzer verknüpft – Moco verlangt eine Projektleitung.");

  const budget = Math.round(credits * CREDIT_EURO);
  // am Projekt steht die Summe aller Teilnehmer
  const projectBudget = budget + members.reduce((s, m) => s + Math.round((m.approvedCredits ?? 0) * CREDIT_EURO), 0);
  const save = (patch: Partial<typeof schema.creditPitches.$inferInsert>) => db.update(schema.creditPitches).set({ ...patch, updatedAt: new Date() }).where(eq(schema.creditPitches.id, pitch.id));
  // Nur eine Anlage zur selben Zeit: wer zuerst kommt, hält das Kennzeichen (zwei Minuten, falls ein Lauf abbricht)
  const [claim] = await db.update(schema.creditPitches).set({ mocoStartedAt: new Date() }).where(and(eq(schema.creditPitches.id, pitch.id), eq(schema.creditPitches.status, "FREIGEGEBEN"), or(isNull(schema.creditPitches.mocoStartedAt), lt(schema.creditPitches.mocoStartedAt, new Date(Date.now() - 120_000))))).returning({ id: schema.creditPitches.id });
  if (!claim) throw new ConflictError("Das Projekt wird gerade angelegt – bitte in zwei Minuten die Seite neu laden.");
  try {
    return await createSteps();
  } catch (e) {
    await db.update(schema.creditPitches).set({ mocoStartedAt: null }).where(eq(schema.creditPitches.id, pitch.id));
    throw e;
  }

  async function createSteps(): Promise<PitchRow> {
  let projectId = pitch!.mocoProjectId;
  let created: { id: number; user_id: number }[] | null = null;
  if (!projectId) {
    const internal = (await client.companies()).filter((c) => isInternalMocoCompany(c.name));
    const customer = internal.find((c) => /gmbh/i.test(c.name)) ?? internal[0];
    if (!customer) throw new ValidationError("Die eigene Firma wurde in Moco nicht gefunden – das Projekt wird nicht angelegt.");
    const start = today.slice(0, 4) === String(pitch!.year) ? today : `${pitch!.year}-01-01`;
    const p = await client.createProject({ name: creditProjectName(pitch!.title), currency: "EUR", start_date: start, finish_date: `${pitch!.year}-12-31`, fixed_price: false, retainer: false, leader_id: leader!.mocoUserId!, customer_id: customer.id, billing_variant: "user", budget: projectBudget, info: "Internes Credit-Projekt, angelegt aus dem Accountmeister nach Freigabe des Pitches.", tags: ["Accountmeister", "Credit"] });
    projectId = p.id;
    await save({ mocoProjectId: projectId });
    created = p.contracts;
  }
  // Moco trägt die Projektleitung von sich aus ins Team ein – im Team stehen nur die Teilnehmer.
  // Läuft bei jedem Anlauf, damit es nach einem Abbruch nachgeholt wird.
  if (leader!.mocoUserId !== owner!.mocoUserId && !pitch!.mocoContractId) {
    try {
      const contracts = created?.length ? created : (await client.project(projectId))?.contracts ?? [];
      for (const c of contracts.filter((c) => c.user_id === leader!.mocoUserId)) await client.removeProjectContract(projectId, c.id);
    } catch (e) {
      console.error("Credit-Projekt: Projektleitung aus dem Team nehmen", (e as Error).message);
    }
  }
  if (!pitch!.mocoTaskId) {
    const t = await client.createProjectTask(projectId, { name: "Credit-Projekt", billable: true });
    await save({ mocoTaskId: t.id });
  }
  // Zweiter Anlauf nach einem Abbruch: Zuordnungen, die in Moco schon stehen, aber hier noch nicht festgehalten sind,
  // werden übernommen statt doppelt angelegt.
  let existing: { id: number; user_id: number }[] = [];
  if (pitch!.mocoProjectId && (!pitch!.mocoContractId || members.some((m) => !m.mocoContractId))) {
    try { existing = (await client.project(projectId))?.contracts ?? []; } catch (e) { console.error("Credit-Projekt: vorhandene Zuordnungen lesen", (e as Error).message); }
  }
  let contractId = pitch!.mocoContractId;
  if (!contractId) {
    const c = existing.find((x) => x.user_id === owner!.mocoUserId) ?? (await client.createProjectContract(projectId, { user_id: owner!.mocoUserId!, billable: true, active: true, hourly_rate: CREDIT_HOURLY_RATE, budget }));
    contractId = c.id;
    await save({ mocoContractId: contractId });
  }
  // e192: je weiterem Teilnehmer eine eigene Zuordnung – jeder Schritt wird festgehalten, ein zweiter Anlauf legt nichts doppelt an
  for (const m of members.filter((x) => !x.mocoContractId)) {
    const mocoUserId = memberUsers.find((u) => u.id === m.userId)!.mocoUserId!;
    const c = existing.find((x) => x.user_id === mocoUserId) ?? (await client.createProjectContract(projectId, { user_id: mocoUserId, billable: true, active: true, hourly_rate: CREDIT_HOURLY_RATE, budget: Math.round((m.approvedCredits ?? 0) * CREDIT_EURO) }));
    await db.update(schema.creditPitchMembers).set({ mocoContractId: c.id }).where(eq(schema.creditPitchMembers.id, m.id));
  }
  const [row] = await db.update(schema.creditPitches).set({ status: "ANGELEGT", mocoStartedAt: null, updatedAt: new Date() }).where(and(eq(schema.creditPitches.id, pitch!.id), eq(schema.creditPitches.status, "FREIGEGEBEN"))).returning();
  if (!row) throw new ConflictError("Der Pitch wurde inzwischen geändert – bitte die Seite neu laden.");
  await recordAudit(db, actor, "credits.moco_created", "CREDIT_PITCH", row.id, { projekt: projectId, budget: projectBudget, teilnehmer: members.length + 1 });
  await notify(db, { workspaceId: actor.workspaceId, userIds: [row.userId, ...members.map((m) => m.userId)], kind: "ANGENOMMEN", title: `Credit-Projekt in Moco angelegt – du kannst buchen: ${row.title}`, link: "/credits", actorUserId: actor.userId, dedupeKey: `pitch:${row.id}:angelegt` });
  return row;
  }
}

/**
 * Zuordnung einer Person in Moco auf inaktiv setzen – danach kann sie nicht mehr auf das Projekt buchen. Gesperrt wird
 * je Anteil: die einreichende Person am Pitch, weitere Teilnehmer an ihrer Zeile.
 */
export async function lockPitch(share: PitchRow | Share, reason: "AUSGESCHOEPFT" | "ABGENOMMEN" | "JAHRESENDE", client?: Client): Promise<boolean> {
  if (share.lockedAt || !share.mocoProjectId || !share.mocoContractId) return false;
  if (!client && !mocoWriteOn()) return false;
  try {
    await (client ?? getMocoClient()).updateProjectContract(share.mocoProjectId, share.mocoContractId, { active: false });
  } catch (e) {
    console.error("Credit-Projekt sperren", (e as Error).message);
    return false;
  }
  const memberId = "memberId" in share ? share.memberId : null;
  if (memberId) await db.update(schema.creditPitchMembers).set({ lockedAt: new Date(), lockReason: reason }).where(eq(schema.creditPitchMembers.id, memberId));
  else await db.update(schema.creditPitches).set({ lockedAt: new Date(), lockReason: reason, updatedAt: new Date() }).where(eq(schema.creditPitches.id, share.id));
  return true;
}

const fmt = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 1 });

/**
 * Tageslauf nach dem Stundenabgleich: je laufendem Credit-Projekt den Verbrauch prüfen.
 * Ab 80 % ein Hinweis an die Person; bei 100 % Sperre in Moco und Hinweis an Person, Teamleitung und Entscheider;
 * zur Halbzeit und am Zieltag eine Erinnerung, sich um einen Austausch zu kümmern; Anfang Dezember eine Erinnerung
 * für offene Projekte; nach Ablauf der Abnahmefrist Sperre. Jeder Hinweis genau einmal.
 */
export async function runCreditGuard(workspaceId: string, opts: { client?: Client; today?: string } = {}): Promise<{ gewarnt: number; gesperrt: number; erinnert: number }> {
  const today = opts.today ?? todayIso();
  const out = { gewarnt: 0, gesperrt: 0, erinnert: 0 };
  const withProject = await db.query.creditPitches.findMany({ where: and(eq(schema.creditPitches.workspaceId, workspaceId), inArray(schema.creditPitches.status, ["ANGELEGT", "FERTIG", "ABGENOMMEN"]), isNotNull(schema.creditPitches.mocoProjectId)) });
  const members = await membersOf(withProject.map((p) => p.id));
  // je Person ihr Anteil (e192); wer ohne Credits freigegeben wurde, hat keine Zuordnung und kommt nicht vor
  const sharesFor = (p: PitchRow) => sharesOf(p, members).filter((x) => x.memberId === null || (x.approvedCredits ?? 0) > 0);
  // eine bei der Abnahme gescheiterte Sperre wird hier nachgeholt
  for (const p of withProject.filter((x) => x.status === "ABGENOMMEN")) for (const x of sharesFor(p)) if (await lockPitch(x, "ABGENOMMEN", opts.client)) out.gesperrt++;
  const open = withProject.filter((x) => x.status !== "ABGENOMMEN");
  if (!open.length) return out;
  const hours = await db.query.userCreditHours.findMany({ where: and(eq(schema.userCreditHours.workspaceId, workspaceId), inArray(schema.userCreditHours.mocoProjectId, open.map((p) => p.mocoProjectId!))) });
  const set = (id: string, patch: Partial<typeof schema.creditPitches.$inferInsert>) => db.update(schema.creditPitches).set(patch).where(eq(schema.creditPitches.id, id));
  // Namen für Hinweise bei mehreren Teilnehmern – sonst wüssten Teamleitung und Entscheider nicht, wer gemeint ist
  const nameIds = [...new Set(open.flatMap((p) => sharesFor(p)).map((x) => x.userId))];
  const names = new Map((nameIds.length ? await db.query.users.findMany({ where: inArray(schema.users.id, nameIds), columns: { id: true, displayName: true } }) : []).map((u) => [u.id, u.displayName]));
  /** Hinweis-Kennzeichen am Anteil: einreichende Person am Pitch, weitere Teilnehmer an ihrer Zeile */
  const mark = (x: Share, patch: { warnedAt?: Date; fullAt?: Date }) => x.memberId ? db.update(schema.creditPitchMembers).set(patch).where(eq(schema.creditPitchMembers.id, x.memberId)) : set(x.id, patch);
  for (const p of open) {
    const parts = sharesFor(p);
    // beteiligt sind alle Eingetragenen – auch wer mit 0 freigegeben wurde, entscheidet nicht mit
    const involved = [p.userId, ...members.filter((m) => m.pitchId === p.id).map((m) => m.userId)];
    const leads = await lineLeadsOf(workspaceId, p.userId);
    // Nach dem Jahr wird gesperrt, sobald die Abnahmefrist (31.1.) vorbei ist – bis dahin lassen sich Dezember-Stunden nachbuchen.
    // Stunden mit Datum im neuen Jahr zählen ohnehin nicht (außerhalb des Projektjahres).
    if (today > acceptDeadline(p.year)) {
      for (const x of parts) if (await lockPitch(x, "JAHRESENDE", opts.client)) out.gesperrt++;
      continue;
    }
    // Verbrauch je Person gegen ihren eigenen Deckel
    for (const x of parts) {
      const cap = (x.approvedCredits ?? 0) * CREDIT_HOURS;
      const booked = hours.filter((h) => h.mocoProjectId === p.mocoProjectId && h.userId === x.userId).reduce((s, h) => s + h.hours, 0);
      const who = x.memberId ? x.userId : "";
      if (cap > 0 && booked >= cap) {
        if (!x.fullAt) {
          await mark(x, { fullAt: new Date() });
          const xLeads = x.memberId ? await lineLeadsOf(workspaceId, x.userId) : leads;
          await notify(db, { workspaceId, userIds: [x.userId, ...xLeads, ...(await deciderIds(workspaceId, maxShare(p, members), involved))], kind: "UEBERFAELLIG", title: `Credit-Projekt ausgeschöpft: ${p.title}${parts.length > 1 ? ` (${names.get(x.userId) ?? "eine Person"})` : ""} – ${fmt(booked / CREDIT_HOURS)} von ${fmt(x.approvedCredits ?? 0)} Tagen gebucht, weitere Stunden zählen nicht`, link: "/credits", dedupeKey: `pitch:${p.id}:voll${who ? `:${who}` : ""}` });
        }
        if (await lockPitch(x, "AUSGESCHOEPFT", opts.client)) out.gesperrt++;
      } else if (cap > 0 && booked >= cap * 0.8 && !x.warnedAt) {
        await mark(x, { warnedAt: new Date() });
        await notify(db, { workspaceId, userIds: [x.userId], kind: "UEBERFAELLIG", title: `Credit-Projekt fast ausgeschöpft: ${p.title} – noch ${fmt((cap - booked) / CREDIT_HOURS)} Tage frei`, link: "/credits", dedupeKey: `pitch:${p.id}:80${who ? `:${who}` : ""}` });
        out.gewarnt++;
      }
    }
    // Erinnerungen statt Kalendereinträgen: zur Halbzeit und am Zieltag soll man sich um einen Austausch kümmern
    if (p.status === "ANGELEGT" && p.checkinOn && today >= p.checkinOn && today < p.plannedDone && !p.checkinAt) {
      await set(p.id, { checkinAt: new Date() });
      await notify(db, { workspaceId, userIds: [p.userId, ...leads], kind: "UEBERFAELLIG", title: `Credit-Projekt zur Halbzeit: ${p.title} – bitte kurz zum Stand austauschen`, link: "/credits", dedupeKey: `pitch:${p.id}:halbzeit` });
      out.erinnert++;
    }
    if (p.status === "ANGELEGT" && today >= p.plannedDone && !p.dueAt) {
      await set(p.id, { dueAt: new Date() });
      await notify(db, { workspaceId, userIds: [p.userId, ...leads, ...(await deciderIds(workspaceId, maxShare(p, members), involved))], kind: "UEBERFAELLIG", title: `Credit-Projekt sollte fertig sein: ${p.title} – bitte fertig melden und einen Austausch zur Abnahme abstimmen`, link: "/credits", dedupeKey: `pitch:${p.id}:zieltag` });
      out.erinnert++;
    }
    if (today >= `${p.year}-12-01` && today <= `${p.year}-12-31` && !p.yearEndAt && p.status === "ANGELEGT") {
      await set(p.id, { yearEndAt: new Date() });
      await notify(db, { workspaceId, userIds: [p.userId, ...leads], kind: "UEBERFAELLIG", title: `Credit-Projekt endet am 31.12.: ${p.title} – bitte fertig melden; Credits zählen erst nach der Abnahme`, link: "/credits", dedupeKey: `pitch:${p.id}:jahresende` });
      out.erinnert++;
    }
  }
  return out;
}

/** Abnehmen und in Moco sperren – nach der Abnahme bucht niemand mehr auf das Projekt (alle Teilnehmer). */
export async function acceptAndLock(actor: Actor, pitchId: string, a: { credits: number; memberCredits?: Record<string, number>; note?: string }, opts: { client?: Client; today?: string } = {}): Promise<{ pitch: PitchRow; locked: boolean }> {
  const pitch = await acceptPitch(actor, pitchId, a, opts.today);
  let locked = true;
  for (const x of (await shares([pitch])).filter((s) => s.mocoContractId)) locked = (!!x.lockedAt || (await lockPitch(x, "ABGENOMMEN", opts.client))) && locked;
  return { pitch, locked };
}

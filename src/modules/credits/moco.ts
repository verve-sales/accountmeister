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
import { acceptDeadline, acceptPitch, CREDIT_EURO, CREDIT_HOURLY_RATE, CREDIT_HOURS, deciderIds, mayDecide, relationTo, SPONSOR_MAX_CREDITS, type PitchRow } from "./pitches";

/**
 * e184: Credit-Projekte in Moco – anlegen nach der Freigabe, sperren bei 100 %, nach der Abnahme und zum Jahresende.
 * Geschrieben wird nur mit MOCO_WRITE=on und nur an Projekten, die der Accountmeister selbst angelegt hat.
 * Ins Projektteam kommt allein die antragstellende Person.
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
  const relation = await relationTo(actor, pitch);
  if (relation === "NONE") throw new NotFoundError("Pitch");
  const credits = pitch.approvedCredits ?? 0;
  if (relation === "OWN" || relation === "LEAD" || !mayDecide(relation, Math.max(credits, pitch.effortDays))) throw new ForbiddenError(`In Moco anlegen dürfen der Credit-Pate (bis ${SPONSOR_MAX_CREDITS} Credits) und die Geschäftsführung – nicht für den eigenen Pitch.`);
  if (pitch.status !== "FREIGEGEBEN") throw new ConflictError(pitch.status === "ANGELEGT" ? "Das Projekt ist schon in Moco angelegt." : "Nur ein freigegebener Pitch wird in Moco angelegt.");
  if (!opts.client && !mocoWriteOn()) throw new ValidationError("Das Schreiben nach Moco ist nicht eingeschaltet – das Projekt kann erst danach angelegt werden.");
  const client = opts.client ?? getMocoClient();
  const today = opts.today ?? todayIso();
  const [owner, leader] = await Promise.all([
    db.query.users.findFirst({ where: eq(schema.users.id, pitch.userId), columns: { displayName: true, mocoUserId: true } }),
    db.query.users.findFirst({ where: eq(schema.users.id, actor.userId), columns: { mocoUserId: true } }),
  ]);
  if (!owner?.mocoUserId) throw new ValidationError(`${owner?.displayName ?? "Die Person"} ist nicht mit einem Moco-Nutzer verknüpft – ohne das kann sie nicht buchen.`);
  if (!leader?.mocoUserId) throw new ValidationError("Du bist nicht mit einem Moco-Nutzer verknüpft – Moco verlangt eine Projektleitung.");

  const budget = Math.round(credits * CREDIT_EURO);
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
    const p = await client.createProject({ name: creditProjectName(pitch!.title), currency: "EUR", start_date: start, finish_date: `${pitch!.year}-12-31`, fixed_price: false, retainer: false, leader_id: leader!.mocoUserId!, customer_id: customer.id, billing_variant: "user", budget, info: "Internes Credit-Projekt, angelegt aus dem Accountmeister nach Freigabe des Pitches.", tags: ["Accountmeister", "Credit"] });
    projectId = p.id;
    await save({ mocoProjectId: projectId });
    created = p.contracts;
  }
  // Moco trägt die Projektleitung von sich aus ins Team ein – im Team steht nur die antragstellende Person.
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
  let contractId = pitch!.mocoContractId;
  if (!contractId) {
    const c = await client.createProjectContract(projectId, { user_id: owner!.mocoUserId!, billable: true, active: true, hourly_rate: CREDIT_HOURLY_RATE, budget });
    contractId = c.id;
    await save({ mocoContractId: contractId });
  }
  const [row] = await db.update(schema.creditPitches).set({ status: "ANGELEGT", mocoStartedAt: null, updatedAt: new Date() }).where(and(eq(schema.creditPitches.id, pitch!.id), eq(schema.creditPitches.status, "FREIGEGEBEN"))).returning();
  if (!row) throw new ConflictError("Der Pitch wurde inzwischen geändert – bitte die Seite neu laden.");
  await recordAudit(db, actor, "credits.moco_created", "CREDIT_PITCH", row.id, { projekt: projectId, budget });
  await notify(db, { workspaceId: actor.workspaceId, userIds: [row.userId], kind: "ANGENOMMEN", title: `Credit-Projekt in Moco angelegt – du kannst buchen: ${row.title}`, link: "/credits", actorUserId: actor.userId, dedupeKey: `pitch:${row.id}:angelegt` });
  return row;
  }
}

/** Zuordnung der Person in Moco auf inaktiv setzen – danach lässt sich nicht mehr auf das Projekt buchen. */
export async function lockPitch(pitch: PitchRow, reason: "AUSGESCHOEPFT" | "ABGENOMMEN" | "JAHRESENDE", client?: Client): Promise<boolean> {
  if (pitch.lockedAt || !pitch.mocoProjectId || !pitch.mocoContractId) return false;
  if (!client && !mocoWriteOn()) return false;
  try {
    await (client ?? getMocoClient()).updateProjectContract(pitch.mocoProjectId, pitch.mocoContractId, { active: false });
  } catch (e) {
    console.error("Credit-Projekt sperren", (e as Error).message);
    return false;
  }
  await db.update(schema.creditPitches).set({ lockedAt: new Date(), lockReason: reason, updatedAt: new Date() }).where(eq(schema.creditPitches.id, pitch.id));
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
  // eine bei der Abnahme gescheiterte Sperre wird hier nachgeholt
  for (const p of withProject.filter((x) => x.status === "ABGENOMMEN" && !x.lockedAt)) if (await lockPitch(p, "ABGENOMMEN", opts.client)) out.gesperrt++;
  const open = withProject.filter((x) => x.status !== "ABGENOMMEN");
  if (!open.length) return out;
  const hours = await db.query.userCreditHours.findMany({ where: and(eq(schema.userCreditHours.workspaceId, workspaceId), inArray(schema.userCreditHours.mocoProjectId, open.map((p) => p.mocoProjectId!))) });
  const set = (id: string, patch: Partial<typeof schema.creditPitches.$inferInsert>) => db.update(schema.creditPitches).set(patch).where(eq(schema.creditPitches.id, id));
  for (const p of open) {
    const cap = (p.approvedCredits ?? 0) * CREDIT_HOURS;
    const booked = hours.filter((h) => h.mocoProjectId === p.mocoProjectId && h.userId === p.userId).reduce((s, h) => s + h.hours, 0);
    const leads = await lineLeadsOf(workspaceId, p.userId);
    // Nach dem Jahr wird gesperrt, sobald die Abnahmefrist (31.1.) vorbei ist – bis dahin lassen sich Dezember-Stunden nachbuchen.
    // Stunden mit Datum im neuen Jahr zählen ohnehin nicht (außerhalb des Projektjahres).
    if (today > acceptDeadline(p.year)) {
      if (await lockPitch(p, "JAHRESENDE", opts.client)) out.gesperrt++;
      continue;
    }
    if (cap > 0 && booked >= cap) {
      if (!p.fullAt) {
        await set(p.id, { fullAt: new Date() });
        await notify(db, { workspaceId, userIds: [p.userId, ...leads, ...(await deciderIds(workspaceId, p.approvedCredits ?? 0, p.userId))], kind: "UEBERFAELLIG", title: `Credit-Projekt ausgeschöpft: ${p.title} – ${fmt(booked / CREDIT_HOURS)} von ${fmt(p.approvedCredits ?? 0)} Tagen gebucht, weitere Stunden zählen nicht`, link: "/credits", dedupeKey: `pitch:${p.id}:voll` });
      }
      if (await lockPitch(p, "AUSGESCHOEPFT", opts.client)) out.gesperrt++;
    } else if (cap > 0 && booked >= cap * 0.8 && !p.warnedAt) {
      await set(p.id, { warnedAt: new Date() });
      await notify(db, { workspaceId, userIds: [p.userId], kind: "UEBERFAELLIG", title: `Credit-Projekt fast ausgeschöpft: ${p.title} – noch ${fmt((cap - booked) / CREDIT_HOURS)} Tage frei`, link: "/credits", dedupeKey: `pitch:${p.id}:80` });
      out.gewarnt++;
    }
    // Erinnerungen statt Kalendereinträgen: zur Halbzeit und am Zieltag soll man sich um einen Austausch kümmern
    if (p.status === "ANGELEGT" && p.checkinOn && today >= p.checkinOn && today < p.plannedDone && !p.checkinAt) {
      await set(p.id, { checkinAt: new Date() });
      await notify(db, { workspaceId, userIds: [p.userId, ...leads], kind: "UEBERFAELLIG", title: `Credit-Projekt zur Halbzeit: ${p.title} – bitte kurz zum Stand austauschen`, link: "/credits", dedupeKey: `pitch:${p.id}:halbzeit` });
      out.erinnert++;
    }
    if (p.status === "ANGELEGT" && today >= p.plannedDone && !p.dueAt) {
      await set(p.id, { dueAt: new Date() });
      await notify(db, { workspaceId, userIds: [p.userId, ...leads, ...(await deciderIds(workspaceId, Math.max(p.approvedCredits ?? 0, p.effortDays), p.userId))], kind: "UEBERFAELLIG", title: `Credit-Projekt sollte fertig sein: ${p.title} – bitte fertig melden und einen Austausch zur Abnahme abstimmen`, link: "/credits", dedupeKey: `pitch:${p.id}:zieltag` });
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

/** Abnehmen und in Moco sperren – nach der Abnahme bucht niemand mehr auf das Projekt. */
export async function acceptAndLock(actor: Actor, pitchId: string, a: { credits: number; note?: string }, opts: { client?: Client; today?: string } = {}): Promise<{ pitch: PitchRow; locked: boolean }> {
  const pitch = await acceptPitch(actor, pitchId, a, opts.today);
  return { pitch, locked: !!pitch.lockedAt || (await lockPitch(pitch, "ABGENOMMEN", opts.client)) };
}

import { and, desc, eq, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { z } from "zod";
import { db, schema, type Db, type Tx } from "@/db/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { lineLeadUserIds, lineLeadsOf, lineMemberIds } from "@/modules/identity/line";
import { notify } from "@/modules/notifications/service";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";

/**
 * e184: Pitches für interne Credit-Projekte.
 *
 * Wer was darf, steht nur hier:
 * - Jede interne Person legt eigene Pitches an und sieht nur die eigenen.
 * - Die Teamleitung (Leitung eines Linienteams) sieht die Pitches ihrer Teammitglieder – lesend.
 * - Der Credit-Pate (Rolle unter Einrichtung › Verwaltung › Zugänge und Rollen, vergibt die Geschäftsführung an eine Teamleitung) sieht alle eingereichten Pitches,
 *   gibt bis 5 Credits frei, legt in Moco an und nimmt ab.
 * - Die Geschäftsführung sieht alles und gibt unbegrenzt frei.
 * - Niemand entscheidet über den eigenen Pitch.
 *
 * e192: Ein Pitch kann weitere Teilnehmer haben, jede Person mit eigenen Credits. Die einreichende Person ist immer
 * dabei und bleibt Ansprechpartner (ändern, zurückziehen, fertig melden). Teilnehmer sehen den Pitch lesend, sobald er
 * eingereicht ist, und entscheiden nie darüber. Die Grenze des Paten (5 Credits) gilt je Teilnehmer. Freigegeben und
 * abgenommen wird einmal für das Projekt, mit Credits je Person. Wer wie viel hat, liest alles über `shares()`.
 */

export const SPONSOR_MAX_CREDITS = 5;
/** 1 Credit = 1 Tag = 8 Stunden zu 12,50 € = 100 € Budget */
export const CREDIT_HOURLY_RATE = 12.5;
export const CREDIT_EURO = 100;
export const CREDIT_HOURS = 8;
/** Ab diesem Jahr zählen interne Projekte nur noch mit Pitch und Abnahme. */
export const PITCH_REQUIRED_FROM = 2027;

export type PitchStatus = "ENTWURF" | "EINGEREICHT" | "ZURUECK" | "ABGELEHNT" | "ZURUECKGEZOGEN" | "FREIGEGEBEN" | "ANGELEGT" | "FERTIG" | "ABGENOMMEN";
export const pitchStatusLabel: Record<PitchStatus, string> = {
  ENTWURF: "Entwurf",
  EINGEREICHT: "Eingereicht",
  ZURUECK: "Zur Überarbeitung zurück",
  ABGELEHNT: "Abgelehnt",
  ZURUECKGEZOGEN: "Zurückgezogen",
  FREIGEGEBEN: "Freigegeben – noch nicht in Moco",
  ANGELEGT: "Läuft – in Moco angelegt",
  FERTIG: "Fertig gemeldet – wartet auf Abnahme",
  ABGENOMMEN: "Abgenommen",
};
/** Zustände, in denen die Person ihren Pitch noch ändern darf („bis zur Entscheidung“). */
const EDITABLE: PitchStatus[] = ["ENTWURF", "EINGEREICHT", "ZURUECK"];
/** Zustände mit freigegebenen Credits */
export const APPROVED: PitchStatus[] = ["FREIGEGEBEN", "ANGELEGT", "FERTIG", "ABGENOMMEN"];

export type PitchRow = typeof schema.creditPitches.$inferSelect;
export type MemberRow = typeof schema.creditPitchMembers.$inferSelect;
/** OWN = eingereicht; MEMBER = weiterer Teilnehmer (sieht, entscheidet nicht). */
export type Relation = "OWN" | "MEMBER" | "CEO" | "SPONSOR" | "LEAD" | "NONE";
export const MAX_MEMBERS = 20;

export async function membersOf(pitchIds: string[]): Promise<MemberRow[]> {
  if (!pitchIds.length) return [];
  return db.query.creditPitchMembers.findMany({ where: inArray(schema.creditPitchMembers.pitchId, pitchIds), orderBy: schema.creditPitchMembers.createdAt });
}

/**
 * Der Anteil einer Person an einem Pitch: der Pitch mit ihren Credits, ihrer Moco-Zuordnung und ihrer Sperre.
 * `memberId` = null für die einreichende Person. So rechnen Credit-Übersicht, Tageslauf und Sperre für alle gleich.
 */
export type Share = PitchRow & { memberId: string | null };
export function sharesOf(pitch: PitchRow, members: MemberRow[]): Share[] {
  return [{ ...pitch, memberId: null }, ...members.filter((m) => m.pitchId === pitch.id).map((m) => ({ ...pitch, userId: m.userId, effortDays: m.credits, approvedCredits: m.approvedCredits, /* abgenommen ohne Angabe zählt nichts – nie „unbegrenzt“ */ acceptedCredits: pitch.status === "ABGENOMMEN" ? m.acceptedCredits ?? 0 : m.acceptedCredits, mocoContractId: m.mocoContractId, lockedAt: m.lockedAt, lockReason: m.lockReason, warnedAt: m.warnedAt, fullAt: m.fullAt, memberId: m.id }))];
}
export async function shares(pitches: PitchRow[]): Promise<Share[]> {
  const members = await membersOf(pitches.map((p) => p.id));
  return pitches.flatMap((p) => sharesOf(p, members));
}
/** Größter Anteil einer Person (beantragt oder freigegeben) – daran hängt, ob der Pate entscheiden darf. */
export const maxShare = (pitch: PitchRow, members: MemberRow[]) => Math.max(pitch.effortDays, pitch.approvedCredits ?? 0, ...members.filter((m) => m.pitchId === pitch.id).map((m) => Math.max(m.credits, m.approvedCredits ?? 0)));
/** Summe über alle Teilnehmer – beantragt bzw. (nach der Freigabe) freigegeben. */
export const totalCredits = (pitch: PitchRow, members: MemberRow[], what: "requested" | "approved" = "requested") => sharesOf(pitch, members).reduce((s, x) => s + (what === "approved" ? x.approvedCredits ?? 0 : x.effortDays), 0);

const isCeo = (a: Actor) => hasRole(a, "CEO");

/** Wer die Rolle arbeitsraumweit und heute gültig hat. */
async function roleHolderIds(workspaceId: string, role: "CEO" | "CREDIT_PATE"): Promise<string[]> {
  const today = todayIso();
  const rows = await db.query.roleAssignments.findMany({ where: and(eq(schema.roleAssignments.workspaceId, workspaceId), eq(schema.roleAssignments.role, role), isNull(schema.roleAssignments.accountId)), columns: { userId: true, validFrom: true, validTo: true } });
  const ids = [...new Set(rows.filter((r) => (!r.validFrom || r.validFrom <= today) && (!r.validTo || r.validTo >= today)).map((r) => r.userId))];
  if (!ids.length) return [];
  return (await db.query.users.findMany({ where: and(inArray(schema.users.id, ids), eq(schema.users.workspaceId, workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true } })).map((u) => u.id);
}

/**
 * Credit-Pate: die Rolle „Credit-Pate“ (Einrichtung › Verwaltung › Zugänge und Rollen, vergibt die Geschäftsführung). Sie wirkt nur, solange
 * die Person ein Linienteam leitet.
 */
export async function isSponsor(actor: Actor): Promise<boolean> {
  return actor.roles.has("CREDIT_PATE") && (await lineLeadUserIds(actor.workspaceId, [actor.userId])).has(actor.userId);
}

export async function sponsorIds(workspaceId: string): Promise<string[]> {
  const ids = await roleHolderIds(workspaceId, "CREDIT_PATE");
  const leads = await lineLeadUserIds(workspaceId, ids);
  return ids.filter((id) => leads.has(id));
}

/** Namen der Paten – für den Hinweis auf den Credits-Seiten der Geschäftsführung. */
export async function sponsorNames(actor: Actor): Promise<string[]> {
  if (!isCeo(actor)) throw new ForbiddenError("Den Credit-Paten legt die Geschäftsführung fest.");
  const ids = await sponsorIds(actor.workspaceId);
  if (!ids.length) return [];
  return (await db.query.users.findMany({ where: inArray(schema.users.id, ids), columns: { displayName: true } })).map((u) => u.displayName).sort((a, b) => a.localeCompare(b, "de"));
}

const ceoIds = (workspaceId: string) => roleHolderIds(workspaceId, "CEO");

/**
 * Wer entscheidet: die Paten; gibt es keinen, die Geschäftsführung. Über 5 Credits (je Teilnehmer) immer die
 * Geschäftsführung. `involved` = einreichende Person und Teilnehmer – sie entscheiden nie mit.
 */
export async function deciderIds(workspaceId: string, credits: number, involved: string | string[]): Promise<string[]> {
  const out = new Set(Array.isArray(involved) ? involved : [involved]);
  const sponsors = credits <= SPONSOR_MAX_CREDITS ? (await sponsorIds(workspaceId)).filter((id) => !out.has(id)) : [];
  return sponsors.length ? sponsors : (await ceoIds(workspaceId)).filter((id) => !out.has(id));
}

/** `memberIds`: die weiteren Teilnehmer des Pitches – fehlt die Angabe, werden sie geladen. */
export async function relationTo(actor: Actor, pitch: Pick<PitchRow, "id" | "userId" | "workspaceId">, memberIds?: string[]): Promise<Relation> {
  if (pitch.workspaceId !== actor.workspaceId) return "NONE";
  if (pitch.userId === actor.userId) return "OWN";
  const ids = memberIds ?? (await membersOf([pitch.id])).map((m) => m.userId);
  if (ids.includes(actor.userId)) return "MEMBER";
  if (isCeo(actor)) return "CEO";
  if (await isSponsor(actor)) return "SPONSOR";
  const line = await lineMemberIds(actor);
  return line.has(pitch.userId) || ids.some((id) => line.has(id)) ? "LEAD" : "NONE";
}

/** Darf diese Beziehung über so viele Credits (größter Anteil einer Person) entscheiden (freigeben, anlegen, abnehmen)? */
export function mayDecide(relation: Relation, credits: number): boolean {
  if (relation === "CEO") return true;
  return relation === "SPONSOR" && credits <= SPONSOR_MAX_CREDITS;
}

/** Sieht der Akteur die Seite „Pitches prüfen“? Teamleitung (lesend), Pate, Geschäftsführung. */
export async function canReview(actor: Actor): Promise<boolean> {
  return isCeo(actor) || (await lineLeadUserIds(actor.workspaceId, [actor.userId])).has(actor.userId);
}

/** Eigene Pitches anlegen: jede angemeldete Person – Freelancer haben keinen Zugang zum Accountmeister. */
export async function canPitch(actor: Actor): Promise<boolean> {
  const u = await db.query.users.findFirst({ where: and(eq(schema.users.id, actor.userId), eq(schema.users.workspaceId, actor.workspaceId)), columns: { status: true } });
  return u?.status === "ACTIVE";
}

const text = (max: number, what: string) => z.string().trim().min(1, `${what} fehlt.`).max(max, `${what} ist zu lang (höchstens ${max} Zeichen).`);
export const pitchInput = z.object({
  title: text(120, "Der Name des Projekts").transform((s) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()).pipe(z.string().min(1, "Der Name des Projekts fehlt.")),
  description: text(4000, "Die Beschreibung"),
  benefit: text(4000, "„Wo entsteht der Mehrwert“"),
  effortDays: z.number({ message: "Der Aufwand in Tagen fehlt." }).min(0.5, "Der Aufwand muss mindestens einen halben Tag betragen.").max(250, "Der Aufwand ist zu hoch (höchstens 250 Tage)."),
  doneCriteria: text(4000, "„Wie würdest du messen, dass das Projekt fertig ist“"),
  plannedDone: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "„Geplant fertig bis“ fehlt."),
  /** e192: weitere Teilnehmer mit ihren Credits (die einreichende Person steht in effortDays) */
  members: z.array(z.object({ userId: z.string().min(1), credits: z.number({ message: "Bei einem Teilnehmer fehlen die Credits." }).min(0.5, "Jeder Teilnehmer braucht mindestens einen halben Credit.").max(250, "Die Credits eines Teilnehmers sind zu hoch (höchstens 250).") })).max(MAX_MEMBERS, `Höchstens ${MAX_MEMBERS} weitere Teilnehmer.`).optional(),
});
export type PitchInput = z.input<typeof pitchInput>;

const half = (n: number) => Math.round(n * 2) / 2;
const fmtCredits = (n: number) => `${n.toLocaleString("de-DE", { maximumFractionDigits: 1 })} ${n === 1 ? "Credit" : "Credits"}`;

function parse(raw: PitchInput, today: string) {
  const p = pitchInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues.map((i) => i.message).join(" "));
  const i = p.data;
  const parsed = new Date(`${i.plannedDone}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== i.plannedDone) throw new ValidationError("„Geplant fertig bis“ ist kein gültiges Datum.");
  if (i.plannedDone < today) throw new ValidationError("„Geplant fertig bis“ liegt in der Vergangenheit.");
  const year = Number(i.plannedDone.slice(0, 4));
  const thisYear = Number(today.slice(0, 4));
  // Projekte laufen immer nur bis Jahresende; im laufenden Jahr darf schon für das nächste gepitcht werden
  if (year > thisYear + 1) throw new ValidationError("Projekte laufen längstens bis zum 31.12. – für spätere Jahre bitte im jeweiligen Jahr pitchen.");
  if (half(i.effortDays) !== i.effortDays) throw new ValidationError("Der Aufwand geht in halben Tagen (z. B. 2 oder 2,5).");
  const { members = [], ...rest } = i;
  if (members.some((m) => half(m.credits) !== m.credits)) throw new ValidationError("Credits der Teilnehmer gehen in halben Schritten (z. B. 2 oder 2,5).");
  if (new Set(members.map((m) => m.userId)).size !== members.length) throw new ValidationError("Eine Person steht doppelt in der Teilnehmerliste.");
  return { pitch: { ...rest, year }, members };
}

/** Teilnehmer prüfen: aktive Personen dieses Arbeitsraums, nicht die einreichende Person selbst. */
async function checkMembers(actor: Actor, members: { userId: string; credits: number }[]) {
  if (!members.length) return;
  if (members.some((m) => m.userId === actor.userId)) throw new ValidationError("Du selbst bist immer dabei – deine Credits stehen im Feld „Dein Aufwand“.");
  const ok = await db.query.users.findMany({ where: and(inArray(schema.users.id, members.map((m) => m.userId)), eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true } });
  if (ok.length !== members.length) throw new ValidationError("Ein Teilnehmer wurde nicht gefunden oder ist nicht mehr aktiv.");
}

/** Wen man als Teilnehmer eintragen kann: alle aktiven Personen des Arbeitsraums außer einem selbst (nur Name). */
export async function pitchCandidates(actor: Actor): Promise<{ id: string; displayName: string }[]> {
  if (!(await canPitch(actor))) return [];
  return (await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE"), ne(schema.users.id, actor.userId)), columns: { id: true, displayName: true } })).sort((a, b) => a.displayName.localeCompare(b.displayName, "de"));
}

async function loadOwn(actor: Actor, id: string): Promise<PitchRow> {
  const p = await db.query.creditPitches.findFirst({ where: and(eq(schema.creditPitches.id, id), eq(schema.creditPitches.workspaceId, actor.workspaceId), eq(schema.creditPitches.userId, actor.userId)) });
  if (!p) throw new NotFoundError("Pitch");
  return p;
}

/** Pitch laden, den der Akteur als Pate oder Geschäftsführung bearbeiten darf – fremde und Entwürfe gibt es für ihn nicht. */
async function loadForDecision(actor: Actor, id: string): Promise<{ pitch: PitchRow; relation: Relation; members: MemberRow[] }> {
  const pitch = await db.query.creditPitches.findFirst({ where: and(eq(schema.creditPitches.id, id), eq(schema.creditPitches.workspaceId, actor.workspaceId)) });
  // was nie eingereicht wurde, gibt es für andere nicht – auch nicht nach dem Zurückziehen
  if (!pitch || !pitch.submittedAt || pitch.status === "ENTWURF") throw new NotFoundError("Pitch");
  const members = await membersOf([pitch.id]);
  const relation = await relationTo(actor, pitch, members.map((m) => m.userId));
  if (relation === "NONE") throw new NotFoundError("Pitch");
  if (relation === "OWN") throw new ForbiddenError("Über den eigenen Pitch entscheidet jemand anderes.");
  if (relation === "MEMBER") throw new ForbiddenError("Du bist Teilnehmer dieses Pitches – darüber entscheidet jemand anderes.");
  if (relation === "LEAD") throw new ForbiddenError("Freigeben, in Moco anlegen und abnehmen dürfen der Credit-Pate und die Geschäftsführung.");
  return { pitch, relation, members };
}

/** Schreibt nur, wenn der Pitch noch im erwarteten Zustand ist – zwei gleichzeitige Entscheidungen überschreiben sich nicht. */
async function move(pitch: PitchRow, from: PitchStatus[], patch: Partial<typeof schema.creditPitches.$inferInsert>, tx: Db | Tx = db): Promise<PitchRow> {
  const [row] = await tx.update(schema.creditPitches).set({ ...patch, updatedAt: new Date() }).where(and(eq(schema.creditPitches.id, pitch.id), inArray(schema.creditPitches.status, from))).returning();
  if (!row) throw new ConflictError("Der Pitch wurde inzwischen geändert – bitte die Seite neu laden.");
  return row;
}

// --- Die Person ---------------------------------------------------------------------------------------------------

export async function myPitches(actor: Actor): Promise<PitchRow[]> {
  return db.query.creditPitches.findMany({ where: and(eq(schema.creditPitches.workspaceId, actor.workspaceId), eq(schema.creditPitches.userId, actor.userId)), orderBy: desc(schema.creditPitches.createdAt) });
}

/** Pitches, an denen der Akteur als weiterer Teilnehmer beteiligt ist – lesend, sobald sie eingereicht sind (nie Entwürfe). */
export async function sharedPitches(actor: Actor): Promise<{ pitch: PitchRow; ownerName: string; mine: MemberRow }[]> {
  const mine = await db.query.creditPitchMembers.findMany({ where: and(eq(schema.creditPitchMembers.workspaceId, actor.workspaceId), eq(schema.creditPitchMembers.userId, actor.userId)) });
  if (!mine.length) return [];
  const pitches = (await db.query.creditPitches.findMany({ where: and(inArray(schema.creditPitches.id, mine.map((m) => m.pitchId)), eq(schema.creditPitches.workspaceId, actor.workspaceId), isNotNull(schema.creditPitches.submittedAt), ne(schema.creditPitches.status, "ENTWURF")), orderBy: desc(schema.creditPitches.submittedAt) }))
    // nach der Freigabe mit 0 Credits ist man nicht mehr dabei
    .filter((p) => !(APPROVED.includes(p.status as PitchStatus) && !(mine.find((m) => m.pitchId === p.id)!.approvedCredits ?? 0)));
  const names = new Map((pitches.length ? await db.query.users.findMany({ where: inArray(schema.users.id, [...new Set(pitches.map((p) => p.userId))]), columns: { id: true, displayName: true } }) : []).map((u) => [u.id, u.displayName]));
  return pitches.map((pitch) => ({ pitch, ownerName: names.get(pitch.userId) ?? "?", mine: mine.find((m) => m.pitchId === pitch.id)! }));
}

/** Namen der weiteren Teilnehmer der eigenen Pitches – für „Meine Pitches“ und das Formular. */
export async function myPitchMembers(actor: Actor, pitchIds: string[]): Promise<(MemberRow & { name: string })[]> {
  const own = pitchIds.length ? await db.query.creditPitches.findMany({ where: and(inArray(schema.creditPitches.id, pitchIds), eq(schema.creditPitches.workspaceId, actor.workspaceId), eq(schema.creditPitches.userId, actor.userId)), columns: { id: true } }) : [];
  const ms = await membersOf(own.map((p) => p.id));
  const names = new Map((ms.length ? await db.query.users.findMany({ where: inArray(schema.users.id, [...new Set(ms.map((m) => m.userId))]), columns: { id: true, displayName: true } }) : []).map((u) => [u.id, u.displayName]));
  return ms.map((m) => ({ ...m, name: names.get(m.userId) ?? "?" }));
}

/** Entwurf anlegen oder den eigenen Pitch ändern – bis zur Entscheidung. */
export async function savePitch(actor: Actor, id: string | null, raw: PitchInput, today = todayIso()): Promise<PitchRow> {
  if (!(await canPitch(actor))) throw new ForbiddenError("Credit-Projekte pitchen interne Mitarbeitende.");
  const { pitch: i, members } = parse(raw, today);
  await checkMembers(actor, members);
  const setMembers = async (tx: Tx, pitchId: string) => {
    await tx.delete(schema.creditPitchMembers).where(eq(schema.creditPitchMembers.pitchId, pitchId));
    if (members.length) await tx.insert(schema.creditPitchMembers).values(members.map((m) => ({ workspaceId: actor.workspaceId, pitchId, userId: m.userId, credits: m.credits })));
  };
  if (!id) {
    const row = await db.transaction(async (tx) => {
      const [r] = await tx.insert(schema.creditPitches).values({ workspaceId: actor.workspaceId, userId: actor.userId, ...i }).returning();
      await setMembers(tx, r!.id);
      return r;
    });
    await recordAudit(db, actor, "credits.pitch_saved", "CREDIT_PITCH", row!.id, { neu: true, teilnehmer: members.length + 1 });
    return row!;
  }
  const p = await loadOwn(actor, id);
  if (!EDITABLE.includes(p.status as PitchStatus)) throw new ConflictError("Über diesen Pitch ist schon entschieden – er lässt sich nicht mehr ändern.");
  const before = new Set((await membersOf([p.id])).map((m) => m.userId));
  // Pitch und Teilnehmer in einem Schritt: erst der Pitch (prüft den Zustand, sperrt die Zeile und setzt updatedAt – ein
  // Entscheider mit alter Fassung wird abgewiesen), dann die Teilnehmer. `members` fehlt in der Eingabe: die Liste bleibt.
  const replace = (raw as { members?: unknown }).members !== undefined;
  const row = await db.transaction(async (tx) => {
    const r = await move(p, EDITABLE, i, tx);
    if (replace) await setMembers(tx, r.id);
    return r;
  });
  await recordAudit(db, actor, "credits.pitch_saved", "CREDIT_PITCH", row.id, { neu: false, teilnehmer: replace ? members.length + 1 : before.size + 1 });
  // schon eingereicht: wer neu dazukommt, erfährt es sofort (beim Einreichen selbst benachrichtigt submitPitch alle)
  if (replace && row.status === "EINGEREICHT") for (const m of members.filter((x) => !before.has(x.userId))) await notifyMember(actor, row, m);
  return row;
}

/** Teilnehmer stimmen nicht zu – sie werden informiert, sobald sie in einem eingereichten Pitch stehen. Je Einreichung einmal. */
const notifyMember = (actor: Actor, row: PitchRow, m: { userId: string; credits: number }) =>
  notify(db, { workspaceId: actor.workspaceId, userIds: [m.userId], kind: "KOMMENTAR", title: `${actor.displayName} hat dich als Teilnehmer eingetragen: Credit-Pitch „${row.title}“ – ${fmtCredits(m.credits)} für dich beantragt`, link: "/credits#beteiligt", actorUserId: actor.userId, dedupeKey: `pitch:${row.id}:teilnehmer:${m.userId}:${row.submittedAt?.getTime() ?? 0}` });

/** Einreichen: ab jetzt sehen ihn Teamleitung, Pate und Geschäftsführung. */
export async function submitPitch(actor: Actor, id: string, today = todayIso()): Promise<PitchRow> {
  const p = await loadOwn(actor, id);
  if (p.plannedDone < today) throw new ValidationError("„Geplant fertig bis“ liegt in der Vergangenheit – bitte anpassen.");
  const row = await move(p, ["ENTWURF", "ZURUECK"], { status: "EINGEREICHT", submittedAt: new Date() });
  await recordAudit(db, actor, "credits.pitch_submitted", "CREDIT_PITCH", row.id, {});
  const members = await membersOf([row.id]);
  const involved = [actor.userId, ...members.map((m) => m.userId)];
  const leads = (await Promise.all(involved.map((u) => lineLeadsOf(actor.workspaceId, u)))).flat().filter((u) => !involved.includes(u));
  const to = [...new Set([...(await deciderIds(actor.workspaceId, maxShare(row, members), involved)), ...leads])];
  await notify(db, { workspaceId: actor.workspaceId, userIds: to, kind: "ZUR_PRUEFUNG", title: `Credit-Pitch eingereicht: ${row.title} – ${actor.displayName}${members.length ? ` und ${members.length} weitere` : ""}. Bitte einen Termin zur Vorstellung abstimmen`, link: "/credits/pruefen", actorUserId: actor.userId, dedupeKey: `pitch:${row.id}:eingereicht:${row.submittedAt!.getTime()}` });
  // Teilnehmer stimmen nicht zu – sie werden informiert und sehen den Pitch unter „Credits & Pitches“
  for (const m of members) await notifyMember(actor, row, m);
  return row;
}

/** Zurückziehen – solange noch nichts in Moco angelegt ist. */
export async function withdrawPitch(actor: Actor, id: string): Promise<void> {
  const p = await loadOwn(actor, id);
  // sobald die Anlage in Moco begonnen hat, gibt es dort ein Projekt – dann wird nicht mehr zurückgezogen
  if (p.mocoProjectId != null || p.mocoStartedAt) throw new ConflictError("Das Projekt wird schon in Moco angelegt – zurückziehen geht nicht mehr. Bitte an den Credit-Paten wenden.");
  const [row] = await db.update(schema.creditPitches).set({ status: "ZURUECKGEZOGEN", updatedAt: new Date() }).where(and(eq(schema.creditPitches.id, p.id), inArray(schema.creditPitches.status, ["ENTWURF", "EINGEREICHT", "ZURUECK", "FREIGEGEBEN"]), isNull(schema.creditPitches.mocoProjectId), isNull(schema.creditPitches.mocoStartedAt))).returning();
  if (!row) throw new ConflictError("Der Pitch wurde inzwischen geändert – bitte die Seite neu laden.");
  await recordAudit(db, actor, "credits.pitch_withdrawn", "CREDIT_PITCH", p.id, {});
}

/** Fertig melden: kurz das Ergebnis gegen das eigene Fertig-Kriterium. Danach wird abgenommen. */
export async function reportDone(actor: Actor, id: string, note: string): Promise<PitchRow> {
  const p = await loadOwn(actor, id);
  const n = note.trim();
  if (n.length < 10) throw new ValidationError("Bitte beschreibe kurz das Ergebnis (mindestens ein Satz).");
  if (n.length > 4000) throw new ValidationError("Die Beschreibung ist zu lang (höchstens 4000 Zeichen).");
  const row = await move(p, ["ANGELEGT"], { status: "FERTIG", doneNote: n, doneAt: new Date() });
  await recordAudit(db, actor, "credits.pitch_done", "CREDIT_PITCH", row.id, {});
  await notify(db, { workspaceId: actor.workspaceId, userIds: await (async () => { const ms = await membersOf([row.id]); return deciderIds(actor.workspaceId, maxShare(row, ms), [actor.userId, ...ms.map((m) => m.userId)]); })(), kind: "ZUR_PRUEFUNG", title: `Credit-Projekt fertig gemeldet: ${row.title} – ${actor.displayName}`, link: "/credits/pruefen", actorUserId: actor.userId, dedupeKey: `pitch:${row.id}:fertig` });
  return row;
}

// --- Teamleitung, Pate, Geschäftsführung ---------------------------------------------------------------------------

export type ReviewRow = { pitch: PitchRow; name: string; /** e192: weitere Teilnehmer mit ihren Credits und ihrer Jahressumme (eingereicht und als Teilnehmer) */ members: (MemberRow & { name: string; yearApproved: number; yearPitches: number })[]; relation: Relation; /** darf der Akteur über diesen Pitch entscheiden (beantragte bzw. freigegebene Credits) */ mayDecide: boolean; /** Summe der freigegebenen Credits der Person im selben Jahr – damit Stückelung auffällt */ yearApproved: number; yearPitches: number; deciderName: string | null };

/** Die Pitches, die der Akteur auf „Pitches prüfen“ sieht – nie Entwürfe, nie die eigenen. */
export async function reviewList(actor: Actor): Promise<{ rows: ReviewRow[]; role: "CEO" | "SPONSOR" | "LEAD" }> {
  if (!(await canReview(actor))) throw new ForbiddenError("Pitches prüfen Teamleitungen, der Credit-Pate und die Geschäftsführung.");
  const role = isCeo(actor) ? "CEO" : (await isSponsor(actor)) ? "SPONSOR" : "LEAD";
  const every = await db.query.creditPitches.findMany({ where: and(eq(schema.creditPitches.workspaceId, actor.workspaceId), ne(schema.creditPitches.status, "ENTWURF"), isNotNull(schema.creditPitches.submittedAt), ne(schema.creditPitches.userId, actor.userId)), orderBy: desc(schema.creditPitches.submittedAt) });
  const parts = await membersOf(every.map((p) => p.id));
  // wo man selbst Teilnehmer ist, prüft man nicht – der Pitch steht unter „Credits & Pitches“
  const all = every.filter((p) => !parts.some((m) => m.pitchId === p.id && m.userId === actor.userId));
  const members = role === "LEAD" ? await lineMemberIds(actor) : null;
  const visible = members ? all.filter((p) => members.has(p.userId) || parts.some((m) => m.pitchId === p.id && members.has(m.userId))) : all;
  const ids = [...new Set([...visible.map((p) => p.userId), ...visible.map((p) => p.decidedBy).filter((x): x is string => !!x), ...parts.map((m) => m.userId)])];
  const names = new Map((ids.length ? await db.query.users.findMany({ where: and(inArray(schema.users.id, ids), eq(schema.users.workspaceId, actor.workspaceId)), columns: { id: true, displayName: true } }) : []).map((u) => [u.id, u.displayName]));
  // Jahressumme je Person über alle freigegebenen Anteile – eingereicht oder als Teilnehmer –, damit Stückelung auffällt
  const yearOf = (userId: string, year: number) => {
    const mine = every.filter((x) => x.year === year && APPROVED.includes(x.status as PitchStatus)).flatMap((x) => sharesOf(x, parts)).filter((x) => x.userId === userId && (x.approvedCredits ?? 0) > 0);
    return { yearApproved: mine.reduce((s, x) => s + (x.approvedCredits ?? 0), 0), yearPitches: mine.length };
  };
  const rows = visible.map((pitch) => {
    // der Pate entscheidet nur, wenn bei keinem Teilnehmer mehr als 5 Credits beantragt oder freigegeben sind
    const credits = maxShare(pitch, parts);
    return { pitch, name: names.get(pitch.userId) ?? "?", members: parts.filter((m) => m.pitchId === pitch.id).map((m) => ({ ...m, name: names.get(m.userId) ?? "?", ...yearOf(m.userId, pitch.year) })), relation: role as Relation, mayDecide: mayDecide(role, credits), ...yearOf(pitch.userId, pitch.year), deciderName: pitch.decidedBy ? names.get(pitch.decidedBy) ?? null : null };
  });
  return { rows, role };
}

export type Decision = { decision: "APPROVE" | "RETURN" | "REJECT"; credits?: number; /** e192: freigegebene Credits je weiterem Teilnehmer (userId → Credits; 0 = nimmt nicht teil) */ memberCredits?: Record<string, number>; note?: string; /** Fassung, die der Entscheider gesehen hat (updatedAt) – ändert die Person inzwischen, wird nicht blind entschieden */ seen?: string };

/** Freigeben (mit Credits), zur Überarbeitung zurückgeben oder ablehnen. Der Pate bis 5 Credits, die Geschäftsführung unbegrenzt. */
export async function decidePitch(actor: Actor, id: string, d: Decision): Promise<PitchRow> {
  const { pitch, relation, members } = await loadForDecision(actor, id);
  const note = (d.note ?? "").trim().slice(0, 2000);
  // Sind für eine Person mehr als 5 Credits beantragt, entscheidet nur die Geschäftsführung – auch nicht „mit 5 freigeben“
  if (!mayDecide(relation, maxShare(pitch, members))) throw new ForbiddenError(`Beantragt sind mehr als ${SPONSOR_MAX_CREDITS} Credits${members.length ? " für eine Person" : ""} – darüber entscheidet die Geschäftsführung.`);
  if (d.seen && d.seen !== pitch.updatedAt.toISOString()) throw new ConflictError("Der Pitch wurde inzwischen geändert – bitte die neue Fassung lesen und dann entscheiden.");
  let row: PitchRow;
  if (d.decision === "APPROVE") {
    const credits = d.credits;
    if (credits == null || !Number.isFinite(credits) || credits <= 0) throw new ValidationError("Bitte die freigegebenen Credits angeben.");
    if (half(credits) !== credits) throw new ValidationError("Credits gehen in halben Schritten (z. B. 3 oder 3,5).");
    if (credits > 250) throw new ValidationError("So viele Credits lassen sich nicht freigeben (höchstens 250).");
    // je weiterem Teilnehmer eine Angabe; 0 = nimmt nicht teil
    const per = members.map((m) => ({ m, credits: d.memberCredits?.[m.userId] }));
    for (const x of per) {
      if (x.credits == null || !Number.isFinite(x.credits) || x.credits < 0) throw new ValidationError("Bitte für jeden Teilnehmer die freigegebenen Credits angeben (0 = nimmt nicht teil).");
      if (half(x.credits) !== x.credits) throw new ValidationError("Credits gehen in halben Schritten (z. B. 3 oder 3,5).");
      if (x.credits > 250) throw new ValidationError("So viele Credits lassen sich nicht freigeben (höchstens 250).");
    }
    if (!mayDecide(relation, Math.max(credits, ...per.map((x) => x.credits!)))) throw new ForbiddenError(`Der Credit-Pate gibt bis ${SPONSOR_MAX_CREDITS} Credits je ${members.length ? "Teilnehmer" : "Pitch"} frei – darüber entscheidet die Geschäftsführung.`);
    // wer nicht mehr aktiv ist, kann nur mit 0 freigegeben werden
    const gone = per.length ? (await db.query.users.findMany({ where: and(inArray(schema.users.id, per.filter((x) => x.credits! > 0).map((x) => x.m.userId).concat("-")), ne(schema.users.status, "ACTIVE")), columns: { displayName: true } })).map((u) => u.displayName) : [];
    if (gone.length) throw new ValidationError(`Nicht mehr aktiv: ${gone.join(", ")} – bitte mit 0 freigeben.`);
    // Pitch und Teilnehmer in einem Schritt. Hat die Person die Teilnehmerliste inzwischen geändert, wird nichts freigegeben.
    row = await db.transaction(async (tx) => {
      const r = await move(pitch, ["EINGEREICHT"], { status: "FREIGEGEBEN", approvedCredits: credits, decidedBy: actor.userId, decidedAt: new Date(), decisionNote: note || null, checkinOn: checkinDay(todayIso(), pitch.plannedDone) }, tx);
      const now = await tx.query.creditPitchMembers.findMany({ where: eq(schema.creditPitchMembers.pitchId, pitch.id), columns: { id: true, credits: true } });
      if (now.length !== per.length || per.some((x) => now.find((n) => n.id === x.m.id)?.credits !== x.m.credits)) throw new ConflictError("Die Teilnehmerliste wurde inzwischen geändert – bitte die neue Fassung lesen und dann entscheiden.");
      for (const x of per) await tx.update(schema.creditPitchMembers).set({ approvedCredits: x.credits! }).where(eq(schema.creditPitchMembers.id, x.m.id));
      return r;
    });
  } else {
    if (note.length < 5) throw new ValidationError("Bitte kurz begründen.");
    row = await move(pitch, ["EINGEREICHT"], { status: d.decision === "RETURN" ? "ZURUECK" : "ABGELEHNT", decidedBy: actor.userId, decidedAt: new Date(), decisionNote: note });
  }
  await recordAudit(db, actor, "credits.pitch_decided", "CREDIT_PITCH", row.id, { entscheidung: d.decision, credits: row.approvedCredits ?? null });
  await notify(db, {
    // wer mit 0 freigegeben wurde, bekommt unten eine eigene Nachricht
    workspaceId: actor.workspaceId, userIds: [row.userId, ...members.filter((m) => d.decision !== "APPROVE" || (d.memberCredits?.[m.userId] ?? 0) > 0).map((m) => m.userId)], actorUserId: actor.userId, link: "/credits", dedupeKey: `pitch:${row.id}:entschieden:${row.decidedAt!.getTime()}`,
    kind: d.decision === "APPROVE" ? "ANGENOMMEN" : d.decision === "RETURN" ? "ZURUECKGEGEBEN" : "ABGELEHNT",
    title: d.decision === "APPROVE" ? `Credit-Pitch freigegeben: ${row.title}` : d.decision === "RETURN" ? `Credit-Pitch zur Überarbeitung zurück: ${row.title}` : `Credit-Pitch abgelehnt: ${row.title}`,
  });
  if (d.decision === "APPROVE") {
    const out = members.filter((m) => !((d.memberCredits?.[m.userId] ?? 0) > 0)).map((m) => m.userId);
    if (out.length) await notify(db, { workspaceId: actor.workspaceId, userIds: out, actorUserId: actor.userId, link: "/credits", kind: "KOMMENTAR", title: `Credit-Pitch freigegeben ohne dich: ${row.title} – für dich wurden keine Credits freigegeben, du nimmst nicht teil`, dedupeKey: `pitch:${row.id}:ohne:${row.decidedAt!.getTime()}` });
  }
  return row;
}

/**
 * Abnehmen und beenden: erst damit zählen die Credits. `credits` = wie viele der freigegebenen Credits zählen
 * (Teilabnahme, z. B. zum Jahresende). Abgenommen wird bis zum 31.1. des Folgejahres – danach zählt nichts mehr.
 */
export async function acceptPitch(actor: Actor, id: string, a: { credits: number; /** e192: abgenommene Credits je weiterem Teilnehmer (userId → Credits) */ memberCredits?: Record<string, number>; note?: string }, today = todayIso()): Promise<PitchRow> {
  const { pitch, relation, members: allMembers } = await loadForDecision(actor, id);
  const approved = pitch.approvedCredits ?? 0;
  if (!mayDecide(relation, maxShare(pitch, allMembers))) throw new ForbiddenError(`Der Credit-Pate nimmt Projekte bis ${SPONSOR_MAX_CREDITS} Credits${allMembers.length ? " je Teilnehmer" : ""} ab – darüber die Geschäftsführung.`);
  // nur wer mit Credits freigegeben ist, wird abgenommen
  const per = allMembers.filter((m) => (m.approvedCredits ?? 0) > 0).map((m) => ({ m, credits: a.memberCredits?.[m.userId] }));
  for (const x of per) {
    if (x.credits == null || !Number.isFinite(x.credits) || x.credits < 0) throw new ValidationError("Bitte für jeden Teilnehmer angeben, wie viele Credits zählen.");
    if (half(x.credits) !== x.credits) throw new ValidationError("Credits gehen in halben Schritten.");
    if (x.credits > (x.m.approvedCredits ?? 0)) throw new ValidationError("Mehr als die freigegebenen Credits eines Teilnehmers können nicht zählen.");
  }
  if (!Number.isFinite(a.credits) || a.credits < 0) throw new ValidationError("Bitte angeben, wie viele Credits zählen.");
  if (half(a.credits) !== a.credits) throw new ValidationError("Credits gehen in halben Schritten.");
  if (a.credits > approved) throw new ValidationError(`Mehr als die freigegebenen ${approved.toLocaleString("de-DE")} Credits können nicht zählen.`);
  if (today > acceptDeadline(pitch.year)) throw new ValidationError(`Die Abnahme für ${pitch.year} war bis zum ${acceptDeadline(pitch.year).split("-").reverse().join(".")} möglich.`);
  const note = (a.note ?? "").trim().slice(0, 2000);
  if ((a.credits < approved || per.some((x) => x.credits! < (x.m.approvedCredits ?? 0))) && note.length < 5) throw new ValidationError("Bei einer Teilabnahme bitte kurz begründen.");
  // abgenommen wird, was fertig gemeldet ist – oder ein laufendes Projekt zum Jahresende (Teilabnahme des erreichten Stands)
  const row = await db.transaction(async (tx) => {
    const r = await move(pitch, ["FERTIG", "ANGELEGT"], { status: "ABGENOMMEN", acceptedCredits: a.credits, acceptedBy: actor.userId, acceptedAt: new Date(), acceptNote: note || null }, tx);
    for (const x of per) await tx.update(schema.creditPitchMembers).set({ acceptedCredits: x.credits! }).where(eq(schema.creditPitchMembers.id, x.m.id));
    return r;
  });
  await recordAudit(db, actor, "credits.pitch_accepted", "CREDIT_PITCH", row.id, { credits: a.credits, freigegeben: approved, teilnehmer: per.length + 1 });
  await notify(db, { workspaceId: actor.workspaceId, userIds: [row.userId, ...per.map((x) => x.m.userId)], kind: "ERLEDIGT", title: `Credit-Projekt abgenommen: ${row.title}`, link: "/credits", actorUserId: actor.userId, dedupeKey: `pitch:${row.id}:abgenommen` });
  return row;
}

/**
 * Tag der Halbzeit-Erinnerung: die Mitte zwischen Freigabe und „geplant fertig bis“. Liegen weniger als 14 Tage
 * dazwischen, gibt es keine. Erinnert wird im Accountmeister – es wird kein Termin in einen Kalender gestellt.
 */
export function checkinDay(today: string, plannedDone: string): string | null {
  const span = Math.round((Date.parse(`${plannedDone}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  return span >= 14 ? plusDaysIso(today, Math.floor(span / 2)) : null;
}

/** Bis wann ein Projekt des Jahres abgenommen werden kann. */
export const acceptDeadline = (year: number) => `${year + 1}-01-31`;

// --- Für die Credit-Übersicht ---------------------------------------------------------------------------------------

/** Pitches mit Moco-Projekt oder Freigabe – die Credit-Berechnung liest daraus Deckel und Abnahme. Keine Rechteprüfung: nur für kennzahlenseitige Aufrufer, die selbst prüfen. */
export async function pitchesForCredits(workspaceId: string, userIds: string[]): Promise<Share[]> {
  if (!userIds.length) return [];
  // alle Jahre und Zustände: ein Projekt aus einem Pitch zählt nie „wie bisher“ ohne Abnahme – auch nicht in einem anderen Jahr.
  // e192: je Person ihr Anteil – als einreichende Person oder als weiterer Teilnehmer (ohne freigegebene Credits zählt man nicht mit)
  const asMember = await db.query.creditPitchMembers.findMany({ where: and(eq(schema.creditPitchMembers.workspaceId, workspaceId), inArray(schema.creditPitchMembers.userId, userIds)), columns: { pitchId: true } });
  const pitches = await db.query.creditPitches.findMany({ where: and(eq(schema.creditPitches.workspaceId, workspaceId), isNotNull(schema.creditPitches.mocoProjectId), asMember.length ? or(inArray(schema.creditPitches.userId, userIds), inArray(schema.creditPitches.id, asMember.map((m) => m.pitchId))) : inArray(schema.creditPitches.userId, userIds)) });
  return (await shares(pitches)).filter((x) => userIds.includes(x.userId) && (x.memberId === null || (x.approvedCredits ?? 0) > 0));
}

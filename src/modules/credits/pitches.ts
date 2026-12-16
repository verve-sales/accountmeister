import { and, desc, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db/client";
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
 * - Der Credit-Pate (eigenes Recht, vergibt die Geschäftsführung an eine Teamleitung) sieht alle eingereichten Pitches,
 *   gibt bis 5 Credits frei, legt in Moco an und nimmt ab.
 * - Die Geschäftsführung sieht alles und gibt unbegrenzt frei.
 * - Niemand entscheidet über den eigenen Pitch.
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
export type Relation = "OWN" | "CEO" | "SPONSOR" | "LEAD" | "NONE";

const isCeo = (a: Actor) => hasRole(a, "CEO");

/** Credit-Pate: das Recht steht an der Person und wirkt nur, solange sie ein Linienteam leitet. */
export async function isSponsor(actor: Actor): Promise<boolean> {
  const u = await db.query.users.findFirst({ where: and(eq(schema.users.id, actor.userId), eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")), columns: { creditSponsor: true } });
  return !!u?.creditSponsor && (await lineLeadUserIds(actor.workspaceId, [actor.userId])).has(actor.userId);
}

export async function sponsorIds(workspaceId: string): Promise<string[]> {
  const rows = await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, workspaceId), eq(schema.users.status, "ACTIVE"), eq(schema.users.creditSponsor, true)), columns: { id: true } });
  const leads = await lineLeadUserIds(workspaceId, rows.map((r) => r.id));
  return rows.map((r) => r.id).filter((id) => leads.has(id));
}

async function ceoIds(workspaceId: string): Promise<string[]> {
  const rows = await db.query.roleAssignments.findMany({ where: and(eq(schema.roleAssignments.workspaceId, workspaceId), eq(schema.roleAssignments.role, "CEO")), columns: { userId: true, accountId: true } });
  const ids = [...new Set(rows.filter((r) => !r.accountId).map((r) => r.userId))];
  if (!ids.length) return [];
  return (await db.query.users.findMany({ where: and(inArray(schema.users.id, ids), eq(schema.users.status, "ACTIVE")), columns: { id: true } })).map((u) => u.id);
}

/** Wer entscheidet: die Paten; gibt es keinen, die Geschäftsführung. Über 5 Credits immer die Geschäftsführung. */
export async function deciderIds(workspaceId: string, credits: number, ownerId: string): Promise<string[]> {
  const sponsors = credits <= SPONSOR_MAX_CREDITS ? (await sponsorIds(workspaceId)).filter((id) => id !== ownerId) : [];
  return sponsors.length ? sponsors : (await ceoIds(workspaceId)).filter((id) => id !== ownerId);
}

export async function relationTo(actor: Actor, pitch: Pick<PitchRow, "userId" | "workspaceId">): Promise<Relation> {
  if (pitch.workspaceId !== actor.workspaceId) return "NONE";
  if (pitch.userId === actor.userId) return "OWN";
  if (isCeo(actor)) return "CEO";
  if (await isSponsor(actor)) return "SPONSOR";
  return (await lineMemberIds(actor)).has(pitch.userId) ? "LEAD" : "NONE";
}

/** Darf diese Beziehung über so viele Credits entscheiden (freigeben, anlegen, abnehmen)? */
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
});
export type PitchInput = z.input<typeof pitchInput>;

const half = (n: number) => Math.round(n * 2) / 2;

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
  return { ...i, year };
}

async function loadOwn(actor: Actor, id: string): Promise<PitchRow> {
  const p = await db.query.creditPitches.findFirst({ where: and(eq(schema.creditPitches.id, id), eq(schema.creditPitches.workspaceId, actor.workspaceId), eq(schema.creditPitches.userId, actor.userId)) });
  if (!p) throw new NotFoundError("Pitch");
  return p;
}

/** Pitch laden, den der Akteur als Pate oder Geschäftsführung bearbeiten darf – fremde und Entwürfe gibt es für ihn nicht. */
async function loadForDecision(actor: Actor, id: string): Promise<{ pitch: PitchRow; relation: Relation }> {
  const pitch = await db.query.creditPitches.findFirst({ where: and(eq(schema.creditPitches.id, id), eq(schema.creditPitches.workspaceId, actor.workspaceId)) });
  // was nie eingereicht wurde, gibt es für andere nicht – auch nicht nach dem Zurückziehen
  if (!pitch || !pitch.submittedAt || pitch.status === "ENTWURF") throw new NotFoundError("Pitch");
  const relation = await relationTo(actor, pitch);
  if (relation === "NONE") throw new NotFoundError("Pitch");
  if (relation === "OWN") throw new ForbiddenError("Über den eigenen Pitch entscheidet jemand anderes.");
  if (relation === "LEAD") throw new ForbiddenError("Freigeben, in Moco anlegen und abnehmen dürfen der Credit-Pate und die Geschäftsführung.");
  return { pitch, relation };
}

/** Schreibt nur, wenn der Pitch noch im erwarteten Zustand ist – zwei gleichzeitige Entscheidungen überschreiben sich nicht. */
async function move(pitch: PitchRow, from: PitchStatus[], patch: Partial<typeof schema.creditPitches.$inferInsert>): Promise<PitchRow> {
  const [row] = await db.update(schema.creditPitches).set({ ...patch, updatedAt: new Date() }).where(and(eq(schema.creditPitches.id, pitch.id), inArray(schema.creditPitches.status, from))).returning();
  if (!row) throw new ConflictError("Der Pitch wurde inzwischen geändert – bitte die Seite neu laden.");
  return row;
}

// --- Die Person ---------------------------------------------------------------------------------------------------

export async function myPitches(actor: Actor): Promise<PitchRow[]> {
  return db.query.creditPitches.findMany({ where: and(eq(schema.creditPitches.workspaceId, actor.workspaceId), eq(schema.creditPitches.userId, actor.userId)), orderBy: desc(schema.creditPitches.createdAt) });
}

/** Entwurf anlegen oder den eigenen Pitch ändern – bis zur Entscheidung. */
export async function savePitch(actor: Actor, id: string | null, raw: PitchInput, today = todayIso()): Promise<PitchRow> {
  if (!(await canPitch(actor))) throw new ForbiddenError("Credit-Projekte pitchen interne Mitarbeitende.");
  const i = parse(raw, today);
  if (!id) {
    const [row] = await db.insert(schema.creditPitches).values({ workspaceId: actor.workspaceId, userId: actor.userId, ...i }).returning();
    await recordAudit(db, actor, "credits.pitch_saved", "CREDIT_PITCH", row!.id, { neu: true });
    return row!;
  }
  const p = await loadOwn(actor, id);
  if (!EDITABLE.includes(p.status as PitchStatus)) throw new ConflictError("Über diesen Pitch ist schon entschieden – er lässt sich nicht mehr ändern.");
  const row = await move(p, EDITABLE, i);
  await recordAudit(db, actor, "credits.pitch_saved", "CREDIT_PITCH", row.id, { neu: false });
  return row;
}

/** Einreichen: ab jetzt sehen ihn Teamleitung, Pate und Geschäftsführung. */
export async function submitPitch(actor: Actor, id: string, today = todayIso()): Promise<PitchRow> {
  const p = await loadOwn(actor, id);
  if (p.plannedDone < today) throw new ValidationError("„Geplant fertig bis“ liegt in der Vergangenheit – bitte anpassen.");
  const row = await move(p, ["ENTWURF", "ZURUECK"], { status: "EINGEREICHT", submittedAt: new Date() });
  await recordAudit(db, actor, "credits.pitch_submitted", "CREDIT_PITCH", row.id, {});
  const to = [...new Set([...(await deciderIds(actor.workspaceId, row.effortDays, actor.userId)), ...(await lineLeadsOf(actor.workspaceId, actor.userId))])];
  await notify(db, { workspaceId: actor.workspaceId, userIds: to, kind: "ZUR_PRUEFUNG", title: `Credit-Pitch eingereicht: ${row.title} – ${actor.displayName}. Bitte einen Termin zur Vorstellung abstimmen`, link: "/credits/pruefen", actorUserId: actor.userId, dedupeKey: `pitch:${row.id}:eingereicht:${row.submittedAt!.getTime()}` });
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
  await notify(db, { workspaceId: actor.workspaceId, userIds: await deciderIds(actor.workspaceId, row.approvedCredits ?? row.effortDays, actor.userId), kind: "ZUR_PRUEFUNG", title: `Credit-Projekt fertig gemeldet: ${row.title} – ${actor.displayName}`, link: "/credits/pruefen", actorUserId: actor.userId, dedupeKey: `pitch:${row.id}:fertig` });
  return row;
}

// --- Teamleitung, Pate, Geschäftsführung ---------------------------------------------------------------------------

export type ReviewRow = { pitch: PitchRow; name: string; relation: Relation; /** darf der Akteur über diesen Pitch entscheiden (beantragte bzw. freigegebene Credits) */ mayDecide: boolean; /** Summe der freigegebenen Credits der Person im selben Jahr – damit Stückelung auffällt */ yearApproved: number; yearPitches: number; deciderName: string | null };

/** Die Pitches, die der Akteur auf „Pitches prüfen“ sieht – nie Entwürfe, nie die eigenen. */
export async function reviewList(actor: Actor): Promise<{ rows: ReviewRow[]; role: "CEO" | "SPONSOR" | "LEAD" }> {
  if (!(await canReview(actor))) throw new ForbiddenError("Pitches prüfen Teamleitungen, der Credit-Pate und die Geschäftsführung.");
  const role = isCeo(actor) ? "CEO" : (await isSponsor(actor)) ? "SPONSOR" : "LEAD";
  const all = await db.query.creditPitches.findMany({ where: and(eq(schema.creditPitches.workspaceId, actor.workspaceId), ne(schema.creditPitches.status, "ENTWURF"), isNotNull(schema.creditPitches.submittedAt), ne(schema.creditPitches.userId, actor.userId)), orderBy: desc(schema.creditPitches.submittedAt) });
  const members = role === "LEAD" ? await lineMemberIds(actor) : null;
  const visible = members ? all.filter((p) => members.has(p.userId)) : all;
  const ids = [...new Set([...visible.map((p) => p.userId), ...visible.map((p) => p.decidedBy).filter((x): x is string => !!x)])];
  const names = new Map((ids.length ? await db.query.users.findMany({ where: and(inArray(schema.users.id, ids), eq(schema.users.workspaceId, actor.workspaceId)), columns: { id: true, displayName: true } }) : []).map((u) => [u.id, u.displayName]));
  const rows = visible.map((pitch) => {
    const same = all.filter((x) => x.userId === pitch.userId && x.year === pitch.year && APPROVED.includes(x.status as PitchStatus));
    // der Pate entscheidet nur, wenn weder beantragt noch freigegeben mehr als 5 Credits sind
    const credits = Math.max(pitch.effortDays, pitch.approvedCredits ?? 0);
    return { pitch, name: names.get(pitch.userId) ?? "?", relation: role as Relation, mayDecide: mayDecide(role, credits), yearApproved: same.reduce((s, x) => s + (x.approvedCredits ?? 0), 0), yearPitches: same.length, deciderName: pitch.decidedBy ? names.get(pitch.decidedBy) ?? null : null };
  });
  return { rows, role };
}

export type Decision = { decision: "APPROVE" | "RETURN" | "REJECT"; credits?: number; note?: string; /** Fassung, die der Entscheider gesehen hat (updatedAt) – ändert die Person inzwischen, wird nicht blind entschieden */ seen?: string };

/** Freigeben (mit Credits), zur Überarbeitung zurückgeben oder ablehnen. Der Pate bis 5 Credits, die Geschäftsführung unbegrenzt. */
export async function decidePitch(actor: Actor, id: string, d: Decision): Promise<PitchRow> {
  const { pitch, relation } = await loadForDecision(actor, id);
  const note = (d.note ?? "").trim().slice(0, 2000);
  // Über einen Pitch mit mehr als 5 beantragten Credits entscheidet nur die Geschäftsführung – auch nicht „mit 5 freigeben“
  if (!mayDecide(relation, pitch.effortDays)) throw new ForbiddenError(`Beantragt sind mehr als ${SPONSOR_MAX_CREDITS} Credits – darüber entscheidet die Geschäftsführung.`);
  if (d.seen && d.seen !== pitch.updatedAt.toISOString()) throw new ConflictError("Der Pitch wurde inzwischen geändert – bitte die neue Fassung lesen und dann entscheiden.");
  let row: PitchRow;
  if (d.decision === "APPROVE") {
    const credits = d.credits;
    if (credits == null || !Number.isFinite(credits) || credits <= 0) throw new ValidationError("Bitte die freigegebenen Credits angeben.");
    if (half(credits) !== credits) throw new ValidationError("Credits gehen in halben Schritten (z. B. 3 oder 3,5).");
    if (credits > 250) throw new ValidationError("So viele Credits lassen sich nicht freigeben (höchstens 250).");
    if (!mayDecide(relation, credits)) throw new ForbiddenError(`Der Credit-Pate gibt bis ${SPONSOR_MAX_CREDITS} Credits je Pitch frei – darüber entscheidet die Geschäftsführung.`);
    row = await move(pitch, ["EINGEREICHT"], { status: "FREIGEGEBEN", approvedCredits: credits, decidedBy: actor.userId, decidedAt: new Date(), decisionNote: note || null, checkinOn: checkinDay(todayIso(), pitch.plannedDone) });
  } else {
    if (note.length < 5) throw new ValidationError("Bitte kurz begründen.");
    row = await move(pitch, ["EINGEREICHT"], { status: d.decision === "RETURN" ? "ZURUECK" : "ABGELEHNT", decidedBy: actor.userId, decidedAt: new Date(), decisionNote: note });
  }
  await recordAudit(db, actor, "credits.pitch_decided", "CREDIT_PITCH", row.id, { entscheidung: d.decision, credits: row.approvedCredits ?? null });
  await notify(db, {
    workspaceId: actor.workspaceId, userIds: [row.userId], actorUserId: actor.userId, link: "/credits", dedupeKey: `pitch:${row.id}:entschieden:${row.decidedAt!.getTime()}`,
    kind: d.decision === "APPROVE" ? "ANGENOMMEN" : d.decision === "RETURN" ? "ZURUECKGEGEBEN" : "ABGELEHNT",
    title: d.decision === "APPROVE" ? `Credit-Pitch freigegeben: ${row.title}` : d.decision === "RETURN" ? `Credit-Pitch zur Überarbeitung zurück: ${row.title}` : `Credit-Pitch abgelehnt: ${row.title}`,
  });
  return row;
}

/**
 * Abnehmen und beenden: erst damit zählen die Credits. `credits` = wie viele der freigegebenen Credits zählen
 * (Teilabnahme, z. B. zum Jahresende). Abgenommen wird bis zum 31.1. des Folgejahres – danach zählt nichts mehr.
 */
export async function acceptPitch(actor: Actor, id: string, a: { credits: number; note?: string }, today = todayIso()): Promise<PitchRow> {
  const { pitch, relation } = await loadForDecision(actor, id);
  const approved = pitch.approvedCredits ?? 0;
  if (!mayDecide(relation, Math.max(approved, pitch.effortDays))) throw new ForbiddenError(`Der Credit-Pate nimmt Projekte bis ${SPONSOR_MAX_CREDITS} Credits ab – darüber die Geschäftsführung.`);
  if (!Number.isFinite(a.credits) || a.credits < 0) throw new ValidationError("Bitte angeben, wie viele Credits zählen.");
  if (half(a.credits) !== a.credits) throw new ValidationError("Credits gehen in halben Schritten.");
  if (a.credits > approved) throw new ValidationError(`Mehr als die freigegebenen ${approved.toLocaleString("de-DE")} Credits können nicht zählen.`);
  if (today > acceptDeadline(pitch.year)) throw new ValidationError(`Die Abnahme für ${pitch.year} war bis zum ${acceptDeadline(pitch.year).split("-").reverse().join(".")} möglich.`);
  const note = (a.note ?? "").trim().slice(0, 2000);
  if (a.credits < approved && note.length < 5) throw new ValidationError("Bei einer Teilabnahme bitte kurz begründen.");
  // abgenommen wird, was fertig gemeldet ist – oder ein laufendes Projekt zum Jahresende (Teilabnahme des erreichten Stands)
  const row = await move(pitch, ["FERTIG", "ANGELEGT"], { status: "ABGENOMMEN", acceptedCredits: a.credits, acceptedBy: actor.userId, acceptedAt: new Date(), acceptNote: note || null });
  await recordAudit(db, actor, "credits.pitch_accepted", "CREDIT_PITCH", row.id, { credits: a.credits, freigegeben: approved });
  await notify(db, { workspaceId: actor.workspaceId, userIds: [row.userId], kind: "ERLEDIGT", title: `Credit-Projekt abgenommen: ${row.title}`, link: "/credits", actorUserId: actor.userId, dedupeKey: `pitch:${row.id}:abgenommen` });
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

// --- Credit-Pate (vergibt die Geschäftsführung) -------------------------------------------------------------------

export type SponsorCandidate = { userId: string; name: string; sponsor: boolean };

/** Teamleitungen (Linie) mit dem Kennzeichen, wer Pate ist – nur für die Geschäftsführung. */
export async function sponsorCandidates(actor: Actor): Promise<SponsorCandidate[]> {
  if (!isCeo(actor)) throw new ForbiddenError("Den Credit-Paten legt die Geschäftsführung fest.");
  const users = await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true, displayName: true, creditSponsor: true } });
  const leads = await lineLeadUserIds(actor.workspaceId, users.map((u) => u.id));
  return users.filter((u) => leads.has(u.id) || u.creditSponsor).map((u) => ({ userId: u.id, name: u.displayName, sponsor: u.creditSponsor && leads.has(u.id) })).sort((a, b) => a.name.localeCompare(b.name, "de"));
}

export async function setSponsor(actor: Actor, userId: string, on: boolean): Promise<void> {
  if (!isCeo(actor)) throw new ForbiddenError("Den Credit-Paten legt die Geschäftsführung fest.");
  const u = await db.query.users.findFirst({ where: and(eq(schema.users.id, userId), eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true, creditSponsor: true } });
  if (!u) throw new NotFoundError("Person");
  if (on && !(await lineLeadUserIds(actor.workspaceId, [userId])).has(userId)) throw new ValidationError("Credit-Pate kann nur sein, wer ein Linienteam leitet.");
  if (u.creditSponsor === on) return;
  await db.transaction(async (tx) => {
    await tx.update(schema.users).set({ creditSponsor: on }).where(eq(schema.users.id, u.id));
    await recordAudit(tx, actor, "credits.sponsor_set", "USER", u.id, { pate: on });
  });
}

// --- Für die Credit-Übersicht ---------------------------------------------------------------------------------------

/** Pitches mit Moco-Projekt oder Freigabe – die Credit-Berechnung liest daraus Deckel und Abnahme. Keine Rechteprüfung: nur für kennzahlenseitige Aufrufer, die selbst prüfen. */
export async function pitchesForCredits(workspaceId: string, userIds: string[]): Promise<PitchRow[]> {
  if (!userIds.length) return [];
  // alle Jahre und Zustände: ein Projekt aus einem Pitch zählt nie „wie bisher“ ohne Abnahme – auch nicht in einem anderen Jahr
  return db.query.creditPitches.findMany({ where: and(eq(schema.creditPitches.workspaceId, workspaceId), inArray(schema.creditPitches.userId, userIds), isNotNull(schema.creditPitches.mocoProjectId)) });
}

import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { backofficeUserIds, isBackoffice } from "@/modules/conversion/profile";
import { getMocoClient, mocoEnabled, type MocoTimeClient } from "@/modules/moco/client";
import { mocoWriteOn } from "@/modules/o2o/moco";
import { notify } from "@/modules/notifications/service";
import { todayIso } from "@/modules/work/calendar";
import { bookingFor } from "./booking";
import { fmtHours, sumHours } from "./parse";
export { bookingFor };
import { loadTsSettings, monthBounds, monthLabel, previousMonth, saveTsSettings, type BookingMode, type TimesheetRow } from "./service";

/**
 * e93: Timesheets Stufe 2 – bestätigte Tageswerte als Zeiteinträge in Moco buchen.
 *
 * - Nur für die Pilotpersonen (oder alle, wenn eingeschaltet); Pilotperson ist der Berater des Einsatzes bzw. bei
 *   Freelancern die Person, die bestätigt hat (Backoffice).
 * - Nie doppelt: Vor dem Buchen liest die Anwendung, was für Person, Projekt und Monat schon in Moco steht. Fremde
 *   Einträge (Assistent, von Hand) → nicht buchen; bei gleicher Summe gilt der Monat als „stand schon in Moco“.
 * - Umbuchen löscht ausschließlich die eigenen Einträge (IDs am Timesheet) und legt die neuen an.
 * - Gesperrte oder abgerechnete Zeiträume lehnt Moco ab; der Grund steht am Timesheet und in der Monatstafel.
 */

type Deps = { client?: MocoTimeClient };
type Eng = typeof schema.engagements.$inferSelect;

export const mocoStateLabel: Record<string, string> = { GEBUCHT: "in Moco gebucht", VORHANDEN: "stand schon in Moco", KONFLIKT: "Moco: schon Einträge vorhanden", FEHLER: "Moco: nicht gebucht", VERALTET: "Moco: alte Fassung gebucht" };

export async function bookingApplies(workspaceId: string, e: Eng, ts: TimesheetRow): Promise<boolean> {
  if (!mocoWriteOn()) return false;
  return bookingFor(await loadTsSettings(workspaceId), e, ts);
}

// ── Einstellungen (Geschäftsführung und Backoffice) ─────────────────────
export async function canManagePilot(actor: Actor): Promise<boolean> {
  return hasRole(actor, "CEO") || (await isBackoffice(actor));
}
export async function setBookingMode(actor: Actor, mode: string, pilot: string[]) {
  if (!(await canManagePilot(actor))) throw new ForbiddenError("Den Pilot steuern Geschäftsführung und Backoffice.");
  if (!["AUS", "PILOT", "ALLE"].includes(mode)) throw new ValidationError("Unbekannter Modus.");
  const users = pilot.length ? await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, actor.workspaceId), inArray(schema.users.id, pilot)), columns: { id: true } }) : [];
  await saveTsSettings(actor.workspaceId, (s) => ({ ...s, moco: { mode: mode as BookingMode, pilot: users.map((u) => u.id) } }));
  await recordAudit(db, actor, "timesheet.moco_mode", "WORKSPACE", actor.workspaceId, { modus: mode, pilot: users.length });
}

/** Kandidaten für den Pilot: Berater mit laufendem Einsatz und das Backoffice (für Freelancer). */
export async function pilotCandidates(actor: Actor) {
  const engs = await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), isNotNull(schema.engagements.internalUserId), inArray(schema.engagements.status, ["GEPLANT", "AKTIV", "PAUSIERT", "ENDET"])), columns: { internalUserId: true } });
  const bo = await backofficeUserIds(actor.workspaceId);
  const ids = [...new Set([...engs.map((e) => e.internalUserId!), ...bo])];
  const users = ids.length ? await db.query.users.findMany({ where: inArray(schema.users.id, ids), columns: { id: true, displayName: true, mocoUserId: true } }) : [];
  return users.map((u) => ({ ...u, backoffice: bo.includes(u.id) })).sort((a, b) => a.displayName.localeCompare(b.displayName, "de"));
}

// ── Buchen ─────────────────────────────────────────────────────────────
async function mocoUserOf(e: Eng): Promise<number | null> {
  if (e.freelancerId) return (await db.query.freelancers.findFirst({ where: eq(schema.freelancers.id, e.freelancerId), columns: { mocoUserId: true } }))?.mocoUserId ?? null;
  if (e.internalUserId) return (await db.query.users.findFirst({ where: eq(schema.users.id, e.internalUserId), columns: { mocoUserId: true } }))?.mocoUserId ?? null;
  return null;
}

async function setState(id: string, patch: Partial<typeof schema.timesheets.$inferInsert>): Promise<TimesheetRow> {
  const [u] = await db.update(schema.timesheets).set({ ...patch, updatedAt: new Date() }).where(eq(schema.timesheets.id, id)).returning();
  return u!;
}

/**
 * Bucht ein bestätigtes Timesheet in Moco (bzw. bucht um). Fehler landen am Timesheet, nicht als Ausnahme – das
 * Bestätigen bleibt gültig. accept = Backoffice hat geprüft: die vorhandenen Moco-Einträge gelten, nichts buchen
 * (zusätzlich buchen gibt es bewusst nicht – das wäre doppelt).
 */
/** Hinweise, bei denen das Timesheet womöglich zum falschen Einsatz gehört – dann wird nicht automatisch gebucht. */
export const WRONG_PLACE = /außerhalb der Laufzeit|kommt im Timesheet nicht vor|Bestellnummer des Einsatzes/;

export async function bookTimesheet(actor: Actor, id: string, opts: { accept?: boolean; checked?: boolean } = {}, deps: Deps = {}): Promise<TimesheetRow> {
  const ts = await db.query.timesheets.findFirst({ where: and(eq(schema.timesheets.id, id), eq(schema.timesheets.workspaceId, actor.workspaceId)) });
  if (!ts) throw new NotFoundError("Timesheet");
  const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, ts.engagementId) }))!;
  const backoffice = await isBackoffice(actor);
  if (e.internalUserId !== actor.userId && !backoffice) throw new ForbiddenError("Das macht der Berater oder das Backoffice.");
  if (opts.accept && !backoffice) throw new ForbiddenError("Den Moco-Stand übernimmt das Backoffice.");
  if (ts.status !== "BESTAETIGT") throw new ValidationError("Gebucht wird erst nach dem Bestätigen.");
  if (!deps.client && !mocoWriteOn()) return setState(ts.id, { mocoState: "FEHLER", mocoError: "Das Schreiben nach Moco ist nicht eingeschaltet." });
  const fail = (msg: string, extra: Partial<typeof schema.timesheets.$inferInsert> = {}) => setState(ts.id, { mocoState: "FEHLER", mocoError: msg.slice(0, 500), ...extra });

  const confirmed = Number(ts.confirmedHours);
  if (!ts.entries.length) return fail("Keine Tageswerte – bitte Tage eintragen (Tageswerte korrigieren) oder in Moco von Hand buchen.");
  // e95b: Stunden dürfen nie am falschen Projekt landen – bei Hinweisen auf einen falschen Einsatz bucht erst das Backoffice
  // Laufzeit-Hinweis gegen die aktuelle Laufzeit neu prüfen (z. B. nachdem der Start am Einsatz korrigiert wurde)
  const start = e.actualStart ?? e.plannedStart;
  const end = e.actualEnd ?? e.plannedEnd;
  const outsideNow = ts.entries.filter((x) => (start && x.date < start) || (end && x.date > end)).length;
  if (!outsideNow && ts.checks.some((c) => /außerhalb der Laufzeit/.test(c.text))) {
    ts.checks = ts.checks.filter((c) => !/außerhalb der Laufzeit/.test(c.text));
    await db.update(schema.timesheets).set({ checks: ts.checks }).where(eq(schema.timesheets.id, ts.id));
  }
  const doubts = ts.checks.filter((c) => c.level === "warn" && WRONG_PLACE.test(c.text));
  if (doubts.length && !(opts.checked && backoffice)) return fail(`Nicht gebucht: ${doubts.map((c) => c.text).join(" ")} Gehört das Timesheet zu einem anderen Einsatz, bitte umhängen; sonst bucht das Backoffice nach Prüfung.`);
  if (Math.abs(sumHours(ts.entries) - confirmed) > 0.01) return fail(`Die Tageswerte ergeben ${fmtHours(sumHours(ts.entries))} h, bestätigt sind ${fmtHours(confirmed)} h – bitte die Tageswerte korrigieren.`);
  const userId = await mocoUserOf(e);
  if (!userId) return fail("Die Person ist nicht mit Moco verknüpft (Moco-Import).");
  if (!e.mocoProjectId) return fail("Der Einsatz ist mit keinem Moco-Projekt verknüpft.");
  const client = deps.client ?? getMocoClient();
  const settings = await loadTsSettings(actor.workspaceId);
  try {
    // Leistung: gewählt, sonst die einzige aktive (bevorzugt abrechenbare)
    let taskId = settings.tasks[e.id] ?? null;
    if (!taskId) {
      const tasks = (await client.projectTasks(e.mocoProjectId)).filter((t) => t.active);
      const billable = tasks.filter((t) => t.billable);
      const pick = tasks.length === 1 ? tasks[0]! : billable.length === 1 ? billable[0]! : null;
      if (!pick) return fail(tasks.length ? `Das Moco-Projekt hat ${tasks.length} Leistungen – bitte einmal wählen.` : "Das Moco-Projekt hat keine aktive Leistung.", { mocoTasks: tasks.map((t) => ({ id: t.id, name: t.name })) });
      taskId = pick.id;
    }
    const { from, to } = monthBounds(ts.month);
    const minDate = ts.entries.map((x) => x.date).sort()[0]!;
    const maxDate = ts.entries.map((x) => x.date).sort().at(-1)!;
    const range = { from: minDate < from ? minDate : from, to: maxDate > to ? maxDate : to };
    const existing = await client.activities({ ...range, projectId: e.mocoProjectId, userId });
    const own = new Set(ts.mocoActivities.map((a) => a.id));
    const foreign = existing.filter((a) => !own.has(a.id));
    const foreignSum = sumHours(foreign);
    if (foreign.length) {
      if ((!own.size && Math.abs(foreignSum - confirmed) <= 0.01) || opts.accept) {
        await recordAudit(db, actor, "timesheet.moco_present", "ENGAGEMENT", e.id, { monat: ts.month, stunden: foreignSum, uebernommen: !!opts.accept });
        return setState(ts.id, { mocoState: "VORHANDEN", mocoHours: String(foreignSum), mocoError: null, mocoTasks: null });
      }
      return setState(ts.id, { mocoState: "KONFLIKT", mocoHours: String(foreignSum), mocoError: `In Moco stehen für ${monthLabel(ts.month)} schon ${fmtHours(foreignSum)} h (${foreign.length} Einträge), die nicht von hier gebucht wurden – z. B. über den Assistenten. Bitte dort löschen und erneut buchen – oder das Backoffice übernimmt den Moco-Stand, wenn er stimmt.`, mocoTasks: null });
    }
    // eigene Einträge der früheren Fassung entfernen
    const deleted = new Set<number>();
    for (const a of ts.mocoActivities) {
      if (!existing.some((x) => x.id === a.id)) { deleted.add(a.id); continue; } // in Moco schon gelöscht
      try {
        await client.deleteActivity(a.id, userId);
        deleted.add(a.id);
      } catch (err) {
        return fail(`Alte Buchung vom ${a.date} lässt sich nicht löschen (${(err as Error).message}) – vermutlich schon abgerechnet. Bitte in Moco prüfen.`, { mocoActivities: ts.mocoActivities.filter((x) => !deleted.has(x.id)) });
      }
    }
    const created: { id: number; date: string; hours: number }[] = [];
    for (const x of ts.entries) {
      try {
        const a = await client.createActivity({ date: x.date, project_id: e.mocoProjectId, task_id: taskId, hours: x.hours, description: x.note || `Timesheet ${monthLabel(ts.month)}` }, userId);
        created.push({ id: a.id, date: x.date, hours: x.hours });
      } catch (err) {
        return fail(`Gebucht bis ${created.at(-1)?.date ?? "–"}, dann abgelehnt: ${(err as Error).message}. Erneut buchen ersetzt die schon angelegten Einträge.`, { mocoActivities: created, mocoHours: String(sumHours(created)) });
      }
    }
    await recordAudit(db, actor, "timesheet.moco_booked", "ENGAGEMENT", e.id, { monat: ts.month, tage: created.length, stunden: sumHours(created), umgebucht: own.size > 0 });
    return setState(ts.id, { mocoState: "GEBUCHT", mocoActivities: created, mocoHours: String(sumHours(created)), mocoBookedAt: new Date(), mocoError: null, mocoTasks: null });
  } catch (err) {
    return fail(`Moco nicht erreichbar oder Fehler: ${(err as Error).message}`);
  }
}

/** Backoffice: Leistung wählen (gilt für den Einsatz) und gleich buchen. */
export async function chooseTask(actor: Actor, timesheetId: string, taskId: number, deps: Deps = {}) {
  if (!(await isBackoffice(actor))) throw new ForbiddenError("Das macht das Backoffice.");
  const ts = await db.query.timesheets.findFirst({ where: and(eq(schema.timesheets.id, timesheetId), eq(schema.timesheets.workspaceId, actor.workspaceId)) });
  if (!ts) throw new NotFoundError("Timesheet");
  if (!ts.mocoTasks?.some((t) => t.id === taskId)) throw new ValidationError("Diese Leistung gehört nicht zum Projekt.");
  await saveTsSettings(actor.workspaceId, (s) => ({ ...s, tasks: { ...s.tasks, [ts.engagementId]: taskId } }));
  return bookTimesheet(actor, ts.id, {}, deps);
}

// ── Tagesabgleich: Stunden je Einsatz und Monat laut Moco ──────────────
/** Liest die Zeiteinträge des Vormonats und des laufenden Monats und schreibt die Summe je Einsatz (moco_hours). */
export async function syncMocoHours(workspaceId: string, deps: Deps = {}, today = todayIso()): Promise<{ einsaetze: number; stunden: number }> {
  if (!deps.client && !mocoEnabled()) return { einsaetze: 0, stunden: 0 };
  const client = deps.client ?? getMocoClient();
  const months = [previousMonth(today), today.slice(0, 7)];
  const from = monthBounds(months[0]!).from;
  const to = monthBounds(months[1]!).to;
  const engs = (await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, workspaceId), isNotNull(schema.engagements.mocoProjectId)) })).filter((e) => {
    const start = e.actualStart ?? e.plannedStart;
    const end = e.actualEnd ?? e.plannedEnd;
    return !["ABGEBROCHEN", "VORBEREITUNG"].includes(e.status) && (!start || start <= to) && (!end || end >= from);
  });
  if (!engs.length) return { einsaetze: 0, stunden: 0 };
  const userIds = [...new Set(engs.map((e) => e.internalUserId).filter((x): x is string => !!x))];
  const flIds = [...new Set(engs.map((e) => e.freelancerId).filter((x): x is string => !!x))];
  const [users, fls] = await Promise.all([
    userIds.length ? db.query.users.findMany({ where: inArray(schema.users.id, userIds), columns: { id: true, mocoUserId: true } }) : [],
    flIds.length ? db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, flIds), columns: { id: true, mocoUserId: true } }) : [],
  ]);
  const mu = new Map<string, number | null>([...users.map((u) => [u.id, u.mocoUserId] as const), ...fls.map((f) => [f.id, f.mocoUserId] as const)]);
  const acts = await client.activities({ from, to });
  let n = 0;
  let total = 0;
  for (const e of engs) {
    const uid = mu.get(e.internalUserId ?? e.freelancerId ?? "") ?? null;
    if (!uid) continue;
    for (const m of months) {
      const rows = acts.filter((a) => a.projectId === e.mocoProjectId && a.userId === uid && a.date.startsWith(m));
      const hours = sumHours(rows);
      await db.insert(schema.mocoHours).values({ workspaceId, engagementId: e.id, month: m, hours: String(hours), entries: rows.length, syncedAt: new Date() }).onConflictDoUpdate({ target: [schema.mocoHours.engagementId, schema.mocoHours.month], set: { hours: String(hours), entries: rows.length, syncedAt: new Date() } });
      total += hours;
    }
    n++;
  }
  return { einsaetze: n, stunden: Math.round(total) };
}

// ── Rückmeldungen aus dem Pilot ────────────────────────────────────────
export const verdictLabel: Record<string, string> = { PASST: "passt", FEHLER: "Fehler", IDEE: "Idee" };

export async function giveFeedback(actor: Actor, raw: { timesheetId?: string; verdict?: string; note?: string }) {
  const verdict = raw.verdict ?? "";
  if (!["PASST", "FEHLER", "IDEE"].includes(verdict)) throw new ValidationError("Bitte „passt“, „Fehler“ oder „Idee“ wählen.");
  const note = (raw.note ?? "").trim().slice(0, 2000);
  if (verdict !== "PASST" && note.length < 3) throw new ValidationError("Bitte kurz beschreiben, was nicht stimmt bzw. was besser wäre.");
  let tsId: string | null = null;
  let label = "";
  if (raw.timesheetId) {
    const ts = await db.query.timesheets.findFirst({ where: and(eq(schema.timesheets.id, raw.timesheetId), eq(schema.timesheets.workspaceId, actor.workspaceId)) });
    if (!ts) throw new NotFoundError("Timesheet");
    const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, ts.engagementId), columns: { internalUserId: true, title: true } }))!;
    if (e.internalUserId !== actor.userId && !(await isBackoffice(actor))) throw new ForbiddenError("Rückmeldung nur zum eigenen Timesheet.");
    tsId = ts.id;
    label = ` zu ${e.title} (${monthLabel(ts.month)})`;
  }
  const [row] = await db.insert(schema.timesheetFeedback).values({ workspaceId: actor.workspaceId, timesheetId: tsId, userId: actor.userId, verdict, note }).returning();
  if (verdict !== "PASST") {
    const bo = (await backofficeUserIds(actor.workspaceId)).filter((u) => u !== actor.userId);
    if (bo.length) await notify(db, { workspaceId: actor.workspaceId, userIds: bo, kind: "KOMMENTAR", title: `Timesheet-Pilot: ${verdictLabel[verdict]} von ${actor.displayName}${label}`, link: "/abrechnung/pilot", dedupeKey: `ts-feedback:${row!.id}` });
  }
  return row!;
}

export async function listFeedback(actor: Actor) {
  if (!(await canManagePilot(actor))) throw new ForbiddenError("Die Rückmeldungen sehen Geschäftsführung und Backoffice.");
  const rows = await db.query.timesheetFeedback.findMany({ where: eq(schema.timesheetFeedback.workspaceId, actor.workspaceId), orderBy: (t, { desc }) => desc(t.createdAt), limit: 200 });
  const userIds = [...new Set(rows.flatMap((r) => [r.userId, r.handledBy]).filter((x): x is string => !!x))];
  const names = new Map((userIds.length ? await db.query.users.findMany({ where: inArray(schema.users.id, userIds), columns: { id: true, displayName: true } }) : []).map((u) => [u.id, u.displayName]));
  const tsIds = rows.map((r) => r.timesheetId).filter((x): x is string => !!x);
  const tss = tsIds.length ? await db.query.timesheets.findMany({ where: inArray(schema.timesheets.id, tsIds), columns: { id: true, month: true, engagementId: true, mocoState: true } }) : [];
  const engs = tss.length ? await db.query.engagements.findMany({ where: inArray(schema.engagements.id, tss.map((t) => t.engagementId)), columns: { id: true, title: true } }) : [];
  return rows.map((r) => {
    const t = tss.find((x) => x.id === r.timesheetId);
    return { ...r, name: names.get(r.userId) ?? "?", handledName: r.handledBy ? names.get(r.handledBy) ?? "?" : null, subject: t ? `${engs.find((e) => e.id === t.engagementId)?.title ?? "?"} · ${monthLabel(t.month)}` : null, engagementId: t?.engagementId ?? null };
  });
}

export async function handleFeedback(actor: Actor, id: string) {
  if (!(await canManagePilot(actor))) throw new ForbiddenError("Das machen Geschäftsführung und Backoffice.");
  await db.update(schema.timesheetFeedback).set({ handledAt: new Date(), handledBy: actor.userId }).where(and(eq(schema.timesheetFeedback.id, id), eq(schema.timesheetFeedback.workspaceId, actor.workspaceId)));
}

/** Pilot-Übersicht: wer macht mit, was ist gebucht, wo hakt es. */
export async function pilotOverview(actor: Actor, month = previousMonth()) {
  if (!(await canManagePilot(actor))) throw new ForbiddenError("Den Pilot sehen Geschäftsführung und Backoffice.");
  const settings = await loadTsSettings(actor.workspaceId);
  const candidates = await pilotCandidates(actor);
  const rows = await db.query.timesheets.findMany({ where: and(eq(schema.timesheets.workspaceId, actor.workspaceId), eq(schema.timesheets.month, month)) });
  const engs = rows.length ? await db.query.engagements.findMany({ where: inArray(schema.engagements.id, rows.map((r) => r.engagementId)) }) : [];
  const booked = rows.filter((r) => { const e = engs.find((x) => x.id === r.engagementId); return e && bookingFor(settings, e, r); });
  const byState = (s: string) => booked.filter((r) => r.mocoState === s).length;
  return {
    settings, candidates, month, writeOn: mocoWriteOn(),
    counts: { inPilot: booked.length, gebucht: byState("GEBUCHT"), vorhanden: byState("VORHANDEN"), konflikt: byState("KONFLIKT"), fehler: byState("FEHLER") + byState("VERALTET") + booked.filter((r) => r.status === "BESTAETIGT" && !r.mocoState).length, offen: booked.filter((r) => r.status !== "BESTAETIGT").length },
    problems: booked.filter((r) => r.status === "BESTAETIGT" && r.mocoState !== "GEBUCHT" && r.mocoState !== "VORHANDEN").map((r) => ({ id: r.id, title: engs.find((e) => e.id === r.engagementId)?.title ?? "?", engagementId: r.engagementId, error: r.mocoError ?? (r.mocoState === "VERALTET" ? "Neue Fassung noch nicht bestätigt – in Moco steht die alte." : "Vor dem Pilot bestätigt – noch nicht gebucht.") })),
  };
}

/**
 * e95b: Eigene Moco-Buchung eines Timesheets entfernen (z. B. weil es am falschen Einsatz hing). Löscht nur die
 * Einträge, die die Anwendung selbst angelegt hat; abgerechnete Einträge lehnt Moco ab – dann bleibt der Rest stehen.
 */
export async function unbookTimesheet(actor: Actor, id: string, deps: Deps = {}): Promise<TimesheetRow> {
  const ts = await db.query.timesheets.findFirst({ where: and(eq(schema.timesheets.id, id), eq(schema.timesheets.workspaceId, actor.workspaceId)) });
  if (!ts) throw new NotFoundError("Timesheet");
  const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, ts.engagementId) }))!;
  if (e.internalUserId !== actor.userId && !(await isBackoffice(actor))) throw new ForbiddenError("Das macht der Berater oder das Backoffice.");
  if (ts.billedAt) throw new ValidationError("Dieser Monat ist schon abgerechnet – bitte zuerst die Abrechnung zurücknehmen.");
  if (!ts.mocoActivities.length) return setState(ts.id, { mocoState: null, mocoError: null, mocoHours: null });
  const userId = await mocoUserOf(e);
  if (!userId) throw new ValidationError("Die Person ist nicht mit Moco verknüpft – die Einträge bitte in Moco löschen.");
  if (!deps.client && !mocoWriteOn()) throw new ValidationError("Das Schreiben nach Moco ist ausgeschaltet – die Einträge bitte in Moco löschen.");
  const client = deps.client ?? getMocoClient();
  const left: typeof ts.mocoActivities = [];
  let err = "";
  for (const a of ts.mocoActivities) {
    try {
      await client.deleteActivity(a.id, userId);
    } catch (x) {
      left.push(a);
      err = (x as Error).message;
    }
  }
  await recordAudit(db, actor, "timesheet.moco_unbooked", "ENGAGEMENT", e.id, { monat: ts.month, entfernt: ts.mocoActivities.length - left.length, uebrig: left.length });
  if (left.length) return setState(ts.id, { mocoActivities: left, mocoState: "FEHLER", mocoError: `${left.length} Einträge ließen sich nicht löschen (${err}) – bitte in Moco prüfen.` });
  return setState(ts.id, { mocoActivities: [], mocoState: null, mocoError: null, mocoHours: null, mocoBookedAt: null });
}

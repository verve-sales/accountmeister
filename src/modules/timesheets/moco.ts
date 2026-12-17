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
import { loadTsSettings, monthBounds, monthLabel, previousMonth, routesFor, saveTsSettings, type BookingMode, type TimesheetRow } from "./service";
import { BEAUFTRAGT } from "@/modules/kennzahlen/regeln";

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
  const engs = await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), isNotNull(schema.engagements.internalUserId), inArray(schema.engagements.status, [...BEAUFTRAGT])), columns: { internalUserId: true } });
  const bo = await backofficeUserIds(actor.workspaceId);
  const ids = [...new Set([...engs.map((e) => e.internalUserId!), ...bo])];
  const users = ids.length ? await db.query.users.findMany({ where: inArray(schema.users.id, ids), columns: { id: true, displayName: true, mocoUserId: true } }) : [];
  return users.map((u) => ({ ...u, backoffice: bo.includes(u.id) })).sort((a, b) => a.displayName.localeCompare(b.displayName, "de"));
}

// ── Buchen ─────────────────────────────────────────────────────────────
/**
 * e95f: Sicherheitsgrenze für das Buchen im Namen anderer (Moco-Impersonation). Gebucht wird nur für die Person am
 * Einsatz – und für Personen mit Leitungs- oder Verwaltungsrolle (Geschäftsführung, Administration) nur, wenn sie es
 * selbst auslösen. So kann niemand über die Anwendung im Namen der Geschäftsführung in Moco schreiben.
 */
export async function mayActAs(actor: Actor, e: Eng): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!e.internalUserId) return { ok: true }; // Freelancer: keine Rechte in Moco außer der eigenen Zeiterfassung
  if (e.internalUserId === actor.userId) return { ok: true };
  const roles = await db.query.roleAssignments.findMany({ where: and(eq(schema.roleAssignments.userId, e.internalUserId), eq(schema.roleAssignments.scope, "WORKSPACE")), columns: { role: true, validTo: true } });
  const today = new Date().toISOString().slice(0, 10);
  const privileged = roles.some((r) => (r.role === "CEO" || r.role === "ADMIN") && (!r.validTo || r.validTo >= today));
  return privileged ? { ok: false, reason: "Für Personen mit Geschäftsführungs- oder Verwaltungsrolle bucht die Anwendung nur, wenn sie es selbst auslösen (Schutz des Moco-Zugangs)." } : { ok: true };
}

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
  if (e.internalUserId !== actor.userId && !backoffice && !actor.roles.has("SALES_OPS")) throw new ForbiddenError("Das machen der Berater, Sales Operations oder das Backoffice.");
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
  const guard = await mayActAs(actor, e);
  if (!guard.ok) return fail(guard.reason);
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
      const pick = await pickTask(client, tasks, { projectId: e.mocoProjectId, userId, personName: await personName(e), title: e.title, month: ts.month });
      if (!pick) return fail(tasks.length ? `Das Moco-Projekt hat ${tasks.length} Leistungen – bitte einmal wählen, welche deine ist.` : "Das Moco-Projekt hat keine aktive Leistung.", { mocoTasks: tasks.map((t) => ({ id: t.id, name: t.name })) });
      taskId = pick.id;
      // gemerkt je Einsatz – nächstes Mal ohne Rückfrage
      await saveTsSettings(actor.workspaceId, (st) => ({ ...st, tasks: { ...st.tasks, [e.id]: pick.id } }));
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
  const ts = await db.query.timesheets.findFirst({ where: and(eq(schema.timesheets.id, timesheetId), eq(schema.timesheets.workspaceId, actor.workspaceId)) });
  if (!ts) throw new NotFoundError("Timesheet");
  const eng = await db.query.engagements.findFirst({ where: eq(schema.engagements.id, ts.engagementId), columns: { internalUserId: true } });
  if (eng?.internalUserId !== actor.userId && !(await isBackoffice(actor))) throw new ForbiddenError("Die Leistung wählen der Berater des Einsatzes oder das Backoffice.");
  if (!ts.mocoTasks?.some((t) => t.id === taskId)) throw new ValidationError("Diese Leistung gehört nicht zum Projekt.");
  await saveTsSettings(actor.workspaceId, (s) => ({ ...s, tasks: { ...s.tasks, [ts.engagementId]: taskId } }));
  return bookTimesheet(actor, ts.id, {}, deps);
}

// ── Tagesabgleich: Stunden je Einsatz und Monat laut Moco ──────────────
/** Liest die Zeiteinträge des Vormonats und des laufenden Monats und schreibt die Summe je Einsatz (moco_hours). */
export async function syncMocoHours(workspaceId: string, deps: Deps = {}, today = todayIso()): Promise<{ einsaetze: number; stunden: number; abgerechnet: number }> {
  if (!deps.client && !mocoEnabled()) return { einsaetze: 0, stunden: 0, abgerechnet: 0 };
  const client = deps.client ?? getMocoClient();
  // e113: drei Monate – auch der Vor-Vormonat wird oft erst später abgerechnet
  const months = [previousMonth(previousMonth(today)), previousMonth(today), today.slice(0, 7)];
  const from = monthBounds(months[0]!).from;
  const to = monthBounds(months[2]!).to; // e162: bis Ende des laufenden Monats (vorher endete der Abruf mit dem Vormonat)
  const engs = (await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, workspaceId), isNotNull(schema.engagements.mocoProjectId)) })).filter((e) => {
    const start = e.actualStart ?? e.plannedStart;
    const end = e.actualEnd ?? e.plannedEnd;
    return !["ABGEBROCHEN", "VORBEREITUNG"].includes(e.status) && (!start || start <= to) && (!end || end >= from);
  });
  if (!engs.length) return { einsaetze: 0, stunden: 0, abgerechnet: 0 };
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
      const billedEntries = rows.filter((a) => a.billed).length;
      await db.insert(schema.mocoHours).values({ workspaceId, engagementId: e.id, month: m, hours: String(hours), entries: rows.length, billedEntries, syncedAt: new Date() }).onConflictDoUpdate({ target: [schema.mocoHours.engagementId, schema.mocoHours.month], set: { hours: String(hours), entries: rows.length, billedEntries, syncedAt: new Date() } });
      total += hours;
    }
    n++;
  }
  // e117: geleisteter Umsatz je interner Person (laufendes Jahr) aus denselben Zeiteinträgen
  try {
    const r = await (await import("@/modules/teamlead/revenue")).syncRevenue(workspaceId, client, acts, months, today);
    await saveTsSettings(workspaceId, (s) => ({ ...s, revenueSync: { at: new Date().toISOString(), ok: true, note: r.personen ? null : "Moco lieferte keine abrechenbaren Stunden für interne Personen – sind die Zugänge mit Moco verknüpft?" } }));
  } catch (e) {
    console.error("Umsatz je Person", (e as Error).message);
    await saveTsSettings(workspaceId, (s) => ({ ...s, revenueSync: { at: new Date().toISOString(), ok: false, note: (e as Error).message.slice(0, 200) } })).catch(() => undefined);
  }
  const abgerechnet = await syncMocoBilling(workspaceId, client, engs, months, today);
  return { einsaetze: n, stunden: Math.round(total), abgerechnet };
}

const INVOICE_IGNORED = new Set(["draft", "ignored", "cancelled", "canceled"]);
const INVOICE_SENT = new Set(["sent", "overdue", "partially_paid", "paid"]);
type Inv = Awaited<ReturnType<NonNullable<MocoTimeClient["invoices"]>>>[number];

/**
 * e113: Abgerechnet aus Moco übernehmen. Ein Timesheet gilt als abgerechnet, wenn es in Moco eine Rechnung zum Projekt des
 * Einsatzes gibt, deren Leistungszeitraum den Monat berührt (ohne Leistungszeitraum: Rechnungsdatum im Folgemonat, nur bei
 * genau einer Rechnung), oder wenn alle Zeiteinträge der Person im Monat in Moco als abgerechnet markiert sind. Gesetzt
 * wird nur – ein von Hand gesetztes „abgerechnet“ bleibt, zurückgenommen wird nichts.
 *
 * e189: Der Status der verknüpften Rechnung (erstellt → versendet → bezahlt) wird bei jedem Lauf nachgezogen, auch für
 * ältere Monate, bis die Rechnung bezahlt ist. Im Gutschriftverfahren setzt Moco „abgerechnet“ nicht mehr: die Rechnung
 * dort ist nur der Buchungsbeleg, sie wird verknüpft und liefert den Zahlungseingang.
 */
export async function syncMocoBilling(workspaceId: string, client: MocoTimeClient, engs: Eng[], months: string[], today = todayIso()): Promise<number> {
  const ids = engs.map((e) => e.id);
  const settings = await loadTsSettings(workspaceId);
  const routes = await routesFor(workspaceId, engs, settings);
  const recent = ids.length ? await db.query.timesheets.findMany({ where: and(inArray(schema.timesheets.engagementId, ids), inArray(schema.timesheets.month, months)) }) : [];
  // Kandidaten zum Erkennen: alles ohne verknüpfte Rechnung – außer von Hand zurückgenommen („-“). Auch schon abgerechnete
  // Monate ohne Rechnung (Haken von Hand, „Stunden in Moco abgerechnet“) bleiben dabei, damit die Rechnung später verknüpft wird.
  const detect = recent.filter((t) => !t.billedMocoInvoiceId && (routes.get(t.engagementId) === "GUTSCHRIFT" || t.billedRef !== "-"));
  // Kandidaten zum Nachziehen: verknüpfte Rechnung, noch nicht bezahlt – bis zwölf Monate zurück
  const floor = `${Number(today.slice(0, 4)) - 1}-${today.slice(5, 7)}`;
  const linked = (await db.query.timesheets.findMany({ where: and(eq(schema.timesheets.workspaceId, workspaceId), isNotNull(schema.timesheets.billedMocoInvoiceId)) })).filter((t) => t.month >= floor && (t.billedInvoiceStatus ?? "") !== "paid");
  if (!detect.length && !linked.length) return 0;
  const hours = ids.length ? await db.query.mocoHours.findMany({ where: and(inArray(schema.mocoHours.engagementId, ids), inArray(schema.mocoHours.month, months)) }) : [];
  let invoices: Inv[] | null = null;
  let all: Inv[] = [];
  let note: string | null = null;
  if (client.invoices) {
    try {
      const first = [months[0]!, ...linked.map((t) => t.month)].sort()[0]!;
      all = await client.invoices({ from: monthBounds(first).from, to: today });
      invoices = all.filter((i) => !INVOICE_IGNORED.has(i.status.toLowerCase()));
    } catch (e) {
      const msg = (e as Error).message;
      note = /HTTP 40[13]/.test(msg) ? "Der Moco-Schlüssel darf keine Rechnungen lesen – erkannt wird nur über abgerechnete Zeiteinträge." : `Rechnungen nicht lesbar (${msg.slice(0, 120)})`;
    }
  }
  await saveTsSettings(workspaceId, (s) => ({ ...s, invoices: { at: new Date().toISOString(), ok: invoices !== null, note } }));
  const next = (m: string) => { const [y, mm] = m.split("-").map(Number); return mm === 12 ? `${y! + 1}-01` : `${y}-${String(mm! + 1).padStart(2, "0")}`; };
  // Zahlungsdatum nur holen, wenn eine Rechnung neu „bezahlt“ ist (ein Abruf je Lauf)
  let payments: Promise<{ invoiceId: number; date: string }[]> | null = null;
  const paidDay = async (inv: Inv): Promise<Date> => {
    payments ??= (async () => { try { return client.invoicePayments ? await client.invoicePayments({ from: `${floor}-01`, to: today }) : []; } catch { return []; } })();
    const d = (await payments).filter((x) => x.invoiceId === inv.id && /^\d{4}-\d{2}-\d{2}$/.test(x.date)).map((x) => x.date).sort().at(-1);
    return d ? new Date(`${d}T12:00:00Z`) : new Date();
  };
  /** Status der Rechnung am Timesheet festhalten; „versendet gesehen am“ und Zahlungseingang nur einmal setzen. */
  const statusPatch = async (ts: { billedInvoiceStatus: string | null; billedSentAt: Date | null; billedPaidAt: Date | null }, inv: Inv) => {
    const st = inv.status.toLowerCase();
    return {
      billedInvoiceStatus: st,
      ...(INVOICE_SENT.has(st) && !ts.billedSentAt ? { billedSentAt: new Date() } : {}),
      ...(st === "paid" && !ts.billedPaidAt ? { billedPaidAt: await paidDay(inv) } : {}),
    };
  };
  let n = 0;
  const done = new Set<string>();
  for (const ts of detect) {
    const e = engs.find((x) => x.id === ts.engagementId)!;
    const { from, to } = monthBounds(ts.month);
    let inv: Inv | null = null;
    if (invoices && e.mocoProjectId) {
      const mine = invoices.filter((i) => i.projectId === e.mocoProjectId);
      inv = mine.find((i) => i.servicePeriodFrom && i.servicePeriodTo && i.servicePeriodFrom <= to && i.servicePeriodTo >= from) ?? null;
      if (!inv) {
        const loose = mine.filter((i) => !i.servicePeriodFrom && i.date.startsWith(next(ts.month)));
        if (loose.length === 1) inv = loose[0]!;
      }
    }
    if (routes.get(e.id) === "GUTSCHRIFT") {
      // nur den Buchungsbeleg verknüpfen – „Gutschrift ausgelöst“ und „abgerechnet“ setzt das Backoffice
      if (inv) {
        await db.update(schema.timesheets).set({ billedMocoInvoiceId: inv.id, ...(await statusPatch(ts, inv)) }).where(eq(schema.timesheets.id, ts.id));
        done.add(ts.id);
      }
      continue;
    }
    const h = hours.find((x) => x.engagementId === ts.engagementId && x.month === ts.month);
    const allBilled = !!h && h.entries > 0 && h.billedEntries === h.entries;
    if (!inv && (!allBilled || (ts.billedAt && ts.billedRef))) continue; // ohne Rechnung nichts Neues, wenn der Bezug schon steht
    const ref = inv ? `Rechnung ${inv.identifier}` : "Stunden in Moco abgerechnet";
    // e181: war schon von Hand abgehakt und Moco nennt ein früheres Rechnungsdatum, gilt das Rechnungsdatum (Kennzahl „Rechnung in 3 Arbeitstagen“)
    const invAt = inv?.date ? new Date(`${inv.date}T12:00:00Z`) : null;
    const status = inv ? await statusPatch(ts, inv) : {};
    await db.update(schema.timesheets).set(ts.billedAt ? { billedRef: ref, billedMocoInvoiceId: inv?.id ?? null, ...status, ...(invAt && invAt < ts.billedAt ? { billedAt: invAt } : {}) } : { billedAt: invAt ?? new Date(), billedBy: null, billedRef: ref, billedMocoInvoiceId: inv?.id ?? null, ...status }).where(eq(schema.timesheets.id, ts.id));
    done.add(ts.id);
    if (!ts.billedAt) {
      await db.insert(schema.auditEvents).values({ workspaceId, actorUserId: null, action: "timesheet.billed", objectType: "TIMESHEET", objectId: ts.id, changes: { quelle: "Moco-Abgleich", bezug: ref } });
      n++;
    }
  }
  // Nachziehen: der Status der schon verknüpften Rechnungen. Fehlt die Rechnung in der Liste (gelöscht, storniert), bleibt der letzte Stand.
  if (invoices) {
    for (const ts of linked) {
      if (done.has(ts.id)) continue;
      // In Moco storniert, ignoriert oder wieder Entwurf: die Verknüpfung lösen („abgerechnet“ bleibt, zurückgenommen wird
      // nichts) – der nächste Lauf erkennt die Ersatzrechnung.
      if (all.some((i) => i.id === ts.billedMocoInvoiceId && INVOICE_IGNORED.has(i.status.toLowerCase()))) {
        await db.update(schema.timesheets).set({ billedMocoInvoiceId: null, billedInvoiceStatus: null, billedSentAt: null, billedPaidAt: null, ...(ts.billedRef?.startsWith("Rechnung ") ? { billedRef: null } : {}) }).where(eq(schema.timesheets.id, ts.id));
        continue;
      }
      const inv = invoices.find((i) => i.id === ts.billedMocoInvoiceId);
      if (!inv || inv.status.toLowerCase() === (ts.billedInvoiceStatus ?? "")) continue;
      await db.update(schema.timesheets).set(await statusPatch(ts, inv)).where(eq(schema.timesheets.id, ts.id));
    }
  }
  return n;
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
    settings, candidates, month, writeOn: mocoWriteOn(), writes: await mocoWriteLog(actor.workspaceId),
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
  if (e.internalUserId !== actor.userId && !actor.roles.has("SALES_OPS") && !(await isBackoffice(actor))) throw new ForbiddenError("Das machen der Berater, Sales Operations oder das Backoffice.");
  if (ts.billedAt) throw new ValidationError("Dieser Monat ist schon abgerechnet – bitte zuerst die Abrechnung zurücknehmen.");
  if (ts.creditRequestedAt) throw new ValidationError("Dieser Monat ist schon im Kundenportal eingereicht – bitte zuerst „Gutschrift ausgelöst“ zurücknehmen.");
  if (!ts.mocoActivities.length) return setState(ts.id, { mocoState: null, mocoError: null, mocoHours: null });
  const guard = await mayActAs(actor, e);
  if (!guard.ok) throw new ForbiddenError(guard.reason);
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


async function personName(e: Eng): Promise<string> {
  if (e.internalUserId) return (await db.query.users.findFirst({ where: eq(schema.users.id, e.internalUserId), columns: { displayName: true } }))?.displayName ?? "";
  if (e.freelancerId) return (await db.query.freelancers.findFirst({ where: eq(schema.freelancers.id, e.freelancerId), columns: { displayName: true } }))?.displayName ?? "";
  return "";
}

/**
 * e95f: Welche Leistung im Moco-Projekt gehört zur Person? Mehrere Berater an einem Projekt haben oft je eine eigene.
 * 1. die Leistung, auf die die Person in den letzten zwölf Monaten in diesem Projekt gebucht hat (häufigste),
 * 2. eine Leistung, die den Nachnamen der Person nennt (so legt der Auftragseingang sie an),
 * 3. die einzige aktive bzw. einzige abrechenbare Leistung – sonst fragen.
 */
export async function pickTask(client: MocoTimeClient, tasks: { id: number; name: string; billable: boolean }[], c: { projectId: number; userId: number; personName: string; title: string; month: string }) {
  if (!tasks.length) return null;
  const from = new Date(`${c.month}-01T00:00:00Z`);
  from.setUTCMonth(from.getUTCMonth() - 12);
  const past = await client.activities({ from: from.toISOString().slice(0, 10), to: monthBounds(c.month).to, projectId: c.projectId, userId: c.userId }).catch(() => []);
  const counts = new Map<number, number>();
  for (const a of past) if (a.taskId && tasks.some((t) => t.id === a.taskId)) counts.set(a.taskId, (counts.get(a.taskId) ?? 0) + 1);
  const used = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (used) return tasks.find((t) => t.id === used[0]) ?? null;
  const norm = (x: string) => x.toLocaleLowerCase("de").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const clean = c.personName.replace(/\(.*?\)/g, " ").trim();
  const last = norm(clean.includes(",") ? clean.split(",")[0]! : clean.split(/\s+/).at(-1) ?? "").trim();
  if (last.length >= 3) {
    const named = tasks.filter((t) => norm(t.name).includes(last));
    if (named.length === 1) return named[0]!;
  }
  if (tasks.length === 1) return tasks[0]!;
  const billable = tasks.filter((t) => t.billable);
  return billable.length === 1 ? billable[0]! : null;
}


export const writeLabel: Record<string, string> = { "timesheet.moco_booked": "gebucht", "timesheet.moco_unbooked": "Buchung entfernt", "timesheet.moco_present": "stand schon drin / übernommen" };

/** e95f: Schreibprotokoll – jeder Schreibvorgang der Anwendung in Moco der letzten 14 Tage, mit Person und Einsatz. */
export async function mocoWriteLog(workspaceId: string, days = 14) {
  const { gte, inArray: inA } = await import("drizzle-orm");
  const since = new Date(Date.now() - days * 86400000);
  const rows = await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.workspaceId, workspaceId), inA(schema.auditEvents.action, Object.keys(writeLabel)), gte(schema.auditEvents.at, since)), orderBy: (t, { desc }) => desc(t.at), limit: 200 });
  const users = rows.length ? await db.query.users.findMany({ where: inA(schema.users.id, [...new Set(rows.map((r) => r.actorUserId).filter((x): x is string => !!x)), "-"]), columns: { id: true, displayName: true } }) : [];
  const engs = rows.length ? await db.query.engagements.findMany({ where: inA(schema.engagements.id, [...new Set(rows.map((r) => r.objectId))]), columns: { id: true, title: true } }) : [];
  return rows.map((r) => {
    const c = (r.changes ?? {}) as Record<string, unknown>;
    return { at: r.at, who: users.find((u) => u.id === r.actorUserId)?.displayName ?? "System", what: writeLabel[r.action] ?? r.action, engagementId: r.objectId, title: engs.find((e) => e.id === r.objectId)?.title ?? "?", month: String(c.monat ?? ""), detail: [c.tage != null ? `${c.tage} Tage` : null, c.stunden != null ? `${c.stunden} h` : null, c.entfernt != null ? `${c.entfernt} entfernt` : null].filter(Boolean).join(" · ") };
  });
}

/** e113: Abgleich von Hand (Backoffice) – derselbe Lauf wie täglich. */
export async function runBillingCheck(actor: Actor, deps: Deps = {}): Promise<{ abgerechnet: number; note: string | null }> {
  if (!(await isBackoffice(actor)) && !hasRole(actor, "CEO")) throw new ForbiddenError("Den Abgleich startet das Backoffice.");
  if (!deps.client && !mocoEnabled()) throw new ValidationError("Die Moco-Anbindung ist nicht eingeschaltet.");
  const r = await syncMocoHours(actor.workspaceId, deps);
  return { abgerechnet: r.abgerechnet, note: (await loadTsSettings(actor.workspaceId)).invoices?.note ?? null };
}

/** e118: Umsatz je Person sofort aus Moco laden (Geschäftsführung, Backoffice) – derselbe Lauf wie täglich. */
export async function runRevenueSync(actor: Actor, deps: Deps = {}): Promise<{ ok: boolean; note: string | null }> {
  if (!hasRole(actor, "CEO") && !(await isBackoffice(actor))) throw new ForbiddenError("Den Abgleich startet die Geschäftsführung oder das Backoffice.");
  if (!deps.client && !mocoEnabled()) throw new ValidationError("Die Moco-Anbindung ist nicht eingeschaltet.");
  const { loadRevenueNow } = await import("@/modules/teamlead/revenue");
  const job = loadRevenueNow(actor.workspaceId, deps.client ?? getMocoClient(), todayIso());
  // im Hintergrund – der erste Lauf holt das ganze Jahr und dauert länger als eine Seitenanfrage warten sollte
  if (deps.client) await job;
  else void job;
  return { ok: true, note: null };
}

import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import { isBackoffice } from "@/modules/conversion/profile";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { loadReceivables, syncReceivables } from "@/modules/moco/receivables";
import { billingDoneAt } from "@/modules/timesheets/billing";
import { engagementsDueIn, previousMonth, workdayAfter } from "@/modules/timesheets/service";
import { addWorkdays, todayIso } from "@/modules/work/calendar";

/**
 * e181 EINE QUELLE für die drei Kennzahlen des Backoffice – sichtbar für das Team Backoffice und die Geschäftsführung:
 *
 *  1. TIMESHEETS EINGEREICHT, je Monat (laufender und die zwei davor). Soll = jeder Einsatz, der im Monat lief, Freelancer
 *     wie Interne (dieselbe Regel wie die Monatstafel). Ist = Einsätze, für die ein Timesheet hochgeladen ist.
 *  2. RECHNUNG INNERHALB VON 3 ARBEITSTAGEN nach Eingang des Timesheets, je Abrechnungsmonat. Eingang ist das Hochladen
 *     der geltenden Fassung (eine korrigierte Fassung beginnt die Frist neu). „Abgerechnet“ ist der Zeitpunkt aus der
 *     Monatstafel: das Rechnungsdatum aus Moco bzw. der Haken von Hand; im Gutschriftverfahren der Tag, an dem das
 *     Timesheet im Kundenportal eingereicht wurde („Gutschrift ausgelöst“, eine Regel: timesheets/billing.ts). Pünktlich = abgerechnet spätestens am dritten Arbeitstag danach (Feiertage NRW). Gezählt
 *     werden Timesheets, deren Frist abgelaufen ist oder die schon abgerechnet sind; noch laufende Fristen und
 *     Timesheets in Klärung mit dem Kunden zählen nicht in die Quote.
 *  3. AUSSTEHENDE FORDERUNGEN je Rechnungsmonat aus den offenen Rechnungen in Moco (letzter Abruf).
 *
 * Einkaufssätze und Marge kommen hier nicht vor.
 */

export const RECHNUNG_FRIST_ARBEITSTAGE = 3;

export async function canSeeBackofficeKpis(actor: Actor): Promise<boolean> {
  return hasRole(actor, "CEO") || (await isBackoffice(actor));
}

export type KpiLine = { engagementId: string; person: string; kind: "INTERN" | "FREELANCER"; accountName: string };
export type TimesheetMonth = { month: string; current: boolean; /** bis wann die Timesheets des Monats da sein sollen */ due: string; expected: number; received: number; share: number | null; missing: KpiLine[] };
export type InvoiceState = "PUENKTLICH" | "VERSPAETET" | "UEBERFAELLIG" | "IN_FRIST" | "KLAERUNG";
export type InvoiceCase = KpiLine & { received: string; due: string; billed: string | null; state: InvoiceState; /** das Timesheet ist hochgeladen, aber noch nicht bestätigt */ unconfirmed: boolean; /** Arbeitstage über der Frist (abgerechnet: bis zur Rechnung, sonst bis heute) */ daysLate: number };
export type InvoiceMonth = { month: string; sheets: number; counted: number; onTime: number; share: number | null; late: InvoiceCase[]; overdue: InvoiceCase[]; pending: number; clarify: number };
export type ReceivableMonth = { month: string; count: number; open: number; overdueCount: number; overdueOpen: number };
export type ReceivableLine = { id: number; identifier: string; title: string; customer: string | null; date: string; dueDate: string | null; open: number; daysOverdue: number };
export type Receivables = { fetchedAt: Date | null; ok: boolean; note: string | null; total: number; count: number; overdueTotal: number; overdueCount: number; months: ReceivableMonth[]; overdue: ReceivableLine[]; currencies: string[] };

const berlinDay = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
const share = (a: number, b: number) => (b > 0 ? a / b : null);

/** Arbeitstage von `from` (ausschließlich) bis `to` (einschließlich); 0, wenn `to` nicht nach `from` liegt. */
function workdaysBetween(from: string, to: string): number {
  let n = 0;
  for (let d = from; d < to && n < 400; n++) d = addWorkdays(d, 1);
  return n;
}

/** Stand einer Rechnung zum Timesheet – reine Regel, ohne Datenbank. */
export function rechnungsStand(p: { received: string; billed: string | null; clarify: boolean }, today: string): { state: InvoiceState; due: string; daysLate: number } {
  const due = addWorkdays(p.received, RECHNUNG_FRIST_ARBEITSTAGE);
  if (p.billed) return p.billed <= due ? { state: "PUENKTLICH", due, daysLate: 0 } : { state: "VERSPAETET", due, daysLate: workdaysBetween(due, p.billed) };
  if (p.clarify) return { state: "KLAERUNG", due, daysLate: 0 };
  return today <= due ? { state: "IN_FRIST", due, daysLate: 0 } : { state: "UEBERFAELLIG", due, daysLate: workdaysBetween(due, today) };
}

type OpenInvoice = { id: number; identifier: string; title: string; date: string; dueDate: string | null; status: string; gross: number; paid: number; customerId: number | null; currency: string | null };

/** Offene Forderungen je Rechnungsmonat – reine Rechnung aus dem letzten Abruf. */
export function forderungenJeMonat(invoices: OpenInvoice[], today: string, customers: Map<number, string> = new Map()): Pick<Receivables, "total" | "count" | "overdueTotal" | "overdueCount" | "months" | "overdue" | "currencies"> {
  const months = new Map<string, ReceivableMonth>();
  const overdue: ReceivableLine[] = [];
  let total = 0;
  let overdueTotal = 0;
  let count = 0;
  for (const i of invoices) {
    // eine Gutschrift (negativer Betrag) mindert die Forderungen; eine überzahlte Rechnung ist nicht offen
    const open = i.gross < 0 ? Math.round(i.gross * 100) / 100 : Math.max(0, Math.round((i.gross - i.paid) * 100) / 100);
    if (open === 0) continue;
    const isOverdue = open > 0 && (i.status === "overdue" || (!!i.dueDate && i.dueDate < today));
    const m = months.get(i.date.slice(0, 7)) ?? { month: i.date.slice(0, 7), count: 0, open: 0, overdueCount: 0, overdueOpen: 0 };
    m.count++;
    m.open += open;
    count++;
    total += open;
    if (isOverdue) {
      m.overdueCount++;
      m.overdueOpen += open;
      overdueTotal += open;
      overdue.push({ id: i.id, identifier: i.identifier, title: i.title, customer: i.customerId != null ? customers.get(i.customerId) ?? null : null, date: i.date, dueDate: i.dueDate, open, daysOverdue: i.dueDate && i.dueDate < today ? Math.round((Date.parse(today) - Date.parse(i.dueDate)) / 86400000) : 0 });
    }
    months.set(m.month, m);
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    total: round(total), count, overdueTotal: round(overdueTotal), overdueCount: overdue.length,
    months: [...months.values()].map((m) => ({ ...m, open: round(m.open), overdueOpen: round(m.overdueOpen) })).sort((a, b) => b.month.localeCompare(a.month)),
    overdue: overdue.sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999")),
    currencies: [...new Set(invoices.map((i) => i.currency).filter((c): c is string => !!c))].sort(),
  };
}

export type BackofficeKpis = { today: string; timesheets: TimesheetMonth[]; invoices: InvoiceMonth[]; receivables: Receivables };

export async function backofficeKpis(actor: Actor, today = todayIso()): Promise<BackofficeKpis> {
  if (!(await canSeeBackofficeKpis(actor))) throw new ForbiddenError("Die Backoffice-Kennzahlen sehen das Backoffice und die Geschäftsführung.");
  const ws = actor.workspaceId;
  const current = today.slice(0, 7);
  const months = [current, previousMonth(today), previousMonth(`${previousMonth(today)}-15`)];
  const due = await Promise.all(months.map((m) => engagementsDueIn(ws, m)));
  const ids = [...new Set(due.flat().map((e) => e.id))];
  const all = due.flat();
  const [sheets, accounts, freelancers, users, snapshot] = await Promise.all([
    ids.length ? db.query.timesheets.findMany({ where: and(inArray(schema.timesheets.engagementId, ids), inArray(schema.timesheets.month, months)), columns: { id: true, engagementId: true, month: true, status: true, uploadedAt: true, billedAt: true, creditRequestedAt: true } }) : [],
    ids.length ? db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(all.map((e) => e.accountId))]), columns: { id: true, name: true } }) : [],
    ids.length ? db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, [...new Set(all.map((e) => e.freelancerId).filter((x): x is string => !!x)), "-"]), columns: { id: true, displayName: true } }) : [],
    ids.length ? db.query.users.findMany({ where: inArray(schema.users.id, [...new Set(all.map((e) => e.internalUserId).filter((x): x is string => !!x)), "-"]), columns: { id: true, displayName: true } }) : [],
    loadReceivables(ws),
  ]);
  const an = new Map(accounts.map((a) => [a.id, a.name]));
  const fn = new Map(freelancers.map((f) => [f.id, f.displayName]));
  const un = new Map(users.map((u) => [u.id, u.displayName]));
  const line = (e: (typeof all)[number]): KpiLine => ({ engagementId: e.id, person: e.freelancerId ? fn.get(e.freelancerId) ?? e.title : e.internalUserId ? un.get(e.internalUserId) ?? e.title : e.title, kind: e.freelancerId ? "FREELANCER" : "INTERN", accountName: an.get(e.accountId) ?? "?" });
  const byName = (a: KpiLine, b: KpiLine) => a.person.localeCompare(b.person, "de") || a.accountName.localeCompare(b.accountName, "de");

  const timesheets: TimesheetMonth[] = months.map((month, k) => {
    const engs = due[k]!;
    const have = new Set(sheets.filter((t) => t.month === month).map((t) => t.engagementId));
    const missing = engs.filter((e) => !have.has(e.id)).map(line).sort(byName);
    return { month, current: month === current, due: workdayAfter(month, 3), expected: engs.length, received: engs.length - missing.length, share: share(engs.length - missing.length, engs.length), missing };
  });

  const invoices: InvoiceMonth[] = months.map((month, k) => {
    const engs = new Map(due[k]!.map((e) => [e.id, e]));
    const cases: InvoiceCase[] = sheets.filter((t) => t.month === month && engs.has(t.engagementId)).map((t) => {
      const received = berlinDay(t.uploadedAt);
      const doneAt = billingDoneAt(t); // e189: Gutschriftverfahren – das Einreichen im Portal zählt
      const billed = doneAt ? berlinDay(doneAt) : null;
      return { ...line(engs.get(t.engagementId)!), received, billed, unconfirmed: t.status === "HOCHGELADEN", ...rechnungsStand({ received, billed, clarify: t.status === "KLAERUNG" }, today) };
    });
    const of = (s: InvoiceState) => cases.filter((c) => c.state === s);
    const counted = of("PUENKTLICH").length + of("VERSPAETET").length + of("UEBERFAELLIG").length;
    return { month, sheets: cases.length, counted, onTime: of("PUENKTLICH").length, share: share(of("PUENKTLICH").length, counted), late: of("VERSPAETET").sort(byName), overdue: of("UEBERFAELLIG").sort((a, b) => b.daysLate - a.daysLate || byName(a, b)), pending: of("IN_FRIST").length, clarify: of("KLAERUNG").length };
  });

  const open = snapshot?.invoices ?? [];
  const customerIds = [...new Set(open.map((i) => i.customerId).filter((x): x is number => x != null))];
  const customers = customerIds.length ? await db.query.accounts.findMany({ where: and(eq(schema.accounts.workspaceId, ws), inArray(schema.accounts.mocoCompanyId, customerIds)), columns: { mocoCompanyId: true, name: true } }) : [];
  // ein gescheiterter erster Abruf trägt keinen Zeitpunkt eines Stands (Epoche 0)
  const receivables: Receivables = { fetchedAt: snapshot && snapshot.fetchedAt.getTime() > 0 ? snapshot.fetchedAt : null, ok: snapshot?.ok ?? false, note: snapshot?.note ?? (snapshot ? null : "Noch kein Abruf aus Moco."), ...forderungenJeMonat(open, today, new Map(customers.map((c) => [c.mocoCompanyId!, c.name]))) };
  return { today, timesheets, invoices, receivables };
}

/** Offene Rechnungen jetzt aus Moco holen (Backoffice und Geschäftsführung). */
export async function refreshReceivables(actor: Actor, deps: Parameters<typeof syncReceivables>[1] = {}): Promise<{ ok: boolean; note: string | null; invoices: number }> {
  if (!(await canSeeBackofficeKpis(actor))) throw new ForbiddenError("Das können das Backoffice und die Geschäftsführung.");
  const r = await syncReceivables(actor.workspaceId, deps);
  await recordAudit(db, actor, "receivables.refreshed", "WORKSPACE", actor.workspaceId, { ok: r.ok, rechnungen: r.invoices });
  return r;
}

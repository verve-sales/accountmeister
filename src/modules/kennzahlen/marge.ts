import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import { periodOn } from "@/modules/engagements/service";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { engagementsDueIn, monthBounds, previousMonth } from "@/modules/timesheets/service";
import { todayIso } from "@/modules/work/calendar";
import { planumsatz } from "./planumsatz";

/**
 * e182 EINE QUELLE für die Monatsmarge der Freelancer – nur für die Geschäftsführung (Entscheidung: Marge sieht niemand
 * sonst); jeder Aufruf wird protokolliert.
 *
 * Je Freelancer-Einsatz, der im Monat lief (dieselbe Menge wie Monatstafel und „Timesheets eingereicht“):
 *  IST   = Stunden des Timesheets × Satz je Stunde, der im Monat galt. Umsatz mit dem Verkaufssatz, Einkauf mit dem
 *          Einkaufssatz, Marge = Umsatz − Einkauf. Bestätigte Timesheets zählen als Ist, noch nicht bestätigte stehen
 *          getrennt als „vorläufig“ (wie beim Ist-Umsatz). Ohne Einkaufssatz gibt es keine Marge – der Einsatz wird
 *          gezählt, damit es auffällt.
 *  SOLL  = Planstunden des Monats nach den Regeln des Planumsatzes (18 Tage je Person, Umfang, Restkontingent) × Sätze,
 *          anteilig für den Teil des Monats, in dem der Einsatz lief. Sätze gelten zum Stichtag des Monats (im
 *          laufenden Monat heute, sonst der Monatsletzte) – für Ist und Soll derselbe.
 *  KONTINGENT = vereinbarte Tage gesamt, davon verbraucht bis einschließlich dieses Monats, Rest.
 */

const H = 8;

export function canSeeMarge(actor: Actor): boolean {
  return hasRole(actor, "CEO");
}

export type MargeRow = {
  engagementId: string; freelancer: string; accountName: string;
  sheet: "BESTAETIGT" | "VORLAEUFIG" | "FEHLT";
  hours: number | null; vkHour: number | null; ekHour: number | null;
  revenue: number | null; cost: number | null; margin: number | null; marginShare: number | null;
  planHours: number | null; planRevenue: number | null; planCost: number | null; planMargin: number | null;
  /** Kontingent in Tagen: gesamt, verbraucht bis einschließlich Monat, Rest; null = kein Kontingent */
  quota: { total: number; used: number; left: number } | null;
};
export type MargeSum = { hours: number; revenue: number; cost: number; margin: number; marginShare: number | null; planHours: number; planRevenue: number; planMargin: number };
export type MargeMonth = { month: string; revenue: number; cost: number; margin: number; marginShare: number | null; sheets: number; missing: number };
export type Monatsmarge = {
  month: string; rows: MargeRow[];
  /** nur bestätigte Timesheets mit Einkaufssatz */
  confirmed: MargeSum;
  /** bestätigte und vorläufige zusammen */
  withProvisional: MargeSum;
  counts: { engagements: number; confirmed: number; provisional: number; missing: number; withoutEk: number; withoutVk: number };
  history: MargeMonth[];
};

const perHour = (v: string | null, unit: string) => (v == null ? null : Number(v) / (unit === "STUNDE" ? 1 : H));
const sheetHours = (t: { confirmedHours: string | null; readHours: string | null; statedHours: string | null }) => Number(t.confirmedHours ?? t.readHours ?? t.statedHours ?? 0) || 0;
const r2 = (n: number) => Math.round(n * 100) / 100;

type Basis = { e: { id: string; freelancerId: string | null; accountId: string; title: string; actualStart: string | null; plannedStart: string | null; actualEnd: string | null; plannedEnd: string | null }; hours: number | null; sheet: MargeRow["sheet"]; vkHour: number | null; ekHour: number | null };

/** Stichtag eines Monats für Satz und Soll: im laufenden Monat heute, sonst der letzte Tag des Monats. */
const refDay = (month: string, today: string) => (month === today.slice(0, 7) ? today : monthBounds(month).to);

/** Anteil des Monats, in dem der Einsatz lief (Kalendertage) – ein Einsatz, der mitten im Monat beginnt oder endet, plant nur anteilig. */
export function monatsAnteil(e: { actualStart: string | null; plannedStart: string | null; actualEnd: string | null; plannedEnd: string | null }, month: string): number {
  const { from, to } = monthBounds(month);
  const start = e.actualStart ?? e.plannedStart ?? from;
  const end = e.actualEnd ?? e.plannedEnd ?? to;
  const a = start > from ? start : from;
  const b = end < to ? end : to;
  if (b < a) return 0;
  const days = (x: string, y: string) => Math.round((Date.parse(y) - Date.parse(x)) / 86400000) + 1;
  return days(a, b) / days(from, to);
}

/** Ist-Grundlage eines Monats: Freelancer-Einsätze, ihr Timesheet und die Sätze, die am Stichtag des Monats galten. */
async function basis(workspaceId: string, month: string, ref: string): Promise<Basis[]> {
  const engs = (await engagementsDueIn(workspaceId, month)).filter((e) => !!e.freelancerId);
  if (!engs.length) return [];
  const ids = engs.map((e) => e.id);
  const [periods, sheets] = await Promise.all([
    db.query.engagementPeriods.findMany({ where: inArray(schema.engagementPeriods.engagementId, ids) }),
    db.query.timesheets.findMany({ where: and(inArray(schema.timesheets.engagementId, ids), eq(schema.timesheets.month, month)), columns: { engagementId: true, status: true, confirmedHours: true, readHours: true, statedHours: true } }),
  ]);
  return engs.map((e) => {
    const p = periodOn(periods.filter((x) => x.engagementId === e.id), ref);
    const t = sheets.find((x) => x.engagementId === e.id);
    return { e, hours: t ? sheetHours(t) : null, sheet: !t ? "FEHLT" : t.status === "BESTAETIGT" ? "BESTAETIGT" : "VORLAEUFIG", vkHour: p ? perHour(p.vk, p.rateUnit) : null, ekHour: p ? perHour(p.ek, p.rateUnit) : null };
  });
}

const ist = (b: Basis) => {
  const revenue = b.hours != null && b.vkHour != null ? b.hours * b.vkHour : null;
  const cost = b.hours != null && b.ekHour != null ? b.hours * b.ekHour : null;
  const margin = revenue != null && cost != null ? revenue - cost : null;
  return { revenue, cost, margin };
};

/** Summe über die gewählten Zeilen – Ist nur, wo es eine Marge gibt; Soll nur, wo ein Einkaufssatz für die Soll-Marge da ist. */
function sumOf(rows: MargeRow[], pick: (r: MargeRow) => boolean): MargeSum {
  const s = { hours: 0, revenue: 0, cost: 0, margin: 0, planHours: 0, planRevenue: 0, planMargin: 0 };
  for (const r of rows) {
    if (r.planHours != null && r.planRevenue != null && r.planMargin != null) {
      s.planHours += r.planHours;
      s.planRevenue += r.planRevenue;
      s.planMargin += r.planMargin;
    }
    if (!pick(r) || r.margin == null) continue;
    s.hours += r.hours ?? 0;
    s.revenue += r.revenue!;
    s.cost += r.cost!;
    s.margin += r.margin;
  }
  return { hours: r2(s.hours), revenue: s.revenue, cost: s.cost, margin: s.margin, marginShare: s.revenue > 0 ? s.margin / s.revenue : null, planHours: r2(s.planHours), planRevenue: s.planRevenue, planMargin: s.planMargin };
}

export async function monatsmarge(actor: Actor, month = previousMonth(), today = todayIso()): Promise<Monatsmarge> {
  if (!canSeeMarge(actor)) throw new ForbiddenError("Die Marge sieht nur die Geschäftsführung.");
  const ws = actor.workspaceId;
  const ref = refDay(month, today);
  const b = await basis(ws, month, ref);
  const ids = b.map((x) => x.e.id);
  const [plan, freelancers, accounts] = await Promise.all([
    planumsatz(ids, ref),
    ids.length ? db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, [...new Set(b.map((x) => x.e.freelancerId!))]), columns: { id: true, displayName: true } }) : [],
    ids.length ? db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(b.map((x) => x.e.accountId))]), columns: { id: true, name: true } }) : [],
  ]);
  const fn = new Map(freelancers.map((f) => [f.id, f.displayName]));
  const an = new Map(accounts.map((a) => [a.id, a.name]));
  const rows: MargeRow[] = b.map((x) => {
    const i = ist(x);
    const l = plan.get(x.e.id);
    // Soll anteilig für den Teil des Monats, in dem der Einsatz lief
    const part = monatsAnteil(x.e, month);
    const pRev = l ? Math.round(l.revenue * part) : null;
    const pCost = l?.cost == null ? null : Math.round(l.cost * part);
    const total = l?.input.scopeUnit === "TAGE_GESAMT" && l.input.scopeAmount ? l.input.scopeAmount : null;
    const used = total != null ? l!.input.usedDays + (x.hours ?? 0) / H : 0;
    return {
      engagementId: x.e.id, freelancer: fn.get(x.e.freelancerId!) ?? x.e.title, accountName: an.get(x.e.accountId) ?? "?", sheet: x.sheet,
      hours: x.hours, vkHour: x.vkHour, ekHour: x.ekHour,
      revenue: i.revenue == null ? null : Math.round(i.revenue), cost: i.cost == null ? null : Math.round(i.cost), margin: i.revenue == null || i.cost == null ? null : Math.round(i.revenue) - Math.round(i.cost), marginShare: i.margin != null && i.revenue ? i.margin / i.revenue : null,
      planHours: l ? r2(l.days * H * part) : null, planRevenue: pRev, planCost: pCost, planMargin: pRev != null && pCost != null ? pRev - pCost : null,
      quota: total != null ? { total, used: r2(used), left: r2(Math.max(0, total - used)) } : null,
    };
  }).sort((a, c) => a.freelancer.localeCompare(c.freelancer, "de") || a.accountName.localeCompare(c.accountName, "de"));

  const confirmed = sumOf(rows, (r) => r.sheet === "BESTAETIGT");
  const withProvisional = sumOf(rows, (r) => r.sheet !== "FEHLT");
  // Verlauf: sechs Monate bis zum gewählten, nur Ist (bestätigt und vorläufig zusammen) – gerundet je Zeile wie oben
  const months = [month];
  for (let k = 0; k < 5; k++) months.push(previousMonth(`${months.at(-1)}-15`));
  const history: MargeMonth[] = [{ month, revenue: withProvisional.revenue, cost: withProvisional.cost, margin: withProvisional.margin, marginShare: withProvisional.marginShare, sheets: rows.filter((r) => r.sheet !== "FEHLT").length, missing: rows.filter((r) => r.sheet === "FEHLT").length }];
  for (const m of months.slice(1)) {
    const bb = await basis(ws, m, refDay(m, today));
    let revenue = 0, cost = 0;
    for (const x of bb) {
      const i = ist(x);
      if (i.revenue == null || i.cost == null) continue;
      revenue += Math.round(i.revenue);
      cost += Math.round(i.cost);
    }
    history.push({ month: m, revenue, cost, margin: revenue - cost, marginShare: revenue > 0 ? (revenue - cost) / revenue : null, sheets: bb.filter((x) => x.sheet !== "FEHLT").length, missing: bb.filter((x) => x.sheet === "FEHLT").length });
  }
  await recordAudit(db, actor, "report.margin_viewed", "WORKSPACE", ws, { monat: month });
  return {
    month, rows,
    confirmed, withProvisional,
    counts: { engagements: rows.length, confirmed: rows.filter((r) => r.sheet === "BESTAETIGT" && r.margin != null).length, provisional: rows.filter((r) => r.sheet === "VORLAEUFIG").length, missing: rows.filter((r) => r.sheet === "FEHLT").length, withoutEk: rows.filter((r) => r.ekHour == null).length, withoutVk: rows.filter((r) => r.vkHour == null).length },
    history,
  };
}

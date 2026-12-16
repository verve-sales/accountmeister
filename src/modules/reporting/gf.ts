import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError } from "@/lib/errors";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { recordAudit } from "@/modules/audit/audit";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { RENEWAL_DECIDED, STARTED as STARTED_RO } from "@/modules/kennzahlen/regeln";
import { istUmsatz, planumsatz, vormonat } from "@/modules/kennzahlen/planumsatz";
import { isOverdueEngagement } from "@/modules/engagements/service";

/**
 * e151 Auswertung der Geschäftsführung: Umsatz und Marge je Kunde, auslaufender Umsatz je Monat, Auslastung der Internen.
 * Nur für die Geschäftsführung (Entscheidung: Marge sieht niemand sonst). Gerechnet wird aus den laufenden Einsätzen und
 * ihren geltenden Sätzen nach den Regeln des Planumsatzes (kennzahlen/planumsatz: höchstens 18 Tage je Person, anteilig
 * nach Umfang, begrenzt durch das Restkontingent). Marge = Verkauf − Einkauf, nur wo ein Einkaufssatz
 * hinterlegt ist (Freelancer); Interne haben keinen Einkaufssatz und stehen ohne Marge. Jeder Aufruf wird protokolliert.
 */

const STARTED: readonly string[] = STARTED_RO;

export type CustomerLine = { accountId: string; accountName: string; engagements: number; freelancers: number; internals: number; revenue: number; freelancerRevenue: number; cost: number; margin: number | null; marginShare: number | null; withoutEk: number };
export type ExpiryMonth = { month: string; undecided: number; decided: number; count: number };
export type InternalLine = { userId: string; name: string; running: { accountName: string; end: string | null }[]; lastEnd: string | null };

export function canSeeGfReport(actor: Actor): boolean {
  return hasRole(actor, "CEO");
}

export async function gfReport(actor: Actor) {
  if (!canSeeGfReport(actor)) throw new ForbiddenError("Die Auswertung mit Marge sieht nur die Geschäftsführung.");
  const today = todayIso();
  const engs = await db.query.engagements.findMany({ where: eq(schema.engagements.workspaceId, actor.workspaceId) });
  // e180: dieselbe Menge wie die Kachel „Planumsatz“ – gestartet und das Ende nicht überschritten
  const running = engs.filter((e) => STARTED.includes(e.status) && !isOverdueEngagement(e, today));
  const ids = running.map((e) => e.id);
  const [accounts, renewals, users] = await Promise.all([
    engs.length ? db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(engs.map((e) => e.accountId))]), columns: { id: true, name: true } }) : [],
    ids.length ? db.query.renewalDecisions.findMany({ where: inArray(schema.renewalDecisions.engagementId, ids), columns: { engagementId: true, status: true, createdAt: true } }) : [],
    db.query.users.findMany({ where: and(eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true, displayName: true } }),
  ]);
  const an = new Map(accounts.map((a) => [a.id, a.name]));
  // e180: dieselbe Rechnung und dieselbe Menge wie die Kachel auf dem Start – Planumsatz und Planeinkauf je Einsatz
  const plan = await planumsatz(ids, today);
  const rate = (engId: string) => {
    const l = plan.get(engId);
    return l ? { vk: l.revenue, ek: l.cost } : null;
  };

  // Umsatz und Marge je Kunde
  const byAcc = new Map<string, CustomerLine>();
  for (const e of running) {
    const r = rate(e.id);
    const l = byAcc.get(e.accountId) ?? { accountId: e.accountId, accountName: an.get(e.accountId) ?? "?", engagements: 0, freelancers: 0, internals: 0, revenue: 0, freelancerRevenue: 0, cost: 0, margin: null, marginShare: null, withoutEk: 0 };
    l.engagements++;
    if (e.freelancerId) l.freelancers++;
    else l.internals++;
    if (r) {
      l.revenue += r.vk;
      if (e.freelancerId) {
        if (r.ek != null) { l.freelancerRevenue += r.vk; l.cost += r.ek; } else l.withoutEk++;
      }
    }
    byAcc.set(e.accountId, l);
  }
  const customers = [...byAcc.values()].map((l) => ({ ...l, revenue: Math.round(l.revenue), freelancerRevenue: Math.round(l.freelancerRevenue), cost: Math.round(l.cost), margin: l.freelancerRevenue > 0 ? Math.round(l.freelancerRevenue - l.cost) : null, marginShare: l.freelancerRevenue > 0 ? (l.freelancerRevenue - l.cost) / l.freelancerRevenue : null })).sort((a, b) => b.revenue - a.revenue);
  const sum = (f: (l: CustomerLine) => number) => customers.reduce((n, l) => n + f(l), 0);
  // die Gesamtsumme aus den ungerundeten Einsatzwerten – so zeigt sie denselben Betrag wie die Kachel auf dem Start
  const planTotal = Math.round([...plan.values()].reduce((n, l) => n + l.revenue, 0));
  const totals = { revenue: planTotal, freelancerRevenue: sum((l) => l.freelancerRevenue), cost: sum((l) => l.cost), margin: sum((l) => l.margin ?? 0), withoutEk: sum((l) => l.withoutEk), engagements: sum((l) => l.engagements) };

  // Auslaufender Umsatz der nächsten sechs Monate
  const lastRenewal = (id: string) => renewals.filter((r) => r.engagementId === id).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]?.status ?? null;
  const months: ExpiryMonth[] = [];
  for (let i = 0; i < 6; i++) {
    const d = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + i, 1));
    months.push({ month: d.toISOString().slice(0, 7), undecided: 0, decided: 0, count: 0 });
  }
  for (const e of running) {
    const m = months.find((x) => x.month === (e.plannedEnd ?? "").slice(0, 7));
    const r = rate(e.id);
    if (!m || !r || (e.plannedEnd ?? "") < today) continue;
    m.count++;
    if ((RENEWAL_DECIDED as readonly string[]).includes(lastRenewal(e.id) ?? "")) m.decided += r.vk; else m.undecided += r.vk;
  }

  // Auslastung der Internen: wer läuft, wer hatte in den letzten zwölf Monaten einen Einsatz und läuft nicht mehr
  const yearAgo = plusDaysIso(today, -365);
  const un = new Map(users.map((u) => [u.id, u.displayName]));
  const internalIds = [...new Set(engs.filter((e) => e.internalUserId && un.has(e.internalUserId) && (STARTED.includes(e.status) || e.status === "GEPLANT" || (e.actualEnd ?? e.plannedEnd ?? "") >= yearAgo)).map((e) => e.internalUserId!))];
  const internals: InternalLine[] = internalIds.map((uid) => {
    const mine = engs.filter((e) => e.internalUserId === uid);
    const run = mine.filter((e) => STARTED.includes(e.status));
    return { userId: uid, name: un.get(uid) ?? "?", running: run.map((e) => ({ accountName: an.get(e.accountId) ?? "?", end: e.plannedEnd })), lastEnd: run.length ? null : mine.map((e) => e.actualEnd ?? e.plannedEnd).filter((x): x is string => !!x).sort().at(-1) ?? null };
  }).sort((a, b) => a.running.length - b.running.length || a.name.localeCompare(b.name, "de"));

  await recordAudit(db, actor, "report.gf_viewed", "WORKSPACE", actor.workspaceId, {});
  const actual = await istUmsatz(actor.workspaceId, vormonat(today));
  return { today, actual, customers, totals: { ...totals, marginShare: totals.freelancerRevenue > 0 ? totals.margin / totals.freelancerRevenue : null }, months: months.map((m) => ({ ...m, undecided: Math.round(m.undecided), decided: Math.round(m.decided) })), internals, utilization: internals.length ? internals.filter((i) => i.running.length > 0).length / internals.length : null };
}

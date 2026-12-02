import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { db, schema } from "@/db/client";
import type { Actor } from "@/modules/identity/actor";
import type { MocoActivity, MocoTimeClient } from "@/modules/moco/client";
import { currentPeriod } from "@/modules/engagements/service";
import { manageableUserIds } from "@/modules/ratecard/service";
import { loadTsSettings, monthBounds, saveTsSettings } from "@/modules/timesheets/service";

/**
 * e117: Geleisteter Netto-Umsatz je interner Person im laufenden Geschäftsjahr (Kalenderjahr): abrechenbare Stunden laut
 * Moco-Zeiterfassung × Verkaufssatz – je Zeiteintrag mit dem Satz seines Projekts (mehrere Projekte mit unterschiedlichen
 * Sätzen im Jahr werden einzeln gerechnet). Satz aus Moco; fehlt er, der am Tag gültige VK des Einsatzes (Tagessatz ÷ 8).
 * Stunden ohne ermittelbaren Satz zählen nicht in den Umsatz und werden getrennt ausgewiesen.
 *
 * Sichtbarkeit wie beim Ratecard-Level: Teamleitung nur für die Mitglieder ihrer Teams (keine anderen Teamleitungen,
 * nicht sich selbst), Geschäftsführung für alle. Kein Einkauf, keine Marge.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Monatssummen aus Zeiteinträgen bilden und speichern (ersetzt die genannten Monate vollständig). */
export async function storeRevenue(workspaceId: string, acts: MocoActivity[], months: string[]): Promise<number> {
  if (!months.length) return 0;
  const users = (await db.query.users.findMany({ where: eq(schema.users.workspaceId, workspaceId), columns: { id: true, mocoUserId: true } })).filter((u) => u.mocoUserId != null);
  const byMoco = new Map(users.map((u) => [u.mocoUserId!, u.id]));
  // Rückfall-Satz: VK des Einsatzes der Person zum Moco-Projekt
  const engs = await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, workspaceId), inArray(schema.engagements.internalUserId, users.map((u) => u.id).concat("-"))), columns: { id: true, internalUserId: true, mocoProjectId: true } });
  const withProject = engs.filter((e) => e.mocoProjectId != null);
  const periods = withProject.length ? await db.query.engagementPeriods.findMany({ where: inArray(schema.engagementPeriods.engagementId, withProject.map((e) => e.id)) }) : [];
  // je Projekt der Person der Satz, der am Tag des Eintrags galt (Konditionen können sich im Jahr ändern)
  const fallbackRate = (userId: string, projectId: number | null, date: string): number => {
    const e = withProject.filter((x) => x.internalUserId === userId && x.mocoProjectId === projectId);
    if (!e.length) return 0;
    const mine = periods.filter((x) => e.some((y) => y.id === x.engagementId) && !x.supersededById && x.vk);
    const valid = mine.filter((x) => x.validFrom <= date && (!x.validTo || x.validTo >= date));
    const p = currentPeriod(valid.length ? valid : mine.filter((x) => x.validFrom <= date)) ?? currentPeriod(mine);
    return p?.vk ? (p.rateUnit === "STUNDE" ? Number(p.vk) : Number(p.vk) / 8) : 0;
  };
  const sums = new Map<string, { userId: string; month: string; hours: number; revenue: number; unpriced: number }>();
  for (const a of acts) {
    if (a.billable === false || !a.userId || !(a.hours > 0)) continue;
    const userId = byMoco.get(a.userId);
    const month = a.date.slice(0, 7);
    if (!userId || !months.includes(month)) continue;
    const key = `${userId}|${month}`;
    const s = sums.get(key) ?? { userId, month, hours: 0, revenue: 0, unpriced: 0 };
    const rate = a.hourlyRate && a.hourlyRate > 0 ? a.hourlyRate : fallbackRate(userId, a.projectId, a.date);
    s.hours += a.hours;
    if (rate > 0) s.revenue += a.hours * rate;
    else s.unpriced += a.hours;
    sums.set(key, s);
  }
  await db.transaction(async (tx) => {
    await tx.delete(schema.userRevenueMonths).where(and(eq(schema.userRevenueMonths.workspaceId, workspaceId), inArray(schema.userRevenueMonths.month, months)));
    const rows = [...sums.values()];
    if (rows.length) await tx.insert(schema.userRevenueMonths).values(rows.map((s) => ({ workspaceId, userId: s.userId, month: s.month, hours: round2(s.hours), revenue: round2(s.revenue), unpricedHours: round2(s.unpriced) })));
  });
  return sums.size;
}

/**
 * Täglicher Lauf: die zuletzt geholten Monate (aus dem Stundenabgleich) neu rechnen; frühere Monate des laufenden Jahres
 * einmalig aus Moco nachladen (danach ändern sie sich praktisch nicht mehr).
 */
export async function syncRevenue(workspaceId: string, client: MocoTimeClient, recentActs: MocoActivity[], recentMonths: string[], today: string): Promise<{ monate: number; personen: number }> {
  const year = today.slice(0, 4);
  const thisMonth = today.slice(0, 7);
  const all: string[] = [];
  for (let m = 1; m <= 12; m++) {
    const k = `${year}-${String(m).padStart(2, "0")}`;
    if (k <= thisMonth) all.push(k);
  }
  const done = new Set((await loadTsSettings(workspaceId)).revenueMonths ?? []);
  const older = all.filter((m) => !recentMonths.includes(m) && !done.has(m));
  // zuerst die jüngsten Monate (liegen schon vor) – dann steht sofort etwas da; ältere Monate einzeln, Fortschritt je Monat
  const recent = recentMonths.filter((m) => m.startsWith(year));
  await storeRevenue(workspaceId, recentActs, recent);
  let n = 0;
  for (const m of [...older].reverse()) {
    const { from, to } = monthBounds(m);
    await storeRevenue(workspaceId, await client.activities({ from, to }), [m]);
    done.add(m);
    n++;
    await saveTsSettings(workspaceId, (s) => ({ ...s, revenueMonths: [...done].filter((x) => x.startsWith(year)).sort(), revenueSync: { at: new Date().toISOString(), ok: true, note: `lädt noch: ${n} von ${older.length} früheren Monaten` } }));
  }
  const personen = new Set((await db.query.userRevenueMonths.findMany({ where: and(eq(schema.userRevenueMonths.workspaceId, workspaceId), gte(schema.userRevenueMonths.month, `${year}-01`)), columns: { userId: true } })).map((x) => x.userId)).size;
  return { monate: n + recent.length, personen };
}

export type PersonRevenue = { year: string; revenue: number; hours: number; unpricedHours: number; through: string | null };

/** Umsatz des laufenden Jahres für die Personen, die der Akteur sehen darf (andere fehlen in der Antwort). */
export async function revenueFor(actor: Actor, userIds: string[], today: string): Promise<Map<string, PersonRevenue>> {
  const allowed = await manageableUserIds(actor);
  const ids = userIds.filter((id) => allowed.has(id));
  const out = new Map<string, PersonRevenue>();
  if (!ids.length) return out;
  const year = today.slice(0, 4);
  const rows = await db.query.userRevenueMonths.findMany({ where: and(inArray(schema.userRevenueMonths.userId, ids), gte(schema.userRevenueMonths.month, `${year}-01`), lte(schema.userRevenueMonths.month, `${year}-12`)) });
  for (const id of ids) {
    const mine = rows.filter((r) => r.userId === id);
    out.set(id, { year, revenue: round2(mine.reduce((s, r) => s + r.revenue, 0)), hours: round2(mine.reduce((s, r) => s + r.hours, 0)), unpricedHours: round2(mine.reduce((s, r) => s + r.unpricedHours, 0)), through: mine.map((r) => r.month).sort().at(-1) ?? null });
  }
  return out;
}

/**
 * e119: Umsatz eigenständig laden (Knopf in „Mein Team“) – holt die letzten drei Monate selbst und lädt frühere nach.
 * Läuft im Hintergrund; der Stand steht in den Einstellungen (revenueSync) und wird auf der Seite angezeigt.
 */
export async function loadRevenueNow(workspaceId: string, client: MocoTimeClient, today: string): Promise<void> {
  const prev = (m: string) => { const [y, mm] = m.split("-").map(Number); return mm === 1 ? `${y! - 1}-12` : `${y}-${String(mm! - 1).padStart(2, "0")}`; };
  const cur = today.slice(0, 7);
  const months = [prev(prev(cur)), prev(cur), cur];
  await saveTsSettings(workspaceId, (s) => ({ ...s, revenueSync: { at: new Date().toISOString(), ok: true, note: "lädt gerade aus Moco …" } }));
  try {
    const acts = await client.activities({ from: monthBounds(months[0]!).from, to: monthBounds(cur).to });
    const r = await syncRevenue(workspaceId, client, acts, months, today);
    await saveTsSettings(workspaceId, (s) => ({ ...s, revenueSync: { at: new Date().toISOString(), ok: true, note: r.personen ? null : `Moco lieferte ${acts.length} Zeiteinträge, aber keine abrechenbaren Stunden für interne Personen mit Moco-Verknüpfung.` } }));
  } catch (e) {
    console.error("Umsatz je Person (von Hand)", (e as Error).message);
    await saveTsSettings(workspaceId, (s) => ({ ...s, revenueSync: { at: new Date().toISOString(), ok: false, note: (e as Error).message.slice(0, 200) } })).catch(() => undefined);
  }
}

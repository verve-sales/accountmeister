import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { db, schema } from "@/db/client";
import type { Actor } from "@/modules/identity/actor";
import { isInternalMocoCompany, type MocoActivity, type MocoClient, type MocoTimeClient } from "@/modules/moco/client";
import { currentPeriod } from "@/modules/engagements/service";
import { PITCH_REQUIRED_FROM, pitchesForCredits } from "@/modules/credits/pitches";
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

/** e123: internes Projekt, das Credits bringt – Name beginnt mit „[Credit]“ (Groß-/Kleinschreibung egal). */
export function isCreditProject(name: string | null | undefined): boolean {
  return !!name && /^\s*\[credit\]/i.test(name);
}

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
  // e123: Stunden auf internen [Credit]-Projekten (eigene Firma als Kunde, Name beginnt mit „[Credit]“)
  const credit = new Map<string, { userId: string; month: string; projectId: number; name: string; hours: number }>();
  for (const a of acts) {
    if (!a.userId || !(a.hours > 0)) continue;
    const userId = byMoco.get(a.userId);
    const month = a.date.slice(0, 7);
    if (!userId || !months.includes(month)) continue;
    if (isInternalMocoCompany(a.customerName)) {
      if (a.projectId && isCreditProject(a.projectName)) {
        const k = `${userId}|${month}|${a.projectId}`;
        const c = credit.get(k) ?? { userId, month, projectId: a.projectId, name: a.projectName!, hours: 0 };
        c.hours += a.hours;
        credit.set(k, c);
      }
      continue; // interne Projekte sind kein Umsatz und keine Fakturatage
    }
    if (a.billable === false) continue;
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
    await tx.delete(schema.userCreditHours).where(and(eq(schema.userCreditHours.workspaceId, workspaceId), inArray(schema.userCreditHours.month, months)));
    const cr = [...credit.values()];
    if (cr.length) await tx.insert(schema.userCreditHours).values(cr.map((c) => ({ workspaceId, userId: c.userId, month: c.month, mocoProjectId: c.projectId, projectName: c.name, hours: round2(c.hours) })));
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
  // e184: Im Januar steht die Vorjahressicht noch da – Dezember-Stunden werden nachgebucht, deshalb lädt der Januar das Vorjahr mit
  const years = creditYears(today);
  const inYears = (m: string) => years.some((y) => m.startsWith(y));
  const all: string[] = [];
  for (const y of [...years].sort()) for (let m = 1; m <= 12; m++) {
    const k = `${y}-${String(m).padStart(2, "0")}`;
    if (k <= thisMonth) all.push(k);
  }
  // e161: Frühere Monate ändern sich doch – Stunden werden nachgebucht, ein Projekt wird erst später zum [Credit]-Projekt,
  // eine Person erst später mit Moco verknüpft. Deshalb werden sie nicht nur einmal geladen, sondern jede Woche neu
  // (und einmal sofort nach diesem Stand, Stand 3). Bricht ein Lauf ab, setzt der nächste dort fort.
  const st = await loadTsSettings(workspaceId);
  const age = st.revenueFullAt ? (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${st.revenueFullAt}T00:00:00Z`)) / 86_400_000 : Infinity;
  const fresh = st.revenueVersion === REVENUE_VERSION && (age < REVENUE_RELOAD_DAYS || !st.revenueFullAt);
  const restart = st.revenueVersion !== REVENUE_VERSION || (!!st.revenueFullAt && age >= REVENUE_RELOAD_DAYS);
  const done = new Set(fresh && !restart ? st.revenueMonths ?? [] : []);
  if (restart) await saveTsSettings(workspaceId, (s) => { const { revenueFullAt: _alt, ...rest } = s; void _alt; return { ...rest, revenueMonths: [], revenueVersion: REVENUE_VERSION }; });
  await syncCreditBudgets(workspaceId, client).catch((e) => console.error("Credit-Budgets", (e as Error).message));
  const older = all.filter((m) => !recentMonths.includes(m) && !done.has(m));
  // zuerst die jüngsten Monate (liegen schon vor) – dann steht sofort etwas da; ältere Monate einzeln, Fortschritt je Monat
  const recent = recentMonths.filter(inYears);
  await storeRevenue(workspaceId, recentActs, recent);
  let n = 0;
  for (const m of [...older].reverse()) {
    const { from, to } = monthBounds(m);
    await storeRevenue(workspaceId, await client.activities({ from, to }), [m]);
    done.add(m);
    n++;
    await saveTsSettings(workspaceId, (s) => ({ ...s, revenueMonths: [...done].filter(inYears).sort(), revenueSync: { at: new Date().toISOString(), ok: true, note: `lädt noch: ${n} von ${older.length} früheren Monaten` } }));
  }
  // alle früheren Monate stehen – ab heute läuft die Wochenfrist
  if (!(await loadTsSettings(workspaceId)).revenueFullAt) await saveTsSettings(workspaceId, (s) => ({ ...s, revenueFullAt: today }));
  // e184: Verbrauch der Credit-Projekte prüfen (Hinweis ab 80 %, Sperre bei 100 % und nach Jahresende)
  await (await import("@/modules/credits/moco")).runCreditGuard(workspaceId, { today }).catch((e) => console.error("Credit-Wächter", (e as Error).message));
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

/** e123: freigegebene Budgets je Person der [Credit]-Projekte aus Moco (Budget an der Zuordnung). */
export async function syncCreditBudgets(workspaceId: string, client: MocoTimeClient | MocoClient): Promise<number> {
  const c = client as Partial<MocoClient>;
  if (!c.projects) return 0;
  // e184: auch archivierte – sonst verlöre ein zum Jahreswechsel archiviertes Projekt in der Vorjahressicht seinen Deckel
  const projects = (await c.projects({ includeArchived: true })).filter((p) => isCreditProject(p.name) && isInternalMocoCompany(p.customer?.name));
  const rows = projects.flatMap((p) => p.contracts.map((k) => ({ workspaceId, mocoProjectId: p.id, mocoUserId: k.user_id, projectName: p.name, budget: k.budget != null && k.budget > 0 ? k.budget : null, syncedAt: new Date() })));
  await db.transaction(async (tx) => {
    await tx.delete(schema.creditBudgets).where(eq(schema.creditBudgets.workspaceId, workspaceId));
    if (rows.length) await tx.insert(schema.creditBudgets).values(rows);
  });
  return rows.length;
}

/** e161: Stand des Nachladens und Frist, nach der frühere Monate erneut vollständig aus Moco kommen. */
const REVENUE_VERSION = 4; // 4: nach e162 (vollständiger Abruf) alles noch einmal laden
const REVENUE_RELOAD_DAYS = 7;
export const CREDIT_TARGET = 180;
/** Anteil des Jahres zwischen zwei Tagen (beide eingeschlossen). */
function yearShare(year: string, from: string, to: string): number {
  const y = Number(year);
  const days = (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) / 86_400_000;
  return Math.max(0, Math.min(1, ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1) / days));
}
/** e184: ZAEHLT = zählt; OFFEN = Pitch freigegeben, noch nicht abgenommen; OHNE_PITCH = ab 2027 ohne Pitch angelegt; OHNE_BUDGET = kein freigegebenes Budget (bis 2026) */
export type CreditState = "ZAEHLT" | "OFFEN" | "OHNE_PITCH" | "OHNE_BUDGET" | "ANDERES_JAHR";
export type CreditProject = { mocoProjectId: number; name: string; hours: number; days: number; budget: number | null; cap: number | null; credits: number; capped: boolean; state: CreditState; /** freie Tage bis zum Deckel */ rest: number | null; locked: boolean; pitchId: string | null };
/** Jahre, die die Credit-Anzeige zeigt: das laufende – und im Januar zusätzlich das Vorjahr. */
export function creditYears(today: string): string[] {
  const y = Number(today.slice(0, 4));
  return today.slice(5, 7) === "01" ? [String(y), String(y - 1)] : [String(y)];
}
export type PersonCredits = { /** e187: Jahresziel der Person – 180, im Eintrittsjahr anteilig ab dem Eintrittsdatum */ goal: number; /** Eintrittsdatum, wenn es im angezeigten Jahr liegt (sonst null) */ entry: string | null; year: string; total: number; faktura: number; fakturaHours: number; internal: number; projects: CreditProject[]; pct: number; through: string | null; /** e186: Verlauf je Monat – Fakturatage und auf internen Projekten gebuchte Tage (gebucht, nicht „gezählt“) */ byMonth: { month: string; faktura: number; internal: number }[] };

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Credits einer Person im Jahr: Fakturatage (8 Std. = 1) + interne [Credit]-Projekte (Tage, gedeckelt auf Budget ÷ 100). */
async function computeCredits(workspaceId: string, userIds: string[], year: string): Promise<Map<string, PersonCredits>> {
  const out = new Map<string, PersonCredits>();
  if (!userIds.length) return out;
  const [rev, cred, users, budgets] = await Promise.all([
    db.query.userRevenueMonths.findMany({ where: and(inArray(schema.userRevenueMonths.userId, userIds), gte(schema.userRevenueMonths.month, `${year}-01`), lte(schema.userRevenueMonths.month, `${year}-12`)) }),
    db.query.userCreditHours.findMany({ where: and(inArray(schema.userCreditHours.userId, userIds), gte(schema.userCreditHours.month, `${year}-01`), lte(schema.userCreditHours.month, `${year}-12`)) }),
    db.query.users.findMany({ where: inArray(schema.users.id, userIds), columns: { id: true, mocoUserId: true, entryDate: true } }),
    db.query.creditBudgets.findMany({ where: eq(schema.creditBudgets.workspaceId, workspaceId) }),
  ]);
  // e184: Pitches des Jahres – Deckel und Abnahme. Ab 2027 zählt ein internes Projekt nur mit Pitch und erst nach der Abnahme.
  const pitches = await pitchesForCredits(workspaceId, userIds);
  const pitchRequired = Number(year) >= PITCH_REQUIRED_FROM;
  for (const id of userIds) {
    const mocoId = users.find((u) => u.id === id)?.mocoUserId ?? null;
    const fh = rev.filter((r) => r.userId === id).reduce((s, r) => s + r.hours, 0);
    const mine = cred.filter((c) => c.userId === id);
    const myPitches = pitches.filter((p) => p.userId === id && p.mocoProjectId != null);
    // auch freigegebene Projekte des Jahres ohne gebuchte Stunde stehen in der Übersicht – die Person sieht, was sie buchen darf
    const projects: CreditProject[] = [...new Set([...mine.map((c) => c.mocoProjectId), ...myPitches.filter((p) => String(p.year) === year && p.status !== "ZURUECKGEZOGEN").map((p) => p.mocoProjectId!)])].map((pid) => {
      const rows = mine.filter((c) => c.mocoProjectId === pid);
      const hours = rows.reduce((s, c) => s + c.hours, 0);
      const days = hours / 8;
      const b = mocoId != null ? budgets.find((x) => x.mocoProjectId === pid && x.mocoUserId === mocoId) : undefined;
      const pitch = myPitches.find((p) => p.mocoProjectId === pid) ?? null;
      const budget = b?.budget ?? (pitch?.approvedCredits != null ? pitch.approvedCredits * 100 : null);
      // Deckel: das Budget an der Person in Moco; steht es dort (noch) nicht, die freigegebenen Credits des Pitches
      const cap = budget != null ? budget / 100 : null;
      // Stunden außerhalb des Projektjahres (z. B. im Dezember auf ein Projekt des Folgejahres gebucht) zählen nie
      const state: CreditState = pitch ? (String(pitch.year) !== year ? "ANDERES_JAHR" : pitch.status === "ABGENOMMEN" ? "ZAEHLT" : "OFFEN") : pitchRequired ? "OHNE_PITCH" : cap == null ? "OHNE_BUDGET" : "ZAEHLT";
      // mit Pitch zählt nach der Abnahme das Kleinste aus gebuchten Tagen, Deckel und abgenommenen Credits
      const credits = state !== "ZAEHLT" || cap == null ? 0 : Math.min(days, cap, pitch?.acceptedCredits ?? Infinity);
      const name = (b?.projectName ?? rows[0]?.projectName ?? pitch?.title ?? "").replace(/^\s*\[credit\]\s*/i, "");
      return { mocoProjectId: pid, name, hours: r1(hours), days: r1(days), budget, cap: cap == null ? null : r1(cap), credits: r1(credits), capped: cap != null && days > cap, state, rest: cap == null ? null : r1(Math.max(0, cap - days)), locked: !!pitch?.lockedAt, pitchId: pitch?.id ?? null };
    }).sort((a, b) => b.credits - a.credits);
    const faktura = fh / 8;
    const internal = projects.reduce((s, p) => s + p.credits, 0);
    const total = faktura + internal;
    const months = [...rev.filter((r) => r.userId === id).map((r) => r.month), ...mine.map((c) => c.month)].sort();
    const byMonth = [...new Set(months)].map((m) => ({ month: m, faktura: r1(rev.filter((r) => r.userId === id && r.month === m).reduce((s, r) => s + r.hours, 0) / 8), internal: r1(mine.filter((c) => c.month === m).reduce((s, c) => s + c.hours, 0) / 8) }));
    // e187: im Eintrittsjahr gilt das Ziel anteilig ab dem Eintrittstag
    const entryDate = users.find((u) => u.id === id)?.entryDate ?? null;
    const entry = entryDate && entryDate.slice(0, 4) === year && entryDate > `${year}-01-01` ? entryDate : null;
    const goal = entry ? r1(CREDIT_TARGET * yearShare(year, entry, `${year}-12-31`)) : CREDIT_TARGET;
    out.set(id, { goal, entry, year, total: r1(total), faktura: r1(faktura), fakturaHours: r1(fh), internal: r1(internal), projects, pct: goal > 0 ? Math.round((total / goal) * 100) : 0, through: months.at(-1) ?? null, byMonth });
  }
  return out;
}

export type CreditOutlook = {
  /** Soll bis heute: das Jahresziel anteilig nach verstrichenen Tagen */ target: number;
  /** Abstand zum Soll (positiv = voraus) */ gap: number;
  /** Hochrechnung zum Jahresende bei gleichem Tempo – erst ab Februar aussagekräftig, sonst null */ forecast: number | null;
  /** in Arbeit: gebuchte Tage auf freigegebenen Projekten, die noch nicht abgenommen sind (zählen noch nicht) */ pending: number;
  /** noch bis zum Ziel */ toGo: number;
  /** so viele Credits je Monat wären bis Jahresende nötig (der laufende Monat zählt mit) */ perMonth: number;
};

/** e186: Einordnung des Credit-Stands für das laufende Jahr. Für ein anderes Jahr gibt es keinen Ausblick. */
export function creditOutlook(c: PersonCredits, today: string): CreditOutlook | null {
  if (c.year !== today.slice(0, 4)) return null;
  const from = c.entry ?? `${c.year}-01-01`;
  // vor dem Eintritt gibt es kein Soll
  const done = today < from ? 0 : yearShare(c.year, from, today);
  const whole = yearShare(c.year, from, `${c.year}-12-31`);
  const elapsed = whole > 0 ? done / whole : 0;
  const target = c.goal * elapsed;
  const pending = c.projects.filter((p) => p.state === "OFFEN").reduce((s, p) => s + Math.min(p.days, p.cap ?? p.days), 0);
  const toGo = Math.max(0, c.goal - c.total);
  // Hochrechnung erst, wenn mindestens 31 Tage gelaufen sind
  return { target: r1(target), gap: r1(c.total - target), forecast: done >= 31 / 365 ? r1(c.total / elapsed) : null, pending: r1(pending), toGo: r1(toGo), perMonth: r1(toGo / (13 - Number(today.slice(5, 7)))) };
}

/** Eigene Credits (Startseite) – nur die eigenen. */
export async function myCredits(actor: Actor, today: string, year = today.slice(0, 4)): Promise<PersonCredits | null> {
  const r = await computeCredits(actor.workspaceId, [actor.userId], year);
  const c = r.get(actor.userId) ?? null;
  return c && (c.fakturaHours > 0 || c.projects.length) ? c : null;
}

/** e184: Im Januar zusätzlich die Gesamtsicht des Vorjahres – sonst null. */
export async function myPreviousCredits(actor: Actor, today: string): Promise<PersonCredits | null> {
  const prev = creditYears(today)[1];
  return prev ? myCredits(actor, today, prev) : null;
}

/** Credits für die Teamleitung bzw. GF – gleiche Sichtbarkeit wie Ratecard-Level und Umsatz. */
export async function creditsFor(actor: Actor, userIds: string[], today: string, year = today.slice(0, 4)): Promise<Map<string, PersonCredits>> {
  const allowed = await manageableUserIds(actor);
  return computeCredits(actor.workspaceId, userIds.filter((id) => allowed.has(id)), year);
}

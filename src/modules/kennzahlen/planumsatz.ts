import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { currentPeriod, periodOn } from "@/modules/engagements/service";
import { todayIso } from "@/modules/work/calendar";
import { PLAN_TAGE_JE_MONAT } from "./regeln";

/**
 * e180 EINE QUELLE für den Umsatz je Monat – Plan und Ist. Start der Geschäftsführung, Sales-Ops-Sicht, Ausblick und die
 * Auswertung mit Marge rechnen hiermit und nicht selbst (tests/e180.test.ts sucht nach Kopien).
 *
 * PLANUMSATZ je Einsatz und Monat = Satz je Tag × Plantage. Die Plantage:
 *  1. Grundlage sind 18 Tage je Monat (Entscheidung der Geschäftsführung, Dezember 2026: nicht 20).
 *  2. Der vereinbarte Umfang zählt anteilig: Tage je Woche ÷ 5, Stunden je Woche ÷ 40, Prozent ÷ 100 – nie mehr als 18.
 *  3. Ein Kontingent („Tage gesamt“) begrenzt den Plan auf das, was noch übrig ist: Kontingent minus der Stunden aus den
 *     Timesheets seit Beginn des Kontingents (bis einschließlich Vormonat). Ändert sich nur der Satz, läuft das
 *     Kontingent weiter. Ist es aufgebraucht, plant der Einsatz 0.
 *  4. Ein pausierter Einsatz plant 0.
 *  5. Je Person höchstens 18 Tage: Hat eine Person mehrere Einsätze, die zusammen darüber liegen, werden sie im
 *     selben Verhältnis gekürzt.
 * Der Satz ist der am Stichtag geltende (dieselbe Auswahl wie überall: engagements/periodOn); gilt am Stichtag keine
 * Zeile mehr, zählt die jüngste davor und der Einsatz wird als „Satz abgelaufen“ gezählt, damit es auffällt. Ohne
 * Verkaufssatz steht der Einsatz nicht im Umsatz.
 *
 * IST-UMSATZ eines Monats = Stunden der Timesheets × Verkaufssatz je Stunde. Bestätigte Timesheets zählen als Ist,
 * alle noch nicht bestätigten (hochgeladen oder in Klärung) stehen getrennt als „vorläufig“.
 */

export { PLAN_TAGE_JE_MONAT };
const STUNDEN_JE_TAG = 8;

export type PlanInput = { engagementId: string; personKey: string; paused: boolean; scopeAmount: number | null; scopeUnit: string | null; /** verbrauchte Tage des Kontingents bis einschließlich Vormonat */ usedDays: number };

export type PlanLine = {
  engagementId: string;
  /** Satz je Tag (Stundensatz × 8) */
  vkPerDay: number;
  ekPerDay: number | null;
  /** Plantage dieses Monats nach allen Regeln */
  days: number;
  /** Restkontingent in Tagen zu Monatsbeginn; null = kein Kontingent */
  quotaLeft: number | null;
  revenue: number;
  cost: number | null;
  /** am Stichtag gilt keine Zeile mehr – gerechnet mit der jüngsten davor */
  rateExpired: boolean;
  paused: boolean;
  /** Grundlage der Rechnung – für den Ausblick über mehrere Monate */
  input: PlanInput;
};

/** Anteil des vereinbarten Umfangs an einem vollen Planmonat (0 bis 1); ohne Angabe 1. */
export function umfangAnteil(amount: number | null | undefined, unit: string | null | undefined): number {
  if (!amount || amount <= 0) return 1;
  if (unit === "TAGE_PRO_WOCHE") return Math.min(1, amount / 5);
  if (unit === "STUNDEN_PRO_WOCHE") return Math.min(1, amount / 40);
  if (unit === "PROZENT") return Math.min(1, amount / 100);
  return 1;
}

/** Plantage je Einsatz nach den Regeln 1 bis 5 – reine Rechnung, ohne Datenbank. */
export function planTage(inputs: PlanInput[]): Map<string, { days: number; quotaLeft: number | null }> {
  const wish = new Map<string, { days: number; quotaLeft: number | null }>();
  for (const i of inputs) {
    const quotaLeft = i.scopeUnit === "TAGE_GESAMT" && i.scopeAmount && i.scopeAmount > 0 ? Math.max(0, i.scopeAmount - i.usedDays) : null;
    const byScope = i.paused ? 0 : PLAN_TAGE_JE_MONAT * umfangAnteil(i.scopeAmount, i.scopeUnit);
    wish.set(i.engagementId, { days: quotaLeft == null ? byScope : Math.min(byScope, quotaLeft), quotaLeft });
  }
  // Regel 5 zuletzt: was ein Kontingent oder eine Pause frei lässt, steht den anderen Einsätzen der Person zu
  const perPerson = new Map<string, number>();
  for (const i of inputs) perPerson.set(i.personKey, (perPerson.get(i.personKey) ?? 0) + wish.get(i.engagementId)!.days);
  const out = new Map<string, { days: number; quotaLeft: number | null }>();
  for (const i of inputs) {
    const w = wish.get(i.engagementId)!;
    const sum = perPerson.get(i.personKey)!;
    out.set(i.engagementId, { days: w.days * (sum > PLAN_TAGE_JE_MONAT ? PLAN_TAGE_JE_MONAT / sum : 1), quotaLeft: w.quotaLeft });
  }
  return out;
}

/**
 * Plantage über mehrere Monate (Ausblick): Je Monat zählen nur die Einsätze, die dann laufen; die 18 Tage je Person
 * gelten in jedem Monat neu, und ein Kontingent schrumpft um das, was in den Monaten davor geplant wurde.
 */
export function planAusblick(inputs: PlanInput[], activeIn: (engagementId: string, monthIndex: number) => boolean, months: number): Map<string, number[]> {
  const out = new Map<string, number[]>(inputs.map((i) => [i.engagementId, []]));
  const planned = new Map<string, number>();
  for (let k = 0; k < months; k++) {
    const active = inputs.filter((i) => activeIn(i.engagementId, k)).map((i) => ({ ...i, usedDays: i.usedDays + (planned.get(i.engagementId) ?? 0) }));
    const d = planTage(active);
    for (const i of inputs) {
      const days = d.get(i.engagementId)?.days ?? 0;
      out.get(i.engagementId)!.push(days);
      planned.set(i.engagementId, (planned.get(i.engagementId) ?? 0) + days);
    }
  }
  return out;
}

const perDay = (v: string | null, unit: string) => (v == null ? null : Number(v) * (unit === "STUNDE" ? STUNDEN_JE_TAG : 1));
const perHour = (v: string | null, unit: string) => (v == null ? null : Number(v) / (unit === "STUNDE" ? 1 : STUNDEN_JE_TAG));
const sheetHours = (t: { confirmedHours: string | null; readHours: string | null; statedHours: string | null }) => Number(t.confirmedHours ?? t.readHours ?? t.statedHours ?? 0) || 0;
const PERIOD_COLS = { engagementId: true, vk: true, ek: true, rateUnit: true, scopeAmount: true, scopeUnit: true, validFrom: true, validTo: true, supersededById: true, createdAt: true, kind: true, source: true } as const;

/**
 * Planumsatz der genannten Einsätze für den Monat des Stichtags. Die Obergrenze je Person gilt innerhalb der
 * übergebenen Menge – wer „laufend“ und „geplant“ getrennt ausweist, ruft zweimal auf.
 */
export async function planumsatz(engagementIds: string[], today = todayIso()): Promise<Map<string, PlanLine>> {
  const out = new Map<string, PlanLine>();
  if (!engagementIds.length) return out;
  const [engs, periods, sheets] = await Promise.all([
    db.query.engagements.findMany({ where: inArray(schema.engagements.id, engagementIds), columns: { id: true, status: true, freelancerId: true, internalUserId: true } }),
    db.query.engagementPeriods.findMany({ where: inArray(schema.engagementPeriods.engagementId, engagementIds), columns: PERIOD_COLS }),
    db.query.timesheets.findMany({ where: inArray(schema.timesheets.engagementId, engagementIds), columns: { engagementId: true, month: true, confirmedHours: true, readHours: true, statedHours: true } }),
  ]);
  const month = today.slice(0, 7);
  const chosen = new Map<string, { p: (typeof periods)[number]; expired: boolean; quotaFrom: string }>();
  for (const e of engs) {
    const mine = periods.filter((p) => p.engagementId === e.id);
    // noch nicht gestartet: die Konditionen beginnen erst – dann gilt die jüngste hinterlegte Zeile
    const p = periodOn(mine, today) ?? currentPeriod(mine.filter((x) => x.vk != null));
    if (!p || !Number.isFinite(Number(p.vk))) continue;
    // das Kontingent beginnt mit der ersten Zeile, die dasselbe Kontingent nennt – eine Satzänderung füllt es nicht wieder auf
    const quotaFrom = p.scopeUnit === "TAGE_GESAMT" ? mine.filter((x) => !x.supersededById && x.scopeUnit === "TAGE_GESAMT" && x.scopeAmount === p.scopeAmount).map((x) => x.validFrom).sort()[0] ?? p.validFrom : p.validFrom;
    chosen.set(e.id, { p, expired: p.validFrom <= today && !!p.validTo && p.validTo < today, quotaFrom });
  }
  const inputs: PlanInput[] = engs.flatMap((e) => {
    const c = chosen.get(e.id);
    if (!c) return [];
    const from = c.quotaFrom.slice(0, 7);
    const usedHours = sheets.filter((t) => t.engagementId === e.id && t.month >= from && t.month < month).reduce((n, t) => n + sheetHours(t), 0);
    return [{ engagementId: e.id, personKey: e.freelancerId ?? e.internalUserId ?? `einsatz:${e.id}`, paused: e.status === "PAUSIERT", scopeAmount: c.p.scopeAmount, scopeUnit: c.p.scopeUnit, usedDays: usedHours / STUNDEN_JE_TAG }];
  });
  const days = planTage(inputs);
  for (const i of inputs) {
    const c = chosen.get(i.engagementId)!;
    const d = days.get(i.engagementId)!;
    const vk = perDay(c.p.vk, c.p.rateUnit)!;
    const ek = perDay(c.p.ek, c.p.rateUnit);
    out.set(i.engagementId, { engagementId: i.engagementId, vkPerDay: vk, ekPerDay: ek, days: d.days, quotaLeft: d.quotaLeft, revenue: vk * d.days, cost: ek == null ? null : ek * d.days, rateExpired: c.expired, paused: i.paused, input: i });
  }
  return out;
}

export type IstUmsatz = { month: string; confirmed: number; provisional: number; sheetsConfirmed: number; sheetsProvisional: number; withoutRate: number };

/** Ist-Umsatz eines Monats (JJJJ-MM) aus den Timesheets der genannten Einsätze. */
export async function istUmsatz(workspaceId: string, month: string, engagementIds?: string[]): Promise<IstUmsatz> {
  const out: IstUmsatz = { month, confirmed: 0, provisional: 0, sheetsConfirmed: 0, sheetsProvisional: 0, withoutRate: 0 };
  if (engagementIds && !engagementIds.length) return out;
  const sheets = await db.query.timesheets.findMany({
    where: and(eq(schema.timesheets.workspaceId, workspaceId), eq(schema.timesheets.month, month), ...(engagementIds ? [inArray(schema.timesheets.engagementId, engagementIds)] : [])),
    columns: { engagementId: true, status: true, confirmedHours: true, readHours: true, statedHours: true },
  });
  if (!sheets.length) return out;
  const periods = await db.query.engagementPeriods.findMany({ where: inArray(schema.engagementPeriods.engagementId, [...new Set(sheets.map((t) => t.engagementId))]), columns: PERIOD_COLS });
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  for (const t of sheets) {
    // der Satz, der am Monatsende galt; sonst der jüngste davor
    const p = periodOn(periods.filter((x) => x.engagementId === t.engagementId), lastDay);
    const rate = p ? perHour(p.vk, p.rateUnit) : null;
    if (rate == null || !Number.isFinite(rate)) {
      out.withoutRate++;
      continue;
    }
    const value = sheetHours(t) * rate;
    if (t.status === "BESTAETIGT") {
      out.confirmed += value;
      out.sheetsConfirmed++;
    } else {
      out.provisional += value;
      out.sheetsProvisional++;
    }
  }
  out.confirmed = Math.round(out.confirmed);
  out.provisional = Math.round(out.provisional);
  return out;
}

/** Der letzte abgeschlossene Monat (JJJJ-MM) vor dem Tag. */
export function vormonat(today = todayIso()): string {
  const d = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1));
  return d.toISOString().slice(0, 7);
}

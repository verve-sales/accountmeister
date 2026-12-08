/**
 * e154 EINE QUELLE für die Stufen des Health-Checks: ab 70 sattelfest, ab 45 wackelig, darunter gefährdet; ohne Wert
 * „zu wenig Daten“. Jede Stelle, die aus einem Wert eine Stufe oder Farbe macht, nutzt diese Funktion.
 */
export type HealthStufe = "SATTELFEST" | "WACKELIG" | "GEFAEHRDET" | "UNKLAR";
export const HEALTH_SATTELFEST_AB = 70;
export const HEALTH_WACKELIG_AB = 45;
export function healthStufe(score: number | null | undefined): HealthStufe {
  return score == null ? "UNKLAR" : score >= HEALTH_SATTELFEST_AB ? "SATTELFEST" : score >= HEALTH_WACKELIG_AB ? "WACKELIG" : "GEFAEHRDET";
}
export const healthTon = (score: number | null | undefined): "bad" | "warn" | "ok" | null => ({ GEFAEHRDET: "bad", WACKELIG: "warn", SATTELFEST: "ok", UNKLAR: null } as const)[healthStufe(score)];

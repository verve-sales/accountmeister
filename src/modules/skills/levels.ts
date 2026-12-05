/**
 * e129 Kompetenzen: Skalen und Stufen (reine Funktionen, keine Datenbank).
 * Vier Stufen für alles außer Sprachen; Sprachen nach dem Europäischen Referenzrahmen.
 */
export const AREAS = ["CORE", "CRAFT", "TOOL", "TECHNOLOGY", "METHOD", "INDUSTRY", "LANGUAGE"] as const;
export type Area = (typeof AREAS)[number];
export const AREA_LABEL: Record<Area, string> = { CORE: "Core", CRAFT: "Craft", TOOL: "Werkzeuge", TECHNOLOGY: "Technologien", METHOD: "Methoden und Rahmenwerke", INDUSTRY: "Branchen", LANGUAGE: "Sprachen" };

export const SCALES = ["LEVEL_4", "CEFR"] as const;
export type Scale = (typeof SCALES)[number];
export const ENTRY_STATUS = ["VALID", "DRAFT", "RETIRED"] as const;
export const PROFILE_STATUS = ["DRAFT", "VALID", "RETIRED"] as const;
export type ProfileStatus = (typeof PROFILE_STATUS)[number];
export const PROFILE_STATUS_LABEL: Record<ProfileStatus, string> = { DRAFT: "Entwurf", VALID: "freigegeben", RETIRED: "stillgelegt" };

const LEVEL_4 = ["1", "2", "3", "4"];
const CEFR = ["A1", "A2", "B1", "B2", "C1", "C2"];
export const LEVEL_NAME: Record<string, string> = { "1": "Kennen", "2": "Anwenden", "3": "Beherrschen", "4": "Gestalten" };

export const levelsOf = (scale: string): string[] => (scale === "CEFR" ? CEFR : LEVEL_4);
export const validLevel = (scale: string, level: string): boolean => levelsOf(scale).includes(level);
/** Rang innerhalb der Skala (1 = niedrigste Stufe); 0 für unbekannt. */
export const rank = (level: string | null | undefined): number => (level ? Math.max(LEVEL_4.indexOf(level), CEFR.indexOf(level)) + 1 : 0);
export const higher = (a: string | null, b: string | null): string | null => (rank(a) >= rank(b) ? a : b);
export const levelText = (level: string | null | undefined): string => (!level ? "–" : LEVEL_NAME[level] ? `${level} · ${LEVEL_NAME[level]}` : level);

/** Stufe aus der Schnittstelle (Zahl 1–4 oder Text A1–C2) in die gespeicherte Form bringen; null, wenn sie nicht zur Skala passt. */
export function normalizeLevel(scale: string, raw: unknown): string | null {
  const s = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim().toUpperCase() : "";
  return validLevel(scale, s) ? s : null;
}
/** Stufe für die Schnittstelle: Zahl bei vier Stufen, Text bei Sprachen. */
export const wireLevel = (scale: string, level: string): number | string => (scale === "CEFR" ? level : Number(level));

export const ENTRY_CODE = /^VK-\d{4}$/;
export const PROFILE_CODE = /^VP-\d{4}$/;

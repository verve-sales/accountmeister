import { z } from "zod";
import { ValidationError } from "@/lib/errors";
import { rank, validLevel } from "./levels";

/**
 * e172 CV-Datei (JSON, Version 1.0): prüfen, Begriffe bereinigen, Belege zählen, dem Katalog zuordnen – reine
 * Funktionen ohne Datenbank und ohne fremde Dienste. Gelesen werden nur Name, Kennung, Positionen, Kompetenzen,
 * Zertifikate, Sprachen, Branchen und je Projekt Zeitraum und Kompetenzen. Profiltext, Ausbildung, Kunde, Aufgaben
 * und Erfolge fallen schon beim Prüfen weg (unbekannte Felder werden nicht übernommen).
 */

export const CV_MAX_BYTES = 1_000_000;
const text = (max: number) => z.string().max(max);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const cvSchema = z.object({
  version: z.literal("1.0"),
  profil: z.object({
    id: z.string().trim().min(1).max(100),
    name: z.string().trim().min(1).max(200),
    email: z.string().trim().email().max(200).nullish(),
    // nur Hinweis für das passende Profil – ohne Klammerzusatz (dort stehen Kundennamen)
    positionen: z.array(text(200).transform((v) => cleanLabel(v))).max(50).default([]),
    zertifikate: z.array(text(200)).max(200).default([]),
    sprachen: z.array(z.object({ sprache: text(100), niveau: text(30).nullish() })).max(50).default([]),
    branchen: z.array(text(200)).max(100).default([]),
    kompetenzen: z.array(text(200)).max(1000).default([]),
    projekte: z.array(z.object({ von: day.nullish(), bis: day.nullish(), kompetenzen: z.array(text(200)).max(300).default([]) })).max(300).default([]),
  }),
});
export type Cv = z.infer<typeof cvSchema>;

/** Datei prüfen. Fehler nennen die Stelle, nie den Inhalt. */
export function parseCv(raw: string): Cv {
  if (Buffer.byteLength(raw, "utf8") > CV_MAX_BYTES) throw new ValidationError("Die Datei ist größer als 1 MB.");
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new ValidationError("Die Datei ist kein gültiges JSON.");
  }
  const r = cvSchema.safeParse(json);
  if (!r.success) {
    const at = r.error.issues[0]?.path.join(".") || "Datei";
    throw new ValidationError(at === "version" ? "Die Datei hat nicht die Form „CV Version 1.0“." : `Die Datei passt nicht zur Form „CV Version 1.0“ (Stelle: ${at}).`);
  }
  return r.data;
}

/** Anzeigeform: ohne Klammerzusätze (dort stehen Kundennamen und Erläuterungen), ohne doppelte Leerzeichen. */
export function cleanLabel(raw: string): string {
  let s = raw.normalize("NFC");
  for (let i = 0; i < 5 && /[([{]/.test(s); i++) s = s.replace(/\([^()]*\)|\[[^\[\]]*\]|\{[^{}]*\}/g, " ");
  return s.replace(/[()[\]{}]/g, " ").replace(/\s+/g, " ").replace(/^[\s,;:–-]+|[\s,;:–-]+$/g, "").trim();
}

/** Vergleichsform eines Begriffs: Anzeigeform in Kleinschreibung. Leer, wenn nichts übrig bleibt. */
export function normalizeTerm(raw: string): string {
  return cleanLabel(raw).toLowerCase();
}

const CEFR_WORDS: Record<string, string> = { native: "C2", muttersprache: "C2", muttersprachlich: "C2", muttersprachler: "C2", "native speaker": "C2", verhandlungssicher: "C1", fließend: "C1", fliessend: "C1" };
/** Sprachniveau aus dem CV in den Referenzrahmen bringen; null, wenn es sich nicht sicher lesen lässt. */
export function cefrOf(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  const up = s.toUpperCase();
  if (validLevel("CEFR", up)) return up;
  return CEFR_WORDS[s.toLowerCase()] ?? null;
}

const ym = (iso: string) => ({ y: Number(iso.slice(0, 4)), m: Number(iso.slice(5, 7)) });

/**
 * Kalendermonate über mehrere Zeiträume – als Vereinigung, parallele Projekte zählen nicht doppelt. Ein Zeitraum ohne
 * Ende läuft bis heute; Zukünftiges zählt nicht; ein Zeitraum ohne Beginn oder mit Ende vor Beginn zählt keine Monate.
 */
export function calendarMonths(ranges: { von?: string | null; bis?: string | null }[], today: string): { months: number; lastYear: number | null } {
  const t = ym(today);
  const tIdx = t.y * 12 + t.m;
  const seen = new Set<number>();
  let last: number | null = null;
  for (const r of ranges) {
    if (!r.von) continue;
    const a = ym(r.von);
    const b = r.bis ? ym(r.bis) : t;
    const from = a.y * 12 + a.m;
    const to = Math.min(b.y * 12 + b.m, tIdx);
    if (a.y < 1970 || to < from) continue;
    for (let i = from; i <= to; i++) seen.add(i);
    const year = Math.floor((to - 1) / 12);
    if (last === null || year > last) last = year;
  }
  return { months: seen.size, lastYear: last };
}

export const CV_SOURCES = ["KOMPETENZ", "ZERTIFIKAT", "BRANCHE", "SPRACHE"] as const;
export type CvSource = (typeof CV_SOURCES)[number];
export const CV_SOURCE_LABEL: Record<CvSource, string> = { KOMPETENZ: "Kompetenz", ZERTIFIKAT: "Zertifikat", BRANCHE: "Branche", SPRACHE: "Sprache" };
export type CvTerm = { term: string; label: string; source: CvSource; projects: number; months: number; lastYear: number | null; level: string | null };

/** Begriffe eines CV mit Beleg. Gleiche Begriffe (nach Bereinigung) fallen zusammen. */
export function collectTerms(cv: Cv, today: string): CvTerm[] {
  const out = new Map<string, CvTerm>();
  const add = (source: CvSource, raw: string, level: string | null = null) => {
    const term = normalizeTerm(raw);
    if (!term || term.length > 120) return null;
    const key = `${source}|${term}`;
    let t = out.get(key);
    if (!t) out.set(key, (t = { term, label: cleanLabel(raw), source, projects: 0, months: 0, lastYear: null, level }));
    else if (level && rank(level) > rank(t.level)) t.level = level;
    return t;
  };
  for (const k of cv.profil.kompetenzen) add("KOMPETENZ", k);
  const ranges = new Map<string, { von?: string | null; bis?: string | null }[]>();
  for (const p of cv.profil.projekte) {
    for (const term of new Set(p.kompetenzen.map(normalizeTerm).filter(Boolean))) {
      const raw = p.kompetenzen.find((k) => normalizeTerm(k) === term)!;
      if (!add("KOMPETENZ", raw)) continue;
      ranges.set(term, [...(ranges.get(term) ?? []), { von: p.von, bis: p.bis }]);
    }
  }
  for (const [term, rs] of ranges) {
    const t = out.get(`KOMPETENZ|${term}`)!;
    const c = calendarMonths(rs, today);
    t.projects = rs.length;
    t.months = c.months;
    t.lastYear = c.lastYear;
  }
  for (const z of cv.profil.zertifikate) add("ZERTIFIKAT", z);
  for (const b of cv.profil.branchen) add("BRANCHE", b);
  for (const s of cv.profil.sprachen) add("SPRACHE", s.sprache, cefrOf(s.niveau));
  return [...out.values()];
}

/** Stufe, die das Programm vorschlägt: Sprachen wie im CV; sonst 1 ohne Projektbeleg, 2 mit – nie höher. */
export function proposedLevel(t: Pick<CvTerm, "source" | "projects" | "level">, scale: string): string | null {
  if (scale === "CEFR") return t.level && validLevel("CEFR", t.level) ? t.level : null;
  return t.projects > 0 ? "2" : "1";
}

export type EntryLite = { id: string; code: string; name: string; area: string; scale: string; status: string };
export type MapRow = { term: string; kind: string; entryCodes: string[] };

/** Passt der Bereich des Eintrags zur Herkunft des Begriffs? Sprachen nur zu Sprachen, Branchen nur zu Branchen. */
export function areaFits(source: CvSource, area: string): boolean {
  if (source === "SPRACHE") return area === "LANGUAGE";
  if (source === "BRANCHE") return area === "INDUSTRY";
  return area !== "LANGUAGE" && area !== "INDUSTRY";
}

export type Via = "CHOICE" | "DIRECT" | "MAP" | "WISH" | "KEYWORD" | "NONE";
export type Match = { via: Via; entries: EntryLite[] };

/**
 * Einen Begriff zuordnen: Handzuordnung der Vorschau, sonst direkter Namens-Treffer, sonst Zuordnungstabelle.
 * Zugeordnet wird nur auf gültige Einträge des passenden Bereichs. „-“ als Handzuordnung heißt: kein Eintrag.
 */
export function matchTerm(t: Pick<CvTerm, "term" | "source">, choice: string | null | undefined, entries: EntryLite[], map: Map<string, MapRow>): Match {
  const usable = entries.filter((e) => e.status === "VALID" && areaFits(t.source, e.area));
  if (choice === "-") return { via: "NONE", entries: [] };
  if (choice) {
    const e = usable.find((x) => x.code === choice);
    if (e) return { via: "CHOICE", entries: [e] };
  }
  const direct = usable.filter((e) => normalizeTerm(e.name) === t.term);
  if (direct.length) return { via: "DIRECT", entries: direct };
  const row = map.get(t.term);
  if (row?.kind === "MAP") {
    const hit = usable.filter((e) => row.entryCodes.includes(e.code));
    if (hit.length) return { via: "MAP", entries: hit };
  }
  if (row?.kind === "WISH" || row?.kind === "KEYWORD") return { via: row.kind, entries: [] };
  return { via: "NONE", entries: [] };
}

export type Suggestion = { entryId: string; code: string; level: string; projects: number; months: number; lastYear: number | null; terms: string[] };

/**
 * Vorschläge je Katalogeintrag. Zeigen mehrere Begriffe auf denselben Eintrag, entsteht ein Vorschlag – es zählt der
 * stärkste Beleg (die Zeiträume der Begriffe lassen sich nach dem Bereinigen nicht mehr zusammenlegen).
 */
export function buildSuggestions(terms: (CvTerm & { choice?: string | null })[], entries: EntryLite[], map: Map<string, MapRow>): Suggestion[] {
  const out = new Map<string, Suggestion>();
  for (const t of terms) {
    for (const e of matchTerm(t, t.choice, entries, map).entries) {
      const level = proposedLevel(t, e.scale);
      if (!level) continue;
      const s = out.get(e.id);
      if (!s) out.set(e.id, { entryId: e.id, code: e.code, level, projects: t.projects, months: t.months, lastYear: t.lastYear, terms: [t.label] });
      else {
        if (rank(level) > rank(s.level)) s.level = level;
        s.projects = Math.max(s.projects, t.projects);
        s.months = Math.max(s.months, t.months);
        s.lastYear = s.lastYear === null ? t.lastYear : t.lastYear === null ? s.lastYear : Math.max(s.lastYear, t.lastYear);
        if (!s.terms.includes(t.label)) s.terms.push(t.label);
      }
    }
  }
  return [...out.values()].sort((a, b) => a.code.localeCompare(b.code));
}

/** Beleg in einem Satz, z. B. „5 Projekte, 62 Monate, zuletzt 2026“. */
export function evidenceText(s: { projects: number; months: number; lastYear: number | null }): string {
  if (!s.projects) return "im CV genannt, ohne Projektbeleg";
  return [`${s.projects} ${s.projects === 1 ? "Projekt" : "Projekte"}`, s.months ? `${s.months} ${s.months === 1 ? "Monat" : "Monate"}` : "", s.lastYear ? `zuletzt ${s.lastYear}` : ""].filter(Boolean).join(", ");
}

const TITLES = new Set(["dr", "dr.", "prof", "prof.", "dipl", "dipl.", "ing", "ing.", "rer", "rer.", "nat", "nat.", "med", "med.", "mba", "msc", "bsc", "ma", "ba"]);
const nameTokens = (s: string) => cleanLabel(s).toLowerCase().split(/[\s,.-]+/).filter((x) => x && !TITLES.has(x) && !TITLES.has(`${x}.`));
/** Gehört die Datei dem Namen nach zur Person? Titel und Reihenfolge zählen nicht; jeder Namensteil der Person muss vorkommen. */
export function sameName(personName: string, cvName: string): boolean {
  const a = nameTokens(personName);
  const b = new Set(nameTokens(cvName));
  return a.length > 0 && a.every((x) => b.has(x));
}

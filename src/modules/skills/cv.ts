import { z } from "zod";
import { ValidationError } from "@/lib/errors";
import { rank, validLevel } from "./levels";
import { STANDARD_TERM_MAP } from "./standard-terms";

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
  const master = isMaster(json);
  const form = master ? "Master-JSON" : "CV Version 1.0";
  let input: unknown = json;
  if (master) {
    const m = masterSchema.safeParse(json);
    if (!m.success) throw new ValidationError(`Die Datei passt nicht zur Form „${form}“ (Stelle: ${m.error.issues[0]?.path.join(".") || "Datei"}).`);
    input = fromMaster(m.data);
  }
  const r = cvSchema.safeParse(input);
  if (!r.success) {
    const at = r.error.issues[0]?.path.join(".") || "Datei";
    throw new ValidationError(at === "version" ? "Die Datei hat weder die Form „CV Version 1.0“ noch „Master-JSON“." : `Die Datei passt nicht zur Form „${form}“ (Stelle: ${at}).`);
  }
  return r.data;
}

export type CvForm = "V1" | "MASTER" | "UNKNOWN";
/** Welche Form hat die Datei? Wirft, wenn sie zu groß oder kein JSON-Objekt ist. Unbekannte Formen liest – wenn eingeschaltet – der KI-Dienst. */
export function detectCvForm(raw: string): CvForm {
  if (Buffer.byteLength(raw, "utf8") > CV_MAX_BYTES) throw new ValidationError("Die Datei ist größer als 1 MB.");
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new ValidationError("Die Datei ist kein gültiges JSON.");
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) throw new ValidationError("Die Datei enthält kein CV (erwartet wird ein JSON-Objekt).");
  if (isMaster(json)) return "MASTER";
  const o = json as { version?: unknown; profil?: unknown };
  return o.version === "1.0" && typeof o.profil === "object" && o.profil !== null ? "V1" : "UNKNOWN";
}

const CONTACT_KEY = /e[-_ ]?mail|phone|telefon|mobil|handy|fax|adresse|address|anschrift|stra(ss|ß)e|street|plz|zip|geburt|birth|wohnort|location|standort|linkedin|xing|website|url|foto|photo|bild|gehalt|salary|tagessatz|rate/i;
/** Datei für den KI-Dienst: ohne Felder mit Kontaktdaten, Anschrift, Geburtsdatum, Bild oder Vergütung – gleich wie tief sie liegen. */
export function redactForAi(raw: string): string {
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => !CONTACT_KEY.test(k)).map(([k, x]) => [k, strip(x)]));
    return v;
  };
  return JSON.stringify(strip(JSON.parse(raw)));
}

export type AiCv = { name: string; id?: string | null; positionen: string[]; kompetenzen: string[]; zertifikate: string[]; sprachen: { sprache: string; niveau?: string | null }[]; branchen: string[]; projekte: { von?: string | null; bis?: string | null; kompetenzen: string[] }[]; abgeleitet?: { eintrag: string; stufe: number; projekte?: number[]; beleg: string }[]; zuordnung?: { begriff: string; eintrag: string }[] };
/** Vom KI-Dienst aus der Erfahrung abgeleiteter Katalogeintrag – nach der Prüfung: gültige Nummer, wörtlicher Beleg, Stufe 1 oder 2 */
export type DerivedSkill = { code: string; level: "1" | "2"; projects: number; months: number; lastYear: number | null };
export const NO_CV_ID = "ohne-kennung";

/**
 * Antwort des KI-Dienstes an der Datei festmachen: Übernommen wird nur, was wörtlich in der Datei steht. Ein Begriff,
 * den die Datei nicht enthält, wird verworfen und gezählt; steht nicht einmal der Name in der Datei, gilt die ganze
 * Antwort nicht. Ergebnis ist die Form „CV Version 1.0“ – danach gelten dieselben Regeln wie für jede andere Datei.
 */
export function groundCv(ai: AiCv, raw: string, catalogCodes: ReadonlySet<string> = new Set(), today: string = new Date().toISOString().slice(0, 10)): { cv: unknown; dropped: number; derived: DerivedSkill[]; derivedDropped: number; mappings: { term: string; code: string }[] } {
  const flat = raw.normalize("NFC").toLowerCase().replace(/\s+/g, " ");
  const inFile = (v: string) => {
    const t = v.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
    return t.length > 0 && flat.includes(t);
  };
  if (!inFile(ai.name)) throw new ValidationError("Der KI-Dienst konnte den Namen der Person in der Datei nicht sicher lesen. Es wurde nichts übernommen.");
  let dropped = 0;
  const keep = (xs: string[]) => xs.filter((x) => { const ok = inFile(x) && normalizeTerm(x) !== ""; if (!ok) dropped++; return ok; });
  const dayOrNull = (v: string | null | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && flat.includes(v.slice(0, 4)) ? v : null);
  const cv = {
      version: "1.0",
      profil: {
        id: ai.id && inFile(ai.id) ? ai.id : NO_CV_ID,
        name: ai.name,
        positionen: keep(ai.positionen).slice(0, 10),
        kompetenzen: keep(ai.kompetenzen),
        zertifikate: keep(ai.zertifikate),
        sprachen: ai.sprachen.filter((s) => { const ok = inFile(s.sprache); if (!ok) dropped++; return ok; }).map((s) => ({ sprache: s.sprache, niveau: s.niveau && inFile(s.niveau) ? s.niveau : null })),
        branchen: keep(ai.branchen),
        projekte: ai.projekte.map((p) => ({ von: dayOrNull(p.von), bis: dayOrNull(p.bis), kompetenzen: keep(p.kompetenzen) })),
      },
  };
  // Abgeleitetes: nur zu Einträgen des Katalogs, nur mit wörtlichem Beleg aus der Datei (mindestens 12 Zeichen), Stufe 1 oder 2.
  // Der Beleg dient allein dieser Prüfung – er wird nicht gespeichert.
  const best = new Map<string, DerivedSkill>();
  let derivedDropped = 0;
  for (const d of ai.abgeleitet ?? []) {
    const quote = d.beleg.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
    if (!catalogCodes.has(d.eintrag) || quote.length < 12 || !flat.includes(quote)) {
      derivedDropped++;
      continue;
    }
    const idx = [...new Set((d.projekte ?? []).filter((i) => Number.isInteger(i) && i >= 0 && i < cv.profil.projekte.length))];
    const span = calendarMonths(idx.map((i) => cv.profil.projekte[i]!), today);
    const level = Number(d.stufe) >= MAX_PROPOSED_LEVEL && idx.length > 0 ? "2" : "1"; // Stufe 2 nur mit Projektbezug
    const prev = best.get(d.eintrag);
    if (!prev || Number(level) > Number(prev.level) || span.months > prev.months) best.set(d.eintrag, { code: d.eintrag, level: prev && Number(prev.level) > Number(level) ? prev.level : level, projects: Math.max(idx.length, prev?.projects ?? 0), months: Math.max(span.months, prev?.months ?? 0), lastYear: span.lastYear ?? prev?.lastYear ?? null });
  }
  // Zuordnung eines Begriffs der Datei zu einem Katalogeintrag: nur für Begriffe, die wörtlich dastehen, nur auf Nummern
  // des Katalogs, je Begriff ein Eintrag. Die Stufe kommt wie immer aus dem Beleg des Begriffs, nicht vom KI-Dienst.
  const mappings = new Map<string, string>();
  for (const z of ai.zuordnung ?? []) {
    const term = normalizeTerm(z.begriff);
    if (term && inFile(z.begriff) && catalogCodes.has(z.eintrag) && !mappings.has(term)) mappings.set(term, z.eintrag);
    else derivedDropped++;
  }
  return { cv, dropped, derived: [...best.values()].sort((a, b) => a.code.localeCompare(b.code)), derivedDropped, mappings: [...mappings].map(([term, code]) => ({ term, code })) };
}

// ── e174: zweite Form „Master-JSON“ (für eine Ausschreibung aufbereiteter CV) ─────────────────────────────────────────
// Gelesen werden dieselben Arten von Angaben wie bei Version 1.0. Alles Ausschreibungsbezogene (Zusammenfassung,
// Anforderungsabgleich, Kunde der Ausschreibung, Kontaktdaten, Suchbegriffe) wird nicht gelesen. Die Mail der Datei ist
// eine Kontaktadresse und oft privat – sie wird nicht mit der dienstlichen Adresse verglichen; gebunden wird an berater_id.

const isMaster = (json: unknown): boolean => typeof json === "object" && json !== null && typeof (json as { version?: unknown }).version === "string" && /^Master-JSON\b/i.test((json as { version: string }).version);
const list = (max: number) => z.array(text(300)).max(max).nullish();
const masterSchema = z.object({
  berater_id: z.string().trim().min(1).max(100),
  person: z.object({ full_name: z.string().trim().min(1).max(200), current_title: text(200).nullish() }),
  domains: list(100),
  skills: z.object({ fachlichkeiten: list(500), tools_frameworks: list(500), methodologies: list(500) }).nullish(),
  clusters_technologien: z.array(z.object({ items: list(300) })).max(100).nullish(),
  certificates_with_year: z.array(z.object({ name: text(300) })).max(200).nullish(),
  quick_facts_rfp: z.object({ languages_top: list(50) }).nullish(),
  projects: z.array(z.object({ Zeitraum: text(60).nullish(), "Tools/Methoden": list(300) })).max(300).nullish(),
});

/** „2023-08 – 2024-01“, „2026-01 – aktuell“, „2025 – aktuell“, „2021“ → Beginn und Ende als Tag; ohne lesbaren Beginn kein Zeitraum. */
export function parsePeriod(raw: string | null | undefined): { von: string | null; bis: string | null } {
  const parts = (raw ?? "").split(/\s*(?:–|—|-(?!\d{2}\b)|bis)\s*/i).map((x) => x.trim()).filter(Boolean);
  const point = (v: string | undefined, end: boolean): string | null => {
    const m = /^(\d{4})(?:-(\d{2}))?$/.exec(v ?? "");
    if (!m) return null;
    const month = m[2] ?? (end ? "12" : "01");
    return Number(month) >= 1 && Number(month) <= 12 ? `${m[1]}-${month}-01` : null;
  };
  const von = point(parts[0], false);
  if (!von) return { von: null, bis: null };
  // ohne zweiten Teil gilt das genannte Jahr bzw. der Monat; „aktuell“ und Ähnliches heißt: läuft noch
  return { von, bis: parts.length === 1 ? point(parts[0], true) : point(parts[1], true) };
}

/** „Englisch C2“ → Sprache und Niveau; ohne erkennbares Niveau bleibt die ganze Angabe die Sprache. */
function splitLanguage(raw: string): { sprache: string; niveau: string | null } {
  const m = /^(.*\S)\s+(A1|A2|B1|B2|C1|C2|native|muttersprache|muttersprachlich|verhandlungssicher|fließend)$/i.exec(raw.trim());
  return m ? { sprache: m[1]!.replace(/[:(–-]\s*$/, "").trim(), niveau: m[2]! } : { sprache: raw.trim(), niveau: null };
}

function fromMaster(m: z.infer<typeof masterSchema>): unknown {
  const cut = (xs: string[] | null | undefined) => (xs ?? []).map((x) => x.slice(0, 200));
  return {
    version: "1.0",
    profil: {
      id: m.berater_id,
      name: m.person.full_name,
      positionen: m.person.current_title ? [m.person.current_title] : [],
      zertifikate: cut((m.certificates_with_year ?? []).map((c) => c.name)),
      sprachen: (m.quick_facts_rfp?.languages_top ?? []).map((l) => splitLanguage(l.slice(0, 100))),
      branchen: cut(m.domains),
      kompetenzen: cut([...(m.skills?.fachlichkeiten ?? []), ...(m.skills?.tools_frameworks ?? []), ...(m.skills?.methodologies ?? []), ...(m.clusters_technologien ?? []).flatMap((c) => c.items ?? [])]),
      projekte: (m.projects ?? []).map((p) => ({ ...parsePeriod(p.Zeitraum), kompetenzen: cut(p["Tools/Methoden"]) })),
    },
  };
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

export const CV_SOURCES = ["KOMPETENZ", "ZERTIFIKAT", "BRANCHE", "SPRACHE", "ABGELEITET"] as const;
export type CvSource = (typeof CV_SOURCES)[number];
export const CV_SOURCE_LABEL: Record<CvSource, string> = { KOMPETENZ: "Kompetenz", ZERTIFIKAT: "Zertifikat", BRANCHE: "Branche", SPRACHE: "Sprache", ABGELEITET: "abgeleitet" };
/** Anzeige eines abgeleiteten Eintrags – bewusst ohne Text aus dem CV oder vom KI-Dienst */
export const DERIVED_LABEL = "vom KI-Dienst aus der Erfahrung abgeleitet";
/** Höchste Stufe, die je aus einem CV vorgeschlagen wird (Junior-Niveau: Anwenden). Darüber wählt nur die Person selbst. */
export const MAX_PROPOSED_LEVEL = 2;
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
  if (scale === "CEFR") return t.source !== "ABGELEITET" && t.level && validLevel("CEFR", t.level) ? t.level : null;
  // abgeleitet: die Stufe des KI-Dienstes gilt nur als 1 oder 2 – alles andere wird auf die Grenze zurückgeführt
  if (t.source === "ABGELEITET") return Number(t.level) >= MAX_PROPOSED_LEVEL ? String(MAX_PROPOSED_LEVEL) : "1";
  return t.projects > 0 ? String(MAX_PROPOSED_LEVEL) : "1";
}

export type EntryLite = { id: string; code: string; name: string; area: string; scale: string; status: string };
export type MapRow = { term: string; kind: string; entryCodes: string[] };

/** Passt der Bereich des Eintrags zur Herkunft des Begriffs? Sprachen nur zu Sprachen, Branchen nur zu Branchen. */
export function areaFits(source: CvSource, area: string): boolean {
  if (source === "SPRACHE") return area === "LANGUAGE";
  if (source === "BRANCHE") return area === "INDUSTRY";
  if (source === "ABGELEITET") return area !== "LANGUAGE"; // Sprachen werden nie abgeleitet
  return area !== "LANGUAGE" && area !== "INDUSTRY";
}

export type Via = "CHOICE" | "DIRECT" | "MAP" | "STANDARD" | "WISH" | "KEYWORD" | "NONE";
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
  // die Entscheidung der Geschäftsführung geht jeder Automatik vor – auch „bleibt Stichwort“
  const keys = termKeys(t.term);
  const row = keys.map((k) => map.get(k)).find((r) => r && r.kind !== "PROPOSED");
  if (row?.kind === "MAP") {
    const hit = usable.filter((e) => row.entryCodes.includes(e.code));
    if (hit.length) return { via: "MAP", entries: hit };
  }
  if (row?.kind === "WISH" || row?.kind === "KEYWORD") return { via: row.kind, entries: [] };
  // übliche Schreibweisen: Herstellername davor, Zertifikatsstufe oder Versionsnummer dahinter, Werkzeugname vor dem Doppelpunkt
  const smart = usable.filter((e) => entryKeys(e.name).some((k) => keys.includes(k))).sort((a, b) => a.code.localeCompare(b.code));
  if (smart.length) return { via: "DIRECT", entries: [smart[0]!] }; // bei mehreren (z. B. zwei Jira-Einträge) der grundlegende
  const std = keys.map((k) => STANDARD.get(k)).find(Boolean);
  if (std) {
    const hit = usable.filter((e) => std.includes(e.code));
    if (hit.length) return { via: "STANDARD", entries: hit };
  }
  return { via: "NONE", entries: [] };
}

const STANDARD = new Map(STANDARD_TERM_MAP.map((r) => [r.term, r.entryCodes]));
const VENDOR = /^(?:microsoft|ms|adobe|atlassian)\s+/;
const SUFFIX = /\s+(?:foundation|practitioner|professional|certified|zertifiziert|zertifikat|zertifizierung|masterclass|grundlagen|basics|advanced|level\s*\d+|i{1,3}|v?\d+(?:\.\d+)*)$/;
/** Vergleichsformen eines Begriffs: wie genannt, ohne Herstellernamen davor, ohne Zertifikatsstufe oder Versionsnummer dahinter. */
export function termKeys(term: string): string[] {
  const out = new Set([term]);
  for (const base of [term, term.replace(VENDOR, "")]) {
    let k = base;
    for (let i = 0; i < 3; i++) {
      out.add(k);
      const next = k.replace(SUFFIX, "");
      if (next === k || next.length < 2) break;
      k = next;
    }
  }
  return [...out].filter((k) => k.length >= 2);
}
/** Vergleichsformen eines Katalogeintrags: der Name und – bei „Werkzeug: Tätigkeit“ – der Teil vor dem Doppelpunkt. */
export function entryKeys(name: string): string[] {
  const full = normalizeTerm(name);
  const head = full.includes(":") ? full.split(":")[0]!.trim() : "";
  return head.length >= 2 ? [full, head] : [full];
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

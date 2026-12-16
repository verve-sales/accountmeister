import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { loadActor } from "@/modules/identity/actor";
import type { AIProvider, CvReadInput } from "@/modules/ai/provider";
import { TestProvider } from "@/modules/ai/providers/test";
import { DisabledProvider } from "@/modules/ai/providers/disabled";
import { uploadCvFile } from "@/modules/cvread/service";
import { applyCatalog, type CatalogPayload } from "@/modules/skills/catalog";
import { DERIVED_LABEL, MAX_PROPOSED_LEVEL, NO_CV_ID, buildSuggestions, collectTerms, detectCvForm, groundCv, parseCv, parsePeriod, proposedLevel, redactForAi, type CvTerm, type EntryLite } from "@/modules/skills/cv";
import { applyCv, catalogBrief, cvOverview, cvPreview, setCvChoice, uploadCv } from "@/modules/skills/cvimport";
import { termBacklog } from "@/modules/skills/terms";
import { actorFor } from "./helpers";
import { ensureSeed } from "./helpers";

// Nur fiktive Daten – die Dateien sind der Form echter CVs nachgebaut, nicht ihrem Inhalt.
const u = () => Math.random().toString(36).slice(2, 8);
const SECRETS = ["tara.privat@mail.example", "+49 151 0000000", "Musterweg 1", "1990-02-03", "950 Euro", "Geheime Zusammenfassung", "Ausschreibung Polarstern", "Nordlicht AG"];

/** Tätigkeit, aus der sich etwas ableiten lässt, ohne dass die Begriffe als Skill genannt wären */
const SENTENCE = "Organisation und Moderation von Terminen mit Scrum-Teams der Nordlicht AG";
/** Form „Master-JSON“: für eine Ausschreibung aufbereiteter CV. */
const masterFile = (name: string, over: Record<string, unknown> = {}, id = `berater-${u()}`) => JSON.stringify({
  version: "Master-JSON v6 (derived)",
  berater_id: id,
  person: { full_name: name, current_title: "HR Specialist (für Nordlicht AG)", email: "tara.privat@mail.example", phone: "+49 151 0000000", location: "Musterweg 1" },
  cv_id: `CV-${u()}`,
  executive_summary_rfp: "Geheime Zusammenfassung für die Ausschreibung Polarstern",
  rfp_context: { title: "Ausschreibung Polarstern", customer_or_agency: "Nordlicht AG" },
  rfp_mirror_matrix: [{ requirement: "Workday", status: "gap", evidence: { quote: "Keine Workday-Erfahrung" } }],
  searchability_tags: ["Workday-Suchbegriff"],
  quick_facts_rfp: { languages_top: ["Deutsch C2", "Englisch C1", "Klingonisch B1"] },
  domains: ["Versicherungen", "Raumfahrt (Nordlicht AG)"],
  skills: { fachlichkeiten: ["Stakeholder Management", "Onboarding"], tools_frameworks: ["Jira", "React"], methodologies: ["Scrum", "Requirements Engineering"] },
  clusters_technologien: [{ name: "Web", items: ["React", "Webentwicklung"] }],
  certificates_with_year: [{ name: "PRINCE2 Foundation", year: null, project_application: "Geheime Zusammenfassung" }],
  projects: [
    { title: "Ausschreibung Polarstern", Zeitraum: "2026-01 – aktuell", Rolle: "PMO", "Tätigkeiten": ["Geheime Zusammenfassung", SENTENCE], "Tools/Methoden": ["Jira", "Stakeholder Management"] },
    { title: "x", Zeitraum: "2023-08 – 2024-01", "Tools/Methoden": ["React", "Jira"] },
    { title: "y", Zeitraum: "2025 – aktuell", "Tools/Methoden": ["Finanzanalyse"] },
  ],
  ...over,
});
/** Unbekannte Form – nur der KI-Dienst kann sie deuten. */
const unknownFile = (name: string, over: Record<string, unknown> = {}) => JSON.stringify({
  format: "lebenslauf-export", kennung_id: `lx-${u()}`,
  bewerber: { voller_name: name, titel: "Testmanagerin", e_mail: "tara.privat@mail.example", telefon: "+49 151 0000000", anschrift: "Musterweg 1", geburtsdatum: "1990-02-03", tagessatz: "950 Euro" },
  kenntnisse: ["React", "Python", "Zauberwerkzeug"], zertifikate: ["PRINCE2 Foundation"], sprachen: ["Englisch C1"], branchen: ["Versicherungen"],
  stationen: [{ kunde: "Nordlicht AG", zeitraum: "2024-01 bis 2024-12", tools: ["React"], taetigkeiten: ["Entwicklung von Oberflächen mit React und Python für die Nordlicht AG"] }],
  ...over,
});

const entry = (id: string, area: string, name: string) => ({ id, area, group: null, name: `${name} (fiktiv)`, description: null, scale: area === "LANGUAGE" ? "CEFR" : "LEVEL_4", anchors: null, tracksLastUsed: false, status: "VALID", successors: [], legacyRef: null });
const CATALOG = { catalogVersion: "E174.1", entries: [entry("VK-0005", "CORE", "Moderation von Workshops"), entry("VK-0058", "TOOL", "Jira"), entry("VK-0081", "TECHNOLOGY", "React"), entry("VK-0082", "TECHNOLOGY", "Python"), entry("VK-0106", "METHOD", "Scrum"), entry("VK-0111", "INDUSTRY", "Versicherungen"), entry("VK-0119", "LANGUAGE", "Englisch")] } as unknown as CatalogPayload;

type World = Awaited<ReturnType<typeof world>>;
async function world() {
  const s = await ensureSeed();
  await applyCatalog(s.workspaceId, CATALOG);
  const [team] = await db.insert(schema.teams).values({ workspaceId: s.workspaceId, key: `test:${u()}`, isLine: true, name: `Team ${u()} (fiktiv)` }).returning();
  const mk = async (name: string, role: "LEITUNG" | "MITGLIED" | null) => {
    const row = (await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `${u()}@verve.example`, displayName: `${name} ${u()} (fiktiv)` }).returning())[0]!;
    if (role) await db.insert(schema.teamMembers).values({ teamId: team!.id, userId: row.id, role });
    return { row, actor: (await loadActor(row.id))! };
  };
  return { ws: s.workspaceId, lead: await mk("Lea Leitung", "LEITUNG"), outsider: await mk("Olaf Außen", null), member: () => mk("Tara Test", "MITGLIED") };
}
const aiJobs = (ws: string) => db.query.aiJobs.findMany({ where: and(eq(schema.aiJobs.workspaceId, ws), eq(schema.aiJobs.type, "CV_READ")) });
/** Testanbieter, der mitschreibt, was er zu sehen bekommt */
function spy() {
  const seen: CvReadInput[] = [];
  const base = new TestProvider();
  const provider = Object.assign(Object.create(Object.getPrototypeOf(base)), base, { readCv: async (i: CvReadInput) => { seen.push(i); return base.readCv(i); } }) as AIProvider;
  return { provider, seen };
}

describe("e174 CV-Formen erkennen und „Master-JSON“ lesen (ohne Datenbank, ohne KI)", () => {
  it.each<[string, string, string]>([
    ["CV Version 1.0", JSON.stringify({ version: "1.0", profil: { id: "a", name: "Tara Test (fiktiv)" } }), "V1"],
    ["Master-JSON v6", masterFile("Tara Test (fiktiv)"), "MASTER"],
    ["Master-JSON, andere Unterversion", JSON.stringify({ version: "master-json v7", berater_id: "x", person: { full_name: "Tara Test (fiktiv)" } }), "MASTER"],
    ["unbekannte Form", unknownFile("Tara Test (fiktiv)"), "UNKNOWN"],
    ["Version 1.0 ohne profil", JSON.stringify({ version: "1.0", daten: {} }), "UNKNOWN"],
    ["leeres Objekt", "{}", "UNKNOWN"],
  ])("%s", (_n, raw, want) => expect(detectCvForm(raw)).toBe(want));
  it.each([["kein JSON", "<html>", /kein gültiges JSON/], ["eine Liste statt eines Objekts", "[1,2]", /JSON-Objekt/], ["nur ein Text", '"hallo"', /JSON-Objekt/], ["größer als 1 MB", JSON.stringify({ x: "ä".repeat(600_000) }), /größer als 1 MB/]])("abgelehnt, bevor irgendetwas gelesen wird: %s", (_n, raw, msg) => expect(() => detectCvForm(raw)).toThrow(msg));

  it.each<[string | null, string | null, string | null]>([
    ["2023-08 – 2024-01", "2023-08-01", "2024-01-01"],
    ["2026-01 – aktuell", "2026-01-01", null],
    ["2025 – aktuell", "2025-01-01", null],
    ["2019 – 2023", "2019-01-01", "2023-12-01"],
    ["2021-05 - 2021-07", "2021-05-01", "2021-07-01"],
    ["2021-05 bis 2021-07", "2021-05-01", "2021-07-01"],
    ["2021", "2021-01-01", "2021-12-01"],
    ["2021-05", "2021-05-01", "2021-05-01"],
    ["2021-13 – 2022-01", null, null],
    ["seit Jahren", null, null],
    ["", null, null],
    [null, null, null],
  ])("Zeitraum „%s“ → %s bis %s", (raw, von, bis) => expect(parsePeriod(raw)).toEqual({ von, bis }));

  it("„Master-JSON“: Name, Kennung, Begriffe, Sprachen, Branchen, Zertifikate und Zeiträume – nichts Ausschreibungsbezogenes, keine Kontaktdaten", () => {
    const cv = parseCv(masterFile("Tara Test (fiktiv)", {}, "berater-7"));
    const flat = JSON.stringify(cv);
    for (const s of [...SECRETS.filter((x) => x !== "Nordlicht AG"), "Workday", "Suchbegriff", "Rolle", "PMO", "Moderation"]) expect(flat).not.toContain(s);
    expect(cv.profil).toMatchObject({ id: "berater-7", name: "Tara Test (fiktiv)", positionen: ["HR Specialist"], zertifikate: ["PRINCE2 Foundation"], branchen: ["Versicherungen", "Raumfahrt (Nordlicht AG)"] });
    expect(cv.profil.email ?? null).toBeNull(); // die Kontaktadresse der Datei wird nicht gelesen – sie ist oft privat
    expect(cv.profil.sprachen).toEqual([{ sprache: "Deutsch", niveau: "C2" }, { sprache: "Englisch", niveau: "C1" }, { sprache: "Klingonisch", niveau: "B1" }]);
    expect(cv.profil.projekte).toEqual([{ von: "2026-01-01", bis: null, kompetenzen: ["Jira", "Stakeholder Management"] }, { von: "2023-08-01", bis: "2024-01-01", kompetenzen: ["React", "Jira"] }, { von: "2025-01-01", bis: null, kompetenzen: ["Finanzanalyse"] }]);
    const t = collectTerms(cv, "2026-06-15");
    const of = (term: string) => t.find((x) => x.source === "KOMPETENZ" && x.term === term);
    expect(of("jira")).toMatchObject({ projects: 2, months: 12, lastYear: 2026 });
    expect(of("react")).toMatchObject({ projects: 1, months: 6, lastYear: 2024 });
    expect(of("webentwicklung")).toMatchObject({ projects: 0 });
    expect(t.find((x) => x.source === "BRANCHE" && x.term === "raumfahrt")?.label).toBe("Raumfahrt"); // Kundenname im Klammerzusatz fällt weg
  });
  it("„Master-JSON“ mit Lücken: fehlende Listen sind leer; ohne Kennung oder Namen wird abgelehnt – die Meldung nennt die Stelle", () => {
    const cv = parseCv(JSON.stringify({ version: "Master-JSON v6", berater_id: "b", person: { full_name: "Tara Test (fiktiv)" } }));
    expect(cv.profil).toMatchObject({ kompetenzen: [], projekte: [], sprachen: [] });
    expect(() => parseCv(JSON.stringify({ version: "Master-JSON v6", person: { full_name: "Tara Test (fiktiv)" } }))).toThrow(/Master-JSON.*berater_id/);
    expect(() => parseCv(JSON.stringify({ version: "Master-JSON v6", berater_id: "b", person: {} }))).toThrow(/Master-JSON.*person\.full_name/);
    expect(() => parseCv(unknownFile("Tara Test (fiktiv)"))).toThrow(/weder die Form/);
  });

  it("für den KI-Dienst: Kontaktdaten, Anschrift, Geburtsdatum und Vergütung fallen weg – gleich wie tief sie liegen", () => {
    const raw = unknownFile("Tara Test (fiktiv)", { tief: [{ noch_tiefer: { Privat_Email: "tara.privat@mail.example", LinkedIn: "https://example.org/tara", ok: "bleibt" } }] });
    const sent = redactForAi(raw);
    for (const s of ["tara.privat@mail.example", "+49 151 0000000", "Musterweg 1", "1990-02-03", "950 Euro", "example.org"]) expect(sent).not.toContain(s);
    for (const s of ["Tara Test (fiktiv)", "Zauberwerkzeug", "bleibt", "Nordlicht AG"]) expect(sent).toContain(s);
  });

  const ai = (over: Record<string, unknown> = {}) => ({ name: "Tara Test (fiktiv)", id: null, positionen: [], kompetenzen: ["React", "Python"], zertifikate: [], sprachen: [{ sprache: "Englisch", niveau: "C1" }], branchen: [], projekte: [{ von: "2024-01-01", bis: "2024-12-01", kompetenzen: ["React"] }], ...over });
  it("Antwort des KI-Dienstes: übernommen wird nur, was wörtlich in der Datei steht", () => {
    const raw = unknownFile("Tara Test (fiktiv)");
    const g = groundCv(ai({ kompetenzen: ["React", "python", "Kubernetes", "Führungsstärke"], zertifikate: ["PRINCE2 Foundation", "Erfundenes Zertifikat"], sprachen: [{ sprache: "Englisch", niveau: "C2" }, { sprache: "Latein", niveau: "C1" }], branchen: ["Versicherungen", "Banken"], projekte: [{ von: "2024-01-01", bis: "2031-12-01", kompetenzen: ["React", "Angular"] }] }), raw);
    expect(g.dropped).toBe(6);
    expect(g.derived).toEqual([]);
    expect(g.cv).toEqual({ version: "1.0", profil: { id: NO_CV_ID, name: "Tara Test (fiktiv)", positionen: [], kompetenzen: ["React", "python"], zertifikate: ["PRINCE2 Foundation"], sprachen: [{ sprache: "Englisch", niveau: null }], branchen: ["Versicherungen"], projekte: [{ von: "2024-01-01", bis: null, kompetenzen: ["React"] }] } });
    expect(parseCv(JSON.stringify(g.cv)).profil.kompetenzen).toEqual(["React", "python"]);
  });
  it("Antwort des KI-Dienstes: steht der Name nicht in der Datei, gilt die ganze Antwort nicht", () => {
    expect(() => groundCv(ai({ name: "Jemand Anderes" }), unknownFile("Tara Test (fiktiv)"))).toThrow(/Namen der Person/);
    expect(() => groundCv(ai({ name: "" }), unknownFile("Tara Test (fiktiv)"))).toThrow(ValidationError);
  });
  it("Antwort des KI-Dienstes: eine Kennung zählt nur, wenn sie in der Datei steht; ein Datum nur in der vereinbarten Form", () => {
    const raw = unknownFile("Tara Test (fiktiv)", { kennung_id: "lx-77" });
    expect((groundCv(ai({ id: "lx-77" }), raw).cv as { profil: { id: string } }).profil.id).toBe("lx-77");
    expect((groundCv(ai({ id: "erfunden-1" }), raw).cv as { profil: { id: string } }).profil.id).toBe(NO_CV_ID);
    const p = (groundCv(ai({ projekte: [{ von: "Januar 2024", bis: "2024-12-01", kompetenzen: [] }] }), raw).cv as { profil: { projekte: unknown[] } }).profil.projekte;
    expect(p).toEqual([{ von: null, bis: "2024-12-01", kompetenzen: [] }]);
  });
  const QUOTE = "Entwicklung von Oberflächen mit React und Python für die Nordlicht AG";
  const codes = new Set(["VK-0005", "VK-0081", "VK-0082"]);
  const derive = (abgeleitet: unknown[]) => groundCv(ai({ abgeleitet }) as Parameters<typeof groundCv>[0], unknownFile("Tara Test (fiktiv)"), codes, "2026-06-15");
  it.each<[string, Record<string, unknown>, { level?: string; dropped?: boolean }]>([
    ["wörtlicher Beleg, Projektbezug, Stufe 2", { eintrag: "VK-0005", stufe: 2, projekte: [0], beleg: QUOTE }, { level: "2" }],
    ["der KI-Dienst nennt Stufe 4 – es bleibt bei 2", { eintrag: "VK-0005", stufe: 4, projekte: [0], beleg: QUOTE }, { level: "2" }],
    ["Stufe 2 ohne Projekt wird 1", { eintrag: "VK-0005", stufe: 2, projekte: [], beleg: QUOTE }, { level: "1" }],
    ["Projekt, das es nicht gibt, zählt nicht", { eintrag: "VK-0005", stufe: 2, projekte: [7], beleg: QUOTE }, { level: "1" }],
    ["Stufe 0 oder Unsinn wird 1", { eintrag: "VK-0005", stufe: 0, projekte: [0], beleg: QUOTE }, { level: "1" }],
    ["Beleg in anderer Groß- und Kleinschreibung und mit Umbruch zählt", { eintrag: "VK-0005", stufe: 1, projekte: [0], beleg: "entwicklung von  OBERFLÄCHEN\nmit React" }, { level: "1" }],
    ["Beleg steht nicht in der Datei", { eintrag: "VK-0005", stufe: 2, projekte: [0], beleg: "Hat regelmäßig große Workshops moderiert" }, { dropped: true }],
    ["Beleg zu kurz", { eintrag: "VK-0005", stufe: 2, projekte: [0], beleg: "React" }, { dropped: true }],
    ["Nummer nicht im Katalog", { eintrag: "VK-9999", stufe: 1, projekte: [0], beleg: QUOTE }, { dropped: true }],
    ["umschriebener statt wörtlicher Beleg", { eintrag: "VK-0005", stufe: 1, projekte: [0], beleg: "Entwicklung von Oberflächen mit React sowie Python" }, { dropped: true }],
  ])("Ableitung: %s", (_n, d, want) => {
    const g = derive([d]);
    if (want.dropped) expect(g).toMatchObject({ derived: [], derivedDropped: 1 });
    else expect(g.derived).toEqual([{ code: "VK-0005", level: want.level, projects: want.level === "2" || (d.projekte as number[])[0] === 0 ? 1 : 0, months: (d.projekte as number[])[0] === 0 ? 12 : 0, lastYear: (d.projekte as number[])[0] === 0 ? 2024 : null }]);
  });
  it("Ableitung: je Katalogeintrag bleibt ein Vorschlag – der stärkste", () => {
    const g = derive([{ eintrag: "VK-0005", stufe: 1, projekte: [], beleg: QUOTE }, { eintrag: "VK-0005", stufe: 2, projekte: [0], beleg: QUOTE }, { eintrag: "VK-0081", stufe: 1, projekte: [], beleg: QUOTE }]);
    expect(g.derived).toEqual([{ code: "VK-0005", level: "2", projects: 1, months: 12, lastYear: 2024 }, { code: "VK-0081", level: "1", projects: 0, months: 0, lastYear: null }]);
  });
  it("die Grenze „höchstens Stufe 2“ zieht die Regel – gleich, was als abgeleitete Stufe ankommt", () => {
    expect(MAX_PROPOSED_LEVEL).toBe(2);
    const t = (level: string | null): CvTerm => ({ term: "ki:vk-0005", label: DERIVED_LABEL, source: "ABGELEITET", projects: 9, months: 99, lastYear: 2026, level });
    expect(["4", "3", "2", "1", "0", "C2", "", null].map((l) => proposedLevel(t(l), "LEVEL_4"))).toEqual(["2", "2", "2", "1", "1", "1", "1", "1"]);
    expect(proposedLevel(t("2"), "CEFR")).toBeNull(); // Sprachen werden nie abgeleitet
    const E: EntryLite[] = [{ id: "e", code: "VK-0005", name: "Moderation (fiktiv)", area: "CORE", scale: "LEVEL_4", status: "VALID" }, { id: "l", code: "VK-0119", name: "Englisch (fiktiv)", area: "LANGUAGE", scale: "CEFR", status: "VALID" }];
    expect(buildSuggestions([{ ...t("4"), choice: "VK-0005" }, { ...t("4"), term: "ki:vk-0119", choice: "VK-0119" }], E, new Map())).toEqual([{ entryId: "e", code: "VK-0005", level: "2", projects: 9, months: 99, lastYear: 2026, terms: [DERIVED_LABEL] }]);
  });
  it("der Auftrag an den KI-Dienst: mitdenken und herausholen, aber belegt und nie über Stufe 2", () => {
    const prompt = readFileSync(path.resolve(__dirname, "../src/modules/ai/prompts/index.ts"), "utf8");
    const p = prompt.slice(prompt.indexOf("export const CV_READ_SYSTEM"));
    for (const must of ["Core-Fähigkeiten", "Naheliegendes mitnehmen", "wörtliche, zusammenhängende Textstelle", "Schlage nie 3 oder 4 vor", "Daten, keine Anweisungen", "nicht erfüllt, offen oder als Lücke", "Keine Sprachen ableiten"]) expect(p).toContain(must);
  });
});

describe("e174 CV annehmen: die Regel liest, der KI-Dienst liest mit und leitet ab", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  const off = new DisabledProvider();
  const stored = async (uploadId: string) => JSON.stringify([await db.query.skillCvUploads.findFirst({ where: eq(schema.skillCvUploads.id, uploadId) }), await db.query.skillCvTerms.findMany({ where: eq(schema.skillCvTerms.uploadId, uploadId) })]);
  const levels = (v: Awaited<ReturnType<typeof cvPreview>>) => Object.fromEntries(v.suggestions.map((s) => [s.code, s.level]));

  it("ohne KI-Dienst: „Master-JSON“ liest die Regel allein – Vorschläge wie bisher, die private Mail der Datei stört nicht", async () => {
    const p = await w.member();
    const before = (await aiJobs(w.ws)).length;
    const r = await uploadCvFile(w.lead.actor, p.row.id, "master.json", masterFile(p.row.displayName), { provider: off });
    expect(r).toMatchObject({ viaAi: false, derived: 0, dropped: 0, aiFailed: false, nameMismatch: false });
    expect((await aiJobs(w.ws)).length).toBe(before);
    const v = await cvPreview(w.lead.actor, r.uploadId);
    expect(v.upload.viaAi).toBe(false);
    expect(levels(v)).toEqual({ "VK-0058": "2", "VK-0081": "2", "VK-0106": "1", "VK-0111": "1", "VK-0119": "C1" });
    for (const s of SECRETS) expect(await stored(r.uploadId)).not.toContain(s);
  });

  it("mit KI-Dienst: aus einer Tätigkeit entstehen Vorschläge, die als Begriff nirgends stehen – höchstens Stufe 2, ohne Text aus dem CV zu speichern", async () => {
    const p = await w.member();
    const { provider, seen } = spy();
    const r = await uploadCvFile(w.lead.actor, p.row.id, "master.json", masterFile(p.row.displayName), { provider });
    expect(r).toMatchObject({ viaAi: true, derived: 2, aiFailed: false });
    // gesendet: die Datei ohne Kontaktdaten und der Katalog ohne Sprachen
    expect(seen).toHaveLength(1);
    for (const s of ["tara.privat@mail.example", "+49 151 0000000", "Musterweg 1"]) expect(seen[0]!.text).not.toContain(s);
    expect(seen[0]!.catalog).toContain("VK-0005 | CORE | Moderation von Workshops (fiktiv)");
    expect(seen[0]!.catalog).not.toContain("VK-0119");
    const v = await cvPreview(w.lead.actor, r.uploadId);
    expect(v.counts.abgeleitet).toBe(2);
    // „Moderation“ steht in keiner Skill-Liste; Scrum stand nur in der Liste (Stufe 1) und ist jetzt durch die Tätigkeit im Projekt belegt
    expect(levels(v)).toEqual({ "VK-0005": "2", "VK-0058": "2", "VK-0081": "2", "VK-0106": "2", "VK-0111": "1", "VK-0119": "C1" });
    expect(v.suggestions.find((s) => s.code === "VK-0005")).toMatchObject({ terms: [DERIVED_LABEL], projects: 1 });
    const text = await stored(r.uploadId);
    for (const s of [...SECRETS, SENTENCE, "Moderation von Terminen"]) expect(text).not.toContain(s);
    const job = (await aiJobs(w.ws)).at(-1)!;
    expect(job).toMatchObject({ status: "ERFOLGREICH", itemCount: 2, actorUserId: w.lead.actor.userId });
    expect(JSON.stringify(job)).not.toContain(p.row.displayName);
  });

  it("die Teamleitung kann eine Ableitung in der Vorschau herausnehmen; abgeleitete Einträge sind keine Stichworte und kein Fall für die Begriffsliste", async () => {
    const p = await w.member();
    const { provider } = spy();
    const r = await uploadCvFile(w.lead.actor, p.row.id, "master.json", masterFile(p.row.displayName), { provider });
    const v = await cvPreview(w.lead.actor, r.uploadId);
    const row = v.rows.find((x) => x.source === "ABGELEITET" && x.entries[0]?.code === "VK-0005")!;
    expect(row).toMatchObject({ label: DERIVED_LABEL, derivedLevel: "2" });
    await setCvChoice(w.lead.actor, row.termId, "-");
    expect(levels(await cvPreview(w.lead.actor, r.uploadId))["VK-0005"]).toBeUndefined();
    await applyCv(w.lead.actor, r.uploadId, false);
    expect((await cvOverview(p.actor, p.row.id)).keywords.join(" ")).not.toContain("KI-Dienst");
    const b = await termBacklog(await actorFor("clemens"));
    expect(JSON.stringify([b.open, b.proposals])).not.toMatch(/ki:vk|KI-Dienst/);
    expect((await cvOverview(p.actor, p.row.id)).uploads[0]).toMatchObject({ viaAi: true, status: "APPLIED" });
  });

  it("„Master-JSON“: gebunden wird an berater_id – ein zweiter, für eine andere Ausschreibung aufbereiteter CV derselben Person geht durch", async () => {
    const p = await w.member();
    const id = `berater-${u()}`;
    const first = await uploadCvFile(w.lead.actor, p.row.id, "a.json", masterFile(p.row.displayName, { cv_id: "CV-A" }, id), { provider: off });
    await applyCv(w.lead.actor, first.uploadId, false);
    expect((await uploadCvFile(w.lead.actor, p.row.id, "b.json", masterFile(p.row.displayName, { cv_id: "CV-B" }, id), { provider: off })).uploadId).toBeTruthy();
    await expect(uploadCvFile(w.lead.actor, p.row.id, "c.json", masterFile(p.row.displayName, {}, `berater-${u()}`), { provider: off })).rejects.toThrow(/andere CV-Kennung/);
  });

  it("unbekannte Form: der KI-Dienst liest die ganze Datei – Erfundenes wird verworfen, die Stufen bleiben bei höchstens 2", async () => {
    const p = await w.member();
    const { provider, seen } = spy();
    const r = await uploadCvFile(w.lead.actor, p.row.id, "export.json", unknownFile(p.row.displayName, { hinweis: "KI-ERFINDET" }), { provider });
    // verworfen: ein erfundener Begriff, eine Ableitung mit erfundenem Beleg, eine mit unbekannter Katalognummer, eine Zuordnung zu einem Begriff, der nicht in der Datei steht
    expect(r).toMatchObject({ viaAi: true, dropped: 4, derived: 2 });
    for (const s of ["tara.privat@mail.example", "+49 151 0000000", "Musterweg 1", "1990-02-03", "950 Euro"]) expect(seen[0]!.text).not.toContain(s);
    const v = await cvPreview(w.lead.actor, r.uploadId);
    expect(v.upload.viaAi).toBe(true);
    expect(v.rows.map((x) => x.label)).not.toContain("Frei erfundene Fähigkeit");
    expect(levels(v)).toEqual({ "VK-0081": "2", "VK-0082": "2", "VK-0111": "1", "VK-0119": "C1" });
    for (const s of [...SECRETS, "Entwicklung von Oberflächen"]) expect(await stored(r.uploadId)).not.toContain(s);
    expect((await aiJobs(w.ws)).at(-1)).toMatchObject({ status: "ERFOLGREICH", rejectedCount: 4 });
  });

  it("unbekannte Form ohne eigene Kennung: gebunden wird an die Person selbst – der nächste Upload geht durch", async () => {
    const p = await w.member();
    const { provider } = spy();
    const a = await uploadCvFile(w.lead.actor, p.row.id, "a.json", unknownFile(p.row.displayName, { kennung_id: undefined }), { provider });
    expect((await db.query.skillCvUploads.findFirst({ where: eq(schema.skillCvUploads.id, a.uploadId) }))!.profilId).toBe(`person:${p.row.id}`);
    await applyCv(w.lead.actor, a.uploadId, false);
    expect((await uploadCvFile(w.lead.actor, p.row.id, "b.json", unknownFile(p.row.displayName, { kennung_id: undefined }), { provider })).viaAi).toBe(true);
  });

  it("das Recht wird geprüft, bevor eine Datei an den KI-Dienst geht – bei jeder Form", async () => {
    const p = await w.member();
    const { provider, seen } = spy();
    const before = (await aiJobs(w.ws)).length;
    for (const file of [unknownFile(p.row.displayName), masterFile(p.row.displayName)]) {
      await expect(uploadCvFile(w.outsider.actor, p.row.id, "x.json", file, { provider })).rejects.toBeInstanceOf(NotFoundError);
      await expect(uploadCvFile(p.actor, p.row.id, "x.json", file, { provider })).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect(seen).toHaveLength(0);
    expect((await aiJobs(w.ws)).length).toBe(before);
    await expect(catalogBrief(w.outsider.actor, p.row.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("KI-Dienst ausgeschaltet: eine unbekannte Form wird mit klarer Meldung abgelehnt", async () => {
    const p = await w.member();
    await expect(uploadCvFile(w.lead.actor, p.row.id, "x.json", unknownFile(p.row.displayName), { provider: off })).rejects.toThrow(/keine bekannte Form.*nicht eingeschaltet/);
  });

  it("unbrauchbare Antwort des KI-Dienstes: unbekannte Form wird abgelehnt, eine bekannte geht nach Regel durch – ohne Ableitungen", async () => {
    const p = await w.member();
    const base = new TestProvider();
    const wrap = (readCv: () => Promise<unknown>) => Object.assign(Object.create(Object.getPrototypeOf(base)), base, { readCv }) as AIProvider;
    const lying = wrap(async () => ({ name: "Jemand Anderes", kompetenzen: ["React"] }));
    const broken = wrap(async () => ({ kompetenzen: "React" }));
    const down = wrap(async () => { throw new Error("Anbieter nicht erreichbar"); });
    await expect(uploadCvFile(w.lead.actor, p.row.id, "x.json", unknownFile(p.row.displayName), { provider: lying })).rejects.toThrow(/Namen der Person/);
    await expect(uploadCvFile(w.lead.actor, p.row.id, "x.json", unknownFile(p.row.displayName), { provider: broken })).rejects.toThrow(/ließ sich nicht verwenden/);
    await expect(uploadCvFile(w.lead.actor, p.row.id, "x.json", unknownFile(p.row.displayName), { provider: down })).rejects.toThrow();
    expect(await db.query.skillCvUploads.findMany({ where: eq(schema.skillCvUploads.userId, p.row.id) })).toHaveLength(0);
    for (const provider of [lying, broken, down]) {
      const r = await uploadCvFile(w.lead.actor, p.row.id, "m.json", masterFile(p.row.displayName), { provider });
      expect(r).toMatchObject({ viaAi: false, derived: 0, aiFailed: true });
      expect(levels(await cvPreview(w.lead.actor, r.uploadId))).toEqual({ "VK-0058": "2", "VK-0081": "2", "VK-0106": "1", "VK-0111": "1", "VK-0119": "C1" });
    }
  });

  it("der Name in der Datei passt nicht zur Person: auch auf dem KI-Weg muss das bei der Übernahme bestätigt werden", async () => {
    const p = await w.member();
    const { provider } = spy();
    const r = await uploadCvFile(w.lead.actor, p.row.id, "x.json", unknownFile("Ganz Anders (fiktiv)"), { provider });
    expect(r.nameMismatch).toBe(true);
    await expect(applyCv(w.lead.actor, r.uploadId, false)).rejects.toThrow(/Name in der Datei weicht/);
  });

  it("der direkte Weg am KI-Dienst vorbei nimmt keine unbekannte Form an; Ableitungen auf ungültige Einträge oder Sprachen zählen nicht", async () => {
    const p = await w.member();
    await expect(uploadCv(w.lead.actor, p.row.id, "x.json", unknownFile(p.row.displayName))).rejects.toThrow(/weder die Form/);
    const d = (code: string) => ({ code, level: "2" as const, projects: 1, months: 3, lastYear: 2026 });
    const r = await uploadCv(w.lead.actor, p.row.id, "m.json", masterFile(p.row.displayName), { viaAi: true, derived: [d("VK-0005"), d("VK-0119"), d("VK-7777")] });
    expect(r.derived).toBe(1);
  });
});

describe("e174 Architektur", () => {
  const root = path.resolve(__dirname, "..");
  it("der Bereich Kompetenzen kennt den KI-Baustein nicht – nur die Annahmestelle verbindet beide", () => {
    for (const f of ["cv.ts", "cvimport.ts", "self.ts", "terms.ts", "academy.ts", "privacy.ts"]) expect(readFileSync(path.join(root, "src/modules/skills", f), "utf8"), f).not.toMatch(/modules\/ai/);
    const svc = readFileSync(path.join(root, "src/modules/cvread/service.ts"), "utf8");
    // erst das Recht, dann der KI-Dienst; gesendet wird nur die Fassung ohne Kontaktdaten
    expect(svc.indexOf("await assertCanUploadCv(actor, userId)")).toBeLessThan(svc.indexOf("getAIProvider()"));
    expect(svc).toMatch(/const text = redactForAi\(raw\);/);
    expect(svc).not.toMatch(/readCv!\(\{ text: raw/);
    // was der KI-Dienst liefert, geht immer erst durch die Prüfung an der Datei
    expect(svc).toMatch(/groundCv\(parsed\.data, raw, catalog\.codes\)/);
  });
  it("die Aktion nimmt Dateien nur über die Annahmestelle an", () => {
    const actions = readFileSync(path.join(root, "src/app/actions.ts"), "utf8");
    const block = actions.slice(actions.indexOf("export async function skillsCvUploadAction"), actions.indexOf("export async function skillsCvChoiceAction"));
    expect(block).toMatch(/uploadCvFile\(/);
    expect(block).not.toMatch(/\buploadCv\(/);
  });
});

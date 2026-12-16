import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { loadActor, type Actor } from "@/modules/identity/actor";
import { resolveOidcUser } from "@/modules/identity/oidc";
import { academyEligible, academyFixture, buildAssessments, exchangeStatus, fixtureClient, markChangedPersons, personBody, personSyncEnabled, pullAssessments, pullPerson, pushPending, reconcileSelf, retryClarified, runExchange } from "@/modules/skills/academy";
import { applyCatalog, type CatalogPayload } from "@/modules/skills/catalog";
import { areaFits, buildSuggestions, calendarMonths, cefrOf, cleanLabel, collectTerms, evidenceText, matchTerm, normalizeTerm, parseCv, proposedLevel, sameName, type CvTerm, type EntryLite, type MapRow } from "@/modules/skills/cv";
import { applyCv, cvOverview, cvPreview, discardCv, purgeStalePreviews, rederiveSuggestions, resetCv, revokeCv, setCvChoice, uploadCv } from "@/modules/skills/cvimport";
import { academyMembership, assignProfile, confirmPractice, setAcademyMembership } from "@/modules/skills/persons";
import { canPerson, selfInAccountmeister } from "@/modules/skills/policy";
import { PRIVACY_VERSION } from "@/modules/skills/privacy";
import { saveProfile, setProfileStatus } from "@/modules/skills/profiles";
import { decideSuggestion, moveToSuccessor, selfView, setSelf } from "@/modules/skills/self";
import { STANDARD_CATALOG } from "@/modules/skills/standard-catalog";
import { STANDARD_TERM_MAP } from "@/modules/skills/standard-terms";
import { decideTerm, termBacklog, undecideTerm, wishList } from "@/modules/skills/terms";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten – keine echte CV-Datei, keine echten Personen oder Kunden.
const u = () => Math.random().toString(36).slice(2, 8);
const oid = () => "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
const AM = "accountmeister";
const TODAY = "2027-06-15";

const entry = (id: string, area: string, name: string, extra: Record<string, unknown> = {}) => ({ id, area, group: null, name: `${name} (fiktiv)`, description: null, scale: area === "LANGUAGE" ? "CEFR" : "LEVEL_4", anchors: null, tracksLastUsed: false, status: "VALID", successors: [], legacyRef: null, ...extra });
const CATALOG = {
  catalogVersion: "E172.1",
  entries: [
    entry("VK-0001", "CORE", "Beratungskommunikation"),
    entry("VK-0027", "CRAFT", "Anforderungen validieren"),
    entry("VK-0081", "TECHNOLOGY", "React", { tracksLastUsed: true }),
    entry("VK-0082", "TECHNOLOGY", "Python", { tracksLastUsed: true }),
    entry("VK-0111", "INDUSTRY", "Versicherungen"),
    entry("VK-0119", "LANGUAGE", "Englisch"),
    entry("VK-0900", "TOOL", "Altwerkzeug", { status: "RETIRED", successors: ["VK-0901"] }),
    entry("VK-0901", "TOOL", "Neuwerkzeug"),
    entry("VK-0950", "TOOL", "Entwurfswerkzeug", { status: "DRAFT" }),
  ],
} as unknown as CatalogPayload;

const SECRETS = ["Nordlicht AG", "Polarstern", "Geheimer Profiltext", "Aufgabe: Migration", "Universität Musterstadt"];
/** Fiktive CV-Datei. Profiltext, Kunde, Projektname, Aufgaben und Ausbildung dürfen nirgends im Accountmeister landen. */
function cvFile(name: string, over: Record<string, unknown> = {}, id = `cv-${u()}`): string {
  return JSON.stringify({
    version: "1.0",
    profil: {
      id,
      name,
      profil: "Geheimer Profiltext über Projekte bei Nordlicht AG (fiktiv)",
      positionen: ["Testmanagerin (Kunde Nordlicht AG)"],
      ausbildung: [{ abschluss: "M. Sc.", institution: "Universität Musterstadt (fiktiv)", bis: "2015-01-01" }],
      zertifikate: ["Fiktiv-Zertifikat Stufe A"],
      sprachen: [{ sprache: "Englisch", niveau: "C1" }, { sprache: "Klingonisch", niveau: "native" }],
      branchen: ["Versicherungen", "Raumfahrt (Polarstern)"],
      kompetenzen: ["React", "Python", "Zauberwerkzeug", "Beratungskommunikation", "Excel (inkl. Pivot)"],
      projekte: [
        { projekt: "Polarstern (fiktiv)", kunde: "Nordlicht AG (fiktiv)", von: "2024-01-01", bis: "2024-12-01", rollen: ["Testmanagerin"], aufgaben: "Aufgabe: Migration", erfolge: "x", kompetenzen: ["React", "Zauberwerkzeug"] },
        { projekt: "Polarstern II (fiktiv)", kunde: "Nordlicht AG (fiktiv)", von: "2024-06-01", bis: "2025-05-01", kompetenzen: ["React", "Schattenwerkzeug"] },
      ],
      ...over,
    },
  });
}

type World = Awaited<ReturnType<typeof world>>;
async function world() {
  const s = await ensureSeed();
  await applyCatalog(s.workspaceId, CATALOG);
  // e173: alle Testpersonen haben die Datenschutzinformation bestätigt – die Wirkung der fehlenden Bestätigung prüft tests/e173.test.ts
  const mkUser = async (name: string, withOid = true) => {
    const row = (await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `${u()}@verve.example`, displayName: `${name} ${u()} (fiktiv)`, externalSubject: withOid ? oid() : null }).returning())[0]!;
    await db.insert(schema.skillPrivacyAcks).values({ userId: row.id, workspaceId: s.workspaceId, version: PRIVACY_VERSION });
    return row;
  };
  const mkTeam = async (name: string) => (await db.insert(schema.teams).values({ workspaceId: s.workspaceId, key: `test:${u()}`, isLine: true, name: `Team ${name} ${u()} (fiktiv)` }).returning())[0]!;
  const [tA, tB] = [await mkTeam("A"), await mkTeam("B")];
  const [la, la2, lb, m1, m2, m3, so] = [await mkUser("Lea Leitung"), await mkUser("Lio Zweitleitung"), await mkUser("Ben Leitung"), await mkUser("Mia Mitglied"), await mkUser("Max Mitglied"), await mkUser("Moe Mitglied"), await mkUser("Sam Salesops")];
  await db.insert(schema.teamMembers).values([
    { teamId: tA.id, userId: la.id, role: "LEITUNG" }, { teamId: tA.id, userId: la2.id, role: "LEITUNG" }, { teamId: tA.id, userId: m1.id, role: "MITGLIED" }, { teamId: tA.id, userId: m2.id, role: "MITGLIED" },
    { teamId: tB.id, userId: lb.id, role: "LEITUNG" }, { teamId: tB.id, userId: m3.id, role: "MITGLIED" },
  ]);
  await db.insert(schema.roleAssignments).values({ workspaceId: s.workspaceId, userId: so.id, role: "SALES_OPS" });
  const A = async (id: string) => (await loadActor(id))!;
  const entries = await db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, s.workspaceId) });
  const e = (code: string) => entries.find((x) => x.code === code)!.id;
  const member = async (team = tA.id, withOid = true) => {
    const row = await mkUser("Nora Neu", withOid);
    await db.insert(schema.teamMembers).values({ teamId: team, userId: row.id, role: "MITGLIED" });
    return { row, actor: await A(row.id) };
  };
  return { s, ws: s.workspaceId, tA, tB, la: await A(la.id), la2: await A(la2.id), lb: await A(lb.id), m1: await A(m1.id), m2: await A(m2.id), m3: await A(m3.id), so: await A(so.id), ceo: await actorFor("clemens"), admin: await actorFor("admin"), rows: { la, la2, lb, m1, m2, m3, so }, e, member };
}
/** CV für eine Person hochladen und übernehmen – als ihre Teamleitung (Team A). */
async function applied(w: World, person: { row: { id: string; displayName: string } }, over: Record<string, unknown> = {}, id?: string) {
  const up = await uploadCv(w.la, person.row.id, "cv.json", cvFile(person.row.displayName, over, id));
  await applyCv(w.la, up.uploadId, false);
  return up.uploadId;
}
const suggestionsOf = (userId: string) => db.query.skillCvSuggestions.findMany({ where: eq(schema.skillCvSuggestions.userId, userId) });
const selfOf = (userId: string) => db.query.personSkillAssessments.findMany({ where: and(eq(schema.personSkillAssessments.userId, userId), eq(schema.personSkillAssessments.kind, "SELF")) });

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("e172 CV-Datei prüfen (ohne Datenbank)", () => {
  const ok = () => JSON.parse(cvFile("Tara Test (fiktiv)"));
  const broken: [string, (c: ReturnType<typeof ok>) => unknown][] = [
    ["falsche Version", (c) => ({ ...c, version: "2.0" })],
    ["Version fehlt", (c) => ({ profil: c.profil })],
    ["profil fehlt", () => ({ version: "1.0" })],
    ["Kennung fehlt", (c) => ({ ...c, profil: { ...c.profil, id: "" } })],
    ["Name fehlt", (c) => ({ ...c, profil: { ...c.profil, name: "  " } })],
    ["Kompetenzen sind kein Feld", (c) => ({ ...c, profil: { ...c.profil, kompetenzen: "React" } })],
    ["Datum in falscher Form", (c) => ({ ...c, profil: { ...c.profil, projekte: [{ von: "01.01.2024", kompetenzen: [] }] } })],
    ["Mail ungültig", (c) => ({ ...c, profil: { ...c.profil, email: "keine-mail" } })],
    ["Begriff zu lang", (c) => ({ ...c, profil: { ...c.profil, kompetenzen: ["x".repeat(201)] } })],
    ["zu viele Kompetenzen", (c) => ({ ...c, profil: { ...c.profil, kompetenzen: Array.from({ length: 1001 }, (_, i) => `k${i}`) } })],
    ["Sprache ohne Namen", (c) => ({ ...c, profil: { ...c.profil, sprachen: [{ niveau: "C1" }] } })],
  ];
  it.each(broken)("abgelehnt: %s", (_n, mutate) => {
    let err: unknown;
    try {
      parseCv(JSON.stringify(mutate(ok())));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ValidationError);
    // die Meldung nennt die Stelle, nie den Inhalt
    for (const s of SECRETS) expect((err as Error).message).not.toContain(s);
  });
  it("abgelehnt: kein JSON", () => expect(() => parseCv("<html>")).toThrow(/kein gültiges JSON/));
  it("abgelehnt: größer als 1 MB", () => expect(() => parseCv(JSON.stringify({ version: "1.0", x: "ä".repeat(600_000) }))).toThrow(/größer als 1 MB/));
  it("unbekannte Felder fallen schon beim Prüfen weg – Profiltext, Kunde, Aufgaben, Ausbildung", () => {
    const cv = parseCv(cvFile("Tara Test (fiktiv)"));
    const flat = JSON.stringify(cv);
    for (const s of ["Geheimer Profiltext", "Nordlicht AG", "Aufgabe: Migration", "Universität Musterstadt"]) expect(flat).not.toContain(s);
    expect(Object.keys(cv.profil).sort()).toEqual(["branchen", "id", "kompetenzen", "name", "positionen", "projekte", "sprachen", "zertifikate"]);
    expect(Object.keys(cv.profil.projekte[0]!).sort()).toEqual(["bis", "kompetenzen", "von"]);
  });
  it("fehlende Listen sind leer; ein Projekt ohne Enddatum ist erlaubt", () => {
    const cv = parseCv(JSON.stringify({ version: "1.0", profil: { id: "a", name: "Tara Test (fiktiv)", projekte: [{ von: "2026-01-01", kompetenzen: ["React"] }] } }));
    expect(cv.profil.kompetenzen).toEqual([]);
    expect(cv.profil.projekte[0]!.bis ?? null).toBeNull();
  });

  it.each([
    ["Excel (inkl. Power Query, Pivot)", "excel"],
    ["  Microsoft   Excel ", "microsoft excel"],
    ["RAG (Retrieval-Augmented Generation)", "rag"],
    ["Telekommunikation (Nordlicht)", "telekommunikation"],
    ["SAP (SD, MM (alt), S/4)", "sap"],
    ["C#", "c#"],
    ["Node.js", "node.js"],
    ["CI/CD", "ci/cd"],
    ["Scrum [zertifiziert]", "scrum"],
    ["ÖFFENTLICHE Verwaltung", "öffentliche verwaltung"],
    ["Jira, ", "jira"],
    ["(nur Klammer)", ""],
    ["   ", ""],
    ["Kanban – ", "kanban"],
  ])("Begriff bereinigen: %s → „%s“", (raw, want) => expect(normalizeTerm(raw)).toBe(want));
  it("die Anzeigeform behält die Schreibweise, verliert aber den Klammerzusatz (dort stehen Kundennamen)", () => expect(cleanLabel("Telekommunikation (Nordlicht AG)")).toBe("Telekommunikation"));

  it.each([["C1", "C1"], ["b2", "B2"], ["native", "C2"], ["Muttersprache", "C2"], ["verhandlungssicher", "C1"], ["fließend", "C1"], ["gut", null], ["", null], [null, null], ["C3", null]])("Sprachniveau %s → %s", (raw, want) => expect(cefrOf(raw as string | null)).toBe(want));

  it.each<[string, { von?: string | null; bis?: string | null }[], number, number | null]>([
    ["ein Zeitraum, beide Monate zählen", [{ von: "2024-01-01", bis: "2024-12-01" }], 12, 2024],
    ["parallele Projekte zählen nicht doppelt", [{ von: "2024-01-01", bis: "2024-12-01" }, { von: "2024-06-01", bis: "2025-05-01" }], 17, 2025],
    ["Lücke zwischen zwei Zeiträumen", [{ von: "2020-01-01", bis: "2020-03-01" }, { von: "2022-01-01", bis: "2022-02-01" }], 5, 2022],
    ["ohne Ende läuft bis heute", [{ von: "2027-01-01" }], 6, 2027],
    ["Ende in der Zukunft zählt nur bis heute", [{ von: "2027-05-01", bis: "2028-12-01" }], 2, 2027],
    ["Beginn in der Zukunft zählt nichts", [{ von: "2028-01-01", bis: "2028-06-01" }], 0, null],
    ["ohne Beginn zählt nichts", [{ bis: "2024-06-01" }], 0, null],
    ["Ende vor Beginn zählt nichts", [{ von: "2024-06-01", bis: "2024-01-01" }], 0, null],
    ["Dezember gehört zum alten Jahr", [{ von: "2023-12-01", bis: "2023-12-01" }], 1, 2023],
    ["keine Zeiträume", [], 0, null],
  ])("Kalendermonate: %s", (_n, ranges, months, lastYear) => expect(calendarMonths(ranges, TODAY)).toEqual({ months, lastYear }));

  it("Begriffe mit Beleg: gleiche Schreibweisen fallen zusammen, Projektbegriffe zählen, Sprachen tragen ihr Niveau", () => {
    const t = collectTerms(parseCv(cvFile("Tara Test (fiktiv)", { kompetenzen: ["React", "react ", "REACT (Hooks)", "Python"] })), TODAY);
    const get = (source: string, term: string) => t.find((x) => x.source === source && x.term === term);
    expect(t.filter((x) => x.term === "react")).toHaveLength(1);
    expect(get("KOMPETENZ", "react")).toMatchObject({ projects: 2, months: 17, lastYear: 2025 });
    expect(get("KOMPETENZ", "python")).toMatchObject({ projects: 0, months: 0, lastYear: null });
    // nur in einem Projekt genannt, nicht in der Liste: zählt trotzdem
    expect(get("KOMPETENZ", "schattenwerkzeug")).toMatchObject({ projects: 1, months: 12 });
    expect(get("SPRACHE", "englisch")?.level).toBe("C1");
    expect(get("SPRACHE", "klingonisch")?.level).toBe("C2");
    expect(get("BRANCHE", "raumfahrt")?.label).toBe("Raumfahrt");
    expect(get("ZERTIFIKAT", "fiktiv-zertifikat stufe a")).toBeTruthy();
  });
  it("derselbe Begriff zweimal im selben Projekt zählt als ein Projekt", () => {
    const t = collectTerms(parseCv(cvFile("Tara Test (fiktiv)", { kompetenzen: [], projekte: [{ von: "2025-01-01", bis: "2025-02-01", kompetenzen: ["React", "react", "React (neu)"] }] })), TODAY);
    expect(t.find((x) => x.term === "react")).toMatchObject({ projects: 1, months: 2 });
  });
  it("kein gespeicherter Begriff trägt einen Klammerzusatz", () => {
    for (const t of collectTerms(parseCv(cvFile("Tara Test (fiktiv)")), TODAY)) expect(`${t.term}${t.label}`).not.toMatch(/[()]/);
  });

  it.each<[string, Partial<CvTerm>, string, string | null]>([
    ["nur in der Liste → 1", { source: "KOMPETENZ", projects: 0 }, "LEVEL_4", "1"],
    ["ein Projekt → 2", { source: "KOMPETENZ", projects: 1 }, "LEVEL_4", "2"],
    ["zwanzig Projekte → immer noch 2", { source: "KOMPETENZ", projects: 20 }, "LEVEL_4", "2"],
    ["Zertifikat → 1", { source: "ZERTIFIKAT", projects: 0 }, "LEVEL_4", "1"],
    ["Sprache mit Niveau", { source: "SPRACHE", projects: 0, level: "B2" }, "CEFR", "B2"],
    ["Sprache ohne lesbares Niveau → kein Vorschlag", { source: "SPRACHE", projects: 0, level: null }, "CEFR", null],
  ])("Stufenvorschlag: %s", (_n, t, scale, want) => expect(proposedLevel({ source: "KOMPETENZ", projects: 0, level: null, ...t } as CvTerm, scale)).toBe(want));

  it.each([
    ["SPRACHE", "LANGUAGE", true], ["SPRACHE", "TOOL", false], ["BRANCHE", "INDUSTRY", true], ["BRANCHE", "CRAFT", false],
    ["KOMPETENZ", "TECHNOLOGY", true], ["KOMPETENZ", "LANGUAGE", false], ["KOMPETENZ", "INDUSTRY", false], ["ZERTIFIKAT", "METHOD", true],
  ] as const)("Bereich passt: %s zu %s = %s", (source, area, want) => expect(areaFits(source, area)).toBe(want));

  const E: EntryLite[] = [
    { id: "e1", code: "VK-0081", name: "React (fiktiv)", area: "TECHNOLOGY", scale: "LEVEL_4", status: "VALID" },
    { id: "e2", code: "VK-0082", name: "Python (fiktiv)", area: "TECHNOLOGY", scale: "LEVEL_4", status: "VALID" },
    { id: "e3", code: "VK-0900", name: "Altwerkzeug (fiktiv)", area: "TOOL", scale: "LEVEL_4", status: "RETIRED" },
    { id: "e4", code: "VK-0950", name: "Entwurfswerkzeug (fiktiv)", area: "TOOL", scale: "LEVEL_4", status: "DRAFT" },
    { id: "e5", code: "VK-0119", name: "Englisch (fiktiv)", area: "LANGUAGE", scale: "CEFR", status: "VALID" },
    { id: "e6", code: "VK-0111", name: "Versicherungen (fiktiv)", area: "INDUSTRY", scale: "LEVEL_4", status: "VALID" },
  ];
  const M = (rows: MapRow[]) => new Map(rows.map((r) => [r.term, r]));
  const k = (term: string, source: CvTerm["source"] = "KOMPETENZ", extra: Partial<CvTerm> = {}): CvTerm => ({ term, label: term, source, projects: 0, months: 0, lastYear: null, level: null, ...extra });
  const codes = (m: ReturnType<typeof matchTerm>) => m.entries.map((e) => e.code);
  it("Zuordnung: direkter Treffer über den bereinigten Namen", () => expect(matchTerm(k("react"), null, E, M([]))).toMatchObject({ via: "DIRECT", entries: [{ code: "VK-0081" }] }));
  it("Zuordnung: stillgelegte Einträge und Entwürfe treffen nie", () => {
    expect(matchTerm(k("altwerkzeug"), null, E, M([])).via).toBe("NONE");
    expect(matchTerm(k("entwurfswerkzeug"), null, E, M([])).via).toBe("NONE");
  });
  it("Zuordnung: eine Sprache trifft keine Technologie gleichen Namens und umgekehrt", () => {
    expect(matchTerm(k("python", "SPRACHE"), null, E, M([])).via).toBe("NONE");
    expect(matchTerm(k("englisch", "KOMPETENZ"), null, E, M([])).via).toBe("NONE");
    expect(codes(matchTerm(k("englisch", "SPRACHE"), null, E, M([])))).toEqual(["VK-0119"]);
  });
  it("Zuordnung: Tabelle auf einen oder mehrere Einträge", () => {
    expect(matchTerm(k("reactjs"), null, E, M([{ term: "reactjs", kind: "MAP", entryCodes: ["VK-0081"] }]))).toMatchObject({ via: "MAP", entries: [{ code: "VK-0081" }] });
    expect(codes(matchTerm(k("frontend"), null, E, M([{ term: "frontend", kind: "MAP", entryCodes: ["VK-0081", "VK-0082"] }])))).toEqual(["VK-0081", "VK-0082"]);
  });
  it("Zuordnung: eine Tabellenzeile auf einen stillgelegten Eintrag ergibt keinen Treffer", () => expect(matchTerm(k("uralt"), null, E, M([{ term: "uralt", kind: "MAP", entryCodes: ["VK-0900"] }])).via).toBe("NONE"));
  it("Zuordnung: Katalogwunsch und Stichwort erzeugen keinen Treffer, sind aber sortiert", () => {
    expect(matchTerm(k("safe"), null, E, M([{ term: "safe", kind: "WISH", entryCodes: [] }]))).toEqual({ via: "WISH", entries: [] });
    expect(matchTerm(k("exot"), null, E, M([{ term: "exot", kind: "KEYWORD", entryCodes: [] }]))).toEqual({ via: "KEYWORD", entries: [] });
  });
  it("Zuordnung: der Vorschlag einer Teamleitung gilt nicht für alle", () => expect(matchTerm(k("reactjs"), null, E, M([{ term: "reactjs", kind: "PROPOSED", entryCodes: ["VK-0081"] }])).via).toBe("NONE"));
  it("Zuordnung: die Handzuordnung geht vor; „-“ heißt bewusst kein Eintrag; eine ungültige Wahl fällt auf die Regel zurück", () => {
    expect(matchTerm(k("react"), "VK-0082", E, M([]))).toMatchObject({ via: "CHOICE", entries: [{ code: "VK-0082" }] });
    expect(matchTerm(k("react"), "-", E, M([]))).toEqual({ via: "NONE", entries: [] });
    expect(matchTerm(k("react"), "VK-0900", E, M([])).via).toBe("DIRECT");
    expect(matchTerm(k("react"), "VK-0119", E, M([])).via).toBe("DIRECT"); // Sprache passt nicht zu einer Kompetenz
  });

  it("Vorschläge: mehrere Begriffe für denselben Eintrag ergeben einen Vorschlag mit dem stärksten Beleg", () => {
    const s = buildSuggestions([k("react", "KOMPETENZ", { label: "React", projects: 2, months: 17, lastYear: 2025 }), k("reactjs", "KOMPETENZ", { label: "ReactJS", projects: 0 })], E, M([{ term: "reactjs", kind: "MAP", entryCodes: ["VK-0081"] }]));
    expect(s).toEqual([{ entryId: "e1", code: "VK-0081", level: "2", projects: 2, months: 17, lastYear: 2025, terms: ["React", "ReactJS"] }]);
  });
  it("Vorschläge: eine Sprache ohne lesbares Niveau ergibt keinen Vorschlag", () => expect(buildSuggestions([k("englisch", "SPRACHE")], E, M([]))).toEqual([]));
  it("Vorschläge: nach Katalognummer sortiert; die Handzuordnung zählt", () => {
    const s = buildSuggestions([{ ...k("zauber"), choice: "VK-0082" }, k("react"), k("versicherungen", "BRANCHE")], E, M([]));
    expect(s.map((x) => x.code)).toEqual(["VK-0081", "VK-0082", "VK-0111"]);
  });
  it("Vorschläge: nie höher als Stufe 2 – gleich, wie viel Beleg der CV nennt", () => {
    const terms = Array.from({ length: 40 }, (_, i) => k(i % 2 ? "react" : "python", "KOMPETENZ", { projects: i, months: i * 12, lastYear: 2027 }));
    for (const s of buildSuggestions(terms, E, M([]))) expect(Number(s.level)).toBeLessThanOrEqual(2);
  });

  it.each([
    [{ projects: 0, months: 0, lastYear: null }, "im CV genannt, ohne Projektbeleg"],
    [{ projects: 1, months: 1, lastYear: 2026 }, "1 Projekt, 1 Monat, zuletzt 2026"],
    [{ projects: 5, months: 62, lastYear: 2026 }, "5 Projekte, 62 Monate, zuletzt 2026"],
    [{ projects: 1, months: 0, lastYear: null }, "1 Projekt"],
  ])("Beleg als Satz: %j", (s, want) => expect(evidenceText(s)).toBe(want));

  it.each([
    ["Tara Test", "Dr. Tara Test", true],
    ["Tara Test (fiktiv)", "Test, Tara", true],
    ["Tara Test", "Prof. Dr. rer. nat. Tara Maria Test", true],
    ["Tara Test", "Tara Tester", false],
    ["Tara Test", "Tom Test", false],
    ["Tara Maria Test", "Tara Test", false],
    ["Tara Test", "", false],
    ["Dr.", "Dr.", false],
    ["tara test", "TARA TEST", true],
  ])("gehört die Datei dem Namen nach zur Person? „%s“ / „%s“ = %s", (person, cvName, want) => expect(sameName(person, cvName)).toBe(want));
});

describe("e172 Startbestand der Zuordnungstabelle", () => {
  const byCode = new Map(STANDARD_CATALOG.entries.map((e) => [e.id, e]));
  it("jede Zeile zeigt auf gültige Einträge des Katalogs 2027.1", () => {
    for (const r of STANDARD_TERM_MAP) for (const c of r.entryCodes) expect(byCode.get(c)?.status, `${r.term} → ${c}`).toBe("VALID");
  });
  it("Begriffe stehen in Vergleichsform und kommen nur einmal vor", () => {
    for (const r of STANDARD_TERM_MAP) expect(normalizeTerm(r.term), r.term).toBe(r.term);
    expect(new Set(STANDARD_TERM_MAP.map((r) => r.term)).size).toBe(STANDARD_TERM_MAP.length);
  });
  it("keine Zeile verdeckt einen direkten Treffer oder mischt Sprachen, Branchen und Kompetenzen", () => {
    const names = new Set(STANDARD_CATALOG.entries.map((e) => normalizeTerm(e.name)));
    for (const r of STANDARD_TERM_MAP) {
      expect(names.has(r.term), `${r.term} ist schon ein Eintragsname`).toBe(false);
      const kinds = new Set(r.entryCodes.map((c) => (byCode.get(c)!.area === "LANGUAGE" ? "S" : byCode.get(c)!.area === "INDUSTRY" ? "B" : "K")));
      expect(kinds.size, r.term).toBe(1);
    }
  });
  it("ein fiktiver Beispiel-CV gegen den Katalog 2027.1: etwa die Hälfte trifft, nichts über Stufe 2", () => {
    const entries: EntryLite[] = STANDARD_CATALOG.entries.map((e) => ({ id: e.id, code: e.id, name: e.name, area: e.area, scale: e.scale, status: e.status }));
    const map = new Map(STANDARD_TERM_MAP.map((r) => [r.term, { ...r, kind: "MAP" }]));
    const cv = parseCv(cvFile("Tara Test (fiktiv)", { kompetenzen: ["Python", "JavaScript", "Jira", "Confluence", "Excel (inkl. Pivot)", "Microsoft Excel", "Requirements Engineering", "Stakeholder-Management", "RAG (Retrieval)", "Scrum", "Kanban", "Zauberwerkzeug", "Schattenwerkzeug", "Nebelplattform", "Fabelframework"], zertifikate: ["PRINCE2 Practitioner", "Fiktiv-Zertifikat"], branchen: ["Versicherungen", "Einzelhandel / Retail", "Raumfahrt"], sprachen: [{ sprache: "Deutsch", niveau: "native" }, { sprache: "Englisch", niveau: "C1" }], projekte: [{ von: "2020-01-01", bis: "2026-12-01", kompetenzen: ["Python", "Scrum"] }] }));
    const terms = collectTerms(cv, TODAY);
    const hit = terms.filter((t) => matchTerm(t, null, entries, map).entries.length > 0);
    expect(hit.length / terms.length).toBeGreaterThan(0.6);
    const s = buildSuggestions(terms, entries, map);
    expect(s.find((x) => x.code === "VK-0056")).toMatchObject({ level: "1", terms: ["Excel", "Microsoft Excel"] });
    expect(s.find((x) => x.code === "VK-0072")).toMatchObject({ level: "2", months: 84, lastYear: 2026 });
    expect(s.filter((x) => ["VK-0025", "VK-0026"].includes(x.code))).toHaveLength(2); // ein Begriff, zwei Einträge
    expect(s.find((x) => x.code === "VK-0118")?.level).toBe("C2");
    for (const x of s.filter((x) => !["VK-0118", "VK-0119"].includes(x.code))) expect(["1", "2"]).toContain(x.level);
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("e172 CV hochladen: wer darf", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  const file = (name: string) => cvFile(name);
  it.each<[string, (w: World) => [Actor, string], "ok" | typeof ForbiddenError | typeof NotFoundError]>([
    ["Teamleitung für ihr Mitglied", (w) => [w.la, w.rows.m1.id], "ok"],
    ["zweite Leitung desselben Teams für das Mitglied", (w) => [w.la2, w.rows.m1.id], "ok"],
    ["Geschäftsführung für ein Mitglied", (w) => [w.ceo, w.rows.m3.id], "ok"],
    ["Geschäftsführung für eine Teamleitung", (w) => [w.ceo, w.rows.lb.id], "ok"],
    ["die Person für sich selbst", (w) => [w.m1, w.rows.m1.id], ForbiddenError],
    ["Teamleitung für sich selbst", (w) => [w.la, w.rows.la.id], ForbiddenError],
    ["Teamleitung für die andere Leitung ihres Teams", (w) => [w.la, w.rows.la2.id], NotFoundError],
    ["Teamleitung für ein Mitglied eines fremden Teams", (w) => [w.la, w.rows.m3.id], NotFoundError],
    ["Mitglied für ein anderes Mitglied", (w) => [w.m1, w.rows.m2.id], NotFoundError],
    ["Sales Operations", (w) => [w.so, w.rows.m1.id], NotFoundError],
    ["Verwaltung", (w) => [w.admin, w.rows.m1.id], NotFoundError],
  ])("%s", async (_n, pick, want) => {
    const [actor, userId] = pick(w);
    const user = (await db.query.users.findFirst({ where: eq(schema.users.id, userId) }))!;
    const p = uploadCv(actor, userId, "cv.json", file(user.displayName));
    if (want === "ok") {
      const r = await p;
      expect(r.nameMismatch).toBe(false);
      await discardCv(actor, r.uploadId);
    } else await expect(p).rejects.toBeInstanceOf(want);
  });
  it("die Geschäftsführung darf den eigenen CV hochladen – einschätzen kann sie sich trotzdem nur selbst", async () => {
    expect(await canPerson(w.ceo, "person.cvUpload", w.ceo.userId)).toBe(true);
    expect(await canPerson(w.ceo, "person.selfAssess", w.rows.m1.id)).toBe(false);
    expect(await canPerson(w.la, "person.selfAssess", w.rows.m1.id)).toBe(false);
    expect(await canPerson(w.m1, "person.selfAssess", w.m1.userId)).toBe(true);
  });
});

describe("e172 CV hochladen, Vorschau, Übernahme", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });

  it("gespeichert werden nur bereinigte Begriffe – kein Profiltext, kein Kunde, kein Projektname, keine Aufgabe; auch nicht im Protokoll", async () => {
    const p = await w.member();
    const before = new Date(Date.now() - 1000);
    const up = await uploadCv(w.la, p.row.id, "Lebenslauf <script>.json", cvFile(p.row.displayName));
    const upload = (await db.query.skillCvUploads.findFirst({ where: eq(schema.skillCvUploads.id, up.uploadId) }))!;
    const terms = await db.query.skillCvTerms.findMany({ where: eq(schema.skillCvTerms.uploadId, up.uploadId) });
    const audit = await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, p.row.id), eq(schema.auditEvents.action, "skills.cv_uploaded")) });
    const stored = JSON.stringify([upload, terms, audit]);
    for (const s of SECRETS) expect(stored).not.toContain(s);
    expect(upload).toMatchObject({ status: "PREVIEW", fileName: "Lebenslauf script.json", uploadedBy: w.la.userId, positions: ["Testmanagerin"] });
    expect(upload.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(upload.uploadedAt.getTime()).toBeGreaterThan(before.getTime());
    expect(terms.length).toBe(up.terms);
    expect(audit).toHaveLength(1);
    await discardCv(w.la, up.uploadId);
    expect(await db.query.skillCvTerms.findMany({ where: eq(schema.skillCvTerms.uploadId, up.uploadId) })).toHaveLength(0);
  });

  it("eine Mail in der Datei muss zur Person passen; ein abweichender Name wird gemerkt und muss bestätigt werden", async () => {
    const p = await w.member();
    await expect(uploadCv(w.la, p.row.id, "cv.json", cvFile(p.row.displayName, { email: "jemand.anders@verve.example" }))).rejects.toThrow(/Mailadresse in der Datei/);
    const ok = await uploadCv(w.la, p.row.id, "cv.json", cvFile(p.row.displayName, { email: p.row.email.toUpperCase() }));
    expect(ok.nameMismatch).toBe(false);
    const other = await uploadCv(w.la, p.row.id, "cv.json", cvFile("Ganz Anders (fiktiv)"));
    expect(other.nameMismatch).toBe(true);
    // ein Entwurf je Person: der erste ist ersetzt
    await expect(cvPreview(w.la, ok.uploadId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(applyCv(w.la, other.uploadId, false)).rejects.toThrow(/Name in der Datei weicht/);
    expect((await applyCv(w.la, other.uploadId, true)).vorschlaege).toBeGreaterThan(0);
  });

  it("eine Datei ohne verwertbare Angaben wird abgelehnt", async () => {
    const p = await w.member();
    await expect(uploadCv(w.la, p.row.id, "cv.json", cvFile(p.row.displayName, { kompetenzen: [], projekte: [], sprachen: [], branchen: [], zertifikate: [] }))).rejects.toThrow(/enthält keine/);
  });

  it("Vorschau: Treffer, Tabelle, ohne Eintrag – und die Vorschläge, höchstens Stufe 2", async () => {
    const p = await w.member();
    await decideTerm(w.ceo, "Excel", "MAP", ["VK-0901"]);
    const up = await uploadCv(w.la, p.row.id, "cv.json", cvFile(p.row.displayName));
    const v = await cvPreview(w.la, up.uploadId);
    expect(v.person).toBe(p.row.displayName);
    // e183: die Vorschau steht im Zugriffsprotokoll der Person – ein Eintrag je Tag, auch beim zweiten Öffnen
    await cvPreview(w.la, up.uploadId);
    const log = await db.query.skillAccessLog.findMany({ where: eq(schema.skillAccessLog.subjectUserId, p.row.id) });
    expect(log.filter((l) => l.actorUserId === w.la.userId)).toHaveLength(1);
    expect(log[0]!.relation).toBe("LEAD");
    const row = (label: string) => v.rows.find((r) => r.label === label)!;
    expect(row("React")).toMatchObject({ via: "DIRECT", entries: [{ code: "VK-0081" }], evidence: "2 Projekte, 17 Monate, zuletzt 2025" });
    expect(row("Excel")).toMatchObject({ via: "MAP", entries: [{ code: "VK-0901" }] });
    expect(row("Zauberwerkzeug")).toMatchObject({ via: "NONE", entries: [] });
    expect(row("Klingonisch")).toMatchObject({ via: "NONE", source: "SPRACHE" });
    expect(v.counts.direkt + v.counts.tabelle + v.counts.hand + v.counts.ohne).toBe(v.rows.length);
    const s = Object.fromEntries(v.suggestions.map((x) => [x.code, x.level]));
    expect(s).toEqual({ "VK-0001": "1", "VK-0081": "2", "VK-0082": "1", "VK-0111": "1", "VK-0119": "C1", "VK-0901": "1" });
    // Auswahl je Herkunft: Sprachen nur Sprachen, keine stillgelegten Einträge und keine Entwürfe
    expect(v.options.SPRACHE.map((o) => o.code)).toEqual(["VK-0119"]);
    expect(v.options.KOMPETENZ.map((o) => o.code)).not.toEqual(expect.arrayContaining(["VK-0900", "VK-0950", "VK-0119", "VK-0111"]));
    // gespeichert ist noch kein Vorschlag
    expect(await suggestionsOf(p.row.id)).toHaveLength(0);
    await discardCv(w.la, up.uploadId);
    await undecideTerm(w.ceo, "Excel");
  });

  it("Handzuordnung: nur gültige Einträge des passenden Bereichs; fremde Teamleitung findet den Begriff nicht", async () => {
    const p = await w.member();
    const up = await uploadCv(w.la, p.row.id, "cv.json", cvFile(p.row.displayName));
    const terms = await db.query.skillCvTerms.findMany({ where: eq(schema.skillCvTerms.uploadId, up.uploadId) });
    const t = (term: string) => terms.find((x) => x.term === term)!.id;
    await expect(setCvChoice(w.la, t("zauberwerkzeug"), "VK-0900")).rejects.toThrow(/nicht gültig/);
    await expect(setCvChoice(w.la, t("zauberwerkzeug"), "VK-0950")).rejects.toThrow(/nicht gültig/);
    await expect(setCvChoice(w.la, t("zauberwerkzeug"), "VK-9999")).rejects.toThrow(/nicht gültig/);
    await expect(setCvChoice(w.la, t("zauberwerkzeug"), "VK-0119")).rejects.toThrow(/passt nicht zur Art/);
    await expect(setCvChoice(w.la, t("klingonisch"), "VK-0081")).rejects.toThrow(/passt nicht zur Art/);
    await expect(setCvChoice(w.lb, t("zauberwerkzeug"), "VK-0901")).rejects.toBeInstanceOf(NotFoundError);
    await expect(setCvChoice(p.actor, t("zauberwerkzeug"), "VK-0901")).rejects.toBeInstanceOf(ForbiddenError);
    await setCvChoice(w.la, t("zauberwerkzeug"), "VK-0901");
    await setCvChoice(w.la, t("react"), "-");
    const v = await cvPreview(w.la, up.uploadId);
    expect(v.suggestions.map((s) => s.code)).toContain("VK-0901");
    expect(v.suggestions.map((s) => s.code)).not.toContain("VK-0081");
    // die Stufe der Handzuordnung rechnet das Programm: Zauberwerkzeug steht in einem Projekt → 2
    expect(v.suggestions.find((s) => s.code === "VK-0901")?.level).toBe("2");
    await setCvChoice(w.la, t("react"), "");
    const r = await applyCv(w.la, up.uploadId, false);
    expect(r).toMatchObject({ userId: p.row.id, vorschlaege: 6, neu: 6 });
    // die Handzuordnung liegt der Geschäftsführung als Vorschlag vor – für andere gilt sie noch nicht
    const proposed = await db.query.skillTermMap.findFirst({ where: and(eq(schema.skillTermMap.workspaceId, w.ws), eq(schema.skillTermMap.term, "zauberwerkzeug")) });
    expect(proposed).toMatchObject({ kind: "PROPOSED", entryCodes: ["VK-0901"], decidedBy: w.la.userId });
    await expect(setCvChoice(w.la, t("react"), "-")).rejects.toBeInstanceOf(ConflictError);
    await expect(applyCv(w.la, up.uploadId, false)).rejects.toBeInstanceOf(ConflictError);
    await undecideTerm(w.ceo, "zauberwerkzeug");
  });

  it("das Recht gilt beim Speichern: wechselt die Person vor der Übernahme das Team, ist die Vorschau für die alte Leitung weg", async () => {
    const p = await w.member();
    const up = await uploadCv(w.la, p.row.id, "cv.json", cvFile(p.row.displayName));
    await db.update(schema.teamMembers).set({ teamId: w.tB.id }).where(eq(schema.teamMembers.userId, p.row.id));
    await expect(applyCv(w.la, up.uploadId, false)).rejects.toBeInstanceOf(NotFoundError);
    await expect(cvPreview(w.la, up.uploadId)).rejects.toBeInstanceOf(NotFoundError);
    expect(await suggestionsOf(p.row.id)).toHaveLength(0);
    expect((await applyCv(w.lb, up.uploadId, false)).neu).toBeGreaterThan(0);
  });

  it("die CV-Kennung wird an die Person gebunden: andere Kennung für dieselbe Person und dieselbe Kennung für eine andere Person werden abgelehnt", async () => {
    const [a, b] = [await w.member(), await w.member()];
    const id = `cv-${u()}`;
    await applied(w, a, {}, id);
    await expect(uploadCv(w.la, a.row.id, "cv.json", cvFile(a.row.displayName, {}, `cv-${u()}`))).rejects.toThrow(/andere CV-Kennung/);
    await expect(uploadCv(w.la, b.row.id, "cv.json", cvFile(b.row.displayName, {}, id))).rejects.toThrow(/bereits einer anderen Person/);
    expect((await uploadCv(w.la, a.row.id, "cv.json", cvFile(a.row.displayName, {}, id))).uploadId).toBeTruthy();
  });

  it("ein erneuter Upload ersetzt nur offene Vorschläge – Angenommenes, Verworfenes und Eingeschätztes bleibt", async () => {
    const p = await w.member();
    const id = `cv-${u()}`;
    await applied(w, p, {}, id);
    const s = await suggestionsOf(p.row.id);
    const of = (code: string) => s.find((x) => x.entryId === w.e(code))!;
    await decideSuggestion(p.actor, of("VK-0081").id, "ACCEPT", "3", AM);
    await decideSuggestion(p.actor, of("VK-0082").id, "REJECT", null, AM);
    // neuer CV: ohne Beratungskommunikation und Versicherungen, React nur noch in der Liste
    await applied(w, p, { kompetenzen: ["React", "Python"], projekte: [], branchen: [] }, id);
    const after = Object.fromEntries((await suggestionsOf(p.row.id)).map((x) => [x.entryId, x.status]));
    expect(after).toEqual({ [w.e("VK-0081")]: "ACCEPTED", [w.e("VK-0082")]: "REJECTED", [w.e("VK-0119")]: "OPEN" });
    expect((await selfOf(p.row.id)).map((x) => [x.entryId, x.level])).toEqual([[w.e("VK-0081"), "3"]]);
    // die Begriffe des alten Uploads sind weg, die des neuen stehen
    const ups = await db.query.skillCvUploads.findMany({ where: eq(schema.skillCvUploads.userId, p.row.id) });
    const terms = await db.query.skillCvTerms.findMany({ where: eq(schema.skillCvTerms.userId, p.row.id) });
    expect(ups).toHaveLength(2);
    expect(new Set(terms.map((t) => t.uploadId)).size).toBe(1);
    expect(terms.map((t) => t.term)).not.toContain("zauberwerkzeug");
  });

  it("wozu die Person sich schon selbst eingeschätzt hat, entsteht kein Vorschlag", async () => {
    const p = await w.member();
    await setSelf(p.actor, w.e("VK-0081"), "4", 2026, AM);
    await applied(w, p);
    expect((await suggestionsOf(p.row.id)).map((x) => x.entryId)).not.toContain(w.e("VK-0081"));
    expect((await selfOf(p.row.id))[0]!.level).toBe("4");
  });

  it("zurücknehmen geht nur, solange die Person nichts entschieden hat; verwerfen nur im Entwurf", async () => {
    const p = await w.member();
    const up = await applied(w, p);
    await expect(discardCv(w.la, up)).rejects.toBeInstanceOf(ConflictError);
    await expect(revokeCv(w.lb, up)).rejects.toBeInstanceOf(NotFoundError);
    await expect(revokeCv(p.actor, up)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await revokeCv(w.la, up)).toBe(p.row.id);
    expect(await suggestionsOf(p.row.id)).toHaveLength(0);
    expect(await db.query.skillCvTerms.findMany({ where: eq(schema.skillCvTerms.userId, p.row.id) })).toHaveLength(0);
    await expect(revokeCv(w.la, up)).rejects.toBeInstanceOf(ConflictError);
    const q = await w.member();
    const up2 = await applied(w, q);
    await decideSuggestion(q.actor, (await suggestionsOf(q.row.id))[0]!.id, "REJECT", null, AM);
    await expect(revokeCv(w.la, up2)).rejects.toThrow(/bereits Vorschläge aus diesem Upload bearbeitet/);
    expect((await suggestionsOf(q.row.id)).length).toBeGreaterThan(1);
  });

  it("ein älterer Upload gilt als ersetzt und lässt sich nicht mehr zurücknehmen – sonst risse er die Vorschläge des neuen mit", async () => {
    const p = await w.member();
    const id = `cv-${u()}`;
    const first = await applied(w, p, {}, id);
    const second = await applied(w, p, {}, id);
    const status = async (x: string) => (await db.query.skillCvUploads.findFirst({ where: eq(schema.skillCvUploads.id, x) }))!.status;
    expect([await status(first), await status(second)]).toEqual(["SUPERSEDED", "APPLIED"]);
    await expect(revokeCv(w.la, first)).rejects.toBeInstanceOf(ConflictError);
    expect((await suggestionsOf(p.row.id)).length).toBe(5);
    // die Bindung der Kennung hält auch über den ersetzten Upload
    await expect(uploadCv(w.la, p.row.id, "cv.json", cvFile(p.row.displayName, {}, `cv-${u()}`))).rejects.toThrow(/andere CV-Kennung/);
    await revokeCv(w.la, second);
    expect(await suggestionsOf(p.row.id)).toHaveLength(0);
  });

  it("falsche Datei übernommen: nur die Geschäftsführung entfernt alles aus dem CV und löst die Bindung – Einschätzungen bleiben", async () => {
    const [p, owner] = [await w.member(), await w.member()];
    const wrongId = `cv-${u()}`;
    const up = await uploadCv(w.la, p.row.id, "cv.json", cvFile(owner.row.displayName, {}, wrongId));
    await applyCv(w.la, up.uploadId, true);
    const s = await suggestionsOf(p.row.id);
    await decideSuggestion(p.actor, s.find((x) => x.entryId === w.e("VK-0081"))!.id, "ACCEPT", null, AM);
    await decideSuggestion(p.actor, s.find((x) => x.entryId === w.e("VK-0082"))!.id, "REJECT", null, AM);
    // Sackgasse ohne die Geschäftsführung: zurücknehmen geht nicht mehr, die echte Inhaberin kommt nicht hinein
    await expect(revokeCv(w.la, up.uploadId)).rejects.toBeInstanceOf(ConflictError);
    await expect(uploadCv(w.la, owner.row.id, "cv.json", cvFile(owner.row.displayName, {}, wrongId))).rejects.toThrow(/bereits einer anderen Person/);
    await expect(resetCv(w.la, p.row.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(resetCv(p.actor, p.row.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(resetCv(w.so, p.row.id)).rejects.toBeInstanceOf(NotFoundError);
    await resetCv(w.ceo, p.row.id);
    expect(await suggestionsOf(p.row.id)).toHaveLength(0);
    expect(await db.query.skillCvUploads.findMany({ where: eq(schema.skillCvUploads.userId, p.row.id) })).toHaveLength(0);
    expect(await db.query.skillCvTerms.findMany({ where: eq(schema.skillCvTerms.userId, p.row.id) })).toHaveLength(0);
    expect((await selfOf(p.row.id)).map((x) => x.entryId)).toEqual([w.e("VK-0081")]);
    // jetzt geht beides: die echte Inhaberin und eine richtige Datei für die Person – auch der verworfene Eintrag kommt wieder
    expect((await uploadCv(w.la, owner.row.id, "cv.json", cvFile(owner.row.displayName, {}, wrongId))).nameMismatch).toBe(false);
    await applied(w, p);
    expect((await suggestionsOf(p.row.id)).map((x) => x.entryId)).toContain(w.e("VK-0082"));
  });

  it("die Person sieht, wer wann hochgeladen hat, und ihre Stichworte – aber keinen fremden Entwurf; andere sehen nichts", async () => {
    const p = await w.member();
    await applied(w, p);
    const draft = await uploadCv(w.la2, p.row.id, "neu.json", cvFile(p.row.displayName, {}, (await db.query.skillCvUploads.findFirst({ where: eq(schema.skillCvUploads.userId, p.row.id) }))!.profilId));
    const mine = await cvOverview(p.actor, p.row.id);
    expect(mine.canUpload).toBe(false);
    expect(mine.uploads).toEqual([expect.objectContaining({ status: "APPLIED", by: w.la.displayName, fileName: "cv.json" })]);
    expect(mine).toMatchObject({ open: 5, accepted: 0, rejected: 0 });
    expect(mine.keywords).toEqual(["Excel", "Fiktiv-Zertifikat Stufe A", "Raumfahrt", "Schattenwerkzeug", "Zauberwerkzeug"]);
    const lead = await cvOverview(w.la, p.row.id);
    expect(lead.canUpload).toBe(true);
    expect(lead.uploads.map((x) => x.status).sort()).toEqual(["APPLIED", "PREVIEW"]);
    await expect(cvOverview(w.m2, p.row.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(cvOverview(w.so, p.row.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(cvOverview(w.lb, p.row.id)).rejects.toBeInstanceOf(NotFoundError);
    await discardCv(w.la2, draft.uploadId);
  });

  it("Tageslauf: ein nicht übernommener Entwurf ist nach einem Tag gelöscht, ein übernommener bleibt", async () => {
    const [p, q] = [await w.member(), await w.member()];
    const draft = await uploadCv(w.la, p.row.id, "cv.json", cvFile(p.row.displayName));
    const kept = await applied(w, q);
    expect(await purgeStalePreviews(new Date(Date.now() + 23 * 3600_000))).toBe(0);
    expect(await purgeStalePreviews(new Date(Date.now() + 25 * 3600_000))).toBeGreaterThanOrEqual(1);
    expect(await db.query.skillCvUploads.findFirst({ where: eq(schema.skillCvUploads.id, draft.uploadId) })).toBeUndefined();
    expect(await db.query.skillCvTerms.findMany({ where: eq(schema.skillCvTerms.uploadId, draft.uploadId) })).toHaveLength(0);
    expect((await db.query.skillCvUploads.findFirst({ where: eq(schema.skillCvUploads.id, kept) }))?.status).toBe("APPLIED");
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("e172 Selbsteinschätzung im Accountmeister", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });

  it("der Schalter: Standard ist die Academy; erst „accountmeister“ erlaubt das Einschätzen hier", async () => {
    expect(selfInAccountmeister()).toBe(false);
    expect(selfInAccountmeister("academy")).toBe(false);
    expect(selfInAccountmeister(AM)).toBe(true);
    const p = await w.member();
    await expect(setSelf(p.actor, w.e("VK-0081"), "2")).rejects.toBeInstanceOf(ConflictError);
    await expect(setSelf(p.actor, w.e("VK-0081"), "2", null, "academy")).rejects.toThrow(/noch nicht freigeschaltet/);
    expect(await selfOf(p.row.id)).toHaveLength(0);
    expect((await selfView(p.actor)).enabled).toBe(false);
  });

  it.each<[string, string, string | null, number | null, RegExp]>([
    ["Stufe außerhalb der Skala", "VK-0081", "5", null, /passt nicht zur Skala/],
    ["Sprachniveau an einem Eintrag mit vier Stufen", "VK-0081", "B2", null, /passt nicht zur Skala/],
    ["Zahl an einer Sprache", "VK-0119", "2", null, /passt nicht zur Skala/],
    ["stillgelegter Eintrag", "VK-0900", "2", null, /stillgelegten Eintrag oder Entwurf/],
    ["Entwurf", "VK-0950", "2", null, /stillgelegten Eintrag oder Entwurf/],
    ["zuletzt genutzt in der Zukunft", "VK-0081", "2", 2999, /Jahr zwischen 1970 und heute/],
    ["zuletzt genutzt vor 1970", "VK-0081", "2", 1900, /Jahr zwischen 1970 und heute/],
    ["zuletzt genutzt keine ganze Zahl", "VK-0081", "2", 2020.5, /Jahr zwischen 1970 und heute/],
  ])("abgelehnt: %s", async (_n, code, level, lastUsed, msg) => {
    await expect(setSelf(w.m1, w.e(code), level, lastUsed, AM)).rejects.toThrow(msg);
  });

  it("setzen, ändern, zurücknehmen – „zuletzt genutzt“ nur, wo der Eintrag es führt; jede Änderung merkt den Versand vor", async () => {
    const p = await w.member();
    await setSelf(p.actor, w.e("VK-0081"), "2", 2025, AM);
    await setSelf(p.actor, w.e("VK-0001"), "3", 2025, AM);
    await setSelf(p.actor, w.e("VK-0119"), "C1", null, AM);
    const rows = Object.fromEntries((await selfOf(p.row.id)).map((r) => [r.entryId, [r.level, r.lastUsed, r.course]]));
    expect(rows).toEqual({ [w.e("VK-0081")]: ["2", 2025, ""], [w.e("VK-0001")]: ["3", null, ""], [w.e("VK-0119")]: ["C1", null, ""] });
    await setSelf(p.actor, w.e("VK-0081"), "3", null, AM);
    expect((await selfOf(p.row.id)).filter((r) => r.entryId === w.e("VK-0081"))).toEqual([expect.objectContaining({ level: "3", lastUsed: null })]);
    await setSelf(p.actor, w.e("VK-0001"), null, null, AM);
    expect((await selfOf(p.row.id)).map((r) => r.entryId).sort()).toEqual([w.e("VK-0081"), w.e("VK-0119")].sort());
    const out = await db.query.skillOutbox.findFirst({ where: and(eq(schema.skillOutbox.userId, p.row.id), eq(schema.skillOutbox.kind, "ASSESSMENTS")) });
    expect(out?.sentAt).toBeNull();
    // das Protokoll nennt den Eintrag, nicht die Stufe
    const audit = await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, p.row.id), eq(schema.auditEvents.action, "skills.self_set")) });
    expect(JSON.stringify(audit.map((a) => a.changes))).not.toMatch(/"stufe"|"level"/);
  });

  it("schätzt sich die Person selbst ein, ist der offene Vorschlag zu diesem Eintrag erledigt – er kann ihre Stufe nicht mehr überschreiben", async () => {
    const p = await w.member();
    await applied(w, p);
    const s = (await suggestionsOf(p.row.id)).find((x) => x.entryId === w.e("VK-0081"))!;
    await setSelf(p.actor, w.e("VK-0081"), "4", 2026, AM);
    await expect(decideSuggestion(p.actor, s.id, "ACCEPT", null, AM)).rejects.toBeInstanceOf(NotFoundError);
    expect((await selfOf(p.row.id)).find((x) => x.entryId === w.e("VK-0081"))?.level).toBe("4");
    expect((await selfView(p.actor)).suggestions.map((x) => x.code)).not.toContain("VK-0081");
    expect((await cvOverview(p.actor, p.row.id)).open).toBe(4);
  });

  it("ein Eintrag aus einem fremden Arbeitsraum existiert für die Person nicht", async () => {
    const [ws2] = await db.insert(schema.workspaces).values({ name: `Fremdraum ${u()} (fiktiv)` }).returning();
    const [foreign] = await db.insert(schema.skillEntries).values({ workspaceId: ws2!.id, code: "VK-0081", area: "TECHNOLOGY", name: "Fremd (fiktiv)", scale: "LEVEL_4", catalogVersion: "X.1" }).returning();
    await expect(setSelf(w.m1, foreign!.id, "2", null, AM)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("Vorschlag übernehmen (auch mit eigener Stufe) oder verwerfen; entschieden ist entschieden", async () => {
    const p = await w.member();
    await applied(w, p);
    const s = await suggestionsOf(p.row.id);
    const of = (code: string) => s.find((x) => x.entryId === w.e(code))!;
    await expect(decideSuggestion(p.actor, of("VK-0081").id, "ACCEPT")).rejects.toBeInstanceOf(ConflictError); // Schalter aus
    await expect(decideSuggestion(p.actor, of("VK-0081").id, "ACCEPT", "C1", AM)).rejects.toThrow(/passt nicht zur Skala/);
    await decideSuggestion(p.actor, of("VK-0081").id, "ACCEPT", null, AM);
    await decideSuggestion(p.actor, of("VK-0001").id, "ACCEPT", "4", AM);
    await decideSuggestion(p.actor, of("VK-0119").id, "ACCEPT", "B2", AM);
    await decideSuggestion(p.actor, of("VK-0082").id, "REJECT", null, AM);
    const rows = Object.fromEntries((await selfOf(p.row.id)).map((r) => [r.entryId, [r.level, r.lastUsed]]));
    // React führt „zuletzt genutzt“: das Jahr kommt aus dem Beleg des CV
    expect(rows).toEqual({ [w.e("VK-0081")]: ["2", 2025], [w.e("VK-0001")]: ["4", null], [w.e("VK-0119")]: ["B2", null] });
    await expect(decideSuggestion(p.actor, of("VK-0081").id, "REJECT", null, AM)).rejects.toThrow(/bereits entschieden/);
    await expect(decideSuggestion(p.actor, of("VK-0082").id, "ACCEPT", null, AM)).rejects.toThrow(/bereits entschieden/);
    const v = await selfView(p.actor);
    expect(v.suggestions.map((x) => x.code)).toEqual(["VK-0111"]);
    expect(v.assessed).toBe(3);
  });

  it.each<[string, (w: World) => Actor]>([
    ["die Teamleitung", (w) => w.la],
    ["die Geschäftsführung", (w) => w.ceo],
    ["ein anderes Mitglied", (w) => w.m2],
    ["Sales Operations", (w) => w.so],
    ["die Verwaltung", (w) => w.admin],
  ])("niemand entscheidet über fremde Vorschläge: %s", async (_n, who) => {
    const p = await w.member();
    await applied(w, p);
    const s = (await suggestionsOf(p.row.id))[0]!;
    await expect(decideSuggestion(who(w), s.id, "ACCEPT", null, AM)).rejects.toBeInstanceOf(NotFoundError);
    await expect(decideSuggestion(who(w), s.id, "REJECT", null, AM)).rejects.toBeInstanceOf(NotFoundError);
    expect((await suggestionsOf(p.row.id)).every((x) => x.status === "OPEN")).toBe(true);
    expect(await selfOf(p.row.id)).toHaveLength(0);
  });

  it("Meine Einschätzung: ganzer gültiger Katalog nach Bereich, eigene Stufe, verlangte Stufe aus freigegebenen Profilen", async () => {
    const p = await w.member();
    const prof = await saveProfile(w.ceo, { name: `Profil ${u()} (fiktiv)`, levels: { [w.e("VK-0081")]: "3", [w.e("VK-0119")]: "B2" } });
    await setProfileStatus(w.ceo, prof.id, "VALID");
    const prof2 = await saveProfile(w.ceo, { name: `Ziel ${u()} (fiktiv)`, levels: { [w.e("VK-0081")]: "4" } });
    await setProfileStatus(w.ceo, prof2.id, "VALID");
    const draft = await saveProfile(w.ceo, { name: `Entwurf ${u()} (fiktiv)`, levels: { [w.e("VK-0001")]: "4" } });
    await assignProfile(w.la, p.row.id, prof.id, "CURRENT");
    await assignProfile(w.la, p.row.id, prof2.id, "TARGET");
    await expect(assignProfile(w.la, p.row.id, draft.id, "TARGET")).rejects.toThrow();
    await setSelf(p.actor, w.e("VK-0081"), "2", 2026, AM);
    const v = await selfView(p.actor);
    const all = v.areas.flatMap((a) => a.entries);
    expect(all.map((e) => e.code).sort()).toEqual(["VK-0001", "VK-0027", "VK-0081", "VK-0082", "VK-0111", "VK-0119", "VK-0901"]);
    expect(v.areas.map((a) => a.area)).toEqual(["CORE", "CRAFT", "TOOL", "TECHNOLOGY", "INDUSTRY", "LANGUAGE"]);
    expect(all.find((e) => e.code === "VK-0081")).toMatchObject({ level: "2", lastUsed: 2026, required: "4", tracksLastUsed: true });
    expect(all.find((e) => e.code === "VK-0119")).toMatchObject({ level: null, required: "B2" });
    expect(all.find((e) => e.code === "VK-0001")).toMatchObject({ level: null, required: null });
  });

  it("stillgelegter Eintrag mit genau einem Nachfolger: umstellen, die höhere Stufe bleibt", async () => {
    const p = await w.member();
    const now = new Date();
    await db.insert(schema.personSkillAssessments).values({ workspaceId: w.ws, userId: p.row.id, entryId: w.e("VK-0900"), kind: "SELF", level: "3", course: "", at: now });
    await setSelf(p.actor, w.e("VK-0901"), "2", null, AM);
    const v = await selfView(p.actor);
    expect(v.retired).toEqual([{ entryId: w.e("VK-0900"), code: "VK-0900", name: "Altwerkzeug (fiktiv)", level: "3", successor: { code: "VK-0901", name: "Neuwerkzeug (fiktiv)" } }]);
    await expect(moveToSuccessor(p.actor, w.e("VK-0900"))).rejects.toBeInstanceOf(ConflictError);
    await expect(moveToSuccessor(p.actor, w.e("VK-0081"), AM)).rejects.toThrow(/nicht genau einen Nachfolger/);
    expect(await moveToSuccessor(p.actor, w.e("VK-0900"), AM)).toBe("VK-0901");
    expect((await selfOf(p.row.id)).map((r) => [r.entryId, r.level])).toEqual([[w.e("VK-0901"), "3"]]);
    await expect(moveToSuccessor(p.actor, w.e("VK-0900"), AM)).rejects.toBeInstanceOf(NotFoundError);
    expect((await selfView(p.actor)).retired).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("e172 Begriffe ohne Katalogeintrag", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });

  it.each<[string, (w: World) => Actor]>([["Mitglied", (w) => w.m1], ["Teamleitung", (w) => w.la], ["Sales Operations", (w) => w.so], ["Verwaltung", (w) => w.admin]])("nur die Geschäftsführung sortiert: %s nicht", async (_n, who) => {
    const a = who(w);
    await expect(termBacklog(a)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(decideTerm(a, "Zauberwerkzeug", "KEYWORD")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(undecideTerm(a, "Zauberwerkzeug")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(wishList(a)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it.each<[string, string, string, string[], RegExp]>([
    ["Zuordnung ohne Eintrag", "Zauberwerkzeug", "MAP", [], /ein bis fünf Katalogeinträge/],
    ["Zuordnung auf stillgelegten Eintrag", "Zauberwerkzeug", "MAP", ["VK-0900"], /nur auf gültige/],
    ["Zuordnung auf Entwurf", "Zauberwerkzeug", "MAP", ["VK-0950"], /nur auf gültige/],
    ["Zuordnung auf unbekannte Nummer", "Zauberwerkzeug", "MAP", ["VK-7777"], /nur auf gültige/],
    ["mehr als fünf Einträge", "Zauberwerkzeug", "MAP", ["VK-0001", "VK-0027", "VK-0081", "VK-0082", "VK-0111", "VK-0901"], /ein bis fünf/],
    ["unbekannte Entscheidung", "Zauberwerkzeug", "PROPOSED", [], /Unbekannte Entscheidung/],
    ["leerer Begriff", "(nur Klammer)", "KEYWORD", [], /Begriff angeben/],
  ])("abgelehnt: %s", async (_n, term, kind, codes, msg) => {
    await expect(decideTerm(w.ceo, term, kind, codes)).rejects.toThrow(msg);
  });

  it("gezeigt wird ein Begriff erst ab drei Personen; Sprachen nie; entschieden heißt: taucht nicht wieder auf", async () => {
    const rare = `seltenwerk${u()}`;
    const common = `haeufigwerk${u()}`;
    const people = [await w.member(), await w.member(), await w.member()];
    for (const [i, p] of people.entries()) await applied(w, p, { kompetenzen: [common, ...(i < 2 ? [rare] : [])], projekte: [], zertifikate: [], branchen: [], sprachen: [{ sprache: `Sprache${common}`, niveau: "C1" }] });
    let b = await termBacklog(w.ceo);
    expect(b.open.find((t) => t.term === common)).toMatchObject({ persons: 3 });
    expect(b.open.find((t) => t.term === rare)).toBeUndefined();
    expect(b.rare).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(b)).not.toContain(`sprache${common}`);
    // die Liste nennt keine Personen
    for (const p of people) expect(JSON.stringify(b)).not.toContain(p.row.displayName);
    await decideTerm(w.ceo, common, "KEYWORD");
    b = await termBacklog(w.ceo);
    expect(b.open.find((t) => t.term === common)).toBeUndefined();
    expect(b.decided.find((t) => t.term === common)).toMatchObject({ kind: "KEYWORD" });
    await undecideTerm(w.ceo, common);
    expect((await termBacklog(w.ceo)).open.find((t) => t.term === common)).toBeTruthy();
    await expect(undecideTerm(w.ceo, common)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("Katalogwunsch: steht auf der Liste für die Academy – unter drei Personen ohne genaue Zahl", async () => {
    const [often, seldom] = [`wunschoft${u()}`, `wunschselten${u()}`];
    const people = [await w.member(), await w.member(), await w.member()];
    for (const [i, p] of people.entries()) await applied(w, p, { kompetenzen: [often, ...(i === 0 ? [seldom] : [])], projekte: [], zertifikate: [], branchen: [], sprachen: [] });
    await decideTerm(w.ceo, often, "WISH");
    await decideTerm(w.ceo, seldom, "WISH");
    const list = await wishList(w.ceo);
    expect(list.find((x) => x.label === often)).toEqual({ label: often, persons: "3" });
    expect(list.find((x) => x.label === seldom)).toEqual({ label: seldom, persons: "unter 3" });
    // ein Katalogwunsch erzeugt keinen Vorschlag
    for (const p of people) expect(await suggestionsOf(p.row.id)).toHaveLength(0);
  });

  it("Nachziehen: nach einer Zuordnung entstehen Vorschläge aus den gespeicherten Begriffen – Verworfenes kommt nicht wieder, niemand lädt neu hoch", async () => {
    const term = `fabelframework${u()}`;
    const [a, b, gone] = [await w.member(), await w.member(), await w.member()];
    for (const p of [a, b, gone]) await applied(w, p, { kompetenzen: [term, "Python"], projekte: [{ von: "2026-01-01", bis: "2026-06-01", kompetenzen: [term] }], zertifikate: [], branchen: [], sprachen: [] });
    // b verwirft Python und schätzt sich bei React schon selbst ein; die dritte Person ist inzwischen ausgeschieden
    await decideSuggestion(b.actor, (await suggestionsOf(b.row.id)).find((s) => s.entryId === w.e("VK-0082"))!.id, "REJECT", null, AM);
    await setSelf(b.actor, w.e("VK-0081"), "3", null, AM);
    await db.update(schema.users).set({ status: "INACTIVE" }).where(eq(schema.users.id, gone.row.id));
    const touched = await decideTerm(w.ceo, term, "MAP", ["VK-0081", "VK-0082"]);
    expect(touched.sort()).toEqual([a.row.id].sort());
    const sa = Object.fromEntries((await suggestionsOf(a.row.id)).map((s) => [s.entryId, [s.status, s.level, s.months]]));
    expect(sa[w.e("VK-0081")]).toEqual(["OPEN", "2", 6]);
    expect(sa[w.e("VK-0082")]).toEqual(["OPEN", "2", 6]); // der stärkere Beleg zählt jetzt auch für Python
    const sb = Object.fromEntries((await suggestionsOf(b.row.id)).map((s) => [s.entryId, s.status]));
    expect(sb).toEqual({ [w.e("VK-0082")]: "REJECTED" });
    expect((await suggestionsOf(gone.row.id)).map((s) => s.entryId)).toEqual([w.e("VK-0082")]);
    // ein zweiter Lauf ändert nichts
    expect(await rederiveSuggestions(w.ws)).toEqual([]);
  });

  it("korrigierte Zuordnung: offene Vorschläge ohne Deckung fallen weg, entschiedene bleiben", async () => {
    const term = `irrtum${u()}`;
    const [a, b] = [await w.member(), await w.member()];
    for (const p of [a, b]) await applied(w, p, { kompetenzen: [term], projekte: [], zertifikate: [], branchen: [], sprachen: [] });
    await decideTerm(w.ceo, term, "MAP", ["VK-0001"]);
    const has = async (userId: string, code: string) => (await suggestionsOf(userId)).find((s) => s.entryId === w.e(code))?.status ?? null;
    expect([await has(a.row.id, "VK-0001"), await has(b.row.id, "VK-0001")]).toEqual(["OPEN", "OPEN"]);
    await decideSuggestion(b.actor, (await suggestionsOf(b.row.id))[0]!.id, "ACCEPT", null, AM);
    // die Zuordnung war falsch: auf einen anderen Eintrag legen
    await decideTerm(w.ceo, term, "MAP", ["VK-0027"]);
    expect([await has(a.row.id, "VK-0001"), await has(a.row.id, "VK-0027")]).toEqual([null, "OPEN"]);
    expect(await has(b.row.id, "VK-0001")).toBe("ACCEPTED");
    // doch nur ein Stichwort – und wieder zurückgenommen
    await decideTerm(w.ceo, term, "KEYWORD");
    expect(await has(a.row.id, "VK-0027")).toBeNull();
    await decideTerm(w.ceo, term, "MAP", ["VK-0027"]);
    await undecideTerm(w.ceo, term);
    expect(await has(a.row.id, "VK-0027")).toBeNull();
    expect((await selfOf(b.row.id)).map((x) => x.entryId)).toEqual([w.e("VK-0001")]);
  });

  it("neuer Katalogeintrag – gleich ob von Hand übernommen oder im Tageslauf: gespeicherte Begriffe treffen ihn", async () => {
    const name = `Nebelplattform${u()}`;
    const p = await w.member();
    await applied(w, p, { kompetenzen: [name], projekte: [], zertifikate: [], branchen: [], sprachen: [] });
    expect(await suggestionsOf(p.row.id)).toHaveLength(0);
    const r = await applyCatalog(w.ws, { ...CATALOG, catalogVersion: `E172.${u()}`, entries: [...CATALOG.entries, entry("VK-0990", "TOOL", name)] } as CatalogPayload);
    expect(r.neueVorschlaege).toEqual([p.row.id]);
    const entries = await db.query.skillEntries.findMany({ where: and(eq(schema.skillEntries.workspaceId, w.ws), eq(schema.skillEntries.code, "VK-0990")) });
    expect((await suggestionsOf(p.row.id)).map((s) => [s.entryId, s.level])).toEqual([[entries[0]!.id, "1"]]);
    // der Eintrag wird stillgelegt: der offene Vorschlag verschwindet
    await applyCatalog(w.ws, { ...CATALOG, catalogVersion: `E172.${u()}`, entries: [...CATALOG.entries, entry("VK-0990", "TOOL", name, { status: "RETIRED" })] } as CatalogPayload);
    expect(await suggestionsOf(p.row.id)).toHaveLength(0);
  });

  it("Vorschlag einer Teamleitung: liegt der Geschäftsführung vor, zählt nicht als unsortiert, wird durch ihre Entscheidung ersetzt", async () => {
    const term = `handwerk${u()}`;
    const p = await w.member();
    const up = await uploadCv(w.la, p.row.id, "cv.json", cvFile(p.row.displayName, { kompetenzen: [term], projekte: [], zertifikate: [], branchen: [], sprachen: [] }));
    const t = (await db.query.skillCvTerms.findMany({ where: eq(schema.skillCvTerms.uploadId, up.uploadId) }))[0]!;
    await setCvChoice(w.la, t.id, "VK-0901");
    await applyCv(w.la, up.uploadId, false);
    const b = await termBacklog(w.ceo);
    expect(b.proposals.find((x) => x.term === term)).toMatchObject({ entries: [{ code: "VK-0901" }] });
    expect(b.open.find((x) => x.term === term)).toBeUndefined();
    await decideTerm(w.ceo, term, "MAP", ["VK-0001"]);
    const row = await db.query.skillTermMap.findFirst({ where: and(eq(schema.skillTermMap.workspaceId, w.ws), eq(schema.skillTermMap.term, term)) });
    expect(row).toMatchObject({ kind: "MAP", entryCodes: ["VK-0001"], decidedBy: w.ceo.userId });
    expect((await termBacklog(w.ceo)).proposals.find((x) => x.term === term)).toBeUndefined();
  });

  it("übliche Schreibweisen gelten von selbst – und die Entscheidung der Geschäftsführung geht ihnen vor", async () => {
    const p = await w.member();
    const up = await uploadCv(w.la, p.row.id, "cv.json", cvFile(p.row.displayName, { kompetenzen: [], projekte: [], zertifikate: [], sprachen: [{ sprache: "English", niveau: "C1" }], branchen: ["Versicherung", "Insurance P&C"] }));
    let v = await cvPreview(w.la, up.uploadId);
    expect(v.rows.find((r) => r.label === "English")).toMatchObject({ via: "STANDARD", entries: [{ code: "VK-0119" }] });
    expect(v.rows.find((r) => r.label === "Versicherung")).toMatchObject({ via: "STANDARD", entries: [{ code: "VK-0111" }] });
    expect(v.suggestions.map((s) => s.code)).toEqual(["VK-0111", "VK-0119"]);
    expect((await termBacklog(w.ceo)).open.map((t) => t.term)).not.toContain("versicherung");
    await decideTerm(w.ceo, "Versicherung", "KEYWORD");
    await decideTerm(w.ceo, "Insurance P&C", "KEYWORD");
    v = await cvPreview(w.la, up.uploadId);
    expect(v.rows.find((r) => r.label === "Versicherung")).toMatchObject({ via: "KEYWORD", entries: [] });
    expect(v.suggestions.map((s) => s.code)).toEqual(["VK-0119"]);
    await undecideTerm(w.ceo, "Versicherung");
    await undecideTerm(w.ceo, "Insurance P&C");
    await discardCv(w.la, up.uploadId);
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("e172 Academy: Personen, Selbsteinschätzungen, Abruf", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  beforeEach(() => {
    for (const m of [academyFixture.people, academyFixture.selfs, academyFixture.targets, academyFixture.confirmations, academyFixture.persons, academyFixture.rejectPerson]) m.clear();
    academyFixture.failPut = false;
  });
  const push = (userId: string, opts: Partial<Parameters<typeof pushPending>[1]> = {}) => pushPending(w.ws, { userId, client: fixtureClient(), personSync: true, selfSource: AM, ...opts });

  it.each<[string, string, boolean, string, boolean]>([
    ["nimmt teil, keine Domain eingestellt", "a@verve.example", true, "", true],
    ["nimmt nicht teil", "a@verve.example", false, "", false],
    ["eigene Domain", "a@verve.example", true, "verve.example", true],
    ["fremde Domain", "a@fremd.example", true, "verve.example", false],
    ["mehrere Domains, Großschreibung, mit @", "A@Zweite.Example", true, " verve.example , @zweite.example ", true],
    ["Subdomain zählt nicht als eigene Domain", "a@x.verve.example", true, "verve.example", false],
    ["Mail ohne @", "kaputt", true, "verve.example", false],
  ])("wer geht an die Academy: %s", (_n, email, participant, domains, want) => expect(academyEligible({ email, academyParticipant: participant, privacyAck: true }, domains)).toBe(want));

  it("Personendaten: genau Mail, Name, Rolle, aktiv – nichts sonst; Admin gibt es nicht", () => {
    const row = { id: "x", email: "Nora.Neu@Verve.Example", displayName: "  Nora   Neu (fiktiv) ", status: "ACTIVE", academyParticipant: true, academyRole: "admin", externalSubject: oid(), privacyAck: true };
    const b = personBody(row, "");
    expect(b).toEqual({ email: "nora.neu@verve.example", name: "Nora Neu (fiktiv)", academyRole: "learner", active: true });
    expect(personBody({ ...row, academyRole: "author" }, "").academyRole).toBe("author");
    expect(personBody({ ...row, status: "INACTIVE" }, "").active).toBe(false);
    expect(personBody({ ...row, academyParticipant: false }, "").active).toBe(false);
    expect(personBody(row, "andere.example").active).toBe(false);
  });

  it("ausgeschalteter Personenabgleich: es gehen weder Name noch Mail hinaus (bisherige Regel)", async () => {
    const p = await w.member();
    await confirmPractice(w.la, p.row.id, w.e("VK-0027"), "2", "Anlass (fiktiv)");
    const r = await push(p.row.id, { personSync: false });
    expect(r).toMatchObject({ gesendet: 1, fehler: 0, wartetAufPerson: 0 });
    expect(academyFixture.people.size).toBe(0);
    const wire = JSON.stringify([[...academyFixture.targets], [...academyFixture.confirmations], [...academyFixture.selfs]]);
    for (const s of [p.row.displayName, p.row.email, w.la.displayName, "Team "]) expect(wire).not.toContain(s);
    expect(await db.query.skillOutbox.findFirst({ where: and(eq(schema.skillOutbox.userId, p.row.id), eq(schema.skillOutbox.kind, "PERSON")) })).toBeUndefined();
  });

  it("Erstversand: erst die Person, dann Ziele, Bestätigungen, Selbsteinschätzungen; ein zweiter Lauf sendet nichts", async () => {
    const p = await w.member();
    const order: string[] = [];
    const base = fixtureClient();
    const client = { ...base, putPerson: async (o: string, b: Parameters<typeof base.putPerson>[1]) => { order.push("PERSON"); return base.putPerson(o, b); }, putTargets: async (o: string, b: Parameters<typeof base.putTargets>[1]) => { order.push("TARGETS"); return base.putTargets(o, b); }, putConfirmations: async (o: string, b: Parameters<typeof base.putConfirmations>[1]) => { order.push("CONFIRMATIONS"); return base.putConfirmations(o, b); }, putAssessments: async (o: string, b: Parameters<typeof base.putAssessments>[1]) => { order.push("ASSESSMENTS"); return base.putAssessments(o, b); } };
    await setSelf(p.actor, w.e("VK-0081"), "2", 2026, AM);
    await confirmPractice(w.la, p.row.id, w.e("VK-0027"), "2", "Anlass (fiktiv)");
    const prof = await saveProfile(w.ceo, { name: `Profil ${u()} (fiktiv)`, levels: { [w.e("VK-0081")]: "3" } });
    await setProfileStatus(w.ceo, prof.id, "VALID");
    await assignProfile(w.la, p.row.id, prof.id, "TARGET");
    const r = await push(p.row.id, { client });
    expect(r).toMatchObject({ gesendet: 4, fehler: 0, klaerung: 0, wartetAufPerson: 0 });
    expect(order).toEqual(["PERSON", "TARGETS", "CONFIRMATIONS", "ASSESSMENTS"]);
    const o = p.row.externalSubject!;
    expect(academyFixture.people.get(o)).toEqual({ email: p.row.email, name: p.row.displayName, academyRole: "learner", active: true });
    expect(academyFixture.selfs.get(o)?.assessments).toEqual([{ entry: "VK-0081", level: 2, at: expect.any(String), lastUsed: 2026 }]);
    expect((await push(p.row.id, { client })).gesendet).toBe(0);
    expect(order).toHaveLength(4);
  });

  it("Name, Mail, Rolle oder Austritt ändern sich – gleich auf welchem Weg: die Person geht neu hinaus", async () => {
    const p = await w.member();
    const o = p.row.externalSubject!;
    await push(p.row.id);
    const sent = () => academyFixture.people.get(o);
    await db.update(schema.users).set({ displayName: "Nora Neuname (fiktiv)" }).where(eq(schema.users.id, p.row.id)); // direkt in der Datenbank, wie ein Import
    expect((await push(p.row.id)).gesendet).toBe(1);
    expect(sent()?.name).toBe("Nora Neuname (fiktiv)");
    await db.update(schema.users).set({ email: `neu-${u()}@verve.example` }).where(eq(schema.users.id, p.row.id));
    await push(p.row.id);
    expect(sent()?.email).toMatch(/^neu-/);
    await setAcademyMembership(w.ceo, p.row.id, true, "author");
    await push(p.row.id);
    expect(sent()?.academyRole).toBe("author");
    await db.update(schema.users).set({ status: "INACTIVE" }).where(eq(schema.users.id, p.row.id));
    expect((await push(p.row.id)).gesendet).toBe(1);
    expect(sent()).toMatchObject({ active: false });
    expect((await push(p.row.id)).gesendet).toBe(0);
  });

  it("wer nicht teilnimmt, wird nie gemeldet; wer aussteigt, wird einmal als inaktiv gemeldet", async () => {
    const [never, leaver] = [await w.member(), await w.member()];
    await setAcademyMembership(w.ceo, never.row.id, false, "learner");
    await push(never.row.id);
    await push(leaver.row.id);
    expect(academyFixture.people.has(never.row.externalSubject!)).toBe(false);
    expect(academyFixture.people.get(leaver.row.externalSubject!)?.active).toBe(true);
    await setAcademyMembership(w.ceo, leaver.row.id, false, "learner");
    await push(leaver.row.id);
    expect(academyFixture.people.get(leaver.row.externalSubject!)?.active).toBe(false);
    // Ziele einer nicht gemeldeten Person warten, statt in der Academy ins Leere zu laufen
    await confirmPractice(w.la, never.row.id, w.e("VK-0027"), "2", "Anlass (fiktiv)");
    expect(await push(never.row.id)).toMatchObject({ gesendet: 0, wartetAufPerson: 1 });
    expect(academyFixture.confirmations.size).toBe(0);
  });

  it("fremde Mail-Domain: die Person geht nicht hinaus", async () => {
    const p = await w.member();
    await markChangedPersons(w.ws, "nur-diese.example");
    expect(await db.query.skillOutbox.findFirst({ where: and(eq(schema.skillOutbox.userId, p.row.id), eq(schema.skillOutbox.kind, "PERSON")) })).toBeUndefined();
    await push(p.row.id, { domains: "nur-diese.example" });
    expect(academyFixture.people.has(p.row.externalSubject!)).toBe(false);
    // mit der eigenen Domain geht sie hinaus
    await push(p.row.id, { domains: "verve.example" });
    expect(academyFixture.people.has(p.row.externalSubject!)).toBe(true);
  });

  it("die Academy lehnt ab (409): braucht Klärung – kein sturer zweiter Versuch, Ziele warten; nach einer Datenänderung oder Freigabe geht es weiter", async () => {
    const p = await w.member();
    const o = p.row.externalSubject!;
    await confirmPractice(w.la, p.row.id, w.e("VK-0027"), "2", "Anlass (fiktiv)");
    academyFixture.rejectPerson.set(o, 409);
    expect(await push(p.row.id)).toMatchObject({ gesendet: 0, fehler: 0, klaerung: 1, wartetAufPerson: 1 });
    let calls = 0;
    const base = fixtureClient();
    const counting = { ...base, putPerson: async (...a: Parameters<typeof base.putPerson>) => { calls++; return base.putPerson(...a); } };
    expect(await push(p.row.id, { client: counting })).toMatchObject({ klaerung: 1, gesendet: 0 });
    expect(calls).toBe(0);
    const row = await db.query.skillOutbox.findFirst({ where: and(eq(schema.skillOutbox.userId, p.row.id), eq(schema.skillOutbox.kind, "PERSON")) });
    // der Grund nennt Abruf und Status – weder Name noch Mail
    expect(row?.lastError).toBe("Academy Abruf 6: 409");
    expect(`${row?.blockedReason}${row?.lastError}`).not.toContain(p.row.email);
    expect(row?.blockedReason).toMatch(/^[0-9a-f]{64}\|Academy Abruf 6: 409$/);
    // nur Geschäftsführung und Verwaltung geben frei
    await expect(retryClarified(w.la)).rejects.toBeInstanceOf(ForbiddenError);
    academyFixture.rejectPerson.clear();
    expect(await retryClarified(w.ceo)).toBeGreaterThanOrEqual(1);
    expect(await push(p.row.id, { client: counting })).toMatchObject({ gesendet: 2, klaerung: 0 });
    expect(calls).toBe(1);
  });

  it.each([403, 409, 422])("Ablehnung %i ist ein Klärungsfall, kein Fehler, der wiederholt wird", async (status) => {
    const p = await w.member();
    academyFixture.rejectPerson.set(p.row.externalSubject!, status);
    expect(await push(p.row.id)).toMatchObject({ gesendet: 0, fehler: 0, klaerung: 1 });
    expect(await push(p.row.id)).toMatchObject({ gesendet: 0, fehler: 0, klaerung: 1 });
  });

  it("der Personenabgleich bleibt aus, solange Schalter oder Domains fehlen", () => expect(personSyncEnabled()).toBe(false));

  it("nach einer Ablehnung hebt eine Änderung der Daten die Sperre von selbst auf", async () => {
    const p = await w.member();
    const o = p.row.externalSubject!;
    academyFixture.rejectPerson.set(o, 422);
    expect((await push(p.row.id)).klaerung).toBe(1);
    academyFixture.rejectPerson.clear();
    expect((await push(p.row.id)).klaerung).toBe(1); // unverändert: weiter gesperrt
    await db.update(schema.users).set({ email: `geklaert-${u()}@verve.example` }).where(eq(schema.users.id, p.row.id));
    expect(await push(p.row.id)).toMatchObject({ gesendet: 1, klaerung: 0 });
  });

  it("ein Ausfall (503) ist kein Klärungsfall: bleibt vorgemerkt und wird wiederholt", async () => {
    const p = await w.member();
    academyFixture.failPut = true;
    expect(await push(p.row.id)).toMatchObject({ gesendet: 0, fehler: 1, klaerung: 0 });
    academyFixture.failPut = false;
    expect(await push(p.row.id)).toMatchObject({ gesendet: 1, fehler: 0 });
  });

  it("ohne Kennung (nie angemeldet) wartet die Person – mit Zählung, ohne Fehler", async () => {
    const p = await w.member(w.tA.id, false);
    expect(await push(p.row.id)).toMatchObject({ gesendet: 0, ohneKennung: 1, fehler: 0 });
  });

  it("Selbsteinschätzungen: nur gültige Einträge, keine Namen; eine leere Liste trägt das Kennzeichen; vor dem Stichtag geht nichts hinaus", async () => {
    const p = await w.member();
    await setSelf(p.actor, w.e("VK-0119"), "C1", null, AM);
    await db.insert(schema.personSkillAssessments).values({ workspaceId: w.ws, userId: p.row.id, entryId: w.e("VK-0900"), kind: "SELF", level: "3", course: "", at: new Date() });
    await db.insert(schema.personSkillAssessments).values({ workspaceId: w.ws, userId: p.row.id, entryId: w.e("VK-0027"), kind: "COURSE", level: "2", course: "VC-0001", at: new Date() });
    const body = await buildAssessments(w.ws, p.row.id);
    expect(body).toEqual({ assessments: [{ entry: "VK-0119", level: "C1", at: expect.any(String) }] });
    expect(JSON.stringify(body)).not.toContain(p.row.displayName);
    // Schalter noch auf „academy“: die Sendung bleibt liegen
    await push(p.row.id, { selfSource: "academy" });
    expect(academyFixture.selfs.size).toBe(0);
    await push(p.row.id);
    expect(academyFixture.selfs.get(p.row.externalSubject!)).toEqual(body);
    await setSelf(p.actor, w.e("VK-0119"), null, null, AM);
    await db.delete(schema.personSkillAssessments).where(and(eq(schema.personSkillAssessments.userId, p.row.id), eq(schema.personSkillAssessments.kind, "SELF")));
    expect(await buildAssessments(w.ws, p.row.id)).toEqual({ assessments: [], empty: true });
    await push(p.row.id);
    expect(academyFixture.selfs.get(p.row.externalSubject!)).toEqual({ assessments: [], empty: true });
  });

  it("Inhalte des CV gehen nie an die Academy – weder Begriffe noch Stichworte noch Vorschläge", async () => {
    const p = await w.member();
    await applied(w, p);
    await push(p.row.id);
    const wire = JSON.stringify([[...academyFixture.people], [...academyFixture.targets], [...academyFixture.confirmations], [...academyFixture.selfs]]);
    for (const s of [...SECRETS, "Zauberwerkzeug", "Schattenwerkzeug", "Raumfahrt", "Testmanagerin"]) expect(wire).not.toContain(s);
    // offene Vorschläge sind keine Einschätzung
    expect(academyFixture.selfs.get(p.row.externalSubject!) ?? { assessments: [] }).toMatchObject({ assessments: [] });
  });

  it("KRITISCH – nach dem Stichtag löscht der Abruf je Person keine Selbsteinschätzung mehr; er ersetzt nur Kursbelege", async () => {
    const p = await w.member();
    const o = p.row.externalSubject!;
    await setSelf(p.actor, w.e("VK-0081"), "3", 2026, AM);
    await db.insert(schema.personSkillAssessments).values({ workspaceId: w.ws, userId: p.row.id, entryId: w.e("VK-0001"), kind: "COURSE", level: "1", course: "VC-0009", at: new Date() });
    // die Academy liefert (noch) eine alte Selbsteinschätzung und einen neuen Kursbeleg
    academyFixture.persons.set(o, { oid: o, items: [
      { entry: "VK-0081", kind: "SELF", level: 1, at: "2026-01-01T08:00:00Z" },
      { entry: "VK-0027", kind: "SELF", level: 4, at: "2026-01-01T08:00:00Z" },
      { entry: "VK-0027", kind: "COURSE", level: 2, course: "VC-0041", at: "2027-02-03T16:40:00Z" },
    ] });
    expect(await pullPerson(w.ws, p.row.id, fixtureClient(), AM)).toBe(1);
    const rows = (await db.query.personSkillAssessments.findMany({ where: eq(schema.personSkillAssessments.userId, p.row.id) })).map((r) => `${r.kind}:${r.entryId === w.e("VK-0081") ? "React" : r.entryId === w.e("VK-0027") ? "Anf" : "?"}:${r.level}`).sort();
    expect(rows).toEqual(["COURSE:Anf:2", "SELF:React:3"]);
    // Gegenprobe: vor dem Stichtag ersetzt derselbe Abruf alles (bisheriges Verhalten)
    expect(await pullPerson(w.ws, p.row.id, fixtureClient(), "academy")).toBe(3);
    expect((await selfOf(p.row.id)).map((r) => r.level).sort()).toEqual(["1", "4"]);
  });

  it("KRITISCH – nach dem Stichtag schlägt ein Nachzügler der Academy den Stand im Accountmeister nicht, auch keine Rücknahme", async () => {
    const p = await w.member();
    const o = p.row.externalSubject!;
    await setSelf(p.actor, w.e("VK-0081"), "3", null, AM);
    await setSelf(p.actor, w.e("VK-0119"), "C1", null, AM);
    await db.delete(schema.skillSyncState).where(eq(schema.skillSyncState.workspaceId, w.ws));
    academyFixture.persons.set(o, { oid: o, items: [
      { entry: "VK-0081", kind: "SELF", level: 1, at: "2099-01-01T08:00:00Z" },
      { entry: "VK-0119", kind: "SELF", level: null, at: "2099-01-01T08:00:00Z" },
      { entry: "VK-0027", kind: "COURSE", level: 2, course: "VC-0041", at: "2027-02-03T16:40:00Z" },
    ] });
    const r = await pullAssessments(w.ws, fixtureClient(), AM);
    expect(r).toMatchObject({ personen: 1, angaben: 1, zurueckgenommen: 0 });
    expect(Object.fromEntries((await selfOf(p.row.id)).map((x) => [x.entryId, x.level]))).toEqual({ [w.e("VK-0081")]: "3", [w.e("VK-0119")]: "C1" });
  });

  it("Vollabgleich vor dem Stichtag: gleich, abweichend, ohne Kennung, nicht zuordenbar – Namen nur für die Geschäftsführung", async () => {
    await db.update(schema.users).set({ academyParticipant: false }).where(eq(schema.users.workspaceId, w.ws));
    const [same, differs, noId] = [await w.member(), await w.member(), await w.member(w.tA.id, false)];
    for (const p of [same, differs, noId]) await db.update(schema.users).set({ academyParticipant: true }).where(eq(schema.users.id, p.row.id));
    const at = "2027-01-14T09:12:00Z";
    for (const p of [same, differs]) await db.insert(schema.personSkillAssessments).values({ workspaceId: w.ws, userId: p.row.id, entryId: w.e("VK-0081"), kind: "SELF", level: "2", course: "", at: new Date(at) });
    academyFixture.persons.set(same.row.externalSubject!, { oid: same.row.externalSubject!, items: [{ entry: "VK-0081", kind: "SELF", level: 2, at }, { entry: "VK-0027", kind: "COURSE", level: 2, course: "VC-0041", at }] });
    academyFixture.persons.set(differs.row.externalSubject!, { oid: differs.row.externalSubject!, items: [{ entry: "VK-0081", kind: "SELF", level: 3, at }, { entry: "VK-0119", kind: "SELF", level: "B2", at }, { entry: "VK-7777", kind: "SELF", level: 2, at }] });
    const r = await reconcileSelf(w.ceo, fixtureClient());
    expect(r).toEqual({ geprueft: 2, gleich: 1, abweichend: 1, differenzen: 2, ohneKennung: 1, uebersprungen: 1, personen: [differs.row.displayName] });
    const asAdmin = await reconcileSelf(w.admin, fixtureClient());
    expect(asAdmin).toMatchObject({ abweichend: 1, personen: [] });
    await expect(reconcileSelf(w.la, fixtureClient())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(reconcileSelf(w.so, fixtureClient())).rejects.toBeInstanceOf(ForbiddenError);
    // der Abgleich ändert nichts
    expect((await selfOf(differs.row.id)).map((x) => x.level)).toEqual(["2"]);
    await db.update(schema.users).set({ academyParticipant: true }).where(eq(schema.users.workspaceId, w.ws));
  });

  it("Stand des Austauschs: Schalter und Zahlen, keine Namen; der Vollabgleich verlangt einen eingeschalteten Austausch", async () => {
    const s = await exchangeStatus(w.ceo);
    expect(s).toMatchObject({ personSync: false, selfSource: "academy" });
    expect(s.participants).toBeLessThanOrEqual(s.persons);
    expect(JSON.stringify(s)).not.toContain("(fiktiv)");
    await expect(exchangeStatus(w.la)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(runExchange(w.ceo, "reconcile")).rejects.toThrow(/nicht eingeschaltet/);
  });

  it("Teilnahme und Academy-Rolle legt nur die Geschäftsführung fest; die Person und ihre Leitung sehen sie", async () => {
    const p = await w.member();
    expect(await academyMembership(p.actor, p.row.id)).toEqual({ participant: true, role: "learner", canEdit: false, privacyAckAt: expect.any(Date) });
    expect((await academyMembership(w.ceo, p.row.id)).canEdit).toBe(true);
    expect((await academyMembership(w.la, p.row.id)).canEdit).toBe(false);
    await expect(academyMembership(w.lb, p.row.id)).rejects.toBeInstanceOf(NotFoundError);
    for (const who of [w.la, w.so, w.admin, p.actor]) await expect(setAcademyMembership(who, p.row.id, false, "learner")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setAcademyMembership(w.ceo, p.row.id, true, "admin")).rejects.toThrow(/learner.*author/);
    await setAcademyMembership(w.ceo, p.row.id, false, "author");
    expect(await academyMembership(p.actor, p.row.id)).toMatchObject({ participant: false, role: "author" });
    await expect(db.update(schema.users).set({ academyRole: "admin" }).where(eq(schema.users.id, p.row.id))).rejects.toThrow(); // auch die Datenbank kennt kein „admin“
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe("e172 Anmeldung: die Mail folgt dem Identitätsanbieter", () => {
  it("geänderte Mail wird nachgezogen und protokolliert; eine schon vergebene Adresse wird nie übernommen", async () => {
    const s = await ensureSeed();
    const subject = oid();
    const [a] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `alt-${u()}@verve.example`, displayName: "Nora Namenswechsel (fiktiv)", externalSubject: subject }).returning();
    const [b] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `belegt-${u()}@verve.example`, displayName: "Bela Belegt (fiktiv)" }).returning();
    const neu = `Neu-${u()}@Verve.Example`;
    expect((await resolveOidcUser({ subject, email: neu, displayName: "egal" })).userId).toBe(a!.id);
    const after = (await db.query.users.findFirst({ where: eq(schema.users.id, a!.id) }))!;
    expect(after.email).toBe(neu.toLowerCase());
    expect(after.displayName).toBe("Nora Namenswechsel (fiktiv)");
    const audit = await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, a!.id), eq(schema.auditEvents.action, "user.login")) });
    expect(audit.some((e) => (e.changes as { mailNachgezogen?: boolean } | null)?.mailNachgezogen)).toBe(true);
    await resolveOidcUser({ subject, email: b!.email, displayName: "egal" });
    expect((await db.query.users.findFirst({ where: eq(schema.users.id, a!.id) }))!.email).toBe(neu.toLowerCase());
    expect((await db.query.users.findFirst({ where: eq(schema.users.id, b!.id) }))!.externalSubject).toBeNull();
  });
});

describe("e172 Architektur", () => {
  const root = path.resolve(__dirname, "..");
  const read = (f: string) => readFileSync(path.join(root, f), "utf8");
  it("die Prüfung und Zuordnung der CV-Datei ist reine Rechnung – keine Datenbank, kein Netz, keine Konfiguration", () => {
    const src = read("src/modules/skills/cv.ts");
    expect(src).not.toMatch(/@\/db\/|drizzle-orm|fetch\(|getConfig|process\.env/);
  });
  it("kein Dienst des Bereichs ruft einen fremden Dienst auf – die Zuordnung braucht keinen KI-Dienst", () => {
    for (const f of readdirSync(path.join(root, "src/modules/skills"))) {
      if (f === "academy.ts") continue; // die eine Stelle, die hinausruft – nur zur Academy
      expect(read(`src/modules/skills/${f}`), f).not.toMatch(/\bfetch\(|https?:\/\//);
    }
  });
  it("die Stufe eines Vorschlags lässt sich von außen nicht setzen: Upload, Vorschau und Übernahme nehmen keine Stufe entgegen", () => {
    const src = read("src/modules/skills/cvimport.ts");
    for (const fn of ["uploadCv", "setCvChoice", "applyCv"]) {
      const head = src.slice(src.indexOf(`export async function ${fn}(`), src.indexOf(")", src.indexOf(`export async function ${fn}(`)));
      expect(head, fn).not.toMatch(/level/i);
    }
    const actions = read("src/app/actions.ts");
    const block = actions.slice(actions.indexOf("export async function skillsCvUploadAction"), actions.indexOf("export async function skillsSelfSetAction"));
    expect(block).not.toMatch(/"level"/);
  });
  it("einschätzen kann nur die Person selbst: die Dienste nehmen keine fremde Person entgegen", () => {
    const src = read("src/modules/skills/self.ts");
    for (const fn of ["setSelf", "setSelfMany", "decideSuggestions", "moveToSuccessor", "selfView"]) {
      const head = src.slice(src.indexOf(`export async function ${fn}(`), src.indexOf(")", src.indexOf(`export async function ${fn}(`)));
      expect(head, fn).not.toMatch(/userId/);
    }
  });
  it("die drei Schalter stehen standardmäßig auf dem bisherigen Verhalten", () => {
    const cfg = read("src/lib/config.ts");
    expect(cfg).toMatch(/ACADEMY_PERSON_SYNC: z\.enum\(\["off", "on"\]\)\.default\("off"\)/);
    expect(cfg).toMatch(/ACADEMY_SELF_SOURCE: z\.enum\(\["academy", "accountmeister"\]\)\.default\("academy"\)/);
  });
});

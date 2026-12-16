import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { loadActor } from "@/modules/identity/actor";
import type { AIProvider, CvReadInput } from "@/modules/ai/provider";
import { TestProvider } from "@/modules/ai/providers/test";
import { uploadCvFile } from "@/modules/cvread/service";
import { applyCatalog, type CatalogPayload } from "@/modules/skills/catalog";
import { entryKeys, groundCv, matchTerm, normalizeTerm, termKeys, type CvSource, type EntryLite, type MapRow } from "@/modules/skills/cv";
import { applyCv, cvPreview, setCvChoice, uploadCv } from "@/modules/skills/cvimport";
import { STANDARD_CATALOG } from "@/modules/skills/standard-catalog";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten. Die Begriffe sind übliche Fachbegriffe aus Beraterprofilen, keine Angaben einer Person.
const u = () => Math.random().toString(36).slice(2, 8);
const E: EntryLite[] = STANDARD_CATALOG.entries.map((e) => ({ id: e.id, code: e.id, name: e.name, area: e.area, scale: e.scale, status: e.status }));
const none = new Map<string, MapRow>();
const codes = (term: string, source: CvSource = "KOMPETENZ", map = none) => matchTerm({ term: normalizeTerm(term), source }, null, E, map).entries.map((e) => e.code);

describe("e175 übliche Begriffe treffen den Katalog 2027.1 von selbst", () => {
  it.each<[string, CvSource, string[]]>([
    ["Jira", "KOMPETENZ", ["VK-0058"]], // „Jira: Vorgänge pflegen“ – der grundlegende der beiden Jira-Einträge
    ["Confluence", "KOMPETENZ", ["VK-0060"]],
    ["Microsoft Excel", "KOMPETENZ", ["VK-0056"]],
    ["MS Excel", "KOMPETENZ", ["VK-0056"]],
    ["Excel (inkl. Power Query, Pivot)", "KOMPETENZ", ["VK-0056"]],
    ["Microsoft PowerPoint", "KOMPETENZ", ["VK-0057"]],
    ["Microsoft Visio", "KOMPETENZ", ["VK-0061"]],
    ["Microsoft Office", "KOMPETENZ", ["VK-0056", "VK-0057"]],
    ["Microsoft Azure", "KOMPETENZ", ["VK-0099"]],
    ["Python 3", "KOMPETENZ", ["VK-0072"]],
    ["Java 17", "KOMPETENZ", ["VK-0067"]],
    ["Scrum", "KOMPETENZ", ["VK-0106"]],
    ["Requirements Engineering", "KOMPETENZ", ["VK-0025", "VK-0026"]],
    ["Requirements Management", "KOMPETENZ", ["VK-0025", "VK-0028"]],
    ["Stakeholder Management", "KOMPETENZ", ["VK-0003"]],
    ["Risikomanagement", "KOMPETENZ", ["VK-0036"]],
    ["Business Process Analysis", "KOMPETENZ", ["VK-0029"]],
    ["BPMN 2.0", "KOMPETENZ", ["VK-0029"]],
    ["KPI-Reporting", "KOMPETENZ", ["VK-0038"]],
    ["Manuelles Testen", "KOMPETENZ", ["VK-0015"]],
    ["Testautomatisierung", "KOMPETENZ", ["VK-0016"]],
    ["Defect Tracking", "KOMPETENZ", ["VK-0018"]],
    ["Stakeholder-Workshops", "KOMPETENZ", ["VK-0005"]],
    ["Webentwicklung", "KOMPETENZ", ["VK-0043"]],
    ["SAFe", "KOMPETENZ", ["VK-0019"]],
    ["PRINCE2 Foundation", "ZERTIFIKAT", ["VK-0108"]],
    ["PRINCE2 Practitioner", "ZERTIFIKAT", ["VK-0108"]],
    ["ITIL 4 Foundation", "ZERTIFIKAT", ["VK-0109"]],
    ["Professional Scrum Master I (PSM I)", "ZERTIFIKAT", ["VK-0106"]],
    ["Professional Scrum Product Owner I (PSPO I)", "ZERTIFIKAT", ["VK-0106"]],
    ["Insurance P&C", "BRANCHE", ["VK-0111"]],
    ["Banking / Financial Services", "BRANCHE", ["VK-0110"]],
    ["Einzelhandel / Retail", "BRANCHE", ["VK-0114"]],
    ["English", "SPRACHE", ["VK-0119"]],
  ])("%s (%s) → %j", (term, source, want) => expect(codes(term, source).sort()).toEqual(want));

  it.each<[string, CvSource]>([
    ["JavaScript-Kenntnisse im Team", "KOMPETENZ"], ["Javanisch", "KOMPETENZ"], ["Gold", "KOMPETENZ"], ["Excellence", "KOMPETENZ"], ["Scrum of Scrums Coaching", "KOMPETENZ"],
    ["HR-Transformation", "KOMPETENZ"], ["Onboarding", "KOMPETENZ"], ["Miro", "KOMPETENZ"], ["Spanisch", "SPRACHE"], ["Französisch", "SPRACHE"], ["Luft- und Raumfahrt", "BRANCHE"],
    ["Python", "SPRACHE"], ["Englisch", "KOMPETENZ"], ["Versicherungen", "KOMPETENZ"],
  ])("kein falscher Treffer: %s (%s)", (term, source) => expect(codes(term, source)).toEqual([]));

  it.each([
    ["microsoft excel", ["microsoft excel", "excel"]],
    ["prince2 foundation", ["prince2 foundation", "prince2"]],
    ["itil 4 foundation", ["itil 4 foundation", "itil 4", "itil"]],
    ["professional scrum master i", ["professional scrum master i", "professional scrum master"]],
    ["python 3.12", ["python 3.12", "python"]],
    ["c#", ["c#"]],
    ["go", ["go"]],
    ["ms project", ["ms project", "project"]],
  ])("Vergleichsformen von „%s“", (term, want) => expect(termKeys(term).sort()).toEqual([...want].sort()));
  it("Vergleichsformen eines Eintrags: der Name und der Werkzeugname vor dem Doppelpunkt", () => {
    expect(entryKeys("Jira: Vorgänge pflegen")).toEqual(["jira: vorgänge pflegen", "jira"]);
    expect(entryKeys("Scrum")).toEqual(["scrum"]);
    expect(entryKeys("Excel: Daten auswerten (fiktiv)")).toEqual(["excel: daten auswerten", "excel"]);
  });

  it("Rangfolge: Katalogname, dann Entscheidung der Geschäftsführung, dann übliche Schreibweise", () => {
    const m = (rows: MapRow[]) => new Map(rows.map((r) => [r.term, r]));
    // die Entscheidung gilt auch für die verkürzte Form („microsoft excel“ → „excel“)
    expect(codes("Microsoft Excel", "KOMPETENZ", m([{ term: "excel", kind: "MAP", entryCodes: ["VK-0062"] }]))).toEqual(["VK-0062"]);
    expect(codes("Jira", "KOMPETENZ", m([{ term: "jira", kind: "MAP", entryCodes: ["VK-0059"] }]))).toEqual(["VK-0059"]);
    expect(codes("PRINCE2 Foundation", "ZERTIFIKAT", m([{ term: "prince2 foundation", kind: "KEYWORD", entryCodes: [] }]))).toEqual([]);
    expect(codes("Requirements Engineering", "KOMPETENZ", m([{ term: "requirements engineering", kind: "WISH", entryCodes: [] }]))).toEqual([]);
    // ein Vorschlag einer Teamleitung ändert nichts an der Automatik
    expect(codes("Jira", "KOMPETENZ", m([{ term: "jira", kind: "PROPOSED", entryCodes: ["VK-0059"] }]))).toEqual(["VK-0058"]);
    // der genaue Katalogname geht allem vor
    expect(codes("Scrum", "KOMPETENZ", m([{ term: "scrum", kind: "KEYWORD", entryCodes: [] }]))).toEqual(["VK-0106"]);
  });

  it("Messlatte: von 40 üblichen Begriffen eines Beraterprofils trifft die Regel allein mindestens drei Viertel", () => {
    const usual = ["Jira", "Confluence", "Microsoft Excel", "Microsoft PowerPoint", "Microsoft Visio", "Scrum", "Kanban", "PRINCE2 Foundation", "ITIL Foundation", "Professional Scrum Master I", "Requirements Engineering", "Requirements Management", "Stakeholder Management", "Risikomanagement", "KPI-Reporting", "Business Process Analysis", "BPMN 2.0", "Manuelles Testen", "Testautomatisierung", "Defect Tracking", "Stakeholder-Workshops", "Python", "Java", "JavaScript", "TypeScript", "SQL", "PostgreSQL", "REST API", "Git", "GitHub", "Docker", "Kubernetes", "Microsoft Azure", "CI/CD", "Datenmodellierung", "Systemarchitektur", "Prompt Engineering", "Backlog-Management", "Release-Management", "PMO"];
    const hit = usual.filter((t) => codes(t).length > 0);
    expect(usual.filter((t) => !hit.includes(t))).toEqual([]);
    expect(hit.length / usual.length).toBeGreaterThanOrEqual(0.75);
  });
});

describe("e175 der KI-Dienst ordnet Begriffe zu, die die Regel nicht kennt", () => {
  const FILE = JSON.stringify({ a: ["Workshops", "React", "Zauberwerkzeug"], b: "Tara Test (fiktiv)" });
  const ai = (zuordnung: unknown[]) => ({ name: "Tara Test (fiktiv)", positionen: [], kompetenzen: ["Workshops", "React", "Zauberwerkzeug"], zertifikate: [], sprachen: [], branchen: [], projekte: [], zuordnung }) as Parameters<typeof groundCv>[0];
  it("übernommen wird eine Zuordnung nur für Begriffe, die wörtlich in der Datei stehen, und nur auf Nummern des Katalogs – je Begriff eine", () => {
    const g = groundCv(ai([{ begriff: "Workshops", eintrag: "VK-0005" }, { begriff: "workshops", eintrag: "VK-0081" }, { begriff: "Zauberwerkzeug", eintrag: "VK-9999" }, { begriff: "Erfundener Begriff", eintrag: "VK-0005" }, { begriff: "", eintrag: "VK-0005" }]), FILE, new Set(["VK-0005", "VK-0081"]));
    expect(g.mappings).toEqual([{ term: "workshops", code: "VK-0005" }]);
    expect(g.derivedDropped).toBe(4);
  });

  const entry = (id: string, area: string, name: string) => ({ id, area, group: null, name: `${name} (fiktiv)`, description: null, scale: area === "LANGUAGE" ? "CEFR" : "LEVEL_4", anchors: null, tracksLastUsed: false, status: "VALID", successors: [], legacyRef: null });
  const CATALOG = { catalogVersion: "E175.1", entries: [entry("VK-0005", "CORE", "Moderation von Podiumsrunden"), entry("VK-0081", "TECHNOLOGY", "React"), entry("VK-0111", "INDUSTRY", "Versicherungen und Rückversicherer"), entry("VK-0119", "LANGUAGE", "Englisch und Amerikanisch")] } as unknown as CatalogPayload;
  let lead: Awaited<ReturnType<typeof loadActor>>, ws: string, member: () => Promise<{ id: string; displayName: string }>;
  beforeAll(async () => {
    const s = await ensureSeed();
    ws = s.workspaceId;
    await applyCatalog(ws, CATALOG);
    const [team] = await db.insert(schema.teams).values({ workspaceId: ws, key: `test:${u()}`, isLine: true, name: `Team ${u()} (fiktiv)` }).returning();
    const mk = async (name: string, role: "LEITUNG" | "MITGLIED") => {
      const row = (await db.insert(schema.users).values({ workspaceId: ws, email: `${u()}@verve.example`, displayName: `${name} ${u()} (fiktiv)` }).returning())[0]!;
      await db.insert(schema.teamMembers).values({ teamId: team!.id, userId: row.id, role });
      return row;
    };
    lead = await loadActor((await mk("Lea Leitung", "LEITUNG")).id);
    member = () => mk("Tara Test", "MITGLIED");
  });
  const file = (name: string) => JSON.stringify({ format: "export", bewerber: { voller_name: name }, kenntnisse: ["Podiumsrunden", "React", "Zauberwerkzeug", "Amerikanisch"], branchen: ["Rückversicherer"], sprachen: ["Amerikanisch C1"], stationen: [{ zeitraum: "2024-01 bis 2024-06", tools: ["Podiumsrunden"] }] });

  it("in der Vorschau: zugeordnet, als „vom KI-Dienst“ gekennzeichnet, Stufe aus dem Beleg des Begriffs – die Regel wird nicht überstimmt", async () => {
    const p = await member();
    const r = await uploadCvFile(lead!, p.id, "x.json", file(p.displayName), { provider: new TestProvider() });
    expect(r).toMatchObject({ viaAi: true, mapped: 2 });
    const v = await cvPreview(lead!, r.uploadId);
    const row = (label: string, source = "KOMPETENZ") => v.rows.find((x) => x.label === label && x.source === source)!;
    expect(row("Podiumsrunden")).toMatchObject({ byAi: true, via: "CHOICE", entries: [{ code: "VK-0005" }] });
    expect(row("Rückversicherer", "BRANCHE")).toMatchObject({ byAi: true, entries: [{ code: "VK-0111" }] });
    expect(row("React")).toMatchObject({ byAi: false, via: "DIRECT" });
    expect(row("Zauberwerkzeug")).toMatchObject({ byAi: false, via: "NONE", entries: [] });
    // „Amerikanisch“ als Kompetenz darf nicht auf den Spracheintrag fallen; Sprachen ordnet der KI-Dienst nie zu
    expect(row("Amerikanisch")).toMatchObject({ entries: [] });
    expect(row("Amerikanisch", "SPRACHE")).toMatchObject({ entries: [] });
    expect(v.counts).toMatchObject({ ki: 2, direkt: 1 });
    // Podiumsrunden steht in einem Projekt → Stufe 2 aus der Regel; die Branche ohne Projektbeleg → 1
    expect(Object.fromEntries(v.suggestions.map((s) => [s.code, s.level]))).toMatchObject({ "VK-0005": "2", "VK-0081": "1", "VK-0111": "1" });
  });

  it("die Teamleitung kann die Zuordnung des KI-Dienstes ändern; bei der Übernahme geht sie der Geschäftsführung als Vorschlag für die Tabelle zu", async () => {
    const p = await member();
    const r = await uploadCvFile(lead!, p.id, "x.json", file(p.displayName), { provider: new TestProvider() });
    const terms = await db.query.skillCvTerms.findMany({ where: eq(schema.skillCvTerms.uploadId, r.uploadId) });
    const t = (term: string, source: string) => terms.find((x) => x.term === term && x.source === source)!;
    expect(t("podiumsrunden", "KOMPETENZ")).toMatchObject({ choice: "VK-0005", choiceBy: "KI" });
    await setCvChoice(lead!, t("rückversicherer", "BRANCHE").id, "-");
    expect((await db.query.skillCvTerms.findFirst({ where: eq(schema.skillCvTerms.id, t("rückversicherer", "BRANCHE").id) }))).toMatchObject({ choice: "-", choiceBy: "HAND" });
    await applyCv(lead!, r.uploadId, false);
    const row = async (term: string) => db.query.skillTermMap.findFirst({ where: and(eq(schema.skillTermMap.workspaceId, ws), eq(schema.skillTermMap.term, term)) });
    expect(await row("podiumsrunden")).toMatchObject({ kind: "PROPOSED", entryCodes: ["VK-0005"] });
    expect(await row("rückversicherer")).toBeUndefined();
    // für andere gilt der Vorschlag erst nach der Entscheidung der Geschäftsführung
    const q = await member();
    const second = await uploadCv(lead!, q.id, "v1.json", JSON.stringify({ version: "1.0", profil: { id: `cv-${u()}`, name: q.displayName, kompetenzen: ["Podiumsrunden"] } }));
    expect((await cvPreview(lead!, second.uploadId)).suggestions).toEqual([]);
    const { decideTerm } = await import("@/modules/skills/terms");
    await decideTerm(await actorFor("clemens"), "Podiumsrunden", "MAP", ["VK-0005"]);
    expect((await cvPreview(lead!, second.uploadId)).suggestions.map((s) => s.code)).toEqual(["VK-0005"]);
  });

  it("bekannte Form: der KI-Dienst bekommt genau die Begriffe, die die Regel nicht zuordnen konnte – und ordnet sie zu", async () => {
    const p = await member();
    const seen: CvReadInput[] = [];
    const base = new TestProvider();
    const provider = Object.assign(Object.create(TestProvider.prototype), base, { readCv: async (i: CvReadInput) => { seen.push(i); return base.readCv(i); } }) as AIProvider;
    const v1 = JSON.stringify({ version: "1.0", profil: { id: `cv-${u()}`, name: p.displayName, kompetenzen: ["React", "Zauberwerkzeug (Kunde X)"], branchen: ["Rückversicherer"], sprachen: [{ sprache: "Klingonisch", niveau: "C1" }] } });
    const r = await uploadCvFile(lead!, p.id, "v1.json", v1, { provider });
    expect(seen[0]!.open).toEqual(["Zauberwerkzeug", "Rückversicherer"]); // React trifft die Regel selbst, Sprachen gehen nie an die Zuordnung
    expect(r).toMatchObject({ viaAi: true, mapped: 1, aiFailed: false });
    const unknown = await uploadCvFile(lead!, (await member()).id, "x.json", file("Tara Test"), { provider }).catch(() => null);
    expect(unknown === null || seen.at(-1)!.open === undefined).toBe(true);
    expect(seen.at(-1)!.open).toBeUndefined();
  });

  it("fällt der KI-Dienst aus, steht der Grund in der Rückmeldung – ohne Inhalte der Datei", async () => {
    const p = await member();
    const down = Object.assign(Object.create(TestProvider.prototype), new TestProvider(), { readCv: async () => { throw new Error("Anbieter antwortet nicht (HTTP 504)"); } }) as AIProvider;
    const v1 = JSON.stringify({ version: "1.0", profil: { id: `cv-${u()}`, name: p.displayName, kompetenzen: ["React"] } });
    const r = await uploadCvFile(lead!, p.id, "v1.json", v1, { provider: down });
    expect(r).toMatchObject({ viaAi: false, aiFailed: true, aiError: "Anbieter antwortet nicht (HTTP 504)" });
    expect(r.aiError).not.toContain(p.displayName);
  });

  it("die Antwort des KI-Dienstes wird nicht von der Ausgabegrenze der Aufgabeneinstellung abgeschnitten", () => {
    const src = readFileSync(path.resolve(__dirname, "../src/modules/ai/providers/langdock.ts"), "utf8");
    const fn = src.slice(src.indexOf("async readCv("), src.indexOf("async suggestForm("));
    expect(fn).toContain("maxOutputTokens: Math.max(opts?.maxOutputTokens ?? 0, 12000)");
    // die Einstellung der Aufgabe darf die Grenze nicht mehr nach unten überschreiben
    expect(fn.indexOf("...opts")).toBeLessThan(fn.indexOf("maxOutputTokens: Math.max"));
    const prompt = readFileSync(path.resolve(__dirname, "../src/modules/ai/prompts/index.ts"), "utf8");
    for (const must of ["TEIL C – ZUORDNEN", "denke um die Ecke", "Je Begriff genau ein Eintrag", "PRINCE2 Foundation", "Confluence"]) expect(prompt.slice(prompt.indexOf("export const CV_READ_SYSTEM"))).toContain(must);
  });

  it("eine Zuordnung auf einen ungültigen Eintrag oder in den falschen Bereich zählt nicht", async () => {
    const p = await member();
    const v1 = JSON.stringify({ version: "1.0", profil: { id: `cv-${u()}`, name: p.displayName, kompetenzen: ["Zauberwerkzeug", "Nebelplattform", "React"], branchen: ["Raumfahrt"] } });
    const r = await uploadCv(lead!, p.id, "v1.json", v1, { viaAi: true, mappings: [{ term: "zauberwerkzeug", code: "VK-7777" }, { term: "nebelplattform", code: "VK-0119" }, { term: "raumfahrt", code: "VK-0081" }, { term: "react", code: "VK-0005" }] });
    expect(r.mapped).toBe(0);
    const provider = Object.assign(Object.create(TestProvider.prototype), new TestProvider()) as AIProvider;
    expect(provider.info().enabled).toBe(true);
  });
});

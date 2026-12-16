import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { loadActor, type Actor } from "@/modules/identity/actor";
import { AcademyError, academyFixture, buildConfirmations, buildTargets, exchangeStatus, fixtureClient, pullAssessments, pullCatalog, pullPerson, pushPending, type AcademyClient } from "@/modules/skills/academy";
import { applyCatalog, catalogSchema, createEntry, exportCatalog, fillSuggestedAnchors, getEntry, importCatalogJson, listCatalog, loadStandardCatalog, saveEntry, type CatalogPayload } from "@/modules/skills/catalog";
import { SPECIFIC_ANCHOR_CODES, suggestedAnchors } from "@/modules/skills/standard-anchors";
import { STANDARD_CATALOG } from "@/modules/skills/standard-catalog";
import { normalizeLevel, rank, validLevel } from "@/modules/skills/levels";
import { assignProfile, confirmPractice, confirmProfile, personView, profileForConfirmation, revokeConfirmation, roster, saveGoals, unassignProfile } from "@/modules/skills/persons";
import { AREA_CAPS, PERSON_CAPS, catalogEditable, canArea, canPerson, relationAllows, relationTo, visibleUserIds, type AreaCap, type PersonCap, type Relation } from "@/modules/skills/policy";
import { getProfile, listProfiles, parseRequirementLines, releaseAllDrafts, saveProfile, seedStandardProfiles, setProfileStatus } from "@/modules/skills/profiles";
import { STANDARD_PROFILES, juniorLevels } from "@/modules/skills/standard-profiles";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten.
const u = () => Math.random().toString(36).slice(2, 8);
const oid = () => "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));

const CATALOG = (version = "T.1"): CatalogPayload => ({
  catalogVersion: version,
  entries: [
    { id: "VK-0001", area: "CORE", group: "Beratung", name: "Beratungskommunikation (fiktiv)", description: null, scale: "LEVEL_4", anchors: null, tracksLastUsed: false, status: "VALID", successors: [], legacyRef: "46" },
    { id: "VK-0027", area: "CRAFT", group: "Analyse", name: "Anforderungen validieren (fiktiv)", description: "Prüfen", scale: "LEVEL_4", anchors: { "1": "kennt", "2": "wendet an", "3": null, "4": "gestaltet" }, tracksLastUsed: false, status: "VALID", successors: [], legacyRef: "17" },
    { id: "VK-0081", area: "TECHNOLOGY", group: null, name: "React (fiktiv)", description: null, scale: "LEVEL_4", anchors: null, tracksLastUsed: true, status: "VALID", successors: [], legacyRef: null },
    { id: "VK-0119", area: "LANGUAGE", group: null, name: "Englisch (fiktiv)", description: null, scale: "CEFR", anchors: null, tracksLastUsed: false, status: "VALID", successors: [], legacyRef: null },
    { id: "VK-0900", area: "TOOL", group: null, name: "Altwerkzeug (fiktiv)", description: null, scale: "LEVEL_4", anchors: null, tracksLastUsed: false, status: "RETIRED", successors: [], legacyRef: null },
  ],
});

type World = Awaited<ReturnType<typeof world>>;
async function world() {
  const s = await ensureSeed();
  await applyCatalog(s.workspaceId, CATALOG());
  const mkUser = async (name: string, withOid = true) => (await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `${u()}@verve.example`, displayName: `${name} ${u()} (fiktiv)`, externalSubject: withOid ? oid() : null }).returning())[0]!;
  const mkTeam = async (name: string) => (await db.insert(schema.teams).values({ workspaceId: s.workspaceId, key: `test:${u()}`, isLine: true, name: `Team ${name} ${u()} (fiktiv)` }).returning())[0]!;
  const [tA, tB] = [await mkTeam("A"), await mkTeam("B")];
  const [la, la2, lb, m1, m2, m3, so] = [await mkUser("Lea Leitung"), await mkUser("Lio Zweitleitung"), await mkUser("Ben Leitung"), await mkUser("Mia Mitglied"), await mkUser("Max Mitglied"), await mkUser("Moe Mitglied"), await mkUser("Sam Salesops")];
  await db.insert(schema.teamMembers).values([
    { teamId: tA.id, userId: la.id, role: "LEITUNG" }, { teamId: tA.id, userId: la2.id, role: "LEITUNG" }, { teamId: tA.id, userId: m1.id, role: "MITGLIED" }, { teamId: tA.id, userId: m2.id, role: "MITGLIED" },
    { teamId: tB.id, userId: lb.id, role: "LEITUNG" }, { teamId: tB.id, userId: m3.id, role: "MITGLIED" },
  ]);
  await db.insert(schema.roleAssignments).values({ workspaceId: s.workspaceId, userId: so.id, role: "SALES_OPS" });
  // Person in einem anderen Arbeitsraum
  const [ws2] = await db.insert(schema.workspaces).values({ name: `Fremdraum ${u()} (fiktiv)` }).returning();
  const [foreign] = await db.insert(schema.users).values({ workspaceId: ws2!.id, email: `${u()}@fremd.example`, displayName: `Fremde Person ${u()} (fiktiv)` }).returning();
  const A = async (id: string) => (await loadActor(id))!;
  const entries = await db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, s.workspaceId) });
  const e = (code: string) => entries.find((x) => x.code === code)!.id;
  return { s, ws: s.workspaceId, la: await A(la.id), la2: await A(la2.id), lb: await A(lb.id), m1: await A(m1.id), m2: await A(m2.id), m3: await A(m3.id), so: await A(so.id), ceo: await actorFor("clemens"), admin: await actorFor("admin"), foreignId: foreign!.id, rows: { m1, m3, la }, e };
}

async function validProfile(w: World, levels: Record<string, string>, name = "Profil") {
  const p = await saveProfile(w.ceo, { name: `${name} ${u()} (fiktiv)`, levels });
  await setProfileStatus(w.ceo, p.id, "VALID");
  return p;
}

describe("e129 Kompetenzen – Rechte: Beziehung zur Person", () => {
  it("jede Beziehung ist genau die erwartete", async () => {
    const w = await world();
    const cases: [string, Actor, string, Relation][] = [
      ["Person auf sich selbst", w.m1, w.m1.userId, "SELF"],
      ["Teamleitung auf eigenes Mitglied", w.la, w.m1.userId, "LEAD"],
      ["zweite Teamleitung auf eigenes Mitglied", w.la2, w.m2.userId, "LEAD"],
      ["Teamleitung auf Mitglied eines anderen Teams", w.la, w.m3.userId, "NONE"],
      ["andere Teamleitung auf Mitglied", w.lb, w.m1.userId, "NONE"],
      ["Teamleitung auf andere Teamleitung", w.la, w.lb.userId, "NONE"],
      ["Teamleitung auf Mit-Leitung des eigenen Teams", w.la, w.la2.userId, "NONE"],
      ["Mitglied auf Kollegen", w.m1, w.m2.userId, "NONE"],
      ["Mitglied auf die eigene Teamleitung", w.m1, w.la.userId, "NONE"],
      ["Sales Operations auf Mitglied", w.so, w.m1.userId, "NONE"],
      ["Verwaltung auf Mitglied", w.admin, w.m1.userId, "NONE"],
      ["Geschäftsführung auf Mitglied", w.ceo, w.m1.userId, "CEO"],
      ["Geschäftsführung auf Teamleitung", w.ceo, w.la.userId, "CEO"],
      ["Geschäftsführung auf sich selbst", w.ceo, w.ceo.userId, "SELF"],
      ["Geschäftsführung auf Person eines anderen Arbeitsraums", w.ceo, w.foreignId, "NONE"],
      ["unbekannte Kennung", w.ceo, "gibt-es-nicht", "NONE"],
      ["leere Kennung", w.ceo, "", "NONE"],
    ];
    for (const [label, actor, subject, expected] of cases) expect(await relationTo(actor, subject), label).toBe(expected);
  });

  it("deaktivierte Personen sind für niemanden sichtbar, entzogene Teamleitung wirkt sofort", async () => {
    const w = await world();
    await db.update(schema.users).set({ status: "INACTIVE" }).where(eq(schema.users.id, w.m2.userId));
    expect(await relationTo(w.la, w.m2.userId)).toBe("NONE");
    expect(await relationTo(w.ceo, w.m2.userId)).toBe("NONE");
    expect(await relationTo(w.la, w.m1.userId)).toBe("LEAD");
    await db.update(schema.teamMembers).set({ role: "MITGLIED" }).where(eq(schema.teamMembers.userId, w.la.userId));
    expect(await relationTo(w.la, w.m1.userId)).toBe("NONE");
    await expect(personView(w.la, w.m1.userId)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("Erlaubnisse je Beziehung – vollständige Tabelle, alles andere ist verboten", () => {
    // Zeile = Recht, Spalten = SELF, LEAD, CEO, NONE (jeweils ohne Sonderfall Geschäftsführung auf sich selbst)
    const expected: Record<PersonCap, [boolean, boolean, boolean, boolean]> = {
      "person.view": [true, true, true, false],
      "person.assignProfile": [false, true, true, false],
      "person.confirm": [false, true, true, false],
      "person.goals": [false, true, true, false],
      "person.accessLog": [true, false, true, false],
      "person.cvUpload": [false, true, true, false], // e172
      "person.selfAssess": [true, false, false, false], // e172: nur die Person selbst
    };
    expect(Object.keys(expected).sort()).toEqual([...PERSON_CAPS].sort());
    const rels: Relation[] = ["SELF", "LEAD", "CEO", "NONE"];
    for (const cap of PERSON_CAPS) rels.forEach((r, i) => expect(relationAllows(r, cap, false), `${cap} für ${r}`).toBe(expected[cap][i]));
    // Geschäftsführung auf sich selbst: Profile und Ziele ja, Praxisbestätigung nie
    expect(relationAllows("SELF", "person.assignProfile", true)).toBe(true);
    expect(relationAllows("SELF", "person.goals", true)).toBe(true);
    expect(relationAllows("SELF", "person.confirm", true)).toBe(false);
    for (const cap of PERSON_CAPS) expect(relationAllows("NONE", cap, true), `${cap} ohne Beziehung`).toBe(false);
  });

  it("Rechte am Bereich je Rolle – vollständige Tabelle", async () => {
    const w = await world();
    // Spalten: Mitglied, Teamleitung, Geschäftsführung, Sales Operations, Verwaltung
    const expected: Record<AreaCap, [boolean, boolean, boolean, boolean, boolean]> = {
      "catalog.view": [true, true, true, true, true],
      "catalog.import": [false, false, true, false, false],
      "catalog.edit": [false, false, true, false, false], // solange der Austausch mit der Academy aus ist
      "profiles.viewAll": [false, true, true, false, false],
      "profiles.manage": [false, false, true, false, false],
      "roster.view": [false, true, true, false, false],
      "exchange.run": [false, false, true, false, true],
      "terms.manage": [false, false, true, false, false], // e172
      "academy.persons": [false, false, true, false, false], // e172
      "teams.line": [false, false, true, false, false], // e183
      "exchange.names": [false, false, true, false, false], // e183
    };
    expect(Object.keys(expected).sort()).toEqual([...AREA_CAPS].sort());
    const actors = [w.m1, w.la, w.ceo, w.so, w.admin];
    for (const cap of AREA_CAPS) for (let i = 0; i < actors.length; i++) expect(await canArea(actors[i]!, cap), `${cap} Spalte ${i}`).toBe(expected[cap][i]);
  });

  it("sichtbare Personen: Mitglied nur sich, Teamleitung ihr Team ohne Leitungen, Geschäftsführung alle im eigenen Arbeitsraum", async () => {
    const w = await world();
    expect([...(await visibleUserIds(w.m1))]).toEqual([w.m1.userId]);
    expect([...(await visibleUserIds(w.so))]).toEqual([w.so.userId]);
    expect([...(await visibleUserIds(w.la))].sort()).toEqual([w.la.userId, w.m1.userId, w.m2.userId].sort());
    const all = await visibleUserIds(w.ceo);
    expect(all.has(w.m3.userId) && all.has(w.lb.userId)).toBe(true);
    expect(all.has(w.foreignId)).toBe(false);
  });
});

describe("e129 Kompetenzen – Bereich je Person", () => {
  it("fremde Bereiche sind „nicht gefunden“; Zugriffe von Teamleitung und Geschäftsführung stehen im Protokoll der Person", async () => {
    const w = await world();
    for (const a of [w.m2, w.lb, w.so, w.admin]) await expect(personView(a, w.m1.userId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(personView(w.la, w.lb.userId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(personView(w.ceo, w.foreignId)).rejects.toBeInstanceOf(NotFoundError);
    expect(await canPerson(w.lb, "person.view", w.m1.userId)).toBe(false);

    const own = await personView(w.m1, w.m1.userId);
    expect(own.relation).toBe("SELF");
    expect(own.accessLog).toEqual([]);
    expect(own.caps["person.confirm"]).toBe(false);

    const byLead = await personView(w.la, w.m1.userId);
    expect(byLead.relation).toBe("LEAD");
    expect(byLead.accessLog).toBeNull(); // die Teamleitung sieht das Protokoll nicht
    await personView(w.la, w.m1.userId); // zweiter Zugriff am selben Tag: kein zweiter Eintrag
    await personView(w.ceo, w.m1.userId);
    const after = await personView(w.m1, w.m1.userId);
    expect(after.accessLog).toHaveLength(2);
    expect(after.accessLog!.map((l) => l.relation).sort()).toEqual(["Geschäftsführung", "Teamleitung"]);
    expect(after.accessLog!.some((l) => l.name === w.la.displayName)).toBe(true);
    // der eigene Zugriff wird nicht protokolliert
    expect((await db.query.skillAccessLog.findMany({ where: eq(schema.skillAccessLog.actorUserId, w.m1.userId) })).length).toBe(0);
  });

  it("e165: ganzes Profil bestätigen – vorgelegt wird jeder Eintrag, bestätigt nur die Auswahl; die Person selbst darf es nicht", async () => {
    const w = await world();
    const pick = await validProfile(w, { [w.e("VK-0027")]: "2", [w.e("VK-0001")]: "3", [w.e("VK-0119")]: "B2" });
    await expect(profileForConfirmation(w.m2, w.m2.userId, pick!.id)).rejects.toBeInstanceOf(ForbiddenError);
    const view = (await profileForConfirmation(w.la, w.m2.userId, pick!.id))!;
    expect(view.rows.length).toBeGreaterThanOrEqual(3);
    const [a, b, c] = view.rows;
    await expect(confirmProfile(w.la, w.m2.userId, pick!.id, [{ entryId: a!.entryId, level: "Z9" }], "", false)).rejects.toBeInstanceOf(ValidationError);
    await expect(confirmProfile(w.la, w.m2.userId, pick!.id, [], "", false)).rejects.toBeInstanceOf(ValidationError);
    const r = await confirmProfile(w.la, w.m2.userId, pick!.id, [{ entryId: a!.entryId, level: a!.required }, { entryId: b!.entryId, level: b!.required }, { entryId: "nicht-im-profil", level: "3" }], "Jahresgespräch (fiktiv)", true);
    expect(r.confirmed).toBe(2);
    const v = await personView(w.m2, w.m2.userId);
    expect(v.rows.filter((x) => x.practice).map((x) => x.entryId).sort()).toEqual(expect.arrayContaining([a!.entryId, b!.entryId]));
    expect(v.rows.find((x) => x.entryId === c!.entryId)?.practice ?? null).toBeNull();
    expect(v.profiles.some((x) => x.profileId === pick!.id && x.kind === "CURRENT")).toBe(true);
    const again = (await profileForConfirmation(w.la, w.m2.userId, pick!.id))!;
    expect(again.assignedCurrent).toBe(true);
    expect(again.rows.find((x) => x.entryId === a!.entryId)!.confirmed).toBe(a!.required);
  });

  it("Praxisbestätigung: nur Teamleitung der Person oder Geschäftsführung, nie die Person selbst", async () => {
    const w = await world();
    const note = "Anforderungsreview im Projekt Beispiel (fiktiv)";
    await expect(confirmPractice(w.m1, w.m1.userId, w.e("VK-0027"), "3", note)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(confirmPractice(w.ceo, w.ceo.userId, w.e("VK-0027"), "3", note)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(confirmPractice(w.la, w.la.userId, w.e("VK-0027"), "3", note)).rejects.toBeInstanceOf(ForbiddenError);
    for (const a of [w.lb, w.m2, w.so, w.admin]) await expect(confirmPractice(a, w.m1.userId, w.e("VK-0027"), "3", note)).rejects.toBeInstanceOf(NotFoundError);
    await expect(confirmPractice(w.la, w.m1.userId, w.e("VK-0027"), "5", note)).rejects.toBeInstanceOf(ValidationError);
    await expect(confirmPractice(w.la, w.m1.userId, w.e("VK-0027"), "B2", note)).rejects.toBeInstanceOf(ValidationError);
    await expect(confirmPractice(w.la, w.m1.userId, w.e("VK-0027"), "3", "x".repeat(301))).rejects.toBeInstanceOf(ValidationError);
    await expect(confirmPractice(w.la, w.m1.userId, w.e("VK-0900"), "3", note)).rejects.toBeInstanceOf(ValidationError);
    await expect(confirmPractice(w.la, w.m1.userId, "gibt-es-nicht", "3", note)).rejects.toBeInstanceOf(NotFoundError);

    await confirmPractice(w.la, w.m1.userId, w.e("VK-0027"), "2", ""); // e135: der Anlass ist freiwillig
    await confirmPractice(w.la, w.m1.userId, w.e("VK-0027"), "3", note); // ersetzt die erste
    await confirmPractice(w.ceo, w.m1.userId, w.e("VK-0119"), "B2", note);
    const v = await personView(w.m1, w.m1.userId);
    const row = v.rows.find((r) => r.code === "VK-0027")!;
    expect(row.practice?.level).toBe("3");
    expect(row.practice?.by).toBe(w.la.displayName);
    expect(v.rows.find((r) => r.code === "VK-0119")!.practice?.level).toBe("B2");
    const all = await db.query.personSkillConfirmations.findMany({ where: and(eq(schema.personSkillConfirmations.userId, w.m1.userId), eq(schema.personSkillConfirmations.entryId, w.e("VK-0027"))) });
    expect(all).toHaveLength(2); // Historie bleibt
    expect(all.filter((c) => !c.revokedAt)).toHaveLength(1);

    // zurücknehmen: fremde Teamleitung und die Person selbst nicht
    await expect(revokeConfirmation(w.lb, row.practice!.id)).rejects.toThrow(/Bestätigung nicht gefunden/);
    await expect(revokeConfirmation(w.m1, row.practice!.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(revokeConfirmation(w.la, "gibt-es-nicht")).rejects.toThrow(/Bestätigung nicht gefunden/);
    await revokeConfirmation(w.la, row.practice!.id);
    expect((await personView(w.m1, w.m1.userId)).rows.find((r) => r.code === "VK-0027")?.practice ?? null).toBeNull();
    // das Audit nennt keine Stufe
    const audits = await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, w.m1.userId), eq(schema.auditEvents.action, "skills.practice_confirmed")) });
    expect(audits.length).toBe(3);
    expect(JSON.stringify(audits.map((a) => a.changes))).not.toMatch(/level|stufe/i);
  });

  it("Profile zuordnen, Zielstufe und „offen“; Entwicklungsziele", async () => {
    const w = await world();
    const draft = await saveProfile(w.ceo, { name: `Entwurf ${u()} (fiktiv)`, levels: { [w.e("VK-0001")]: "2" } });
    const p1 = await validProfile(w, { [w.e("VK-0027")]: "2", [w.e("VK-0001")]: "2" });
    const p2 = await validProfile(w, { [w.e("VK-0027")]: "3", [w.e("VK-0119")]: "C1" });
    await expect(assignProfile(w.la, w.m1.userId, draft.id, "CURRENT")).rejects.toBeInstanceOf(ValidationError);
    await expect(assignProfile(w.m1, w.m1.userId, p1.id, "CURRENT")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(assignProfile(w.la, w.la.userId, p1.id, "CURRENT")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(assignProfile(w.lb, w.m1.userId, p1.id, "CURRENT")).rejects.toBeInstanceOf(NotFoundError);
    await expect(assignProfile(w.la, w.m1.userId, p1.id, "IRGENDWAS")).rejects.toBeInstanceOf(ValidationError);
    await assignProfile(w.la, w.m1.userId, p1.id, "CURRENT");
    await assignProfile(w.la, w.m1.userId, p2.id, "TARGET");
    await expect(assignProfile(w.la, w.m1.userId, p2.id, "TARGET")).rejects.toBeInstanceOf(ValidationError);
    await assignProfile(w.ceo, w.ceo.userId, p1.id, "CURRENT"); // Geschäftsführung für sich selbst

    await confirmPractice(w.la, w.m1.userId, w.e("VK-0001"), "2", "Kundentermin moderiert, Beispielprojekt (fiktiv)");
    const v = await personView(w.m1, w.m1.userId);
    expect(v.profiles.map((p) => `${p.code}:${p.kind}`).sort()).toEqual([`${p1.code}:CURRENT`, `${p2.code}:TARGET`].sort());
    const r27 = v.rows.find((r) => r.code === "VK-0027")!;
    expect(r27.target?.level).toBe("3");
    expect(r27.target?.from.map((f) => `${f.code}:${f.kind}`)).toEqual([`${p2.code}:TARGET`]);
    expect(r27.open).toBe(true);
    expect(v.rows.find((r) => r.code === "VK-0001")!.open).toBe(false);
    expect(v.assignable).toEqual([]); // die Person selbst bekommt keine Auswahl

    await expect(saveGoals(w.m1, w.m1.userId, "selbst")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveGoals(w.lb, w.m1.userId, "fremd")).rejects.toBeInstanceOf(NotFoundError);
    await saveGoals(w.la, w.m1.userId, "Bis Sommer Stufe 3 in Anforderungsvalidierung (fiktiv)");
    expect((await personView(w.m1, w.m1.userId)).goals.text).toMatch(/Stufe 3/);

    const asg = v.profiles.find((p) => p.kind === "TARGET")!;
    await expect(unassignProfile(w.lb, asg.assignmentId)).rejects.toThrow(/Zuordnung nicht gefunden/);
    await expect(unassignProfile(w.m1, asg.assignmentId)).rejects.toBeInstanceOf(ForbiddenError);
    await unassignProfile(w.la, asg.assignmentId);
    expect((await personView(w.m1, w.m1.userId)).rows.find((r) => r.code === "VK-0027")!.target?.level).toBe("2");
  });

  it("die Datenbank selbst verhindert Selbstbestätigung, doppelte gültige Bestätigungen und unbekannte Stufen", async () => {
    const w = await world();
    const base = { workspaceId: w.ws, userId: w.m1.userId, entryId: w.e("VK-0027"), note: "Direkt in die Tabelle (fiktiv)" };
    await expect(db.insert(schema.personSkillConfirmations).values({ ...base, level: "2", confirmedBy: w.m1.userId })).rejects.toThrow();
    await expect(db.insert(schema.personSkillConfirmations).values({ ...base, level: "7", confirmedBy: w.la.userId })).rejects.toThrow();
    await db.insert(schema.personSkillConfirmations).values({ ...base, level: "2", confirmedBy: w.la.userId });
    await expect(db.insert(schema.personSkillConfirmations).values({ ...base, level: "3", confirmedBy: w.la.userId })).rejects.toThrow();
    await expect(db.insert(schema.personSkillProfiles).values({ workspaceId: w.ws, userId: w.m1.userId, profileId: "x", kind: "ANDERS" })).rejects.toThrow();
    await expect(db.insert(schema.skillAccessLog).values({ workspaceId: w.ws, actorUserId: w.m1.userId, subjectUserId: w.m1.userId, day: "2027-01-01", relation: "LEAD" })).rejects.toThrow();
  });

  it("Personenliste: nur für Teamleitung und Geschäftsführung, ohne Stufen", async () => {
    const w = await world();
    await expect(roster(w.m1)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(roster(w.so)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(roster(w.admin)).rejects.toBeInstanceOf(ForbiddenError);
    const mine = await roster(w.la);
    expect(mine.map((r) => r.userId).sort()).toEqual([w.la.userId, w.m1.userId, w.m2.userId].sort());
    expect(mine.map((r) => r.name)).toEqual([...mine.map((r) => r.name)].sort((a, b) => a.localeCompare(b, "de")));
    expect(JSON.stringify(mine)).not.toMatch(/level|stufe|rank|score/i);
    const all = await roster(w.ceo);
    expect(all.some((r) => r.userId === w.m3.userId)).toBe(true);
    expect(all.some((r) => r.userId === w.foreignId)).toBe(false);
  });
});

describe("e129 Kompetenzen – Skillprofile", () => {
  it("nur die Geschäftsführung pflegt; Nummern steigen und werden nie wieder vergeben; Version steigt bei Änderung", async () => {
    const w = await world();
    for (const a of [w.m1, w.la, w.so, w.admin]) {
      await expect(saveProfile(a, { name: "Versuch (fiktiv)", levels: {} })).rejects.toBeInstanceOf(ForbiddenError);
    }
    const a = await saveProfile(w.ceo, { name: `PMO ${u()} (fiktiv)`, levels: { [w.e("VK-0001")]: "2" }, pasted: "VK-0027\t3\nVK-0119: b2\nkeine Zeile" });
    expect(a.code).toMatch(/^VP-\d{4}$/);
    expect((await getProfile(w.ceo, a.id)).requirements.map((r) => `${r.code}=${r.level}`)).toEqual(["VK-0001=2", "VK-0027=3", "VK-0119=B2"]);
    await expect(saveProfile(w.ceo, { name: "Falsch (fiktiv)", levels: { [w.e("VK-0119")]: "3" } })).rejects.toBeInstanceOf(ValidationError);
    await expect(saveProfile(w.ceo, { name: "Falsch (fiktiv)", levels: {}, pasted: "VK-9999 2" })).rejects.toBeInstanceOf(ValidationError);
    await expect(saveProfile(w.ceo, { name: "Falsch (fiktiv)", levels: { [w.e("VK-0900")]: "2" } })).rejects.toBeInstanceOf(ValidationError);
    await expect(setProfileStatus(w.la, a.id, "VALID")).rejects.toBeInstanceOf(ForbiddenError);
    const empty = await saveProfile(w.ceo, { name: `Leer ${u()} (fiktiv)`, levels: {} });
    await expect(setProfileStatus(w.ceo, empty.id, "VALID")).rejects.toBeInstanceOf(ValidationError);
    expect(Number(empty.code.slice(3))).toBe(Number(a.code.slice(3)) + 1);

    await saveProfile(w.ceo, { id: a.id, name: `PMO ${u()} (fiktiv)`, levels: { [w.e("VK-0001")]: "3" } }); // Entwurf: Version bleibt
    expect((await getProfile(w.ceo, a.id)).version).toBe(1);
    await setProfileStatus(w.ceo, a.id, "VALID");
    await saveProfile(w.ceo, { id: a.id, name: "PMO neu (fiktiv)", levels: { [w.e("VK-0001")]: "3" } }); // gleiche Anforderungen
    expect((await getProfile(w.ceo, a.id)).version).toBe(1);
    await saveProfile(w.ceo, { id: a.id, name: "PMO neu (fiktiv)", levels: { [w.e("VK-0001")]: "4" } });
    expect((await getProfile(w.ceo, a.id)).version).toBe(2);
    await expect(setProfileStatus(w.ceo, a.id, "DRAFT")).rejects.toBeInstanceOf(ValidationError);
    await setProfileStatus(w.ceo, empty.id, "RETIRED");
    await expect(saveProfile(w.ceo, { id: empty.id, name: "wieder (fiktiv)", levels: {} })).rejects.toBeInstanceOf(ValidationError);
    await expect(setProfileStatus(w.ceo, empty.id, "VALID")).rejects.toBeInstanceOf(ValidationError);
    const next = await saveProfile(w.ceo, { name: `Danach ${u()} (fiktiv)`, levels: {} });
    expect(Number(next.code.slice(3))).toBeGreaterThan(Number(empty.code.slice(3)));
  });

  it("Mitarbeitende sehen nur zugeordnete Profile, Teamleitungen die Bibliothek", async () => {
    const w = await world();
    const mine = await validProfile(w, { [w.e("VK-0001")]: "2" }, "Meins");
    const other = await validProfile(w, { [w.e("VK-0027")]: "2" }, "Anderes");
    await assignProfile(w.la, w.m1.userId, mine.id, "CURRENT");
    const lib = await listProfiles(w.m1);
    expect(lib.all).toBe(false);
    expect(lib.canManage).toBe(false);
    expect(lib.rows.map((r) => r.id)).toEqual([mine.id]);
    expect(lib.rows[0]!.persons).toBe(0); // wie viele Personen ein Profil tragen, sieht die Person nicht
    expect((await getProfile(w.m1, mine.id)).code).toBe(mine.code);
    await expect(getProfile(w.m1, other.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await listProfiles(w.m2)).rows).toEqual([]);
    const leadLib = await listProfiles(w.la);
    expect(leadLib.all).toBe(true);
    expect(leadLib.canManage).toBe(false);
    expect(leadLib.rows.some((r) => r.id === other.id)).toBe(true);
    expect((await listProfiles(w.so)).rows).toEqual([]);
    expect(parseRequirementLines("VK-0001 2\n vk-0027;4\nVK-0119=C1\nVK-12 3\nText")).toEqual([{ code: "VK-0001", level: "2" }, { code: "VK-0027", level: "4" }, { code: "VK-0119", level: "C1" }]);
  });
});

describe("e130 Kompetenzen – Vorschläge für die Standardrollen", () => {
  it("23 Rollen, je Junior und Senior, als Entwürfe; wiederholbar; nur Geschäftsführung", async () => {
    const w = await world();
    expect(STANDARD_PROFILES).toHaveLength(23);
    expect(new Set(STANDARD_PROFILES.map((p) => p.role)).size).toBe(23);
    for (const p of STANDARD_PROFILES) {
      expect(p.levels["VK-0118"], p.role).toBe("C1");
      expect(["B2", "C1"], p.role).toContain(p.levels["VK-0119"]);
      for (let i = 1; i <= 10; i++) expect(Number(p.levels[`VK-${String(i).padStart(4, "0")}`]), `${p.role} Core ${i}`).toBeGreaterThanOrEqual(2);
      for (const [code, level] of Object.entries(p.levels)) expect(/^VK-\d{4}$/.test(code) && /^([1-4]|[ABC][12])$/.test(level), `${p.role} ${code}`).toBe(true);
    }
    expect(juniorLevels({ "VK-0001": "4", "VK-0002": "2", "VK-0033": "3", "VK-0106": "1", "VK-0052": "3", "VK-0119": "B2" })).toEqual({ "VK-0001": "3", "VK-0002": "2", "VK-0033": "2", "VK-0052": "3", "VK-0119": "B2" });
    for (const a of [w.m1, w.la, w.so, w.admin]) await expect(seedStandardProfiles(a)).rejects.toBeInstanceOf(ForbiddenError);
    const first = await seedStandardProfiles(w.ceo);
    expect(first.angelegt + first.vorhanden).toBe(46);
    expect(first.fehlendeEintraege.length).toBeGreaterThan(0); // der Testkatalog ist klein
    const again = await seedStandardProfiles(w.ceo);
    expect(again).toMatchObject({ angelegt: 0, vorhanden: 46 });
    const lib = await listProfiles(w.ceo);
    const pl = lib.rows.filter((r) => r.name.startsWith("Projektleitung – "));
    expect(pl.map((r) => r.name).sort()).toEqual(["Projektleitung – Junior", "Projektleitung – Senior"]);
    expect(pl.every((r) => r.status === "DRAFT" || r.status === "VALID")).toBe(true); // die Testdatenbank bleibt zwischen Läufen bestehen
    // als Entwurf bearbeitbar
    const senior = await getProfile(w.ceo, pl.find((r) => r.name.endsWith("Senior"))!.id);
    expect(["3", "4"]).toContain(senior.requirements.find((r) => r.code === "VK-0001")?.level); // die Testdatenbank bleibt zwischen Läufen bestehen
    await saveProfile(w.ceo, { id: senior.id, name: senior.name, levels: { [w.e("VK-0001")]: "4" } });
    expect((await getProfile(w.ceo, senior.id)).requirements.map((r) => `${r.code}=${r.level}`)).toEqual(["VK-0001=4"]);
  });
});

describe("e131 Kompetenzen – Startbestand und Pflege des Katalogs durch die Geschäftsführung", () => {
  it("der Startbestand ist gültig: 119 Einträge, lückenlose Nummern, alle Nummern der Rollenvorschläge kommen vor", () => {
    const c = catalogSchema.parse(STANDARD_CATALOG);
    expect(c.entries).toHaveLength(119);
    expect(c.entries.map((e) => e.id)).toEqual(Array.from({ length: 119 }, (_, i) => `VK-${String(i + 1).padStart(4, "0")}`));
    const byId = new Map(c.entries.map((e) => [e.id, e]));
    expect(c.entries.filter((e) => e.scale === "CEFR").map((e) => e.id)).toEqual(["VK-0118", "VK-0119"]);
    for (const p of STANDARD_PROFILES) for (const [code, level] of Object.entries(p.levels)) {
      const e = byId.get(code);
      expect(e, `${p.role}: ${code} fehlt im Katalog`).toBeTruthy();
      expect(validLevel(e!.scale, level), `${p.role}: ${code} Stufe ${level}`).toBe(true);
    }
  });

  it("bearbeiten und anlegen nur Geschäftsführung, nur solange der Austausch aus ist; Nummer, Bereich und Skala bleiben", async () => {
    const w = await world();
    expect(catalogEditable(w.ceo, "off")).toBe(true);
    expect(catalogEditable(w.ceo, "http")).toBe(false);
    expect(catalogEditable(w.ceo, "fixture")).toBe(false);
    expect(catalogEditable(w.la, "off")).toBe(false);
    await expect(loadStandardCatalog(w.la)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(loadStandardCatalog(w.ceo)).rejects.toBeInstanceOf(ValidationError); // der Katalog ist nicht leer
    for (const a of [w.m1, w.la, w.so, w.admin]) {
      await expect(saveEntry(a, w.e("VK-0027"), { name: "Versuch (fiktiv)" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(createEntry(a, { area: "METHOD", name: "Versuch (fiktiv)" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(exportCatalog(a)).rejects.toBeInstanceOf(ForbiddenError);
    }
    const name = `Prüfmethode ${u()} (fiktiv)`;
    const made = await createEntry(w.ceo, { area: "METHOD", name, group: " Tests ", description: "Ein Satz (fiktiv)" });
    expect(made.code).toMatch(/^VK-\d{4}$/);
    await expect(createEntry(w.ceo, { area: "METHOD", name })).rejects.toBeInstanceOf(ValidationError);
    await expect(createEntry(w.ceo, { area: "ANDERS", name: "x y" })).rejects.toBeInstanceOf(ValidationError);
    const lang = await createEntry(w.ceo, { area: "LANGUAGE", name: `Sprache ${u()} (fiktiv)` });
    expect((await getEntry(w.m1, lang.id)).scale).toBe("CEFR");
    await saveEntry(w.ceo, made.id, { name: `${name} neu`, group: "Tests", description: "Geändert (fiktiv)", anchors: { "1": "kennt die Begriffe", "2": "", "3": "löst schwierige Fälle", "4": null } });
    const e = await getEntry(w.m1, made.id);
    expect(e).toMatchObject({ code: made.code, area: "METHOD", scale: "LEVEL_4", name: `${name} neu`, canEdit: false });
    expect(e.anchors).toEqual({ "1": "kennt die Begriffe", "2": null, "3": "löst schwierige Fälle", "4": null });
    expect((await listCatalog(w.ceo)).version).toMatch(/\(bearbeitet\)$/);
    await saveEntry(w.ceo, made.id, { name: `${name} neu`, status: "RETIRED" });
    await expect(saveEntry(w.ceo, made.id, { name: `${name} neu`, status: "VALID" })).rejects.toBeInstanceOf(ValidationError);
    const next = await createEntry(w.ceo, { area: "METHOD", name: `Danach ${u()} (fiktiv)` });
    expect(Number(next.code.slice(3))).toBeGreaterThan(Number(lang.code.slice(3))); // stillgelegte Nummern werden nicht wieder vergeben
    await expect(getEntry(w.ceo, "gibt-es-nicht")).rejects.toBeInstanceOf(NotFoundError);
    const out = await exportCatalog(w.ceo);
    expect(catalogSchema.safeParse(out).success).toBe(true);
    expect(out.entries.find((x) => x.id === made.code)?.status).toBe("RETIRED");
    await applyCatalog(w.ws, CATALOG());
  });

  it("Vorschläge für Stufenanker: für jeden Eintrag mit vier Stufen, nur in leere Einträge, nur Geschäftsführung", async () => {
    const four = STANDARD_CATALOG.entries.filter((e) => e.scale === "LEVEL_4");
    for (const e of four) {
      const a = suggestedAnchors({ code: e.id, area: e.area, name: e.name, scale: e.scale });
      expect(a && Object.keys(a).sort().join(""), e.id).toBe("1234");
      for (const t of Object.values(a!)) expect(t.length >= 25 && t.length <= 200 && t.endsWith("."), `${e.id}: ${t}`).toBe(true);
    }
    expect(SPECIFIC_ANCHOR_CODES).toHaveLength(55); // Core und Craft je Eintrag formuliert
    expect(suggestedAnchors({ code: "VK-0119", area: "LANGUAGE", name: "Englisch", scale: "CEFR" })).toBeNull();
    const w = await world();
    for (const a of [w.m1, w.la, w.so, w.admin]) await expect(fillSuggestedAnchors(a)).rejects.toBeInstanceOf(ForbiddenError);
    await saveEntry(w.ceo, w.e("VK-0001"), { name: "Beratungskommunikation (fiktiv)", anchors: { "1": "Eigener Text (fiktiv).", "2": "", "3": "", "4": "" } });
    const r = await fillSuggestedAnchors(w.ceo);
    expect(r.gefuellt).toBeGreaterThanOrEqual(1);
    expect((await getEntry(w.m1, w.e("VK-0001"))).anchors?.["1"]).toBe("Eigener Text (fiktiv)."); // gepflegte bleiben
    expect((await getEntry(w.m1, w.e("VK-0081"))).anchors?.["2"]).toMatch(/React/);
    expect((await fillSuggestedAnchors(w.ceo)).gefuellt).toBe(0);
    await applyCatalog(w.ws, CATALOG());
  });

  it("alle Entwürfe freigeben: nur Geschäftsführung, leere bleiben Entwurf", async () => {
    const w = await world();
    await expect(releaseAllDrafts(w.la)).rejects.toBeInstanceOf(ForbiddenError);
    const full = await saveProfile(w.ceo, { name: `Voll ${u()} (fiktiv)`, levels: { [w.e("VK-0001")]: "2" } });
    const empty = await saveProfile(w.ceo, { name: `Leer ${u()} (fiktiv)`, levels: {} });
    const r = await releaseAllDrafts(w.ceo);
    expect(r.freigegeben).toBeGreaterThanOrEqual(1);
    expect((await getProfile(w.ceo, full.id)).status).toBe("VALID");
    expect((await getProfile(w.ceo, empty.id)).status).toBe("DRAFT");
    await setProfileStatus(w.ceo, empty.id, "RETIRED");
  });
});

describe("e129 Kompetenzen – Katalog", () => {
  it("übernehmen: anlegen, ändern, nie löschen; Skala bleibt; nur die Geschäftsführung", async () => {
    const w = await world();
    await expect(importCatalogJson(w.la, JSON.stringify(CATALOG()))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(importCatalogJson(w.admin, JSON.stringify(CATALOG()))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(importCatalogJson(w.ceo, "kein json")).rejects.toBeInstanceOf(ValidationError);
    await expect(importCatalogJson(w.ceo, JSON.stringify({ catalogVersion: "X", entries: [{ id: "K-1", area: "CORE", name: "x" }] }))).rejects.toBeInstanceOf(ValidationError);
    const same = await importCatalogJson(w.ceo, JSON.stringify(CATALOG()));
    expect(same.neu).toBe(0);
    const c = CATALOG("T.2");
    c.entries[0]!.name = "Beratungskommunikation neu (fiktiv)";
    const cut = c.entries.splice(2, 1)[0]!; // VK-0081 fehlt im neuen Stand
    const code = `VK-${String(1000 + Math.floor(Math.random() * 8000))}`;
    c.entries.push({ ...cut, id: code, name: "Neuer Eintrag (fiktiv)" });
    const r = await applyCatalog(w.ws, c);
    expect(r.geaendert).toBe(1);
    expect(r.neu).toBeLessThanOrEqual(1);
    expect(r.fehlen).toContain("VK-0081");
    const list = await listCatalog(w.m1);
    expect(list.canImport).toBe(false);
    expect(list.entries.some((e) => e.code === "VK-0081")).toBe(true); // bleibt stehen
    const dup = CATALOG();
    dup.entries.push({ ...dup.entries[0]! });
    await expect(applyCatalog(w.ws, dup)).rejects.toBeInstanceOf(ValidationError);
    const scale = CATALOG();
    scale.entries[0]!.scale = "CEFR";
    await expect(applyCatalog(w.ws, scale)).rejects.toBeInstanceOf(ValidationError);
    await applyCatalog(w.ws, CATALOG()); // Ausgangsstand für die anderen Tests
  });

  it("Stufen: Skalen sind getrennt", () => {
    expect(validLevel("LEVEL_4", "4") && !validLevel("LEVEL_4", "5") && !validLevel("LEVEL_4", "B1") && validLevel("CEFR", "C2") && !validLevel("CEFR", "2")).toBe(true);
    expect([normalizeLevel("LEVEL_4", 3), normalizeLevel("LEVEL_4", "3"), normalizeLevel("CEFR", "b2"), normalizeLevel("LEVEL_4", 0), normalizeLevel("CEFR", 2), normalizeLevel("LEVEL_4", null)]).toEqual(["3", "3", "B2", null, null, null]);
    expect(rank("3")).toBeGreaterThan(rank("2"));
    expect(rank("C1")).toBeGreaterThan(rank("B2"));
    expect(rank(null)).toBe(0);
  });
});

describe("e129 Kompetenzen – Austausch mit der Academy", () => {
  it("Sendungen enthalten keine Namen; stillgelegte Einträge und Entwürfe gehen nicht hinaus; Fehler bleiben vorgemerkt", async () => {
    const w = await world();
    const p = await validProfile(w, { [w.e("VK-0027")]: "3", [w.e("VK-0119")]: "C1" });
    await assignProfile(w.la, w.m1.userId, p.id, "TARGET");
    await confirmPractice(w.la, w.m1.userId, w.e("VK-0027"), "2", "Review der Anforderungen im Beispielprojekt (fiktiv)");
    const targets = await buildTargets(w.ws, w.m1.userId);
    expect(targets.targets).toEqual([
      { entry: "VK-0027", level: 3, profile: p.code, profileVersion: 1, kind: "TARGET" },
      { entry: "VK-0119", level: "C1", profile: p.code, profileVersion: 1, kind: "TARGET" },
    ]);
    const confs = await buildConfirmations(w.ws, w.m1.userId);
    expect(confs.confirmations).toHaveLength(1);
    expect(Object.keys(confs.confirmations[0]!).sort()).toEqual(["at", "entry", "id", "level", "note"]);
    const wire = JSON.stringify([targets, confs]);
    for (const secret of [w.m1.displayName, w.m1.email, w.la.displayName, w.la.email, w.la.userId, w.m1.userId, "Team "]) expect(wire).not.toContain(secret);

    const oidM1 = w.rows.m1.externalSubject!;
    academyFixture.failPut = true;
    const failed = await pushPending(w.ws, { userId: w.m1.userId, client: fixtureClient() });
    expect(failed).toMatchObject({ gesendet: 0, fehler: 2 });
    expect(academyFixture.targets.has(oidM1)).toBe(false);
    academyFixture.failPut = false;
    const ok = await pushPending(w.ws, { userId: w.m1.userId, client: fixtureClient() });
    expect(ok).toMatchObject({ gesendet: 2, fehler: 0 });
    expect(academyFixture.targets.get(oidM1)).toEqual(targets);
    expect(academyFixture.confirmations.get(oidM1)).toEqual(confs);
    expect((await pushPending(w.ws, { userId: w.m1.userId, client: fixtureClient() })).gesendet).toBe(0); // nichts mehr offen

    // Profil stilllegen: Ziel-Skills der Person gehen als leere Liste hinaus
    await setProfileStatus(w.ceo, p.id, "RETIRED");
    await pushPending(w.ws, { userId: w.m1.userId, client: fixtureClient() });
    expect(academyFixture.targets.get(oidM1)).toEqual({ targets: [] });

    // Person ohne Entra-Kennung: wird nicht gesendet, bleibt vorgemerkt
    const s = await ensureSeed();
    const [noId] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `${u()}@verve.example`, displayName: `Ohne Kennung ${u()} (fiktiv)` }).returning();
    await db.insert(schema.teamMembers).values({ teamId: (await db.query.teamMembers.findFirst({ where: eq(schema.teamMembers.userId, w.m1.userId) }))!.teamId, userId: noId!.id, role: "MITGLIED" });
    await saveGoals(w.la, noId!.id, "Ziel (fiktiv)");
    const p2 = await validProfile(w, { [w.e("VK-0001")]: "1" });
    await assignProfile(w.la, noId!.id, p2.id, "CURRENT");
    expect(await pushPending(w.ws, { userId: noId!.id, client: fixtureClient() })).toMatchObject({ gesendet: 0, ohneKennung: 1 });
  });

  it("Abholen: nur bekannte Personen und Einträge, Stufen passend zur Skala; Abruf 3 ersetzt den Stand", async () => {
    const w = await world();
    const oidM1 = w.rows.m1.externalSubject!;
    academyFixture.catalog = CATALOG("T.9");
    academyFixture.persons.clear();
    academyFixture.persons.set(oidM1, { oid: oidM1, items: [
      { entry: "VK-0027", kind: "SELF", level: 2, at: "2027-01-14T09:12:00Z" },
      { entry: "VK-0027", kind: "COURSE", level: 1, course: "VC-0041", at: "2027-02-03T16:40:00Z" },
      { entry: "VK-0081", kind: "SELF", level: 3, lastUsed: 2026, at: "2027-01-14T09:15:00Z" },
      { entry: "VK-0119", kind: "SELF", level: "B2", at: "2027-01-14T09:16:00Z" },
      { entry: "VK-0119", kind: "SELF", level: 2, at: "2027-01-15T09:16:00Z" }, // Stufe passt nicht zur Skala
      { entry: "VK-7777", kind: "SELF", level: 2, at: "2027-01-14T09:16:00Z" }, // unbekannter Eintrag
      { entry: "VK-0001", kind: "COURSE", level: 1, at: "2027-01-14T09:16:00Z" }, // Kursbeleg ohne Kursnummer
    ] });
    const stranger = oid();
    academyFixture.persons.set(stranger, { oid: stranger, items: [{ entry: "VK-0027", kind: "SELF", level: 4, at: "2027-01-14T09:12:00Z" }] });
    const client = fixtureClient();
    expect((await pullCatalog(w.ws, client)).version).toBe("T.9");
    const r = await pullAssessments(w.ws, client);
    expect(r.unbekanntePersonen).toBeGreaterThanOrEqual(1);
    expect(r.uebersprungen).toBe(3);
    const v = await personView(w.m1, w.m1.userId);
    const r27 = v.rows.find((x) => x.code === "VK-0027")!;
    expect(r27.self?.level).toBe("2");
    expect(r27.course).toMatchObject({ level: "1", courses: ["VC-0041"] });
    expect(v.rows.find((x) => x.code === "VK-0081")!.self).toMatchObject({ level: "3", lastUsed: 2026 });
    expect(v.rows.find((x) => x.code === "VK-0119")!.self?.level).toBe("B2");
    // die Teamleitung kann die Selbsteinschätzung nicht ändern – es gibt dafür keine Funktion im Bereich
    const persons = await import("@/modules/skills/persons");
    expect(Object.keys(persons).filter((k) => /self|assess/i.test(k))).toEqual([]);

    academyFixture.persons.set(oidM1, { oid: oidM1, items: [{ entry: "VK-0027", kind: "SELF", level: 3, at: "2027-03-01T08:00:00Z" }] });
    expect(await pullPerson(w.ws, w.m1.userId, client)).toBe(1);
    const v2 = await personView(w.m1, w.m1.userId);
    expect(v2.rows.find((x) => x.code === "VK-0027")!.self?.level).toBe("3");
    expect(v2.rows.find((x) => x.code === "VK-0027")!.course).toBeNull();
    expect(v2.rows.some((x) => x.code === "VK-0081")).toBe(false);

    // eine Antwort, die zu einer anderen Person gehört, wird verworfen
    const lying: AcademyClient = { ...client, personAssessments: async () => ({ oid: stranger, items: [{ entry: "VK-0027", kind: "SELF", level: 4, at: "2027-03-01T08:00:00Z" }] }) };
    await expect(pullPerson(w.ws, w.m1.userId, lying)).rejects.toBeInstanceOf(AcademyError);
    expect((await personView(w.m1, w.m1.userId)).rows.find((x) => x.code === "VK-0027")!.self?.level).toBe("3");
    await applyCatalog(w.ws, CATALOG());
  });

  it("e142: level null nimmt eine Selbsteinschätzung zurück – nur SELF, nur wenn die Rücknahme jünger ist", async () => {
    const w = await world();
    const oidM1 = w.rows.m1.externalSubject!;
    academyFixture.catalog = CATALOG("T.10");
    academyFixture.persons.clear();
    const client = fixtureClient();
    await pullCatalog(w.ws, client);
    academyFixture.persons.set(oidM1, { oid: oidM1, items: [
      { entry: "VK-0027", kind: "SELF", level: 2, at: "2027-04-01T09:00:00Z" },
      { entry: "VK-0081", kind: "SELF", level: 3, at: "2027-04-01T09:00:00Z" },
      { entry: "VK-0027", kind: "COURSE", level: 1, course: "VC-0041", at: "2027-04-01T09:00:00Z" },
    ] });
    await pullPerson(w.ws, w.m1.userId, client);
    // Abruf 2 meldet: VK-0027 zurückgenommen, VK-0081 mit älterem Zeitstempel zurückgenommen (gilt nicht), Kursbeleg mit null (unzulässig)
    academyFixture.persons.set(oidM1, { oid: oidM1, items: [
      { entry: "VK-0027", kind: "SELF", level: null, at: "2027-04-02T09:00:00Z" },
      { entry: "VK-0081", kind: "SELF", level: null, at: "2027-03-01T09:00:00Z" },
      { entry: "VK-0027", kind: "COURSE", level: null, course: "VC-0041", at: "2027-04-02T09:00:00Z" },
    ] });
    const r = await pullAssessments(w.ws, client);
    expect(r.zurueckgenommen).toBe(1);
    expect(r.uebersprungen).toBeGreaterThanOrEqual(1);
    const v = await personView(w.m1, w.m1.userId);
    const r27 = v.rows.find((x) => x.code === "VK-0027")!;
    expect(r27.self).toBeNull();
    expect(r27.course).toMatchObject({ level: "1" });
    expect(v.rows.find((x) => x.code === "VK-0081")!.self?.level).toBe("3");
    // in derselben Antwort: erst zurückgenommen, dann neu eingeschätzt – die jüngere Angabe gilt
    academyFixture.persons.set(oidM1, { oid: oidM1, items: [
      { entry: "VK-0027", kind: "SELF", level: null, at: "2027-04-03T09:00:00Z" },
      { entry: "VK-0027", kind: "SELF", level: 4, at: "2027-04-04T09:00:00Z" },
    ] });
    await pullAssessments(w.ws, client);
    expect((await personView(w.m1, w.m1.userId)).rows.find((x) => x.code === "VK-0027")!.self?.level).toBe("4");
    // Abruf 3 mit Rücknahme: der Eintrag fehlt danach
    academyFixture.persons.set(oidM1, { oid: oidM1, items: [{ entry: "VK-0027", kind: "SELF", level: null, at: "2027-04-05T09:00:00Z" }] });
    expect(await pullPerson(w.ws, w.m1.userId, client)).toBe(0);
    await applyCatalog(w.ws, CATALOG());
  });

  it("Stand des Austauschs: Geschäftsführung und Verwaltung, nur Zahlen", async () => {
    const w = await world();
    for (const a of [w.m1, w.la, w.so]) await expect(exchangeStatus(a)).rejects.toBeInstanceOf(ForbiddenError);
    const st = await exchangeStatus(w.admin);
    expect(st.mode).toBe("off");
    expect(JSON.stringify(st)).not.toMatch(/@|fiktiv/);
    expect((await exchangeStatus(w.ceo)).persons).toBeGreaterThan(0);
  });
});

describe("e129 Kompetenzen – Architekturregeln", () => {
  const root = path.resolve(__dirname, "..");
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = path.join(dir, f); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : []; });
  const imports = (file: string) => [...readFileSync(file, "utf8").matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)].map((m) => m[1]!);

  it("Seiten greifen nie direkt auf die Datenbank zu – nur über die Dienste", () => {
    for (const f of walk(path.join(root, "src/app/kompetenzen"))) {
      for (const i of imports(f)) expect(/^@\/db\/|drizzle-orm/.test(i), `${path.relative(root, f)} importiert ${i}`).toBe(false);
    }
  });

  it("der Bereich hängt nur an Identität, Audit, Fehlern, Konfiguration und Datenbank – an keinem anderen Fachmodul", () => {
    const allowed = [/^\.\//, /^@\/db\/client$/, /^@\/lib\/(errors|config)$/, /^@\/modules\/audit\/audit$/, /^@\/modules\/identity\/(actor|line)$/, /^drizzle-orm$/, /^zod$/, /^node:crypto$/];
    for (const f of walk(path.join(root, "src/modules/skills"))) {
      for (const i of imports(f)) expect(allowed.some((a) => a.test(i)), `${path.relative(root, f)} importiert ${i}`).toBe(true);
    }
  });

  it("außerhalb des Bereichs wird er nur von Aktionen und Tageslauf angesprochen", () => {
    const users = walk(path.join(root, "src")).filter((f) => !f.includes(`${path.sep}modules${path.sep}skills${path.sep}`) && !f.includes(`${path.sep}app${path.sep}kompetenzen${path.sep}`) && imports(f).some((i) => i.startsWith("@/modules/skills/")));
    // e174: cvread verbindet den Bereich mit dem KI-Baustein – der Bereich selbst kennt den KI-Baustein nicht
    expect(users.map((f) => path.relative(root, f)).sort()).toEqual(["src/app/actions.ts", "src/modules/cvread/service.ts", "src/modules/notifications/worker.ts"]);
  });

  it("jede Funktion, die für einen Akteur arbeitet, prüft das Recht über die zentrale Stelle", () => {
    let checked = 0;
    for (const name of ["persons.ts", "profiles.ts", "catalog.ts", "academy.ts", "cvimport.ts", "self.ts", "terms.ts", "privacy.ts"]) {
      const src = readFileSync(path.join(root, "src/modules/skills", name), "utf8");
      const parts = src.split(/\nexport (?:async )?function /).slice(1);
      for (const part of parts) {
        const fn = part.slice(0, part.indexOf("("));
        const head = part.slice(0, part.indexOf(")"));
        if (!/\bactor: Actor\b/.test(head)) continue;
        const body = part.split(/\n(?:export |async function |function |const \w+ = |type |\/\*\*)/)[0]!;
        expect(/require(Person|Area|On)\(|visibleProfileIds\(|visibleUserIds\(/.test(body), `${name}: ${fn} ohne Rechteprüfung`).toBe(true);
        checked++;
      }
    }
    expect(checked).toBe(59);
  });

  it("jede Abfrage auf Personendaten nennt den Arbeitsraum", () => {
    const src = ["persons.ts", "profiles.ts", "academy.ts", "cvimport.ts", "self.ts", "terms.ts", "privacy.ts"].map((n) => readFileSync(path.join(root, "src/modules/skills", n), "utf8")).join("\n");
    for (const table of ["personSkillProfiles", "personSkillAssessments", "personSkillConfirmations", "personDevelopment", "skillAccessLog", "skillProfiles", "skillEntries", "skillCvUploads", "skillCvTerms", "skillCvSuggestions", "skillTermMap", "skillPrivacyAcks"]) {
      const calls = [...src.matchAll(new RegExp(`query\\.${table}\\.find(?:Many|First)\\(\\{[^\\n]*`, "g"))].map((m) => m[0]);
      expect(calls.length, table).toBeGreaterThan(0);
      for (const c of calls) expect(c.includes(`schema.${table}.workspaceId`), `${table}: ${c.slice(0, 120)}`).toBe(true);
    }
  });
});

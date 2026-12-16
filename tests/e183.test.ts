import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { savePurchaseRates } from "@/modules/engagements/purchase";
import { loadActor, type Actor } from "@/modules/identity/actor";
import { createOpportunity } from "@/modules/opportunities/service";
import { academyFixture, buildProfiles, exchangeNames, exchangeStatus, fixtureClient, profileSyncEnabled, pushProfiles } from "@/modules/skills/academy";
import { applyCatalog, type CatalogPayload } from "@/modules/skills/catalog";
import { lineTeams, personView, roster, setLineTeam } from "@/modules/skills/persons";
import { canArea, canPerson, isTeamLead, relationTo } from "@/modules/skills/policy";
import { saveProfile, setProfileStatus } from "@/modules/skills/profiles";
import { quickFill } from "@/modules/staffing/service";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten.
const root = path.resolve(__dirname, "..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const u = () => Math.random().toString(36).slice(2, 8);
const oid = () => "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
const entry = (id: string, area: string, name: string, extra: Record<string, unknown> = {}) => ({ id, area, group: null, name: `${name} (fiktiv)`, description: null, scale: "LEVEL_4", anchors: null, tracksLastUsed: false, status: "VALID", successors: [], legacyRef: null, ...extra });
const CATALOG = { catalogVersion: "E183.1", entries: [entry("VK-0027", "CRAFT", "Anforderungen validieren"), entry("VK-0028", "CRAFT", "Testfälle entwerfen"), entry("VK-0119", "LANGUAGE", "Englisch", { scale: "CEFR" })] } as unknown as CatalogPayload;

type World = Awaited<ReturnType<typeof world>>;
async function world() {
  const s = await ensureSeed();
  await applyCatalog(s.workspaceId, CATALOG);
  const mkUser = async (name: string, withOid = true) => (await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `${u()}@verve.example`, displayName: `${name} ${u()} (fiktiv)`, externalSubject: withOid ? oid() : null }).returning())[0]!;
  const mkTeam = async (name: string, extra: Partial<typeof schema.teams.$inferInsert> = {}) => (await db.insert(schema.teams).values({ workspaceId: s.workspaceId, key: `test:${u()}`, name: `Team ${name} ${u()} (fiktiv)`, ...extra }).returning())[0]!;
  const A = async (id: string) => (await loadActor(id))!;
  const entries = await db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, s.workspaceId) });
  return { ws: s.workspaceId, mkUser, mkTeam, A, ceo: await actorFor("clemens"), admin: await actorFor("admin"), e: (code: string) => entries.find((x) => x.code === code)!.id };
}
const join = (teamId: string, userId: string, role: "LEITUNG" | "MITGLIED") => db.insert(schema.teamMembers).values({ teamId, userId, role });

describe("e183 Linienteams", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  const pair = async (isLine: boolean) => {
    const team = await w.mkTeam(isLine ? "Linie" : "Arbeit", { isLine });
    const [lead, member] = [await w.mkUser("Lea Leitung"), await w.mkUser("Mia Mitglied")];
    await join(team.id, lead.id, "LEITUNG");
    await join(team.id, member.id, "MITGLIED");
    return { team, lead: await w.A(lead.id), member: await w.A(member.id) };
  };

  it("ein neu angelegtes Team ist ohne Angabe kein Linienteam", async () => {
    expect((await w.mkTeam("Neu")).isLine).toBe(false);
  });

  it("die Leitung eines Linienteams ist Teamleitung und sieht ihr Mitglied", async () => {
    const p = await pair(true);
    expect(await isTeamLead(p.lead)).toBe(true);
    expect(await relationTo(p.lead, p.member.userId)).toBe("LEAD");
    expect(await canPerson(p.lead, "person.view", p.member.userId)).toBe(true);
    expect((await personView(p.lead, p.member.userId)).name).toBe(p.member.displayName);
  });

  it("die Leitung eines Arbeitsteams ist im Bereich keine Teamleitung: keine Beziehung, kein Einblick, keine Personenliste", async () => {
    const p = await pair(false);
    expect(await isTeamLead(p.lead)).toBe(false);
    expect(await relationTo(p.lead, p.member.userId)).toBe("NONE");
    for (const cap of ["person.view", "person.assignProfile", "person.confirm", "person.goals"] as const) expect(await canPerson(p.lead, cap, p.member.userId), cap).toBe(false);
    await expect(personView(p.lead, p.member.userId)).rejects.toBeInstanceOf(NotFoundError);
    expect(await canArea(p.lead, "roster.view")).toBe(false);
    expect(await canArea(p.lead, "profiles.viewAll")).toBe(false);
  });

  it("ein ungültiger Zugriff hinterlässt keine Zeile im Zugriffsprotokoll", async () => {
    const p = await pair(false);
    await personView(p.lead, p.member.userId).catch(() => null);
    expect(await db.query.skillAccessLog.findMany({ where: eq(schema.skillAccessLog.subjectUserId, p.member.userId) })).toHaveLength(0);
  });

  it("wer ein Linienteam und ein Arbeitsteam leitet, sieht nur die Mitglieder des Linienteams", async () => {
    const p = await pair(true);
    const work = await w.mkTeam("Projekt");
    const other = await w.mkUser("Olaf Projekt");
    await join(work.id, p.lead.userId, "LEITUNG");
    await join(work.id, other.id, "MITGLIED");
    expect(await relationTo(p.lead, other.id)).toBe("NONE");
    const names = (await roster(p.lead)).map((r) => r.userId);
    expect(names).toContain(p.member.userId);
    expect(names).not.toContain(other.id);
  });

  it("die Leitung eines Arbeitsteams bleibt für ihre eigene Linienleitung sichtbar – sie gilt nicht als Teamleitung", async () => {
    const p = await pair(true);
    const work = await w.mkTeam("Projekt");
    await join(work.id, p.member.userId, "LEITUNG");
    expect(await relationTo(p.lead, p.member.userId)).toBe("LEAD");
  });

  it("die Leitung eines anderen Linienteams bleibt für eine Teamleitung unsichtbar", async () => {
    const a = await pair(true);
    const b = await pair(true);
    await join(a.team.id, b.lead.userId, "MITGLIED");
    expect(await relationTo(a.lead, b.lead.userId)).toBe("NONE");
  });

  it("die Person sieht in ihrem Bereich nur die Leitung ihres Linienteams, nicht die eines Arbeitsteams", async () => {
    const p = await pair(true);
    const work = await w.mkTeam("Projekt");
    const boss = await w.mkUser("Paula Projektleitung");
    await join(work.id, boss.id, "LEITUNG");
    await join(work.id, p.member.userId, "MITGLIED");
    const v = JSON.stringify(await personView(p.member, p.member.userId));
    expect(v).toContain(p.lead.displayName);
    expect(v).not.toContain(boss.displayName);
  });

  it("kennzeichnen darf nur die Geschäftsführung – Teamleitung, Mitglied und Verwaltung nicht", async () => {
    const p = await pair(false);
    for (const a of [p.lead, p.member, w.admin]) {
      expect(await canArea(a, "teams.line")).toBe(false);
      await expect(setLineTeam(a, p.team.id, true)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(lineTeams(a)).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect((await db.query.teams.findFirst({ where: eq(schema.teams.id, p.team.id) }))!.isLine).toBe(false);
  });

  it("kennzeichnen wirkt sofort und steht im Protokoll; nehmen entzieht den Einblick sofort", async () => {
    const p = await pair(false);
    await setLineTeam(w.ceo, p.team.id, true);
    expect(await relationTo(p.lead, p.member.userId)).toBe("LEAD");
    await setLineTeam(w.ceo, p.team.id, false);
    expect(await relationTo(p.lead, p.member.userId)).toBe("NONE");
    const audits = await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, p.team.id), eq(schema.auditEvents.action, "skills.line_team_set")) });
    expect(audits).toHaveLength(2);
  });

  it("dasselbe Kennzeichen noch einmal setzen schreibt nichts", async () => {
    const p = await pair(true);
    await setLineTeam(w.ceo, p.team.id, true);
    expect(await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, p.team.id), eq(schema.auditEvents.action, "skills.line_team_set")) })).toHaveLength(0);
  });

  it("gespeicherte Angaben bleiben, wenn das Kennzeichen genommen wird", async () => {
    const p = await pair(true);
    await db.insert(schema.personSkillAssessments).values({ workspaceId: w.ws, userId: p.member.userId, entryId: w.e("VK-0027"), kind: "SELF", level: "2", at: new Date() } as typeof schema.personSkillAssessments.$inferInsert);
    await setLineTeam(w.ceo, p.team.id, false);
    expect(await db.query.personSkillAssessments.findMany({ where: eq(schema.personSkillAssessments.userId, p.member.userId) })).toHaveLength(1);
  });

  it("ein Team aus einem anderen Arbeitsraum und das Sales-Operations-Team lassen sich nicht kennzeichnen", async () => {
    const [ws2] = await db.insert(schema.workspaces).values({ name: `Fremdraum ${u()} (fiktiv)` }).returning();
    const [foreign] = await db.insert(schema.teams).values({ workspaceId: ws2!.id, key: `test:${u()}`, name: `Fremdteam ${u()} (fiktiv)` }).returning();
    await expect(setLineTeam(w.ceo, foreign!.id, true)).rejects.toBeInstanceOf(NotFoundError);
    const so = (await db.query.teams.findMany({ where: eq(schema.teams.workspaceId, w.ws) })).find((t) => t.key === "SALES_OPS");
    if (so) await expect(setLineTeam(w.ceo, so.id, true)).rejects.toBeInstanceOf(NotFoundError);
    expect((await db.query.teams.findFirst({ where: eq(schema.teams.id, foreign!.id) }))!.isLine).toBe(false);
  });

  it("die Liste für die Geschäftsführung: Linie zuerst, mit Leitung, Mitgliederzahl und Herkunft – ohne Sales Operations", async () => {
    const p = await pair(true);
    const moco = await w.mkTeam("Moco", { isLine: true, mocoUnitId: 800000 + Math.floor(Math.random() * 90000) });
    const work = await w.mkTeam("Arbeit");
    const list = await lineTeams(w.ceo);
    const row = list.find((t) => t.id === p.team.id)!;
    expect(row).toMatchObject({ isLine: true, fromMoco: false, members: 2, leads: [p.lead.displayName] });
    expect(list.find((t) => t.id === moco.id)!.fromMoco).toBe(true);
    expect(list.findIndex((t) => t.id === work.id)).toBeGreaterThan(list.findIndex((t) => t.id === p.team.id));
    expect(list.some((t) => /sales.?op/i.test(t.name) && !t.name.includes("fiktiv"))).toBe(false);
    const firstWork = list.findIndex((t) => !t.isLine);
    expect(list.slice(firstWork).every((t) => !t.isLine)).toBe(true);
  });

  it("Migration: Teams aus Moco werden Linie, alle anderen nicht", () => {
    const sql = read("src/db/migrations/0084_linienteams_profile.sql");
    expect(sql).toMatch(/ADD COLUMN "is_line" boolean DEFAULT false NOT NULL/);
    expect(sql).toMatch(/UPDATE "teams" SET "is_line" = true WHERE "moco_unit_id" IS NOT NULL/);
    expect(sql.split("--> statement-breakpoint")).toHaveLength(4);
  });

  it("Teams, die der Moco-Abgleich neu anlegt, sind Linie", () => {
    for (const f of ["src/modules/moco/import.ts", "src/modules/moco/sync.ts"]) expect(read(f), f).toMatch(/insert\(schema\.teams\)\.values\(.*isLine: true/);
  });

  it("ein bestehendes Team mit Moco zu verknüpfen ändert das Kennzeichen nicht – sonst käme ein genommenes Kennzeichen beim nächsten Abgleich zurück", () => {
    for (const f of ["src/modules/moco/import.ts", "src/modules/moco/sync.ts"]) expect(read(f), f).not.toMatch(/update\(schema\.teams\)\.set\(.*isLine/);
  });

  it("die Regel „Linie“ steht an einer Stelle (identity/line) – Kompetenzen und Ratecard lesen sie von dort", () => {
    for (const f of ["src/modules/skills/policy.ts", "src/modules/skills/profiles.ts", "src/modules/skills/academy.ts", "src/modules/skills/cvimport.ts", "src/modules/skills/self.ts", "src/modules/ratecard/service.ts"]) expect(read(f), f).not.toMatch(/isLine/);
    expect(read("src/modules/identity/line.ts")).toMatch(/eq\(schema\.teams\.isLine, true\)/);
    expect(read("src/modules/skills/policy.ts")).toMatch(/from "@\/modules\/identity\/line"/);
  });
});

describe("e183 Skillprofile an die Academy", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  beforeEach(async () => {
    academyFixture.profiles = null;
    academyFixture.failPut = false;
    await db.update(schema.skillSyncState).set({ profilesSentHash: null, profilesSentAt: null }).where(eq(schema.skillSyncState.workspaceId, w.ws));
  });
  const valid = async (levels: Record<string, string>, name = "Profil", description?: string) => {
    const p = await saveProfile(w.ceo, { name: `${name} ${u()} (fiktiv)`, levels, ...(description ? { description } : {}) });
    await setProfileStatus(w.ceo, p.id, "VALID");
    return (await db.query.skillProfiles.findFirst({ where: eq(schema.skillProfiles.id, p.id) }))!;
  };
  const push = () => pushProfiles(w.ws, { client: fixtureClient(), enabled: true });

  it("der Schalter ist ohne Einstellung aus – dann geht nichts hinaus", async () => {
    delete process.env.ACADEMY_PROFILE_SYNC;
    resetConfigCacheForTests();
    expect(profileSyncEnabled()).toBe(false);
    await valid({ [w.e("VK-0027")]: "2" });
    expect(await pushProfiles(w.ws, { client: fixtureClient() })).toEqual({ sent: false, profiles: 0, error: null });
    expect(academyFixture.profiles).toBeNull();
  });

  it("der Schalter kennt nur off und on und ist im Container durchgereicht", () => {
    expect(read("src/lib/config.ts")).toMatch(/ACADEMY_PROFILE_SYNC: z\.enum\(\["off", "on"\]\)\.default\("off"\)/);
    expect(read("docker-compose.yml")).toMatch(/ACADEMY_PROFILE_SYNC: \$\{ACADEMY_PROFILE_SYNC:-off\}/);
  });

  it("geliefert werden nur freigegebene Profile: Nummer, Version, Name, Beschreibung, Anforderungen", async () => {
    const p = await valid({ [w.e("VK-0027")]: "3", [w.e("VK-0028")]: "1" }, "Analyse");
    const draft = await saveProfile(w.ceo, { name: `Entwurf ${u()} (fiktiv)`, levels: { [w.e("VK-0027")]: "2" } });
    const body = await buildProfiles(w.ws);
    const row = body.profiles.find((x) => x.id === p.code)!;
    expect(row).toEqual({ id: p.code, version: p.version, name: p.name, description: p.description, requirements: [{ entry: "VK-0027", level: 3 }, { entry: "VK-0028", level: 1 }] });
    const draftRow = (await db.query.skillProfiles.findFirst({ where: eq(schema.skillProfiles.id, draft.id) }))!;
    expect(body.profiles.some((x) => x.id === draftRow.code)).toBe(false);
  });

  it("Sprachen gehen mit dem Sprachniveau hinaus, Stufen als Zahl", async () => {
    const p = await valid({ [w.e("VK-0119")]: "B2", [w.e("VK-0027")]: "2" }, "Sprache");
    const row = (await buildProfiles(w.ws)).profiles.find((x) => x.id === p.code)!;
    expect(row.requirements).toEqual([{ entry: "VK-0027", level: 2 }, { entry: "VK-0119", level: "B2" }]);
  });

  it("zurückgezogene Profile werden nicht geliefert", async () => {
    const p = await valid({ [w.e("VK-0027")]: "2" }, "Alt");
    await setProfileStatus(w.ceo, p.id, "RETIRED");
    expect((await buildProfiles(w.ws)).profiles.some((x) => x.id === p.code)).toBe(false);
  });

  it("die Lieferung enthält keine Personendaten: keine Namen, Mails, Kennungen, Teams", async () => {
    const team = await w.mkTeam("Geheim", { isLine: true });
    const person = await w.mkUser("Petra Person");
    await join(team.id, person.id, "MITGLIED");
    const p = await valid({ [w.e("VK-0027")]: "2" }, "Zuordnung");
    await db.insert(schema.personSkillProfiles).values({ workspaceId: w.ws, userId: person.id, profileId: p.id, kind: "CURRENT", assignedBy: w.ceo.userId } as typeof schema.personSkillProfiles.$inferInsert);
    const text = JSON.stringify(await buildProfiles(w.ws));
    for (const secret of [person.displayName, person.email, person.externalSubject!, team.name, person.id, w.ceo.displayName]) expect(text).not.toContain(secret);
    expect(Object.keys((await buildProfiles(w.ws)).profiles[0]!).sort()).toEqual(["description", "id", "name", "requirements", "version"]);
  });

  it("die Liste ist nach Profilnummer geordnet – gleiche Daten, gleiche Prüfsumme", async () => {
    await valid({ [w.e("VK-0027")]: "2" });
    await valid({ [w.e("VK-0028")]: "2" });
    const a = await buildProfiles(w.ws);
    expect(a.profiles.map((x) => x.id)).toEqual([...a.profiles.map((x) => x.id)].sort());
    expect(JSON.stringify(await buildProfiles(w.ws))).toBe(JSON.stringify(a));
  });

  it("eingeschaltet: die erste Lieferung kommt an und der Zeitpunkt wird festgehalten", async () => {
    const p = await valid({ [w.e("VK-0027")]: "2" });
    const r = await push();
    expect(r.sent).toBe(true);
    expect(r.error).toBeNull();
    expect(academyFixture.profiles!.profiles.some((x) => x.id === p.code)).toBe(true);
    const state = await db.query.skillSyncState.findFirst({ where: eq(schema.skillSyncState.workspaceId, w.ws) });
    expect(state!.profilesSentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(state!.profilesSentAt).toBeInstanceOf(Date);
  });

  it("ohne Änderung wird nicht noch einmal gesendet", async () => {
    await valid({ [w.e("VK-0027")]: "2" });
    await push();
    academyFixture.profiles = null;
    expect((await push()).sent).toBe(false);
    expect(academyFixture.profiles).toBeNull();
  });

  it("ein neu freigegebenes Profil löst die nächste Lieferung aus", async () => {
    await valid({ [w.e("VK-0027")]: "2" });
    await push();
    const p = await valid({ [w.e("VK-0028")]: "3" }, "Neu");
    const r = await push();
    expect(r.sent).toBe(true);
    expect(academyFixture.profiles!.profiles.some((x) => x.id === p.code)).toBe(true);
  });

  it("ein zurückgezogenes Profil löst die nächste Lieferung aus und fehlt darin", async () => {
    const p = await valid({ [w.e("VK-0027")]: "2" });
    await push();
    await setProfileStatus(w.ceo, p.id, "RETIRED");
    expect((await push()).sent).toBe(true);
    expect(academyFixture.profiles!.profiles.some((x) => x.id === p.code)).toBe(false);
  });

  it("scheitert die Lieferung, bleibt sie offen und wird beim nächsten Lauf wiederholt", async () => {
    await valid({ [w.e("VK-0027")]: "2" });
    academyFixture.failPut = true;
    const r = await push();
    expect(r.sent).toBe(false);
    expect(r.error).toMatch(/Abruf 8/);
    const state = await db.query.skillSyncState.findFirst({ where: eq(schema.skillSyncState.workspaceId, w.ws) });
    expect(state?.profilesSentHash ?? null).toBeNull();
    academyFixture.failPut = false;
    expect((await push()).sent).toBe(true);
  });

  it("von Hand („Ausstehendes senden“) geht die Liste auch ohne Änderung noch einmal hinaus", async () => {
    await valid({ [w.e("VK-0027")]: "2" });
    await push();
    academyFixture.profiles = null;
    expect((await pushProfiles(w.ws, { client: fixtureClient(), enabled: true, force: true })).sent).toBe(true);
    expect(academyFixture.profiles).not.toBeNull();
    expect(read("src/modules/skills/academy.ts")).toMatch(/pushProfiles\(actor\.workspaceId, \{ force: true \}\)/);
  });

  it("ein Arbeitsraum ohne freigegebene Profile schickt nicht als Erstes eine leere Liste", async () => {
    const [ws2] = await db.insert(schema.workspaces).values({ name: `Leerraum ${u()} (fiktiv)` }).returning();
    expect(await pushProfiles(ws2!.id, { client: fixtureClient(), enabled: true })).toEqual({ sent: false, profiles: 0, error: null });
    expect(await pushProfiles(ws2!.id, { client: fixtureClient(), enabled: true, force: true })).toEqual({ sent: false, profiles: 0, error: null });
    expect(academyFixture.profiles).toBeNull();
  });

  it("ein Fehler bei den Profilen steht in der Meldung vorn", () => {
    expect(read("src/modules/skills/academy.ts")).toMatch(/r\.gruende\.unshift\(pr\.error\)/);
  });

  it("die Fehlermeldung nennt keine Profilnamen", async () => {
    const p = await valid({ [w.e("VK-0027")]: "2" }, "Vertraulich");
    academyFixture.failPut = true;
    expect((await push()).error).not.toContain(p.name);
  });

  it("der Stand zeigt Schalter und letzte Lieferung", async () => {
    await valid({ [w.e("VK-0027")]: "2" });
    let s = await exchangeStatus(w.ceo);
    expect(s.profileSync).toBe(false);
    expect(s.profilesSentAt).toBeNull();
    await push();
    s = await exchangeStatus(w.ceo);
    expect(s.profilesSentAt).toBeInstanceOf(Date);
  });

  it("Abruf 8 ist ein PUT auf /api/v1/profiles; Tageslauf und „Ausstehendes senden“ liefern mit", () => {
    const src = read("src/modules/skills/academy.ts");
    expect(src).toMatch(/call\("Abruf 8", "PUT", "\/api\/v1\/profiles", body\)/);
    expect(src.match(/await pushProfiles\(/g)!.length).toBe(2);
  });
});

describe("e183 Namen hinter den ausstehenden Sendungen", () => {
  let w: World;
  const mode = (m: string) => { process.env.ACADEMY_MODE = m; resetConfigCacheForTests(); };
  beforeAll(async () => { w = await world(); });
  beforeEach(() => mode("fixture"));
  afterAll(() => { delete process.env.ACADEMY_MODE; delete process.env.ACADEMY_PERSON_SYNC; delete process.env.ACADEMY_EMAIL_DOMAINS; resetConfigCacheForTests(); });

  it("ist der Austausch ausgeschaltet, steht das als Grund da – nicht „geht beim nächsten Lauf hinaus“", async () => {
    const p = await w.mkUser("Olga Aus");
    await outbox(p.id, "TARGETS");
    mode("off");
    expect((await exchangeNames(w.ceo)).pending.find((x) => x.name === p.displayName)!.reason).toBe("der Austausch ist ausgeschaltet");
  });

  it("mit Personenabgleich: wer nicht gemeldet wird, wartet nicht auf Personendaten – der Grund sagt es", async () => {
    const [a, b] = [await w.mkUser("Theo Teilnehmer"), await w.mkUser("Nils Nichtteilnehmer")];
    await db.update(schema.users).set({ academyParticipant: true }).where(eq(schema.users.id, a.id));
    await db.update(schema.users).set({ academyParticipant: false }).where(eq(schema.users.id, b.id));
    await db.insert(schema.skillPrivacyAcks).values({ workspaceId: w.ws, userId: a.id, version: (await import("@/modules/skills/privacy")).PRIVACY_VERSION } as typeof schema.skillPrivacyAcks.$inferInsert).onConflictDoNothing();
    await outbox(a.id, "TARGETS");
    await outbox(b.id, "TARGETS");
    process.env.ACADEMY_PERSON_SYNC = "on";
    process.env.ACADEMY_EMAIL_DOMAINS = "verve.example";
    resetConfigCacheForTests();
    const list = (await exchangeNames(w.ceo)).pending;
    delete process.env.ACADEMY_PERSON_SYNC;
    delete process.env.ACADEMY_EMAIL_DOMAINS;
    resetConfigCacheForTests();
    expect(list.find((x) => x.name === b.displayName)!.reason).toMatch(/wird nicht an die Academy gemeldet/);
    expect(list.find((x) => x.name === a.displayName)!.reason).toBe("wartet, bis die Personendaten angekommen sind");
  });
  const outbox = (userId: string, kind: string, extra: Partial<typeof schema.skillOutbox.$inferInsert> = {}) => db.insert(schema.skillOutbox).values({ workspaceId: w.ws, userId, kind, ...extra });

  it("nur die Geschäftsführung – die Verwaltung sieht weiter nur Zahlen", async () => {
    expect(await canArea(w.ceo, "exchange.names")).toBe(true);
    expect(await canArea(w.admin, "exchange.run")).toBe(true);
    expect(await canArea(w.admin, "exchange.names")).toBe(false);
    await expect(exchangeNames(w.admin)).rejects.toBeInstanceOf(ForbiddenError);
    const lead = await w.A((await w.mkUser("Lea Leitung")).id);
    await expect(exchangeNames(lead)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("der Stand selbst bleibt ohne Namen", async () => {
    const p = await w.mkUser("Nina Namenlos");
    await outbox(p.id, "TARGETS");
    expect(JSON.stringify(await exchangeStatus(w.admin))).not.toContain(p.displayName);
    expect(JSON.stringify(await exchangeStatus(w.ceo))).not.toContain(p.displayName);
  });

  it("wer noch nie angemeldet war, steht mit diesem Grund in der Liste", async () => {
    const p = await w.mkUser("Anna Abwesend", false);
    await outbox(p.id, "TARGETS");
    const row = (await exchangeNames(w.ceo)).pending.find((x) => x.name === p.displayName)!;
    expect(row.kind).toBe("Ziel-Skills");
    expect(row.reason).toMatch(/erste Anmeldung/);
  });

  it("abgelehnt, gescheitert und wartend haben je einen eigenen Grund", async () => {
    const [a, b, c] = [await w.mkUser("Ada Abgelehnt"), await w.mkUser("Finn Fehler"), await w.mkUser("Wim Wartet")];
    await outbox(a.id, "CONFIRMATIONS", { blockedReason: "409", lastError: "Abruf 3: 409" });
    await outbox(b.id, "CONFIRMATIONS", { lastError: "Abruf 3: 503", attempts: 2 });
    await outbox(c.id, "CONFIRMATIONS");
    const list = (await exchangeNames(w.ceo)).pending;
    const reason = (n: string) => list.find((x) => x.name === n)!.reason;
    expect(reason(a.displayName)).toMatch(/abgelehnt/);
    expect(reason(b.displayName)).toMatch(/gescheitert/);
    expect(reason(c.displayName)).toMatch(/nächsten Lauf/);
  });

  it("die Liste zeigt weder Fehlertexte der Academy noch Stufen oder Kennungen", async () => {
    const p = await w.mkUser("Rita Roh");
    await outbox(p.id, "CONFIRMATIONS", { lastError: "Abruf 3: 500 geheimer-serverfehler" });
    const text = JSON.stringify(await exchangeNames(w.ceo));
    expect(text).not.toContain("geheimer-serverfehler");
    expect(text).not.toContain(p.externalSubject!);
    expect(text).not.toContain(p.email);
    expect(Object.keys((await exchangeNames(w.ceo)).pending[0]!).sort()).toEqual(["kind", "name", "reason", "since"]);
  });

  it("Angekommenes steht nicht unter ausstehend, sondern unter „zuletzt angekommen“", async () => {
    const p = await w.mkUser("Dora Durch");
    const at = new Date();
    await outbox(p.id, "TARGETS", { dirtyAt: new Date(at.getTime() - 60_000), sentAt: at });
    const r = await exchangeNames(w.ceo);
    expect(r.pending.some((x) => x.name === p.displayName)).toBe(false);
    expect(r.lastSent.find((x) => x.name === p.displayName)!.at.getTime()).toBe(at.getTime());
  });

  it("nach einer neuen Änderung steht die Person wieder unter ausstehend", async () => {
    const p = await w.mkUser("Nele Nochmal");
    const sent = new Date(Date.now() - 3_600_000);
    await outbox(p.id, "TARGETS", { dirtyAt: new Date(), sentAt: sent });
    const r = await exchangeNames(w.ceo);
    expect(r.pending.some((x) => x.name === p.displayName)).toBe(true);
    expect(r.lastSent.some((x) => x.name === p.displayName)).toBe(true);
  });

  it("Zahl und Namensliste lesen dieselbe Menge", async () => {
    const p = await w.mkUser("Zoe Zahl");
    await outbox(p.id, "TARGETS");
    await outbox(p.id, "PERSON");
    await outbox(p.id, "ASSESSMENTS");
    const [s, n] = [await exchangeStatus(w.ceo), await exchangeNames(w.ceo)];
    expect(n.pending).toHaveLength(s.pending);
    const src = read("src/modules/skills/academy.ts");
    expect(src.match(/openSendings\(outbox, personSync, selfHere\)/g)).toHaveLength(2);
    expect(src).toMatch(/const pending = openSendings\(all, personSync, selfHere\)/);
    expect(src.match(/o\.sentAt < o\.dirtyAt/g)!.length).toBeLessThanOrEqual(2);
  });

  it("Sendungen eines anderen Arbeitsraums erscheinen nicht", async () => {
    const [ws2] = await db.insert(schema.workspaces).values({ name: `Fremdraum ${u()} (fiktiv)` }).returning();
    const [foreign] = await db.insert(schema.users).values({ workspaceId: ws2!.id, email: `${u()}@fremd.example`, displayName: `Fremde Person ${u()} (fiktiv)` }).returning();
    await db.insert(schema.skillOutbox).values({ workspaceId: ws2!.id, userId: foreign!.id, kind: "TARGETS" });
    expect(JSON.stringify(await exchangeNames(w.ceo))).not.toContain(foreign!.displayName);
  });

  it("die Seite zeigt die Namen nur mit dem eigenen Recht", () => {
    const page = read("src/app/kompetenzen/austausch/page.tsx");
    expect(page).toMatch(/canArea\(actor, "exchange\.names"\)\) \? await exchangeNames\(actor\) : null/);
    expect(page).toMatch(/\{names && \(/);
  });
});

describe("e183 Einkaufssatz mit „gilt ab“ geht ans Backoffice", () => {
  let david: Actor, ceo: Actor, setupId: string;
  const today = todayIso();
  beforeAll(async () => {
    process.env.FEATURE_BESETZUNG = "true";
    resetConfigCacheForTests();
    const s = await ensureSeed();
    setupId = s.setupId;
    david = await actorFor("david");
    ceo = await actorFor("clemens");
  });
  const engagement = async () => {
    const opp = await createOpportunity(david, { setupId, title: `EK ${u()}`, needDescription: "Einsatz für die Übergabe (fiktiv).", kind: "FREELANCER_EXPERTE" });
    const q = await quickFill(david, opp.id, { title: "Analyst:in", resourceKind: "FREELANCER", newName: `Finn Freelancer ${u()} (fiktiv)`, ekRate: "600", vkRate: "900", desiredStart: plusDaysIso(today, -120), plannedEnd: plusDaysIso(today, 120) });
    await db.update(schema.engagements).set({ status: "AKTIV", actualStart: plusDaysIso(today, -120) }).where(eq(schema.engagements.id, q.engagement.id));
    await db.update(schema.engagementPeriods).set({ validFrom: plusDaysIso(today, -120) }).where(eq(schema.engagementPeriods.engagementId, q.engagement.id));
    await db.delete(schema.backofficeHandovers).where(eq(schema.backofficeHandovers.engagementId, q.engagement.id));
    return q.engagement.id;
  };
  const handovers = (id: string) => db.query.backofficeHandovers.findMany({ where: eq(schema.backofficeHandovers.engagementId, id) });

  it("neuer Satz ab einem Stichtag: eine Übergabe „Konditionen“ entsteht", async () => {
    const id = await engagement();
    const from = plusDaysIso(today, 14);
    expect((await savePurchaseRates(ceo, [{ engagementId: id, ek: "650", validFrom: from }])).saved).toBe(1);
    const h = await handovers(id);
    expect(h).toHaveLength(1);
    expect(h[0]!.kind).toBe("KONDITIONEN");
    expect(JSON.stringify(h[0]!.payload)).toContain(`Einkaufssatz ab ${from.split("-").reverse().join(".")} geändert`);
  });

  it("der Hinweistext nennt keinen Einkaufssatz", async () => {
    const id = await engagement();
    await savePurchaseRates(ceo, [{ engagementId: id, ek: "687.5", validFrom: plusDaysIso(today, 14) }]);
    const hint = String(((await handovers(id))[0]!.payload as { hinweis?: string }).hinweis ?? "");
    expect(hint).toMatch(/Nachtrag mit dem Freelancer prüfen/);
    expect(hint).not.toMatch(/687|600/);
    expect(read("src/modules/engagements/purchase.ts")).toMatch(/`Einkaufssatz ab \$\{from\.split\("-"\)\.reverse\(\)\.join\("\."\)\} geändert – Nachtrag mit dem Freelancer prüfen\.`/);
  });

  it("eine Korrektur ohne Datum löst keine Übergabe aus", async () => {
    const id = await engagement();
    expect((await savePurchaseRates(ceo, [{ engagementId: id, ek: "610" }])).saved).toBe(1);
    expect(await handovers(id)).toHaveLength(0);
  });

  it("derselbe Satz mit „gilt ab“ ändert nichts und löst keine Übergabe aus", async () => {
    const id = await engagement();
    expect((await savePurchaseRates(ceo, [{ engagementId: id, ek: "600", validFrom: plusDaysIso(today, 14) }])).saved).toBe(0);
    expect(await handovers(id)).toHaveLength(0);
  });

  it("eine abgelehnte Eingabe löst keine Übergabe aus", async () => {
    const id = await engagement();
    const r = await savePurchaseRates(ceo, [{ engagementId: id, ek: "650", validFrom: plusDaysIso(today, -400) }]);
    expect(r.failed).toHaveLength(1);
    expect(await handovers(id)).toHaveLength(0);
  });

  it("eine noch offene Konditionen-Übergabe behält ihren Hinweis – der neue kommt dazu", async () => {
    const id = await engagement();
    const { handoverForChange } = await import("@/modules/conversion/handover");
    await handoverForChange(david, id, "KONDITIONEN", "Neue Konditionen ab 01.02.2027: VK 950 je Tag.");
    await savePurchaseRates(ceo, [{ engagementId: id, ek: "650", validFrom: plusDaysIso(today, 14) }]);
    const h = await handovers(id);
    expect(h).toHaveLength(1);
    const hint = String((h[0]!.payload as { hinweis?: string }).hinweis);
    expect(hint).toContain("Neue Konditionen ab 01.02.2027: VK 950 je Tag.");
    expect(hint).toContain("Einkaufssatz ab");
  });

  it("derselbe Hinweis wird beim zweiten Mal nicht verdoppelt", async () => {
    const id = await engagement();
    const { handoverForChange } = await import("@/modules/conversion/handover");
    await handoverForChange(david, id, "KONDITIONEN", "Hinweis A (fiktiv).");
    await handoverForChange(david, id, "KONDITIONEN", "Hinweis A (fiktiv).");
    const hint = String(((await handovers(id))[0]!.payload as { hinweis?: string }).hinweis);
    expect(hint.match(/Hinweis A/g)).toHaveLength(1);
  });

  it("das Backoffice wird benachrichtigt – mit eigenem Betreff und ohne Satz", async () => {
    const id = await engagement();
    const { backofficeUserIds } = await import("@/modules/conversion/profile");
    const s = await ensureSeed();
    let bo = await backofficeUserIds(s.workspaceId);
    if (!bo.length) {
      const team = (await db.query.teams.findMany({ where: eq(schema.teams.workspaceId, s.workspaceId) })).find((t) => /backoffice/i.test(t.name) || /backoffice/i.test(t.key ?? ""))!;
      await db.insert(schema.teamMembers).values({ teamId: team.id, userId: (await actorFor("nina")).userId, role: "MITGLIED" }).onConflictDoNothing();
      bo = await backofficeUserIds(s.workspaceId);
    }
    await savePurchaseRates(ceo, [{ engagementId: id, ek: "655", validFrom: plusDaysIso(today, 14) }]);
    const h = (await handovers(id))[0]!;
    const notes = await db.query.notifications.findMany({ where: eq(schema.notifications.link, `/uebergaben/${h.id}`) });
    const target = bo.find((x) => x !== ceo.userId)!;
    const mine = notes.filter((n) => n.userId === target);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.title).toMatch(/^Einkaufskonditionen geändert: Nachtrag mit dem Freelancer prüfen – /);
    for (const n of notes) expect(n.title).not.toMatch(/655|600/);
  });

  it("zwei Einsätze in einem Arbeitsgang: nur der mit Datum bekommt die Übergabe", async () => {
    const [a, b] = [await engagement(), await engagement()];
    const r = await savePurchaseRates(ceo, [{ engagementId: a, ek: "640", validFrom: plusDaysIso(today, 7) }, { engagementId: b, ek: "640" }]);
    expect(r.saved).toBe(2);
    expect(await handovers(a)).toHaveLength(1);
    expect(await handovers(b)).toHaveLength(0);
  });
});

describe("e183 Kleinigkeiten", () => {
  it("die Monatstafel nennt das Ziel des Backoffice: drei Arbeitstage nach Eingang", () => {
    const page = read("src/app/abrechnung/page.tsx");
    expect(page).toMatch(/Rechnung innerhalb von \{RECHNUNG_FRIST_ARBEITSTAGE\} Arbeitstagen nach Eingang des Timesheets/);
    expect(page).toMatch(/import \{ RECHNUNG_FRIST_ARBEITSTAGE \} from "@\/modules\/kennzahlen\/backoffice"/);
  });

  it("die Frist steht als eine Zahl in der Kennzahlenquelle", () => {
    expect(read("src/modules/kennzahlen/backoffice.ts")).toMatch(/RECHNUNG_FRIST_ARBEITSTAGE = 3/);
  });

  it("die CV-Vorschau schreibt ins Zugriffsprotokoll – nur bei Teamleitung und Geschäftsführung", () => {
    const src = read("src/modules/skills/cvimport.ts");
    const fn = src.slice(src.indexOf("export async function cvPreview"), src.indexOf("export async function cvPreview") + 900);
    expect(fn).toMatch(/const relation = await requirePerson\(actor, "person\.cvUpload", up\.userId\)/);
    expect(fn).toMatch(/if \(relation === "LEAD" \|\| relation === "CEO"\) \{\s+await db\.insert\(schema\.skillAccessLog\)/);
  });

  it("die Linienteams pflegt die Geschäftsführung auf der Personenseite – die Liste erscheint nur mit dem Recht", () => {
    const page = read("src/app/kompetenzen/team/page.tsx");
    expect(page).toMatch(/canArea\(actor, "teams\.line"\)\) \? await lineTeams\(actor\) : null/);
    expect(page).toMatch(/\{line && \(/);
    expect(read("src/app/actions.ts")).toMatch(/await setLineTeam\(actor, fdId\(fd, "teamId"\), isLine\)/);
  });

  it("die Doku führt die Kennzeichnung nicht mehr als offen", () => {
    expect(read("docs/kompetenzen-initialisierung.md")).not.toMatch(/Linie – nicht gebaut/);
  });
});

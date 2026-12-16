import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { loadActor, type Actor } from "@/modules/identity/actor";
import { academyEligible, academyFixture, exchangeStatus, fixtureClient, pushPending } from "@/modules/skills/academy";
import { applyCatalog, type CatalogPayload } from "@/modules/skills/catalog";
import { academyMembership, confirmPractice } from "@/modules/skills/persons";
import { PRIVACY_SECTIONS, PRIVACY_VERSION, ackPrivacy, ackedUserIds, privacyAckOf, privacyStatus, requireAck } from "@/modules/skills/privacy";
import { decideSuggestion, moveToSuccessor, selfView, setSelf } from "@/modules/skills/self";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten.
const u = () => Math.random().toString(36).slice(2, 8);
const oid = () => "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
const AM = "accountmeister";
const entry = (id: string, area: string, name: string, extra: Record<string, unknown> = {}) => ({ id, area, group: null, name: `${name} (fiktiv)`, description: null, scale: "LEVEL_4", anchors: null, tracksLastUsed: false, status: "VALID", successors: [], legacyRef: null, ...extra });
const CATALOG = { catalogVersion: "E173.1", entries: [entry("VK-0027", "CRAFT", "Anforderungen validieren"), entry("VK-0081", "TECHNOLOGY", "React"), entry("VK-0900", "TOOL", "Altwerkzeug", { status: "RETIRED", successors: ["VK-0901"] }), entry("VK-0901", "TOOL", "Neuwerkzeug")] } as unknown as CatalogPayload;

type World = Awaited<ReturnType<typeof world>>;
async function world() {
  const s = await ensureSeed();
  await applyCatalog(s.workspaceId, CATALOG);
  const [team, other] = await db.insert(schema.teams).values([{ workspaceId: s.workspaceId, key: `test:${u()}`, isLine: true, name: `Team A ${u()} (fiktiv)` }, { workspaceId: s.workspaceId, key: `test:${u()}`, isLine: true, name: `Team B ${u()} (fiktiv)` }]).returning();
  const mk = async (name: string, teamId: string, role: "LEITUNG" | "MITGLIED") => {
    const row = (await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `${u()}@verve.example`, displayName: `${name} ${u()} (fiktiv)`, externalSubject: oid() }).returning())[0]!;
    await db.insert(schema.teamMembers).values({ teamId, userId: row.id, role });
    return { row, actor: (await loadActor(row.id))! };
  };
  const entries = await db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, s.workspaceId) });
  const [sops] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `${u()}@verve.example`, displayName: `Sam Salesops ${u()} (fiktiv)` }).returning();
  await db.insert(schema.roleAssignments).values({ workspaceId: s.workspaceId, userId: sops!.id, role: "SALES_OPS" });
  return { ws: s.workspaceId, lead: await mk("Lea Leitung", team!.id, "LEITUNG"), otherLead: await mk("Ben Leitung", other!.id, "LEITUNG"), so: (await loadActor(sops!.id))!, ceo: await actorFor("clemens"), admin: await actorFor("admin"), member: () => mk("Nora Neu", team!.id, "MITGLIED"), e: (code: string) => entries.find((x) => x.code === code)!.id };
}

describe("e173 Datenschutzinformation bestätigen", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  beforeEach(() => {
    for (const m of [academyFixture.people, academyFixture.selfs, academyFixture.targets, academyFixture.confirmations, academyFixture.rejectPerson]) m.clear();
    academyFixture.failPut = false;
  });
  const push = (userId: string) => pushPending(w.ws, { userId, client: fixtureClient(), personSync: true, selfSource: AM, domains: "verve.example" });

  it("neu ist niemand bestätigt; bestätigen gilt mit Datum, ist wiederholbar und steht einmal im Protokoll", async () => {
    const p = await w.member();
    expect(await privacyStatus(p.actor)).toEqual({ acked: false, at: null, version: PRIVACY_VERSION });
    await expect(requireAck(p.actor)).rejects.toBeInstanceOf(ConflictError);
    await ackPrivacy(p.actor);
    const st = await privacyStatus(p.actor);
    expect(st).toMatchObject({ acked: true, version: PRIVACY_VERSION });
    expect(Date.now() - st.at!.getTime()).toBeLessThan(60_000);
    await ackPrivacy(p.actor);
    expect((await privacyStatus(p.actor)).at).toEqual(st.at);
    await expect(requireAck(p.actor)).resolves.toBeUndefined();
    const audit = await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, p.row.id), eq(schema.auditEvents.action, "skills.privacy_ack")) });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.changes).toEqual({ version: PRIVACY_VERSION, vorher: null });
  });

  it.each<[string, (w: World, p: { actor: Actor }, id: string) => Promise<unknown>]>([
    ["Stufe setzen", (w, p) => setSelf(p.actor, w.e("VK-0081"), "2", null, AM)],
    ["Stufe zurücknehmen", (w, p) => setSelf(p.actor, w.e("VK-0081"), null, null, AM)],
    ["Vorschlag übernehmen", (_w, p, id) => decideSuggestion(p.actor, id, "ACCEPT", null, AM)],
    ["Vorschlag verwerfen", (_w, p, id) => decideSuggestion(p.actor, id, "REJECT", null, AM)],
    ["auf Nachfolger umstellen", (w, p) => moveToSuccessor(p.actor, w.e("VK-0900"), AM)],
  ])("ohne Bestätigung keine Selbsteinschätzung: %s", async (_n, act) => {
    const p = await w.member();
    const [s] = await db.insert(schema.skillCvSuggestions).values({ workspaceId: w.ws, userId: p.row.id, entryId: w.e("VK-0027"), level: "1" }).returning();
    await expect(act(w, p, s!.id)).rejects.toThrow(/zuerst die Datenschutzinformation/);
    expect(await db.query.personSkillAssessments.findMany({ where: eq(schema.personSkillAssessments.userId, p.row.id) })).toHaveLength(0);
    expect((await db.query.skillCvSuggestions.findFirst({ where: eq(schema.skillCvSuggestions.id, s!.id) }))!.status).toBe("OPEN");
    // lesen darf die Person ihren Stand schon – die Seite zeigt bis zur Bestätigung ohnehin nur die Information
    expect((await selfView(p.actor)).suggestions).toHaveLength(1);
    await ackPrivacy(p.actor);
    await setSelf(p.actor, w.e("VK-0081"), "2", null, AM);
    expect(await db.query.personSkillAssessments.findMany({ where: eq(schema.personSkillAssessments.userId, p.row.id) })).toHaveLength(1);
  });

  it("vor der Bestätigung verlassen weder Name noch Mail den Accountmeister; danach geht die Person hinaus", async () => {
    const p = await w.member();
    await confirmPractice(w.lead.actor, p.row.id, w.e("VK-0027"), "2", "Anlass (fiktiv)");
    expect(await push(p.row.id)).toMatchObject({ gesendet: 0, wartetAufPerson: 1, fehler: 0 });
    expect(academyFixture.people.size + academyFixture.confirmations.size).toBe(0);
    expect(await db.query.skillOutbox.findFirst({ where: and(eq(schema.skillOutbox.userId, p.row.id), eq(schema.skillOutbox.kind, "PERSON")) })).toBeUndefined();
    const wire = () => JSON.stringify([[...academyFixture.people], [...academyFixture.targets], [...academyFixture.confirmations], [...academyFixture.selfs]]);
    expect(wire()).not.toContain(p.row.email);
    await ackPrivacy(p.actor);
    expect(await push(p.row.id)).toMatchObject({ gesendet: 2, wartetAufPerson: 0 });
    expect(academyFixture.people.get(p.row.externalSubject!)).toEqual({ email: p.row.email, name: p.row.displayName, academyRole: "learner", active: true });
    expect(academyFixture.confirmations.has(p.row.externalSubject!)).toBe(true);
  });

  it.each([[true, true, true], [true, false, false], [false, true, false]])("wer geht an die Academy: nimmt teil %s, bestätigt %s → %s", (participant, ack, want) => expect(academyEligible({ email: "a@verve.example", academyParticipant: participant, privacyAck: ack }, "verve.example")).toBe(want));

  it("neue Fassung des Textes: vor der Nutzung neu bestätigen – aber kein Konto in der Academy wird deshalb als ausgetreten gemeldet", async () => {
    const p = await w.member();
    await ackPrivacy(p.actor);
    await push(p.row.id);
    expect(academyFixture.people.get(p.row.externalSubject!)?.active).toBe(true);
    await db.update(schema.skillPrivacyAcks).set({ version: "2020-01" }).where(eq(schema.skillPrivacyAcks.userId, p.row.id));
    expect((await privacyStatus(p.actor)).acked).toBe(false);
    expect(await privacyAckOf(w.lead.actor, p.row.id)).toBeNull();
    await expect(setSelf(p.actor, w.e("VK-0081"), "2", null, AM)).rejects.toBeInstanceOf(ConflictError);
    expect((await ackedUserIds(w.ws)).has(p.row.id)).toBe(true);
    expect((await push(p.row.id)).gesendet).toBe(0);
    expect(academyFixture.people.get(p.row.externalSubject!)?.active).toBe(true);
    await ackPrivacy(p.actor);
    expect((await privacyStatus(p.actor)).acked).toBe(true);
    const audit = await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, p.row.id), eq(schema.auditEvents.action, "skills.privacy_ack")) });
    expect(audit.map((a) => (a.changes as { vorher: string | null }).vorher).sort()).toEqual(["2020-01", null].sort());
  });

  it("ob jemand bestätigt hat, sehen die Person, ihre Teamleitung und die Geschäftsführung – sonst niemand", async () => {
    const p = await w.member();
    await ackPrivacy(p.actor);
    for (const a of [p.actor, w.lead.actor, w.ceo]) expect(await privacyAckOf(a, p.row.id)).toBeInstanceOf(Date);
    for (const a of [w.otherLead.actor, w.so, w.admin]) await expect(privacyAckOf(a, p.row.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await academyMembership(w.lead.actor, p.row.id)).privacyAckAt).toBeInstanceOf(Date);
    const q = await w.member();
    expect((await academyMembership(w.lead.actor, q.row.id)).privacyAckAt).toBeNull();
  });

  it("der Stand des Austauschs nennt, wie viele noch nicht bestätigt haben – als Zahl, ohne Namen", async () => {
    const before = (await exchangeStatus(w.ceo)).withoutAck;
    const p = await w.member();
    expect((await exchangeStatus(w.ceo)).withoutAck).toBe(before + 1);
    await ackPrivacy(p.actor);
    const s = await exchangeStatus(w.admin);
    expect(s.withoutAck).toBe(before);
    expect(JSON.stringify(s)).not.toContain(p.row.displayName);
  });

  it("bestätigen kann jede Person nur für sich: die Dienste nehmen keine fremde Person entgegen", () => {
    const src = readFileSync(path.resolve(__dirname, "../src/modules/skills/privacy.ts"), "utf8");
    for (const fn of ["ackPrivacy", "requireAck", "privacyStatus"]) {
      const head = src.slice(src.indexOf(`export async function ${fn}(`), src.indexOf(")", src.indexOf(`export async function ${fn}(`)));
      expect(head, fn).toBe(`export async function ${fn}(actor: Actor`);
    }
  });

  it("der Text nennt, was das Programm tut: Löschfrist sechs Wochen, was an die Academy geht und was nie", () => {
    const text = PRIVACY_SECTIONS.map((s) => `${s.title} ${s.text}`).join(" ");
    expect(text).toMatch(/sechs Wochen/);
    for (const sent of ["Namen", "dienstliche Mailadresse", "Zielstufen", "Praxisbestätigungen", "Selbsteinschätzungen"]) expect(text).toContain(sent);
    for (const never of ["dein Team", "wer dich bestätigt hat", "Inhalte deines CV", "Ratecard-Level", "Gehalt"]) expect(text).toContain(never);
    // e174: der KI-Dienst wird genannt – wann er liest, womit nicht, und dass der CV nie an die Academy geht
    for (const s of ["Langdock", "ohne Kontaktdaten", "höchstens auf Stufe 2", "Projekt- und Kundenangaben im CV sieht der KI-Dienst", "An die Academy geht dein CV nie"]) expect(text).toContain(s);
    expect(PRIVACY_VERSION).toMatch(/^\d{4}-\d{2}(\.\d+)?$/);
  });

  it("der Bereich zeigt bis zur Bestätigung nur die Information – die Sperre sitzt im gemeinsamen Rahmen aller Seiten", () => {
    const layout = readFileSync(path.resolve(__dirname, "../src/app/kompetenzen/layout.tsx"), "utf8");
    expect(layout).toMatch(/privacyStatus\(actor\)/);
    expect(layout).toContain("if (status.acked) return <>{children}</>;");
    // schlägt das Lesen des Stands fehl, darf der Bereich nicht einfach aufgehen
    expect(layout).not.toContain("privacyStatus(actor).catch");
  });
});

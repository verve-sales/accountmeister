import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { accountPicture, pictureText } from "@/modules/picture/service";
import { buildContextText, resolveContext } from "@/modules/assistant/service";
import { developmentOverview, proposeDevelopment } from "@/modules/development/service";
import { createOpportunity } from "@/modules/opportunities/service";
import { candidates } from "@/modules/asks/service";
import { actorFor, ensureSeed } from "./helpers";

/** e91: das Kundenbild – ein Gesamtbild je Kunde, das alle KI-Funktionen lesen. */
describe("e91 Kundenbild", () => {
  const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

  it("führt Fakten, Aussagen mit Urheber und Alter, Einschätzungen und Aufgaben zusammen – ohne Vertrauliches", async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const gf = await actorFor("clemens");
    const tag = stamp();
    await db.insert(schema.signals).values({ workspaceId: s.workspaceId, setupId: s.setupId, observation: `Kunde plant eine Umstrukturierung im Einkauf ${tag} (fiktiv).`, createdBy: david.userId });
    await db.insert(schema.confidentialNotes).values({ workspaceId: s.workspaceId, setupId: s.setupId, body: `Vertraulich ${tag}`, audienceUserIds: [gf.userId], createdBy: gf.userId });
    const p = await accountPicture(gf, s.accountId);
    const said = p.items.find((i) => i.layer === "AUSSAGE" && i.text.includes(tag));
    expect(said).toBeTruthy();
    expect([said!.source, said!.who, said!.ageDays]).toEqual(["Beobachtung", david.displayName, 0]);
    expect(p.counts.FAKT).toBeGreaterThan(0);
    expect(p.lastStatementAt).toBe(new Date().toISOString().slice(0, 10));
    const text = pictureText(p);
    expect(text).toContain("=== KUNDENBILD");
    expect(text).toContain(tag);
    expect(JSON.stringify(p)).not.toContain(`Vertraulich ${tag}`);
    // keine Einkaufssätze: die Seed-Perioden haben EK 640/820 – im Bild steht kein Satz
    expect(text).not.toMatch(/\bEK\b|Einkaufssatz|640|820/);
  });

  it("alle KI-Funktionen mit Kundenbezug bekommen das Kundenbild als Kontext", async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const ctx = await buildContextText(david, await resolveContext(david, { type: "SETUP", id: s.setupId }));
    expect(ctx).toContain("=== KUNDENBILD");
  });

  it("Kundenentwicklung schlägt nichts vor, wofür schon eine offene Aufgabe besteht; Beleg nennt die Quelle", async () => {
    process.env.AI_PROVIDER = "test";
    resetConfigCacheForTests();
    const s = await ensureSeed();
    const david = await actorFor("david");
    const gf = await actorFor("clemens");
    const covered = await createOpportunity(david, { setupId: s.setupId, title: `Abgedeckt ${stamp()}`, needDescription: "Bedarf mit offener Aufgabe, fiktiv.", kind: "FREELANCER_EXPERTE" });
    const free = await createOpportunity(david, { setupId: s.setupId, title: `Frei ${stamp()}`, needDescription: "Bedarf ohne Aufgabe, fiktiv.", kind: "FREELANCER_EXPERTE" });
    for (const o of [covered, free]) await db.update(schema.opportunities).set({ createdAt: new Date(Date.now() - 25 * 86400000) }).where(eq(schema.opportunities.id, o.id));
    await db.insert(schema.actions).values({ workspaceId: s.workspaceId, setupId: s.setupId, opportunityId: covered.id, title: "Bedarfsträger anrufen", ownerUserId: david.userId, status: "ANGENOMMEN", createdBy: david.userId });
    const r = await proposeDevelopment(gf, { accountId: s.accountId });
    expect(r.created).toBeGreaterThan(0);
    const open = (await developmentOverview(gf)).open.filter((m) => m.batchId === r.batchId);
    expect(open.some((m) => m.title.includes(covered.title))).toBe(false);
    const mine = open.find((m) => m.title.includes(free.title));
    if (mine) expect(mine.evidence.startsWith("Chance: ")).toBe(true);
    expect(open.every((m) => /^[^:]{3,60}: /.test(m.evidence))).toBe(true);
  });

  it("Wochenfragen fragen nicht nach dem Stand einer Chance, zu der gerade etwas dokumentiert wurde", async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const known = await createOpportunity(david, { setupId: s.setupId, title: `Bekannt ${stamp()}`, needDescription: "Bedarf mit frischer Beobachtung, fiktiv.", kind: "FREELANCER_EXPERTE" });
    const unknown = await createOpportunity(david, { setupId: s.setupId, title: `Unbekannt ${stamp()}`, needDescription: "Bedarf ohne Beobachtung, fiktiv.", kind: "FREELANCER_EXPERTE" });
    for (const o of [known, unknown]) await db.update(schema.opportunities).set({ createdAt: new Date(Date.now() - 30 * 86400000) }).where(eq(schema.opportunities.id, o.id));
    await db.insert(schema.signals).values({ workspaceId: s.workspaceId, setupId: s.setupId, opportunityId: known.id, observation: "Kunde hat gestern das Budget freigegeben (fiktiv).", createdBy: david.userId });
    const c = await candidates(s.workspaceId);
    expect(c.some((x) => x.kind === "CHANCE_STAND" && x.subjectId === unknown.id)).toBe(true);
    expect(c.some((x) => x.kind === "CHANCE_STAND" && x.subjectId === known.id)).toBe(false);
  });
});

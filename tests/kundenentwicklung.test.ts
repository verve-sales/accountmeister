import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { ForbiddenError } from "@/lib/errors";
import { decideMove, developmentOverview, experience, learnedFactor, proposeDevelopment, type Experience } from "@/modules/development/service";
import { createOpportunity } from "@/modules/opportunities/service";
import { actorFor, ensureSeed } from "./helpers";

/** e89: KI-Vorschläge zur Kundenentwicklung – anstoßen, prüfen, zuweisen, und daraus lernen. */
describe("e89 Kundenentwicklung", () => {
  const prepare = async () => {
    process.env.AI_PROVIDER = "test";
    resetConfigCacheForTests();
    const s = await ensureSeed();
    const david = await actorFor("david");
    // eine Chance, die seit drei Wochen steht – ein sicherer Ansatzpunkt im Lagebild
    const opp = await createOpportunity(david, { setupId: s.setupId, title: `Entwicklung ${Date.now().toString(36)}`, needDescription: "Bedarf für die Kundenentwicklung, fiktiv.", kind: "FREELANCER_EXPERTE" });
    await db.update(schema.opportunities).set({ createdAt: new Date(Date.now() - 21 * 86400000) }).where(eq(schema.opportunities.id, opp.id));
    return { s, david, opp };
  };

  it("die Geschäftsführung stößt Vorschläge an, weist einen zu und verwirft einen – der BD bekommt eine Aufgabe", async () => {
    const { s, david, opp } = await prepare();
    const gf = await actorFor("clemens");
    const r = await proposeDevelopment(gf, { accountId: s.accountId });
    expect(r.created).toBeGreaterThan(0);
    expect(r.source).toBe("KI");
    const open = (await developmentOverview(gf)).open.filter((m) => m.batchId === r.batchId);
    expect(open.length).toBe(r.created);
    const chance = open.find((m) => m.title.includes(opp.title));
    expect(chance?.category).toBe("CHANCE");
    expect(chance!.evidence).toContain("seit 21 Tagen");
    // zuweisen, mit geändertem Text
    const done = await decideMove(gf, { moveId: chance!.id, decision: "ZUWEISEN", title: "Bedarfsträger anrufen und Bestätigung holen", forUserId: david.userId });
    expect([done.status, done.edited]).toEqual(["ZUGEWIESEN", true]);
    const action = await db.query.actions.findFirst({ where: eq(schema.actions.id, done.actionId!) });
    expect([action!.ownerUserId, action!.status, action!.title]).toEqual([david.userId, "ANGENOMMEN", "Bedarfsträger anrufen und Bestätigung holen"]);
    expect(action!.agreement).toContain("Aus der Kundenentwicklung");
    // verwerfen mit Grund – fließt in die Erfahrung
    const other = open.find((m) => m.id !== chance!.id);
    if (other) {
      const rej = await decideMove(gf, { moveId: other.id, decision: "VERWERFEN", reason: "Schon erledigt" });
      expect(rej.status).toBe("VERWORFEN");
      const exp = await experience(gf.workspaceId);
      expect(exp.find((e) => e.category === other.category)?.reasons).toContain("Schon erledigt");
    }
    // ein neuer Lauf ersetzt nur Offenes
    await proposeDevelopment(gf, { accountId: s.accountId });
    const kept = await db.query.aiMoves.findFirst({ where: and(eq(schema.aiMoves.id, chance!.id), eq(schema.aiMoves.status, "ZUGEWIESEN")) });
    expect(kept).toBeTruthy();
  });

  it("der BD stößt keine Vorschläge an und weist nichts zu; kein Einkaufssatz im Lagebild", async () => {
    const { s, david } = await prepare();
    await expect(proposeDevelopment(david, { accountId: s.accountId })).rejects.toBeInstanceOf(ForbiddenError);
    const gf = await actorFor("clemens");
    await proposeDevelopment(gf, { bdUserId: david.userId });
    const open = (await developmentOverview(gf)).open;
    expect(open.length).toBeGreaterThan(0);
    expect(open.every((m) => m.forUserId === david.userId)).toBe(true);
    expect(open.map((m) => `${m.why} ${m.evidence} ${m.title}`).join(" ")).not.toMatch(/\bEK\b|Einkaufssatz/);
    await expect(decideMove(david, { moveId: open[0]!.id, decision: "ZUWEISEN" })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("gelernt: meist Verworfenes rückt nach hinten, Erledigtes nach vorn; unter vier Fällen bleibt es neutral", () => {
    const exp: Experience = [
      { category: "ANSPRECHPARTNER", assigned: 1, rejected: 7, done: 0, reasons: ["Nicht relevant"] },
      { category: "VERLAENGERUNG", assigned: 6, rejected: 0, done: 5, reasons: [] },
      { category: "AUSBAU", assigned: 1, rejected: 1, done: 0, reasons: [] },
    ];
    expect(learnedFactor(exp, "ANSPRECHPARTNER")).toBeLessThan(0.7);
    expect(learnedFactor(exp, "VERLAENGERUNG")).toBeGreaterThan(1.2);
    expect(learnedFactor(exp, "AUSBAU")).toBe(1);
    expect(learnedFactor(exp, "KONTAKT")).toBe(1);
  });
});

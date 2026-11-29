import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { answerAsk, ensureWeeklyAsks, knowledgeFor, MAX_ASKS, myAsks, participationReport, remind, weekLabel, weekStartOf } from "@/modules/asks/service";
import { createOpportunity } from "@/modules/opportunities/service";
import { actorFor, ensureSeed } from "./helpers";

/** e90: Wochenfragen – gezielt fragen, Antworten am Kunden, Teilnahme für die Geschäftsführung. */
describe("e90 Wochenfragen", () => {
  it("Woche: Montag als Beginn, Kalenderwoche als Name", () => {
    expect(weekStartOf("2026-11-29")).toBe("2026-11-23");
    expect(weekStartOf("2026-11-30")).toBe("2026-11-30");
    expect(weekLabel("2026-11-30")).toBe("KW 49");
  });

  it("fragt den BD nach einer hängenden Chance, höchstens drei Fragen; die Antwort steht am Kunden; die GF sieht die Teilnahme", async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const gf = await actorFor("clemens");
    const opp = await createOpportunity(david, { setupId: s.setupId, title: `Wochenfrage ${Date.now().toString(36)}`, needDescription: "Bedarf für die Wochenfragen, fiktiv.", kind: "FREELANCER_EXPERTE" });
    await db.update(schema.opportunities).set({ createdAt: new Date(Date.now() - 30 * 86400000) }).where(eq(schema.opportunities.id, opp.id));
    // eigene, ferne Woche – unabhängig von anderen Tests
    const day = `2031-${String(1 + Math.floor(Math.random() * 9)).padStart(2, "0")}-1${Math.floor(Math.random() * 9)}`;
    const week = weekStartOf(day);
    await db.delete(schema.knowledgeAsks).where(eq(schema.knowledgeAsks.weekStart, week));
    await ensureWeeklyAsks(s.workspaceId, day, { force: true });
    const mine = await myAsks(david, day);
    expect(mine.total).toBeGreaterThan(0);
    expect(mine.total).toBeLessThanOrEqual(MAX_ASKS);
    expect(mine.open.every((a) => a.why.length > 10)).toBe(true);
    // ein zweiter Lauf in derselben Woche stellt nichts doppelt
    const again = await ensureWeeklyAsks(s.workspaceId, day, { force: true });
    expect((await myAsks(david, day)).total).toBe(mine.total);
    expect(again.week).toBe(week);

    const ask = mine.open[0]!;
    await expect(answerAsk(gf, { askId: ask.id, answer: "Kommt voran" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(answerAsk(david, { askId: ask.id, answer: "" })).rejects.toBeInstanceOf(ValidationError);
    const done = await answerAsk(david, { askId: ask.id, answer: ask.choices[0] ?? "Frau Beispiel, Leiterin Einkauf" });
    expect(done.status).toBe("BEANTWORTET");
    const told = await knowledgeFor([ask.accountId]);
    expect(told.some((k) => k.question === ask.question && k.who === david.displayName)).toBe(true);
    if (mine.open[1]) expect((await answerAsk(david, { askId: mine.open[1].id, skip: "1" })).status).toBe("UEBERSPRUNGEN");

    // Bericht: nur Geschäftsführung; David hat mitgemacht
    await expect(participationReport(david, 4, day)).rejects.toBeInstanceOf(ForbiddenError);
    const rep = await participationReport(gf, 4, day);
    const row = rep.rows.find((r) => r.userId === david.userId)!;
    expect(row.answered).toBeGreaterThanOrEqual(1);
    expect(row.asked).toBe(row.answered + row.skipped + row.open);
    expect(rep.weeks[0]!.peopleReacted).toBeGreaterThanOrEqual(1);

    // Erinnern: nur wenn noch etwas offen ist, höchstens einmal am Tag, nur in der Anwendung
    if (row.thisWeekOpen > 0) {
      const r = await remind(gf, david.userId, day);
      expect(r.open).toBe(row.thisWeekOpen);
      await expect(remind(gf, david.userId, day)).rejects.toBeInstanceOf(ValidationError);
      const note = await db.query.notifications.findFirst({ where: and(eq(schema.notifications.userId, david.userId), eq(schema.notifications.actorUserId, gf.userId), eq(schema.notifications.link, "/start#fragen")) });
      expect(note?.emailState).toBe("NONE");
    }
    await db.delete(schema.knowledgeAsks).where(eq(schema.knowledgeAsks.weekStart, week));
  });
});

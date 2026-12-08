import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { ForbiddenError } from "@/lib/errors";
import { createOpportunity } from "@/modules/opportunities/service";
import { quickFill } from "@/modules/staffing/service";
import { canSeeGfReport, gfReport } from "@/modules/reporting/gf";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { actorFor, ensureSeed } from "./helpers";

const u = () => Math.random().toString(36).slice(2, 8);

describe("e151: Auswertung mit Marge nur für die Geschäftsführung", () => {
  it("R01: nur die Geschäftsführung – Principal, BD und Verwaltung nicht", async () => {
    expect(canSeeGfReport(await actorFor("clemens"))).toBe(true);
    for (const k of ["petra", "david", "admin", "nina", "lars"] as const) {
      const a = await actorFor(k);
      expect(canSeeGfReport(a)).toBe(false);
      await expect(gfReport(a)).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it("R02: Marge = Verkauf − Einkauf je Monat, nur für Freelancer mit Einkaufssatz; Aufruf wird protokolliert", async () => {
    process.env.FEATURE_BESETZUNG = "true";
    resetConfigCacheForTests();
    const s = await ensureSeed();
    const david = await actorFor("david");
    const ceo = await actorFor("clemens");
    const before = await gfReport(ceo);
    const opp = await createOpportunity(david, { setupId: s.setupId, title: `Marge ${u()}`, needDescription: "Einsatz für die Auswertung (fiktiv).", kind: "FREELANCER_EXPERTE" });
    const q = await quickFill(david, opp.id, { title: "Analyst:in", resourceKind: "FREELANCER", newName: `Mia Marge ${u()} (fiktiv)`, ekRate: "600", vkRate: "900", desiredStart: plusDaysIso(todayIso(), -10), plannedEnd: plusDaysIso(todayIso(), 20) });
    await db.update(schema.engagements).set({ status: "AKTIV" }).where(eq(schema.engagements.id, q.engagement.id));
    const p = (await db.query.engagementPeriods.findMany({ where: eq(schema.engagementPeriods.engagementId, q.engagement.id) }))[0]!;
    const f = p.rateUnit === "STUNDE" ? 8 : 1;
    const after = await gfReport(ceo);
    expect(after.totals.revenue - before.totals.revenue).toBe(Number(p.vk) * f * 20);
    expect(after.totals.margin - before.totals.margin).toBe((Number(p.vk) - Number(p.ek)) * f * 20);
    // läuft in den nächsten beiden Monaten ohne Entscheidung aus
    expect(after.months.slice(0, 2).reduce((n, m) => n + m.undecided, 0)).toBeGreaterThan(before.months.slice(0, 2).reduce((n, m) => n + m.undecided, 0));
    const audit = await db.query.auditEvents.findFirst({ where: eq(schema.auditEvents.action, "report.gf_viewed") });
    expect(audit).toBeTruthy();
  });
});

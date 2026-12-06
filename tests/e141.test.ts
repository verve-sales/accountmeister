import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { createOpportunity } from "@/modules/opportunities/service";
import { quickFill } from "@/modules/staffing/service";
import { asgOverview } from "@/modules/assignments/service";
import { bdComparison } from "@/modules/portfolio/service";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { actorFor, ensureSeed } from "./helpers";

const u = () => Math.random().toString(36).slice(2, 8);

describe("e141: eine Definition je Kennzahl", () => {
  it("W01: überfälliger Freelancer-Check-in zählt, auch wenn der Kunden-Check-in früher fällig ist", async () => {
    process.env.FEATURE_BESETZUNG = "true";
    resetConfigCacheForTests();
    const s = await ensureSeed();
    const david = await actorFor("david");
    const ceo = await actorFor("clemens");
    const opp = await createOpportunity(david, { setupId: s.setupId, title: `Check-in ${u()}`, needDescription: "Zwei überfällige Check-ins (fiktiv).", kind: "FREELANCER_EXPERTE" });
    const q = await quickFill(david, opp.id, { title: "Analyst:in", resourceKind: "FREELANCER", newName: `Carla Check ${u()} (fiktiv)`, ekRate: "600", vkRate: "900", desiredStart: plusDaysIso(todayIso(), -40), plannedEnd: plusDaysIso(todayIso(), 90) });
    await db.update(schema.engagements).set({ status: "AKTIV" }).where(eq(schema.engagements.id, q.engagement.id));
    await db.delete(schema.checkins).where(eq(schema.checkins.engagementId, q.engagement.id));
    const base = { workspaceId: q.engagement.workspaceId, engagementId: q.engagement.id, ownerUserId: david.userId, createdBy: david.userId, status: "FAELLIG" };
    await db.insert(schema.checkins).values([
      { ...base, side: "KUNDE", dueDate: plusDaysIso(todayIso(), -20) },
      { ...base, side: "FREELANCER", dueDate: plusDaysIso(todayIso(), -10) },
    ]);
    const o = await asgOverview(ceo);
    const mine = o.tasks.filter((t) => t.kind === "CHECKIN" && t.engagementId === q.engagement.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.overdue).toBe(true);
    expect(o.kpis.checkinsOverdue).toBeGreaterThanOrEqual(1);
  });

  it("W02: BD-Vergleich zählt Chancen mit laufendem Einsatz nicht in die gewichtete Pipeline", async () => {
    process.env.FEATURE_BESETZUNG = "true";
    resetConfigCacheForTests();
    const s = await ensureSeed();
    const david = await actorFor("david");
    const ceo = await actorFor("clemens");
    const sum = async () => (await bdComparison(ceo)).reduce((n, r) => n + r.pipelineWeighted, 0);
    const opp = await createOpportunity(david, { setupId: s.setupId, title: `Pipeline ${u()}`, needDescription: "Erst offen, dann läuft der Einsatz (fiktiv).", kind: "FREELANCER_EXPERTE" });
    const q = await quickFill(david, opp.id, { title: "Berater:in", resourceKind: "FREELANCER", newName: `Paul Pipeline ${u()} (fiktiv)`, ekRate: "600", vkRate: "1000", desiredStart: plusDaysIso(todayIso(), -3), plannedEnd: plusDaysIso(todayIso(), 60) });
    await db.update(schema.opportunities).set({ status: "AUSWAHL_BESTELLUNG" }).where(eq(schema.opportunities.id, opp.id));
    await db.update(schema.engagements).set({ status: "ABGEBROCHEN" }).where(eq(schema.engagements.id, q.engagement.id));
    const ohneEinsatz = await sum();
    await db.update(schema.engagements).set({ status: "AKTIV" }).where(eq(schema.engagements.id, q.engagement.id));
    const mitEinsatz = await sum();
    expect(mitEinsatz).toBeLessThan(ohneEinsatz);
  });
});

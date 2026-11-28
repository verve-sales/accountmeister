import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { changeActionStatus, undoActionDone } from "@/modules/actions/service";
import { actorFor, ensureSeed } from "./helpers";

describe("e81 Rückgängig nach Erledigt", () => {
  it("nimmt eine eben erledigte Aufgabe zurück; nach 15 Minuten und für Fremde nicht", async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const [a] = await db.insert(schema.actions).values({ workspaceId: s.workspaceId, setupId: s.setupId, title: "Rückruf vereinbaren (fiktiv)", ownerUserId: david.userId, status: "ANGENOMMEN", createdBy: david.userId }).returning();
    const done = await changeActionStatus(david, a!.id, { status: "ERLEDIGT", version: a!.version, result: "" });
    expect(done.status).toBe("ERLEDIGT");
    await expect(undoActionDone(await actorFor("lars"), a!.id)).rejects.toThrow();
    const back = await undoActionDone(david, a!.id);
    expect(back.status).toBe("ANGENOMMEN");
    await expect(undoActionDone(david, a!.id)).rejects.toThrow(/nicht \(mehr\) erledigt/);
    const again = await changeActionStatus(david, a!.id, { status: "ERLEDIGT", version: back.version, result: "" });
    await db.update(schema.actions).set({ updatedAt: new Date(Date.now() - 16 * 60 * 1000) }).where(eq(schema.actions.id, again.id));
    await expect(undoActionDone(david, a!.id)).rejects.toThrow(/15 Minuten/);
  });
});

describe("e82 Ausblick und Ziele", () => {
  it("Ziele speichert nur GF; Ausblick liefert sechs Monate und die gewichtete Pipeline", async () => {
    await ensureSeed();
    const { saveTargets, loadTargets } = await import("@/modules/settings/targets");
    const { buildGfOverview, STAGE_WEIGHT } = await import("@/modules/overview/gf");
    const gf = await actorFor("clemens");
    await expect(saveTargets(await actorFor("david"), { revenueMonth: "1" })).rejects.toThrow(/Geschäftsführung/);
    await saveTargets(gf, { revenueMonth: "250.000", heads: "15" });
    expect(await loadTargets(gf.workspaceId)).toEqual({ revenueMonth: 250000, heads: 15 });
    const o = await buildGfOverview(gf);
    expect(o.outlook).toHaveLength(6);
    expect(o.targets).toEqual({ revenueMonth: 250000, heads: 15 });
    const expected = Math.round(o.pipeline.reduce((s, p) => s + (p.vkPerDay ?? 0) * (STAGE_WEIGHT[p.status] ?? 0), 0));
    expect(o.kpis.pipelineWeighted).toBe(expected);
    expect(o.outlook!.every((m) => m.secured >= 0 && m.open >= 0 && m.weighted >= 0)).toBe(true);
    await saveTargets(gf, { revenueMonth: "", heads: "" });
    expect(await loadTargets(gf.workspaceId)).toEqual({ revenueMonth: null, heads: null });
  });
});

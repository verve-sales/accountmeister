import { describe, expect, it } from "vitest";
import { boardData } from "@/modules/opportunities/board";
import { buildGfOverview } from "@/modules/overview/gf";
import { peek } from "@/modules/peek/service";
import { computeHealthFor } from "@/modules/health/service";
import { countWorkload } from "@/lib/workload";
import { sinceLabel } from "@/lib/since";
import { createOpportunity } from "@/modules/opportunities/service";
import { actorFor, ensureSeed } from "./helpers";

/** e84: Dieselbe Chance und derselbe Kunde zeigen an jeder Stelle dieselben Werte. */
describe("e84 eine Quelle für Alter, nächsten Schritt und Health", () => {
  it("Board, GF-Start und Kurzansicht stimmen je Chance überein", async () => {
    const s = await ensureSeed();
    const gf = await actorFor("clemens");
    await createOpportunity(await actorFor("david"), { setupId: s.setupId, title: `Eine Quelle ${Date.now().toString(36)}`, needDescription: "Testbedarf für den Abgleich der Ansichten.", kind: "FREELANCER_EXPERTE" });
    const board = await boardData(gf);
    const o = await buildGfOverview(gf);
    expect(o.pipeline.length).toBeGreaterThan(0);
    let checked = 0;
    for (const p of o.pipeline) {
      const b = board.find((c) => c.id === p.opportunityId);
      if (!b) continue;
      expect([p.opportunityId, p.daysInStage, p.stageStep]).toEqual([b.id, b.daysInStage, b.next]);
      if (checked < 3) {
        const k = await peek(gf, "bedarfe", b.id);
        expect(k.facts.find(([label]) => label === "In dieser Stufe")?.[1]).toBe(sinceLabel(b.daysInStage));
        if (b.next) expect(k.next ?? "").toContain(b.next);
      }
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
    // e88: Chancen mit laufendem Einsatz zählen nicht noch einmal als Pipeline
    expect(o.kpis.pipelinePerDay).toBe(o.pipeline.filter((p) => !p.stageLag).reduce((n, p) => n + (p.vkPerDay ?? 0), 0));
    expect(o.kpis.pipelineCount + (o.kpis.pipelineRunning ?? 0)).toBe(o.pipeline.length);
  });

  it("Kurzansicht eines Kunden zeigt den berechneten Health-Wert der Liste", async () => {
    const s = await ensureSeed();
    const gf = await actorFor("clemens");
    const k = await peek(gf, "kunden", s.accountId);
    const h = (await computeHealthFor([{ id: s.accountId, name: k.title }]))[0]!;
    expect(k.status).toBe(h.score != null ? `Health ${h.score}` : null);
  });

  it("Arbeitsvorrat: Summe ist die Summe der Teile", () => {
    const w = countWorkload({ renewalCards: [{ forMe: true, mode: "ENTSCHEIDEN" }, { forMe: true, mode: "ANSTOSSEN" }, { forMe: false, mode: "ENTSCHEIDEN" }], openIncoming: 1, supportAsked: 0, supportAccepted: 2, reviewItems: 0, assigned: 3, checkins: 8, actions: 14 });
    expect([w.decide, w.checkins, w.tasks, w.renewals, w.total]).toEqual([2, 8, 19, 1, 30]);
    expect(w.parts.reduce((n, p) => n + p.n, 0)).toBe(w.total);
    // e86: Vorschläge stehen daneben, Kunde und Freelancer derselben Person sind ein Check-in-Gespräch
    const b = countWorkload({ renewalCards: [], openIncoming: 0, supportAsked: 0, supportAccepted: 0, reviewItems: 0, assigned: 0, checkins: 8, checkinPeople: 4, actions: 14, suggested: 10 });
    expect([b.checkins, b.tasks, b.total, b.suggested]).toEqual([4, 4, 8, 10]);
    expect(b.parts.filter((p) => !p.extra).reduce((n, p) => n + p.n, 0)).toBe(b.total);
  });
});

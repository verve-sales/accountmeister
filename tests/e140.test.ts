import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { createOpportunity, catchUpCommission } from "@/modules/opportunities/service";
import { quickFill } from "@/modules/staffing/service";
import { bdComparison } from "@/modules/portfolio/service";
import { parseRateCard, rateCardTextFromFile } from "@/modules/ratecard/service";
import { STAGE_WEIGHT } from "@/lib/stages";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { actorFor, ensureSeed } from "./helpers";

function env() {
  process.env.FEATURE_BESETZUNG = "true";
  resetConfigCacheForTests();
}
const u = () => Math.random().toString(36).slice(2, 8);

describe("e140: Beauftragung nachziehen, BD-Vergleich, Ratecard als Datei", () => {
  it("E01: Beauftragung nachziehen – nur mit laufendem Einsatz; danach steht die Chance auf „beauftragt“", async () => {
    env();
    const s = await ensureSeed();
    const david = await actorFor("david");
    const ohne = await createOpportunity(david, { setupId: s.setupId, title: `Ohne Einsatz ${u()}`, needDescription: "Chance ohne laufenden Einsatz (fiktiv).", kind: "FREELANCER_EXPERTE" });
    await expect(catchUpCommission(david, ohne.id)).rejects.toBeInstanceOf(ValidationError);
    const opp = await createOpportunity(david, { setupId: s.setupId, title: `Nachziehen ${u()}`, needDescription: "Einsatz läuft schon (fiktiv).", kind: "FREELANCER_EXPERTE" });
    const q = await quickFill(david, opp.id, { title: "Tester:in", resourceKind: "FREELANCER", newName: `Nora Nach ${u()} (fiktiv)`, ekRate: "600", vkRate: "900", desiredStart: plusDaysIso(todayIso(), -5), plannedEnd: plusDaysIso(todayIso(), 60) });
    await db.update(schema.engagements).set({ status: "AKTIV" }).where(eq(schema.engagements.id, q.engagement.id));
    const before = (await db.query.opportunities.findFirst({ where: eq(schema.opportunities.id, opp.id) }))!;
    if (before.status === "BEAUFTRAGT") return; // je nach Besetzungsweg schon beauftragt
    await catchUpCommission(david, opp.id);
    expect((await db.query.opportunities.findFirst({ where: eq(schema.opportunities.id, opp.id) }))!.status).toBe("BEAUFTRAGT");
  });

  it("E02: BD-Vergleich – Principal und GF ja, BD nein; Health-Verteilung zählt jeden Kunden genau einmal", async () => {
    await expect(bdComparison(await actorFor("david"))).rejects.toBeInstanceOf(ForbiddenError);
    const rows = await bdComparison(await actorFor("clemens"));
    for (const r of rows) expect(r.health.red + r.health.yellow + r.health.green + r.health.unknown).toBe(r.accounts);
    expect(STAGE_WEIGHT.AUSWAHL_BESTELLUNG).toBe(0.9);
  });

  it("E03: Ratecard aus CSV oder Text ergibt dieselben Level wie das Einfügen aus Excel", async () => {
    const csv = "Level;Satz/h;Stufe;Ratecard Tag;Ratecard h;Zielgehalt\n1;50;Junior (fiktiv);800;100;60000\n2a;60;Professional (fiktiv);960;120;70000";
    const fromCsv = parseRateCard(await rateCardTextFromFile("ratecard.csv", Buffer.from(csv)));
    expect(fromCsv.map((l) => l.code)).toEqual(["1", "2a"]);
    expect(fromCsv[1]!.dayRate).toBe(960);
    const tsv = csv.replace(/;/g, "\t");
    expect(parseRateCard(await rateCardTextFromFile("ratecard.txt", Buffer.from(tsv)))).toEqual(fromCsv);
  });
});

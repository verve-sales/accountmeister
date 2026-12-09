import { describe, expect, it } from "vitest";
import { bestEngagementFor, scoreEngagement, type BestandCandidate, type BestandDoc } from "@/modules/o2o/bestand";

const doc: BestandDoc = { start: "2026-10-10", end: "2026-12-31", rate: 1120, orderNumber: "60M2000000001", personName: "Lena Probst", freelancerId: null, internalUserId: null, accountIds: ["kunde"] };
const eng = (over: Partial<BestandCandidate>): BestandCandidate => ({ id: "e1", accountId: "kunde", start: "2026-10-10", end: "2026-12-31", orderReference: null, freelancerId: null, internalUserId: null, personName: "Lena Probst (fiktiv)", title: "Business Analyse – Lena Probst (fiktiv)", vk: 1120, ...over });

describe("e157 Bestellung zu einem bestehenden Einsatz", () => {
  it("B01: gleicher Start – der von Hand angelegte Einsatz wird gefunden, auch ohne erkannte Person im System", () => {
    const m = bestEngagementFor(doc, [eng({}), eng({ id: "e2", personName: "Otto Anders (fiktiv)", title: "Architektur – Otto Anders", start: "2026-07-01", vk: 990 })]);
    expect(m?.id).toBe("e1");
    expect(m?.reasons).toEqual(expect.arrayContaining(["Name der Person passt", "gleicher Start", "gleicher Tagessatz", "gleicher Kunde"]));
  });
  it("B02: zwei gleich gute Einsätze – kein Vorschlag, die Wahl bleibt beim Menschen", () => {
    expect(bestEngagementFor(doc, [eng({}), eng({ id: "e2" })])).toBeNull();
  });
  it("B03: nur der Kunde passt – kein Vorschlag", () => {
    expect(bestEngagementFor(doc, [eng({ personName: "Otto Anders (fiktiv)", title: "Architektur", start: "2026-05-01", end: "2026-09-30", vk: 900 })])).toBeNull();
  });
  it("B04: gleiche Bestellnummer entscheidet", () => {
    const m = bestEngagementFor(doc, [eng({ id: "a", orderReference: "60M 2000000001", personName: null, title: "Einsatz", start: "2026-09-01", end: null, vk: null }), eng({ id: "b" })]);
    expect(m).toBeNull(); // beide stark: Nummer gegen Person/Zeitraum – lieber fragen
    expect(scoreEngagement(doc, eng({ orderReference: "60M2000000001" })).score).toBeGreaterThan(scoreEngagement(doc, eng({})).score);
  });
  it("B05: ohne Person zählt es nur bei gleichem Kunden, gleichem Start und einem weiteren Merkmal", () => {
    const d = { ...doc, personName: null, orderNumber: null };
    expect(bestEngagementFor(d, [eng({ personName: null, title: "Einsatz" })])?.id).toBe("e1");
    expect(bestEngagementFor(d, [eng({ personName: null, title: "Einsatz", accountId: "anderer" })])).toBeNull();
  });
});

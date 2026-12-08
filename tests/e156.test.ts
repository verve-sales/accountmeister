import { describe, expect, it } from "vitest";
import { detectOfferNumber, detectPerson } from "@/modules/o2o/parse";

describe("e156 Person aus dem Dokument", () => {
  it("P01: das Etikett der nächsten Zeile gehört nicht zum Namen", () => {
    const text = "Rolle: Testmanagerin Schadenportal\nBeraterin: Frau Pia Probe\nZeitraum: 01.02.2027 bis 30.06.2027";
    expect(detectPerson(text, [])?.value).toBe("Pia Probe");
  });
  it("P02: Name und Folgetext in einer Zeile bleiben wie bisher", () => {
    expect(detectPerson("Eingesetzte Person: Herr Max Muster, Senior Consultant", [])?.value).toBe("Max Muster");
  });
  it("P03: die Bestellung nennt das Angebot als Bezug – die Nummer wird gelesen", () => {
    expect(detectOfferNumber("Bestellung 4500812345\nBezug: Angebot AN-2026-0142\nTagessatz: 950 €")?.value).toBe("AN-2026-0142");
    expect(detectOfferNumber("gemäß Ihrem Angebot Nr. AN-2026-0142 bestellen wir")?.value).toBe("AN-2026-0142");
    expect(detectOfferNumber("Bezug: Angebot vom 08.12.2026")?.value ?? null).not.toBe("vom");
  });
});

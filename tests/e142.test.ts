import { describe, expect, it } from "vitest";
import { INTAKE_SYSTEM } from "@/modules/ai/prompts";

describe("e142: Konditionsbestätigung im Eingang", () => {
  it("K01: die Eingangs-KI gibt bestätigte Sätze als Anfrage an Sales Operations weiter, nicht als Bestellung", () => {
    expect(INTAKE_SYSTEM).toMatch(/Konditionen \(Stunden- oder Tagessätze/);
    expect(INTAKE_SYSTEM).toMatch(/VORGANG-Karte mit target SALES_OPS/);
    expect(INTAKE_SYSTEM).toMatch(/Eine Bestätigung ist noch keine Bestellung/);
  });
});

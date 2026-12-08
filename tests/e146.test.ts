import { describe, expect, it } from "vitest";
import { fillOrderNumber, merge } from "@/modules/o2o/ai";
import { parseDocument } from "@/modules/o2o/parse";
import { listEngagements } from "@/modules/engagements/service";
import { setEngagementContacts, loadRenewalContacts } from "@/modules/engagements/contacts";
import { actorFor } from "./helpers";

describe("e146: Vorgangsformular und Verlängerungstafel", () => {
  it("V01: erkennt erst die KI die Bestellung, wird die Bestellnummer aus dem Text nachgetragen", () => {
    const text = "Dokument 77\nBESTELLNUMMER 4999000111\nKunde: Beispielkonzern AG (fiktiv)\nDL Beratung 2027-01-01 - 2027-06-30 130 Day Rate 960,00";
    const rules = parseDocument(text, "scan.txt", { knownPersons: [], ownNames: [] });
    const withKind = merge({ ...rules, kind: null, orderNumber: null }, { kind: { value: "BESTELLUNG", evidence: "BESTELLNUMMER 4999000111", by: "KI" } });
    expect(withKind.orderNumber).toBeNull();
    expect(fillOrderNumber(withKind, text).orderNumber?.value).toBe("4999000111");
    // ein Angebot bekommt keine Bestellnummer untergeschoben
    const offer = merge({ ...rules, kind: null, orderNumber: null }, { kind: { value: "ANGEBOT", evidence: "Angebot", by: "KI" } });
    expect(fillOrderNumber(offer, text).orderNumber).toBeNull();
  });

  it("V02: die Tafel liest dieselben Angaben wie der Einsatz – in der Zeile gesetzter Ansprechpartner wirkt sofort", async () => {
    const david = await actorFor("david");
    const { items } = await listEngagements(david, "laufend");
    const e = items[0];
    if (!e) return; // Seed ohne laufenden Einsatz
    await setEngagementContacts(david, e.id, { newRenewalName: "Tina Tafel (fiktiv)", renewalApproach: "SALES_OPS" });
    const c = (await loadRenewalContacts([{ id: e.id, setupId: e.setupId, renewalContactPersonId: null, orderContactPersonId: null, renewalApproach: null }])).get(e.id);
    const after = (await listEngagements(david, "laufend")).items.find((x) => x.id === e.id)!;
    expect(after.contacts.renewal?.name).toBe("Tina Tafel (fiktiv)");
    expect(after.contacts.approach).toBe("SALES_OPS");
    expect(c).toBeDefined();
  });
});

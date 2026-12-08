import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { ForbiddenError } from "@/lib/errors";
import { createOpportunity } from "@/modules/opportunities/service";
import { quickFill } from "@/modules/staffing/service";
import { freelancerChecklist, freelancerOverview } from "@/modules/freelancers/overview";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { actorFor, ensureSeed } from "./helpers";

const u = () => Math.random().toString(36).slice(2, 8);

describe("e148: Freelancer-Bereich", () => {
  it("F01: Zeile zeigt Einsatz, frei ab und Vollständigkeit; Vertragliches nur für Berechtigte", async () => {
    process.env.FEATURE_BESETZUNG = "true";
    resetConfigCacheForTests();
    const s = await ensureSeed();
    const david = await actorFor("david");
    const ceo = await actorFor("clemens");
    const petra = await actorFor("petra");
    const name = `Frida Frei ${u()} (fiktiv)`;
    const end = plusDaysIso(todayIso(), 30);
    const opp = await createOpportunity(david, { setupId: s.setupId, title: `Freelancer ${u()}`, needDescription: "Einsatz für die Freelancer-Liste (fiktiv).", kind: "FREELANCER_EXPERTE" });
    const q = await quickFill(david, opp.id, { title: "Tester:in", resourceKind: "FREELANCER", newName: name, ekRate: "600", vkRate: "900", desiredStart: plusDaysIso(todayIso(), -10), plannedEnd: end });
    await db.update(schema.engagements).set({ status: "AKTIV" }).where(eq(schema.engagements.id, q.engagement.id));

    await expect(freelancerOverview(david)).rejects.toBeInstanceOf(ForbiddenError); // BD sieht den Pool nicht

    const o = await freelancerOverview(ceo);
    const row = o.rows.find((r) => r.name === name)!;
    expect(o.contractual).toBe(true);
    expect(row.engagement?.id).toBe(q.engagement.id);
    expect(row.freeFrom).toBe(plusDaysIso(end, 1));
    expect(row.ek).not.toBeNull();
    expect(row.contract).toBeNull();
    expect(row.checklist.find((c) => c.key === "vertrag")?.ok).toBe(false);
    expect(row.checklist.find((c) => c.key === "anschrift")?.ok).toBe(false);

    // Principal: sieht die Liste, aber weder Einkaufssatz noch Vertrag oder Steuerangaben
    const p = await freelancerOverview(petra);
    const prow = p.rows.find((r) => r.name === name)!;
    expect(p.contractual).toBe(false);
    expect(prow.ek).toBeNull();
    expect(prow.contract).toBeNull();
    expect(prow.checklist.some((c) => ["steuer", "ek", "zahlung", "vertrag"].includes(c.key))).toBe(false);
    expect(JSON.stringify(prow)).not.toContain("600");
  });

  it("F02: Checkliste – Gesellschaft braucht eine vertretungsberechtigte Person; alles da heißt vollständig", () => {
    const base = { email: "x@example.invalid", phone: null, street: "Musterweg 1", postalCity: "12345 Beispielstadt", legalForm: "GESELLSCHAFT", representativeName: null, taxNumber: "12/345/67890", ekRate: "600", paymentTermDays: 30 } as never;
    const a = freelancerChecklist(base, { contractual: true, inEngagement: true, contract: "UNTERSCHRIEBEN" });
    expect(a.filter((c) => !c.ok).map((c) => c.key)).toEqual(["vertretung"]);
    const b = freelancerChecklist({ ...(base as object), representativeName: "Gerda Geschäft (fiktiv)" } as never, { contractual: true, inEngagement: true, contract: "UNTERSCHRIEBEN" });
    expect(b.every((c) => c.ok)).toBe(true);
  });
});

describe("e149: Angebot als sichtbarer Schritt", () => {
  it("A01: Angebot ohne Dokument auch direkt beim Kunden; die Kette an der Chance findet den Vorgang", async () => {
    process.env.FEATURE_BESETZUNG = "true";
    resetConfigCacheForTests();
    const { createOfferWithoutDocument, casesFor } = await import("@/modules/o2o/service");
    const david = await actorFor("david");
    const c = await createOfferWithoutDocument(david, { channel: "DIREKT", partnerNewName: `Direktkunde ${u()} GmbH (fiktiv)`, personKind: "FREELANCER", personNewName: `Dora Direkt ${u()} (fiktiv)`, role: "Testmanagerin", dailyRate: "950", startDate: plusDaysIso(todayIso(), 20), endDate: plusDaysIso(todayIso(), 200) });
    expect(c.channel).toBe("DIREKT");
    expect(c.status).toBe("ANGEBOT_VERSENDET");
    expect(c.opportunityId).toBeTruthy();
    const found = await casesFor(david, { opportunityId: c.opportunityId! });
    expect(found.map((x) => x.id)).toContain(c.id);
    // ohne Angabe bleibt es beim Vermittler (bisheriges Verhalten)
    const v = await createOfferWithoutDocument(david, { partnerNewName: `Vermittler ${u()} (fiktiv)`, personKind: "FREELANCER", personNewName: `Vera Vermittelt ${u()} (fiktiv)`, role: "Analystin", dailyRate: "800" });
    expect(v.channel).toBe("VERMITTLER");
  });
});

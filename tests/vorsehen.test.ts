import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { createOpportunity } from "@/modules/opportunities/service";
import { assertCustomerYes, earmarkPerson, needsCustomerYes } from "@/modules/staffing/service";
import { asgOpportunities } from "@/modules/assignments/service";
import { linkCompanies } from "@/modules/moco/auto";
import type { MocoClient } from "@/modules/moco/client";
import { actorFor, ensureSeed } from "./helpers";

/** e97: Person vorsehen ohne Einsatz; Besetzen erst mit Zusage; Moco-Firmen per Namen verknüpfen. Nur fiktive Daten. */
describe("e97 Person vorsehen", () => {
  const tag = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

  it("vorsehen legt Position und Kandidatur an – keinen Einsatz – und die Chance steht in der Zeile der Person", async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const nina = await actorFor("nina");
    const opp = await createOpportunity(david, { setupId: s.setupId, title: `Fiktive Analyse ${tag()}`, needDescription: "Fiktiver Bedarf: Business Analyse ab Januar.", anticipated: "on" });
    expect(needsCustomerYes(opp.status)).toBe(true);
    const r = await earmarkPerson(david, opp.id, { resourceKind: "INTERN", internalUserId: nina.userId, title: "Business Analyst", desiredStart: "2027-01-01", plannedEnd: "2027-06-30" });
    expect(r.candidacy.status).toBe("IDENTIFIZIERT");
    expect(r.candidacy.internalUserId).toBe(nina.userId);
    expect(await db.query.engagements.findFirst({ where: eq(schema.engagements.opportunityId, opp.id) })).toBeUndefined();
    const gf = await actorFor("clemens");
    const tl = await asgOpportunities(gf, []);
    const bar = tl.items.find((x) => x.opportunityId === opp.id);
    expect(bar?.personId).toBe(`u:${nina.userId}`);
    expect(bar?.start).toBe("2027-01-01");
  });

  it("Besetzen verlangt vor der Zusage eine ausdrückliche Bestätigung", async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const opp = await createOpportunity(david, { setupId: s.setupId, title: `Fiktive Besetzung ${tag()}`, needDescription: "Fiktiver Bedarf für die Rückfrage beim Besetzen." });
    await expect(assertCustomerYes(opp.id, false)).rejects.toThrow(/noch nicht zugesagt/);
    await expect(assertCustomerYes(opp.id, true)).resolves.toBeUndefined();
    await db.update(schema.opportunities).set({ status: "AUSWAHL_BESTELLUNG" }).where(eq(schema.opportunities.id, opp.id));
    await expect(assertCustomerYes(opp.id, false)).resolves.toBeUndefined();
  });

  it("Tagesabgleich verknüpft Kunden mit genau einer gleichnamigen Moco-Firma", async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const t = tag();
    const [one] = await db.insert(schema.accounts).values({ workspaceId: s.workspaceId, name: `Fiktivnetz${t} GmbH`, createdBy: david.userId } as never).returning();
    const [two] = await db.insert(schema.accounts).values({ workspaceId: s.workspaceId, name: `Doppelt${t} AG`, createdBy: david.userId } as never).returning();
    const client = { companies: async () => [
      { id: 990001, name: `Fiktivnetz${t}`, type: "customer", active: true },
      { id: 990002, name: `Doppelt${t} AG`, type: "customer", active: true },
      { id: 990003, name: `Doppelt${t}`, type: "customer", active: true },
    ] } as unknown as MocoClient;
    expect(await linkCompanies(s.workspaceId, client)).toBeGreaterThanOrEqual(1);
    expect((await db.query.accounts.findFirst({ where: eq(schema.accounts.id, one!.id) }))?.mocoCompanyId).toBe(990001);
    expect((await db.query.accounts.findFirst({ where: eq(schema.accounts.id, two!.id) }))?.mocoCompanyId).toBeNull();
  });
});

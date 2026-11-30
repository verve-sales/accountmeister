import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { assistantKnowledge } from "@/modules/assistant/knowledge";
import { settleResourceKinds } from "@/modules/assistant/service";
import { horizonRange } from "@/modules/assignments/service";
import { createOpportunity } from "@/modules/opportunities/service";
import { reassignAccountBd } from "@/modules/accounts/service";
import type { AssistantItem } from "@/modules/ai/schemas";
import { actorFor, ensureSeed } from "./helpers";

/** e96: Der Assistent kennt den Bestand; Chancen landen beim BD und erscheinen auf der Zeitleiste. Nur fiktive Daten. */
describe("e96 Assistent kennt den Bestand", () => {
  it("alle Verve-Personen sind als intern bekannt; Genannte bekommen Details, ohne Sätze", async () => {
    await ensureSeed();
    const gf = await actorFor("clemens");
    const david = await actorFor("david");
    const k = await assistantKnowledge(gf, { text: `Was macht ${david.displayName} gerade?`, global: true });
    expect(k).toContain("=== VERVE-PERSONEN (alle intern");
    expect(k).toContain(david.displayName.replace(/\s*\(.*?\)\s*/g, " ").trim());
    expect(k).toContain("(intern, Verve)");
    expect(k).toContain("=== KUNDEN");
    expect(k).not.toMatch(/\bEK\b|Einkaufssatz|640|820/);
    // ein eindeutiger Vorname genügt
    expect(await assistantKnowledge(gf, { text: "frag mal David", global: false })).toContain("David Demo (intern, Verve)");
    // ein mehrdeutiger Nachname nicht
    expect(await assistantKnowledge(gf, { text: "frag mal Demo", global: false })).not.toContain("(intern, Verve)");
  });

  it("eine Verve-Person wird nie als Freelancer besetzt", async () => {
    const david = await actorFor("david");
    const items = [
      { type: "BESETZUNG", title: "Business Analyst", resourceKind: "FREELANCER", personName: david.displayName, evidenceQuote: "x" },
      { type: "VERMITTLER_ANFRAGE", candidates: [{ name: david.displayName, resourceKind: "FREELANCER" }, { name: "Fiktiv Freiberufler", resourceKind: "FREELANCER" }] },
    ] as unknown as AssistantItem[];
    await settleResourceKinds(david.workspaceId, items);
    expect((items[0] as { resourceKind: string }).resourceKind).toBe("INTERN");
    const c = (items[1] as unknown as { candidates: { resourceKind: string }[] }).candidates;
    expect(c.map((x) => x.resourceKind)).toEqual(["INTERN", "FREELANCER"]);
  });

  it("Zeitraum aus dem Horizont der Chance", () => {
    const today = "2026-11-30";
    expect(horizonRange("ab 01.01.2027, Laufzeit 6 Monate", today)).toEqual({ start: "2027-01-01", end: "2027-06-30", exact: true });
    expect(horizonRange("2027-03", today).start).toBe("2027-03-01");
    expect(horizonRange("Q2 2027", today).start).toBe("2027-04-01");
    expect(horizonRange("ab März 2027", today).start).toBe("2027-03-01");
    expect(horizonRange(null, today)).toMatchObject({ start: today, exact: false });
  });

  it("Chance landet beim BD und wandert mit, wenn der BD wechselt", async () => {
    const s = await ensureSeed();
    const gf = await actorFor("clemens");
    const setup = (await db.query.projectSetups.findFirst({ where: eq(schema.projectSetups.id, s.setupId) }))!;
    const account = (await db.query.accounts.findFirst({ where: eq(schema.accounts.id, s.accountId) }))!;
    const bd = setup.bdUserId ?? account.responsibleBdUserId ?? gf.userId;
    const petra = await actorFor("petra");
    const opp = await createOpportunity(petra, { setupId: s.setupId, title: `Fiktive Chance ${Date.now().toString(36)}`, needDescription: "Fiktiver Bedarf für einen Test der Zuständigkeit." });
    expect(opp.ownerUserId).toBe(bd);
    if (account.responsibleBdUserId === bd) {
      const lars = await actorFor("lars").catch(() => null);
      if (lars && lars.userId !== bd) {
        await reassignAccountBd(gf, account.id, { version: account.version, responsibleBdUserId: lars.userId });
        const after = await db.query.opportunities.findFirst({ where: eq(schema.opportunities.id, opp.id) });
        expect(after?.ownerUserId).toBe(lars.userId);
        const acc2 = (await db.query.accounts.findFirst({ where: eq(schema.accounts.id, account.id) }))!;
        await reassignAccountBd(gf, account.id, { version: acc2.version, responsibleBdUserId: bd });
      }
    }
  });
});

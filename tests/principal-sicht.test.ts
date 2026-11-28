import { describe, expect, it } from "vitest";
import { db, schema } from "@/db/client";
import { loadActor } from "@/modules/identity/actor";
import { assignRole } from "@/modules/governance/service";
import { createAccount, getAccount, listVisibleAccounts } from "@/modules/accounts/service";
import { buildDashboard } from "@/modules/dashboard/service";
import { buildPortfolio } from "@/modules/portfolio/service";
import { buildRound } from "@/modules/rounds/service";
import { actorFor, ensureSeed } from "./helpers";

/**
 * e82: Ein BD arbeitet unter zwei Principals. Jeder kundenbezogen eingetragene Principal sieht nur, was seine eigenen
 * Kunden angeht – nicht die übrigen Kunden desselben BD. (Ein arbeitsraumweiter Principal sieht bewusst alle Kunden.)
 */
describe("e82 Principal sieht nur die eigenen Kunden", () => {
  it("zwei Principals, ein BD: Start, Kundenliste, Portfolio, Kundenrunde und Kundenakte bleiben getrennt", async () => {
    const s = await ensureSeed();
    const admin = await actorFor("admin");
    const david = await actorFor("david");
    const u = Date.now().toString(36);
    const mk = async (name: string) => (await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `${name}-${u}@verve.example`, displayName: `${name} Principal (fiktiv)` }).returning())[0]!;
    const [p1, p2] = [await mk("Paula"), await mk("Peter")];
    const a = await createAccount(david, { name: `Alpha Werke ${u} GmbH (fiktiv)`, responsibleBdUserId: david.userId });
    const b = await createAccount(david, { name: `Beta Bank ${u} AG (fiktiv)`, responsibleBdUserId: david.userId });
    await assignRole(admin, { userId: p1.id, role: "PRINCIPAL", accountId: a.id });
    await assignRole(admin, { userId: p2.id, role: "PRINCIPAL", accountId: b.id });
    const paula = (await loadActor(p1.id))!;
    const peter = (await loadActor(p2.id))!;

    expect((await listVisibleAccounts(paula)).map((x) => x.id)).toEqual([a.id]);
    expect((await listVisibleAccounts(peter)).map((x) => x.id)).toEqual([b.id]);
    // Start und „Meine BDs“ zeigen Kunden erst mit Projekt – entscheidend ist: nie ein Kunde des anderen Principals
    const only = (ids: string[]) => ids.every((x) => x === a.id);
    expect(only((await buildDashboard(paula, "PRINCIPAL"))?.accounts.map((x) => x.accountId) ?? [])).toBe(true);
    expect(only((await buildPortfolio(paula)).rows.map((r) => r.accountId))).toBe(true);
    await expect(getAccount(paula, b.id)).rejects.toThrow();
    await expect(getAccount(peter, a.id)).rejects.toThrow();
    const round = await buildRound(paula);
    expect(round.groups.flatMap((g) => g.accounts.map((x) => x.accountId)).includes(b.id)).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError } from "@/lib/errors";
import { loadActor } from "@/modules/identity/actor";
import { rightsList, rightsOf } from "@/modules/identity/rights";
import { canLeadTeam, ledTeams, teamFacts } from "@/modules/teamlead/service";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten.
const u = () => Math.random().toString(36).slice(2, 8);

async function team() {
  const s = await ensureSeed();
  const [t] = await db.insert(schema.teams).values({ workspaceId: s.workspaceId, key: `test:${u()}`, name: `Team Linie ${u()} (fiktiv)`, mocoUnitId: 700000 + Math.floor(Math.random() * 90000) }).returning();
  const mk = async (name: string) => (await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `${u()}@verve.example`, displayName: name }).returning())[0]!;
  const lead = await mk(`Lea Leitung ${u()} (fiktiv)`);
  const zora = await mk(`Zora Zett ${u()} (fiktiv)`);
  const anton = await mk(`Anton Abel ${u()} (fiktiv)`);
  await db.insert(schema.teamMembers).values([{ teamId: t!.id, userId: lead.id, role: "LEITUNG" }, { teamId: t!.id, userId: zora.id, role: "MITGLIED" }, { teamId: t!.id, userId: anton.id, role: "MITGLIED" }]);
  return { s, t: t!, lead: (await loadActor(lead.id))!, zora: (await loadActor(zora.id))!, anton: (await loadActor(anton.id))! };
}

describe("e94 Mein Team (Teamleitung)", () => {
  it("Teamleitung sieht Fakten zu ihren Mitgliedern – nach Name, ohne Umsätze", async () => {
    const x = await team();
    expect((await ledTeams(x.lead, { own: true })).map((t) => t.id)).toContain(x.t.id);
    expect(await canLeadTeam(x.zora, x.t.id)).toBe(false);
    await expect(teamFacts(x.zora, x.t.id)).rejects.toBeInstanceOf(ForbiddenError);
    const f = await teamFacts(x.lead, x.t.id);
    expect(f.rows.map((r) => r.name)).toEqual([...f.rows.map((r) => r.name)].sort((a, b) => a.localeCompare(b, "de")));
    expect(f.rows).toHaveLength(3);
    expect(f.summary.withoutEngagement).toBe(3);
    expect(JSON.stringify(f)).not.toMatch(/revenue|umsatz|vk|ekRate/i);
    // die Geschäftsführung sieht jedes Team
    expect(await canLeadTeam(await actorFor("clemens"), x.t.id)).toBe(true);
  });
});

describe("e94 Rechte je Person", () => {
  it("jede Person sieht ihre eigenen Rechte, fremde nur Geschäftsführung und Verwaltung", async () => {
    const x = await team();
    const own = await rightsOf(x.zora, x.zora.userId);
    expect(own.teams.map((t) => t.name)).toContain(x.t.name);
    await expect(rightsOf(x.zora, x.anton.userId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(rightsList(x.zora)).rejects.toBeInstanceOf(ForbiddenError);
    const gf = await actorFor("clemens");
    const lead = await rightsOf(gf, x.lead.userId);
    expect(lead.capabilities.find((c) => c.area === "Teamleitung")?.level).toBe("eigene");
    expect(lead.capabilities.find((c) => c.area === "Einkaufssätze (EK)")?.level).toBe("keine");
    const me = await rightsOf(gf, gf.userId);
    expect(me.capabilities.find((c) => c.area === "Kunden")?.level).toBe("alle");
    expect(me.capabilities.find((c) => c.area === "Kunden")?.reason).toBe("Geschäftsführung");
    expect((await rightsList(gf)).some((r) => r.id === x.lead.userId)).toBe(true);
  });

  it("BD des Einsatzes sieht dessen Einkauf, sonst niemand ohne Funktionsrolle", async () => {
    const david = await actorFor("david");
    const gf = await actorFor("clemens");
    const r = await rightsOf(gf, david.userId);
    const ek = r.capabilities.find((c) => c.area === "Einkaufssätze (EK)")!;
    const has = (await db.query.engagements.findFirst({ where: eq(schema.engagements.bdUserId, david.userId) })) != null;
    expect(ek.level).toBe(has ? "eigene" : "keine");
  });
});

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
  const [t] = await db.insert(schema.teams).values({ workspaceId: s.workspaceId, key: `test:${u()}`, name: `Team Linie ${u()} (fiktiv)`, isLine: true, mocoUnitId: 700000 + Math.floor(Math.random() * 90000) }).returning();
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
    // e114: VK-Tagessatz und Ratecard gehören dazu; Umsätze, Einkauf, Aufgaben, Wochenfragen und Aktivität nicht
    expect(JSON.stringify(f)).not.toMatch(/ekRate|"ek"|marge|tasks|asks|activity/i);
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

describe("e114 Ratecard", () => {
  const TABLE = ["Berater-Level\tSatz / h\tStufe\tRatecard\tRatecard/h\tmax Zielgehalt", "1\t11\tStufe Eins (fiktiv)\t 111,00 € \t 13,88 € \t 11.111,11 € ", "2\t22\tStufe Zwei (fiktiv)\t 222,00 € \t 27,75 € \t 22.222,22 € ", "2b\t25\tStufe Zwei B (fiktiv)\t 1.250,00 € \t 156,25 € \t 25.000,00 € "].join("\n");

  it("Tabelle: GF pflegt; Sales Ops sieht sie ohne Satz/h und Zielgehalt; Teamleitung mit; Mitglieder gar nicht", async () => {
    const { importRateCard, listRateCard, parseRateCard, canSeeRateCard } = await import("@/modules/ratecard/service");
    const x = await team();
    const gf = await actorFor("clemens");
    expect(parseRateCard(TABLE).map((l) => [l.code, l.baseHourly, l.dayRate, l.hourlyRate, l.maxSalary])).toEqual([["1", 11, 111, 13.88, 11111.11], ["2", 22, 222, 27.75, 22222.22], ["2b", 25, 1250, 156.25, 25000]]);
    await expect(importRateCard(x.lead, TABLE)).rejects.toBeInstanceOf(ForbiddenError);
    // vorhandene Zuordnungen aus anderen Tests stören den Import nicht: nur Level 1/2/2b werden hier vergeben
    await db.delete(schema.userRateLevels).where(eq(schema.userRateLevels.workspaceId, x.s.workspaceId));
    expect(await importRateCard(gf, TABLE)).toBe(3);
    const lead = await listRateCard(x.lead);
    expect(lead.details).toBe(true);
    expect(lead.levels.find((l) => l.code === "2b")?.maxSalary).toBe(25000);
    expect(lead.editable).toBe(false);
    const [ou] = await db.insert(schema.users).values({ workspaceId: x.s.workspaceId, email: `ops-rc-${u()}@verve.example`, displayName: "Rita Rate (Sales Operations, fiktiv)" }).returning();
    await (await import("@/modules/governance/service")).assignRole(await actorFor("admin"), { userId: ou!.id, role: "SALES_OPS" });
    const ops = await listRateCard((await loadActor(ou!.id))!);
    expect(ops.details).toBe(false);
    expect(ops.levels.every((l) => l.baseHourly === null && l.maxSalary === null)).toBe(true);
    expect(ops.levels.find((l) => l.code === "2")?.dayRate).toBe(222);
    expect(await canSeeRateCard(x.zora)).toBe(false);
    await expect(listRateCard(x.zora)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("e170: Übersicht der internen Berater mit Level – GF und Sales Operations, sonst niemand; ohne Gehaltsangaben", async () => {
    const { importRateCard, setUserLevel, levelOverview } = await import("@/modules/ratecard/service");
    const a = await team();
    const gf = await actorFor("clemens");
    await db.delete(schema.userRateLevels).where(eq(schema.userRateLevels.workspaceId, a.s.workspaceId));
    await importRateCard(gf, TABLE);
    await setUserLevel(gf, a.zora.userId, "2");
    await setUserLevel(gf, a.lead.userId, "2b");
    const [ou] = await db.insert(schema.users).values({ workspaceId: a.s.workspaceId, email: `ops-lv-${u()}@verve.example`, displayName: "Rita Rate (Sales Operations, fiktiv)" }).returning();
    await (await import("@/modules/governance/service")).assignRole(await actorFor("admin"), { userId: ou!.id, role: "SALES_OPS" });
    const ops = (await loadActor(ou!.id))!;
    for (const who of [gf, ops]) {
      const o = await levelOverview(who);
      const zora = o.rows.find((r) => r.userId === a.zora.userId)!;
      expect(zora).toEqual({ userId: a.zora.userId, name: a.zora.displayName, teams: [a.t.name], lead: false, level: { code: "2", title: "Stufe Zwei (fiktiv)", dayRate: 222 } });
      expect(o.rows.find((r) => r.userId === a.lead.userId)).toMatchObject({ lead: true, level: { code: "2b" } });
      expect(o.rows.find((r) => r.userId === a.anton.userId)?.level).toBeNull();
      expect(o.byLevel.find((l) => l.code === "2")?.count).toBe(1);
      expect(o.withoutLevel).toBe(o.rows.filter((r) => !r.level).length);
      // nach Level sortiert, ohne Level zuletzt
      expect(o.rows.findIndex((r) => r.userId === a.zora.userId)).toBeLessThan(o.rows.findIndex((r) => r.userId === a.anton.userId));
      // keine Gehaltsangaben in der Antwort
      expect(JSON.stringify(o)).not.toMatch(/maxSalary|baseHourly|hourlyRate|22222|11111/);
    }
    // Teamleitung und Teammitglied sehen die Gesamtübersicht nicht
    await expect(levelOverview(a.lead)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(levelOverview(a.zora)).rejects.toBeInstanceOf(ForbiddenError);
    // Rechteseite nennt die neue Sicht
    expect((await rightsOf(gf, ops.userId)).capabilities.find((c) => c.area === "Ratecard-Level aller internen Berater")?.level).toBe("alle");
  });

  it("Level je Person: Teamleitung nur eigenes Team, nie sich selbst, nie andere Teamleitungen; GF alle außer sich", async () => {
    const { importRateCard, levelsFor, setUserLevel, levelRoster } = await import("@/modules/ratecard/service");
    const a = await team();
    const b = await team();
    const gf = await actorFor("clemens");
    await db.delete(schema.userRateLevels).where(eq(schema.userRateLevels.workspaceId, a.s.workspaceId));
    await importRateCard(gf, TABLE);
    await setUserLevel(a.lead, a.zora.userId, "2");
    await expect(setUserLevel(a.lead, a.lead.userId, "2")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setUserLevel(a.lead, b.zora.userId, "2")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setUserLevel(a.lead, b.lead.userId, "2")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setUserLevel(a.zora, a.anton.userId, "1")).rejects.toBeInstanceOf(ForbiddenError);
    // e115: die Geschäftsführung pflegt auch das eigene Level
    await setUserLevel(gf, gf.userId, "2");
    await expect(setUserLevel(a.lead, a.anton.userId, "99")).rejects.toThrow(/gibt es in der Ratecard nicht/);
    await setUserLevel(gf, a.lead.userId, "2b");
    await setUserLevel(gf, b.zora.userId, "1");
    // Sicht: Teamleitung A sieht Zora (A), nicht sich, nicht Team B
    const seen = await levelsFor(a.lead, [a.zora.userId, a.anton.userId, a.lead.userId, b.zora.userId, b.lead.userId]);
    expect([...seen.keys()].sort()).toEqual([a.zora.userId, a.anton.userId].sort());
    expect(seen.get(a.zora.userId)).toEqual({ code: "2", title: "Stufe Zwei (fiktiv)", dayRate: 222 });
    expect(seen.get(a.anton.userId)).toBeNull();
    expect((await levelsFor(a.zora, [a.zora.userId, a.anton.userId])).size).toBe(0);
    expect((await levelsFor(b.lead, [a.zora.userId])).size).toBe(0);
    // Mein Team: Ratecard neben VK; eigene Zeile der Leitung ohne Level; fremdes Team gesperrt
    const f = await teamFacts(a.lead, a.t.id);
    expect(f.rows.find((r) => r.userId === a.zora.userId)?.rate).toEqual({ visible: true, level: { code: "2", title: "Stufe Zwei (fiktiv)", dayRate: 222 } });
    expect(f.rows.find((r) => r.userId === a.lead.userId)?.rate).toEqual({ visible: false, level: null });
    await expect(teamFacts(a.lead, b.t.id)).rejects.toBeInstanceOf(ForbiddenError);
    // GF: sieht Leitung A und sich selbst
    const roster = await levelRoster(gf);
    expect(roster.find((r) => r.userId === a.lead.userId)?.level?.code).toBe("2b");
    expect(roster.find((r) => r.userId === gf.userId)?.level?.code).toBe("2");
    // e115: der Provisionsrechner liest dieselbe Tabelle
    const { provisionRoles } = await import("@/modules/ratecard/service");
    expect((await provisionRoles(a.s.workspaceId)).map((r) => [r.label, r.ek])).toEqual([["Stufe Eins (fiktiv)", 111], ["Stufe Zwei (fiktiv)", 222], ["Stufe Zwei B (fiktiv)", 1250]]);
    const { computeDeal } = await import("@/modules/provision/model");
    expect(computeDeal({ profile: "L2", vk: 322, days: 10 }, "BD", undefined, await provisionRoles(a.s.workspaceId))?.grossMargin).toBe(1000);
    await expect(levelRoster(a.lead)).rejects.toBeInstanceOf(ForbiddenError);
    // vergebenes Level darf beim Neu-Import nicht verschwinden
    await expect(importRateCard(gf, TABLE.split("\n").slice(0, 2).join("\n"))).rejects.toThrow(/zugeordnet/);
  });
});

describe("e117 Geleisteter Umsatz je Berater", () => {
  it("je Zeiteintrag der Satz seines Projekts; nur abrechenbare Stunden; Sicht wie beim Ratecard-Level", async () => {
    const { storeRevenue, revenueFor, syncRevenue } = await import("@/modules/teamlead/revenue");
    const a = await team();
    const b = await team();
    const gf = await actorFor("clemens");
    const mz = 810000 + Math.floor(Math.random() * 90000);
    await db.update(schema.users).set({ mocoUserId: mz }).where(eq(schema.users.id, a.zora.userId));
    await db.update(schema.users).set({ mocoUserId: mz + 1 }).where(eq(schema.users.id, a.lead.userId));
    const act = (id: number, date: string, hours: number, projectId: number, hourlyRate: number | null, userId = mz, billable = true) => ({ id, date, hours, description: "", billed: false, locked: false, projectId, taskId: 1, userId, billable, hourlyRate });
    // zwei Projekte mit unterschiedlichen Sätzen, dazu nicht abrechenbare Stunden und Stunden ohne Satz
    const acts = [act(1, "2026-03-02", 8, 501, 100), act(2, "2026-03-03", 8, 501, 100), act(3, "2026-03-04", 4, 502, 150), act(4, "2026-03-05", 8, 503, 90, mz, false), act(5, "2026-03-06", 2, 504, null), act(6, "2026-03-02", 8, 501, 120, mz + 1)];
    await storeRevenue(a.s.workspaceId, acts, ["2026-03"]);
    const seen = await revenueFor(a.lead, [a.zora.userId, a.lead.userId, b.zora.userId], "2026-12-02");
    expect([...seen.keys()]).toEqual([a.zora.userId]);
    expect(seen.get(a.zora.userId)).toEqual({ year: "2026", revenue: 2200, hours: 22, unpricedHours: 2, through: "2026-03" });
    expect((await revenueFor(a.zora, [a.zora.userId, a.anton.userId], "2026-12-02")).size).toBe(0);
    expect((await revenueFor(b.lead, [a.zora.userId], "2026-12-02")).size).toBe(0);
    expect((await revenueFor(gf, [a.lead.userId], "2026-12-02")).get(a.lead.userId)?.revenue).toBe(960);
    // Mein Team zeigt die Zahl; die eigene Zeile der Leitung bleibt leer
    const f = await teamFacts(a.lead, a.t.id, "2026-12-02");
    expect(f.rows.find((r) => r.userId === a.zora.userId)?.revenue?.revenue).toBe(2200);
    expect(f.rows.find((r) => r.userId === a.lead.userId)?.revenue).toBeNull();
    // Tageslauf: frühere Monate einmalig nachladen, letzte Monate neu rechnen; Vorjahr zählt nicht
    const calls: string[] = [];
    const client = { activities: async (p: { from: string }) => { calls.push(p.from.slice(0, 7)); return p.from.startsWith("2026-01") ? [act(9, "2026-01-12", 10, 501, 100)] : []; } } as never;
    await (await import("@/modules/timesheets/service")).saveTsSettings(a.s.workspaceId, (x) => ({ ...x, revenueMonths: [] }));
    await syncRevenue(a.s.workspaceId, client, [act(10, "2026-12-01", 5, 502, 150), act(11, "2025-12-30", 8, 501, 100)], ["2026-10", "2026-11", "2026-12"], "2026-12-02");
    expect(calls.sort()).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09"]);
    calls.length = 0;
    await syncRevenue(a.s.workspaceId, client, [act(10, "2026-12-01", 5, 502, 150)], ["2026-10", "2026-11", "2026-12"], "2026-12-02");
    expect(calls).toEqual([]);
    // e161: nach einer Woche kommen die früheren Monate erneut – nachgebuchte Stunden und spätere [Credit]-Projekte zählen
    await syncRevenue(a.s.workspaceId, client, [act(10, "2026-12-01", 5, 502, 150)], ["2026-10", "2026-11", "2026-12"], "2026-12-08");
    expect(calls).toEqual([]);
    await syncRevenue(a.s.workspaceId, client, [act(10, "2026-12-01", 5, 502, 150)], ["2026-10", "2026-11", "2026-12"], "2026-12-09");
    expect(calls.sort()).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09"]);
    calls.length = 0;
    expect((await revenueFor(gf, [a.zora.userId], "2026-12-02")).get(a.zora.userId)).toMatchObject({ revenue: 1750, hours: 15, through: "2026-12" });
  });
});

describe("e123 Credits (Vergütungsmodell)", () => {
  it("Fakturatage aus Kundenprojekten; [Credit]-Projekte bis Budget ÷ 100; ohne Budget nichts; interne Projekte kein Umsatz", async () => {
    const { storeRevenue, syncCreditBudgets, creditsFor, myCredits, revenueFor } = await import("@/modules/teamlead/revenue");
    const a = await team();
    const gf = await actorFor("clemens");
    const mz = 830000 + Math.floor(Math.random() * 90000);
    await db.update(schema.users).set({ mocoUserId: mz }).where(eq(schema.users.id, a.zora.userId));
    const p1 = 900000 + Math.floor(Math.random() * 50000);
    const act = (id: number, date: string, hours: number, projectId: number, projectName: string, customerName: string, hourlyRate: number | null) => ({ id, date, hours, description: "", billed: false, locked: false, projectId, taskId: 1, userId: mz, billable: true, hourlyRate, customerName, projectName });
    const acts = [
      act(1, "2026-03-02", 80, 501, "Beratung (fiktiv)", "Kunde Fiktiv AG", 100), // 10 Fakturatage
      act(2, "2026-03-03", 40, p1, "[Credit] Wissensdatenbank (fiktiv)", "Verve Consulting GmbH", 12.5), // 5 Tage, Budget 300 € → 3
      act(3, "2026-03-04", 16, p1 + 1, "[Credit] Recruiting (fiktiv)", "Verve Consulting GmbH", 12.5), // 2 Tage, Budget 1.000 € → 10 → 2
      act(4, "2026-03-05", 24, p1 + 2, "[CREDIT] Ohne Budget (fiktiv)", "Verve Consulting GmbH", 12.5), // kein Budget → 0
      act(5, "2026-03-06", 8, p1 + 3, "Interne Orga (fiktiv)", "Verve Consulting GmbH", 12.5), // kein Credit-Projekt
    ];
    await storeRevenue(a.s.workspaceId, acts, ["2026-03"]);
    const proj = (id: number, name: string, budget: number | null) => ({ id, name, customer: { id: 1, name: "Verve Consulting GmbH" }, contracts: [{ id: id + 1, user_id: mz, firstname: "Z", lastname: "Z", billable: true, active: true, budget, hourly_rate: 12.5 }] });
    await syncCreditBudgets(a.s.workspaceId, { projects: async () => [proj(p1, "[Credit] Wissensdatenbank (fiktiv)", 300), proj(p1 + 1, "[Credit] Recruiting (fiktiv)", 1000), proj(p1 + 2, "[CREDIT] Ohne Budget (fiktiv)", null)] } as never);
    const c = (await creditsFor(a.lead, [a.zora.userId], "2026-12-02")).get(a.zora.userId)!;
    expect([c.faktura, c.internal, c.total, c.pct]).toEqual([10, 5, 15, 8]);
    expect(c.projects.map((p) => [p.name, p.days, p.cap, p.credits, p.capped])).toEqual([["Wissensdatenbank (fiktiv)", 5, 3, 3, true], ["Recruiting (fiktiv)", 2, 10, 2, false], ["Ohne Budget (fiktiv)", 3, null, 0, false]]);
    // Umsatz: nur Kundenprojekte
    expect((await revenueFor(gf, [a.zora.userId], "2026-12-02")).get(a.zora.userId)).toMatchObject({ revenue: 8000, hours: 80 });
    // Sicht: eigene auf der Startseite, Teamleitung für das Team, sonst niemand
    expect((await myCredits(a.zora, "2026-12-02"))?.total).toBe(15);
    expect((await creditsFor(a.anton, [a.zora.userId], "2026-12-02")).size).toBe(0);
    expect((await creditsFor(a.lead, [a.lead.userId], "2026-12-02")).size).toBe(0);
    const f = await teamFacts(a.lead, a.t.id, "2026-12-02");
    expect(f.rows.find((r) => r.userId === a.zora.userId)?.credits?.total).toBe(15);
  });
});

describe("e126 Gesamtübersicht für die Geschäftsführung", () => {
  it("alle Teams in einer Liste, jede Person einmal, mit Team; nur Geschäftsführung", async () => {
    const a = await team();
    const b = await team();
    // Zora ist zusätzlich in Team B → erscheint trotzdem nur einmal, mit beiden Teams
    await db.insert(schema.teamMembers).values({ teamId: b.t.id, userId: a.zora.userId, role: "MITGLIED" });
    const gf = await actorFor("clemens");
    const f = await teamFacts(gf, "alle");
    expect(f.team.all).toBe(true);
    const zora = f.rows.filter((r) => r.userId === a.zora.userId);
    expect(zora).toHaveLength(1);
    expect(zora[0]!.teams).toEqual([a.t.name, b.t.name].sort((x, y) => x.localeCompare(y, "de")));
    expect(f.rows.some((r) => r.userId === b.anton.userId)).toBe(true);
    expect(f.rows.find((r) => r.userId === a.lead.userId)?.lead).toBe(true);
    expect(f.rows.map((r) => r.name)).toEqual([...f.rows.map((r) => r.name)].sort((x, y) => x.localeCompare(y, "de")));
    await expect(teamFacts(a.lead, "alle")).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("e134 Verweise auf Einsatzakten", () => {
  it("verlinkt wird nur, was die Person öffnen darf; eigene Einsätze nur die eigenen", async () => {
    const { openableEngagementIds, ownEngagements } = await import("@/modules/engagements/authz");
    const x = await team();
    const all = await db.query.engagements.findMany({ where: eq(schema.engagements.workspaceId, x.s.workspaceId), columns: { id: true, internalUserId: true } });
    const ids = all.map((e) => e.id);
    const gf = await actorFor("clemens");
    expect((await openableEngagementIds(gf, ids)).size).toBe(ids.length);
    // eine frisch angelegte Teamleitung ohne Kundenrolle öffnet keine Akte – und bekommt deshalb keinen Verweis
    expect((await openableEngagementIds(x.lead, ids)).size).toBe(0);
    expect((await openableEngagementIds(x.zora, [null, undefined, "gibt-es-nicht"])).size).toBe(0);
    expect(await ownEngagements(x.zora)).toEqual([]);
    for (const e of await ownEngagements(gf)) expect(all.find((a) => a.id === e.id)?.internalUserId).toBe(gf.userId);
  });
});

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import type { Actor } from "@/modules/identity/actor";
import { chance } from "@/modules/kennzahlen/chancen";
import { PLAN_TAGE_JE_MONAT, istUmsatz, planAusblick, planTage, planumsatz, umfangAnteil, vormonat, type PlanInput } from "@/modules/kennzahlen/planumsatz";
import { createOpportunity } from "@/modules/opportunities/service";
import { revenueKpis } from "@/modules/overview/gf";
import { gfReport } from "@/modules/reporting/gf";
import { quickFill } from "@/modules/staffing/service";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten.
const u = () => Math.random().toString(36).slice(2, 8);
const inp = (id: string, person: string, patch: Partial<PlanInput> = {}): PlanInput => ({ engagementId: id, personKey: person, paused: false, scopeAmount: null, scopeUnit: null, usedDays: 0, ...patch });
const days = (inputs: PlanInput[]) => Object.fromEntries([...planTage(inputs)].map(([k, v]) => [k, Math.round(v.days * 100) / 100]));

describe("e180 Planumsatz: 18 Tage je Person, Umfang, Restkontingent", () => {
  it("Grundlage sind 18 Tage – nicht 20", () => {
    expect(PLAN_TAGE_JE_MONAT).toBe(18);
    expect(days([inp("a", "p1")])).toEqual({ a: 18 });
    expect(chance.monatswert(1000, 2)).toBe(36000);
  });

  it.each<[number | null, string | null, number]>([
    [null, null, 1],
    [0, "TAGE_PRO_WOCHE", 1],
    [5, "TAGE_PRO_WOCHE", 1],
    [2, "TAGE_PRO_WOCHE", 0.4],
    [7, "TAGE_PRO_WOCHE", 1],
    [20, "STUNDEN_PRO_WOCHE", 0.5],
    [60, "STUNDEN_PRO_WOCHE", 1],
    [50, "PROZENT", 0.5],
    [100, "PROZENT", 1],
    [30, "TAGE_GESAMT", 1],
    [3, "UNBEKANNT", 1],
  ])("Umfang %s %s zählt mit Anteil %s", (amount, unit, share) => {
    expect(umfangAnteil(amount, unit)).toBeCloseTo(share, 6);
  });

  it("der Umfang zählt anteilig", () => {
    expect(days([inp("a", "p1", { scopeAmount: 2, scopeUnit: "TAGE_PRO_WOCHE" }), inp("b", "p2", { scopeAmount: 50, scopeUnit: "PROZENT" }), inp("c", "p3", { scopeAmount: 30, scopeUnit: "STUNDEN_PRO_WOCHE" })])).toEqual({ a: 7.2, b: 9, c: 13.5 });
  });

  it("je Person höchstens 18 Tage: mehrere Einsätze werden im selben Verhältnis gekürzt, andere Personen bleiben unberührt", () => {
    expect(days([inp("a", "p1"), inp("b", "p1"), inp("c", "p2")])).toEqual({ a: 9, b: 9, c: 18 });
    expect(days([inp("a", "p1"), inp("b", "p1", { scopeAmount: 50, scopeUnit: "PROZENT" })])).toEqual({ a: 12, b: 6 });
    // zusammen unter 18: nichts wird gekürzt
    expect(days([inp("a", "p1", { scopeAmount: 2, scopeUnit: "TAGE_PRO_WOCHE" }), inp("b", "p1", { scopeAmount: 2, scopeUnit: "TAGE_PRO_WOCHE" })])).toEqual({ a: 7.2, b: 7.2 });
    const sum = [...planTage([inp("a", "p1"), inp("b", "p1"), inp("c", "p1", { scopeAmount: 1, scopeUnit: "TAGE_PRO_WOCHE" })]).values()].reduce((n, v) => n + v.days, 0);
    expect(sum).toBeCloseTo(18, 6);
  });

  it("ein pausierter Einsatz plant 0 und nimmt der Person keine Tage weg", () => {
    expect(days([inp("a", "p1", { paused: true }), inp("b", "p1")])).toEqual({ a: 0, b: 18 });
  });

  it("das Restkontingent begrenzt den Plan; aufgebraucht heißt 0", () => {
    expect(days([inp("a", "p1", { scopeAmount: 30, scopeUnit: "TAGE_GESAMT", usedDays: 0 })])).toEqual({ a: 18 });
    expect(days([inp("a", "p1", { scopeAmount: 30, scopeUnit: "TAGE_GESAMT", usedDays: 25 })])).toEqual({ a: 5 });
    expect(days([inp("a", "p1", { scopeAmount: 30, scopeUnit: "TAGE_GESAMT", usedDays: 30 })])).toEqual({ a: 0 });
    expect(days([inp("a", "p1", { scopeAmount: 30, scopeUnit: "TAGE_GESAMT", usedDays: 44 })])).toEqual({ a: 0 });
    expect(planTage([inp("a", "p1", { scopeAmount: 30, scopeUnit: "TAGE_GESAMT", usedDays: 25 })]).get("a")).toEqual({ days: 5, quotaLeft: 5 });
    expect(planTage([inp("a", "p1")]).get("a")!.quotaLeft).toBeNull();
  });

  it("was ein fast aufgebrauchtes Kontingent frei lässt, steht dem anderen Einsatz der Person zu", () => {
    expect(days([inp("a", "p1", { scopeAmount: 30, scopeUnit: "TAGE_GESAMT", usedDays: 28 }), inp("b", "p1")])).toEqual({ a: 1.8, b: 16.2 });
    expect(days([inp("a", "p1", { scopeAmount: 30, scopeUnit: "TAGE_GESAMT", usedDays: 30 }), inp("b", "p1")])).toEqual({ a: 0, b: 18 });
  });

  it("Ausblick: ein Kontingent läuft über die Monate aus; ohne Kontingent bleibt der Monatswert", () => {
    const out = planAusblick([inp("a", "p1", { scopeAmount: 40, scopeUnit: "TAGE_GESAMT" }), inp("b", "p2", { scopeAmount: 50, scopeUnit: "PROZENT" })], () => true, 4);
    expect(out.get("a")).toEqual([18, 18, 4, 0]);
    expect(out.get("b")).toEqual([9, 9, 9, 9]);
  });

  it("Ausblick: ein Kontingent zehrt erst ab dem Monat, in dem der Einsatz läuft", () => {
    const out = planAusblick([inp("a", "p1", { scopeAmount: 30, scopeUnit: "TAGE_GESAMT" })], (_id, k) => k >= 2, 5);
    expect(out.get("a")).toEqual([0, 0, 18, 12, 0]);
  });

  it("Ausblick: die 18 Tage je Person gelten in jedem Monat neu – endet ein Einsatz, bekommt der andere die Tage", () => {
    const out = planAusblick([inp("a", "p1"), inp("b", "p1")], (id, k) => (id === "a" ? k < 2 : k >= 1), 4);
    expect(out.get("a")).toEqual([18, 9, 0, 0]);
    expect(out.get("b")).toEqual([0, 9, 18, 18]);
  });

  it("Vormonat: auch über den Jahreswechsel", () => {
    expect(vormonat("2026-12-16")).toBe("2026-11");
    expect(vormonat("2027-01-03")).toBe("2026-12");
    expect(vormonat("2027-03-31")).toBe("2027-02");
  });

  describe("mit Einsätzen", () => {
    let david: Actor, ceo: Actor, setupId: string;
    beforeAll(async () => {
      process.env.FEATURE_BESETZUNG = "true";
      resetConfigCacheForTests();
      const s = await ensureSeed();
      setupId = s.setupId;
      david = await actorFor("david");
      ceo = await actorFor("clemens");
    });
    const engagement = async (vk = "900", ek = "600", name = `Pia Plan ${u()} (fiktiv)`) => {
      const opp = await createOpportunity(david, { setupId, title: `Plan ${u()}`, needDescription: "Einsatz für den Planumsatz (fiktiv).", kind: "FREELANCER_EXPERTE" });
      const q = await quickFill(david, opp.id, { title: "Analyst:in", resourceKind: "FREELANCER", newName: name, ekRate: ek, vkRate: vk, desiredStart: plusDaysIso(todayIso(), -100), plannedEnd: plusDaysIso(todayIso(), 200) });
      await db.update(schema.engagements).set({ status: "AKTIV" }).where(eq(schema.engagements.id, q.engagement.id));
      const p = (await db.query.engagementPeriods.findMany({ where: eq(schema.engagementPeriods.engagementId, q.engagement.id) }))[0]!;
      const f = p.rateUnit === "STUNDE" ? 8 : 1;
      return { id: q.engagement.id, freelancerId: q.engagement.freelancerId, periodId: p.id, vkDay: Number(p.vk) * f, ekDay: Number(p.ek) * f, validFrom: p.validFrom };
    };
    const sheet = (engagementId: string, month: string, hours: number, status = "BESTAETIGT") =>
      db.insert(schema.timesheets).values({ workspaceId: david.workspaceId, engagementId, month, status, fileName: `ts-${u()}.pdf`, mimeType: "application/pdf", sha256: u(), uploadedBy: david.userId, ...(status === "BESTAETIGT" ? { confirmedHours: String(hours) } : { readHours: String(hours) }) } as typeof schema.timesheets.$inferInsert);
    const monthBefore = (iso: string, n: number) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1 - n, 1)).toISOString().slice(0, 7);

    it("ein Vollzeit-Einsatz steht mit Satz × 18 im Planumsatz, mit Einkauf und Marge", async () => {
      const e = await engagement();
      const l = (await planumsatz([e.id])).get(e.id)!;
      expect(l).toMatchObject({ days: 18, quotaLeft: null, revenue: e.vkDay * 18, cost: e.ekDay * 18, rateExpired: false, paused: false });
      expect(await revenueKpis([e.id], new Set())).toEqual({ revenueMonth: e.vkDay * 18, expiringMonth: 0, rateExpired: 0 });
      expect(await revenueKpis([e.id], new Set([e.id]))).toMatchObject({ expiringMonth: e.vkDay * 18 });
    });

    it("der vereinbarte Umfang kürzt den Planumsatz", async () => {
      const e = await engagement();
      await db.update(schema.engagementPeriods).set({ scopeAmount: 2, scopeUnit: "TAGE_PRO_WOCHE" }).where(eq(schema.engagementPeriods.id, e.periodId));
      expect((await planumsatz([e.id])).get(e.id)!.revenue).toBeCloseTo(e.vkDay * 7.2, 6);
    });

    it("zwei Einsätze derselben Person teilen sich 18 Tage; getrennt abgefragt zählt jeder voll", async () => {
      const a = await engagement("900");
      const b = await engagement("1200");
      await db.update(schema.engagements).set({ freelancerId: a.freelancerId }).where(eq(schema.engagements.id, b.id));
      const plan = await planumsatz([a.id, b.id]);
      expect(plan.get(a.id)!.days + plan.get(b.id)!.days).toBeCloseTo(18, 6);
      expect((await revenueKpis([a.id, b.id], new Set())).revenueMonth).toBe(Math.round((a.vkDay + b.vkDay) * 9));
      expect((await planumsatz([a.id])).get(a.id)!.days).toBe(18);
    });

    it("ein pausierter Einsatz zählt nicht mit", async () => {
      const e = await engagement();
      await db.update(schema.engagements).set({ status: "PAUSIERT" }).where(eq(schema.engagements.id, e.id));
      expect((await planumsatz([e.id])).get(e.id)).toMatchObject({ days: 0, revenue: 0, paused: true });
      expect((await revenueKpis([e.id], new Set())).revenueMonth).toBe(0);
    });

    it("Kontingent: die Stunden der Timesheets seit Beginn der Konditionen zehren es auf – der laufende Monat und Älteres zählen nicht", async () => {
      const e = await engagement();
      await db.update(schema.engagementPeriods).set({ scopeAmount: 30, scopeUnit: "TAGE_GESAMT" }).where(eq(schema.engagementPeriods.id, e.periodId));
      const today = todayIso();
      expect((await planumsatz([e.id])).get(e.id)).toMatchObject({ days: 18, quotaLeft: 30 });
      await sheet(e.id, monthBefore(today, 1), 160);
      await sheet(e.id, monthBefore(today, 2), 40, "HOCHGELADEN");
      expect((await planumsatz([e.id])).get(e.id)).toMatchObject({ days: 5, quotaLeft: 5, revenue: e.vkDay * 5 });
      await sheet(e.id, today.slice(0, 7), 80);
      await sheet(e.id, monthBefore(e.validFrom, 1), 400);
      expect((await planumsatz([e.id])).get(e.id)!.quotaLeft).toBe(5);
      await sheet(e.id, monthBefore(today, 3), 80);
      expect((await planumsatz([e.id])).get(e.id)).toMatchObject({ days: 0, quotaLeft: 0, revenue: 0 });
    });

    it("eine Satzänderung füllt das Kontingent nicht wieder auf", async () => {
      const e = await engagement();
      const today = todayIso();
      await db.update(schema.engagementPeriods).set({ scopeAmount: 30, scopeUnit: "TAGE_GESAMT", validTo: plusDaysIso(today, -31) }).where(eq(schema.engagementPeriods.id, e.periodId));
      const old = (await db.query.engagementPeriods.findFirst({ where: eq(schema.engagementPeriods.id, e.periodId) }))!;
      const { id: _i, createdAt: _c, ...rest } = old;
      void _i; void _c;
      await db.insert(schema.engagementPeriods).values({ ...rest, validFrom: plusDaysIso(today, -30), validTo: null, vk: String(Number(old.vk) + 10) });
      await sheet(e.id, monthBefore(today, 2), 160);
      await sheet(e.id, monthBefore(today, 3), 40);
      const l = (await planumsatz([e.id])).get(e.id)!;
      expect(l.quotaLeft).toBe(5);
      expect(l.days).toBe(5);
      expect(l.vkPerDay).toBeGreaterThan(e.vkDay);
    });

    it("eine erst künftig beginnende Zeile zählt bei einem laufenden Einsatz nicht – es gilt der Satz von heute", async () => {
      const e = await engagement("900");
      const old = (await db.query.engagementPeriods.findFirst({ where: eq(schema.engagementPeriods.id, e.periodId) }))!;
      const { id: _i, createdAt: _c, ...rest } = old;
      void _i; void _c;
      await db.insert(schema.engagementPeriods).values({ ...rest, validFrom: plusDaysIso(todayIso(), 40), vk: String(Number(old.vk) * 2) });
      expect((await planumsatz([e.id])).get(e.id)).toMatchObject({ vkPerDay: e.vkDay, rateExpired: false });
    });

    it("ohne heute gültigen Satz gilt der jüngste hinterlegte – und der Einsatz wird als „Satz abgelaufen“ gezählt", async () => {
      const e = await engagement();
      await db.update(schema.engagementPeriods).set({ validTo: plusDaysIso(todayIso(), -5) }).where(eq(schema.engagementPeriods.id, e.periodId));
      expect((await planumsatz([e.id])).get(e.id)).toMatchObject({ rateExpired: true, revenue: e.vkDay * 18 });
      expect((await revenueKpis([e.id], new Set())).rateExpired).toBe(1);
    });

    it("ohne Verkaufssatz steht der Einsatz nicht im Umsatz; ohne Einkaufssatz ohne Kosten", async () => {
      const e = await engagement();
      await db.update(schema.engagementPeriods).set({ ek: null }).where(eq(schema.engagementPeriods.id, e.periodId));
      expect((await planumsatz([e.id])).get(e.id)!.cost).toBeNull();
      await db.update(schema.engagementPeriods).set({ vk: null }).where(eq(schema.engagementPeriods.id, e.periodId));
      expect((await planumsatz([e.id])).has(e.id)).toBe(false);
      expect(await revenueKpis([e.id], new Set())).toEqual({ revenueMonth: null, expiringMonth: null, rateExpired: 0 });
      expect(await revenueKpis([], new Set())).toEqual({ revenueMonth: null, expiringMonth: null, rateExpired: 0 });
    });

    it("die Auswertung der Geschäftsführung rechnet mit demselben Planumsatz", async () => {
      const before = await gfReport(ceo);
      const e = await engagement("1000", "700");
      await db.update(schema.engagementPeriods).set({ scopeAmount: 50, scopeUnit: "PROZENT" }).where(eq(schema.engagementPeriods.id, e.periodId));
      const after = await gfReport(ceo);
      expect(after.totals.revenue - before.totals.revenue).toBe(e.vkDay * 9);
      // überschrittenes Ende: zählt wie auf der Kachel nicht mit
      await db.update(schema.engagements).set({ plannedEnd: plusDaysIso(todayIso(), -3) }).where(eq(schema.engagements.id, e.id));
      expect((await gfReport(ceo)).totals.revenue).toBe(before.totals.revenue);
      await db.update(schema.engagements).set({ plannedEnd: plusDaysIso(todayIso(), 200) }).where(eq(schema.engagements.id, e.id));
      expect(after.totals.margin - before.totals.margin).toBe((e.vkDay - e.ekDay) * 9);
    });

    it("Ist-Umsatz: bestätigte Timesheets zählen, hochgeladene stehen als vorläufig; Stunden × Satz je Stunde", async () => {
      const e = await engagement("800");
      const month = "2031-05";
      await db.update(schema.engagementPeriods).set({ validFrom: "2031-01-01" }).where(eq(schema.engagementPeriods.id, e.periodId));
      await sheet(e.id, month, 100);
      const other = await engagement("800");
      await db.update(schema.engagementPeriods).set({ validFrom: "2031-01-01" }).where(eq(schema.engagementPeriods.id, other.periodId));
      await sheet(other.id, month, 40, "HOCHGELADEN");
      const noRate = await engagement();
      await db.update(schema.engagementPeriods).set({ vk: null }).where(eq(schema.engagementPeriods.id, noRate.periodId));
      await sheet(noRate.id, month, 10);
      const r = await istUmsatz(david.workspaceId, month, [e.id, other.id, noRate.id]);
      expect(r).toEqual({ month, confirmed: Math.round((e.vkDay / 8) * 100), provisional: Math.round((other.vkDay / 8) * 40), sheetsConfirmed: 1, sheetsProvisional: 1, withoutRate: 1 });
      expect(await istUmsatz(david.workspaceId, "2031-06", [e.id])).toMatchObject({ confirmed: 0, provisional: 0, sheetsConfirmed: 0 });
      expect(await istUmsatz(david.workspaceId, month, [])).toMatchObject({ confirmed: 0, sheetsConfirmed: 0 });
    });
  });

  describe("eine Quelle", () => {
    const root = process.cwd();
    const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = path.join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) ? [p] : []; });
    const src = files(path.join(root, "src")).filter((f) => !f.includes("/db/migrations/"));
    it("die Zahl der Plantage steht genau einmal; niemand rechnet mit einer eigenen 20 oder 18", () => {
      const own = src.filter((f) => /(DAYS_PER_MONTH|ARBEITSTAGE_JE_MONAT|const DAYS = \d+)/.test(readFileSync(f, "utf8"))).map((f) => path.relative(root, f));
      expect(own).toEqual([]);
      const defs = src.filter((f) => /PLAN_TAGE_JE_MONAT = \d+/.test(readFileSync(f, "utf8"))).map((f) => path.relative(root, f));
      expect(defs).toEqual(["src/modules/kennzahlen/regeln.ts"]);
      const literal = src.filter((f) => /(vkPerDay|pipelinePerDay|pipelineWeighted|perDay)\w*\)?\s*\* (20|18|PLAN_TAGE_JE_MONAT|DAYS)\b/.test(readFileSync(f, "utf8"))).map((f) => path.relative(root, f));
      expect(literal).toEqual([]);
    });
    it("Start, Sales-Ops-Sicht, Ausblick und Auswertung holen den Planumsatz aus der einen Quelle", () => {
      const gf = readFileSync(path.join(root, "src/modules/overview/gf.ts"), "utf8");
      const rep = readFileSync(path.join(root, "src/modules/reporting/gf.ts"), "utf8");
      expect(gf).toMatch(/await planumsatz\(engagementIds, today\)/);
      expect(gf).toMatch(/planAusblick\(/);
      expect(gf).not.toMatch(/rateUnit === "STUNDE"/);
      expect(rep).toMatch(/await planumsatz\(ids, today\)/);
      expect(rep).not.toMatch(/rateUnit === "STUNDE"/);
      expect(readFileSync(path.join(root, "src/app/start/page.tsx"), "utf8")).toMatch(/revenueKpis\(running\.map/);
    });
  });
});

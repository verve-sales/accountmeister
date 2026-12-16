import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { ForbiddenError } from "@/lib/errors";
import { backofficeUserIds } from "@/modules/conversion/profile";
import { canEditPurchase, canSeePurchase, purchaseOverview, purchasePeriod, saveFreelancerTerms, savePurchaseRates } from "@/modules/engagements/purchase";
import { loadActor, type Actor } from "@/modules/identity/actor";
import { canSeeMarge, monatsAnteil, monatsmarge } from "@/modules/kennzahlen/marge";
import { createOpportunity } from "@/modules/opportunities/service";
import { quickFill } from "@/modules/staffing/service";
import { previousMonth } from "@/modules/timesheets/service";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten.
const u = () => Math.random().toString(36).slice(2, 8);

describe("e182 Einkaufskonditionen und Monatsmarge", () => {
  let david: Actor, ceo: Actor, bo: Actor, sops: Actor, setupId: string, ws: string;
  const today = todayIso();
  const prev = previousMonth(today);
  beforeAll(async () => {
    process.env.FEATURE_BESETZUNG = "true";
    resetConfigCacheForTests();
    const s = await ensureSeed();
    setupId = s.setupId;
    ws = s.workspaceId;
    david = await actorFor("david");
    ceo = await actorFor("clemens");
    if (!(await backofficeUserIds(ws)).length) {
      const team = (await db.query.teams.findMany({ where: eq(schema.teams.workspaceId, ws) })).find((t) => /backoffice/i.test(t.name) || /backoffice/i.test(t.key ?? ""))!;
      await db.insert(schema.teamMembers).values({ teamId: team.id, userId: (await actorFor("nina")).userId, role: "MITGLIED" }).onConflictDoNothing();
    }
    bo = (await loadActor((await backofficeUserIds(ws))[0]!))!;
    const [so] = await db.insert(schema.users).values({ workspaceId: ws, email: `${u()}@verve.example`, displayName: `Sam Salesops ${u()} (fiktiv)` }).returning();
    await db.insert(schema.roleAssignments).values({ workspaceId: ws, userId: so!.id, role: "SALES_OPS" });
    sops = (await loadActor(so!.id))!;
  });
  const engagement = async (ek: string | null = "600", vk = "900") => {
    const opp = await createOpportunity(david, { setupId, title: `EK ${u()}`, needDescription: "Einsatz für Einkauf und Marge (fiktiv).", kind: "FREELANCER_EXPERTE" });
    const name = `Finn Freelancer ${u()} (fiktiv)`;
    const q = await quickFill(david, opp.id, { title: "Analyst:in", resourceKind: "FREELANCER", newName: name, ekRate: ek ?? "600", vkRate: vk, desiredStart: plusDaysIso(today, -120), plannedEnd: plusDaysIso(today, 120) });
    await db.update(schema.engagements).set({ status: "AKTIV", actualStart: plusDaysIso(today, -120) }).where(eq(schema.engagements.id, q.engagement.id));
    const p = (await db.query.engagementPeriods.findMany({ where: eq(schema.engagementPeriods.engagementId, q.engagement.id) }))[0]!;
    await db.update(schema.engagementPeriods).set({ validFrom: plusDaysIso(today, -120), ...(ek === null ? { ek: null } : {}) }).where(eq(schema.engagementPeriods.id, p.id));
    const f = p.rateUnit === "STUNDE" ? 1 : 8;
    return { id: q.engagement.id, freelancerId: q.engagement.freelancerId!, name, periodId: p.id, unit: p.rateUnit, vkHour: Number(p.vk) / f, ekHour: ek === null ? null : Number(p.ek) / f };
  };
  const periods = (id: string) => db.query.engagementPeriods.findMany({ where: eq(schema.engagementPeriods.engagementId, id) });
  const sheet = (engagementId: string, month: string, hours: number, status = "BESTAETIGT") =>
    db.insert(schema.timesheets).values({ workspaceId: ws, engagementId, month, status, fileName: `ts-${u()}.pdf`, mimeType: "application/pdf", sha256: u(), uploadedBy: david.userId, ...(status === "BESTAETIGT" ? { confirmedHours: String(hours) } : { readHours: String(hours) }) } as typeof schema.timesheets.$inferInsert);

  describe("Einkaufskonditionen", () => {
    it("sehen: Geschäftsführung, Sales Operations, Backoffice – pflegen: Geschäftsführung und Sales Operations", async () => {
      for (const a of [ceo, sops, bo]) expect(await canSeePurchase(a)).toBe(true);
      expect([canEditPurchase(ceo), canEditPurchase(sops), canEditPurchase(bo)]).toEqual([true, true, false]);
      for (const k of ["david", "lars", "petra"] as const) {
        const a = await actorFor(k);
        if ((await backofficeUserIds(ws)).includes(a.userId)) continue;
        expect(await canSeePurchase(a), k).toBe(false);
        await expect(purchaseOverview(a)).rejects.toBeInstanceOf(ForbiddenError);
        await expect(savePurchaseRates(a, [])).rejects.toBeInstanceOf(ForbiddenError);
        await expect(saveFreelancerTerms(a, { freelancerId: "x", paymentTermDays: 30 })).rejects.toBeInstanceOf(ForbiddenError);
      }
      await expect(savePurchaseRates(bo, [])).rejects.toBeInstanceOf(ForbiddenError);
      expect((await purchaseOverview(bo)).canEdit).toBe(false);
    });

    it("die Übersicht zeigt Freelancer-Einsätze mit geltendem Satz; was fehlt, steht oben und wird gezählt; kein Verkaufssatz", async () => {
      const ok = await engagement("600");
      const missing = await engagement(null);
      const o = await purchaseOverview(sops);
      const rOk = o.rows.find((r) => r.engagementId === ok.id)!;
      const rMissing = o.rows.find((r) => r.engagementId === missing.id)!;
      expect(rOk).toMatchObject({ freelancer: ok.name, missing: false, rateUnit: ok.unit, hasPeriod: true });
      expect(Number(rOk.ek)).toBeGreaterThan(0);
      expect(rMissing).toMatchObject({ missing: true, ek: null });
      expect(o.rows.indexOf(rMissing)).toBeLessThan(o.rows.indexOf(rOk));
      expect(o.missing).toBe(o.rows.filter((r) => r.missing).length);
      expect(o.rows.every((r) => !("vk" in r) && !("margin" in r))).toBe(true);
      expect(o.rows.findIndex((r) => !r.missing)).toBe(o.missing);
    });

    it("beendete Einsätze und Interne stehen nicht in der Übersicht", async () => {
      const done = await engagement();
      await db.update(schema.engagements).set({ status: "ABGESCHLOSSEN" }).where(eq(schema.engagements.id, done.id));
      const intern = await engagement();
      await db.update(schema.engagements).set({ freelancerId: null, internalUserId: david.userId }).where(eq(schema.engagements.id, intern.id));
      const ids = (await purchaseOverview(ceo)).rows.map((r) => r.engagementId);
      expect(ids).not.toContain(done.id);
      expect(ids).not.toContain(intern.id);
    });

    it("jeder Aufruf wird protokolliert – ohne Werte", async () => {
      await purchaseOverview(sops);
      const a = await db.query.auditEvents.findFirst({ where: and(eq(schema.auditEvents.action, "purchase.viewed"), eq(schema.auditEvents.actorUserId, sops.userId)) });
      expect(a).toBeTruthy();
      expect(Object.keys(a!.changes as object)).toEqual(["einsaetze"]);
    });

    it("ohne „gilt ab“ wird der geltende Satz richtiggestellt: keine neue Zeile, der Satz steht nicht im Protokoll", async () => {
      const e = await engagement(null);
      const r = await savePurchaseRates(sops, [{ engagementId: e.id, ek: "72,50", validFrom: "" }]);
      expect(r).toEqual({ saved: 1, failed: [] });
      const ps = await periods(e.id);
      expect(ps).toHaveLength(1);
      expect(Number(ps[0]!.ek)).toBe(72.5);
      const audit = await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, e.id), eq(schema.auditEvents.action, "engagement.corrected")) });
      expect(audit).toHaveLength(1);
      expect(audit[0]!.changes).toEqual({ ek: "geändert", weg: "Einkaufskonditionen" });
      expect(JSON.stringify(audit[0]!.changes)).not.toContain("72");
      expect((await purchaseOverview(sops)).rows.find((x) => x.engagementId === e.id)!.missing).toBe(false);
    });

    it("mit „gilt ab“ entsteht eine neue Zeile ab dem Datum; die bisherige gilt für die Zeit davor weiter", async () => {
      const e = await engagement("600");
      const from = plusDaysIso(today, 14);
      const before = (await periods(e.id))[0]!;
      const r = await savePurchaseRates(ceo, [{ engagementId: e.id, ek: "88", validFrom: from }]);
      expect(r).toEqual({ saved: 1, failed: [] });
      const ps = (await periods(e.id)).filter((p) => !p.supersededById).sort((a, b) => a.validFrom.localeCompare(b.validFrom));
      expect(ps).toHaveLength(2);
      expect(Number(ps[0]!.ek)).toBe(Number(before.ek));
      expect(ps[1]).toMatchObject({ validFrom: from, rateUnit: before.rateUnit });
      expect(Number(ps[1]!.ek)).toBe(88);
      expect(Number(ps[1]!.vk)).toBe(Number(before.vk));
      // heute gilt noch der alte Satz
      expect(Number(purchasePeriod(await periods(e.id), today)!.ek)).toBe(Number(before.ek));
    });

    it("„gilt ab“ zweimal mit demselben Satz legt keine zweite Zeile an; am selben Starttag wird die Zeile selbst geändert", async () => {
      const e = await engagement("600");
      const from = plusDaysIso(today, 14);
      await savePurchaseRates(ceo, [{ engagementId: e.id, ek: "88", validFrom: from }]);
      expect(await savePurchaseRates(ceo, [{ engagementId: e.id, ek: "88", validFrom: from }])).toEqual({ saved: 0, failed: [] });
      expect(await periods(e.id)).toHaveLength(2);
      expect(await savePurchaseRates(ceo, [{ engagementId: e.id, ek: "90", validFrom: from }])).toEqual({ saved: 1, failed: [] });
      const ps = (await periods(e.id)).sort((a, b) => a.validFrom.localeCompare(b.validFrom));
      expect(ps).toHaveLength(2);
      expect(Number(ps[1]!.ek)).toBe(90);
      expect(ps.every((p) => !p.supersededById)).toBe(true);
    });

    it("„gilt ab“ lässt eine schon hinterlegte spätere Zeile mit ihrem Verkaufssatz stehen, gibt ihr aber den neuen Einkaufssatz", async () => {
      const e = await engagement("600", "900");
      const base = (await periods(e.id))[0]!;
      const { id: _i, createdAt: _c, ...rest } = base;
      void _i; void _c;
      const laterFrom = plusDaysIso(today, 60);
      await db.insert(schema.engagementPeriods).values({ ...rest, validFrom: laterFrom, vk: "1000" });
      const from = plusDaysIso(today, 10);
      expect(await savePurchaseRates(ceo, [{ engagementId: e.id, ek: "70", validFrom: from }])).toEqual({ saved: 1, failed: [] });
      const ps = (await periods(e.id)).sort((a, b) => a.validFrom.localeCompare(b.validFrom));
      expect(ps.map((p) => [p.validFrom, Number(p.vk), Number(p.ek)])).toEqual([[base.validFrom, Number(base.vk), Number(base.ek)], [from, Number(base.vk), 70], [laterFrom, 1000, 70]]);
      expect(ps[1]!.validTo).toBe(plusDaysIso(laterFrom, -1));
      expect((await purchaseOverview(ceo)).rows.find((r) => r.engagementId === e.id)!.next).toMatchObject({ validFrom: from });
    });

    it("„gilt ab“ vor dem Beginn der Konditionen, ein Datum, das es nicht gibt, und ein Datum in ferner Zukunft werden abgelehnt", async () => {
      const e = await engagement("600");
      const first = (await periods(e.id))[0]!.validFrom;
      for (const [validFrom, msg] of [[plusDaysIso(first, -10), /vor dem Beginn der Konditionen/], ["2027-02-31", /kein gültiges Datum/], [plusDaysIso(today, 900), /mehr als zwei Jahre/]] as const) {
        const r = await savePurchaseRates(sops, [{ engagementId: e.id, ek: "70", validFrom }]);
        expect(r.saved).toBe(0);
        expect(r.failed[0]!.error).toMatch(msg);
        expect(r.failed[0]!.label).not.toBe("unbekannter Einsatz");
      }
      expect(await periods(e.id)).toHaveLength(1);
    });

    it("hat inzwischen jemand anderes den Satz geändert, wird nicht überschrieben", async () => {
      const e = await engagement("600");
      const shown = String((await periods(e.id))[0]!.ek);
      await savePurchaseRates(ceo, [{ engagementId: e.id, ek: "650", validFrom: "", expected: shown }]);
      const r = await savePurchaseRates(sops, [{ engagementId: e.id, ek: "700", validFrom: "", expected: shown }]);
      expect(r.saved).toBe(0);
      expect(r.failed[0]!.error).toMatch(/inzwischen von jemand anderem geändert/);
      expect(Number((await periods(e.id))[0]!.ek)).toBe(650);
      expect((await savePurchaseRates(sops, [{ engagementId: e.id, ek: "700", validFrom: "", expected: "650.00" }])).saved).toBe(1);
    });

    it("mehrere Einsätze in einem Arbeitsgang; ein fehlerhafter hält die anderen nicht auf und wird genannt", async () => {
      const a = await engagement(null);
      const b = await engagement(null);
      const r = await savePurchaseRates(sops, [{ engagementId: a.id, ek: "70", validFrom: "" }, { engagementId: b.id, ek: "abc", validFrom: "" }, { engagementId: "00000000-0000-4000-8000-000000000000", ek: "70", validFrom: "" }]);
      expect(r.saved).toBe(1);
      expect(r.failed.map((f) => f.engagementId)).toEqual([b.id, "00000000-0000-4000-8000-000000000000"]);
      expect(r.failed[0]!.error).toMatch(/Einkaufssatz als Betrag/);
      expect(Number((await periods(a.id))[0]!.ek)).toBe(70);
      expect((await periods(b.id))[0]!.ek).toBeNull();
    });

    it.each(["0", "0,00", "-5", "100000", "12,345", ""])("Einkaufssatz „%s“ wird abgelehnt", async (ek) => {
      const e = await engagement("600");
      const r = await savePurchaseRates(sops, [{ engagementId: e.id, ek, validFrom: "" }]);
      expect(r.saved).toBe(0);
      expect(r.failed).toHaveLength(1);
      expect(Number((await periods(e.id))[0]!.ek)).toBe(600 * (e.unit === "STUNDE" ? 1 : 1));
    });

    it("derselbe Satz noch einmal ändert nichts; ein doppelter Einsatz in der Eingabe wird abgelehnt; Interne haben keinen Einkaufssatz", async () => {
      const e = await engagement("600");
      const cur = (await periods(e.id))[0]!;
      expect(await savePurchaseRates(sops, [{ engagementId: e.id, ek: String(Number(cur.ek)), validFrom: "" }])).toEqual({ saved: 0, failed: [] });
      expect(await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, e.id), eq(schema.auditEvents.action, "engagement.corrected")) })).toHaveLength(0);
      await expect(savePurchaseRates(sops, [{ engagementId: e.id, ek: "1", validFrom: "" }, { engagementId: e.id, ek: "2", validFrom: "" }])).rejects.toThrow(/doppelt/);
      await db.update(schema.engagements).set({ freelancerId: null, internalUserId: david.userId }).where(eq(schema.engagements.id, e.id));
      expect((await savePurchaseRates(sops, [{ engagementId: e.id, ek: "70", validFrom: "" }])).failed[0]!.error).toMatch(/nur bei Freelancer/);
    });

    it("Zahlungsziel: setzen, leeren, Grenzen; protokolliert ohne Wert", async () => {
      const e = await engagement();
      await saveFreelancerTerms(sops, { freelancerId: e.freelancerId, paymentTermDays: 45 });
      expect((await db.query.freelancers.findFirst({ where: eq(schema.freelancers.id, e.freelancerId) }))!.paymentTermDays).toBe(45);
      expect((await purchaseOverview(sops)).rows.find((r) => r.engagementId === e.id)!.paymentTermDays).toBe(45);
      await saveFreelancerTerms(sops, { freelancerId: e.freelancerId, paymentTermDays: 45 });
      const audit = await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, e.freelancerId), eq(schema.auditEvents.action, "freelancer.terms_saved")) });
      expect(audit).toHaveLength(1);
      expect(JSON.stringify(audit[0]!.changes)).not.toContain("45");
      await saveFreelancerTerms(ceo, { freelancerId: e.freelancerId, paymentTermDays: null });
      expect((await db.query.freelancers.findFirst({ where: eq(schema.freelancers.id, e.freelancerId) }))!.paymentTermDays).toBeNull();
      await expect(saveFreelancerTerms(sops, { freelancerId: e.freelancerId, paymentTermDays: 400 })).rejects.toThrow(/0 bis 365/);
      await expect(saveFreelancerTerms(sops, { freelancerId: e.freelancerId, paymentTermDays: 1.5 })).rejects.toThrow(/0 bis 365/);
      await expect(saveFreelancerTerms(sops, { freelancerId: "gibt-es-nicht", paymentTermDays: 30 })).rejects.toThrow(/nicht gefunden/);
    });
  });

  describe("Monatsmarge", () => {
    it("nur die Geschäftsführung – Sales Operations und Backoffice nicht; der Aufruf wird protokolliert", async () => {
      expect(canSeeMarge(ceo)).toBe(true);
      for (const a of [sops, bo, david]) {
        expect(canSeeMarge(a)).toBe(false);
        await expect(monatsmarge(a, prev)).rejects.toBeInstanceOf(ForbiddenError);
      }
      await monatsmarge(ceo, prev);
      const audit = await db.query.auditEvents.findFirst({ where: and(eq(schema.auditEvents.action, "report.margin_viewed"), eq(schema.auditEvents.actorUserId, ceo.userId)) });
      expect(audit!.changes).toEqual({ monat: prev });
    });

    it("Ist je Einsatz: Stunden × Sätze je Stunde, Marge = Umsatz − Einkauf, Anteil vom Umsatz", async () => {
      const e = await engagement("600", "900");
      await sheet(e.id, prev, 120);
      const row = (await monatsmarge(ceo, prev)).rows.find((r) => r.engagementId === e.id)!;
      expect(row).toMatchObject({ freelancer: e.name, sheet: "BESTAETIGT", hours: 120, vkHour: e.vkHour, ekHour: e.ekHour, revenue: Math.round(120 * e.vkHour), cost: Math.round(120 * e.ekHour!), margin: Math.round(120 * (e.vkHour - e.ekHour!)) });
      expect(row.marginShare).toBeCloseTo((e.vkHour - e.ekHour!) / e.vkHour, 9);
    });

    it("vorläufig und fehlend sind getrennt: die Kacheln zählen nur Bestätigtes, die Summe auch Vorläufiges; Fehlendes nirgends", async () => {
      const before = await monatsmarge(ceo, prev);
      const a = await engagement("600", "900");
      const b = await engagement("500", "800");
      const c = await engagement("500", "800");
      await sheet(a.id, prev, 100);
      await sheet(b.id, prev, 50, "HOCHGELADEN");
      const after = await monatsmarge(ceo, prev);
      const mA = Math.round(100 * (a.vkHour - a.ekHour!));
      const mB = Math.round(50 * (b.vkHour - b.ekHour!));
      expect(after.confirmed.margin - before.confirmed.margin).toBe(mA);
      expect(after.withProvisional.margin - before.withProvisional.margin).toBe(mA + mB);
      expect(after.rows.find((r) => r.engagementId === b.id)!.sheet).toBe("VORLAEUFIG");
      expect(after.rows.find((r) => r.engagementId === c.id)).toMatchObject({ sheet: "FEHLT", hours: null, revenue: null, margin: null });
      expect(after.counts.missing - before.counts.missing).toBe(1);
      expect(after.counts.provisional - before.counts.provisional).toBe(1);
      expect(after.counts.confirmed - before.counts.confirmed).toBe(1);
      expect(after.counts.engagements - before.counts.engagements).toBe(3);
    });

    it("ohne Einkaufssatz gibt es keine Marge: die Zeile zeigt den Umsatz, zählt in keiner Summe und wird gemeldet", async () => {
      const before = await monatsmarge(ceo, prev);
      const e = await engagement(null, "900");
      await sheet(e.id, prev, 100);
      const after = await monatsmarge(ceo, prev);
      expect(after.rows.find((r) => r.engagementId === e.id)).toMatchObject({ ekHour: null, cost: null, margin: null, revenue: Math.round(100 * e.vkHour) });
      expect(after.confirmed.revenue).toBe(before.confirmed.revenue);
      expect(after.counts.withoutEk - before.counts.withoutEk).toBe(1);
    });

    it("Soll: Planstunden nach dem Planumsatz (18 Tage × 8, anteilig nach Umfang) × dieselben Sätze", async () => {
      const e = await engagement("600", "900");
      await db.update(schema.engagementPeriods).set({ scopeAmount: 50, scopeUnit: "PROZENT" }).where(eq(schema.engagementPeriods.id, e.periodId));
      const row = (await monatsmarge(ceo, prev)).rows.find((r) => r.engagementId === e.id)!;
      expect(row).toMatchObject({ planHours: 72, planRevenue: Math.round(72 * e.vkHour), planCost: Math.round(72 * e.ekHour!), planMargin: Math.round(72 * (e.vkHour - e.ekHour!)), quota: null });
    });

    it("Soll anteilig: ein Einsatz, der mitten im Monat beginnt oder endet, plant nur für seinen Teil", async () => {
      expect(monatsAnteil({ actualStart: "2026-11-16", plannedStart: null, actualEnd: null, plannedEnd: null }, "2026-11")).toBeCloseTo(15 / 30, 9);
      expect(monatsAnteil({ actualStart: "2026-01-01", plannedStart: null, actualEnd: "2026-11-10", plannedEnd: null }, "2026-11")).toBeCloseTo(10 / 30, 9);
      expect(monatsAnteil({ actualStart: null, plannedStart: null, actualEnd: null, plannedEnd: null }, "2026-11")).toBe(1);
      expect(monatsAnteil({ actualStart: "2026-12-01", plannedStart: null, actualEnd: null, plannedEnd: null }, "2026-11")).toBe(0);
      expect(monatsAnteil({ actualStart: null, plannedStart: "2026-10-01", actualEnd: null, plannedEnd: "2026-10-31" }, "2026-11")).toBe(0);
      const e = await engagement("600", "900");
      const end = `${prev}-15`;
      await db.update(schema.engagements).set({ status: "ABGESCHLOSSEN", actualEnd: end, plannedEnd: end }).where(eq(schema.engagements.id, e.id));
      const row = (await monatsmarge(ceo, prev)).rows.find((r) => r.engagementId === e.id)!;
      const days = new Date(Date.UTC(Number(prev.slice(0, 4)), Number(prev.slice(5, 7)), 0)).getUTCDate();
      expect(row.planHours).toBeCloseTo(144 * (15 / days), 1);
    });

    it("die Soll-Marge zählt nur Zeilen mit Einkaufssatz – Plan und Ist stehen auf derselben Grundlage", async () => {
      const before = await monatsmarge(ceo, prev);
      const e = await engagement(null, "900");
      const after = await monatsmarge(ceo, prev);
      expect(after.rows.find((r) => r.engagementId === e.id)).toMatchObject({ planCost: null, planMargin: null });
      expect(after.withProvisional.planRevenue).toBe(before.withProvisional.planRevenue);
      expect(after.withProvisional.planMargin).toBe(before.withProvisional.planMargin);
    });

    it("in jeder Zeile gilt Marge = Umsatz − Einkauf auf den Euro; die Summe ist die Summe der Zeilen", async () => {
      const e = await engagement("617", "933");
      await sheet(e.id, prev, 133.5);
      const r = await monatsmarge(ceo, prev);
      for (const x of r.rows) if (x.margin != null) expect(x.margin).toBe(x.revenue! - x.cost!);
      const withMargin = r.rows.filter((x) => x.sheet !== "FEHLT" && x.margin != null);
      expect(r.withProvisional.margin).toBe(withMargin.reduce((n, x) => n + x.margin!, 0));
      expect(r.withProvisional.revenue).toBe(withMargin.reduce((n, x) => n + x.revenue!, 0));
    });

    it("Kontingent: gesamt, verbraucht bis einschließlich des Monats, Rest – und der Plan endet am Rest", async () => {
      const e = await engagement("600", "900");
      await db.update(schema.engagementPeriods).set({ scopeAmount: 30, scopeUnit: "TAGE_GESAMT" }).where(eq(schema.engagementPeriods.id, e.periodId));
      await sheet(e.id, previousMonth(`${prev}-15`), 160);
      await sheet(e.id, prev, 40);
      const row = (await monatsmarge(ceo, prev)).rows.find((r) => r.engagementId === e.id)!;
      expect(row.quota).toEqual({ total: 30, used: 25, left: 5 });
      expect(row.planHours).toBe(80);
      const older = (await monatsmarge(ceo, previousMonth(`${prev}-15`))).rows.find((r) => r.engagementId === e.id)!;
      expect(older.quota).toEqual({ total: 30, used: 20, left: 10 });
    });

    it("im Monat galt ein anderer Satz als heute: gerechnet wird mit dem Satz des Monats", async () => {
      const e = await engagement("600", "900");
      await savePurchaseRates(ceo, [{ engagementId: e.id, ek: "720", validFrom: `${today.slice(0, 7)}-01` }]);
      await sheet(e.id, prev, 10);
      const row = (await monatsmarge(ceo, prev)).rows.find((r) => r.engagementId === e.id)!;
      expect(row.ekHour).toBe(e.ekHour);
      await sheet(e.id, today.slice(0, 7), 10);
      const now = (await monatsmarge(ceo, today.slice(0, 7))).rows.find((r) => r.engagementId === e.id)!;
      expect(now.ekHour).toBe(720 / (e.unit === "STUNDE" ? 1 : 8));
    });

    it("Verlauf: sechs Monate bis zum gewählten, der gewählte stimmt mit der Summe überein", async () => {
      const r = await monatsmarge(ceo, prev);
      expect(r.history).toHaveLength(6);
      expect(r.history[0]).toMatchObject({ month: prev, revenue: r.withProvisional.revenue, margin: r.withProvisional.margin, missing: r.counts.missing });
      expect(r.history[1]!.month).toBe(previousMonth(`${prev}-15`));
      expect(new Set(r.history.map((m) => m.month)).size).toBe(6);
    });

    it("Interne stehen nicht in der Monatsmarge", async () => {
      const e = await engagement();
      await db.update(schema.engagements).set({ freelancerId: null, internalUserId: david.userId }).where(eq(schema.engagements.id, e.id));
      await sheet(e.id, prev, 100);
      expect((await monatsmarge(ceo, prev)).rows.some((r) => r.engagementId === e.id)).toBe(false);
    });
  });

  describe("Seiten", () => {
    const read = (f: string) => readFileSync(path.join(process.cwd(), f), "utf8");
    it("die Seite Einkaufskonditionen zeigt weder Verkaufssatz noch Marge und rechnet nichts", () => {
      const page = read("src/app/einsaetze/einkauf/page.tsx");
      expect(page).not.toMatch(/\bvk\b|Verkaufssatz\b.*\{|Marge\b.*\{|marginShare|planumsatz/);
      expect(page).toMatch(/if \(!\(await canSeePurchase\(actor\)\)\) notFound\(\);/);
      // der Dienst reicht den Verkaufssatz nur intern an die neue Konditionszeile weiter – in der Rückgabe steht er nicht
      const mod = read("src/modules/engagements/purchase.ts");
      const rowType = mod.slice(mod.indexOf("export type PurchaseRow"), mod.indexOf("export async function purchaseOverview"));
      expect(rowType).not.toMatch(/\bvk\b|margin/i);
      expect(mod).not.toMatch(/margin/i);
    });
    it("die Monatsmarge ist nur für die Geschäftsführung: Seite, Navigation und Dienst prüfen es", () => {
      expect(read("src/app/ceo/marge/page.tsx")).toMatch(/if \(!canSeeMarge\(actor\)\) notFound\(\);/);
      expect(read("src/app/layout.tsx")).toMatch(/actor\.roles\.has\("CEO"\) \? \{ href: "\/ceo\/marge"/);
      expect(read("src/modules/kennzahlen/marge.ts")).toMatch(/if \(!canSeeMarge\(actor\)\) throw new ForbiddenError/);
    });
    it("die Summenzeile steht im Tabellenfuß und wird nicht mitsortiert oder gefiltert", () => {
      const page = read("src/app/ceo/marge/page.tsx");
      expect(page.indexOf("<tfoot>")).toBeGreaterThan(page.indexOf("</tbody>"));
      expect(page.slice(page.indexOf("<tfoot>"), page.indexOf("</tfoot>"))).toMatch(/<strong>Summe<\/strong>/);
    });
    it("die Aktion prüft erst alle Eingaben und speichert dann; „gilt ab“ ohne Satz speichert nichts", () => {
      const actions = read("src/app/actions.ts");
      const block = actions.slice(actions.indexOf("export async function savePurchaseAction"), actions.indexOf("export async function refreshReceivablesAction"));
      expect(block.indexOf("for (const t of terms) await saveFreelancerTerms")).toBeGreaterThan(block.indexOf("es wurde nichts gespeichert"));
      expect(block.match(/FORM_UUID\.test/g)).toHaveLength(2);
      expect(block).toMatch(/expected: String\(fd\.get\(`was:\$\{engagementId\}`\)/);
    });
    it("die Marge wird an einer Stelle gerechnet; die Seite zieht nur ab, was sie schon bekommen hat", () => {
      const page = read("src/app/ceo/marge/page.tsx");
      expect(page).not.toMatch(/\* x\.(vkHour|ekHour)|x\.hours \* /);
      expect(read("src/modules/kennzahlen/marge.ts")).toMatch(/planumsatz\(ids, ref\)/);
    });
  });
});

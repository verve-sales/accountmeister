import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { ForbiddenError } from "@/lib/errors";
import type { Actor } from "@/modules/identity/actor";
import { RECHNUNG_FRIST_ARBEITSTAGE, backofficeKpis, canSeeBackofficeKpis, forderungenJeMonat, rechnungsStand, refreshReceivables } from "@/modules/kennzahlen/backoffice";
import { backofficeUserIds } from "@/modules/conversion/profile";
import { FixtureMocoClient } from "@/modules/moco/client";
import { loadReceivables, syncReceivables } from "@/modules/moco/receivables";
import { createOpportunity } from "@/modules/opportunities/service";
import { quickFill } from "@/modules/staffing/service";
import { board, previousMonth } from "@/modules/timesheets/service";
import { addWorkdays, plusDaysIso, todayIso } from "@/modules/work/calendar";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten.
const u = () => Math.random().toString(36).slice(2, 8);
const inv = (p: Partial<Parameters<typeof forderungenJeMonat>[0][number]> = {}) => ({ id: Math.floor(Math.random() * 1e9), identifier: `RE-${u()}`, title: "Beratung (fiktiv)", date: "2026-11-04", dueDate: "2026-12-04", status: "sent", gross: 1000, paid: 0, customerId: null, currency: "EUR", ...p });

describe("e181 Backoffice-Kennzahlen", () => {
  describe("Rechnung innerhalb von drei Arbeitstagen – die Regel", () => {
    // Mittwoch, 2. Dezember 2026: Frist endet am Montag, 7. Dezember (Wochenende zählt nicht)
    const received = "2026-12-02";
    it("die Frist sind drei Arbeitstage ab dem Eingang", () => {
      expect(RECHNUNG_FRIST_ARBEITSTAGE).toBe(3);
      expect(rechnungsStand({ received, billed: null, clarify: false }, received).due).toBe("2026-12-07");
      expect(addWorkdays(received, 3)).toBe("2026-12-07");
    });
    it.each<[string | null, string, boolean, string, number]>([
      ["2026-12-02", "2026-12-20", false, "PUENKTLICH", 0],
      ["2026-12-07", "2026-12-20", false, "PUENKTLICH", 0],
      ["2026-11-28", "2026-12-20", false, "PUENKTLICH", 0],
      ["2026-12-08", "2026-12-20", false, "VERSPAETET", 1],
      ["2026-12-14", "2026-12-20", false, "VERSPAETET", 5],
      [null, "2026-12-04", false, "IN_FRIST", 0],
      [null, "2026-12-07", false, "IN_FRIST", 0],
      [null, "2026-12-08", false, "UEBERFAELLIG", 1],
      [null, "2026-12-15", false, "UEBERFAELLIG", 6],
      [null, "2026-12-15", true, "KLAERUNG", 0],
      ["2026-12-09", "2026-12-15", true, "VERSPAETET", 2],
    ])("Rechnung am %s, heute %s, Klärung %s → %s (%s Arbeitstage darüber)", (billed, today, clarify, state, daysLate) => {
      expect(rechnungsStand({ received, billed, clarify }, today)).toMatchObject({ state, daysLate });
    });
    it("Feiertage zählen nicht als Arbeitstag: Eingang am 23.12. – fällig am 29.12. (24. und 28. sind Arbeitstage, 25. bis 27. nicht)", () => {
      expect(rechnungsStand({ received: "2026-12-23", billed: null, clarify: false }, "2026-12-23").due).toBe("2026-12-29");
    });
  });

  describe("Ausstehende Forderungen – die Rechnung", () => {
    const today = "2026-12-16";
    it("je Rechnungsmonat: Anzahl, offener Betrag und der überfällige Teil; neuester Monat zuerst", () => {
      const r = forderungenJeMonat([inv({ date: "2026-11-04", gross: 1000 }), inv({ date: "2026-11-20", dueDate: "2026-12-20", gross: 500 }), inv({ date: "2026-10-05", dueDate: "2026-11-04", gross: 2000 })], today);
      expect(r.months).toEqual([{ month: "2026-11", count: 2, open: 1500, overdueCount: 1, overdueOpen: 1000 }, { month: "2026-10", count: 1, open: 2000, overdueCount: 1, overdueOpen: 2000 }]);
      expect(r).toMatchObject({ total: 3500, count: 3, overdueTotal: 3000, overdueCount: 2 });
    });
    it("teilweise bezahlt: nur der Rest ist offen; voll bezahlt zählt nicht", () => {
      const r = forderungenJeMonat([inv({ status: "partially_paid", gross: 1000, paid: 400 }), inv({ gross: 500, paid: 500 }), inv({ gross: 300, paid: 900 })], today);
      expect(r).toMatchObject({ total: 600, count: 1 });
    });
    it("überfällig ist, was Moco so nennt oder dessen Fälligkeit vorbei ist; heute fällig ist nicht überfällig", () => {
      const r = forderungenJeMonat([inv({ status: "overdue", dueDate: null, identifier: "A" }), inv({ dueDate: today, identifier: "B" }), inv({ dueDate: "2026-12-15", identifier: "C" }), inv({ dueDate: null, identifier: "D" })], today);
      expect(r.overdue.map((x) => x.identifier).sort()).toEqual(["A", "C"]);
      expect(r.overdue.find((x) => x.identifier === "C")!.daysOverdue).toBe(1);
      expect(r.overdue.find((x) => x.identifier === "A")!.daysOverdue).toBe(0);
    });
    it("die überfälligen stehen nach Fälligkeit, die älteste zuerst, mit Kundenname aus der Moco-Firma", () => {
      const r = forderungenJeMonat([inv({ dueDate: "2026-12-01", identifier: "neu", customerId: 7 }), inv({ dueDate: "2026-10-01", identifier: "alt", customerId: 8 })], today, new Map([[7, "Musterwerke GmbH (fiktiv)"]]));
      expect(r.overdue.map((x) => [x.identifier, x.customer])).toEqual([["alt", null], ["neu", "Musterwerke GmbH (fiktiv)"]]);
    });
    it("eine Gutschrift mindert die Forderungen und ist nie überfällig", () => {
      const r = forderungenJeMonat([inv({ gross: 1000 }), inv({ gross: -300, dueDate: "2026-11-01", identifier: "GS" })], today);
      expect(r).toMatchObject({ total: 700, count: 2, overdueCount: 1, overdueTotal: 1000 });
      expect(r.overdue.some((x) => x.identifier === "GS")).toBe(false);
    });
    it("ohne offene Rechnungen ist alles null; mehrere Währungen werden genannt", () => {
      expect(forderungenJeMonat([], today)).toMatchObject({ total: 0, count: 0, months: [], overdue: [], currencies: [] });
      expect(forderungenJeMonat([inv({ currency: "EUR" }), inv({ currency: "CHF" })], today).currencies).toEqual(["CHF", "EUR"]);
    });
  });

  describe("mit Einsätzen und Timesheets", () => {
    let david: Actor, ceo: Actor, bo: Actor, setupId: string, ws: string;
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
      const ids = await backofficeUserIds(ws);
      if (!ids.length) {
        const team = (await db.query.teams.findMany({ where: eq(schema.teams.workspaceId, ws) })).find((t) => /backoffice/i.test(t.name) || /backoffice/i.test(t.key ?? ""))!;
        await db.insert(schema.teamMembers).values({ teamId: team.id, userId: (await actorFor("nina")).userId, role: "MITGLIED" }).onConflictDoNothing();
      }
      const { loadActor } = await import("@/modules/identity/actor");
      bo = (await loadActor((await backofficeUserIds(ws))[0]!))!;
    });
    const engagement = async (kind: "FREELANCER" | "INTERN" = "FREELANCER") => {
      const opp = await createOpportunity(david, { setupId, title: `KPI ${u()}`, needDescription: "Einsatz für die Backoffice-Kennzahlen (fiktiv).", kind: "FREELANCER_EXPERTE" });
      const name = `Kai Kennzahl ${u()} (fiktiv)`;
      const q = await quickFill(david, opp.id, { title: "Analyst:in", resourceKind: "FREELANCER", newName: name, ekRate: "600", vkRate: "900", desiredStart: plusDaysIso(today, -120), plannedEnd: plusDaysIso(today, 120) });
      await db.update(schema.engagements).set({ status: "AKTIV", actualStart: plusDaysIso(today, -120), ...(kind === "INTERN" ? { freelancerId: null, internalUserId: david.userId } : {}) }).where(eq(schema.engagements.id, q.engagement.id));
      return { id: q.engagement.id, name: kind === "INTERN" ? david.displayName : name };
    };
    const sheet = async (engagementId: string, month: string, patch: Partial<typeof schema.timesheets.$inferInsert> = {}) =>
      (await db.insert(schema.timesheets).values({ workspaceId: ws, engagementId, month, status: "BESTAETIGT", fileName: `ts-${u()}.pdf`, mimeType: "application/pdf", sha256: u(), uploadedBy: david.userId, confirmedHours: "100", ...patch } as typeof schema.timesheets.$inferInsert).returning())[0]!;
    const noon = (iso: string) => new Date(`${iso}T12:00:00Z`);

    it("sehen dürfen es das Backoffice und die Geschäftsführung – sonst niemand", async () => {
      expect(await canSeeBackofficeKpis(ceo)).toBe(true);
      expect(await canSeeBackofficeKpis(bo)).toBe(true);
      for (const k of ["david", "lars", "petra", "admin"] as const) {
        const a = await actorFor(k);
        if ((await backofficeUserIds(ws)).includes(a.userId)) continue;
        expect(await canSeeBackofficeKpis(a), k).toBe(false);
        await expect(backofficeKpis(a)).rejects.toBeInstanceOf(ForbiddenError);
        await expect(refreshReceivables(a)).rejects.toBeInstanceOf(ForbiddenError);
      }
    });

    it("drei Monate: der laufende und die zwei davor, der laufende ist als solcher gekennzeichnet", async () => {
      const k = await backofficeKpis(ceo);
      expect(k.timesheets.map((m) => m.month)).toEqual([today.slice(0, 7), prev, previousMonth(`${prev}-15`)]);
      expect(k.timesheets.map((m) => m.current)).toEqual([true, false, false]);
      expect(k.invoices.map((m) => m.month)).toEqual(k.timesheets.map((m) => m.month));
    });

    it("Timesheets eingereicht: Soll ist jeder Einsatz, der im Monat lief – Freelancer und Interne; die Fehlenden stehen mit Namen da", async () => {
      const before = (await backofficeKpis(ceo)).timesheets.find((m) => m.month === prev)!;
      const f = await engagement("FREELANCER");
      const i = await engagement("INTERN");
      const mid = (await backofficeKpis(ceo)).timesheets.find((m) => m.month === prev)!;
      expect(mid.expected - before.expected).toBe(2);
      expect(mid.received).toBe(before.received);
      expect(mid.missing.find((x) => x.engagementId === f.id)).toMatchObject({ person: f.name, kind: "FREELANCER" });
      expect(mid.missing.find((x) => x.engagementId === i.id)).toMatchObject({ kind: "INTERN" });
      await sheet(f.id, prev, { status: "HOCHGELADEN" });
      const after = (await backofficeKpis(ceo)).timesheets.find((m) => m.month === prev)!;
      expect(after.received - before.received).toBe(1);
      expect(after.missing.some((x) => x.engagementId === f.id)).toBe(false);
      expect(after.missing.some((x) => x.engagementId === i.id)).toBe(true);
      expect(after.share).toBeCloseTo(after.received / after.expected, 9);
    });

    it("dieselbe Menge wie die Monatstafel: Soll und Fehlende stimmen überein", async () => {
      const b = await board(bo, prev);
      const m = (await backofficeKpis(bo)).timesheets.find((x) => x.month === prev)!;
      expect(m.expected).toBe(b.counts.expected);
      expect(m.missing.length).toBe(b.counts.missing);
      expect(m.missing.map((x) => x.engagementId).sort()).toEqual(b.rows.filter((r) => r.status === "ERWARTET").map((r) => r.engagementId).sort());
    });

    it("ein beendeter Einsatz zählt in den Monaten nach seinem Ende nicht mehr zum Soll", async () => {
      const e = await engagement();
      const lastOfPrevPrev = plusDaysIso(`${prev}-01`, -1);
      await db.update(schema.engagements).set({ status: "ABGESCHLOSSEN", actualEnd: lastOfPrevPrev, plannedEnd: lastOfPrevPrev }).where(eq(schema.engagements.id, e.id));
      const k = await backofficeKpis(ceo);
      expect(k.timesheets.find((m) => m.month === prev)!.missing.some((x) => x.engagementId === e.id)).toBe(false);
      expect(k.timesheets[2]!.missing.some((x) => x.engagementId === e.id)).toBe(true);
    });

    it("Rechnung in drei Arbeitstagen: pünktlich, verspätet, überfällig, in der Frist und in Klärung – mit Quote und Namen", async () => {
      const base = (await backofficeKpis(ceo)).invoices.find((m) => m.month === prev)!;
      const longAgo = plusDaysIso(today, -20);
      const [a, b, c, d, e] = await Promise.all([engagement(), engagement(), engagement(), engagement(), engagement()]);
      await sheet(a!.id, prev, { uploadedAt: noon(longAgo), billedAt: noon(addWorkdays(longAgo, 2)) });
      await sheet(b!.id, prev, { uploadedAt: noon(longAgo), billedAt: noon(addWorkdays(longAgo, 5)) });
      await sheet(c!.id, prev, { uploadedAt: noon(longAgo) });
      await sheet(d!.id, prev, { uploadedAt: noon(today) });
      await sheet(e!.id, prev, { uploadedAt: noon(longAgo), status: "KLAERUNG" });
      const m = (await backofficeKpis(ceo)).invoices.find((x) => x.month === prev)!;
      expect(m.sheets - base.sheets).toBe(5);
      expect(m.counted - base.counted).toBe(3);
      expect(m.onTime - base.onTime).toBe(1);
      expect(m.pending - base.pending).toBe(1);
      expect(m.clarify - base.clarify).toBe(1);
      expect(m.late.find((x) => x.engagementId === b!.id)).toMatchObject({ person: b!.name, state: "VERSPAETET", daysLate: 2, received: longAgo });
      expect(m.overdue.find((x) => x.engagementId === c!.id)).toMatchObject({ person: c!.name, state: "UEBERFAELLIG", due: addWorkdays(longAgo, 3), unconfirmed: false });
      expect(m.overdue.some((x) => [a!.id, d!.id, e!.id].includes(x.engagementId))).toBe(false);
      expect(m.share).toBeCloseTo(m.onTime / m.counted, 9);
    });

    it("ohne gezählte Timesheets gibt es keine Quote statt 0 %", async () => {
      const k = await backofficeKpis(ceo);
      for (const m of k.invoices) if (m.counted === 0) expect(m.share).toBeNull();
      for (const m of k.timesheets) if (m.expected === 0) expect(m.share).toBeNull();
    });

    it("offene Rechnungen aus Moco: nur versendet, teilweise bezahlt und überfällig; Zahlungseingang wird abgezogen", async () => {
      FixtureMocoClient.resetActivities();
      const d = plusDaysIso(today, -30);
      FixtureMocoClient.invoiceRows.push(
        { id: 9101, identifier: "RE-OFFEN", title: "Beratung (fiktiv)", date: d, status: "sent", projectId: 1, servicePeriodFrom: null, servicePeriodTo: null, netTotal: 1000, grossTotal: 1190, dueDate: plusDaysIso(today, 5), customerId: 4711, currency: "EUR" },
        { id: 9102, identifier: "RE-TEIL", title: "Beratung (fiktiv)", date: d, status: "partially_paid", projectId: 1, servicePeriodFrom: null, servicePeriodTo: null, netTotal: 2000, grossTotal: 2380, dueDate: plusDaysIso(today, -3), customerId: 4711, currency: "EUR" },
        { id: 9103, identifier: "RE-BEZAHLT", title: "Beratung (fiktiv)", date: d, status: "paid", projectId: 1, servicePeriodFrom: null, servicePeriodTo: null, netTotal: 500, grossTotal: 595, dueDate: d, customerId: 4711, currency: "EUR" },
        { id: 9104, identifier: "RE-ENTWURF", title: "Beratung (fiktiv)", date: d, status: "draft", projectId: 1, servicePeriodFrom: null, servicePeriodTo: null, netTotal: 500, grossTotal: 595, dueDate: d, customerId: 4711, currency: "EUR" },
      );
      FixtureMocoClient.paymentRows.push({ invoiceId: 9102, date: plusDaysIso(today, -10), paidTotal: 1000 }, { invoiceId: 9103, date: plusDaysIso(today, -10), paidTotal: 595 });
      const r = await syncReceivables(ws, { client: new FixtureMocoClient("") });
      expect(r).toEqual({ ok: true, note: null, invoices: 2 });
      const snap = (await loadReceivables(ws))!;
      expect(snap.invoices.map((i) => [i.identifier, i.gross, i.paid]).sort()).toEqual([["RE-OFFEN", 1190, 0], ["RE-TEIL", 2380, 1000]]);
      const k = (await backofficeKpis(ceo)).receivables;
      expect(k).toMatchObject({ ok: true, total: 2570, count: 2, overdueTotal: 1380, overdueCount: 1 });
      expect(k.overdue[0]).toMatchObject({ identifier: "RE-TEIL", open: 1380, daysOverdue: 3 });
      expect(k.months).toEqual([{ month: d.slice(0, 7), count: 2, open: 2570, overdueCount: 1, overdueOpen: 1380 }]);
    });

    it("scheitert der Abruf, bleibt der letzte gute Stand und der Grund steht da", async () => {
      const before = (await loadReceivables(ws))!;
      const r = await syncReceivables(ws, { client: { invoices: async () => { throw new Error("Moco invoices: HTTP 403"); } } });
      expect(r).toMatchObject({ ok: false, note: "Der Moco-Schlüssel darf keine Rechnungen lesen." });
      const after = (await loadReceivables(ws))!;
      expect(after.ok).toBe(false);
      expect(after.invoices).toEqual(before.invoices);
      expect(after.fetchedAt).toEqual(before.fetchedAt);
      // scheitert schon der allererste Abruf, gibt es keinen „Stand vom …“
      const other = (await db.insert(schema.workspaces).values({ name: `Leer ${u()} (fiktiv)` } as typeof schema.workspaces.$inferInsert).returning())[0]!;
      await syncReceivables(other.id, { client: {} });
      expect((await loadReceivables(other.id))!.fetchedAt.getTime()).toBe(0);
      expect((await backofficeKpis(ceo)).receivables).toMatchObject({ ok: false, count: before.invoices.length });
      expect(await syncReceivables(ws, { client: {} })).toMatchObject({ ok: false, note: "Der Moco-Zugang kann keine Rechnungen lesen." });
    });

    it("ohne lesbare Zahlungseingänge stehen teilweise bezahlte Rechnungen mit dem vollen Betrag – mit Hinweis", async () => {
      const d = plusDaysIso(today, -30);
      const client = { invoices: async () => [{ id: 9201, identifier: "RE-T2", title: "x", date: d, status: "partially_paid", projectId: null, servicePeriodFrom: null, servicePeriodTo: null, netTotal: 100, grossTotal: 119 }] };
      const r = await syncReceivables(ws, { client });
      expect(r.ok).toBe(true);
      expect(r.note).toMatch(/Zahlungseingänge sind nicht lesbar/);
      expect((await loadReceivables(ws))!.invoices[0]).toMatchObject({ gross: 119, paid: 0 });
    });

    it("„Jetzt aus Moco holen“ wird protokolliert", async () => {
      await refreshReceivables(bo, { client: new FixtureMocoClient("") });
      expect(await db.query.auditEvents.findFirst({ where: eq(schema.auditEvents.action, "receivables.refreshed") })).toBeTruthy();
    });
  });

  describe("eine Quelle und keine Sätze", () => {
    const read = (f: string) => readFileSync(path.join(process.cwd(), f), "utf8");
    it("Monatstafel und Kennzahl nutzen dieselbe Regel für das Soll", () => {
      const svc = read("src/modules/timesheets/service.ts");
      expect(svc.match(/activeIn\(e, month\) \|\| withTs\.has\(e\.id\)/g)).toHaveLength(1);
      expect(svc).toMatch(/const engs = await engagementsDueIn\(actor\.workspaceId, month\);/);
      expect(read("src/modules/kennzahlen/backoffice.ts")).toMatch(/engagementsDueIn\(ws, m\)/);
    });
    it("die Seite rechnet nichts selbst und zeigt weder Einkaufssatz noch Marge", () => {
      const page = read("src/app/abrechnung/kennzahlen/page.tsx");
      const mod = read("src/modules/kennzahlen/backoffice.ts");
      expect(page).not.toMatch(/addWorkdays|ekRate|Einkaufssatz|Marge\b|marginShare/);
      expect(mod).not.toMatch(/ekRate|\.ek\b|marginShare|vkRate|\.vk\b/);
      expect(page).toMatch(/if \(!\(await canSeeBackofficeKpis\(actor\)\)\) notFound\(\);/);
    });
    it("der Tageslauf holt die offenen Rechnungen; die Navigation zeigt die Seite nur Berechtigten", () => {
      expect(read("src/modules/moco/sync.ts")).toMatch(/syncReceivables\(ws\.id/);
      expect(read("src/app/layout.tsx")).toMatch(/boKpis \? \[\{ href: "\/abrechnung\/kennzahlen"/);
    });
  });
});

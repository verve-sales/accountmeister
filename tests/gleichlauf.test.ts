import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { ForbiddenError, TransitionError } from "@/lib/errors";
import { createOpportunity } from "@/modules/opportunities/service";
import { quickFill } from "@/modules/staffing/service";
import { acknowledgeHandover, createHandover, handoverForChange } from "@/modules/conversion/handover";
import { startConversion } from "@/modules/conversion/service";
import { captureAssignment, salesOpsOverview } from "@/modules/salesops/service";
import { alertOverdue, autoCloseHandovers, canSeeDrift, listDrift, refreshDrift, workdaysSince } from "@/modules/gleichlauf/service";
import type { MocoProject } from "@/modules/moco/client";
import { addWorkdays, plusDaysIso, todayIso } from "@/modules/work/calendar";
import { actorFor, ensureSeed } from "./helpers";

function env() {
  process.env.FEATURE_BESETZUNG = "true";
  resetConfigCacheForTests();
}
const u = () => Math.random().toString(36).slice(2, 8);
const project = (id: number, p: Partial<MocoProject> = {}) => ({ id, identifier: `P${id}`, name: "Projekt (fiktiv)", active: true, billable: true, start_date: null, finish_date: null, hourly_rate: null, currency: "EUR", customer: null, leader: null, project_group: null, ...p }) as MocoProject;
const moco = (...ps: MocoProject[]) => ({ projects: async () => ps });

async function einsatz(kind: "FREELANCER" | "INTERN" = "FREELANCER") {
  env();
  const s = await ensureSeed();
  const david = await actorFor("david");
  const opp = await createOpportunity(david, { setupId: s.setupId, title: `Gleichlauf ${u()}`, needDescription: "Testbedarf für die Liste „Nicht im Gleichlauf“.", kind: "FREELANCER_EXPERTE" });
  const q = await quickFill(david, opp.id, kind === "FREELANCER"
    ? { title: "Tester:in", resourceKind: "FREELANCER", newName: `Gesa Gleich ${u()} (fiktiv)`, ekRate: "600", vkRate: "900", desiredStart: plusDaysIso(todayIso(), -20), plannedEnd: plusDaysIso(todayIso(), 60) }
    : { title: "Tester:in", resourceKind: "INTERN", internalUserId: s.users.nina, vkRate: "900", desiredStart: plusDaysIso(todayIso(), -20), plannedEnd: plusDaysIso(todayIso(), 60) });
  return { s, david, opp, e: q.engagement, ceo: await actorFor("clemens") };
}
const rowOf = async (ws: string, key: string) => db.query.syncDeviations.findFirst({ where: and(eq(schema.syncDeviations.workspaceId, ws), eq(schema.syncDeviations.key, key)) });

describe("e136: Nicht im Gleichlauf – eine Liste, Alarm, alter Weg stillgelegt", () => {
  it("G01: alter Auftragseingang und Schnellerfassung sind stillgelegt", async () => {
    const { s, david, opp } = await einsatz();
    await expect(startConversion(david, opp.id)).rejects.toBeInstanceOf(TransitionError);
    await expect(captureAssignment(await actorFor("clemens"), { setupId: s.setupId, title: "Scrum Master", person: "FREELANCER", newName: "Nora Neu (fiktiv)", start: todayIso() })).rejects.toBeInstanceOf(TransitionError);
    expect(await db.query.conversions.findFirst({ where: eq(schema.conversions.opportunityId, opp.id) })).toBeUndefined();
  });

  it("G02: eine Aufgabe von Hand steht in der Liste, verschwindet mit der Quittung – und nur Berechtigte sehen die Liste", async () => {
    const { s, david, e, ceo } = await einsatz();
    const h = await createHandover(david, e.id, "KONDITIONEN", { hinweis: "Neuer Satz (fiktiv)." });
    await expect(listDrift(david)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await canSeeDrift(david)).toBe(false);
    const list = await listDrift(ceo);
    const row = list.rows.find((r) => r.href === `/uebergaben/${h.id}`)!;
    expect(row.source).toBe("UEBERGABE");
    expect(row.stage).toBe("NEU");
    expect(row.title).toMatch(/Gesa Gleich/);
    // die Liste nennt die Aufgabe, nie Konditionen
    expect(JSON.stringify(row)).not.toMatch(/600|900/);
    expect((await salesOpsOverview(ceo)).kpis.nichtImGleichlauf).toBeGreaterThanOrEqual(1);
    await acknowledgeHandover(ceo, h.id, { mocoProjectId: String(700000 + Math.floor(Math.random() * 90000)) });
    expect((await listDrift(ceo)).rows.find((r) => r.href === `/uebergaben/${h.id}`)).toBeUndefined();
    expect((await rowOf(s.workspaceId, `uebergabe:${h.id}`))!.resolvedAt).not.toBeNull();
  });

  it("G03: Übergaben schließen sich selbst, sobald Moco stimmt – Konditionen und Freelancer-Verträge quittiert weiter ein Mensch", async () => {
    const { s, david, e } = await einsatz("INTERN");
    const pid = 800000 + Math.floor(Math.random() * 90000);
    const anlegen = await createHandover(david, e.id, "VORLAEUFIG");
    const kond = await createHandover(david, e.id, "KONDITIONEN");
    const po = await createHandover(david, e.id, "BESTELLUNG_NACHGEREICHT");
    const verl = await createHandover(david, e.id, "VERLAENGERT");
    const status = async (id: string) => (await db.query.backofficeHandovers.findFirst({ where: eq(schema.backofficeHandovers.id, id) }))!;
    // ohne Projekt am Einsatz schließt sich nichts
    await autoCloseHandovers(s.workspaceId, moco(project(pid)));
    expect((await status(anlegen.id)).status).toBe("OFFEN");
    await db.update(schema.engagements).set({ mocoProjectId: pid, orderReference: "BE-136 (fiktiv)" }).where(eq(schema.engagements.id, e.id));
    await autoCloseHandovers(s.workspaceId, moco(project(pid, { finish_date: "2099-01-01", custom_properties: { Bestellnummer: "anders" } })));
    const a = await status(anlegen.id);
    expect(a.status).toBe("QUITTIERT");
    expect(a.ackNote).toMatch(/Automatisch geschlossen/);
    expect(a.ackBy).toBeNull();
    expect((await status(kond.id)).status).toBe("OFFEN");
    expect((await status(po.id)).status).toBe("OFFEN"); // Bestellnummer in Moco weicht ab
    expect((await status(verl.id)).status).toBe("OFFEN"); // Projektende in Moco weicht ab
    const end = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, e.id) }))!.plannedEnd!;
    const r = await refreshDrift(s.workspaceId, { moco: moco(project(pid, { finish_date: end, custom_properties: { Bestellnummer: " BE-136 (fiktiv) " } })) });
    expect(r.uebergabenGeschlossen).toBeGreaterThanOrEqual(2);
    expect((await status(po.id)).status).toBe("QUITTIERT");
    expect((await status(verl.id)).status).toBe("QUITTIERT");
    expect((await status(kond.id)).status).toBe("OFFEN");
    // Freelancer: Verlängerung bleibt beim Menschen, auch wenn Moco stimmt
    const f = await einsatz("FREELANCER");
    const fv = await createHandover(f.david, f.e.id, "VERLAENGERT");
    const fpid = pid + 1;
    await db.update(schema.engagements).set({ mocoProjectId: fpid }).where(eq(schema.engagements.id, f.e.id));
    await autoCloseHandovers(f.s.workspaceId, moco(project(fpid, { finish_date: f.e.plannedEnd })));
    expect((await status(fv.id)).status).toBe("OFFEN");
    // ein Fehler in Moco bricht den Abgleich nicht ab
    const bad = await refreshDrift(s.workspaceId, { moco: { projects: async () => { throw new Error("Moco nicht erreichbar (fiktiv)"); } } });
    expect(bad.fehler).toMatch(/nicht erreichbar/);
  });

  it("G04: Alarm nach zwei Arbeitstagen an Sales Operations, nach fünf an die Geschäftsführung – je Abweichung einmal; kehrt sie zurück, beginnt die Frist neu", async () => {
    const { s, david, e, ceo } = await einsatz();
    const h = await createHandover(david, e.id, "KONDITIONEN");
    const key = `uebergabe:${h.id}`;
    await refreshDrift(s.workspaceId, { moco: null });
    const now = new Date();
    expect((await alertOverdue(s.workspaceId, now)).salesOps >= 0).toBe(true);
    expect((await rowOf(s.workspaceId, key))!.alertedOpsAt).toBeNull(); // heute entstanden
    const in2 = new Date(`${addWorkdays(todayIso(now), 2)}T10:00:00Z`);
    expect((await alertOverdue(s.workspaceId, in2)).salesOps).toBeGreaterThanOrEqual(1);
    let row = (await rowOf(s.workspaceId, key))!;
    expect(row.alertedOpsAt).not.toBeNull();
    expect(row.alertedCeoAt).toBeNull();
    expect((await alertOverdue(s.workspaceId, in2)).salesOps).toBe(0);
    const in5 = new Date(`${addWorkdays(todayIso(now), 5)}T10:00:00Z`);
    expect((await alertOverdue(s.workspaceId, in5)).gf).toBeGreaterThanOrEqual(1);
    expect((await rowOf(s.workspaceId, key))!.alertedCeoAt).not.toBeNull();
    expect((await listDrift(ceo, { now: in5 })).rows.find((r) => r.href === `/uebergaben/${h.id}`)!.stage).toBe("GF");
    const note = await db.query.notifications.findFirst({ where: and(eq(schema.notifications.userId, s.users.clemens), eq(schema.notifications.link, "/gleichlauf")) });
    expect(note?.title).toMatch(/nicht im Gleichlauf/i);
    // zurückgezogen und wieder geöffnet: Frist und Alarm beginnen neu
    await db.update(schema.backofficeHandovers).set({ status: "ZURUECKGEZOGEN" }).where(eq(schema.backofficeHandovers.id, h.id));
    await refreshDrift(s.workspaceId, { moco: null });
    expect((await rowOf(s.workspaceId, key))!.resolvedAt).not.toBeNull();
    await db.update(schema.backofficeHandovers).set({ status: "OFFEN" }).where(eq(schema.backofficeHandovers.id, h.id));
    await refreshDrift(s.workspaceId, { moco: null });
    row = (await rowOf(s.workspaceId, key))!;
    expect(row.resolvedAt).toBeNull();
    expect(row.alertedOpsAt).toBeNull();
    await db.update(schema.backofficeHandovers).set({ status: "ZURUECKGEZOGEN" }).where(eq(schema.backofficeHandovers.id, h.id));
  });

  it("G05: Übergabe nur noch als Ausnahme – hat der Accountmeister selbst nach Moco geschrieben und hängt kein Freelancer-Vertrag daran, entsteht keine", async () => {
    const i = await einsatz("INTERN");
    expect(await handoverForChange(i.david, i.e.id, "VERLAENGERT", "Verlängert (fiktiv).", { mocoDone: true })).toBeNull();
    const offen = await handoverForChange(i.david, i.e.id, "VERLAENGERT", "Verlängert (fiktiv).", { mocoDone: false });
    expect(offen?.status).toBe("OFFEN");
    const f = await einsatz("FREELANCER");
    expect((await handoverForChange(f.david, f.e.id, "BEENDET", "Endet (fiktiv).", { mocoDone: true }))?.status).toBe("OFFEN");
    for (const h of await db.query.backofficeHandovers.findMany({ where: and(eq(schema.backofficeHandovers.status, "OFFEN"), eq(schema.backofficeHandovers.createdBy, i.david.userId)) })) await db.update(schema.backofficeHandovers).set({ status: "ZURUECKGEZOGEN" }).where(eq(schema.backofficeHandovers.id, h.id));
  });

  it("G06: laufender Einsatz ohne Moco-Projekt ist eine Abweichung – nur wenn Moco angebunden ist; mit Projekt verschwindet sie", async () => {
    const { s, e } = await einsatz("INTERN");
    await db.update(schema.engagements).set({ status: "AKTIV", mocoProjectId: null }).where(eq(schema.engagements.id, e.id));
    await refreshDrift(s.workspaceId, { moco: null, mocoOn: false });
    expect((await rowOf(s.workspaceId, `einsatz:${e.id}`))?.resolvedAt ?? "kein Eintrag").not.toBeNull();
    await refreshDrift(s.workspaceId, { moco: null, mocoOn: true });
    const row = (await rowOf(s.workspaceId, `einsatz:${e.id}`))!;
    expect(row.resolvedAt).toBeNull();
    expect(row.source).toBe("EINSATZ_OHNE_PROJEKT");
    expect(row.ownerUserId).toBe(e.bdUserId);
    await db.update(schema.engagements).set({ mocoProjectId: 900000 + Math.floor(Math.random() * 90000) }).where(eq(schema.engagements.id, e.id));
    await refreshDrift(s.workspaceId, { moco: null, mocoOn: true });
    expect((await rowOf(s.workspaceId, `einsatz:${e.id}`))!.resolvedAt).not.toBeNull();
  });

  it("G07: Arbeitstage zählen ohne Wochenende und Feiertage", () => {
    expect(workdaysSince("2026-12-04", "2026-12-04")).toBe(0); // Freitag
    expect(workdaysSince("2026-12-04", "2026-12-07")).toBe(1); // über das Wochenende
    expect(workdaysSince("2026-12-23", "2026-12-28")).toBe(2); // Heiligabend zählt, die Feiertage nicht
  });

  it("G08: Architektur – die Liste schreibt nie nach Moco und hängt nur an den Diensten der Quellen", () => {
    const src = readFileSync("src/modules/gleichlauf/service.ts", "utf8");
    expect(src).not.toMatch(/\.(createProject|updateProject\w*|createDeal|write)\(/);
    const imports = [...src.matchAll(/from "(@\/modules\/[^"]+)"/g)].map((m) => m[1]).sort();
    expect(imports).toEqual(["@/modules/conversion/handover", "@/modules/conversion/profile", "@/modules/identity/actor", "@/modules/moco/client", "@/modules/moco/sync", "@/modules/notifications/service", "@/modules/o2o/sync", "@/modules/work/calendar"]);
    // die Seite spricht nur mit dem Dienst
    expect(readFileSync("src/app/gleichlauf/page.tsx", "utf8")).not.toMatch(/@\/db\/client/);
  });
});

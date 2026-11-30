import { describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ValidationError } from "@/lib/errors";
import { loadActor } from "@/modules/identity/actor";
import { ensureBackofficeTeam } from "@/modules/conversion/profile";
import { createOpportunity } from "@/modules/opportunities/service";
import { addCandidacy, changeCandidacyStatus, changePositionStatus, createPosition, selectCandidacy } from "@/modules/staffing/service";
import { parseTimesheetText } from "@/modules/timesheets/parse";
import { listParked, parkTimesheet, parkUpload, pendingUpload, assignPending, markTimesheet, confirmTimesheet, moveTargets, moveTimesheet, scoreEngagement, strayTimesheets, uploadAndMatch, uploadTimesheet, withdrawTimesheet } from "@/modules/timesheets/service";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten.
const u = () => Math.random().toString(36).slice(2, 8);
const file = (name: string, text: string) => {
  const buf = Buffer.from(text, "utf8");
  return { name, type: "text/plain", size: buf.length, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
};
const sheet = (name: string, head = "") => `Zeitnachweis für externe Mitarbeiter
${head}
Name: ${name}
01.10.2026 Do 08:30 17:00 0:30 8,00 1,00 Arbeit
02.10.2026 Fr 09:00 17:00 0:30 8,00 1,00 Arbeit
Arbeitszeit in Stunden 16,00`;

async function engagement(david: Awaited<ReturnType<typeof actorFor>>, setupId: string, userId: string, title: string, order: string | null) {
  const opp = await createOpportunity(david, { setupId, title: `${title} ${u()}`, needDescription: "Bedarf für den Zuordnungstest, fiktiv.", kind: "VERVE_EXPERTE", ownerUserId: david.userId });
  const pos = await createPosition(david, opp.id, { title: "Berater:in", mustHave: "Mindestens fünf Jahre Erfahrung in der Beratung; Deutsch verhandlungssicher.", desiredStart: "2026-10-01", plannedEnd: "2027-03-31", scopeAmount: 5, scopeUnit: "TAGE_PRO_WOCHE", proposalDue: "2026-09-20", ekMax: "0", vkMin: "1000", rateUnit: "TAG" });
  await changePositionStatus(david, pos.id, { version: pos.version, status: "OFFEN" });
  const c0 = await addCandidacy(david, pos.id, { newName: `Platzhalter ${u()} (fiktiv)`, ekRate: "1", availableFrom: "2026-10-01" });
  const c1 = await changeCandidacyStatus(david, c0.id, { version: c0.version, status: "VORGESCHLAGEN", reason: "direkt qualifiziert" });
  const c2 = await changeCandidacyStatus(david, c1.id, { version: c1.version, status: "FREIGEGEBEN" });
  const sel = await selectCandidacy(david, c2.id, { version: c2.version, confirm: "on", reason: "intern besetzt" });
  const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.candidacyId, sel.candidacy.id) }))!;
  await db.update(schema.engagements).set({ title, internalUserId: userId, freelancerId: null, status: "AKTIV", plannedStart: "2026-10-01", plannedEnd: "2027-03-31", orderReference: order }).where(eq(schema.engagements.id, e.id));
  return e.id;
}

async function setup() {
  const s = await ensureSeed();
  const david = await actorFor("david");
  const name = `Ida Ivo ${u()} (fiktiv)`;
  const [cu] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `ida-${u()}@verve.example`, displayName: name }).returning();
  const [bu] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `bo-${u()}@verve.example`, displayName: `Bodo Buch ${u()} (fiktiv)` }).returning();
  await db.insert(schema.teamMembers).values({ teamId: (await ensureBackofficeTeam(s.workspaceId)).id, userId: bu!.id, role: "MITGLIED" }).onConflictDoNothing();
  const order = `45${Math.floor(10000000 + Math.random() * 89999999)}`;
  const a = await engagement(david, s.setupId, cu!.id, "Schadenportal Analyse", order);
  const b = await engagement(david, s.setupId, cu!.id, "Vertriebsplattform Testmanagement", null);
  return { name, order, a, b, me: (await loadActor(cu!.id))!, bo: (await loadActor(bu!.id))! };
}

describe("e95 Timesheet dem richtigen Einsatz zuordnen", () => {
  it("Punkte: Bestellnummer und Begriffe aus dem Einsatz zählen, Tage außerhalb der Laufzeit kosten", () => {
    const text = sheet("Ida", "Bestellnummer 4500012345 · Projekt Schadenportal");
    const r = parseTimesheetText(text);
    const hit = scoreEngagement(text, r, { title: "Schadenportal Analyse", accountName: "Kunde X", orderNumbers: ["4500012345"], start: "2026-10-01", end: null });
    const miss = scoreEngagement(text, r, { title: "Vertriebsplattform", accountName: "Kunde X", orderNumbers: [], start: "2026-10-05", end: null });
    expect(hit.score).toBeGreaterThan(miss.score + 5);
    expect(miss.reasons.join(" ")).toContain("außerhalb der Laufzeit");
  });

  it("eindeutig → direkt zugeordnet; unklar → nachfragen; dann umhängen und zurückziehen", async () => {
    const x = await setup();
    const auto = await uploadAndMatch(x.me, file("a.txt", sheet(x.name, `Bestellnummer ${x.order}`)));
    expect("ts" in auto && auto.ts.engagementId).toBe(x.a);
    const unsure = await uploadAndMatch(x.me, file("b.txt", sheet(x.name, "ohne Hinweise")));
    expect("pendingId" in unsure).toBe(true);
    if (!("pendingId" in unsure)) return;
    expect(unsure.candidates).toHaveLength(2);
    const r = await assignPending(x.me, unsure.pendingId, x.b);
    expect(r.ts.engagementId).toBe(x.b);
    // falsch zugeordnet: zurückziehen, dann umhängen geht nur auf einen freien Einsatz
    const a = "ts" in auto ? auto.ts : null;
    await expect(moveTimesheet(x.me, { id: a!.id, engagementId: x.b })).rejects.toThrow(/schon ein Timesheet/);
    await withdrawTimesheet(x.me, r.ts.id);
    const moved = await moveTimesheet(x.me, { id: a!.id, engagementId: x.b });
    expect(moved.engagementId).toBe(x.b);
    expect(moved.status).toBe("HOCHGELADEN");
    // abgerechnet → nicht mehr umhängen
    await confirmTimesheet(x.me, { id: moved.id });
    await markTimesheet(x.bo, { id: moved.id, what: "BILLED" });
    await expect(moveTimesheet(x.bo, { id: moved.id, engagementId: x.a })).rejects.toBeInstanceOf(ValidationError);
    await expect(withdrawTimesheet(x.me, moved.id)).rejects.toBeInstanceOf(ValidationError);
  });

  it("beim falschen Kollegen hochgeladen: an der richtigen Zeile sichtbar und „hierher holen“", async () => {
    const x = await setup();
    const y = await setup();
    // Backoffice-Person lädt das Timesheet von x versehentlich bei y hoch
    const wrong = await uploadTimesheet(x.bo, { engagementId: y.a }, file("x.txt", sheet(x.name, "beim falschen Kollegen")));
    expect((await moveTargets(x.bo, wrong.ts)).some((t) => t.id === x.a)).toBe(true);
    expect((await moveTargets(y.me, wrong.ts)).some((t) => t.id === x.a)).toBe(false);
    // von der richtigen Zeile aus: nur wenn x selbst hochgeladen hat oder es an x' Einsatz hängt – hier sieht es das Backoffice über moveTargets
    const moved = await moveTimesheet(x.bo, { id: wrong.ts.id, engagementId: x.a });
    expect(moved.engagementId).toBe(x.a);
    expect(moved.checks.map((c) => c.text).join(" ")).not.toContain("kommt im Timesheet nicht vor");
    // eigener Upload am falschen eigenen Einsatz → an der richtigen Zeile als „anderer Einsatz“ sichtbar
    const own = await uploadTimesheet(x.me, { engagementId: x.b }, file("x2.txt", sheet(x.name, "zweites")));
    const strays = await strayTimesheets(x.bo, x.a, "2026-10");
    expect(strays.map((s) => s.ts.id)).toContain(own.ts.id);
  });

  it("richtiger Einsatz fehlt: parken, Backoffice ordnet später zu", async () => {
    const x = await setup();
    const unsure = await uploadAndMatch(x.me, file("hsbc.txt", sheet(x.name, "Kunde Fernbank (fiktiv)")));
    if (!("pendingId" in unsure)) throw new Error("erwartet: Nachfrage");
    await parkUpload(x.me, unsure.pendingId, "Fernbank fehlt (fiktiv)");
    expect(await listParked(x.me)).toEqual([]);
    const parked = (await listParked(x.bo)).find((p) => p.id === unsure.pendingId)!;
    expect(parked.note).toContain("Fernbank");
    expect(parked.targets.slice(0, 2).map((t) => t.id).sort()).toEqual([x.a, x.b].sort());
    const r = await assignPending(x.bo, parked.id, x.b);
    expect(r.ts.engagementId).toBe(x.b);
    expect(await pendingUpload(x.bo, parked.id)).toBeNull();
    // schon zugeordnet, aber falsch: lösen und parken
    await parkTimesheet(x.me, { id: r.ts.id, note: "doch Fernbank" });
    expect((await listParked(x.bo)).some((p) => p.note === "doch Fernbank")).toBe(true);
  });
});

describe("e95d Laufzeit passt nicht, Dubletten bestätigen", () => {
  it("eigener Einsatz außerhalb der Laufzeit: sichtbar, hochladbar, erscheint in der Tafel", async () => {
    const x = await setup();
    await db.update(schema.engagements).set({ plannedStart: "2026-12-01" }).where(eq(schema.engagements.id, x.b));
    const { myTimesheets, board } = await import("@/modules/timesheets/service");
    const m = await myTimesheets(x.me, "2026-10");
    expect(m.others.map((o) => o.id)).toContain(x.b);
    const up = await uploadTimesheet(x.me, { engagementId: x.b, month: "2026-10" }, file("spaet.txt", sheet(x.name, "Start zu spät")));
    expect(up.ts.checks.map((c) => c.text).join(" ")).toContain("außerhalb der Laufzeit");
    expect((await myTimesheets(x.me, "2026-10")).items.some((i) => i.engagement.id === x.b)).toBe(true);
    expect((await board(x.bo, "2026-10")).rows.some((r) => r.engagementId === x.b)).toBe(true);
  });

  it("zwei Einsätze derselben Person beim Kunden: verschiedene Moco-Projekte oder bestätigt → keine Dublette", async () => {
    const x = await setup();
    const { findEngagementDuplicates, confirmNotDuplicate } = await import("@/modules/cleanup/service");
    const acc = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, x.a) }))!.accountId;
    const has = async () => (await findEngagementDuplicates(await actorFor("clemens"), undefined, acc)).some((g) => [g.keep.id, ...g.drop.map((d) => d.id)].includes(x.a));
    expect(await has()).toBe(true);
    await db.update(schema.engagements).set({ mocoProjectId: 990001 }).where(eq(schema.engagements.id, x.a));
    await db.update(schema.engagements).set({ mocoProjectId: 990002 }).where(eq(schema.engagements.id, x.b));
    expect(await has()).toBe(false);
    await db.update(schema.engagements).set({ mocoProjectId: null }).where(inArray(schema.engagements.id, [x.a, x.b]));
    expect(await has()).toBe(true);
    await expect(confirmNotDuplicate(x.me, [x.a, x.b])).rejects.toThrow();
    await confirmNotDuplicate(await actorFor("clemens"), [x.a, x.b]);
    expect(await has()).toBe(false);
  });
});

describe("e95e Start nachgetragen bei Altbestand", () => {
  it("Start in den Stammdaten geändert → tatsächlicher Start zieht mit, Einsatz erscheint im Monat", async () => {
    const x = await setup();
    await db.update(schema.engagements).set({ plannedStart: null, actualStart: "2026-11-10" }).where(eq(schema.engagements.id, x.b));
    const { myTimesheets } = await import("@/modules/timesheets/service");
    expect((await myTimesheets(x.me, "2026-10")).items.some((i) => i.engagement.id === x.b)).toBe(false);
    const { updateEngagement } = await import("@/modules/engagements/service");
    const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, x.b) }))!;
    await updateEngagement(await actorFor("clemens"), x.b, { version: e.version, title: e.title, plannedStart: "2026-01-01", plannedEnd: "2027-03-31", renewalDeadline: "", noticeNote: "", externalRef: "", orderId: "", bdUserId: e.bdUserId });
    expect((await db.query.engagements.findFirst({ where: eq(schema.engagements.id, x.b) }))!.actualStart).toBe("2026-01-01");
    expect((await myTimesheets(x.me, "2026-10")).items.some((i) => i.engagement.id === x.b)).toBe(true);
  });
});

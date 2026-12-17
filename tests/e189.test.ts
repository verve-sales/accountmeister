import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { loadActor } from "@/modules/identity/actor";
import { ensureBackofficeTeam } from "@/modules/conversion/profile";
import { FixtureMocoClient } from "@/modules/moco/client";
import { createOpportunity } from "@/modules/opportunities/service";
import { addCandidacy, changeCandidacyStatus, changePositionStatus, createPosition, selectCandidacy } from "@/modules/staffing/service";
import { billingDoneAt, billingState, normRoute, proofOpen } from "@/modules/timesheets/billing";
import { board, confirmTimesheet, filterBoardRows, loadTsSettings, markTimesheet, routesFor, saveTsSettings, setBillingRoute, uploadTimesheet, withdrawTimesheet } from "@/modules/timesheets/service";
import { syncMocoHours, unbookTimesheet } from "@/modules/timesheets/moco";
import { actorFor, ensureSeed } from "./helpers";

// e189: Stand der Abrechnung – Rechnungsstatus aus Moco nachziehen, Gutschriftverfahren von Hand. Nur fiktive Daten.
const u = () => Math.random().toString(36).slice(2, 8);
let seq = 990000 + Math.floor(Math.random() * 9000);
const file = (name: string, text: string) => {
  const buf = Buffer.from(text, "utf8");
  return { name, type: "text/plain", size: buf.length, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
};
const sheet = (name: string, tag = "") => `Zeitnachweis für externe Mitarbeiter ${tag}
Name: ${name}
01.10.2026 Do 08:30 17:00 0:30 8,00 1,00 Konzeption
02.10.2026 Fr 09:00 17:00 0:30 7,50 0,94 Abstimmung
Arbeitszeit in Stunden 15,50`;

const prev = { mode: process.env.MOCO_MODE };
beforeAll(() => { process.env.MOCO_MODE = "fixture"; resetConfigCacheForTests(); FixtureMocoClient.resetActivities(); });
afterAll(() => { process.env.MOCO_MODE = prev.mode ?? "off"; resetConfigCacheForTests(); });

async function make() {
  const s = await ensureSeed();
  const david = await actorFor("david");
  const name = `Greta Gut ${u()} (fiktiv)`;
  const project = ++seq;
  const [cu] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `greta-${u()}@verve.example`, displayName: name, mocoUserId: ++seq }).returning();
  const [bu] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `bo-${u()}@verve.example`, displayName: `Bodo Beleg ${u()} (fiktiv)` }).returning();
  const team = await ensureBackofficeTeam(s.workspaceId);
  await db.insert(schema.teamMembers).values({ teamId: team.id, userId: bu!.id, role: "MITGLIED" }).onConflictDoNothing();
  const opp = await createOpportunity(david, { setupId: s.setupId, title: `Abrechnungsstand ${u()}`, needDescription: "Bedarf für den Test des Abrechnungsstands, fiktiv.", kind: "VERVE_EXPERTE", ownerUserId: david.userId });
  const pos = await createPosition(david, opp.id, { title: "Testmanager:in", mustHave: "Mindestens fünf Jahre Erfahrung im Testmanagement; Deutsch verhandlungssicher.", desiredStart: "2026-10-01", plannedEnd: "2027-03-31", scopeAmount: 5, scopeUnit: "TAGE_PRO_WOCHE", proposalDue: "2026-09-20", ekMax: "0", vkMin: "1000", rateUnit: "TAG" });
  await changePositionStatus(david, pos.id, { version: pos.version, status: "OFFEN" });
  const c0 = await addCandidacy(david, pos.id, { newName: `Platzhalter ${u()} (fiktiv)`, ekRate: "1", availableFrom: "2026-10-01" });
  const c1 = await changeCandidacyStatus(david, c0.id, { version: c0.version, status: "VORGESCHLAGEN", reason: "direkt qualifiziert" });
  const c2 = await changeCandidacyStatus(david, c1.id, { version: c1.version, status: "FREIGEGEBEN" });
  const sel = await selectCandidacy(david, c2.id, { version: c2.version, confirm: "on", reason: "intern besetzt" });
  const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.candidacyId, sel.candidacy.id) }))!;
  await db.update(schema.engagements).set({ internalUserId: cu!.id, freelancerId: null, status: "AKTIV", plannedStart: "2026-10-01", plannedEnd: "2027-03-31", mocoProjectId: project }).where(eq(schema.engagements.id, e.id));
  const consultant = (await loadActor(cu!.id))!;
  const backoffice = (await loadActor(bu!.id))!;
  const up = await uploadTimesheet(consultant, { engagementId: e.id, month: "2026-10" }, file(`okt-${u()}.txt`, sheet(name, u())));
  await confirmTimesheet(consultant, { id: up.ts.id });
  return { e, name, consultant, backoffice, project, tsId: up.ts.id, ws: s.workspaceId };
}
const load = async (id: string) => (await db.query.timesheets.findFirst({ where: eq(schema.timesheets.id, id) }))!;
const fx = () => new FixtureMocoClient("tests/fixtures/moco");
const rowOf = async (p: { backoffice: Awaited<ReturnType<typeof loadActor>>; e: { id: string } }) => (await board(p.backoffice!, "2026-10")).rows.find((r) => r.engagementId === p.e.id)!;

describe("e189 Stand der Abrechnung – eine Regel", () => {
  it("Rechnung: erstellt, versendet, überfällig, bezahlt; ohne verknüpfte Rechnung bleibt es bei „abgerechnet“", () => {
    const at = new Date("2026-11-04T12:00:00Z");
    expect(billingState(null, "RECHNUNG").stage).toBe("OFFEN");
    expect(billingState({ billedAt: null }, "RECHNUNG").stage).toBe("OFFEN");
    expect(billingState({ billedAt: at }, "RECHNUNG")).toMatchObject({ stage: "ABGERECHNET", label: "abgerechnet" });
    const created = billingState({ billedAt: at, billedInvoiceStatus: "created" }, "RECHNUNG");
    expect(created).toMatchObject({ stage: "ERSTELLT", label: "Rechnung erstellt", tone: "warn" });
    expect(proofOpen(created)).toBe(true);
    const sent = billingState({ billedAt: at, billedInvoiceStatus: "sent", billedSentAt: at }, "RECHNUNG");
    expect(sent).toMatchObject({ stage: "VERSENDET", label: "Rechnung versendet", tone: "ok" });
    expect(sent.hint).toMatch(/gesehen am/);
    expect(proofOpen(sent)).toBe(false);
    expect(billingState({ billedAt: at, billedInvoiceStatus: "overdue" }, "RECHNUNG")).toMatchObject({ stage: "VERSENDET", tone: "warn" });
    expect(billingState({ billedAt: at, billedInvoiceStatus: "partially_paid" }, "RECHNUNG").label).toBe("teilweise bezahlt");
    expect(billingState({ billedAt: at, billedInvoiceStatus: "paid", billedPaidAt: at }, "RECHNUNG")).toMatchObject({ stage: "BEZAHLT", label: "bezahlt" });
  });
  it("Gutschriftverfahren: ausgelöst, abgerechnet, bezahlt – der Rechnungsstatus allein setzt nichts", () => {
    const at = new Date("2026-11-04T12:00:00Z");
    expect(billingState({ billedAt: null, billedInvoiceStatus: "sent" }, "GUTSCHRIFT").stage).toBe("OFFEN");
    expect(billingState({ billedAt: null, billedInvoiceStatus: "paid" }, "GUTSCHRIFT").stage).toBe("OFFEN");
    const req = billingState({ billedAt: null, creditRequestedAt: at }, "GUTSCHRIFT");
    expect(req).toMatchObject({ stage: "AUSGELOEST", label: "Gutschrift ausgelöst" });
    expect(proofOpen(req)).toBe(true);
    expect(billingState({ billedAt: at, creditRequestedAt: at, billedInvoiceStatus: "created" }, "GUTSCHRIFT")).toMatchObject({ stage: "ABGERECHNET", label: "abgerechnet" });
    expect(billingState({ billedAt: at, billedInvoiceStatus: "paid" }, "GUTSCHRIFT").stage).toBe("BEZAHLT");
  });
  it("Kennzahl-Zeitpunkt: im Gutschriftverfahren zählt das Einreichen; der alte Weg „HAYS“ wird übersetzt", () => {
    const a = new Date("2026-11-03T10:00:00Z"), b = new Date("2026-11-20T10:00:00Z");
    expect(billingDoneAt({ billedAt: b, creditRequestedAt: a })).toEqual(a);
    expect(billingDoneAt({ billedAt: null, creditRequestedAt: a })).toEqual(a);
    expect(billingDoneAt({ billedAt: b })).toEqual(b);
    expect(billingDoneAt({ billedAt: null })).toBeNull();
    expect(normRoute("HAYS")).toBe("GUTSCHRIFT");
    expect(normRoute("RECHNUNG")).toBe("RECHNUNG");
    expect(normRoute("x")).toBeNull();
  });
});

describe("e189 Rechnungsstatus aus Moco nachziehen", () => {
  it("erstellt → versendet → bezahlt, auch wenn der Monat längst aus dem Drei-Monats-Fenster ist", async () => {
    const p = await make();
    const id = ++seq;
    FixtureMocoClient.invoiceRows.push({ id, identifier: `RE-${u()}`, title: "Beratung Oktober", date: "2026-11-04", status: "created", projectId: p.project, servicePeriodFrom: "2026-10-01", servicePeriodTo: "2026-10-31", netTotal: 3000 });
    await syncMocoHours(p.ws, { client: fx() }, "2026-11-20");
    let ts = await load(p.tsId);
    expect(ts.billedAt?.toISOString().slice(0, 10)).toBe("2026-11-04");
    expect(ts.billedInvoiceStatus).toBe("created");
    expect(ts.billedSentAt).toBeNull();
    let row = await rowOf(p);
    expect(row.billing.stage).toBe("ERSTELLT");
    expect(row.billed).toBe(true);
    expect(filterBoardRows([row], "nachweis")).toHaveLength(1);

    FixtureMocoClient.invoiceRows.find((i) => i.id === id)!.status = "sent";
    await syncMocoHours(p.ws, { client: fx() }, "2026-11-25");
    ts = await load(p.tsId);
    expect(ts.billedInvoiceStatus).toBe("sent");
    expect(ts.billedSentAt).not.toBeNull();
    const seen = ts.billedSentAt!.getTime();
    row = await rowOf(p);
    expect(row.billing.stage).toBe("VERSENDET");
    expect(filterBoardRows([row], "nachweis")).toHaveLength(0);

    // im März ist der Oktober nicht mehr unter den drei Monaten des Laufs – der Status kommt trotzdem an
    FixtureMocoClient.invoiceRows.find((i) => i.id === id)!.status = "paid";
    FixtureMocoClient.paymentRows.push({ invoiceId: id, date: "2027-01-12", paidTotal: 3570 });
    await syncMocoHours(p.ws, { client: fx() }, "2027-03-10");
    ts = await load(p.tsId);
    expect(ts.billedInvoiceStatus).toBe("paid");
    expect(ts.billedPaidAt?.toISOString().slice(0, 10)).toBe("2027-01-12");
    expect(ts.billedSentAt!.getTime()).toBe(seen); // „versendet gesehen“ bleibt beim ersten Mal
    expect((await rowOf(p)).billing.stage).toBe("BEZAHLT");
  });

  it("von Hand zurückgenommen: der Status wird nicht wieder gesetzt und ist geleert", async () => {
    const p = await make();
    const id = ++seq;
    FixtureMocoClient.invoiceRows.push({ id, identifier: `RE-${u()}`, title: "Beratung Oktober", date: "2026-11-05", status: "sent", projectId: p.project, servicePeriodFrom: "2026-10-01", servicePeriodTo: "2026-10-31", netTotal: 1000 });
    await syncMocoHours(p.ws, { client: fx() }, "2026-11-20");
    expect((await load(p.tsId)).billedInvoiceStatus).toBe("sent");
    await markTimesheet(p.backoffice, { id: p.tsId, what: "BILLED", undo: "1" });
    await syncMocoHours(p.ws, { client: fx() }, "2026-11-21");
    const ts = await load(p.tsId);
    expect(ts.billedAt).toBeNull();
    expect(ts.billedInvoiceStatus).toBeNull();
    expect(ts.billedSentAt).toBeNull();
    expect(ts.billedMocoInvoiceId).toBeNull();
  });
});

describe("e189 Abgleich – Sonderfälle aus der Blindprüfung", () => {
  it("erst nur „Stunden in Moco abgerechnet“, später kommt die Rechnung: sie wird verknüpft, das Datum bleibt", async () => {
    const p = await make();
    const mocoUser = (await db.query.users.findFirst({ where: eq(schema.users.id, p.consultant.userId) }))!.mocoUserId!;
    for (const d of ["2026-10-01", "2026-10-02"]) FixtureMocoClient.addActivity({ date: d, hours: 8, description: "Beratung", billed: true, locked: true, projectId: p.project, taskId: 1, userId: mocoUser });
    await syncMocoHours(p.ws, { client: fx() }, "2026-11-20");
    let ts = await load(p.tsId);
    expect(ts.billedRef).toBe("Stunden in Moco abgerechnet");
    expect(ts.billedMocoInvoiceId).toBeNull();
    const at = ts.billedAt!.getTime();
    expect((await rowOf(p)).billing.stage).toBe("ABGERECHNET");
    const id = ++seq;
    FixtureMocoClient.invoiceRows.push({ id, identifier: `RE-${u()}`, title: "Beratung Oktober", date: "2026-11-24", status: "sent", projectId: p.project, servicePeriodFrom: "2026-10-01", servicePeriodTo: "2026-10-31", netTotal: 1000 });
    const r = await syncMocoHours(p.ws, { client: fx() }, "2026-11-25");
    ts = await load(p.tsId);
    expect(ts.billedMocoInvoiceId).toBe(id);
    expect(ts.billedRef).toMatch(/^Rechnung RE-/);
    expect(ts.billedInvoiceStatus).toBe("sent");
    expect(ts.billedAt!.getTime()).toBeLessThanOrEqual(at);
    expect(r.abgerechnet).toBe(0); // nichts neu abgerechnet, nur verknüpft
  });

  it("zurückgenommen und wieder von Hand abgehakt: der Abgleich verknüpft die Rechnung wieder", async () => {
    const p = await make();
    const id = ++seq;
    FixtureMocoClient.invoiceRows.push({ id, identifier: `RE-${u()}`, title: "Beratung Oktober", date: "2026-11-05", status: "created", projectId: p.project, servicePeriodFrom: "2026-10-01", servicePeriodTo: "2026-10-31", netTotal: 1000 });
    await syncMocoHours(p.ws, { client: fx() }, "2026-11-20");
    await markTimesheet(p.backoffice, { id: p.tsId, what: "BILLED", undo: "1" });
    await markTimesheet(p.backoffice, { id: p.tsId, what: "BILLED" });
    expect((await load(p.tsId)).billedRef).toBeNull();
    FixtureMocoClient.invoiceRows.find((i) => i.id === id)!.status = "sent";
    await syncMocoHours(p.ws, { client: fx() }, "2026-11-21");
    const ts = await load(p.tsId);
    expect(ts.billedMocoInvoiceId).toBe(id);
    expect(ts.billedInvoiceStatus).toBe("sent");
  });

  it("Rechnung in Moco storniert und neu gestellt: Verknüpfung löst sich, die Ersatzrechnung wird erkannt; „abgerechnet“ bleibt", async () => {
    const p = await make();
    const id = ++seq;
    FixtureMocoClient.invoiceRows.push({ id, identifier: `RE-${u()}`, title: "Beratung Oktober", date: "2026-11-05", status: "sent", projectId: p.project, servicePeriodFrom: "2026-10-01", servicePeriodTo: "2026-10-31", netTotal: 1000 });
    await syncMocoHours(p.ws, { client: fx() }, "2026-11-20");
    expect((await load(p.tsId)).billedMocoInvoiceId).toBe(id);
    FixtureMocoClient.invoiceRows.find((i) => i.id === id)!.status = "ignored";
    const id2 = ++seq;
    FixtureMocoClient.invoiceRows.push({ id: id2, identifier: `RE-${u()}`, title: "Beratung Oktober (neu)", date: "2026-11-22", status: "created", projectId: p.project, servicePeriodFrom: "2026-10-01", servicePeriodTo: "2026-10-31", netTotal: 1000 });
    await syncMocoHours(p.ws, { client: fx() }, "2026-11-23");
    let ts = await load(p.tsId);
    expect(ts.billedAt).not.toBeNull();
    expect(ts.billedMocoInvoiceId).toBeNull();
    expect(ts.billedInvoiceStatus).toBeNull();
    await syncMocoHours(p.ws, { client: fx() }, "2026-11-24");
    ts = await load(p.tsId);
    expect(ts.billedMocoInvoiceId).toBe(id2);
    expect(ts.billedInvoiceStatus).toBe("created");
    expect((await rowOf(p)).billing.stage).toBe("ERSTELLT");
  });

  it("Weg wechselt von Gutschrift auf Rechnung: „Gutschrift ausgelöst“ lässt sich weiter zurücknehmen", async () => {
    const p = await make();
    await setBillingRoute(p.backoffice, p.e.id, "GUTSCHRIFT");
    await markTimesheet(p.backoffice, { id: p.tsId, what: "CREDIT_REQUESTED" });
    await setBillingRoute(p.backoffice, p.e.id, "RECHNUNG");
    await expect(markTimesheet(p.backoffice, { id: p.tsId, what: "CREDIT_REQUESTED" })).rejects.toThrow(/nur im Gutschriftverfahren/);
    await markTimesheet(p.backoffice, { id: p.tsId, what: "CREDIT_REQUESTED", undo: "1" });
    expect((await load(p.tsId)).creditRequestedAt).toBeNull();
  });

  it("Weg des Kunden gilt für jeden seiner Einsätze, ein abweichender Einsatz behält seinen", async () => {
    const s = await loadTsSettings((await ensureSeed()).workspaceId);
    const ws = (await ensureSeed()).workspaceId;
    const routes = await routesFor(ws, [{ id: "e-1", accountId: "acc-x" }, { id: "e-2", accountId: "acc-x" }, { id: "e-3", accountId: "acc-y" }], { ...s, accountRoutes: { "acc-x": "GUTSCHRIFT" }, routes: { "e-2": "RECHNUNG" } });
    expect([routes.get("e-1"), routes.get("e-2"), routes.get("e-3")]).toEqual(["GUTSCHRIFT", "RECHNUNG", "RECHNUNG"]);
  });
});

describe("e189 Gutschriftverfahren", () => {
  it("Weg am Einsatz: Moco setzt „abgerechnet“ nicht, verknüpft nur den Beleg; zwei Haken des Backoffice; bezahlt aus Moco", async () => {
    const p = await make();
    await expect(setBillingRoute(p.consultant, p.e.id, "GUTSCHRIFT")).rejects.toThrow();
    await expect(setBillingRoute(p.backoffice, p.e.id, "HAYS")).rejects.toThrow(/Unbekannter Abrechnungsweg/);
    await expect(markTimesheet(p.backoffice, { id: p.tsId, what: "CREDIT_REQUESTED" })).rejects.toThrow(/nur im Gutschriftverfahren/);
    await setBillingRoute(p.backoffice, p.e.id, "GUTSCHRIFT");
    let row = await rowOf(p);
    expect(row.route).toBe("GUTSCHRIFT");
    expect(row.routeFrom).toBe("EINSATZ");
    expect(row.billing.stage).toBe("OFFEN");

    // Pro-forma-Rechnung in Moco: kein „abgerechnet“, aber als Beleg verknüpft
    const id = ++seq;
    FixtureMocoClient.invoiceRows.push({ id, identifier: `PF-${u()}`, title: "Gutschrift Oktober (Beleg)", date: "2026-11-06", status: "created", projectId: p.project, servicePeriodFrom: "2026-10-01", servicePeriodTo: "2026-10-31", netTotal: 2000 });
    const r = await syncMocoHours(p.ws, { client: fx() }, "2026-11-20");
    let ts = await load(p.tsId);
    expect(ts.billedAt).toBeNull();
    expect(ts.billedRef).toBeNull();
    expect(ts.billedMocoInvoiceId).toBe(id);
    expect(ts.billedInvoiceStatus).toBe("created");
    expect(r.abgerechnet).toBe(0);
    expect((await rowOf(p)).billing.stage).toBe("OFFEN");

    // Berater darf nicht abhaken
    await expect(markTimesheet(p.consultant, { id: p.tsId, what: "CREDIT_REQUESTED" })).rejects.toThrow();
    await markTimesheet(p.backoffice, { id: p.tsId, what: "CREDIT_REQUESTED" });
    ts = await load(p.tsId);
    expect(ts.creditRequestedAt).not.toBeNull();
    expect(ts.creditRequestedBy).toBe(p.backoffice.userId);
    row = await rowOf(p);
    expect(row.billing).toMatchObject({ stage: "AUSGELOEST", label: "Gutschrift ausgelöst" });
    expect(row.billed).toBe(false);
    expect(filterBoardRows([row], "nachweis")).toHaveLength(1);
    expect(filterBoardRows([row], "abrechnen")).toHaveLength(0); // wartet auf den Kunden – das Backoffice ist nicht am Zug
    expect(filterBoardRows([row], "erledigt")).toHaveLength(0);
    await expect(confirmTimesheet(p.consultant, { id: p.tsId, hours: "12" })).rejects.toThrow(/beim Kunden eingereicht/);
    await expect(unbookTimesheet(p.consultant, p.tsId, { client: fx() })).rejects.toThrow(/Kundenportal eingereicht/);
    // eingereicht: Berater kann nicht mehr ersetzen oder zurückziehen
    await expect(uploadTimesheet(p.consultant, { engagementId: p.e.id, month: "2026-10" }, file("neu.txt", sheet(p.name, u())))).rejects.toThrow(/beim Kunden eingereicht/);
    await expect(withdrawTimesheet(p.consultant, p.tsId)).rejects.toThrow(/Kundenportal eingereicht/);

    await markTimesheet(p.backoffice, { id: p.tsId, what: "BILLED", ref: "  GS-4711\u0007 " });
    ts = await load(p.tsId);
    expect(ts.billedAt).not.toBeNull();
    expect(ts.billedRef).toBe("Gutschrift GS-4711");
    expect(ts.billedMocoInvoiceId).toBe(id); // der Beleg bleibt verknüpft
    // doppelt abgeschickt: Datum und Nummer bleiben
    const first = ts.billedAt!.getTime();
    await markTimesheet(p.backoffice, { id: p.tsId, what: "BILLED" });
    ts = await load(p.tsId);
    expect(ts.billedRef).toBe("Gutschrift GS-4711");
    expect(ts.billedAt!.getTime()).toBe(first);
    row = await rowOf(p);
    expect(row.billing.stage).toBe("ABGERECHNET");
    expect(filterBoardRows([row], "erledigt")).toHaveLength(1);
    await expect(markTimesheet(p.backoffice, { id: p.tsId, what: "CREDIT_REQUESTED", undo: "1" })).rejects.toThrow(/zuerst „abgerechnet“ zurücknehmen/);

    // Zahlungseingang am Beleg in Moco → bezahlt
    FixtureMocoClient.invoiceRows.find((i) => i.id === id)!.status = "paid";
    await syncMocoHours(p.ws, { client: fx() }, "2026-12-15");
    expect((await rowOf(p)).billing.stage).toBe("BEZAHLT");

    // zurücknehmen in umgekehrter Reihenfolge
    await markTimesheet(p.backoffice, { id: p.tsId, what: "BILLED", undo: "1" });
    await markTimesheet(p.backoffice, { id: p.tsId, what: "CREDIT_REQUESTED", undo: "1" });
    ts = await load(p.tsId);
    expect(ts.billedAt).toBeNull();
    expect(ts.creditRequestedAt).toBeNull();
    expect((await rowOf(p)).billing.stage).toBe("OFFEN");
  });

  it("Weg für den ganzen Kunden gilt für jeden Einsatz; am Einsatz lässt er sich abweichend stellen; alte Einstellung „HAYS“ zählt weiter", async () => {
    const p = await make();
    // eigener Kunde, damit die Kunden-Einstellung keinen parallel laufenden Test trifft; der Name prüft zugleich die Hays-Vorgabe
    const [acc] = await db.insert(schema.accounts).values({ workspaceId: p.ws, name: `Hays Muster ${u()} (fiktiv)`, createdBy: p.backoffice.userId }).returning();
    await db.update(schema.engagements).set({ accountId: acc!.id }).where(eq(schema.engagements.id, p.e.id));
    p.e.accountId = acc!.id;
    expect(await rowOf(p)).toMatchObject({ route: "GUTSCHRIFT", routeFrom: "VORGABE" });
    await setBillingRoute(p.backoffice, p.e.id, "RECHNUNG"); // erst am Einsatz …
    await setBillingRoute(p.backoffice, p.e.id, "GUTSCHRIFT", true); // … dann für den Kunden: die Einstellung am Einsatz entfällt
    let s = await loadTsSettings(p.ws);
    expect(s.accountRoutes[p.e.accountId]).toBe("GUTSCHRIFT");
    expect(s.routes[p.e.id]).toBeUndefined();
    let row = await rowOf(p);
    expect(row.route).toBe("GUTSCHRIFT");
    expect(row.routeFrom).toBe("KUNDE");
    await setBillingRoute(p.backoffice, p.e.id, "RECHNUNG");
    row = await rowOf(p);
    expect(row.route).toBe("RECHNUNG");
    expect(row.routeFrom).toBe("EINSATZ");
    // gespeicherter alter Wert
    await saveTsSettings(p.ws, (x) => ({ ...x, routes: { ...x.routes, [p.e.id]: "HAYS" as never } }));
    s = await loadTsSettings(p.ws);
    expect(s.routes[p.e.id]).toBe("GUTSCHRIFT");
    expect((await rowOf(p)).route).toBe("GUTSCHRIFT");
  });
});

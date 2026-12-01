import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { detectPositions, detectTravelBudget, parseDocument } from "@/modules/o2o/parse";
import { ensureTravelTask, resolvePersonMoco, writeOrderToMoco } from "@/modules/o2o/moco";
import { parseEuro } from "@/modules/o2o/service";
import type { MocoFullClient, MocoUser } from "@/modules/moco/client";
import { actorFor, ensureSeed } from "./helpers";

/** e110: Positionen in „Power Unit“ und Moco-Nutzer per Name. Nur fiktive Daten. */
const uniq = () => Date.now().toString(36) + Math.floor(Math.random() * 1000);

describe("e110 Bestellpositionen mit Einheit „Power Unit“", () => {
  it("zwei Leistungspositionen werden erkannt, Reisekostenzeilen nicht", () => {
    const text = [
      "Pos Material Beschreibung Liefertermin Menge Einheit Preis Gesamt",
      "1 DL Business Analyst (System Fiktiva) 2027-01-01 - 2027-",
      "12-31 120 \"Power",
      "Unit",
      "1,260.00 151,200.00",
      "2 DL Reisekosten 2027-01-01 - 2027-12-31 1 Unit 1.00 1.00",
      "3 DL Business Analyst (System Beispiel) 2027-01-01 - 2027-",
      "12-31 120 \"Power",
      "Unit",
      "1,260.00 151,200.00",
      "4 DL Reisekosten 2027-01-01 - 2027-12-31 1 Unit 1.00 1.00",
    ].join("\n");
    expect(detectTravelBudget(text)?.value).toBe(2);
    const pos = detectPositions(text);
    expect(pos.map((p) => [p.start, p.end, p.days, p.rate, p.total])).toEqual([
      ["2027-01-01", "2027-12-31", 120, 1260, 151200],
      ["2027-01-01", "2027-12-31", 120, 1260, 151200],
    ]);
  });
});

describe("e110 Moco-Nutzer der Person", () => {
  const users: MocoUser[] = [
    { id: 9101, firstname: "Frieda", lastname: "Fiktivia", email: "frieda@fiktiv.example", active: true, external: true, unit: { id: 1, name: "Freelancer" }, role: null },
    { id: 9102, firstname: "Gleich", lastname: "Name", email: null, active: true, external: true, unit: null, role: null },
    { id: 9103, firstname: "Gleich", lastname: "Name", email: null, active: true, external: true, unit: null, role: null },
  ];
  const client = { users: async () => users } as unknown as MocoFullClient;

  it("ohne gemerkte ID: eindeutiger Name wird gefunden und gemerkt; doppelter Name nicht", async () => {
    const s = await ensureSeed();
    const tag = uniq();
    const [a] = await db.insert(schema.freelancers).values({ workspaceId: s.workspaceId, createdBy: (await actorFor("clemens")).userId, displayName: "Frieda Fiktivia" }).returning();
    // Dublette mit derselben ID darf es schon geben – dann nur nicht erneut merken
    await db.update(schema.freelancers).set({ mocoUserId: null }).where(eq(schema.freelancers.mocoUserId, 9101));
    expect(await resolvePersonMoco(client, { internalUserId: null, freelancerId: a!.id, personName: null })).toBe(9101);
    expect((await db.query.freelancers.findFirst({ where: eq(schema.freelancers.id, a!.id) }))?.mocoUserId).toBe(9101);
    const [b] = await db.insert(schema.freelancers).values({ workspaceId: s.workspaceId, createdBy: (await actorFor("clemens")).userId, displayName: `Gleich Name` }).returning();
    expect(await resolvePersonMoco(client, { internalUserId: null, freelancerId: b!.id, personName: null })).toBeNull();
    const [c] = await db.insert(schema.freelancers).values({ workspaceId: s.workspaceId, createdBy: (await actorFor("clemens")).userId, displayName: `Niemand ${tag.replace(/\d/g, "x")}` }).returning();
    expect(await resolvePersonMoco(client, { internalUserId: null, freelancerId: c!.id, personName: null })).toBeNull();
  });
});

const PO = [
  "Line Description Need By Date Service Start - End Qty Unit Price Total",
  "1 DL Business Analyst (System Fiktiva) 2027-01-01 - 2027-",
  "12-31 120 \"Power",
  "Unit",
  "1,260.00 151,200.00",
  "2 DL Business Analyst (System Beispiel) 2027-01-01 - 2027-",
  "12-31 120 \"Power",
  "Unit",
  "1,260.00 151,200.00",
  "3 IT Services Travel Expenses 2027-01-01 - 2027-",
  "12-31 1,000 \"Power",
  "Unit",
  "1.00 1,000.00",
  "4 IT Services Travel Expenses 2027-01-01 - 2027-",
  "12-31 1,000 \"Power",
  "Unit",
  "1.00 1,000.00",
  "304,400.00 EUR",
].join("\n");

describe("e111 Reisekosten-Budget", () => {
  it("Reisekosten-Zeilen (1.000 × 1,00 €) ergeben das Budget und sind keine Leistungspositionen", () => {
    const d = parseDocument(PO, "po-fiktiv.pdf");
    expect(d.travelBudget?.value).toBe(2000);
    expect(d.positions?.map((p) => [p.days, p.rate])).toEqual([[120, 1260], [120, 1260]]);
  });
  it("Reisekosten mit Satz ≥ 50 € zählen nicht als Person/Position", () => {
    const t = "1 Beraterin 01.01.2027 - 30.06.2027 100 Tage 1.000,00 100.000,00\n2 Reisekosten 01.01.2027 - 30.06.2027 1 Tage 3.000,00 3.000,00";
    expect(detectPositions(t).map((p) => p.days)).toEqual([100]);
    expect(detectTravelBudget(t)?.value).toBe(3000);
  });
  it("genannte Pauschale; ohne Reisekosten nichts", () => {
    expect(detectTravelBudget("Reisekosten pauschal bis zu 2.500 € für die Laufzeit")?.value).toBe(2500);
    expect(detectTravelBudget("Reisekosten werden nach Aufwand gemäß Reisekostenrichtlinie erstattet.")).toBeNull();
    expect(parseEuro("2.000,00")).toBe(2000);
    expect(parseEuro("1.000")).toBe(1000);
    expect(parseEuro("750,5")).toBe(750.5);
    expect(parseEuro("")).toBeNull();
  });
  it("Moco: eigene Leistung Reisekosten mit Budget; vorhandene wird nur erkannt", async () => {
    const created: { name: string; budget?: number }[] = [];
    const mk = (tasks: { id: number; name: string; budget: number | null }[]) => ({
      project: async () => ({ id: 7, tasks }),
      createProjectTask: async (_p: number, t: { name: string; budget?: number }) => { created.push(t); return { id: 99, name: t.name }; },
    }) as unknown as MocoFullClient;
    const ids = { projectId: 7 } as { projectId: number; travelTaskId?: number };
    expect(await ensureTravelTask(mk([{ id: 5, name: "Business Analyst", budget: null }]), ids, 2000)).toMatch(/angelegt mit Budget 2\.000 €/);
    expect(created).toEqual([{ name: "Reisekosten", billable: true, budget: 2000 }]);
    expect(ids.travelTaskId).toBe(99);
    const ids2 = { projectId: 7 } as { projectId: number; travelTaskId?: number };
    expect(await ensureTravelTask(mk([{ id: 6, name: "Reisekosten 2027", budget: 1000 }]), ids2, 2000)).toMatch(/schon vorhanden/);
    expect(ids2.travelTaskId).toBe(6);
    expect(created).toHaveLength(1);
    expect(typeof writeOrderToMoco).toBe("function");
  });
});

describe("e111 Sammelbestellung: zwei Angebote derselben Person", () => {
  it("Positionen werden über die Bezeichnung zugeordnet, beide Einsätze ohne Rückfrage angelegt, Reisekosten je Position", async () => {
    const { loadActor } = await import("@/modules/identity/actor");
    const { assignRole } = await import("@/modules/governance/service");
    const { createAccount } = await import("@/modules/accounts/service");
    const { confirmCase, confirmCollection, uploadForCase } = await import("@/modules/o2o/service");
    const file = (name: string, text: string) => {
      const buf = Buffer.from(text, "utf8");
      return { name, type: "text/plain", size: buf.length, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
    };
    const s = await ensureSeed();
    const [u] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `ops-sam-${uniq()}@verve.example`, displayName: "Sina Sammel (Sales Operations, fiktiv)" }).returning();
    await assignRole(await actorFor("admin"), { userId: u!.id, role: "SALES_OPS" });
    const ops = (await loadActor(u!.id))!;
    const david = await actorFor("david");
    const acc = await createAccount(david, { name: `Versicherung Sammel ${uniq()} (fiktiv)`, orgType: "SONSTIGE", responsibleBdUserId: david.userId });
    const name = `Bea Doppel ${uniq().replace(/\d/g, "x")}`;
    const offers: string[] = [];
    const [f0] = await db.insert(schema.freelancers).values({ workspaceId: s.workspaceId, createdBy: david.userId, displayName: name }).returning();
    const fl = f0!.id;
    for (const sys of ["Fiktiva", "Beispiel"]) {
      const d = await uploadForCase(ops, file(`ang-${uniq()}.txt`, `Angebot Nr. DO-${uniq()}\nBeraterin: ${name}\nZeitraum: 01.01.2027 bis 31.12.2027`));
      const c = await confirmCase(ops, d.id, { kind: "ANGEBOT", channel: "DIREKT", partnerAccountId: acc.id, personKind: "FREELANCER", freelancerId: fl, role: `Business Analyst (System ${sys})`, startDate: "2027-01-01", endDate: "2027-12-31", dailyRate: "1260", days: "120", offerNumber: `DO-${uniq()}` });
      offers.push(c.id);
    }
    expect(fl).toBeTruthy();
    // Positionen in umgekehrter Reihenfolge – die Bezeichnung entscheidet
    const po = `49${Date.now().toString().slice(-8)}`;
    const text = PO.replace("System Fiktiva", "System TMP").replace("System Beispiel", "System Fiktiva").replace("System TMP", "System Beispiel");
    const d = await uploadForCase(ops, file(`po-${po}.txt`, `Bestellung\nPO ${po}\n${text}`));
    await db.update(schema.orderCases).set({ partnerAccountId: acc.id, orderNumber: po }).where(eq(schema.orderCases.id, d.id));
    const sug = (await db.query.orderCases.findFirst({ where: eq(schema.orderCases.id, d.id) }))!;
    expect(sug.travelBudget).toBe(2000);
    const pos = (sug.parsed as { positions: { matchCaseId: string | null }[] }).positions;
    expect(pos.map((p) => p.matchCaseId)).toEqual([offers[1], offers[0]]);
    const rows = await confirmCollection(ops, d.id, { orderNumber: po, pos_1: offers[1], pos_2: offers[0] });
    expect(rows.map((r) => r.status)).toEqual(["BEAUFTRAGT", "BEAUFTRAGT"]);
    expect(rows.map((r) => r.travelBudget)).toEqual([1000, 1000]);
    expect(new Set(rows.map((r) => r.engagementId)).size).toBe(2);
  });
});

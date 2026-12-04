import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { loadActor, type Actor } from "@/modules/identity/actor";
import { assignRole } from "@/modules/governance/service";
import { createAccount } from "@/modules/accounts/service";
import { confirmCase, uploadForCase } from "@/modules/o2o/service";
import { applyStrands } from "@/modules/strands/service";
import { pointsForEngagement } from "@/modules/strands/state";
import { actorFor, ensureSeed } from "./helpers";

/** e106 – Etappe C: Eingänge schreiben in den Strang, der Accountmeister schreibt nach Moco. Nur fiktive Daten. */
const file = (name: string, text: string) => {
  const buf = Buffer.from(text, "utf8");
  return { name, type: "text/plain", size: buf.length, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
};
const uniq = () => Date.now().toString(36) + Math.floor(Math.random() * 1000);
const prev = { mode: process.env.MOCO_MODE, write: process.env.MOCO_WRITE };
afterAll(() => {
  process.env.MOCO_MODE = prev.mode;
  process.env.MOCO_WRITE = prev.write;
  resetConfigCacheForTests();
});

async function makeSalesOps(): Promise<Actor> {
  const s = await ensureSeed();
  const [u] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `ops-ein-${uniq()}@verve.example`, displayName: "Edda Eingang (Sales Operations, fiktiv)" }).returning();
  await assignRole(await actorFor("admin"), { userId: u!.id, role: "SALES_OPS" });
  return (await loadActor(u!.id))!;
}

describe("e106 Eingänge schreiben in den Strang", () => {
  it("Bestellung: Beschaffungsweg gelernt, Moco automatisch versucht, fehlendes Moco-Projekt als offener Punkt, sofort im Strang", async () => {
    process.env.MOCO_MODE = "fixture";
    process.env.MOCO_WRITE = "on";
    resetConfigCacheForTests();
    const s = await ensureSeed();
    const ops = await makeSalesOps();
    const david = await actorFor("david");
    const acc = await createAccount(david, { name: `Neukunde Eingang ${uniq()} (fiktiv)`, orgType: "SONSTIGE", responsibleBdUserId: david.userId });
    expect(acc.procurementChannel ?? null).toBeNull();
    // Überführung schon freigegeben (es gibt Stränge) → neue Bestellungen landen sofort im Strang
    await applyStrands(s.workspaceId, null);
    if (!(await db.query.strands.findFirst({ where: eq(schema.strands.workspaceId, s.workspaceId) }))) await db.insert(schema.strands).values({ workspaceId: s.workspaceId, groupAccountId: s.accountId });
    const name = `Ole Eingang ${uniq().replace(/\d/g, "x")}`;
    const d = await uploadForCase(ops, file(`po-${uniq()}.txt`, `Bestellung Nr. EG-${uniq()}\nBerater: ${name}\nZeitraum: 01.02.2027 bis 31.07.2027\nTagessatz: 900 €`));
    const c = await confirmCase(ops, d.id, { kind: "BESTELLUNG", channel: "DIREKT", partnerAccountId: acc.id, personKind: "FREELANCER", ...(d.freelancerId ? { freelancerId: d.freelancerId } : { personNewName: name }), role: "Berater", startDate: "2027-02-01", endDate: "2027-07-31", dailyRate: "900", orderNumber: `EG-${uniq()}` });
    expect((await db.query.accounts.findFirst({ where: eq(schema.accounts.id, acc.id) }))?.procurementChannel).toBe("DIREKT");
    const after = (await db.query.orderCases.findFirst({ where: eq(schema.orderCases.id, c.id) }))!;
    expect(((after.systems ?? {}) as { moco?: { mode: string } }).moco?.mode).toBeTruthy();
    const eng = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, c.engagementId!) }))!;
    expect(eng.strandId).toBeTruthy();
    expect(after.strandId).toBe(eng.strandId);
    // der Neukunde ist in Moco unbekannt (neue Firma nur ausdrücklich) → Projekt fehlt → offener Punkt mit Weg zum Vorgang
    if (!eng.mocoProjectId) {
      const p = await pointsForEngagement(s.workspaceId, eng.id);
      const m = p.points.find((x) => x.kind === "MOCO");
      expect(m?.caseId).toBe(c.id);
    }
  });
});

describe("e127 Bestellung zu offenem Angebot, die einen laufenden Einsatz fortsetzt", () => {
  const iso = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
  const de = (s: string) => s.split("-").reverse().join(".");
  async function running(ops: Actor, accountId: string, name: string) {
    const d = await uploadForCase(ops, file(`po-${uniq()}.txt`, `Bestellung Nr. LA-${uniq()}\nBerater: ${name}\nZeitraum: 01.07.2026 bis ${de(iso(20))}\nTagessatz: 900 €`));
    const c = await confirmCase(ops, d.id, { kind: "BESTELLUNG", channel: "DIREKT", partnerAccountId: accountId, personKind: "FREELANCER", ...(d.freelancerId ? { freelancerId: d.freelancerId } : { personNewName: name }), role: "Berater", startDate: "2026-07-01", endDate: iso(20), dailyRate: "900", orderNumber: `LA-${uniq()}` });
    const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, c.engagementId!) }))!;
    return { e, fl: e.freelancerId! };
  }
  const offer = async (ops: Actor, accountId: string, fl: string, name: string) => {
    const d = await uploadForCase(ops, file(`an-${uniq()}.txt`, `Angebot Nr. AN-${uniq()}\nBerater: ${name}\nZeitraum: ${de(iso(21))} bis ${de(iso(380))}\nTagessatz: 950 €`));
    return confirmCase(ops, d.id, { kind: "ANGEBOT", channel: "DIREKT", partnerAccountId: accountId, personKind: "FREELANCER", freelancerId: fl, role: "Berater Folgejahr", startDate: iso(21), endDate: iso(380), dailyRate: "950", offerNumber: `AN-${uniq()}`, matchCaseId: "" });
  };

  it("Angebot zugeordnet UND als Verlängerung gebucht → das Angebot ist erledigt, kein zweiter Vorgang, Chance geschlossen", async () => {
    const s = await ensureSeed();
    const ops = await makeSalesOps();
    const name = `Ralf Folge ${uniq().replace(/\d/g, "x")}`;
    const { e, fl } = await running(ops, s.accountId, name);
    const o = await offer(ops, s.accountId, fl, name);
    expect(o.status).toBe("ANGEBOT_VERSENDET");
    const po = `FO-${uniq()}`;
    const d = await uploadForCase(ops, file(`po-${uniq()}.txt`, `Bestellung Nr. ${po}\nBerater: ${name}\nZeitraum: ${de(iso(21))} bis ${de(iso(380))}\nTagessatz: 950 €`));
    // gleiche Bestellnummer wie am Einsatz gibt es nicht → damit es eine Verlängerung bleibt, hat der Einsatz hier keine
    await db.update(schema.engagements).set({ orderReference: null }).where(eq(schema.engagements.id, e.id));
    const row = await confirmCase(ops, d.id, { kind: "BESTELLUNG", channel: "DIREKT", partnerAccountId: s.accountId, personKind: "FREELANCER", freelancerId: fl, role: "Berater Folgejahr", startDate: iso(21), endDate: iso(380), dailyRate: "950", orderNumber: po, matchCaseId: o.id, renewalEngagementId: e.id, deviationsOk: "on" });
    expect(row.id).toBe(o.id);
    expect([row.status, row.engagementId, row.orderNumber]).toEqual(["BEAUFTRAGT", e.id, po]);
    expect(await db.query.orderCases.findFirst({ where: eq(schema.orderCases.id, d.id) })).toBeUndefined();
    const open = await db.query.orderCases.findMany({ where: eq(schema.orderCases.freelancerId, fl) });
    expect(open.filter((c) => c.status === "ANGEBOT_VERSENDET")).toEqual([]);
    expect((await db.query.opportunities.findFirst({ where: eq(schema.opportunities.id, o.opportunityId!) }))?.status).toBe("BEENDET");
    expect((await db.query.engagements.findFirst({ where: eq(schema.engagements.id, e.id) }))?.plannedEnd).toBe(iso(380));
  });

  it("Altfall: offenes Angebot nachträglich der erfassten Bestellung zuordnen", async () => {
    const s = await ensureSeed();
    const ops = await makeSalesOps();
    const name = `Rita Alt ${uniq().replace(/\d/g, "x")}`;
    const { e, fl } = await running(ops, s.accountId, name);
    const o = await offer(ops, s.accountId, fl, name);
    const { linkOfferToOrder, orderCandidatesForOffer } = await import("@/modules/o2o/service");
    const cand = await orderCandidatesForOffer(ops, o.id);
    expect(cand).toHaveLength(1);
    const row = await linkOfferToOrder(ops, o.id, cand[0]!.id);
    expect(row.offerNumber).toBe(o.offerNumber);
    expect(row.engagementId).toBe(e.id);
    expect(await db.query.orderCases.findFirst({ where: eq(schema.orderCases.id, o.id) })).toBeUndefined();
    expect((await db.query.opportunities.findFirst({ where: eq(schema.opportunities.id, o.opportunityId!) }))?.status).toBe("BEENDET");
  });
});

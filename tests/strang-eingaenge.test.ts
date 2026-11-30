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

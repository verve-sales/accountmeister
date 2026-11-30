import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { loadActor, type Actor } from "@/modules/identity/actor";
import { assignRole } from "@/modules/governance/service";
import { confirmCase, uploadForCase } from "@/modules/o2o/service";
import { applyStrands, groupRoot, planStrands, setAccountGroup } from "@/modules/strands/service";
import { actorFor, ensureSeed } from "./helpers";

/** e104 – Etappe A: Stränge je Person und Konzern. Nur fiktive Daten. */
const file = (name: string, text: string) => {
  const buf = Buffer.from(text, "utf8");
  return { name, type: "text/plain", size: buf.length, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
};
const uniq = () => Date.now().toString(36) + Math.floor(Math.random() * 1000);

async function makeSalesOps(): Promise<Actor> {
  const s = await ensureSeed();
  const [u] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `ops-strang-${uniq()}@verve.example`, displayName: "Stella Strang (Sales Operations, fiktiv)" }).returning();
  await assignRole(await actorFor("admin"), { userId: u!.id, role: "SALES_OPS" });
  return (await loadActor(u!.id))!;
}

describe("e104 Stränge", () => {
  it("groupRoot folgt dem Konzern bis nach oben und bricht Kreise ab", () => {
    const m = new Map<string, string | null>([["itergo", "ergo"], ["ergo", "munichre"], ["munichre", null], ["a", "b"], ["b", "a"]]);
    expect(groupRoot(m, "itergo")).toBe("munichre");
    expect(["a", "b"]).toContain(groupRoot(m, "a"));
  });

  it("Bestellungen derselben Person im Konzern bilden einen Strang; gewollt parallel einen zweiten; Konzern lösen trennt wieder", async () => {
    const s = await ensureSeed();
    const ops = await makeSalesOps();
    const gf = await actorFor("clemens");
    await setAccountGroup(gf, s.otherAccountId, s.accountId);
    const name = `Sam Strang ${uniq().replace(/\d/g, "x")}`;
    const order = async (account: string, start: string, end: string, extra: Record<string, string> = {}, fl?: string) => {
      const d = await uploadForCase(ops, file(`po-${uniq()}.txt`, `Bestellung Nr. ST-${uniq()}\nBerater: ${name}\nZeitraum: ${start.split("-").reverse().join(".")} bis ${end.split("-").reverse().join(".")}\nTagessatz: 900 €`));
      const f = fl ?? d.freelancerId;
      return confirmCase(ops, d.id, { kind: "BESTELLUNG", channel: "DIREKT", partnerAccountId: account, personKind: "FREELANCER", ...(f ? { freelancerId: f } : { personNewName: name }), role: "Berater", startDate: start, endDate: end, dailyRate: "900", orderNumber: `ST-${uniq()}`, ...extra });
    };
    const c1 = await order(s.accountId, "2026-07-01", "2026-12-31");
    const fl = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, c1.engagementId!) }))!.freelancerId!;
    const c2 = await order(s.otherAccountId, "2027-01-01", "2027-06-30", { parallelOk: "on" }, fl);
    const c3 = await order(s.accountId, "2026-07-01", "2026-12-31", { parallelOk: "on" }, fl);

    const plan = await planStrands(s.workspaceId);
    const mine = plan.strands.find((x) => x.freelancerId === fl)!;
    expect(mine.groupAccountId).toBe(s.accountId);
    expect(mine.lanes).toHaveLength(2);
    await applyStrands(s.workspaceId, gf);
    const eng = async (id: string) => (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, id) }))!;
    const [e1, e2, e3] = [await eng(c1.engagementId!), await eng(c2.engagementId!), await eng(c3.engagementId!)];
    expect(e1.strandId).toBeTruthy();
    expect(e2.strandId).toBe(e1.strandId);
    expect(e3.strandId).not.toBe(e1.strandId);
    expect((await db.query.orderCases.findFirst({ where: eq(schema.orderCases.id, c2.id) }))?.strandId).toBe(e1.strandId);
    // wiederholbar: nichts Neues
    const again = await applyStrands(s.workspaceId, gf);
    expect(again.neu + again.einsaetze + again.vorgaenge).toBe(0);
    // Konzern lösen → Tochter bekommt eigenen Strang
    await setAccountGroup(gf, s.otherAccountId, null);
    expect((await eng(c2.engagementId!)).strandId).not.toBe((await eng(c1.engagementId!)).strandId);
    expect((await eng(c2.engagementId!)).strandId).toBeTruthy();
  });

  it("Kreis im Konzern wird abgewiesen; nur GF, Sales Ops, Verwaltung, Principal", async () => {
    const s = await ensureSeed();
    const gf = await actorFor("clemens");
    await setAccountGroup(gf, s.otherAccountId, s.accountId);
    await expect(setAccountGroup(gf, s.accountId, s.otherAccountId)).rejects.toThrow(/Kreis/);
    await setAccountGroup(gf, s.otherAccountId, null);
    const [u] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `ohne-rolle-${uniq()}@verve.example`, displayName: "Otto Ohnerolle (fiktiv)" }).returning();
    await assignRole(await actorFor("admin"), { userId: u!.id, role: "ANKER" });
    await expect(setAccountGroup((await loadActor(u!.id))!, s.otherAccountId, s.accountId)).rejects.toThrow(/Konzernzugehörigkeit/);
  });
});

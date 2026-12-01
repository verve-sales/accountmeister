import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { loadActor, type Actor } from "@/modules/identity/actor";
import { assignRole } from "@/modules/governance/service";
import { confirmCase, uploadForCase } from "@/modules/o2o/service";
import { createFreelancer } from "@/modules/staffing/service";
import { findInternalTwins, fixInternalTwins } from "@/modules/cleanup/internal-person";
import { actorFor, ensureSeed } from "./helpers";

/** e116: Eine Person, ein Datensatz – interne Mitarbeitende nie zusätzlich als Freelancer. Nur fiktive Daten. */
const file = (name: string, text: string) => {
  const buf = Buffer.from(text, "utf8");
  return { name, type: "text/plain", size: buf.length, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
};
const uniq = () => Date.now().toString(36) + Math.floor(Math.random() * 1000);
const letters = () => uniq().replace(/\d/g, "x");

async function makeSalesOps(): Promise<Actor> {
  const s = await ensureSeed();
  const [u] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `ops-ep-${uniq()}@verve.example`, displayName: `Paula Person ${letters()} (Sales Operations, fiktiv)` }).returning();
  await assignRole(await actorFor("admin"), { userId: u!.id, role: "SALES_OPS" });
  return (await loadActor(u!.id))!;
}

describe("e116 Eine Person, ein Datensatz", () => {
  it("Neuanlage: Name einer internen Person wird nie ein Freelancer", async () => {
    const s = await ensureSeed();
    const ops = await makeSalesOps();
    const name = `Mara Intern ${letters()}`;
    const [u] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `mara-${uniq()}@verve.example`, displayName: name, mocoUserId: 600000 + Math.floor(Math.random() * 90000) }).returning();
    await expect(createFreelancer(ops, { displayName: name })).rejects.toThrow(/interne Person/);
    await expect(createFreelancer(ops, { displayName: `Jemand Anders ${letters()}`, email: u!.email })).rejects.toThrow(/interne Person/);
    // Auftragseingang: Name neu eingetippt → interne Person
    const d = await uploadForCase(ops, file(`po-${uniq()}.txt`, `Bestellung Nr. EP-${uniq()}\nZeitraum: 01.02.2027 bis 31.07.2027\nTagessatz: 900 €`));
    const c = await confirmCase(ops, d.id, { kind: "BESTELLUNG", channel: "DIREKT", partnerAccountId: s.accountId, personKind: "FREELANCER", personNewName: name, role: "Beraterin", startDate: "2027-02-01", endDate: "2027-07-31", dailyRate: "900", orderNumber: `EP-${uniq()}` });
    const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, c.engagementId!) }))!;
    expect(e.internalUserId).toBe(u!.id);
    expect(e.freelancerId).toBeNull();
  });

  it("Altbestand: Freelancer-Datensatz mit dem Namen eines Zugangs wird überführt; fremde Namen bleiben", async () => {
    const s = await ensureSeed();
    const ops = await makeSalesOps();
    const gf = await actorFor("clemens");
    const name = `Nora Doppelt ${letters()}`;
    // so entstand die Dublette früher: erst der Freelancer-Datensatz mit Einsatz, die Person ist aber intern
    const [f] = await db.insert(schema.freelancers).values({ workspaceId: s.workspaceId, createdBy: gf.userId, displayName: name }).returning();
    const [other] = await db.insert(schema.freelancers).values({ workspaceId: s.workspaceId, createdBy: gf.userId, displayName: `Otto Extern ${letters()}` }).returning();
    const d = await uploadForCase(ops, file(`po-${uniq()}.txt`, `Bestellung Nr. ND-${uniq()}\nZeitraum: 01.02.2027 bis 31.07.2027\nTagessatz: 900 €`));
    const c = await confirmCase(ops, d.id, { kind: "BESTELLUNG", channel: "DIREKT", partnerAccountId: s.accountId, personKind: "FREELANCER", freelancerId: f!.id, role: "Beraterin", startDate: "2027-02-01", endDate: "2027-07-31", dailyRate: "900", orderNumber: `ND-${uniq()}` });
    const [u] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `nora-${uniq()}@verve.example`, displayName: name }).returning();
    const twins = await findInternalTwins(s.workspaceId);
    expect(twins.find((t) => t.freelancerId === f!.id)).toMatchObject({ userId: u!.id, reason: "NAME", auto: true });
    expect(twins.some((t) => t.freelancerId === other!.id)).toBe(false);
    const r = await fixInternalTwins(s.workspaceId);
    expect(r.converted.find((x) => x.name === name)?.engagements).toBe(1);
    const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, c.engagementId!) }))!;
    expect([e.internalUserId, e.freelancerId]).toEqual([u!.id, null]);
    const oc = (await db.query.orderCases.findFirst({ where: eq(schema.orderCases.id, c.id) }))!;
    expect([oc.internalUserId, oc.freelancerId]).toEqual([u!.id, null]);
    expect((await db.query.freelancers.findFirst({ where: eq(schema.freelancers.id, f!.id) }))!.mergedIntoId).toBe(f!.id);
    expect((await findInternalTwins(s.workspaceId)).some((t) => t.freelancerId === f!.id)).toBe(false);
    // die Einsatz-Übersicht führt die Person jetzt in einer Zeile (intern)
    const { asgOverview } = await import("@/modules/assignments/service");
    const o = await asgOverview(gf);
    const rows = JSON.stringify(o).split(name).length - 1;
    expect(rows).toBeGreaterThan(0);
  });

  it("Datensatz mit eigener E-Mail und gleichem Namen wird nicht von selbst überführt (könnte eine andere Person sein)", async () => {
    const s = await ensureSeed();
    const gf = await actorFor("clemens");
    const name = `Kai Gleich ${letters()}`;
    const [f] = await db.insert(schema.freelancers).values({ workspaceId: s.workspaceId, createdBy: gf.userId, displayName: name, email: `kai-extern-${uniq()}@beispiel.example` }).returning();
    await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `kai-${uniq()}@verve.example`, displayName: name });
    expect((await findInternalTwins(s.workspaceId)).find((t) => t.freelancerId === f!.id)?.auto).toBe(false);
    await fixInternalTwins(s.workspaceId);
    expect((await db.query.freelancers.findFirst({ where: eq(schema.freelancers.id, f!.id) }))!.mergedIntoId).toBeNull();
  });
});

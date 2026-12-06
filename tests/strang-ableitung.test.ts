import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { loadActor, type Actor } from "@/modules/identity/actor";
import { assignRole } from "@/modules/governance/service";
import { confirmCase, uploadForCase } from "@/modules/o2o/service";
import { pointsForEngagement, strandStates } from "@/modules/strands/state";
import { actorFor, ensureSeed } from "./helpers";

/** e105 – Etappe B: eine Ableitung für Stand und offene Punkte (Prüfsteine). Nur fiktive Daten. */
const file = (name: string, text: string) => {
  const buf = Buffer.from(text, "utf8");
  return { name, type: "text/plain", size: buf.length, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
};
const uniq = () => Date.now().toString(36) + Math.floor(Math.random() * 1000);
const iso = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const dePt = (s: string) => s.split("-").reverse().join(".");

async function makeSalesOps(): Promise<Actor> {
  const s = await ensureSeed();
  const [u] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `ops-abl-${uniq()}@verve.example`, displayName: "Ada Ableitung (Sales Operations, fiktiv)" }).returning();
  await assignRole(await actorFor("admin"), { userId: u!.id, role: "SALES_OPS" });
  return (await loadActor(u!.id))!;
}

describe("e105 Ableitung offener Punkte", () => {
  it("Verlängerung klären nur ohne Folgeabschnitt; Angebot → nachhalten; Bestellung → nichts; Bestellnummer aus dem Vorgang zählt", async () => {
    const s = await ensureSeed();
    const ops = await makeSalesOps();
    const name = `Fiona Folge ${uniq().replace(/\d/g, "x")}`;
    const up = (text: string) => uploadForCase(ops, file(`d-${uniq()}.txt`, text));
    // laufender Einsatz, endet in 30 Tagen, ohne Bestellnummer
    const a = await up(`Bestellung\nBeraterin: ${name}\nZeitraum: 01.07.2026 bis ${dePt(iso(30))}\nTagessatz: 900 €`);
    const r = await confirmCase(ops, a.id, { kind: "BESTELLUNG", channel: "DIREKT", partnerAccountId: s.accountId, personKind: "FREELANCER", ...(a.freelancerId ? { freelancerId: a.freelancerId } : { personNewName: name }), role: "Beraterin", startDate: "2026-07-01", endDate: iso(30), dailyRate: "900" });
    const id = r.engagementId!;
    const fl = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, id) }))!.freelancerId!;
    let p = await pointsForEngagement(s.workspaceId, id);
    expect(p.points.map((x) => x.kind).sort()).toEqual(["BESTELLNUMMER", "FOLGE"]);
    expect(p.points.find((x) => x.kind === "FOLGE")!.actions).toEqual(["FOLGT", "MOEGLICH", "ENDET"]);

    // Bestellnummer direkt am Einsatz → Punkt weg
    await db.update(schema.engagements).set({ orderReference: `PO-${uniq()}` }).where(eq(schema.engagements.id, id));
    p = await pointsForEngagement(s.workspaceId, id);
    expect(p.points.map((x) => x.kind)).toEqual(["FOLGE"]);

    // Folgeangebot verschickt → nachhalten statt klären
    const o = await up(`Angebot Nr. AN-${uniq()}\nBeraterin: ${name}\nZeitraum: ${dePt(iso(31))} bis ${dePt(iso(200))}\nTagessatz: 950 €`);
    await confirmCase(ops, o.id, { kind: "ANGEBOT", channel: "DIREKT", partnerAccountId: s.accountId, personKind: "FREELANCER", freelancerId: fl, role: "Beraterin", startDate: iso(31), endDate: iso(200), dailyRate: "950", offerNumber: `AN-${uniq()}`, matchCaseId: "" });
    p = await pointsForEngagement(s.workspaceId, id);
    expect(p.successor?.kind).toBe("ANGEBOT");
    expect(p.points.map((x) => x.kind)).toEqual(["NACHHALTEN"]);

    // Folgeeinsatz aus einer Bestellung (bewusst eigener Einsatz) → nichts mehr offen am Vorgänger
    const b = await up(`Bestellung Nr. FB-${uniq()}\nBeraterin: ${name}\nZeitraum: ${dePt(iso(31))} bis ${dePt(iso(200))}\nTagessatz: 950 €`);
    await confirmCase(ops, b.id, { kind: "BESTELLUNG", channel: "DIREKT", partnerAccountId: s.accountId, personKind: "FREELANCER", freelancerId: fl, role: "Beraterin", startDate: iso(31), endDate: iso(200), dailyRate: "950", orderNumber: `FB-${uniq()}`, parallelOk: "on" });
    p = await pointsForEngagement(s.workspaceId, id);
    expect(p.successor?.kind).toBe("EINSATZ");
    expect(p.points).toEqual([]);

    // die Aufgabenliste der Einsätze liest dieselbe Ableitung
    const { asgOverview } = await import("@/modules/assignments/service");
    const tasks = (await asgOverview(ops)).tasks.filter((t) => t.engagementId === id);
    expect(tasks).toEqual([]);
  });

  it("„wird nicht verlängert“ und Ende überschritten", async () => {
    const s = await ensureSeed();
    const ops = await makeSalesOps();
    const name = `Gero Gehtnicht ${uniq().replace(/\d/g, "x")}`;
    const a = await uploadForCase(ops, file(`d-${uniq()}.txt`, `Bestellung Nr. GG-${uniq()}\nBerater: ${name}\nZeitraum: 01.07.2026 bis ${dePt(iso(20))}\nTagessatz: 900 €`));
    const r = await confirmCase(ops, a.id, { kind: "BESTELLUNG", channel: "DIREKT", partnerAccountId: s.accountId, personKind: "FREELANCER", ...(a.freelancerId ? { freelancerId: a.freelancerId } : { personNewName: name }), role: "Berater", startDate: "2026-07-01", endDate: iso(20), dailyRate: "900", orderNumber: `GG-${uniq()}` });
    const { signalRenewal } = await import("@/modules/engagements/care");
    await signalRenewal(await actorFor("clemens"), r.engagementId!, { signal: "ENDET" });
    expect((await pointsForEngagement(s.workspaceId, r.engagementId!)).points).toEqual([]);
    // Ende in der Vergangenheit, Status noch aktiv → abschließen
    await db.update(schema.engagements).set({ status: "AKTIV", plannedEnd: iso(-5) }).where(eq(schema.engagements.id, r.engagementId!));
    const p = await pointsForEngagement(s.workspaceId, r.engagementId!);
    expect(p.points.map((x) => [x.kind, x.actions])).toEqual([["ENDE", ["ABSCHLIESSEN"]]]);
    const all = await strandStates(s.workspaceId);
    expect(all.byEngagement.get(r.engagementId!)?.currentId).toBe(r.engagementId);
  });
});

describe("e107 Akte zeigt den Strang", () => {
  it("Abschnitte in zeitlicher Folge, aktueller markiert; Zeitleiste kennt den Strang", async () => {
    const s = await ensureSeed();
    const ops = await makeSalesOps();
    const name = `Hanna Akte ${uniq().replace(/\d/g, "x")}`;
    const a = await uploadForCase(ops, file(`d-${uniq()}.txt`, `Bestellung Nr. HA-${uniq()}\nBeraterin: ${name}\nZeitraum: 01.07.2026 bis ${dePt(iso(40))}\nTagessatz: 900 €`));
    const r1 = await confirmCase(ops, a.id, { kind: "BESTELLUNG", channel: "DIREKT", partnerAccountId: s.accountId, personKind: "FREELANCER", ...(a.freelancerId ? { freelancerId: a.freelancerId } : { personNewName: name }), role: "Beraterin", startDate: "2026-07-01", endDate: iso(40), dailyRate: "900", orderNumber: `HA-${uniq()}` });
    const fl = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, r1.engagementId!) }))!.freelancerId!;
    const o = await uploadForCase(ops, file(`d-${uniq()}.txt`, `Angebot Nr. HB-${uniq()}\nBeraterin: ${name}\nZeitraum: ${dePt(iso(41))} bis ${dePt(iso(220))}\nTagessatz: 950 €`));
    await confirmCase(ops, o.id, { kind: "ANGEBOT", channel: "DIREKT", partnerAccountId: s.accountId, personKind: "FREELANCER", freelancerId: fl, role: "Beraterin", startDate: iso(41), endDate: iso(220), dailyRate: "950", offerNumber: `HB-${uniq()}`, matchCaseId: "" });
    const { strandSections, strandKeysFor } = await import("@/modules/strands/state");
    const v = await strandSections(s.workspaceId, r1.engagementId!);
    expect(v?.sections.map((x) => x.kind)).toEqual(["EINSATZ", "ANGEBOT"]);
    expect(v?.sections[0]!.current).toBe(true);
    expect(v?.sections[1]!.href).toMatch(/^\/angebot-bestellung\//);
    expect((await strandKeysFor(s.workspaceId)).get(r1.engagementId!)).toBeTruthy();
  });
});

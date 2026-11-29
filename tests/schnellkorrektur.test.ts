import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { correctEngagement, currentPeriod } from "@/modules/engagements/service";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { createOpportunity } from "@/modules/opportunities/service";
import { addCandidacy, changeCandidacyStatus, changePositionStatus, createPosition, selectCandidacy } from "@/modules/staffing/service";
import { actorFor, ensureSeed } from "./helpers";

const base = { mustHave: "Mindestens fünf Jahre Erfahrung in Java und Spring; Deutsch verhandlungssicher.", desiredStart: "2026-10-01", plannedEnd: "2027-03-31", scopeAmount: 4, scopeUnit: "TAGE_PRO_WOCHE", proposalDue: "2026-10-20", ekMax: "850", vkMin: "1050", rateUnit: "TAG" } as const;

/** e85: falsch angelegte Einsätze in einem Schritt richtigstellen – Status, Laufzeit, Satz. */
describe("e85 Schnellkorrektur am Einsatz", () => {
  let made: Awaited<ReturnType<typeof make>> | null = null;
  const make = async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const opp = await createOpportunity(david, { setupId: s.setupId, title: `Korrektur ${Date.now().toString(36)}`, needDescription: "Bedarf für die Schnellkorrektur, fiktiv.", kind: "FREELANCER_EXPERTE", ownerUserId: david.userId });
    const pos = await createPosition(david, opp.id, { title: "Java-Entwickler:in", ...base });
    await changePositionStatus(david, pos.id, { version: pos.version, status: "OFFEN" });
    const c0 = await addCandidacy(david, pos.id, { newName: `Kora Korrektur ${Date.now().toString(36)} (fiktiv)`, ekRate: "820", availableFrom: "2026-10-01" });
    const c1 = await changeCandidacyStatus(david, c0.id, { version: c0.version, status: "VORGESCHLAGEN", reason: "direkt qualifiziert" });
    const c2 = await changeCandidacyStatus(david, c1.id, { version: c1.version, status: "FREIGEGEBEN" });
    const sel = await selectCandidacy(david, c2.id, { version: c2.version, confirm: "on", reason: "Kunde kennt die Person" });
    return (await db.query.engagements.findFirst({ where: eq(schema.engagements.candidacyId, sel.candidacy.id) }))!;
  };
  const pick = async () => { made ??= await make(); return (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, made.id) }))!; };
  const cur = async (id: string) => currentPeriod(await db.query.engagementPeriods.findMany({ where: eq(schema.engagementPeriods.engagementId, id) }));

  it("Geschäftsführung stellt Satz und Status direkt richtig, ohne neue Periode", async () => {
    const e = await pick();
    expect(e).toBeTruthy();
    const gf = await actorFor("clemens");
    const before = await db.query.engagementPeriods.findMany({ where: eq(schema.engagementPeriods.engagementId, e.id) });
    const r = await correctEngagement(gf, e.id, { version: e.version, status: "AKTIV", vk: "123,45", rateUnit: "STUNDE", note: "Stunden- statt Tagessatz" });
    expect(r.engagement.status).toBe("AKTIV");
    expect(r.engagement.actualStart).toBeTruthy();
    const after = await db.query.engagementPeriods.findMany({ where: eq(schema.engagementPeriods.engagementId, e.id) });
    expect(after.length).toBe(Math.max(before.length, 1));
    const p = await cur(e.id);
    expect([Number(p!.vk), p!.rateUnit]).toEqual([123.45, "STUNDE"]);
    const audit = await db.query.auditEvents.findFirst({ where: and(eq(schema.auditEvents.objectId, e.id), eq(schema.auditEvents.action, "engagement.corrected")) });
    expect((audit!.changes as { status: { nachher: string } }).status.nachher).toBe("AKTIV");
  });

  it("der Einkaufssatz steht nicht im Verlauf", async () => {
    const e = await pick();
    const gf = await actorFor("clemens");
    await correctEngagement(gf, e.id, { version: e.version, ek: "611" });
    const audits = await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, e.id), eq(schema.auditEvents.action, "engagement.corrected")) });
    expect(JSON.stringify(audits.map((a) => a.changes))).not.toContain("611");
    expect(Number((await cur(e.id))!.ek)).toBe(611);
  });

  it("der BD nutzt die Schnellkorrektur nicht; ohne Änderung gibt es einen Hinweis", async () => {
    const e = await pick();
    await expect(correctEngagement(await actorFor("david"), e.id, { version: e.version, status: "ENDET" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(correctEngagement(await actorFor("clemens"), e.id, { version: e.version, status: e.status })).rejects.toBeInstanceOf(ValidationError);
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { loadActor, type Actor } from "@/modules/identity/actor";
import { ledLineTeamIds, lineLeadsOf, lineLeadUserIds, lineMemberIds } from "@/modules/identity/line";
import { acceptAndLock, createInMoco, creditProjectName, lockPitch, runCreditGuard } from "@/modules/credits/moco";
import { acceptDeadline, acceptPitch, canReview, checkinDay, decidePitch, deciderIds, isSponsor, mayDecide, membersOf, myPitchMembers, myPitches, pitchCandidates, PITCH_REQUIRED_FROM, relationTo, reportDone, reviewList, savePitch, sharedPitches, sharesOf, sponsorIds, sponsorNames, SPONSOR_MAX_CREDITS, submitPitch, withdrawPitch, type PitchInput } from "@/modules/credits/pitches";
import { assignRole, revokeRole } from "@/modules/governance/service";
import { canSeeRateCardDetails, isTeamLead as rateCardTeamLead, manageableUserIds } from "@/modules/ratecard/service";
import { creditsFor, creditYears, myCredits, myPreviousCredits } from "@/modules/teamlead/revenue";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten.
const root = path.resolve(__dirname, "..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const u = () => Math.random().toString(36).slice(2, 8);
let mocoSeq = 5_000_000 + Math.floor(Math.random() * 1_000_000);
const TODAY = "2027-03-01";
const input = (over: Partial<PitchInput> = {}): PitchInput => ({ title: `Wissensbasis ${u()} (fiktiv)`, description: "Wir bauen eine interne Wissensbasis auf (fiktiv).", benefit: "Angebote entstehen schneller (fiktiv).", effortDays: 4, doneCriteria: "Zehn Vorlagen sind abgelegt und im Team vorgestellt (fiktiv).", plannedDone: "2027-06-30", ...over });

type World = Awaited<ReturnType<typeof world>>;
async function world() {
  const s = await ensureSeed();
  const ws = s.workspaceId;
  const mkUser = async (name: string, moco = true) => (await db.insert(schema.users).values({ workspaceId: ws, email: `${u()}@verve.example`, displayName: `${name} ${u()} (fiktiv)`, mocoUserId: moco ? ++mocoSeq : null }).returning())[0]!;
  const mkTeam = async (name: string, isLine: boolean) => (await db.insert(schema.teams).values({ workspaceId: ws, key: `test:${u()}`, name: `Team ${name} ${u()} (fiktiv)`, isLine }).returning())[0]!;
  const join = (teamId: string, userId: string, role: "LEITUNG" | "MITGLIED") => db.insert(schema.teamMembers).values({ teamId, userId, role });
  const A = async (id: string) => (await loadActor(id))!;
  const [tA, tB, tWork] = [await mkTeam("A", true), await mkTeam("B", true), await mkTeam("Management", false)];
  const [la, lb, m1, m2, mb, wl] = [await mkUser("Lea Leitung"), await mkUser("Ben Pate"), await mkUser("Mia Mitglied"), await mkUser("Max Mitglied"), await mkUser("Bea Mitglied"), await mkUser("Wim Arbeitsleitung")];
  await join(tA.id, la.id, "LEITUNG"); await join(tA.id, m1.id, "MITGLIED"); await join(tA.id, m2.id, "MITGLIED");
  await join(tB.id, lb.id, "LEITUNG"); await join(tB.id, mb.id, "MITGLIED");
  // Arbeitsteam „Management“: die Leitungen sind dort Mitglieder, geleitet von jemandem ohne Linienteam
  await join(tWork.id, wl.id, "LEITUNG"); await join(tWork.id, la.id, "MITGLIED"); await join(tWork.id, lb.id, "MITGLIED"); await join(tWork.id, m1.id, "MITGLIED");
  const ceo = await actorFor("clemens");
  await db.delete(schema.roleAssignments).where(and(eq(schema.roleAssignments.workspaceId, ws), eq(schema.roleAssignments.role, "CREDIT_PATE")));
  await db.insert(schema.roleAssignments).values({ workspaceId: ws, userId: lb.id, role: "CREDIT_PATE", scope: "WORKSPACE" });
  await db.update(schema.users).set({ mocoUserId: ++mocoSeq }).where(and(eq(schema.users.id, ceo.userId)));
  return { ws, mkUser, mkTeam, join, A, ceo, la: await A(la.id), sponsor: await A(lb.id), m1: await A(m1.id), m2: await A(m2.id), mb: await A(mb.id), wl: await A(wl.id), rows: { la, lb, m1, m2, mb, wl }, teams: { tA, tB, tWork } };
}

// Moco-Nummern über alle Test-Clients hinweg eindeutig (die Projektnummer ist je Arbeitsraum eindeutig)
let fakeSeq = 100_000_000 + Math.floor(Math.random() * 1_000_000_000);
type Call = { what: string; payload: Record<string, unknown> };
function fakeMoco(over: { noCompany?: boolean; failContract?: boolean; failUpdate?: boolean; leaderInTeam?: number } = {}) {
  const calls: Call[] = [];
  const client = {
    companies: async () => (over.noCompany ? [{ id: 1, name: "Kunde AG (fiktiv)" }] : [{ id: 1, name: "Kunde AG (fiktiv)" }, { id: 77, name: "Verve Consulting GmbH" }]),
    createProject: async (p: Record<string, unknown>) => { calls.push({ what: "project", payload: p }); const id = ++fakeSeq; return { id, identifier: `P${id}`, name: String(p.name), contracts: over.leaderInTeam ? [{ id: 4711, user_id: over.leaderInTeam }] : [] }; },
    createProjectTask: async (projectId: number, p: Record<string, unknown>) => { calls.push({ what: "task", payload: { projectId, ...p } }); return { id: ++fakeSeq, name: String(p.name) }; },
    createProjectContract: async (projectId: number, p: Record<string, unknown>) => { if (over.failContract) throw new Error("Moco Person eintragen: HTTP 503"); calls.push({ what: "contract", payload: { projectId, ...p } }); return { id: ++fakeSeq }; },
    removeProjectContract: async (projectId: number, contractId: number) => { calls.push({ what: "contract.remove", payload: { projectId, contractId } }); },
    updateProjectContract: async (projectId: number, contractId: number, p: Record<string, unknown>) => { if (over.failUpdate) throw new Error("Moco: HTTP 503"); calls.push({ what: "contract.update", payload: { projectId, contractId, ...p } }); },
    project: async () => null,
  };
  return { client: client as unknown as NonNullable<Parameters<typeof createInMoco>[2]>["client"], calls, of: (what: string) => calls.filter((c) => c.what === what) };
}
const pitchOf = async (id: string) => (await db.query.creditPitches.findFirst({ where: eq(schema.creditPitches.id, id) }))!;
const submitted = async (owner: Actor, over: Partial<PitchInput> = {}) => submitPitch(owner, (await savePitch(owner, null, input(over), TODAY)).id, TODAY);
const approved = async (w: World, owner: Actor, credits = 4, over: Partial<PitchInput> = {}) => decidePitch(credits > SPONSOR_MAX_CREDITS ? w.ceo : w.sponsor, (await submitted(owner, over)).id, { decision: "APPROVE", credits });
const running = async (w: World, owner: Actor, credits = 4, over: Partial<PitchInput> = {}) => { const p = await approved(w, owner, credits, over); const m = fakeMoco(); return { pitch: await createInMoco(credits > SPONSOR_MAX_CREDITS ? w.ceo : w.sponsor, p.id, { client: m.client, today: TODAY }), moco: m }; };
const book = (w: World, p: { userId: string; mocoProjectId: number | null; title: string }, month: string, hours: number) => db.insert(schema.userCreditHours).values({ workspaceId: w.ws, userId: p.userId, month, mocoProjectId: p.mocoProjectId!, projectName: creditProjectName(p.title), hours });
const notes = (userId: string, part: string) => db.query.notifications.findMany({ where: eq(schema.notifications.userId, userId) }).then((r) => r.filter((n) => n.title.includes(part)));

describe("e184 Eine Regel für Teamleitung (Linie)", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });

  it("Leitung eines Linienteams: leitet, sieht ihre Mitglieder – nicht sich selbst", async () => {
    expect(await ledLineTeamIds(w.la)).toEqual([w.teams.tA.id]);
    expect([...(await lineMemberIds(w.la))].sort()).toEqual([w.m1.userId, w.m2.userId].sort());
  });

  it("Leitung eines Arbeitsteams („Management“) ist keine Teamleitung und sieht niemanden", async () => {
    expect(await ledLineTeamIds(w.wl)).toEqual([]);
    expect((await lineMemberIds(w.wl)).size).toBe(0);
    expect((await lineLeadUserIds(w.ws, [w.wl.userId, w.la.userId])).has(w.wl.userId)).toBe(false);
  });

  it("Teamleitungen sehen einander nie – auch nicht als Mitglied im Team der anderen", async () => {
    await w.join(w.teams.tA.id, w.sponsor.userId, "MITGLIED");
    expect((await lineMemberIds(w.la)).has(w.sponsor.userId)).toBe(false);
    await db.delete(schema.teamMembers).where(and(eq(schema.teamMembers.teamId, w.teams.tA.id), eq(schema.teamMembers.userId, w.sponsor.userId)));
  });

  it("die Teamleitungen einer Person: nur aus Linienteams; eine Teamleitung selbst hat keine", async () => {
    expect(await lineLeadsOf(w.ws, w.m1.userId)).toEqual([w.la.userId]);
    expect(await lineLeadsOf(w.ws, w.la.userId)).toEqual([]);
  });

  it("ein inaktives Linienteam zählt nicht", async () => {
    const t = await w.mkTeam("Alt", true);
    const lead = await w.mkUser("Ina Inaktiv");
    await w.join(t.id, lead.id, "LEITUNG");
    await db.update(schema.teams).set({ isActive: false }).where(eq(schema.teams.id, t.id));
    expect(await ledLineTeamIds(await w.A(lead.id))).toEqual([]);
  });

  it("Ratecard: „Satz/h“ und Zielgehalt sieht die Leitung eines Linienteams – die eines Arbeitsteams nicht", async () => {
    expect(await rateCardTeamLead(w.la)).toBe(true);
    expect(await canSeeRateCardDetails(w.la)).toBe(true);
    expect(await rateCardTeamLead(w.wl)).toBe(false);
    expect(await canSeeRateCardDetails(w.wl)).toBe(false);
  });

  it("Ratecard: Level, Umsatz und Credits nur für Mitglieder des eigenen Linienteams", async () => {
    expect([...(await manageableUserIds(w.la))].sort()).toEqual([w.m1.userId, w.m2.userId].sort());
    expect((await manageableUserIds(w.wl)).size).toBe(0);
    expect((await creditsFor(w.wl, [w.m1.userId], "2026-06-01")).size).toBe(0);
  });

  it("die Geschäftsführung sieht weiter alle – unabhängig davon, welches Team sie leitet", async () => {
    const all = await manageableUserIds(w.ceo);
    for (const id of [w.la.userId, w.sponsor.userId, w.m1.userId, w.wl.userId]) expect(all.has(id)).toBe(true);
  });

  it("die Ratecard hat keine eigene Teamleitungs-Regel mehr", () => {
    const src = read("src/modules/ratecard/service.ts");
    expect(src).not.toMatch(/teamMembers\.role, "LEITUNG"/);
    expect(src).toMatch(/from "@\/modules\/identity\/line"/);
  });
});

describe("e184 Credit-Pate und Rechte an Pitches", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });

  const pate = (userId: string) => db.insert(schema.roleAssignments).values({ workspaceId: w.ws, userId, role: "CREDIT_PATE", scope: "WORKSPACE" }).returning();
  const unpate = (userId: string) => db.delete(schema.roleAssignments).where(and(eq(schema.roleAssignments.userId, userId), eq(schema.roleAssignments.role, "CREDIT_PATE")));

  it("Pate ist, wer die Rolle hat UND ein Linienteam leitet", async () => {
    expect(await isSponsor(w.sponsor)).toBe(true);
    expect(await isSponsor(w.la)).toBe(false);
    await pate(w.m2.userId);
    expect(await isSponsor(await w.A(w.m2.userId))).toBe(false);
    expect(await sponsorIds(w.ws)).toEqual([w.sponsor.userId]);
    await unpate(w.m2.userId);
  });

  it("die Rolle steht in der Rechtevergabe zur Auswahl – als „Credit-Pate“", async () => {
    const { roleLabel } = await import("@/lib/labels");
    expect(roleLabel.CREDIT_PATE).toMatch(/^Credit-Pate/);
    expect(schema.roleEnum.enumValues).toContain("CREDIT_PATE");
    expect(read("src/db/migrations/0086_credit_pate_rolle.sql")).toMatch(/ALTER TYPE "public"\."role" ADD VALUE 'CREDIT_PATE'/);
  });

  // Geschäftsführung mit Verwaltungsrolle – so ist es in der Praxis; die Rechtevergabe selbst verlangt die Verwaltungsrolle
  const gf = async () => {
    const row = await w.mkUser("Gesa Geschäftsführung");
    await db.insert(schema.roleAssignments).values([{ workspaceId: w.ws, userId: row.id, role: "CEO", scope: "WORKSPACE" }, { workspaceId: w.ws, userId: row.id, role: "ADMIN", scope: "WORKSPACE" }]);
    return w.A(row.id);
  };

  it("die Rolle vergibt nur die Geschäftsführung – und nur an eine Teamleitung, nie kundenbezogen", async () => {
    const admin = await actorFor("admin");
    const ceo = await gf();
    await expect(assignRole(admin, { userId: w.la.userId, role: "CREDIT_PATE" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(assignRole(w.la, { userId: w.la.userId, role: "CREDIT_PATE" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(assignRole(ceo, { userId: w.m1.userId, role: "CREDIT_PATE" })).rejects.toThrow(/leitet kein Linienteam/);
    await expect(assignRole(ceo, { userId: w.wl.userId, role: "CREDIT_PATE" })).rejects.toThrow(/leitet kein Linienteam/);
    const acc = (await db.query.accounts.findFirst({ where: eq(schema.accounts.workspaceId, w.ws) }))!;
    await expect(assignRole(ceo, { userId: w.la.userId, role: "CREDIT_PATE", accountId: acc.id })).rejects.toBeInstanceOf(ValidationError);
  });

  it("vergeben und entziehen wirkt sofort und steht im Protokoll; entziehen darf nur die Geschäftsführung", async () => {
    const ceo = await gf();
    await assignRole(ceo, { userId: w.la.userId, role: "CREDIT_PATE" });
    expect(await isSponsor(await w.A(w.la.userId))).toBe(true);
    expect((await sponsorNames(w.ceo)).sort()).toEqual([w.la.displayName, w.sponsor.displayName].sort());
    const row = (await db.query.roleAssignments.findFirst({ where: and(eq(schema.roleAssignments.userId, w.la.userId), eq(schema.roleAssignments.role, "CREDIT_PATE")) }))!;
    await expect(revokeRole(await actorFor("admin"), row.id)).rejects.toBeInstanceOf(ForbiddenError);
    await revokeRole(ceo, row.id);
    expect(await isSponsor(await w.A(w.la.userId))).toBe(false);
    const audits = await db.query.auditEvents.findMany({ where: eq(schema.auditEvents.objectId, w.la.userId) });
    expect(audits.filter((a) => a.action === "role.assigned" || a.action === "role.revoked").length).toBeGreaterThanOrEqual(2);
    await expect(sponsorNames(w.la)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("eine abgelaufene Rolle zählt nicht", async () => {
    const [r] = await pate(w.la.userId);
    await db.update(schema.roleAssignments).set({ validTo: "2020-01-01" }).where(eq(schema.roleAssignments.id, r!.id));
    expect(await sponsorIds(w.ws)).not.toContain(w.la.userId);
    await unpate(w.la.userId);
  });

  it("Grenze: der Pate entscheidet bis 5 Credits, die Geschäftsführung unbegrenzt, sonst niemand", () => {
    expect(SPONSOR_MAX_CREDITS).toBe(5);
    expect([mayDecide("SPONSOR", 5), mayDecide("SPONSOR", 5.5), mayDecide("CEO", 80), mayDecide("LEAD", 1), mayDecide("OWN", 1), mayDecide("NONE", 1)]).toEqual([true, false, true, false, false, false]);
  });

  it("„Pitches prüfen“ sehen Teamleitungen, Pate und Geschäftsführung – Mitglieder und Arbeitsteam-Leitungen nicht", async () => {
    expect([await canReview(w.la), await canReview(w.sponsor), await canReview(w.ceo), await canReview(w.m1), await canReview(w.wl)]).toEqual([true, true, true, false, false]);
    await expect(reviewList(w.m1)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(reviewList(w.wl)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("Entwürfe sieht nur die Person selbst", async () => {
    const d = await savePitch(w.m1, null, input(), TODAY);
    for (const a of [w.la, w.sponsor, w.ceo]) expect((await reviewList(a)).rows.some((r) => r.pitch.id === d.id)).toBe(false);
    expect((await myPitches(w.m1)).some((p) => p.id === d.id)).toBe(true);
    expect((await myPitches(w.m2)).some((p) => p.id === d.id)).toBe(false);
  });

  it("eingereicht: die eigene Teamleitung sieht ihn (lesend), die fremde nicht; Pate und Geschäftsführung sehen alle", async () => {
    const a = await submitted(w.m1);
    const b = await submitted(w.mb);
    const lead = await reviewList(w.la);
    expect(lead.role).toBe("LEAD");
    expect(lead.rows.some((r) => r.pitch.id === a.id)).toBe(true);
    expect(lead.rows.some((r) => r.pitch.id === b.id)).toBe(false);
    expect(lead.rows.every((r) => !r.mayDecide)).toBe(true);
    for (const x of [w.sponsor, w.ceo]) {
      const l = await reviewList(x);
      expect(l.rows.some((r) => r.pitch.id === a.id) && l.rows.some((r) => r.pitch.id === b.id)).toBe(true);
    }
  });

  it("die Teamleitung darf nicht freigeben, zurückgeben, Termine setzen, anlegen oder abnehmen", async () => {
    const p = await submitted(w.m1);
    await expect(decidePitch(w.la, p.id, { decision: "APPROVE", credits: 2 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(decidePitch(w.la, p.id, { decision: "REJECT", note: "Passt nicht (fiktiv)." })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createInMoco(w.la, p.id, { client: fakeMoco().client })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(acceptPitch(w.la, p.id, { credits: 1 }, TODAY)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await pitchOf(p.id)).status).toBe("EINGEREICHT");
  });

  it("eine fremde Teamleitung und Mitglieder: den Pitch gibt es für sie nicht", async () => {
    const p = await submitted(w.mb);
    for (const a of [w.la, w.m1, w.wl]) await expect(decidePitch(a, p.id, { decision: "APPROVE", credits: 1 })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("niemand entscheidet über den eigenen Pitch – der Pitch des Paten geht an die Geschäftsführung", async () => {
    const p = await submitted(w.sponsor);
    await expect(decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 2 })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await reviewList(w.sponsor)).rows.some((r) => r.pitch.id === p.id)).toBe(false);
    expect(await deciderIds(w.ws, 2, w.sponsor.userId)).not.toContain(w.sponsor.userId);
    expect((await decidePitch(w.ceo, p.id, { decision: "APPROVE", credits: 2 })).status).toBe("FREIGEGEBEN");
  });

  it("ein Pitch aus einem anderen Arbeitsraum ist für niemanden da", async () => {
    const [ws2] = await db.insert(schema.workspaces).values({ name: `Fremdraum ${u()} (fiktiv)` }).returning();
    const [fu] = await db.insert(schema.users).values({ workspaceId: ws2!.id, email: `${u()}@fremd.example`, displayName: `Fremde Person ${u()} (fiktiv)` }).returning();
    const [fp] = await db.insert(schema.creditPitches).values({ workspaceId: ws2!.id, userId: fu!.id, year: 2027, title: "Fremd (fiktiv)", description: "x", benefit: "x", effortDays: 1, doneCriteria: "x", plannedDone: "2027-05-01", status: "EINGEREICHT" }).returning();
    await expect(decidePitch(w.ceo, fp!.id, { decision: "APPROVE", credits: 1 })).rejects.toBeInstanceOf(NotFoundError);
    expect((await reviewList(w.ceo)).rows.some((r) => r.pitch.id === fp!.id)).toBe(false);
  });
});

describe("e184 Pitch: einreichen und entscheiden", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });

  it("Pflichtfelder: jedes fehlende Feld wird benannt", async () => {
    await expect(savePitch(w.m1, null, input({ title: " " }), TODAY)).rejects.toThrow(/Name des Projekts/);
    await expect(savePitch(w.m1, null, input({ description: "" }), TODAY)).rejects.toThrow(/Beschreibung/);
    await expect(savePitch(w.m1, null, input({ benefit: "" }), TODAY)).rejects.toThrow(/Mehrwert/);
    await expect(savePitch(w.m1, null, input({ doneCriteria: "" }), TODAY)).rejects.toThrow(/fertig/);
    await expect(savePitch(w.m1, null, input({ effortDays: NaN }), TODAY)).rejects.toBeInstanceOf(ValidationError);
    await expect(savePitch(w.m1, null, input({ plannedDone: "" }), TODAY)).rejects.toThrow(/Geplant fertig bis/);
  });

  it("Aufwand: halbe Tage, mindestens ein halber", async () => {
    await expect(savePitch(w.m1, null, input({ effortDays: 0 }), TODAY)).rejects.toBeInstanceOf(ValidationError);
    await expect(savePitch(w.m1, null, input({ effortDays: 2.3 }), TODAY)).rejects.toThrow(/halben Tagen/);
    expect((await savePitch(w.m1, null, input({ effortDays: 2.5 }), TODAY)).effortDays).toBe(2.5);
  });

  it("das Jahr kommt aus „geplant fertig bis“: laufendes oder nächstes Jahr, nie Vergangenheit oder später", async () => {
    expect((await savePitch(w.m1, null, input({ plannedDone: "2027-12-31" }), TODAY)).year).toBe(2027);
    expect((await savePitch(w.m1, null, input({ plannedDone: "2027-06-30" }), "2026-12-16")).year).toBe(2027);
    await expect(savePitch(w.m1, null, input({ plannedDone: "2027-02-28" }), TODAY)).rejects.toThrow(/Vergangenheit/);
    await expect(savePitch(w.m1, null, input({ plannedDone: "2029-01-15" }), TODAY)).rejects.toThrow(/31\.12\./);
    await expect(savePitch(w.m1, null, input({ plannedDone: "2027-02-31" }), "2027-01-01")).rejects.toBeInstanceOf(ValidationError);
  });

  it("ändern geht bis zur Entscheidung – danach nicht mehr; nie am Pitch einer anderen Person", async () => {
    const p = await submitted(w.m1);
    expect((await savePitch(w.m1, p.id, input({ title: "Neuer Name (fiktiv)" }), TODAY)).title).toBe("Neuer Name (fiktiv)");
    await expect(savePitch(w.m2, p.id, input(), TODAY)).rejects.toBeInstanceOf(NotFoundError);
    await decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 3 });
    await expect(savePitch(w.m1, p.id, input(), TODAY)).rejects.toBeInstanceOf(ConflictError);
  });

  it("einreichen benachrichtigt Pate und Teamleitung – nicht die Person selbst", async () => {
    const p = await submitted(w.m1);
    expect(await notes(w.sponsor.userId, p.title)).toHaveLength(1);
    expect(await notes(w.la.userId, p.title)).toHaveLength(1);
    expect(await notes(w.m1.userId, p.title)).toHaveLength(0);
  });

  it("mehr als 5 Credits beantragt: die Nachricht geht an die Geschäftsführung statt an den Paten", async () => {
    expect(await deciderIds(w.ws, 8, w.m1.userId)).toContain(w.ceo.userId);
    expect(await deciderIds(w.ws, 8, w.m1.userId)).not.toContain(w.sponsor.userId);
    expect(await deciderIds(w.ws, 5, w.m1.userId)).toEqual([w.sponsor.userId]);
  });

  it("gibt es keinen Paten, entscheidet die Geschäftsführung", async () => {
    await db.delete(schema.roleAssignments).where(and(eq(schema.roleAssignments.userId, w.sponsor.userId), eq(schema.roleAssignments.role, "CREDIT_PATE")));
    expect(await deciderIds(w.ws, 2, w.m1.userId)).toContain(w.ceo.userId);
    await db.insert(schema.roleAssignments).values({ workspaceId: w.ws, userId: w.sponsor.userId, role: "CREDIT_PATE", scope: "WORKSPACE" });
  });

  it("der Pate gibt bis 5 Credits frei – 5,5 nicht; die Geschäftsführung auch 40", async () => {
    const a = await submitted(w.m1, { effortDays: 5 });
    await expect(decidePitch(w.sponsor, a.id, { decision: "APPROVE", credits: 5.5 })).rejects.toBeInstanceOf(ForbiddenError);
    const ok = await decidePitch(w.sponsor, a.id, { decision: "APPROVE", credits: 5 });
    expect([ok.status, ok.approvedCredits, ok.decidedBy]).toEqual(["FREIGEGEBEN", 5, w.sponsor.userId]);
    const b = await submitted(w.m2, { effortDays: 40 });
    expect((await decidePitch(w.ceo, b.id, { decision: "APPROVE", credits: 40 })).approvedCredits).toBe(40);
  });

  it("über einen Pitch mit mehr als 5 beantragten Credits entscheidet nur die Geschäftsführung – auch nicht „mit 5 freigeben“, zurückgeben oder ablehnen", async () => {
    const p = await submitted(w.m1, { effortDays: 20 });
    await expect(decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 5 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(decidePitch(w.sponsor, p.id, { decision: "RETURN", note: "Bitte kleiner schneiden (fiktiv)." })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(decidePitch(w.sponsor, p.id, { decision: "REJECT", note: "Zu groß (fiktiv)." })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await reviewList(w.sponsor)).rows.find((r) => r.pitch.id === p.id)!.mayDecide).toBe(false);
    expect((await pitchOf(p.id)).status).toBe("EINGEREICHT");
    // gibt die Geschäftsführung weniger frei, bleibt der Pitch trotzdem bei ihr: der Pate legt nicht an und nimmt nicht ab
    await decidePitch(w.ceo, p.id, { decision: "APPROVE", credits: 4 });
    await expect(createInMoco(w.sponsor, p.id, { client: fakeMoco().client })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("entschieden wird die Fassung, die der Entscheider gesehen hat – ändert die Person inzwischen, wird nicht blind freigegeben", async () => {
    const p = await submitted(w.m1);
    const seen = (await pitchOf(p.id)).updatedAt.toISOString();
    await new Promise((r) => setTimeout(r, 5));
    await savePitch(w.m1, p.id, input({ title: "Ganz anderes Projekt (fiktiv)" }), TODAY);
    await expect(decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 3, seen })).rejects.toBeInstanceOf(ConflictError);
    const now = (await pitchOf(p.id)).updatedAt.toISOString();
    expect((await decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 3, seen: now })).status).toBe("FREIGEGEBEN");
  });

  it("ein zurückgezogener Entwurf, der nie eingereicht war, bleibt für alle anderen unsichtbar", async () => {
    const d = await savePitch(w.m1, null, input(), TODAY);
    await withdrawPitch(w.m1, d.id);
    for (const a of [w.la, w.sponsor, w.ceo]) expect((await reviewList(a)).rows.some((r) => r.pitch.id === d.id)).toBe(false);
    await expect(decidePitch(w.ceo, d.id, { decision: "REJECT", note: "Nicht sichtbar (fiktiv)." })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("der Projektname enthält keine Steuerzeichen", async () => {
    expect((await savePitch(w.m1, null, input({ title: "Zeile eins\r\nBEGIN:VEVENT\tzwei" }), TODAY)).title).toBe("Zeile eins BEGIN:VEVENT zwei");
  });

  it("freigegebene Credits: Pflicht, größer 0, halbe Schritte", async () => {
    const p = await submitted(w.m1);
    await expect(decidePitch(w.sponsor, p.id, { decision: "APPROVE" })).rejects.toBeInstanceOf(ValidationError);
    await expect(decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 0 })).rejects.toBeInstanceOf(ValidationError);
    await expect(decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 2.2 })).rejects.toBeInstanceOf(ValidationError);
    await expect(decidePitch(w.ceo, p.id, { decision: "APPROVE", credits: 400 })).rejects.toBeInstanceOf(ValidationError);
  });

  it("zurückgeben und ablehnen brauchen eine Begründung; nach der Rückgabe kann die Person ändern und neu einreichen", async () => {
    const p = await submitted(w.m1);
    await expect(decidePitch(w.sponsor, p.id, { decision: "RETURN", note: "" })).rejects.toBeInstanceOf(ValidationError);
    const back = await decidePitch(w.sponsor, p.id, { decision: "RETURN", note: "Bitte den Mehrwert schärfen (fiktiv)." });
    expect(back.status).toBe("ZURUECK");
    await savePitch(w.m1, p.id, input({ benefit: "Geschärft (fiktiv)." }), TODAY);
    expect((await submitPitch(w.m1, p.id, TODAY)).status).toBe("EINGEREICHT");
    const q = await submitted(w.m2);
    expect((await decidePitch(w.sponsor, q.id, { decision: "REJECT", note: "Kein Mehrwert erkennbar (fiktiv)." })).status).toBe("ABGELEHNT");
    await expect(submitPitch(w.m2, q.id, TODAY)).rejects.toBeInstanceOf(ConflictError);
  });

  it("zweimal entscheiden geht nicht – die zweite Entscheidung überschreibt die erste nicht", async () => {
    const p = await submitted(w.m1);
    await decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 3 });
    await expect(decidePitch(w.ceo, p.id, { decision: "REJECT", note: "Doch nicht (fiktiv)." })).rejects.toBeInstanceOf(ConflictError);
    expect((await pitchOf(p.id)).approvedCredits).toBe(3);
  });

  it("die Person erfährt die Entscheidung", async () => {
    const p = await approved(w, w.m1, 2);
    expect(await notes(w.m1.userId, `Credit-Pitch freigegeben: ${p.title}`)).toHaveLength(1);
  });

  it("zurückziehen geht, solange nichts in Moco angelegt ist", async () => {
    const a = await approved(w, w.m1, 2);
    await withdrawPitch(w.m1, a.id);
    expect((await pitchOf(a.id)).status).toBe("ZURUECKGEZOGEN");
    const r = await running(w, w.m2, 2);
    await expect(withdrawPitch(w.m2, r.pitch.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(withdrawPitch(w.m1, r.pitch.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("hat die Anlage in Moco begonnen (auch nach einem Abbruch), wird nicht mehr zurückgezogen – es bliebe ein offenes Projekt", async () => {
    const p = await approved(w, w.m1, 2);
    await expect(createInMoco(w.sponsor, p.id, { client: fakeMoco({ failContract: true }).client, today: TODAY })).rejects.toThrow(/503/);
    await expect(withdrawPitch(w.m1, p.id)).rejects.toBeInstanceOf(ConflictError);
    expect((await pitchOf(p.id)).status).toBe("FREIGEGEBEN");
  });

  it("die Prüfseite zeigt die Jahressumme der Person – Stückelung fällt auf", async () => {
    const owner = await w.A((await w.mkUser("Stefan Stückler")).id);
    await w.join(w.teams.tA.id, owner.userId, "MITGLIED");
    await approved(w, owner, 5);
    await approved(w, owner, 5);
    const third = await submitted(owner);
    const row = (await reviewList(w.sponsor)).rows.find((r) => r.pitch.id === third.id)!;
    expect([row.yearApproved, row.yearPitches]).toEqual([10, 2]);
  });

  it("einreichen erinnert daran, einen Termin zur Vorstellung abzustimmen – ein Termin wird nicht eingestellt", async () => {
    const p = await submitted(w.m1);
    expect((await notes(w.sponsor.userId, p.title))[0]!.title).toMatch(/Bitte einen Termin zur Vorstellung abstimmen/);
    expect(read("src/app/credits/pruefen/page.tsx")).not.toMatch(/datetime-local|pitchAt/);
  });
});

describe("e184 Anlage in Moco", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });

  it("Projekt, Leistung und Person: Name, Kunde, Satz, Budget und Ende stimmen", async () => {
    const p = await approved(w, w.m1, 4);
    const m = fakeMoco();
    const row = await createInMoco(w.sponsor, p.id, { client: m.client, today: TODAY });
    expect(row.status).toBe("ANGELEGT");
    const proj = m.of("project")[0]!.payload;
    expect(proj).toMatchObject({ name: `[Credit] ${p.title}`, customer_id: 77, currency: "EUR", start_date: TODAY, finish_date: "2027-12-31", fixed_price: false, retainer: false, billing_variant: "user", budget: 400, leader_id: w.rows.lb.mocoUserId });
    expect(m.of("contract")[0]!.payload).toMatchObject({ user_id: w.rows.m1.mocoUserId, hourly_rate: 12.5, budget: 400, active: true });
    expect(m.of("task")).toHaveLength(1);
    expect([row.mocoProjectId, row.mocoTaskId, row.mocoContractId].every((x) => typeof x === "number")).toBe(true);
  });

  it("die Rechnung geht auf: 8 Stunden × 12,50 € = 100 € = 1 Credit", () => {
    expect(8 * 12.5).toBe(100);
    expect(creditProjectName("  Test ")).toBe("[Credit] Test");
  });

  it("im Projektteam steht nur die antragstellende Person – nie, wer freigegeben hat", async () => {
    const p = await approved(w, w.m1, 2);
    const m = fakeMoco({ leaderInTeam: w.rows.lb.mocoUserId! });
    await createInMoco(w.sponsor, p.id, { client: m.client, today: TODAY });
    expect(m.of("contract")).toHaveLength(1);
    expect(m.of("contract")[0]!.payload.user_id).toBe(w.rows.m1.mocoUserId);
    expect(m.of("contract.remove")[0]!.payload).toMatchObject({ contractId: 4711 });
  });

  it("ein Pitch für das nächste Jahr beginnt am 1.1. und endet am 31.12. dieses Jahres", async () => {
    const p = await decidePitch(w.sponsor, (await submitPitch(w.m1, (await savePitch(w.m1, null, input({ plannedDone: "2028-03-31" }), "2027-12-10")).id, "2027-12-10")).id, { decision: "APPROVE", credits: 2 });
    const m = fakeMoco();
    await createInMoco(w.sponsor, p.id, { client: m.client, today: "2027-12-15" });
    expect(m.of("project")[0]!.payload).toMatchObject({ start_date: "2028-01-01", finish_date: "2028-12-31" });
  });

  it("nur freigegebene Pitches; ein zweiter Klick legt kein zweites Projekt an", async () => {
    const s = await submitted(w.m1);
    await expect(createInMoco(w.sponsor, s.id, { client: fakeMoco().client })).rejects.toBeInstanceOf(ConflictError);
    const p = await approved(w, w.m1, 2);
    const m = fakeMoco();
    await createInMoco(w.sponsor, p.id, { client: m.client, today: TODAY });
    await expect(createInMoco(w.sponsor, p.id, { client: m.client, today: TODAY })).rejects.toBeInstanceOf(ConflictError);
    expect(m.of("project")).toHaveLength(1);
  });

  it("bricht ein Schritt ab, setzt der nächste Klick dort fort – ohne zweites Projekt", async () => {
    const p = await approved(w, w.m1, 2);
    const bad = fakeMoco({ failContract: true });
    await expect(createInMoco(w.sponsor, p.id, { client: bad.client, today: TODAY })).rejects.toThrow(/503/);
    const mid = await pitchOf(p.id);
    expect([mid.status, mid.mocoProjectId != null, mid.mocoContractId]).toEqual(["FREIGEGEBEN", true, null]);
    const ok = fakeMoco();
    const row = await createInMoco(w.sponsor, p.id, { client: ok.client, today: TODAY });
    expect(ok.of("project")).toHaveLength(0);
    expect(ok.of("task")).toHaveLength(0);
    expect(ok.of("contract")[0]!.payload.projectId).toBe(mid.mocoProjectId);
    expect(row.status).toBe("ANGELEGT");
  });

  it("zwei gleichzeitige Anlagen: nur eine legt ein Projekt an", async () => {
    const p = await approved(w, w.m1, 2);
    const m = fakeMoco();
    const res = await Promise.allSettled([createInMoco(w.sponsor, p.id, { client: m.client, today: TODAY }), createInMoco(w.ceo, p.id, { client: m.client, today: TODAY })]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(m.of("project")).toHaveLength(1);
    expect(m.of("contract")).toHaveLength(1);
  });

  it("nach einem Abbruch ist die Anlage sofort wieder möglich – das Kennzeichen wird freigegeben", async () => {
    const p = await approved(w, w.m1, 2);
    await expect(createInMoco(w.sponsor, p.id, { client: fakeMoco({ noCompany: true }).client, today: TODAY })).rejects.toThrow(/eigene Firma/);
    expect((await pitchOf(p.id)).mocoStartedAt).toBeNull();
    expect((await createInMoco(w.sponsor, p.id, { client: fakeMoco().client, today: TODAY })).status).toBe("ANGELEGT");
  });

  it("ohne Moco-Verknüpfung der Person oder ohne eigene Firma in Moco wird nichts angelegt", async () => {
    const nobody = await w.A((await w.mkUser("Nora Ohnemoco", false)).id);
    await w.join(w.teams.tA.id, nobody.userId, "MITGLIED");
    const a = await approved(w, nobody, 2);
    const m = fakeMoco();
    await expect(createInMoco(w.sponsor, a.id, { client: m.client })).rejects.toThrow(/Moco-Nutzer/);
    const b = await approved(w, w.m1, 2);
    const none = fakeMoco({ noCompany: true });
    await expect(createInMoco(w.sponsor, b.id, { client: none.client })).rejects.toThrow(/eigene Firma/);
    expect(m.calls.length + none.calls.length).toBe(0);
  });

  it("der Pate legt bis 5 Credits an, darüber nur die Geschäftsführung; nie die Person selbst", async () => {
    const big = await approved(w, w.m1, 12, { effortDays: 12 });
    await expect(createInMoco(w.sponsor, big.id, { client: fakeMoco().client })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createInMoco(w.m1, big.id, { client: fakeMoco().client })).rejects.toBeInstanceOf(ForbiddenError);
    const m = fakeMoco();
    expect((await createInMoco(w.ceo, big.id, { client: m.client, today: TODAY })).status).toBe("ANGELEGT");
    expect(m.of("project")[0]!.payload.budget).toBe(1200);
  });

  it("ohne eingeschaltetes Schreiben nach Moco wird nichts angelegt", async () => {
    const p = await approved(w, w.m1, 2);
    await expect(createInMoco(w.sponsor, p.id)).rejects.toThrow(/nicht eingeschaltet/);
    expect((await pitchOf(p.id)).status).toBe("FREIGEGEBEN");
  });

  it("die Person erfährt, dass sie buchen kann", async () => {
    const r = await running(w, w.m1, 2);
    expect(await notes(w.m1.userId, `du kannst buchen: ${r.pitch.title}`)).toHaveLength(1);
  });
});

describe("e184 Nicht überbuchen: Warnung, Sperre, Jahresende", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });

  it("unter 80 %: nichts passiert", async () => {
    const r = await running(w, w.m1, 4);
    await book(w, r.pitch, "2027-03", 24);
    const m = fakeMoco();
    await runCreditGuard(w.ws, { client: m.client, today: "2027-03-20" });
    const p = await pitchOf(r.pitch.id);
    expect([p.warnedAt, p.fullAt, p.lockedAt]).toEqual([null, null, null]);
  });

  it("ab 80 %: ein Hinweis an die Person mit dem Rest – genau einmal", async () => {
    const r = await running(w, w.m1, 5);
    await book(w, r.pitch, "2027-03", 32);
    const m = fakeMoco();
    await runCreditGuard(w.ws, { client: m.client, today: "2027-03-20" });
    await runCreditGuard(w.ws, { client: m.client, today: "2027-03-21" });
    const n = await notes(w.m1.userId, `fast ausgeschöpft: ${r.pitch.title}`);
    expect(n).toHaveLength(1);
    expect(n[0]!.title).toMatch(/noch 1 Tage frei/);
    expect((await pitchOf(r.pitch.id)).lockedAt).toBeNull();
  });

  it("bei 100 %: Sperre in Moco (Zuordnung inaktiv) und Hinweis an Person, Teamleitung und Pate", async () => {
    const r = await running(w, w.m1, 2);
    await book(w, r.pitch, "2027-03", 16);
    const m = fakeMoco();
    const res = await runCreditGuard(w.ws, { client: m.client, today: "2027-03-20" });
    expect(res.gesperrt).toBeGreaterThanOrEqual(1);
    const upd = m.of("contract.update").find((c) => c.payload.contractId === r.pitch.mocoContractId)!;
    expect(upd.payload).toMatchObject({ projectId: r.pitch.mocoProjectId, active: false });
    const p = await pitchOf(r.pitch.id);
    expect([p.lockReason, p.lockedAt != null]).toEqual(["AUSGESCHOEPFT", true]);
    for (const id of [w.m1.userId, w.la.userId, w.sponsor.userId]) expect(await notes(id, `ausgeschöpft: ${r.pitch.title}`)).toHaveLength(1);
  });

  it("ein zweiter Lauf sperrt und meldet nicht noch einmal", async () => {
    const r = await running(w, w.m1, 1);
    await book(w, r.pitch, "2027-03", 9);
    const m = fakeMoco();
    await runCreditGuard(w.ws, { client: m.client, today: "2027-03-20" });
    await runCreditGuard(w.ws, { client: m.client, today: "2027-03-21" });
    expect(m.of("contract.update").filter((c) => c.payload.contractId === r.pitch.mocoContractId)).toHaveLength(1);
    expect(await notes(w.m1.userId, `ausgeschöpft: ${r.pitch.title}`)).toHaveLength(1);
  });

  it("scheitert die Sperre in Moco, bleibt sie offen und wird beim nächsten Lauf wiederholt", async () => {
    const r = await running(w, w.m1, 1);
    await book(w, r.pitch, "2027-03", 8);
    await runCreditGuard(w.ws, { client: fakeMoco({ failUpdate: true }).client, today: "2027-03-20" });
    expect((await pitchOf(r.pitch.id)).lockedAt).toBeNull();
    const m = fakeMoco();
    await runCreditGuard(w.ws, { client: m.client, today: "2027-03-21" });
    expect((await pitchOf(r.pitch.id)).lockedAt).not.toBeNull();
  });

  it("Stunden anderer Personen auf demselben Projekt zählen nicht für die Sperre", async () => {
    const r = await running(w, w.m1, 2);
    await db.insert(schema.userCreditHours).values({ workspaceId: w.ws, userId: w.m2.userId, month: "2027-03", mocoProjectId: r.pitch.mocoProjectId!, projectName: "x", hours: 40 });
    await runCreditGuard(w.ws, { client: fakeMoco().client, today: "2027-03-20" });
    expect((await pitchOf(r.pitch.id)).lockedAt).toBeNull();
  });

  it("ohne Schreibrecht nach Moco: kein Sperrvermerk, aber der Hinweis geht hinaus", async () => {
    const r = await running(w, w.m1, 1);
    await book(w, r.pitch, "2027-03", 8);
    await runCreditGuard(w.ws, { today: "2027-03-20" });
    const p = await pitchOf(r.pitch.id);
    expect([p.lockedAt, p.fullAt != null]).toEqual([null, true]);
    expect(await lockPitch(p, "AUSGESCHOEPFT")).toBe(false);
  });

  it("Anfang Dezember: Erinnerung an Person und Teamleitung für offene Projekte – einmal", async () => {
    const r = await running(w, w.m1, 3);
    await runCreditGuard(w.ws, { client: fakeMoco().client, today: "2027-11-30" });
    expect(await notes(w.m1.userId, `endet am 31.12.: ${r.pitch.title}`)).toHaveLength(0);
    await runCreditGuard(w.ws, { client: fakeMoco().client, today: "2027-12-01" });
    await runCreditGuard(w.ws, { client: fakeMoco().client, today: "2027-12-02" });
    expect(await notes(w.m1.userId, `endet am 31.12.: ${r.pitch.title}`)).toHaveLength(1);
    expect(await notes(w.la.userId, `endet am 31.12.: ${r.pitch.title}`)).toHaveLength(1);
  });

  it("nach dem Jahr bleibt das Projekt bis zur Abnahmefrist (31.1.) offen für nachgebuchte Dezember-Stunden – danach wird gesperrt", async () => {
    const r = await running(w, w.m1, 3);
    const m = fakeMoco();
    await runCreditGuard(w.ws, { client: m.client, today: "2028-01-31" });
    expect((await pitchOf(r.pitch.id)).lockedAt).toBeNull();
    await runCreditGuard(w.ws, { client: m.client, today: "2028-02-01" });
    expect((await pitchOf(r.pitch.id)).lockReason).toBe("JAHRESENDE");
  });

  it("die Dezember-Erinnerung geht nicht an Projekte, die schon fertig gemeldet sind", async () => {
    const r = await running(w, w.m2, 3);
    await reportDone(w.m2, r.pitch.id, "Alles liegt vor und ist vorgestellt (fiktiv).");
    await runCreditGuard(w.ws, { client: fakeMoco().client, today: "2027-12-05" });
    expect(await notes(w.m2.userId, `endet am 31.12.: ${r.pitch.title}`)).toHaveLength(0);
  });

  it("eine bei der Abnahme gescheiterte Sperre holt der nächste Tageslauf nach", async () => {
    const r = await running(w, w.m1, 2);
    expect((await acceptAndLock(w.sponsor, r.pitch.id, { credits: 2 }, { client: fakeMoco({ failUpdate: true }).client, today: TODAY })).locked).toBe(false);
    const m = fakeMoco();
    await runCreditGuard(w.ws, { client: m.client, today: "2027-03-21" });
    const p = await pitchOf(r.pitch.id);
    expect([p.status, p.lockReason]).toEqual(["ABGENOMMEN", "ABGENOMMEN"]);
    expect(m.of("contract.update").some((c) => c.payload.contractId === r.pitch.mocoContractId)).toBe(true);
  });

  it("der Tageslauf ruft den Wächter nach dem Stundenabgleich", () => {
    expect(read("src/modules/teamlead/revenue.ts")).toMatch(/runCreditGuard\(workspaceId, \{ today \}\)/);
  });
});

describe("e184 Abnahme: erst dann zählen die Credits", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  const proj = async (userId: string, pitchId: string, year: string, viewer?: Actor) => {
    const actor = viewer ?? (await loadActor(userId))!;
    const c = viewer ? (await creditsFor(viewer, [userId], `${year}-06-15`, year)).get(userId) : await myCredits(actor, `${year}-06-15`, year);
    return { c, p: c?.projects.find((x) => x.pitchId === pitchId) };
  };

  it("fertig melden kann nur die Person selbst, nur ein laufendes Projekt, mit einem Satz zum Ergebnis", async () => {
    const r = await running(w, w.m1, 3);
    await expect(reportDone(w.m2, r.pitch.id, "Ergebnis liegt vor (fiktiv).")).rejects.toBeInstanceOf(NotFoundError);
    await expect(reportDone(w.m1, r.pitch.id, "ok")).rejects.toBeInstanceOf(ValidationError);
    expect((await reportDone(w.m1, r.pitch.id, "Zehn Vorlagen liegen ab und sind vorgestellt (fiktiv).")).status).toBe("FERTIG");
    await expect(reportDone(w.m1, r.pitch.id, "Noch einmal fertig (fiktiv).")).rejects.toBeInstanceOf(ConflictError);
    expect(await notes(w.sponsor.userId, `fertig gemeldet: ${r.pitch.title}`)).toHaveLength(1);
  });

  it("vor der Abnahme: das Projekt steht in der Übersicht mit Rest, zählt aber 0", async () => {
    const r = await running(w, w.m1, 4);
    await book(w, r.pitch, "2027-03", 16);
    const { p } = await proj(w.m1.userId, r.pitch.id, "2027");
    expect(p).toMatchObject({ state: "OFFEN", credits: 0, days: 2, cap: 4, rest: 2, locked: false });
  });

  it("auch ohne gebuchte Stunde steht das freigegebene Projekt in der Übersicht", async () => {
    const owner = await w.A((await w.mkUser("Olga Ohnestunden")).id);
    await w.join(w.teams.tA.id, owner.userId, "MITGLIED");
    const r = await running(w, owner, 3);
    const { p } = await proj(owner.userId, r.pitch.id, "2027");
    expect(p).toMatchObject({ state: "OFFEN", days: 0, cap: 3, rest: 3 });
  });

  it("nach der Abnahme zählt das Kleinste aus gebuchten Tagen, Deckel und abgenommener Zahl", async () => {
    const r = await running(w, w.m1, 4);
    await book(w, r.pitch, "2027-03", 24);
    await reportDone(w.m1, r.pitch.id, "Ergebnis liegt vollständig vor (fiktiv).");
    await acceptPitch(w.sponsor, r.pitch.id, { credits: 4 }, "2027-04-01");
    expect((await proj(w.m1.userId, r.pitch.id, "2027")).p).toMatchObject({ state: "ZAEHLT", credits: 3 });
    const r2 = await running(w, w.m2, 2);
    await book(w, r2.pitch, "2027-03", 40);
    await acceptPitch(w.sponsor, r2.pitch.id, { credits: 2 }, "2027-04-01");
    expect((await proj(w.m2.userId, r2.pitch.id, "2027")).p).toMatchObject({ credits: 2, capped: true });
  });

  it("Teilabnahme: weniger als freigegeben zählt – mit Begründung", async () => {
    const r = await running(w, w.m1, 4);
    await book(w, r.pitch, "2027-03", 32);
    await expect(acceptPitch(w.sponsor, r.pitch.id, { credits: 2.5 }, "2027-12-20")).rejects.toThrow(/begründen/);
    const a = await acceptPitch(w.sponsor, r.pitch.id, { credits: 2.5, note: "Zum Jahresende halb fertig (fiktiv)." }, "2027-12-20");
    expect([a.status, a.acceptedCredits]).toEqual(["ABGENOMMEN", 2.5]);
    expect((await proj(w.m1.userId, r.pitch.id, "2027")).p!.credits).toBe(2.5);
  });

  it("mehr als freigegeben kann nicht zählen; negative Werte auch nicht", async () => {
    const r = await running(w, w.m1, 2);
    await expect(acceptPitch(w.sponsor, r.pitch.id, { credits: 3 }, TODAY)).rejects.toBeInstanceOf(ValidationError);
    await expect(acceptPitch(w.sponsor, r.pitch.id, { credits: -1 }, TODAY)).rejects.toBeInstanceOf(ValidationError);
  });

  it("der Pate nimmt bis 5 Credits ab, darüber die Geschäftsführung; nie den eigenen Pitch", async () => {
    const big = await running(w, w.m1, 10, { effortDays: 10 });
    await expect(acceptPitch(w.sponsor, big.pitch.id, { credits: 10 }, TODAY)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await acceptPitch(w.ceo, big.pitch.id, { credits: 10 }, TODAY)).status).toBe("ABGENOMMEN");
    const own = await submitted(w.sponsor);
    await decidePitch(w.ceo, own.id, { decision: "APPROVE", credits: 2 });
    await createInMoco(w.ceo, own.id, { client: fakeMoco().client, today: TODAY });
    await expect(acceptPitch(w.sponsor, own.id, { credits: 2 }, TODAY)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("Abnahme bis 31.1. des Folgejahres – danach zählt nichts mehr", async () => {
    expect(acceptDeadline(2027)).toBe("2028-01-31");
    const r = await running(w, w.m1, 2);
    await expect(acceptPitch(w.sponsor, r.pitch.id, { credits: 2 }, "2028-02-01")).rejects.toThrow(/31\.01\.2028/);
    expect((await acceptPitch(w.sponsor, r.pitch.id, { credits: 2 }, "2028-01-31")).status).toBe("ABGENOMMEN");
  });

  it("Abnahme im Januar: die Credits zählen im Vorjahr, in dem gebucht wurde", async () => {
    const r = await running(w, w.m1, 2);
    await book(w, r.pitch, "2027-12", 16);
    await acceptPitch(w.sponsor, r.pitch.id, { credits: 2 }, "2028-01-10");
    expect((await proj(w.m1.userId, r.pitch.id, "2027")).p!.credits).toBe(2);
    expect((await proj(w.m1.userId, r.pitch.id, "2028")).p).toBeUndefined();
  });

  it("Stunden außerhalb des Projektjahres zählen nie – auch nicht „wie bisher“ über das Moco-Budget", async () => {
    // im Dezember 2026 für 2027 gepitcht, freigegeben und angelegt; schon im Dezember gebucht
    const d = "2026-12-10";
    const p = await decidePitch(w.sponsor, (await submitPitch(w.m1, (await savePitch(w.m1, null, input({ plannedDone: "2027-04-30" }), d)).id, d)).id, { decision: "APPROVE", credits: 3 });
    const row = await createInMoco(w.sponsor, p.id, { client: fakeMoco().client, today: d });
    await db.insert(schema.creditBudgets).values({ workspaceId: w.ws, mocoProjectId: row.mocoProjectId!, mocoUserId: w.rows.m1.mocoUserId!, projectName: creditProjectName(row.title), budget: 300 });
    await book(w, row, "2026-12", 16);
    const c26 = await myCredits(w.m1, "2026-12-20");
    expect(c26!.projects.find((x) => x.mocoProjectId === row.mocoProjectId)).toMatchObject({ state: "ANDERES_JAHR", credits: 0 });
  });

  it("abnehmen sperrt das Projekt in Moco; scheitert das, steht es in der Rückmeldung", async () => {
    const r = await running(w, w.m1, 2);
    const m = fakeMoco();
    const ok = await acceptAndLock(w.sponsor, r.pitch.id, { credits: 2 }, { client: m.client, today: TODAY });
    expect(ok.locked).toBe(true);
    expect(m.of("contract.update")[0]!.payload).toMatchObject({ active: false });
    expect((await pitchOf(r.pitch.id)).lockReason).toBe("ABGENOMMEN");
    const r2 = await running(w, w.m2, 2);
    expect((await acceptAndLock(w.sponsor, r2.pitch.id, { credits: 2 }, { client: fakeMoco({ failUpdate: true }).client, today: TODAY })).locked).toBe(false);
  });

  it("zweimal abnehmen geht nicht", async () => {
    const r = await running(w, w.m1, 2);
    await acceptPitch(w.sponsor, r.pitch.id, { credits: 2 }, TODAY);
    await expect(acceptPitch(w.ceo, r.pitch.id, { credits: 1, note: "Doch weniger (fiktiv)." }, TODAY)).rejects.toBeInstanceOf(ConflictError);
  });

  it("ab 2027 zählt ein [Credit]-Projekt ohne Pitch nicht – für 2026 zählt es wie bisher", async () => {
    expect(PITCH_REQUIRED_FROM).toBe(2027);
    const owner = await w.mkUser("Hans Handangelegt");
    const pid = ++mocoSeq;
    await db.insert(schema.creditBudgets).values({ workspaceId: w.ws, mocoProjectId: pid, mocoUserId: owner.mocoUserId!, projectName: "[Credit] Von Hand (fiktiv)", budget: 300 });
    await db.insert(schema.userCreditHours).values([{ workspaceId: w.ws, userId: owner.id, month: "2026-11", mocoProjectId: pid, projectName: "[Credit] Von Hand (fiktiv)", hours: 16 }, { workspaceId: w.ws, userId: owner.id, month: "2027-02", mocoProjectId: pid, projectName: "[Credit] Von Hand (fiktiv)", hours: 16 }]);
    const a = await w.A(owner.id);
    expect((await myCredits(a, "2026-12-01"))!.projects[0]).toMatchObject({ state: "ZAEHLT", credits: 2 });
    expect((await myCredits(a, "2027-03-01"))!.projects[0]).toMatchObject({ state: "OHNE_PITCH", credits: 0 });
  });

  it("2026 ohne Budget: wie bisher „kein freigegebenes Budget“", async () => {
    const owner = await w.mkUser("Britta Budgetlos");
    await db.insert(schema.userCreditHours).values({ workspaceId: w.ws, userId: owner.id, month: "2026-10", mocoProjectId: ++mocoSeq, projectName: "[Credit] Ohne Budget (fiktiv)", hours: 8 });
    expect((await myCredits(await w.A(owner.id), "2026-12-01"))!.projects[0]).toMatchObject({ state: "OHNE_BUDGET", credits: 0, cap: null });
  });

  it("die Teamleitung sieht die Credits ihres Mitglieds samt Zustand – die Arbeitsteam-Leitung nicht", async () => {
    const r = await running(w, w.m1, 2);
    expect((await proj(w.m1.userId, r.pitch.id, "2027", w.la)).p!.state).toBe("OFFEN");
    expect((await proj(w.m1.userId, r.pitch.id, "2027", w.wl)).c).toBeUndefined();
  });
});

describe("e184 Vorjahressicht im Januar", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });

  it("nur im Januar gibt es zwei Jahre", () => {
    expect(creditYears("2027-01-01")).toEqual(["2027", "2026"]);
    expect(creditYears("2027-01-31")).toEqual(["2027", "2026"]);
    expect(creditYears("2027-02-01")).toEqual(["2027"]);
    expect(creditYears("2026-12-31")).toEqual(["2026"]);
  });

  it("im Januar steht die Gesamtsicht des Vorjahres zusätzlich da – ab Februar nicht mehr", async () => {
    const owner = await w.mkUser("Vera Vorjahr");
    await db.insert(schema.userRevenueMonths).values([{ workspaceId: w.ws, userId: owner.id, month: "2026-11", hours: 160, revenue: 0, unpricedHours: 0 }, { workspaceId: w.ws, userId: owner.id, month: "2027-01", hours: 40, revenue: 0, unpricedHours: 0 }] as (typeof schema.userRevenueMonths.$inferInsert)[]);
    const a = await w.A(owner.id);
    const prev = await myPreviousCredits(a, "2027-01-20");
    expect([prev!.year, prev!.faktura]).toEqual(["2026", 20]);
    expect((await myCredits(a, "2027-01-20"))!.faktura).toBe(5);
    expect(await myPreviousCredits(a, "2027-02-01")).toBeNull();
    expect(await myPreviousCredits(a, "2026-12-31")).toBeNull();
  });

  it("wer im Vorjahr nichts hatte, bekommt keine leere Vorjahreskarte", async () => {
    const owner = await w.mkUser("Nele Neu");
    expect(await myPreviousCredits(await w.A(owner.id), "2027-01-20")).toBeNull();
  });

  it("der Abgleich lädt im Januar das Vorjahr mit, damit nachgebuchte Dezember-Stunden ankommen", () => {
    const src = read("src/modules/teamlead/revenue.ts");
    expect(src).toMatch(/const years = creditYears\(today\)/);
    expect(src).toMatch(/const recent = recentMonths\.filter\(inYears\)/);
    expect(src).not.toMatch(/recentMonths\.filter\(\(m\) => m\.startsWith\(year\)\)/);
  });

  it("Startseite, Timesheets und Credits-Seite zeigen die Vorjahreskarte; „Mein Team“ die Vorjahreszahl", () => {
    for (const f of ["src/app/start/page.tsx", "src/app/credits/page.tsx"]) expect(read(f), f).toMatch(/<CreditsCard c=\{(prev|creditsPrev)\} previous \/>/);
    expect(read("src/app/mein-team/page.tsx")).toMatch(/r\.creditsPrev &&/);
    expect(read("src/components/CreditsCard.tsx")).toMatch(/sichtbar bis 31\. Januar/);
  });
});

describe("e184 Erinnerungen statt Kalendereinträgen", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });

  it("der Tag der Halbzeit ist die Mitte zwischen Freigabe und Zieltag; unter 14 Tagen gibt es keine", () => {
    expect(checkinDay("2027-03-01", "2027-06-29")).toBe("2027-04-30");
    expect(checkinDay("2027-03-01", "2027-03-15")).toBe("2027-03-08");
    expect(checkinDay("2027-03-01", "2027-03-14")).toBeNull();
  });

  it("zur Halbzeit: Person und Teamleitung werden erinnert, sich auszutauschen – genau einmal", async () => {
    const r = await running(w, w.m1, 3);
    await db.update(schema.creditPitches).set({ checkinOn: "2027-04-30" }).where(eq(schema.creditPitches.id, r.pitch.id));
    await runCreditGuard(w.ws, { client: fakeMoco().client, today: "2027-04-29" });
    expect(await notes(w.m1.userId, `zur Halbzeit: ${r.pitch.title}`)).toHaveLength(0);
    await runCreditGuard(w.ws, { client: fakeMoco().client, today: "2027-04-30" });
    await runCreditGuard(w.ws, { client: fakeMoco().client, today: "2027-05-02" });
    expect(await notes(w.m1.userId, `zur Halbzeit: ${r.pitch.title}`)).toHaveLength(1);
    expect((await notes(w.la.userId, `zur Halbzeit: ${r.pitch.title}`))[0]!.title).toMatch(/bitte kurz zum Stand austauschen/);
    expect(await notes(w.sponsor.userId, `zur Halbzeit: ${r.pitch.title}`)).toHaveLength(0);
  });

  it("am Zieltag: Person, Teamleitung und Pate werden erinnert – nicht, wenn schon fertig gemeldet ist", async () => {
    const a = await running(w, w.m1, 3);
    const b = await running(w, w.m2, 3);
    await reportDone(w.m2, b.pitch.id, "Alles liegt vor und ist vorgestellt (fiktiv).");
    await runCreditGuard(w.ws, { client: fakeMoco().client, today: "2027-06-30" });
    await runCreditGuard(w.ws, { client: fakeMoco().client, today: "2027-07-01" });
    for (const id of [w.m1.userId, w.la.userId, w.sponsor.userId]) expect(await notes(id, `sollte fertig sein: ${a.pitch.title}`)).toHaveLength(1);
    expect(await notes(w.m2.userId, `sollte fertig sein: ${b.pitch.title}`)).toHaveLength(0);
  });

  it("die Freigabe hält den Tag der Halbzeit fest", async () => {
    const p = await approved(w, w.m1, 2);
    expect((await pitchOf(p.id)).checkinOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("es wird nichts in Kalender gestellt und kein Kalenderanhang verschickt", () => {
    expect(read("src/modules/notifications/mailer.ts")).not.toMatch(/\.ics|text\/calendar/);
    expect(read("src/modules/integrations/graph/oauth.ts")).not.toMatch(/Calendars\.ReadWrite"/);
    for (const f of ["src/modules/credits/pitches.ts", "src/modules/credits/moco.ts"]) expect(read(f), f).not.toMatch(/VCALENDAR|sendInvites|sendMail/);
  });
});

describe("e184 Architektur und Oberfläche", () => {
  it("die Rechte an Pitches stehen an einer Stelle; die Seiten rechnen und prüfen nicht selbst", () => {
    for (const f of ["src/app/credits/page.tsx", "src/app/credits/pruefen/page.tsx"]) {
      const src = read(f);
      expect(src, f).not.toMatch(/@\/db\/|drizzle-orm/);
      expect(src, f).not.toMatch(/roleAssignments|teamMembers/);
    }
    // e192: Maß ist der größte Anteil einer Person (beantragt oder freigegeben)
    expect(read("src/modules/credits/moco.ts")).toMatch(/mayDecide\(relation, maxShare\(pitch, allMembers\)\)/);
  });

  it("die Seite „Pitches prüfen“ gibt es nur mit dem Recht; Entscheidungsknöpfe nicht für die lesende Teamleitung", () => {
    const page = read("src/app/credits/pruefen/page.tsx");
    expect(page).toMatch(/if \(!\(await canReview\(actor\)\)\) notFound\(\)/);
    expect(page.match(/role !== "LEAD" &&/g)!.length).toBe(4);
    expect(page).toMatch(/name="seen" value=\{p\.updatedAt\.toISOString\(\)\}/);
    expect(page).not.toMatch(/creditSponsorAction/);
  });

  it("geschrieben wird nach Moco nur mit dem Schalter – und nie eine neue Firma", () => {
    const src = read("src/modules/credits/moco.ts");
    expect(src).toMatch(/if \(!opts\.client && !mocoWriteOn\(\)\) throw new ValidationError/);
    expect(src).not.toMatch(/createCompany/);
    expect(src).toMatch(/if \(!client && !mocoWriteOn\(\)\) return false/);
  });

  it("der Präfix bleibt „[Credit]“ – Anlage und Erkennung passen zusammen", async () => {
    const { isCreditProject } = await import("@/modules/teamlead/revenue");
    expect(isCreditProject(creditProjectName("Wissensbasis"))).toBe(true);
    expect(isCreditProject("[Credits] Wissensbasis")).toBe(false);
  });

  it("Credits steht für alle im Menü; das Formular hat genau die fünf Angaben plus den Namen", () => {
    expect(read("src/app/layout.tsx").match(/href: "\/credits"/g)!.length).toBe(3);
    const page = read("src/app/credits/page.tsx");
    for (const name of ["title", "description", "benefit", "effortDays", "doneCriteria", "plannedDone"]) expect(page, name).toMatch(new RegExp(`name="${name}"`));
    expect(page).toMatch(/Wie würdest du messen, dass das Thema \/ Projekt fertig ist\?/);
    expect(page).toMatch(/Wo entsteht der Mehrwert\?/);
  });

  it("e185: die Geschäftsführung sieht auf beiden Credits-Seiten, wer Pate ist, mit Verweis auf Einrichtung › Rechte", () => {
    for (const f of ["src/app/credits/page.tsx", "src/app/credits/pruefen/page.tsx"]) {
      const src = read(f);
      expect(src, f).toMatch(/await sponsorNames\(actor\) : null/);
      expect(src, f).toMatch(/href="\/verwaltung"/);
      expect(src, f).toMatch(/\{sponsors && \(/);
    }
    expect(read("src/modules/credits/pitches.ts")).not.toMatch(/creditSponsor/);
  });

  it("Migration: Tabelle für Pitches und das Recht Credit-Pate", () => {
    const sql = read("src/db/migrations/0085_credit_pitches.sql");
    expect(sql).toMatch(/CREATE TABLE "credit_pitches"/);
    expect(read("src/db/migrations/0086_credit_pate_rolle.sql")).toMatch(/DROP COLUMN "credit_sponsor"/);
    expect(sql).toMatch(/"moco_started_at" timestamp with time zone/);
    expect(sql).toMatch(/"checkin_on" date/);
    expect(sql).not.toMatch(/pitch_at/);
  });
});

// e192: Pitches mit mehreren Teilnehmern – jede Person mit eigenen Credits, eigenem Budget in Moco und eigener Sperre.
describe("e192 Pitch mit mehreren Teilnehmern", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });
  const team = (...ms: [Actor, number][]) => ({ members: ms.map(([a, credits]) => ({ userId: a.userId, credits })) });
  const mc = (...ms: [Actor, number][]) => Object.fromEntries(ms.map(([a, c]) => [a.userId, c]));

  it("Teilnehmer eintragen: nur aktive Personen des Arbeitsraums, nicht man selbst, nicht doppelt, halbe Schritte; ändern ersetzt die Liste", async () => {
    await expect(savePitch(w.m1, null, input(team([w.m1, 1])), TODAY)).rejects.toThrow(/Du selbst bist immer dabei/);
    await expect(savePitch(w.m1, null, input(team([w.m2, 1], [w.m2, 2])), TODAY)).rejects.toThrow(/doppelt/);
    await expect(savePitch(w.m1, null, input(team([w.m2, 0.3])), TODAY)).rejects.toBeInstanceOf(ValidationError);
    await expect(savePitch(w.m1, null, input({ members: [{ userId: "gibt-es-nicht", credits: 1 }] }), TODAY)).rejects.toThrow(/nicht gefunden/);
    await expect(savePitch(w.m1, null, input({ members: [{ userId: w.m2.userId, credits: NaN }] }), TODAY)).rejects.toBeInstanceOf(ValidationError);
    const p = await savePitch(w.m1, null, input({ effortDays: 2, ...team([w.m2, 1], [w.mb, 0.5]) }), TODAY);
    expect((await membersOf([p.id])).map((m) => [m.userId, m.credits]).sort()).toEqual([[w.m2.userId, 1], [w.mb.userId, 0.5]].sort());
    expect((await myPitchMembers(w.m1, [p.id])).length).toBe(2);
    expect((await myPitchMembers(w.m2, [p.id])).length).toBe(0); // nur die eigenen Pitches
    // ohne Angabe bleibt die Liste, mit Angabe wird sie ersetzt
    await savePitch(w.m1, p.id, input({ effortDays: 2 }), TODAY);
    expect((await membersOf([p.id])).length).toBe(2);
    await savePitch(w.m1, p.id, input({ effortDays: 2, ...team([w.m2, 3]) }), TODAY);
    expect((await membersOf([p.id])).map((m) => [m.userId, m.credits])).toEqual([[w.m2.userId, 3]]);
    // wen man eintragen kann: nie sich selbst
    expect((await pitchCandidates(w.m1)).some((c) => c.id === w.m1.userId)).toBe(false);
    expect((await pitchCandidates(w.m1)).some((c) => c.id === w.m2.userId)).toBe(true);
  });

  it("Sicht: Teilnehmer sehen den Pitch erst nach dem Einreichen und nur lesend; die Teamleitung eines Teilnehmers liest mit", async () => {
    const tC = await w.mkTeam("C", true);
    const [lc, mcU] = [await w.mkUser("Lars Leitung"), await w.mkUser("Mona Mitglied")];
    await w.join(tC.id, lc.id, "LEITUNG"); await w.join(tC.id, mcU.id, "MITGLIED");
    const leadC = await w.A(lc.id), memberC = await w.A(mcU.id);
    const draft = await savePitch(w.m1, null, input({ effortDays: 2, ...team([memberC, 1]) }), TODAY);
    expect(await sharedPitches(memberC)).toHaveLength(0); // Entwurf
    expect((await reviewList(leadC)).rows.some((r) => r.pitch.id === draft.id)).toBe(false);
    const p = await submitPitch(w.m1, draft.id, TODAY);
    const mine = await sharedPitches(memberC);
    expect(mine.map((x) => x.pitch.id)).toEqual([p.id]);
    expect(mine[0]!.mine.credits).toBe(1);
    expect((await notes(memberC.userId, "als Teilnehmer eingetragen")).length).toBe(1);
    expect(await relationTo(memberC, p)).toBe("MEMBER");
    expect(await myPitches(memberC)).toHaveLength(0);
    // Teilnehmer ändert, zieht zurück und entscheidet nicht
    await expect(savePitch(memberC, p.id, input(), TODAY)).rejects.toBeInstanceOf(NotFoundError);
    await expect(withdrawPitch(memberC, p.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(decidePitch(memberC, p.id, { decision: "APPROVE", credits: 2, memberCredits: mc([memberC, 1]) })).rejects.toBeInstanceOf(ForbiddenError);
    // Leitung des Teilnehmers: liest mit, entscheidet nicht
    const row = (await reviewList(leadC)).rows.find((r) => r.pitch.id === p.id)!;
    expect(row.relation).toBe("LEAD");
    expect(row.mayDecide).toBe(false);
    expect(row.members.map((m) => m.userId)).toEqual([memberC.userId]);
    await expect(decidePitch(leadC, p.id, { decision: "APPROVE", credits: 2, memberCredits: mc([memberC, 1]) })).rejects.toBeInstanceOf(ForbiddenError);
    // jemand ohne Bezug sieht nichts
    expect(await relationTo(w.wl, p)).toBe("NONE");
  });

  it("Grenze des Paten gilt je Teilnehmer: 2 + 1 + 0,5 + 5 gibt der Pate frei; 5,5 für eine Person nur die Geschäftsführung", async () => {
    const ole = await w.A((await w.mkUser("Ole Fünf")).id);
    const p = await submitted(w.m1, { effortDays: 2, ...team([w.m2, 1], [w.la, 0.5], [ole, 5]) });
    const row = (await reviewList(w.sponsor)).rows.find((r) => r.pitch.id === p.id)!;
    expect(row.mayDecide).toBe(true); // Summe 8,5 – aber niemand über 5
    // jeder Teilnehmer braucht eine Angabe; über 5 für eine Person darf der Pate nicht
    await expect(decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 2, memberCredits: mc([w.m2, 1]) })).rejects.toThrow(/für jeden Teilnehmer/);
    await expect(decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 2, memberCredits: mc([w.m2, 1], [w.la, 0.5], [ole, 5.5]) })).rejects.toBeInstanceOf(ForbiddenError);
    const ok = await decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 2, memberCredits: mc([w.m2, 1], [w.la, 0.5], [ole, 5]) });
    expect(ok.status).toBe("FREIGEGEBEN");
    expect((await membersOf([p.id])).map((m) => m.approvedCredits).sort()).toEqual([0.5, 1, 5]);
    expect((await notes(ole.userId, "Credit-Pitch freigegeben")).length).toBe(1);
    // 5,5 beantragt für eine Person: der Pate entscheidet gar nicht, auch nicht „mit 5“
    const big = await submitted(w.m1, { effortDays: 1, ...team([ole, 5.5]) });
    expect((await reviewList(w.sponsor)).rows.find((r) => r.pitch.id === big.id)!.mayDecide).toBe(false);
    await expect(decidePitch(w.sponsor, big.id, { decision: "APPROVE", credits: 1, memberCredits: mc([ole, 5]) })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await decidePitch(w.ceo, big.id, { decision: "APPROVE", credits: 1, memberCredits: mc([ole, 5.5]) })).status).toBe("FREIGEGEBEN");
  });

  it("der Pate als Teilnehmer entscheidet nicht mit – dann die Geschäftsführung", async () => {
    const p = await submitted(w.m1, { effortDays: 1, ...team([w.sponsor, 1]) });
    expect(await relationTo(w.sponsor, p)).toBe("MEMBER");
    expect((await reviewList(w.sponsor)).rows.some((r) => r.pitch.id === p.id)).toBe(false);
    expect(await deciderIds(w.ws, 1, [w.m1.userId, w.sponsor.userId])).not.toContain(w.sponsor.userId);
    await expect(decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 1, memberCredits: mc([w.sponsor, 1]) })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await decidePitch(w.ceo, p.id, { decision: "APPROVE", credits: 1, memberCredits: mc([w.sponsor, 1]) })).status).toBe("FREIGEGEBEN");
    await expect(createInMoco(w.sponsor, p.id, { client: fakeMoco().client, today: TODAY })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("Moco: ein Projekt mit der Summe, je Teilnehmer eine Zuordnung mit eigenem Budget; 0 Credits = keine Zuordnung; ohne Moco-Verknüpfung wird nichts angelegt", async () => {
    const nolink = await w.A((await w.mkUser("Nora Ohne", false)).id);
    const bad = await submitted(w.m1, { effortDays: 1, ...team([nolink, 1]) });
    await decidePitch(w.sponsor, bad.id, { decision: "APPROVE", credits: 1, memberCredits: mc([nolink, 1]) });
    const none = fakeMoco();
    await expect(createInMoco(w.sponsor, bad.id, { client: none.client, today: TODAY })).rejects.toThrow(/Nicht mit einem Moco-Nutzer verknüpft: Nora Ohne/);
    expect(none.calls).toHaveLength(0);

    const p = await submitted(w.m1, { effortDays: 2, ...team([w.m2, 1], [w.la, 0.5], [nolink, 3]) });
    // Nora wird mit 0 freigegeben: nimmt nicht teil, braucht keine Verknüpfung
    await decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 2, memberCredits: mc([w.m2, 1], [w.la, 0.5], [nolink, 0]) });
    const m = fakeMoco();
    const row = await createInMoco(w.sponsor, p.id, { client: m.client, today: TODAY });
    expect(row.status).toBe("ANGELEGT");
    expect(m.of("project")).toHaveLength(1);
    expect(m.of("project")[0]!.payload.budget).toBe(350);
    const contracts = m.of("contract").map((c) => [c.payload.user_id, c.payload.budget, c.payload.hourly_rate]);
    expect(contracts).toHaveLength(3);
    expect(contracts).toContainEqual([w.rows.m1.mocoUserId, 200, 12.5]);
    expect(contracts).toContainEqual([w.rows.m2.mocoUserId, 100, 12.5]);
    expect(contracts).toContainEqual([w.rows.la.mocoUserId, 50, 12.5]);
    const ms = await membersOf([p.id]);
    expect(ms.find((x) => x.userId === w.m2.userId)!.mocoContractId).not.toBeNull();
    expect(ms.find((x) => x.userId === nolink.userId)!.mocoContractId).toBeNull();
    expect(await sharedPitches(nolink)).toHaveLength(1 /* der andere, noch nicht angelegte Pitch */);
    expect((await notes(w.m2.userId, "du kannst buchen")).some((n) => n.title.includes(p.title))).toBe(true);
  });

  it("Deckel je Person: wer sein Budget ausschöpft, wird allein gesperrt; Credits zählen je Person erst nach der Abnahme und höchstens bis zum eigenen Deckel", async () => {
    const p0 = await submitted(w.m1, { effortDays: 2, ...team([w.m2, 1]) });
    await decidePitch(w.sponsor, p0.id, { decision: "APPROVE", credits: 2, memberCredits: mc([w.m2, 1]) });
    const m = fakeMoco();
    const p = await createInMoco(w.sponsor, p0.id, { client: m.client, today: TODAY });
    const member = (await membersOf([p.id]))[0]!;
    // m2 bucht 10 h auf einen Deckel von 8 h, m1 bucht 4 h von 16 h
    await book(w, { ...p, userId: w.m2.userId }, "2027-03", 10);
    await book(w, p, "2027-03", 4);
    const g = fakeMoco();
    const r = await runCreditGuard(w.ws, { client: g.client, today: "2027-03-20" });
    expect(r.gesperrt).toBeGreaterThanOrEqual(1);
    expect(g.of("contract.update").filter((c) => c.payload.projectId === p.mocoProjectId).map((c) => c.payload.contractId)).toEqual([member.mocoContractId]);
    expect((await membersOf([p.id]))[0]!.lockedAt).not.toBeNull();
    expect((await pitchOf(p.id)).lockedAt).toBeNull();
    expect((await notes(w.m2.userId, "Credit-Projekt ausgeschöpft")).some((n) => n.title.includes(p.title))).toBe(true);
    expect((await notes(w.m1.userId, "Credit-Projekt ausgeschöpft")).some((n) => n.title.includes(p.title))).toBe(false);
    // vor der Abnahme zählt nichts, der Deckel ist der eigene
    let c2 = (await myCredits(w.m2, "2027-06-15"))!.projects.find((x) => x.mocoProjectId === p.mocoProjectId)!;
    expect(c2).toMatchObject({ state: "OFFEN", cap: 1, credits: 0, locked: true });
    expect((await myCredits(w.m1, "2027-06-15"))!.projects.find((x) => x.mocoProjectId === p.mocoProjectId)).toMatchObject({ state: "OFFEN", cap: 2, locked: false });
    // Abnahme: je Teilnehmer eine Angabe, nicht über das Freigegebene, Teilabnahme mit Begründung
    await reportDone(w.m1, p.id, "Ergebnis liegt vor und ist vorgestellt (fiktiv).");
    await expect(acceptPitch(w.sponsor, p.id, { credits: 2 }, "2027-04-01")).rejects.toThrow(/für jeden Teilnehmer/);
    await expect(acceptPitch(w.sponsor, p.id, { credits: 2, memberCredits: mc([w.m2, 1.5]) }, "2027-04-01")).rejects.toThrow(/freigegebenen Credits eines Teilnehmers/);
    await expect(acceptPitch(w.sponsor, p.id, { credits: 2, memberCredits: mc([w.m2, 0.5]) }, "2027-04-01")).rejects.toThrow(/Teilabnahme/);
    await expect(acceptPitch(w.m2, p.id, { credits: 2, memberCredits: mc([w.m2, 1]) }, "2027-04-01")).rejects.toBeInstanceOf(ForbiddenError);
    const a = fakeMoco();
    const done = await acceptAndLock(w.sponsor, p.id, { credits: 2, memberCredits: mc([w.m2, 0.5]), note: "Teil von Max nur zur Hälfte fertig (fiktiv)." }, { client: a.client, today: "2027-04-01" });
    expect(done.pitch.status).toBe("ABGENOMMEN");
    expect(done.locked).toBe(true);
    // gesperrt wird jetzt auch die einreichende Person; m2 war es schon
    expect(a.of("contract.update").map((c) => c.payload.contractId)).toEqual([p.mocoContractId]);
    c2 = (await myCredits(w.m2, "2027-06-15"))!.projects.find((x) => x.mocoProjectId === p.mocoProjectId)!;
    expect(c2).toMatchObject({ state: "ZAEHLT", credits: 0.5 }); // gebucht 1,25 Tage, Deckel 1, abgenommen 0,5
    expect((await myCredits(w.m1, "2027-06-15"))!.projects.find((x) => x.mocoProjectId === p.mocoProjectId)).toMatchObject({ state: "ZAEHLT", credits: 0.5 }); // gebucht 4 h
    expect((await notes(w.m2.userId, "Credit-Projekt abgenommen")).some((n) => n.title.includes(p.title))).toBe(true);
  });

  it("aus der Blindprüfung: GF als Teilnehmer entscheidet nicht; später Eingetragene werden benachrichtigt; mit 0 freigegeben = eigene Nachricht; inaktive nur mit 0", async () => {
    const gf = await submitted(w.m1, { effortDays: 1, ...team([w.ceo, 1]) });
    expect(await relationTo(w.ceo, gf)).toBe("MEMBER");
    await expect(decidePitch(w.ceo, gf.id, { decision: "APPROVE", credits: 1, memberCredits: mc([w.ceo, 1]) })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createInMoco(w.m2, gf.id, { client: fakeMoco().client, today: TODAY })).rejects.toBeInstanceOf(NotFoundError);

    const late = await w.A((await w.mkUser("Lena Später")).id);
    const p = await submitted(w.m1, { effortDays: 1, ...team([w.m2, 1]) });
    await savePitch(w.m1, p.id, input({ title: p.title, effortDays: 1, ...team([w.m2, 1], [late, 2]) }), TODAY);
    expect((await notes(late.userId, "als Teilnehmer eingetragen")).filter((n) => n.title.includes(p.title))).toHaveLength(1);
    expect((await notes(w.m2.userId, "als Teilnehmer eingetragen")).filter((n) => n.title.includes(p.title))).toHaveLength(1); // nicht noch einmal
    // inaktiv geworden: nur mit 0
    await db.update(schema.users).set({ status: "INACTIVE" }).where(eq(schema.users.id, late.userId));
    await expect(decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 1, memberCredits: mc([w.m2, 1], [late, 2]) })).rejects.toThrow(/Nicht mehr aktiv: Lena Später/);
    await decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 1, memberCredits: mc([w.m2, 1], [late, 0]) });
    expect((await notes(late.userId, "freigegeben ohne dich")).filter((n) => n.title.includes(p.title))).toHaveLength(1);
    expect((await notes(w.m2.userId, "freigegeben ohne dich")).filter((n) => n.title.includes(p.title))).toHaveLength(0);
  });

  it("aus der Blindprüfung: Jahressumme je Person zählt auch Anteile als Teilnehmer; abgenommen ohne Angabe zählt nie unbegrenzt", async () => {
    const x = await w.A((await w.mkUser("Xaver Stück")).id), y = await w.A((await w.mkUser("Yara Stück")).id);
    await w.join(w.teams.tA.id, x.userId, "MITGLIED"); await w.join(w.teams.tA.id, y.userId, "MITGLIED");
    const a = await submitted(x, { effortDays: 5, ...team([y, 5]) });
    await decidePitch(w.sponsor, a.id, { decision: "APPROVE", credits: 5, memberCredits: mc([y, 5]) });
    const b = await submitted(y, { effortDays: 4, ...team([x, 3]) });
    const row = (await reviewList(w.sponsor)).rows.find((r) => r.pitch.id === b.id)!;
    expect(row).toMatchObject({ yearApproved: 5, yearPitches: 1 }); // Yara: 5 als Teilnehmerin bei Xaver
    expect(row.members[0]).toMatchObject({ userId: x.userId, yearApproved: 5, yearPitches: 1 });
    const fake = { ...(await pitchOf(a.id)), status: "ABGENOMMEN" };
    const share = sharesOf(fake, [{ ...(await membersOf([a.id]))[0]!, acceptedCredits: null }]).find((s) => s.memberId)!;
    expect(share.acceptedCredits).toBe(0);
  });

  it("aus der Blindprüfung: Moco – zweiter Anlauf übernimmt vorhandene Zuordnungen; derselbe Moco-Nutzer doppelt wird abgewiesen", async () => {
    const p = await submitted(w.m1, { effortDays: 1, ...team([w.m2, 1]) });
    await decidePitch(w.sponsor, p.id, { decision: "APPROVE", credits: 1, memberCredits: mc([w.m2, 1]) });
    // erster Anlauf: Projekt und Zuordnung der einreichenden Person entstehen, beim Teilnehmer bricht es ab – nachdem Moco ihn schon angelegt hat
    const first = fakeMoco();
    let n = 0;
    const orig = first.client!.createProjectContract;
    first.client!.createProjectContract = (async (pid: number, body: never) => { const c = await orig(pid, body); if (++n === 2) throw new Error("Verbindung abgebrochen"); return c; }) as never;
    await expect(createInMoco(w.sponsor, p.id, { client: first.client, today: TODAY })).rejects.toThrow(/abgebrochen/);
    const mid = await pitchOf(p.id);
    expect(mid.status).toBe("FREIGEGEBEN");
    expect(mid.mocoContractId).not.toBeNull();
    expect((await membersOf([p.id]))[0]!.mocoContractId).toBeNull();
    // zweiter Anlauf: Moco kennt die Zuordnung des Teilnehmers schon
    const second = fakeMoco();
    second.client!.project = (async () => ({ contracts: [{ id: 987654, user_id: w.rows.m2.mocoUserId }] })) as never;
    const done = await createInMoco(w.sponsor, p.id, { client: second.client, today: TODAY });
    expect(done.status).toBe("ANGELEGT");
    expect(second.of("contract")).toHaveLength(0);
    expect(second.of("project")).toHaveLength(0);
    expect((await membersOf([p.id]))[0]!.mocoContractId).toBe(987654);

    const twin = await w.mkUser("Zoe Zwilling");
    await db.update(schema.users).set({ mocoUserId: w.rows.m1.mocoUserId }).where(eq(schema.users.id, twin.id));
    const q = await submitted(w.m1, { effortDays: 1, ...team([await w.A(twin.id), 1]) });
    await decidePitch(w.sponsor, q.id, { decision: "APPROVE", credits: 1, memberCredits: { [twin.id]: 1 } });
    const none = fakeMoco();
    await expect(createInMoco(w.sponsor, q.id, { client: none.client, today: TODAY })).rejects.toThrow(/demselben Moco-Nutzer/);
    expect(none.calls).toHaveLength(0);
    await db.update(schema.users).set({ mocoUserId: null }).where(eq(schema.users.id, twin.id));
  });

  it("Migration 0089 legt die Teilnehmer-Tabelle an und löscht nichts", () => {
    const sql = read("src/db/migrations/0089_pitch_teilnehmer.sql");
    expect(sql).toMatch(/CREATE TABLE "credit_pitch_members"/);
    expect(sql).not.toMatch(/DROP /);
  });
});

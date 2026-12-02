import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { loadActor } from "@/modules/identity/actor";
import { ensureBackofficeTeam } from "@/modules/conversion/profile";
import { FixtureMocoClient, type MocoClient, type MocoTimeClient, type MocoUser } from "@/modules/moco/client";
import { runMocoSync } from "@/modules/moco/sync";
import { safeDecisions } from "@/modules/moco/auto";
import type { ImportItem, ItemFlags } from "@/modules/moco/import";
import { createOpportunity } from "@/modules/opportunities/service";
import { addCandidacy, changeCandidacyStatus, changePositionStatus, createPosition, selectCandidacy } from "@/modules/staffing/service";
import { board, confirmTimesheet, uploadTimesheet, editedEntries } from "@/modules/timesheets/service";
import { mayActAs, pickTask, bookTimesheet, chooseTask, giveFeedback, listFeedback, setBookingMode, syncMocoHours, unbookTimesheet } from "@/modules/timesheets/moco";
import { timesheetZip, withdrawTimesheet } from "@/modules/timesheets/service";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten.
const u = () => Math.random().toString(36).slice(2, 8);
let seq = 880000 + Math.floor(Math.random() * 10000);
const file = (name: string, text: string) => {
  const buf = Buffer.from(text, "utf8");
  return { name, type: "text/plain", size: buf.length, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
};
const sheet = (name: string, tag = "") => `Zeitnachweis für externe Mitarbeiter ${tag}
Name: ${name}
01.10.2026 Do 08:30 17:00 0:30 8,00 1,00 Konzeption
02.10.2026 Fr 09:00 17:00 0:30 7,50 0,94 Abstimmung
05.10.2026 Mo 08:00 16:30 0:30 8,00 1,00 Umsetzung
Arbeitszeit in Stunden 23,50`;

const prev = { mode: process.env.MOCO_MODE, write: process.env.MOCO_WRITE };
beforeAll(() => {
  process.env.MOCO_MODE = "fixture";
  process.env.MOCO_WRITE = "on";
  resetConfigCacheForTests();
  FixtureMocoClient.resetActivities();
});
afterAll(() => {
  process.env.MOCO_MODE = prev.mode ?? "off";
  process.env.MOCO_WRITE = prev.write ?? "off";
  resetConfigCacheForTests();
});

async function make(opts: { pilot?: boolean } = { pilot: true }) {
  const s = await ensureSeed();
  const david = await actorFor("david");
  const name = `Theo Takt ${u()} (fiktiv)`;
  const mocoUser = ++seq;
  const project = ++seq;
  const [cu] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `theo-${u()}@verve.example`, displayName: name, mocoUserId: mocoUser }).returning();
  const [bu] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `bo-${u()}@verve.example`, displayName: `Berta Buch ${u()} (fiktiv)` }).returning();
  const team = await ensureBackofficeTeam(s.workspaceId);
  await db.insert(schema.teamMembers).values({ teamId: team.id, userId: bu!.id, role: "MITGLIED" }).onConflictDoNothing();
  const opp = await createOpportunity(david, { setupId: s.setupId, title: `Moco-Pilot ${u()}`, needDescription: "Bedarf für den Pilot-Test, fiktiv.", kind: "VERVE_EXPERTE", ownerUserId: david.userId });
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
  if (opts.pilot) {
    const ws = await db.query.workspaces.findFirst({ where: eq(schema.workspaces.id, s.workspaceId) });
    const cur = ((ws?.settings ?? {}) as { timesheets?: { moco?: { pilot?: string[] } } }).timesheets?.moco?.pilot ?? [];
    await setBookingMode(backoffice, "PILOT", [...cur, cu!.id]);
  }
  return { e: { ...e, mocoProjectId: project }, name, consultant, backoffice, mocoUser, project };
}
const mine = (p: { mocoUser: number; project: number }) => FixtureMocoClient.activityRows.filter((a) => a.userId === p.mocoUser && a.projectId === p.project);

describe("e93 Timesheets buchen Moco (Pilot)", () => {
  it("Pilotperson: Bestätigen bucht jeden Tag in Moco, im Namen der Person", async () => {
    const p = await make();
    const up = await uploadTimesheet(p.consultant, { engagementId: p.e.id }, file("okt.txt", sheet(p.name)));
    const ts = await confirmTimesheet(p.consultant, { id: up.ts.id, hours: "" });
    expect(ts.mocoState).toBe("GEBUCHT");
    expect(ts.mocoActivities).toHaveLength(3);
    expect(Number(ts.mocoHours)).toBe(23.5);
    expect(mine(p).map((a) => [a.date, a.hours])).toEqual([["2026-10-01", 8], ["2026-10-02", 7.5], ["2026-10-05", 8]]);
    // erneut buchen ersetzt nur die eigenen Einträge – nichts doppelt
    const again = await bookTimesheet(p.consultant, ts.id);
    expect(again.mocoState).toBe("GEBUCHT");
    expect(mine(p)).toHaveLength(3);
  });

  it("Hinweis auf falschen Einsatz: nicht automatisch buchen, Backoffice nach Prüfung", async () => {
    const p = await make();
    const up = await uploadTimesheet(p.consultant, { engagementId: p.e.id }, file("okt.txt", sheet("Ganz Anders (fiktiv)", "x")));
    const ts = await confirmTimesheet(p.consultant, { id: up.ts.id });
    expect(ts.mocoState).toBe("FEHLER");
    expect(ts.mocoError).toMatch(/^Nicht gebucht:/);
    expect(mine(p)).toHaveLength(0);
    expect((await bookTimesheet(p.consultant, ts.id, { checked: true })).mocoState).toBe("FEHLER");
    expect((await bookTimesheet(p.backoffice, ts.id, { checked: true })).mocoState).toBe("GEBUCHT");
  });

  it("Laufzeit am Einsatz korrigiert: der Hinweis fällt beim erneuten Buchen weg", async () => {
    const p = await make();
    await db.update(schema.engagements).set({ plannedStart: null, actualStart: "2026-11-10" }).where(eq(schema.engagements.id, p.e.id));
    const up = await uploadTimesheet(p.consultant, { engagementId: p.e.id, month: "2026-10" }, file("okt.txt", sheet(p.name, "l")));
    const ts = await confirmTimesheet(p.consultant, { id: up.ts.id });
    expect(ts.mocoState).toBe("FEHLER");
    await db.update(schema.engagements).set({ plannedStart: "2026-01-01", actualStart: "2026-01-01" }).where(eq(schema.engagements.id, p.e.id));
    const again = await bookTimesheet(p.consultant, ts.id);
    expect(again.mocoState).toBe("GEBUCHT");
    expect(again.checks.some((c) => /außerhalb der Laufzeit/.test(c.text))).toBe(false);
  });

  it("Leistung: bisher gebuchte vor Nachname vor einziger; Berater darf selbst wählen", async () => {
    const client = new FixtureMocoClient("./tests/fixtures/moco");
    const tasks = [{ id: 11, name: "Koordination – Muster", billable: true }, { id: 12, name: "Koordination – Takt", billable: true }];
    expect((await pickTask(client, tasks, { projectId: 424242, userId: 777001, personName: "Tina Takt (fiktiv)", title: "x", month: "2026-10" }))?.id).toBe(12);
    FixtureMocoClient.addActivity({ date: "2026-08-03", hours: 8, description: "früher", billed: false, locked: false, projectId: 424242, taskId: 11, userId: 777001 });
    expect((await pickTask(client, tasks, { projectId: 424242, userId: 777001, personName: "Tina Takt (fiktiv)", title: "x", month: "2026-10" }))?.id).toBe(11);
    expect(await pickTask(client, tasks, { projectId: 424243, userId: 777002, personName: "Ohne Treffer", title: "x", month: "2026-10" })).toBeNull();
    const p = await make();
    FixtureMocoClient.taskRows.set(p.project, [{ id: 21, name: "A", active: true, billable: true }, { id: 22, name: "B", active: true, billable: true }]);
    const up = await uploadTimesheet(p.consultant, { engagementId: p.e.id }, file("okt.txt", sheet(p.name, "task")));
    const ts = await confirmTimesheet(p.consultant, { id: up.ts.id });
    expect(ts.mocoTasks).toHaveLength(2);
    expect((await chooseTask(p.consultant, ts.id, 22)).mocoState).toBe("GEBUCHT");
  });

  it("nie im Namen der Geschäftsführung – außer sie löst es selbst aus", async () => {
    const p = await make();
    await db.insert(schema.roleAssignments).values({ workspaceId: p.e.workspaceId, userId: p.consultant.userId, role: "CEO", scope: "WORKSPACE" });
    const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, p.e.id) }))!;
    expect((await mayActAs(p.backoffice, e)).ok).toBe(false);
    expect((await mayActAs(p.consultant, e)).ok).toBe(true);
    await db.delete(schema.roleAssignments).where(eq(schema.roleAssignments.userId, p.consultant.userId));
  });

  it("falsch gebucht: Moco-Buchung entfernen, dann zurückziehen", async () => {
    const p = await make();
    const up = await uploadTimesheet(p.consultant, { engagementId: p.e.id }, file("okt.txt", sheet(p.name, "w")));
    const ts = await confirmTimesheet(p.consultant, { id: up.ts.id });
    expect(mine(p)).toHaveLength(3);
    await expect(withdrawTimesheet(p.consultant, ts.id)).rejects.toThrow(/Moco gebucht/);
    const u2 = await unbookTimesheet(p.consultant, ts.id);
    expect(u2.mocoActivities).toHaveLength(0);
    expect(mine(p)).toHaveLength(0);
    await withdrawTimesheet(p.consultant, ts.id);
  });

  it("Tageswerte korrigieren bucht um", async () => {
    const p = await make();
    const up = await uploadTimesheet(p.consultant, { engagementId: p.e.id }, file("okt.txt", sheet(p.name, "k")));
    await confirmTimesheet(p.consultant, { id: up.ts.id });
    const ts = await confirmTimesheet(p.consultant, { id: up.ts.id, "day.2026-10-02": "0", "day.2026-10-05": "6,5", "newDate.0": "2026-10-07", "newHours.0": "4" });
    expect(Number(ts.confirmedHours)).toBe(18.5);
    expect(ts.mocoState).toBe("GEBUCHT");
    expect(mine(p).map((a) => [a.date, a.hours]).sort()).toEqual([["2026-10-01", 8], ["2026-10-05", 6.5], ["2026-10-07", 4]]);
    expect(() => editedEntries([], { "newDate.0": "", "newHours.0": "5" })).toThrow(ValidationError);
  });

  it("nicht im Pilot: kein Buchen; fremde Einträge: nicht doppelt buchen", async () => {
    const off = await make({ pilot: false });
    const up = await uploadTimesheet(off.consultant, { engagementId: off.e.id }, file("okt.txt", sheet(off.name, "n")));
    const ts = await confirmTimesheet(off.consultant, { id: up.ts.id });
    expect(ts.mocoState).toBeNull();
    expect(mine(off)).toHaveLength(0);

    const p = await make();
    FixtureMocoClient.addActivity({ date: "2026-10-01", hours: 8, description: "über den Assistenten", billed: false, locked: false, projectId: p.project, taskId: 1, userId: p.mocoUser });
    const up2 = await uploadTimesheet(p.consultant, { engagementId: p.e.id }, file("okt.txt", sheet(p.name, "f")));
    const t2 = await confirmTimesheet(p.consultant, { id: up2.ts.id });
    expect(t2.mocoState).toBe("KONFLIKT");
    expect(mine(p)).toHaveLength(1);
    await expect(bookTimesheet(p.consultant, t2.id, { accept: true })).rejects.toBeInstanceOf(ForbiddenError);
    const acc = await bookTimesheet(p.backoffice, t2.id, { accept: true });
    expect(acc.mocoState).toBe("VORHANDEN");
    expect(mine(p)).toHaveLength(1);
  });

  it("gleiche Summe schon in Moco → gilt als gebucht", async () => {
    const p = await make();
    for (const [d, h] of [["2026-10-01", 8], ["2026-10-02", 7.5], ["2026-10-05", 8]] as const) FixtureMocoClient.addActivity({ date: d, hours: h, description: "Assistent", billed: false, locked: false, projectId: p.project, taskId: 1, userId: p.mocoUser });
    const up = await uploadTimesheet(p.consultant, { engagementId: p.e.id }, file("okt.txt", sheet(p.name, "g")));
    const ts = await confirmTimesheet(p.consultant, { id: up.ts.id });
    expect(ts.mocoState).toBe("VORHANDEN");
    expect(mine(p)).toHaveLength(3);
  });

  it("mehrere Leistungen: Backoffice wählt einmal; gesperrter Tag: Fehler, danach sauber nachbuchen", async () => {
    const p = await make();
    FixtureMocoClient.taskRows.set(p.project, [{ id: 1, name: "Beratung", active: true, billable: true }, { id: 2, name: "Reisezeit", active: true, billable: true }]);
    FixtureMocoClient.failDates.add("2026-10-05");
    const up = await uploadTimesheet(p.consultant, { engagementId: p.e.id }, file("okt.txt", sheet(p.name, "t")));
    const ts = await confirmTimesheet(p.consultant, { id: up.ts.id });
    expect(ts.mocoState).toBe("FEHLER");
    expect(ts.mocoTasks).toHaveLength(2);
    await expect(chooseTask(await actorFor("david"), ts.id, 1)).rejects.toBeInstanceOf(ForbiddenError);
    const t2 = await chooseTask(p.backoffice, ts.id, 1);
    expect(t2.mocoState).toBe("FEHLER");
    expect(t2.mocoActivities).toHaveLength(2);
    FixtureMocoClient.failDates.delete("2026-10-05");
    const t3 = await bookTimesheet(p.consultant, ts.id);
    expect(t3.mocoState).toBe("GEBUCHT");
    expect(mine(p).map((a) => a.taskId)).toEqual([1, 1, 1]);
  });

  it("Tagesabgleich: Stunden je Einsatz aus Moco in der Monatstafel", async () => {
    const p = await make();
    FixtureMocoClient.addActivity({ date: "2026-10-12", hours: 6, description: "von Hand", billed: false, locked: false, projectId: p.project, taskId: 1, userId: p.mocoUser });
    FixtureMocoClient.addActivity({ date: "2026-10-13", hours: 2, description: "anderes Projekt", billed: false, locked: false, projectId: p.project + 1, taskId: 1, userId: p.mocoUser });
    const r = await syncMocoHours(p.e.workspaceId, {}, "2026-11-15");
    expect(r.einsaetze).toBeGreaterThan(0);
    const row = (await board(p.backoffice, "2026-10")).rows.find((x) => x.engagementId === p.e.id)!;
    expect(row.mocoMonth).toBe(6);
    expect(row.booking).toBe(true);
  });

  it("Rückmeldungen und Pilot-Steuerung", async () => {
    const p = await make();
    await expect(giveFeedback(p.consultant, { verdict: "FEHLER", note: "" })).rejects.toBeInstanceOf(ValidationError);
    await giveFeedback(p.consultant, { verdict: "FEHLER", note: "Der 2.10. fehlt in Moco (fiktiv)." });
    await expect(listFeedback(p.consultant)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await listFeedback(p.backoffice)).some((f) => f.note.includes("2.10."))).toBe(true);
    const n = await db.query.notifications.findFirst({ where: and(eq(schema.notifications.userId, p.backoffice.userId), eq(schema.notifications.link, "/abrechnung/pilot")) });
    expect(n).toBeTruthy();
    await expect(setBookingMode(await actorFor("david"), "ALLE", [])).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("e93 Moco-Tagesabgleich", () => {
  const client = (users: MocoUser[]): MocoClient & MocoTimeClient => {
    const base = new FixtureMocoClient("./tests/fixtures/moco");
    return { kind: "fixture", users: async () => users, companies: async () => [], projectGroups: async () => [], projects: async () => [], project: async () => null, dealCategories: async () => [], deals: async () => [], createDeal: (x) => base.createDeal(x), updateProjectFinishDate: (a, b) => base.updateProjectFinishDate(a, b), activities: (x) => base.activities(x), projectTasks: (x) => base.projectTasks(x), createActivity: (a, b) => base.createActivity(a, b), deleteActivity: (a, b) => base.deleteActivity(a, b) };
  };

  it("Team und Teamleitung aus Moco nachziehen; Teamwechsel beendet die alte Mitgliedschaft, von Hand gesetzte Leitung bleibt", async () => {
    const s = await ensureSeed();
    const mocoId = ++seq;
    const unitA = ++seq;
    const unitB = ++seq;
    const email = `tina-${u()}@verve.example`;
    const [usr] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email, displayName: "Tina Team (fiktiv)", mocoUserId: mocoId }).returning();
    const mu = (unit: number, lead: boolean): MocoUser => ({ id: mocoId, firstname: "Tina", lastname: "Team (fiktiv)", email, active: true, external: false, unit: { id: unit, name: `Team ${unit} (fiktiv)` }, role: lead ? { id: 1, name: "Teamleiter" } : { id: 2, name: "Berater" } });
    await runMocoSync({ client: client([mu(unitA, false)]), full: true, workspaceId: s.workspaceId });
    const teamA = (await db.query.teams.findFirst({ where: eq(schema.teams.mocoUnitId, unitA) }))!;
    expect(teamA).toBeTruthy();
    expect((await db.query.teamMembers.findFirst({ where: and(eq(schema.teamMembers.teamId, teamA.id), eq(schema.teamMembers.userId, usr!.id)) }))?.role).toBe("MITGLIED");
    await runMocoSync({ client: client([mu(unitB, true)]), full: true, workspaceId: s.workspaceId });
    const teamB = (await db.query.teams.findFirst({ where: eq(schema.teams.mocoUnitId, unitB) }))!;
    expect((await db.query.teamMembers.findFirst({ where: and(eq(schema.teamMembers.teamId, teamB.id), eq(schema.teamMembers.userId, usr!.id)) }))?.role).toBe("LEITUNG");
    expect(await db.query.teamMembers.findFirst({ where: and(eq(schema.teamMembers.teamId, teamA.id), eq(schema.teamMembers.userId, usr!.id)) })).toBeUndefined();
    // von Hand gesetzte Leitung im Team A bleibt beim nächsten Lauf stehen
    await db.insert(schema.teamMembers).values({ teamId: teamA.id, userId: usr!.id, role: "LEITUNG" });
    await runMocoSync({ client: client([mu(unitB, true)]), full: true, workspaceId: s.workspaceId });
    expect((await db.query.teamMembers.findFirst({ where: and(eq(schema.teamMembers.teamId, teamA.id), eq(schema.teamMembers.userId, usr!.id)) }))?.role).toBe("LEITUNG");
  });

  it("automatische Übernahme nur bei Eindeutigem", () => {
    const base = { proposal: "NEW" as const, targetId: null, targetLabel: null, candidates: [] };
    const items: (ImportItem & ItemFlags)[] = [
      { ...base, key: "person:1", type: "PERSON", mocoId: 1, name: "Neu Person (fiktiv)", email: "n@verve.example", personKind: "NUTZER", teamlead: false, unit: null, note: "neuer Zugang (Rolle Kontaktpate)" },
      { ...base, key: "person:2", type: "PERSON", mocoId: 2, name: "Name Treffer (fiktiv)", email: null, personKind: "FREELANCER", teamlead: false, unit: null, proposal: "LINK", targetId: "f2", note: "Namenstreffer – bitte prüfen" },
      { ...base, key: "team:9", type: "TEAM", mocoId: 9, name: "Team Neu", memberMocoIds: [1], leadMocoIds: [], note: "" },
      { ...base, key: "kunde:5", type: "KUNDE", mocoId: 5, name: "Kunde (fiktiv)", proposal: "LINK", targetId: "a5", note: "bereits verknüpft", unchanged: true },
      { ...base, key: "kunde:6", type: "KUNDE", mocoId: 6, name: "Ähnlich (fiktiv)", proposal: "LINK", targetId: "a6", note: "Namensähnlichkeit 70 %" },
      { ...base, key: "setup:50", type: "SETUP", mocoId: 50, companyMocoId: 5, name: "Bereich", principalMocoId: null, proposal: "LINK", targetId: "s50", note: "bereits verknüpft", unchanged: true },
      { ...base, key: "einsatz:100", type: "EINSATZ", mocoProjectId: 1, mocoContractId: 100, projectName: "P", companyMocoId: 5, setupKey: "setup:50", personMocoId: 1, personName: "Neu Person", personKind: "NUTZER", start: "2026-10-01", end: null, hourlyRate: null, note: "neuer Einsatz (aktiv)" },
      { ...base, key: "einsatz:101", type: "EINSATZ", mocoProjectId: 1, mocoContractId: 101, projectName: "P", companyMocoId: 5, setupKey: "setup:50", personMocoId: 2, personName: "Name Treffer", personKind: "FREELANCER", start: "2026-10-01", end: null, hourlyRate: null, note: "neuer Einsatz (aktiv)" },
      { ...base, key: "einsatz:102", type: "EINSATZ", mocoProjectId: 2, mocoContractId: 102, projectName: "Q", companyMocoId: 6, setupKey: "setup:60", personMocoId: 1, personName: "Neu Person", personKind: "NUTZER", start: "2026-10-01", end: null, hourlyRate: null, note: "neuer Einsatz (aktiv)" },
    ];
    const { decisions, safe } = safeDecisions(items, () => false);
    expect(safe.sort()).toEqual(["einsatz:100", "person:1", "team:9"]);
    expect(decisions["person:2"]?.action).toBe("SKIP");
    expect(decisions["kunde:6"]?.action).toBe("SKIP");
    expect(decisions["einsatz:101"]?.action).toBe("SKIP");
    expect(decisions["einsatz:102"]?.action).toBe("SKIP");
    // läuft beim Kunden schon ein Einsatz derselben Person → prüfen lassen
    expect(safeDecisions(items, () => true).safe).not.toContain("einsatz:100");
  });
});

describe("e112 Timesheets aus der Übersicht herunterladen", () => {
  it("ZIP mit Ordner je Kunde, nur Backoffice; Kunde und Filter grenzen ein", async () => {
    const p = await make({ pilot: false });
    await uploadTimesheet(p.consultant, { engagementId: p.e.id, month: "2026-10" }, file("okt-zip.txt", sheet(p.name, "zip")));
    const z = await timesheetZip(p.backoffice, "2026-10", { accountId: p.e.accountId });
    expect(z.fileName).toMatch(/^Timesheets_2026-10_.+\.zip$/);
    const JSZip = (await import("jszip")).default;
    const names = Object.keys((await JSZip.loadAsync(z.data)).files).filter((n) => !n.endsWith("/"));
    expect(names.some((n) => n.includes("Theo Takt") && n.endsWith(".txt"))).toBe(true);
    expect(names.every((n) => n.includes("/2026-10_"))).toBe(true);
    await expect(timesheetZip(p.consultant, "2026-10")).rejects.toThrow();
    await expect(timesheetZip(p.backoffice, "2026-10", { accountId: p.e.accountId, filter: "fehlt" })).rejects.toThrow(/Timesheets/);
  });
});

describe("e113 Abgerechnet aus Moco übernehmen", () => {
  it("Rechnung zum Projekt mit Leistungszeitraum → abgerechnet mit Rechnungsnummer; von Hand zurückgenommen bleibt zurückgenommen", async () => {
    const p = await make({ pilot: false });
    const up = await uploadTimesheet(p.consultant, { engagementId: p.e.id, month: "2026-10" }, file("okt-re.txt", sheet(p.name, "re")));
    await confirmTimesheet(p.consultant, { id: up.ts.id });
    FixtureMocoClient.invoiceRows.push({ id: 7001, identifier: `RE-${u()}`, title: "Beratung Oktober", date: "2026-11-04", status: "sent", projectId: p.project, servicePeriodFrom: "2026-10-01", servicePeriodTo: "2026-10-31", netTotal: 3000 });
    FixtureMocoClient.invoiceRows.push({ id: 7002, identifier: "RE-ANDERES", title: "anderes Projekt", date: "2026-11-04", status: "sent", projectId: p.project + 1, servicePeriodFrom: "2026-10-01", servicePeriodTo: "2026-10-31", netTotal: 1 });
    const r = await syncMocoHours(p.e.workspaceId, { client: new FixtureMocoClient("tests/fixtures/moco") }, "2026-11-20");
    expect(r.abgerechnet).toBeGreaterThanOrEqual(1);
    let ts = (await db.query.timesheets.findFirst({ where: eq(schema.timesheets.id, up.ts.id) }))!;
    expect(ts.billedAt?.toISOString().slice(0, 10)).toBe("2026-11-04");
    expect(ts.billedRef).toMatch(/^Rechnung RE-/);
    expect(ts.billedMocoInvoiceId).toBe(7001);
    const { markTimesheet } = await import("@/modules/timesheets/service");
    await markTimesheet(p.backoffice, { id: ts.id, what: "BILLED", undo: "1" });
    await syncMocoHours(p.e.workspaceId, { client: new FixtureMocoClient("tests/fixtures/moco") }, "2026-11-20");
    ts = (await db.query.timesheets.findFirst({ where: eq(schema.timesheets.id, up.ts.id) }))!;
    expect(ts.billedAt).toBeNull();
  });

  it("ohne Leserecht für Rechnungen: alle Zeiteinträge in Moco abgerechnet → abgerechnet; Hinweis zum Recht", async () => {
    const p = await make({ pilot: false });
    const up = await uploadTimesheet(p.consultant, { engagementId: p.e.id, month: "2026-10" }, file("okt-bill.txt", sheet(p.name, "bill")));
    await confirmTimesheet(p.consultant, { id: up.ts.id });
    for (const d of ["2026-10-01", "2026-10-02"]) FixtureMocoClient.addActivity({ date: d, hours: 8, description: "Beratung", billed: true, locked: true, projectId: p.project, taskId: 1, userId: p.mocoUser });
    const fx = new FixtureMocoClient("tests/fixtures/moco");
    const client = Object.assign(Object.create(fx) as FixtureMocoClient, { invoices: async () => { throw new Error("Moco invoices: HTTP 403"); } });
    await syncMocoHours(p.e.workspaceId, { client }, "2026-11-20");
    const ts = (await db.query.timesheets.findFirst({ where: eq(schema.timesheets.id, up.ts.id) }))!;
    expect(ts.billedRef).toBe("Stunden in Moco abgerechnet");
    expect(ts.billedAt).not.toBeNull();
    const { loadTsSettings } = await import("@/modules/timesheets/service");
    expect((await loadTsSettings(p.e.workspaceId)).invoices?.note).toMatch(/keine Rechnungen lesen/);
    // teilweise abgerechnet zählt nicht
    const q = await make({ pilot: false });
    const up2 = await uploadTimesheet(q.consultant, { engagementId: q.e.id, month: "2026-10" }, file("okt-teil.txt", sheet(q.name, "teil")));
    await confirmTimesheet(q.consultant, { id: up2.ts.id });
    FixtureMocoClient.addActivity({ date: "2026-10-01", hours: 8, description: "x", billed: true, locked: true, projectId: q.project, taskId: 1, userId: q.mocoUser });
    FixtureMocoClient.addActivity({ date: "2026-10-02", hours: 8, description: "y", billed: false, locked: false, projectId: q.project, taskId: 1, userId: q.mocoUser });
    await syncMocoHours(q.e.workspaceId, { client }, "2026-11-20");
    expect((await db.query.timesheets.findFirst({ where: eq(schema.timesheets.id, up2.ts.id) }))!.billedAt).toBeNull();
  });
});

describe("e120 Stundensatz aus Moco bei Abrechnung „nach Leistung“", () => {
  it("Satz der Leistung statt Vorgabewert; mehrere Sätze → gebuchte Leistung, sonst leer", async () => {
    const { mocoVkRate } = await import("@/modules/moco/import");
    const tasks = [{ id: 1, name: "Beratung", budget: null, hourlyRate: 137.5, active: true, billable: true }, { id: 2, name: "Intern", budget: null, hourlyRate: 0, active: true, billable: false }];
    expect(mocoVkRate({ hourly_rate: 100, billing_variant: "task", tasks }, { hourly_rate: 100 }).rate).toBe(137.5);
    const two = [...tasks, { id: 3, name: "Senior", budget: null, hourlyRate: 160, active: true, billable: true }];
    expect(mocoVkRate({ hourly_rate: 100, billing_variant: "task", tasks: two }, { hourly_rate: 100 }).rate).toBeNull();
    expect(mocoVkRate({ hourly_rate: 100, billing_variant: "task", tasks: two }, { hourly_rate: 100 }, [3]).rate).toBe(160);
    expect(mocoVkRate({ hourly_rate: 100, billing_variant: "user", tasks }, { hourly_rate: 120 }).rate).toBe(120);
    expect(mocoVkRate({ hourly_rate: 110, billing_variant: "project", tasks }, { hourly_rate: 120 }).rate).toBe(110);
  });

  it("Accountmeister führt: reiner Moco-Import wird aus Moco korrigiert, eigene Konditionen nur verglichen, Bestellung ergänzt", async () => {
    const { checkImportedRates } = await import("@/modules/moco/sync");
    const per = async (id: string) => (await db.query.engagementPeriods.findMany({ where: eq(schema.engagementPeriods.engagementId, id) }));
    const proj = (x: { project: number; mocoUser: number }, tasks: { id: number; name: string; budget: null; hourlyRate: number; active: boolean; billable: boolean }[]) => ({ id: x.project, identifier: null, name: `Projekt ${x.project} (fiktiv)`, active: true, billable: true, start_date: null, finish_date: null, hourly_rate: 100, currency: "EUR", customer: null, leader: null, project_group: null, deal: null, tags: [], contracts: [{ id: x.project + 5, user_id: x.mocoUser, firstname: "T", lastname: "T", billable: true, active: true, budget: null, hourly_rate: 100 }], billing_variant: "task" as const, tasks });
    const one = [{ id: 11, name: "Beratung", budget: null, hourlyRate: 131.25, active: true, billable: true }];
    const setup = async (imported: boolean) => {
      const x = await make({ pilot: false });
      await db.update(schema.engagementPeriods).set({ vk: "100", rateUnit: "STUNDE", source: "Auswahl (Kandidatur/Position)", validFrom: "2026-01-01" }).where(eq(schema.engagementPeriods.engagementId, x.e.id));
      await db.update(schema.engagements).set({ mocoContractId: x.project + 5, plannedStart: "2026-01-01", actualStart: "2026-01-01" }).where(eq(schema.engagements.id, x.e.id));
      if (imported) await db.insert(schema.auditEvents).values({ workspaceId: x.e.workspaceId, actorUserId: null, action: "engagement.moco_imported", objectType: "ENGAGEMENT", objectId: x.e.id, changes: {} });
      return x;
    };
    // a) reiner Import, Vorgabewert 100 → Satz der Leistung
    const a = await setup(true);
    let r = await checkImportedRates(a.e.workspaceId, [proj(a, one)] as never, {} as never);
    expect(r.gruende["aus Moco korrigiert"]).toBeGreaterThanOrEqual(1);
    expect(Number((await per(a.e.id))[0]!.vk)).toBe(131.25);
    // b) von Hand gepflegte Konditionen → nie überschreiben, nur vergleichen; die Tabelle nennt die Abweichung
    const b = await setup(false);
    await db.update(schema.engagementPeriods).set({ source: "Schnellkorrektur" }).where(eq(schema.engagementPeriods.engagementId, b.e.id));
    r = await checkImportedRates(b.e.workspaceId, [proj(b, one)] as never, {} as never);
    expect(Number((await per(b.e.id))[0]!.vk)).toBe(100);
    expect(r.rows?.find((x) => x.engagementId === b.e.id)).toMatchObject({ am: 800, moco: 1050, result: "Abweichung – Accountmeister gilt, Moco prüfen" });
    // e125: von Hand bestätigt → Moco-Satz übernehmen; danach stimmt es, und ein neuer Lauf lässt es stehen
    r = await checkImportedRates(b.e.workspaceId, [proj(b, one)] as never, {} as never, { adopt: new Set([b.e.id]), actorUserId: b.backoffice.userId });
    expect(r.rows?.find((x) => x.engagementId === b.e.id)?.result).toBe("aus Moco übernommen");
    expect([Number((await per(b.e.id))[0]!.vk), (await per(b.e.id))[0]!.source]).toEqual([131.25, "Moco übernommen"]);
    r = await checkImportedRates(b.e.workspaceId, [proj(b, one)] as never, {} as never);
    expect(r.rows?.find((x) => x.engagementId === b.e.id)?.result).toBe("stimmt mit Moco überein");
    // b2) besetzt ohne Bestellung und ohne Pflege (auch ohne Import-Protokoll) → es gilt der Satz, mit dem Moco abrechnet
    const b2 = await setup(false);
    r = await checkImportedRates(b2.e.workspaceId, [proj(b2, one)] as never, {} as never);
    expect(Number((await per(b2.e.id))[0]!.vk)).toBe(131.25);
    expect(r.rows?.find((x) => x.engagementId === b2.e.id)?.result).toBe("aus Moco korrigiert");
    // c) Bestellung am Einsatz, Satz fehlt in den Konditionen → ab Start ergänzt; laufender Satz bleibt bis dahin
    const c = await setup(true);
    await db.insert(schema.orderCases).values({ workspaceId: c.e.workspaceId, number: `VG-T-${u()}`, channel: "DIREKT", status: "BEAUFTRAGT", engagementId: c.e.id, dailyRate: "1080", startDate: "2099-01-01", endDate: "2099-06-30", orderNumber: `PO-${u()}`, createdBy: c.backoffice.userId });
    r = await checkImportedRates(c.e.workspaceId, [proj(c, one)] as never, {} as never);
    const rows = await per(c.e.id);
    expect(rows.map((x) => [x.validFrom, Number(x.vk), x.rateUnit]).sort()).toEqual([["2026-01-01", 100, "STUNDE"], ["2099-01-01", 1080, "TAG"]]);
    const { periodOn, nextRate, vkDayOf } = await import("@/modules/engagements/service");
    expect(vkDayOf(periodOn(rows, "2026-12-02"))).toBe(800);
    expect(nextRate(rows, "2026-12-02")).toEqual({ from: "2099-01-01", vkDay: 1080 });
    // wiederholt: nichts doppelt
    await checkImportedRates(c.e.workspaceId, [proj(c, one)] as never, {} as never);
    expect((await per(c.e.id)).length).toBe(2);
  });
});

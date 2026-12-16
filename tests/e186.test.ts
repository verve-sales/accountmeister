import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { loadActor, type Actor } from "@/modules/identity/actor";
import { consultantHome, monthGrid, myCalendar, shiftMonth } from "@/modules/overview/consultant";
import { creditOutlook, type PersonCredits } from "@/modules/teamlead/revenue";
import { workdayAfter } from "@/modules/timesheets/service";
import { resetConfigCacheForTests } from "@/lib/config";
import { createOpportunity } from "@/modules/opportunities/service";
import { quickFill } from "@/modules/staffing/service";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten.
const root = path.resolve(__dirname, "..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const u = () => Math.random().toString(36).slice(2, 8);
const credits = (over: Partial<PersonCredits> = {}): PersonCredits => ({ year: "2027", total: 60, faktura: 58, fakturaHours: 464, internal: 2, projects: [], pct: 33, goal: 180, entry: null, through: "2027-06", byMonth: [], ...over });

describe("e186 Credit-Ausblick", () => {
  it("Soll bis heute ist das Jahresziel anteilig nach Tagen; der Abstand hat ein Vorzeichen", () => {
    const o = creditOutlook(credits(), "2027-07-02")!;
    expect(o.target).toBe(90.2);
    expect(o.gap).toBe(-30.2);
    expect(o.toGo).toBe(120);
    const ahead = creditOutlook(credits({ total: 100 }), "2027-07-02")!;
    expect(ahead.gap).toBeGreaterThan(0);
  });

  it("Hochrechnung bei gleichem Tempo – im Januar noch keine", () => {
    expect(creditOutlook(credits({ total: 10 }), "2027-01-20")!.forecast).toBeNull();
    expect(creditOutlook(credits({ total: 90 }), "2027-07-02")!.forecast).toBe(179.5);
  });

  it("in Arbeit: gebuchte Tage freigegebener, noch nicht abgenommener Projekte – höchstens bis zum Deckel", () => {
    const p = (state: "OFFEN" | "ZAEHLT", days: number, cap: number | null) => ({ mocoProjectId: 1, name: "x", hours: days * 8, days, budget: null, cap, credits: 0, capped: false, state, rest: null, locked: false, pitchId: null });
    const o = creditOutlook(credits({ projects: [p("OFFEN", 2.5, 4), p("OFFEN", 9, 5), p("ZAEHLT", 3, 3)] }), "2027-07-02")!;
    expect(o.pending).toBe(7.5);
  });

  it("für ein anderes Jahr (Vorjahressicht) gibt es keinen Ausblick; am Ziel ist nichts mehr offen", () => {
    expect(creditOutlook(credits({ year: "2026" }), "2027-01-10")).toBeNull();
    expect(creditOutlook(credits({ total: 190 }), "2027-12-31")!.toGo).toBe(0);
  });
});

describe("e186 Kalender", () => {
  it("das Monatsraster beginnt am Montag und enthält nur ganze Wochen", () => {
    const g = monthGrid("2027-02", "2027-02-10", []);
    expect(g[0]![0]!.date).toBe("2027-02-01");
    expect(g).toHaveLength(4);
    const dez = monthGrid("2026-12", "2026-12-16", []);
    expect(dez[0]![0]!.date).toBe("2026-11-30");
    expect(dez.at(-1)!.at(-1)!.date).toBe("2027-01-03");
    expect(dez.every((w) => w.length === 7)).toBe(true);
  });

  it("heute, Tage außerhalb des Monats, Wochenenden und Feiertage sind gekennzeichnet", () => {
    const g = monthGrid("2026-12", "2026-12-16", []).flat();
    expect(g.find((c) => c.date === "2026-12-16")).toMatchObject({ today: true, inMonth: true, free: false });
    expect(g.find((c) => c.date === "2026-11-30")!.inMonth).toBe(false);
    expect(g.find((c) => c.date === "2026-12-19")!.free).toBe(true);
    expect(g.find((c) => c.date === "2026-12-25")!.free).toBe(true);
    expect(g.find((c) => c.date === "2027-01-01")!.free).toBe(true);
  });

  it("Termine stehen an ihrem Tag", () => {
    const g = monthGrid("2026-12", "2026-12-16", [{ date: "2026-12-30", label: "Geplant fertig", kind: "credit", href: "/credits" }]).flat();
    expect(g.find((c) => c.date === "2026-12-30")!.events).toHaveLength(1);
    expect(g.filter((c) => c.events.length)).toHaveLength(1);
  });

  it("Monat vor und zurück – auch über den Jahreswechsel", () => {
    expect([shiftMonth("2026-12", 1), shiftMonth("2027-01", -1), shiftMonth("2027-06", 0), shiftMonth("2027-01", 13)]).toEqual(["2027-01", "2026-12", "2027-06", "2028-02"]);
  });
});

describe("e186 Einstieg für Beraterinnen und Berater", () => {
  let ws: string, setupId: string, owner: Actor, other: Actor;
  beforeAll(async () => {
    const s = await ensureSeed();
    ws = s.workspaceId;
    setupId = s.setupId;
    const mk = async (name: string) => (await loadActor((await db.insert(schema.users).values({ workspaceId: ws, email: `${u()}@verve.example`, displayName: `${name} ${u()} (fiktiv)` }).returning())[0]!.id))!;
    owner = await mk("Kira Kontaktpatin");
    other = await mk("Otto Anderer");
    await db.insert(schema.creditPitches).values([
      { workspaceId: ws, userId: owner.userId, year: 2027, title: "Vorlagen (fiktiv)", description: "x", benefit: "x", effortDays: 3, doneCriteria: "x", plannedDone: "2027-05-31", status: "ANGELEGT", submittedAt: new Date(), approvedCredits: 3, checkinOn: "2027-04-15" },
      { workspaceId: ws, userId: owner.userId, year: 2027, title: "Entwurf (fiktiv)", description: "x", benefit: "x", effortDays: 2, doneCriteria: "x", plannedDone: "2027-06-30", status: "ENTWURF" },
      { workspaceId: ws, userId: other.userId, year: 2027, title: "Fremdes Projekt (fiktiv)", description: "x", benefit: "x", effortDays: 2, doneCriteria: "x", plannedDone: "2027-05-20", status: "ANGELEGT", submittedAt: new Date(), approvedCredits: 2 },
    ]);
  });

  it("ohne Einsatz: kein Timesheet fällig, die Kachel sagt es – und es entstehen keine Timesheet-Termine", async () => {
    const h = await consultantHome(owner, "2027-03-10");
    expect(h.timesheet).toMatchObject({ consultant: false, missing: 0, late: false });
    expect(h.events.some((e) => e.kind === "timesheet")).toBe(false);
  });

  it("Pitches werden nach Zustand gezählt; das nächste laufende Projekt ist benannt", async () => {
    const h = await consultantHome(owner, "2027-03-10");
    expect(h.pitches).toMatchObject({ drafts: 1, running: 1, waiting: 0, accepted: 0 });
    expect(h.pitches.next!.title).toBe("Vorlagen (fiktiv)");
  });

  it("der Kalender zeigt nur Eigenes: Halbzeit, Zieltag und Abnahmefrist der eigenen laufenden Projekte", async () => {
    const ev = await myCalendar(owner, "2027-03-10");
    expect(ev.map((e) => e.date)).toEqual(["2027-04-15", "2027-05-31", "2028-01-31"]);
    expect(JSON.stringify(ev)).not.toContain("Fremdes Projekt");
    expect(ev.some((e) => e.label.includes("Entwurf"))).toBe(false);
  });

  it("mit Einsatz: Timesheets des letzten und des laufenden Monats stehen am 3. Arbeitstag des Folgemonats", async () => {
    process.env.FEATURE_BESETZUNG = "true";
    resetConfigCacheForTests();
    const david = await actorFor("david");
    const opp = await createOpportunity(david, { setupId, title: `Einsatz ${u()}`, needDescription: "Einsatz für den Berater-Einstieg (fiktiv).", kind: "FREELANCER_EXPERTE" });
    const q = await quickFill(david, opp.id, { title: "Analyst:in", resourceKind: "FREELANCER", newName: `Finn Freelancer ${u()} (fiktiv)`, ekRate: "600", vkRate: "900", desiredStart: "2027-01-01", plannedEnd: "2027-09-30" });
    // der Einsatz gehört der internen Person – so entsteht die Pflicht zum Timesheet
    await db.update(schema.engagements).set({ internalUserId: owner.userId, freelancerId: null, status: "AKTIV", plannedStart: "2027-01-01", actualStart: "2027-01-01", plannedEnd: "2027-09-30" }).where(eq(schema.engagements.id, q.engagement.id));
    const h = await consultantHome(owner, "2027-03-10");
    expect(h.timesheet).toMatchObject({ consultant: true, month: "2027-02", due: workdayAfter("2027-02", 3), missing: 1, late: true });
    // offene Monate: dieselbe Zählung wie die Monatsleiste – Januar und Februar fehlen
    expect(h.timesheet.openMonths).toEqual(["2027-01", "2027-02"]);
    const dates = h.events.filter((e) => e.kind === "timesheet").map((e) => e.date);
    expect(dates).toEqual([workdayAfter("2027-02", 3), workdayAfter("2027-03", 3)]);
    expect(h.events.find((e) => e.kind === "einsatz")!.date).toBe("2027-09-30");
  });
});

describe("e187 Eintrittsdatum und anteiliges Credit-Ziel", () => {
  let ws: string, lead: Actor, member: Actor, outsider: Actor, ceo: Actor;
  beforeAll(async () => {
    const s = await ensureSeed();
    ws = s.workspaceId;
    const mk = async (name: string) => (await db.insert(schema.users).values({ workspaceId: ws, email: `${u()}@verve.example`, displayName: `${name} ${u()} (fiktiv)` }).returning())[0]!;
    const [l, m, o] = [await mk("Lea Leitung"), await mk("Mia Mitglied"), await mk("Otto Außen")];
    const [team] = await db.insert(schema.teams).values({ workspaceId: ws, key: `test:${u()}`, name: `Team ${u()} (fiktiv)`, isLine: true }).returning();
    await db.insert(schema.teamMembers).values([{ teamId: team!.id, userId: l.id, role: "LEITUNG" }, { teamId: team!.id, userId: m.id, role: "MITGLIED" }]);
    lead = (await loadActor(l.id))!; member = (await loadActor(m.id))!; outsider = (await loadActor(o.id))!;
    ceo = await actorFor("clemens");
    await db.insert(schema.userRevenueMonths).values({ workspaceId: ws, userId: m.id, month: "2027-09", hours: 160, revenue: 0, unpricedHours: 0 } as typeof schema.userRevenueMonths.$inferInsert);
  });
  const entryOf = async (id: string) => (await db.query.users.findFirst({ where: eq(schema.users.id, id), columns: { entryDate: true } }))!.entryDate;

  it("die Teamleitung pflegt das Eintrittsdatum ihrer Mitglieder, die Geschäftsführung für alle – sonst niemand, auch nicht die Person selbst", async () => {
    const { setEntryDate } = await import("@/modules/teamlead/service");
    await setEntryDate(lead, member.userId, "2027-08-18", "2027-12-01");
    expect(await entryOf(member.userId)).toBe("2027-08-18");
    await setEntryDate(ceo, outsider.userId, "2025-03-01", "2027-12-01");
    expect(await entryOf(outsider.userId)).toBe("2025-03-01");
    for (const a of [member, outsider]) await expect(setEntryDate(a, member.userId, "2027-01-01", "2027-12-01")).rejects.toThrow(/Teamleitung/);
    await expect(setEntryDate(lead, outsider.userId, "2027-01-01", "2027-12-01")).rejects.toThrow(/Teamleitung/);
    await expect(setEntryDate(lead, lead.userId, "2027-01-01", "2027-12-01")).rejects.toThrow(/Teamleitung/);
  });

  it("ungültige oder unplausible Daten werden abgelehnt; leeren geht; jede Änderung steht im Protokoll", async () => {
    const { setEntryDate } = await import("@/modules/teamlead/service");
    await expect(setEntryDate(lead, member.userId, "2027-02-31", "2027-12-01")).rejects.toThrow(/gültiges Datum/);
    await expect(setEntryDate(lead, member.userId, "1970-01-01", "2027-12-01")).rejects.toThrow(/plausiblen/);
    await expect(setEntryDate(lead, member.userId, "2030-01-01", "2027-12-01")).rejects.toThrow(/plausiblen/);
    await setEntryDate(lead, member.userId, null, "2027-12-01");
    expect(await entryOf(member.userId)).toBeNull();
    await setEntryDate(lead, member.userId, "2027-08-18", "2027-12-01");
    const audits = await db.query.auditEvents.findMany({ where: eq(schema.auditEvents.objectId, member.userId) });
    expect(audits.filter((a) => a.action === "user.entry_date_set").length).toBeGreaterThanOrEqual(3);
  });

  it("im Eintrittsjahr gilt das Ziel anteilig ab dem Eintrittstag – Prozent, Soll und Hochrechnung beziehen sich darauf", async () => {
    const { myCredits } = await import("@/modules/teamlead/revenue");
    const c = (await myCredits(member, "2027-10-15"))!;
    // 18.08. bis 31.12. sind 136 von 365 Tagen
    expect(c.entry).toBe("2027-08-18");
    expect(c.goal).toBe(67.1);
    expect(c.total).toBe(20);
    expect(c.pct).toBe(30);
    const o = creditOutlook(c, "2027-10-15")!;
    expect(o.target).toBe(29.1);
    expect(o.gap).toBe(-9.1);
    expect(o.toGo).toBe(47.1);
    expect(o.forecast).toBe(46.1);
  });

  it("in den Folgejahren und ohne Eintrittsdatum gilt das volle Ziel von 180", async () => {
    const { myCredits } = await import("@/modules/teamlead/revenue");
    await db.insert(schema.userRevenueMonths).values({ workspaceId: ws, userId: member.userId, month: "2028-02", hours: 80, revenue: 0, unpricedHours: 0 } as typeof schema.userRevenueMonths.$inferInsert);
    const next = (await myCredits(member, "2028-03-01"))!;
    expect([next.goal, next.entry]).toEqual([180, null]);
    await db.insert(schema.userRevenueMonths).values({ workspaceId: ws, userId: outsider.userId, month: "2027-05", hours: 80, revenue: 0, unpricedHours: 0 } as typeof schema.userRevenueMonths.$inferInsert);
    expect((await myCredits(outsider, "2027-06-01"))!.goal).toBe(180);
  });

  it("vor dem Eintrittstag gibt es kein Soll", () => {
    const o = creditOutlook(credits({ goal: 67.1, entry: "2027-08-18", total: 0 }), "2027-08-01")!;
    expect([o.target, o.forecast]).toEqual([0, null]);
  });

  it("„Mein Team“ zeigt das Feld Eintritt; die Karte nennt das anteilige Ziel und das volle Jahresziel", () => {
    expect(read("src/app/mein-team/page.tsx")).toMatch(/<form action=\{setEntryDateAction\}/);
    const card = read("src/components/CreditsCard.tsx");
    expect(card).toMatch(/anteilig ab Eintritt/);
    expect(card).toMatch(/ganzes Jahr: \$\{CREDIT_TARGET\}/);
    expect(read("src/db/migrations/0087_eintrittsdatum.sql")).toMatch(/ADD COLUMN "entry_date" date/);
  });
});

describe("e187 Zuschnitt, Kalender und Erfolgsmomente", () => {
  it("was Berater selten brauchen, steht vollständig in einer Gruppe „Mehr“", () => {
    const nav = read("src/app/layout.tsx");
    const more = nav.slice(nav.indexOf('{ label: "Mehr", icon: "book"'), nav.indexOf('{ label: "Mehr", icon: "book"') + 900);
    for (const href of ["/chancen", "/provision", "/weeklys", "/vorgehen", "/artefakte", "/hilfe"]) expect(more, href).toContain(`href: "${href}"`);
    expect(more).toContain('L("ziele", "chart")');
    expect(nav).not.toMatch(/label: "Vertrieb & Steuerung"/);
  });

  it("der Kalender nimmt eigene offene Aufgaben mit Frist auf", () => {
    const src = read("src/modules/overview/consultant.ts");
    expect(src).toMatch(/eq\(schema\.workItems\.assigneeUserId, actor\.userId\)/);
    expect(src).toMatch(/kind: "aufgabe", href: `\/aufgaben\/\$\{t\.id\}`/);
  });

  it("nach der Dateiwahl wird sofort gelesen – der Knopf bleibt als Rückfallweg", () => {
    const drop = read("src/components/FileDrop.tsx");
    expect(drop).toMatch(/ref\.current\?\.form\?\.requestSubmit\(\)/);
    expect(drop).toMatch(/<button type="submit"/);
  });

  it("Erfolgsmomente: bestätigter Monat, freigegebener und abgenommener Pitch", () => {
    expect(read("src/app/timesheets/page.tsx")).toMatch(/className="win-card" role="status"/);
    expect(read("src/app/credits/page.tsx").match(/className="win-card mt-2" role="status"/g)).toHaveLength(2);
  });
});

describe("e186 Oberfläche", () => {
  it("der Einstieg erscheint für Kontaktpate und BD; die bisherigen Blöcke bleiben für alle anderen unverändert", () => {
    const page = read("src/app/start/page.tsx");
    expect(page).toMatch(/const consultantView = !readOnly && \(views\[0\] === "ANKER" \|\| views\[0\] === "BD"\)/);
    expect(page).toMatch(/\{!home && <MyCredits actor=\{actor\} \/>\}/);
    expect(page).toMatch(/\{!home && <AsksCard actor=\{actor\} \/>\}/);
    expect(read("src/components/ConsultantHome.tsx")).toMatch(/\{h\.asks\.open > 0 && children\}/);
    expect(page).toMatch(/<ConsultantHome [^>]*><AsksCard actor=\{actor\} \/><\/ConsultantHome>/);
  });

  it("nichts geht verloren: Wochenplan und Lage stehen für Kontaktpaten ohne offene Aufgaben eingeklappt darunter", () => {
    const page = read("src/app/start/page.tsx");
    expect(page).toMatch(/quietSales \? \(\s*<details className="role-area role-area-quiet">/);
    expect(page).toMatch(/\{timeline\}\{roleAreas\}/);
  });

  it("die vier Kacheln führen je zu ihrer Fachseite; der Kalender nennt, dass nichts in Outlook gestellt wird", () => {
    const c = read("src/components/ConsultantHome.tsx");
    for (const href of ['"/timesheets"', 'href="/credits"', 'href="/credits?neu=1#formular"', 'href="/kunden"']) expect(c, href).toContain(href);
    // eine Zählung: die Begrüßung nennt genau die offenen Posten, die darunter stehen
    expect(c).toMatch(/const openTasks = todo\.length/);
    expect(c).toMatch(/stellt nichts in deinen Outlook-Kalender/);
    expect(c).not.toMatch(/@\/db\/|drizzle-orm/);
  });

  it("die Illustrationen sind eigenes SVG ohne fremde Quellen und für Vorleseprogramme ausgeblendet", () => {
    const s = read("src/components/Illustration.tsx");
    expect(s).not.toMatch(/https?:\/\/|<image|href=/);
    expect(s).toMatch(/"aria-hidden": true/);
  });

  it("Timesheet: Regeln lesbar über der Ablagefläche, Knopf erst mit Datei aktiv, Monatsleiste, ein Statuswort", () => {
    const page = read("src/app/timesheets/page.tsx");
    expect(page).toMatch(/<FileDrop name="file" accept="\.pdf,\.xlsx,\.csv,\.txt"/);
    expect(page.indexOf("Bevor du hochlädst")).toBeLessThan(page.indexOf("<FileDrop"));
    expect(page).toMatch(/ts \? statusLabel\[ts\.status\] : late \? "überfällig" : "offen"/);
    expect(page).toMatch(/className="ts-months"/);
    const drop = read("src/components/FileDrop.tsx");
    expect(drop).toMatch(/type="file" name=\{name\} required/);
    expect(drop).toMatch(/data-enh="1"/);
    expect(drop).toMatch(/disabled=\{!file \|\| pending\}/);
  });

  it("Credits: eine Karte für alle – Leitaussage, eine Skala, Verlauf mit Tabelle, „So kommst du voran“, Leerzustand", () => {
    const c = read("src/components/CreditsCard.tsx");
    for (const part of ["credit-lead", "So kommst du voran", "Als Tabelle", "Wie gerechnet wird", "export function CreditsEmpty"]) expect(c, part).toContain(part);
    expect(c).not.toMatch(/#2f8a3c|#1b7f86/);
    expect(read("src/app/credits/page.tsx")).toMatch(/credits \? <CreditsCard c=\{credits\} \/> : <CreditsEmpty/);
  });

  it("die Hilfe erklärt Timesheet, Credits und Pitch – und nennt keine Etappen oder das frühere „Mehr“-Menü mehr im Start-Text", async () => {
    const { HELP_SECTIONS } = await import("@/modules/help/knowledge");
    for (const id of ["timesheet-hochladen", "credits", "credit-pitch"]) expect(HELP_SECTIONS.some((s) => s.id === id), id).toBe(true);
    const start = HELP_SECTIONS.find((s) => s.id === "start")!.body;
    expect(start).not.toMatch(/Etappe 33|Mehr ▾/);
  });

  it("Credits & Pitches steht für alle als eigener Menüpunkt an derselben Stelle – nach dem Timesheet bzw. nach „Heute“", () => {
    const nav = read("src/app/layout.tsx");
    expect(nav.match(/label: "Credits & Pitches", icon: "calculator", items/g)).toHaveLength(2);
    expect(nav.match(/label: "Timesheet", icon: "calendar", items/g)).toHaveLength(2);
  });

  it("Pitch: Knopf oben, Formular aufklappbar mit Beispielen, Ablaufleiste je Pitch", () => {
    const page = read("src/app/credits/page.tsx");
    expect(page).toMatch(/href="\/credits\?neu=1#formular" className="btn btn-small">Projekt pitchen/);
    expect(page).toMatch(/<details className="card" id="formular" open=\{!!edit \|\| sp\.neu === "1" \|\| pitches\.length === 0\}>/);
    expect(page.match(/placeholder="/g)!.length).toBeGreaterThanOrEqual(5);
    expect(page).toMatch(/<ol className="steps" aria-label="Ablauf"/);
  });

  it("die Hilfe beginnt mit den vier Kernaufgaben", () => {
    const page = read("src/app/hilfe/page.tsx");
    expect(page.match(/className="help-tile"/g)).toHaveLength(4);
  });
});

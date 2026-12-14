import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/errors";
import { loadActor } from "@/modules/identity/actor";
import { ensureBackofficeTeam } from "@/modules/conversion/profile";
import { createOpportunity } from "@/modules/opportunities/service";
import { addCandidacy, changeCandidacyStatus, changePositionStatus, createPosition, selectCandidacy } from "@/modules/staffing/service";
import { MAX_HOURS_PER_DAY, parseTimesheetText, lastFirst, tooLongDays } from "@/modules/timesheets/parse";
import { assertDailyLimit, uploadAndMatch, board, clarifyTimesheet, confirmTimesheet, isConsultantOnly, markTimesheet, myTimesheets, setApprovalRule, uploadTimesheet, withdrawTimesheet, workdayAfter } from "@/modules/timesheets/service";
import { assignRole } from "@/modules/governance/service";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten – Formate nachgebildet, keine echten Timesheets.
const u = () => Math.random().toString(36).slice(2, 8);
const file = (name: string, text: string) => {
  const buf = Buffer.from(text, "utf8");
  return { name, type: "text/plain", size: buf.length, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
};
const template = (name: string, extra = "") => `Zeitnachweis für externe Mitarbeiter
Name: ${name}
Monat: Oktober 2026
01.10.2026 Do 08:30 17:00 0:30 8,00 1,00 Konzeption
02.10.2026 Fr 09:00 17:00 0:30 7,50 0,94 Abstimmung
05.10.2026 Mo 08:00 16:30 0:30 8,00 1,00 Umsetzung
06.10.2026 Di 08:00 16:30 0:30 8,00 1,00 Umsetzung
Arbeitszeit in Stunden 31,50
Arbeitszeit in Tagen 3,94
${extra}`;

describe("e92 Timesheets lesen (Regeln)", () => {
  it("liest die Verve-Vorlage je Tag mit Summe", () => {
    const r = parseTimesheetText(template("Tilda Takt (fiktiv)"));
    expect(r.granularity).toBe("TAG");
    expect(r.entries.map((e) => e.date)).toEqual(["2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06"]);
    expect(r.entries[1]!.hours).toBe(7.5);
    expect(r.statedHours).toBe(31.5);
    expect(r.month).toBe("2026-10");
  });
  it("liest Portal-Exporte je Tag mit Status je Zeile", () => {
    const r = parseTimesheetText("Status Week Date Hours Task\nApproved 2026-10-05 / 41 05/10/2026 8 Projektarbeit\nSubmitted 2026-10-06 / 41 06/10/2026 7,5 Projektarbeit\nSumme 15,5");
    expect(r.entries).toHaveLength(2);
    expect(r.entries.map((e) => e.approved)).toEqual([true, false]);
    expect(r.statedHours).toBe(15.5);
  });
  it("erkennt Wochensummen", () => {
    expect(parseTimesheetText("Resource Time Period Total Hours\nMuster, Max 05.10.2026 - 11.10.2026 40").granularity).toBe("WOCHE");
  });
  it("Dateiname: Nachname, Vorname", () => {
    expect(lastFirst("Tilda Takt (fiktiv)")).toBe("Takt, Tilda");
  });
});

describe("e92 Timesheets hochladen, bestätigen, Monatstafel", () => {
  let ctx: Awaited<ReturnType<typeof make>> | null = null;
  const make = async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const name = `Tilda Takt ${u()} (fiktiv)`;
    const [cu] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `tilda-${u()}@verve.example`, displayName: name }).returning();
    const [bu] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `bea-${u()}@verve.example`, displayName: `Bea Beleg ${u()} (fiktiv)` }).returning();
    const team = await ensureBackofficeTeam(s.workspaceId);
    await db.insert(schema.teamMembers).values({ teamId: team.id, userId: bu!.id, role: "MITGLIED" }).onConflictDoNothing();
    const opp = await createOpportunity(david, { setupId: s.setupId, title: `Timesheet ${u()}`, needDescription: "Bedarf für den Timesheet-Test, fiktiv.", kind: "VERVE_EXPERTE", ownerUserId: david.userId });
    const pos = await createPosition(david, opp.id, { title: "Business Analyst:in", mustHave: "Mindestens fünf Jahre Erfahrung in Anforderungsanalyse; Deutsch verhandlungssicher.", desiredStart: "2026-10-01", plannedEnd: "2027-03-31", scopeAmount: 5, scopeUnit: "TAGE_PRO_WOCHE", proposalDue: "2026-09-20", ekMax: "0", vkMin: "1000", rateUnit: "TAG" });
    await changePositionStatus(david, pos.id, { version: pos.version, status: "OFFEN" });
    const c0 = await addCandidacy(david, pos.id, { newName: `Platzhalter ${u()} (fiktiv)`, ekRate: "1", availableFrom: "2026-10-01" });
    const c1 = await changeCandidacyStatus(david, c0.id, { version: c0.version, status: "VORGESCHLAGEN", reason: "direkt qualifiziert" });
    const c2 = await changeCandidacyStatus(david, c1.id, { version: c1.version, status: "FREIGEGEBEN" });
    const sel = await selectCandidacy(david, c2.id, { version: c2.version, confirm: "on", reason: "intern besetzt" });
    const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.candidacyId, sel.candidacy.id) }))!;
    await db.update(schema.engagements).set({ internalUserId: cu!.id, freelancerId: null, status: "AKTIV", plannedStart: "2026-10-01", plannedEnd: "2027-03-31" }).where(eq(schema.engagements.id, e.id));
    return { e, name, consultant: (await loadActor(cu!.id))!, backoffice: (await loadActor(bu!.id))! };
  };
  const pick = async () => (ctx ??= await make());

  it("Berater lädt hoch: gelesen, geprüft, noch nicht bestätigt; dieselbe Datei ändert nichts", async () => {
    const { e, name, consultant } = await pick();
    expect(await isConsultantOnly(consultant)).toBe(true);
    const r = await uploadTimesheet(consultant, { engagementId: e.id }, file("oktober.txt", template(name)));
    expect(r.unchanged).toBe(false);
    expect(r.ts.month).toBe("2026-10");
    expect(r.ts.status).toBe("HOCHGELADEN");
    expect(Number(r.ts.readHours)).toBe(31.5);
    expect(r.ts.checks.filter((c) => c.level === "warn")).toEqual([]);
    const again = await uploadTimesheet(consultant, { engagementId: e.id }, file("oktober-kopie.txt", template(name)));
    expect(again.unchanged).toBe(true);
    const mine = await myTimesheets(consultant, "2026-10");
    expect(mine.items.find((i) => i.engagement.id === e.id)?.ts?.id).toBe(r.ts.id);
    expect(mine.due).toBe(workdayAfter("2026-10", 3));
  });

  it("Wochensummen werden abgelehnt; fremde Einsätze und fremde Dateien auch", async () => {
    const { e, consultant } = await pick();
    await expect(uploadTimesheet(consultant, { engagementId: e.id }, file("woche.txt", "Resource Time Period Total Hours\nTakt, Tilda 05.10.2026 - 11.10.2026 40"))).rejects.toBeInstanceOf(ValidationError);
    await expect(uploadTimesheet(await actorFor("david"), { engagementId: e.id }, file("x.txt", template("David"))) ).rejects.toBeInstanceOf(ForbiddenError);
    const other = await make();
    await expect(uploadTimesheet(other.backoffice, { engagementId: other.e.id }, file("oktober.txt", template(ctx!.name)))).rejects.toBeInstanceOf(ConflictError);
  });

  // ── e176: mehr als 10 Stunden an einem Tag werden abgelehnt ────────────────────────────────────────────────────────
  const sheet = (name: string, days: [string, string][]) => `Zeitnachweis für externe Mitarbeiter\nName: ${name}\nMonat: Oktober 2026\n${days.map(([d, h]) => `${d} Mo 08:00 19:00 0:30 ${h} 1,00 Umsetzung`).join("\n")}\n`;
  it.each<[string, [string, string][], RegExp | null]>([
    ["genau 10 Stunden sind erlaubt", [["01.10.2026", "10,00"], ["02.10.2026", "8,00"]], null],
    ["10,25 Stunden an einem Tag", [["01.10.2026", "10,25"], ["02.10.2026", "8,00"]], /Mehr als 10 Stunden an einem Tag werden nicht angenommen: 1\.10\.2026 \(10,25 h\)\. Das Timesheet wurde nicht gespeichert/],
    ["zwei Tage über der Grenze – beide werden genannt", [["01.10.2026", "12,00"], ["02.10.2026", "8,00"], ["05.10.2026", "11,50"]], /1\.10\.2026 \(12 h\), 5\.10\.2026 \(11,5 h\)/],
  ])("e176 Hochladen: %s", async (_n, days, reject) => {
    const x = await make();
    const up = uploadTimesheet(x.consultant, { engagementId: x.e.id }, file(`okt-${u()}.txt`, sheet(x.name, days)));
    if (!reject) {
      expect((await up).ts.status).not.toBe("BESTAETIGT");
      return;
    }
    await expect(up).rejects.toThrow(reject);
    await expect(uploadTimesheet(x.consultant, { engagementId: x.e.id }, file(`okt-${u()}.txt`, sheet(x.name, days)))).rejects.toBeInstanceOf(ValidationError);
    // nichts gespeichert – auch kein Entwurf
    expect(await db.query.timesheets.findMany({ where: eq(schema.timesheets.engagementId, x.e.id) })).toHaveLength(0);
  });

  it("e176: mehrere Zeilen desselben Tages zählen zusammen", () => {
    expect(tooLongDays([{ date: "2026-10-01", hours: 6 }, { date: "2026-10-01", hours: 4.5 }, { date: "2026-10-02", hours: 10 }])).toEqual([{ date: "2026-10-01", hours: 10.5 }]);
    expect(tooLongDays([{ date: "2026-10-01", hours: 5 }, { date: "2026-10-01", hours: 5 }])).toEqual([]);
    expect(MAX_HOURS_PER_DAY).toBe(10);
    expect(() => assertDailyLimit(Array.from({ length: 9 }, (_, i) => ({ date: `2026-10-0${i + 1}`, hours: 11 })), "confirm")).toThrow(/und 3 weitere/);
  });

  it("e176: keine Ausnahme für Sales Operations und Backoffice; auch der Upload ohne gewählten Einsatz lehnt ab", async () => {
    const x = await make();
    const s0 = await ensureSeed();
    const [ou] = await db.insert(schema.users).values({ workspaceId: s0.workspaceId, email: `ops-10h-${u()}@verve.example`, displayName: "Tessa Ops (Sales Operations, fiktiv)" }).returning();
    await assignRole(await actorFor("admin"), { userId: ou!.id, role: "SALES_OPS" });
    const long = sheet(x.name, [["01.10.2026", "13,00"]]);
    for (const who of [(await loadActor(ou!.id))!, x.backoffice]) await expect(uploadTimesheet(who, { engagementId: x.e.id }, file(`okt-${u()}.txt`, long))).rejects.toThrow(/Mehr als 10 Stunden/);
    await expect(uploadAndMatch(x.consultant, file(`okt-${u()}.txt`, long))).rejects.toThrow(/Mehr als 10 Stunden/);
    expect(await db.query.timesheets.findMany({ where: eq(schema.timesheets.engagementId, x.e.id) })).toHaveLength(0);
  });

  it("e176 Bestätigen: ein früher hochgeladenes Timesheet mit über 10 Stunden lässt sich erst nach der Korrektur des Tages bestätigen; Nachtragen über die Grenze geht nicht", async () => {
    const x = await make();
    const r = await uploadTimesheet(x.consultant, { engagementId: x.e.id }, file(`okt-${u()}.txt`, sheet(x.name, [["01.10.2026", "9,00"], ["02.10.2026", "8,00"]])));
    // so lag es vor e176 in der Datenbank: ein Tag mit 11 Stunden
    await db.update(schema.timesheets).set({ entries: [{ date: "2026-10-01", hours: 11, approved: null, note: "" }, { date: "2026-10-02", hours: 8, approved: null, note: "" }], readHours: "19" }).where(eq(schema.timesheets.id, r.ts.id));
    await expect(confirmTimesheet(x.consultant, { id: r.ts.id, hours: "" })).rejects.toThrow(/Mehr als 10 Stunden an einem Tag werden nicht angenommen: 1\.10\.2026 \(11 h\)\. Bitte die Tageswerte korrigieren/);
    await expect(confirmTimesheet(x.backoffice, { id: r.ts.id, hours: "19" })).rejects.toThrow(/Mehr als 10 Stunden/);
    expect((await db.query.timesheets.findFirst({ where: eq(schema.timesheets.id, r.ts.id) }))!.status).not.toBe("BESTAETIGT");
    // Nachtragen, das einen Tag über die Grenze hebt, wird abgelehnt
    await expect(confirmTimesheet(x.consultant, { id: r.ts.id, "day.2026-10-01": "10", "day.2026-10-02": "8", "newDate.1": "2026-10-02", "newHours.1": "2,5" })).rejects.toThrow(/2\.10\.2026 \(10,5 h\)/);
    const ok = await confirmTimesheet(x.consultant, { id: r.ts.id, "day.2026-10-01": "10", "day.2026-10-02": "8" });
    expect(ok).toMatchObject({ status: "BESTAETIGT", confirmedHours: "18.00" });
  });

  it("e164: Sales Operations lädt für alle hoch, bestätigt und zieht zurück – Abrechnen und Klären bleiben beim Backoffice", async () => {
    const other = await make();
    const s0 = await ensureSeed();
    const [u] = await db.insert(schema.users).values({ workspaceId: s0.workspaceId, email: `ops-ts-${Date.now().toString(36)}@verve.example`, displayName: "Tessa Ops (Sales Operations, fiktiv)" }).returning();
    await assignRole(await actorFor("admin"), { userId: u!.id, role: "SALES_OPS" });
    const ops = (await loadActor(u!.id))!;
    const r = await uploadTimesheet(ops, { engagementId: other.e.id }, file("ops.txt", template(other.name)));
    expect(r.ts.uploadedBy).toBe(ops.userId);
    expect((await board(ops, r.ts.month)).rows.some((x) => x.engagementId === other.e.id)).toBe(true);
    const c = await confirmTimesheet(ops, { id: r.ts.id, hours: "", customerApproved: "on" });
    expect(c.status).toBe("BESTAETIGT");
    await expect(markTimesheet(ops, { id: r.ts.id, what: "BILLED" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(clarifyTimesheet(ops, { id: r.ts.id, note: "x" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setApprovalRule(ops, other.e.accountId, "KEINE")).rejects.toBeInstanceOf(ForbiddenError);
    await withdrawTimesheet(ops, r.ts.id);
    expect(await db.query.timesheets.findFirst({ where: eq(schema.timesheets.id, r.ts.id) })).toBeUndefined();
  });

  it("Hinweise: falsche Person, Wochenende/Feiertag", async () => {
    const other = await make();
    const r = await uploadTimesheet(other.consultant, { engagementId: other.e.id }, file("okt.txt", template("Jemand Anders (fiktiv)", "03.10.2026 Sa 09:00 13:00 0:00 4,00 0,50 Go-live")));
    const texts = r.ts.checks.map((c) => c.text).join(" | ");
    expect(texts).toContain("kommt im Timesheet nicht vor");
    expect(texts).toContain("Wochenende oder Feiertag");
    expect(texts).toContain("Summe im Timesheet");
  });

  it("Bestätigen mit Gesamtsumme; Tafel nur für das Backoffice; Abrechnung abhaken", async () => {
    const { e, consultant, backoffice } = await pick();
    const ts = (await db.query.timesheets.findFirst({ where: eq(schema.timesheets.engagementId, e.id) }))!;
    await expect(confirmTimesheet(consultant, { id: ts.id, hours: "0" })).rejects.toBeInstanceOf(ValidationError);
    const c = await confirmTimesheet(consultant, { id: ts.id, hours: "", customerApproved: "on" });
    expect(c.status).toBe("BESTAETIGT");
    expect(Number(c.confirmedHours)).toBe(31.5);
    expect(c.customerApproved).toBe(true);
    await expect(board(consultant, "2026-10")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(board(await actorFor("david"), "2026-10")).rejects.toBeInstanceOf(ForbiddenError);
    const b = await board(backoffice, "2026-10");
    const row = b.rows.find((r) => r.engagementId === e.id)!;
    expect(row.status).toBe("BESTAETIGT");
    expect(row.kind).toBe("INTERN");
    expect(row.hours).toBe(31.5);
    expect(b.dueBilling > b.dueConsultant).toBe(true);
    await expect(markTimesheet(consultant, { id: ts.id, what: "BILLED" })).rejects.toBeInstanceOf(ForbiddenError);
    await markTimesheet(backoffice, { id: ts.id, what: "BILLED" });
    expect((await board(backoffice, "2026-10")).rows.find((r) => r.engagementId === e.id)!.billed).toBe(true);
    // nach der Abrechnung ersetzt nur noch das Backoffice
    await expect(uploadTimesheet(consultant, { engagementId: e.id, replace: true }, file("okt-v2.txt", template(ctx!.name, "Korrektur")))).rejects.toBeInstanceOf(ForbiddenError);
    const v2 = await uploadTimesheet(backoffice, { engagementId: e.id, replace: true }, file("okt-v2.txt", template(ctx!.name, "Korrektur")));
    expect(v2.ts.versionNo).toBe(2);
    expect(v2.ts.versions).toHaveLength(1);
  });

  it("Freigabe-Regel „Approved“ je Kunde", async () => {
    const other = await make();
    await setApprovalRule(other.backoffice, other.e.accountId, "APPROVED");
    await expect(setApprovalRule(other.consultant, other.e.accountId, "KEINE")).rejects.toBeInstanceOf(ForbiddenError);
    const last = other.name.replace(/ \(fiktiv\)$/, "");
    const r = await uploadTimesheet(other.consultant, { engagementId: other.e.id }, file("portal.txt", `${last}\nApproved 2026-10-05 / 41 05/10/2026 8 Projekt\nSubmitted 2026-10-06 / 41 06/10/2026 8 Projekt\nSumme 16`));
    expect(r.ts.customerApproved).toBe(false);
    expect(r.ts.checks.map((c) => c.text).join(" ")).toContain("nicht „Approved“");
    await setApprovalRule(other.backoffice, other.e.accountId, "UNTERSCHRIFT");
  });

  it("unbekanntes Format: die KI liest, jeder Tag mit Belegstelle", async () => {
    const other = await make();
    const r = await uploadTimesheet(other.consultant, { engagementId: other.e.id }, file("stundenzettel.txt", `Stundenzettel ${other.name}\n05.10.2026: 8 h Analyse\n06.10.2026: 7,5 h Workshop`));
    expect(r.ts.readSource).toBe("KI");
    expect(Number(r.ts.readHours)).toBe(15.5);
  });
});

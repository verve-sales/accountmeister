import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db, schema } from "@/db/client";
import type { Actor } from "@/modules/identity/actor";
import { ensureWeeklyAsks, myAsks } from "@/modules/asks/service";
import { acceptDeadline, myPitches, type PitchRow, type PitchStatus } from "@/modules/credits/pitches";
import { RUNNING } from "@/modules/kennzahlen/regeln";
import { creditOutlook, myCredits, type CreditOutlook, type PersonCredits } from "@/modules/teamlead/revenue";
import { isConsultant, monthLabel, myTimesheets, previousMonth, workdayAfter } from "@/modules/timesheets/service";
import { holidaysNrw, plusDaysIso } from "@/modules/work/calendar";

/**
 * e186: Der Einstieg für Beraterinnen und Berater (Kontaktpate, BD): die vier Dinge, die fast alle im Accountmeister
 * tun – Fragen zu ihren Kunden beantworten, Timesheet hochladen, Credit-Stand ansehen, internes Projekt pitchen –
 * und ein Kalender mit ihren eigenen Fristen. Gelesen wird nur das Eigene der Person; nichts wird hier neu gerechnet,
 * alle Zahlen kommen aus den Stellen, die sie auch auf den Fachseiten liefern.
 */

export type CalEvent = { date: string; label: string; kind: "timesheet" | "credit" | "einsatz" | "frist" | "aufgabe"; href: string; done?: boolean };
export type ConsultantHome = {
  asks: { open: number; total: number; label: string };
  timesheet: { consultant: boolean; month: string; monthLabel: string; due: string; missing: number; expected: number; late: boolean; nextDue: string; nextMonthLabel: string; /** Monate der letzten sechs, in denen noch ein Timesheet fehlt (ältester zuerst) – dieselbe Zählung wie die Monatsleiste der Timesheet-Seite */ openMonths: string[] };
  credits: PersonCredits | null;
  outlook: CreditOutlook | null;
  pitches: { drafts: number; waiting: number; toStart: number; running: number; done: number; accepted: number; next: PitchRow | null };
  events: CalEvent[];
};

const RUN: PitchStatus[] = ["ANGELEGT", "FERTIG"];

/** Die eigenen Fristen der Person – Timesheet, Credit-Projekte, Ende des eigenen Einsatzes. Nur Eigenes. */
export async function myCalendar(actor: Actor, today: string, pitches?: PitchRow[]): Promise<CalEvent[]> {
  const out: CalEvent[] = [];
  const consultant = await isConsultant(actor);
  if (consultant) {
    // Timesheets sind am 3. Arbeitstag des Folgemonats fällig: der zurückliegende, der laufende und der nächste Monat
    const cur = today.slice(0, 7);
    const prev = previousMonth(today);
    const mine = await myTimesheets(actor, prev).catch(() => null);
    const prevDone = !!mine && mine.items.length > 0 && mine.items.every((i) => i.ts);
    if (mine && mine.items.length) out.push({ date: workdayAfter(prev, 3), label: `Timesheet ${monthLabel(prev)} hochladen`, kind: "timesheet", href: "/timesheets", done: prevDone });
    out.push({ date: workdayAfter(cur, 3), label: `Timesheet ${monthLabel(cur)} hochladen`, kind: "timesheet", href: "/timesheets" });
    const engs = await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), eq(schema.engagements.internalUserId, actor.userId), inArray(schema.engagements.status, RUNNING)), columns: { id: true, title: true, plannedEnd: true, accountId: true } });
    const accs = engs.length ? await db.query.accounts.findMany({ where: inArray(schema.accounts.id, engs.map((e) => e.accountId)), columns: { id: true, name: true } }) : [];
    for (const e of engs) if (e.plannedEnd) out.push({ date: e.plannedEnd, label: `Dein Einsatz bei ${accs.find((a) => a.id === e.accountId)?.name ?? "?"} endet (geplant)`, kind: "einsatz", href: "/timesheets" });
  }
  for (const p of pitches ?? (await myPitches(actor))) {
    const st = p.status as PitchStatus;
    if (!RUN.includes(st) && st !== "FREIGEGEBEN") continue;
    if (p.checkinOn && st === "ANGELEGT") out.push({ date: p.checkinOn, label: `Halbzeit: Austausch zu „${p.title}“`, kind: "credit", href: "/credits#pitches", done: !!p.checkinAt && p.checkinOn < today });
    out.push({ date: p.plannedDone, label: `Geplant fertig: „${p.title}“`, kind: "credit", href: "/credits#pitches", done: st === "FERTIG" });
    out.push({ date: acceptDeadline(p.year), label: `Letzter Tag für die Abnahme von „${p.title}“`, kind: "frist", href: "/credits#pitches" });
  }
  // e187: eigene offene Aufgaben mit Frist – dieselben, die unter „Meine Arbeit“ stehen
  const tasks = await db.query.workItems.findMany({ where: and(eq(schema.workItems.workspaceId, actor.workspaceId), eq(schema.workItems.assigneeUserId, actor.userId), inArray(schema.workItems.status, ["OFFEN", "IN_ARBEIT", "BLOCKIERT", "ZUR_PRUEFUNG"]), isNotNull(schema.workItems.dueDate)), columns: { id: true, title: true, dueDate: true } });
  for (const t of tasks) out.push({ date: t.dueDate!, label: t.title, kind: "aufgabe", href: `/aufgaben/${t.id}` });
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label, "de"));
}

export async function consultantHome(actor: Actor, today: string): Promise<ConsultantHome> {
  await ensureWeeklyAsks(actor.workspaceId).catch((e) => console.error("Wochenfragen", (e as Error).message));
  const [asks, consultant, credits, pitches] = await Promise.all([myAsks(actor).catch(() => null), isConsultant(actor), myCredits(actor, today).catch(() => null), myPitches(actor)]);
  const prev = previousMonth(today);
  const cur = today.slice(0, 7);
  const mine = consultant ? await myTimesheets(actor, prev).catch(() => null) : null;
  const due = workdayAfter(prev, 3);
  const missing = mine ? mine.items.filter((i) => !i.ts).length : 0;
  // offene Monate der letzten sechs – wie die Monatsleiste auf der Timesheet-Seite
  const openMonths: string[] = [];
  if (consultant) {
    let m = prev;
    for (let i = 0; i < 6; i++) {
      const x = m === prev ? mine : await myTimesheets(actor, m).catch(() => null);
      if (x && x.items.some((it) => !it.ts)) openMonths.unshift(m);
      const [y, mm] = m.split("-").map(Number);
      m = mm === 1 ? `${y! - 1}-12` : `${y}-${String(mm! - 1).padStart(2, "0")}`;
    }
  }
  const count = (s: PitchStatus[]) => pitches.filter((p) => s.includes(p.status as PitchStatus)).length;
  const next = pitches.filter((p) => RUN.includes(p.status as PitchStatus)).sort((a, b) => a.plannedDone.localeCompare(b.plannedDone))[0] ?? null;
  return {
    asks: { open: asks?.open.length ?? 0, total: asks?.total ?? 0, label: asks?.label ?? "" },
    timesheet: { consultant, month: prev, monthLabel: monthLabel(prev), due, missing, expected: mine?.items.length ?? 0, late: missing > 0 && today > due, nextDue: workdayAfter(cur, 3), nextMonthLabel: monthLabel(cur), openMonths },
    credits,
    outlook: credits ? creditOutlook(credits, today) : null,
    pitches: { drafts: count(["ENTWURF", "ZURUECK"]), waiting: count(["EINGEREICHT"]), toStart: count(["FREIGEGEBEN"]), running: count(["ANGELEGT"]), done: count(["FERTIG"]), accepted: count(["ABGENOMMEN"]), next },
    events: await myCalendar(actor, today, pitches),
  };
}

export type CalCell = { date: string; day: number; inMonth: boolean; today: boolean; free: boolean; events: CalEvent[] };

/** Monatsraster Montag bis Sonntag (immer ganze Wochen). Wochenenden und Feiertage in NRW sind als frei markiert. */
export function monthGrid(month: string, today: string, events: CalEvent[]): CalCell[][] {
  const first = `${month}-01`;
  const wd = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  let d = plusDaysIso(first, -wd);
  const holidays = new Set([...holidaysNrw(Number(month.slice(0, 4))), ...holidaysNrw(Number(month.slice(0, 4)) + 1), ...holidaysNrw(Number(month.slice(0, 4)) - 1)]);
  const weeks: CalCell[][] = [];
  for (let w = 0; w < 6; w++) {
    const row: CalCell[] = [];
    for (let i = 0; i < 7; i++) {
      row.push({ date: d, day: Number(d.slice(8)), inMonth: d.startsWith(month), today: d === today, free: i >= 5 || holidays.has(d), events: events.filter((e) => e.date === d) });
      d = plusDaysIso(d, 1);
    }
    if (w >= 4 && !row.some((c) => c.inMonth)) break;
    weeks.push(row);
  }
  return weeks;
}

export const shiftMonth = (month: string, by: number): string => {
  const [y, m] = month.split("-").map(Number);
  const t = y! * 12 + (m! - 1) + by;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
};

import { and, eq, inArray, ne } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { nextRate, periodOn, vkDayOf } from "@/modules/engagements/service";
import { levelsFor, type PersonLevel } from "@/modules/ratecard/service";
import { creditsFor, creditYears, revenueFor, type PersonCredits, type PersonRevenue } from "./revenue";
import { monthBounds, previousMonth } from "@/modules/timesheets/service";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { GELEISTET, RUNNING } from "@/modules/kennzahlen/regeln";

/**
 * e94: Bereich für Teamleitungen (Linienführung). Teamleitungen tragen die disziplinarische Verantwortung für ihre
 * Teammitglieder und sehen Fakten zu ihnen – Einsätze, Timesheets, Ratecard-Level, VK-Satz und (e117) den geleisteten
 * Netto-Umsatz des laufenden Geschäftsjahres. Keine Bewertungen, keine Ranglisten, keine Inhalte aus Kunden (Notizen, Einschätzungen, Einkäufe). e114: Aufgaben,
 * Wochenfragen und Aktivität sind aus Datenschutzgründen nicht mehr Teil der Übersicht.
 * Team und Leitung kommen aus Moco (Tagesabgleich); die Geschäftsführung sieht alle Teams.
 */


/** Teams, die die Person sehen darf: geleitete – die Geschäftsführung alle (opts.own = nur die selbst geleiteten). */
export async function ledTeams(actor: Actor, opts: { own?: boolean } = {}): Promise<{ id: string; name: string; members: number }[]> {
  const ceo = hasRole(actor, "CEO") && !opts.own;
  const teams = ceo
    ? await db.query.teams.findMany({ where: and(eq(schema.teams.workspaceId, actor.workspaceId), eq(schema.teams.isActive, true)) })
    : await (async () => {
        const lead = await db.query.teamMembers.findMany({ where: and(eq(schema.teamMembers.userId, actor.userId), eq(schema.teamMembers.role, "LEITUNG")) });
        return lead.length ? db.query.teams.findMany({ where: and(inArray(schema.teams.id, lead.map((l) => l.teamId)), eq(schema.teams.isActive, true)) }) : [];
      })();
  // Linienteams: aus Moco oder von Hand gepflegt; reine Arbeitsteams (Sales Operations) zählen nicht
  const line = teams.filter((t) => t.key !== "SALES_OPS");
  const counts = line.length ? await db.query.teamMembers.findMany({ where: inArray(schema.teamMembers.teamId, line.map((t) => t.id)), columns: { teamId: true } }) : [];
  return line.map((t) => ({ id: t.id, name: t.name, members: counts.filter((c) => c.teamId === t.id).length })).filter((t) => t.members > 0).sort((a, b) => a.name.localeCompare(b.name, "de"));
}

export async function canLeadTeam(actor: Actor, teamId: string): Promise<boolean> {
  if (hasRole(actor, "CEO")) return true;
  return !!(await db.query.teamMembers.findFirst({ where: and(eq(schema.teamMembers.teamId, teamId), eq(schema.teamMembers.userId, actor.userId), eq(schema.teamMembers.role, "LEITUNG")) }));
}

export type MemberFacts = {
  userId: string;
  name: string;
  lead: boolean;
  /** e126: Teams der Person – nur in der Gesamtübersicht gefüllt */
  teams: string[];
  engagements: { id: string; accountName: string; title: string; status: string; start: string | null; end: string | null; vkDay: number | null; vkNext: { from: string; vkDay: number } | null; future: boolean }[];
  /** e114: Ratecard-Level – nur wenn der Akteur es sehen darf (nie das eigene; Teamleitungen nur die GF) */
  rate: { visible: boolean; level: PersonLevel | null };
  /** e117: geleisteter Netto-Umsatz im laufenden Geschäftsjahr – gleiche Sichtbarkeit wie das Level */
  revenue: PersonRevenue | null;
  /** e123: Credits im laufenden Jahr – gleiche Sichtbarkeit */
  credits: PersonCredits | null;
  /** e187: Eintrittsdatum (nur, wenn der Akteur es sehen darf) */
  entry: string | null;
  /** e184: im Januar zusätzlich die Gesamtsicht des Vorjahres */
  creditsPrev: PersonCredits | null;
  nextEnd: string | null;
  freeSince: string | null;
  timesheets: { expected: number; uploaded: number; confirmed: number; missing: { id: string; label: string }[] };
};

/** Fakten je Teammitglied. Sortiert nach Name – bewusst keine Reihenfolge nach Leistung. */
/** e126: Kennung für die Gesamtübersicht aller Teams (nur Geschäftsführung). */
export const ALL_TEAMS = "alle";

export async function teamFacts(actor: Actor, teamId: string, today = todayIso()) {
  const all = teamId === ALL_TEAMS;
  if (all ? !hasRole(actor, "CEO") : !(await canLeadTeam(actor, teamId))) throw new ForbiddenError(all ? "Die Gesamtübersicht sieht die Geschäftsführung." : "Diese Übersicht sehen die Teamleitung und die Geschäftsführung.");
  const lineTeams = all ? await ledTeams(actor) : [];
  const team = all ? { id: ALL_TEAMS, name: "Alle Teams", mocoUnitId: null as number | null } : await db.query.teams.findFirst({ where: and(eq(schema.teams.id, teamId), eq(schema.teams.workspaceId, actor.workspaceId)) });
  if (!team) throw new NotFoundError("Team");
  const members = all ? (lineTeams.length ? await db.query.teamMembers.findMany({ where: inArray(schema.teamMembers.teamId, lineTeams.map((x) => x.id)) }) : []) : await db.query.teamMembers.findMany({ where: eq(schema.teamMembers.teamId, teamId) });
  const teamNames = new Map(lineTeams.map((x) => [x.id, x.name]));
  const users = members.length ? await db.query.users.findMany({ where: and(inArray(schema.users.id, [...new Set(members.map((m) => m.userId))]), eq(schema.users.status, "ACTIVE")), columns: { id: true, displayName: true, entryDate: true } }) : [];
  const ids = users.map((u) => u.id);
  const month = previousMonth(today);
  const { from, to } = monthBounds(month);
  const in56 = plusDaysIso(today, 56);
  const [engs, levels] = await Promise.all([
    ids.length ? db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), inArray(schema.engagements.internalUserId, ids), ne(schema.engagements.status, "ABGEBROCHEN")) }) : [],
    levelsFor(actor, ids),
  ]);
  const prevYear = creditYears(today)[1];
  const [revenue, credits, creditsPrev] = await Promise.all([revenueFor(actor, ids, today), creditsFor(actor, ids, today), prevYear ? creditsFor(actor, ids, today, prevYear) : Promise.resolve(new Map<string, PersonCredits>())]);
  const runningIds = engs.filter((e) => RUNNING.includes(e.status)).map((e) => e.id);
  const periods = runningIds.length ? await db.query.engagementPeriods.findMany({ where: inArray(schema.engagementPeriods.engagementId, runningIds) }) : [];
  // e122: Satz, der heute gilt (bzw. zum Start, wenn der Einsatz erst beginnt) – dazu die nächste abweichende Kondition
  const vkDay = (engId: string, start: string | null): number | null => {
    const mine = periods.filter((x) => x.engagementId === engId);
    return vkDayOf(periodOn(mine, start && start > today ? start : today));
  };
  const vkNext = (engId: string, start: string | null) => nextRate(periods.filter((x) => x.engagementId === engId), start && start > today ? start : today);
  const accIds = [...new Set(engs.map((e) => e.accountId))];
  const accs = accIds.length ? await db.query.accounts.findMany({ where: inArray(schema.accounts.id, accIds), columns: { id: true, name: true } }) : [];
  const an = new Map(accs.map((a) => [a.id, a.name]));
  const prevEngs = engs.filter((e) => {
    const start = e.actualStart ?? e.plannedStart;
    const end = e.actualEnd ?? e.plannedEnd;
    return [...GELEISTET].includes(e.status) && (!start || start <= to) && (!end || end >= from);
  });
  const tss = prevEngs.length ? await db.query.timesheets.findMany({ where: and(inArray(schema.timesheets.engagementId, prevEngs.map((e) => e.id)), eq(schema.timesheets.month, month)), columns: { engagementId: true, status: true } }) : [];
  const rows: MemberFacts[] = users.map((u) => {
    const mine = engs.filter((e) => e.internalUserId === u.id);
    const running = mine.filter((e) => RUNNING.includes(e.status)).sort((a, b) => (a.plannedEnd ?? "9999").localeCompare(b.plannedEnd ?? "9999"));
    const ended = mine.filter((e) => e.status === "ABGESCHLOSSEN").map((e) => e.actualEnd ?? e.plannedEnd).filter((x): x is string => !!x).sort();
    const pe = prevEngs.filter((e) => e.internalUserId === u.id);
    const ts = tss.filter((t) => pe.some((e) => e.id === t.engagementId));
    return {
      userId: u.id, name: u.displayName, lead: members.some((m) => m.userId === u.id && m.role === "LEITUNG"),
      teams: all ? [...new Set(members.filter((m) => m.userId === u.id).map((m) => teamNames.get(m.teamId) ?? ""))].filter(Boolean).sort((x, y) => x.localeCompare(y, "de")) : [],
      engagements: running.map((e) => ({ id: e.id, accountName: an.get(e.accountId) ?? "?", title: e.title, status: e.status, start: e.actualStart ?? e.plannedStart, end: e.actualEnd ?? e.plannedEnd, vkDay: vkDay(e.id, e.actualStart ?? e.plannedStart), vkNext: vkNext(e.id, e.actualStart ?? e.plannedStart), future: !!(e.actualStart ?? e.plannedStart) && (e.actualStart ?? e.plannedStart)! > today })),
      rate: { visible: levels.has(u.id), level: levels.get(u.id) ?? null },
      // e187: Eintrittsdatum – sichtbar und pflegbar wie das Level
      entry: levels.has(u.id) ? u.entryDate ?? null : null,
      revenue: revenue.get(u.id) ?? null,
      credits: credits.get(u.id) ?? null,
      creditsPrev: creditsPrev.get(u.id) ?? null,
      nextEnd: running.map((e) => e.plannedEnd).filter((x): x is string => !!x).sort()[0] ?? null,
      freeSince: running.length ? null : ended.at(-1) ?? null,
      timesheets: { expected: pe.length, uploaded: ts.length, confirmed: ts.filter((t) => t.status === "BESTAETIGT").length, missing: pe.filter((e) => !ts.some((t) => t.engagementId === e.id)).map((e) => ({ id: e.id, label: `${an.get(e.accountId) ?? "?"}${e.status === "ABGESCHLOSSEN" ? ` (abgeschlossen${e.actualEnd ?? e.plannedEnd ? ` ${(e.actualEnd ?? e.plannedEnd)!.split("-").reverse().join(".")}` : ""})` : ""}` })) },
    };
  }).sort((x, y) => x.name.localeCompare(y.name, "de"));
  return {
    team: { id: team.id, name: team.name, fromMoco: team.mocoUnitId != null, all },
    month, today, in56,
    rows,
    summary: {
      members: rows.length,
      inEngagement: rows.filter((r) => r.engagements.some((e) => e.status !== "GEPLANT" && !e.future)).length,
      withoutEngagement: rows.filter((r) => !r.engagements.length).length,
      endingSoon: rows.filter((r) => r.nextEnd && r.nextEnd >= today && r.nextEnd <= in56).length,
      timesheetsMissing: rows.reduce((s, r) => s + Math.max(0, r.timesheets.expected - r.timesheets.uploaded), 0),
    },
  };
}


/**
 * e187: Eintrittsdatum einer Person setzen oder leeren. Pflegt die Teamleitung für die Mitglieder ihres Linienteams
 * und die Geschäftsführung für alle – dieselbe Regel wie beim Ratecard-Level (nie für sich selbst als Teamleitung).
 */
export async function setEntryDate(actor: Actor, userId: string, date: string | null, today = new Date().toISOString().slice(0, 10)): Promise<void> {
  const { manageableUserIds } = await import("@/modules/ratecard/service");
  if (!(await manageableUserIds(actor)).has(userId)) throw new ForbiddenError("Das Eintrittsdatum pflegt die Teamleitung für ihr Team bzw. die Geschäftsführung.");
  if (date !== null) {
    const d = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) throw new ValidationError("Das Eintrittsdatum ist kein gültiges Datum.");
    if (date < "1990-01-01" || date > `${Number(today.slice(0, 4)) + 1}-12-31`) throw new ValidationError("Das Eintrittsdatum liegt außerhalb des plausiblen Bereichs.");
  }
  const u = await db.query.users.findFirst({ where: and(eq(schema.users.id, userId), eq(schema.users.workspaceId, actor.workspaceId)), columns: { id: true, entryDate: true } });
  if (!u) throw new NotFoundError("Person");
  if ((u.entryDate ?? null) === date) return;
  await db.transaction(async (tx) => {
    await tx.update(schema.users).set({ entryDate: date }).where(eq(schema.users.id, u.id));
    await recordAudit(tx, actor, "user.entry_date_set", "USER", u.id, { eintritt: date });
  });
}

import { and, eq, gte, inArray, ne } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { buildTeamActivity } from "@/modules/activity/service";
import { monthBounds, previousMonth } from "@/modules/timesheets/service";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";

/**
 * e94: Bereich für Teamleitungen (Linienführung). Teamleitungen tragen die disziplinarische Verantwortung für ihre
 * Teammitglieder und sehen Fakten zu ihnen – Einsätze, Timesheets, Aufgaben, Wochenfragen, Aktivität. Keine
 * Bewertungen, keine Ranglisten, keine Umsätze, keine Inhalte aus Kunden (Notizen, Einschätzungen, Einkäufe).
 * Team und Leitung kommen aus Moco (Tagesabgleich); die Geschäftsführung sieht alle Teams.
 */

const RUNNING = ["GEPLANT", "AKTIV", "PAUSIERT", "ENDET"];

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
  engagements: { id: string; accountName: string; title: string; status: string; end: string | null }[];
  nextEnd: string | null;
  freeSince: string | null;
  timesheets: { expected: number; uploaded: number; confirmed: number };
  tasks: { open: number; overdue: number; doneLast28: number };
  asks: { asked: number; answered: number };
  activity: { total: number; previous: number; checkins: number; lastDays: number | null } | null;
};

/** Fakten je Teammitglied. Sortiert nach Name – bewusst keine Reihenfolge nach Leistung. */
export async function teamFacts(actor: Actor, teamId: string, today = todayIso()) {
  if (!(await canLeadTeam(actor, teamId))) throw new ForbiddenError("Diese Übersicht sehen die Teamleitung und die Geschäftsführung.");
  const team = await db.query.teams.findFirst({ where: and(eq(schema.teams.id, teamId), eq(schema.teams.workspaceId, actor.workspaceId)) });
  if (!team) throw new NotFoundError("Team");
  const members = await db.query.teamMembers.findMany({ where: eq(schema.teamMembers.teamId, teamId) });
  const users = members.length ? await db.query.users.findMany({ where: and(inArray(schema.users.id, members.map((m) => m.userId)), eq(schema.users.status, "ACTIVE")), columns: { id: true, displayName: true } }) : [];
  const ids = users.map((u) => u.id);
  const month = previousMonth(today);
  const { from, to } = monthBounds(month);
  const in56 = plusDaysIso(today, 56);
  const weekAgo28 = new Date(Date.now() - 28 * 86400000);
  const asksFrom = plusDaysIso(today, -28);
  const [engs, done, open, asks, activity] = await Promise.all([
    ids.length ? db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), inArray(schema.engagements.internalUserId, ids), ne(schema.engagements.status, "ABGEBROCHEN")) }) : [],
    ids.length ? db.query.actions.findMany({ where: and(inArray(schema.actions.ownerUserId, ids), eq(schema.actions.status, "ERLEDIGT"), gte(schema.actions.updatedAt, weekAgo28)), columns: { ownerUserId: true } }) : [],
    ids.length ? db.query.actions.findMany({ where: and(inArray(schema.actions.ownerUserId, ids), inArray(schema.actions.status, ["ANGENOMMEN", "IN_ARBEIT", "BLOCKIERT"])), columns: { ownerUserId: true, dueDate: true } }) : [],
    ids.length ? db.query.knowledgeAsks.findMany({ where: and(inArray(schema.knowledgeAsks.userId, ids), gte(schema.knowledgeAsks.weekStart, asksFrom)), columns: { userId: true, status: true } }) : [],
    buildTeamActivity(actor, { teamIds: [teamId] }).catch(() => []),
  ]);
  const accIds = [...new Set(engs.map((e) => e.accountId))];
  const accs = accIds.length ? await db.query.accounts.findMany({ where: inArray(schema.accounts.id, accIds), columns: { id: true, name: true } }) : [];
  const an = new Map(accs.map((a) => [a.id, a.name]));
  const prevEngs = engs.filter((e) => {
    const start = e.actualStart ?? e.plannedStart;
    const end = e.actualEnd ?? e.plannedEnd;
    return ["AKTIV", "PAUSIERT", "ENDET", "ABGESCHLOSSEN"].includes(e.status) && (!start || start <= to) && (!end || end >= from);
  });
  const tss = prevEngs.length ? await db.query.timesheets.findMany({ where: and(inArray(schema.timesheets.engagementId, prevEngs.map((e) => e.id)), eq(schema.timesheets.month, month)), columns: { engagementId: true, status: true } }) : [];
  const act = new Map((activity[0]?.members ?? []).map((m) => [m.userId, m]));
  const rows: MemberFacts[] = users.map((u) => {
    const mine = engs.filter((e) => e.internalUserId === u.id);
    const running = mine.filter((e) => RUNNING.includes(e.status)).sort((a, b) => (a.plannedEnd ?? "9999").localeCompare(b.plannedEnd ?? "9999"));
    const ended = mine.filter((e) => e.status === "ABGESCHLOSSEN").map((e) => e.actualEnd ?? e.plannedEnd).filter((x): x is string => !!x).sort();
    const pe = prevEngs.filter((e) => e.internalUserId === u.id);
    const ts = tss.filter((t) => pe.some((e) => e.id === t.engagementId));
    const a = act.get(u.id);
    const ask = asks.filter((x) => x.userId === u.id);
    return {
      userId: u.id, name: u.displayName, lead: members.find((m) => m.userId === u.id)?.role === "LEITUNG",
      engagements: running.map((e) => ({ id: e.id, accountName: an.get(e.accountId) ?? "?", title: e.title, status: e.status, end: e.actualEnd ?? e.plannedEnd })),
      nextEnd: running.map((e) => e.plannedEnd).filter((x): x is string => !!x).sort()[0] ?? null,
      freeSince: running.length ? null : ended.at(-1) ?? null,
      timesheets: { expected: pe.length, uploaded: ts.length, confirmed: ts.filter((t) => t.status === "BESTAETIGT").length },
      tasks: { open: open.filter((x) => x.ownerUserId === u.id).length, overdue: open.filter((x) => x.ownerUserId === u.id && x.dueDate && x.dueDate < today).length, doneLast28: done.filter((x) => x.ownerUserId === u.id).length },
      asks: { asked: ask.length, answered: ask.filter((x) => x.status !== "OFFEN").length },
      activity: a ? { total: a.total, previous: a.previousTotal, checkins: a.checkinsErledigt, lastDays: a.lastActivityDays } : null,
    };
  }).sort((x, y) => x.name.localeCompare(y.name, "de"));
  return {
    team: { id: team.id, name: team.name, fromMoco: team.mocoUnitId != null },
    month, today, in56, days: activity[0]?.days ?? 28,
    rows,
    summary: {
      members: rows.length,
      inEngagement: rows.filter((r) => r.engagements.some((e) => e.status !== "GEPLANT")).length,
      withoutEngagement: rows.filter((r) => !r.engagements.length).length,
      endingSoon: rows.filter((r) => r.nextEnd && r.nextEnd >= today && r.nextEnd <= in56).length,
      timesheetsMissing: rows.reduce((s, r) => s + Math.max(0, r.timesheets.expected - r.timesheets.uploaded), 0),
      tasksOverdue: rows.reduce((s, r) => s + r.tasks.overdue, 0),
    },
  };
}


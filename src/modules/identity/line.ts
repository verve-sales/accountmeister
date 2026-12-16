import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import type { Actor } from "./actor";

/**
 * e184: Die eine Regel für „Teamleitung“ überall dort, wo es um Vertrauliches geht (Kompetenzen, Ratecard, Umsatz und
 * Credits der Mitglieder, Credit-Pitches): Teamleitung ist, wer ein aktives Linienteam leitet. Arbeitsteams
 * (Projekt-, Backoffice-, Management-Eingang) machen niemanden zur Teamleitung; das Funktionsteam Sales Operations nie.
 */

async function activeLineTeamIds(workspaceId: string, teamIds: string[]): Promise<Set<string>> {
  if (!teamIds.length) return new Set();
  const teams = await db.query.teams.findMany({ where: and(inArray(schema.teams.id, teamIds), eq(schema.teams.workspaceId, workspaceId), eq(schema.teams.isActive, true), eq(schema.teams.isLine, true)), columns: { id: true, key: true } });
  return new Set(teams.filter((t) => t.key !== "SALES_OPS").map((t) => t.id));
}

/** Linienteams, die der Akteur leitet. */
export async function ledLineTeamIds(actor: Actor): Promise<string[]> {
  const rows = await db.query.teamMembers.findMany({ where: and(eq(schema.teamMembers.userId, actor.userId), eq(schema.teamMembers.role, "LEITUNG")), columns: { teamId: true } });
  return [...(await activeLineTeamIds(actor.workspaceId, rows.map((r) => r.teamId)))];
}

/** Wer von den genannten Personen leitet selbst ein Linienteam? */
export async function lineLeadUserIds(workspaceId: string, userIds: string[]): Promise<Set<string>> {
  if (!userIds.length) return new Set();
  const rows = await db.query.teamMembers.findMany({ where: and(inArray(schema.teamMembers.userId, userIds), eq(schema.teamMembers.role, "LEITUNG")), columns: { userId: true, teamId: true } });
  const line = await activeLineTeamIds(workspaceId, [...new Set(rows.map((r) => r.teamId))]);
  return new Set(rows.filter((r) => line.has(r.teamId)).map((r) => r.userId));
}

/**
 * Mitglieder der Linienteams, die der Akteur leitet – ohne ihn selbst und ohne Personen, die selbst ein Linienteam
 * leiten (Teamleitungen sehen einander nie; sie sieht nur die Geschäftsführung). Nur aktive Personen des Arbeitsraums.
 */
export async function lineMemberIds(actor: Actor): Promise<Set<string>> {
  const out = new Set<string>();
  const teams = await ledLineTeamIds(actor);
  if (!teams.length) return out;
  const members = await db.query.teamMembers.findMany({ where: inArray(schema.teamMembers.teamId, teams), columns: { userId: true } });
  const ids = [...new Set(members.map((m) => m.userId))];
  if (!ids.length) return out;
  const [leads, active] = await Promise.all([
    lineLeadUserIds(actor.workspaceId, ids),
    db.query.users.findMany({ where: and(inArray(schema.users.id, ids), eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true } }),
  ]);
  for (const u of active) if (!leads.has(u.id) && u.id !== actor.userId) out.add(u.id);
  return out;
}

/** Die Teamleitungen einer Person: wer ein Linienteam leitet, in dem sie Mitglied ist. Leer, wenn sie selbst ein Linienteam leitet. */
export async function lineLeadsOf(workspaceId: string, userId: string): Promise<string[]> {
  if ((await lineLeadUserIds(workspaceId, [userId])).has(userId)) return [];
  const mine = await db.query.teamMembers.findMany({ where: eq(schema.teamMembers.userId, userId), columns: { teamId: true } });
  const line = await activeLineTeamIds(workspaceId, mine.map((m) => m.teamId));
  if (!line.size) return [];
  const leads = await db.query.teamMembers.findMany({ where: and(inArray(schema.teamMembers.teamId, [...line]), eq(schema.teamMembers.role, "LEITUNG")), columns: { userId: true } });
  const ids = [...new Set(leads.map((l) => l.userId))].filter((id) => id !== userId);
  if (!ids.length) return [];
  const active = await db.query.users.findMany({ where: and(inArray(schema.users.id, ids), eq(schema.users.workspaceId, workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true } });
  return active.map((u) => u.id);
}

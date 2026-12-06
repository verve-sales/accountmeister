import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { isBackoffice } from "@/modules/conversion/profile";
import { INTERNAL_ROLES, type InternalRole } from "@/modules/provision/model";

/**
 * e114: Ratecard. Regeln:
 *  - Tabelle sehen: Sales Operations, Backoffice, Geschäftsführung, Teamleitungen.
 *  - „Satz/h“ und „max. Zielgehalt“: nur Geschäftsführung und Teamleitungen.
 *  - Tabelle pflegen: Geschäftsführung.
 *  - Level einer Person sehen und pflegen: Teamleitung für die Mitglieder ihrer Teams (nicht für andere Teamleitungen),
 *    Geschäftsführung für alle internen Personen – auch für sich selbst. Sonst sieht oder pflegt niemand das eigene Level.
 *  - e115: Die Tabelle ist die eine Quelle – auch der Provisionsrechner liest Stufen und Tagessätze von hier.
 */

export type RateLevel = { code: string; sortOrder: number; title: string; dayRate: number | null; hourlyRate: number | null; baseHourly: number | null; maxSalary: number | null };

const isCeo = (a: Actor) => hasRole(a, "CEO");

async function ledTeamIds(actor: Actor): Promise<string[]> {
  const rows = await db.query.teamMembers.findMany({ where: and(eq(schema.teamMembers.userId, actor.userId), eq(schema.teamMembers.role, "LEITUNG")), columns: { teamId: true } });
  if (!rows.length) return [];
  const teams = await db.query.teams.findMany({ where: and(inArray(schema.teams.id, rows.map((r) => r.teamId)), eq(schema.teams.workspaceId, actor.workspaceId), eq(schema.teams.isActive, true)), columns: { id: true, key: true } });
  return teams.filter((t) => t.key !== "SALES_OPS").map((t) => t.id);
}

export async function isTeamLead(actor: Actor): Promise<boolean> {
  return (await ledTeamIds(actor)).length > 0;
}

export async function canSeeRateCard(actor: Actor): Promise<boolean> {
  return isCeo(actor) || actor.roles.has("SALES_OPS") || (await isBackoffice(actor)) || (await isTeamLead(actor));
}

export async function canSeeRateCardDetails(actor: Actor): Promise<boolean> {
  return isCeo(actor) || (await isTeamLead(actor));
}

export async function listRateCard(actor: Actor): Promise<{ levels: RateLevel[]; details: boolean; editable: boolean }> {
  if (!(await canSeeRateCard(actor))) throw new ForbiddenError("Die Ratecard sehen Sales Operations, Backoffice, Geschäftsführung und Teamleitungen.");
  const details = await canSeeRateCardDetails(actor);
  const rows = await db.query.rateCardLevels.findMany({ where: eq(schema.rateCardLevels.workspaceId, actor.workspaceId) });
  const levels = rows
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((r) => ({ code: r.code, sortOrder: r.sortOrder, title: r.title, dayRate: r.dayRate, hourlyRate: r.hourlyRate, baseHourly: details ? r.baseHourly : null, maxSalary: details ? r.maxSalary : null }));
  return { levels, details, editable: isCeo(actor) };
}

/** „1.012,00 €“, „126,50“, „92000“ → Zahl */
export function parseMoney(s: string | undefined): number | null {
  const t = (s ?? "").replace(/[€\s ]/g, "");
  if (!t) return null;
  const n = /,\d{1,2}$/.test(t) ? Number(t.replace(/\./g, "").replace(",", ".")) : /^\d{1,3}(\.\d{3})+$/.test(t) ? Number(t.replace(/\./g, "")) : Number(t.replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

/**
 * Tabelle aus Excel einfügen (Tabulator getrennt; auch zwei oder mehr Leerzeichen). Spalten wie in der Übersicht:
 * Berater-Level · Satz/h · Stufe · Ratecard Verve (Tag) · Ratecard Verve/h · max Zielgehalt. Kopfzeile wird übersprungen.
 */
export function parseRateCard(text: string): RateLevel[] {
  const out: RateLevel[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const cells = (line.includes("\t") ? line.split("\t") : line.split(/\s{2,}/)).map((c) => c.trim());
    if (cells.length < 4 || !/^\d{1,2}[a-z]?$/i.test(cells[0]!)) continue;
    const [code, base, title, day, hour, salary] = cells;
    if (!title) continue;
    out.push({ code: code!.toLowerCase(), sortOrder: out.length + 1, title: title.replace(/\s+/g, " "), baseHourly: parseMoney(base), dayRate: parseMoney(day), hourlyRate: parseMoney(hour) ?? (parseMoney(day) != null ? Math.round((parseMoney(day)! / 8) * 100) / 100 : null), maxSalary: parseMoney(salary) });
  }
  return out;
}

export async function importRateCard(actor: Actor, text: string): Promise<number> {
  if (!isCeo(actor)) throw new ForbiddenError("Die Ratecard pflegt die Geschäftsführung.");
  const levels = parseRateCard(text);
  if (!levels.length) throw new ValidationError("Keine Zeilen erkannt. Bitte die Tabelle aus Excel einfügen: Level, Satz/h, Stufe, Ratecard (Tag), Ratecard/h, max. Zielgehalt.");
  const codes = new Set(levels.map((l) => l.code));
  if (codes.size !== levels.length) throw new ValidationError("Ein Level kommt doppelt vor.");
  const used = await db.query.userRateLevels.findMany({ where: eq(schema.userRateLevels.workspaceId, actor.workspaceId), columns: { levelCode: true } });
  const missing = [...new Set(used.map((u) => u.levelCode))].filter((c) => !codes.has(c));
  if (missing.length) throw new ValidationError(`Level ${missing.join(", ")} ist Personen zugeordnet und fehlt in der neuen Tabelle – bitte erst umstellen.`);
  await db.transaction(async (tx) => {
    await tx.delete(schema.rateCardLevels).where(eq(schema.rateCardLevels.workspaceId, actor.workspaceId));
    await tx.insert(schema.rateCardLevels).values(levels.map((l) => ({ workspaceId: actor.workspaceId, code: l.code, sortOrder: l.sortOrder, title: l.title, baseHourly: l.baseHourly, dayRate: l.dayRate, hourlyRate: l.hourlyRate, maxSalary: l.maxSalary, updatedBy: actor.userId })));
  });
  await recordAudit(db, actor, "ratecard.imported", "WORKSPACE", actor.workspaceId, { level: levels.map((l) => l.code) });
  return levels.length;
}

/** Wessen Level darf der Akteur sehen und pflegen? (GF: alle internen außer sich; Teamleitung: Mitglieder ihrer Teams, keine Teamleitungen.) */
export async function manageableUserIds(actor: Actor): Promise<Set<string>> {
  const out = new Set<string>();
  if (isCeo(actor)) {
    const users = await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true } });
    for (const u of users) out.add(u.id);
  } else {
    const teams = await ledTeamIds(actor);
    if (!teams.length) return out;
    const members = await db.query.teamMembers.findMany({ where: inArray(schema.teamMembers.teamId, teams), columns: { userId: true } });
    const ids = [...new Set(members.map((m) => m.userId))];
    const leads = ids.length ? await db.query.teamMembers.findMany({ where: and(inArray(schema.teamMembers.userId, ids), eq(schema.teamMembers.role, "LEITUNG")), columns: { userId: true } }) : [];
    const leadIds = new Set(leads.map((l) => l.userId));
    for (const id of ids) if (!leadIds.has(id)) out.add(id);
  }
  if (!isCeo(actor)) out.delete(actor.userId);
  return out;
}

export type PersonLevel = { code: string; title: string; dayRate: number | null };

/** Level der Personen, die der Akteur sehen darf (andere fehlen in der Antwort). */
export async function levelsFor(actor: Actor, userIds: string[]): Promise<Map<string, PersonLevel | null>> {
  const allowed = await manageableUserIds(actor);
  const ids = userIds.filter((id) => allowed.has(id));
  const out = new Map<string, PersonLevel | null>();
  if (!ids.length) return out;
  const [rows, levels] = await Promise.all([
    db.query.userRateLevels.findMany({ where: inArray(schema.userRateLevels.userId, ids) }),
    db.query.rateCardLevels.findMany({ where: eq(schema.rateCardLevels.workspaceId, actor.workspaceId) }),
  ]);
  for (const id of ids) {
    const r = rows.find((x) => x.userId === id);
    const l = r ? levels.find((x) => x.code === r.levelCode) : null;
    out.set(id, r ? { code: r.levelCode, title: l?.title ?? "?", dayRate: l?.dayRate ?? null } : null);
  }
  return out;
}

export async function setUserLevel(actor: Actor, userId: string, code: string | null): Promise<void> {
  if (userId === actor.userId && !isCeo(actor)) throw new ForbiddenError("Das eigene Ratecard-Level pflegt man nicht selbst.");
  if (!(await manageableUserIds(actor)).has(userId)) throw new ForbiddenError("Das Level pflegt die Teamleitung für ihr Team bzw. die Geschäftsführung; Teamleitungen nur die Geschäftsführung.");
  const target = await db.query.users.findFirst({ where: and(eq(schema.users.id, userId), eq(schema.users.workspaceId, actor.workspaceId)), columns: { id: true } });
  if (!target) throw new NotFoundError("Person");
  const prev = await db.query.userRateLevels.findFirst({ where: eq(schema.userRateLevels.userId, userId) });
  if (!code) {
    if (prev) await db.delete(schema.userRateLevels).where(eq(schema.userRateLevels.userId, userId));
  } else {
    const level = await db.query.rateCardLevels.findFirst({ where: and(eq(schema.rateCardLevels.workspaceId, actor.workspaceId), eq(schema.rateCardLevels.code, code.toLowerCase())) });
    if (!level) throw new ValidationError("Dieses Level gibt es in der Ratecard nicht.");
    await db.insert(schema.userRateLevels).values({ userId, workspaceId: actor.workspaceId, levelCode: level.code, setBy: actor.userId, setAt: new Date() }).onConflictDoUpdate({ target: schema.userRateLevels.userId, set: { levelCode: level.code, setBy: actor.userId, setAt: new Date() } });
  }
  await recordAudit(db, actor, "ratecard.level_set", "USER", userId, { level: code ?? null, vorher: prev?.levelCode ?? null });
}

/**
 * e115: Interne Rollen für den Provisionsrechner aus der zentralen Ratecard (Stufe und Ratecard-Tagessatz – wie bisher
 * im Rechner sichtbar; kein Satz/h, kein Zielgehalt). Solange keine Ratecard hinterlegt ist, gilt die frühere feste Liste.
 */
export async function provisionRoles(workspaceId: string): Promise<InternalRole[]> {
  const rows = (await db.query.rateCardLevels.findMany({ where: eq(schema.rateCardLevels.workspaceId, workspaceId) })).filter((r) => r.dayRate != null).sort((a, b) => a.sortOrder - b.sortOrder);
  return rows.length ? rows.map((r) => ({ key: `L${r.code}`, label: r.title, ek: r.dayRate! })) : INTERNAL_ROLES;
}

/** Für die GF-Pflege: alle Personen mit Level, Teamleitungen markiert. */
export async function levelRoster(actor: Actor): Promise<{ userId: string; name: string; lead: boolean; level: PersonLevel | null }[]> {
  if (!isCeo(actor)) throw new ForbiddenError("Die Übersicht aller Level sieht die Geschäftsführung.");
  const ids = [...(await manageableUserIds(actor))];
  if (!ids.length) return [];
  const [users, leads, lv] = await Promise.all([
    db.query.users.findMany({ where: inArray(schema.users.id, ids), columns: { id: true, displayName: true } }),
    db.query.teamMembers.findMany({ where: and(inArray(schema.teamMembers.userId, ids), eq(schema.teamMembers.role, "LEITUNG")), columns: { userId: true } }),
    levelsFor(actor, ids),
  ]);
  const leadIds = new Set(leads.map((l) => l.userId));
  return users.map((u) => ({ userId: u.id, name: u.displayName, lead: leadIds.has(u.id), level: lv.get(u.id) ?? null })).sort((a, b) => Number(b.lead) - Number(a.lead) || a.name.localeCompare(b.name, "de"));
}

/**
 * e140: Ratecard als Datei – Excel (erstes Tabellenblatt), CSV oder Text. Wird in dieselbe Tabellenform gebracht wie das
 * Einfügen aus Excel; danach gelten dieselben Regeln (Kopfzeile wird übersprungen, zugeordnete Level müssen bleiben).
 */
export async function rateCardTextFromFile(name: string, buf: Buffer): Promise<string> {
  const lower = name.toLowerCase();
  if (lower.endsWith(".xlsx")) {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.worksheets[0];
    if (!ws) throw new ValidationError("Die Excel-Datei enthält kein Tabellenblatt.");
    const lines: string[] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals = (row.values as unknown[]).slice(1).map((v) => {
        if (v == null) return "";
        if (typeof v === "object" && v !== null && "result" in (v as Record<string, unknown>)) return String((v as { result: unknown }).result ?? "");
        if (typeof v === "object" && v !== null && "richText" in (v as Record<string, unknown>)) return ((v as { richText: { text: string }[] }).richText ?? []).map((r) => r.text).join("");
        return String(v);
      });
      lines.push(vals.join("\t"));
    });
    return lines.join("\n");
  }
  const text = buf.toString("utf8").replace(/^﻿/, "");
  if (lower.endsWith(".csv")) return text.split(/\r?\n/).map((l) => (l.includes(";") ? l.split(";") : l.split(",")).map((c) => c.trim().replace(/^"|"$/g, "")).join("\t")).join("\n");
  return text;
}

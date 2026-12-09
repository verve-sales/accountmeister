import { and, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { NEXT_CHANCE_STEP } from "@/lib/chanceStages";
import { OFFENE_STUFEN } from "@/modules/kennzahlen/chancen";
import { BEAUFTRAGT } from "@/modules/kennzahlen/regeln";

/**
 * e84: Eine Quelle für „in Stufe seit“ und „nächster Schritt“ einer Chance – Board, Chancenliste, GF-Start und
 * Kurzansicht nutzen dieselben Regeln, damit dieselbe Chance überall dasselbe zeigt.
 *
 * - In Stufe seit: Tage seit dem letzten Stufenwechsel (Protokoll), sonst seit Anlage. Nicht „zuletzt geändert“ –
 *   eine bearbeitete Beschreibung macht die Chance nicht jünger.
 * - Nächster Schritt: läuft schon ein Einsatz und die Stufe ist noch offen → „Beauftragung erfassen“; sonst der Schritt
 *   der Stufe. Eine geplante Aufgabe steht zusätzlich dahinter, ersetzt ihn aber nicht.
 */
export type ChanceFacts = { daysInStage: number; stageLag: boolean; next: string | null; planned: { title: string; due: string | null } | null };

const OPEN: string[] = [...OFFENE_STUFEN];
const dayIso = (d: Date) => d.toISOString().slice(0, 10);

export function nextStepOf(status: string, stageLag: boolean): string | null {
  if (stageLag && OPEN.includes(status)) return "Beauftragung erfassen";
  return NEXT_CHANCE_STEP[status]?.label ?? null;
}

export async function chanceFacts(opps: { id: string; status: string; createdAt: Date }[], now = new Date()): Promise<Map<string, ChanceFacts>> {
  const out = new Map<string, ChanceFacts>();
  const ids = opps.map((o) => o.id);
  if (!ids.length) return out;
  const [events, running, actions] = await Promise.all([
    db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectType, "OPPORTUNITY"), inArray(schema.auditEvents.objectId, ids), eq(schema.auditEvents.action, "opportunity.status_changed")), orderBy: desc(schema.auditEvents.at), columns: { objectId: true, at: true } }),
    db.query.engagements.findMany({ where: and(inArray(schema.engagements.opportunityId, ids), inArray(schema.engagements.status, [...BEAUFTRAGT])), columns: { opportunityId: true } }),
    db.query.actions.findMany({ where: and(inArray(schema.actions.opportunityId, ids), inArray(schema.actions.status, ["VORGESCHLAGEN", "ANGENOMMEN", "IN_ARBEIT", "BLOCKIERT"])), columns: { opportunityId: true, title: true, dueDate: true } }),
  ]);
  const lastChange = new Map<string, Date>();
  for (const e of events) if (!lastChange.has(e.objectId)) lastChange.set(e.objectId, e.at);
  const run = new Set(running.map((r) => r.opportunityId));
  const today = Date.parse(`${dayIso(now)}T00:00:00Z`);
  for (const o of opps) {
    const since = lastChange.get(o.id) ?? o.createdAt;
    const stageLag = OPEN.includes(o.status) && run.has(o.id);
    const planned = actions.filter((a) => a.opportunityId === o.id).sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"))[0] ?? null;
    out.set(o.id, {
      daysInStage: Math.max(0, Math.round((today - Date.parse(`${dayIso(since)}T00:00:00Z`)) / 86400000)),
      stageLag,
      next: nextStepOf(o.status, stageLag),
      planned: planned ? { title: planned.title, due: planned.dueDate } : null,
    });
  }
  return out;
}

export { sinceLabel } from "@/lib/since";

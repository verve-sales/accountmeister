import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import type { Actor } from "@/modules/identity/actor";

/**
 * e82: Zwei Zielwerte für den Soll-Ist-Vergleich auf der GF-Startseite – Planumsatz je Monat (laufende Einsätze, Regeln in kennzahlen/planumsatz)
 * und Köpfe im Einsatz. Leer = kein Ziel, dann zeigt die Startseite keinen Vergleich.
 */
export type Targets = { revenueMonth: number | null; heads: number | null };

export async function loadTargets(workspaceId: string): Promise<Targets> {
  const ws = await db.query.workspaces.findFirst({ where: eq(schema.workspaces.id, workspaceId), columns: { settings: true } });
  const t = ((ws?.settings ?? {}) as { targets?: Partial<Targets> }).targets ?? {};
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  return { revenueMonth: n(t.revenueMonth), heads: n(t.heads) };
}

export async function saveTargets(actor: Actor, raw: Record<string, unknown>): Promise<Targets> {
  if (!actor.roles.has("CEO") && !actor.roles.has("ADMIN")) throw new ForbiddenError("Ziele für die Übersicht stellt die Geschäftsführung ein.");
  const num = (v: unknown, label: string, max: number) => {
    const t = String(v ?? "").trim().replace(/\./g, "").replace(",", ".");
    if (!t) return null;
    const x = Number(t);
    if (!Number.isFinite(x) || x < 0 || x > max) throw new ValidationError(`${label}: bitte eine Zahl zwischen 0 und ${max.toLocaleString("de-DE")} (leer = kein Ziel).`);
    return x === 0 ? null : Math.round(x);
  };
  const next: Targets = { revenueMonth: num(raw.revenueMonth, "Planumsatz je Monat", 100_000_000), heads: num(raw.heads, "Köpfe im Einsatz", 10_000) };
  const ws = await db.query.workspaces.findFirst({ where: eq(schema.workspaces.id, actor.workspaceId) });
  await db.update(schema.workspaces).set({ settings: { ...((ws?.settings as Record<string, unknown>) ?? {}), targets: next }, updatedAt: new Date() }).where(eq(schema.workspaces.id, actor.workspaceId));
  return next;
}

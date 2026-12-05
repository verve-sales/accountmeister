import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db/client";
import { ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/identity/actor";
import { AREAS, ENTRY_CODE, ENTRY_STATUS, SCALES, type Area } from "./levels";
import { canArea, requireArea } from "./policy";

/**
 * e129 Katalog: Abbild des Academy-Katalogs. Die Academy führt ihn und vergibt die Nummern; der Accountmeister
 * übernimmt ihn (täglich über die Schnittstelle oder als Datei) und ändert ihn nie selbst.
 */

/** Form von Abruf 1 (GET /api/v1/catalog). Unbekannte zusätzliche Felder werden ignoriert. */
export const catalogSchema = z.object({
  catalogVersion: z.string().trim().min(1).max(20),
  entries: z
    .array(
      z.object({
        id: z.string().regex(ENTRY_CODE, "Nummer muss die Form VK-0001 haben"),
        area: z.enum(AREAS),
        group: z.string().trim().max(120).nullish(),
        name: z.string().trim().min(1).max(200),
        description: z.string().trim().max(1000).nullish(),
        scale: z.enum(SCALES).default("LEVEL_4"),
        anchors: z.record(z.string(), z.string().max(1000).nullable()).nullish(),
        tracksLastUsed: z.boolean().default(false),
        status: z.enum(ENTRY_STATUS).default("VALID"),
        successors: z.array(z.string().regex(ENTRY_CODE)).default([]),
        legacyRef: z.string().max(40).nullish(),
      }),
    )
    .min(1)
    .max(2000),
});
export type CatalogPayload = z.infer<typeof catalogSchema>;

export type CatalogEntry = { id: string; code: string; area: Area; group: string | null; name: string; description: string | null; scale: string; anchors: Record<string, string | null> | null; status: string; legacyRef: string | null };

export async function listCatalog(actor: Actor): Promise<{ version: string | null; syncedAt: Date | null; entries: CatalogEntry[]; canImport: boolean }> {
  await requireArea(actor, "catalog.view");
  const [rows, state] = await Promise.all([
    db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, actor.workspaceId) }),
    db.query.skillSyncState.findFirst({ where: eq(schema.skillSyncState.workspaceId, actor.workspaceId) }),
  ]);
  const entries = rows
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((r) => ({ id: r.id, code: r.code, area: r.area as Area, group: r.groupName, name: r.name, description: r.description, scale: r.scale, anchors: r.anchors ?? null, status: r.status, legacyRef: r.legacyRef }));
  return { version: state?.catalogVersion ?? null, syncedAt: state?.catalogSyncedAt ?? null, entries, canImport: await canArea(actor, "catalog.import") };
}

export type CatalogResult = { version: string; neu: number; geaendert: number; unveraendert: number; fehlen: string[] };

/**
 * Katalogstand übernehmen. Einträge werden angelegt oder aktualisiert, nie gelöscht: Eine Nummer, die im neuen Stand
 * fehlt, bleibt stehen und wird gemeldet (stillgelegt wird ein Eintrag nur durch die Academy, über „RETIRED“).
 */
export async function applyCatalog(workspaceId: string, payload: CatalogPayload): Promise<CatalogResult> {
  const codes = new Set<string>();
  for (const e of payload.entries) {
    if (codes.has(e.id)) throw new ValidationError(`Die Nummer ${e.id} kommt im Katalog doppelt vor.`);
    codes.add(e.id);
  }
  const out: CatalogResult = { version: payload.catalogVersion, neu: 0, geaendert: 0, unveraendert: 0, fehlen: [] };
  await db.transaction(async (tx) => {
    const existing = await tx.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, workspaceId) });
    const byCode = new Map(existing.map((e) => [e.code, e]));
    for (const e of payload.entries) {
      const next = { area: e.area, groupName: e.group ?? null, name: e.name, description: e.description ?? null, scale: e.scale, anchors: e.anchors ?? null, tracksLastUsed: e.tracksLastUsed, status: e.status, successors: e.successors, legacyRef: e.legacyRef ?? null };
      const cur = byCode.get(e.id);
      if (!cur) {
        await tx.insert(schema.skillEntries).values({ workspaceId, code: e.id, catalogVersion: payload.catalogVersion, ...next });
        out.neu++;
        continue;
      }
      // die Skala eines Eintrags ändert sich nie – sonst würden gespeicherte Stufen ihre Bedeutung verlieren
      if (cur.scale !== e.scale) throw new ValidationError(`${e.id}: Die Skala eines Eintrags darf sich nicht ändern (${cur.scale} → ${e.scale}).`);
      const same = JSON.stringify([cur.area, cur.groupName, cur.name, cur.description, cur.anchors ?? null, cur.tracksLastUsed, cur.status, cur.successors, cur.legacyRef]) === JSON.stringify([next.area, next.groupName, next.name, next.description, next.anchors, next.tracksLastUsed, next.status, next.successors, next.legacyRef]);
      if (same) out.unveraendert++;
      else {
        await tx.update(schema.skillEntries).set({ ...next, catalogVersion: payload.catalogVersion, updatedAt: new Date() }).where(and(eq(schema.skillEntries.id, cur.id), eq(schema.skillEntries.workspaceId, workspaceId)));
        out.geaendert++;
      }
    }
    out.fehlen = existing.filter((e) => !codes.has(e.code) && e.status !== "RETIRED").map((e) => e.code).sort();
    await tx
      .insert(schema.skillSyncState)
      .values({ workspaceId, catalogVersion: payload.catalogVersion, catalogSyncedAt: new Date() })
      .onConflictDoUpdate({ target: schema.skillSyncState.workspaceId, set: { catalogVersion: payload.catalogVersion, catalogSyncedAt: new Date() } });
  });
  return out;
}

/** Katalog als Datei übernehmen (gleiche Form wie Abruf 1) – für die Zeit, bis die Schnittstelle der Academy steht. */
export async function importCatalogJson(actor: Actor, text: string): Promise<CatalogResult> {
  await requireArea(actor, "catalog.import");
  if (text.length > 2_000_000) throw new ValidationError("Die Datei ist zu groß.");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ValidationError("Das ist kein gültiges JSON. Bitte den Inhalt der Katalogdatei der Academy einfügen.");
  }
  const parsed = catalogSchema.safeParse(raw);
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    throw new ValidationError(`Katalog nicht übernommen – ${i.path.join(".") || "Datei"}: ${i.message}`);
  }
  const r = await applyCatalog(actor.workspaceId, parsed.data);
  await recordAudit(db, actor, "skills.catalog_imported", "WORKSPACE", actor.workspaceId, { stand: r.version, neu: r.neu, geaendert: r.geaendert, fehlen: r.fehlen.length });
  return r;
}

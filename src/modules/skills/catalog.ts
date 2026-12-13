import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db/client";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/identity/actor";
import { AREAS, ENTRY_CODE, ENTRY_STATUS, SCALES, type Area } from "./levels";
import { suggestedAnchors } from "./standard-anchors";
import { STANDARD_CATALOG } from "./standard-catalog";
import { rederiveSuggestions } from "./cvimport";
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

export async function listCatalog(actor: Actor): Promise<{ version: string | null; syncedAt: Date | null; entries: CatalogEntry[]; canImport: boolean; canEdit: boolean }> {
  await requireArea(actor, "catalog.view");
  const [rows, state] = await Promise.all([
    db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, actor.workspaceId) }),
    db.query.skillSyncState.findFirst({ where: eq(schema.skillSyncState.workspaceId, actor.workspaceId) }),
  ]);
  const entries = rows
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((r) => ({ id: r.id, code: r.code, area: r.area as Area, group: r.groupName, name: r.name, description: r.description, scale: r.scale, anchors: r.anchors ?? null, status: r.status, legacyRef: r.legacyRef }));
  return { version: state?.catalogVersion ?? null, syncedAt: state?.catalogSyncedAt ?? null, entries, canImport: await canArea(actor, "catalog.import"), canEdit: await canArea(actor, "catalog.edit") };
}

export type CatalogResult = { version: string; neu: number; geaendert: number; unveraendert: number; fehlen: string[]; /** e172: Personen, für die aus gespeicherten CV-Begriffen neue Vorschläge entstanden sind */ neueVorschlaege?: string[] };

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
  // e172: neuer oder geänderter Katalog – Vorschläge aus gespeicherten CV-Begriffen nachziehen (gleich auf welchem Weg er kam)
  if (out.neu || out.geaendert) out.neueVorschlaege = await rederiveSuggestions(workspaceId);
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

// --- e131: Startbestand und Pflege durch die Geschäftsführung (solange der Austausch mit der Academy aus ist) ----------

/** Katalogstand 2027.1 aus dem Konzept laden – nur in einen leeren Katalog, damit keine Pflege überschrieben wird. */
export async function loadStandardCatalog(actor: Actor): Promise<CatalogResult> {
  await requireArea(actor, "catalog.import");
  const any = await db.query.skillEntries.findFirst({ where: eq(schema.skillEntries.workspaceId, actor.workspaceId), columns: { id: true } });
  if (any) throw new ValidationError("Der Katalog ist schon gefüllt. Der Startbestand lässt sich nur in einen leeren Katalog laden.");
  const r = await applyCatalog(actor.workspaceId, STANDARD_CATALOG);
  await recordAudit(db, actor, "skills.catalog_loaded", "WORKSPACE", actor.workspaceId, { stand: r.version, neu: r.neu });
  return r;
}

export type EntryDetail = CatalogEntry & { tracksLastUsed: boolean; successors: string[]; profiles: number; canEdit: boolean };

export async function getEntry(actor: Actor, entryId: string): Promise<EntryDetail> {
  await requireArea(actor, "catalog.view");
  const e = await db.query.skillEntries.findFirst({ where: and(eq(schema.skillEntries.id, entryId), eq(schema.skillEntries.workspaceId, actor.workspaceId)) });
  if (!e) throw new NotFoundError("Katalogeintrag");
  const used = await db.query.skillProfileRequirements.findMany({ where: eq(schema.skillProfileRequirements.entryId, e.id), columns: { profileId: true } });
  return { id: e.id, code: e.code, area: e.area as Area, group: e.groupName, name: e.name, description: e.description, scale: e.scale, anchors: e.anchors ?? null, status: e.status, legacyRef: e.legacyRef, tracksLastUsed: e.tracksLastUsed, successors: e.successors, profiles: new Set(used.map((u) => u.profileId)).size, canEdit: await canArea(actor, "catalog.edit") };
}

const clean = (s: string | null | undefined, max: number) => (s ?? "").trim().replace(/\s+/g, " ").slice(0, max) || null;

/** Kennzeichnen, dass der Stand hier bearbeitet wurde – so sieht die Academy bei der Übergabe, dass er vom Konzept abweicht. */
async function markEdited(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], workspaceId: string): Promise<void> {
  const st = await tx.query.skillSyncState.findFirst({ where: eq(schema.skillSyncState.workspaceId, workspaceId) });
  const base = (st?.catalogVersion ?? "lokal").replace(/ \(bearbeitet\)$/, "");
  const v = `${base} (bearbeitet)`;
  await tx.insert(schema.skillSyncState).values({ workspaceId, catalogVersion: v, catalogSyncedAt: new Date() }).onConflictDoUpdate({ target: schema.skillSyncState.workspaceId, set: { catalogVersion: v } });
}

export type EntryInput = { name: string; group?: string | null; description?: string | null; anchors?: Record<string, string | null | undefined>; status?: string };

/** Eintrag ändern: Name, Gruppe, Beschreibung, Stufenanker, Status. Nummer, Bereich und Skala bleiben für immer. */
export async function saveEntry(actor: Actor, entryId: string, input: EntryInput): Promise<void> {
  await requireArea(actor, "catalog.edit");
  const e = await db.query.skillEntries.findFirst({ where: and(eq(schema.skillEntries.id, entryId), eq(schema.skillEntries.workspaceId, actor.workspaceId)) });
  if (!e) throw new NotFoundError("Katalogeintrag");
  const name = clean(input.name, 200);
  if (!name || name.length < 2) throw new ValidationError("Bitte einen Namen mit mindestens 2 Zeichen angeben.");
  const status = input.status ?? e.status;
  if (!(ENTRY_STATUS as readonly string[]).includes(status)) throw new ValidationError("Unbekannter Status.");
  if (e.status === "RETIRED" && status !== "RETIRED") throw new ValidationError("Ein stillgelegter Eintrag bleibt stillgelegt – die Nummer wird nicht wieder verwendet.");
  // Stufenanker nur für die vier Stufen; Sprachen folgen dem Europäischen Referenzrahmen und haben keine eigenen Anker
  let anchors: Record<string, string | null> | null = e.anchors ?? null;
  if (input.anchors && e.scale === "LEVEL_4") {
    const a = Object.fromEntries(["1", "2", "3", "4"].map((k) => [k, clean(input.anchors![k], 1000)]));
    anchors = Object.values(a).some(Boolean) ? a : null;
  }
  await db.transaction(async (tx) => {
    await tx.update(schema.skillEntries).set({ name, groupName: clean(input.group, 120), description: clean(input.description, 1000), anchors, status, catalogVersion: "lokal", updatedAt: new Date() }).where(and(eq(schema.skillEntries.id, e.id), eq(schema.skillEntries.workspaceId, actor.workspaceId)));
    await markEdited(tx, actor.workspaceId);
    await recordAudit(tx, actor, "skills.entry_changed", "SKILL_ENTRY", e.id, { nummer: e.code, status: e.status === status ? undefined : `${e.status} → ${status}` });
  });
  if (e.name !== name || e.status !== status) await rederiveSuggestions(actor.workspaceId); // e172
}

/** Neuen Eintrag anlegen. Die Nummer vergibt die Anwendung: die nächste freie, nie eine schon einmal vergebene. */
export async function createEntry(actor: Actor, input: { area: string; name: string; group?: string | null; description?: string | null }): Promise<{ id: string; code: string }> {
  await requireArea(actor, "catalog.edit");
  if (!(AREAS as readonly string[]).includes(input.area)) throw new ValidationError("Bitte einen Bereich wählen.");
  const name = clean(input.name, 200);
  if (!name || name.length < 2) throw new ValidationError("Bitte einen Namen mit mindestens 2 Zeichen angeben.");
  const created = await db.transaction(async (tx) => {
    const all = await tx.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, actor.workspaceId), columns: { code: true, name: true, area: true } });
    if (all.some((x) => x.area === input.area && x.name.trim().toLowerCase() === name.toLowerCase())) throw new ValidationError("Einen Eintrag mit diesem Namen gibt es in dem Bereich schon.");
    const code = `VK-${String(all.reduce((m, x) => Math.max(m, Number(x.code.slice(3)) || 0), 0) + 1).padStart(4, "0")}`;
    const [row] = await tx.insert(schema.skillEntries).values({ workspaceId: actor.workspaceId, code, area: input.area, groupName: clean(input.group, 120), name, description: clean(input.description, 1000), scale: input.area === "LANGUAGE" ? "CEFR" : "LEVEL_4", tracksLastUsed: input.area === "TOOL" || input.area === "TECHNOLOGY", status: "VALID", catalogVersion: "lokal" }).returning({ id: schema.skillEntries.id });
    await markEdited(tx, actor.workspaceId);
    await recordAudit(tx, actor, "skills.entry_created", "SKILL_ENTRY", row!.id, { nummer: code, bereich: input.area });
    return { id: row!.id, code };
  });
  await rederiveSuggestions(actor.workspaceId); // e172: ein neuer Eintrag kann CV-Begriffe direkt treffen
  return created;
}

/** Katalog in der Form von Abruf 1 – zur Übergabe an die Academy, bevor sie die Führung übernimmt. */
export async function exportCatalog(actor: Actor): Promise<CatalogPayload> {
  await requireArea(actor, "catalog.import");
  const [rows, st] = await Promise.all([
    db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, actor.workspaceId) }),
    db.query.skillSyncState.findFirst({ where: eq(schema.skillSyncState.workspaceId, actor.workspaceId) }),
  ]);
  return {
    catalogVersion: st?.catalogVersion ?? "lokal",
    entries: rows.sort((a, b) => a.code.localeCompare(b.code)).map((r) => ({ id: r.code, area: r.area as Area, group: r.groupName, name: r.name, description: r.description, scale: r.scale as "LEVEL_4" | "CEFR", anchors: r.anchors ?? null, tracksLastUsed: r.tracksLastUsed, status: r.status as "VALID" | "DRAFT" | "RETIRED", successors: r.successors, legacyRef: r.legacyRef })),
  };
}

/**
 * e135: Vorschläge für Stufenanker in alle Einträge übernehmen, die noch keinen eigenen Anker haben. Gepflegte Anker
 * bleiben unberührt; danach bearbeitet die Geschäftsführung die Texte am Eintrag.
 */
export async function fillSuggestedAnchors(actor: Actor): Promise<{ gefuellt: number; vorhanden: number; ohneVorschlag: number }> {
  await requireArea(actor, "catalog.edit");
  const rows = await db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, actor.workspaceId) });
  const out = { gefuellt: 0, vorhanden: 0, ohneVorschlag: 0 };
  await db.transaction(async (tx) => {
    for (const e of rows) {
      if (e.scale !== "LEVEL_4" || e.status === "RETIRED") continue;
      if (e.anchors && Object.values(e.anchors).some(Boolean)) { out.vorhanden++; continue; }
      const a = suggestedAnchors({ code: e.code, area: e.area, name: e.name, scale: e.scale });
      if (!a) { out.ohneVorschlag++; continue; }
      await tx.update(schema.skillEntries).set({ anchors: a, catalogVersion: "lokal", updatedAt: new Date() }).where(and(eq(schema.skillEntries.id, e.id), eq(schema.skillEntries.workspaceId, actor.workspaceId)));
      out.gefuellt++;
    }
    if (out.gefuellt) await markEdited(tx, actor.workspaceId);
    await recordAudit(tx, actor, "skills.anchors_suggested", "WORKSPACE", actor.workspaceId, out);
  });
  return out;
}

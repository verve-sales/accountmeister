import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/identity/actor";
import { ENTRY_CODE, PROFILE_STATUS, validLevel, type ProfileStatus } from "./levels";
import { canArea, requireArea } from "./policy";
import { STANDARD_PROFILES, juniorLevels } from "./standard-profiles";

/**
 * e129 Skillprofile (VP-0001 …): Zielstufen je Katalogeintrag. Die Geschäftsführung pflegt und gibt frei, Teamleitungen
 * sehen die Bibliothek, Mitarbeitende nur die ihnen zugeordneten Profile. Zuordnen lässt sich nur ein freigegebenes Profil.
 */
export type ProfileRow = { id: string; code: string; name: string; description: string | null; status: ProfileStatus; version: number; requirements: number; persons: number };
export type ProfileDetail = { id: string; code: string; name: string; description: string | null; status: ProfileStatus; version: number; requirements: { entryId: string; code: string; name: string; area: string; group: string | null; scale: string; level: string; entryStatus: string }[] };

/** Profile, die der Akteur sehen darf: alle (Teamleitung, Geschäftsführung) oder nur die eigenen zugeordneten. */
async function visibleProfileIds(actor: Actor): Promise<Set<string> | "ALL"> {
  if (await canArea(actor, "profiles.viewAll")) return "ALL";
  const own = await db.query.personSkillProfiles.findMany({ where: and(eq(schema.personSkillProfiles.userId, actor.userId), eq(schema.personSkillProfiles.workspaceId, actor.workspaceId)), columns: { profileId: true } });
  return new Set(own.map((o) => o.profileId));
}

export async function listProfiles(actor: Actor): Promise<{ rows: ProfileRow[]; all: boolean; canManage: boolean }> {
  const visible = await visibleProfileIds(actor);
  const all = visible === "ALL";
  if (!all && visible.size === 0) return { rows: [], all, canManage: false };
  const profiles = await db.query.skillProfiles.findMany({ where: all ? eq(schema.skillProfiles.workspaceId, actor.workspaceId) : and(eq(schema.skillProfiles.workspaceId, actor.workspaceId), inArray(schema.skillProfiles.id, [...visible])) });
  if (!profiles.length) return { rows: [], all, canManage: await canArea(actor, "profiles.manage") };
  const ids = profiles.map((p) => p.id);
  const [reqs, assigned] = await Promise.all([
    db.query.skillProfileRequirements.findMany({ where: inArray(schema.skillProfileRequirements.profileId, ids), columns: { profileId: true } }),
    // wie viele Personen ein Profil tragen, sehen nur Teamleitung und Geschäftsführung
    all ? db.query.personSkillProfiles.findMany({ where: and(eq(schema.personSkillProfiles.workspaceId, actor.workspaceId), inArray(schema.personSkillProfiles.profileId, ids)), columns: { profileId: true, userId: true } }) : Promise.resolve([]),
  ]);
  const count = (xs: { profileId: string }[], id: string) => xs.filter((x) => x.profileId === id).length;
  const persons = (id: string) => new Set(assigned.filter((a) => a.profileId === id).map((a) => a.userId)).size;
  const rows = profiles.sort((a, b) => a.code.localeCompare(b.code)).map((p) => ({ id: p.id, code: p.code, name: p.name, description: p.description, status: p.status as ProfileStatus, version: p.version, requirements: count(reqs, p.id), persons: persons(p.id) }));
  return { rows, all, canManage: await canArea(actor, "profiles.manage") };
}

export async function getProfile(actor: Actor, profileId: string): Promise<ProfileDetail> {
  const visible = await visibleProfileIds(actor);
  if (visible !== "ALL" && !visible.has(profileId)) throw new NotFoundError("Profil");
  const p = await db.query.skillProfiles.findFirst({ where: and(eq(schema.skillProfiles.id, profileId), eq(schema.skillProfiles.workspaceId, actor.workspaceId)) });
  if (!p) throw new NotFoundError("Profil");
  const reqs = await db.query.skillProfileRequirements.findMany({ where: eq(schema.skillProfileRequirements.profileId, p.id) });
  const entries = reqs.length ? await db.query.skillEntries.findMany({ where: and(eq(schema.skillEntries.workspaceId, actor.workspaceId), inArray(schema.skillEntries.id, reqs.map((r) => r.entryId))) }) : [];
  const byId = new Map(entries.map((e) => [e.id, e]));
  const requirements = reqs
    .flatMap((r) => {
      const e = byId.get(r.entryId);
      return e ? [{ entryId: e.id, code: e.code, name: e.name, area: e.area, group: e.groupName, scale: e.scale, level: r.level, entryStatus: e.status }] : [];
    })
    .sort((a, b) => a.code.localeCompare(b.code));
  return { id: p.id, code: p.code, name: p.name, description: p.description, status: p.status as ProfileStatus, version: p.version, requirements };
}

/** „VK-0027 3“ je Zeile (auch mit Tabulator, Doppelpunkt oder Semikolon) → Nummer und Stufe. */
export function parseRequirementLines(text: string): { code: string; level: string }[] {
  const out: { code: string; level: string }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(VK-\d{4})\s*[\t :;,=]\s*([1-4]|[ABC][12])\b/i.exec(raw);
    if (m) out.push({ code: m[1]!.toUpperCase(), level: m[2]!.toUpperCase() });
  }
  return out;
}

export type ProfileInput = { id?: string | null; name: string; description?: string | null; levels: Record<string, string>; pasted?: string };

/** Nächste freie Profilnummer – eine einmal vergebene Nummer wird nie wieder verwendet. */
async function nextProfileCode(workspaceId: string): Promise<string> {
  const rows = await db.query.skillProfiles.findMany({ where: eq(schema.skillProfiles.workspaceId, workspaceId), columns: { code: true } });
  const max = rows.reduce((m, r) => Math.max(m, Number(r.code.slice(3)) || 0), 0);
  return `VP-${String(max + 1).padStart(4, "0")}`;
}

/**
 * Profil anlegen oder ändern. Ändern sich bei einem freigegebenen Profil die Anforderungen, steigt die Version, und die
 * Ziel-Skills aller Personen mit diesem Profil gehen neu an die Academy.
 */
export async function saveProfile(actor: Actor, input: ProfileInput): Promise<{ id: string; code: string; version: number }> {
  await requireArea(actor, "profiles.manage");
  const name = input.name.trim();
  if (name.length < 2 || name.length > 120) throw new ValidationError("Bitte einen Namen mit 2 bis 120 Zeichen angeben.");
  const description = (input.description ?? "").trim().slice(0, 2000) || null;
  const entries = await db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, actor.workspaceId), columns: { id: true, code: true, scale: true, status: true } });
  const byId = new Map(entries.map((e) => [e.id, e]));
  const byCode = new Map(entries.map((e) => [e.code, e]));
  const wanted = new Map<string, string>();
  for (const [entryId, level] of Object.entries(input.levels)) {
    if (!level) continue;
    const e = byId.get(entryId);
    if (!e) throw new ValidationError("Ein gewählter Katalogeintrag existiert nicht.");
    if (!validLevel(e.scale, level)) throw new ValidationError(`${e.code}: Stufe „${level}“ passt nicht zur Skala.`);
    wanted.set(e.id, level);
  }
  for (const line of parseRequirementLines(input.pasted ?? "")) {
    if (!ENTRY_CODE.test(line.code)) continue;
    const e = byCode.get(line.code);
    if (!e) throw new ValidationError(`${line.code} steht nicht im Katalog.`);
    if (!validLevel(e.scale, line.level)) throw new ValidationError(`${e.code}: Stufe „${line.level}“ passt nicht zur Skala.`);
    wanted.set(e.id, line.level);
  }
  const existing = input.id ? await db.query.skillProfiles.findFirst({ where: and(eq(schema.skillProfiles.id, input.id), eq(schema.skillProfiles.workspaceId, actor.workspaceId)) }) : null;
  if (input.id && !existing) throw new NotFoundError("Profil");
  if (existing?.status === "RETIRED") throw new ValidationError("Ein stillgelegtes Profil lässt sich nicht mehr ändern.");
  // neue Anforderungen dürfen nur auf gültige Einträge zeigen; bestehende auf stillgelegte bleiben stehen, bis sie entfernt werden
  const before = existing ? await db.query.skillProfileRequirements.findMany({ where: eq(schema.skillProfileRequirements.profileId, existing.id) }) : [];
  const beforeMap = new Map(before.map((b) => [b.entryId, b.level]));
  for (const id of wanted.keys()) if (!beforeMap.has(id) && byId.get(id)!.status === "RETIRED") throw new ValidationError(`${byId.get(id)!.code} ist stillgelegt und kann nicht neu aufgenommen werden.`);
  const changed = beforeMap.size !== wanted.size || [...wanted].some(([id, lvl]) => beforeMap.get(id) !== lvl);
  const code = existing?.code ?? (await nextProfileCode(actor.workspaceId));
  let version = existing?.version ?? 1;
  let id = existing?.id ?? "";
  await db.transaction(async (tx) => {
    if (existing) {
      if (changed && existing.status === "VALID") version = existing.version + 1;
      await tx.update(schema.skillProfiles).set({ name, description, version, updatedBy: actor.userId, updatedAt: new Date() }).where(and(eq(schema.skillProfiles.id, existing.id), eq(schema.skillProfiles.workspaceId, actor.workspaceId)));
    } else {
      const [row] = await tx.insert(schema.skillProfiles).values({ workspaceId: actor.workspaceId, code, name, description, createdBy: actor.userId, updatedBy: actor.userId }).returning({ id: schema.skillProfiles.id });
      id = row!.id;
    }
    if (changed) {
      await tx.delete(schema.skillProfileRequirements).where(eq(schema.skillProfileRequirements.profileId, id));
      if (wanted.size) await tx.insert(schema.skillProfileRequirements).values([...wanted].map(([entryId, level]) => ({ profileId: id, entryId, level })));
      if (existing) await markProfilePersonsDirty(tx, actor.workspaceId, id);
    }
    await recordAudit(tx, actor, existing ? "skills.profile_changed" : "skills.profile_created", "SKILL_PROFILE", id, { nummer: code, version, anforderungen: wanted.size });
  });
  return { id, code, version };
}

export async function setProfileStatus(actor: Actor, profileId: string, status: string): Promise<void> {
  await requireArea(actor, "profiles.manage");
  if (!(PROFILE_STATUS as readonly string[]).includes(status)) throw new ValidationError("Unbekannter Status.");
  const p = await db.query.skillProfiles.findFirst({ where: and(eq(schema.skillProfiles.id, profileId), eq(schema.skillProfiles.workspaceId, actor.workspaceId)) });
  if (!p) throw new NotFoundError("Profil");
  const allowed: Record<string, string[]> = { DRAFT: ["VALID", "RETIRED"], VALID: ["RETIRED"], RETIRED: [] };
  if (!allowed[p.status]?.includes(status)) throw new ValidationError(p.status === "RETIRED" ? "Ein stillgelegtes Profil bleibt stillgelegt – die Nummer wird nicht wieder verwendet." : "Dieser Wechsel ist nicht vorgesehen.");
  if (status === "VALID") {
    const n = await db.query.skillProfileRequirements.findMany({ where: eq(schema.skillProfileRequirements.profileId, p.id), columns: { id: true } });
    if (!n.length) throw new ValidationError("Ein Profil ohne Anforderungen lässt sich nicht freigeben.");
  }
  await db.transaction(async (tx) => {
    await tx.update(schema.skillProfiles).set({ status, updatedBy: actor.userId, updatedAt: new Date() }).where(and(eq(schema.skillProfiles.id, p.id), eq(schema.skillProfiles.workspaceId, actor.workspaceId)));
    await markProfilePersonsDirty(tx, actor.workspaceId, p.id);
    await recordAudit(tx, actor, "skills.profile_status", "SKILL_PROFILE", p.id, { nummer: p.code, von: p.status, nach: status });
  });
}

type TxLike = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Ziel-Skills aller Personen mit diesem Profil zum Senden vormerken. */
async function markProfilePersonsDirty(tx: TxLike, workspaceId: string, profileId: string): Promise<void> {
  const persons = await tx.query.personSkillProfiles.findMany({ where: and(eq(schema.personSkillProfiles.workspaceId, workspaceId), eq(schema.personSkillProfiles.profileId, profileId)), columns: { userId: true } });
  for (const userId of new Set(persons.map((p) => p.userId))) await markDirty(tx, workspaceId, userId, "TARGETS");
}

export async function markDirty(tx: TxLike | typeof db, workspaceId: string, userId: string, kind: "TARGETS" | "CONFIRMATIONS"): Promise<void> {
  await tx
    .insert(schema.skillOutbox)
    .values({ workspaceId, userId, kind })
    .onConflictDoUpdate({ target: [schema.skillOutbox.userId, schema.skillOutbox.kind], set: { dirtyAt: new Date(), lastError: null } });
}

export type SeedResult = { angelegt: number; vorhanden: number; fehlendeEintraege: string[] };

/**
 * e130: Vorschläge für die Standardrollen als Entwürfe anlegen – je Rolle „Junior“ und „Senior“. Ein Profil, dessen Name
 * es schon gibt, bleibt unberührt (der Knopf lässt sich gefahrlos wiederholen). Katalognummern, die es im übernommenen
 * Katalog nicht gibt oder die stillgelegt sind, werden ausgelassen und gemeldet.
 */
export async function seedStandardProfiles(actor: Actor): Promise<SeedResult> {
  await requireArea(actor, "profiles.manage");
  const entries = await db.query.skillEntries.findMany({ where: and(eq(schema.skillEntries.workspaceId, actor.workspaceId), eq(schema.skillEntries.status, "VALID")), columns: { id: true, code: true, scale: true } });
  if (!entries.length) throw new ValidationError("Zuerst den Katalog übernehmen (Reiter „Katalog“).");
  const byCode = new Map(entries.map((e) => [e.code, e]));
  const out: SeedResult = { angelegt: 0, vorhanden: 0, fehlendeEintraege: [] };
  const missing = new Set<string>();
  await db.transaction(async (tx) => {
    const existing = await tx.query.skillProfiles.findMany({ where: eq(schema.skillProfiles.workspaceId, actor.workspaceId), columns: { code: true, name: true } });
    const names = new Set(existing.map((p) => p.name.trim().toLowerCase()));
    let next = existing.reduce((m, r) => Math.max(m, Number(r.code.slice(3)) || 0), 0);
    for (const sp of STANDARD_PROFILES) {
      for (const [grade, levels] of [["Junior", juniorLevels(sp.levels)], ["Senior", sp.levels]] as const) {
        const name = `${sp.role} – ${grade}`;
        if (names.has(name.toLowerCase())) {
          out.vorhanden++;
          continue;
        }
        const reqs: { entryId: string; level: string }[] = [];
        for (const [code, level] of Object.entries(levels)) {
          const e = byCode.get(code);
          if (!e || !validLevel(e.scale, level)) missing.add(code);
          else reqs.push({ entryId: e.id, level });
        }
        const code = `VP-${String(++next).padStart(4, "0")}`;
        const [row] = await tx.insert(schema.skillProfiles).values({ workspaceId: actor.workspaceId, code, name, description: `Vorschlag für die Standardrolle „${sp.role}“ (${sp.family}), Ausprägung ${grade}. Entwurf – bitte prüfen, anpassen und freigeben.`, createdBy: actor.userId, updatedBy: actor.userId }).returning({ id: schema.skillProfiles.id });
        if (reqs.length) await tx.insert(schema.skillProfileRequirements).values(reqs.map((r) => ({ profileId: row!.id, ...r })));
        names.add(name.toLowerCase());
        out.angelegt++;
      }
    }
    await recordAudit(tx, actor, "skills.standard_profiles_seeded", "WORKSPACE", actor.workspaceId, { angelegt: out.angelegt, vorhanden: out.vorhanden });
  });
  out.fehlendeEintraege = [...missing].sort();
  return out;
}

/** e131: Alle Entwürfe mit mindestens einer Anforderung freigeben – damit sie sich Personen zuordnen lassen. */
export async function releaseAllDrafts(actor: Actor): Promise<{ freigegeben: number; leer: number }> {
  await requireArea(actor, "profiles.manage");
  const drafts = await db.query.skillProfiles.findMany({ where: and(eq(schema.skillProfiles.workspaceId, actor.workspaceId), eq(schema.skillProfiles.status, "DRAFT")), columns: { id: true } });
  if (!drafts.length) return { freigegeben: 0, leer: 0 };
  const reqs = await db.query.skillProfileRequirements.findMany({ where: inArray(schema.skillProfileRequirements.profileId, drafts.map((d) => d.id)), columns: { profileId: true } });
  const filled = new Set(reqs.map((r) => r.profileId));
  const ids = drafts.filter((d) => filled.has(d.id)).map((d) => d.id);
  if (ids.length) {
    await db.transaction(async (tx) => {
      await tx.update(schema.skillProfiles).set({ status: "VALID", updatedBy: actor.userId, updatedAt: new Date() }).where(and(eq(schema.skillProfiles.workspaceId, actor.workspaceId), inArray(schema.skillProfiles.id, ids)));
      await recordAudit(tx, actor, "skills.profiles_released", "WORKSPACE", actor.workspaceId, { anzahl: ids.length });
    });
  }
  return { freigegeben: ids.length, leer: drafts.length - ids.length };
}

import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db/client";
import { academyConfigError, getConfig } from "@/lib/config";
import { DomainError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { applyCatalog, catalogSchema, type CatalogPayload, type CatalogResult } from "./catalog";
import { ENTRY_CODE, normalizeLevel, wireLevel } from "./levels";
import { createHash } from "node:crypto";
import { purgeStalePreviews } from "./cvimport";
import { requireArea, requirePerson, selfInAccountmeister } from "./policy";
import { ackedUserIds } from "./privacy";

/**
 * e129 Austausch mit der Verve Academy. Der Accountmeister ruft fünf Abrufe der Academy auf und bietet selbst keine
 * Schnittstelle an – das System mit den vertraulichen Daten bleibt von außen geschlossen.
 *
 *  1 GET /api/v1/catalog                         Katalog
 *  2 GET /api/v1/assessments?changedSince=…      geänderte Selbsteinschätzungen und Kursbelege
 *    (level: null bei SELF = Selbsteinschätzung zurückgenommen; bei COURSE unzulässig)
 *  3 GET /api/v1/persons/{oid}/assessments       alle Angaben einer Person
 *  4 PUT /api/v1/persons/{oid}/targets           Ziel-Skills der Person, vollständige Liste
 *  5 PUT /api/v1/persons/{oid}/confirmations     Praxisbestätigungen der Person, vollständige Liste
 *  6 PUT /api/v1/persons/{oid}                   e172: Personendaten (Mail, Name, Academy-Rolle, aktiv) – die Academy
 *                                                legt ein unbekanntes Konto an, sonst gleicht sie an (Schalter ACADEMY_PERSON_SYNC)
 *  7 PUT /api/v1/persons/{oid}/assessments       e172: Selbsteinschätzungen der Person, vollständige Liste (ab dem
 *                                                Stichtag, Schalter ACADEMY_SELF_SOURCE=accountmeister)
 *
 * Übertragen werden die Entra-Kennung (oid), Nummern, Stufen, Daten und der Satz zum Anlass; seit e172 mit Abruf 6
 * zusätzlich Name, dienstliche Mail und Academy-Rolle. Nie übertragen werden Teams, wer bestätigt hat, Inhalte des CV,
 * Ratecard-Level oder Gehälter. Antworten der Academy werden geprüft, bevor etwas gespeichert wird.
 */

const itemSchema = z.object({
  entry: z.string().regex(ENTRY_CODE),
  kind: z.enum(["SELF", "COURSE"]),
  /** e142: null = Selbsteinschätzung zurückgenommen (nur bei SELF) */
  level: z.union([z.number().int(), z.string().max(4)]).nullable(),
  course: z.string().regex(/^VC-\d{4}$/).nullish(),
  lastUsed: z.number().int().min(1970).max(2100).nullish(),
  at: z.string().datetime({ offset: true }),
});
const personSchema = z.object({ oid: z.string().uuid(), items: z.array(itemSchema).max(5000) });
const pageSchema = z.object({ persons: z.array(personSchema).max(500), next: z.string().max(500).nullish() });
export type AcademyPerson = z.infer<typeof personSchema>;
/** e183: freigegebene Skillprofile – keine Personendaten */
export type ProfilesBody = { profiles: { id: string; version: number; name: string; description: string | null; requirements: { entry: string; level: number | string }[] }[] };
export type TargetsBody = { targets: { entry: string; level: number | string; profile: string; profileVersion: number; kind: "CURRENT" | "TARGET" }[] };
export type ConfirmationsBody = { confirmations: { id: string; entry: string; level: number | string; at: string; note: string }[] };
export type PersonBody = { email: string; name: string; academyRole: "learner" | "author"; active: boolean };
/** empty: true kennzeichnet eine bewusst leere Liste – ohne das Kennzeichen löscht eine leere Liste in der Academy nichts */
export type AssessmentsBody = { assessments: { entry: string; level: number | string; at: string; lastUsed?: number }[]; empty?: true };

export interface AcademyClient {
  catalog(): Promise<CatalogPayload>;
  changedAssessments(changedSince: string | null, cursor: string | null): Promise<z.infer<typeof pageSchema>>;
  personAssessments(oid: string): Promise<AcademyPerson>;
  putTargets(oid: string, body: TargetsBody): Promise<void>;
  putConfirmations(oid: string, body: ConfirmationsBody): Promise<void>;
  putPerson(oid: string, body: PersonBody): Promise<void>;
  putAssessments(oid: string, body: AssessmentsBody): Promise<void>;
  /** e183, Abruf 8: die vollständige Liste der freigegebenen Skillprofile */
  putProfiles(body: ProfilesBody): Promise<void>;
}

/** Fehler der Schnittstelle – trägt nur Status und Abruf, nie Inhalte oder den Schlüssel. */
export class AcademyError extends Error {
  constructor(readonly call: string, readonly status: number | null, detail: string) {
    super(`Academy ${call}: ${status ?? "keine Antwort"}${detail ? ` – ${detail}` : ""}`);
  }
}

const OID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function httpClient(): AcademyClient {
  const cfg = getConfig();
  if (!cfg.ACADEMY_BASE_URL || !cfg.ACADEMY_API_KEY) throw new AcademyError("Konfiguration", null, "ACADEMY_BASE_URL oder ACADEMY_API_KEY fehlt");
  const base = cfg.ACADEMY_BASE_URL.replace(/\/+$/, "");
  const key = cfg.ACADEMY_API_KEY;
  async function call(name: string, method: "GET" | "PUT", path: string, body?: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method,
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        redirect: "error", // der Schlüssel folgt keiner Weiterleitung
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new AcademyError(name, null, (e as Error).name === "TimeoutError" ? "Zeitüberschreitung" : "nicht erreichbar");
    }
    if (!res.ok) {
      // bei 422 nennt die Academy die unbekannte Katalognummer – nur dieses kurze Stück wird übernommen
      const hint = res.status === 422 ? ((await res.text().catch(() => "")).match(/V[KPC]-\d{4}/g) ?? []).slice(0, 5).join(", ") : "";
      throw new AcademyError(name, res.status, hint);
    }
    if (method === "PUT") return null;
    try {
      const text = await res.text();
      if (text.length > 5_000_000) throw new AcademyError(name, res.status, "Antwort zu groß");
      return JSON.parse(text);
    } catch (e) {
      if (e instanceof AcademyError) throw e;
      throw new AcademyError(name, res.status, "Antwort ist kein JSON");
    }
  }
  const parse = <T>(name: string, s: z.ZodType<T>, raw: unknown): T => {
    const r = s.safeParse(raw);
    if (!r.success) throw new AcademyError(name, 200, `Antwort passt nicht zur Vereinbarung (${r.error.issues[0]?.path.join(".")})`);
    return r.data;
  };
  const person = (oid: string) => {
    if (!OID.test(oid)) throw new AcademyError("Person", null, "ungültige Kennung");
    return encodeURIComponent(oid);
  };
  return {
    catalog: async () => parse("Abruf 1", catalogSchema, await call("Abruf 1", "GET", "/api/v1/catalog")),
    changedAssessments: async (since, cursor) => {
      const q = new URLSearchParams();
      if (since) q.set("changedSince", since);
      if (cursor) q.set("cursor", cursor);
      return parse("Abruf 2", pageSchema, await call("Abruf 2", "GET", `/api/v1/assessments${q.size ? `?${q}` : ""}`));
    },
    personAssessments: async (oid) => parse("Abruf 3", personSchema, await call("Abruf 3", "GET", `/api/v1/persons/${person(oid)}/assessments`)),
    putTargets: async (oid, body) => void (await call("Abruf 4", "PUT", `/api/v1/persons/${person(oid)}/targets`, body)),
    putConfirmations: async (oid, body) => void (await call("Abruf 5", "PUT", `/api/v1/persons/${person(oid)}/confirmations`, body)),
    putPerson: async (oid, body) => void (await call("Abruf 6", "PUT", `/api/v1/persons/${person(oid)}`, body)),
    putAssessments: async (oid, body) => void (await call("Abruf 7", "PUT", `/api/v1/persons/${person(oid)}/assessments`, body)),
    putProfiles: async (body) => void (await call("Abruf 8", "PUT", "/api/v1/profiles", body)),
  };
}

/** Speicher für den Modus „fixture“ (Tests und Entwicklung) – nur erfundene Daten. */
export const academyFixture: { catalog: CatalogPayload | null; persons: Map<string, AcademyPerson>; targets: Map<string, TargetsBody>; confirmations: Map<string, ConfirmationsBody>; people: Map<string, PersonBody>; selfs: Map<string, AssessmentsBody>; profiles: ProfilesBody | null; failPut: boolean; /** Status, mit dem Abruf 6 für diese Kennung abgelehnt wird (z. B. 409) */ rejectPerson: Map<string, number> } = { catalog: null, persons: new Map(), targets: new Map(), confirmations: new Map(), people: new Map(), selfs: new Map(), profiles: null, failPut: false, rejectPerson: new Map() };

export function fixtureClient(): AcademyClient {
  const f = academyFixture;
  return {
    catalog: async () => {
      if (!f.catalog) throw new AcademyError("Abruf 1", 404, "");
      return catalogSchema.parse(f.catalog);
    },
    changedAssessments: async () => pageSchema.parse({ persons: [...f.persons.values()], next: null }),
    personAssessments: async (oid) => personSchema.parse(f.persons.get(oid) ?? { oid, items: [] }),
    putTargets: async (oid, body) => {
      if (f.failPut) throw new AcademyError("Abruf 4", 503, "");
      f.targets.set(oid, body);
    },
    putConfirmations: async (oid, body) => {
      if (f.failPut) throw new AcademyError("Abruf 5", 503, "");
      f.confirmations.set(oid, body);
    },
    putPerson: async (oid, body) => {
      if (f.failPut) throw new AcademyError("Abruf 6", 503, "");
      const st = f.rejectPerson.get(oid);
      if (st) throw new AcademyError("Abruf 6", st, "");
      f.people.set(oid, body);
    },
    putAssessments: async (oid, body) => {
      if (f.failPut) throw new AcademyError("Abruf 7", 503, "");
      // wie vereinbart: eine leere Liste ohne Kennzeichen ändert nichts
      if (body.assessments.length || body.empty) f.selfs.set(oid, body);
    },
    putProfiles: async (body) => {
      if (f.failPut) throw new AcademyError("Abruf 8", 503, "");
      f.profiles = body;
    },
  };
}

export const academyEnabled = (): boolean => getConfig().ACADEMY_MODE !== "off";
/** e172: Personendaten gehen nur hinaus, wenn der Schalter es erlaubt (die Academy muss Abruf 6 anbieten). */
/** e183: die Skillprofile gehen nur hinaus, wenn der Schalter es erlaubt (die Academy muss Abruf 8 anbieten). */
export const profileSyncEnabled = (): boolean => getConfig().ACADEMY_PROFILE_SYNC === "on";
export const personSyncEnabled = (): boolean => getConfig().ACADEMY_PERSON_SYNC === "on" && getConfig().ACADEMY_EMAIL_DOMAINS.trim() !== "";
export function academyClient(): AcademyClient {
  const mode = getConfig().ACADEMY_MODE;
  if (mode === "off") throw new ValidationError("Der Austausch mit der Academy ist nicht eingeschaltet.");
  return mode === "fixture" ? fixtureClient() : httpClient();
}

async function noteError(workspaceId: string, e: unknown): Promise<void> {
  const msg = e instanceof AcademyError ? e.message : "Unerwarteter Fehler beim Austausch";
  if (!(e instanceof AcademyError)) console.error("Academy-Austausch", (e as Error).message);
  await db.insert(schema.skillSyncState).values({ workspaceId, lastError: msg, lastErrorAt: new Date() }).onConflictDoUpdate({ target: schema.skillSyncState.workspaceId, set: { lastError: msg, lastErrorAt: new Date() } });
}

export async function pullCatalog(workspaceId: string, client: AcademyClient = academyClient()): Promise<CatalogResult> {
  return applyCatalog(workspaceId, await client.catalog());
}

type EntryLite = { id: string; code: string; scale: string };

/** Angaben einer Person in Zeilen umsetzen. Unbekannte Nummern und Stufen, die nicht zur Skala passen, werden übersprungen und gezählt. */
/** e142: Eine Selbsteinschätzung mit level null ist zurückgenommen; je Eintrag gilt die jüngste Angabe. */
function toRows(workspaceId: string, userId: string, allItems: AcademyPerson["items"], byCode: Map<string, EntryLite>, courseOnly = false): { rows: (typeof schema.personSkillAssessments.$inferInsert)[]; retracted: { entryId: string; at: Date }[]; skipped: number } {
  const rows = new Map<string, typeof schema.personSkillAssessments.$inferInsert>();
  const retracted = new Map<string, { entryId: string; at: Date }>();
  let skipped = 0;
  // e172: Ab dem Stichtag führt der Accountmeister die Selbsteinschätzung – was die Academy dazu noch liefert, wird verworfen
  const items = courseOnly ? allItems.filter((it) => it.kind === "COURSE") : allItems;
  for (const it of items) {
    const e = byCode.get(it.entry);
    if (it.level === null) {
      if (!e || it.kind !== "SELF") {
        skipped++;
        continue;
      }
      const at = new Date(it.at);
      const key = `${e.id}|SELF|`;
      const prev = rows.get(key);
      const prevR = retracted.get(e.id);
      if ((!prev || (prev.at as Date) < at) && (!prevR || prevR.at < at)) {
        rows.delete(key);
        retracted.set(e.id, { entryId: e.id, at });
      }
      continue;
    }
    const level = e ? normalizeLevel(e.scale, it.level) : null;
    if (!e || !level || (it.kind === "COURSE" && !it.course)) {
      skipped++;
      continue;
    }
    const course = it.kind === "COURSE" ? it.course! : "";
    const key = `${e.id}|${it.kind}|${course}`;
    const at = new Date(it.at);
    const prev = rows.get(key);
    const prevR = it.kind === "SELF" ? retracted.get(e.id) : undefined;
    if ((!prev || (prev.at as Date) < at) && (!prevR || prevR.at < at)) {
      rows.set(key, { workspaceId, userId, entryId: e.id, kind: it.kind, level, course, lastUsed: it.lastUsed ?? null, at, syncedAt: new Date() });
      if (prevR) retracted.delete(e.id);
    }
  }
  return { rows: [...rows.values()], retracted: [...retracted.values()], skipped };
}

async function entryMap(workspaceId: string): Promise<Map<string, EntryLite>> {
  const entries = await db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, workspaceId), columns: { id: true, code: true, scale: true } });
  return new Map(entries.map((e) => [e.code, e]));
}

export type PullResult = { personen: number; angaben: number; zurueckgenommen: number; unbekanntePersonen: number; uebersprungen: number };

/** Abruf 2: geänderte Angaben seit dem letzten Lauf (mit fünf Minuten Überlappung), seitenweise. */
export async function pullAssessments(workspaceId: string, client: AcademyClient = academyClient(), selfSource: string | undefined = undefined): Promise<PullResult> {
  const courseOnly = selfInAccountmeister(selfSource);
  const state = await db.query.skillSyncState.findFirst({ where: eq(schema.skillSyncState.workspaceId, workspaceId) });
  const started = new Date();
  const since = state?.assessmentsSyncedAt ? new Date(state.assessmentsSyncedAt.getTime() - 5 * 60_000).toISOString() : null;
  const byCode = await entryMap(workspaceId);
  const users = await db.query.users.findMany({ where: eq(schema.users.workspaceId, workspaceId), columns: { id: true, externalSubject: true } });
  const byOid = new Map(users.flatMap((u) => (u.externalSubject ? [[u.externalSubject.toLowerCase(), u.id] as const] : [])));
  const out: PullResult = { personen: 0, angaben: 0, zurueckgenommen: 0, unbekanntePersonen: 0, uebersprungen: 0 };
  let cursor: string | null = null;
  for (let page = 0; page < 200; page++) {
    const res = await client.changedAssessments(since, cursor);
    for (const p of res.persons) {
      const userId = byOid.get(p.oid.toLowerCase());
      if (!userId) {
        out.unbekanntePersonen++;
        continue;
      }
      const { rows, retracted, skipped } = toRows(workspaceId, userId, p.items, byCode, courseOnly);
      out.uebersprungen += skipped;
      out.personen++;
      // zurückgenommen: die gespeicherte Selbsteinschätzung fällt weg – aber nur, wenn sie nicht jünger ist als die Rücknahme
      for (const r of retracted) {
        const del = await db.delete(schema.personSkillAssessments).where(and(eq(schema.personSkillAssessments.userId, userId), eq(schema.personSkillAssessments.entryId, r.entryId), eq(schema.personSkillAssessments.kind, "SELF"), lte(schema.personSkillAssessments.at, r.at))).returning({ id: schema.personSkillAssessments.id });
        out.zurueckgenommen += del.length;
      }
      for (const r of rows) {
        await db.insert(schema.personSkillAssessments).values(r).onConflictDoUpdate({ target: [schema.personSkillAssessments.userId, schema.personSkillAssessments.entryId, schema.personSkillAssessments.kind, schema.personSkillAssessments.course], set: { level: r.level, lastUsed: r.lastUsed, at: r.at, syncedAt: new Date() } });
        out.angaben++;
      }
    }
    cursor = res.next ?? null;
    if (!cursor) break;
  }
  await db.insert(schema.skillSyncState).values({ workspaceId, assessmentsSyncedAt: started }).onConflictDoUpdate({ target: schema.skillSyncState.workspaceId, set: { assessmentsSyncedAt: started, lastError: null, lastErrorAt: null } });
  return out;
}

/** Abruf 3: alle Angaben einer Person – ersetzt ihren bisherigen Stand vollständig. */
export async function pullPerson(workspaceId: string, userId: string, client: AcademyClient = academyClient(), selfSource: string | undefined = undefined): Promise<number> {
  const courseOnly = selfInAccountmeister(selfSource);
  const user = await db.query.users.findFirst({ where: and(eq(schema.users.id, userId), eq(schema.users.workspaceId, workspaceId)), columns: { id: true, externalSubject: true } });
  if (!user?.externalSubject || !OID.test(user.externalSubject)) return 0;
  const res = await client.personAssessments(user.externalSubject);
  if (res.oid.toLowerCase() !== user.externalSubject.toLowerCase()) throw new AcademyError("Abruf 3", 200, "Antwort gehört zu einer anderen Person");
  const { rows } = toRows(workspaceId, userId, res.items, await entryMap(workspaceId), courseOnly);
  await db.transaction(async (tx) => {
    // e172: ab dem Stichtag ersetzt der Abruf nur die Kursbelege – die Selbsteinschätzung der Person bleibt unberührt
    await tx.delete(schema.personSkillAssessments).where(and(eq(schema.personSkillAssessments.userId, userId), eq(schema.personSkillAssessments.workspaceId, workspaceId), courseOnly ? eq(schema.personSkillAssessments.kind, "COURSE") : undefined));
    if (rows.length) await tx.insert(schema.personSkillAssessments).values(rows);
  });
  return rows.length;
}

const lastRefresh = new Map<string, number>();
/**
 * Beim Öffnen des Bereichs einer Person: Angaben frisch holen, höchstens alle zehn Minuten je Person und nie länger als
 * vier Sekunden. Schlägt es fehl, zeigt die Seite den gespeicherten Stand.
 */
export async function refreshPersonQuietly(actor: Actor, userId: string): Promise<void> {
  if (!academyEnabled()) return;
  await requirePerson(actor, "person.view", userId);
  const key = `${actor.workspaceId}:${userId}`;
  if (Date.now() - (lastRefresh.get(key) ?? 0) < 10 * 60_000) return;
  lastRefresh.set(key, Date.now());
  try {
    await Promise.race([pullPerson(actor.workspaceId, userId), new Promise((_, rej) => setTimeout(() => rej(new AcademyError("Abruf 3", null, "Zeitüberschreitung")), 4000))]);
  } catch (e) {
    await noteError(actor.workspaceId, e);
  }
}

/** Abruf 4: vollständige Liste der Ziel-Skills aus den zugeordneten, freigegebenen Profilen. */
export async function buildTargets(workspaceId: string, userId: string): Promise<TargetsBody> {
  const assigned = await db.query.personSkillProfiles.findMany({ where: and(eq(schema.personSkillProfiles.userId, userId), eq(schema.personSkillProfiles.workspaceId, workspaceId)) });
  if (!assigned.length) return { targets: [] };
  const ids = [...new Set(assigned.map((a) => a.profileId))];
  const [profiles, reqs] = await Promise.all([
    db.query.skillProfiles.findMany({ where: and(eq(schema.skillProfiles.workspaceId, workspaceId), inArray(schema.skillProfiles.id, ids), eq(schema.skillProfiles.status, "VALID")) }),
    db.query.skillProfileRequirements.findMany({ where: inArray(schema.skillProfileRequirements.profileId, ids) }),
  ]);
  const entries = reqs.length ? await db.query.skillEntries.findMany({ where: and(eq(schema.skillEntries.workspaceId, workspaceId), inArray(schema.skillEntries.id, [...new Set(reqs.map((r) => r.entryId))])), columns: { id: true, code: true, scale: true, status: true } }) : [];
  const eById = new Map(entries.map((e) => [e.id, e]));
  const targets: TargetsBody["targets"] = [];
  for (const a of assigned) {
    const p = profiles.find((x) => x.id === a.profileId);
    if (!p) continue;
    for (const r of reqs.filter((x) => x.profileId === p.id)) {
      const e = eById.get(r.entryId);
      if (!e || e.status !== "VALID") continue; // stillgelegte Einträge lehnt die Academy mit 422 ab
      targets.push({ entry: e.code, level: wireLevel(e.scale, r.level), profile: p.code, profileVersion: p.version, kind: a.kind as "CURRENT" | "TARGET" });
    }
  }
  targets.sort((x, y) => x.entry.localeCompare(y.entry) || x.profile.localeCompare(y.profile) || x.kind.localeCompare(y.kind));
  return { targets };
}

/** Abruf 5: vollständige Liste der gültigen Praxisbestätigungen – ohne den Namen der bestätigenden Person. */
export async function buildConfirmations(workspaceId: string, userId: string): Promise<ConfirmationsBody> {
  const rows = await db.query.personSkillConfirmations.findMany({ where: and(eq(schema.personSkillConfirmations.userId, userId), eq(schema.personSkillConfirmations.workspaceId, workspaceId), isNull(schema.personSkillConfirmations.revokedAt)) });
  if (!rows.length) return { confirmations: [] };
  const entries = await db.query.skillEntries.findMany({ where: and(eq(schema.skillEntries.workspaceId, workspaceId), inArray(schema.skillEntries.id, [...new Set(rows.map((r) => r.entryId))])), columns: { id: true, code: true, scale: true, status: true } });
  const eById = new Map(entries.map((e) => [e.id, e]));
  const confirmations = rows
    .flatMap((r) => {
      const e = eById.get(r.entryId);
      return e && e.status === "VALID" ? [{ id: r.id, entry: e.code, level: wireLevel(e.scale, r.level), at: r.confirmedAt.toISOString().slice(0, 10), note: r.note }] : [];
    })
    .sort((a, b) => a.entry.localeCompare(b.entry));
  return { confirmations };
}

/**
 * e172: Darf diese Person an die Academy gehen? Teilnahme-Merkmal, – wenn eingestellt – eine Mail der eigenen Domains
 * und (e173) die bestätigte Datenschutzinformation: Vorher verlassen weder Name noch Mail den Accountmeister.
 */
export function academyEligible(u: { email: string; academyParticipant: boolean; privacyAck: boolean }, domains: string = getConfig().ACADEMY_EMAIL_DOMAINS): boolean {
  if (!u.academyParticipant || !u.privacyAck) return false;
  const allowed = domains.split(",").map((d) => d.trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
  return !allowed.length || allowed.includes(u.email.toLowerCase().split("@")[1] ?? "");
}

type PersonRow = { id: string; email: string; displayName: string; status: string; academyParticipant: boolean; academyRole: string; externalSubject: string | null; privacyAck: boolean };
/** Personen mit dem Merkmal, ob sie die Datenschutzinformation bestätigt haben */
async function withAck<T extends { id: string }>(workspaceId: string, users: T[]): Promise<(T & { privacyAck: boolean })[]> {
  const acked = await ackedUserIds(workspaceId);
  return users.map((u) => ({ ...u, privacyAck: acked.has(u.id) }));
}
const PERSON_COLS = { id: true, email: true, displayName: true, status: true, academyParticipant: true, academyRole: true, externalSubject: true } as const;

/** Abruf 6: Personendaten. „active“ ist nur wahr, solange die Person aktiv ist und teilnimmt. */
export function personBody(u: PersonRow, domains?: string): PersonBody {
  return { email: u.email.toLowerCase(), name: u.displayName.replace(/\s+/g, " ").trim(), academyRole: u.academyRole === "author" ? "author" : "learner", active: u.status === "ACTIVE" && academyEligible(u, domains) };
}
const hashOf = (b: PersonBody) => createHash("sha256").update(JSON.stringify([b.email, b.name, b.academyRole, b.active])).digest("hex");

/**
 * e172: Personen zum Senden vormerken, deren Daten von dem abweichen, was zuletzt bei der Academy angekommen ist. Es gibt
 * bewusst keine einzelnen Auslöser (Deaktivieren, Umbenennen, Mailwechsel, Import): Verglichen wird der Stand selbst –
 * so fällt jede Änderung auf, gleich auf welchem Weg sie entstanden ist. Wer nie gemeldet wurde und nicht teilnimmt,
 * wird nicht gemeldet. Eine Ablehnung („braucht Klärung“) gilt, bis sich die Daten ändern.
 */
export async function markChangedPersons(workspaceId: string, domains?: string): Promise<number> {
  const [users, rows] = await Promise.all([
    db.query.users.findMany({ where: eq(schema.users.workspaceId, workspaceId), columns: PERSON_COLS }).then((u) => withAck(workspaceId, u)),
    db.query.skillOutbox.findMany({ where: and(eq(schema.skillOutbox.workspaceId, workspaceId), eq(schema.skillOutbox.kind, "PERSON")) }),
  ]);
  const byUser = new Map(rows.map((r) => [r.userId, r]));
  let marked = 0;
  for (const u of users) {
    const body = personBody(u, domains);
    const hash = hashOf(body);
    const row = byUser.get(u.id);
    const where = and(eq(schema.skillOutbox.userId, u.id), eq(schema.skillOutbox.kind, "PERSON"));
    if (!row) {
      if (!body.active) continue; // nie gemeldet und nimmt nicht teil: geht die Academy nichts an
      await db.insert(schema.skillOutbox).values({ workspaceId, userId: u.id, kind: "PERSON" }).onConflictDoNothing();
      marked++;
      continue;
    }
    if (!row.sentHash && !body.active) {
      await db.delete(schema.skillOutbox).where(where); // vorgemerkt, aber nie angekommen – und nimmt nicht mehr teil
      continue;
    }
    if (row.sentHash === hash && !row.blockedReason) continue; // die Academy hat diesen Stand
    if (row.blockedReason) {
      if (row.blockedReason.startsWith(`${hash}|`)) continue; // abgelehnt, Daten unverändert: braucht Klärung
    } else if (row.sentAt === null || row.sentAt < row.dirtyAt) continue; // schon vorgemerkt
    await db.update(schema.skillOutbox).set({ dirtyAt: new Date(), blockedReason: null, lastError: null, attempts: 0 }).where(where);
    marked++;
  }
  return marked;
}

/** Abruf 7: vollständige Liste der Selbsteinschätzungen – nur gültige Katalogeinträge. Eine leere Liste trägt das Kennzeichen „empty“. */
export async function buildAssessments(workspaceId: string, userId: string): Promise<AssessmentsBody> {
  const rows = await db.query.personSkillAssessments.findMany({ where: and(eq(schema.personSkillAssessments.userId, userId), eq(schema.personSkillAssessments.workspaceId, workspaceId), eq(schema.personSkillAssessments.kind, "SELF")) });
  const entries = rows.length ? await db.query.skillEntries.findMany({ where: and(eq(schema.skillEntries.workspaceId, workspaceId), inArray(schema.skillEntries.id, [...new Set(rows.map((r) => r.entryId))])), columns: { id: true, code: true, scale: true, status: true } }) : [];
  const eById = new Map(entries.map((e) => [e.id, e]));
  const assessments = rows
    .flatMap((r) => {
      const e = eById.get(r.entryId);
      return e && e.status === "VALID" ? [{ entry: e.code, level: wireLevel(e.scale, r.level), at: r.at.toISOString(), ...(r.lastUsed ? { lastUsed: r.lastUsed } : {}) }] : [];
    })
    .sort((a, b) => a.entry.localeCompare(b.entry));
  return assessments.length ? { assessments } : { assessments: [], empty: true };
}

export type PushResult = {
  gesendet: number;
  fehler: number;
  ohneKennung: number;
  /** e166: Gründe der fehlgeschlagenen Sendungen (ohne Namen) */ gruende: string[];
  /** e172: von der Academy abgelehnt – braucht Klärung, wird nicht stur wiederholt */ klaerung: number;
  /** e172: wartet, bis die Personendaten angekommen sind */ wartetAufPerson: number;
};

const ORDER: Record<string, number> = { PERSON: 0, TARGETS: 1, CONFIRMATIONS: 2, ASSESSMENTS: 3 };
/** Ablehnungen, die ein erneuter Versuch nicht heilt: Konflikt (Mail gehört zu anderer Kennung) oder abgelehnte Daten. */
const needsClarification = (e: unknown) => e instanceof AcademyError && (e.status === 409 || e.status === 422 || e.status === 403);

/**
 * Ausstehende Sendungen senden: je Person erst die Personendaten, dann Ziel-Skills, Bestätigungen, Selbsteinschätzungen.
 * Jede Sendung ist die vollständige Liste – ein wiederholter Versuch ändert in der Academy nichts. Nach einem Fehler
 * bleibt die Sendung vorgemerkt; eine Ablehnung der Personendaten wird als „braucht Klärung“ festgehalten.
 */
export async function pushPending(workspaceId: string, opts: { userId?: string; client?: AcademyClient; personSync?: boolean; selfSource?: string; domains?: string } = {}): Promise<PushResult> {
  const out: PushResult = { gesendet: 0, fehler: 0, ohneKennung: 0, gruende: [], klaerung: 0, wartetAufPerson: 0 };
  if (!opts.client && !academyEnabled()) return out;
  const client = opts.client ?? academyClient();
  const personSync = opts.personSync ?? personSyncEnabled();
  const selfHere = selfInAccountmeister(opts.selfSource);
  if (personSync) await markChangedPersons(workspaceId, opts.domains);
  const all = await db.query.skillOutbox.findMany({ where: and(eq(schema.skillOutbox.workspaceId, workspaceId), opts.userId ? eq(schema.skillOutbox.userId, opts.userId) : undefined) });
  const pending = openSendings(all, personSync, selfHere).sort((a, b) => ORDER[a.kind]! - ORDER[b.kind]!);
  if (!pending.length) return out;
  const users = await withAck(workspaceId, await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, workspaceId), inArray(schema.users.id, [...new Set(pending.map((p) => p.userId))])), columns: PERSON_COLS }));
  const userOf = new Map(users.map((u) => [u.id, u]));
  // Personen, deren Personendaten bei der Academy angekommen sind (nur von Belang, wenn der Personenabgleich läuft)
  const announced = new Set(all.filter((o) => o.kind === "PERSON" && o.sentHash).map((o) => o.userId));
  for (const p of pending) {
    const u = userOf.get(p.userId);
    const oid = u?.externalSubject;
    if (!u || !oid || !OID.test(oid)) {
      out.ohneKennung++;
      continue;
    }
    const where = and(eq(schema.skillOutbox.userId, p.userId), eq(schema.skillOutbox.kind, p.kind));
    if (p.kind === "PERSON" && p.blockedReason) {
      out.klaerung++;
      continue;
    }
    if (p.kind !== "PERSON" && personSync && !announced.has(p.userId)) {
      out.wartetAufPerson++;
      continue;
    }
    const sentAt = new Date();
    let hash: string | null = null;
    try {
      if (p.kind === "PERSON") {
        const body = personBody(u, opts.domains);
        hash = hashOf(body);
        await client.putPerson(oid, body);
        announced.add(p.userId);
      } else if (p.kind === "TARGETS") await client.putTargets(oid, await buildTargets(workspaceId, p.userId));
      else if (p.kind === "CONFIRMATIONS") await client.putConfirmations(oid, await buildConfirmations(workspaceId, p.userId));
      else await client.putAssessments(oid, await buildAssessments(workspaceId, p.userId));
      await db.update(schema.skillOutbox).set({ sentAt, lastError: null, attempts: 0, blockedReason: null, ...(hash ? { sentHash: hash } : {}) }).where(where);
      out.gesendet++;
    } catch (e) {
      // Fehlertexte tragen nur Abruf und Status – nie Namen oder Mailadressen
      const grund = e instanceof AcademyError ? e.message : "Unerwarteter Fehler";
      if (p.kind === "PERSON" && needsClarification(e)) {
        out.klaerung++;
        await db.update(schema.skillOutbox).set({ blockedReason: `${hash}|${grund}`, lastError: grund, attempts: sql`${schema.skillOutbox.attempts} + 1` }).where(where);
        continue;
      }
      out.fehler++;
      if (!out.gruende.includes(grund)) out.gruende.push(grund);
      await db.update(schema.skillOutbox).set({ attempts: sql`${schema.skillOutbox.attempts} + 1`, lastError: grund }).where(where);
      await noteError(workspaceId, e);
    }
  }
  return out;
}

/** e172: Eine Ablehnung der Personendaten aufheben, nachdem der Fall in der Academy geklärt ist – der nächste Lauf sendet erneut. */
export async function retryClarified(actor: Actor): Promise<number> {
  await requireArea(actor, "exchange.run");
  const rows = await db.update(schema.skillOutbox).set({ blockedReason: null, dirtyAt: new Date() }).where(and(eq(schema.skillOutbox.workspaceId, actor.workspaceId), eq(schema.skillOutbox.kind, "PERSON"), sql`${schema.skillOutbox.blockedReason} is not null`)).returning({ userId: schema.skillOutbox.userId });
  await recordAudit(db, actor, "skills.exchange_retry", "WORKSPACE", actor.workspaceId, { faelle: rows.length });
  return rows.length;
}

export type ReconcileResult = { geprueft: number; gleich: number; abweichend: number; differenzen: number; ohneKennung: number; uebersprungen: number; /** Namen nur für die Geschäftsführung */ personen: string[] };

/**
 * e172 Vollabgleich vor dem Stichtag: Stimmen die Selbsteinschätzungen im Accountmeister mit denen der Academy überein?
 * Verglichen wird je teilnehmender Person Eintrag für Eintrag. Gemeldet werden auch Personen ohne Kennung und Angaben,
 * die sich nicht zuordnen lassen – beides ginge beim Umschalten sonst still verloren. Es wird nichts geändert.
 */
export async function reconcileSelf(actor: Actor, client: AcademyClient = academyClient()): Promise<ReconcileResult> {
  await requireArea(actor, "exchange.run");
  const ws = actor.workspaceId;
  const [users, byCode, mine] = await Promise.all([
    db.query.users.findMany({ where: and(eq(schema.users.workspaceId, ws), eq(schema.users.status, "ACTIVE")), columns: PERSON_COLS }).then((u) => withAck(ws, u)),
    entryMap(ws),
    db.query.personSkillAssessments.findMany({ where: and(eq(schema.personSkillAssessments.workspaceId, ws), eq(schema.personSkillAssessments.kind, "SELF")), columns: { userId: true, entryId: true, level: true } }),
  ]);
  const out: ReconcileResult = { geprueft: 0, gleich: 0, abweichend: 0, differenzen: 0, ohneKennung: 0, uebersprungen: 0, personen: [] };
  for (const u of users.filter((x) => academyEligible(x))) {
    if (!u.externalSubject || !OID.test(u.externalSubject)) {
      out.ohneKennung++;
      continue;
    }
    const res = await client.personAssessments(u.externalSubject);
    const selfItems = res.items.filter((i) => i.kind === "SELF");
    const { rows, skipped } = toRows(ws, u.id, selfItems, byCode);
    out.uebersprungen += skipped;
    const theirs = new Map(rows.map((r) => [r.entryId, r.level]));
    const ours = new Map(mine.filter((m) => m.userId === u.id).map((m) => [m.entryId, m.level]));
    let diff = 0;
    for (const [e, l] of theirs) if (ours.get(e) !== l) diff++;
    for (const e of ours.keys()) if (!theirs.has(e)) diff++;
    out.geprueft++;
    if (diff) {
      out.abweichend++;
      out.differenzen += diff;
      if (hasRole(actor, "CEO")) out.personen.push(u.displayName);
    } else out.gleich++;
  }
  await recordAudit(db, actor, "skills.exchange_reconcile", "WORKSPACE", ws, { geprueft: out.geprueft, abweichend: out.abweichend, ohneKennung: out.ohneKennung, uebersprungen: out.uebersprungen });
  return out;
}

/** Nach einer Änderung sofort senden; ein Fehler hält die Änderung nicht auf – die Sendung bleibt vorgemerkt. */
export async function pushSoon(workspaceId: string, userId: string): Promise<void> {
  if (!academyEnabled()) return;
  await pushPending(workspaceId, { userId }).catch((e) => console.error("Academy senden", (e as Error).message));
}

/** e183: die freigegebenen Skillprofile mit Namen und verlangten Stufen – nur gültige Katalogeinträge, nach Nummer geordnet. */
export async function buildProfiles(workspaceId: string): Promise<ProfilesBody> {
  const profiles = await db.query.skillProfiles.findMany({ where: and(eq(schema.skillProfiles.workspaceId, workspaceId), eq(schema.skillProfiles.status, "VALID")) });
  if (!profiles.length) return { profiles: [] };
  const reqs = await db.query.skillProfileRequirements.findMany({ where: inArray(schema.skillProfileRequirements.profileId, profiles.map((p) => p.id)) });
  const entries = reqs.length ? await db.query.skillEntries.findMany({ where: and(eq(schema.skillEntries.workspaceId, workspaceId), inArray(schema.skillEntries.id, [...new Set(reqs.map((r) => r.entryId))])), columns: { id: true, code: true, scale: true, status: true } }) : [];
  const eById = new Map(entries.map((e) => [e.id, e]));
  return {
    profiles: profiles
      .map((p) => ({
        id: p.code, version: p.version, name: p.name, description: p.description,
        requirements: reqs.filter((r) => r.profileId === p.id).flatMap((r) => { const e = eById.get(r.entryId); return e && e.status === "VALID" ? [{ entry: e.code, level: wireLevel(e.scale, r.level) }] : []; }).sort((a, b) => a.entry.localeCompare(b.entry)),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

/**
 * e183: Skillprofile an die Academy liefern – die vollständige Liste, nur wenn sie sich gegenüber dem zuletzt
 * angekommenen Stand geändert hat (Prüfsumme). Ausgeschaltet, solange ACADEMY_PROFILE_SYNC nicht „on“ ist.
 */
export async function pushProfiles(workspaceId: string, opts: { client?: AcademyClient; enabled?: boolean; /** auch ohne Änderung senden – „Ausstehendes senden“ von Hand */ force?: boolean } = {}): Promise<{ sent: boolean; profiles: number; error: string | null }> {
  if (!(opts.enabled ?? profileSyncEnabled())) return { sent: false, profiles: 0, error: null };
  if (!opts.client && !academyEnabled()) return { sent: false, profiles: 0, error: null };
  const body = await buildProfiles(workspaceId);
  const hash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  const state = await db.query.skillSyncState.findFirst({ where: eq(schema.skillSyncState.workspaceId, workspaceId) });
  if (state?.profilesSentHash === hash && !opts.force) return { sent: false, profiles: body.profiles.length, error: null };
  // ohne freigegebene Profile wird nicht als Erstes eine leere Liste geschickt – erst, wenn vorher etwas angekommen war
  if (!body.profiles.length && !state?.profilesSentHash) return { sent: false, profiles: 0, error: null };
  try {
    await (opts.client ?? academyClient()).putProfiles(body);
  } catch (e) {
    await noteError(workspaceId, e);
    return { sent: false, profiles: body.profiles.length, error: e instanceof AcademyError ? e.message : "Unerwarteter Fehler beim Senden der Profile" };
  }
  await db.insert(schema.skillSyncState).values({ workspaceId, profilesSentHash: hash, profilesSentAt: new Date() }).onConflictDoUpdate({ target: schema.skillSyncState.workspaceId, set: { profilesSentHash: hash, profilesSentAt: new Date() } });
  return { sent: true, profiles: body.profiles.length, error: null };
}

/** Tageslauf für alle Arbeitsräume: Katalog, geänderte Angaben, ausstehende Sendungen. */
export async function runAcademyDaily(): Promise<Record<string, number> & { neueVorschlaege?: { workspaceId: string; userIds: string[] }[] }> {
  const out: Record<string, number> & { neueVorschlaege?: { workspaceId: string; userIds: string[] }[] } = { katalogNeu: 0, katalogGeaendert: 0, angaben: 0, gesendet: 0, fehler: 0, entwuerfeGeloescht: 0 };
  // e172: nicht übernommene CV-Entwürfe nach einem Tag löschen – unabhängig davon, ob der Austausch läuft
  out.entwuerfeGeloescht = await purgeStalePreviews();
  if (!academyEnabled()) return out;
  for (const ws of await db.query.workspaces.findMany({ columns: { id: true } })) {
    try {
      const c = await pullCatalog(ws.id);
      out.katalogNeu! += c.neu;
      out.katalogGeaendert! += c.geaendert;
      // e172: neuer Katalogstand – aus den gespeicherten CV-Begriffen entstehen neue Vorschläge
      if (c.neueVorschlaege?.length) (out.neueVorschlaege ??= []).push({ workspaceId: ws.id, userIds: c.neueVorschlaege });
      out.angaben! += (await pullAssessments(ws.id)).angaben;
    } catch (e) {
      out.fehler!++;
      await noteError(ws.id, e);
    }
    const p = await pushPending(ws.id);
    out.gesendet! += p.gesendet;
    out.fehler! += p.fehler;
    const pr = await pushProfiles(ws.id);
    if (pr.sent) out.profile = (out.profile ?? 0) + pr.profiles;
    if (pr.error) out.fehler!++;
  }
  return out;
}

export type ExchangeStatus = { configError: string | null; mode: string; catalogVersion: string | null; catalogSyncedAt: Date | null; assessmentsSyncedAt: Date | null; lastError: string | null; lastErrorAt: Date | null; pending: number; failed: number; withoutId: number; persons: number; /** e172 */ personSync: boolean; selfSource: string; clarification: number; participants: number; /** e173: aktive Personen ohne bestätigte Datenschutzinformation */ withoutAck: number; /** e183 */ profileSync: boolean; profilesSentAt: Date | null };

/** Stand des Austauschs – Zahlen, keine Inhalte und keine Namen. */
/** Eine Regel für „ausstehend“: was der Versand zurzeit gar nicht anfasst (ausgeschaltete Art), zählt nicht. Versand, Zahl und Namensliste lesen dieselbe Menge. */
function openSendings<T extends { kind: string; sentAt: Date | null; dirtyAt: Date }>(outbox: T[], personSync: boolean, selfHere: boolean): T[] {
  return outbox.filter((o) => (!o.sentAt || o.sentAt < o.dirtyAt) && (o.kind !== "PERSON" || personSync) && (o.kind !== "ASSESSMENTS" || selfHere));
}

export async function exchangeStatus(actor: Actor): Promise<ExchangeStatus> {
  await requireArea(actor, "exchange.run");
  const ws = actor.workspaceId;
  const [state, outbox, users] = await Promise.all([
    db.query.skillSyncState.findFirst({ where: eq(schema.skillSyncState.workspaceId, ws) }),
    db.query.skillOutbox.findMany({ where: eq(schema.skillOutbox.workspaceId, ws) }),
    db.query.users.findMany({ where: and(eq(schema.users.workspaceId, ws), eq(schema.users.status, "ACTIVE")), columns: { id: true, externalSubject: true, email: true, academyParticipant: true } }).then((u) => withAck(ws, u)),
  ]);
  const cfg = getConfig();
  const personSync = personSyncEnabled();
  const selfHere = selfInAccountmeister();
  const open = openSendings(outbox, personSync, selfHere);
  return { configError: academyConfigError(), mode: getConfig().ACADEMY_MODE, catalogVersion: state?.catalogVersion ?? null, catalogSyncedAt: state?.catalogSyncedAt ?? null, assessmentsSyncedAt: state?.assessmentsSyncedAt ?? null, lastError: state?.lastError ?? null, lastErrorAt: state?.lastErrorAt ?? null, pending: open.length, failed: open.filter((o) => o.lastError && !o.blockedReason).length, personSync, selfSource: cfg.ACADEMY_SELF_SOURCE, clarification: open.filter((o) => o.blockedReason).length, participants: users.filter((u) => academyEligible(u)).length, withoutAck: users.filter((u) => !u.privacyAck).length, withoutId: users.filter((u) => !u.externalSubject || !OID.test(u.externalSubject)).length, persons: users.length, profileSync: profileSyncEnabled(), profilesSentAt: state?.profilesSentAt ?? null };
}

export type ExchangeNames = {
  pending: { name: string; kind: string; since: Date; reason: string }[];
  lastSent: { name: string; at: Date }[];
};

const KIND_LABEL: Record<string, string> = { PERSON: "Personendaten", TARGETS: "Ziel-Skills", CONFIRMATIONS: "Praxisbestätigungen", ASSESSMENTS: "Selbsteinschätzungen" };

/**
 * e183: Wer hinter den ausstehenden Sendungen steht und wann zuletzt je Person etwas angekommen ist – nur für die
 * Geschäftsführung. Name, Art der Sendung und Grund; keine Stufen, keine Inhalte.
 */
export async function exchangeNames(actor: Actor): Promise<ExchangeNames> {
  await requireArea(actor, "exchange.names");
  const ws = actor.workspaceId;
  const outbox = await db.query.skillOutbox.findMany({ where: eq(schema.skillOutbox.workspaceId, ws) });
  if (!outbox.length) return { pending: [], lastSent: [] };
  const users = await withAck(ws, await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, ws), inArray(schema.users.id, [...new Set(outbox.map((o) => o.userId))])), columns: { id: true, displayName: true, externalSubject: true, status: true, email: true, academyParticipant: true } }));
  const off = !academyEnabled();
  const un = new Map(users.map((u) => [u.id, u]));
  const personSync = personSyncEnabled();
  const selfHere = selfInAccountmeister();
  const announced = new Set(outbox.filter((o) => o.kind === "PERSON" && o.sentHash).map((o) => o.userId));
  const open = openSendings(outbox, personSync, selfHere);
  const reason = (o: (typeof outbox)[number]): string => {
    const u = un.get(o.userId);
    if (off) return "der Austausch ist ausgeschaltet";
    if (!u?.externalSubject || !OID.test(u.externalSubject)) return "wartet auf die erste Anmeldung im Accountmeister";
    if (o.blockedReason) return "von der Academy abgelehnt – braucht Klärung";
    if (o.kind !== "PERSON" && personSync && !announced.has(o.userId)) return u && !academyEligible(u) ? "die Person wird nicht an die Academy gemeldet (nimmt nicht teil oder Datenschutzinformation nicht bestätigt)" : "wartet, bis die Personendaten angekommen sind";
    if (o.lastError) return "letzter Versuch gescheitert – wird wiederholt";
    return "geht beim nächsten Lauf hinaus";
  };
  const pending = open.map((o) => ({ name: un.get(o.userId)?.displayName ?? "?", kind: KIND_LABEL[o.kind] ?? o.kind, since: o.dirtyAt, reason: reason(o) })).sort((a, b) => a.since.getTime() - b.since.getTime());
  const last = new Map<string, Date>();
  for (const o of outbox) if (o.sentAt && (!last.has(o.userId) || last.get(o.userId)! < o.sentAt)) last.set(o.userId, o.sentAt);
  const lastSent = [...last.entries()].map(([id, at]) => ({ name: un.get(id)?.displayName ?? "?", at })).sort((a, b) => b.at.getTime() - a.at.getTime());
  return { pending, lastSent };
}

/** Austausch von Hand auslösen (Geschäftsführung oder Verwaltung). */
export async function runExchange(actor: Actor, what: "catalog" | "assessments" | "push" | "reconcile"): Promise<string> {
  await requireArea(actor, "exchange.run");
  if (!academyEnabled()) throw new ValidationError("Der Austausch mit der Academy ist nicht eingeschaltet (ACADEMY_MODE).");
  try {
    let msg: string;
    if (what === "catalog") {
      const r = await pullCatalog(actor.workspaceId);
      msg = `Katalog ${r.version}: ${r.neu} neu, ${r.geaendert} geändert, ${r.unveraendert} unverändert.${r.fehlen.length ? ` Nicht mehr enthalten: ${r.fehlen.slice(0, 8).join(", ")}${r.fehlen.length > 8 ? " …" : ""}.` : ""}`;
    } else if (what === "assessments") {
      const r = await pullAssessments(actor.workspaceId);
      msg = `Angaben abgeholt: ${r.angaben} für ${r.personen} ${r.personen === 1 ? "Person" : "Personen"}.${r.unbekanntePersonen ? ` Für ${r.unbekanntePersonen} ${r.unbekanntePersonen === 1 ? "Person" : "Personen"} ließ sich nichts zuordnen – sie haben sich im Accountmeister noch nie angemeldet.` : ""}${r.uebersprungen ? ` ${r.uebersprungen} Angaben übersprungen (unbekannte Nummer oder Stufe).` : ""}`;
    } else if (what === "reconcile") {
      const r = await reconcileSelf(actor);
      const pl = (n: number) => `${n} ${n === 1 ? "Person" : "Personen"}`;
      msg = r.abweichend || r.ohneKennung || r.uebersprungen
        ? [`Vollabgleich: ${pl(r.geprueft)} geprüft, bei ${r.abweichend} weicht der Stand ab (${r.differenzen} ${r.differenzen === 1 ? "Eintrag" : "Einträge"}).`, r.personen.length ? `Betroffen: ${r.personen.slice(0, 10).join(", ")}${r.personen.length > 10 ? " …" : ""}.` : "", r.ohneKennung ? `${pl(r.ohneKennung)} ohne Anmeldung im Accountmeister – ihr Stand lässt sich nicht übernehmen.` : "", r.uebersprungen ? `${r.uebersprungen} Angaben der Academy lassen sich keinem Katalogeintrag zuordnen.` : "", "Der Stichtag sollte erst gesetzt werden, wenn hier keine Abweichung mehr steht."].filter(Boolean).join(" ")
        : `Vollabgleich: ${pl(r.geprueft)} geprüft, keine Abweichung. Der Stichtag kann gesetzt werden.`;
    } else {
      const r = await pushPending(actor.workspaceId);
      const pr = await pushProfiles(actor.workspaceId, { force: true });
      msg = `Gesendet: ${r.gesendet}.${pr.sent ? ` ${pr.profiles} Skillprofile geliefert.` : ""}`;
      if (pr.error) {
        r.gruende.unshift(pr.error);
        r.fehler++;
      }
      // e166: Nur ein vollständiger Versand ist ein Erfolg. Sonst steht da, was nicht ging und warum – als Fehlermeldung.
      if (r.fehler || r.ohneKennung || r.klaerung || r.wartetAufPerson) {
        await recordAudit(db, actor, "skills.exchange_run", "WORKSPACE", actor.workspaceId, { was: what, gesendet: r.gesendet, fehler: r.fehler, wartet: r.ohneKennung, klaerung: r.klaerung, wartetAufPerson: r.wartetAufPerson });
        const pl = (n: number) => `${n} ${n === 1 ? "Sendung" : "Sendungen"}`;
        throw new ValidationError([
          `Nicht alles ist bei der Academy angekommen: ${r.gesendet} gesendet.`,
          r.fehler ? `${pl(r.fehler)} fehlgeschlagen${r.gruende.length ? ` – ${r.gruende.slice(0, 2).join("; ")}` : ""}.` : "",
          r.ohneKennung ? `${pl(r.ohneKennung)} ${r.ohneKennung === 1 ? "wartet" : "warten"}, bis sich die Person einmal im Accountmeister angemeldet hat.` : "",
          r.klaerung ? `${r.klaerung} ${r.klaerung === 1 ? "Person hat" : "Personen haben"} die Academy abgelehnt (zum Beispiel gehört die Mail dort zu einer anderen Kennung) – das braucht Klärung mit dem Academy-Team und wird nicht von selbst wiederholt.` : "",
          r.wartetAufPerson ? `${pl(r.wartetAufPerson)} ${r.wartetAufPerson === 1 ? "wartet" : "warten"}, bis die Personendaten bei der Academy angekommen sind (die Person nimmt nicht teil oder braucht Klärung).` : "",
          "Im Accountmeister ist alles gespeichert; der Versand wird beim nächsten Lauf wiederholt.",
        ].filter(Boolean).join(" "));
      }
    }
    await recordAudit(db, actor, "skills.exchange_run", "WORKSPACE", actor.workspaceId, { was: what });
    return msg;
  } catch (e) {
    if (e instanceof DomainError) throw e; // z. B. ein Katalog, der gegen eine Regel verstößt – die Meldung sagt, was
    await noteError(actor.workspaceId, e);
    throw new ValidationError(e instanceof AcademyError ? `${e.message}. Es wurde nichts geändert.` : "Der Austausch ist fehlgeschlagen. Es wurde nichts geändert.");
  }
}

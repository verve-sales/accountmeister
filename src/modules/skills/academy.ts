import { and, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db/client";
import { academyConfigError, getConfig } from "@/lib/config";
import { DomainError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/identity/actor";
import { applyCatalog, catalogSchema, type CatalogPayload, type CatalogResult } from "./catalog";
import { ENTRY_CODE, normalizeLevel, wireLevel } from "./levels";
import { requireArea, requirePerson } from "./policy";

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
 *
 * Übertragen werden nur die Entra-Kennung (oid), Nummern, Stufen, Daten und der Satz zum Anlass – keine Namen,
 * E-Mail-Adressen, Teams und nicht, wer bestätigt hat. Antworten der Academy werden geprüft, bevor etwas gespeichert wird.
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
export type TargetsBody = { targets: { entry: string; level: number | string; profile: string; profileVersion: number; kind: "CURRENT" | "TARGET" }[] };
export type ConfirmationsBody = { confirmations: { id: string; entry: string; level: number | string; at: string; note: string }[] };

export interface AcademyClient {
  catalog(): Promise<CatalogPayload>;
  changedAssessments(changedSince: string | null, cursor: string | null): Promise<z.infer<typeof pageSchema>>;
  personAssessments(oid: string): Promise<AcademyPerson>;
  putTargets(oid: string, body: TargetsBody): Promise<void>;
  putConfirmations(oid: string, body: ConfirmationsBody): Promise<void>;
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
  };
}

/** Speicher für den Modus „fixture“ (Tests und Entwicklung) – nur erfundene Daten. */
export const academyFixture: { catalog: CatalogPayload | null; persons: Map<string, AcademyPerson>; targets: Map<string, TargetsBody>; confirmations: Map<string, ConfirmationsBody>; failPut: boolean } = { catalog: null, persons: new Map(), targets: new Map(), confirmations: new Map(), failPut: false };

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
  };
}

export const academyEnabled = (): boolean => getConfig().ACADEMY_MODE !== "off";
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
function toRows(workspaceId: string, userId: string, items: AcademyPerson["items"], byCode: Map<string, EntryLite>): { rows: (typeof schema.personSkillAssessments.$inferInsert)[]; retracted: { entryId: string; at: Date }[]; skipped: number } {
  const rows = new Map<string, typeof schema.personSkillAssessments.$inferInsert>();
  const retracted = new Map<string, { entryId: string; at: Date }>();
  let skipped = 0;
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
export async function pullAssessments(workspaceId: string, client: AcademyClient = academyClient()): Promise<PullResult> {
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
      const { rows, retracted, skipped } = toRows(workspaceId, userId, p.items, byCode);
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
export async function pullPerson(workspaceId: string, userId: string, client: AcademyClient = academyClient()): Promise<number> {
  const user = await db.query.users.findFirst({ where: and(eq(schema.users.id, userId), eq(schema.users.workspaceId, workspaceId)), columns: { id: true, externalSubject: true } });
  if (!user?.externalSubject || !OID.test(user.externalSubject)) return 0;
  const res = await client.personAssessments(user.externalSubject);
  if (res.oid.toLowerCase() !== user.externalSubject.toLowerCase()) throw new AcademyError("Abruf 3", 200, "Antwort gehört zu einer anderen Person");
  const { rows } = toRows(workspaceId, userId, res.items, await entryMap(workspaceId));
  await db.transaction(async (tx) => {
    await tx.delete(schema.personSkillAssessments).where(and(eq(schema.personSkillAssessments.userId, userId), eq(schema.personSkillAssessments.workspaceId, workspaceId)));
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

export type PushResult = { gesendet: number; fehler: number; ohneKennung: number; /** e166: Gründe der fehlgeschlagenen Sendungen (ohne Namen) */ gruende: string[] };

/**
 * Ausstehende Ziel-Skills und Bestätigungen senden. Jede Sendung ist die vollständige Liste der Person – ein
 * wiederholter Versuch ändert in der Academy nichts. Nach einem Fehler bleibt die Sendung vorgemerkt.
 */
export async function pushPending(workspaceId: string, opts: { userId?: string; client?: AcademyClient } = {}): Promise<PushResult> {
  const out: PushResult = { gesendet: 0, fehler: 0, ohneKennung: 0, gruende: [] };
  if (!opts.client && !academyEnabled()) return out;
  const client = opts.client ?? academyClient();
  const pending = await db.query.skillOutbox.findMany({
    where: and(eq(schema.skillOutbox.workspaceId, workspaceId), or(isNull(schema.skillOutbox.sentAt), lt(schema.skillOutbox.sentAt, schema.skillOutbox.dirtyAt)), opts.userId ? eq(schema.skillOutbox.userId, opts.userId) : undefined),
  });
  if (!pending.length) return out;
  const users = await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, workspaceId), inArray(schema.users.id, [...new Set(pending.map((p) => p.userId))])), columns: { id: true, externalSubject: true } });
  const oidOf = new Map(users.map((u) => [u.id, u.externalSubject]));
  for (const p of pending) {
    const oid = oidOf.get(p.userId);
    if (!oid || !OID.test(oid)) {
      out.ohneKennung++;
      continue;
    }
    const sentAt = new Date();
    const where = and(eq(schema.skillOutbox.userId, p.userId), eq(schema.skillOutbox.kind, p.kind));
    try {
      if (p.kind === "TARGETS") await client.putTargets(oid, await buildTargets(workspaceId, p.userId));
      else await client.putConfirmations(oid, await buildConfirmations(workspaceId, p.userId));
      await db.update(schema.skillOutbox).set({ sentAt, lastError: null, attempts: 0 }).where(where);
      out.gesendet++;
    } catch (e) {
      out.fehler++;
      const grund = e instanceof AcademyError ? e.message : "Unerwarteter Fehler";
      if (!out.gruende.includes(grund)) out.gruende.push(grund);
      await db.update(schema.skillOutbox).set({ attempts: sql`${schema.skillOutbox.attempts} + 1`, lastError: e instanceof AcademyError ? e.message : "Unerwarteter Fehler" }).where(where);
      await noteError(workspaceId, e);
    }
  }
  return out;
}

/** Nach einer Änderung sofort senden; ein Fehler hält die Änderung nicht auf – die Sendung bleibt vorgemerkt. */
export async function pushSoon(workspaceId: string, userId: string): Promise<void> {
  if (!academyEnabled()) return;
  await pushPending(workspaceId, { userId }).catch((e) => console.error("Academy senden", (e as Error).message));
}

/** Tageslauf für alle Arbeitsräume: Katalog, geänderte Angaben, ausstehende Sendungen. */
export async function runAcademyDaily(): Promise<Record<string, number>> {
  const out: Record<string, number> = { katalogNeu: 0, katalogGeaendert: 0, angaben: 0, gesendet: 0, fehler: 0 };
  if (!academyEnabled()) return out;
  for (const ws of await db.query.workspaces.findMany({ columns: { id: true } })) {
    try {
      const c = await pullCatalog(ws.id);
      out.katalogNeu! += c.neu;
      out.katalogGeaendert! += c.geaendert;
      out.angaben! += (await pullAssessments(ws.id)).angaben;
    } catch (e) {
      out.fehler!++;
      await noteError(ws.id, e);
    }
    const p = await pushPending(ws.id);
    out.gesendet! += p.gesendet;
    out.fehler! += p.fehler;
  }
  return out;
}

export type ExchangeStatus = { configError: string | null; mode: string; catalogVersion: string | null; catalogSyncedAt: Date | null; assessmentsSyncedAt: Date | null; lastError: string | null; lastErrorAt: Date | null; pending: number; failed: number; withoutId: number; persons: number };

/** Stand des Austauschs – Zahlen, keine Inhalte und keine Namen. */
export async function exchangeStatus(actor: Actor): Promise<ExchangeStatus> {
  await requireArea(actor, "exchange.run");
  const ws = actor.workspaceId;
  const [state, outbox, users] = await Promise.all([
    db.query.skillSyncState.findFirst({ where: eq(schema.skillSyncState.workspaceId, ws) }),
    db.query.skillOutbox.findMany({ where: eq(schema.skillOutbox.workspaceId, ws) }),
    db.query.users.findMany({ where: and(eq(schema.users.workspaceId, ws), eq(schema.users.status, "ACTIVE")), columns: { id: true, externalSubject: true } }),
  ]);
  const open = outbox.filter((o) => !o.sentAt || o.sentAt < o.dirtyAt);
  return { configError: academyConfigError(), mode: getConfig().ACADEMY_MODE, catalogVersion: state?.catalogVersion ?? null, catalogSyncedAt: state?.catalogSyncedAt ?? null, assessmentsSyncedAt: state?.assessmentsSyncedAt ?? null, lastError: state?.lastError ?? null, lastErrorAt: state?.lastErrorAt ?? null, pending: open.length, failed: open.filter((o) => o.lastError).length, withoutId: users.filter((u) => !u.externalSubject || !OID.test(u.externalSubject)).length, persons: users.length };
}

/** Austausch von Hand auslösen (Geschäftsführung oder Verwaltung). */
export async function runExchange(actor: Actor, what: "catalog" | "assessments" | "push"): Promise<string> {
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
    } else {
      const r = await pushPending(actor.workspaceId);
      msg = `Gesendet: ${r.gesendet}.`;
      // e166: Nur ein vollständiger Versand ist ein Erfolg. Sonst steht da, was nicht ging und warum – als Fehlermeldung.
      if (r.fehler || r.ohneKennung) {
        await recordAudit(db, actor, "skills.exchange_run", "WORKSPACE", actor.workspaceId, { was: what, gesendet: r.gesendet, fehler: r.fehler, wartet: r.ohneKennung });
        const pl = (n: number) => `${n} ${n === 1 ? "Sendung" : "Sendungen"}`;
        throw new ValidationError([
          `Nicht alles ist bei der Academy angekommen: ${r.gesendet} gesendet.`,
          r.fehler ? `${pl(r.fehler)} fehlgeschlagen${r.gruende.length ? ` – ${r.gruende.slice(0, 2).join("; ")}` : ""}.` : "",
          r.ohneKennung ? `${pl(r.ohneKennung)} ${r.ohneKennung === 1 ? "wartet" : "warten"}, bis sich die Person einmal im Accountmeister angemeldet hat.` : "",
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

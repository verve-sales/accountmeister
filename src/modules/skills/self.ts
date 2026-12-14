import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/identity/actor";
import { evidenceText } from "./cv";
import { AREAS, higher, validLevel, type Area } from "./levels";
import { requirePerson, selfInAccountmeister } from "./policy";
import { requireAck } from "./privacy";
import { markDirty } from "./profiles";

/**
 * e172 Selbsteinschätzung im Accountmeister. Einschätzen kann sich nur die Person selbst. Vorschläge aus dem CV sind
 * eine Vorlage: Erst durch „übernehmen“ wird daraus eine Angabe der Person. Gespeichert wird der Stand mit Datum.
 * Bis zum Stichtag (Schalter ACADEMY_SELF_SOURCE) wird in der Academy eingeschätzt – dann ist hier nur lesbar.
 */

const NOT_YET = "Die Selbsteinschätzung im Accountmeister ist noch nicht freigeschaltet – das schaltet die Geschäftsführung ein.";

export type SelfEntry = { id: string; code: string; name: string; description: string | null; scale: string; anchors: Record<string, string | null> | null; tracksLastUsed: boolean; level: string | null; lastUsed: number | null; at: Date | null; required: string | null };
export type SelfSuggestion = { id: string; entryId: string; code: string; name: string; scale: string; level: string; evidence: string; terms: string[]; anchors: Record<string, string | null> | null };
export type SelfView = {
  enabled: boolean;
  suggestions: SelfSuggestion[];
  areas: { area: Area; entries: SelfEntry[] }[];
  /** eigene Einschätzungen auf stillgelegten Einträgen mit genau einem gültigen Nachfolger */
  retired: { entryId: string; code: string; name: string; level: string; successor: { code: string; name: string } }[];
  assessed: number;
};

/** Der eigene Bereich „Meine Einschätzung“: offene Vorschläge, dann der ganze Katalog mit eigener Stufe und der verlangten Stufe. */
export async function selfView(actor: Actor): Promise<SelfView> {
  await requirePerson(actor, "person.selfAssess", actor.userId);
  const ws = actor.workspaceId;
  const [entries, self, sugg, assigned] = await Promise.all([
    db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, ws) }),
    db.query.personSkillAssessments.findMany({ where: and(eq(schema.personSkillAssessments.userId, actor.userId), eq(schema.personSkillAssessments.workspaceId, ws), eq(schema.personSkillAssessments.kind, "SELF")) }),
    db.query.skillCvSuggestions.findMany({ where: and(eq(schema.skillCvSuggestions.userId, actor.userId), eq(schema.skillCvSuggestions.workspaceId, ws), eq(schema.skillCvSuggestions.status, "OPEN")) }),
    db.query.personSkillProfiles.findMany({ where: and(eq(schema.personSkillProfiles.userId, actor.userId), eq(schema.personSkillProfiles.workspaceId, ws)), columns: { profileId: true } }),
  ]);
  const profileIds = [...new Set(assigned.map((a) => a.profileId))];
  const valid = profileIds.length ? await db.query.skillProfiles.findMany({ where: and(eq(schema.skillProfiles.workspaceId, ws), inArray(schema.skillProfiles.id, profileIds), eq(schema.skillProfiles.status, "VALID")), columns: { id: true } }) : [];
  const reqs = valid.length ? await db.query.skillProfileRequirements.findMany({ where: inArray(schema.skillProfileRequirements.profileId, valid.map((p) => p.id)) }) : [];
  const required = new Map<string, string>();
  for (const r of reqs) required.set(r.entryId, higher(required.get(r.entryId) ?? null, r.level)!);
  const byId = new Map(entries.map((e) => [e.id, e]));
  const byCode = new Map(entries.map((e) => [e.code, e]));
  const selfBy = new Map(self.map((s) => [s.entryId, s]));
  const areas = AREAS.map((area) => ({
    area,
    entries: entries
      .filter((e) => e.area === area && e.status === "VALID")
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((e): SelfEntry => ({ id: e.id, code: e.code, name: e.name, description: e.description, scale: e.scale, anchors: e.anchors, tracksLastUsed: e.tracksLastUsed, level: selfBy.get(e.id)?.level ?? null, lastUsed: selfBy.get(e.id)?.lastUsed ?? null, at: selfBy.get(e.id)?.at ?? null, required: required.get(e.id) ?? null })),
  })).filter((a) => a.entries.length);
  const suggestions = sugg
    .flatMap((s): SelfSuggestion[] => {
      const e = byId.get(s.entryId);
      return e && e.status === "VALID" ? [{ id: s.id, entryId: e.id, code: e.code, name: e.name, scale: e.scale, level: s.level, evidence: evidenceText(s), terms: s.terms, anchors: e.anchors }] : [];
    })
    .sort((a, b) => a.code.localeCompare(b.code));
  const retired = self.flatMap((s) => {
    const e = byId.get(s.entryId);
    if (!e || e.status !== "RETIRED" || e.successors.length !== 1) return [];
    const n = byCode.get(e.successors[0]!);
    return n && n.status === "VALID" && n.scale === e.scale ? [{ entryId: e.id, code: e.code, name: e.name, level: s.level, successor: { code: n.code, name: n.name } }] : [];
  });
  return { enabled: selfInAccountmeister(), suggestions, areas, retired, assessed: self.filter((s) => byId.get(s.entryId)?.status === "VALID").length };
}

async function writeSelf(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], actor: Actor, entry: { id: string; tracksLastUsed: boolean }, level: string, lastUsed: number | null): Promise<void> {
  const now = new Date();
  const lu = entry.tracksLastUsed ? lastUsed : null;
  await tx
    .insert(schema.personSkillAssessments)
    .values({ workspaceId: actor.workspaceId, userId: actor.userId, entryId: entry.id, kind: "SELF", level, course: "", lastUsed: lu, at: now, syncedAt: now })
    .onConflictDoUpdate({ target: [schema.personSkillAssessments.userId, schema.personSkillAssessments.entryId, schema.personSkillAssessments.kind, schema.personSkillAssessments.course], set: { level, lastUsed: lu, at: now, syncedAt: now } });
  await markDirty(tx, actor.workspaceId, actor.userId, "ASSESSMENTS");
}

/** Eigene Stufe zu einem Eintrag setzen oder (level null) zurücknehmen. */
export async function setSelf(actor: Actor, entryId: string, level: string | null, lastUsed: number | null = null, source: string | undefined = undefined): Promise<void> {
  await requirePerson(actor, "person.selfAssess", actor.userId);
  if (!selfInAccountmeister(source)) throw new ConflictError(NOT_YET);
  await requireAck(actor);
  const entry = await db.query.skillEntries.findFirst({ where: and(eq(schema.skillEntries.id, entryId), eq(schema.skillEntries.workspaceId, actor.workspaceId)) });
  if (!entry) throw new NotFoundError("Katalogeintrag");
  if (lastUsed !== null && (!Number.isInteger(lastUsed) || lastUsed < 1970 || lastUsed > new Date().getFullYear())) throw new ValidationError("„Zuletzt genutzt“ ist ein Jahr zwischen 1970 und heute.");
  await db.transaction(async (tx) => {
    if (level === null) {
      await tx.delete(schema.personSkillAssessments).where(and(eq(schema.personSkillAssessments.userId, actor.userId), eq(schema.personSkillAssessments.workspaceId, actor.workspaceId), eq(schema.personSkillAssessments.entryId, entry.id), eq(schema.personSkillAssessments.kind, "SELF")));
      await markDirty(tx, actor.workspaceId, actor.userId, "ASSESSMENTS");
    } else {
      if (entry.status !== "VALID") throw new ValidationError("Zu einem stillgelegten Eintrag oder Entwurf lässt sich keine Einschätzung abgeben.");
      if (!validLevel(entry.scale, level)) throw new ValidationError("Diese Stufe passt nicht zur Skala des Eintrags.");
      await writeSelf(tx, actor, entry, level, lastUsed);
      // die Person hat selbst eingeschätzt: ein offener Vorschlag zu diesem Eintrag ist damit erledigt
      await tx.delete(schema.skillCvSuggestions).where(and(eq(schema.skillCvSuggestions.userId, actor.userId), eq(schema.skillCvSuggestions.workspaceId, actor.workspaceId), eq(schema.skillCvSuggestions.entryId, entry.id), eq(schema.skillCvSuggestions.status, "OPEN")));
    }
    await recordAudit(tx, actor, level === null ? "skills.self_retracted" : "skills.self_set", "USER", actor.userId, { eintrag: entry.code });
  });
}

/** Über einen Vorschlag aus dem CV entscheiden: übernehmen (mit der vorgeschlagenen oder einer eigenen Stufe) oder verwerfen. */
export async function decideSuggestion(actor: Actor, suggestionId: string, decision: "ACCEPT" | "REJECT", level: string | null = null, source: string | undefined = undefined): Promise<void> {
  const s = await db.query.skillCvSuggestions.findFirst({ where: and(eq(schema.skillCvSuggestions.id, suggestionId), eq(schema.skillCvSuggestions.workspaceId, actor.workspaceId)) });
  // fremde Vorschläge gibt es für den Akteur nicht – dieselbe Antwort wie bei einer unbekannten Kennung
  if (!s || s.userId !== actor.userId) throw new NotFoundError("Vorschlag");
  await requirePerson(actor, "person.selfAssess", s.userId);
  if (!selfInAccountmeister(source)) throw new ConflictError(NOT_YET);
  await requireAck(actor);
  if (s.status !== "OPEN") throw new ConflictError("Über diesen Vorschlag ist bereits entschieden.");
  const entry = await db.query.skillEntries.findFirst({ where: and(eq(schema.skillEntries.id, s.entryId), eq(schema.skillEntries.workspaceId, actor.workspaceId)) });
  if (!entry) throw new NotFoundError("Katalogeintrag");
  await db.transaction(async (tx) => {
    if (decision === "ACCEPT") {
      const lv = level ?? s.level;
      if (entry.status !== "VALID") throw new ValidationError("Der Eintrag ist nicht mehr gültig – der Vorschlag lässt sich nur verwerfen.");
      if (!validLevel(entry.scale, lv)) throw new ValidationError("Diese Stufe passt nicht zur Skala des Eintrags.");
      await writeSelf(tx, actor, entry, lv, s.lastYear);
    }
    await tx.update(schema.skillCvSuggestions).set({ status: decision === "ACCEPT" ? "ACCEPTED" : "REJECTED", decidedAt: new Date() }).where(eq(schema.skillCvSuggestions.id, s.id));
    await recordAudit(tx, actor, decision === "ACCEPT" ? "skills.suggestion_accepted" : "skills.suggestion_rejected", "USER", actor.userId, { eintrag: entry.code });
  });
}

/** Eigene Einschätzung von einem stillgelegten Eintrag auf seinen einzigen Nachfolger umstellen (die höhere Stufe bleibt). */
export async function moveToSuccessor(actor: Actor, entryId: string, source: string | undefined = undefined): Promise<string> {
  await requirePerson(actor, "person.selfAssess", actor.userId);
  if (!selfInAccountmeister(source)) throw new ConflictError(NOT_YET);
  await requireAck(actor);
  const ws = actor.workspaceId;
  const old = await db.query.skillEntries.findFirst({ where: and(eq(schema.skillEntries.id, entryId), eq(schema.skillEntries.workspaceId, ws)) });
  if (!old || old.status !== "RETIRED" || old.successors.length !== 1) throw new ValidationError("Dieser Eintrag hat nicht genau einen Nachfolger.");
  const next = await db.query.skillEntries.findFirst({ where: and(eq(schema.skillEntries.workspaceId, ws), eq(schema.skillEntries.code, old.successors[0]!)) });
  if (!next || next.status !== "VALID" || next.scale !== old.scale) throw new ValidationError("Der Nachfolger ist nicht gültig oder hat eine andere Skala.");
  const mine = await db.query.personSkillAssessments.findMany({ where: and(eq(schema.personSkillAssessments.userId, actor.userId), eq(schema.personSkillAssessments.workspaceId, ws), eq(schema.personSkillAssessments.kind, "SELF"), inArray(schema.personSkillAssessments.entryId, [old.id, next.id])) });
  const from = mine.find((m) => m.entryId === old.id);
  if (!from) throw new NotFoundError("Einschätzung");
  const to = mine.find((m) => m.entryId === next.id);
  await db.transaction(async (tx) => {
    await writeSelf(tx, actor, next, higher(from.level, to?.level ?? null)!, to?.lastUsed ?? from.lastUsed);
    await tx.delete(schema.personSkillAssessments).where(eq(schema.personSkillAssessments.id, from.id));
    await recordAudit(tx, actor, "skills.self_moved", "USER", actor.userId, { von: old.code, nach: next.code });
  });
  return next.code;
}

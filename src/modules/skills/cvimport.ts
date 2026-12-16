import { createHash } from "node:crypto";
import { and, desc, eq, inArray, lt, ne } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/identity/actor";
import { CV_SOURCES, DERIVED_LABEL, NO_CV_ID, areaFits, buildSuggestions, cleanLabel, collectTerms, evidenceText, matchTerm, proposedLevel, parseCv, sameName, type CvSource, type CvTerm, type DerivedSkill, type EntryLite, type MapRow, type Suggestion, type Via } from "./cv";
import { hasRole } from "@/modules/identity/actor";
import { relationAllows, requirePerson } from "./policy";

/**
 * e172 CV-Upload: Erstbefüllung des Katalogs einer Person. Teamleitung oder Geschäftsführung laden die Datei hoch; der
 * Accountmeister hält nur die bereinigten Begriffe mit Beleg fest (nie die Datei), zeigt eine Vorschau und legt nach der
 * Übernahme Vorschläge an. Ein Vorschlag ist keine Einstufung – über jeden entscheidet die Person selbst (self.ts).
 */

/** Uploads, deren CV-Kennung an die Person gebunden ist */
const BOUND = ["APPLIED", "SUPERSEDED"];
/** Text der Benachrichtigung an die Person – nennt keine Inhalte */
export const SUGGESTION_NOTICE = "Selbsteinschätzung: neue Vorschläge aus deinem CV warten auf deine Entscheidung";
const todayIso = () => new Date().toISOString().slice(0, 10);

async function entriesOf(workspaceId: string): Promise<EntryLite[]> {
  return db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, workspaceId), columns: { id: true, code: true, name: true, area: true, scale: true, status: true } });
}
async function mapOf(workspaceId: string): Promise<Map<string, MapRow>> {
  const rows = await db.query.skillTermMap.findMany({ where: eq(schema.skillTermMap.workspaceId, workspaceId), columns: { term: true, kind: true, entryCodes: true } });
  return new Map(rows.map((r) => [r.term, r]));
}
const asTerm = (r: typeof schema.skillCvTerms.$inferSelect): CvTerm & { choice: string | null } => ({ term: r.term, label: r.label, source: r.source as CvSource, projects: r.projects, months: r.months, lastYear: r.lastYear, level: r.level, choice: r.choice });

async function loadUpload(actor: Actor, uploadId: string) {
  const up = await db.query.skillCvUploads.findFirst({ where: and(eq(schema.skillCvUploads.id, uploadId), eq(schema.skillCvUploads.workspaceId, actor.workspaceId)) });
  if (!up) throw new NotFoundError("Upload");
  try {
    await requirePerson(actor, "person.cvUpload", up.userId);
  } catch (e) {
    throw e instanceof NotFoundError ? new NotFoundError("Upload") : e;
  }
  return up;
}

/** Darf der Akteur für diese Person einen CV hochladen? Gefragt wird das, bevor eine Datei unbekannter Form an den KI-Dienst geht. */
export async function assertCanUploadCv(actor: Actor, userId: string): Promise<void> {
  await requirePerson(actor, "person.cvUpload", userId);
}

/**
 * Der Katalog in Kurzform für den KI-Dienst (Nummer | Bereich | Name | Beschreibung) – nur gültige Einträge, ohne
 * Sprachen. Enthält keine Personendaten. Gefragt wird das Recht zum Hochladen für die Person.
 */
export async function catalogBrief(actor: Actor, userId: string): Promise<{ text: string; codes: Set<string> }> {
  await requirePerson(actor, "person.cvUpload", userId);
  const rows = await db.query.skillEntries.findMany({ where: and(eq(schema.skillEntries.workspaceId, actor.workspaceId), eq(schema.skillEntries.status, "VALID")), columns: { code: true, area: true, name: true, description: true } });
  const usable = rows.filter((e) => e.area !== "LANGUAGE").sort((a, b) => a.code.localeCompare(b.code));
  const one = (s: string | null) => (s ?? "").replace(/[\n|]+/g, " ").trim().slice(0, 200);
  return { text: usable.map((e) => `${e.code} | ${e.area} | ${one(e.name)} | ${one(e.description)}`).join("\n"), codes: new Set(usable.map((e) => e.code)) };
}

/** Begriffe einer Datei bekannter Form, die die Regel keinem Katalogeintrag zuordnet (ohne Sprachen) – die gibt die Annahmestelle dem KI-Dienst zum Zuordnen. */
export async function unmatchedTerms(actor: Actor, userId: string, raw: string): Promise<string[]> {
  await requirePerson(actor, "person.cvUpload", userId);
  const [entries, map] = await Promise.all([entriesOf(actor.workspaceId), mapOf(actor.workspaceId)]);
  return collectTerms(parseCv(raw), todayIso()).filter((t) => t.source !== "SPRACHE" && matchTerm(t, null, entries, map).via === "NONE").map((t) => t.label);
}

/**
 * Datei prüfen und als Entwurf festhalten (nur bereinigte Begriffe). Gibt die Kennung des Entwurfs für die Vorschau
 * zurück. „derived“ sind vom KI-Dienst aus der Erfahrung abgeleitete Katalogeinträge – schon an der Datei geprüft; hier
 * zählen nur gültige Einträge, und die Grenze „höchstens Stufe 2“ zieht die Regel (proposedLevel), nicht der Aufrufer.
 */
export async function uploadCv(actor: Actor, userId: string, fileName: string, raw: string, opts: { viaAi?: boolean; derived?: DerivedSkill[]; mappings?: { term: string; code: string }[] } = {}): Promise<{ uploadId: string; nameMismatch: boolean; terms: number; derived: number; mapped: number }> {
  await requirePerson(actor, "person.cvUpload", userId);
  const cv = parseCv(raw);
  // nennt die Datei keine eigene Kennung, steht die Person selbst dafür – die Bindung an eine fremde Datei entfällt dann
  if (cv.profil.id === NO_CV_ID) cv.profil.id = `person:${userId}`;
  const user = await db.query.users.findFirst({ where: and(eq(schema.users.id, userId), eq(schema.users.workspaceId, actor.workspaceId)), columns: { id: true, email: true, displayName: true } });
  if (!user) throw new NotFoundError("Person");
  if (cv.profil.email && cv.profil.email.toLowerCase() !== user.email.toLowerCase()) throw new ValidationError("Die Mailadresse in der Datei gehört nicht zu dieser Person. Es wurde nichts übernommen.");
  const bound = await db.query.skillCvUploads.findFirst({ where: and(eq(schema.skillCvUploads.userId, userId), eq(schema.skillCvUploads.workspaceId, actor.workspaceId), inArray(schema.skillCvUploads.status, BOUND)), orderBy: schema.skillCvUploads.uploadedAt });
  if (bound && bound.profilId !== cv.profil.id) throw new ValidationError("Diese Datei trägt eine andere CV-Kennung als die bisher für diese Person übernommene. Es wurde nichts übernommen.");
  const other = await db.query.skillCvUploads.findFirst({ where: and(eq(schema.skillCvUploads.workspaceId, actor.workspaceId), eq(schema.skillCvUploads.profilId, cv.profil.id), inArray(schema.skillCvUploads.status, BOUND), ne(schema.skillCvUploads.userId, userId)), columns: { id: true } });
  if (other) throw new ValidationError("Diese CV-Kennung ist bereits einer anderen Person zugeordnet. Es wurde nichts übernommen.");
  const terms: (CvTerm & { choice?: string; choiceBy?: string })[] = collectTerms(cv, todayIso());
  if (!terms.length) throw new ValidationError("Die Datei enthält keine Kompetenzen, Sprachen, Branchen oder Zertifikate.");
  // e175: Zuordnungen des KI-Dienstes gelten nur für Begriffe, die die Regel nicht selbst zuordnet – und nur auf gültige
  // Einträge des passenden Bereichs. Die Teamleitung sieht sie in der Vorschau und kann sie ändern.
  let mapped = 0;
  if (opts.mappings?.length) {
    const [entries, map] = await Promise.all([entriesOf(actor.workspaceId), mapOf(actor.workspaceId)]);
    const want = new Map(opts.mappings.map((m) => [m.term, m.code]));
    for (const t of terms) {
      const code = want.get(t.term);
      if (!code || t.source === "SPRACHE" || matchTerm(t, null, entries, map).via !== "NONE") continue;
      const e = entries.find((x) => x.code === code);
      if (!e || e.status !== "VALID" || !areaFits(t.source, e.area)) continue;
      t.choice = code;
      t.choiceBy = "KI";
      mapped++;
    }
  }
  let derivedCount = 0;
  if (opts.derived?.length) {
    const valid = await db.query.skillEntries.findMany({ where: and(eq(schema.skillEntries.workspaceId, actor.workspaceId), eq(schema.skillEntries.status, "VALID"), inArray(schema.skillEntries.code, opts.derived.map((d) => d.code))), columns: { code: true, area: true } });
    const ok = new Set(valid.filter((e) => areaFits("ABGELEITET", e.area)).map((e) => e.code));
    for (const d of opts.derived.filter((x) => ok.has(x.code))) {
      // gespeichert wird nur der Eintrag mit Beleg in Zahlen – kein Text aus dem CV und keiner vom KI-Dienst
      terms.push({ term: `ki:${d.code.toLowerCase()}`, label: DERIVED_LABEL, source: "ABGELEITET", projects: d.projects, months: d.months, lastYear: d.lastYear, level: d.level, choice: d.code });
      derivedCount++;
    }
  }
  const nameMismatch = !sameName(user.displayName, cv.profil.name);
  const uploadId = await db.transaction(async (tx) => {
    // ein Entwurf je Person: ein älterer, nicht übernommener fällt weg
    await tx.delete(schema.skillCvUploads).where(and(eq(schema.skillCvUploads.userId, userId), eq(schema.skillCvUploads.workspaceId, actor.workspaceId), eq(schema.skillCvUploads.status, "PREVIEW")));
    const [up] = await tx
      .insert(schema.skillCvUploads)
      .values({ workspaceId: actor.workspaceId, userId, uploadedBy: actor.userId, fileName: fileName.replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 120) || "cv.json", checksum: createHash("sha256").update(raw).digest("hex"), profilId: cv.profil.id, nameMismatch, viaAi: opts.viaAi === true, positions: cv.profil.positionen.map((p) => cleanLabel(p).slice(0, 120)).filter(Boolean).slice(0, 10) })
      .returning({ id: schema.skillCvUploads.id });
    await tx.insert(schema.skillCvTerms).values(terms.map((t) => ({ workspaceId: actor.workspaceId, userId, uploadId: up!.id, ...t })));
    await recordAudit(tx, actor, "skills.cv_uploaded", "USER", userId, { begriffe: terms.length, namensabweichung: nameMismatch, kiGelesen: opts.viaAi === true });
    return up!.id;
  });
  return { uploadId, nameMismatch, terms: terms.length - derivedCount, derived: derivedCount, mapped };
}

export type PreviewRow = { termId: string; label: string; source: CvSource; evidence: string; via: Via; choice: string | null; entries: { code: string; name: string }[]; /** vom KI-Dienst abgeleitet: mit der vorgeschlagenen Stufe (1 oder 2) */ derivedLevel: string | null; /** die Zuordnung stammt vom KI-Dienst */ byAi: boolean };
export type CvPreview = {
  upload: { id: string; userId: string; fileName: string; status: string; nameMismatch: boolean; viaAi: boolean; uploadedAt: Date; positions: string[] };
  person: string;
  rows: PreviewRow[];
  suggestions: (Suggestion & { name: string; evidence: string })[];
  counts: { direkt: number; tabelle: number; hand: number; ki: number; ohne: number; abgeleitet: number };
  /** Einträge, die sich von Hand zuordnen lassen – je Herkunft des Begriffs */
  options: Record<CvSource, { code: string; name: string }[]>;
};

/** Vorschau eines Entwurfs: je Begriff die Zuordnung, dazu die Vorschläge, die bei der Übernahme entstehen. */
export async function cvPreview(actor: Actor, uploadId: string): Promise<CvPreview> {
  const up = await loadUpload(actor, uploadId);
  const relation = await requirePerson(actor, "person.cvUpload", up.userId);
  // e183: Wer die Vorschau eines fremden Lebenslaufs öffnet, steht im Zugriffsprotokoll der Person – wie beim Profil.
  if (relation === "LEAD" || relation === "CEO") {
    await db.insert(schema.skillAccessLog).values({ workspaceId: actor.workspaceId, actorUserId: actor.userId, subjectUserId: up.userId, day: new Date().toISOString().slice(0, 10), relation }).onConflictDoNothing();
  }
  const [rows, entries, map, user] = await Promise.all([
    db.query.skillCvTerms.findMany({ where: and(eq(schema.skillCvTerms.uploadId, up.id), eq(schema.skillCvTerms.workspaceId, actor.workspaceId)) }),
    entriesOf(actor.workspaceId),
    mapOf(actor.workspaceId),
    db.query.users.findFirst({ where: and(eq(schema.users.id, up.userId), eq(schema.users.workspaceId, actor.workspaceId)), columns: { displayName: true } }),
  ]);
  const terms = rows.map(asTerm);
  const byId = new Map(entries.map((e) => [e.id, e]));
  const counts = { direkt: 0, tabelle: 0, hand: 0, ki: 0, ohne: 0, abgeleitet: 0 };
  const out: PreviewRow[] = rows
    .map((r, i) => {
      const t = terms[i]!;
      const m = matchTerm(t, t.choice, entries, map);
      if (t.source === "ABGELEITET") counts.abgeleitet += m.entries.length ? 1 : 0;
      else if (m.via === "DIRECT") counts.direkt++;
      else if (m.via === "MAP" || m.via === "STANDARD") counts.tabelle++;
      else if (m.via === "CHOICE" && r.choiceBy === "KI") counts.ki++;
      else if (m.via === "CHOICE") counts.hand++;
      else counts.ohne++;
      return { termId: r.id, label: r.label, source: t.source, evidence: t.source === "KOMPETENZ" || t.source === "ABGELEITET" ? evidenceText(t) : t.source === "SPRACHE" ? (t.level ?? "Niveau nicht lesbar") : "", via: m.via, choice: r.choice, entries: m.entries.map((e) => ({ code: e.code, name: e.name })), derivedLevel: t.source === "ABGELEITET" ? proposedLevel(t, "LEVEL_4") : null, byAi: m.via === "CHOICE" && r.choiceBy === "KI" };
    })
    .sort((a, b) => a.source.localeCompare(b.source) || a.label.localeCompare(b.label, "de"));
  const suggestions = buildSuggestions(terms, entries, map).map((s) => ({ ...s, name: byId.get(s.entryId)!.name, evidence: evidenceText(s) }));
  const valid = entries.filter((e) => e.status === "VALID").sort((a, b) => a.name.localeCompare(b.name, "de"));
  const options = Object.fromEntries(CV_SOURCES.map((s) => [s, valid.filter((e) => areaFits(s, e.area)).map((e) => ({ code: e.code, name: e.name }))])) as CvPreview["options"];
  return { upload: { id: up.id, userId: up.userId, fileName: up.fileName, status: up.status, nameMismatch: up.nameMismatch, viaAi: up.viaAi, uploadedAt: up.uploadedAt, positions: up.positions }, person: user?.displayName ?? "?", rows: out, suggestions, counts, options };
}

/** Handzuordnung in der Vorschau: Katalognummer, „-“ (kein Eintrag) oder leer (wieder automatisch). Stufen lassen sich nicht ändern. */
export async function setCvChoice(actor: Actor, termId: string, choice: string): Promise<string> {
  const term = await db.query.skillCvTerms.findFirst({ where: and(eq(schema.skillCvTerms.id, termId), eq(schema.skillCvTerms.workspaceId, actor.workspaceId)) });
  if (!term) throw new NotFoundError("Begriff");
  const up = await loadUpload(actor, term.uploadId);
  await requirePerson(actor, "person.cvUpload", up.userId);
  if (up.status !== "PREVIEW") throw new ConflictError("Dieser Upload ist bereits übernommen – die Zuordnung lässt sich hier nicht mehr ändern.");
  const c = choice.trim();
  if (c && c !== "-") {
    const e = await db.query.skillEntries.findFirst({ where: and(eq(schema.skillEntries.workspaceId, actor.workspaceId), eq(schema.skillEntries.code, c)), columns: { status: true, area: true } });
    if (!e || e.status !== "VALID") throw new ValidationError("Diesen Katalogeintrag gibt es nicht oder er ist nicht gültig.");
    if (!areaFits(term.source as CvSource, e.area)) throw new ValidationError("Dieser Eintrag passt nicht zur Art des Begriffs (Sprachen nur zu Sprachen, Branchen nur zu Branchen).");
  }
  await db.update(schema.skillCvTerms).set({ choice: c || null, choiceBy: c ? "HAND" : null }).where(eq(schema.skillCvTerms.id, term.id));
  return up.id;
}

/** Vorschläge einer Person aus ihren gespeicherten Begriffen schreiben. Entschiedenes und schon Eingeschätztes bleibt unberührt. */
async function writeSuggestions(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], workspaceId: string, userId: string, wanted: Suggestion[], replaceOpen: boolean): Promise<number> {
  const [existing, self] = await Promise.all([
    tx.query.skillCvSuggestions.findMany({ where: and(eq(schema.skillCvSuggestions.userId, userId), eq(schema.skillCvSuggestions.workspaceId, workspaceId)) }),
    tx.query.personSkillAssessments.findMany({ where: and(eq(schema.personSkillAssessments.userId, userId), eq(schema.personSkillAssessments.workspaceId, workspaceId), eq(schema.personSkillAssessments.kind, "SELF")), columns: { entryId: true } }),
  ]);
  const byEntry = new Map(existing.map((s) => [s.entryId, s]));
  const assessed = new Set(self.map((s) => s.entryId));
  let created = 0;
  for (const w of wanted) {
    const cur = byEntry.get(w.entryId);
    const values = { level: w.level, projects: w.projects, months: w.months, lastYear: w.lastYear, terms: w.terms };
    if (!cur) {
      if (assessed.has(w.entryId)) continue; // die Person hat sich hier schon selbst eingeschätzt
      await tx.insert(schema.skillCvSuggestions).values({ workspaceId, userId, entryId: w.entryId, ...values });
      created++;
    } else if (cur.status === "OPEN") await tx.update(schema.skillCvSuggestions).set(values).where(eq(schema.skillCvSuggestions.id, cur.id));
  }
  if (replaceOpen) {
    const keep = new Set(wanted.map((w) => w.entryId));
    const drop = existing.filter((s) => s.status === "OPEN" && !keep.has(s.entryId)).map((s) => s.id);
    if (drop.length) await tx.delete(schema.skillCvSuggestions).where(inArray(schema.skillCvSuggestions.id, drop));
  }
  return created;
}

/**
 * Entwurf übernehmen: Vorschläge anlegen. Ein erneuter Upload ersetzt nur offene Vorschläge; abgegebene Einschätzungen,
 * angenommene und verworfene Vorschläge bleiben. Handzuordnungen gehen der Geschäftsführung als Vorschlag für die
 * Zuordnungstabelle zu. Das Recht wird hier – beim Speichern – erneut geprüft.
 */
export async function applyCv(actor: Actor, uploadId: string, confirmName: boolean): Promise<{ userId: string; vorschlaege: number; neu: number }> {
  const up = await loadUpload(actor, uploadId);
  await requirePerson(actor, "person.cvUpload", up.userId);
  if (up.status !== "PREVIEW") throw new ConflictError("Dieser Upload ist bereits übernommen oder zurückgenommen.");
  if (up.nameMismatch && !confirmName) throw new ValidationError("Der Name in der Datei weicht vom Namen der Person ab. Bitte ausdrücklich bestätigen, dass die Datei zu dieser Person gehört.");
  const [rows, entries, map] = await Promise.all([
    db.query.skillCvTerms.findMany({ where: and(eq(schema.skillCvTerms.uploadId, up.id), eq(schema.skillCvTerms.workspaceId, actor.workspaceId)) }),
    entriesOf(actor.workspaceId),
    mapOf(actor.workspaceId),
  ]);
  const wanted = buildSuggestions(rows.map(asTerm), entries, map);
  const neu = await db.transaction(async (tx) => {
    const created = await writeSuggestions(tx, actor.workspaceId, up.userId, wanted, true);
    // nur die Begriffe des jüngsten übernommenen Uploads bleiben stehen; ältere gelten als ersetzt und lassen sich nicht mehr zurücknehmen
    const older = await tx.query.skillCvUploads.findMany({ where: and(eq(schema.skillCvUploads.userId, up.userId), eq(schema.skillCvUploads.workspaceId, actor.workspaceId), ne(schema.skillCvUploads.id, up.id)), columns: { id: true } });
    if (older.length) {
      await tx.delete(schema.skillCvTerms).where(inArray(schema.skillCvTerms.uploadId, older.map((o) => o.id)));
      await tx.update(schema.skillCvUploads).set({ status: "SUPERSEDED" }).where(and(inArray(schema.skillCvUploads.id, older.map((o) => o.id)), eq(schema.skillCvUploads.status, "APPLIED")));
    }
    for (const r of rows) {
      if (!r.choice || r.choice === "-" || r.source === "ABGELEITET" || map.has(r.term)) continue;
      await tx.insert(schema.skillTermMap).values({ workspaceId: actor.workspaceId, term: r.term, label: r.label, kind: "PROPOSED", entryCodes: [r.choice], decidedBy: actor.userId }).onConflictDoNothing();
    }
    await tx.update(schema.skillCvUploads).set({ status: "APPLIED", appliedAt: new Date() }).where(eq(schema.skillCvUploads.id, up.id));
    await recordAudit(tx, actor, "skills.cv_applied", "USER", up.userId, { vorschlaege: wanted.length, neu: created });
    return created;
  });
  return { userId: up.userId, vorschlaege: wanted.length, neu };
}

/** Entwurf verwerfen – es bleibt nichts zurück. */
export async function discardCv(actor: Actor, uploadId: string): Promise<string> {
  const up = await loadUpload(actor, uploadId);
  await requirePerson(actor, "person.cvUpload", up.userId);
  if (up.status !== "PREVIEW") throw new ConflictError("Nur ein noch nicht übernommener Upload lässt sich verwerfen.");
  await db.delete(schema.skillCvUploads).where(eq(schema.skillCvUploads.id, up.id));
  return up.userId;
}

/** Übernommenen Upload als Ganzes zurücknehmen – nur solange die Person noch keinen Vorschlag daraus entschieden hat. */
export async function revokeCv(actor: Actor, uploadId: string): Promise<string> {
  const up = await loadUpload(actor, uploadId);
  await requirePerson(actor, "person.cvUpload", up.userId);
  if (up.status !== "APPLIED") throw new ConflictError("Nur ein übernommener Upload lässt sich zurücknehmen.");
  const sugg = await db.query.skillCvSuggestions.findMany({ where: and(eq(schema.skillCvSuggestions.userId, up.userId), eq(schema.skillCvSuggestions.workspaceId, actor.workspaceId)) });
  if (sugg.some((s) => s.status !== "OPEN" && s.decidedAt && up.appliedAt && s.decidedAt >= up.appliedAt)) throw new ConflictError("Die Person hat bereits Vorschläge aus diesem Upload bearbeitet – er lässt sich nicht mehr als Ganzes zurücknehmen.");
  await db.transaction(async (tx) => {
    await tx.delete(schema.skillCvSuggestions).where(and(eq(schema.skillCvSuggestions.userId, up.userId), eq(schema.skillCvSuggestions.workspaceId, actor.workspaceId), eq(schema.skillCvSuggestions.status, "OPEN")));
    await tx.delete(schema.skillCvTerms).where(eq(schema.skillCvTerms.uploadId, up.id));
    await tx.update(schema.skillCvUploads).set({ status: "REVOKED" }).where(eq(schema.skillCvUploads.id, up.id));
    await recordAudit(tx, actor, "skills.cv_revoked", "USER", up.userId, {});
  });
  return up.userId;
}

/**
 * Alles aus dem CV einer Person entfernen – Uploads, Begriffe und alle Vorschläge, auch entschiedene – und die Bindung
 * der CV-Kennung lösen. Für den Fall, dass eine falsche Datei übernommen wurde. Nur die Geschäftsführung; abgegebene
 * Selbsteinschätzungen und Bestätigungen bleiben.
 */
export async function resetCv(actor: Actor, userId: string): Promise<void> {
  await requirePerson(actor, "person.cvUpload", userId);
  if (!hasRole(actor, "CEO")) throw new ForbiddenError("Alles aus dem CV einer Person entfernt nur die Geschäftsführung.");
  await db.transaction(async (tx) => {
    await tx.delete(schema.skillCvSuggestions).where(and(eq(schema.skillCvSuggestions.userId, userId), eq(schema.skillCvSuggestions.workspaceId, actor.workspaceId)));
    await tx.delete(schema.skillCvUploads).where(and(eq(schema.skillCvUploads.userId, userId), eq(schema.skillCvUploads.workspaceId, actor.workspaceId)));
    await recordAudit(tx, actor, "skills.cv_reset", "USER", userId, {});
  });
}

export type CvOverview = {
  canUpload: boolean;
  uploads: { id: string; fileName: string; status: string; at: Date; by: string; mine: boolean; viaAi: boolean }[];
  open: number;
  accepted: number;
  rejected: number;
  /** Begriffe ohne Katalogeintrag – „Stichworte aus dem CV“, ohne Stufe, gehen nie an die Academy */
  keywords: string[];
};

/** Was die Person, ihre Teamleitung und die Geschäftsführung zum CV sehen: wer wann hochgeladen hat, Stand der Vorschläge, Stichworte. */
export async function cvOverview(actor: Actor, userId: string): Promise<CvOverview> {
  const relation = await requirePerson(actor, "person.view", userId);
  const ws = actor.workspaceId;
  const [ups, sugg, entries, map] = await Promise.all([
    db.query.skillCvUploads.findMany({ where: and(eq(schema.skillCvUploads.userId, userId), eq(schema.skillCvUploads.workspaceId, ws)), orderBy: desc(schema.skillCvUploads.uploadedAt) }),
    db.query.skillCvSuggestions.findMany({ where: and(eq(schema.skillCvSuggestions.userId, userId), eq(schema.skillCvSuggestions.workspaceId, ws)), columns: { status: true } }),
    entriesOf(ws),
    mapOf(ws),
  ]);
  const canUpload = relationAllows(relation, "person.cvUpload", hasRole(actor, "CEO"));
  const shown = ups.filter((u) => u.status !== "PREVIEW" || canUpload);
  const names = shown.length ? await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, ws), inArray(schema.users.id, [...new Set(shown.map((u) => u.uploadedBy))])), columns: { id: true, displayName: true } }) : [];
  const applied = ups.find((u) => u.status === "APPLIED");
  // gezeigt wird jeder Upload – auch ersetzte und zurückgenommene: Die Person sieht, wer wann eine Datei über sie hochgeladen hat
  const terms = applied ? await db.query.skillCvTerms.findMany({ where: and(eq(schema.skillCvTerms.uploadId, applied.id), eq(schema.skillCvTerms.workspaceId, ws)) }) : [];
  const keywords = terms.filter((t) => t.source !== "SPRACHE" && t.source !== "ABGELEITET" && !matchTerm(asTerm(t), t.choice, entries, map).entries.length).map((t) => t.label).sort((a, b) => a.localeCompare(b, "de"));
  const n = (st: string) => sugg.filter((s) => s.status === st).length;
  return { canUpload, uploads: shown.map((u) => ({ id: u.id, fileName: u.fileName, status: u.status, at: u.uploadedAt, by: names.find((x) => x.id === u.uploadedBy)?.displayName ?? "?", mine: u.uploadedBy === actor.userId, viaAi: u.viaAi })), open: n("OPEN"), accepted: n("ACCEPTED"), rejected: n("REJECTED"), keywords };
}

/** Tageslauf: nicht übernommene Entwürfe, die älter als ein Tag sind, löschen. */
export async function purgeStalePreviews(now: Date = new Date()): Promise<number> {
  const gone = await db.delete(schema.skillCvUploads).where(and(eq(schema.skillCvUploads.status, "PREVIEW"), lt(schema.skillCvUploads.uploadedAt, new Date(now.getTime() - 24 * 3600_000)))).returning({ id: schema.skillCvUploads.id });
  return gone.length;
}

/**
 * Nachziehen: Ändert sich die Zuordnungstabelle oder der Katalog, werden die offenen Vorschläge aus den gespeicherten
 * Begriffen neu abgeleitet – niemand lädt erneut hoch. Neue kommen hinzu, offene ohne Deckung (etwa nach einer
 * korrigierten Zuordnung) fallen weg; Entschiedenes bleibt, Verworfenes kommt nicht wieder. Rückgabe: Personen mit
 * neuen Vorschlägen.
 */
export async function rederiveSuggestions(workspaceId: string): Promise<string[]> {
  const ups = await db.query.skillCvUploads.findMany({ where: and(eq(schema.skillCvUploads.workspaceId, workspaceId), eq(schema.skillCvUploads.status, "APPLIED")), columns: { id: true, userId: true } });
  if (!ups.length) return [];
  const [terms, entries, map, active] = await Promise.all([
    db.query.skillCvTerms.findMany({ where: and(eq(schema.skillCvTerms.workspaceId, workspaceId), inArray(schema.skillCvTerms.uploadId, ups.map((u) => u.id))) }),
    entriesOf(workspaceId),
    mapOf(workspaceId),
    db.query.users.findMany({ where: and(eq(schema.users.workspaceId, workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true } }),
  ]);
  const alive = new Set(active.map((u) => u.id));
  const touched: string[] = [];
  for (const userId of new Set(ups.map((u) => u.userId))) {
    if (!alive.has(userId)) continue;
    const wanted = buildSuggestions(terms.filter((t) => t.userId === userId).map(asTerm), entries, map);
    const created = await db.transaction((tx) => writeSuggestions(tx, workspaceId, userId, wanted, true));
    if (created) touched.push(userId);
  }
  return touched;
}

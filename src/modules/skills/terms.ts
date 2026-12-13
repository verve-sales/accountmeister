import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/identity/actor";
import { matchTerm, normalizeTerm, cleanLabel, type CvSource, type EntryLite, type MapRow } from "./cv";
import { rederiveSuggestions } from "./cvimport";
import { requireArea } from "./policy";
import { STANDARD_TERM_MAP } from "./standard-terms";

/**
 * e172 Begriffe ohne Katalogeintrag. Nicht jeder CV-Begriff wird ein Katalogeintrag: Die Geschäftsführung sortiert jeden
 * Begriff einmal – Zuordnung zu vorhandenen Einträgen (andere Schreibweise oder Produkt unter einem allgemeinen
 * Eintrag), Katalogwunsch an die Academy oder Stichwort. Die Entscheidung gilt dauerhaft. Unsortierte Begriffe zeigt
 * die Liste erst, wenn sie bei mindestens drei Personen vorkommen – ein Begriff bei einer Person wäre eine Personenangabe.
 */

export const TERM_MIN_PERSONS = 3;
export const TERM_KINDS = ["MAP", "WISH", "KEYWORD"] as const;
export type TermKind = (typeof TERM_KINDS)[number];
export const TERM_KIND_LABEL: Record<string, string> = { MAP: "zugeordnet", WISH: "Katalogwunsch an die Academy", KEYWORD: "bleibt Stichwort", PROPOSED: "Vorschlag einer Teamleitung" };

type Counted = { term: string; label: string; persons: number };

/** Begriffe aller übernommenen CVs je Begriff mit der Zahl der Personen (ohne Sprachen) – und was davon keinen Treffer hat. */
async function countTerms(workspaceId: string): Promise<{ all: Map<string, Counted>; unmatched: Counted[]; entries: EntryLite[]; map: Map<string, MapRow & { label: string; id: string }> }> {
  const ups = await db.query.skillCvUploads.findMany({ where: and(eq(schema.skillCvUploads.workspaceId, workspaceId), eq(schema.skillCvUploads.status, "APPLIED")), columns: { id: true } });
  const [terms, entries, rows] = await Promise.all([
    ups.length ? db.query.skillCvTerms.findMany({ where: and(eq(schema.skillCvTerms.workspaceId, workspaceId), inArray(schema.skillCvTerms.uploadId, ups.map((u) => u.id))) }) : [],
    db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, workspaceId), columns: { id: true, code: true, name: true, area: true, scale: true, status: true } }),
    db.query.skillTermMap.findMany({ where: eq(schema.skillTermMap.workspaceId, workspaceId) }),
  ]);
  const map = new Map(rows.map((r) => [r.term, r]));
  const users = new Map<string, Set<string>>();
  const labels = new Map<string, string>();
  const open = new Set<string>();
  for (const t of terms) {
    if (t.source === "SPRACHE" || t.source === "ABGELEITET") continue;
    users.set(t.term, (users.get(t.term) ?? new Set()).add(t.userId));
    if (!labels.has(t.term)) labels.set(t.term, t.label);
    const m = matchTerm({ term: t.term, source: t.source as CvSource }, null, entries, map);
    if (m.via === "NONE") open.add(t.term);
  }
  const all = new Map([...users].map(([term, set]) => [term, { term, label: labels.get(term)!, persons: set.size }]));
  const unmatched = [...open].map((t) => all.get(t)!).sort((a, b) => b.persons - a.persons || a.label.localeCompare(b.label, "de"));
  return { all, unmatched, entries, map };
}

export type TermBacklog = {
  /** unsortierte Begriffe, die bei mindestens drei Personen vorkommen */
  open: Counted[];
  /** Zahl der unsortierten Begriffe, die seltener vorkommen (werden nicht einzeln gezeigt) */
  rare: number;
  proposals: { term: string; label: string; entries: { code: string; name: string }[] }[];
  decided: { term: string; label: string; kind: string; entries: { code: string; name: string }[] }[];
  options: { code: string; name: string }[];
};

/** Liste für die Geschäftsführung: was zu sortieren ist, was Teamleitungen vorschlagen, was entschieden ist. */
export async function termBacklog(actor: Actor): Promise<TermBacklog> {
  await requireArea(actor, "terms.manage");
  const c = await countTerms(actor.workspaceId);
  const byCode = new Map(c.entries.map((e) => [e.code, e]));
  const named = (codes: string[]) => codes.flatMap((code) => (byCode.get(code) ? [{ code, name: byCode.get(code)!.name }] : []));
  const rows = [...c.map.values()];
  const proposed = new Set(rows.filter((r) => r.kind === "PROPOSED").map((r) => r.term));
  const visible = c.unmatched.filter((t) => !proposed.has(t.term));
  return {
    open: visible.filter((t) => t.persons >= TERM_MIN_PERSONS),
    rare: visible.filter((t) => t.persons < TERM_MIN_PERSONS).length,
    proposals: rows.filter((r) => r.kind === "PROPOSED").map((r) => ({ term: r.term, label: r.label, entries: named(r.entryCodes) })).sort((a, b) => a.label.localeCompare(b.label, "de")),
    decided: rows.filter((r) => r.kind !== "PROPOSED").map((r) => ({ term: r.term, label: r.label, kind: r.kind, entries: named(r.entryCodes) })).sort((a, b) => a.kind.localeCompare(b.kind) || a.label.localeCompare(b.label, "de")),
    options: c.entries.filter((e) => e.status === "VALID").sort((a, b) => a.name.localeCompare(b.name, "de")).map((e) => ({ code: e.code, name: e.name })),
  };
}

/**
 * Einen Begriff sortieren. MAP verlangt mindestens einen gültigen Katalogeintrag. Danach werden aus den gespeicherten
 * Begriffen neue Vorschläge abgeleitet. Rückgabe: Personen mit neuen Vorschlägen (zum Benachrichtigen).
 */
export async function decideTerm(actor: Actor, rawTerm: string, kind: string, entryCodes: string[] = []): Promise<string[]> {
  await requireArea(actor, "terms.manage");
  const term = normalizeTerm(rawTerm);
  if (!term || term.length > 120) throw new ValidationError("Bitte einen Begriff angeben (höchstens 120 Zeichen).");
  if (!(TERM_KINDS as readonly string[]).includes(kind)) throw new ValidationError("Unbekannte Entscheidung.");
  let codes: string[] = [];
  if (kind === "MAP") {
    codes = [...new Set(entryCodes.map((c) => c.trim()).filter(Boolean))];
    if (!codes.length || codes.length > 5) throw new ValidationError("Für eine Zuordnung bitte ein bis fünf Katalogeinträge wählen.");
    const found = await db.query.skillEntries.findMany({ where: and(eq(schema.skillEntries.workspaceId, actor.workspaceId), inArray(schema.skillEntries.code, codes)), columns: { code: true, status: true } });
    if (found.length !== codes.length || found.some((e) => e.status !== "VALID")) throw new ValidationError("Zugeordnet wird nur auf gültige Katalogeinträge.");
  }
  const label = cleanLabel(rawTerm).slice(0, 120);
  await db.transaction(async (tx) => {
    await tx
      .insert(schema.skillTermMap)
      .values({ workspaceId: actor.workspaceId, term, label, kind, entryCodes: codes, decidedBy: actor.userId })
      .onConflictDoUpdate({ target: [schema.skillTermMap.workspaceId, schema.skillTermMap.term], set: { kind, entryCodes: codes, decidedBy: actor.userId, decidedAt: new Date() } });
    await recordAudit(tx, actor, "skills.term_decided", "WORKSPACE", actor.workspaceId, { begriff: term, entscheidung: kind, eintraege: codes });
  });
  return rederiveSuggestions(actor.workspaceId);
}

/** Entscheidung (oder Vorschlag einer Teamleitung) zurücknehmen – der Begriff gilt wieder als unsortiert; offene Vorschläge, die nur an ihr hingen, fallen weg. */
export async function undecideTerm(actor: Actor, rawTerm: string): Promise<void> {
  await requireArea(actor, "terms.manage");
  const term = normalizeTerm(rawTerm);
  const gone = await db.delete(schema.skillTermMap).where(and(eq(schema.skillTermMap.workspaceId, actor.workspaceId), eq(schema.skillTermMap.term, term))).returning({ id: schema.skillTermMap.id });
  if (!gone.length) throw new NotFoundError("Begriff");
  await recordAudit(db, actor, "skills.term_undecided", "WORKSPACE", actor.workspaceId, { begriff: term });
  await rederiveSuggestions(actor.workspaceId);
}

/** Katalogwünsche für die Runde mit der Academy – Begriff und Häufigkeit, ohne Personen. Unter drei Personen steht „unter 3“. */
export async function wishList(actor: Actor): Promise<{ label: string; persons: string }[]> {
  await requireArea(actor, "terms.manage");
  const c = await countTerms(actor.workspaceId);
  return [...c.map.values()]
    .filter((r) => r.kind === "WISH")
    .map((r) => ({ label: r.label, n: c.all.get(r.term)?.persons ?? 0 }))
    .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, "de"))
    .map((r) => ({ label: r.label, persons: r.n >= TERM_MIN_PERSONS ? String(r.n) : `unter ${TERM_MIN_PERSONS}` }));
}

/** Startbestand der Zuordnungstabelle laden – nur Zeilen, die es noch nicht gibt und deren Einträge gültig sind. */
export async function seedStandardTerms(actor: Actor): Promise<{ angelegt: number; vorhanden: number; ohneEintrag: number; betroffene: string[] }> {
  await requireArea(actor, "terms.manage");
  const ws = actor.workspaceId;
  const [entries, rows] = await Promise.all([
    db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, ws), columns: { code: true, status: true } }),
    db.query.skillTermMap.findMany({ where: eq(schema.skillTermMap.workspaceId, ws), columns: { term: true, kind: true } }),
  ]);
  const valid = new Set(entries.filter((e) => e.status === "VALID").map((e) => e.code));
  const have = new Set(rows.filter((r) => r.kind !== "PROPOSED").map((r) => r.term));
  const out = { angelegt: 0, vorhanden: 0, ohneEintrag: 0 };
  for (const s of STANDARD_TERM_MAP) {
    if (have.has(s.term)) out.vorhanden++;
    else if (!s.entryCodes.every((c) => valid.has(c))) out.ohneEintrag++;
    else {
      await db
        .insert(schema.skillTermMap)
        .values({ workspaceId: ws, term: s.term, label: s.term, kind: "MAP", entryCodes: s.entryCodes, decidedBy: actor.userId })
        .onConflictDoUpdate({ target: [schema.skillTermMap.workspaceId, schema.skillTermMap.term], set: { kind: "MAP", entryCodes: s.entryCodes, decidedBy: actor.userId, decidedAt: new Date() } });
      out.angelegt++;
    }
  }
  await recordAudit(db, actor, "skills.terms_seeded", "WORKSPACE", ws, out);
  return { ...out, betroffene: out.angelegt ? await rederiveSuggestions(ws) : [] };
}

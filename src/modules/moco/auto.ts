import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { loadActor, type Actor } from "@/modules/identity/actor";
import type { MocoClient } from "./client";
import { applyImport, buildImportPreview, type ImportDecisions, type ImportItem, type ItemFlags } from "./import";

/**
 * e93: Automatische Übernahme im Tagesabgleich – nur Eindeutiges:
 * - Teams: bereits verknüpft oder neu (nicht per Namensähnlichkeit),
 * - Personen: über Moco-ID oder E-Mail erkannt, oder neu (nie per Namenstreffer),
 * - Einsätze: neue aktive Zuweisung an einem Projekt, dessen Kunde und Projekt schon verknüpft sind, Person eindeutig,
 *   und beim Kunden läuft kein anderer Einsatz derselben Person.
 * Alles andere wird übersprungen, ohne es als „ignoriert“ zu merken – es bleibt Hinweis und erscheint in der Prüfliste.
 */
const SAFE_PERSON = new Set(["bereits verknüpft", "Treffer über E-Mail", "neu im Freelancer-Pool", "neuer Zugang (Rolle Kontaktpate)"]);

async function systemActor(workspaceId: string): Promise<Actor | null> {
  const ceo = await db.query.roleAssignments.findFirst({ where: and(eq(schema.roleAssignments.workspaceId, workspaceId), eq(schema.roleAssignments.role, "CEO")) });
  const a = ceo ? await loadActor(ceo.userId) : null;
  return a && a.roles.has("CEO") ? a : null;
}

export function safeDecisions(items: (ImportItem & ItemFlags)[], sameAccountEngagements: (personKey: string, accountId: string | null) => boolean): { decisions: ImportDecisions; safe: string[] } {
  const decisions: ImportDecisions = {};
  const safe: string[] = [];
  const ok = new Set<string>();
  const skip = (k: string) => { decisions[k] = { action: "SKIP" }; };
  for (const it of items) {
    let good = false;
    if (it.unchanged) good = true;
    else if (it.ignored) good = false;
    else if (it.type === "PERSON") good = SAFE_PERSON.has(it.note) && it.proposal !== "SKIP";
    else if (it.type === "TEAM") good = it.proposal === "NEW";
    else if (it.type === "KUNDE" || it.type === "SETUP") good = it.note === "bereits verknüpft";
    if (it.type !== "EINSATZ") {
      if (good) ok.add(it.key);
      else skip(it.key);
      if (good && !it.unchanged) safe.push(it.key);
    }
  }
  for (const it of items) {
    if (it.type !== "EINSATZ") continue;
    if (it.unchanged) continue;
    const kunde = items.find((x) => x.type === "KUNDE" && x.mocoId === it.companyMocoId);
    const person = items.find((x) => x.type === "PERSON" && x.mocoId === it.personMocoId);
    const good = !it.ignored && it.proposal === "NEW" && it.note === "neuer Einsatz (aktiv)" && !!kunde && ok.has(kunde.key) && ok.has(it.setupKey) && !!person && ok.has(person.key) && !sameAccountEngagements(`${it.personKind}:${person.targetId ?? ""}`, kunde.targetId);
    if (good) safe.push(it.key);
    else skip(it.key);
  }
  return { decisions, safe };
}

export async function autoImport(workspaceId: string, client?: MocoClient): Promise<{ uebernommen: number; fehler: number }> {
  const actor = await systemActor(workspaceId);
  if (!actor) return { uebernommen: 0, fehler: 0 };
  const imp = client ? await buildImportPreview(actor, client) : await buildImportPreview(actor);
  const items = imp.items as (ImportItem & ItemFlags)[];
  // laufende Einsätze je Person und Kunde (für „beim Kunden läuft schon ein Einsatz derselben Person“)
  const personIds = items.filter((x) => x.type === "PERSON" && x.targetId).map((x) => x.targetId!);
  const engs = personIds.length ? await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, workspaceId), inArray(schema.engagements.status, ["VORBEREITUNG", "GEPLANT", "AKTIV", "PAUSIERT", "ENDET"])), columns: { accountId: true, internalUserId: true, freelancerId: true } }) : [];
  const busy = (key: string, accountId: string | null) => {
    const [kind, id] = key.split(":");
    if (!id) return false; // Person neu → hat noch keinen Einsatz
    return engs.some((e) => e.accountId === accountId && (kind === "FREELANCER" ? e.freelancerId === id : e.internalUserId === id));
  };
  const { decisions, safe } = safeDecisions(items, busy);
  if (!safe.length) {
    await db.delete(schema.mocoImports).where(eq(schema.mocoImports.id, imp.id));
    return { uebernommen: 0, fehler: 0 };
  }
  await db.update(schema.mocoImports).set({ summary: `Automatisch (Tagesabgleich): ${safe.length} eindeutige Übernahme(n) – ${imp.summary ?? ""}`.slice(0, 1000) }).where(eq(schema.mocoImports.id, imp.id));
  const res = await applyImport(actor, imp.id, decisions, { auto: true });
  return { uebernommen: safe.length - res.errors.filter((x) => safe.includes(x.key)).length, fehler: res.errors.length };
}

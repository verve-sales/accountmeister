import { and, eq, inArray, isNull } from "drizzle-orm";
import { recordAudit } from "@/modules/audit/audit";
import { db, schema } from "@/db/client";
import { loadActor, type Actor } from "@/modules/identity/actor";
import type { MocoClient } from "./client";
import { applyImport, buildImportPreview, type ImportDecisions, type ImportItem, type ItemFlags } from "./import";
import { RUNNING } from "@/modules/kennzahlen/regeln";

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
  const engs = personIds.length ? await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, workspaceId), inArray(schema.engagements.status, [...RUNNING])), columns: { accountId: true, internalUserId: true, freelancerId: true } }) : [];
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

const normCo = (n: string) => n.toLocaleLowerCase("de").replace(/\(.*?\)/g, " ").replace(/\b(gmbh|ag|eg|se|kg|mbh|co|e\.?v\.?)\b/g, " ").replace(/[^a-z0-9äöüß]+/g, " ").trim();

/**
 * e97: Kunden ohne Moco-Verknüpfung mit der Moco-Firma verknüpfen, wenn es genau eine gleichnamige gibt (Rechtsform
 * zählt nicht) und keine andere Kundenakte schon auf sie zeigt. Nur verknüpfen – in Moco wird nichts geändert.
 */
export async function linkCompanies(workspaceId: string, client: import("./client").MocoClient): Promise<number> {
  const actor = await systemActor(workspaceId);
  if (!actor) return 0;
  const accounts = await db.query.accounts.findMany({ where: eq(schema.accounts.workspaceId, workspaceId), columns: { id: true, name: true, mocoCompanyId: true, status: true } });
  const open = accounts.filter((a) => !a.mocoCompanyId && a.status !== "ARCHIVED");
  if (!open.length) return 0;
  const taken = new Set(accounts.map((a) => a.mocoCompanyId).filter((x): x is number => x != null));
  const companies = (await client.companies({ type: "customer" })).filter((c) => c.active !== false);
  const byName = new Map<string, typeof companies>();
  for (const c of companies) byName.set(normCo(c.name), [...(byName.get(normCo(c.name)) ?? []), c]);
  const amByName = new Map<string, number>();
  for (const a of open) amByName.set(normCo(a.name), (amByName.get(normCo(a.name)) ?? 0) + 1);
  let n = 0;
  for (const a of open) {
    const key = normCo(a.name);
    const hits = byName.get(key) ?? [];
    if (!key || hits.length !== 1 || amByName.get(key) !== 1 || taken.has(hits[0]!.id)) continue;
    const [u] = await db.update(schema.accounts).set({ mocoCompanyId: hits[0]!.id, updatedAt: new Date() }).where(and(eq(schema.accounts.id, a.id), isNull(schema.accounts.mocoCompanyId))).returning({ id: schema.accounts.id });
    if (!u) continue;
    taken.add(hits[0]!.id);
    await recordAudit(db, actor, "account.updated", "ACCOUNT", a.id, { mocoCompanyId: hits[0]!.id, quelle: "Tagesabgleich (gleicher Name)" });
    n++;
  }
  return n;
}

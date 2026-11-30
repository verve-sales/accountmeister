import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import { hasRole, type Actor } from "@/modules/identity/actor";

/**
 * e104 – Etappe A des Strang-Konzepts: Stränge anlegen und den Bestand zuordnen.
 *
 * Ein Strang = Person (intern oder Freelancer) × Konzern (oberster Kunde über parent_account_id). Die bestehenden
 * Tabellen bleiben die Abschnitte: Einsätze, Kandidaturen (Vormerkung/Vorstellung) und Vorgänge aus Angebot & Bestellung
 * zeigen über strand_id auf ihren Strang.
 *
 * Regeln der Überführung:
 *  - je Person und Konzern ein Strang;
 *  - ein zweiter Strang nur für einen Einsatz, der sich mit dem ersten über mehr als einen Monat überschneidet UND als
 *    gewollt parallel erkennbar ist (bestätigt „keine Dublette“, eigene Bestellnummer oder eigenes Moco-Projekt);
 *  - überschneidet er sich ohne diese Bestätigung, ist der Fall unklar: er bleibt im ersten Strang und erscheint in der
 *    Liste der unklaren Fälle (Bereinigung);
 *  - Vorgänge und Kandidaturen folgen ihrem Einsatz, sonst dem ersten Strang;
 *  - nur leere strand_id werden gesetzt: die Überführung lässt sich gefahrlos wiederholen (täglich für Neues).
 */

const CLOSED_CASE = ["ABGESAGT", "STORNIERT"];
const OPEN_CAND = ["IDENTIFIZIERT", "KONTAKT", "QUALIFIZIERT", "VORGESCHLAGEN", "FREIGEGEBEN", "VORGESTELLT", "INTERVIEW", "AUSGEWAEHLT"];
const DAY = 86400000;

type Eng = typeof schema.engagements.$inferSelect;
type Case = typeof schema.orderCases.$inferSelect;
type Cand = typeof schema.candidacies.$inferSelect;

export type PlannedLane = { strandId: string | null; parallel: boolean; engagements: Eng[]; cases: Case[]; candidacies: Cand[] };
export type PlannedStrand = { key: string; groupAccountId: string; groupName: string; freelancerId: string | null; internalUserId: string | null; person: string; lanes: PlannedLane[] };
export type UnclearCase = { key: string; person: string; groupName: string; reason: string; engagements: { id: string; title: string; account: string; start: string | null; end: string | null }[] };
export type StrandPlan = { strands: PlannedStrand[]; unclear: UnclearCase[]; counts: { strands: number; neu: number; parallel: number; einsaetze: number; vorgaenge: number; kandidaturen: number; offen: number } };

export function canManageStrands(actor: Actor): boolean {
  return hasRole(actor, "CEO") || actor.roles.has("ADMIN") || actor.roles.has("SALES_OPS");
}

/** oberster Kunde des Konzerns; Kreise im Baum werden abgebrochen */
export function groupRoot(parents: Map<string, string | null>, id: string): string {
  let cur = id;
  const seen = new Set<string>();
  while (parents.get(cur) && !seen.has(cur)) {
    seen.add(cur);
    cur = parents.get(cur)!;
  }
  return cur;
}

const startOf = (e: Eng) => e.actualStart ?? e.plannedStart ?? "0000-01-01";
const endOf = (e: Eng) => e.actualEnd ?? e.plannedEnd ?? "9999-12-31";
const overlapDays = (a: Eng, b: Eng) => {
  const s = Math.max(Date.parse(startOf(a)), Date.parse(startOf(b)));
  const e = Math.min(Date.parse(endOf(a)), Date.parse(endOf(b)));
  return Number.isFinite(s) && Number.isFinite(e) ? (e - s) / DAY : 0;
};

export async function planStrands(workspaceId: string): Promise<StrandPlan> {
  const [accounts, engs, cases, cands, existing, users, fls, ws] = await Promise.all([
    db.query.accounts.findMany({ where: eq(schema.accounts.workspaceId, workspaceId), columns: { id: true, name: true, parentAccountId: true } }),
    db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, workspaceId), notInArray(schema.engagements.status, ["ABGEBROCHEN"])) }),
    db.query.orderCases.findMany({ where: and(eq(schema.orderCases.workspaceId, workspaceId), notInArray(schema.orderCases.status, CLOSED_CASE)) }),
    db.query.candidacies.findMany({ where: and(eq(schema.candidacies.workspaceId, workspaceId), eq(schema.candidacies.isActive, true), inArray(schema.candidacies.status, OPEN_CAND)) }),
    db.query.strands.findMany({ where: eq(schema.strands.workspaceId, workspaceId) }),
    db.query.users.findMany({ where: eq(schema.users.workspaceId, workspaceId), columns: { id: true, displayName: true } }),
    db.query.freelancers.findMany({ where: eq(schema.freelancers.workspaceId, workspaceId), columns: { id: true, displayName: true } }),
    db.query.workspaces.findFirst({ where: eq(schema.workspaces.id, workspaceId), columns: { settings: true } }),
  ]);
  const positions = cands.length ? await db.query.staffingPositions.findMany({ where: inArray(schema.staffingPositions.id, [...new Set(cands.map((c) => c.positionId))]), columns: { id: true, accountId: true } }) : [];
  const posAcc = new Map(positions.map((p) => [p.id, p.accountId]));
  const parents = new Map(accounts.map((a) => [a.id, a.parentAccountId]));
  const accName = new Map(accounts.map((a) => [a.id, a.name]));
  const pName = new Map<string, string>([...users.map((u) => [`u:${u.id}`, u.displayName.replace(/\s*\(.*?\)\s*/g, " ").trim()] as [string, string]), ...fls.map((f) => [`f:${f.id}`, f.displayName] as [string, string])]);
  const notDup = new Set(((ws?.settings ?? {}) as { cleanup?: { notDuplicate?: string[] } }).cleanup?.notDuplicate ?? []);
  const pairConfirmed = (a: Eng, b: Eng) => notDup.has([a.id, b.id].sort().join("|")) || [...notDup].some((k) => k.includes(a.id) && k.includes(b.id));
  const person = (r: { freelancerId: string | null; internalUserId: string | null }) => (r.freelancerId ? `f:${r.freelancerId}` : r.internalUserId ? `u:${r.internalUserId}` : null);
  const keyOf = (accountId: string | null | undefined, p: string | null) => (accountId && p ? `${groupRoot(parents, accountId)}|${p}` : null);
  const engById = new Map(engs.map((e) => [e.id, e]));
  const engByCand = new Map(engs.map((e) => [e.candidacyId, e]));

  const byKey = new Map<string, { engs: Eng[]; cases: Case[]; cands: Cand[] }>();
  const bucket = (k: string) => byKey.get(k) ?? (byKey.set(k, { engs: [], cases: [], cands: [] }), byKey.get(k)!);
  for (const e of engs) { const k = keyOf(e.accountId, person(e)); if (k) bucket(k).engs.push(e); }
  for (const c of cases) {
    const eng = c.engagementId ? engById.get(c.engagementId) : null;
    const k = eng ? keyOf(eng.accountId, person(eng)) : keyOf(c.endCustomerAccountId ?? c.partnerAccountId, person(c));
    if (k) bucket(k).cases.push(c);
  }
  for (const c of cands) { const k = keyOf(posAcc.get(c.positionId), person(c)); if (k) bucket(k).cands.push(c); }

  const out: StrandPlan = { strands: [], unclear: [], counts: { strands: 0, neu: 0, parallel: 0, einsaetze: 0, vorgaenge: 0, kandidaturen: 0, offen: 0 } };
  for (const [key, b] of byKey) {
    const [groupAccountId, p] = [key.split("|")[0]!, key.split("|")[1]!];
    const lanes: PlannedLane[] = [];
    const laneOfEng = new Map<string, PlannedLane>();
    const sorted = [...b.engs].sort((x, y) => startOf(x).localeCompare(startOf(y)));
    for (const e of sorted) {
      // schon zugeordnet: zum Strang dieses Einsatzes
      const known = e.strandId ? lanes.find((l) => l.strandId === e.strandId) : null;
      if (known) { known.engagements.push(e); laneOfEng.set(e.id, known); continue; }
      let target: PlannedLane | null = null;
      for (const l of lanes) {
        const clash = l.engagements.find((x) => overlapDays(x, e) > 31);
        if (!clash) { target = target ?? l; continue; }
        const wanted = pairConfirmed(clash, e) || (!!clash.orderReference && !!e.orderReference && clash.orderReference.trim().toLowerCase() !== e.orderReference.trim().toLowerCase()) || (!!clash.mocoProjectId && !!e.mocoProjectId && clash.mocoProjectId !== e.mocoProjectId);
        if (!wanted && !target) {
          target = l;
          out.unclear.push({ key, person: pName.get(p) ?? "?", groupName: accName.get(groupAccountId) ?? "?", reason: "überschneidende Einsätze ohne Bestätigung – Dublette oder gewollt parallel?", engagements: [clash, e].map((x) => ({ id: x.id, title: x.title, account: accName.get(x.accountId) ?? "?", start: x.actualStart ?? x.plannedStart, end: x.actualEnd ?? x.plannedEnd })) });
        }
      }
      if (!target) {
        target = { strandId: e.strandId, parallel: lanes.length > 0, engagements: [], cases: [], candidacies: [] };
        lanes.push(target);
      }
      target.engagements.push(e);
      laneOfEng.set(e.id, target);
    }
    const main = () => lanes[0] ?? (lanes.push({ strandId: null, parallel: false, engagements: [], cases: [], candidacies: [] }), lanes[0]!);
    for (const c of b.cases) (c.engagementId && laneOfEng.get(c.engagementId) ? laneOfEng.get(c.engagementId)! : main()).cases.push(c);
    for (const c of b.cands) { const e = engByCand.get(c.id); (e && laneOfEng.get(e.id) ? laneOfEng.get(e.id)! : main()).candidacies.push(c); }
    // bestehende Stränge wiederverwenden: der Hauptstrang dieser Person im Konzern
    const fid = p.startsWith("f:") ? p.slice(2) : null;
    const uid = p.startsWith("u:") ? p.slice(2) : null;
    const mine = existing.filter((s) => s.groupAccountId === groupAccountId && s.freelancerId === fid && s.internalUserId === uid);
    for (const l of lanes) {
      if (l.strandId) continue;
      const fromRows = [...l.engagements, ...l.cases, ...l.candidacies].map((r) => r.strandId).find(Boolean) ?? null;
      l.strandId = fromRows ?? (!l.parallel ? mine.find((s) => !s.parallelNote)?.id ?? null : null);
    }
    out.strands.push({ key, groupAccountId, groupName: accName.get(groupAccountId) ?? "?", freelancerId: fid, internalUserId: uid, person: pName.get(p) ?? "?", lanes });
  }
  for (const s of out.strands) for (const l of s.lanes) {
    out.counts.strands++;
    if (!l.strandId) out.counts.neu++;
    if (l.parallel) out.counts.parallel++;
    out.counts.einsaetze += l.engagements.filter((e) => !e.strandId).length;
    out.counts.vorgaenge += l.cases.filter((c) => !c.strandId).length;
    out.counts.kandidaturen += l.candidacies.filter((c) => !c.strandId).length;
  }
  out.counts.offen = out.unclear.length;
  out.strands.sort((a, b) => a.groupName.localeCompare(b.groupName, "de") || a.person.localeCompare(b.person, "de"));
  return out;
}

/** Plan ausführen: Stränge anlegen, leere strand_id setzen. Wiederholbar. */
export async function applyStrands(workspaceId: string, actor: Actor | null): Promise<StrandPlan["counts"]> {
  const plan = await planStrands(workspaceId);
  await db.transaction(async (tx) => {
    for (const s of plan.strands) for (const l of s.lanes) {
      let id = l.strandId;
      if (!id) {
        const [row] = await tx.insert(schema.strands).values({ workspaceId, groupAccountId: s.groupAccountId, freelancerId: s.freelancerId, internalUserId: s.internalUserId, parallelNote: l.parallel ? "paralleler Einsatz (bestätigt oder eigene Bestellung)" : null }).returning({ id: schema.strands.id });
        id = row!.id;
      }
      const eIds = l.engagements.filter((e) => !e.strandId).map((e) => e.id);
      const cIds = l.cases.filter((c) => !c.strandId).map((c) => c.id);
      const kIds = l.candidacies.filter((c) => !c.strandId).map((c) => c.id);
      if (eIds.length) await tx.update(schema.engagements).set({ strandId: id }).where(and(inArray(schema.engagements.id, eIds), isNull(schema.engagements.strandId)));
      if (cIds.length) await tx.update(schema.orderCases).set({ strandId: id }).where(and(inArray(schema.orderCases.id, cIds), isNull(schema.orderCases.strandId)));
      if (kIds.length) await tx.update(schema.candidacies).set({ strandId: id }).where(and(inArray(schema.candidacies.id, kIds), isNull(schema.candidacies.strandId)));
    }
    if (actor) await recordAudit(tx, actor, "strands.applied", "WORKSPACE", workspaceId, plan.counts);
  });
  return plan.counts;
}

export async function previewStrands(actor: Actor) {
  if (!canManageStrands(actor)) throw new ForbiddenError("Die Überführung in Stränge steuern Geschäftsführung, Sales Operations und Verwaltung.");
  return planStrands(actor.workspaceId);
}

export async function runStrands(actor: Actor) {
  if (!canManageStrands(actor)) throw new ForbiddenError("Die Überführung in Stränge steuern Geschäftsführung, Sales Operations und Verwaltung.");
  return applyStrands(actor.workspaceId, actor);
}

/** Konzern setzen: dieser Kunde gehört zu `parentId` (leer = eigenständig). Kreise werden abgewiesen. */
export async function setAccountGroup(actor: Actor, accountId: string, parentId: string | null) {
  if (!canManageStrands(actor) && !actor.roles.has("PRINCIPAL")) throw new ForbiddenError("Die Konzernzugehörigkeit setzen Geschäftsführung, Principal, Sales Operations oder Verwaltung.");
  const accounts = await db.query.accounts.findMany({ where: eq(schema.accounts.workspaceId, actor.workspaceId), columns: { id: true, parentAccountId: true, name: true } });
  if (!accounts.some((a) => a.id === accountId)) throw new ValidationError("Kunde nicht gefunden.");
  if (parentId) {
    if (!accounts.some((a) => a.id === parentId)) throw new ValidationError("Konzern-Kunde nicht gefunden.");
    const parents = new Map(accounts.map((a) => [a.id, a.id === accountId ? parentId : a.parentAccountId]));
    let cur: string | null | undefined = parentId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) { if (cur === accountId) break; seen.add(cur); cur = parents.get(cur); }
    if (cur === accountId) throw new ValidationError("Das ergäbe einen Kreis – ein Kunde kann nicht zu seiner eigenen Tochter gehören.");
  }
  await db.update(schema.accounts).set({ parentAccountId: parentId, updatedAt: new Date() }).where(eq(schema.accounts.id, accountId));
  await recordAudit(db, actor, "account.group_set", "ACCOUNT", accountId, { konzern: parentId });
  // Stränge des betroffenen Teilbaums neu bilden (alter und neuer Konzern)
  const before = new Map(accounts.map((a) => [a.id, a.parentAccountId]));
  const after = new Map(accounts.map((a) => [a.id, a.id === accountId ? parentId : a.parentAccountId]));
  const oldRoot = groupRoot(before, accountId), newRoot = groupRoot(after, accountId);
  const affected = accounts.filter((a) => groupRoot(before, a.id) === oldRoot || groupRoot(after, a.id) === newRoot).map((a) => a.id);
  await regroup(actor.workspaceId, affected);
  await applyStrands(actor.workspaceId, actor);
}

/** Zuordnung der Abschnitte dieser Kunden lösen und leere Stränge entfernen – danach bildet applyStrands sie neu. */
async function regroup(workspaceId: string, accountIds: string[]) {
  if (!accountIds.length) return;
  await db.transaction(async (tx) => {
    await tx.update(schema.engagements).set({ strandId: null }).where(and(eq(schema.engagements.workspaceId, workspaceId), inArray(schema.engagements.accountId, accountIds)));
    await tx.update(schema.orderCases).set({ strandId: null }).where(and(eq(schema.orderCases.workspaceId, workspaceId), inArray(schema.orderCases.partnerAccountId, accountIds)));
    await tx.update(schema.orderCases).set({ strandId: null }).where(and(eq(schema.orderCases.workspaceId, workspaceId), inArray(schema.orderCases.endCustomerAccountId, accountIds)));
    const pos = await tx.query.staffingPositions.findMany({ where: inArray(schema.staffingPositions.accountId, accountIds), columns: { id: true } });
    if (pos.length) await tx.update(schema.candidacies).set({ strandId: null }).where(inArray(schema.candidacies.positionId, pos.map((p) => p.id)));
    await tx.execute(sql`delete from strands s where s.workspace_id = ${workspaceId} and not exists (select 1 from engagements e where e.strand_id = s.id) and not exists (select 1 from order_cases c where c.strand_id = s.id) and not exists (select 1 from candidacies k where k.strand_id = s.id)`);
  });
}

/**
 * e106 (Etappe C): nach einem Eingang (Bestellung, Vormerkung, Vorstellung) sofort in den Strang einordnen – aber erst,
 * wenn die Überführung des Bestands freigegeben ist (es gibt schon Stränge). Vorher bildet die Ableitung die Stränge
 * im Speicher, und nichts wird ungefragt gespeichert.
 */
export async function touchStrands(workspaceId: string): Promise<void> {
  const any = await db.query.strands.findFirst({ where: eq(schema.strands.workspaceId, workspaceId), columns: { id: true } });
  if (any) await applyStrands(workspaceId, null);
}

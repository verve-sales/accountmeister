import { freelancerKey } from "@/modules/staffing/dedupe";
import { createHmac, timingSafeEqual } from "node:crypto";
import { engagementLabel } from "@/modules/engagements/label";
import { and, desc, eq, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { getConfig } from "@/lib/config";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/identity/actor";
import { notify } from "@/modules/notifications/service";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { getMocoClient, isFreelancerMocoUser, isIgnoredMocoUser, isInternalMocoCompany, mocoEnabled, type MocoClient, type MocoProject, type MocoTimeClient } from "./client";
import { canRunMocoImport, mocoVkRate } from "./import";
import { RUNNING, STARTED, VOR_AUSLAUF } from "@/modules/kennzahlen/regeln";

/**
 * Laufender Abgleich Moco → Accountmeister (Einbahnstraße). Abweichungen werden nie still übernommen, sondern als
 * Hinweis (moco_hints) an den betroffenen Einsatz gehängt; die zuständige Person bestätigt mit einem Klick.
 * Neue Nutzer kommen automatisch als Kontaktpate, neue Freelancer in den Pool (Entscheidung vom Oktober 2026).
 */

export type HintKind = "ENDE_GEAENDERT" | "PROJEKT_BEENDET" | "CONTRACT_INAKTIV" | "NEUER_CONTRACT" | "NEUES_PROJEKT" | "GRUPPE_GEWECHSELT" | "NUTZER_INAKTIV" | "ENDE_UEBERSCHRITTEN";
export const hintKindLabel: Record<HintKind, string> = {
  ENDE_GEAENDERT: "Projektende in Moco geändert",
  PROJEKT_BEENDET: "Projekt in Moco beendet/archiviert",
  CONTRACT_INAKTIV: "Zuweisung in Moco inaktiv",
  NEUER_CONTRACT: "Neue Zuweisung in Moco",
  NEUES_PROJEKT: "Neues Projekt in Moco",
  GRUPPE_GEWECHSELT: "Projekt in andere Projektgruppe verschoben",
  NUTZER_INAKTIV: "Nutzer in Moco deaktiviert",
  ENDE_UEBERSCHRITTEN: "Geplantes Ende liegt zurück, Einsatz noch aktiv",
};

async function upsertHint(workspaceId: string, h: { subjectType: string; subjectId: string | null; kind: HintKind; title: string; payload: Record<string, unknown>; dedupeKey: string; notifyUserIds?: string[]; link?: string }) {
  const [row] = await db
    .insert(schema.mocoHints)
    .values({ workspaceId, subjectType: h.subjectType, subjectId: h.subjectId, kind: h.kind, title: h.title, payload: h.payload, dedupeKey: h.dedupeKey })
    .onConflictDoNothing()
    .returning({ id: schema.mocoHints.id });
  if (row && h.notifyUserIds?.length) await notify(db, { workspaceId, userIds: h.notifyUserIds, kind: "KOMMENTAR", title: `Moco: ${h.title}`, link: h.link ?? "/moco", dedupeKey: `moco:${h.dedupeKey}` });
  return row ? 1 : 0;
}

async function careUserIds(engagementId: string, bdUserId: string): Promise<string[]> {
  const cares = await db.query.careAssignments.findMany({ where: and(eq(schema.careAssignments.engagementId, engagementId), isNull(schema.careAssignments.toDate)) });
  return [...new Set([bdUserId, ...cares.map((c) => c.userId)])];
}

export type SyncCounts = { projekteGeprueft: number; hinweise: number; neueNutzer: number; neueFreelancer: number; endenUebernommen: number; teamWechsel: number; saetzeKorrigiert?: number };

/**
 * e93: Team und Teamleitung aus Moco nachziehen (Linienorganisation). Fehlt das Team, wird es angelegt. Wechselt die
 * Person das Team, endet die Mitgliedschaft im alten Moco-Team. Eine von Hand gesetzte Leitung bleibt stehen.
 */
async function syncTeamOf(ws: string, userId: string, u: { unit: { id: number; name: string } | null; role: { name: string } | null }, leadRole: string): Promise<number> {
  if (!u.unit) return 0;
  let team = await db.query.teams.findFirst({ where: and(eq(schema.teams.workspaceId, ws), eq(schema.teams.mocoUnitId, u.unit.id)) });
  if (!team) {
    const [t] = await db.insert(schema.teams).values({ workspaceId: ws, key: `moco:${u.unit.id}`, name: u.unit.name, description: "Aus Moco übernommenes Team (Linienorganisation).", mocoUnitId: u.unit.id, isLine: true }).onConflictDoNothing().returning();
    team = t ?? (await db.query.teams.findFirst({ where: and(eq(schema.teams.workspaceId, ws), eq(schema.teams.key, `moco:${u.unit.id}`)) }));
    if (!team) return 0;
  }
  const lead = (u.role?.name ?? "").trim().toLowerCase() === leadRole.trim().toLowerCase();
  let changed = 0;
  const mine = await db.query.teamMembers.findMany({ where: eq(schema.teamMembers.userId, userId) });
  const here = mine.find((m) => m.teamId === team!.id);
  if (!here) {
    await db.insert(schema.teamMembers).values({ teamId: team.id, userId, role: lead ? "LEITUNG" : "MITGLIED" }).onConflictDoNothing();
    changed++;
  } else if (lead && here.role !== "LEITUNG") {
    await db.update(schema.teamMembers).set({ role: "LEITUNG" }).where(and(eq(schema.teamMembers.teamId, team.id), eq(schema.teamMembers.userId, userId)));
    changed++;
  }
  // von Hand gesetzte Leitungen anderer Teams bleiben (eine Teamleitung muss nicht Mitglied im Moco-Team sein)
  const otherMoco = mine.filter((m) => m.teamId !== team!.id && m.role !== "LEITUNG");
  if (otherMoco.length) {
    const mocoTeams = await db.query.teams.findMany({ where: and(eq(schema.teams.workspaceId, ws), inArray(schema.teams.id, otherMoco.map((m) => m.teamId))), columns: { id: true, mocoUnitId: true } });
    for (const t of mocoTeams.filter((x) => x.mocoUnitId != null)) {
      await db.delete(schema.teamMembers).where(and(eq(schema.teamMembers.teamId, t.id), eq(schema.teamMembers.userId, userId)));
      changed++;
    }
  }
  return changed;
}

/** Delta-Abgleich: Projekte (inkl. archivierte, geändert seit `since`) und Nutzer. */
export async function runMocoSync(opts: { since?: string; full?: boolean; client?: MocoClient; workspaceId?: string } = {}): Promise<SyncCounts> {
  const counts: SyncCounts = { projekteGeprueft: 0, hinweise: 0, neueNutzer: 0, neueFreelancer: 0, endenUebernommen: 0, teamWechsel: 0 };
  if (!mocoEnabled()) return counts;
  const client = opts.client ?? getMocoClient();
  const cfg = getConfig();
  const ws = opts.workspaceId ?? (await db.query.workspaces.findFirst())?.id;
  if (!ws) return counts;
  const lastRun = await db.query.jobRuns.findFirst({ where: and(eq(schema.jobRuns.name, "moco-sync"), eq(schema.jobRuns.ok, true)), orderBy: desc(schema.jobRuns.startedAt) });
  const since = opts.full ? undefined : opts.since ?? (lastRun?.startedAt ? lastRun.startedAt.toISOString().slice(0, 10) : undefined);

  // --- Nutzer: neue automatisch nachziehen, deaktivierte als Hinweis ---------------------------------------
  const mUsers = await client.users({ includeArchived: true });
  const users = await db.query.users.findMany({ where: eq(schema.users.workspaceId, ws) });
  const freelancers = await db.query.freelancers.findMany({ where: and(eq(schema.freelancers.workspaceId, ws), isNull(schema.freelancers.mergedIntoId)) });
  const isFreelancerUnit = (u: { unit: { name: string } | null; external: boolean }) => isFreelancerMocoUser(u);
  const systemActor = users.find((u) => u.status === "ACTIVE");
  for (const u of mUsers) {
    if (isIgnoredMocoUser(u)) continue;
    const name = `${u.firstname} ${u.lastname}`.trim();
    if (isFreelancerUnit(u)) {
      if (!u.active) continue;
      const known = freelancers.find((f) => f.mocoUserId === u.id) ?? (u.email ? freelancers.find((f) => (f.email ?? "").toLowerCase() === u.email) : undefined) ?? freelancers.find((f) => !f.mocoUserId && freelancerKey(f.displayName) === freelancerKey(name));
      if (known) {
        if (!known.mocoUserId) await db.update(schema.freelancers).set({ mocoUserId: u.id }).where(eq(schema.freelancers.id, known.id));
        continue;
      }
      if (!systemActor) continue;
      await db.insert(schema.freelancers).values({ workspaceId: ws, displayName: name, email: u.email, mocoUserId: u.id, createdBy: systemActor.id, availabilitySource: "Moco (Sync)" });
      counts.neueFreelancer++;
      continue;
    }
    const known = users.find((x) => x.mocoUserId === u.id) ?? (u.email ? users.find((x) => x.email.toLowerCase() === u.email) : undefined);
    if (!u.active) {
      if (known && known.status === "ACTIVE") counts.hinweise += await upsertHint(ws, { subjectType: "USER", subjectId: known.id, kind: "NUTZER_INAKTIV", title: `${known.displayName} ist in Moco deaktiviert – Zugang prüfen (Verwaltung)`, payload: { mocoUserId: u.id }, dedupeKey: `user-inactive:${u.id}` });
      continue;
    }
    if (known) {
      if (!known.mocoUserId) await db.update(schema.users).set({ mocoUserId: u.id }).where(eq(schema.users.id, known.id));
      counts.teamWechsel += await syncTeamOf(ws, known.id, u, cfg.MOCO_TEAMLEAD_ROLE);
      continue;
    }
    if (!u.email) continue;
    const [created] = await db.insert(schema.users).values({ workspaceId: ws, email: u.email, displayName: name, mocoUserId: u.id }).onConflictDoNothing().returning({ id: schema.users.id });
    if (created) {
      await db.insert(schema.roleAssignments).values({ workspaceId: ws, userId: created.id, role: "ANKER", scope: "WORKSPACE" });
      counts.neueNutzer++;
      // Team-Zugehörigkeit aus Moco (Team wird bei Bedarf angelegt)
      await syncTeamOf(ws, created.id, u, cfg.MOCO_TEAMLEAD_ROLE);
    }
  }

  // --- Aktive Einsätze mit überschrittenem Ende (unabhängig von Moco-Änderungen) --------------------------------
  const today = todayIso();
  // e48d: auch „endet“ mit zurückliegendem Ende – damit sich alles Beendete mit einem Sammelklick abschließen lässt
  const overdueEnd = await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, ws), inArray(schema.engagements.status, [...STARTED])) });
  for (const e of overdueEnd.filter((x) => { const end = x.status === "ENDET" ? x.actualEnd ?? x.plannedEnd : x.plannedEnd; return !!end && end < today; })) {
    const end = e.status === "ENDET" ? e.actualEnd ?? e.plannedEnd : e.plannedEnd;
    counts.hinweise += await upsertHint(ws, { subjectType: "ENGAGEMENT", subjectId: e.id, kind: "ENDE_UEBERSCHRITTEN", title: e.status === "ENDET" ? `${await engagementLabel(db, e)}: beendet zum ${end} – abschließen?` : `${await engagementLabel(db, e)}: geplantes Ende ${end} liegt zurück – beenden oder Ende verlängern?`, payload: { finishDate: end }, dedupeKey: `end-passed:${e.id}:${end}`, notifyUserIds: e.status === "ENDET" ? [] : await careUserIds(e.id, e.bdUserId), link: `/einsaetze/${e.id}` });
  }

  // --- Projekte -----------------------------------------------------------------------------------------------
  const projects = await client.projects({ includeArchived: true, updatedFrom: since });
  const engagements = await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, ws), inArray(schema.engagements.status, [...RUNNING])) });
  const linkedProjectIds = new Set(engagements.map((e) => e.mocoProjectId).filter((x): x is number => x != null));
  // e162: Moco-Benutzer und Namen der Personen an den Einsätzen – um eine neu vergebene Zuweisung derselben Person zu erkennen
  const [flRows, usRows] = await Promise.all([
    db.query.freelancers.findMany({ where: eq(schema.freelancers.workspaceId, ws), columns: { id: true, displayName: true, mocoUserId: true } }),
    db.query.users.findMany({ where: eq(schema.users.workspaceId, ws), columns: { id: true, displayName: true, mocoUserId: true } }),
  ]);
  const personOfEngagement = (e: { freelancerId: string | null; internalUserId: string | null }) => (e.freelancerId ? flRows.find((f) => f.id === e.freelancerId) : usRows.find((u) => u.id === e.internalUserId)) ?? null;
  const nameKey = (n: string) => n.toLocaleLowerCase("de").replace(/\(.*?\)/g, " ").replace(/[^a-zäöüß]+/g, " ").trim().split(" ").sort().join(" ");
  // e162: Hinweise „neue Zuweisung“ schließen sich selbst, sobald ein Einsatz diese Zuweisung trägt
  const allContractIds = new Set((await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, ws), isNotNull(schema.engagements.mocoContractId)), columns: { mocoContractId: true } })).map((x) => x.mocoContractId));
  for (const h of await db.query.mocoHints.findMany({ where: and(eq(schema.mocoHints.workspaceId, ws), eq(schema.mocoHints.kind, "NEUER_CONTRACT"), eq(schema.mocoHints.status, "OFFEN")) })) {
    const cid = (h.payload as { mocoContractId?: number } | null)?.mocoContractId;
    if (cid != null && allContractIds.has(cid)) await db.update(schema.mocoHints).set({ status: "UEBERNOMMEN", resolvedAt: new Date() }).where(eq(schema.mocoHints.id, h.id));
  }
  const ignoredKeys = new Set((await db.query.mocoIgnores.findMany({ where: eq(schema.mocoIgnores.workspaceId, ws), columns: { itemKey: true } })).map((x) => x.itemKey));
  // bereits gemeldete interne Projekte aufräumen
  for (const h of await db.query.mocoHints.findMany({ where: and(eq(schema.mocoHints.workspaceId, ws), eq(schema.mocoHints.kind, "NEUES_PROJEKT"), eq(schema.mocoHints.status, "OFFEN")) })) {
    if (isInternalMocoCompany((h.payload as { customer?: string | null } | null)?.customer)) await db.update(schema.mocoHints).set({ status: "VERWORFEN" }).where(eq(schema.mocoHints.id, h.id));
  }
  for (const p of projects) {
    counts.projekteGeprueft++;
    const mine = engagements.filter((e) => e.mocoProjectId === p.id);
    if (!mine.length) {
      // Unbekanntes aktives Projekt mit aktiven Zuweisungen → Hinweis zur Übernahme über einen neuen Importlauf
      // Interne Projekte (Kunde = Verve) und bewusst ignorierte Zuweisungen nie als neu melden (Etappe 48)
      if (isInternalMocoCompany(p.customer?.name) || p.contracts.filter((c) => c.active).every((c) => ignoredKeys.has(`einsatz:${c.id}`))) continue;
      if (p.active && p.contracts.some((c) => c.active)) counts.hinweise += await upsertHint(ws, { subjectType: "PROJECT", subjectId: String(p.id), kind: "NEUES_PROJEKT", title: `„${p.name}“ (${p.customer?.name ?? "ohne Kunde"}) ist in Moco neu – per Import übernehmen`, payload: { mocoProjectId: p.id, customer: p.customer?.name ?? null, contracts: p.contracts.filter((c) => c.active).map((c) => `${c.firstname} ${c.lastname}`) }, dedupeKey: `new-project:${p.id}` });
      continue;
    }
    for (const e of mine) {
      const who = await careUserIds(e.id, e.bdUserId);
      const link = `/einsaetze/${e.id}`;
      if (!p.active) {
        counts.hinweise += await upsertHint(ws, { subjectType: "ENGAGEMENT", subjectId: e.id, kind: "PROJEKT_BEENDET", title: `${await engagementLabel(db, e)}: Projekt in Moco beendet – Einsatz beenden?`, payload: { mocoProjectId: p.id, finishDate: p.finish_date }, dedupeKey: `project-ended:${p.id}:${e.id}`, notifyUserIds: who, link });
        continue;
      }
      let contract = p.contracts.find((c) => c.id === e.mocoContractId);
      // e162: Die Zuweisung wurde in Moco neu vergeben (Person ausgetauscht und wieder eingetragen, Namenswechsel,
      // Dublette bereinigt): alte Zuweisung weg oder inaktiv, dieselbe Person hat im selben Projekt eine neue aktive.
      // Dann gehört der Einsatz zur neuen Zuweisung – umhängen statt „Einsatz beenden?“ und „neue Zuweisung“ zu melden.
      if (e.mocoContractId && (!contract || !contract.active)) {
        const person = personOfEngagement(e);
        const taken = new Set(engagements.filter((x) => x.id !== e.id).map((x) => x.mocoContractId));
        const cand = person ? p.contracts.filter((c) => c.active && c.id !== e.mocoContractId && !taken.has(c.id) && (person.mocoUserId != null ? c.user_id === person.mocoUserId : nameKey(`${c.firstname} ${c.lastname}`) === nameKey(person.displayName))) : [];
        if (cand.length === 1) {
          const neu = cand[0]!;
          await db.update(schema.engagements).set({ mocoContractId: neu.id, updatedAt: new Date() }).where(eq(schema.engagements.id, e.id));
          await db.update(schema.mocoHints).set({ status: "UEBERNOMMEN", resolvedAt: new Date() }).where(and(eq(schema.mocoHints.workspaceId, ws), eq(schema.mocoHints.status, "OFFEN"), inArray(schema.mocoHints.dedupeKey, [`contract-removed:${e.mocoContractId}`, `contract-inactive:${e.mocoContractId}`, `new-contract:${neu.id}`])));
          await db.insert(schema.auditEvents).values({ workspaceId: ws, actorUserId: null, action: "engagement.updated", objectType: "ENGAGEMENT", objectId: e.id, changes: { mocoZuweisung: neu.id, vorher: e.mocoContractId, quelle: "Moco-Abgleich: Zuweisung derselben Person neu vergeben" } });
          e.mocoContractId = neu.id;
          contract = neu;
        }
      }
      // e95c: Zuweisung in Moco ganz entfernt (z. B. Fehler bei der Anlage) – wie „inaktiv“ melden
      if (!contract && e.mocoContractId && p.contracts.length && [...VOR_AUSLAUF].includes(e.status)) {
        counts.hinweise += await upsertHint(ws, { subjectType: "ENGAGEMENT", subjectId: e.id, kind: "CONTRACT_INAKTIV", title: `${await engagementLabel(db, e)}: Person ist in Moco nicht mehr im Projekt – Einsatz beenden?`, payload: { mocoProjectId: p.id, mocoContractId: e.mocoContractId, finishDate: p.finish_date }, dedupeKey: `contract-removed:${e.mocoContractId}`, notifyUserIds: who, link });
      }
      if (contract && !contract.active && [...VOR_AUSLAUF].includes(e.status)) {
        counts.hinweise += await upsertHint(ws, { subjectType: "ENGAGEMENT", subjectId: e.id, kind: "CONTRACT_INAKTIV", title: `${await engagementLabel(db, e)}: Zuweisung in Moco inaktiv – Einsatz beenden?`, payload: { mocoProjectId: p.id, mocoContractId: contract.id, finishDate: p.finish_date }, dedupeKey: `contract-inactive:${contract.id}`, notifyUserIds: who, link });
      }
      // e52: Moco ist führend beim Projektende. Fehlt das Ende im AM oder hat Moco es nach hinten geschoben, wird es
      // direkt übernommen; nur ein früheres Ende in Moco (z. B. Verlängerung im AM, in Moco noch nicht nachgezogen) wird
      // als Hinweis zur Prüfung gemeldet.
      if (p.finish_date && e.status !== "ENDET" && (!e.plannedEnd || p.finish_date > e.plannedEnd)) {
        await db.update(schema.engagements).set({ plannedEnd: p.finish_date, version: e.version + 1, updatedAt: new Date() }).where(eq(schema.engagements.id, e.id));
        if (e.orderId) await db.update(schema.orders).set({ plannedEnd: p.finish_date, updatedAt: new Date() }).where(and(eq(schema.orders.id, e.orderId), or(isNull(schema.orders.plannedEnd), lt(schema.orders.plannedEnd, p.finish_date))));
        await db.update(schema.mocoHints).set({ status: "UEBERNOMMEN", resolvedAt: new Date() }).where(and(eq(schema.mocoHints.workspaceId, ws), eq(schema.mocoHints.subjectType, "ENGAGEMENT"), eq(schema.mocoHints.subjectId, e.id), eq(schema.mocoHints.kind, "ENDE_GEAENDERT"), eq(schema.mocoHints.status, "OFFEN")));
        await db.insert(schema.auditEvents).values({ workspaceId: ws, actorUserId: null, action: "engagement.updated", objectType: "ENGAGEMENT", objectId: e.id, changes: { ende: p.finish_date, vorher: e.plannedEnd, quelle: "Moco-Abgleich" } });
        counts.endenUebernommen++;
      } else if (p.finish_date && e.plannedEnd && p.finish_date !== e.plannedEnd) {
        counts.hinweise += await upsertHint(ws, { subjectType: "ENGAGEMENT", subjectId: e.id, kind: "ENDE_GEAENDERT", title: `${await engagementLabel(db, e)}: Projektende in Moco jetzt ${p.finish_date} (AM: ${e.plannedEnd})`, payload: { mocoProjectId: p.id, finishDate: p.finish_date, previous: e.plannedEnd }, dedupeKey: `end-changed:${p.id}:${e.id}:${p.finish_date}`, notifyUserIds: who, link });
      }
      const setup = await db.query.projectSetups.findFirst({ where: eq(schema.projectSetups.id, e.setupId), columns: { id: true, name: true, mocoProjectGroupId: true } });
      if (setup && p.project_group && setup.mocoProjectGroupId && setup.mocoProjectGroupId !== p.project_group.id) {
        counts.hinweise += await upsertHint(ws, { subjectType: "ENGAGEMENT", subjectId: e.id, kind: "GRUPPE_GEWECHSELT", title: `${await engagementLabel(db, e)}: Projekt liegt in Moco jetzt in „${p.project_group.name}“ (AM-Projekt: ${setup.name})`, payload: { mocoProjectId: p.id, groupId: p.project_group.id, groupName: p.project_group.name }, dedupeKey: `group-moved:${p.id}:${p.project_group.id}`, notifyUserIds: who, link });
      }
      // Neue aktive Zuweisung an bekanntem Projekt ohne Einsatz
      // e163: Die Projektleitung steht in Moco oft von selbst im Team (Moco trägt sie beim Anlegen ein) – sie ist nicht
      // bestellt und kein eigener Einsatz. Dafür gibt es keinen Hinweis; schon gemeldete werden zurückgenommen.
      for (const c of p.contracts.filter((x) => x.user_id === p.leader?.id && !engagements.some((y) => y.mocoContractId === x.id))) {
        await db.update(schema.mocoHints).set({ status: "VERWORFEN", resolvedAt: new Date() }).where(and(eq(schema.mocoHints.workspaceId, ws), eq(schema.mocoHints.status, "OFFEN"), eq(schema.mocoHints.dedupeKey, `new-contract:${c.id}`)));
      }
      for (const c of p.contracts.filter((x) => x.active && x.user_id !== p.leader?.id && !engagements.some((y) => y.mocoContractId === x.id))) {
        counts.hinweise += await upsertHint(ws, { subjectType: "PROJECT", subjectId: String(p.id), kind: "NEUER_CONTRACT", title: `„${p.name}“: ${c.firstname} ${c.lastname} ist in Moco zugewiesen, hier ohne eigenen Einsatz`, payload: { mocoProjectId: p.id, mocoContractId: c.id, person: `${c.firstname} ${c.lastname}` }, dedupeKey: `new-contract:${c.id}`, notifyUserIds: who, link: "/moco" });
      }
    }
  }
  void linkedProjectIds;
  // e120: aus Moco übernommene Stundensätze prüfen – bei „nach Leistung“ gilt der Satz der Leistung, nicht der Vorgabewert
  try {
    counts.saetzeKorrigiert = await repairImportedRates(ws, projects, client);
  } catch (e) {
    console.error("Moco-Tagesabgleich: Sätze prüfen", (e as Error).message);
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Hinweise lesen und mit einem Klick bearbeiten
// ---------------------------------------------------------------------------

export async function listHints(actor: Actor, opts: { subjectType?: string; subjectId?: string; status?: "OFFEN" | "UEBERNOMMEN" | "VERWORFEN" } = {}) {
  const rows = await db.query.mocoHints.findMany({
    where: and(eq(schema.mocoHints.workspaceId, actor.workspaceId), opts.status ? eq(schema.mocoHints.status, opts.status) : undefined, opts.subjectType ? eq(schema.mocoHints.subjectType, opts.subjectType) : undefined, opts.subjectId ? eq(schema.mocoHints.subjectId, opts.subjectId) : undefined),
    orderBy: desc(schema.mocoHints.createdAt),
    limit: 200,
  });
  if (opts.subjectType === "ENGAGEMENT" && opts.subjectId) return rows; // Zugriff hat die aufrufende Seite geprüft
  // Übersicht: Einsatz-Hinweise nur für den BD-Kontext/Betreuung, Projekt-/Nutzer-Hinweise für Importberechtigte
  const { engagementAccess } = await import("@/modules/engagements/authz");
  const out: typeof rows = [];
  for (const h of rows) {
    if (h.subjectType === "ENGAGEMENT" && h.subjectId) {
      const e = await db.query.engagements.findFirst({ where: eq(schema.engagements.id, h.subjectId) });
      if (e && (await engagementAccess(actor, e))) out.push(h);
    } else if (canRunMocoImport(actor)) out.push(h);
  }
  return out;
}

export async function openHintCount(actor: Actor): Promise<number> {
  return (await listHints(actor, { status: "OFFEN" })).length;
}

/** Hinweis übernehmen (Änderung ausführen) oder verwerfen. */
export async function resolveHint(actor: Actor, hintId: string, decision: "UEBERNEHMEN" | "VERWERFEN") {
  const h = await db.query.mocoHints.findFirst({ where: and(eq(schema.mocoHints.id, hintId), eq(schema.mocoHints.workspaceId, actor.workspaceId)) });
  if (!h) throw new NotFoundError("Moco-Hinweis");
  if (h.status !== "OFFEN") throw new ValidationError("Der Hinweis ist bereits bearbeitet.");
  const payload = h.payload as Record<string, unknown>;
  if (h.subjectType === "ENGAGEMENT" && h.subjectId) {
    const { requireEngagement } = await import("@/modules/engagements/authz");
    const a = await requireEngagement(actor, h.subjectId);
    if (!a.manage) throw new ForbiddenError("Moco-Hinweise am Einsatz bearbeitet der verantwortliche BD, Principal oder CEO.");
    if (decision === "UEBERNEHMEN") {
      const e = a.engagement;
      if (h.kind === "ENDE_GEAENDERT") {
        await db.update(schema.engagements).set({ plannedEnd: String(payload.finishDate), version: e.version + 1, updatedAt: new Date() }).where(eq(schema.engagements.id, e.id));
        if (e.orderId) await db.update(schema.orders).set({ plannedEnd: String(payload.finishDate), updatedAt: new Date() }).where(eq(schema.orders.id, e.orderId));
        await recordAudit(db, actor, "engagement.updated", "ENGAGEMENT", e.id, { ende: payload.finishDate, quelle: "Moco" });
      } else if (h.kind === "PROJEKT_BEENDET" || h.kind === "CONTRACT_INAKTIV" || h.kind === "ENDE_UEBERSCHRITTEN") {
        const end = typeof payload.finishDate === "string" && payload.finishDate <= todayIso() ? payload.finishDate : todayIso();
        // e48d: Das Ende liegt zurück und Moco ist führend → direkt abgeschlossen (ein Klick statt zwei); nie gestartete → abgebrochen
        const to = [...STARTED].includes(e.status) ? "ABGESCHLOSSEN" : "ABGEBROCHEN";
        await db.update(schema.engagements).set({ status: to, actualEnd: to === "ABGESCHLOSSEN" ? e.actualEnd ?? end : e.actualEnd, statusReason: h.kind === "ENDE_UEBERSCHRITTEN" ? "Geplantes Ende erreicht (bestätigt)." : `Laut Moco ${h.kind === "PROJEKT_BEENDET" ? "Projekt beendet" : "Zuweisung inaktiv"}.`, version: e.version + 1, updatedAt: new Date() }).where(eq(schema.engagements.id, e.id));
        const open = await db.query.checkins.findMany({ where: and(eq(schema.checkins.engagementId, e.id), eq(schema.checkins.status, "FAELLIG")) });
        for (const c of open) await db.update(schema.checkins).set({ status: "ABGESAGT", note: `${c.note ?? ""}\nEntfallen: Einsatz laut Moco beendet.`.trim(), version: c.version + 1, updatedAt: new Date() }).where(eq(schema.checkins.id, c.id));
        if (e.orderId) await db.update(schema.orders).set({ engagementStatus: "BEENDET", updatedAt: new Date() }).where(eq(schema.orders.id, e.orderId));
        // offene Verlängerung ist damit erledigt, weitere offene Hinweise zum selben Einsatz auch
        await db.update(schema.renewalDecisions).set({ status: "ERLEDIGT", availabilityNote: "Laut Moco beendet – keine Verlängerung.", updatedAt: new Date() }).where(and(eq(schema.renewalDecisions.engagementId, e.id), inArray(schema.renewalDecisions.status, ["ZU_KLAEREN", "MOEGLICH", "IN_ABSTIMMUNG", "ANGEBOTEN"])));
        await db.update(schema.mocoHints).set({ status: "UEBERNOMMEN", resolvedAt: new Date(), resolvedBy: actor.userId }).where(and(eq(schema.mocoHints.workspaceId, actor.workspaceId), eq(schema.mocoHints.subjectType, "ENGAGEMENT"), eq(schema.mocoHints.subjectId, e.id), eq(schema.mocoHints.status, "OFFEN"), inArray(schema.mocoHints.kind, ["PROJEKT_BEENDET", "CONTRACT_INAKTIV", "ENDE_UEBERSCHRITTEN", "ENDE_GEAENDERT"])));
        const { resolveNotifications } = await import("@/modules/notifications/service");
        await resolveNotifications(db, actor.workspaceId, `/einsaetze/${e.id}#verlaengerung`);
        try {
          const { syncEngagementDocs } = await import("@/modules/sharepoint/documents");
          await syncEngagementDocs(e.id, { validTo: e.actualEnd ?? end });
        } catch (err) {
          console.error("SharePoint nach Moco-Ende", (err as Error).message);
        }
        await recordAudit(db, actor, "engagement.status", "ENGAGEMENT", e.id, { von: e.status, nach: to, quelle: "Moco" });
      } else if (h.kind === "GRUPPE_GEWECHSELT") {
        const target = await db.query.projectSetups.findFirst({ where: and(eq(schema.projectSetups.accountId, e.accountId), eq(schema.projectSetups.mocoProjectGroupId, Number(payload.groupId))) });
        if (!target) throw new ValidationError("Die Ziel-Projektgruppe ist noch keinem Projekt zugeordnet – zuerst einen Importlauf machen.");
        await db.update(schema.engagements).set({ setupId: target.id, version: e.version + 1, updatedAt: new Date() }).where(eq(schema.engagements.id, e.id));
        await db.update(schema.opportunities).set({ setupId: target.id, updatedAt: new Date() }).where(eq(schema.opportunities.id, e.opportunityId));
        await db.update(schema.staffingPositions).set({ setupId: target.id, updatedAt: new Date() }).where(eq(schema.staffingPositions.id, e.positionId));
        await recordAudit(db, actor, "engagement.moved", "ENGAGEMENT", e.id, { setup: target.id, quelle: "Moco" });
      }
    }
  } else {
    if (!canRunMocoImport(actor)) throw new ForbiddenError("Diese Hinweise bearbeiten Geschäftsführung, Principal oder Sales Operations.");
    if (decision === "UEBERNEHMEN" && h.kind === "NUTZER_INAKTIV" && h.subjectId) {
      await db.update(schema.users).set({ status: "INACTIVE", updatedAt: new Date() }).where(eq(schema.users.id, h.subjectId));
      await recordAudit(db, actor, "user.deactivated", "USER", h.subjectId, { quelle: "Moco" });
    }
    // NEUES_PROJEKT / NEUER_CONTRACT: Übernahme läuft über einen Importlauf – hier nur als erledigt markieren
  }
  await db.update(schema.mocoHints).set({ status: decision === "UEBERNEHMEN" ? "UEBERNOMMEN" : "VERWORFEN", resolvedAt: new Date(), resolvedBy: actor.userId }).where(eq(schema.mocoHints.id, h.id));
  await recordAudit(db, actor, "moco.hint_resolved", "MOCO_HINT", h.id, { art: h.kind, entscheidung: decision });
  return h;
}

// ---------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------

export function verifyMocoSignature(rawBody: string, signature: string | null, secret = getConfig().MOCO_WEBHOOK_SECRET): boolean {
  if (!secret || !signature) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature.trim().toLowerCase());
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Verarbeitet ein Webhook-Ereignis: protokolliert Kopfdaten, stößt bei Projekt-/Nutzer-Ereignissen den Abgleich an. */
export async function handleMocoWebhook(headers: { target: string | null; event: string | null; signature: string | null }, rawBody: string, opts: { wait?: boolean } = {}): Promise<{ accepted: boolean; reason?: string }> {
  const ok = verifyMocoSignature(rawBody, headers.signature);
  let mocoId: number | null = null;
  try {
    const body = JSON.parse(rawBody) as { id?: number };
    mocoId = typeof body.id === "number" ? body.id : null;
  } catch {
    /* Nutzlast ohne JSON – nur Kopfdaten protokollieren */
  }
  const [ev] = await db.insert(schema.mocoEvents).values({ target: headers.target ?? "?", event: headers.event ?? "?", mocoId, signatureOk: ok }).returning({ id: schema.mocoEvents.id });
  if (!ok) return { accepted: false, reason: "Signatur ungültig" };
  const target = (headers.target ?? "").toLowerCase();
  if (["project", "user", "company", "customer", "contract", "projectcontract", "project_contract"].some((t) => target.includes(t))) {
    // Abgleich im Hintergrund – Moco erwartet die Antwort innerhalb von 10 Sekunden
    const run = async () => {
      try {
        const sinceYesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
        await runMocoSync({ since: sinceYesterday });
        await db.update(schema.mocoEvents).set({ processedAt: new Date() }).where(eq(schema.mocoEvents.id, ev!.id));
      } catch (e) {
        await db.update(schema.mocoEvents).set({ processedAt: new Date(), error: (e as Error).message.slice(0, 500) }).where(eq(schema.mocoEvents.id, ev!.id));
      }
    };
    if (opts.wait) await run();
    else void run();
  } else {
    await db.update(schema.mocoEvents).set({ processedAt: new Date() }).where(eq(schema.mocoEvents.id, ev!.id));
  }
  return { accepted: true };
}

export async function mocoStatus(actor: Actor) {
  const cfg = getConfig();
  const lastRun = await db.query.jobRuns.findFirst({ where: eq(schema.jobRuns.name, "moco-sync"), orderBy: desc(schema.jobRuns.startedAt) });
  const events = canRunMocoImport(actor) ? await db.query.mocoEvents.findMany({ orderBy: desc(schema.mocoEvents.receivedAt), limit: 10 }) : [];
  const linked = await db.select({ n: schema.engagements.id }).from(schema.engagements).where(and(eq(schema.engagements.workspaceId, actor.workspaceId), isNull(schema.engagements.mocoContractId)));
  return { mode: cfg.MOCO_MODE, enabled: mocoEnabled(), subdomain: cfg.MOCO_SUBDOMAIN ?? null, webhookConfigured: !!cfg.MOCO_WEBHOOK_SECRET, lastRun, events, unlinkedEngagements: linked.length };
}

export type { MocoProject };


/** Alle offenen Hinweise einer Art auf einmal bearbeiten (z. B. „Ende überschritten“ → alle beenden). */
export async function resolveHintsBulk(actor: Actor, kind: HintKind, decision: "UEBERNEHMEN" | "VERWERFEN"): Promise<number> {
  const open = (await listHints(actor, { status: "OFFEN" })).filter((h) => h.kind === kind);
  let n = 0;
  for (const h of open) {
    try {
      await resolveHint(actor, h.id, decision);
      n++;
    } catch {
      /* einzelne Hinweise ohne Recht/Status bleiben offen */
    }
  }
  return n;
}

/**
 * e93: Tagesabgleich mit Moco (einmal täglich im Hintergrund, auf der Moco-Seite auch von Hand):
 * 1. Vollabgleich Personen, Teams, Teamleitung, Projekte, Projektenden (Hinweise wie bisher),
 * 2. eindeutige Übernahmen automatisch (neue Teams, Personen mit Moco-ID/E-Mail, neue Zuweisungen an bereits
 *    verknüpften Projekten) – alles Unsichere bleibt als Hinweis bzw. in der Prüfliste,
 * 3. Stunden je Einsatz und Monat aus der Moco-Zeiterfassung (Vergleich mit den Timesheets).
 * Schreibt nichts nach Moco.
 */
export async function runDailyMocoSync(opts: { client?: MocoClient & import("./client").MocoTimeClient } = {}): Promise<Record<string, number>> {
  if (!opts.client && !mocoEnabled()) return {};
  const sync = await runMocoSync({ full: true, client: opts.client });
  const out: Record<string, number> = { ...sync };
  for (const ws of await db.query.workspaces.findMany({ columns: { id: true } })) {
    // e116: vor der Übernahme – interne Personen, die zusätzlich als Freelancer geführt werden, zusammenführen; sonst
    // legt die Übernahme für dieselbe Person einen zweiten Einsatz an
    try {
      const { fixInternalTwins } = await import("@/modules/cleanup/internal-person");
      out.personenKorrigiert = (out.personenKorrigiert ?? 0) + (await fixInternalTwins(ws.id)).converted.length;
    } catch (e) {
      console.error("Moco-Tagesabgleich: Personen zusammenführen", (e as Error).message);
    }
    try {
      const { autoImport } = await import("./auto");
      const r = await autoImport(ws.id, opts.client);
      out.autoUebernommen = (out.autoUebernommen ?? 0) + r.uebernommen;
      out.autoFehler = (out.autoFehler ?? 0) + r.fehler;
    } catch (e) {
      console.error("Moco-Tagesabgleich: automatische Übernahme", (e as Error).message);
      out.autoFehler = (out.autoFehler ?? 0) + 1;
    }
    try {
      const { linkCompanies } = await import("./auto");
      const { getMocoClient } = await import("./client");
      out.firmenVerknuepft = (out.firmenVerknuepft ?? 0) + (await linkCompanies(ws.id, opts.client ?? getMocoClient()));
    } catch (e) {
      console.error("Moco-Tagesabgleich: Firmen verknüpfen", (e as Error).message);
    }
    const { syncMocoHours } = await import("@/modules/timesheets/moco");
    const h = await syncMocoHours(ws.id, { client: opts.client });
    out.stundenEinsaetze = (out.stundenEinsaetze ?? 0) + h.einsaetze;
    out.abgerechnet = (out.abgerechnet ?? 0) + h.abgerechnet;
    // e181: offene Rechnungen für die Backoffice-Kennzahl „Ausstehende Forderungen“
    try {
      const { syncReceivables } = await import("./receivables");
      const r = await syncReceivables(ws.id, { client: opts.client });
      out.offeneRechnungen = (out.offeneRechnungen ?? 0) + r.invoices;
    } catch (e) {
      console.error("Moco-Tagesabgleich: offene Rechnungen", (e as Error).message);
    }
  }
  return out;
}

const OWN_SOURCES = ["Schnellkorrektur", "Verlängerung bestätigt", "Konditionen geändert", "Bestellung", "Moco übernommen"];

export type RateCheckRow = { engagementId: string; label: string; am: number | null; moco: number | null; result: string };
export type RateCheck = { geprueft: number; korrigiert: number; gruende: Record<string, number>; beispiele: string[]; rows?: RateCheckRow[]; at?: string };

/**
 * e122: Konditionen führt der Accountmeister. Moco ist nur für Einsätze maßgeblich, die aus Moco übernommen wurden und
 * zu denen es im Accountmeister nichts Eigenes gibt (keine Bestellung, keine Verlängerung, keine Pflege von Hand).
 *  - Reiner Moco-Import: der Satz wird aus Moco bestimmt (bei „nach Leistung“ der Satz der Leistung, nicht der
 *    Vorgabewert) und korrigiert.
 *  - Bestellung am Einsatz, deren Satz noch nicht in den Konditionen steht (Altfälle vor e122): Kondition ab Start
 *    der Bestellung ergänzen – nichts überschreiben.
 *  - Alles andere: der Accountmeister gilt; weicht Moco ab, wird es als Abweichung gemeldet (Moco korrigieren).
 */
export async function checkImportedRates(ws: string, projects: MocoProject[], client: MocoClient, opts: { adopt?: Set<string>; actorUserId?: string } = {}): Promise<RateCheck> {
  const out: RateCheck = { geprueft: 0, korrigiert: 0, gruende: {}, beispiele: [] };
  const why = (k: string) => { out.gruende[k] = (out.gruende[k] ?? 0) + 1; };
  const ex = (t: string) => { if (out.beispiele.length < 8) out.beispiele.push(t); };
  const today = todayIso();
  const engs = (await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, ws), isNotNull(schema.engagements.mocoProjectId)) })).filter((e) => !["ABGEBROCHEN", "ABGESCHLOSSEN"].includes(e.status));
  if (!engs.length) return out;
  const ids = engs.map((e) => e.id);
  const { periodOn, vkDayOf } = await import("@/modules/engagements/service");
  const [periods, cases] = await Promise.all([
    db.query.engagementPeriods.findMany({ where: inArray(schema.engagementPeriods.engagementId, ids) }),
    db.query.orderCases.findMany({ where: and(inArray(schema.orderCases.engagementId, ids), eq(schema.orderCases.status, "BEAUFTRAGT")), columns: { id: true, engagementId: true, dailyRate: true, startDate: true, endDate: true, number: true, orderNumber: true, createdBy: true } }),
  ]);
  const rows: RateCheckRow[] = [];
  const uIds = [...new Set(engs.map((e) => e.internalUserId).filter((x): x is string => !!x))];
  const fIds = [...new Set(engs.map((e) => e.freelancerId).filter((x): x is string => !!x))];
  const [us, fs] = await Promise.all([
    uIds.length ? db.query.users.findMany({ where: inArray(schema.users.id, uIds), columns: { id: true, displayName: true } }) : [],
    fIds.length ? db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, fIds), columns: { id: true, displayName: true } }) : [],
  ]);
  const names = new Map(engs.map((e) => [e.id, (e.internalUserId ? us.find((u) => u.id === e.internalUserId)?.displayName : fs.find((f) => f.id === e.freelancerId)?.displayName) ?? ""]));
  // Projekte, die der Lauf nicht mitbringt bzw. ohne Abrechnungsart/Leistungen: einzeln nachladen
  const byId = new Map(projects.map((p) => [p.id, p]));
  for (const pid of new Set(engs.map((e) => e.mocoProjectId!))) {
    const have = byId.get(pid);
    if (have && have.billing_variant && have.tasks) continue;
    try {
      const one = await client.project(pid);
      if (one) byId.set(pid, { ...one, tasks: one.tasks ?? have?.tasks, billing_variant: one.billing_variant ?? have?.billing_variant ?? null });
    } catch {
      /* bleibt beim Listen-Stand */
    }
  }
  const booked = new Map<string, Set<number>>();
  const time = client as Partial<MocoTimeClient>;
  const multi = [...byId.values()].some((p) => new Set((p.tasks ?? []).filter((t) => t.billable !== false).map((t) => t.hourlyRate).filter((r) => r != null && r > 0)).size > 1);
  if (time.activities && multi) {
    try {
      for (const a of await time.activities({ from: plusDaysIso(today, -90), to: today })) {
        if (!a.projectId || !a.taskId || !a.userId) continue;
        const k = `${a.projectId}|${a.userId}`;
        booked.set(k, (booked.get(k) ?? new Set()).add(a.taskId));
      }
    } catch {
      /* ohne Zeiteinträge: nur eindeutige Fälle */
    }
  }
  const label = (e: (typeof engs)[number], p: MocoProject | undefined) => (p?.name ?? e.title).slice(0, 45);
  for (const e of engs) {
    out.geprueft++;
    const mine = periods.filter((x) => x.engagementId === e.id);
    const start = e.actualStart ?? e.plannedStart;
    const on = start && start > today ? start : today;
    const cur = periodOn(mine, on);
    const amDay = vkDayOf(cur);
    const p = byId.get(e.mocoProjectId!);
    const c = p?.contracts.find((x) => x.id === e.mocoContractId) ?? (p?.contracts.length === 1 ? p.contracts[0]! : null);
    const variant = p ? p.billing_variant ?? ((p.tasks ?? []).some((t) => t.billable !== false && (t.hourlyRate ?? 0) > 0) ? "task" : null) : null;
    const moco = p && variant ? mocoVkRate({ ...p, billing_variant: variant }, c, c ? [...(booked.get(`${p.id}|${c.user_id}`) ?? [])] : []) : { rate: null, note: "Projekt in Moco nicht gefunden" };
    const mocoDay = moco.rate != null ? Math.round(moco.rate * 8 * 100) / 100 : null;
    const myCases = cases.filter((x) => x.engagementId === e.id && x.dailyRate != null && Number(x.dailyRate) > 0);
    const note = (k: string) => { why(k); rows.push({ engagementId: e.id, label: `${names.get(e.id) ?? ""}${names.get(e.id) ? " · " : ""}${label(e, p)}`, am: amDay, moco: mocoDay, result: k }); };
    // 1) Bestellung, deren Satz noch nicht in den Konditionen steht → ergänzen (ab ihrem Start)
    let added = false;
    // e125: wurde der Moco-Satz hier bewusst übernommen, setzt die Bestellung ihn nicht wieder zurück
    const adopted = opts.adopt?.has(e.id) || mine.some((x) => (x.source ?? "").startsWith("Moco übernommen"));
    for (const oc of adopted ? [] : myCases) {
      const from = oc.startDate ?? today;
      const day = Number(oc.dailyRate);
      if (vkDayOf(periodOn(mine, from)) === day) continue;
      const [row] = await db.insert(schema.engagementPeriods).values({ workspaceId: ws, engagementId: e.id, kind: "BESTAETIGT", validFrom: from, validTo: oc.endDate ?? null, vk: String(day), rateUnit: "TAG", source: `Bestellung ${oc.orderNumber ?? oc.number}`, confirmedBy: oc.createdBy, confirmedAt: new Date(), createdBy: oc.createdBy }).returning();
      mine.push(row!);
      await db.insert(schema.auditEvents).values({ workspaceId: ws, actorUserId: null, action: "engagement.conditions_from_order", objectType: "ENGAGEMENT", objectId: e.id, changes: { vkTag: day, ab: from, bestellung: oc.orderNumber ?? oc.number, quelle: "Prüfung der Stundensätze" } });
      out.korrigiert++;
      added = true;
      note("Satz der Bestellung ergänzt");
      ex(`${label(e, p)}: ab ${from.split("-").reverse().join(".")} ${day} €/Tag (Bestellung ${oc.orderNumber ?? oc.number})`);
    }
    if (added) continue;
    // 2) reiner Moco-Import ohne eigene Konditionen → Moco bestimmt den Satz
    // „Eigenes“ im Accountmeister: Bestellung mit Satz, Verlängerung oder Pflege von Hand. Alles andere (Import, Besetzung
    // ohne Bestellung) ist nicht belegt – dort gilt der Satz, mit dem Moco abrechnet.
    const own = myCases.length > 0 || mine.some((x) => !x.supersededById && OWN_SOURCES.some((o) => (x.source ?? "").startsWith(o)));
    if (!own && cur) {
      if (!p) { note("Projekt in Moco nicht gefunden"); continue; }
      if (!variant) { note("Moco liefert weder Abrechnungsart noch Leistungen mit Satz"); continue; }
      const curHour = amDay != null ? amDay / 8 : null;
      if (moco.rate != null && curHour != null && Math.abs(moco.rate - curHour) < 0.005) { note("stimmt mit Moco überein"); continue; }
      const defaults = [c?.hourly_rate, p.hourly_rate].filter((x): x is number => x != null && x > 0);
      if (moco.rate === null && !(curHour != null && defaults.some((d) => Math.abs(d - curHour) < 0.005))) { note(`nicht eindeutig (${moco.note})`); continue; }
      await db.update(schema.engagementPeriods).set({ vk: moco.rate == null ? null : String(moco.rate), rateUnit: "STUNDE", source: moco.rate == null ? "Moco: mehrere Leistungen – Satz bitte pflegen" : "Moco (Satz der Leistung)" }).where(eq(schema.engagementPeriods.id, cur.id));
      await db.insert(schema.auditEvents).values({ workspaceId: ws, actorUserId: null, action: "engagement.updated", objectType: "ENGAGEMENT", objectId: e.id, changes: { vkStunde: moco.rate, vorher: curHour, quelle: `Moco-Abgleich: ${moco.note}` } });
      out.korrigiert++;
      note(moco.rate == null ? "geleert (mehrere Leistungen, nichts gebucht)" : "aus Moco korrigiert");
      ex(`${label(e, p)}: ${amDay ?? "–"} → ${mocoDay ?? "leer"} €/Tag (Moco)`);
      continue;
    }
    // e125: von Hand bestätigt – den Satz aus Moco in den Accountmeister übernehmen
    if (opts.adopt?.has(e.id)) {
      if (moco.rate == null) { note(`nicht übernommen – Moco ohne eindeutigen Satz (${moco.note})`); continue; }
      if (cur) await db.update(schema.engagementPeriods).set({ vk: String(moco.rate), rateUnit: "STUNDE", source: "Moco übernommen" }).where(eq(schema.engagementPeriods.id, cur.id));
      else if (opts.actorUserId) await db.insert(schema.engagementPeriods).values({ workspaceId: ws, engagementId: e.id, kind: "BESTAETIGT", validFrom: start ?? today, vk: String(moco.rate), rateUnit: "STUNDE", source: "Moco übernommen", confirmedBy: opts.actorUserId, confirmedAt: new Date(), createdBy: opts.actorUserId });
      await db.insert(schema.auditEvents).values({ workspaceId: ws, actorUserId: opts.actorUserId ?? null, action: "engagement.updated", objectType: "ENGAGEMENT", objectId: e.id, changes: { vkTag: mocoDay, vorher: amDay, quelle: "Satz aus Moco übernommen (bestätigt)" } });
      out.korrigiert++;
      note("aus Moco übernommen");
      continue;
    }
    // 3) Accountmeister führt – nur vergleichen
    if (amDay == null) { note("im Accountmeister kein Satz – bitte pflegen"); ex(`${label(e, p)}: kein Satz im Accountmeister${mocoDay != null ? ` (Moco: ${mocoDay} €/Tag)` : ""}`); continue; }
    if (mocoDay == null) { note(`Accountmeister führt, Moco ohne eindeutigen Satz (${moco.note})`); continue; }
    if (Math.abs(mocoDay - amDay) < 0.05) { note("stimmt mit Moco überein"); continue; }
    note("Abweichung – Accountmeister gilt, Moco prüfen");
    ex(`${label(e, p)}: Accountmeister ${amDay} €/Tag, Moco ${mocoDay} €/Tag`);
  }
  out.rows = rows;
  out.at = new Date().toISOString();
  return out;
}

export async function repairImportedRates(ws: string, projects: MocoProject[], client: MocoClient): Promise<number> {
  const r = await checkImportedRates(ws, projects, client);
  // nur ein vollständiger Lauf ersetzt die Tabelle (der Abgleich „nur Änderungen“ sieht nicht alle Projekte)
  if (r.geprueft) await saveRateCheck(ws, r);
  return r.korrigiert;
}

/** e121: Prüfung von Hand (Seite Moco) – alle Projekte frisch aus Moco, mit Befund je Grund. */
export async function runRateCheck(actor: Actor, client: MocoClient = getMocoClient(), adopt?: string[] | "ALLE"): Promise<RateCheck> {
  if (!canRunMocoImport(actor)) throw new ForbiddenError("Die Prüfung stoßen Geschäftsführung, Principal oder Sales Operations an.");
  const projects = await client.projects({ includeArchived: false });
  // „ALLE“ = alle Zeilen der letzten Prüfung, in denen Moco einen Satz hat und der Accountmeister abweicht bzw. keinen hat
  const ids = adopt === "ALLE" ? ((await lastRateCheck(actor.workspaceId))?.rows ?? []).filter((x) => x.moco != null && isOpenRateRow(x.result)).map((x) => x.engagementId) : adopt ?? [];
  const r = await checkImportedRates(actor.workspaceId, projects, client, { adopt: new Set(ids), actorUserId: actor.userId });
  await recordAudit(db, actor, "moco.rates_checked", "WORKSPACE", actor.workspaceId, { ...r.gruende, geprueft: r.geprueft, korrigiert: r.korrigiert });
  await saveRateCheck(actor.workspaceId, r);
  return r;
}

/** e124: Ergebnis der letzten Satz-Prüfung (für die Tabelle auf der Moco-Seite). */
async function saveRateCheck(ws: string, r: RateCheck) {
  const w = await db.query.workspaces.findFirst({ where: eq(schema.workspaces.id, ws) });
  await db.update(schema.workspaces).set({ settings: { ...((w?.settings ?? {}) as Record<string, unknown>), mocoRateCheck: { at: r.at, geprueft: r.geprueft, korrigiert: r.korrigiert, rows: (r.rows ?? []).slice(0, 400) } }, updatedAt: new Date() }).where(eq(schema.workspaces.id, ws));
}
export async function lastRateCheck(ws: string): Promise<{ at: string; geprueft: number; korrigiert: number; rows: RateCheckRow[] } | null> {
  const w = await db.query.workspaces.findFirst({ where: eq(schema.workspaces.id, ws), columns: { settings: true } });
  return ((w?.settings ?? {}) as { mocoRateCheck?: { at: string; geprueft: number; korrigiert: number; rows: RateCheckRow[] } }).mocoRateCheck ?? null;
}

/** e125: Zeilen, bei denen eine Übernahme aus Moco angeboten wird. */
export function isOpenRateRow(result: string): boolean {
  return result.startsWith("Abweichung") || result.startsWith("im Accountmeister kein Satz");
}

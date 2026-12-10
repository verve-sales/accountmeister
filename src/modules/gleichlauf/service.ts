import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError } from "@/lib/errors";
import { handoverTask, type HandoverPayload } from "@/modules/conversion/handover";
import { isBackoffice } from "@/modules/conversion/profile";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { getMocoClient, mocoEnabled, mocoProjectUrl, type MocoProject } from "@/modules/moco/client";
import { hintKindLabel, type HintKind } from "@/modules/moco/sync";
import { notify, resolveNotifications } from "@/modules/notifications/service";
import { lastSync, syncKindLabel } from "@/modules/o2o/sync";
import { addWorkdays, isWorkday, plusDaysIso, todayIso } from "@/modules/work/calendar";
import { BEAUFTRAGT } from "@/modules/kennzahlen/regeln";

/**
 * e136 „Nicht im Gleichlauf“: Accountmeister und Moco müssen übereinstimmen. Diese Liste führt jede Abweichung an einer
 * Stelle – mit Alter und zuständiger Person – und alarmiert, wenn sie liegen bleibt: nach zwei Arbeitstagen Sales
 * Operations, nach fünf die Geschäftsführung.
 *
 * Die Liste ist ein Spiegel: Behoben wird an der Quelle (Hinweis übernehmen, Bestellung bestätigen, in Moco korrigieren).
 * Verschwindet die Abweichung dort, verschwindet sie hier. Geschrieben wird nach Moco von hier aus nie (Feldhoheit).
 */
export const OPS_AFTER_WORKDAYS = 2;
export const CEO_AFTER_WORKDAYS = 5;

export type DriftSource = "MOCO_HINWEIS" | "ABGLEICH" | "UEBERGABE" | "EINSATZ_OHNE_PROJEKT";
export const sourceLabel: Record<DriftSource, string> = {
  MOCO_HINWEIS: "In Moco geändert",
  ABGLEICH: "Angebot & Bestellung",
  UEBERGABE: "Von Hand in Moco nachzuziehen",
  EINSATZ_OHNE_PROJEKT: "Einsatz ohne Moco-Projekt",
};

type Found = { key: string; source: DriftSource; kind: string; title: string; detail: string; href: string; external: string | null; ownerUserId: string | null; since: Date | null };
type ProjectsClient = { projects(opts?: { includeArchived?: boolean }): Promise<MocoProject[]> };
export type DriftDeps = { moco?: ProjectsClient | null; mocoOn?: boolean; now?: Date };

/** Geschäftsführung, Sales Operations und Backoffice – dieselben, die Übergaben quittieren dürfen. */
export async function canSeeDrift(actor: Actor): Promise<boolean> {
  return hasRole(actor, "CEO") || hasRole(actor, "SALES_OPS") || (await isBackoffice(actor));
}

async function roleUserIds(workspaceId: string, role: "CEO" | "SALES_OPS"): Promise<string[]> {
  const rows = await db
    .select({ userId: schema.roleAssignments.userId })
    .from(schema.roleAssignments)
    .innerJoin(schema.users, eq(schema.users.id, schema.roleAssignments.userId))
    .where(and(eq(schema.users.workspaceId, workspaceId), eq(schema.users.status, "ACTIVE"), eq(schema.roleAssignments.role, role)));
  return [...new Set(rows.map((r) => r.userId))];
}

/** Volle Arbeitstage, die seit dem Tag vergangen sind (der Tag selbst zählt nicht). */
export function workdaysSince(fromIso: string, toIso: string): number {
  let n = 0;
  for (let d = plusDaysIso(fromIso, 1), i = 0; d <= toIso && i < 800; d = plusDaysIso(d, 1), i++) if (isWorkday(d)) n++;
  return n;
}

/**
 * Übergaben schließen sich selbst, sobald Moco stimmt. Geprüft wird nur, was sich an Moco ablesen lässt; geänderte
 * Konditionen und alles, was einen Freelancer-Vertrag betrifft, quittiert weiter ein Mensch.
 */
export async function autoCloseHandovers(workspaceId: string, moco: ProjectsClient, now = new Date()): Promise<number> {
  const open = await db.query.backofficeHandovers.findMany({ where: and(eq(schema.backofficeHandovers.workspaceId, workspaceId), eq(schema.backofficeHandovers.status, "OFFEN")) });
  if (!open.length) return 0;
  const engs = await db.query.engagements.findMany({ where: inArray(schema.engagements.id, [...new Set(open.map((h) => h.engagementId))]), columns: { id: true, mocoProjectId: true, orderReference: true, plannedEnd: true, actualEnd: true, freelancerId: true } });
  const engOf = new Map(engs.map((e) => [e.id, e]));
  const projects = new Map((await moco.projects({ includeArchived: true })).map((p) => [p.id, p]));
  const today = todayIso(now);
  let closed = 0;
  for (const h of open) {
    const e = engOf.get(h.engagementId);
    const p = e?.mocoProjectId ? projects.get(e.mocoProjectId) : undefined;
    if (!e || !p) continue;
    let why: string | null = null;
    if (h.kind === "VORLAEUFIG" || h.kind === "BEAUFTRAGT") why = "das Projekt ist in Moco angelegt und am Einsatz verknüpft";
    else if (h.kind === "BESTELLUNG_NACHGEREICHT") {
      const po = p.custom_properties?.Bestellnummer;
      if (e.orderReference && po != null && po.trim() === e.orderReference.trim()) why = "die Bestellnummer steht am Moco-Projekt";
    } else if (h.kind === "VERLAENGERT" && !e.freelancerId) {
      if (e.plannedEnd && p.finish_date === e.plannedEnd) why = "das Projektende in Moco stimmt mit dem Einsatz überein";
    } else if (h.kind === "BEENDET" && !e.freelancerId) {
      if (!p.active || (p.finish_date && p.finish_date <= (e.actualEnd ?? today))) why = "das Projekt ist in Moco beendet";
    }
    if (!why) continue;
    const [u] = await db
      .update(schema.backofficeHandovers)
      .set({ status: "QUITTIERT", mocoProjectId: p.id, ackNote: `Automatisch geschlossen: ${why}.`, ackAt: now })
      .where(and(eq(schema.backofficeHandovers.id, h.id), eq(schema.backofficeHandovers.status, "OFFEN")))
      .returning({ id: schema.backofficeHandovers.id });
    if (!u) continue;
    await resolveNotifications(db, workspaceId, `/uebergaben/${h.id}`);
    closed++;
  }
  return closed;
}

async function collect(workspaceId: string, mocoOn: boolean): Promise<Found[]> {
  const out: Found[] = [];
  const [hints, handovers, sync] = await Promise.all([
    db.query.mocoHints.findMany({ where: and(eq(schema.mocoHints.workspaceId, workspaceId), eq(schema.mocoHints.status, "OFFEN")) }),
    db.query.backofficeHandovers.findMany({ where: and(eq(schema.backofficeHandovers.workspaceId, workspaceId), eq(schema.backofficeHandovers.status, "OFFEN")) }),
    lastSync(workspaceId),
  ]);
  const withoutProject = mocoOn
    ? await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, workspaceId), inArray(schema.engagements.status, [...BEAUFTRAGT]), isNull(schema.engagements.mocoProjectId)), columns: { id: true, title: true, status: true, freelancerId: true, internalUserId: true, accountId: true, bdUserId: true } })
    : [];
  const hintEngIds = hints.filter((h) => h.subjectType === "ENGAGEMENT" && h.subjectId).map((h) => h.subjectId!);
  const caseIds = (sync?.items ?? []).map((i) => i.caseId).filter((x): x is string => !!x);
  const [hintEngs, cases] = await Promise.all([
    hintEngIds.length ? db.query.engagements.findMany({ where: inArray(schema.engagements.id, hintEngIds), columns: { id: true, bdUserId: true } }) : Promise.resolve([]),
    caseIds.length ? db.query.orderCases.findMany({ where: inArray(schema.orderCases.id, caseIds), columns: { id: true, createdBy: true } }) : Promise.resolve([]),
  ]);
  const bdOf = new Map(hintEngs.map((e) => [e.id, e.bdUserId]));
  const creatorOf = new Map(cases.map((c) => [c.id, c.createdBy]));

  // e162: neue Zuweisung an einem bekannten Projekt – „öffnen“ führt zum Einsatz auf diesem Moco-Projekt
  const hintProjectIds = [...new Set(hints.filter((h) => h.kind === "NEUER_CONTRACT").map((h) => (h.payload as { mocoProjectId?: number } | null)?.mocoProjectId).filter((x): x is number => x != null))];
  const projectEngs = hintProjectIds.length ? await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, workspaceId), inArray(schema.engagements.mocoProjectId, hintProjectIds)), columns: { id: true, mocoProjectId: true, bdUserId: true } }) : [];
  for (const h of hints) {
    const onProject = h.kind === "NEUER_CONTRACT" ? projectEngs.filter((e) => e.mocoProjectId === (h.payload as { mocoProjectId?: number } | null)?.mocoProjectId) : [];
    const eng = h.subjectType === "ENGAGEMENT" ? h.subjectId : onProject.length === 1 ? onProject[0]!.id : null;
    if (h.kind === "NEUER_CONTRACT") {
      out.push({ key: `hinweis:${h.id}`, source: "MOCO_HINWEIS", kind: hintKindLabel.NEUER_CONTRACT, title: h.title.replace("ist in Moco neu zugewiesen – per Import übernehmen", "ist in Moco zugewiesen, hier ohne eigenen Einsatz"), detail: "In Moco ist die Person diesem Projekt zugewiesen, im Accountmeister hat sie dort keinen eigenen Einsatz. Bucht sie nur mit (z. B. Projektleitung oder Vertretung): „Kein eigener Einsatz – ausblenden“. Arbeitet sie dort als eigener Einsatz: über den Import übernehmen – der Hinweis schließt sich dann von selbst. „öffnen“ zeigt den Einsatz auf diesem Projekt.", href: eng ? `/einsaetze/${eng}` : "/moco", external: null, ownerUserId: null, since: h.createdAt });
      continue;
    }
    out.push({ key: `hinweis:${h.id}`, source: "MOCO_HINWEIS", kind: hintKindLabel[h.kind as HintKind] ?? h.kind, title: h.title, detail: "Übernehmen oder verwerfen – erst dann stimmen beide Seiten wieder.", href: eng ? `/einsaetze/${eng}` : "/moco", external: null, ownerUserId: eng ? bdOf.get(eng) ?? null : null, since: h.createdAt });
  }
  for (const i of sync?.items ?? []) {
    out.push({ key: `abgleich:${i.key}`, source: "ABGLEICH", kind: syncKindLabel[i.kind], title: [i.number, i.label].filter(Boolean).join(" · "), detail: i.detail, href: i.href, external: i.external, ownerUserId: i.caseId ? creatorOf.get(i.caseId) ?? null : null, since: null });
  }
  for (const h of handovers) {
    const p = h.payload as unknown as HandoverPayload;
    out.push({ key: `uebergabe:${h.id}`, source: "UEBERGABE", kind: handoverTask[h.kind] ?? h.kind, title: `${p.person} bei ${p.kunde}`, detail: "Der Accountmeister konnte das nicht selbst nach Moco schreiben. Schließt sich von selbst, sobald Moco stimmt – sonst quittieren.", href: `/uebergaben/${h.id}`, external: h.mocoProjectId ? mocoProjectUrl(h.mocoProjectId) : null, ownerUserId: null, since: h.createdAt });
  }
  const handed = new Set(handovers.map((h) => h.engagementId));
  const rest = withoutProject.filter((e) => !handed.has(e.id));
  if (rest.length) {
    const fIds = rest.map((e) => e.freelancerId).filter((x): x is string => !!x);
    const uIds = rest.map((e) => e.internalUserId).filter((x): x is string => !!x);
    const [fs, us, accs] = await Promise.all([
      fIds.length ? db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, fIds), columns: { id: true, displayName: true } }) : Promise.resolve([]),
      uIds.length ? db.query.users.findMany({ where: inArray(schema.users.id, uIds), columns: { id: true, displayName: true } }) : Promise.resolve([]),
      db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(rest.map((e) => e.accountId))]), columns: { id: true, name: true } }),
    ]);
    const name = new Map([...fs, ...us].map((x) => [x.id, x.displayName]));
    const acc = new Map(accs.map((a) => [a.id, a.name]));
    for (const e of rest) {
      out.push({ key: `einsatz:${e.id}`, source: "EINSATZ_OHNE_PROJEKT", kind: "Kein Projekt in Moco", title: `${name.get(e.freelancerId ?? e.internalUserId ?? "") ?? "?"} bei ${acc.get(e.accountId) ?? "?"} – ${e.title}`, detail: `Der Einsatz ${e.status === "GEPLANT" ? "ist geplant" : e.status === "PAUSIERT" ? "ist pausiert" : "läuft"}, ist aber mit keinem Moco-Projekt verknüpft – alle Einsätze stehen in Moco. Bestellung über „Angebot & Bestellung“ bestätigen oder das vorhandene Moco-Projekt über die Moco-Hinweise zuordnen.`, href: `/einsaetze/${e.id}`, external: null, ownerUserId: e.bdUserId, since: null });
    }
  }
  return out;
}

/**
 * Liste auf den Stand der Quellen bringen. Mit Moco-Zugriff (Tageslauf, „Jetzt prüfen“) schließen sich vorher die
 * Übergaben, bei denen Moco stimmt; ohne (Seitenaufruf) wird nur gespiegelt, was schon in der Datenbank steht.
 */
export async function refreshDrift(workspaceId: string, deps: DriftDeps = {}): Promise<{ offen: number; neu: number; behoben: number; uebergabenGeschlossen: number; fehler: string | null }> {
  const now = deps.now ?? new Date();
  const mocoOn = deps.mocoOn ?? mocoEnabled();
  let uebergabenGeschlossen = 0;
  let fehler: string | null = null;
  if (deps.moco) {
    try {
      uebergabenGeschlossen = await autoCloseHandovers(workspaceId, deps.moco, now);
    } catch (err) {
      fehler = `Moco: ${(err as Error).message.slice(0, 200)}`;
    }
  }
  const found = await collect(workspaceId, mocoOn);
  const keys = found.map((f) => f.key);
  const existing = await db.query.syncDeviations.findMany({ where: and(eq(schema.syncDeviations.workspaceId, workspaceId), keys.length ? or(isNull(schema.syncDeviations.resolvedAt), inArray(schema.syncDeviations.key, keys)) : isNull(schema.syncDeviations.resolvedAt)) });
  const byKey = new Map(existing.map((r) => [r.key, r]));
  let neu = 0;
  for (const f of found) {
    const cur = byKey.get(f.key);
    const data = { source: f.source, kind: f.kind.slice(0, 200), title: f.title.slice(0, 400), detail: f.detail.slice(0, 1000), href: f.href, external: f.external, ownerUserId: f.ownerUserId };
    if (!cur) {
      const [row] = await db.insert(schema.syncDeviations).values({ workspaceId, key: f.key, ...data, firstSeenAt: f.since ?? now }).onConflictDoNothing().returning({ id: schema.syncDeviations.id });
      if (row) neu++;
    } else if (cur.resolvedAt) {
      // war behoben und ist wieder da: die Frist beginnt neu
      await db.update(schema.syncDeviations).set({ ...data, firstSeenAt: now, resolvedAt: null, alertedOpsAt: null, alertedCeoAt: null }).where(eq(schema.syncDeviations.id, cur.id));
      neu++;
    } else if (cur.title !== data.title || cur.detail !== data.detail || cur.href !== data.href || cur.kind !== data.kind || cur.ownerUserId !== data.ownerUserId || cur.external !== data.external) {
      await db.update(schema.syncDeviations).set(data).where(eq(schema.syncDeviations.id, cur.id));
    }
  }
  const seen = new Set(keys);
  const gone = existing.filter((r) => !r.resolvedAt && !seen.has(r.key));
  if (gone.length) await db.update(schema.syncDeviations).set({ resolvedAt: now }).where(inArray(schema.syncDeviations.id, gone.map((r) => r.id)));
  return { offen: found.length, neu, behoben: gone.length, uebergabenGeschlossen, fehler };
}

/** Alarm „bitte kümmern“: je Stufe eine Benachrichtigung für alles, was die Frist neu überschritten hat. */
export async function alertOverdue(workspaceId: string, now = new Date()): Promise<{ salesOps: number; gf: number }> {
  const today = todayIso(now);
  const open = await db.query.syncDeviations.findMany({ where: and(eq(schema.syncDeviations.workspaceId, workspaceId), isNull(schema.syncDeviations.resolvedAt)), orderBy: asc(schema.syncDeviations.firstSeenAt) });
  const due = (r: (typeof open)[number], n: number) => addWorkdays(todayIso(r.firstSeenAt), n) <= today;
  const text = (rows: typeof open, n: number) => (rows.length === 1 ? `Seit ${n} Arbeitstagen nicht im Gleichlauf: ${rows[0]!.kind} – ${rows[0]!.title}` : `${rows.length} Abweichungen sind seit mehr als ${n} Arbeitstagen nicht im Gleichlauf – bitte kümmern`).slice(0, 300);
  const ceo = await roleUserIds(workspaceId, "CEO");
  const ops = await roleUserIds(workspaceId, "SALES_OPS");
  const forOps = open.filter((r) => !r.alertedOpsAt && due(r, OPS_AFTER_WORKDAYS));
  if (forOps.length) {
    await notify(db, { workspaceId, userIds: ops.length ? ops : ceo, kind: "UEBERFAELLIG", title: text(forOps, OPS_AFTER_WORKDAYS), link: "/gleichlauf", dedupeKey: `gleichlauf:ops:${today}:${forOps[0]!.id}` });
    await db.update(schema.syncDeviations).set({ alertedOpsAt: now }).where(inArray(schema.syncDeviations.id, forOps.map((r) => r.id)));
  }
  const forCeo = open.filter((r) => !r.alertedCeoAt && due(r, CEO_AFTER_WORKDAYS));
  if (forCeo.length) {
    await notify(db, { workspaceId, userIds: ceo, kind: "UEBERFAELLIG", title: text(forCeo, CEO_AFTER_WORKDAYS), link: "/gleichlauf", dedupeKey: `gleichlauf:gf:${today}:${forCeo[0]!.id}` });
    await db.update(schema.syncDeviations).set({ alertedCeoAt: now }).where(inArray(schema.syncDeviations.id, forCeo.map((r) => r.id)));
  }
  return { salesOps: forOps.length, gf: forCeo.length };
}

/** Tageslauf je Arbeitsbereich: Übergaben schließen, Liste abgleichen, alarmieren. */
export async function runDriftDaily(deps: DriftDeps = {}): Promise<Record<string, number>> {
  const out = { offen: 0, neu: 0, behoben: 0, uebergabenGeschlossen: 0, alarmSalesOps: 0, alarmGf: 0 };
  const moco = deps.moco !== undefined ? deps.moco : mocoEnabled() ? getMocoClient() : null;
  for (const ws of await db.query.workspaces.findMany({ columns: { id: true } })) {
    const r = await refreshDrift(ws.id, { ...deps, moco });
    const a = await alertOverdue(ws.id, deps.now);
    out.offen += r.offen; out.neu += r.neu; out.behoben += r.behoben; out.uebergabenGeschlossen += r.uebergabenGeschlossen; out.alarmSalesOps += a.salesOps; out.alarmGf += a.gf;
  }
  return out;
}

export type DriftRow = { id: string; hint: { id: string; kind: HintKind } | null; /** e144: darf die angemeldete Person den Hinweis hier selbst entscheiden? Sonst steht, wer es darf. */ canDecide: boolean; source: DriftSource; sourceLabel: string; kind: string; title: string; detail: string; href: string; external: string | null; /** e167: Beschriftung des Links nach draußen (Moco oder SharePoint) */ externalLabel: string; /** e167: Schlüssel zum Ausblenden – nur für Funde ohne Vorgang, die bewusst keinen bekommen */ hideKey: string | null; ownerName: string | null; since: Date; workdays: number; stage: "NEU" | "SALES_OPS" | "GF" };

function stageOf(workdays: number): DriftRow["stage"] {
  return workdays >= CEO_AFTER_WORKDAYS ? "GF" : workdays >= OPS_AFTER_WORKDAYS ? "SALES_OPS" : "NEU";
}

/** Die Liste – älteste zuerst. Vorher wird gespiegelt, damit an der Quelle Erledigtes sofort verschwindet. */
export async function listDrift(actor: Actor, deps: DriftDeps = {}): Promise<{ rows: DriftRow[]; lastCheckAt: string | null; lastCheckError: string | null }> {
  if (!(await canSeeDrift(actor))) throw new ForbiddenError("Diese Liste sehen Geschäftsführung, Sales Operations und Backoffice.");
  await refreshDrift(actor.workspaceId, { ...deps, moco: null });
  const today = todayIso(deps.now);
  const open = await db.query.syncDeviations.findMany({ where: and(eq(schema.syncDeviations.workspaceId, actor.workspaceId), isNull(schema.syncDeviations.resolvedAt)), orderBy: asc(schema.syncDeviations.firstSeenAt) });
  const ownerIds = [...new Set(open.map((r) => r.ownerUserId).filter((x): x is string => !!x))];
  const owners = ownerIds.length ? await db.query.users.findMany({ where: inArray(schema.users.id, ownerIds), columns: { id: true, displayName: true } }) : [];
  const nameOf = new Map(owners.map((u) => [u.id, u.displayName]));
  const sync = await lastSync(actor.workspaceId);
  // e138: Moco-Hinweise lassen sich direkt in der Liste übernehmen oder verwerfen – ein Ort je Aufgabe
  const hintIds = open.filter((r) => r.key.startsWith("hinweis:")).map((r) => r.key.slice(8));
  const hintKinds = new Map((hintIds.length ? await db.query.mocoHints.findMany({ where: inArray(schema.mocoHints.id, hintIds), columns: { id: true, kind: true, subjectType: true } }) : []).map((h) => [h.id, h.kind as HintKind]));
  const hintAtEngagement = new Set((hintIds.length ? await db.query.mocoHints.findMany({ where: and(inArray(schema.mocoHints.id, hintIds), eq(schema.mocoHints.subjectType, "ENGAGEMENT")), columns: { id: true } }) : []).map((h) => h.id));
  // dieselbe Regel wie beim Entscheiden (moco/sync resolveHint): am Einsatz auch Sales Operations und Backoffice, sonst nur Geschäftsführung und Principal
  const { canRunMocoImport } = await import("@/modules/moco/import");
  const importer = canRunMocoImport(actor);
  const rows = open.map((r) => {
    const workdays = workdaysSince(todayIso(r.firstSeenAt), today);
    const hid = r.key.startsWith("hinweis:") ? r.key.slice(8) : null;
    return { id: r.id, hint: hid && hintKinds.has(hid) ? { id: hid, kind: hintKinds.get(hid)! } : null, canDecide: !hid || importer || hintAtEngagement.has(hid), source: r.source as DriftSource, sourceLabel: sourceLabel[r.source as DriftSource] ?? r.source, kind: r.kind, title: r.title, detail: r.detail, externalLabel: /sharepoint/i.test(r.kind) || /sharepoint/i.test(r.external ?? "") ? "in SharePoint" : "in Moco", hideKey: r.key.startsWith("abgleich:") && /ohne Vorgang/.test(r.kind) ? r.key.slice(9) : null, href: r.href, external: r.external, ownerName: r.ownerUserId ? nameOf.get(r.ownerUserId) ?? null : null, since: r.firstSeenAt, workdays, stage: stageOf(workdays) };
  });
  return { rows, lastCheckAt: sync?.at ?? null, lastCheckError: sync?.error ?? null };
}

/** Kurzzählung für Start und Sales-Ops-Sicht. */
export async function driftCounts(actor: Actor, deps: DriftDeps = {}): Promise<{ offen: number; ueberfaellig: number }> {
  if (!(await canSeeDrift(actor))) return { offen: 0, ueberfaellig: 0 };
  const { rows } = await listDrift(actor, deps);
  return { offen: rows.length, ueberfaellig: rows.filter((r) => r.stage !== "NEU").length };
}

/** „Jetzt prüfen“: Abgleich mit Moco und SharePoint neu ziehen, Übergaben schließen, Liste abgleichen. */
export async function checkDriftNow(actor: Actor, deps: DriftDeps = {}): Promise<{ offen: number; behoben: number; uebergabenGeschlossen: number; fehler: string | null }> {
  if (!(await canSeeDrift(actor))) throw new ForbiddenError("Den Abgleich stoßen Geschäftsführung, Sales Operations und Backoffice an.");
  const { dailyCheck } = await import("@/modules/o2o/sync");
  const sync = await dailyCheck(actor.workspaceId, { now: deps.now });
  const moco = deps.moco !== undefined ? deps.moco : mocoEnabled() ? getMocoClient() : null;
  const r = await refreshDrift(actor.workspaceId, { ...deps, moco });
  return { offen: r.offen, behoben: r.behoben, uebergabenGeschlossen: r.uebergabenGeschlossen, fehler: [sync.error, r.fehler].filter(Boolean).join(" · ") || null };
}

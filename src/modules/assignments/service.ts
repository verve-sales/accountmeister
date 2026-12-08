import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError } from "@/lib/errors";
import { EXPIRY_URGENT_DAYS, EXPIRY_WINDOW_DAYS } from "@/lib/window";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { currentPeriod, periodOn } from "@/modules/engagements/service";

/**
 * Assignmentmanager (e49): die Arbeitsoberfläche von Sales Operations, Backoffice und Geschäftsführung auf denselben
 * Daten wie der Accountmeister – alle Einsätze mit Laufzeiten und Konditionen, als Zeitleiste und als Aufgabenliste.
 * Reine Sicht; geändert wird über die bestehenden Abläufe (Einsatz, Verlängerung, Übergabe, Check-in).
 */

const RUNNING = ["VORBEREITUNG", "GEPLANT", "AKTIV", "PAUSIERT", "ENDET"];
const RENEWAL_OPEN = ["ZU_KLAEREN", "MOEGLICH", "IN_ABSTIMMUNG", "ANGEBOTEN"];

export async function canUseAssignments(actor: Actor): Promise<boolean> {
  if (actor.roles.has("SALES_OPS") || hasRole(actor, "CEO") || actor.roles.has("ADMIN")) return true;
  const { isBackoffice } = await import("@/modules/conversion/profile");
  return isBackoffice(actor);
}

export type AsgState = "LAEUFT" | "GEPLANT" | "ENDET_BALD" | "DRINGEND" | "UEBERSCHRITTEN" | "VERLAENGERUNG" | "BEENDET";
export const asgStateLabel: Record<AsgState, string> = { LAEUFT: "läuft", GEPLANT: "geplant", ENDET_BALD: "endet in 8 Wochen", DRINGEND: "endet in 4 Wochen, offen", UEBERSCHRITTEN: "Ende überschritten", VERLAENGERUNG: "Verlängerung läuft", BEENDET: "beendet" };

export type AsgEngagement = {
  id: string;
  personId: string;
  person: string;
  kind: "FREELANCER" | "INTERN";
  accountId: string;
  accountName: string;
  title: string;
  status: string;
  start: string | null;
  end: string | null;
  daysToEnd: number | null;
  state: AsgState;
  renewalStatus: string | null;
  renewalClosed?: boolean;
  /** e107: Strang (Person × Konzern), zu dem der Einsatz gehört */
  strandKey?: string;
  renewalTo: string | null;
  offerNumber: string | null;
  orderReference: string | null;
  mocoProjectId: number | null;
  ek: string | null;
  vk: string | null;
  rateUnit: string;
  scope: string | null;
  /** Freelancer-Vertrag: UNTERSCHRIEBEN | VERSENDET | ENTWURF | null (fehlt) */
  contract: string | null;
  /** Bestellung als Unterlage vorhanden */
  orderDoc: boolean;
  bdName: string;
  nextCheckin: { id: string; version: number; side: string; due: string; overdue: boolean; owner: string } | null;
  overdueFreelancerCheckin?: { id: string; due: string; owner: string } | null;
  checkinDots: string[];
};

export type AsgTask = {
  /** e103: Einsatz, an dem die Aufgabe hängt (für Schnellaktionen) */
  engagementId?: string; key: string; kind: "VERLAENGERUNG" | "BESTELLUNG" | "VERTRAG" | "UEBERGABE" | "CHECKIN" | "ENDE" | "MOCO"; title: string; detail: string; person: string; accountName: string; due: string | null; overdue: boolean; href: string };
export const asgTaskLabel: Record<AsgTask["kind"], string> = { VERLAENGERUNG: "Verlängerung", BESTELLUNG: "Bestellung", VERTRAG: "Vertrag", UEBERGABE: "Übergabe", CHECKIN: "Check-in", ENDE: "Einsatzende", MOCO: "Moco" };

export type AsgOverview = {
  today: string;
  engagements: AsgEngagement[];
  tasks: AsgTask[];
  kpis: { freelancer: number; intern: number; ending: number; renewals: number; contractsOpen: number; ordersOpen: number; handovers: number; checkinsOverdue: number };
};

const de = (iso: string | null) => (iso ? iso.split("-").reverse().join(".") : "?");
const dayDiff = (a: string, b: string) => Math.round((new Date(a).getTime() - new Date(b).getTime()) / 86400000);

export async function asgOverview(actor: Actor, opts: { includeEndedDays?: number } = {}): Promise<AsgOverview> {
  if (!(await canUseAssignments(actor))) throw new ForbiddenError("Zeitleiste und Konditionen nutzen Sales Operations, Backoffice und Geschäftsführung.");
  const ws = actor.workspaceId;
  const today = todayIso();
  const endedSince = plusDaysIso(today, -(opts.includeEndedDays ?? 60));
  const all = await db.query.engagements.findMany({ where: eq(schema.engagements.workspaceId, ws), orderBy: [asc(schema.engagements.plannedEnd)] });
  const engs = all.filter((e) => RUNNING.includes(e.status) || (e.status === "ABGESCHLOSSEN" && (e.actualEnd ?? e.plannedEnd ?? "") >= endedSince));
  if (!engs.length) return { today, engagements: [], tasks: [], kpis: { freelancer: 0, intern: 0, ending: 0, renewals: 0, contractsOpen: 0, ordersOpen: 0, handovers: 0, checkinsOverdue: 0 } };
  const ids = engs.map((e) => e.id);
  // Red Team e63: Den Assignmentmanager darf auch die Administration öffnen – den EK sehen aber nur GF, Sales Ops und Backoffice
  const { canSeeContractual } = await import("@/modules/conversion/profile");
  const seesEk = await canSeeContractual(actor);
  const [accounts, fls, users, periods, renewals, checkins, links, handovers] = await Promise.all([
    db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(engs.map((e) => e.accountId))]), columns: { id: true, name: true } }),
    db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, [...new Set(engs.map((e) => e.freelancerId).filter((x): x is string => !!x)), "-"]), columns: { id: true, displayName: true, ekRate: true, ekUnit: true } }),
    db.query.users.findMany({ where: eq(schema.users.workspaceId, ws), columns: { id: true, displayName: true } }),
    db.query.engagementPeriods.findMany({ where: and(inArray(schema.engagementPeriods.engagementId, ids), isNull(schema.engagementPeriods.supersededById)), orderBy: [desc(schema.engagementPeriods.validFrom), desc(schema.engagementPeriods.createdAt)] }),
    db.query.renewalDecisions.findMany({ where: inArray(schema.renewalDecisions.engagementId, ids), orderBy: desc(schema.renewalDecisions.createdAt) }),
    db.query.checkins.findMany({ where: and(inArray(schema.checkins.engagementId, ids), inArray(schema.checkins.status, ["FAELLIG", "ANGEFRAGT", "GEPLANT"])), orderBy: asc(schema.checkins.dueDate) }),
    db.query.engagementDocuments.findMany({ where: inArray(schema.engagementDocuments.engagementId, ids) }),
    db.query.backofficeHandovers.findMany({ where: and(eq(schema.backofficeHandovers.workspaceId, ws), eq(schema.backofficeHandovers.status, "OFFEN")), orderBy: asc(schema.backofficeHandovers.createdAt) }),
  ]);
  const docs = links.length ? await db.query.contractDocuments.findMany({ where: inArray(schema.contractDocuments.id, [...new Set(links.map((l) => l.documentId))]) }) : [];
  const an = new Map(accounts.map((a) => [a.id, a.name]));
  const fn = new Map(fls.map((f) => [f.id, f]));
  const un = new Map(users.map((u) => [u.id, u.displayName]));
  const rank: Record<string, number> = { UNTERSCHRIEBEN: 3, VERSENDET: 2, ENTWURF: 1 };

  // e102: Einsätze mit Folgeeinsatz derselben Person gelten als verlängert – keine Aufgabe „Verlängerung klären“
  const { successorsFor } = await import("@/modules/engagements/care");
  const succ = await successorsFor(engs.filter((e) => RUNNING.includes(e.status)));
  const engagements: AsgEngagement[] = engs.map((e) => {
    const fl = e.freelancerId ? fn.get(e.freelancerId) : null;
    const p = periodOn(periods.filter((x) => x.engagementId === e.id), todayIso()) ?? currentPeriod(periods.filter((x) => x.engagementId === e.id));
    const ren = renewals.find((r) => r.engagementId === e.id) ?? null;
    const openRen = ren && RENEWAL_OPEN.includes(ren.status) ? ren : null;
    const myDocs = docs.filter((d) => links.some((l) => l.engagementId === e.id && l.documentId === d.id));
    const contracts = myDocs.filter((d) => d.side === "FREELANCER" && ["EINZELBEAUFTRAGUNG", "NACHTRAG", "RAHMENVERTRAG"].includes(d.docType) && d.signedStatus !== "GEKUENDIGT");
    const contract = contracts.sort((a, b) => (rank[b.signedStatus] ?? 0) - (rank[a.signedStatus] ?? 0))[0]?.signedStatus ?? null;
    const end = e.actualEnd ?? e.plannedEnd ?? null;
    const daysToEnd = end ? dayDiff(end, today) : null;
    const ci = checkins.filter((c) => c.engagementId === e.id);
    const next = ci[0] ?? null;
    // e141: der überfällige Freelancer-Check-in zählt auch dann, wenn der Kunden-Check-in früher fällig ist
    const flOverdue = ci.find((c) => c.side === "FREELANCER" && c.dueDate < today) ?? null;
    let state: AsgState = "LAEUFT";
    if (["ABGESCHLOSSEN", "ABGEBROCHEN"].includes(e.status)) state = "BEENDET";
    else if (["VORBEREITUNG", "GEPLANT"].includes(e.status)) state = "GEPLANT";
    else if (daysToEnd !== null && daysToEnd < 0) state = "UEBERSCHRITTEN";
    else if (succ.has(e.id)) state = "LAEUFT";
    else if (openRen && openRen.proposedTo && openRen.status !== "MOEGLICH") state = "VERLAENGERUNG";
    else if (daysToEnd !== null && daysToEnd <= EXPIRY_URGENT_DAYS && e.status !== "ENDET") state = "DRINGEND";
    else if (daysToEnd !== null && daysToEnd <= EXPIRY_WINDOW_DAYS && e.status !== "ENDET") state = "ENDET_BALD";
    return {
      id: e.id,
      personId: e.freelancerId ? `fl:${e.freelancerId}` : `u:${e.internalUserId ?? e.id}`,
      person: fl?.displayName ?? (e.internalUserId ? un.get(e.internalUserId) ?? "?" : "?"),
      kind: e.freelancerId ? "FREELANCER" : "INTERN",
      accountId: e.accountId,
      accountName: an.get(e.accountId) ?? "?",
      title: e.title,
      status: e.status,
      start: e.actualStart ?? e.plannedStart ?? null,
      end,
      daysToEnd,
      state,
      renewalStatus: openRen?.status ?? null,
      // e103: zuletzt entschieden „endet“ bzw. erledigt (Folgeeinsatz, verschobenes Ende) – keine Verlängerungsaufgabe
      renewalClosed: !openRen && !!ren && ["ABGELEHNT", "ERLEDIGT"].includes(ren.status),
      renewalTo: openRen?.proposedTo ?? null,
      offerNumber: ren?.offerNumber ?? null,
      orderReference: e.orderReference ?? null,
      mocoProjectId: e.mocoProjectId ?? null,
      ek: seesEk && e.freelancerId ? p?.ek ?? fl?.ekRate ?? null : null,
      vk: p?.vk ?? null,
      rateUnit: p?.rateUnit ?? (e.freelancerId && !p?.ek ? fl?.ekUnit ?? "TAG" : "TAG"),
      scope: p?.scopeAmount ? `${p.scopeAmount} ${p.scopeUnit === "TAGE_PRO_WOCHE" ? "T./Woche" : p.scopeUnit === "STUNDEN_PRO_WOCHE" ? "Std./Woche" : p.scopeUnit === "PROZENT" ? "%" : p.scopeUnit === "TAGE_GESAMT" ? "Tage" : ""}`.trim() : null,
      contract: e.freelancerId ? contract : null,
      orderDoc: myDocs.some((d) => d.side === "KUNDE" && d.docType === "BESTELLUNG"),
      bdName: un.get(e.bdUserId) ?? "?",
      overdueFreelancerCheckin: flOverdue ? { id: flOverdue.id, due: flOverdue.dueDate, owner: un.get(flOverdue.ownerUserId) ?? "?" } : null,
      nextCheckin: next ? { id: next.id, version: next.version, side: next.side, due: next.dueDate, overdue: next.dueDate < today, owner: un.get(next.ownerUserId) ?? "?" } : null,
      checkinDots: ci.map((c) => c.dueDate),
    };
  });

  // Aufgaben: was Sales Operations und Backoffice jetzt tun müssen – nach Fälligkeit
  const kz = await (await import("@/modules/kennzahlen/einsaetze")).einsatzKennzahlen(actor);
  const tasks: AsgTask[] = [];
  const live = engagements.filter((e) => e.state !== "BEENDET");
  // e105 (Etappe B): Folge, Ende und Bestellnummer kommen aus der einen Ableitung des Strangs
  const { strandStates } = await import("@/modules/strands/state");
  const derived = await strandStates(ws, today);
  for (const e of engagements) e.strandKey = derived.byEngagement.get(e.id)?.key;
  for (const e of live) {
    const href = `/einsaetze/${e.id}`;
    const base = { person: e.person, accountName: e.accountName };
    for (const p of derived.byEngagement.get(e.id)?.points.filter((x) => x.engagementId === e.id) ?? []) {
      if (p.kind === "ENDE") tasks.push({ key: p.key, engagementId: e.id, kind: "ENDE", title: p.title, detail: p.detail, ...base, due: p.due, overdue: true, href });
      else if (p.kind === "FOLGE" || p.kind === "NACHHALTEN") tasks.push({ key: p.key, engagementId: e.id, kind: "VERLAENGERUNG", title: p.title, detail: p.title.endsWith("umsetzen (Angebot, Bestellung, Vertrag)") ? (e.offerNumber ? `Angebot ${e.offerNumber}` : "noch kein Angebot – im AM erzeugen oder aus SharePoint übernehmen") : p.detail, ...base, due: p.due, overdue: p.overdue, href: `${href}#verlaengerung` });
      else if (p.kind === "MOCO" && p.caseId) tasks.push({ key: p.key, engagementId: e.id, kind: "MOCO", title: p.title, detail: p.detail, ...base, due: null, overdue: false, href: `/angebot-bestellung/${p.caseId}#moco` });
      else if (p.kind === "BESTELLNUMMER") tasks.push({ key: p.key, engagementId: e.id, kind: "BESTELLUNG", title: p.title, detail: e.orderDoc ? "Bestellung liegt vor – Nummer nachtragen" : "Bestellung des Kunden steht aus", ...base, due: null, overdue: false, href });
    }
    if (["AKTIV", "PAUSIERT", "GEPLANT"].includes(e.status)) {
      if (e.kind === "FREELANCER" && e.contract !== "UNTERSCHRIEBEN") tasks.push({ key: `fv:${e.id}`, kind: "VERTRAG", title: e.contract === "VERSENDET" ? "Freelancer-Vertrag: Unterschrift fehlt" : e.contract === "ENTWURF" ? "Freelancer-Vertrag versenden" : "Freelancer-Vertrag erzeugen", detail: e.contract ? `Stand: ${e.contract.toLowerCase()}` : "noch keine Unterlage", ...base, due: null, overdue: false, href: `${href}#vertraege` });
    }
    if (e.overdueFreelancerCheckin) tasks.push({ key: `ci:${e.overdueFreelancerCheckin.id}`, engagementId: e.id, kind: "CHECKIN", title: "Freelancer-Check-in überfällig", detail: `zuständig ${e.overdueFreelancerCheckin.owner}`, ...base, due: e.overdueFreelancerCheckin.due, overdue: true, href: "/assignments/checkins" });
  }
  const { handoverTask } = await import("@/modules/conversion/handover");
  for (const h of handovers) {
    const p = h.payload as { person?: string; kunde?: string };
    tasks.push({ key: `ho:${h.id}`, kind: "UEBERGABE", title: handoverTask[h.kind] ?? "Übergabe quittieren", detail: `seit ${de(h.createdAt.toISOString().slice(0, 10))}`, person: p.person ?? "?", accountName: p.kunde ?? "?", due: h.createdAt.toISOString().slice(0, 10), overdue: dayDiff(today, h.createdAt.toISOString().slice(0, 10)) > 2, href: `/uebergaben/${h.id}` });
  }
  // Reihenfolge: was Fristen hat zuerst (Ende, Verlängerung, Übergabe, Check-in), dann fehlende Unterlagen
  const prio: Record<AsgTask["kind"], number> = { ENDE: 0, VERLAENGERUNG: 1, UEBERGABE: 2, CHECKIN: 3, VERTRAG: 4, BESTELLUNG: 5, MOCO: 6 };
  tasks.sort((a, b) => prio[a.kind] - prio[b.kind] || Number(b.overdue) - Number(a.overdue) || (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.person.localeCompare(b.person, "de"));

  const flLive = live.filter((e) => e.kind === "FREELANCER");
  return {
    today,
    engagements,
    tasks,
    kpis: {
      freelancer: new Set(flLive.filter((e) => ["AKTIV", "PAUSIERT", "ENDET"].includes(e.status)).map((e) => e.personId)).size,
      intern: new Set(live.filter((e) => e.kind === "INTERN" && ["AKTIV", "PAUSIERT", "ENDET"].includes(e.status)).map((e) => e.personId)).size,
      // e153: eine Quelle – dieselben Zahlen wie Start, Einsatzliste und Verlängerungen
      ending: kz.n.endetOhneEntscheidung,
      renewals: kz.n.verlaengerungZuEntscheiden,
      contractsOpen: kz.n.freelancerVertragOffen,
      ordersOpen: kz.n.bestellnummerFehlt,
      handovers: handovers.length,
      checkinsOverdue: tasks.filter((t) => t.kind === "CHECKIN").length,
    },
  };
}

export type AsgCheckin = { id: string; version: number; engagementId: string; side: string; due: string; overdue: boolean; status: string; person: string; accountName: string; owner: string; lastNote: string | null };

/** Alle offenen Check-ins (Freelancer-Seite zuerst) – Sales Operations führt die Freelancer-Check-ins. */
export async function asgCheckins(actor: Actor): Promise<AsgCheckin[]> {
  if (!(await canUseAssignments(actor))) throw new ForbiddenError("Zeitleiste und Konditionen nutzen Sales Operations, Backoffice und Geschäftsführung.");
  const today = todayIso();
  const rows = await db.query.checkins.findMany({ where: and(eq(schema.checkins.workspaceId, actor.workspaceId), inArray(schema.checkins.status, ["FAELLIG", "ANGEFRAGT", "GEPLANT"])), orderBy: asc(schema.checkins.dueDate) });
  if (!rows.length) return [];
  const engs = await db.query.engagements.findMany({ where: inArray(schema.engagements.id, [...new Set(rows.map((r) => r.engagementId))]) });
  const live = new Map(engs.filter((e) => RUNNING.includes(e.status)).map((e) => [e.id, e]));
  const [accounts, fls, users, done] = await Promise.all([
    db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(engs.map((e) => e.accountId)), "-"]), columns: { id: true, name: true } }),
    db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, [...new Set(engs.map((e) => e.freelancerId).filter((x): x is string => !!x)), "-"]), columns: { id: true, displayName: true } }),
    db.query.users.findMany({ where: eq(schema.users.workspaceId, actor.workspaceId), columns: { id: true, displayName: true } }),
    db.query.checkins.findMany({ where: and(inArray(schema.checkins.engagementId, [...live.keys(), "-"]), eq(schema.checkins.status, "ERLEDIGT")), orderBy: desc(schema.checkins.heldAt) }),
  ]);
  const an = new Map(accounts.map((a) => [a.id, a.name]));
  const fn = new Map(fls.map((f) => [f.id, f.displayName]));
  const un = new Map(users.map((u) => [u.id, u.displayName]));
  return rows
    .filter((r) => live.has(r.engagementId))
    .map((r) => {
      const e = live.get(r.engagementId)!;
      return { id: r.id, version: r.version, engagementId: e.id, side: r.side, due: r.dueDate, overdue: r.dueDate < today, status: r.status, person: e.freelancerId ? fn.get(e.freelancerId) ?? "?" : un.get(e.internalUserId ?? "") ?? "?", accountName: an.get(e.accountId) ?? "?", owner: un.get(r.ownerUserId) ?? "?", lastNote: done.find((d) => d.engagementId === e.id && d.side === r.side)?.note?.split("\n")[0]?.slice(0, 120) ?? null };
    })
    .sort((a, b) => (a.side === b.side ? a.due.localeCompare(b.due) : a.side === "FREELANCER" ? -1 : 1));
}

// ---------------------------------------------------------------------------
// e55: Chancen in der Zeitleiste – wer ist wo im Gespräch, in welcher Phase
// ---------------------------------------------------------------------------

/** Phasen in aufsteigender Verbindlichkeit (Darstellung: eine Farbe, von hell nach kräftig). */
export type AsgOppPhase = "VERMUTET" | "ANFRAGE" | "BESTAETIGT" | "ANGEBOT" | "AUSWAHL";
export const asgOppPhaseLabel: Record<AsgOppPhase, string> = { VERMUTET: "vermutet", ANFRAGE: "Anfrage", BESTAETIGT: "Bedarf bestätigt", ANGEBOT: "Profil/Angebot verschickt", AUSWAHL: "ausgewählt, Bestellung offen" };
const PHASE_RANK: AsgOppPhase[] = ["VERMUTET", "ANFRAGE", "BESTAETIGT", "ANGEBOT", "AUSWAHL"];
const OPP_PHASE: Record<string, AsgOppPhase> = { ANTIZIPIERT: "VERMUTET", IN_KLAERUNG: "ANFRAGE", BESTAETIGT: "BESTAETIGT", PROFIL_ANGEBOT_VORGESTELLT: "ANGEBOT", AUSWAHL_BESTELLUNG: "AUSWAHL" };
const CAND_PHASE: Record<string, AsgOppPhase> = { FREIGEGEBEN: "BESTAETIGT", VORGESTELLT: "ANGEBOT", INTERVIEW: "ANGEBOT", AUSGEWAEHLT: "AUSWAHL" };
const CAND_OPEN = ["IDENTIFIZIERT", "KONTAKT", "QUALIFIZIERT", "VORGESCHLAGEN", "FREIGEGEBEN", "VORGESTELLT", "INTERVIEW", "AUSGEWAEHLT"];

export type AsgOpportunity = {
  id: string; // Kandidatur bzw. case:<Vorgang>
  opportunityId: string;
  positionId: string;
  personId: string;
  person: string;
  kind: "FREELANCER" | "INTERN";
  accountName: string;
  title: string;
  phase: AsgOppPhase;
  start: string;
  end: string;
  /** Zeitraum geschätzt (Position ohne Start bzw. Ende) */
  estimated: boolean;
  /** Überschneidung mit einem Einsatz oder einer anderen Chance derselben Person */
  conflict: string | null;
  /** e72: Angebot aus „Angebot & Bestellung“ – eigener Link und Hinweis (z. B. parallel zum laufenden Einsatz) */
  href?: string;
  note?: string | null;
};

export async function asgOpportunities(actor: Actor, engagements: AsgEngagement[], opts: { visibleOnly?: boolean } = {}): Promise<{ items: AsgOpportunity[]; withoutPerson: number }> {
  // e96: visibleOnly – BD und Principal sehen auf ihrer Zeitleiste die Chancen der Kunden, die sie ohnehin sehen (ohne Konditionen)
  let visible: Set<string> | null = null;
  if (opts.visibleOnly) visible = new Set((await (await import("@/modules/accounts/service")).listVisibleAccounts(actor)).map((a) => a.id));
  else if (!(await canUseAssignments(actor))) throw new ForbiddenError("Zeitleiste und Konditionen nutzen Sales Operations, Backoffice und Geschäftsführung.");
  const ws = actor.workspaceId;
  const today = todayIso();
  const opps = (await db.query.opportunities.findMany({ where: and(eq(schema.opportunities.workspaceId, ws), inArray(schema.opportunities.status, Object.keys(OPP_PHASE) as never[])), columns: { id: true, title: true, status: true, accountId: true, kind: true, horizon: true } })).filter((o) => !visible || visible.has(o.accountId));
  if (!opps.length) return { items: [], withoutPerson: 0 };
  const positions = await db.query.staffingPositions.findMany({ where: and(inArray(schema.staffingPositions.opportunityId, opps.map((o) => o.id)), inArray(schema.staffingPositions.status, ["ENTWURF", "OFFEN", "PAUSIERT"])) });
  const cands = positions.length ? await db.query.candidacies.findMany({ where: and(inArray(schema.candidacies.positionId, positions.map((p) => p.id)), eq(schema.candidacies.isActive, true), inArray(schema.candidacies.status, CAND_OPEN)) }) : [];
  const [accounts, fls, users] = await Promise.all([
    db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(opps.map((o) => o.accountId))]), columns: { id: true, name: true } }),
    db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, [...new Set(cands.map((c) => c.freelancerId).filter((x): x is string => !!x)), "-"]), columns: { id: true, displayName: true } }),
    db.query.users.findMany({ where: eq(schema.users.workspaceId, ws), columns: { id: true, displayName: true } }),
  ]);
  const an = new Map(accounts.map((a) => [a.id, a.name]));
  const fn = new Map(fls.map((f) => [f.id, f.displayName]));
  const un = new Map(users.map((u) => [u.id, u.displayName]));
  const om = new Map(opps.map((o) => [o.id, o]));
  const pm = new Map(positions.map((p) => [p.id, p]));
  const items: AsgOpportunity[] = cands
    .filter((c) => c.freelancerId || c.internalUserId)
    .map((c) => {
      const pos = pm.get(c.positionId)!;
      const o = om.get(pos.opportunityId)!;
      const a = OPP_PHASE[o.status] ?? "ANFRAGE";
      const b = CAND_PHASE[c.status];
      const phase = b && PHASE_RANK.indexOf(b) > PHASE_RANK.indexOf(a) ? b : a;
      const start = pos.desiredStart && pos.desiredStart > today ? pos.desiredStart : pos.desiredStart ?? today;
      const end = pos.plannedEnd && pos.plannedEnd > start ? pos.plannedEnd : plusDaysIso(start, 90);
      return {
        id: c.id,
        opportunityId: o.id,
        positionId: pos.id,
        personId: c.freelancerId ? `fl:${c.freelancerId}` : `u:${c.internalUserId}`,
        person: c.freelancerId ? fn.get(c.freelancerId) ?? "?" : un.get(c.internalUserId!) ?? "?",
        kind: c.freelancerId ? ("FREELANCER" as const) : ("INTERN" as const),
        accountName: an.get(o.accountId) ?? "?",
        title: pos.title || o.title,
        phase,
        start,
        end,
        estimated: !pos.desiredStart || !pos.plannedEnd,
        conflict: null,
      };
    })
    // Chancen, die schon vorbei sind, interessieren hier nicht
    .filter((x) => x.end >= today);
  // Konflikte: Überschneidung mit laufendem Einsatz oder anderer Chance derselben Person
  const overlap = (s1: string, e1: string, s2: string, e2: string) => s1 <= e2 && s2 <= e1;
  for (const it of items) {
    const eng = engagements.find((e) => e.personId === it.personId && e.state !== "BEENDET" && overlap(it.start, it.end, e.start ?? "0000-01-01", e.renewalTo && e.renewalTo > (e.end ?? "") ? e.renewalTo : e.end ?? "9999-12-31"));
    const other = items.find((x) => x !== it && x.personId === it.personId && x.opportunityId !== it.opportunityId && overlap(it.start, it.end, x.start, x.end));
    it.conflict = eng ? `überschneidet sich mit dem Einsatz bei ${eng.accountName}${eng.end ? ` (bis ${de(eng.end)})` : ""}` : other ? `überschneidet sich mit der Chance bei ${other.accountName}` : null;
  }
  const staffed = new Set(cands.map((c) => c.positionId));
  const freePositions = positions.filter((p) => !staffed.has(p.id) && om.has(p.opportunityId));
  // e96: Chancen ohne benannte Person – je offene Position bzw. je Chance ohne Position eine Zeile unter „Noch ohne Person“
  const withPerson = new Set(items.map((i) => i.opportunityId));
  const withPosition = new Set(positions.map((p) => p.opportunityId));
  const open: AsgOpportunity[] = [];
  for (const p of freePositions) {
    if (withPerson.has(p.opportunityId)) continue;
    const o = om.get(p.opportunityId)!;
    const h = horizonRange(o.horizon, today);
    const start = p.desiredStart && p.desiredStart > today ? p.desiredStart : p.desiredStart ?? h.start;
    const end = p.plannedEnd && p.plannedEnd > start ? p.plannedEnd : h.end > start ? h.end : plusDaysIso(start, 90);
    open.push({ id: `pos:${p.id}`, opportunityId: o.id, positionId: p.id, personId: "open", person: "Noch ohne Person", kind: p.resourceKind === "INTERN" ? "INTERN" : "FREELANCER", accountName: an.get(o.accountId) ?? "?", title: p.title || o.title, phase: OPP_PHASE[o.status] ?? "ANFRAGE", start, end, estimated: !p.desiredStart || !p.plannedEnd, conflict: null });
  }
  for (const o of opps) {
    if (withPerson.has(o.id) || withPosition.has(o.id)) continue;
    const h = horizonRange(o.horizon, today);
    open.push({ id: `opp:${o.id}`, opportunityId: o.id, positionId: "", personId: "open", person: "Noch ohne Person", kind: o.kind === "VERVE_EXPERTE" ? "INTERN" : "FREELANCER", accountName: an.get(o.accountId) ?? "?", title: o.title, phase: OPP_PHASE[o.status] ?? "ANFRAGE", start: h.start, end: h.end, estimated: !h.exact, conflict: null });
  }
  const all = [...items, ...open.filter((x) => x.end >= today)];
  return { items: all.sort((x, y) => x.start.localeCompare(y.start)), withoutPerson: freePositions.length };
}

/**
 * e96: Zeitraum aus dem Freitext-Horizont einer Chance – „ab 01.01.2027, Laufzeit 6 Monate“, „2027-01“, „Q2 2027“,
 * „ab März 2027“. Ohne Angabe: ab heute drei Monate (geschätzt).
 */
export function horizonRange(horizon: string | null, today: string): { start: string; end: string; exact: boolean } {
  const h = (horizon ?? "").toLowerCase();
  let start: string | null = null;
  let m: RegExpMatchArray | null;
  if ((m = h.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/))) start = `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  else if ((m = h.match(/(\d{4})-(\d{2})(?:-(\d{2}))?/))) start = `${m[1]}-${m[2]}-${m[3] ?? "01"}`;
  else if ((m = h.match(/q([1-4])\s*\/?\s*(\d{4})/))) start = `${m[2]}-${String((Number(m[1]) - 1) * 3 + 1).padStart(2, "0")}-01`;
  else {
    const months = ["januar", "februar", "märz", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "dezember"];
    const mm = h.match(/(januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember)\s+(\d{4})/);
    if (mm) start = `${mm[2]}-${String(months.indexOf(mm[1]!) + 1).padStart(2, "0")}-01`;
  }
  const dur = h.match(/(\d{1,2})\s*monat/);
  const s = start && start > today ? start : today;
  let end = plusDaysIso(s, 90);
  if (dur) {
    const d = new Date(`${s}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + Number(dur[1]));
    d.setUTCDate(d.getUTCDate() - 1);
    end = d.toISOString().slice(0, 10);
  }
  return { start: s, end, exact: !!start && !!dur };
}

/**
 * e72: Versendete Angebote aus „Angebot & Bestellung“ auf der Zeitleiste – je Vorgang ein Balken in der Phase „Angebot“,
 * auch ohne Position und Kandidatur. Mehrere Angebote derselben Person stehen untereinander. Verlängerungsangebote
 * erscheinen am laufenden Einsatz und werden hier nicht doppelt gezeigt.
 */
export async function asgOffers(actor: Actor, engagements: AsgEngagement[]): Promise<AsgOpportunity[]> {
  if (!(await canUseAssignments(actor))) throw new ForbiddenError("Zeitleiste und Konditionen nutzen Sales Operations, Backoffice und Geschäftsführung.");
  const today = todayIso();
  const cases = await db.query.orderCases.findMany({ where: and(eq(schema.orderCases.workspaceId, actor.workspaceId), eq(schema.orderCases.status, "ANGEBOT_VERSENDET"), eq(schema.orderCases.isRenewal, false)) });
  const open = cases.filter((c) => c.opportunityId && (c.freelancerId || c.internalUserId || c.personName));
  if (!open.length) return [];
  const accIds = [...new Set(open.flatMap((c) => [c.endCustomerAccountId, c.partnerAccountId]).filter((x): x is string => !!x))];
  const [accounts, fls, users] = await Promise.all([
    accIds.length ? db.query.accounts.findMany({ where: inArray(schema.accounts.id, accIds), columns: { id: true, name: true } }) : [],
    db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, [...new Set(open.map((c) => c.freelancerId).filter((x): x is string => !!x)), "-"]), columns: { id: true, displayName: true } }),
    db.query.users.findMany({ where: eq(schema.users.workspaceId, actor.workspaceId), columns: { id: true, displayName: true } }),
  ]);
  const an = new Map(accounts.map((a) => [a.id, a.name]));
  const fn = new Map(fls.map((f) => [f.id, f.displayName]));
  const un = new Map(users.map((u) => [u.id, u.displayName]));
  const overlap = (s1: string, e1: string, s2: string, e2: string) => s1 <= e2 && s2 <= e1;
  return open
    .map((c) => {
      const start = c.startDate ?? today;
      const end = c.endDate && c.endDate > start ? c.endDate : plusDaysIso(start, 90);
      const personId = c.freelancerId ? `fl:${c.freelancerId}` : c.internalUserId ? `u:${c.internalUserId}` : `n:${c.personName}`;
      const accountName = an.get(c.endCustomerAccountId ?? "") ?? c.endCustomerHint ?? an.get(c.partnerAccountId ?? "") ?? "?";
      const eng = engagements.find((e) => e.personId === personId && e.state !== "BEENDET" && overlap(start, end, e.start ?? "0000-01-01", e.renewalTo && e.renewalTo > (e.end ?? "") ? e.renewalTo : e.end ?? "9999-12-31"));
      return {
        id: `case:${c.id}`,
        opportunityId: c.opportunityId!,
        positionId: "",
        personId,
        person: (c.freelancerId ? fn.get(c.freelancerId) : c.internalUserId ? un.get(c.internalUserId) : null) ?? c.personName ?? "?",
        kind: c.internalUserId ? ("INTERN" as const) : ("FREELANCER" as const),
        accountName,
        title: `${c.role ?? "Angebot"} · Angebot ${c.offerNumber ?? c.number}`,
        phase: "ANGEBOT" as const,
        start,
        end,
        estimated: !c.startDate || !c.endDate,
        // parallel zum laufenden Einsatz ist bei Angeboten üblich (zweites Kontingent) – Hinweis, kein Alarm
        conflict: null,
        note: eng ? `parallel zum Einsatz bei ${eng.accountName}` : null,
        href: `/angebot-bestellung/${c.id}`,
      };
    })
    .filter((x) => x.end >= today)
    .sort((x, y) => x.start.localeCompare(y.start));
}

// ---------------------------------------------------------------------------
// e57: Vermittler-Anfragen (Hays, Gulp …) – bearbeiten Sales Operations und Geschäftsführung
// ---------------------------------------------------------------------------

export const INTERMEDIARY_EXPIRY_DAYS = 14;
const REQ_OPEN = ["ANTIZIPIERT", "IN_KLAERUNG", "BESTAETIGT", "PROFIL_ANGEBOT_VORGESTELLT", "AUSWAHL_BESTELLUNG"] as const;

export type IntermediaryRequest = { opportunityId: string; title: string; intermediary: string; endCustomer: string | null; person: string | null; phase: AsgOppPhase; rate: string | null; start: string | null; ageDays: number; expiresInDays: number | null };

export async function asgIntermediaryRequests(actor: Actor): Promise<IntermediaryRequest[]> {
  if (!(await canUseAssignments(actor))) throw new ForbiddenError("Zeitleiste und Konditionen nutzen Sales Operations, Backoffice und Geschäftsführung.");
  const ws = actor.workspaceId;
  const accounts = await db.query.accounts.findMany({ where: and(eq(schema.accounts.workspaceId, ws), eq(schema.accounts.accountKind, "VERMITTLER")), columns: { id: true, name: true } });
  if (!accounts.length) return [];
  const opps = await db.query.opportunities.findMany({ where: and(inArray(schema.opportunities.accountId, accounts.map((a) => a.id)), inArray(schema.opportunities.status, [...REQ_OPEN])), orderBy: desc(schema.opportunities.createdAt) });
  if (!opps.length) return [];
  const positions = await db.query.staffingPositions.findMany({ where: inArray(schema.staffingPositions.opportunityId, opps.map((o) => o.id)) });
  const cands = positions.length ? await db.query.candidacies.findMany({ where: and(inArray(schema.candidacies.positionId, positions.map((p) => p.id)), eq(schema.candidacies.isActive, true)) }) : [];
  const [fls, users] = await Promise.all([
    db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, [...new Set(cands.map((c) => c.freelancerId).filter((x): x is string => !!x)), "-"]), columns: { id: true, displayName: true } }),
    db.query.users.findMany({ where: eq(schema.users.workspaceId, ws), columns: { id: true, displayName: true } }),
  ]);
  const an = new Map(accounts.map((a) => [a.id, a.name]));
  const today = todayIso();
  return opps.map((o) => {
    const pos = positions.filter((p) => p.opportunityId === o.id);
    const c = cands.find((x) => pos.some((p) => p.id === x.positionId)) ?? null;
    const person = c ? (c.freelancerId ? fls.find((f) => f.id === c.freelancerId)?.displayName : users.find((u) => u.id === c.internalUserId)?.displayName) ?? null : null;
    const a = OPP_PHASE[o.status] ?? "ANFRAGE";
    const b = c ? CAND_PHASE[c.status] : undefined;
    const phase = b && PHASE_RANK.indexOf(b) > PHASE_RANK.indexOf(a) ? b : a;
    const age = dayDiff(today, o.updatedAt.toISOString().slice(0, 10));
    return {
      opportunityId: o.id,
      title: o.title,
      intermediary: an.get(o.accountId) ?? "?",
      endCustomer: o.endCustomerNote,
      person,
      phase,
      rate: c?.vkRate ? `${String(c.vkRate).replace(".", ",")} €/${c.rateUnit === "STUNDE" ? "Std." : "Tag"}` : null,
      start: pos[0]?.desiredStart ?? null,
      ageDays: age,
      expiresInDays: PHASE_RANK.indexOf(phase) < PHASE_RANK.indexOf("ANGEBOT") ? Math.max(INTERMEDIARY_EXPIRY_DAYS - age, 0) : null,
    };
  });
}

async function requireRequest(actor: Actor, opportunityId: string) {
  if (!(await canUseAssignments(actor))) throw new ForbiddenError("Vermittler-Anfragen bearbeiten Sales Operations und Geschäftsführung.");
  const o = await db.query.opportunities.findFirst({ where: and(eq(schema.opportunities.id, opportunityId), eq(schema.opportunities.workspaceId, actor.workspaceId)) });
  if (!o) throw new ForbiddenError("Anfrage nicht gefunden.");
  const acc = await db.query.accounts.findFirst({ where: eq(schema.accounts.id, o.accountId), columns: { accountKind: true } });
  if (acc?.accountKind !== "VERMITTLER") throw new ForbiddenError("Das ist keine Vermittler-Anfrage.");
  return o;
}

/** „CV verschickt“: Chance und Kandidaturen auf „vorgestellt“ – ab hier wird sie zum Lead für Moco. */
export async function markRequestProfileSent(actor: Actor, opportunityId: string) {
  const o = await requireRequest(actor, opportunityId);
  const positions = await db.query.staffingPositions.findMany({ where: eq(schema.staffingPositions.opportunityId, o.id), columns: { id: true } });
  await db.transaction(async (tx) => {
    if (["ANTIZIPIERT", "IN_KLAERUNG", "BESTAETIGT"].includes(o.status)) await tx.update(schema.opportunities).set({ status: "PROFIL_ANGEBOT_VORGESTELLT", version: o.version + 1, updatedAt: new Date() }).where(eq(schema.opportunities.id, o.id));
    if (positions.length) {
      const cands = await tx.query.candidacies.findMany({ where: and(inArray(schema.candidacies.positionId, positions.map((p) => p.id)), eq(schema.candidacies.isActive, true), inArray(schema.candidacies.status, ["IDENTIFIZIERT", "KONTAKT", "QUALIFIZIERT", "VORGESCHLAGEN", "FREIGEGEBEN"])) });
      for (const c of cands) {
        await tx.update(schema.candidacies).set({ status: "VORGESTELLT", updatedAt: new Date() }).where(eq(schema.candidacies.id, c.id));
        await tx.insert(schema.candidacyEvents).values({ workspaceId: actor.workspaceId, candidacyId: c.id, kind: "STATUS", fromStatus: c.status, toStatus: "VORGESTELLT", createdBy: actor.userId });
      }
    }
    await recordAuditTx(tx, actor, "intermediary.profile_sent", o.id);
  });
}

/** „Passt nicht“: Anfrage beenden – ohne Begründung. */
export async function closeRequest(actor: Actor, opportunityId: string, reason = "Passt nicht.") {
  const o = await requireRequest(actor, opportunityId);
  await db.transaction(async (tx) => {
    await tx.update(schema.opportunities).set({ status: "BEENDET", version: o.version + 1, updatedAt: new Date() }).where(eq(schema.opportunities.id, o.id));
    await tx.update(schema.staffingPositions).set({ status: "ABGEBROCHEN", statusReason: reason, updatedAt: new Date() }).where(and(eq(schema.staffingPositions.opportunityId, o.id), inArray(schema.staffingPositions.status, ["ENTWURF", "OFFEN", "PAUSIERT"])));
    await recordAuditTx(tx, actor, "intermediary.closed", o.id);
  });
}

async function recordAuditTx(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], actor: Actor, action: string, oppId: string) {
  const { recordAudit } = await import("@/modules/audit/audit");
  await recordAudit(tx, actor, action, "OPPORTUNITY", oppId, {});
}

/** Täglich: Vermittler-Anfragen ohne verschicktes Profil laufen nach 14 Tagen ohne Bewegung aus. */
export async function expireIntermediaryRequests(): Promise<number> {
  const cutoff = new Date(Date.now() - INTERMEDIARY_EXPIRY_DAYS * 86400000);
  const accounts = await db.query.accounts.findMany({ where: eq(schema.accounts.accountKind, "VERMITTLER"), columns: { id: true } });
  if (!accounts.length) return 0;
  const stale = (await db.query.opportunities.findMany({ where: and(inArray(schema.opportunities.accountId, accounts.map((a) => a.id)), inArray(schema.opportunities.status, ["ANTIZIPIERT", "IN_KLAERUNG", "BESTAETIGT"])) })).filter((o) => o.updatedAt < cutoff);
  for (const o of stale) {
    await db.update(schema.opportunities).set({ status: "BEENDET", version: o.version + 1, updatedAt: new Date() }).where(eq(schema.opportunities.id, o.id));
    await db.update(schema.staffingPositions).set({ status: "ABGEBROCHEN", statusReason: `Abgelaufen – ${INTERMEDIARY_EXPIRY_DAYS} Tage ohne Profil.`, updatedAt: new Date() }).where(and(eq(schema.staffingPositions.opportunityId, o.id), inArray(schema.staffingPositions.status, ["ENTWURF", "OFFEN", "PAUSIERT"])));
  }
  return stale.length;
}

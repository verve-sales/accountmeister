import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError } from "@/lib/errors";
import type { Actor } from "@/modules/identity/actor";
import { canBrowseFreelancerPool } from "@/modules/staffing/authz";
import { canSeeContractual } from "@/modules/conversion/profile";
import { currentPeriod, periodOn } from "@/modules/engagements/service";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { BEAUFTRAGT } from "@/modules/kennzahlen/regeln";

/**
 * e148 Freelancer-Bereich: eine Zeile je Freelancer mit dem, was Sales Operations für Vertrag und Betreuung braucht –
 * aktueller Einsatz, frei ab, Einkaufssatz, Vertragsstand, Vollständigkeit der Angaben. Liest nur Vorhandenes zusammen.
 * Einkaufssatz, Vertrag und Steuer-/Rechnungsangaben sieht nur, wer Vertragliches sehen darf (GF, Sales Operations, Backoffice).
 */

export type CheckItem = { key: string; label: string; short: string; ok: boolean; anchor: string };
type F = typeof schema.freelancers.$inferSelect;

/** Was für Vertrag und Abrechnung nötig ist. `contract` nur, wenn die Person im Einsatz ist. */
export function freelancerChecklist(f: F, o: { contractual: boolean; inEngagement: boolean; contract: string | null; /** Einkaufssatz steht am laufenden Einsatz */ ekAtEngagement?: boolean }): CheckItem[] {
  const items: CheckItem[] = [
    { key: "kontakt", label: "Kontakt (E-Mail oder Telefon)", short: "Kontakt", ok: !!(f.email || f.phone), anchor: "#stammdaten" },
    { key: "anschrift", label: "Vertragsanschrift", short: "Anschrift", ok: !!(f.street && f.postalCity), anchor: "#profil" },
  ];
  if (f.legalForm === "GESELLSCHAFT") items.push({ key: "vertretung", label: "Vertretungsberechtigte Person", short: "Vertretung", ok: !!f.representativeName, anchor: "#profil" });
  if (o.contractual) {
    items.push({ key: "steuer", label: "Steuernummer", short: "Steuernr.", ok: !!f.taxNumber, anchor: "#profil" });
    items.push({ key: "ek", label: "Einkaufssatz", short: "Einkaufssatz", ok: !!f.ekRate || !!o.ekAtEngagement, anchor: "#profil" });
    items.push({ key: "zahlung", label: "Zahlungsziel", short: "Zahlungsziel", ok: f.paymentTermDays != null, anchor: "#profil" });
    if (o.inEngagement) items.push({ key: "vertrag", label: "Freelancer-Vertrag unterschrieben", short: "Vertrag", ok: o.contract === "UNTERSCHRIEBEN", anchor: "#vollstaendigkeit" });
  }
  return items;
}

export type FreelancerRow = {
  id: string; name: string; company: string | null; skills: string | null; email: string | null; phone: string | null;
  engagement: { id: string; accountId: string; accountName: string; title: string; end: string | null; status: string } | null;
  moreEngagements: number;
  freeFrom: string | null;
  /** läuft eine Verlängerung (angestoßen, angeboten oder bestätigt): frei erst nach dem neuen Ende */
  freeFromIfRenewed: string | null;
  ek: { rate: string; unit: string } | null;
  contract: string | null;
  checklist: CheckItem[];
  candidacyCount: number;
  availabilityNote: string | null; availabilityAsOf: string | null;
};

const RANK: Record<string, number> = { UNTERSCHRIEBEN: 3, VERSENDET: 2, ENTWURF: 1 };

/** Vertragsstand der Freelancer-Seite je Einsatz (bester Stand der Einzelbeauftragung, des Nachtrags oder Rahmenvertrags). */
export async function freelancerContractStatus(engagementIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!engagementIds.length) return out;
  const links = await db.query.engagementDocuments.findMany({ where: inArray(schema.engagementDocuments.engagementId, engagementIds) });
  const docs = links.length ? await db.query.contractDocuments.findMany({ where: inArray(schema.contractDocuments.id, links.map((l) => l.documentId)), columns: { id: true, side: true, docType: true, signedStatus: true } }) : [];
  for (const l of links) {
    const d = docs.find((x) => x.id === l.documentId);
    if (!d || d.side !== "FREELANCER" || !["EINZELBEAUFTRAGUNG", "NACHTRAG", "RAHMENVERTRAG"].includes(d.docType) || d.signedStatus === "GEKUENDIGT") continue;
    if ((RANK[d.signedStatus] ?? 0) > (RANK[out.get(l.engagementId) ?? ""] ?? 0)) out.set(l.engagementId, d.signedStatus);
  }
  return out;
}

export async function freelancerOverview(actor: Actor): Promise<{ rows: FreelancerRow[]; contractual: boolean; kpis: { total: number; inEngagement: number; contractOpen: number; contractOpenEngagements: number; incomplete: number; freeSoon: number } }> {
  if (!canBrowseFreelancerPool(actor)) throw new ForbiddenError("Den Freelancer-Bereich sehen Sales Operations, Principals und CEO.");
  const contractual = await canSeeContractual(actor);
  const today = todayIso();
  const fls = await db.query.freelancers.findMany({ where: and(eq(schema.freelancers.workspaceId, actor.workspaceId), isNull(schema.freelancers.mergedIntoId)), orderBy: asc(schema.freelancers.displayName) });
  const ids = fls.map((f) => f.id);
  const engs = ids.length ? await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), inArray(schema.engagements.freelancerId, ids), inArray(schema.engagements.status, BEAUFTRAGT)) }) : [];
  const renewals = engs.length ? await db.query.renewalDecisions.findMany({ where: and(inArray(schema.renewalDecisions.engagementId, engs.map((e) => e.id)), inArray(schema.renewalDecisions.status, ["IN_ABSTIMMUNG", "ANGEBOTEN", "BESTAETIGT"])), columns: { engagementId: true, proposedTo: true } }) : [];
  const [accounts, periods, contracts, cands] = await Promise.all([
    engs.length ? db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(engs.map((e) => e.accountId))]), columns: { id: true, name: true } }) : [],
    contractual && engs.length ? db.query.engagementPeriods.findMany({ where: and(inArray(schema.engagementPeriods.engagementId, engs.map((e) => e.id)), isNull(schema.engagementPeriods.supersededById)) }) : [],
    contractual ? freelancerContractStatus(engs.map((e) => e.id)) : new Map<string, string>(),
    ids.length ? db.query.candidacies.findMany({ where: and(eq(schema.candidacies.workspaceId, actor.workspaceId), inArray(schema.candidacies.freelancerId, ids)), columns: { freelancerId: true } }) : [],
  ]);
  const an = new Map(accounts.map((a) => [a.id, a.name]));
  const rows: FreelancerRow[] = fls.map((f) => {
    const mine = engs.filter((e) => e.freelancerId === f.id).sort((a, b) => (a.plannedEnd ?? "9999").localeCompare(b.plannedEnd ?? "9999"));
    const e = mine.find((x) => x.status !== "GEPLANT") ?? mine[0] ?? null;
    const lastEnd = mine.map((x) => x.plannedEnd).filter((x): x is string => !!x).sort().at(-1) ?? null;
    const ps = e ? periods.filter((p) => p.engagementId === e.id) : [];
    const p = ps.length ? periodOn(ps, today) ?? currentPeriod(ps) : null;
    const ekRate = contractual ? p?.ek ?? f.ekRate : null;
    const contract = e && contractual ? contracts.get(e.id) ?? null : null;
    return {
      id: f.id, name: f.displayName, company: f.company, skills: f.skills, email: f.email, phone: f.phone,
      engagement: e ? { id: e.id, accountId: e.accountId, accountName: an.get(e.accountId) ?? "?", title: e.title, end: e.actualEnd ?? e.plannedEnd, status: e.status } : null,
      moreEngagements: Math.max(0, mine.length - 1),
      freeFrom: mine.length ? (lastEnd ? plusDaysIso(lastEnd, 1) : null) : f.availableFrom ?? null,
      freeFromIfRenewed: (() => { const to = renewals.filter((r) => mine.some((m) => m.id === r.engagementId) && r.proposedTo).map((r) => r.proposedTo!).sort().at(-1); return to && lastEnd && to > lastEnd ? plusDaysIso(to, 1) : null; })(),
      ek: ekRate ? { rate: String(ekRate), unit: p?.ek ? p.rateUnit : f.ekUnit } : null,
      contract,
      checklist: freelancerChecklist(f, { contractual, inEngagement: !!e, contract, ekAtEngagement: !!p?.ek }),
      candidacyCount: cands.filter((c) => c.freelancerId === f.id).length,
      availabilityNote: f.availabilityNote, availabilityAsOf: f.availabilityAsOf,
    };
  });
  const kz = await (await import("@/modules/kennzahlen/einsaetze")).einsatzKennzahlen(actor);
  const in8w = plusDaysIso(today, 56);
  return {
    rows,
    contractual,
    kpis: {
      total: rows.length,
      inEngagement: rows.filter((r) => r.engagement).length,
      // e153: aus der einen Kennzahlen-Quelle (Personen; die Einsätze dazu nennt die Seite daneben)
      contractOpen: contractual ? kz.freelancerVertragOffenPersonen : 0,
      contractOpenEngagements: contractual ? kz.n.freelancerVertragOffen : 0,
      incomplete: rows.filter((r) => r.checklist.some((c) => !c.ok)).length,
      freeSoon: rows.filter((r) => r.engagement && r.freeFrom && r.freeFrom <= in8w).length,
    },
  };
}

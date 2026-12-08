import { and, asc, desc, eq, inArray } from "drizzle-orm";

import { db, schema } from "@/db/client";
import { NotFoundError } from "@/lib/errors";

import { hasRole, type Actor } from "@/modules/identity/actor";
import { canEditSetup, canViewSetup, loadSetupContext } from "@/modules/identity/authz";


/**
 * Konvertierungsvorgang (Etappe 51): sechs Schritte von der Anfrage bis zur Beauftragung.
 *   1 Anfrage · 2 Klärung · 3 Besetzung · 4 Angebot · 5 Freelancer-Vertrag · 6 Beauftragung
 * Der Stand jedes Schritts ergibt sich aus Chance, Positionen, Unterlagen und den Zeitpunkten am Vorgang.
 * Welche Schritte gelten, bestimmen der Angebotsweg am Projekt, der Beschaffungsweg des Kunden und die Besetzungsart
 * der Position. Seit e43 läuft je Position ein eigener Vorgang. Der Vorgang endet von selbst, wenn die Chance geschlossen wird, und ruht, wenn sie zurückgestellt ist.
 */

export const offerPathValues = ["MOCO", "MOCO_KUNDENVORLAGE", "KEIN_ANGEBOT"] as const;
export type OfferPath = (typeof offerPathValues)[number];
export const offerPathLabel: Record<string, string> = { MOCO: "Angebot aus Moco", MOCO_KUNDENVORLAGE: "Moco-Angebot und Kundenvorlage", KEIN_ANGEBOT: "kein Angebot – Konditionen per Mail (Vermittler)" };

export type ConversionRow = typeof schema.conversions.$inferSelect;
export type StepState = "ERLEDIGT" | "AKTUELL" | "OFFEN" | "ENTFAELLT";
export type Step = { no: number; key: "ANFRAGE" | "KLAERUNG" | "BESETZUNG" | "ANGEBOT" | "VERTRAG" | "BEAUFTRAGUNG"; title: string; state: StepState; note: string };

export type ConversionPosition = {
  id: string;
  title: string;
  resourceKind: string;
  status: string;
  personName: string | null;
  engagementId: string | null;
  freelancerId: string | null;
  /** Stand des Freelancer-Vertrags zu diesem Einsatz */
  contractStatus: string | null;
};

export type ConversionView = {
  conversion: ConversionRow;
  opportunity: typeof schema.opportunities.$inferSelect;
  accountName: string;
  setupName: string;
  channel: string;
  offerPath: OfferPath;
  /** die Position dieses Vorgangs (leer, solange die Chance noch keine hat) */
  position: ConversionPosition | null;
  positions: ConversionPosition[];
  /** „Rolle – Person“ zur Unterscheidung der Vorgänge einer Chance */
  label: string;
  /** Angebotsnummer aus einem Parallel-Vorgang derselben Chance, als Vorschlag */
  siblingOffer: { number: string; label: string } | null;
  steps: Step[];
  canEdit: boolean;
  /** Freelancer bei einem Kunden mit Vermittler: Prüfhinweis nötig und noch nicht bestätigt */
  intermediaryCheckOpen: boolean;
  handovers: { id: string; kind: string; status: string; createdAt: Date; engagementId: string }[];
};

async function access(actor: Actor, opportunityId: string) {
  const opp = await db.query.opportunities.findFirst({ where: and(eq(schema.opportunities.id, opportunityId), eq(schema.opportunities.workspaceId, actor.workspaceId)) });
  if (!opp) throw new NotFoundError("Chance");
  const ctx = await loadSetupContext(actor, opp.setupId);
  const wide = hasRole(actor, "CEO") || actor.roles.has("SALES_OPS");
  if (!wide && (!ctx || !canViewSetup(actor, ctx))) throw new NotFoundError("Chance");
  const canEdit = wide || (!!ctx && canEditSetup(actor, ctx));
  return { opp, canEdit };
}

/**
 * e136/e139: Der Konvertierungsvorgang ist stillgelegt und sein Schreibweg entfernt – der Weg vom Angebot zum Einsatz und
 * nach Moco läuft über „Angebot & Bestellung“. Vorhandene Vorgänge bleiben an der Chance als Verlauf lesbar.
 */

type OppRow = typeof schema.opportunities.$inferSelect;
const RUNNING = ["LAUFEND", "RUHEND"];
const IN_USE = ["LAUFEND", "RUHEND", "ABGESCHLOSSEN"];

/**
 * Ein Vorgang je Position (e43): Besetzung, Freelancer-Vertrag, Bestellung und Übergabe gehören zu einer Person.
 * Anfrage und Klärung kommen von der Chance und werden an neue Vorgänge vererbt. Solange die Chance noch keine
 * Position hat, läuft ein Vorgang ohne Position; er geht auf die erste Position über. Sobald eine Chance mit dem
 * Vorgang geführt wird, bekommt jede weitere Position ihren eigenen. Bricht eine Position ab, endet ihr Vorgang.
 */
async function ensureConversions(opp: OppRow): Promise<ConversionRow[]> {
  const load = () => db.query.conversions.findMany({ where: eq(schema.conversions.opportunityId, opp.id), orderBy: asc(schema.conversions.createdAt) });
  let rows = await load();
  if (!rows.length) return rows;
  const positions = await db.query.staffingPositions.findMany({ where: eq(schema.staffingPositions.opportunityId, opp.id), orderBy: asc(schema.staffingPositions.createdAt), columns: { id: true, status: true } });
  let changed = false;
  for (const r of rows) {
    if (!r.positionId || !RUNNING.includes(r.status) || r.orderAt) continue;
    if (positions.find((p) => p.id === r.positionId)?.status === "ABGEBROCHEN") {
      await db.update(schema.conversions).set({ status: "ABGEBROCHEN", endedReason: "Position abgebrochen", updatedAt: new Date() }).where(eq(schema.conversions.id, r.id));
      changed = true;
    }
  }
  const inUse = rows.filter((r) => IN_USE.includes(r.status));
  if (inUse.length) {
    const taken = new Set(rows.map((r) => r.positionId).filter(Boolean));
    const free = positions.filter((p) => p.status !== "ABGEBROCHEN" && !taken.has(p.id));
    const open = rows.find((r) => !r.positionId && RUNNING.includes(r.status));
    if (open && free.length) {
      await db.update(schema.conversions).set({ positionId: free.shift()!.id, updatedAt: new Date() }).where(eq(schema.conversions.id, open.id));
      changed = true;
    }
  }
  if (changed) rows = await load();
  return rows;
}

/** Vorgang an den Stand der Chance anpassen: geschlossen → abgebrochen, zurückgestellt → ruht, wieder offen → läuft. */
async function syncWithOpportunity(c: ConversionRow, oppStatus: string): Promise<ConversionRow> {
  let next: string | null = null;
  let reason: string | null = null;
  if (oppStatus === "BEENDET" && RUNNING.includes(c.status) && !c.orderAt) {
    next = "ABGEBROCHEN";
    reason = "Chance geschlossen";
  } else if (oppStatus === "ZURUECKGESTELLT" && c.status === "LAUFEND") next = "RUHEND";
  else if (c.status === "RUHEND" && !["ZURUECKGESTELLT", "BEENDET"].includes(oppStatus) && c.endedReason === null) next = "LAUFEND";
  if (!next) return c;
  const [u] = await db.update(schema.conversions).set({ status: next, endedReason: reason, updatedAt: new Date() }).where(eq(schema.conversions.id, c.id)).returning();
  return u ?? c;
}

/** Alle Vorgänge einer Chance, in der Reihenfolge der Positionen; abgebrochene nur, wenn die Position keinen neueren hat. */
export async function listConversions(actor: Actor, opportunityId: string): Promise<ConversionView[]> {
  const { opp, canEdit } = await access(actor, opportunityId);
  const all = await ensureConversions(opp);
  if (!all.length) return [];
  const [account, setup, positions, engs] = await Promise.all([
    db.query.accounts.findFirst({ where: eq(schema.accounts.id, opp.accountId) }),
    db.query.projectSetups.findFirst({ where: eq(schema.projectSetups.id, opp.setupId) }),
    db.query.staffingPositions.findMany({ where: eq(schema.staffingPositions.opportunityId, opp.id), orderBy: asc(schema.staffingPositions.createdAt) }),
    db.query.engagements.findMany({ where: eq(schema.engagements.opportunityId, opp.id) }),
  ]);
  const [fls, users, links, handovers] = await Promise.all([
    db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, [...engs.map((e) => e.freelancerId).filter((x): x is string => !!x), "-"]), columns: { id: true, displayName: true } }),
    db.query.users.findMany({ where: inArray(schema.users.id, [...engs.map((e) => e.internalUserId).filter((x): x is string => !!x), "-"]), columns: { id: true, displayName: true } }),
    engs.length ? db.query.engagementDocuments.findMany({ where: inArray(schema.engagementDocuments.engagementId, engs.map((e) => e.id)) }) : Promise.resolve([]),
    engs.length ? db.query.backofficeHandovers.findMany({ where: inArray(schema.backofficeHandovers.engagementId, engs.map((e) => e.id)), orderBy: desc(schema.backofficeHandovers.createdAt) }) : Promise.resolve([]),
  ]);
  const docs = links.length ? await db.query.contractDocuments.findMany({ where: and(inArray(schema.contractDocuments.id, links.map((l) => l.documentId)), eq(schema.contractDocuments.side, "FREELANCER")) }) : [];
  const rank: Record<string, number> = { ENTWURF: 1, VERSENDET: 2, UNTERSCHRIEBEN: 3 };
  const channel = account?.procurementChannel ?? "DIREKT";
  const offerPath = ((setup?.offerPath as OfferPath) ?? "MOCO") as OfferPath;
  const noOffer = offerPath === "KEIN_ANGEBOT";
  // je Position der jüngste Vorgang; Vorgänge ohne Position hinten
  const latest = new Map<string, ConversionRow>();
  for (const r of all) latest.set(r.positionId ?? `ohne:${r.id}`, r);
  const order = (r: ConversionRow) => (r.positionId ? positions.findIndex((p) => p.id === r.positionId) : 9999);
  const chosen = [...latest.values()].sort((x, y) => order(x) - order(y));
  const out: ConversionView[] = [];
  for (const row of chosen) {
    const c = await syncWithOpportunity(row, opp.status);
    const p = c.positionId ? positions.find((x) => x.id === c.positionId) ?? null : null;
    // e47: entfernte (abgebrochene) Positionen verschwinden aus der Liste
    if (p?.status === "ABGEBROCHEN") continue;
    const e = p ? engs.find((x) => x.positionId === p.id) ?? null : null;
    const mine = e ? docs.filter((d) => links.some((l) => l.engagementId === e.id && l.documentId === d.id) && ["EINZELBEAUFTRAGUNG", "RAHMENVERTRAG"].includes(d.docType) && d.signedStatus !== "GEKUENDIGT") : [];
    const best = mine.sort((a, b) => (rank[b.signedStatus] ?? 0) - (rank[a.signedStatus] ?? 0))[0] ?? null;
    const position: ConversionPosition | null = p
      ? {
          id: p.id,
          title: p.title,
          resourceKind: p.resourceKind,
          status: p.status,
          personName: e ? (e.freelancerId ? fls.find((f) => f.id === e.freelancerId)?.displayName : users.find((u) => u.id === e.internalUserId)?.displayName) ?? null : null,
          engagementId: e?.id ?? null,
          freelancerId: e?.freelancerId ?? null,
          contractStatus: best?.signedStatus ?? null,
        }
      : null;
    const own = e ? handovers.filter((h) => h.engagementId === e.id) : [];
    const isFreelancer = position?.resourceKind === "FREELANCER";
    const intermediaryCheckOpen = isFreelancer && channel === "VERMITTLER" && !c.intermediaryCheckedAt;

    const done2 = !!c.clarifiedAt;
    const done3 = !!position && position.status === "BESETZT" && !!position.engagementId;
    const done4 = !!c.offerSentAt && !!c.commitAt;
    const skip5 = !isFreelancer;
    // Schritt 5 gilt mit „versendet“ als weiterführbar; die Unterschrift wird nachgehalten
    const signed5 = isFreelancer && position?.contractStatus === "UNTERSCHRIEBEN";
    const done5 = isFreelancer && (position?.contractStatus === "VERSENDET" || signed5);
    const done6 = !!c.orderAt && !!c.orderReference && own.length > 0 && !own.some((h) => h.status === "OFFEN");
    const raw: { key: Step["key"]; title: string; done: boolean; skip?: boolean; note: string }[] = [
      { key: "ANFRAGE", title: "Anfrage", done: true, note: "Chance ist angelegt." },
      { key: "KLAERUNG", title: "Klärung", done: done2, note: done2 ? "Anforderung ist klar." : "Anforderung klären und Pflichtunterlagen des Kunden prüfen." },
      { key: "BESETZUNG", title: "Besetzung", done: done3, note: !position ? "Noch keine Position – an der Chance eine Position anlegen." : done3 ? `Besetzt mit ${position.personName ?? "?"}.` : "Noch nicht besetzt – Kandidaten prüfen, vorstellen, auswählen." },
      { key: "ANGEBOT", title: noOffer ? "Konditionen an den Vermittler" : "Angebot", done: done4, note: done4 ? "Abgegeben, Kunde hat zugesagt." : c.offerSentAt ? "Abgegeben – Zusage des Kunden steht aus." : noOffer ? "Profil und Konditionen per Mail an den Vermittler." : "Angebot in Moco anlegen und Nummer hier eintragen." },
      { key: "VERTRAG", title: "Freelancer-Vertrag", done: done5, skip: skip5, note: !position ? "Ergibt sich aus der Besetzung." : skip5 ? "Entfällt bei interner Besetzung." : signed5 ? "Unterschrieben." : done5 ? "Versendet – Unterschrift steht aus." : c.commitAt ? "Kunde hat zugesagt: Vertrag jetzt erzeugen und versenden." : "Wird fällig, sobald der Kunde zugesagt hat." },
      { key: "BEAUFTRAGUNG", title: "Beauftragung", done: done6, note: done6 ? "Bestellung liegt vor, in Moco nachgezogen und quittiert." : c.orderAt && c.orderReference ? "Bestellung liegt vor – Quittung des Backoffice steht aus." : c.provisionalStart ? "Start mit Zusage per Mail – Bestellung offen." : "Bestellnummer eintragen; die Übergabe ans Backoffice geht dann raus." },
    ];
    let currentSet = false;
    const steps: Step[] = raw.map((s, i) => {
      let state: StepState = s.skip ? "ENTFAELLT" : s.done ? "ERLEDIGT" : "OFFEN";
      if (state === "OFFEN" && !currentSet) {
        state = "AKTUELL";
        currentSet = true;
      }
      return { no: i + 1, key: s.key, title: s.title, state, note: s.note };
    });
    let conv = c;
    if (done6 && c.status === "LAUFEND") {
      const [u] = await db.update(schema.conversions).set({ status: "ABGESCHLOSSEN", updatedAt: new Date() }).where(eq(schema.conversions.id, c.id)).returning();
      conv = u ?? c;
    }
    out.push({
      conversion: conv,
      opportunity: opp,
      accountName: account?.name ?? "?",
      setupName: setup?.name ?? "?",
      channel,
      offerPath,
      position,
      positions: position ? [position] : [],
      label: position ? `${position.title}${position.personName ? ` – ${position.personName}` : " – noch offen"}` : "Position noch nicht angelegt",
      siblingOffer: null,
      steps,
      canEdit: canEdit && conv.status === "LAUFEND",
      intermediaryCheckOpen,
      handovers: own.map((h) => ({ id: h.id, kind: h.kind, status: h.status, createdAt: h.createdAt, engagementId: h.engagementId })),
    });
  }
  // Angebotsnummer eines Parallel-Vorgangs als Vorschlag (ein Angebot kann mehrere Personen abdecken)
  for (const v of out) {
    if (v.conversion.offerNumber) continue;
    const sib = out.find((x) => x !== v && x.conversion.offerNumber && x.conversion.status !== "ABGEBROCHEN");
    if (sib) v.siblingOffer = { number: sib.conversion.offerNumber!, label: sib.label };
  }
  return out;
}

/** Ein Vorgang der Chance: der genannte, sonst der erste laufende, sonst der erste. */
export async function getConversion(actor: Actor, opportunityId: string, conversionId?: string): Promise<ConversionView | null> {
  const all = await listConversions(actor, opportunityId);
  if (conversionId) return all.find((v) => v.conversion.id === conversionId) ?? null;
  return all.find((v) => v.conversion.status === "LAUFEND") ?? all[0] ?? null;
}


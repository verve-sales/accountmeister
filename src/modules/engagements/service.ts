import { EXPIRY_WINDOW_DAYS } from "@/lib/window";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { engagementLabel } from "./label";
import { z } from "zod";
import { db, schema, type Tx } from "@/db/client";
import { ConflictError, ForbiddenError, NotFoundError, TransitionError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { notify } from "@/modules/notifications/service";
import { todayIso } from "@/modules/work/calendar";
import { renewalPingDate, renewalTriggerDate } from "@/modules/health/service";
import { loadRenewalContacts, type RenewalContacts } from "./contacts";
import { engagementAccess, requireEngagement, requireManagedEngagement, type EngagementRow } from "./authz";

/**
 * Einsatzakte (Etappe 29, E2): entsteht idempotent aus der bestätigten Auswahl, führt Status, Perioden (Plan/bestätigt),
 * Vertrags-/Beschaffungsunterlagen gegen ein Beschaffungsprofil, Betreuung, Check-ins und Verlängerungsentscheidung.
 * Keine Stundenzettel, keine Abrechnung. `orders` bleibt der Beleg der Bestellung und wird optional verknüpft.
 */

export const engagementStatusValues = ["VORBEREITUNG", "GEPLANT", "AKTIV", "PAUSIERT", "ENDET", "ABGESCHLOSSEN", "ABGEBROCHEN"] as const;
export type EngStatus = (typeof engagementStatusValues)[number];
export const engagementStatusLabel: Record<string, string> = { VORBEREITUNG: "in Vorbereitung", GEPLANT: "geplant", AKTIV: "aktiv", PAUSIERT: "pausiert", ENDET: "endet", ABGESCHLOSSEN: "abgeschlossen", ABGEBROCHEN: "abgebrochen" };
const ENG_TRANSITIONS: Record<EngStatus, EngStatus[]> = {
  VORBEREITUNG: ["GEPLANT", "AKTIV", "ABGEBROCHEN"],
  GEPLANT: ["AKTIV", "VORBEREITUNG", "ABGEBROCHEN"],
  AKTIV: ["PAUSIERT", "ENDET", "ABGEBROCHEN"],
  PAUSIERT: ["AKTIV", "ENDET", "ABGEBROCHEN"],
  ENDET: ["ABGESCHLOSSEN", "AKTIV"],
  ABGESCHLOSSEN: [],
  ABGEBROCHEN: [],
};
export function assertEngagementTransition(from: string, to: EngStatus) {
  if (!(ENG_TRANSITIONS[from as EngStatus] ?? []).includes(to)) throw new TransitionError(`Einsatz: Übergang von „${engagementStatusLabel[from] ?? from}“ nach „${engagementStatusLabel[to]}“ ist nicht vorgesehen.`);
}

export const docSideLabel: Record<string, string> = { KUNDE: "Kunde ↔ Verve", FREELANCER: "Verve ↔ Freelancer" };
export const docTypeValues = ["RAHMENVERTRAG", "EINZELBEAUFTRAGUNG", "BESTELLUNG", "NACHTRAG", "ANGEBOT", "NDA", "KUENDIGUNG", "SONSTIGES"] as const;
export const docTypeLabel: Record<string, string> = { RAHMENVERTRAG: "Rahmenvertrag", EINZELBEAUFTRAGUNG: "Einzelbeauftragung", BESTELLUNG: "Bestellung", NACHTRAG: "Nachtrag", ANGEBOT: "Angebot", NDA: "NDA", KUENDIGUNG: "Kündigung", SONSTIGES: "Sonstiges" };
export const signedStatusLabel: Record<string, string> = { ENTWURF: "Entwurf", VERSENDET: "versendet", UNTERSCHRIEBEN: "unterschrieben", GEKUENDIGT: "gekündigt" };
export const careRoleLabel: Record<string, string> = { CUSTOMER_CARE: "Kundenbetreuung", FREELANCER_CARE: "Freelancer-Betreuung" };

const issues = (e: z.ZodError) => e.issues.map((i) => i.message).join("; ");
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum als JJJJ-MM-TT").optional().or(z.literal(""));
const money = z.string().trim().regex(/^\d{1,7}([.,]\d{1,2})?$/, "Betrag mit höchstens zwei Nachkommastellen").transform((v) => v.replace(",", ".")).optional().or(z.literal(""));
const opt = (max: number) => z.string().trim().max(max).optional().or(z.literal(""));
const nul = (v: string | undefined) => (v ? v : null);

// ---------------------------------------------------------------------------
// Anlage aus der Auswahl (idempotent)
// ---------------------------------------------------------------------------

/** Wird in derselben Transaktion wie die Auswahlbestätigung aufgerufen. Erneuter Aufruf liefert den bestehenden Einsatz. */
export async function ensureEngagementForSelection(tx: Tx, actor: Actor, candidacyId: string): Promise<EngagementRow> {
  const existing = await tx.query.engagements.findFirst({ where: eq(schema.engagements.candidacyId, candidacyId) });
  if (existing) return existing;
  const c = await tx.query.candidacies.findFirst({ where: eq(schema.candidacies.id, candidacyId) });
  if (!c) throw new NotFoundError("Kandidatur");
  const p = await tx.query.staffingPositions.findFirst({ where: eq(schema.staffingPositions.id, c.positionId) });
  if (!p) throw new NotFoundError("Position");
  const personName = c.freelancerId
    ? (await tx.query.freelancers.findFirst({ where: eq(schema.freelancers.id, c.freelancerId), columns: { displayName: true } }))?.displayName ?? "Freelancer"
    : c.internalUserId
      ? (await tx.query.users.findFirst({ where: eq(schema.users.id, c.internalUserId), columns: { displayName: true } }))?.displayName ?? "intern"
      : "?";
  const [e] = await tx
    .insert(schema.engagements)
    .values({
      workspaceId: p.workspaceId,
      positionId: p.id,
      candidacyId: c.id,
      freelancerId: c.freelancerId,
      internalUserId: c.internalUserId,
      opportunityId: p.opportunityId,
      accountId: p.accountId,
      setupId: p.setupId,
      title: `${p.title} – ${personName}`.slice(0, 200),
      plannedStart: p.desiredStart ?? c.availableFrom ?? null,
      plannedEnd: p.endOpen ? null : p.plannedEnd ?? c.availableTo ?? null,
      bdUserId: p.bdUserId,
      createdBy: actor.userId,
    })
    .onConflictDoNothing()
    .returning();
  const row = e ?? (await tx.query.engagements.findFirst({ where: eq(schema.engagements.candidacyId, candidacyId) }))!;
  if (e) {
    // Plan-Periode aus Kandidatur/Position – als Plan gekennzeichnet, nicht bestätigt
    await tx.insert(schema.engagementPeriods).values({
      workspaceId: p.workspaceId,
      engagementId: e.id,
      kind: "PLAN",
      validFrom: e.plannedStart ?? todayIso(),
      validTo: e.plannedEnd,
      ek: c.ekRate,
      vk: c.vkRate ?? p.vkMin,
      currency: c.currency,
      rateUnit: c.rateUnit,
      scopeAmount: p.scopeAmount,
      scopeUnit: p.scopeUnit,
      source: "Auswahl (Kandidatur/Position)",
      createdBy: actor.userId,
    });
    // Der BD betreut den Kunden standardmäßig selbst (F04), bis eine Übergabe angenommen ist
    await tx.insert(schema.careAssignments).values({ workspaceId: p.workspaceId, engagementId: e.id, role: "CUSTOMER_CARE", userId: p.bdUserId, fromDate: todayIso(), acceptedAt: new Date(), grantedBy: actor.userId }).onConflictDoNothing();
    await recordAudit(tx, actor, "engagement.created", "ENGAGEMENT", e.id, { position: p.id, kandidatur: c.id });
    // Besetzung nachgetragen an einer schon konvertierten Chance (z. B. im Health-Check erfasster Auftrag): mit dem
    // Auftrag ohne Einsatzakte verknüpfen, Laufzeit übernehmen und – läuft der Auftrag schon – direkt aktiv setzen.
    const linked = new Set((await tx.query.engagements.findMany({ where: eq(schema.engagements.opportunityId, p.opportunityId), columns: { orderId: true } })).map((x) => x.orderId).filter((x): x is string => !!x));
    const orders = await tx.query.orders.findMany({ where: and(eq(schema.orders.opportunityId, p.opportunityId), eq(schema.orders.status, "BEAUFTRAGUNG_BESTAETIGT")), orderBy: asc(schema.orders.createdAt) });
    const order = orders.find((o) => !linked.has(o.id) && o.engagementStatus !== "BEENDET") ?? null;
    if (order) {
      const running = order.engagementStatus === "GESTARTET";
      const start = e.plannedStart ?? order.plannedStart;
      const end = e.plannedEnd ?? order.plannedEnd;
      await tx
        .update(schema.engagements)
        .set({ orderId: order.id, plannedStart: start, plannedEnd: end, renewalDeadline: order.renewalDeadline, ...(running ? { status: "AKTIV", actualStart: start ?? todayIso() } : {}), updatedAt: new Date() })
        .where(eq(schema.engagements.id, e.id));
      await tx.update(schema.orders).set({ consultantUserId: c.internalUserId ?? order.consultantUserId, consultantName: c.internalUserId ? order.consultantName : personName, updatedAt: new Date() }).where(eq(schema.orders.id, order.id));
      await recordAudit(tx, actor, "engagement.linked_order", "ENGAGEMENT", e.id, { auftrag: order.id, aktiv: running });
      return (await tx.query.engagements.findFirst({ where: eq(schema.engagements.id, e.id) }))!;
    }
  }
  return row;
}

// ---------------------------------------------------------------------------
// Stammdaten, Status
// ---------------------------------------------------------------------------

export const engagementInput = z.object({
  version: z.coerce.number().int().positive(),
  title: z.string().trim().min(3).max(200),
  plannedStart: dateStr,
  plannedEnd: dateStr,
  renewalDeadline: dateStr,
  noticeNote: opt(500),
  externalRef: opt(500),
  orderId: opt(100),
  bdUserId: opt(100),
});

export async function updateEngagement(actor: Actor, id: string, raw: unknown) {
  const p = engagementInput.safeParse(raw);
  if (!p.success) throw new ValidationError(issues(p.error));
  const a = await requireManagedEngagement(actor, id);
  const i = p.data;
  if (i.orderId) {
    const o = await db.query.orders.findFirst({ where: and(eq(schema.orders.id, i.orderId), eq(schema.orders.opportunityId, a.engagement.opportunityId)) });
    if (!o) throw new ValidationError("Der Auftrag gehört nicht zur Chance dieses Einsatzes.");
  }
  if (i.bdUserId && i.bdUserId !== a.engagement.bdUserId) {
    const { assertCanCarryResponsibility } = await import("@/modules/identity/authz");
    await assertCanCarryResponsibility(i.bdUserId);
  }
  return db.transaction(async (tx) => {
    const [u] = await tx
      .update(schema.engagements)
      .set({ ...startFollows(a.engagement, nul(i.plannedStart)), title: i.title, plannedStart: nul(i.plannedStart), plannedEnd: nul(i.plannedEnd), renewalDeadline: nul(i.renewalDeadline), noticeNote: nul(i.noticeNote), externalRef: nul(i.externalRef), orderId: nul(i.orderId), bdUserId: i.bdUserId || a.engagement.bdUserId, version: i.version + 1, updatedAt: new Date() })
      .where(and(eq(schema.engagements.id, id), eq(schema.engagements.version, i.version)))
      .returning();
    if (!u) throw new ConflictError();
    await recordAudit(tx, actor, "engagement.updated", "ENGAGEMENT", id, { ende: u.plannedEnd, frist: u.renewalDeadline });
    return u;
  });
}

export type ProcurementCheck = { profile: boolean; required: { side: string; docType: string; ok: boolean }[]; complete: boolean | null; exception: string | null };

/** Vertragslage gegen das Beschaffungsprofil des Kunden; ohne Profil: unbestimmt (kein „grün“). */
export async function procurementCheck(e: EngagementRow): Promise<ProcurementCheck> {
  const prof = await db.query.procurementProfiles.findFirst({ where: eq(schema.procurementProfiles.accountId, e.accountId) });
  const links = await db.query.engagementDocuments.findMany({ where: eq(schema.engagementDocuments.engagementId, e.id) });
  const docs = links.length ? await db.query.contractDocuments.findMany({ where: inArray(schema.contractDocuments.id, links.map((l) => l.documentId)) }) : [];
  // Interne Besetzung: Freelancer-seitige Unterlagen (Rahmenvertrag, Einzelbeauftragung) entfallen
  const required = ((prof?.required as { side: string; docType: string }[] | undefined) ?? []).filter((r) => e.freelancerId || r.side !== "FREELANCER").map((r) => ({ ...r, ok: docs.some((d) => d.side === r.side && d.docType === r.docType && d.signedStatus === "UNTERSCHRIEBEN") }));
  return { profile: !!prof && !!prof.approvedAt, required, complete: prof && prof.approvedAt ? required.every((r) => r.ok) : null, exception: e.procurementException };
}

export const engagementStatusInput = z.object({
  version: z.coerce.number().int().positive(),
  status: z.enum(engagementStatusValues),
  reason: opt(2000),
  reviewDate: dateStr,
  actualDate: dateStr,
  /** Ausnahme vom Beschaffungscheck (nur manage) */
  exception: opt(1000),
});

export async function changeEngagementStatus(actor: Actor, id: string, raw: unknown) {
  const p = engagementStatusInput.safeParse(raw);
  if (!p.success) throw new ValidationError(issues(p.error));
  const a = await requireEngagement(actor, id);
  const i = p.data;
  const e = a.engagement;
  assertEngagementTransition(e.status, i.status);
  if (!a.manage) throw new ForbiddenError("Den Einsatzstatus setzt der verantwortliche BD, Principal oder CEO.");
  const patch: Partial<typeof schema.engagements.$inferInsert> = { status: i.status, statusReason: i.reason || null, reviewDate: null };
  if (i.status === "GEPLANT" || (i.status === "AKTIV" && e.status === "VORBEREITUNG")) {
    // Kundenbetreuung ist Mindestbedingung (steht standardmäßig beim BD). Die Vertragslage blockiert NICHT mehr –
    // sie bleibt als Hinweis sichtbar (Ampel am Einsatz und in der Liste); eine Ausnahme kann optional begründet werden.
    const care = await db.query.careAssignments.findFirst({ where: and(eq(schema.careAssignments.engagementId, e.id), eq(schema.careAssignments.role, "CUSTOMER_CARE"), isNull(schema.careAssignments.toDate)) });
    if (!care) throw new ValidationError("Bitte zuerst die Kundenbetreuung zuordnen (Abschnitt „Betreuung“).");
    if (i.exception && i.exception.length >= 5) {
      patch.procurementException = i.exception;
      patch.procurementExceptionBy = actor.userId;
      patch.procurementExceptionAt = new Date();
    }
  }
  if (i.status === "AKTIV" && e.status !== "PAUSIERT" && e.status !== "ENDET") {
    if (!i.actualDate) throw new ValidationError("Bitte das tatsächliche Startdatum bestätigen.");
    if (i.actualDate > todayIso()) throw new ValidationError("Der Start kann erst bestätigt werden, wenn das Datum erreicht ist.");
    patch.actualStart = i.actualDate;
  }
  if (i.status === "PAUSIERT" && !i.reviewDate) throw new ValidationError("Pause braucht einen Prüftermin.");
  if (i.status === "PAUSIERT") patch.reviewDate = i.reviewDate || null;
  if (i.status === "ENDET") {
    if (!i.actualDate) throw new ValidationError("Bitte das bestätigte Enddatum angeben.");
    patch.actualEnd = i.actualDate;
  }
  if (i.status === "ABGESCHLOSSEN") {
    const openRenewal = await db.query.renewalDecisions.findFirst({ where: and(eq(schema.renewalDecisions.engagementId, e.id), inArray(schema.renewalDecisions.status, ["ZU_KLAEREN", "MOEGLICH", "IN_ABSTIMMUNG", "ANGEBOTEN"])) });
    if (openRenewal) throw new ValidationError("Die Verlängerungsentscheidung ist noch offen – erst entscheiden (bestätigt/abgelehnt/erledigt).");
  }
  return db.transaction(async (tx) => {
    const [u] = await tx
      .update(schema.engagements)
      .set({ ...patch, version: i.version + 1, updatedAt: new Date() })
      .where(and(eq(schema.engagements.id, id), eq(schema.engagements.version, i.version)))
      .returning();
    if (!u) throw new ConflictError();
    await recordAudit(tx, actor, "engagement.status", "ENGAGEMENT", id, { von: e.status, nach: i.status, grund: i.reason || null, ausnahme: patch.procurementException ?? null });
    // Auftrag (Chance → Auftrag) mitführen, damit Startseite/Verlängerungsregel denselben Stand zeigen
    if (e.orderId) {
      const orderStatus = ["ENDET", "ABGESCHLOSSEN", "ABGEBROCHEN"].includes(i.status) ? "BEENDET" : i.status === "AKTIV" || i.status === "PAUSIERT" ? "GESTARTET" : "GEPLANT";
      await tx.update(schema.orders).set({ engagementStatus: orderStatus, startedAt: i.status === "AKTIV" && patch.actualStart ? new Date(patch.actualStart) : undefined, updatedAt: new Date() }).where(eq(schema.orders.id, e.orderId));
    }
    if (["PAUSIERT", "ENDET", "ABGESCHLOSSEN", "ABGEBROCHEN"].includes(i.status)) {
      // Routine-Check-ins beenden; vertragliche Fristen und offene Zusagen bleiben
      const open = await tx.query.checkins.findMany({ where: and(eq(schema.checkins.engagementId, e.id), eq(schema.checkins.status, "FAELLIG"), isNull(schema.checkins.heldAt)) });
      for (const c of open) await tx.update(schema.checkins).set({ status: "ABGESAGT", note: `${c.note ?? ""}\nEntfallen: Einsatz ${engagementStatusLabel[i.status]}${i.reason ? ` (${i.reason})` : ""}`.trim(), version: c.version + 1, updatedAt: new Date() }).where(eq(schema.checkins.id, c.id));
    }
    const cares = await tx.query.careAssignments.findMany({ where: and(eq(schema.careAssignments.engagementId, e.id), isNull(schema.careAssignments.toDate)) });
    await notify(tx, { workspaceId: actor.workspaceId, userIds: [e.bdUserId, ...cares.map((c) => c.userId)], kind: "KOMMENTAR", title: `${await engagementLabel(tx, e)}: Einsatz ${engagementStatusLabel[i.status]}`, link: `/einsaetze/${e.id}`, actorUserId: actor.userId });
    return u;
  }).then(async (u) => {
    // Übergabe ans Backoffice (Etappe 51): Ende oder Abbruch melden, wenn das Backoffice den Einsatz kennt
    if (i.status === "ENDET" || i.status === "ABGEBROCHEN") {
      const { handoverForChange } = await import("@/modules/conversion/handover");
      // e48: Projektende in Moco setzen und „gültig bis“ an den Unterlagen in SharePoint nachführen
      const endDate = patch.actualEnd ?? todayIso();
      let mocoNote = "";
      let mocoDone = false;
      if (e.mocoProjectId) {
        try {
          const { mocoEnabled, getMocoClient } = await import("@/modules/moco/client");
          if (mocoEnabled()) {
            await getMocoClient().updateProjectFinishDate(e.mocoProjectId, endDate);
            await recordAudit(db, actor, "engagement.moco_finish_date", "ENGAGEMENT", e.id, { mocoProjectId: e.mocoProjectId, finishDate: endDate, anlass: "Einsatzende" });
            mocoNote = " Das Projektende in Moco ist bereits gesetzt.";
            mocoDone = true;
          }
        } catch (err) {
          mocoNote = ` Projektende in Moco bitte von Hand setzen (${(err as Error).message.slice(0, 80)}).`;
        }
      }
      try {
        const { syncEngagementDocs } = await import("@/modules/sharepoint/documents");
        await syncEngagementDocs(e.id, { validTo: endDate });
      } catch (err) {
        console.error("SharePoint nach Einsatzende", (err as Error).message);
      }
      await handoverForChange(actor, e.id, "BEENDET", `${i.status === "ENDET" ? `Endet zum ${patch.actualEnd ?? "?"}` : "Abgebrochen"}${i.reason ? ` – ${i.reason}` : ""}.${mocoNote}${e.freelancerId ? " Freelancer-Vertrag läuft damit aus – ggf. Kündigung/Beendigung schriftlich bestätigen." : ""}`, { mocoDone });
    }
    return u;
  });
}

// ---------------------------------------------------------------------------
// Perioden
// ---------------------------------------------------------------------------

export const periodInput = z.object({
  kind: z.enum(["PLAN", "BESTAETIGT"]).default("PLAN"),
  validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Gültig ab fehlt"),
  validTo: dateStr,
  ek: money,
  vk: money,
  rateUnit: z.enum(["TAG", "STUNDE"]).default("TAG"),
  scopeAmount: z.coerce.number().int().min(0).max(1000).optional().or(z.literal("")),
  scopeUnit: z.enum(["TAGE_PRO_WOCHE", "STUNDEN_PRO_WOCHE", "PROZENT", "TAGE_GESAMT", ""]).optional(),
  source: opt(300),
  note: opt(1000),
  /** abgelöste Periode (Satzänderung/Verlängerung) */
  supersedesId: opt(100),
  /** ausdrückliche Korrektur einer überlappenden bestätigten Periode */
  correction: z.union([z.boolean(), z.enum(["true", "on"])]).optional(),
});

export async function addPeriod(actor: Actor, engagementId: string, raw: unknown, tx0?: Tx) {
  const p = periodInput.safeParse(raw);
  if (!p.success) throw new ValidationError(issues(p.error));
  const a = await requireManagedEngagement(actor, engagementId);
  const i = p.data;
  if (i.validTo && i.validTo < i.validFrom) throw new ValidationError("„Gültig bis“ liegt vor „gültig ab“.");
  // e49c: unplausiblen Umfang abfangen (z. B. „100 Tage/Woche“ – gemeint ist das Kontingent)
  if (typeof i.scopeAmount === "number" && i.scopeAmount > 0) {
    if (i.scopeUnit === "TAGE_PRO_WOCHE" && i.scopeAmount > 7) throw new ValidationError(`${i.scopeAmount} Tage je Woche gibt es nicht – für ein Kontingent bitte die Einheit „Tage gesamt“ wählen.`);
    if (i.scopeUnit === "STUNDEN_PRO_WOCHE" && i.scopeAmount > 60) throw new ValidationError(`${i.scopeAmount} Stunden je Woche sind zu viel – bitte prüfen.`);
    if (i.scopeUnit === "PROZENT" && i.scopeAmount > 100) throw new ValidationError("Mehr als 100 % geht nicht.");
  }
  const run = async (tx: Tx) => {
    if (i.kind === "BESTAETIGT") {
      const confirmed = await tx.query.engagementPeriods.findMany({ where: and(eq(schema.engagementPeriods.engagementId, engagementId), eq(schema.engagementPeriods.kind, "BESTAETIGT"), isNull(schema.engagementPeriods.supersededById)) });
      const overlap = confirmed.filter((c) => c.id !== i.supersedesId && (c.validTo ?? "9999-12-31") >= i.validFrom && (i.validTo ?? "9999-12-31") >= c.validFrom);
      if (overlap.length && !(i.correction === true || i.correction === "true" || i.correction === "on")) throw new ValidationError("Die bestätigte Periode überlappt eine bestehende bestätigte Periode. Entweder die alte als abgelöst angeben oder ausdrücklich als Korrektur kennzeichnen.");
    }
    const [row] = await tx
      .insert(schema.engagementPeriods)
      .values({ workspaceId: actor.workspaceId, engagementId, kind: i.kind, validFrom: i.validFrom, validTo: nul(i.validTo), ek: nul(i.ek), vk: nul(i.vk), rateUnit: i.rateUnit, scopeAmount: i.scopeAmount === "" || i.scopeAmount === undefined ? null : i.scopeAmount, scopeUnit: i.scopeUnit || null, source: nul(i.source), note: nul(i.note), confirmedBy: i.kind === "BESTAETIGT" ? actor.userId : null, confirmedAt: i.kind === "BESTAETIGT" ? new Date() : null, createdBy: actor.userId })
      .returning();
    if (i.supersedesId) {
      const prev = await tx.query.engagementPeriods.findFirst({ where: and(eq(schema.engagementPeriods.id, i.supersedesId), eq(schema.engagementPeriods.engagementId, engagementId)) });
      if (!prev) throw new ValidationError("Abgelöste Periode nicht gefunden.");
      await tx.update(schema.engagementPeriods).set({ supersededById: row!.id }).where(eq(schema.engagementPeriods.id, prev.id));
    }
    await recordAudit(tx, actor, "engagement.period_added", "ENGAGEMENT", engagementId, { art: i.kind, von: i.validFrom, bis: i.validTo || null, abgeloest: i.supersedesId || null });
    void a;
    return row!;
  };
  if (tx0) return run(tx0);
  const row = await db.transaction(run);
  // e48: bestätigte neue Konditionen (Satz/Kontingent) lösen die Übergabe ans Backoffice aus – inkl. Nachtrag beim Freelancer
  if (i.kind === "BESTAETIGT" && i.supersedesId) {
    const { handoverForChange } = await import("@/modules/conversion/handover");
    const unit = i.rateUnit === "STUNDE" ? "Stunde" : "Tag";
    await handoverForChange(actor, engagementId, "KONDITIONEN", `Neue Konditionen ab ${i.validFrom.split("-").reverse().join(".")}${i.vk ? `: VK ${i.vk} je ${unit}` : ""}${i.scopeAmount ? `, Kontingent ${i.scopeAmount} ${i.scopeUnit ?? ""}`.trimEnd() : ""}.${a.engagement.freelancerId ? " Freelancer: Nachtrag erzeugen (Einsatz › Vertrag erzeugen ist mit den neuen Werten vorbelegt) und unterschrieben ablegen." : ""}`);
  }
  return row;
}

type PeriodRow = typeof schema.engagementPeriods.$inferSelect;
/** Aktuell maßgebliche Periode (e49c): nicht abgelöst, jüngstes „gültig ab“; bei Gleichstand die bestätigte, dann die zuletzt angelegte. */
export function currentPeriod<T extends Pick<PeriodRow, "supersededById" | "validFrom" | "kind" | "createdAt">>(periods: T[]): T | null {
  return (
    [...periods]
      .filter((p) => !p.supersededById)
      .sort((a, b) => b.validFrom.localeCompare(a.validFrom) || Number(b.kind === "BESTAETIGT") - Number(a.kind === "BESTAETIGT") || b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null
  );
}

/**
 * e122: Satz an einem Stichtag. Der Accountmeister führt die Konditionen (Bestellung, Verlängerung, Pflege von Hand);
 * maßgeblich ist die Periode, die am Tag gilt – nicht die jüngste (die kann erst künftig beginnen).
 */
type RatePeriod = Pick<PeriodRow, "supersededById" | "validFrom" | "validTo" | "kind" | "createdAt" | "vk" | "rateUnit" | "source">;
export function periodOn<T extends RatePeriod>(periods: T[], date: string): T | null {
  const live = periods.filter((p) => !p.supersededById && p.vk != null);
  const valid = live.filter((p) => p.validFrom <= date && (!p.validTo || p.validTo >= date));
  return currentPeriod(valid) ?? currentPeriod(live.filter((p) => p.validFrom <= date)) ?? null;
}
/** Tagessatz (VK) einer Periode – Stundensätze × 8. */
export function vkDayOf(p: Pick<PeriodRow, "vk" | "rateUnit"> | null | undefined): number | null {
  if (!p?.vk) return null;
  return p.rateUnit === "STUNDE" ? Math.round(Number(p.vk) * 8 * 100) / 100 : Number(p.vk);
}
/** Nächste abweichende Kondition nach dem Stichtag (z. B. neue Bestellung ab Januar). */
export function nextRate<T extends RatePeriod>(periods: T[], date: string): { from: string; vkDay: number } | null {
  const now = vkDayOf(periodOn(periods, date));
  const fut = periods.filter((p) => !p.supersededById && p.vk != null && p.validFrom > date).sort((a, b) => a.validFrom.localeCompare(b.validFrom));
  for (const p of fut) {
    const v = vkDayOf(p);
    if (v != null && v !== now) return { from: p.validFrom, vkDay: v };
  }
  return null;
}

export const conditionsInput = z.object({
  validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Bitte angeben, ab wann die neuen Konditionen gelten."),
  vk: money,
  ek: money,
  rateUnit: z.enum(["TAG", "STUNDE"]),
  scopeAmount: z.coerce.number().int().min(0).max(1000).optional().or(z.literal("")),
  scopeUnit: z.enum(["TAGE_PRO_WOCHE", "STUNDEN_PRO_WOCHE", "PROZENT", "TAGE_GESAMT", ""]).optional(),
  note: opt(1000),
});

/**
 * Konditionen ändern (e49c) – der einfache Weg: neuer Satz ab einem Datum, bis zum Ende des Einsatzes, sofort bestätigt.
 * Leere Felder übernehmen den bisherigen Wert. Beginnt die Änderung am oder vor dem Start der aktuellen Periode, wird
 * diese abgelöst (Korrektur); sonst gilt die neue Periode ab dem Datum zusätzlich.
 */
export async function changeConditions(actor: Actor, engagementId: string, raw: unknown) {
  const p = conditionsInput.safeParse(raw);
  if (!p.success) throw new ValidationError(issues(p.error));
  const i = p.data;
  if (!i.vk && !i.ek && (i.scopeAmount === "" || i.scopeAmount === undefined)) throw new ValidationError("Bitte mindestens den neuen VK, EK oder Umfang eintragen.");
  const a = await requireManagedEngagement(actor, engagementId);
  const e = a.engagement;
  const cur = currentPeriod(await db.query.engagementPeriods.findMany({ where: eq(schema.engagementPeriods.engagementId, engagementId) }));
  const validTo = e.plannedEnd && e.plannedEnd >= i.validFrom ? e.plannedEnd : "";
  return addPeriod(actor, engagementId, {
    kind: "BESTAETIGT",
    validFrom: i.validFrom,
    validTo,
    vk: i.vk || cur?.vk || "",
    ek: i.ek || cur?.ek || "",
    rateUnit: i.rateUnit,
    scopeAmount: i.scopeAmount === "" || i.scopeAmount === undefined ? cur?.scopeAmount ?? "" : i.scopeAmount,
    scopeUnit: i.scopeUnit || cur?.scopeUnit || "",
    source: "Konditionen geändert",
    note: i.note || "",
    supersedesId: cur && cur.validFrom >= i.validFrom ? cur.id : cur && cur.kind === "PLAN" ? cur.id : "",
    correction: "true",
  });
}

export const correctionInput = z.object({
  version: z.coerce.number().int().positive(),
  status: z.enum(engagementStatusValues).optional().or(z.literal("")),
  plannedStart: dateStr,
  plannedEnd: dateStr,
  vk: money,
  ek: money,
  rateUnit: z.enum(["TAG", "STUNDE", ""]).optional(),
  note: opt(500),
});

/** Den Einkaufssatz korrigiert nur, wer ihn sehen darf: Geschäftsführung, Sales Operations/Backoffice und der BD des Einsatzes. */
export function canCorrectEk(actor: Actor, a: { ops: boolean; engagement: { bdUserId: string } }): boolean {
  return hasRole(actor, "CEO") || actor.roles.has("SALES_OPS") || a.ops || a.engagement.bdUserId === actor.userId;
}

/** Wer die Schnellkorrektur nutzen darf (e85): Geschäftsführung, Sales Operations und der Principal am Kunden. */
export function canCorrectEngagement(actor: Actor, a: { manage: boolean; engagement: { accountId: string } }): boolean {
  return a.manage && (hasRole(actor, "CEO") || actor.roles.has("SALES_OPS") || hasRole(actor, "PRINCIPAL", a.engagement.accountId));
}

/**
 * Schnellkorrektur (e85): falsch angelegte Einsätze in einem Schritt richtigstellen – Status, Laufzeit und Satz der
 * geltenden Periode. Es ist eine Korrektur, kein Geschäftsvorfall: keine Übergabe ans Backoffice, kein Schreiben nach
 * Moco oder SharePoint, keine neue Periode. Jede Änderung steht mit Vorher/Nachher im Verlauf.
 */
export async function correctEngagement(actor: Actor, id: string, raw: unknown) {
  const p = correctionInput.safeParse(raw);
  if (!p.success) throw new ValidationError(issues(p.error));
  const i = p.data;
  const a = await requireEngagement(actor, id);
  if (!canCorrectEngagement(actor, a)) throw new ForbiddenError("Die Schnellkorrektur nutzen Geschäftsführung, Sales Operations und der Principal am Kunden.");
  const e = a.engagement;
  const today = todayIso();
  const start = i.plannedStart || e.plannedStart;
  const end = i.plannedEnd || e.plannedEnd;
  if (start && end && end < start) throw new ValidationError("Das Ende liegt vor dem Start.");
  const changes: Record<string, { vorher: unknown; nachher: unknown }> = {};
  const patch: Partial<typeof schema.engagements.$inferInsert> = {};
  if (i.plannedStart && i.plannedStart !== e.plannedStart) { patch.plannedStart = i.plannedStart; changes.start = { vorher: e.plannedStart, nachher: i.plannedStart }; if (e.actualStart) patch.actualStart = i.plannedStart <= today ? i.plannedStart : null; }
  if (i.plannedEnd && i.plannedEnd !== e.plannedEnd) { patch.plannedEnd = i.plannedEnd; changes.ende = { vorher: e.plannedEnd, nachher: i.plannedEnd }; if (e.actualEnd) patch.actualEnd = i.plannedEnd; }
  const status = i.status || e.status;
  if (status !== e.status) {
    patch.status = status;
    patch.statusReason = `Korrigiert${i.note ? `: ${i.note}` : ""}`;
    patch.reviewDate = null;
    changes.status = { vorher: e.status, nachher: status };
    const running = ["VORBEREITUNG", "GEPLANT", "AKTIV", "PAUSIERT"].includes(status);
    if (running) patch.actualEnd = null;
    if (["VORBEREITUNG", "GEPLANT"].includes(status)) patch.actualStart = null;
    if (["AKTIV", "PAUSIERT"].includes(status) && !e.actualStart) patch.actualStart = start && start <= today ? start : today;
    if (["ENDET", "ABGESCHLOSSEN"].includes(status) && !e.actualEnd) patch.actualEnd = end ?? today;
  }
  const periods = await db.query.engagementPeriods.findMany({ where: eq(schema.engagementPeriods.engagementId, id) });
  const cur = currentPeriod(periods);
  const mayEk = canCorrectEk(actor, a);
  const periodPatch: Partial<typeof schema.engagementPeriods.$inferInsert> = {};
  if (i.vk && Number(i.vk) !== Number(cur?.vk ?? NaN)) { periodPatch.vk = i.vk; changes.vk = { vorher: cur?.vk ?? null, nachher: i.vk }; }
  if (i.ek && mayEk && Number(i.ek) !== Number(cur?.ek ?? NaN)) { periodPatch.ek = i.ek; changes.ek = { vorher: cur?.ek ?? null, nachher: i.ek }; }
  if (i.rateUnit && i.rateUnit !== cur?.rateUnit && (cur || i.vk || i.ek)) { periodPatch.rateUnit = i.rateUnit; changes.einheit = { vorher: cur?.rateUnit ?? null, nachher: i.rateUnit }; }
  // Die geltende Periode folgt der Laufzeit, wenn sie bisher genau daran hing
  if (cur && patch.plannedStart && cur.validFrom === e.plannedStart) periodPatch.validFrom = patch.plannedStart;
  if (cur && patch.plannedEnd && cur.validTo === e.plannedEnd) periodPatch.validTo = patch.plannedEnd;
  if (Object.keys(changes).length === 0) throw new ValidationError("Es wurde nichts geändert.");
  return db.transaction(async (tx) => {
    const [u] = await tx.update(schema.engagements).set({ ...patch, version: i.version + 1, updatedAt: new Date() }).where(and(eq(schema.engagements.id, id), eq(schema.engagements.version, i.version))).returning();
    if (!u) throw new ConflictError();
    if (Object.keys(periodPatch).length > 0) {
      if (cur) await tx.update(schema.engagementPeriods).set(periodPatch).where(eq(schema.engagementPeriods.id, cur.id));
      else if (!start) throw new ValidationError("Für den Satz bitte auch den Start angeben.");
      else await tx.insert(schema.engagementPeriods).values({ workspaceId: actor.workspaceId, createdBy: actor.userId, engagementId: id, kind: "BESTAETIGT", validFrom: start, validTo: end ?? null, vk: periodPatch.vk ?? null, ek: periodPatch.ek ?? null, rateUnit: periodPatch.rateUnit ?? "TAG", source: "Schnellkorrektur", confirmedBy: actor.userId, confirmedAt: new Date() });
    }
    if (patch.status && e.orderId) {
      const orderStatus = ["ENDET", "ABGESCHLOSSEN", "ABGEBROCHEN"].includes(status) ? "BEENDET" : status === "AKTIV" || status === "PAUSIERT" ? "GESTARTET" : "GEPLANT";
      await tx.update(schema.orders).set({ engagementStatus: orderStatus, updatedAt: new Date() }).where(eq(schema.orders.id, e.orderId));
    }
    // Der Einkaufssatz steht nicht im Verlauf – nur, dass er geändert wurde
    const { ek, ...visible } = changes;
    await recordAudit(tx, actor, "engagement.corrected", "ENGAGEMENT", id, { ...visible, ...(ek ? { ek: "geändert" } : {}), notiz: i.note || null });
    return { engagement: u, changed: Object.keys(changes) };
  });
}

/** Eine Plan-Periode entfernen (e49c), z. B. eine versehentlich angelegte. Bestätigte Perioden bleiben als Historie. */
export async function removePlanPeriod(actor: Actor, engagementId: string, periodId: string) {
  await requireManagedEngagement(actor, engagementId);
  const row = await db.query.engagementPeriods.findFirst({ where: and(eq(schema.engagementPeriods.id, periodId), eq(schema.engagementPeriods.engagementId, engagementId)) });
  if (!row) throw new NotFoundError("Periode");
  if (row.kind !== "PLAN") throw new ValidationError("Bestätigte Perioden bleiben als Historie – bitte über „Konditionen ändern“ korrigieren.");
  const others = await db.query.engagementPeriods.findMany({ where: eq(schema.engagementPeriods.engagementId, engagementId) });
  if (others.filter((x) => !x.supersededById && x.id !== row.id).length === 0 && !others.some((x) => x.supersededById === row.id)) throw new ValidationError("Das ist die einzige Periode des Einsatzes – bitte über „Konditionen ändern“ korrigieren.");
  await db.transaction(async (tx) => {
    // was diese Periode abgelöst hatte, gilt wieder
    await tx.update(schema.engagementPeriods).set({ supersededById: null }).where(eq(schema.engagementPeriods.supersededById, row.id));
    await tx.delete(schema.engagementPeriods).where(eq(schema.engagementPeriods.id, row.id));
    await recordAudit(tx, actor, "engagement.period_removed", "ENGAGEMENT", engagementId, { von: row.validFrom, bis: row.validTo, vk: row.vk });
  });
}

// ---------------------------------------------------------------------------
// Beschaffungsprofil und Unterlagen
// ---------------------------------------------------------------------------

export const profileInput = z.object({
  version: z.coerce.number().int().min(0).optional(),
  note: opt(1000),
  approve: z.union([z.boolean(), z.enum(["true", "on"])]).optional(),
});

/** Profil pflegen: Felder `req_<SIDE>_<TYPE>=on`. Freigabe durch Principal/CEO/zuständigen BD (Entwicklungsdefault, Abschnitt 16). */
export async function saveProcurementProfile(actor: Actor, accountId: string, raw: Record<string, unknown>) {
  const p = profileInput.safeParse(raw);
  if (!p.success) throw new ValidationError(issues(p.error));
  const { getAccount } = await import("@/modules/accounts/service");
  const account = await getAccount(actor, accountId);
  const { isStaffingManager } = await import("@/modules/staffing/authz");
  if (!isStaffingManager(actor, account, null)) throw new ForbiddenError("Das Beschaffungsprofil pflegen zuständiger BD, Principal oder CEO.");
  const required: { side: string; docType: string }[] = [];
  for (const side of ["KUNDE", "FREELANCER"]) for (const t of docTypeValues) if (raw[`req_${side}_${t}`] === "on" || raw[`req_${side}_${t}`] === "true") required.push({ side, docType: t });
  const approve = p.data.approve === true || p.data.approve === "true" || p.data.approve === "on";
  await db.transaction(async (tx) => {
    await tx
      .insert(schema.procurementProfiles)
      .values({ accountId, workspaceId: actor.workspaceId, required, note: nul(p.data.note), approvedBy: approve ? actor.userId : null, approvedAt: approve ? new Date() : null })
      .onConflictDoUpdate({ target: schema.procurementProfiles.accountId, set: { required, note: nul(p.data.note), approvedBy: approve ? actor.userId : null, approvedAt: approve ? new Date() : null, updatedAt: new Date() } });
    await recordAudit(tx, actor, approve ? "procurement_profile.approved" : "procurement_profile.saved", "ACCOUNT", accountId, { anzahl: required.length });
  });
}

export const contractDocInput = z.object({
  side: z.enum(["KUNDE", "FREELANCER"]),
  docType: z.enum(docTypeValues),
  title: z.string().trim().min(2).max(200),
  versionLabel: opt(50),
  validFrom: dateStr,
  validTo: dateStr,
  signedStatus: z.enum(["ENTWURF", "VERSENDET", "UNTERSCHRIEBEN", "GEKUENDIGT"]).default("ENTWURF"),
  link: opt(500),
  reference: opt(200),
  reviewNote: opt(1000),
  sourceId: opt(100),
});

/** Dokumenttyp-Vorschlag aus extrahiertem Text (regelbasiert) – mit Belegstelle, nie automatisch übernommen. */
export function suggestDocType(text: string): { docType: (typeof docTypeValues)[number]; evidence: string } | null {
  const rules: [RegExp, (typeof docTypeValues)[number]][] = [
    [/rahmenvertrag|rahmenvereinbarung|master services agreement/i, "RAHMENVERTRAG"],
    [/\bnachtrag|änderungsvereinbarung|amendment\b/i, "NACHTRAG"],
    [/kündigung|kuendigung|termination/i, "KUENDIGUNG"],
    [/geheimhaltung|vertraulichkeitsvereinbarung|non-disclosure|\bnda\b/i, "NDA"],
    [/bestellung|bestellnummer|purchase order|\bpo[-\s]?nr|bestellen wir|wir bestellen/i, "BESTELLUNG"],
    [/einzelbeauftragung|einzelauftrag|leistungsschein|statement of work|\bsow\b|beauftragung/i, "EINZELBEAUFTRAGUNG"],
    // Red Team e63: Angebote wurden nie erkannt; „Stellenangebot“ bleibt außen vor (Wortgrenze)
    [/\bangebot\b|\bangebotsnummer\b|\bquotation\b|\boffer\b/i, "ANGEBOT"],
  ];
  for (const [re, t] of rules) {
    const m = re.exec(text);
    if (m) {
      const start = Math.max(0, m.index - 60);
      return { docType: t, evidence: text.slice(start, m.index + m[0].length + 60).replace(/\s+/g, " ").trim() };
    }
  }
  return null;
}

/** Unterlage anlegen (optional mit hochgeladenem Dokument) und mit dem Einsatz verknüpfen. */
export async function addContractDocument(actor: Actor, engagementId: string, raw: unknown, file: { name: string; type: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> } | null, opts: { skipSharePoint?: boolean } = {}) {
  const p = contractDocInput.safeParse(raw);
  if (!p.success) throw new ValidationError(issues(p.error));
  const a = await requireEngagement(actor, engagementId);
  if (!(a.manage || a.care)) throw new ForbiddenError();
  const i = p.data;
  let sourceId: string | null = i.sourceId || null;
  let suggestion: { docType: string; evidence: string; extractStatus: string; note: string | null } | null = null;
  if (file && file.size > 0) {
    const { uploadDocument } = await import("@/modules/documents/service");
    const up = await uploadDocument(actor, { setupId: a.engagement.setupId, title: i.title, accessClass: "ACCOUNT_TEAM" }, file);
    sourceId = up.sourceId;
    const sug = up.extract.status === "OK" || up.extract.status === "TEILWEISE" ? suggestDocType(up.extract.text) : null;
    suggestion = { docType: sug?.docType ?? "", evidence: sug?.evidence ?? "", extractStatus: up.extract.status, note: up.extract.status === "LEER" ? "Scan erkannt – nicht ausgewertet. Typ und Angaben bitte manuell prüfen." : up.extract.note };
  }
  if (i.signedStatus === "UNTERSCHRIEBEN" && !sourceId && !i.link) throw new ValidationError("„Unterschrieben“ braucht einen Beleg: Datei oder Link zum führenden Ablageort.");
  const res = await db.transaction(async (tx) => {
    const [d] = await tx
      .insert(schema.contractDocuments)
      .values({ workspaceId: actor.workspaceId, accountId: a.engagement.accountId, side: i.side, docType: i.docType, title: i.title, versionLabel: nul(i.versionLabel), validFrom: nul(i.validFrom), validTo: nul(i.validTo), signedStatus: i.signedStatus, sourceId, link: nul(i.link), reference: nul(i.reference), freelancerId: i.side === "FREELANCER" ? a.engagement.freelancerId : null, reviewNote: nul(i.reviewNote), reviewedBy: a.manage ? actor.userId : null, reviewedAt: a.manage ? new Date() : null, suggestion, createdBy: actor.userId })
      .returning();
    await tx.insert(schema.engagementDocuments).values({ engagementId, documentId: d!.id }).onConflictDoNothing();
    await recordAudit(tx, actor, "contract_document.added", "ENGAGEMENT", engagementId, { typ: i.docType, seite: i.side, status: i.signedStatus, vorschlag: suggestion?.docType ?? null });
    return { document: d!, suggestion };
  });
  // e48: hochgeladene Datei landet auch in SharePoint (Kunden- bzw. Freelancer-Ordner); ein Fehler wird nur gemeldet
  let sharepointError: string | null = null;
  if (file && file.size > 0 && !opts.skipSharePoint) {
    try {
      const { fileDocument } = await import("@/modules/sharepoint/documents");
      const sp = await fileDocument(res.document.id, file.name, await file.arrayBuffer());
      if (sp) res.document = { ...res.document, link: sp.webUrl };
    } catch (err) {
      sharepointError = (err as Error).message;
      console.error("SharePoint-Ablage", sharepointError);
    }
  }
  return { ...res, sharepointError };
}

/**
 * Bestellnummer nachtragen (e48c), z. B. wenn die Verlängerung mündlich zugesagt war und die Bestellung später kommt:
 * am Einsatz und an der jüngsten Verlängerung fortschreiben, Backoffice informieren, SharePoint nachführen.
 */
export async function setOrderReference(actor: Actor, engagementId: string, reference: string) {
  const ref = reference.trim();
  if (ref.length < 2 || ref.length > 200) throw new ValidationError("Bitte die Bestellnummer eintragen.");
  const a = await requireEngagement(actor, engagementId);
  if (!(a.manage || a.care || a.ops)) throw new ForbiddenError();
  const e = a.engagement;
  if (e.orderReference === ref) return { changed: false };
  await db.transaction(async (tx) => {
    await tx.update(schema.engagements).set({ orderReference: ref, updatedAt: new Date() }).where(eq(schema.engagements.id, e.id));
    const last = await tx.query.renewalDecisions.findFirst({ where: eq(schema.renewalDecisions.engagementId, e.id), orderBy: desc(schema.renewalDecisions.createdAt) });
    if (last && !last.orderReference) await tx.update(schema.renewalDecisions).set({ orderReference: ref }).where(eq(schema.renewalDecisions.id, last.id));
    await recordAudit(tx, actor, "engagement.order_reference", "ENGAGEMENT", e.id, { bestellnummer: ref, vorher: e.orderReference ?? null, anlass: "nachgetragen" });
  });
  const { createHandover } = await import("@/modules/conversion/handover");
  await createHandover(actor, e.id, "BESTELLUNG_NACHGEREICHT", { hinweis: `Bestellnummer ${ref}${e.orderReference ? ` (vorher ${e.orderReference})` : ""}.` }).catch((err) => console.error("Übergabe", (err as Error).message));
  try {
    const { syncEngagementDocs } = await import("@/modules/sharepoint/documents");
    await syncEngagementDocs(e.id);
  } catch (err) {
    console.error("SharePoint nach Bestellnummer", (err as Error).message);
  }
  return { changed: true };
}

/** Erzeugter Vertragsentwurf (Vorlage)? Dann gilt „unterschrieben“ nur mit hochgeladener unterschriebener Fassung. */
export function isGeneratedDraft(d: { reviewNote: string | null; versionLabel: string | null }): boolean {
  return !!d.reviewNote?.startsWith("Erzeugt aus der Vorlage");
}

/**
 * Unterschriebene Fassung zu einer Unterlage hochladen (e48): landet lokal und in SharePoint neben dem Entwurf,
 * die Unterlage zeigt danach auf die unterschriebene Datei, der Entwurf steht in SharePoint auf „ersetzt“.
 */
export async function uploadSignedVersion(actor: Actor, engagementId: string, documentId: string, file: { name: string; type: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> } | null) {
  if (!file || file.size === 0) throw new ValidationError("Bitte die unterschriebene Datei auswählen.");
  const a = await requireEngagement(actor, engagementId);
  if (!(a.manage || a.care)) throw new ForbiddenError();
  const d = await db.query.contractDocuments.findFirst({ where: and(eq(schema.contractDocuments.id, documentId), eq(schema.contractDocuments.workspaceId, actor.workspaceId)) });
  if (!d) throw new NotFoundError("Unterlage");
  const { uploadDocument } = await import("@/modules/documents/service");
  const up = await uploadDocument(actor, { setupId: a.engagement.setupId, title: `${d.title} (unterschrieben)`.slice(0, 200), accessClass: "ACCOUNT_TEAM" }, file);
  const old = d.spDriveId && d.spItemId ? { drive: d.spDriveId, item: d.spItemId } : null;
  await db.update(schema.contractDocuments).set({ sourceId: up.sourceId, signedStatus: "UNTERSCHRIEBEN", spDriveId: null, spItemId: null, reviewNote: `${d.reviewNote ? `${d.reviewNote} ` : ""}Unterschriebene Fassung am ${new Date().toLocaleDateString("de-DE")} hochgeladen.`.slice(0, 1000), reviewedBy: actor.userId, reviewedAt: new Date(), version: d.version + 1, updatedAt: new Date() }).where(eq(schema.contractDocuments.id, d.id));
  let sharepointError: string | null = null;
  try {
    const { fileDocument, markReplaced } = await import("@/modules/sharepoint/documents");
    const ext = /\.[a-z0-9]+$/i.exec(file.name)?.[0] ?? "";
    const sp = await fileDocument(d.id, `${file.name.replace(/\.[a-z0-9]+$/i, "")}_unterschrieben${ext}`.replace(/_unterschrieben_unterschrieben/, "_unterschrieben"), await file.arrayBuffer());
    if (sp && old) await markReplaced(old.drive, old.item);
  } catch (err) {
    sharepointError = (err as Error).message;
    console.error("SharePoint-Ablage", sharepointError);
  }
  await recordAudit(db, actor, "contract_document.signed_uploaded", "ENGAGEMENT", engagementId, { dokument: d.id });
  return { sharepointError };
}

export const docStatusInput = z.object({
  version: z.coerce.number().int().positive(),
  signedStatus: z.enum(["ENTWURF", "VERSENDET", "UNTERSCHRIEBEN", "GEKUENDIGT"]),
  reviewNote: opt(1000),
  link: opt(500),
  /** Korrektur von Seite/Typ (z. B. „Bestellung“ war eigentlich die Einzelbeauftragung) */
  side: z.enum(["KUNDE", "FREELANCER", ""]).optional(),
  docType: z.enum([...docTypeValues, ""]).optional(),
});

export async function setContractDocumentStatus(actor: Actor, engagementId: string, documentId: string, raw: unknown) {
  const p = docStatusInput.safeParse(raw);
  if (!p.success) throw new ValidationError(issues(p.error));
  const a = await requireEngagement(actor, engagementId);
  if (!a.manage) throw new ForbiddenError("Den Vertragsstatus setzt der verantwortliche BD, Principal oder CEO.");
  const d = await db.query.contractDocuments.findFirst({ where: and(eq(schema.contractDocuments.id, documentId), eq(schema.contractDocuments.workspaceId, actor.workspaceId)) });
  if (!d) throw new NotFoundError("Unterlage");
  if (p.data.signedStatus === "UNTERSCHRIEBEN" && !d.sourceId && !d.link && !p.data.link) throw new ValidationError("„Unterschrieben“ braucht einen Beleg: Datei oder Link.");
  // e48: Der erzeugte Entwurf ist nie die unterschriebene Fassung
  if (p.data.signedStatus === "UNTERSCHRIEBEN" && d.signedStatus !== "UNTERSCHRIEBEN" && isGeneratedDraft(d) && !p.data.link) throw new ValidationError("Das ist der erzeugte Entwurf. Bitte die unterschriebene Fassung hochladen („Unterschriebene Fassung hochladen“) – dann steht der Vertrag auf „unterschrieben“.");
  const updated = await db.transaction(async (tx) => {
    const [u] = await tx
      .update(schema.contractDocuments)
      .set({ signedStatus: p.data.signedStatus, side: p.data.side || d.side, docType: p.data.docType || d.docType, freelancerId: (p.data.side || d.side) === "FREELANCER" ? (d.freelancerId ?? a.engagement.freelancerId) : null, reviewNote: p.data.reviewNote || d.reviewNote, link: p.data.link || d.link, reviewedBy: actor.userId, reviewedAt: new Date(), version: p.data.version + 1, updatedAt: new Date() })
      .where(and(eq(schema.contractDocuments.id, documentId), eq(schema.contractDocuments.version, p.data.version)))
      .returning();
    if (!u) throw new ConflictError();
    await recordAudit(tx, actor, "contract_document.status", "ENGAGEMENT", engagementId, { dokument: documentId, status: p.data.signedStatus });
    return u;
  });
  // e45: Status in SharePoint nachführen (nur bei dort abgelegten Unterlagen; ein Fehler ändert am Ergebnis nichts)
  if (updated.spItemId) {
    const { syncDocumentFields } = await import("@/modules/sharepoint/service");
    await syncDocumentFields(updated.id).catch((err) => console.error("SharePoint-Status", (err as Error).message));
  }
  return updated;
}

/** Bestehende Unterlage des Kunden (z. B. Rahmenvertrag) an einen weiteren Einsatz hängen. */
export async function linkContractDocument(actor: Actor, engagementId: string, documentId: string) {
  const a = await requireEngagement(actor, engagementId);
  if (!(a.manage || a.care)) throw new ForbiddenError();
  const d = await db.query.contractDocuments.findFirst({ where: and(eq(schema.contractDocuments.id, documentId), eq(schema.contractDocuments.accountId, a.engagement.accountId)) });
  if (!d) throw new NotFoundError("Unterlage");
  await db.transaction(async (tx) => {
    await tx.insert(schema.engagementDocuments).values({ engagementId, documentId }).onConflictDoNothing();
    await recordAudit(tx, actor, "contract_document.linked", "ENGAGEMENT", engagementId, { dokument: documentId });
  });
}

// ---------------------------------------------------------------------------
// Listen und Detail
// ---------------------------------------------------------------------------

export type MoodMark = { mood: "POSITIV" | "MITTEL" | "NEGATIV"; at: string; note: string | null };
export type EngagementView = EngagementRow & { accountName: string; freelancerName: string; personName: string; bdName: string; careNames: string[]; daysToEnd: number | null; nextCheckin: string | null; checkinOverdue: boolean; procurement: ProcurementCheck; renewalStatus: string | null; renewalTo: string | null; pingDate: string | null; triggerDate: string | null; moodKunde: MoodMark | null; moodFreelancer: MoodMark | null; contacts: RenewalContacts; endDate: string | null; overdue: boolean };

/** Letzte Stimmung je Seite aus erledigten Check-ins (Schnellerfassung „Stimmung: …“ oder Notiz). */
function moodOf(rows: { side: string; status: string; heldAt: Date | null; note: string | null; dueDate: string }[], side: "KUNDE" | "FREELANCER"): MoodMark | null {
  const done = rows.filter((c) => c.side === side && c.status === "ERLEDIGT").sort((a, b) => (b.heldAt?.getTime() ?? 0) - (a.heldAt?.getTime() ?? 0));
  const last = done[0];
  if (!last) return null;
  const m = /Stimmung:\s*(positiv|mittel|negativ)/i.exec(last.note ?? "");
  const mood = m ? (m[1]!.toUpperCase() as MoodMark["mood"]) : null;
  if (!mood) return null;
  return { mood, at: (last.heldAt ?? new Date(last.dueDate)).toISOString().slice(0, 10), note: last.note };
}

async function decorate(actor: Actor, rows: EngagementRow[]): Promise<EngagementView[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [accounts, fls, users, cares, cis, rens] = await Promise.all([
    db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(rows.map((r) => r.accountId))]), columns: { id: true, name: true } }),
    db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, [...new Set(rows.map((r) => r.freelancerId).filter((x): x is string => !!x)), "-"]), columns: { id: true, displayName: true } }),
    db.query.users.findMany({ where: eq(schema.users.workspaceId, actor.workspaceId), columns: { id: true, displayName: true } }),
    db.query.careAssignments.findMany({ where: and(inArray(schema.careAssignments.engagementId, ids), isNull(schema.careAssignments.toDate)) }),
    db.query.checkins.findMany({ where: and(inArray(schema.checkins.engagementId, ids), inArray(schema.checkins.status, ["FAELLIG", "ANGEFRAGT", "GEPLANT", "ERLEDIGT"])) }),
    db.query.renewalDecisions.findMany({ where: inArray(schema.renewalDecisions.engagementId, ids), orderBy: desc(schema.renewalDecisions.createdAt) }),
  ]);
  const contacts = await loadRenewalContacts(rows);
  const an = new Map(accounts.map((a) => [a.id, a.name]));
  const fn = new Map(fls.map((f) => [f.id, f.displayName]));
  const un = new Map(users.map((u) => [u.id, u.displayName]));
  const t = todayIso();
  const out: EngagementView[] = [];
  for (const r of rows) {
    const mine = cis.filter((c) => c.engagementId === r.id);
    const next = mine.filter((c) => c.status !== "ERLEDIGT").map((c) => c.dueDate).sort()[0] ?? null;
    const ren = rens.find((x) => x.engagementId === r.id);
    out.push({
      ...r,
      accountName: an.get(r.accountId) ?? "?",
      freelancerName: r.freelancerId ? fn.get(r.freelancerId) ?? "?" : r.internalUserId ? `${un.get(r.internalUserId) ?? "?"} (intern)` : "?",
      personName: r.freelancerId ? fn.get(r.freelancerId) ?? "?" : r.internalUserId ? un.get(r.internalUserId) ?? "?" : "?",
      moodKunde: moodOf(mine, "KUNDE"),
      moodFreelancer: moodOf(mine, "FREELANCER"),
      renewalTo: ren?.proposedTo ?? null,
      bdName: un.get(r.bdUserId) ?? "?",
      careNames: cares.filter((c) => c.engagementId === r.id).map((c) => `${un.get(c.userId) ?? "?"} (${careRoleLabel[c.role] ?? c.role})`),
      daysToEnd: r.plannedEnd ? Math.round((new Date(r.plannedEnd).getTime() - new Date(t).getTime()) / 86400000) : null,
      nextCheckin: next,
      checkinOverdue: !!next && next < t,
      procurement: await procurementCheck(r),
      renewalStatus: ren?.status ?? null,
      pingDate: renewalPingDate(r),
      triggerDate: renewalTriggerDate(r),
      contacts: contacts.get(r.id) ?? { renewal: null, order: null, approach: null, source: null },
      endDate: r.actualEnd ?? r.plannedEnd ?? null,
      overdue: isOverdueEngagement(r, t),
    });
  }
  return out;
}

/** Laufend im Sinne der Übersicht: noch nicht beendet und Ende nicht überschritten. */
export const RUNNING_STATUSES = ["VORBEREITUNG", "GEPLANT", "AKTIV", "PAUSIERT", "ENDET"] as const;
/** Ende (bestätigt oder geplant) liegt zurück, der Einsatz ist aber nicht abgeschlossen. */
export function isOverdueEngagement(r: Pick<EngagementRow, "status" | "actualEnd" | "plannedEnd">, today = todayIso()): boolean {
  const end = r.actualEnd ?? r.plannedEnd;
  return ["AKTIV", "PAUSIERT", "ENDET"].includes(r.status) && !!end && end < today;
}

export const engagementFilterValues = ["laufend", "ende_ueberschritten", "ohne_ansprechpartner", "alle", "aktiv", "vertrag_offen", "enden_8w", "enden_30", "enden_60", "enden_90", "checkin_ueberfaellig", "betreuung", "abgeschlossen"] as const;
export type EngagementFilter = (typeof engagementFilterValues)[number];

export async function listEngagements(actor: Actor, filter: EngagementFilter = "laufend", q = "") {
  const rows = await db.query.engagements.findMany({ where: eq(schema.engagements.workspaceId, actor.workspaceId), orderBy: [asc(schema.engagements.plannedEnd), desc(schema.engagements.createdAt)] });
  const visible: EngagementRow[] = [];
  const mine = new Set<string>();
  for (const r of rows) {
    const a = await engagementAccess(actor, r);
    if (!a) continue;
    visible.push(r);
    if (a.care) mine.add(r.id);
  }
  let v = await decorate(actor, visible);
  const needle = q.trim().toLowerCase();
  if (needle) v = v.filter((x) => [x.personName, x.accountName, x.title, x.bdName, String(x.mocoProjectId ?? "")].some((f) => f.toLowerCase().includes(needle)));
  const active = (x: EngagementView) => (RUNNING_STATUSES as readonly string[]).includes(x.status) && !x.overdue;
  const noContact = (x: EngagementView) => active(x) && !x.contacts.renewal;
  const counts = {
    laufend: v.filter(active).length,
    ende_ueberschritten: v.filter((x) => x.overdue).length,
    ohne_ansprechpartner: v.filter(noContact).length,
    alle: v.length,
    aktiv: v.filter((x) => x.status === "AKTIV" && !x.overdue).length,
    vertrag_offen: v.filter((x) => active(x) && x.procurement.complete !== true && !x.procurementException).length,
    enden_8w: v.filter((x) => active(x) && x.daysToEnd !== null && x.daysToEnd <= EXPIRY_WINDOW_DAYS).length,
    enden_30: v.filter((x) => active(x) && x.daysToEnd !== null && x.daysToEnd <= 30).length,
    enden_60: v.filter((x) => active(x) && x.daysToEnd !== null && x.daysToEnd <= 60).length,
    enden_90: v.filter((x) => active(x) && x.daysToEnd !== null && x.daysToEnd <= 90).length,
    checkin_ueberfaellig: v.filter((x) => x.checkinOverdue).length,
    betreuung: v.filter((x) => mine.has(x.id)).length,
    abgeschlossen: v.filter((x) => ["ABGESCHLOSSEN", "ABGEBROCHEN"].includes(x.status)).length,
  };
  const items =
    filter === "laufend" ? v.filter(active)
    : filter === "ende_ueberschritten" ? v.filter((x) => x.overdue)
    : filter === "ohne_ansprechpartner" ? v.filter(noContact)
    : filter === "aktiv" ? v.filter((x) => x.status === "AKTIV" && !x.overdue)
    : filter === "vertrag_offen" ? v.filter((x) => active(x) && x.procurement.complete !== true && !x.procurementException)
    : filter === "enden_8w" ? v.filter((x) => active(x) && x.daysToEnd !== null && x.daysToEnd <= EXPIRY_WINDOW_DAYS)
    : filter === "enden_30" ? v.filter((x) => active(x) && x.daysToEnd !== null && x.daysToEnd <= 30)
    : filter === "enden_60" ? v.filter((x) => active(x) && x.daysToEnd !== null && x.daysToEnd <= 60)
    : filter === "enden_90" ? v.filter((x) => active(x) && x.daysToEnd !== null && x.daysToEnd <= 90)
    : filter === "checkin_ueberfaellig" ? v.filter((x) => x.checkinOverdue)
    : filter === "betreuung" ? v.filter((x) => mine.has(x.id))
    : filter === "abgeschlossen" ? v.filter((x) => ["ABGESCHLOSSEN", "ABGEBROCHEN"].includes(x.status))
    : v;
  return { items, counts };
}

export async function getEngagementDetail(actor: Actor, id: string) {
  const a = await requireEngagement(actor, id);
  const [view] = await decorate(actor, [a.engagement]);
  const e = a.engagement;
  const [periods, cares, docsLinks, checkinsRows, renewals, users, persons, orders, accountDocs, position, candidacy] = await Promise.all([
    db.query.engagementPeriods.findMany({ where: eq(schema.engagementPeriods.engagementId, id), orderBy: [asc(schema.engagementPeriods.validFrom), asc(schema.engagementPeriods.createdAt)] }),
    db.query.careAssignments.findMany({ where: eq(schema.careAssignments.engagementId, id), orderBy: asc(schema.careAssignments.createdAt) }),
    db.query.engagementDocuments.findMany({ where: eq(schema.engagementDocuments.engagementId, id) }),
    db.query.checkins.findMany({ where: eq(schema.checkins.engagementId, id), orderBy: [desc(schema.checkins.dueDate)] }),
    db.query.renewalDecisions.findMany({ where: eq(schema.renewalDecisions.engagementId, id), orderBy: desc(schema.renewalDecisions.createdAt) }),
    db.query.users.findMany({ where: and(eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true, displayName: true } }),
    db.query.persons.findMany({ where: eq(schema.persons.accountId, e.accountId), columns: { id: true, displayName: true } }),
    db.query.orders.findMany({ where: eq(schema.orders.opportunityId, e.opportunityId), columns: { id: true, orderReference: true, status: true, plannedEnd: true } }),
    db.query.contractDocuments.findMany({ where: eq(schema.contractDocuments.accountId, e.accountId), orderBy: desc(schema.contractDocuments.createdAt) }),
    db.query.staffingPositions.findFirst({ where: eq(schema.staffingPositions.id, e.positionId), columns: { id: true, title: true, status: true } }),
    db.query.candidacies.findFirst({ where: eq(schema.candidacies.id, e.candidacyId), columns: { id: true, status: true } }),
  ]);
  const un = new Map(users.map((u) => [u.id, u.displayName]));
  const linked = new Set(docsLinks.map((l) => l.documentId));
  const history = await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectType, "ENGAGEMENT"), eq(schema.auditEvents.objectId, id)), orderBy: asc(schema.auditEvents.at) });
  const profile = await db.query.procurementProfiles.findFirst({ where: eq(schema.procurementProfiles.accountId, e.accountId) });
  const freelancer = e.freelancerId ? await db.query.freelancers.findFirst({ where: eq(schema.freelancers.id, e.freelancerId) }) : null;
  return {
    access: a,
    view: view!,
    freelancer,
    position,
    candidacy,
    periods: periods.map((p) => ({ ...p, confirmedName: p.confirmedBy ? un.get(p.confirmedBy) ?? "?" : null, current: !p.supersededById && (p.validTo ?? "9999") >= todayIso() })),
    cares: cares.map((c) => ({ ...c, name: un.get(c.userId) ?? "?", grantedName: un.get(c.grantedBy) ?? "?" })),
    documents: accountDocs.filter((d) => linked.has(d.id)),
    otherAccountDocuments: accountDocs.filter((d) => !linked.has(d.id)),
    checkins: checkinsRows.map((c) => ({ ...c, ownerName: un.get(c.ownerUserId) ?? "?" })),
    renewals: renewals.map((r) => ({ ...r, ownerName: r.commercialOwnerUserId ? un.get(r.commercialOwnerUserId) ?? "?" : null })),
    users: users.map((u) => ({ id: u.id, name: u.displayName })),
    persons,
    orders,
    profile,
    history: history.map((h) => ({ at: h.at, who: h.actorUserId ? un.get(h.actorUserId) ?? "?" : "System", action: h.action, changes: h.changes as Record<string, unknown> | null })),
  };
}



/**
 * e95e: Läuft ein Einsatz schon und wird der Start in den Stammdaten geändert, zieht der tatsächliche Start mit –
 * sonst bliebe z. B. das Importdatum stehen (Altbestand ohne Start in Moco) und die Laufzeit wäre falsch.
 */
function startFollows(e: { actualStart: string | null; plannedStart: string | null }, next: string | null): { actualStart?: string | null } {
  if (!e.actualStart || !next || next === e.plannedStart) return {};
  return { actualStart: next <= todayIso() ? next : null };
}

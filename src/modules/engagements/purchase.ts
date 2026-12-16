import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import { isBackoffice } from "@/modules/conversion/profile";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { RUNNING } from "@/modules/kennzahlen/regeln";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { requireManagedEngagement } from "./authz";
import { addPeriod, currentPeriod } from "./service";

/**
 * e182 Einkaufskonditionen der Freelancer an einer Stelle: je laufendem oder geplantem Freelancer-Einsatz der geltende
 * Einkaufssatz, ab wann er gilt, Umfang, dazu Zahlungsziel und Rechnungshinweis des Freelancers. Fehlendes steht oben.
 * Sehen: Geschäftsführung, Sales Operations, Backoffice (wie bisher beim Einkaufssatz). Pflegen: Geschäftsführung und
 * Sales Operations. Verkaufssatz und Marge kommen hier nicht vor – die Marge sieht nur die Geschäftsführung.
 * Der Einkaufssatz steht nie im Verlauf oder Protokoll, nur dass er geändert wurde.
 */

export async function canSeePurchase(actor: Actor): Promise<boolean> {
  return hasRole(actor, "CEO") || actor.roles.has("SALES_OPS") || (await isBackoffice(actor));
}
export function canEditPurchase(actor: Actor): boolean {
  return hasRole(actor, "CEO") || actor.roles.has("SALES_OPS");
}

type PeriodRow = typeof schema.engagementPeriods.$inferSelect;
/** Die Zeile, die heute gilt – sonst die jüngste, die schon begonnen hat, sonst die jüngste überhaupt (Einsatz startet erst). */
export function purchasePeriod(periods: PeriodRow[], today: string): PeriodRow | null {
  const live = periods.filter((p) => !p.supersededById);
  return currentPeriod(live.filter((p) => p.validFrom <= today && (!p.validTo || p.validTo >= today))) ?? currentPeriod(live.filter((p) => p.validFrom <= today)) ?? currentPeriod(live);
}

export type PurchaseRow = {
  engagementId: string; freelancerId: string; freelancer: string; accountName: string; title: string; status: string; start: string | null; end: string | null;
  ek: string | null; rateUnit: string; validFrom: string | null; scopeAmount: number | null; scopeUnit: string | null; hasPeriod: boolean;
  /** ein schon hinterlegter künftiger Satz, der vom heutigen abweicht */
  next: { validFrom: string; ek: string | null } | null;
  /** Satz aus dem Freelancer-Profil – als Anhalt, wenn am Einsatz noch nichts steht */
  profileEk: string | null; profileUnit: string; paymentTermDays: number | null; invoiceNote: string | null;
  missing: boolean;
};

export async function purchaseOverview(actor: Actor, today = todayIso()): Promise<{ rows: PurchaseRow[]; canEdit: boolean; missing: number; withoutTerm: number }> {
  if (!(await canSeePurchase(actor))) throw new ForbiddenError("Einkaufskonditionen sehen Geschäftsführung, Sales Operations und Backoffice.");
  const ws = actor.workspaceId;
  const engs = (await db.query.engagements.findMany({ where: eq(schema.engagements.workspaceId, ws) })).filter((e) => !!e.freelancerId && RUNNING.includes(e.status));
  const ids = engs.map((e) => e.id);
  const [periods, freelancers, accounts] = await Promise.all([
    ids.length ? db.query.engagementPeriods.findMany({ where: inArray(schema.engagementPeriods.engagementId, ids) }) : [],
    ids.length ? db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, [...new Set(engs.map((e) => e.freelancerId!))]), columns: { id: true, displayName: true, ekRate: true, ekUnit: true, paymentTermDays: true, invoiceNote: true } }) : [],
    ids.length ? db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(engs.map((e) => e.accountId))]), columns: { id: true, name: true } }) : [],
  ]);
  const fn = new Map(freelancers.map((f) => [f.id, f]));
  const an = new Map(accounts.map((a) => [a.id, a.name]));
  const rows: PurchaseRow[] = engs.map((e) => {
    const mine = periods.filter((x) => x.engagementId === e.id);
    const p = purchasePeriod(mine, today);
    const f = fn.get(e.freelancerId!);
    const later = mine.filter((x) => !x.supersededById && x.validFrom > today && x.id !== p?.id && Number(x.ek ?? NaN) !== Number(p?.ek ?? NaN)).sort((a, b) => a.validFrom.localeCompare(b.validFrom))[0];
    return {
      engagementId: e.id, freelancerId: e.freelancerId!, freelancer: f?.displayName ?? e.title, accountName: an.get(e.accountId) ?? "?", title: e.title, status: e.status, start: e.actualStart ?? e.plannedStart, end: e.actualEnd ?? e.plannedEnd,
      ek: p?.ek ?? null, rateUnit: p?.rateUnit ?? (f?.ekUnit === "STUNDE" ? "STUNDE" : "TAG"), validFrom: p?.validFrom ?? null, next: later ? { validFrom: later.validFrom, ek: later.ek } : null, scopeAmount: p?.scopeAmount ?? null, scopeUnit: p?.scopeUnit ?? null, hasPeriod: !!p,
      profileEk: f?.ekRate ?? null, profileUnit: f?.ekUnit ?? "STUNDE", paymentTermDays: f?.paymentTermDays ?? null, invoiceNote: f?.invoiceNote ?? null,
      missing: p?.ek == null,
    };
  }).sort((a, b) => Number(b.missing) - Number(a.missing) || a.freelancer.localeCompare(b.freelancer, "de") || a.accountName.localeCompare(b.accountName, "de"));
  // der Konditionen-Block ist geschützt: jeder Aufruf wird festgehalten (ohne Werte)
  await recordAudit(db, actor, "purchase.viewed", "WORKSPACE", ws, { einsaetze: rows.length });
  return { rows, canEdit: canEditPurchase(actor), missing: rows.filter((r) => r.missing).length, withoutTerm: new Set(rows.filter((r) => r.paymentTermDays == null).map((r) => r.freelancerId)).size };
}

const rate = z.string().trim().regex(/^\d{1,5}([.,]\d{1,2})?$/, "Einkaufssatz als Betrag mit höchstens zwei Nachkommastellen").transform((v) => v.replace(",", "."));
const realDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
export const purchaseRateInput = z.object({
  engagementId: z.string().min(1),
  ek: rate,
  validFrom: z.string().refine((v) => v === "" || realDate(v), "„gilt ab“ ist kein gültiges Datum").optional(),
  /** der Satz, den die Seite beim Laden zeigte ("" = keiner) – schützt vor dem Überschreiben einer fremden Änderung */
  expected: z.string().optional(),
});
export type PurchaseRateInput = z.input<typeof purchaseRateInput>;
const sameRate = (a: string | null | undefined, b: string | null | undefined) => (a == null || a === "" ? b == null || b === "" : b != null && b !== "" && Number(a) === Number(b));

/**
 * Einkaufssätze speichern – mehrere Einsätze in einem Arbeitsgang.
 *  - Ohne „gilt ab“ wird der heute geltende Satz richtiggestellt (Korrektur: kein Geschäftsvorfall). Er gilt damit für die
 *    ganze Zeit dieser Konditionszeile – auch rückwirkend.
 *  - Mit „gilt ab“ gilt der neue Satz ab dem Datum: Verkaufssatz und Umfang bleiben, wie sie an dem Tag gelten; die Zeit
 *    davor behält den bisherigen Satz, schon hinterlegte spätere Zeilen bekommen den neuen. Abgelöst wird nichts.
 * Je Einsatz für sich: Scheitert einer, bleiben die anderen gespeichert, und die Rückgabe nennt ihn beim Namen.
 */
export async function savePurchaseRates(actor: Actor, items: PurchaseRateInput[], today = todayIso()): Promise<{ saved: number; failed: { engagementId: string; label: string; error: string }[] }> {
  if (!canEditPurchase(actor)) throw new ForbiddenError("Einkaufssätze pflegen Geschäftsführung und Sales Operations.");
  if (new Set(items.map((i) => i.engagementId)).size !== items.length) throw new ValidationError("Ein Einsatz kommt in der Eingabe doppelt vor.");
  let saved = 0;
  const failed: { engagementId: string; label: string; error: string }[] = [];
  for (const raw of items) {
    let label = "unbekannter Einsatz";
    try {
      const a = await requireManagedEngagement(actor, raw.engagementId);
      const e = a.engagement;
      label = e.title;
      const p = purchaseRateInput.safeParse(raw);
      if (!p.success) throw new ValidationError(p.error.issues.map((i) => i.message).join("; "));
      const i = p.data;
      if (!(Number(i.ek) > 0)) throw new ValidationError("Der Einkaufssatz muss größer als 0 sein.");
      if (!e.freelancerId) throw new ValidationError("Einen Einkaufssatz gibt es nur bei Freelancer-Einsätzen.");
      const periods = await db.query.engagementPeriods.findMany({ where: eq(schema.engagementPeriods.engagementId, i.engagementId) });
      const live = periods.filter((x) => !x.supersededById);
      const cur = purchasePeriod(periods, today);
      if (i.expected !== undefined && !sameRate(i.expected, cur?.ek)) throw new ConflictError("Der Satz wurde inzwischen von jemand anderem geändert – bitte die Seite neu laden.");
      if (!i.validFrom) {
        if (!cur) throw new ValidationError("Am Einsatz stehen noch keine Konditionen – bitte „gilt ab“ angeben.");
        if (sameRate(cur.ek, i.ek)) continue;
        await db.transaction(async (tx) => {
          await tx.update(schema.engagementPeriods).set({ ek: i.ek }).where(and(eq(schema.engagementPeriods.id, cur.id), eq(schema.engagementPeriods.workspaceId, actor.workspaceId)));
          // der Satz selbst steht nicht im Protokoll – nur, dass er geändert wurde
          await recordAudit(tx, actor, "engagement.corrected", "ENGAGEMENT", i.engagementId, { ek: "geändert", weg: "Einkaufskonditionen" });
        });
        saved++;
        continue;
      }
      const from = i.validFrom;
      const first = live.map((x) => x.validFrom).sort()[0];
      if (first && from < first) throw new ValidationError(`„Gilt ab“ liegt vor dem Beginn der Konditionen (${first.split("-").reverse().join(".")}). Für die ganze Laufzeit bitte ohne Datum speichern.`);
      if (from > plusDaysIso(today, 730)) throw new ValidationError("„Gilt ab“ liegt mehr als zwei Jahre in der Zukunft – bitte das Datum prüfen.");
      // die Zeile, die am Tag „gilt ab“ gilt: von ihr kommen Verkaufssatz, Einheit und Umfang
      const base = currentPeriod(live.filter((x) => x.validFrom <= from && (!x.validTo || x.validTo >= from))) ?? currentPeriod(live.filter((x) => x.validFrom <= from));
      const later = live.filter((x) => x.validFrom > from);
      const startsThere = base?.validFrom === from ? base : null;
      const laterToChange = later.filter((x) => !sameRate(x.ek, i.ek));
      if (base && sameRate(base.ek, i.ek) && !laterToChange.length) continue;
      const nextStart = later.map((x) => x.validFrom).sort()[0];
      const unit = base?.rateUnit ?? cur?.rateUnit ?? ((await db.query.freelancers.findFirst({ where: eq(schema.freelancers.id, e.freelancerId), columns: { ekUnit: true } }))?.ekUnit === "STUNDE" ? "STUNDE" : "TAG");
      await db.transaction(async (tx) => {
        if (startsThere) {
          await tx.update(schema.engagementPeriods).set({ ek: i.ek }).where(eq(schema.engagementPeriods.id, startsThere.id));
        } else if (!base || !sameRate(base.ek, i.ek)) {
          // endet vor der nächsten schon hinterlegten Zeile, damit deren Verkaufssatz und Umfang nicht überdeckt werden
          const until = nextStart ? plusDaysIso(nextStart, -1) : base?.validTo ?? (e.plannedEnd && e.plannedEnd >= from ? e.plannedEnd : "");
          await addPeriod(actor, i.engagementId, { kind: "BESTAETIGT", validFrom: from, validTo: until ?? "", ek: i.ek, vk: base?.vk ?? "", rateUnit: unit, scopeAmount: base?.scopeAmount ?? "", scopeUnit: base?.scopeUnit ?? "", source: "Einkaufskonditionen", note: "", supersedesId: "", correction: "true" }, tx);
        }
        for (const x of laterToChange) await tx.update(schema.engagementPeriods).set({ ek: i.ek }).where(eq(schema.engagementPeriods.id, x.id));
        await recordAudit(tx, actor, "engagement.corrected", "ENGAGEMENT", i.engagementId, { ek: "geändert", ab: from, weg: "Einkaufskonditionen" });
      });
      saved++;
      // e183: Ein neuer Satz ab einem Stichtag ist eine Vertragsänderung – das Backoffice bekommt die Übergabe.
      // Der Satz selbst steht nicht im Text. Die Übergabe fängt eigene Fehler ab – der gespeicherte Satz bleibt.
      const { handoverForChange } = await import("@/modules/conversion/handover");
      await handoverForChange(actor, i.engagementId, "KONDITIONEN", `Einkaufssatz ab ${from.split("-").reverse().join(".")} geändert – Nachtrag mit dem Freelancer prüfen.`, { backofficeTitle: "Einkaufskonditionen geändert: Nachtrag mit dem Freelancer prüfen" });
    } catch (e) {
      // nur fachliche Meldungen gehen an die Oberfläche; alles andere wird protokolliert
      const known = e instanceof ValidationError || e instanceof ConflictError || e instanceof ForbiddenError || e instanceof NotFoundError;
      if (!known) console.error("Einkaufssatz speichern", e);
      failed.push({ engagementId: raw.engagementId, label, error: known ? (e as Error).message : "konnte nicht gespeichert werden" });
    }
  }
  return { saved, failed };
}

export const freelancerTermsInput = z.object({ freelancerId: z.string().min(1), paymentTermDays: z.union([z.number().int().min(0).max(365), z.null()]) });

/** Zahlungsziel eines Freelancers (Tage) setzen oder leeren. */
export async function saveFreelancerTerms(actor: Actor, raw: z.input<typeof freelancerTermsInput>): Promise<void> {
  if (!canEditPurchase(actor)) throw new ForbiddenError("Das Zahlungsziel pflegen Geschäftsführung und Sales Operations.");
  const p = freelancerTermsInput.safeParse(raw);
  if (!p.success) throw new ValidationError("Zahlungsziel in Tagen (0 bis 365).");
  const f = await db.query.freelancers.findFirst({ where: and(eq(schema.freelancers.id, p.data.freelancerId), eq(schema.freelancers.workspaceId, actor.workspaceId)), columns: { id: true, paymentTermDays: true } });
  if (!f) throw new ValidationError("Freelancer nicht gefunden.");
  if (f.paymentTermDays === p.data.paymentTermDays) return;
  await db.update(schema.freelancers).set({ paymentTermDays: p.data.paymentTermDays, updatedAt: new Date() }).where(eq(schema.freelancers.id, f.id));
  await recordAudit(db, actor, "freelancer.terms_saved", "FREELANCER", f.id, { zahlungsziel: "geändert" });
}

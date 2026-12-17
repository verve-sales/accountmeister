/**
 * e189: Stand der Abrechnung eines Timesheets – eine Regel für Monatsübersicht und Kennzahl. (Einsatzakte und die Seite
 * der Berater bleiben bewusst grob bei „abgerechnet“: Versand- und Zahlungsstand sind Sache des Backoffice.)
 *
 * Zwei Wege je Einsatz:
 *  - RECHNUNG: die Rechnung entsteht in Moco. Der Stand folgt dem Rechnungsstatus dort (erstellt → versendet → bezahlt)
 *    und wird täglich nachgezogen. Ohne verknüpfte Rechnung (Haken von Hand, „Stunden in Moco abgerechnet“) bleibt es
 *    bei „abgerechnet“.
 *  - GUTSCHRIFT: der Kunde rechnet über sein Portal per Gutschrift ab. Das Backoffice setzt „Gutschrift ausgelöst“
 *    (Timesheet im Portal eingereicht) und „abgerechnet“ (Gutschrift erhalten) von Hand; eine Rechnung in Moco ist hier
 *    nur der Buchungsbeleg und liefert allein den Zahlungseingang.
 */
export type BillingRoute = "RECHNUNG" | "GUTSCHRIFT";
export const routeLabel: Record<BillingRoute, string> = { RECHNUNG: "Rechnung aus Moco", GUTSCHRIFT: "Gutschriftverfahren (Kundenportal)" };
export const routeShort: Record<BillingRoute, string> = { RECHNUNG: "Rechnung", GUTSCHRIFT: "Gutschrift" };
/** Früher hieß der Weg „HAYS“ – gespeicherte Einstellungen werden beim Lesen übersetzt. */
export const normRoute = (r: unknown): BillingRoute | null => (r === "GUTSCHRIFT" || r === "HAYS" ? "GUTSCHRIFT" : r === "RECHNUNG" ? "RECHNUNG" : null);

export type BillingStage = "OFFEN" | "AUSGELOEST" | "ERSTELLT" | "VERSENDET" | "ABGERECHNET" | "BEZAHLT";
export type BillingFacts = { billedAt: Date | null; billedRef?: string | null; billedInvoiceStatus?: string | null; billedSentAt?: Date | null; billedPaidAt?: Date | null; creditRequestedAt?: Date | null };
export type BillingState = { stage: BillingStage; label: string; tone: "ok" | "warn" | undefined; hint: string | null };

/** Rechnungsstatus in Moco, die „beim Kunden“ bedeuten. */
const SENT = new Set(["sent", "overdue", "partially_paid"]);
const day = (d: Date | null | undefined) => (d ? d.toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" }) : null);

export function billingState(ts: BillingFacts | null, route: BillingRoute): BillingState {
  const st = (ts?.billedInvoiceStatus ?? "").toLowerCase();
  if (!ts) return { stage: "OFFEN", label: "offen", tone: undefined, hint: null };
  if (ts.billedAt && st === "paid") return { stage: "BEZAHLT", label: "bezahlt", tone: "ok", hint: ts.billedPaidAt ? `in Moco bezahlt, Stand ${day(ts.billedPaidAt)}` : "in Moco als bezahlt geführt" };
  if (route === "GUTSCHRIFT") {
    // Haken aus der Zeit vor den zwei Stufen (damals „im Portal hochgeladen“) haben kein „ausgelöst“ – neutral beschriften
    if (ts.billedAt) return { stage: "ABGERECHNET", label: "abgerechnet", tone: "ok", hint: ts.creditRequestedAt ? `Gutschrift erhalten am ${day(ts.billedAt)}` : `abgehakt am ${day(ts.billedAt)}` };
    if (ts.creditRequestedAt) return { stage: "AUSGELOEST", label: "Gutschrift ausgelöst", tone: "warn", hint: `im Kundenportal eingereicht am ${day(ts.creditRequestedAt)} – die Gutschrift steht noch aus` };
    return { stage: "OFFEN", label: "offen", tone: undefined, hint: null };
  }
  if (!ts.billedAt) return { stage: "OFFEN", label: "offen", tone: undefined, hint: null };
  if (SENT.has(st)) {
    const seen = ts.billedSentAt ? ` (in Moco als versendet gesehen am ${day(ts.billedSentAt)})` : "";
    return st === "overdue" ? { stage: "VERSENDET", label: "versendet · überfällig", tone: "warn", hint: `Die Rechnung ist in Moco überfällig${seen}` }
      : st === "partially_paid" ? { stage: "VERSENDET", label: "teilweise bezahlt", tone: "ok", hint: `Die Rechnung ist in Moco teilweise bezahlt${seen}` }
      : { stage: "VERSENDET", label: "Rechnung versendet", tone: "ok", hint: `Die Rechnung steht in Moco auf „Versendet“${seen}` };
  }
  if (st === "created") return { stage: "ERSTELLT", label: "Rechnung erstellt", tone: "warn", hint: "Die Rechnung ist in Moco erstellt, aber noch nicht als versendet geführt." };
  return { stage: "ABGERECHNET", label: "abgerechnet", tone: "ok", hint: null };
}

/** Der Nachweis steht noch aus: Rechnung erstellt, aber nicht versendet – oder Gutschrift ausgelöst, aber nicht erhalten. */
export const proofOpen = (s: BillingState) => s.stage === "ERSTELLT" || s.stage === "AUSGELOEST";

/**
 * Zeitpunkt für die Kennzahl „Abrechnung in 3 Arbeitstagen“: das, was das Backoffice in der Hand hat – bei der Rechnung
 * das Rechnungsdatum, im Gutschriftverfahren das Einreichen im Portal (sonst, wenn nur „abgerechnet“ gesetzt ist, dieser Tag).
 */
export const billingDoneAt = (ts: { billedAt: Date | null; creditRequestedAt?: Date | null }): Date | null => ts.creditRequestedAt && (!ts.billedAt || ts.creditRequestedAt < ts.billedAt) ? ts.creditRequestedAt : ts.billedAt;

/** Schon beim Kunden: abgerechnet oder (Gutschriftverfahren) im Portal eingereicht – umhängen und zurückziehen sind dann gesperrt. */
export const settled = (ts: { billedAt: Date | null; creditRequestedAt?: Date | null }) => !!(ts.billedAt || ts.creditRequestedAt);

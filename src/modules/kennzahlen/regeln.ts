import { EXPIRY_WINDOW_DAYS } from "@/lib/window";

/**
 * e153 EINE QUELLE je Kennzahl. Hier – und nur hier – steht, was eine Einsatz-Kennzahl bedeutet. Jede Seite, die eine
 * dieser Größen zählt oder filtert (Start, Einsatzliste, Zeitleiste, Verlängerungen, Freelancer, Geschäftsführung),
 * benutzt diese Regeln bzw. `einsatzKennzahlen` und rechnet nichts selbst. Wer eine neue Zählung braucht, ergänzt sie
 * hier; `tests/kennzahlen.test.ts` vergleicht die Seiten miteinander und schlägt an, wenn eine wieder selbst rechnet.
 * Die Bezeichnungen in `KENNZAHL_LABEL` sind die einzigen, unter denen die Zahl in der Oberfläche erscheint.
 */

/** Was die Regeln von einem Einsatz brauchen (EngagementView erfüllt das). */
export type Regelbasis = {
  id: string; status: string; overdue: boolean; daysToEnd: number | null; renewalStatus: string | null;
  contacts: { renewal: unknown | null }; procurement: { complete: boolean | null }; procurementException: string | null;
  orderReference: string | null; freelancerId: string | null;
};

/**
 * e158: Welche Einsätze „zählen“ – jede Auswahl nach Status steht hier, mit Namen und Zweck. Kein Modul schreibt eine
 * eigene Statusliste; `tests/kennzahlen.test.ts` (K06) schlägt an, wenn doch.
 */
/** laufend und geplant – noch nicht abgeschlossen (einschließlich Einsätzen in Vorbereitung) */
export const RUNNING: readonly string[] = ["VORBEREITUNG", "GEPLANT", "AKTIV", "PAUSIERT", "ENDET"];
/** beauftragt: geplant bis auslaufend, ohne Einsätze in Vorbereitung */
export const BEAUFTRAGT: readonly string[] = ["GEPLANT", "AKTIV", "PAUSIERT", "ENDET"];
/** noch nicht im Auslauf: Vorbereitung bis pausiert, ohne „endet“ */
export const VOR_AUSLAUF: readonly string[] = ["VORBEREITUNG", "GEPLANT", "AKTIV", "PAUSIERT"];
/** braucht ein Moco-Projekt: geplant, aktiv oder pausiert */
export const MOCO_PFLICHTIG: readonly string[] = ["GEPLANT", "AKTIV", "PAUSIERT"];
/** für Timesheets und Abrechnung: beauftragt oder bereits abgeschlossen (der letzte Monat wird noch abgerechnet) */
export const ABRECHENBAR: readonly string[] = ["GEPLANT", "AKTIV", "PAUSIERT", "ENDET", "ABGESCHLOSSEN"];
/** im Einsatz: aktiv oder pausiert */
export const IM_EINSATZ: readonly string[] = ["AKTIV", "PAUSIERT"];
/** hat Leistung erbracht: gestartet oder bereits abgeschlossen */
export const GELEISTET: readonly string[] = ["AKTIV", "PAUSIERT", "ENDET", "ABGESCHLOSSEN"];
/** Folgetermin für Check-ins wird angelegt: geplant, aktiv oder auslaufend – bei „pausiert“ bisher nicht */
export const CHECKIN_FOLGETERMIN: readonly string[] = ["AKTIV", "GEPLANT", "ENDET"];
/** gestartet (für Umsatz „laufend“) */
export const STARTED: readonly string[] = ["AKTIV", "PAUSIERT", "ENDET"];
/** Verlängerung entschieden: bestätigt, abgelehnt oder umgesetzt */
export const RENEWAL_DECIDED = ["BESTAETIGT", "ABGELEHNT", "ERLEDIGT"] as const;

const has = (list: readonly string[], v: string | null | undefined) => !!v && list.includes(v);

export const regel = {
  laufendUndGeplant: (e: Regelbasis) => has(RUNNING, e.status) && !e.overdue,
  gestartet: (e: Regelbasis) => has(STARTED, e.status) && !e.overdue,
  endeUeberschritten: (e: Regelbasis) => e.overdue,
  endetImFenster: (e: Regelbasis, days = EXPIRY_WINDOW_DAYS) => regel.laufendUndGeplant(e) && e.daysToEnd !== null && e.daysToEnd <= days,
  verlaengerungEntschieden: (e: Regelbasis) => has(RENEWAL_DECIDED, e.renewalStatus),
  endetOhneEntscheidung: (e: Regelbasis, days = EXPIRY_WINDOW_DAYS) => regel.endetImFenster(e, days) && !regel.verlaengerungEntschieden(e),
  ohneVerlaengerungsAnsprechpartner: (e: Regelbasis) => regel.laufendUndGeplant(e) && !e.contacts.renewal,
  unterlagenOffen: (e: Regelbasis) => regel.laufendUndGeplant(e) && e.procurement.complete !== true && !e.procurementException,
  bestellnummerFehlt: (e: Regelbasis) => regel.laufendUndGeplant(e) && !e.orderReference,
  /** `contract` = bester Stand des Freelancer-Vertrags am Einsatz */
  freelancerVertragOffen: (e: Regelbasis, contract: string | null | undefined) => regel.laufendUndGeplant(e) && !!e.freelancerId && contract !== "UNTERSCHRIEBEN",
} as const;

export const KENNZAHL_KEYS = ["laufendUndGeplant", "gestartet", "endeUeberschritten", "endetImFenster", "endetOhneEntscheidung", "verlaengerungAnzustossen", "verlaengerungZuEntscheiden", "verlaengerungOffen", "ohneVerlaengerungsAnsprechpartner", "unterlagenOffen", "bestellnummerFehlt", "freelancerVertragOffen"] as const;
export type KennzahlKey = (typeof KENNZAHL_KEYS)[number];

/** Die eine Bezeichnung je Kennzahl. */
export const KENNZAHL_LABEL: Record<KennzahlKey, string> = {
  laufendUndGeplant: "Einsätze, laufend und geplant",
  gestartet: "Einsätze, gestartet",
  endeUeberschritten: "Ende überschritten",
  endetImFenster: "enden in 8 Wochen",
  endetOhneEntscheidung: "enden in 8 Wochen ohne Entscheidung",
  verlaengerungAnzustossen: "Verlängerung anzustoßen",
  verlaengerungZuEntscheiden: "Verlängerung zu entscheiden",
  verlaengerungOffen: "Verlängerungen offen",
  ohneVerlaengerungsAnsprechpartner: "Einsätze ohne Verlängerungs-Ansprechpartner",
  unterlagenOffen: "Einsätze mit offenen Unterlagen",
  bestellnummerFehlt: "Einsätze ohne Bestellnummer",
  freelancerVertragOffen: "Einsätze ohne unterschriebenen Freelancer-Vertrag",
};

/**
 * e180: Plantage je Person und Monat für jeden Monatswert in Euro (Planumsatz der Einsätze, Monatswert der Pipeline).
 * Entscheidung der Geschäftsführung, Dezember 2026: 18 statt 20. Die Regeln dazu stehen in kennzahlen/planumsatz.
 */
export const PLAN_TAGE_JE_MONAT = 18;

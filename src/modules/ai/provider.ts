import type { PromptFocus } from "@/modules/focus/service";
import type { PlaybookStepInput } from "@/modules/playbooks/drafts";
import type { IntakeProposal, StructureNoteOutput } from "./schemas";

export const STRUCTURE_NOTE_PROMPT_VERSION = "structure-note.v2";
export const ANALYZE_DOCUMENT_PROMPT_VERSION = "analyze-document.v2";
export const INTERVIEW_NEXT_PROMPT_VERSION = "interview-next.v1";
export const ASSISTANT_PROMPT_VERSION = "assistant.v13";

/** Berechtigter Kontext, den der Anbieter erhalten darf – keine Rohquellen außer dem zu strukturierenden Text. */
export type StructureNoteInput = {
  noteText: string;
  setupName: string;
  /** Anzeigenamen der beteiligten Verve-Personen (für Zuordnung von Aktionen) */
  participantNames: string[];
  /** Anzeigenamen bekannter Kundenpersonen (für PERSON-Erkennung) */
  knownPersonNames: string[];
  /** Bereits dokumentierte bestätigte Aussagen (für KONFLIKT-Erkennung), nur Text */
  confirmedAssertions: string[];
  /** Laufende Einsätze des Kunden (für VERLAENGERUNG-Erkennung): Kurzzeichen, Person, Rolle, Ende, Stand der Verlängerung */
  engagements?: { ref: string; person: string; title: string; plannedEnd: string | null; renewal: string | null }[];
  /** Bekannte Kundenpersonen mit Funktion (Ergänzung zu knownPersonNames) */
  knownPersons?: { name: string; functionTitle: string | null }[];
};

/** Kontext für „Dokument analysieren“ (Kundenanlage): nur der Dokumenttext und Namen bereits bekannter Kunden. */
export const INTAKE_PROMPT_VERSION = "intake.v6";

/** Eingangs-Auswertung (Etappe 36): Text + Lagebild (mit Kürzeln) + Lernhinweise. */
export type IntakeInput = {
  text: string;
  /** z. B. „E-Mail vom 20.10.2026 von Sabine Saß“ */
  sourceLabel: string;
  today: string;
  /** Lagebild als Text: Kunde, Projekte, Chancen (C1…), Einsätze (E1…), offene Aktionen (A1…), offene Fragen (Q1…), Personen (P1…), Verve-Personen, bekannte Kunden */
  contextText: string;
  /** Zuletzt abgelehnte Vorschläge mit Grund – ähnliche nicht erneut vorschlagen */
  lessons: string[];
};

export type AnalyzeDocumentInput = {
  documentText: string;
  fileName: string;
  knownAccountNames: string[];
};

/** Kontext für die nächste Interviewfrage: bekannter Stand als Text, bisheriger Verlauf, Grenzen. */
export type InterviewNextInput = {
  kind: "KUNDE_NEU" | "SETUP_ERGAENZUNG";
  /** Kurzer, berechtigter Kontext (Namen, Projekt, bekannte Personen, offene Bedarfe) als Text */
  knownContext: string;
  transcript: { role: "KI" | "NUTZER"; text: string }[];
  questionCount: number;
  maxQuestions: number;
};

/** Kontext für den Assistenten: berechtigter Kontext als Text, Verlauf, Modus. */
export type AssistantInput = {
  contextText: string;
  history: { role: "NUTZER" | "ASSISTENT"; text: string }[];
  interviewMode: boolean;
  /** Vom System ermittelte offene Punkte und fehlende Informationen (Text) */
  openPoints: string;
  /** Hilfe zum Tool (Etappe 25): Inhaltsverzeichnis, passende Handbuch-Abschnitte, eigene Rollen/Einstellungen */
  helpText?: string;
};

/** Strategiefaden (Etappe 9): Lageanalyse (regelbasiert) + Kontext als Text, letzte Fassung des Fadens. */
export type StrategyInput = {
  analysisText: string;
  contextText: string;
  previous: { summary: string; nextStep: string; createdAt: string } | null;
};

/**
 * Chancen-Berater (Etappe 15): identische Form wie der Strategiefaden, aber je Bedarf statt je Projekt – die
 * Lageanalyse bezieht sich auf genau eine Chance (Status, Buying Center, Angebot/Auftrag), nicht auf das ganze Projekt.
 */
export type OpportunityAdviceInput = StrategyInput;

/**
 * Kundenentwicklung (e89): Lagebild eines Kunden oder aller Kunden eines BD als nummerierte Zeilen ([K1|KATEGORIE] …),
 * dazu die Erfahrung aus früheren Vorschlägen (was zugewiesen, verworfen, erledigt wurde). Antwort: priorisierte Züge,
 * jeder mit Verweis auf die Zeilen, auf die er sich stützt.
 */
export type DevelopmentInput = { scope: "KUNDE" | "BD"; subject: string; situationText: string; /** Kundenbild je Kunde mit Quelle und Alter (e91) */ pictureText?: string; /** Auskünfte der Beteiligten aus den Wochenfragen (e90) */ knowledgeText?: string; experienceText: string; maxMoves: number };

/**
 * Buying-Center-Berater (Etappe 17): identische Form wie der Chancen-Berater, aber ohne nextStep – hier geht es
 * um die sechs Entscheidungsrollen dieser einen Chance, nicht um den nächsten großen Schritt zur Konvertierung.
 */
export type BuyingCenterAdviceInput = {
  analysisText: string;
  contextText: string;
  previous: { summary: string; createdAt: string } | null;
};

/** Formularvorschlag (Etappe 9): welches Formular, welche Felder mit Bedeutung, bekannter Kontext. */
export type FormSuggestInput = {
  kind: "VORHABEN" | "SETUP" | "CHANCE" | "MEDDPICC";
  fields: { name: string; label: string; options?: string[] }[];
  contextText: string;
  analysisText: string;
};

/** Schritt-Assistent (Etappe 20b): Entwürfe für den aktuellen Schritt eines Vorgehensmusters. */
export type PlaybookStepDraftInput = { stepText: string; contextText: string; structured: PlaybookStepInput };

/** Ausschreibungsentwurf (Etappe 28): nur freigegebene Bedarfsfelder – keine EK, keine internen Notizen, kein Kundenname ohne Freigabe. */
export type StaffingAdInput = {
  title: string;
  tasks: string;
  mustHave: string;
  niceToHave: string;
  location: string;
  language: string;
  desiredStart: string;
  plannedEnd: string;
  scope: string;
  channel: "FREELANCER_PLATTFORM" | "NETZWERK" | "INTERN";
  tone: "SACHLICH" | "ANSPRECHEND";
  /** ausdrücklich zur Veröffentlichung freigegebene Zusatzinformationen (z. B. Branche, Kundenname) */
  releasedInfo: string;
};

/** Texteingang Besetzung (Etappe 28): E-Mail/Notiz → Positionsvorschläge mit Belegstellen. */
export type StaffingTextInput = { text: string; opportunityTitle: string; accountName: string };
/** e68: Angebot, Bestellung oder Projekteinzelvertrag vorlesen (Auftragseingang) */
export type TimesheetReadInput = { text: string; fileName: string };
/** e174: CV-Datei lesen und Skills ableiten – text ist die Datei ohne Kontaktdaten, catalog der Katalog (Nummer, Bereich, Name, Beschreibung) */
export type CvReadInput = { text: string; fileName: string; catalog: string; /** e175: Die Datei hat eine bekannte Form – die Regel hat schon gelesen. Dann sind nur diese Begriffe noch ohne Katalogeintrag (Teil C), und Teil A braucht nur Name und Projektzeiträume. */ open?: string[] };
export const CV_READ_PROMPT_VERSION = "cv-read.v3";
export type OrderDocumentInput = { text: string; fileName: string; ownCompany: string[]; knownAccounts: string[]; knownPersons: string[] };

/** Aufgabenbezogene Modellwahl (Verwaltung → KI). Anbieter ohne Modellwahl ignorieren sie. */
export type TaskOptions = {
  model?: string;
  temperature?: number;
  maxOutputTokens?: number;
  /** Strategischer Fokus des Arbeitsraums (Etappe 21) – als zusätzlicher Systemhinweis, lockert keine Regeln */
  focus?: PromptFocus | null;
};

export type Usage = { tokensIn: number | null; tokensOut: number | null; model: string };

export type ProviderId = "disabled" | "test" | "langdock" | "production";
export type ProviderInfo = { id: ProviderId; model: string; enabled: boolean; description: string };

export type ModelInfo = { id: string; ownedBy?: string };

/**
 * Anbietervertrag (Briefing 2.3 / 14.4): Der Anbieter liefert ausschließlich Vorschlagsdaten; er hat keinen
 * Zugriff auf Datenbank oder Tools und kann keine externen Aktionen auslösen. Rückgaben sind roh und werden
 * vom Aufrufer gegen das jeweilige Schema geprüft.
 */
export interface AIProvider {
  info(): ProviderInfo;
  structureNote(input: StructureNoteInput, opts?: TaskOptions): Promise<unknown>;
  /** Eingangs-Auswertung mit Karten (Etappe 36) – optional; ohne sie fällt die Auswertung auf structureNote zurück. */
  intake?(input: IntakeInput, opts?: TaskOptions): Promise<unknown>;
  /** Kundenanlage aus Dokument – optional; Anbieter ohne diese Fähigkeit werfen oder lassen es weg. */
  analyzeDocument?(input: AnalyzeDocumentInput, opts?: TaskOptions): Promise<unknown>;
  /** Nächste Interviewfrage (Etappe 7A) – optional. */
  interviewNext?(input: InterviewNextInput, opts?: TaskOptions): Promise<unknown>;
  /**
   * Assistent (Etappe 8): Antwort als Text (Prosa, dann ===KARTEN=== und JSON). onDelta liefert Textstücke zum
   * Streamen; die Rückgabe ist der vollständige Text.
   */
  assistantReply?(input: AssistantInput, opts?: TaskOptions, onDelta?: (chunk: string) => void): Promise<string>;
  /** Karten nachziehen (JSON-Modus), wenn die Assistenten-Antwort keine auswertbaren Karten enthielt – optional. */
  assistantCards?(input: AssistantInput & { prose: string }, opts?: TaskOptions): Promise<unknown>;
  /** Strategiefaden-Vorschlag (Etappe 9) – optional. */
  strategize?(input: StrategyInput, opts?: TaskOptions): Promise<unknown>;
  /** Chancen-Berater-Vorschlag (Etappe 15): nächste Schritte zur Konvertierung genau einer Chance – optional. */
  adviseOpportunity?(input: OpportunityAdviceInput, opts?: TaskOptions): Promise<unknown>;
  /** Kundenentwicklung (e89): Züge für einen Kunden oder einen BD aus Lagebild und Erfahrung – optional. */
  planDevelopment?(input: DevelopmentInput, opts?: TaskOptions): Promise<unknown>;
  /** Buying-Center-Berater (Etappe 17): geht die sechs Entscheidungsrollen einer Chance durch – optional. */
  adviseBuyingCenter?(input: BuyingCenterAdviceInput, opts?: TaskOptions): Promise<unknown>;
  /** Schritt-Assistent (Etappe 20b): Mail, Leitfaden, Metriken, Fragen … für einen Vorgehensschritt – optional. */
  draftPlaybookStep?(input: PlaybookStepDraftInput, opts?: TaskOptions): Promise<unknown>;
  /** Formularfelder vorbelegen (Etappe 9) – optional. */
  suggestForm?(input: FormSuggestInput, opts?: TaskOptions): Promise<unknown>;
  /** Ausschreibungsentwurf aus freigegebenen Bedarfsfeldern (Etappe 28) – optional. */
  draftStaffingAd?(input: StaffingAdInput, opts?: TaskOptions): Promise<unknown>;
  /** Positionsvorschläge aus eingefügtem Text (Etappe 28) – optional. */
  structureStaffingText?(input: StaffingTextInput, opts?: TaskOptions): Promise<unknown>;
  /** Auftragseingang (e68): Felder eines Angebots bzw. einer Bestellung mit wörtlicher Textstelle – optional. */
  readOrderDocument?(input: OrderDocumentInput, opts?: TaskOptions): Promise<unknown>;
  /** Timesheet lesen (e92), nur wenn die Regeln nichts finden: Tageswerte mit wörtlicher Belegstelle – optional. */
  readTimesheet?(input: TimesheetReadInput, opts?: TaskOptions): Promise<unknown>;
  /** CV-Datei lesen (e174): Begriffe, die wörtlich in der Datei stehen, und aus der Erfahrung abgeleitete Katalogeinträge mit wörtlichem Beleg (höchstens Stufe 2). Optional. */
  readCv?(input: CvReadInput, opts?: TaskOptions): Promise<unknown>;
  /** Verbrauch des letzten Aufrufs (Kostenspur), falls der Anbieter ihn liefert. */
  lastUsage?(): Usage | null;
  /** Verfügbare Modelle im Arbeitsraum des Anbieters (für die Konfigurationsseite). */
  listModels?(): Promise<ModelInfo[]>;
  /** Minimale Testanfrage ohne Inhalte (Verbindungsprüfung, wenn die Modellliste nicht erlaubt ist). */
  ping?(opts?: TaskOptions): Promise<void>;
}

export type { StructureNoteOutput, IntakeProposal };

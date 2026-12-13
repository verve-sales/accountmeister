import { z } from "zod";

/**
 * Ausgabeschema der KI-Strukturierung (Briefing 14.1 „Strukturierung“, 14.2 Standardstruktur).
 * Alles, was das Modell liefert, wird hiergegen validiert; ungültige Referenzen werden zurückgewiesen.
 * Version des Schemas = Version des Prompts (STRUCTURE_NOTE_PROMPT_VERSION).
 */

export const suggestionTypeValues = ["BEOBACHTUNG", "AKTION", "ENTSCHEIDUNG", "OFFENE_FRAGE", "PERSON", "KONFLIKT", "KONTAKTAUFNAHME", "VERLAENGERUNG"] as const;
export type SuggestionType = (typeof suggestionTypeValues)[number];

export const structuredItemSchema = z.object({
  type: z.enum(suggestionTypeValues),
  title: z.string().min(3).max(200),
  /** Wörtlich oder sinngemäß aus der Quelle – der Sachverhalt */
  observation: z.string().min(3).max(2000),
  /** Getrennt gekennzeichnete Idee/Vermutung des Modells (darf leer sein) */
  hypothesis: z.string().max(2000).optional().default(""),
  /** Textstelle in der Quelle, auf die sich der Vorschlag stützt – muss in der Quelle vorkommen */
  evidenceQuote: z.string().min(3).max(500),
  /** Erklärte Unsicherheit oder Voraussetzung */
  uncertainty: z.string().max(500).optional().default(""),
  whyNow: z.string().max(500).optional().default(""),
  nextStep: z.string().max(500).optional().default(""),
  proposedQuestion: z.string().max(500).optional().default(""),
  expectedResult: z.string().max(500).optional().default(""),
  /** Anzeigename einer beteiligten Verve-Person, falls im Text genannt (wird serverseitig aufgelöst) */
  proposedOwnerName: z.string().max(200).optional().default(""),
  /** Anzeigename einer erwähnten Kundenperson (nur bei type=PERSON) */
  mentionedPersonName: z.string().max(200).optional().default(""),
  /** Funktion/Titel der Person laut Text (z. B. aus der Signatur) – nur wenn im Text genannt */
  mentionedPersonRole: z.string().max(200).optional().default(""),
  /** Bereich/Abteilung der Person laut Text */
  mentionedPersonUnit: z.string().max(200).optional().default(""),
  /** E-Mail-Adresse der Person, nur wenn wörtlich im Text */
  mentionedPersonEmail: z.string().max(200).optional().default(""),
  /** Bezug auf einen laufenden Einsatz aus der mitgegebenen Liste (z. B. „E2“) */
  engagementRef: z.string().max(20).optional().default(""),
  /** VERLAENGERUNG: neues Enddatum JJJJ-MM-TT, nur wenn im Text eindeutig */
  proposedEnd: z.string().max(10).optional().default(""),
  /** VERLAENGERUNG: Konditionen laut Text (z. B. „Tagessatz unverändert“) */
  conditionsNote: z.string().max(500).optional().default(""),
});

export const structureNoteOutputSchema = z.object({
  items: z.array(structuredItemSchema).max(30),
  /** Ehrliche Aussage des Anbieters, wenn keine belastbare Ergänzung möglich ist (14.6) */
  noSuggestionReason: z.string().max(500).optional().default(""),
});

export type StructuredItem = z.infer<typeof structuredItemSchema>;
export type StructureNoteOutput = z.infer<typeof structureNoteOutputSchema>;

// ---------------------------------------------------------------------------
// Etappe 6B: Anlagevorschlag aus einem Dokument („Dokument analysieren“)
// ---------------------------------------------------------------------------

export const orgTypeValues = ["KONZERN", "TOCHTERGESELLSCHAFT", "EINZELUNTERNEHMEN", "OEFFENTLICH", "SONSTIGE"] as const;

const quoted = { evidenceQuote: z.string().min(3).max(500) };

export const decisionRoleValues = ["BEDARFSTRAEGER", "FACHLICHE_BEWERTUNG", "BUDGETVERANTWORTUNG", "EINKAUF_VERTRAGSWEG", "ZUSAETZLICHE_FREIGABE", "UNTERSTUETZER_SPONSOR"] as const;
export const stanceValues = ["UNBEKANNT", "POSITIV", "NEUTRAL", "KRITISCH"] as const;
export const influenceValues = ["UNBEKANNT", "HOCH", "MITTEL", "NIEDRIG"] as const;

export const intakePersonSchema = z.object({
  displayName: z.string().min(2).max(200),
  functionTitle: z.string().max(200).optional().default(""),
  email: z.string().max(200).optional().default(""),
  knownResponsibility: z.string().max(500).optional().default(""),
  /** Etappe 7B: Einschätzung (Hypothese) zur Rolle in der Entscheidung, Haltung zu Verve, Einfluss – leer, wenn der Text nichts hergibt */
  decisionRole: z.enum(decisionRoleValues).nullable().optional().default(null),
  stance: z.enum(stanceValues).optional().default("UNBEKANNT"),
  influence: z.enum(influenceValues).optional().default("UNBEKANNT"),
  assessmentNote: z.string().max(500).optional().default(""),
  ...quoted,
});

/** Folgeaktivität mit adressierter Rolle (Etappe 7A) */
export const intakeActionSchema = z.object({
  title: z.string().min(3).max(300),
  description: z.string().max(2000).optional().default(""),
  ownerRole: z.enum(["BD", "ANKER", "PRINCIPAL"]).default("BD"),
  dueHint: z.string().max(100).optional().default(""),
  ...quoted,
});

/** Vorschlag für eine Kontaktaufnahme: über wen, mit welchem Anlass, Entwurf zum Bearbeiten – nie zum Versand */
export const intakeContactSchema = z.object({
  personName: z.string().min(2).max(200),
  viaVerveName: z.string().max(200).optional().default(""),
  occasion: z.string().min(3).max(500),
  draftMessage: z.string().max(1500).optional().default(""),
  ...quoted,
});

export const artifactCodeValues = ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9", "A10", "A11", "A12", "A13", "A14", "A15", "A16"] as const;
export const intakeArtifactSchema = z.object({ code: z.enum(artifactCodeValues), why: z.string().min(3).max(500) });

export const intakeSignalSchema = z.object({
  observation: z.string().min(5).max(2000),
  relevanceHypothesis: z.string().max(2000).optional().default(""),
  ...quoted,
});

export const intakeNeedSchema = z.object({
  title: z.string().min(3).max(200),
  needDescription: z.string().min(10).max(4000),
  /** Wofür (Etappe 10): Art der Chance und Standardrolle, wenn erkennbar */
  kind: z.enum(["VERVE_EXPERTE", "FREELANCER_EXPERTE", "AUSSCHREIBUNG"]).optional().default("VERVE_EXPERTE"),
  roleName: z.string().max(120).optional().default(""),
  horizon: z.string().max(60).optional().default(""),
  ...quoted,
});

/**
 * Was das Modell aus einem Dokument vorschlagen darf: eine Organisation, ein Projekt-Name, Personen mit Funktion,
 * Beobachtungen (Signale) und mögliche Bedarfe – jeweils mit Textstelle. Nichts davon wird ohne Bestätigung angelegt;
 * Bedarfe entstehen als „in Klärung“, Signale als „neu“, Personen mit Beziehung „Name/Funktion bekannt“.
 */
export const intakeProposalSchema = z.object({
  organization: z.object({
    name: z.string().min(2).max(200),
    orgType: z.enum(orgTypeValues).optional().default("SONSTIGE"),
    /** Name eines bereits bekannten Kunden aus der übergebenen Liste, falls das Dokument offenbar dazu gehört */
    possibleExistingAccount: z.string().max(200).optional().default(""),
    ...quoted,
  }).nullable(),
  setup: z.object({ name: z.string().min(3).max(200), contextNote: z.string().max(2000).optional().default("") }).nullable(),
  persons: z.array(intakePersonSchema).max(30).default([]),
  signals: z.array(intakeSignalSchema).max(30).default([]),
  needs: z.array(intakeNeedSchema).max(15).default([]),
  openQuestions: z.array(z.string().min(3).max(500)).max(15).default([]),
  /** Etappe 7A: Folgeaktivitäten, Kontaktaufnahmen, Artefaktempfehlungen */
  actions: z.array(intakeActionSchema).max(15).default([]),
  contacts: z.array(intakeContactSchema).max(15).default([]),
  artifacts: z.array(intakeArtifactSchema).max(6).default([]),
  /** Kurze Zusammenfassung des Dokuments in Kundensprache (Sachverhalt, keine Bewertung) */
  summary: z.string().max(2000).optional().default(""),
  noProposalReason: z.string().max(500).optional().default(""),
});

// ---------------------------------------------------------------------------
// Etappe 7A: Interview – nächste Frage
// ---------------------------------------------------------------------------

export const interviewTopicValues = ["ORGANISATION", "ANLASS_KONTEXT", "PERSONEN_ROLLEN", "ENTSCHEIDUNGSWEG", "BEDARF", "ZEIT_BUDGET", "WETTBEWERB_BESTAND", "BEZIEHUNGEN_ZUGANG", "NAECHSTE_SCHRITTE"] as const;
export type InterviewTopic = (typeof interviewTopicValues)[number];

export const interviewTopicLabel: Record<InterviewTopic, string> = {
  ORGANISATION: "Organisation",
  ANLASS_KONTEXT: "Anlass und Kontext",
  PERSONEN_ROLLEN: "Personen und Funktionen",
  ENTSCHEIDUNGSWEG: "Entscheidungsweg",
  BEDARF: "Bedarf in Kundensprache",
  ZEIT_BUDGET: "Zeit und Budget",
  WETTBEWERB_BESTAND: "Bestand und Wettbewerb",
  BEZIEHUNGEN_ZUGANG: "Beziehungen und Zugang",
  NAECHSTE_SCHRITTE: "Nächste Schritte",
};

export const interviewNextSchema = z.object({
  /** Leer, wenn done=true */
  question: z.string().max(600).default(""),
  /** Warum diese Frage jetzt (wird dem Nutzer gezeigt) */
  rationale: z.string().max(300).optional().default(""),
  topic: z.enum(interviewTopicValues).optional().nullable().default(null),
  /** Welche Themen der Verlauf bereits ausreichend abdeckt */
  covered: z.array(z.enum(interviewTopicValues)).default([]),
  done: z.boolean().default(false),
});
export type InterviewNext = z.infer<typeof interviewNextSchema>;

export type IntakeProposal = z.infer<typeof intakeProposalSchema>;
export type IntakePerson = z.infer<typeof intakePersonSchema>;
export type IntakeSignal = z.infer<typeof intakeSignalSchema>;
export type IntakeNeed = z.infer<typeof intakeNeedSchema>;
export type IntakeAction = z.infer<typeof intakeActionSchema>;
export type IntakeContact = z.infer<typeof intakeContactSchema>;

// ---------------------------------------------------------------------------
// Etappe 8: Assistent – Antwort in Prosa plus Vorschlagskarten
// ---------------------------------------------------------------------------

export const ASSISTANT_CARDS_MARKER = "===KARTEN===";

const q = { evidenceQuote: z.string().min(3).max(500) };
/** Wofür (Etappe 10, E-045): jede Karte nennt die Chance, der sie dient – Titel einer bestehenden Chance oder Beschreibung einer neuen. Leer = unklar. */
const w = { purpose: z.string().max(200).optional().default("") };

export const chanceKindValues = ["VERVE_EXPERTE", "FREELANCER_EXPERTE", "AUSSCHREIBUNG"] as const;
export const chanceKindLabel: Record<(typeof chanceKindValues)[number], string> = { VERVE_EXPERTE: "Verve-Experte", FREELANCER_EXPERTE: "Freelancer-Experte", AUSSCHREIBUNG: "Ausschreibung" };

/** Rollenfamilien des Verve-Standardrollenkatalogs (Kartenschema; Werte identisch zum DB-Enum role_family). */
export const roleFamilyCardValues = ["DELIVERY_MANAGEMENT", "AGILE_LEADERSHIP", "BUSINESS_ANALYSE", "SOLUTION_ARCHITEKTUR", "TEST_QS"] as const;

export const initiativeKindCardValues = ["PRIORITAET", "INITIATIVE", "HERAUSFORDERUNG"] as const;
export const workTargetCardValues = ["ICH", "SALES_OPS", "BD", "PRINCIPAL", "PERSON"] as const;
export const riskCardValues = ["UMSTRUKTURIERUNG", "BUDGETKUERZUNG", "WETTBEWERBER", "FUERSPRECHER_WEG", "INSOURCING", "EINKAUF_VERSCHAERFT", "NACHBARTEAM"] as const;

export const assistantItemSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("KUNDE"), name: z.string().min(2).max(200), orgType: z.enum(orgTypeValues).optional().default("SONSTIGE"), setupName: z.string().min(3).max(200), contextNote: z.string().max(2000).optional().default(""), ...q }),
  z.object({ type: z.literal("SETUP"), name: z.string().min(3).max(200), contextNote: z.string().max(2000).optional().default(""), ...q }),
  z.object({ type: z.literal("PERSON"), displayName: z.string().min(2).max(200), functionTitle: z.string().max(200).optional().default(""), orgUnitName: z.string().max(200).optional().default(""), personRef: z.string().max(20).optional().default(""), chanceRef: z.string().max(20).optional().default(""), email: z.string().max(200).optional().default(""), phone: z.string().max(50).optional().default(""), knownResponsibility: z.string().max(500).optional().default(""), decisionRole: z.enum(decisionRoleValues).nullable().optional().default(null), stance: z.enum(stanceValues).optional().default("UNBEKANNT"), influence: z.enum(influenceValues).optional().default("UNBEKANNT"), assessmentNote: z.string().max(500).optional().default(""), ...q }),
  z.object({ type: z.literal("SIGNAL"), observation: z.string().min(5).max(2000), relevanceHypothesis: z.string().max(2000).optional().default(""), ...q, ...w }),
  z.object({
    type: z.literal("CHANCE"),
    title: z.string().min(3).max(200),
    needDescription: z.string().min(10).max(4000),
    kind: z.enum(chanceKindValues).optional().default("VERVE_EXPERTE"),
    /** Name einer Standardrolle aus dem Katalog (wird unscharf zugeordnet) */
    roleName: z.string().max(120).optional().default(""),
    headcount: z.number().int().min(1).max(999).nullable().optional().default(null),
    horizon: z.string().max(60).optional().default(""),
    /** antizipiert = aus Beobachtungen vermutet, noch nicht vom Kunden ausgesprochen */
    anticipated: z.boolean().optional().default(true),
    /** e58: mögliche Verlängerung eines laufenden Einsatzes – Person wie unter „Laufende Einsätze“; die Chance entsteht im Projekt dieses Einsatzes */
    engagementPerson: z.string().max(200).optional().default(""),
    /** e48: zu besetzende Plätze dieser Chance (aus Besetzungs-Karten derselben Mail zusammengeführt) */
    positions: z
      .array(z.object({ title: z.string().min(2).max(200), resourceKind: z.enum(["FREELANCER", "INTERN"]).optional().default("FREELANCER"), tasks: z.string().max(4000).optional().default(""), mustHave: z.string().max(4000).optional().default(""), niceToHave: z.string().max(4000).optional().default(""), location: z.string().max(200).optional().default(""), language: z.string().max(100).optional().default(""), desiredStart: z.string().max(10).optional().default(""), plannedEnd: z.string().max(10).optional().default(""), endOpen: z.boolean().optional().default(false), scopeAmount: z.number().int().min(0).max(1000).nullable().optional().default(null), scopeUnit: z.enum(["TAGE_PRO_WOCHE", "STUNDEN_PRO_WOCHE", "PROZENT", ""]).optional().default("") }))
      .max(20)
      .optional()
      .default([]),
    ...q,
  }),
  z.object({
    type: z.literal("ACCOUNTZIEL"),
    title: z.string().min(3).max(200),
    desiredOutcome: z.string().min(10).max(2000),
    /** Rollenfamilie aus dem Verve-Standardrollenkatalog, wenn das Ziel eine Rolle/Anzahl ist – sonst leer. */
    roleFamily: z.enum(roleFamilyCardValues).nullable().optional().default(null),
    targetHeadcount: z.number().int().min(1).max(999).nullable().optional().default(null),
    horizon: z.string().max(60).optional().default(""),
    successCriterion: z.string().max(500).optional().default(""),
    ...q,
  }),
  z.object({ type: z.literal("AKTION"), title: z.string().min(3).max(300), description: z.string().max(2000).optional().default(""), ownerRole: z.enum(["BD", "ANKER", "PRINCIPAL"]).default("BD"), dueHint: z.string().max(100).optional().default(""), dueDate: z.string().max(10).optional().default(""), chanceRef: z.string().max(20).optional().default(""), ...q, ...w }),
  z.object({ type: z.literal("KONTAKT"), personName: z.string().min(2).max(200), viaVerveName: z.string().max(200).optional().default(""), occasion: z.string().min(3).max(500), draftMessage: z.string().max(1500).optional().default(""), ...q, ...w }),
  z.object({ type: z.literal("FRAGE"), question: z.string().min(3).max(500), ...q, ...w }),
  // Etappe 26: Kundenagenda, Beschaffung, Bestandseinsatz, Risiko, SOS, Hebel, Team – z. B. aus einer eingefügten Account-Seite
  z.object({ type: z.literal("INITIATIVE"), kind: z.enum(initiativeKindCardValues), title: z.string().min(3).max(300), description: z.string().max(2000).optional().default(""), dueHint: z.string().max(100).optional().default(""), ...q }),
  z.object({ type: z.literal("BESCHAFFUNG"), channel: z.enum(["DIREKT", "VERMITTLER", "RAHMENVERTRAG"]), intermediaryName: z.string().max(200).optional().default(""), note: z.string().max(500).optional().default(""), ...q }),
  z.object({ type: z.literal("EINSATZ"), title: z.string().min(3).max(200), kind: z.enum(chanceKindValues).optional().default("VERVE_EXPERTE"), plannedEnd: z.string().max(10).optional().default(""), endHint: z.string().max(100).optional().default(""), consultantName: z.string().max(200).optional().default(""), ...q }),
  z.object({ type: z.literal("RISIKO"), risk: z.enum(riskCardValues), note: z.string().max(500).optional().default(""), ...q }),
  z.object({ type: z.literal("SOS"), kind: z.enum(["EINSATZ_LAEUFT_AUS", "ANKER_BLOCKIERT", "LAGE_ENG", "SONSTIGES"]), title: z.string().min(3).max(200), situation: z.string().min(10).max(2000), need: z.string().max(500).optional().default(""), ...q }),
  z.object({ type: z.literal("HEBEL"), lever: z.enum(["VERLAENGERN", "AUSWEITEN", "VERTIEFEN", "UEBERTRAGEN", "REAKTIVIEREN"]), title: z.string().min(3).max(300), rationale: z.string().max(1000).optional().default(""), ...q }),
  // Etappe 27: Vorgang – eigene Aufgabe oder Anfrage an Team/Person (Kollaborationskern)
  z.object({ type: z.literal("VORGANG"), title: z.string().min(3).max(300), description: z.string().max(2000).optional().default(""), target: z.enum(workTargetCardValues).optional().default("ICH"), personName: z.string().max(200).optional().default(""), serviceKey: z.enum(["AUSSCHREIBUNG", "PROFIL", "UNTERLAGEN", "ANGEBOT", ""]).optional().default(""), dueHint: z.string().max(100).optional().default(""), priority: z.enum(["HOCH", "NORMAL", "NIEDRIG", ""]).optional().default(""), accountName: z.string().max(200).optional().default(""), ...q }),
  // Etappe 30: Besetzung – zu besetzende Position aus Mail/Notiz; personName nur, wenn die Person im Text feststeht
  z.object({
    type: z.literal("BESETZUNG"),
    title: z.string().min(3).max(200),
    resourceKind: z.enum(["FREELANCER", "INTERN"]).optional().default("FREELANCER"),
    /** Name der feststehenden Person (interne Kolleg:in oder Freelancer) – sonst leer */
    personName: z.string().max(200).optional().default(""),
    tasks: z.string().max(4000).optional().default(""),
    mustHave: z.string().max(4000).optional().default(""),
    niceToHave: z.string().max(4000).optional().default(""),
    location: z.string().max(200).optional().default(""),
    language: z.string().max(100).optional().default(""),
    desiredStart: z.string().max(10).optional().default(""),
    plannedEnd: z.string().max(10).optional().default(""),
    endOpen: z.boolean().optional().default(false),
    scopeAmount: z.number().int().min(0).max(1000).nullable().optional().default(null),
    scopeUnit: z.enum(["TAGE_PRO_WOCHE", "STUNDEN_PRO_WOCHE", "PROZENT", ""]).optional().default(""),
    /** Titel einer bestehenden Chance aus dem Kontext, zu der die Position gehört – sonst leer (dann entsteht eine neue Chance) */
    chanceTitle: z.string().max(200).optional().default(""),
    ...q,
  }),
  z.object({ type: z.literal("TEAM"), bdName: z.string().max(200).optional().default(""), ankerNames: z.array(z.string().max(200)).max(5).optional().default([]), principalName: z.string().max(200).optional().default(""), consultantName: z.string().max(200).optional().default(""), ...q }),
  /** Verlängerungs-Ansprechpartner an einem laufenden Einsatz (e37): engagementPerson = Berater:in/Freelancer wie in der Einsatzliste. */
  /** e57: Anfrage eines Vermittlers (Hays, Gulp …) – je vorgeschlagener Person eine Chance (= ein Lead) */
  z.object({
    type: z.literal("VERMITTLER_ANFRAGE"),
    intermediaryName: z.string().min(2).max(200),
    contactName: z.string().max(200).optional().default(""),
    contactEmail: z.string().max(200).optional().default(""),
    contactPhone: z.string().max(50).optional().default(""),
    contactFunction: z.string().max(200).optional().default(""),
    endCustomer: z.string().max(300).optional().default(""),
    title: z.string().min(3).max(200),
    tasks: z.string().max(4000).optional().default(""),
    mustHave: z.string().max(4000).optional().default(""),
    niceToHave: z.string().max(4000).optional().default(""),
    location: z.string().max(300).optional().default(""),
    language: z.string().max(100).optional().default(""),
    desiredStart: z.string().max(10).optional().default(""),
    plannedEnd: z.string().max(10).optional().default(""),
    durationHint: z.string().max(100).optional().default(""),
    scopeAmount: z.number().nullable().optional().default(null),
    scopeUnit: z.enum(["TAGE_PRO_WOCHE", "STUNDEN_PRO_WOCHE", "PROZENT", ""]).optional().default(""),
    replyBy: z.string().max(10).optional().default(""),
    candidates: z.array(z.object({ name: z.string().min(2).max(200), resourceKind: z.enum(["INTERN", "FREELANCER"]).optional().default("FREELANCER"), status: z.enum(["VORGESCHLAGEN", "VORGESTELLT"]).optional().default("VORGESTELLT"), rate: z.string().max(20).optional().default(""), rateUnit: z.enum(["STUNDE", "TAG", ""]).optional().default(""), note: z.string().max(500).optional().default("") })).max(10).optional().default([]),
    ...q,
  }),
  /** e56: Verlängerungssignal für einen laufenden Einsatz (statt einer Chance) */
  z.object({ type: z.literal("EINSATZ_VERLAENGERN"), engagementPerson: z.string().min(2).max(200), signal: z.enum(["VERLAENGERN", "MOEGLICH", "ENDET"]).optional().default("VERLAENGERN"), wishEnd: z.string().max(10).optional().default(""), endHint: z.string().max(100).optional().default(""), followUp: z.string().max(10).optional().default(""), followUpHint: z.string().max(100).optional().default(""), note: z.string().max(1000).optional().default(""), ...q }),
  z.object({ type: z.literal("ANSPRECHPARTNER"), engagementPerson: z.string().min(2).max(200), contactName: z.string().min(2).max(200), role: z.enum(["FACHLICH", "BESTELLUNG"]).optional().default("FACHLICH"), functionTitle: z.string().max(200).optional().default(""), email: z.string().max(200).optional().default(""), approach: z.enum(["SALES_OPS", "BD", "BERATER", ""]).optional().default(""), ...q }),
  z.object({
    type: z.literal("EINSORTIERUNG"),
    /** Name exakt wie in der Liste der bekannten Kunden – nie erfunden. */
    accountName: z.string().min(1).max(200),
    /** Name eines bestehenden Projekte dieses Kunden, wenn im Text erkennbar – sonst leer. */
    setupName: z.string().max(200).optional().default(""),
    reasoning: z.string().max(300).optional().default(""),
    ...q,
  }),
]);
export type AssistantItem = z.infer<typeof assistantItemSchema>;

/**
 * Eingangs-Auswertung (Etappe 36): dieselben Karten wie im Assistenten plus Karten, die sich auf den
 * Bestand beziehen (Kürzel aus dem mitgegebenen Lagebild: C1 Chance, E1 Einsatz, A1 Aktion, Q1 Frage, P1 Person).
 */
export const intakeExtraSchemas = [
  z.object({ type: z.literal("VERLAENGERUNG"), engagementRef: z.string().min(1).max(20), decision: z.enum(["VERLAENGERN", "ENDET"]).optional().default("VERLAENGERN"), newEnd: z.string().max(10).optional().default(""), conditionsNote: z.string().max(500).optional().default(""), ...q }),
  z.object({ type: z.literal("CHANCE_STATUS"), chanceRef: z.string().min(1).max(20), status: z.enum(["IN_KLAERUNG", "BESTAETIGT", "ZURUECKGESTELLT", "BEENDET"]), reason: z.string().max(500).optional().default(""), ...q }),
  z.object({ type: z.literal("ERLEDIGT"), ref: z.string().min(1).max(20), result: z.string().max(1000).optional().default(""), ...q }),
  z.object({ type: z.literal("STIMMUNG"), engagementRef: z.string().min(1).max(20), side: z.enum(["KUNDE", "FREELANCER"]).optional().default("KUNDE"), mood: z.enum(["POSITIV", "MITTEL", "NEGATIV"]), note: z.string().max(500).optional().default(""), ...q }),
  z.object({ type: z.literal("FREELANCER"), displayName: z.string().min(2).max(200), email: z.string().max(200).optional().default(""), phone: z.string().max(50).optional().default(""), skills: z.string().max(2000).optional().default(""), availableFrom: z.string().max(10).optional().default(""), ekRate: z.string().max(20).optional().default(""), chanceRef: z.string().max(20).optional().default(""), ...q }),
] as const;
export const intakeItemSchema = z.discriminatedUnion("type", [...assistantItemSchema.options, ...intakeExtraSchemas]);
export type IntakeItem = z.infer<typeof intakeItemSchema>;
export const intakeOutputSchema = z.object({ items: z.array(z.unknown()).max(40).default([]), summary: z.string().max(1000).optional().default(""), noSuggestionReason: z.string().max(500).optional().default("") });

export const assistantOutputSchema = z.object({
  items: z.array(assistantItemSchema).max(30).default([]),
  /** Informationen, die für weitere Vorschläge fehlen – als konkrete Fragen formuliert */
  missing: z.array(z.string().min(3).max(300)).max(8).default([]),
});
export type AssistantOutput = z.infer<typeof assistantOutputSchema>;

/** Gespeicherte Karte: Vorschlag plus Entscheidung */
export type AssistantCard = { id: string; item: AssistantItem; status: "NEU" | "UEBERNOMMEN" | "VERWORFEN"; resultType?: string; resultId?: string; note?: string; /** e53: direkt ausgeführt (Auftrag) */ auto?: boolean; /** e53: Ausführung gescheitert – Karte bleibt zum Übernehmen */ error?: string };

// ---------------------------------------------------------------------------
// Etappe 9: Strategiefaden und Formularvorschläge
// ---------------------------------------------------------------------------

export const strategyMoveSchema = z.object({
  title: z.string().trim().min(3).max(200),
  why: z.string().trim().max(600).default(""),
  ownerRole: z.enum(["BD", "ANKER", "PRINCIPAL"]).default("BD"),
  /** Wörtliche Textstelle aus der Lage (Analyse/Kontext), auf die sich der Zug stützt */
  evidenceQuote: z.string().trim().min(3).max(400),
});

export const strategyProposalSchema = z.object({
  /** Lage in 2–4 Sätzen: Wo stehen wir, was ist der Kern */
  summary: z.string().trim().min(10).max(1500),
  /** Der nächste große Schritt (Meilenstein), ein Satz */
  nextStep: z.string().trim().min(5).max(400),
  moves: z.array(strategyMoveSchema).max(5).default([]),
  risks: z.array(z.object({ text: z.string().trim().min(3).max(400), evidenceQuote: z.string().trim().min(3).max(400) })).max(5).default([]),
  openQuestions: z.array(z.string().trim().min(3).max(300)).max(5).default([]),
});
export type StrategyProposal = z.infer<typeof strategyProposalSchema>;

/** e89: Vorschläge zur Kundenentwicklung – jeder Zug verweist auf Zeilen des Lagebilds (refs), sonst wird er verworfen. */
export const developmentCategories = ["VERLAENGERUNG", "ANSPRECHPARTNER", "CHANCE", "PIPELINE_PFLEGE", "KONTAKT", "HEALTH", "AUSBAU", "SONSTIGES"] as const;
export type DevelopmentCategory = (typeof developmentCategories)[number];
export const developmentProposalSchema = z.object({
  summary: z.string().trim().min(5).max(1200),
  moves: z.array(z.object({
    title: z.string().trim().min(5).max(200),
    why: z.string().trim().max(600).default(""),
    category: z.enum(developmentCategories).default("SONSTIGES"),
    refs: z.array(z.string().trim().min(2).max(8)).min(1).max(4),
    dueInDays: z.coerce.number().int().min(0).max(90).default(7),
  })).max(12).default([]),
});
export type DevelopmentProposal = z.infer<typeof developmentProposalSchema>;

export const formKinds = ["VORHABEN", "SETUP", "CHANCE", "MEDDPICC"] as const;
export type FormKind = (typeof formKinds)[number];

/**
 * Formularvorschlag robust gegen reale Modellabweichungen einlesen. Ein Modell hält sich nicht immer exakt an
 * die vorgegebene JSON-Form: ein Feld ohne Grundlage kommt als null statt weggelassen, ein Wert als Zahl/bool
 * oder als verschachteltes Objekt statt als String, ein falscher Feldname für „fields“ selbst, eine fehlende
 * Textstelle. Statt die gesamte Antwort deshalb zu verwerfen („entsprach nicht dem Schema“), wird hier so viel
 * wie möglich herausgelesen – die eigentliche fachliche Prüfung (erlaubte Feldnamen/Optionen, Textstellenbeleg)
 * passiert ohnehin danach in suggestFormFields, und ohne Textstelle gilt ein Vorschlag dort als unbelegt.
 */
function asText(v: unknown, max: number): string {
  if (typeof v === "string") return v.trim().slice(0, max);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map((x) => asText(x, max)).filter(Boolean).join(", ").slice(0, max);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const cand = o.value ?? o.text ?? o.answer ?? o.wert;
    if (typeof cand === "string" || typeof cand === "number" || typeof cand === "boolean") return asText(cand, max);
  }
  return "";
}

// Wichtig: z.unknown() allein verlangt in zod 4 innerhalb eines object()-Shapes trotzdem, dass der Schlüssel
// vorhanden ist (sonst „expected nonoptional, received undefined“) – daher überall zusätzlich .optional().
const looseFieldValues = z.unknown().optional().transform((raw) => {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const t = asText(v, 2000);
    if (t) out[k] = t;
  }
  return out;
});

export const formSuggestionSchema = z.object({
  /** Feldname → Wert; nur Felder, für die es im Kontext eine Grundlage gibt */
  fields: looseFieldValues,
  /** Warum so – ein bis zwei Sätze, werden angezeigt */
  rationale: z.unknown().optional().transform((v) => asText(v, 600)),
  /** Wörtliche Textstelle aus dem Kontext, auf die sich der Vorschlag stützt – fehlt sie, gilt der Vorschlag als unbelegt (siehe evidenceFound) statt die Antwort zu verwerfen */
  evidenceQuote: z.unknown().optional().transform((v) => asText(v, 400)),
  /** Was fehlt, um besser vorschlagen zu können */
  missing: z.unknown().optional().transform((v) => (Array.isArray(v) ? v : []).map((x) => asText(x, 300)).filter((s) => s.length >= 3).slice(0, 4)),
});
export type FormSuggestion = z.infer<typeof formSuggestionSchema>;

// ---------------------------------------------------------------------------
// Etappe 17: Buying-Center-Berater (Rollen je Chance durchgehen, Hinweise zu Lücken)
// ---------------------------------------------------------------------------

/**
 * Wie bei formSuggestionSchema (siehe Kommentar dort): eine reale Modellantwort hält sich nicht immer exakt an
 * die vorgegebene Form (fehlendes Feld, Rollenname nicht exakt aus der Liste, leere Textstelle). Ein einzelner
 * unbrauchbarer Rolleneintrag verwirft deshalb nur diesen Eintrag, nie die ganze Antwort.
 */
function asRoleHint(v: unknown): BuyingCenterRoleHint | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const roleRaw = asText(o.role, 60).toUpperCase();
  const role = (decisionRoleValues as readonly string[]).find((r) => r === roleRaw);
  if (!role) return null;
  const hint = asText(o.hint, 600);
  if (hint.length < 3) return null; // ohne belastbaren Hinweis lohnt sich der Eintrag nicht
  return {
    role: role as (typeof decisionRoleValues)[number],
    hint,
    proposedPersonName: asText(o.proposedPersonName, 200),
    evidenceQuote: asText(o.evidenceQuote, 400),
  };
}

export const buyingCenterProposalSchema = z.unknown().optional().transform((raw) => {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rolesRaw = Array.isArray(o.roles) ? o.roles : [];
  const openQuestionsRaw = Array.isArray(o.openQuestions) ? o.openQuestions : [];
  return {
    /** Lage des Buying Centers dieser Chance in 2–4 Sätzen; darf leer bleiben, das Formular verlangt es beim Speichern */
    summary: asText(o.summary, 1200),
    roles: rolesRaw.map(asRoleHint).filter((r): r is BuyingCenterRoleHint => r !== null).slice(0, 6),
    openQuestions: openQuestionsRaw.map((x) => asText(x, 300)).filter((s) => s.length >= 3).slice(0, 5),
  };
});
export type BuyingCenterRoleHint = { role: (typeof decisionRoleValues)[number]; hint: string; proposedPersonName: string; evidenceQuote: string };
export type BuyingCenterProposal = z.infer<typeof buyingCenterProposalSchema>;

// --- Besetzung (Etappe 28) ----------------------------------------------------
export const staffingAdSchema = z.object({
  title: z.string().trim().min(3).max(200),
  intro: z.string().trim().max(1000).optional().default(""),
  tasks: z.array(z.string().trim().min(1).max(400)).max(20).default([]),
  must: z.array(z.string().trim().min(1).max(400)).max(20).default([]),
  nice: z.array(z.string().trim().min(1).max(400)).max(20).default([]),
  conditions: z.array(z.string().trim().min(1).max(300)).max(12).default([]),
  missing: z.array(z.string().trim().min(1).max(300)).max(12).default([]),
});
export type StaffingAd = z.infer<typeof staffingAdSchema>;

export const staffingTextSchema = z.object({
  positions: z
    .array(
      z.object({
        title: z.string().trim().min(2).max(200),
        tasks: z.string().trim().max(4000).optional().default(""),
        mustHave: z.string().trim().max(4000).optional().default(""),
        niceToHave: z.string().trim().max(4000).optional().default(""),
        location: z.string().trim().max(200).optional().default(""),
        language: z.string().trim().max(100).optional().default(""),
        desiredStart: z.string().trim().max(10).optional().default(""),
        startHint: z.string().trim().max(100).optional().default(""),
        plannedEnd: z.string().trim().max(10).optional().default(""),
        endHint: z.string().trim().max(100).optional().default(""),
        scopeText: z.string().trim().max(100).optional().default(""),
        rateHint: z.string().trim().max(200).optional().default(""),
        evidenceQuote: z.string().trim().min(3).max(400),
      }),
    )
    .max(12),
  missing: z.array(z.string().trim().max(300)).max(12).default([]),
  summary: z.string().trim().max(600).optional().default(""),
});
export type StaffingTextProposal = z.infer<typeof staffingTextSchema>;

/** e92: Timesheet lesen – nur Tageswerte mit wörtlicher Belegstelle; Wochensummen werden als WOCHE gemeldet und abgelehnt. */
export const timesheetReadSchema = z.object({
  granularity: z.enum(["TAG", "WOCHE", "UNBEKANNT"]).catch("UNBEKANNT"),
  entries: z.array(z.object({ date: z.string().trim().max(10), hours: z.coerce.number(), approved: z.boolean().nullable().optional(), note: z.string().max(300).optional().default(""), evidence: z.string().trim().min(3).max(300) })).max(62).default([]),
  statedHours: z.coerce.number().nullable().optional().default(null),
  orderNumbers: z.array(z.string().trim().max(30)).max(5).optional().default([]),
});
export type TimesheetRead = z.infer<typeof timesheetReadSchema>;

/** e174: CV-Datei – Begriffe aus der Datei und abgeleitete Katalogeinträge. Eine abgeleitete Stufe gilt später höchstens als 2 (Grenze im Bereich Kompetenzen). */
const cvStr = (max: number) => z.string().trim().max(max);
export const cvReadSchema = z.object({
  name: cvStr(200),
  id: cvStr(100).nullish(),
  positionen: z.array(cvStr(200)).max(50).optional().default([]),
  kompetenzen: z.array(cvStr(200)).max(1000).optional().default([]),
  zertifikate: z.array(cvStr(200)).max(200).optional().default([]),
  sprachen: z.array(z.object({ sprache: cvStr(100), niveau: cvStr(30).nullish() })).max(50).optional().default([]),
  branchen: z.array(cvStr(200)).max(100).optional().default([]),
  projekte: z.array(z.object({ von: cvStr(10).nullish(), bis: cvStr(10).nullish(), kompetenzen: z.array(cvStr(200)).max(300).optional().default([]) })).max(300).optional().default([]),
  abgeleitet: z.array(z.object({ eintrag: cvStr(10), stufe: z.coerce.number().catch(1), projekte: z.array(z.coerce.number().int()).max(300).optional().default([]), beleg: cvStr(400) })).max(200).optional().default([]),
  /** e175: Begriff der Datei → der eine am besten passende Katalogeintrag */
  zuordnung: z.array(z.object({ begriff: cvStr(200), eintrag: cvStr(10) })).max(1000).optional().default([]),
});
export type CvRead = z.infer<typeof cvReadSchema>;

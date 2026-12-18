/**
 * Datenbankschema der Verve Sales-Arbeitsumgebung (Etappe 0/1).
 *
 * Logisches Modell siehe Briefing Kap. 15 und docs/implementierungsuebersicht.md.
 * Konventionen (Kap. 15.1): stabile IDs, Erstellungs-/Änderungszeitpunkt, Ersteller,
 * Versionsnummer (optimistische Sperre), Organisationsbezug (workspace_id).
 * Fälligkeiten sind reine Datumswerte (date), Zeitpunkte sind timestamptz.
 */
import {
  check,
  pgTable,
  pgEnum,
  text,
  timestamp,
  integer,
  boolean,
  real,
  numeric,
  date,
  jsonb,
  uniqueIndex,
  index,
  primaryKey,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// ---------------------------------------------------------------------------
// Enums (fachliche Zustände, Briefing Kap. 9.2 / 15.3 / 16.2)
// ---------------------------------------------------------------------------

// e185: CREDIT_PATE – gibt neben der Geschäftsführung Credit-Pitches frei (bis 5 Credits); nur arbeitsraumweit, nur für Teamleitungen
export const roleEnum = pgEnum("role", ["ANKER", "BD", "PRINCIPAL", "CEO", "ADMIN", "SALES_OPS", "COACH", "CREDIT_PATE"]);
export const roleScopeEnum = pgEnum("role_scope", ["WORKSPACE", "ACCOUNT"]);
export const userStatusEnum = pgEnum("user_status", ["ACTIVE", "INACTIVE"]);

export const accountStatusEnum = pgEnum("account_status", ["ACTIVE", "DORMANT", "ARCHIVED"]);
export const orgTypeEnum = pgEnum("org_type", ["KONZERN", "TOCHTERGESELLSCHAFT", "EINZELUNTERNEHMEN", "OEFFENTLICH", "SONSTIGE"]);

export const setupStatusEnum = pgEnum("setup_status", ["ENTWURF", "AKTIV", "RUHEND", "ARCHIVIERT"]);
export const setupVisibilityEnum = pgEnum("setup_visibility", ["MITGLIEDER", "ACCOUNT_TEAM", "WORKSPACE"]);
export const membershipContributionEnum = pgEnum("membership_contribution", [
  "ANKER_KONTEXT", // trägt Projektkontext bei, keine Ansprache vereinbart
  "ANKER_RUECKFRAGEN", // stellt fachliche Rückfragen im Projekt
  "ANKER_EINFUEHRUNG", // ist bereit, passende Vorstellungen zu vermitteln
  "BD_ZUSTAENDIG", // operativ zuständiger BD
  "BEOBACHTER", // lesend beteiligt (z. B. Principal-Sparring)
  "PRINCIPAL_ZUSTAENDIG", // für dieses Projekt zuständiger Principal (Zuständigkeit, keine Rechteänderung)
]);

export const relationshipStateEnum = pgEnum("relationship_state", [
  "NAME_FUNKTION_BEKANNT",
  "VORSTELLUNG_ANGEFRAGT",
  "VORGESTELLT",
  "IM_AUSTAUSCH",
  "KONKRETE_ZUSAMMENARBEIT",
  "NICHT_AKTIV",
]);

export const sourceTypeEnum = pgEnum("source_type", ["NOTIZ", "PROTOKOLL", "EMAIL", "TERMIN", "OEFFENTLICH", "DOKUMENT", "INTERVIEW", "CHAT"]);
export const accessClassEnum = pgEnum("access_class", [
  "PERSOENLICH", // nur Quelleninhaber
  "SETUP", // zugeordnete Projekt-Beteiligte
  "ACCOUNT_TEAM", // zuständiger BD, Principal, Projekt-Beteiligte
  "WORKSPACE", // alle aktiven Nutzer des Arbeitsraums
]);

export const epistemicStatusEnum = pgEnum("epistemic_status", [
  "UNGEPRUEFT_EXTRAHIERT",
  "AUSSAGE_WIEDERGEGEBEN",
  "SACHVERHALT_BESTAETIGT",
  "HYPOTHESE",
  "WIDERSPRUECHLICH",
  "UEBERHOLT",
]);

export const signalStatusEnum = pgEnum("signal_status", [
  "NEU",
  "PRUEFUNG_UEBERNOMMEN",
  "IN_KLAERUNG",
  "MIT_BEDARF_VERKNUEPFT",
  "ZURUECKGESTELLT",
  "BEENDET",
]);

export const actionStatusEnum = pgEnum("action_status", [
  "VORGESCHLAGEN",
  "ANGENOMMEN",
  "IN_ARBEIT",
  "BLOCKIERT",
  "ERLEDIGT",
  "VERWORFEN",
]);

/** Kanal einer Aktion (Etappe 18) – LINKEDIN ohne Anbindung, nur zur Einordnung und für den Profillink. */
export const actionChannelEnum = pgEnum("action_channel", ["GESPRAECH", "TELEFON", "EMAIL", "LINKEDIN", "SONSTIGE"]);

export const handoverStatusEnum = pgEnum("handover_status", ["ENTWURF", "ANGEFRAGT", "ANGENOMMEN", "ZURUECKGEGEBEN", "ABGESCHLOSSEN"]);
export const handoverSubjectEnum = pgEnum("handover_subject", ["SIGNAL", "SETUP", "AKTION"]);

// ---------------------------------------------------------------------------
// Gemeinsame Spalten
// ---------------------------------------------------------------------------

const id = () => text("id").primaryKey().default(sql`gen_random_uuid()::text`);
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const version = () => integer("version").notNull().default(1);

// ---------------------------------------------------------------------------
// Identity / Access
// ---------------------------------------------------------------------------

export const workspaces = pgTable("workspaces", {
  id: id(),
  name: text("name").notNull(),
  policyVersion: text("policy_version").notNull().default("pilot-0"),
  /** e72: wenige einstellbare Fristen (Verwaltung) – leer = Standardwerte */
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const users = pgTable(
  "users",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    email: text("email").notNull(),
    displayName: text("display_name").notNull(),
    status: userStatusEnum("status").notNull().default("ACTIVE"),
    timezone: text("timezone").notNull().default("Europe/Berlin"),
    externalSubject: text("external_subject"), // stabile Kennung des Identitätsanbieters (OIDC sub/oid)
    mocoUserId: integer("moco_user_id"), // Moco-Anbindung (Etappe 31): Moco-User-ID
    /** e187: Eintrittsdatum – pflegt die Teamleitung; im Eintrittsjahr gelten Credit-Ziel und Soll anteilig ab diesem Tag */
    entryDate: date("entry_date"),
    preferredHat: text("preferred_hat"), // Hut (Etappe 37): zuletzt gewählte Arbeitsrolle (BD, ANKER, PRINCIPAL, CEO, SALES_OPS, COACH)
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    /** e172: nimmt an der Academy teil (Konto dort wird angelegt und aktuell gehalten) – je Person abschaltbar */
    academyParticipant: boolean("academy_participant").notNull().default(true),
    /** e172: Rolle in der Academy – learner | author. Admin vergibt nur die Academy. */
    academyRole: text("academy_role").notNull().default("learner"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("users_email_uq").on(t.workspaceId, t.email), uniqueIndex("users_external_subject_uq").on(t.externalSubject), check("users_academy_role_ck", sql`${t.academyRole} in ('learner','author')`)],
);

export const roleAssignments = pgTable(
  "role_assignments",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id),
    role: roleEnum("role").notNull(),
    scope: roleScopeEnum("scope").notNull().default("WORKSPACE"),
    accountId: text("account_id").references((): import("drizzle-orm/pg-core").AnyPgColumn => accounts.id),
    validFrom: date("valid_from").notNull().defaultNow(),
    validTo: date("valid_to"),
    /** Kundenverantwortung (Etappe 45): bei kundenbezogenem PRINCIPAL die Stufe – ACCOUNT_LEAD oder PRINCIPAL (null = PRINCIPAL) */
    level: text("level"),
    createdAt: createdAt(),
  },
  (t) => [index("role_assignments_user_idx").on(t.userId)],
);

// ---------------------------------------------------------------------------
// Accounts / Projekte
// ---------------------------------------------------------------------------

export const accounts = pgTable("accounts", {
  id: id(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
  name: text("name").notNull(),
  orgType: orgTypeEnum("org_type").notNull().default("SONSTIGE"),
  mocoCompanyId: integer("moco_company_id"), // Moco-Company (Stammdaten führend in Moco)
  /** Kunden-Kennungen (Etappe 42): Mail-Domänen und Kürzel – eine Treffer-Kennung ordnet Eingänge eindeutig zu. */
  mailDomains: text("mail_domains").array().notNull().default(sql`'{}'::text[]`),
  aliases: text("aliases").array().notNull().default(sql`'{}'::text[]`),
  /** Kundenart (Etappe 45): Nebengeschäft (kleine Serviceaufträge, Durchreiche) – nicht in der Kundenrunde, Köpfe zählen nicht */
  sideBusiness: boolean("side_business").notNull().default(false),
  /** Prospect oder Ex-Kunde „auf dem Radar“ der Kundenrunde */
  onRadar: boolean("on_radar").notNull().default(false),
  parentAccountId: text("parent_account_id").references((): import("drizzle-orm/pg-core").AnyPgColumn => accounts.id),
  status: accountStatusEnum("status").notNull().default("ACTIVE"),
  responsibleBdUserId: text("responsible_bd_user_id").references(() => users.id),
  /** Beschaffungsweg (Etappe 26): direkt, über Vermittler oder Rahmenvertrag – bestimmt Zugang, Angebotsweg und Marge */
  procurementChannel: text("procurement_channel"), // DIREKT | VERMITTLER | RAHMENVERTRAG | null = unbekannt
  /** e57: KUNDE (Endkunde) | VERMITTLER (Hays, Gulp … – Anfragen ohne bekannten Endkunden; rechnet ab) */
  accountKind: text("account_kind").notNull().default("KUNDE"),
  intermediaryName: text("intermediary_name"),
  procurementNote: text("procurement_note"),
  /** e48: Rechnungsanschrift und Rechnungsweg (z. B. „PDF an kreditoren@…, Bestellnummer im Betreff“) – für Backoffice und Buchhaltung */
  billingAddress: text("billing_address"),
  invoiceRoute: text("invoice_route"),
  isDemo: boolean("is_demo").notNull().default(false),
  createdBy: text("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  version: version(),
});

export const orgUnits = pgTable("org_units", {
  id: id(),
  accountId: text("account_id").notNull().references(() => accounts.id),
  parentOrgUnitId: text("parent_org_unit_id").references((): import("drizzle-orm/pg-core").AnyPgColumn => orgUnits.id),
  name: text("name").notNull(),
  validFrom: date("valid_from"),
  validTo: date("valid_to"),
  createdAt: createdAt(),
});

export const projectSetups = pgTable(
  "project_setups",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    mocoProjectGroupId: integer("moco_project_group_id"), // Moco-Projektgruppe ↔ Projekt
    accountId: text("account_id").notNull().references(() => accounts.id),
    name: text("name").notNull(),
    contextNote: text("context_note"), // kurzer Kontextsatz; darf leer sein (bewusster Entwurf)
    status: setupStatusEnum("status").notNull().default("ENTWURF"),
    visibility: setupVisibilityEnum("visibility").notNull().default("MITGLIEDER"),
    bdUserId: text("bd_user_id").references(() => users.id), // null = „Zuordnung offen“
    /** Angebotsweg (Etappe 51): MOCO | MOCO_KUNDENVORLAGE | KEIN_ANGEBOT (Vermittler: nur Konditionen per Mail) */
    offerPath: text("offer_path").notNull().default("MOCO"),
    /** Verlängerung (Etappe 48): Vorgabe für alle Einsätze dieses Projekts – fachlich über, Bestellung/Vertrag über, wer spricht an */
    renewalContactPersonId: text("renewal_contact_person_id").references((): import("drizzle-orm/pg-core").AnyPgColumn => persons.id, { onDelete: "set null" }),
    orderContactPersonId: text("order_contact_person_id").references((): import("drizzle-orm/pg-core").AnyPgColumn => persons.id, { onDelete: "set null" }),
    renewalApproach: text("renewal_approach"), // SALES_OPS | BD | BERATER
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("project_setups_account_idx").on(t.accountId)],
);

export const setupMemberships = pgTable(
  "setup_memberships",
  {
    setupId: text("setup_id").notNull().references(() => projectSetups.id),
    userId: text("user_id").notNull().references(() => users.id),
    contribution: membershipContributionEnum("contribution").notNull(),
    contributionNote: text("contribution_note"), // vereinbarter Beitrag, sachlich formuliert
    canEdit: boolean("can_edit").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.setupId, t.userId] })],
);

// ---------------------------------------------------------------------------
// People / Relationships
// ---------------------------------------------------------------------------

export const persons = pgTable("persons", {
  id: id(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
  accountId: text("account_id").references(() => accounts.id),
  displayName: text("display_name").notNull(),
  email: text("email"),
  phone: text("phone"),
  /** Manuell gepflegter Link zum bekannten LinkedIn-Profil (Etappe 18) – keine Anbindung, nur Referenz/Deep-Link. */
  linkedinUrl: text("linkedin_url"),
  accessClass: accessClassEnum("access_class").notNull().default("ACCOUNT_TEAM"),
  retentionNote: text("retention_note"), // Aufbewahrungsentscheidung (offen bis Datenschutzfreigabe)
  createdBy: text("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  version: version(),
});

export const personFunctions = pgTable("person_functions", {
  id: id(),
  personId: text("person_id").notNull().references(() => persons.id),
  orgUnitId: text("org_unit_id").references(() => orgUnits.id),
  functionTitle: text("function_title").notNull(),
  knownResponsibility: text("known_responsibility"),
  validFrom: date("valid_from"),
  validTo: date("valid_to"),
  sourceId: text("source_id").references((): import("drizzle-orm/pg-core").AnyPgColumn => sources.id),
  createdAt: createdAt(),
});

export const relationships = pgTable("relationships", {
  id: id(),
  personId: text("person_id").notNull().references(() => persons.id),
  holderUserId: text("holder_user_id").notNull().references(() => users.id), // Beziehungshalter bei Verve
  setupId: text("setup_id").references(() => projectSetups.id),
  state: relationshipStateEnum("state").notNull().default("NAME_FUNKTION_BEKANNT"),
  contextNote: text("context_note"),
  evidenceSourceId: text("evidence_source_id").references((): import("drizzle-orm/pg-core").AnyPgColumn => sources.id),
  createdBy: text("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  version: version(),
});

// ---------------------------------------------------------------------------
// Knowledge / Sources
// ---------------------------------------------------------------------------

export const sources = pgTable(
  "sources",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    setupId: text("setup_id").references(() => projectSetups.id),
    type: sourceTypeEnum("type").notNull(),
    title: text("title").notNull(),
    body: text("body"), // Text der Notiz / des Protokolls (Ebene 1: Originalquelle)
    origin: text("origin"), // z. B. „Weekly 2026-09-18“, „manuell“
    externalKey: text("external_key"), // externe ID bei Importen (idempotent)
    sourceTime: timestamp("source_time", { withTimezone: true }), // Zeitpunkt der Quelle
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
    ownerUserId: text("owner_user_id").notNull().references(() => users.id),
    accessClass: accessClassEnum("access_class").notNull().default("SETUP"),
    isLocked: boolean("is_locked").notNull().default(false), // Sperrung (nicht Löschung)
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("sources_external_key_uq").on(t.workspaceId, t.type, t.externalKey)],
);

export const assertions = pgTable(
  "assertions",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    setupId: text("setup_id").references(() => projectSetups.id),
    subjectType: text("subject_type").notNull(), // z. B. ACCOUNT, SETUP, PERSON, ASSIGNMENT
    subjectId: text("subject_id"),
    content: text("content").notNull(),
    epistemicStatus: epistemicStatusEnum("epistemic_status").notNull().default("UNGEPRUEFT_EXTRAHIERT"),
    validFrom: date("valid_from"),
    validTo: date("valid_to"),
    confirmedBy: text("confirmed_by").references(() => users.id),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("assertions_setup_idx").on(t.setupId)],
);

export const assertionEvidence = pgTable(
  "assertion_evidence",
  {
    assertionId: text("assertion_id").notNull().references(() => assertions.id),
    sourceId: text("source_id").notNull().references(() => sources.id),
    excerpt: text("excerpt"),
    evidenceKind: text("evidence_kind").notNull().default("BELEG"), // BELEG | WIDERSPRUCH | KONTEXT
  },
  (t) => [primaryKey({ columns: [t.assertionId, t.sourceId] })],
);

// ---------------------------------------------------------------------------
// Signals / Actions / Handovers
// ---------------------------------------------------------------------------

export const signals = pgTable(
  "signals",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    setupId: text("setup_id").notNull().references(() => projectSetups.id),
    opportunityId: text("opportunity_id").references((): AnyPgColumn => opportunities.id), // Wofür (Etappe 10)
    observation: text("observation").notNull(), // sichere Beobachtung
    relevanceHypothesis: text("relevance_hypothesis"), // Vermutung, klar getrennt
    usageLimit: text("usage_limit"), // Nutzungsgrenze („nicht gegenüber Kunde erwähnen“ etc.)
    status: signalStatusEnum("status").notNull().default("NEU"),
    ownerUserId: text("owner_user_id").references(() => users.id), // wer die Prüfung übernommen hat
    sourceId: text("source_id").references(() => sources.id),
    reviewId: text("review_id").references((): import("drizzle-orm/pg-core").AnyPgColumn => reviews.id), // im Weekly erfasst
    closedReason: text("closed_reason"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("signals_setup_idx").on(t.setupId)],
);

export const actions = pgTable(
  "actions",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    opportunityId: text("opportunity_id").references((): AnyPgColumn => opportunities.id), // Wofür (Etappe 10)
    setupId: text("setup_id").references(() => projectSetups.id),
    signalId: text("signal_id").references(() => signals.id),
    reviewId: text("review_id").references((): import("drizzle-orm/pg-core").AnyPgColumn => reviews.id), // im Weekly vereinbart
    title: text("title").notNull(),
    agreement: text("agreement"), // was vereinbart wurde
    ownerUserId: text("owner_user_id").notNull().references(() => users.id),
    status: actionStatusEnum("status").notNull().default("VORGESCHLAGEN"),
    dueDate: date("due_date"),
    /** e50: Priorität für die Zeitleiste – HOCH | NORMAL | NIEDRIG */
    priority: text("priority").notNull().default("NORMAL"),
    result: text("result"),
    /** Kanal der Aktion (Etappe 18); null = nicht angegeben. Bei LINKEDIN kann ein Profillink hinterlegt werden. */
    channel: actionChannelEnum("channel"),
    linkedinUrl: text("linkedin_url"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("actions_owner_idx").on(t.ownerUserId), index("actions_setup_idx").on(t.setupId)],
);

export const handovers = pgTable(
  "handovers",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    setupId: text("setup_id").references(() => projectSetups.id),
    subjectType: handoverSubjectEnum("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    senderUserId: text("sender_user_id").notNull().references(() => users.id),
    receiverUserId: text("receiver_user_id").notNull().references(() => users.id),
    context: text("context").notNull(),
    proven: text("proven"), // was ist belegt
    open: text("open"), // was bleibt offen
    allowedUse: text("allowed_use"), // was darf verwendet/weitergegeben werden
    responsibility: text("responsibility").notNull(), // welche konkrete Verantwortung übernommen werden soll
    nextStep: text("next_step"),
    dueDate: date("due_date"),
    feedbackChannel: text("feedback_channel"),
    status: handoverStatusEnum("status").notNull().default("ANGEFRAGT"),
    responseNote: text("response_note"),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("handovers_receiver_idx").on(t.receiverUserId), index("handovers_subject_idx").on(t.subjectType, t.subjectId)],
);

// ---------------------------------------------------------------------------
// Kontaktwege (Briefing 8.4 / A5) – belegt, geplant und hypothetisch klar getrennt
// ---------------------------------------------------------------------------

export const accessPlanStatusEnum = pgEnum("access_plan_status", ["ENTWURF", "IN_ABSTIMMUNG", "VERMITTLUNG_ZUGESAGT", "VORGESTELLT", "NICHT_MOEGLICH", "BEENDET"]);
export const accessStepKindEnum = pgEnum("access_step_kind", [
  "BELEGT", // bestehende, belegte Beziehung
  "GEPLANT", // Vermittlung angefragt / zugesagt, noch nicht erfolgt
  "HYPOTHETISCH", // angenommene Verbindung ohne Beleg
]);
export const mediationReadinessEnum = pgEnum("mediation_readiness", ["UNBEKANNT", "ANGEFRAGT", "BEREIT", "ABGELEHNT"]);

export const accessPlans = pgTable(
  "access_plans",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    setupId: text("setup_id").notNull().references(() => projectSetups.id),
    /** Zielperson – oder nur gesuchte Funktion, wenn die Person unbekannt ist */
    targetPersonId: text("target_person_id").references(() => persons.id),
    targetFunction: text("target_function"),
    occasion: text("occasion").notNull(), // fachlicher Anlass
    desiredOutcome: text("desired_outcome"), // angestrebtes Gesprächsergebnis
    allowedIntroContent: text("allowed_intro_content"), // erlaubter Inhalt der Vorstellung
    alternative: text("alternative"), // falls dieser Weg nicht möglich ist
    ownerUserId: text("owner_user_id").notNull().references(() => users.id),
    nextStep: text("next_step"),
    status: accessPlanStatusEnum("status").notNull().default("ENTWURF"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("access_plans_setup_idx").on(t.setupId)],
);

export const accessPlanSteps = pgTable(
  "access_plan_steps",
  {
    id: id(),
    accessPlanId: text("access_plan_id").notNull().references(() => accessPlans.id),
    position: integer("position").notNull(),
    /** Ausgangspunkt: Verve-Beziehungshalter (Schritt 1) oder vermittelnde Person */
    fromUserId: text("from_user_id").references(() => users.id),
    fromPersonId: text("from_person_id").references(() => persons.id),
    toPersonId: text("to_person_id").notNull().references(() => persons.id),
    kind: accessStepKindEnum("kind").notNull().default("HYPOTHETISCH"),
    /** Beleg der Beziehung – bei kind=BELEGT Pflicht (Relationship oder Quelle) */
    relationshipId: text("relationship_id").references(() => relationships.id),
    evidenceSourceId: text("evidence_source_id").references(() => sources.id),
    mediationReadiness: mediationReadinessEnum("mediation_readiness").notNull().default("UNBEKANNT"),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [index("access_plan_steps_plan_idx").on(t.accessPlanId)],
);

// ---------------------------------------------------------------------------
// Reviews / Weeklys (Briefing 11) – versionierter, bestätigter Stand
// ---------------------------------------------------------------------------

export const reviewTypeEnum = pgEnum("review_type", ["BD_ANKER_WEEKLY", "PRINCIPAL_BD_WEEKLY", "CEO_PRINCIPAL_ZIELGESPRAECH"]);
export const reviewStatusEnum = pgEnum("review_status", ["GEPLANT", "IN_VORBEREITUNG", "LAUFEND", "BESTAETIGUNG_OFFEN", "BESTAETIGT"]);

export const reviews = pgTable(
  "reviews",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    type: reviewTypeEnum("type").notNull().default("BD_ANKER_WEEKLY"),
    setupId: text("setup_id").references(() => projectSetups.id), // BD/Kontaktpaten-Weekly ist setup-bezogen
    accountId: text("account_id").references(() => accounts.id),
    title: text("title").notNull(),
    scheduledFor: date("scheduled_for").notNull(),
    status: reviewStatusEnum("status").notNull().default("GEPLANT"),
    noteDraft: text("note_draft"), // gemeinsame Freitextnotiz – automatisch nur als Entwurf gespeichert
    confirmedVersionId: text("confirmed_version_id"), // aktuell gültige bestätigte Version
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("reviews_setup_idx").on(t.setupId), index("reviews_scheduled_idx").on(t.scheduledFor)],
);

export const reviewParticipants = pgTable(
  "review_participants",
  {
    reviewId: text("review_id").notNull().references(() => reviews.id),
    userId: text("user_id").notNull().references(() => users.id),
  },
  (t) => [primaryKey({ columns: [t.reviewId, t.userId] })],
);

export const reviewVersions = pgTable(
  "review_versions",
  {
    id: id(),
    reviewId: text("review_id").notNull().references(() => reviews.id),
    versionNo: integer("version_no").notNull(),
    note: text("note"), // bestätigte Notiz
    /** Bestätigter Stand: IDs der im Weekly erfassten Hinweise, Aktionen, Entscheidungen sowie Zusammenfassung offener Punkte */
    snapshot: jsonb("snapshot").notNull(),
    confirmedBy: text("confirmed_by").notNull().references(() => users.id),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull().defaultNow(),
    supersedesVersionId: text("supersedes_version_id"),
    correctionNote: text("correction_note"), // Grund der Korrektur bei Folgeversionen
  },
  (t) => [uniqueIndex("review_versions_no_uq").on(t.reviewId, t.versionNo)],
);

export const decisions = pgTable(
  "decisions",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    setupId: text("setup_id").references(() => projectSetups.id),
    reviewId: text("review_id").references(() => reviews.id),
    content: text("content").notNull(),
    scope: text("scope"), // Geltungsbereich
    rationale: text("rationale"),
    decidedByUserIds: text("decided_by_user_ids").array().notNull().default(sql`'{}'::text[]`),
    decidedOn: date("decided_on").notNull().defaultNow(),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("decisions_setup_idx").on(t.setupId)],
);

// ---------------------------------------------------------------------------
// Accountplan (Briefing 7 / A1 / A13): Prioritäten und gespeicherte Stände – kein zweiter Datenbestand
// ---------------------------------------------------------------------------

export const priorityKindEnum = pgEnum("priority_kind", ["VERLAENGERN", "AUSWEITEN", "VERTIEFEN", "UEBERTRAGEN", "REAKTIVIEREN"]);
export const priorityStatusEnum = pgEnum("priority_status", ["VORGESCHLAGEN", "VEREINBART", "ZURUECKGESTELLT", "ERREICHT", "VERWORFEN"]);

export const accountPriorities = pgTable(
  "account_priorities",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    accountId: text("account_id").notNull().references(() => accounts.id),
    setupId: text("setup_id").references(() => projectSetups.id), // optionaler Bezug
    kind: priorityKindEnum("kind").notNull(),
    title: text("title").notNull(),
    rationale: text("rationale"), // Begründung
    prerequisites: text("prerequisites"), // Voraussetzungen (Zeit, Zugang, Freigaben …)
    goalReference: text("goal_reference"), // Bezug zu Portfolio-/Kundenziel (Zielobjekt folgt in Etappe 4)
    rank: integer("rank").notNull().default(100),
    status: priorityStatusEnum("status").notNull().default("VORGESCHLAGEN"),
    agreedByUserIds: text("agreed_by_user_ids").array().notNull().default(sql`'{}'::text[]`),
    deferredReason: text("deferred_reason"), // bewusst zurückgestellt – warum
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("account_priorities_account_idx").on(t.accountId)],
);

/** Gespeicherter Review-Stand des Accountplans – bleibt erhalten, auch wenn sich die Live-Übersicht ändert (7). */
export const accountPlanSnapshots = pgTable(
  "account_plan_snapshots",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    accountId: text("account_id").notNull().references(() => accounts.id),
    title: text("title").notNull(),
    content: jsonb("content").notNull(), // vollständiger Stand (siehe AccountPlanView)
    note: text("note"),
    confirmedBy: text("confirmed_by").notNull().references(() => users.id),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("account_plan_snapshots_account_idx").on(t.accountId)],
);

// ---------------------------------------------------------------------------
// Artefakte (Briefing 12 / 15.2 ArtifactVersion): Vorlage, Datenbezug, Entwurf/Freigabe, Version, Quellen, Empfängerkreis
// ---------------------------------------------------------------------------

export const artifactVariantEnum = pgEnum("artifact_variant", ["INTERN", "EXTERN"]);
export const artifactStatusEnum = pgEnum("artifact_status", ["ENTWURF", "GEPRUEFT", "FREIGEGEBEN", "UEBERHOLT"]);

/** Registrierte Vorlagen – aus src/modules/artifacts/templates.ts synchronisiert (Konfiguration, später justierbar) */
export const artifactTemplates = pgTable("artifact_templates", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  responsible: text("responsible").notNull(),
  trigger: text("trigger").notNull(),
  scopeType: text("scope_type").notNull(),
  implementation: text("implementation").notNull(), // ANSICHT | TEXTENTWURF | FOLGT
  viewPath: text("view_path"),
  qualityCriterion: text("quality_criterion").notNull(),
  externalVariantAllowed: boolean("external_variant_allowed").notNull().default(false),
  sections: jsonb("sections").notNull(), // TemplateSection[]
  registryVersion: integer("registry_version").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  updatedAt: updatedAt(),
});

export const artifactVersions = pgTable(
  "artifact_versions",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    /** Artefakt-Kette: alle Versionen eines Artefakts teilen dieselbe artifact_key */
    artifactKey: text("artifact_key").notNull(),
    versionNo: integer("version_no").notNull().default(1),
    templateCode: text("template_code").notNull().references(() => artifactTemplates.code),
    templateVersion: integer("template_version").notNull(),
    scopeType: text("scope_type").notNull(),
    scopeId: text("scope_id").notNull(),
    setupId: text("setup_id").references(() => projectSetups.id),
    accountId: text("account_id").references(() => accounts.id),
    title: text("title").notNull(),
    variant: artifactVariantEnum("variant").notNull().default("INTERN"),
    content: jsonb("content").notNull(), // { [sectionKey]: string }
    sourceIds: text("source_ids").array().notNull().default(sql`'{}'::text[]`),
    audience: accessClassEnum("audience").notNull().default("SETUP"), // zulässiger Empfängerkreis
    status: artifactStatusEnum("status").notNull().default("ENTWURF"),
    supersedesId: text("supersedes_id"),
    createdBy: text("created_by").notNull().references(() => users.id),
    approvedBy: text("approved_by").references(() => users.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("artifact_versions_key_idx").on(t.artifactKey), index("artifact_versions_setup_idx").on(t.setupId), uniqueIndex("artifact_versions_key_no_uq").on(t.artifactKey, t.versionNo)],
);

// ---------------------------------------------------------------------------
// KI-Vorschläge (Briefing 14), offene Fragen, KI-Aufträge
// ---------------------------------------------------------------------------

export const suggestionStatusEnum = pgEnum("suggestion_status", ["NEU", "GEPRUEFT", "ANGENOMMEN", "VERAENDERT", "ZURUECKGESTELLT", "ABGELEHNT", "ERLEDIGT", "UEBERHOLT"]);
export const suggestionTypeEnum = pgEnum("suggestion_type", ["BEOBACHTUNG", "AKTION", "ENTSCHEIDUNG", "OFFENE_FRAGE", "PERSON", "KONFLIKT", "KONTAKTAUFNAHME", "VERLAENGERUNG", "KARTE"]);
export const priorityCategoryEnum = pgEnum("priority_category", [
  "KONKRETE_ANFRAGE", // konkrete Anfrage oder vereinbarter Termin
  "BLOCKIERTE_AKTION",
  "NEUE_INFORMATION",
  "ZUGANGSLUECKE",
  "PLANUNGSANLASS",
  "VERBESSERUNGSIDEE",
]);
export const feedbackReasonEnum = pgEnum("feedback_reason", ["FALSCHE_ANNAHME", "BEREITS_ERLEDIGT", "UNPASSEND", "NICHT_ZULAESSIG", "KEIN_AKTUELLER_ANLASS", "SONSTIGES"]);
export const aiJobStatusEnum = pgEnum("ai_job_status", ["GESTARTET", "ERFOLGREICH", "ABGELEHNT", "FEHLER"]);

export const aiJobs = pgTable(
  "ai_jobs",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    type: text("type").notNull(), // z. B. STRUCTURE_NOTE
    actorUserId: text("actor_user_id").notNull().references(() => users.id),
    setupId: text("setup_id").references(() => projectSetups.id),
    reviewId: text("review_id").references(() => reviews.id),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    /** Hash des Eingabetexts – kein Rohtext in Auftragsprotokollen (16.4) */
    inputHash: text("input_hash").notNull(),
    inputChars: integer("input_chars").notNull(),
    status: aiJobStatusEnum("status").notNull().default("GESTARTET"),
    itemCount: integer("item_count"),
    rejectedCount: integer("rejected_count"), // schema-/quellenwidrige Elemente
    error: text("error"), // kurze, datensparsame Fehlermeldung
    dedupeKey: text("dedupe_key").notNull(), // Wiederholungskennung (Auftragsebene)
    /** Verbrauch laut Anbieter (Kostenspur, Etappe 6) */
    tokensIn: integer("tokens_in"),
    tokensOut: integer("tokens_out"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("ai_jobs_ws_started_idx").on(t.workspaceId, t.startedAt)],
);

// ---------------------------------------------------------------------------
// Etappe 6: Dokumente, Anlagevorschläge, KI-Aufgabenkonfiguration
// ---------------------------------------------------------------------------

export const extractStatusEnum = pgEnum("extract_status", ["OK", "TEILWEISE", "LEER", "FEHLER"]);

/** Hochgeladene Datei zu einer Quelle vom Typ DOKUMENT. Der extrahierte Text steht in sources.body. */
export const documents = pgTable(
  "documents",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    sourceId: text("source_id").notNull().references(() => sources.id),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    /** Pfad relativ zu UPLOAD_DIR; null, wenn die Datei entfernt wurde (Inhalt gelöscht) */
    storagePath: text("storage_path"),
    extractStatus: extractStatusEnum("extract_status").notNull(),
    extractNote: text("extract_note"),
    pageCount: integer("page_count"),
    uploadedBy: text("uploaded_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("documents_source_uq").on(t.sourceId)],
);

export const intakeStatusEnum = pgEnum("intake_status", ["ENTWURF", "UEBERNOMMEN", "VERWORFEN"]);

/** KI-Anlagevorschlag aus einem Dokument (Kunde, Ansprechpartner, Signale, Bedarfe) – wird erst durch Menschen übernommen. */
export const intakeProposals = pgTable(
  "intake_proposals",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    actorUserId: text("actor_user_id").notNull().references(() => users.id),
    sourceId: text("source_id").notNull().references(() => sources.id),
    aiJobId: text("ai_job_id").references(() => aiJobs.id),
    status: intakeStatusEnum("status").notNull().default("ENTWURF"),
    /** Vorschlag im Schema intakeProposalSchema (src/modules/ai/schemas.ts) */
    payload: jsonb("payload").notNull(),
    resultAccountId: text("result_account_id").references(() => accounts.id),
    resultSetupId: text("result_setup_id").references(() => projectSetups.id),
    /** Etappe 7: Herkunft (Dokument oder Interview) und Ziel-Projekt bei Ergänzung eines bestehenden Projekte */
    kind: text("kind").notNull().default("DOKUMENT"), // DOKUMENT | INTERVIEW
    interviewId: text("interview_id"),
    targetSetupId: text("target_setup_id").references(() => projectSetups.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
);

// ---------------------------------------------------------------------------
// Etappe 7: Interview, Personenbewertung
// ---------------------------------------------------------------------------

export const interviewKindEnum = pgEnum("interview_kind", ["KUNDE_NEU", "SETUP_ERGAENZUNG"]);
export const interviewStatusEnum = pgEnum("interview_status", ["LAUFEND", "ABGESCHLOSSEN", "VERWORFEN"]);

/** Geführtes Interview (Initialisierung eines Kunden oder Ergänzung eines Projekts). Der Verlauf ist die Quelle. */
export const interviews = pgTable("interviews", {
  id: id(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
  actorUserId: text("actor_user_id").notNull().references(() => users.id),
  kind: interviewKindEnum("kind").notNull(),
  setupId: text("setup_id").references(() => projectSetups.id), // bei SETUP_ERGAENZUNG
  status: interviewStatusEnum("status").notNull().default("LAUFEND"),
  title: text("title").notNull(),
  /** Abdeckung der Themen laut KI (Schlüssel → erledigt) */
  coverage: jsonb("coverage").notNull().default(sql`'{}'::jsonb`),
  questionCount: integer("question_count").notNull().default(0),
  sourceId: text("source_id").references(() => sources.id), // Transkript-Quelle nach Abschluss
  proposalId: text("proposal_id"), // intake_proposals.id nach Abschluss
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const interviewTurns = pgTable(
  "interview_turns",
  {
    id: id(),
    interviewId: text("interview_id").notNull().references(() => interviews.id),
    seq: integer("seq").notNull(),
    role: text("role").notNull(), // KI | NUTZER
    text: text("text").notNull(),
    /** Begründung/Ziel der Frage (nur bei KI) */
    rationale: text("rationale"),
    aiJobId: text("ai_job_id").references(() => aiJobs.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("interview_turns_seq_uq").on(t.interviewId, t.seq)],
);



/** Modellwahl je KI-Aufgabe (Verwaltung → KI). Der API-Schlüssel steht nie in der Datenbank. */
export const aiTaskSettings = pgTable(
  "ai_task_settings",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    task: text("task").notNull(), // STRUCTURE_NOTE, ANALYZE_DOCUMENT, …
    model: text("model").notNull(),
    temperature: real("temperature").notNull().default(0.2),
    maxOutputTokens: integer("max_output_tokens").notNull().default(4000),
    enabled: boolean("enabled").notNull().default(true),
    updatedBy: text("updated_by").notNull().references(() => users.id),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("ai_task_settings_uq").on(t.workspaceId, t.task)],
);

export const suggestions = pgTable(
  "suggestions",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    type: suggestionTypeEnum("type").notNull(),
    opportunityId: text("opportunity_id").references((): AnyPgColumn => opportunities.id), // Wofür (Etappe 10)
    purpose: text("purpose"), // Wofür als Text, wenn (noch) keine Chance existiert
    title: text("title").notNull(),
    targetRole: text("target_role").notNull(), // adressierte Rolle (BD, ANKER, PRINCIPAL …)
    /** Projekt des Vorschlags; leer nur bei Eingangs-Karten ohne erkannten Kunden (sichtbar nur für die einspielende Person) */
    setupId: text("setup_id").references(() => projectSetups.id),
    /** Kunde (bei Eingangs-Karten, auch ohne Projekt) */
    accountId: text("account_id").references(() => accounts.id),
    reviewId: text("review_id").references(() => reviews.id),
    /** Eingangs-Karte (Typ KARTE): die vollständige Karte der Eingangs-Auswertung inkl. aufgelöster Kürzel */
    payload: jsonb("payload"),
    objectType: text("object_type"), // optionaler Bezug auf ein bestehendes Objekt
    objectId: text("object_id"),
    trigger: text("trigger").notNull(), // Beobachtung bzw. Auslöser
    sourceIds: text("source_ids").array().notNull().default(sql`'{}'::text[]`),
    evidenceQuote: text("evidence_quote").notNull(),
    observation: text("observation").notNull(), // Sachverhalt aus Quelle
    hypothesis: text("hypothesis"), // getrennt gekennzeichnete Idee
    uncertainty: text("uncertainty"),
    whyNow: text("why_now"),
    nextStep: text("next_step"),
    proposedQuestion: text("proposed_question"),
    expectedResult: text("expected_result"),
    proposedOwnerUserId: text("proposed_owner_user_id").references(() => users.id), // Vorschlag, nicht Zuweisung
    mentionedPersonName: text("mentioned_person_name"),
    /** Funktion/Titel und Bereich der erwähnten Person, wie im Text (z. B. Signatur) genannt */
    mentionedPersonRole: text("mentioned_person_role"),
    mentionedPersonUnit: text("mentioned_person_unit"),
    mentionedPersonEmail: text("mentioned_person_email"),
    /** Verlängerung: neues Enddatum (JJJJ-MM-TT) und Konditionen laut Text; Einsatz über objectType/objectId */
    proposedDate: text("proposed_date"),
    conditionsNote: text("conditions_note"),
    priorityCategory: priorityCategoryEnum("priority_category").notNull().default("NEUE_INFORMATION"),
    dedupeKey: text("dedupe_key").notNull(),
    recheckTrigger: text("recheck_trigger"), // Anlass für erneute Prüfung
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
    aiJobId: text("ai_job_id").references(() => aiJobs.id),
    /** Schlüssel-Initiative der Kundenagenda, auf die die Karte einzahlt (Etappe 43) */
    initiativeId: text("initiative_id").references(() => accountInitiatives.id),
    status: suggestionStatusEnum("status").notNull().default("NEU"),
    feedbackReason: feedbackReasonEnum("feedback_reason"),
    feedbackNote: text("feedback_note"),
    decidedBy: text("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** Bei Annahme erzeugtes Objekt (Signal, Aktion, Entscheidung, offene Frage) */
    acceptedObjectType: text("accepted_object_type"),
    acceptedObjectId: text("accepted_object_id"),
    createdAt: createdAt(),
    version: version(),
  },
  (t) => [index("suggestions_setup_status_idx").on(t.setupId, t.status), index("suggestions_dedupe_idx").on(t.setupId, t.dedupeKey)],
);

export const openQuestionStatusEnum = pgEnum("open_question_status", ["OFFEN", "IN_KLAERUNG", "BEANTWORTET", "ZURUECKGESTELLT"]);

export const openQuestions = pgTable(
  "open_questions",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    setupId: text("setup_id").notNull().references(() => projectSetups.id),
    opportunityId: text("opportunity_id").references((): AnyPgColumn => opportunities.id), // Wofür (Etappe 10)
    question: text("question").notNull(),
    decisionImpact: text("decision_impact"), // Entscheidungsauswirkung
    possibleSource: text("possible_source"), // geeignete Quelle / Kontaktweg
    ownerUserId: text("owner_user_id").references(() => users.id),
    actionId: text("action_id").references(() => actions.id), // Klärungsaktion
    answer: text("answer"),
    answerSourceId: text("answer_source_id").references(() => sources.id),
    status: openQuestionStatusEnum("status").notNull().default("OFFEN"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("open_questions_setup_idx").on(t.setupId)],
);

// ---------------------------------------------------------------------------
// Quellenanbindung (Briefing 13): Integrationen, Importe, Quellenversionen, Zuordnungsprüfliste
// ---------------------------------------------------------------------------

export const integrationProviderEnum = pgEnum("integration_provider", ["MICROSOFT_GRAPH"]);
export const integrationStatusEnum = pgEnum("integration_status", ["VERBUNDEN_FIXTURE", "VERBUNDEN", "ABGELAUFEN", "WIDERRUFEN", "FEHLER"]);
export const importJobStatusEnum = pgEnum("import_job_status", ["VORGESCHLAGEN", "UEBERNOMMEN", "AUSGEWERTET", "BESTAETIGT", "FEHLER", "VERWORFEN"]);
export const importKindEnum = pgEnum("import_kind", ["PROTOKOLL_TEXT", "PROTOKOLL_DATEI", "MAIL", "TERMIN", "CHAT"]);

/** Persönliche Verbindung eines Nutzers zu einem Anbieter – Tokens nur als verschlüsselte Referenz (13.4) */
export const integrationConnections = pgTable(
  "integration_connections",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id),
    provider: integrationProviderEnum("provider").notNull(),
    /** Tatsächlich gewährte Berechtigungen (Scopes), zur Anzeige (13.4 „Berechtigungen anzeigen“) */
    grantedScopes: text("granted_scopes").array().notNull().default(sql`'{}'::text[]`),
    /** Referenz auf den serverseitig verschlüsselten Token-Speicher; nie der Token selbst */
    tokenRef: text("token_ref"),
    accountLabel: text("account_label"), // z. B. Postfach-Anzeigename
    status: integrationStatusEnum("status").notNull().default("VERBUNDEN_FIXTURE"),
    fixtureMode: boolean("fixture_mode").notNull().default(true), // kein echter Abruf
    lastSuccessfulFetchAt: timestamp("last_successful_fetch_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastError: text("last_error"),
    /** Mail-Eingang über Ordner (Etappe 50): Mails im Ordner „Accountmeister“ des eigenen Postfachs automatisch auswerten */
    watchFolder: boolean("watch_folder").notNull().default(false),
    watchFolderId: text("watch_folder_id"),
    watchFolderCheckedAt: timestamp("watch_folder_checked_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("integration_connections_user_provider_uq").on(t.userId, t.provider)],
);

export const importJobs = pgTable(
  "import_jobs",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    actorUserId: text("actor_user_id").notNull().references(() => users.id),
    kind: importKindEnum("kind").notNull(),
    connectionId: text("connection_id").references(() => integrationConnections.id),
    /** Externe Kennung (Mail-/Termin-ID bzw. Datei-Hash) – idempotent je Arbeitsraum */
    externalKey: text("external_key").notNull(),
    title: text("title").notNull(),
    setupId: text("setup_id").references(() => projectSetups.id), // Zielsetup (vorgeschlagen/gewählt)
    accountId: text("account_id").references(() => accounts.id),
    accessClass: accessClassEnum("access_class").notNull().default("PERSOENLICH"), // interner Empfängerkreis
    sourceId: text("source_id").references(() => sources.id), // erzeugte Quelle nach Übernahme
    aiJobId: text("ai_job_id").references(() => aiJobs.id),
    status: importJobStatusEnum("status").notNull().default("VORGESCHLAGEN"),
    scopeSummary: text("scope_summary"), // Importumfang (z. B. „1 Mail, 2 Anhänge ausgeschlossen“)
    warnings: text("warnings").array().notNull().default(sql`'{}'::text[]`), // z. B. sensible Inhalte, HTML entfernt
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [uniqueIndex("import_jobs_external_uq").on(t.workspaceId, t.kind, t.externalKey), index("import_jobs_actor_idx").on(t.actorUserId)],
);

/**
 * e179: Postfachobjekte, die die Person nicht importieren will. Gespeichert wird nur die Kennung des Objekts – kein
 * Betreff, kein Absender, kein Inhalt. Die Liste „Aus dem eigenen Postfach importieren“ blendet sie aus.
 */
export const mailboxIgnored = pgTable(
  "mailbox_ignored",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // MAIL | TERMIN | CHAT
    externalId: text("external_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("mailbox_ignored_uq").on(t.userId, t.kind, t.externalId), check("mailbox_ignored_kind_ck", sql`${t.kind} in ('MAIL','TERMIN','CHAT')`)],
);

/** Quellenversion: bei erneutem Import mit verändertem Inhalt entsteht eine neue Version, die alte bleibt (15.3) */
export const sourceVersions = pgTable(
  "source_versions",
  {
    id: id(),
    sourceId: text("source_id").notNull().references(() => sources.id),
    versionNo: integer("version_no").notNull(),
    body: text("body"),
    contentHash: text("content_hash").notNull(),
    importJobId: text("import_job_id").references(() => importJobs.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("source_versions_no_uq").on(t.sourceId, t.versionNo)],
);

export const mergeReviewStatusEnum = pgEnum("merge_review_status", ["OFFEN", "ZUSAMMENGEFUEHRT", "NEUE_PERSON", "IGNORIERT"]);

/** Prüfliste unsicherer Zusammenführungen: gleiche Namen sind kein Identitätsbeweis (13.4, Testfall 19.2) */
export const mergeReviewItems = pgTable(
  "merge_review_items",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    importJobId: text("import_job_id").notNull().references(() => importJobs.id),
    mentionedName: text("mentioned_name").notNull(),
    mentionedEmail: text("mentioned_email"),
    candidatePersonIds: text("candidate_person_ids").array().notNull().default(sql`'{}'::text[]`),
    status: mergeReviewStatusEnum("status").notNull().default("OFFEN"),
    decidedPersonId: text("decided_person_id").references(() => persons.id),
    decidedBy: text("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("merge_review_items_job_idx").on(t.importJobId)],
);

// ---------------------------------------------------------------------------
// Führungsebenen (Briefing 10.2, 11.2–11.4): Unterstützungsaufträge, Ziele, vertrauliche Notizen
// ---------------------------------------------------------------------------

export const supportRequestStatusEnum = pgEnum("support_request_status", ["ANGEFRAGT", "ANGENOMMEN", "ZURUECKGEGEBEN", "ERLEDIGT", "ZURUECKGEZOGEN"]);

/** Begrenzter, konkreter Unterstützungsauftrag an den Principal – operative Fallverantwortung bleibt beim BD (10.2, F13) */
export const supportRequests = pgTable(
  "support_requests",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    requesterUserId: text("requester_user_id").notNull().references(() => users.id),
    addresseeUserId: text("addressee_user_id").notNull().references(() => users.id),
    setupId: text("setup_id").references(() => projectSetups.id),
    accountId: text("account_id").references(() => accounts.id),
    reviewId: text("review_id").references(() => reviews.id),
    task: text("task").notNull(), // z. B. „Sparring zur Gesprächsfrage“
    context: text("context"),
    dueDate: date("due_date"),
    status: supportRequestStatusEnum("status").notNull().default("ANGEFRAGT"),
    responseNote: text("response_note"),
    result: text("result"),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("support_requests_addressee_idx").on(t.addresseeUserId), index("support_requests_setup_idx").on(t.setupId)],
);

export const goalStatusEnum = pgEnum("goal_status", ["ENTWURF", "ZUR_ABSTIMMUNG", "VEREINBART", "GEAENDERT", "BEENDET"]);
/** Rollenfamilien des Verve-Standardrollenkatalogs (hier schon deklariert, weil goal_versions optional darauf zeigt). */
export const roleFamilyEnum = pgEnum("role_family", ["DELIVERY_MANAGEMENT", "AGILE_LEADERSHIP", "BUSINESS_ANALYSE", "SOLUTION_ARCHITEKTUR", "TEST_QS"]);

/** Ziel (11.3) – Kopf; Inhalte liegen versioniert in goal_versions */
export const goals = pgTable(
  "goals",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    title: text("title").notNull(),
    ownerUserId: text("owner_user_id").notNull().references(() => users.id), // Verantwortliche (i. d. R. Principal)
    accountId: text("account_id").references(() => accounts.id), // optionaler Kundenbezug
    status: goalStatusEnum("status").notNull().default("ENTWURF"),
    currentVersionId: text("current_version_id"),
    /** Bestätigende Personen der aktuellen Vereinbarung (CEO + Principal) */
    agreedByUserIds: text("agreed_by_user_ids").array().notNull().default(sql`'{}'::text[]`),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("goals_owner_idx").on(t.ownerUserId)],
);

export const goalVersions = pgTable(
  "goal_versions",
  {
    id: id(),
    goalId: text("goal_id").notNull().references(() => goals.id),
    versionNo: integer("version_no").notNull(),
    desiredOutcome: text("desired_outcome").notNull(),
    scope: text("scope"), // Geltungsbereich
    periodFrom: date("period_from"),
    periodTo: date("period_to"),
    successCriterion: text("success_criterion"), // beobachtbares Kriterium / Messgröße
    baseline: text("baseline"), // Ausgangslage – „unbekannt bleibt unbekannt“
    baselineSourceId: text("baseline_source_id").references(() => sources.id),
    targetValue: text("target_value"), // nur, falls tatsächlich vereinbart; sonst null
    /** Accountziel (Etappe 11): optionales Rollenziel, wenn das Ziel eine Rollenfamilie/Anzahl bei einem Kunden ist.
     *  horizon ist Freitext wie bei Chancen (z. B. „Q4 2027“) – periodFrom/periodTo bleiben echte Kalenderdaten. */
    roleFamily: roleFamilyEnum("role_family"),
    targetHeadcount: integer("target_headcount"),
    horizon: text("horizon"),
    supportNeeded: text("support_needed"),
    prerequisites: text("prerequisites"), // Zeit, Budget, Zugang, Fähigkeiten, Freigaben
    changeNote: text("change_note"), // Grund der Änderung ab Version 2
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("goal_versions_no_uq").on(t.goalId, t.versionNo)],
);

/** Beitrag eines Kunden/Projekte/Vorhabens zu einem Ziel – erwartet und belegt getrennt */
export const goalContributions = pgTable(
  "goal_contributions",
  {
    id: id(),
    goalId: text("goal_id").notNull().references(() => goals.id),
    accountId: text("account_id").references(() => accounts.id),
    setupId: text("setup_id").references(() => projectSetups.id),
    priorityId: text("priority_id").references(() => accountPriorities.id),
    expectedContribution: text("expected_contribution"),
    evidencedContribution: text("evidenced_contribution"),
    evidenceSourceId: text("evidence_source_id").references(() => sources.id),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("goal_contributions_goal_idx").on(t.goalId)],
);

/** Vertrauliche Führungs-/Coachingnotizen (11.4): getrennt gespeichert, nur für den Teilnehmerkreis, nie in breiteren Ansichten */
export const confidentialNotes = pgTable(
  "confidential_notes",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    reviewId: text("review_id").references(() => reviews.id),
    setupId: text("setup_id").references(() => projectSetups.id),
    aboutUserId: text("about_user_id").references(() => users.id), // betroffene Mitarbeitende (optional)
    body: text("body").notNull(),
    audienceUserIds: text("audience_user_ids").array().notNull(), // expliziter Empfängerkreis
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("confidential_notes_review_idx").on(t.reviewId)],
);

// ---------------------------------------------------------------------------
// Bedarfe, Buying Center, Angebote, Aufträge, Startvoraussetzungen (Etappe 5; Briefing 8.3, 9.2, 9.3, 15.2)
// ---------------------------------------------------------------------------

export const opportunityStatusEnum = pgEnum("opportunity_status", [
  "ANTIZIPIERT", // Vermutung aus Beobachtungen – noch nicht vom Kunden ausgesprochen (Etappe 10)
  "IN_KLAERUNG",
  "BESTAETIGT",
  "PROFIL_ANGEBOT_VORGESTELLT",
  "AUSWAHL_BESTELLUNG",
  "BEAUFTRAGT",
  "ZURUECKGESTELLT",
  "BEENDET",
]);
/** Art einer Chance (Etappe 10, E-045): worauf die Arbeit beim Kunden hinausläuft. */
export const chanceKindEnum = pgEnum("chance_kind", ["VERVE_EXPERTE", "FREELANCER_EXPERTE", "AUSSCHREIBUNG"]);

/** Standardrollen-Katalog je Arbeitsraum (Verwaltung → Rollen); Seed aus dem Verve-Katalog. */
export const standardRoles = pgTable(
  "standard_roles",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    family: roleFamilyEnum("family").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    active: boolean("active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("standard_roles_name_uq").on(t.workspaceId, t.name), index("standard_roles_family_idx").on(t.workspaceId, t.family)],
);

export const decisionRoleEnum = pgEnum("decision_role", [
  "BEDARFSTRAEGER",
  "FACHLICHE_BEWERTUNG",
  "BUDGETVERANTWORTUNG",
  "EINKAUF_VERTRAGSWEG",
  "ZUSAETZLICHE_FREIGABE",
  "UNTERSTUETZER_SPONSOR",
]);
export const offerStatusEnum = pgEnum("offer_status", ["ENTWURF", "GEPRUEFT", "VORGESTELLT", "RUECKMELDUNG_OFFEN", "AKZEPTIERT", "ABGELEHNT", "ZURUECKGEZOGEN"]);
export const orderStatusEnum = pgEnum("order_status", ["IN_VORBEREITUNG", "NACHWEISE_UNVOLLSTAENDIG", "BEAUFTRAGUNG_BESTAETIGT", "BEENDET_STORNIERT"]);
export const engagementStatusEnum = pgEnum("engagement_status", ["GEPLANT", "STARTBEREIT", "GESTARTET", "BEENDET"]);
export const requirementStatusEnum = pgEnum("requirement_status", ["OFFEN", "NACHWEIS_VORGELEGT", "BESTAETIGT", "NICHT_ANWENDBAR"]);

/** Bedarf/Chance (Opportunity): je Projekt mehrere, unabhängige Zustände (F02); Fast-Track ohne vollständiges Projekt (F08) */
export const opportunities = pgTable(
  "opportunities",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    mocoProjectId: integer("moco_project_id"), // Moco-Projekt (beauftragte Chance)
    mocoDealId: integer("moco_deal_id"), // Moco-Lead/Deal (aus dem AM gepusht)
    accountId: text("account_id").notNull().references(() => accounts.id),
    setupId: text("setup_id").notNull().references(() => projectSetups.id),
    /** Kundeninitiative, auf die die Chance einzahlt (Etappe 26) – kein FK, damit die Tabelle unten stehen darf */
    initiativeId: text("initiative_id"),
    title: text("title").notNull(),
    needDescription: text("need_description").notNull(), // Bedarfsbeschreibung in Kundensprache
    trigger: text("trigger"), // konkreter Anlass (Identify Pain), nur dokumentiert
    /** e57: Endkunde laut Vermittler (Freitext, z. B. „großes Versicherungsunternehmen“) */
    endCustomerNote: text("end_customer_note"),
    status: opportunityStatusEnum("status").notNull().default("IN_KLAERUNG"),
    // Wofür (Etappe 10): Art der Chance, Standardrolle, Anzahl, Zeithorizont – alles außer der Art optional
    kind: chanceKindEnum("kind").notNull().default("VERVE_EXPERTE"),
    roleId: text("role_id").references(() => standardRoles.id),
    roleFamily: roleFamilyEnum("role_family"), // wenn nur die Familie bekannt ist (z. B. Ausschreibung)
    headcount: integer("headcount"),
    horizon: text("horizon"), // z. B. „Q1 2027“, „ab Mitte 2027“
    ownerUserId: text("owner_user_id").notNull().references(() => users.id),
    fastTrack: boolean("fast_track").notNull().default(false), // direkte Anfrage (9.4)
    requestedAt: timestamp("requested_at", { withTimezone: true }), // Messstart Fast-Track, manuell gesetzt
    // Bestätigung (9.3): dokumentiert mit Quelle und Zeitpunkt
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    confirmedSourceId: text("confirmed_source_id").references(() => sources.id),
    confirmedNote: text("confirmed_note"),
    // MEDDPICC als optionale Qualifizierungshilfe (9.4) – keine Pflichtfelder, keine erfundenen Werte
    meddpicc: jsonb("meddpicc").$type<Record<string, string>>(),
    signalId: text("signal_id").references(() => signals.id), // hervorgegangen aus Hinweis
    statusReason: text("status_reason"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("opportunities_setup_idx").on(t.setupId), index("opportunities_account_idx").on(t.accountId)],
);

/** Buying Center je Bedarf (8.3): Person oder offene Funktion ohne erfundene Person; eine Person kann mehrere Rollen haben */
export const decisionParticipations = pgTable(
  "decision_participations",
  {
    id: id(),
    opportunityId: text("opportunity_id").notNull().references(() => opportunities.id),
    role: decisionRoleEnum("role").notNull(),
    personId: text("person_id").references(() => persons.id), // null = Funktion bekannt, Person offen
    epistemicStatus: epistemicStatusEnum("epistemic_status").notNull().default("HYPOTHESE"),
    evidenceSourceId: text("evidence_source_id").references(() => sources.id),
    note: text("note"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("decision_participations_opp_idx").on(t.opportunityId)],
);

/** Freigegebene Profilreferenz (15.2): nur Verweis auf ein freigegebenes Profil, kein Kandidatenmanagement */
export const candidateProfileReferences = pgTable(
  "candidate_profile_references",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    label: text("label").notNull(), // z. B. „Profil Senior Testkoordination (freigegeben 09/2026)“
    sourceRef: text("source_ref"), // Ablageort/Referenz, kein Inhalt
    availabilityNote: text("availability_note"),
    approvedBy: text("approved_by").references(() => users.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
);

/** Angebot/Profilvorstellung (9.2): „Vorgestellt“ nur mit manuell bestätigtem Vorstellungsereignis oder Beleg (F09) */
export const offers = pgTable(
  "offers",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    opportunityId: text("opportunity_id").notNull().references(() => opportunities.id),
    title: text("title").notNull(),
    summary: text("summary"), // Inhalt in Kurzform; Kundentext als Artefakt
    artifactVersionId: text("artifact_version_id").references(() => artifactVersions.id),
    profileReferenceIds: text("profile_reference_ids").array().notNull().default(sql`'{}'::text[]`),
    status: offerStatusEnum("status").notNull().default("ENTWURF"),
    versionNo: integer("version_no").notNull().default(1),
    presentedAt: timestamp("presented_at", { withTimezone: true }),
    presentedTo: text("presented_to"), // Personen/Funktionen, denen tatsächlich vorgestellt wurde
    presentedSourceId: text("presented_source_id").references(() => sources.id),
    feedbackNote: text("feedback_note"),
    statusReason: text("status_reason"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("offers_opp_idx").on(t.opportunityId)],
);

/** Auftrag (9.3): „Beauftragung bestätigt“ nur mit prüfbaren Bestell-/Vertragsnachweisen */
export const orders = pgTable(
  "orders",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    opportunityId: text("opportunity_id").notNull().references(() => opportunities.id),
    offerId: text("offer_id").references(() => offers.id),
    orderReference: text("order_reference"), // Bestell-/Vertragsnummer o. ä.
    evidenceSourceId: text("evidence_source_id").references(() => sources.id), // Nachweis als Quelle
    evidenceNote: text("evidence_note"),
    plannedStart: date("planned_start"),
    plannedEnd: date("planned_end"),
    /** Frist für die Verlängerungsentscheidung (z. B. Kündigungsfrist) – Etappe 23; bestimmt den Verlängerungsauslöser */
    renewalDeadline: date("renewal_deadline"),
    /** Operativer Berater im Einsatz (Etappe 26): Verve-Nutzer oder – z. B. Freelancer – nur Name */
    consultantUserId: text("consultant_user_id").references(() => users.id),
    consultantName: text("consultant_name"),
    /** Vertrag/Bestellung (Feedback Pilot): hochgeladenes Dokument und/oder Verweis auf das führende System */
    contractSourceId: text("contract_source_id").references(() => sources.id),
    contractLink: text("contract_link"),
    status: orderStatusEnum("status").notNull().default("IN_VORBEREITUNG"),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    confirmedBy: text("confirmed_by").references(() => users.id),
    engagementStatus: engagementStatusEnum("engagement_status").notNull().default("GEPLANT"),
    startedAt: timestamp("started_at", { withTimezone: true }), // tatsächlich bestätigtes Ereignis, nicht Datum
    statusReason: text("status_reason"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("orders_opp_idx").on(t.opportunityId)],
);

/** Startvoraussetzung je Auftrag/Einsatz (9.3): geltende Anforderung, Nachweis, prüfende Stelle, Status; keine leere Checkliste */
export const startRequirements = pgTable(
  "start_requirements",
  {
    id: id(),
    orderId: text("order_id").notNull().references(() => orders.id),
    requirement: text("requirement").notNull(),
    policyRef: text("policy_ref"), // Bezug zur geltenden Regel (Policyversion), falls freigegeben
    checkedBy: text("checked_by"), // prüfende Stelle (Funktion)
    evidenceSourceId: text("evidence_source_id").references(() => sources.id),
    evidenceNote: text("evidence_note"),
    status: requirementStatusEnum("status").notNull().default("OFFEN"),
    confirmedBy: text("confirmed_by").references(() => users.id),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    version: version(),
  },
  (t) => [index("start_requirements_order_idx").on(t.orderId)],
);

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

export const auditEvents = pgTable(
  "audit_events",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    actorUserId: text("actor_user_id").references(() => users.id),
    action: text("action").notNull(), // z. B. setup.created, signal.taken_over
    objectType: text("object_type").notNull(),
    objectId: text("object_id").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    changes: jsonb("changes"), // minimal erforderliche Änderungsinformation, keine Rohquellen
  },
  (t) => [index("audit_events_object_idx").on(t.objectType, t.objectId)],
);

export const stanceEnum = pgEnum("stance", ["UNBEKANNT", "POSITIV", "NEUTRAL", "KRITISCH"]);
export const influenceEnum = pgEnum("influence", ["UNBEKANNT", "HOCH", "MITTEL", "NIEDRIG"]);

/**
 * Bewertung einer Person im Kontext eines Projekts (an MEDDPICC angelehnt): Rolle in der Entscheidung, Haltung zu Verve,
 * Einfluss. Jede Bewertung ist Hypothese, bis sie mit Quelle bestätigt wird. Sichtbar für BD, Principal und den
 * Beziehungshalter (Kontaktpate) – nicht pauschal für CEO.
 */
export const personAssessments = pgTable(
  "person_assessments",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    personId: text("person_id").notNull().references(() => persons.id),
    setupId: text("setup_id").notNull().references(() => projectSetups.id),
    decisionRole: decisionRoleEnum("decision_role"),
    stance: stanceEnum("stance").notNull().default("UNBEKANNT"),
    influence: influenceEnum("influence").notNull().default("UNBEKANNT"),
    epistemicStatus: epistemicStatusEnum("epistemic_status").notNull().default("HYPOTHESE"),
    note: text("note"),
    sourceId: text("source_id").references(() => sources.id),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [uniqueIndex("person_assessments_uq").on(t.personId, t.setupId)],
);

// ---------------------------------------------------------------------------
// Etappe 8: Assistent (Dialog je Nutzer und Kontext, Vorschlagskarten)
// ---------------------------------------------------------------------------

export const assistantContextEnum = pgEnum("assistant_context", ["GLOBAL", "ACCOUNT", "SETUP"]);

/** Ein Gesprächsfaden je Nutzer und Kontext. Der Verlauf wird bei der ersten Übernahme zur Quelle (INTERVIEW). */
export const assistantThreads = pgTable(
  "assistant_threads",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id),
    contextType: assistantContextEnum("context_type").notNull(),
    contextId: text("context_id"), // accountId oder setupId
    title: text("title").notNull(),
    /** Interview-Modus: der Assistent führt aktiv durch die neun Themen */
    interviewMode: boolean("interview_mode").notNull().default(false),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    sourceId: text("source_id").references(() => sources.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("assistant_threads_user_idx").on(t.userId, t.contextType, t.contextId)],
);

export const assistantMessages = pgTable(
  "assistant_messages",
  {
    id: id(),
    threadId: text("thread_id").notNull().references(() => assistantThreads.id),
    seq: integer("seq").notNull(),
    role: text("role").notNull(), // NUTZER | ASSISTENT | SYSTEM
    text: text("text").notNull(),
    /** Vorschlagskarten des Assistenten: AssistantCard[] (Typ, Felder, Status, Ergebnis) */
    cards: jsonb("cards").notNull().default(sql`'[]'::jsonb`),
    /** Fehlende Informationen, nach denen gefragt wurde */
    missing: jsonb("missing").notNull().default(sql`'[]'::jsonb`),
    aiJobId: text("ai_job_id").references(() => aiJobs.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("assistant_messages_seq_uq").on(t.threadId, t.seq)],
);

// ---------------------------------------------------------------------------
// Etappe 9: Strategiefaden je Projekt – versionierte Hypothese (E-044)
// ---------------------------------------------------------------------------

export const strategyThreads = pgTable(
  "strategy_threads",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    setupId: text("setup_id").notNull().references(() => projectSetups.id),
    versionNo: integer("version_no").notNull(),
    summary: text("summary").notNull(),
    nextStep: text("next_step").notNull(),
    /** Züge: {title, why, ownerRole, evidenceQuote, done?} */
    moves: jsonb("moves").notNull().default([]),
    /** Risiken: {text, evidenceQuote} */
    risks: jsonb("risks").notNull().default([]),
    openQuestions: jsonb("open_questions").notNull().default([]),
    /** Textfassung der Lageanalyse zum Zeitpunkt der Fassung (Nachvollziehbarkeit) */
    basis: text("basis").notNull(),
    /** Stufe der Analyse zum Zeitpunkt der Fassung */
    stage: text("stage").notNull(),
    note: text("note"),
    aiJobId: text("ai_job_id").references(() => aiJobs.id),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("strategy_threads_version_uq").on(t.setupId, t.versionNo), index("strategy_threads_setup_idx").on(t.setupId)],
);

/**
 * Persönlicher KI-Berater je Chance (Etappe 15): analog zum Strategiefaden (Etappe 9), aber je Bedarf statt je
 * Projekt – der nächste Schritt, um genau diese Chance zur Konvertierung zu bewegen. Versioniert, nie überschrieben.
 */
export const opportunityAdvice = pgTable(
  "opportunity_advice",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    opportunityId: text("opportunity_id").notNull().references(() => opportunities.id),
    versionNo: integer("version_no").notNull(),
    summary: text("summary").notNull(),
    nextStep: text("next_step").notNull(),
    /** Züge: {title, why, ownerRole, evidenceQuote, done?} */
    moves: jsonb("moves").notNull().default([]),
    /** Risiken: {text, evidenceQuote} */
    risks: jsonb("risks").notNull().default([]),
    openQuestions: jsonb("open_questions").notNull().default([]),
    /** Textfassung der Chancen-Lage zum Zeitpunkt der Fassung (Nachvollziehbarkeit) */
    basis: text("basis").notNull(),
    /** Status der Chance zum Zeitpunkt der Fassung */
    status: text("status").notNull(),
    note: text("note"),
    aiJobId: text("ai_job_id").references(() => aiJobs.id),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("opportunity_advice_version_uq").on(t.opportunityId, t.versionNo), index("opportunity_advice_opportunity_idx").on(t.opportunityId)],
);

/**
 * Buying-Center-Berater je Chance (Etappe 17, Kontaktpaten-/BD-Wunsch „Assistent, der die Rollen durchgeht, berät und
 * Hinweise zum Lückenfüllen gibt"): analog zum Chancen-Berater (Etappe 15) eine versionierte Fassung – geht die
 * sechs Entscheidungsrollen (decision_role) durch und gibt je Lücke einen Hinweis. Die KI schlägt nur mit
 * Textstelle vor; gespeichert wird erst durch den Menschen. Status je Rolle wird nicht hier gespeichert, sondern
 * bei jedem Aufruf aus dem Buying Center (decision_participations) berechnet – kein zweiter Datenbestand.
 */
export const buyingCenterAdvice = pgTable(
  "buying_center_advice",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    opportunityId: text("opportunity_id").notNull().references(() => opportunities.id),
    versionNo: integer("version_no").notNull(),
    summary: text("summary").notNull(),
    /** je Rolle mit Inhalt: {role, hint, proposedPersonName?, evidenceQuote?} */
    roles: jsonb("roles").notNull().default([]),
    openQuestions: jsonb("open_questions").notNull().default([]),
    /** Textfassung von Chancen-Lage und Buying-Center-Stand zum Zeitpunkt der Fassung (Nachvollziehbarkeit) */
    basis: text("basis").notNull(),
    /** Status der Chance zum Zeitpunkt der Fassung */
    status: text("status").notNull(),
    note: text("note"),
    aiJobId: text("ai_job_id").references(() => aiJobs.id),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("buying_center_advice_version_uq").on(t.opportunityId, t.versionNo), index("buying_center_advice_opportunity_idx").on(t.opportunityId)],
);

/**
 * Öffentliche Unternehmensrecherche je Kunde (Etappe 16): eng begrenzte Ausnahme von „die KI recherchiert nicht
 * im Internet“ – ausschließlich öffentliche Firmendaten (Branche, Sitz, Größenordnung, Rechtsform), NIE benannte
 * Einzelpersonen. Fixture-Anbieter analog zur Microsoft-Graph-Integration (Etappe 3B): Struktur und Begrenzung
 * stehen, ein echter Web-Suchdienst ist bewusst nicht angebunden. Nur die jeweils letzte Fassung je Kunde – kein
 * Verlauf nötig, es handelt sich um Anzeigedaten, keine geprüften Vorschläge in den Domänenobjekten.
 */
export const companyResearch = pgTable(
  "company_research",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    accountId: text("account_id").notNull().references(() => accounts.id),
    companyName: text("company_name").notNull(),
    /** Öffentliche Einzelangaben: {label, value, sourceLabel, sourceUrl, asOf} */
    facts: jsonb("facts").notNull().default([]),
    note: text("note").notNull(),
    fixtureMode: boolean("fixture_mode").notNull().default(true),
    fetchedBy: text("fetched_by").notNull().references(() => users.id),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("company_research_account_uq").on(t.accountId)],
);

// ---------------------------------------------------------------------------
// Vorgehensmuster / Playbooks (Etappe 20): Standard-Vorgehen als Gerüst, nie als Pflichtschleuse.
// Ein Muster besteht aus Schritten; ein Lauf wendet es auf einen Kunden (über ein Projekt) oder eine Chance an.
// Laufschritte sind eine Momentaufnahme der Musterschritte – spätere Änderungen am Muster verändern
// laufende Vorgehen nicht. Jeder aktive Schritt ist eine normale Aktion (Meine Arbeit, Weekly).
// ---------------------------------------------------------------------------

export const playbookScopeEnum = pgEnum("playbook_scope", ["ACCOUNT", "SETUP", "OPPORTUNITY"]);
export const playbookRunStatusEnum = pgEnum("playbook_run_status", ["AKTIV", "ABGESCHLOSSEN", "ZURUECKGESTELLT"]);
export const playbookStepStatusEnum = pgEnum("playbook_step_status", ["WARTET", "OFFEN", "ERLEDIGT", "UEBERSPRUNGEN"]);

export const playbooks = pgTable(
  "playbooks",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    code: text("code").notNull(), // stabil, z. B. ALTKUNDEN_REAKTIVIERUNG; eigene Muster: EIGEN_<id>
    name: text("name").notNull(),
    description: text("description"),
    scope: playbookScopeEnum("scope").notNull(),
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by").references(() => users.id), // null = Standardmuster
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [uniqueIndex("playbooks_code_uq").on(t.workspaceId, t.code)],
);

export const playbookSteps = pgTable(
  "playbook_steps",
  {
    id: id(),
    playbookId: text("playbook_id").notNull().references(() => playbooks.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    title: text("title").notNull(),
    goal: text("goal"), // Wozu dient der Schritt?
    meddpicc: text("meddpicc"), // Bezug, z. B. "Metrics, Champion"
    suggestedAction: text("suggested_action"), // Was konkret tun?
    doneCriterion: text("done_criterion"), // Woran erkennt man, dass der Schritt erledigt ist?
    dueInDays: integer("due_in_days"), // Richtwert ab Aktivierung des Schritts
    /** Wer übernimmt den Schritt: VERANTWORTLICH (i. d. R. BD) oder SALES_OPS (Vorbereitung) – Etappe 22 */
    assignee: text("assignee").notNull().default("VERANTWORTLICH"),
    createdAt: createdAt(),
  },
  (t) => [index("playbook_steps_playbook_idx").on(t.playbookId)],
);

export const playbookRuns = pgTable(
  "playbook_runs",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    playbookId: text("playbook_id").notNull().references(() => playbooks.id),
    playbookName: text("playbook_name").notNull(), // Momentaufnahme
    accountId: text("account_id").notNull().references(() => accounts.id),
    setupId: text("setup_id").notNull().references(() => projectSetups.id),
    opportunityId: text("opportunity_id").references((): AnyPgColumn => opportunities.id),
    ownerUserId: text("owner_user_id").notNull().references(() => users.id),
    /** Sales Operations für die Vorbereitungsschritte (optional) */
    salesOpsUserId: text("sales_ops_user_id").references(() => users.id),
    status: playbookRunStatusEnum("status").notNull().default("AKTIV"),
    closedReason: text("closed_reason"),
    startedBy: text("started_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("playbook_runs_account_idx").on(t.accountId), index("playbook_runs_setup_idx").on(t.setupId)],
);

export const playbookRunSteps = pgTable(
  "playbook_run_steps",
  {
    id: id(),
    runId: text("run_id").notNull().references(() => playbookRuns.id, { onDelete: "cascade" }),
    stepId: text("step_id"), // Herkunft (kein FK: Musterschritt darf später gelöscht werden)
    position: integer("position").notNull(),
    title: text("title").notNull(),
    goal: text("goal"),
    meddpicc: text("meddpicc"),
    suggestedAction: text("suggested_action"),
    doneCriterion: text("done_criterion"),
    dueInDays: integer("due_in_days"),
    assignee: text("assignee").notNull().default("VERANTWORTLICH"),
    status: playbookStepStatusEnum("status").notNull().default("WARTET"),
    actionId: text("action_id").references(() => actions.id),
    result: text("result"),
    skipReason: text("skip_reason"),
    completedBy: text("completed_by").references(() => users.id),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    /** Schritt-Assistent: Entwürfe (Mail, Gesprächsleitfaden, Metriken, Fragen …) – Vorschläge, nie versendet */
    drafts: jsonb("drafts"),
    draftsNote: text("drafts_note"),
    draftsAiJobId: text("drafts_ai_job_id"),
    draftsAt: timestamp("drafts_at", { withTimezone: true }),
  },
  (t) => [index("playbook_run_steps_run_idx").on(t.runId), index("playbook_run_steps_action_idx").on(t.actionId)],
);

// ---------------------------------------------------------------------------
// Strategischer Fokus & Standardaufgaben (Etappe 21): das Management setzt einen Fokus (zuerst: Wachstum über
// Freelancer). Er wird in alle KI-Agenten eingespeist und erzeugt Standardaufgaben als Vorschläge.
// ---------------------------------------------------------------------------

export const workspaceFocus = pgTable("workspace_focus", {
  workspaceId: text("workspace_id").primaryKey().references(() => workspaces.id),
  focusText: text("focus_text").notNull(),
  /** Ausbaupotenzial: KI-Hinweise, Standardaufgaben und Kennzahlen zum Freelancer-Wachstum */
  freelancerLever: boolean("freelancer_lever").notNull().default(true),
  weeklyQuestion: text("weekly_question"),
  updatedBy: text("updated_by").references(() => users.id),
  updatedAt: updatedAt(),
  version: version(),
});

export const standardTasks = pgTable(
  "standard_tasks",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    /** Eindeutiger Anlass, z. B. fl-check:opp:<id> – verhindert Doppelungen */
    key: text("key").notNull(),
    kind: text("kind").notNull(), // FL_CHECK_CHANCE | FL_AUSWEITUNG | FL_POTENZIAL
    accountId: text("account_id").references(() => accounts.id),
    actionId: text("action_id").references(() => actions.id),
    ownerUserId: text("owner_user_id").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("standard_tasks_key_uq").on(t.workspaceId, t.key), index("standard_tasks_owner_idx").on(t.ownerUserId)],
);

// ---------------------------------------------------------------------------
// Kunden-Health-Check (Etappe 23): „Wie sicher sitzen wir im Sattel?“ – transparente Regeln statt KI-Score.
// Antworten aus dem geführten Interview je Kunde; Verlauf als Momentaufnahmen für den Trend.
// ---------------------------------------------------------------------------

export const accountHealth = pgTable("account_health", {
  accountId: text("account_id").primaryKey().references(() => accounts.id),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
  /** { feedback?: {tone,date,note,at,by}, listing?: {...}, procurement?: {...}, risks?: {...} } */
  answers: jsonb("answers").notNull().default({}),
  updatedBy: text("updated_by").references(() => users.id),
  updatedAt: updatedAt(),
  version: version(),
});

export const accountHealthSnapshots = pgTable(
  "account_health_snapshots",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    accountId: text("account_id").notNull().references(() => accounts.id),
    score: integer("score"), // null = zu wenig Daten
    coverage: integer("coverage").notNull(), // Datenlage in %
    breakdown: jsonb("breakdown").notNull(),
    createdBy: text("created_by").references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("account_health_snapshots_account_idx").on(t.accountId)],
);

// ---------------------------------------------------------------------------
// Kundenagenda und SOS-Protokolle (Etappe 26)
// ---------------------------------------------------------------------------

/** Agenda des Kunden: seine Prioritäten, Schlüssel-Initiativen (optional mit Datum) und Herausforderungen. */
export const accountInitiatives = pgTable(
  "account_initiatives",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    accountId: text("account_id").notNull().references(() => accounts.id),
    kind: text("kind").notNull(), // PRIORITAET | INITIATIVE | HERAUSFORDERUNG
    title: text("title").notNull(),
    description: text("description"),
    dueDate: date("due_date"), // z. B. Vertragsende eines Tools, Go-live
    dueHint: text("due_hint"), // Freitext, wenn kein genaues Datum („Ende 2026“)
    status: text("status").notNull().default("OFFEN"), // OFFEN | ERLEDIGT | VERWORFEN
    sourceId: text("source_id").references(() => sources.id),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("account_initiatives_account_idx").on(t.accountId)],
);

/** SOS-Protokoll: auslaufender Einsatz ohne Anschluss, Kontaktpate kommt nicht weiter, Lage wird eng. */
export const sosReports = pgTable(
  "sos_reports",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    accountId: text("account_id").notNull().references(() => accounts.id),
    setupId: text("setup_id").references(() => projectSetups.id),
    orderId: text("order_id").references(() => orders.id),
    kind: text("kind").notNull(), // EINSATZ_LAEUFT_AUS | ANKER_BLOCKIERT | LAGE_ENG | SONSTIGES
    title: text("title").notNull(),
    situation: text("situation").notNull(),
    need: text("need"), // Was brauchst du? Wer soll helfen?
    urgency: text("urgency").notNull().default("HOCH"), // HOCH | MITTEL
    status: text("status").notNull().default("OFFEN"), // OFFEN | IN_BEARBEITUNG | GELOEST
    ownerUserId: text("owner_user_id").references(() => users.id), // kümmert sich (i. d. R. BD)
    resolution: text("resolution"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    version: version(),
  },
  (t) => [index("sos_reports_account_idx").on(t.accountId)],
);

// ---------------------------------------------------------------------------
// Kollaborationskern (Etappe 27): Vorgänge, Teams, Kommentare, Benachrichtigungen
// ---------------------------------------------------------------------------

/** Team mit eigener Warteschlange (z. B. Sales Operations). */
export const teams = pgTable(
  "teams",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    key: text("key").notNull(), // SALES_OPS | frei
    name: text("name").notNull(),
    description: text("description"),
    /** Arbeitsraumrolle, deren Inhaber automatisch Mitglied sind (z. B. SALES_OPS) */
    implicitRole: text("implicit_role"),
    isActive: boolean("is_active").notNull().default(true),
    mocoUnitId: integer("moco_unit_id"), // Moco-Team (Unit)
    /** e183: fachliche Linie – nur die Leitung eines Linienteams gilt in den Kompetenzen als Teamleitung der Mitglieder */
    isLine: boolean("is_line").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("teams_key_uq").on(t.workspaceId, t.key)],
);

export const teamMembers = pgTable(
  "team_members",
  {
    id: id(),
    teamId: text("team_id").notNull().references(() => teams.id),
    userId: text("user_id").notNull().references(() => users.id),
    role: text("role").notNull().default("MITGLIED"), // LEITUNG | MITGLIED
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("team_members_uq").on(t.teamId, t.userId)],
);

/** Leistungskatalog: Anfragearten je Team mit Pflichtfeldern, Standardfrist und Checkliste. */
export const serviceTypes = pgTable(
  "service_types",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    teamId: text("team_id").notNull().references(() => teams.id),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    /** [{ key, label, required }] */
    fields: jsonb("fields").notNull().default([]),
    defaultWorkdays: integer("default_workdays").notNull().default(3),
    /** string[] */
    checklist: jsonb("checklist").notNull().default([]),
    reviewRequired: boolean("review_required").notNull().default(true),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("service_types_key_uq").on(t.teamId, t.key)],
);

/**
 * Vorgang: eigene Aufgabe, Anfrage an Person/Team, Prüfung oder Erinnerung – an Kunde, Projekt, Chance, SOS oder ohne Bezug.
 * Auftraggeber:in (requester) und Bearbeiter:in (assignee) sind getrennt; Team-Vorgänge warten ohne Bearbeiter:in in der
 * Warteschlange, bis jemand übernimmt.
 */
export const workItems = pgTable(
  "work_items",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    kind: text("kind").notNull().default("AKTION"), // AKTION | ANFRAGE | PRUEFUNG | ERINNERUNG
    subjectType: text("subject_type").notNull().default("OHNE"), // KUNDE | SETUP | CHANCE | SOS | OHNE
    subjectId: text("subject_id"),
    accountId: text("account_id").references(() => accounts.id),
    title: text("title").notNull(),
    description: text("description"),
    requesterUserId: text("requester_user_id").notNull().references(() => users.id),
    assigneeUserId: text("assignee_user_id").references(() => users.id),
    teamId: text("team_id").references(() => teams.id),
    serviceTypeId: text("service_type_id").references(() => serviceTypes.id),
    /** Angaben aus den Pflichtfeldern der Anfrageart */
    fields: jsonb("fields").notNull().default({}),
    priority: text("priority").notNull().default("NORMAL"), // NORMAL | HOCH
    status: text("status").notNull().default("OFFEN"), // ANGEFRAGT | OFFEN | IN_ARBEIT | BLOCKIERT | ZUR_PRUEFUNG | ERLEDIGT | ABGELEHNT | VERWORFEN
    dueDate: date("due_date"),
    slaDueDate: date("sla_due_date"),
    /** [{ text, done }] */
    checklist: jsonb("checklist").notNull().default([]),
    reviewRequired: boolean("review_required").notNull().default(false),
    parentId: text("parent_id").references((): AnyPgColumn => workItems.id),
    blockedById: text("blocked_by_id").references((): AnyPgColumn => workItems.id),
    result: text("result"),
    statusNote: text("status_note"),
    /** Bei Vertretung: ursprünglich vorgesehene Person */
    deputyFor: text("deputy_for").references(() => users.id),
    /** Bei Rückfrage: Status, in den der Vorgang nach der Antwort zurückkehrt (Etappe 28) */
    resumeStatus: text("resume_status"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    version: version(),
  },
  (t) => [
    index("work_items_assignee_idx").on(t.assigneeUserId),
    index("work_items_requester_idx").on(t.requesterUserId),
    index("work_items_team_idx").on(t.teamId),
    index("work_items_subject_idx").on(t.subjectType, t.subjectId),
    index("work_items_account_idx").on(t.accountId),
  ],
);

export const workWatchers = pgTable(
  "work_watchers",
  {
    id: id(),
    workItemId: text("work_item_id").notNull().references(() => workItems.id),
    userId: text("user_id").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("work_watchers_uq").on(t.workItemId, t.userId)],
);

/** Abwesenheit mit Vertretung: neue Zuweisungen und Benachrichtigungen gehen in diesem Zeitraum an die Vertretung. */
export const absences = pgTable(
  "absences",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id),
    fromDate: date("from_date").notNull(),
    toDate: date("to_date").notNull(),
    deputyUserId: text("deputy_user_id").references(() => users.id),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [index("absences_user_idx").on(t.userId)],
);

/** Kommentar am Objekt (Vorgang, Kunde, Projekt, Chance, SOS) mit @-Erwähnungen. */
export const comments = pgTable(
  "comments",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    subjectType: text("subject_type").notNull(), // VORGANG | KUNDE | SETUP | CHANCE | SOS
    subjectId: text("subject_id").notNull(),
    accountId: text("account_id").references(() => accounts.id),
    authorUserId: text("author_user_id").notNull().references(() => users.id),
    body: text("body").notNull(),
    /** userIds */
    mentions: jsonb("mentions").notNull().default([]),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("comments_subject_idx").on(t.subjectType, t.subjectId)],
);

/**
 * Benachrichtigung (Postfach im Tool) – zugleich Outbox für den E-Mail-Versand: emailState PENDING wird vom Versand-
 * prozess abgearbeitet. Inhalte aus Quellen gehen nie in E-Mails, nur Titel und Link.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id),
    kind: text("kind").notNull(), // ZUGEWIESEN | TEAM_EINGANG | ANGENOMMEN | ABGELEHNT | ZUR_PRUEFUNG | ZURUECKGEGEBEN | ERLEDIGT | KOMMENTAR | ERWAEHNT | UEBERFAELLIG | SOS
    title: text("title").notNull(),
    link: text("link").notNull(),
    actorUserId: text("actor_user_id").references(() => users.id),
    /** Doppelungen vermeiden (z. B. überfällig:<id>:<datum>) */
    dedupeKey: text("dedupe_key"),
    readAt: timestamp("read_at", { withTimezone: true }),
    emailState: text("email_state").notNull().default("NONE"), // NONE | PENDING | DIGEST | SENT | FAILED
    emailAttempts: integer("email_attempts").notNull().default(0),
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("notifications_user_idx").on(t.userId, t.readAt), uniqueIndex("notifications_dedupe_uq").on(t.userId, t.dedupeKey), index("notifications_email_idx").on(t.emailState)],
);

/** Kanäle je Ereignisart: { email: { [kind]: boolean }, digest: boolean } */
export const notificationPrefs = pgTable("notification_prefs", {
  userId: text("user_id").primaryKey().references(() => users.id),
  prefs: jsonb("prefs").notNull().default({}),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// Besetzung (Etappe 28, E1): Position, Freelancer-Minimalstamm, Kandidatur, Ereignisse, Texteingang
// ---------------------------------------------------------------------------

/** Ein zu besetzender Platz an einer Chance. Mehrere Plätze = mehrere Positionen (Kopieren). */
export const staffingPositions = pgTable(
  "staffing_positions",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    opportunityId: text("opportunity_id").notNull().references(() => opportunities.id),
    accountId: text("account_id").notNull().references(() => accounts.id),
    setupId: text("setup_id").notNull().references(() => projectSetups.id),
    title: text("title").notNull(),
    /** FREELANCER (Suche, EK, zwei Verträge) oder INTERN (Verve-Kolleg:in; kein EK, VK optional – Moco bleibt führend) */
    resourceKind: text("resource_kind").notNull().default("FREELANCER"),
    roleId: text("role_id").references(() => standardRoles.id),
    tasks: text("tasks"),
    mustHave: text("must_have"),
    niceToHave: text("nice_to_have"),
    location: text("location"),
    language: text("language"),
    desiredStart: date("desired_start"),
    plannedEnd: date("planned_end"),
    endOpen: boolean("end_open").notNull().default(false),
    scopeAmount: integer("scope_amount"),
    scopeUnit: text("scope_unit"), // TAGE_PRO_WOCHE | STUNDEN_PRO_WOCHE | PROZENT
    proposalDue: date("proposal_due"),
    bdUserId: text("bd_user_id").notNull().references(() => users.id),
    status: text("status").notNull().default("ENTWURF"), // ENTWURF | OFFEN | PAUSIERT | BESETZT | ABGEBROCHEN
    statusReason: text("status_reason"),
    holdReviewDate: date("hold_review_date"),
    internalNotes: text("internal_notes"),
    /** Interne Konditionen (Datenklasse „interne Konditionen“): EK-Verhandlungsrahmen, getrennt vom Angebotsrahmen. Unbekannt = null. */
    ekMin: numeric("ek_min", { precision: 10, scale: 2 }),
    ekMax: numeric("ek_max", { precision: 10, scale: 2 }),
    vkMin: numeric("vk_min", { precision: 10, scale: 2 }),
    vkMax: numeric("vk_max", { precision: 10, scale: 2 }),
    currency: text("currency").notNull().default("EUR"),
    rateUnit: text("rate_unit").notNull().default("TAG"), // TAG | STUNDE
    /** Kundenfähiger Ausschreibungsentwurf { title, tasks[], must[], nice[], conditions[], missing[], note, promptVersion } */
    adDraft: jsonb("ad_draft"),
    adStatus: text("ad_status").notNull().default("KEIN"), // KEIN | ENTWURF | FREIGEGEBEN
    adApprovedBy: text("ad_approved_by").references(() => users.id),
    adApprovedAt: timestamp("ad_approved_at", { withTimezone: true }),
    sourceId: text("source_id").references(() => sources.id),
    copiedFromId: text("copied_from_id").references((): AnyPgColumn => staffingPositions.id),
    replacesPositionId: text("replaces_position_id").references((): AnyPgColumn => staffingPositions.id),
    filledCandidacyId: text("filled_candidacy_id"),
    filledAt: timestamp("filled_at", { withTimezone: true }),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("staffing_positions_opp_idx").on(t.opportunityId), index("staffing_positions_account_idx").on(t.accountId), index("staffing_positions_bd_idx").on(t.bdUserId)],
);

/** Freelancer-Minimalstamm: global, getrennt von kundenspezifischen Kandidaturen. Keine Bank-/Ausweis-/Steuerdaten. */
export const freelancers = pgTable(
  "freelancers",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    displayName: text("display_name").notNull(),
    email: text("email"),
    mocoUserId: integer("moco_user_id"), // Moco-User im Team „Freelancer“
    phone: text("phone"),
    company: text("company"),
    skills: text("skills"),
    availabilityNote: text("availability_note"),
    availabilityAsOf: date("availability_as_of"),
    availabilitySource: text("availability_source"),
    externalCvRef: text("external_cv_ref"),
    externalToolRef: text("external_tool_ref"),
    /** Freelancer-Profil (Etappe 51): Stammdaten für Vertrag und Besetzung */
    legalForm: text("legal_form").notNull().default("PERSON"), // PERSON | GESELLSCHAFT
    street: text("street"),
    postalCity: text("postal_city"),
    residence: text("residence"), // Wohnort (für Einsatzort/Reise)
    taxNumber: text("tax_number"),
    representativeName: text("representative_name"),
    representativeRole: text("representative_role"),
    roles: text("roles"),
    industries: text("industries"),
    languages: text("languages"),
    certificates: text("certificates"),
    availableFrom: date("available_from"),
    capacityNote: text("capacity_note"),
    travelNote: text("travel_note"),
    profileLink: text("profile_link"),
    /** Konditionen-Block: nur GF, Sales Operations, Backoffice und verantwortlicher BD; jeder Aufruf wird protokolliert */
    ekRate: numeric("ek_rate", { precision: 10, scale: 2 }),
    ekUnit: text("ek_unit").notNull().default("STUNDE"), // STUNDE | TAG
    paymentTermDays: integer("payment_term_days"),
    invoiceNote: text("invoice_note"),
    mergedIntoId: text("merged_into_id").references((): AnyPgColumn => freelancers.id),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("freelancers_name_idx").on(t.workspaceId, t.displayName)],
);

/** Kandidatur: Freelancer × Position; höchstens eine aktive je Paar. */
export const candidacies = pgTable(
  "candidacies",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    positionId: text("position_id").notNull().references(() => staffingPositions.id),
    freelancerId: text("freelancer_id").references(() => freelancers.id),
    /** interne Besetzung: Verve-Kolleg:in statt Freelancer */
    internalUserId: text("internal_user_id").references(() => users.id),
    /** e104: Strang */
    strandId: text("strand_id").references((): import("drizzle-orm/pg-core").AnyPgColumn => strands.id, { onDelete: "set null" }),
    handlerUserId: text("handler_user_id").notNull().references(() => users.id),
    status: text("status").notNull().default("IDENTIFIZIERT"),
    statusReason: text("status_reason"),
    availableFrom: date("available_from"),
    availableTo: date("available_to"),
    ekRate: numeric("ek_rate", { precision: 10, scale: 2 }),
    ekAsOf: date("ek_as_of"),
    ekNote: text("ek_note"),
    vkRate: numeric("vk_rate", { precision: 10, scale: 2 }),
    rateUnit: text("rate_unit").notNull().default("TAG"),
    currency: text("currency").notNull().default("EUR"),
    originRef: text("origin_ref"),
    notes: text("notes"),
    nextStep: text("next_step"),
    nextStepDue: date("next_step_due"),
    presentationApprovedBy: text("presentation_approved_by").references(() => users.id),
    presentationApprovedAt: timestamp("presentation_approved_at", { withTimezone: true }),
    selectedBy: text("selected_by").references(() => users.id),
    selectedAt: timestamp("selected_at", { withTimezone: true }),
    isActive: boolean("is_active").notNull().default(true),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [
    index("candidacies_position_idx").on(t.positionId),
    index("candidacies_freelancer_idx").on(t.freelancerId),
    uniqueIndex("candidacies_active_uq").on(t.positionId, t.freelancerId).where(sql`is_active = true AND freelancer_id IS NOT NULL`),
    uniqueIndex("candidacies_active_internal_uq").on(t.positionId, t.internalUserId).where(sql`is_active = true AND internal_user_id IS NOT NULL`),
  ],
);

/** Unveränderliche Ereignisse an der Kandidatur: Vorstellung, Interview, Rückmeldung, Absage, Wiederaufnahme, Statuswechsel. */
export const candidacyEvents = pgTable(
  "candidacy_events",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    candidacyId: text("candidacy_id").notNull().references(() => candidacies.id),
    kind: text("kind").notNull(), // VORSTELLUNG | INTERVIEW | RUECKMELDUNG | ABSAGE | WIEDERAUFNAHME | STATUS | AUSWAHL
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    recipientPersonId: text("recipient_person_id").references(() => persons.id),
    recipientText: text("recipient_text"),
    profileRef: text("profile_ref"),
    profileHash: text("profile_hash"),
    summary: text("summary"),
    releaseScope: text("release_scope"),
    releaseConfirmedBy: text("release_confirmed_by"),
    releaseAsOf: date("release_as_of"),
    pricePresented: numeric("price_presented", { precision: 10, scale: 2 }),
    priceUnit: text("price_unit"),
    communicationRef: text("communication_ref"),
    interviewStatus: text("interview_status"), // ANGEFRAGT | GEPLANT | DURCHGEFUEHRT | ABGESAGT
    interviewAt: timestamp("interview_at", { withTimezone: true }),
    participants: text("participants"),
    outcome: text("outcome"),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    reason: text("reason"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("candidacy_events_candidacy_idx").on(t.candidacyId)],
);

/** Texteingang für Besetzungsbedarfe: Quelle + Vorschlag, der vor der Übernahme geprüft wird. */
export const staffingIntakes = pgTable(
  "staffing_intakes",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    opportunityId: text("opportunity_id").notNull().references(() => opportunities.id),
    sourceId: text("source_id").notNull().references(() => sources.id),
    /** { positions: [{ title, tasks, mustHave, niceToHave, location, language, desiredStart, plannedEnd, scopeText, evidenceQuote }], missing: [] , note, promptVersion } */
    proposal: jsonb("proposal").notNull(),
    status: text("status").notNull().default("OFFEN"), // OFFEN | UEBERNOMMEN | VERWORFEN
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [index("staffing_intakes_opp_idx").on(t.opportunityId)],
);

// ---------------------------------------------------------------------------
// Einsatz und Betreuung (Etappe 29, E2): Einsatzakte, Betreuungszuordnung, Perioden, Vertragsunterlagen,
// Beschaffungsprofil, Check-ins, Verlängerungsentscheidung, Hintergrundläufe
// ---------------------------------------------------------------------------

/** Einsatz: entsteht idempotent aus einer bestätigten Auswahl (genau einer je Kandidatur). `orders` bleibt Beleg der Bestellung. */
export const engagements = pgTable(
  "engagements",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    positionId: text("position_id").notNull().references(() => staffingPositions.id),
    candidacyId: text("candidacy_id").notNull().references(() => candidacies.id),
    freelancerId: text("freelancer_id").references(() => freelancers.id),
    internalUserId: text("internal_user_id").references(() => users.id),
    /** e104: Strang (Person × Kunde bzw. Konzern) – Etappe A des Strang-Konzepts */
    strandId: text("strand_id").references((): import("drizzle-orm/pg-core").AnyPgColumn => strands.id, { onDelete: "set null" }),
    opportunityId: text("opportunity_id").notNull().references(() => opportunities.id),
    accountId: text("account_id").notNull().references(() => accounts.id),
    setupId: text("setup_id").notNull().references(() => projectSetups.id),
    orderId: text("order_id").references(() => orders.id),
    /** Aktuelle Bestellnummer des Einsatzes (e44): wird mit jeder bestätigten Verlängerung fortgeschrieben */
    orderReference: text("order_reference"),
    title: text("title").notNull(),
    status: text("status").notNull().default("VORBEREITUNG"), // VORBEREITUNG | GEPLANT | AKTIV | PAUSIERT | ENDET | ABGESCHLOSSEN | ABGEBROCHEN
    statusReason: text("status_reason"),
    reviewDate: date("review_date"),
    plannedStart: date("planned_start"),
    actualStart: date("actual_start"),
    plannedEnd: date("planned_end"),
    actualEnd: date("actual_end"),
    renewalDeadline: date("renewal_deadline"),
    noticeNote: text("notice_note"),
    bdUserId: text("bd_user_id").notNull().references(() => users.id),
    /** Ausnahme vom Beschaffungscheck für „geplant“: Grund, wer, wann */
    procurementException: text("procurement_exception"),
    procurementExceptionBy: text("procurement_exception_by").references(() => users.id),
    procurementExceptionAt: timestamp("procurement_exception_at", { withTimezone: true }),
    externalRef: text("external_ref"), // z. B. Moco-Projekt-Link (nur Referenz)
    mocoProjectId: integer("moco_project_id"),
    mocoContractId: integer("moco_contract_id"),
    /** Verlängerung (Etappe 48): weicht dieser Einsatz von der Projekt-Vorgabe ab? null = Vorgabe des Projekts */
    renewalContactPersonId: text("renewal_contact_person_id").references(() => persons.id, { onDelete: "set null" }),
    orderContactPersonId: text("order_contact_person_id").references(() => persons.id, { onDelete: "set null" }),
    renewalApproach: text("renewal_approach"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [uniqueIndex("engagements_candidacy_uq").on(t.candidacyId), index("engagements_account_idx").on(t.accountId), index("engagements_status_idx").on(t.workspaceId, t.status)],
);

/** Dauerhafte Betreuungszuordnung – unabhängig vom Ticketstatus; höchstens eine primäre je Einsatz/Funktion gleichzeitig. */
export const careAssignments = pgTable(
  "care_assignments",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    engagementId: text("engagement_id").notNull().references(() => engagements.id),
    role: text("role").notNull(), // CUSTOMER_CARE | FREELANCER_CARE
    userId: text("user_id").notNull().references(() => users.id),
    fromDate: date("from_date").notNull(),
    toDate: date("to_date"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    grantedBy: text("granted_by").notNull().references(() => users.id),
    handoverWorkItemId: text("handover_work_item_id").references(() => workItems.id),
    endedReason: text("ended_reason"),
    createdAt: createdAt(),
  },
  (t) => [index("care_assignments_eng_idx").on(t.engagementId), index("care_assignments_user_idx").on(t.userId), uniqueIndex("care_assignments_primary_uq").on(t.engagementId, t.role).where(sql`to_date IS NULL`)],
);

/** Konditions-/Einsatzperiode: Plan vs. bestätigt; Änderungen erzeugen neue Perioden, alte bleiben. */
export const engagementPeriods = pgTable(
  "engagement_periods",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    engagementId: text("engagement_id").notNull().references(() => engagements.id),
    kind: text("kind").notNull().default("PLAN"), // PLAN | BESTAETIGT
    validFrom: date("valid_from").notNull(),
    validTo: date("valid_to"),
    ek: numeric("ek", { precision: 10, scale: 2 }),
    vk: numeric("vk", { precision: 10, scale: 2 }),
    currency: text("currency").notNull().default("EUR"),
    rateUnit: text("rate_unit").notNull().default("TAG"),
    scopeAmount: integer("scope_amount"),
    scopeUnit: text("scope_unit"),
    source: text("source"),
    confirmedBy: text("confirmed_by").references(() => users.id),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    supersededById: text("superseded_by_id").references((): AnyPgColumn => engagementPeriods.id),
    note: text("note"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("engagement_periods_eng_idx").on(t.engagementId)],
);

/** Vertrags-/Beschaffungsunterlage (Partei getrennt vom Dokument); kann mehrere Einsätze betreffen. */
export const contractDocuments = pgTable(
  "contract_documents",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    accountId: text("account_id").notNull().references(() => accounts.id),
    side: text("side").notNull(), // KUNDE | FREELANCER
    docType: text("doc_type").notNull(), // RAHMENVERTRAG | EINZELBEAUFTRAGUNG | BESTELLUNG | NACHTRAG | ANGEBOT | NDA | KUENDIGUNG | SONSTIGES
    title: text("title").notNull(),
    versionLabel: text("version_label"),
    validFrom: date("valid_from"),
    validTo: date("valid_to"),
    signedStatus: text("signed_status").notNull().default("ENTWURF"), // ENTWURF | VERSENDET | UNTERSCHRIEBEN | GEKUENDIGT
    sourceId: text("source_id").references(() => sources.id),
    link: text("link"),
    reference: text("reference"), // Bestell-/Vertragsnummer
    freelancerId: text("freelancer_id").references(() => freelancers.id),
    reviewedBy: text("reviewed_by").references(() => users.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewNote: text("review_note"),
    /** Vorschlag aus dem Dateieingang: { docType, evidence, status } */
    suggestion: jsonb("suggestion"),
    /** Ablage in SharePoint (e45): Laufwerk und Element, damit Status und Spalten nachgeführt werden können */
    spDriveId: text("sp_drive_id"),
    spItemId: text("sp_item_id"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("contract_documents_account_idx").on(t.accountId)],
);

export const engagementDocuments = pgTable(
  "engagement_documents",
  {
    engagementId: text("engagement_id").notNull().references(() => engagements.id),
    documentId: text("document_id").notNull().references(() => contractDocuments.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.engagementId, t.documentId] })],
);

/** Beschaffungsprofil je Kunde: welche Unterlagen (Seite × Typ) vor „geplant“ unterschrieben vorliegen müssen. */
export const procurementProfiles = pgTable("procurement_profiles", {
  accountId: text("account_id").primaryKey().references(() => accounts.id),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
  /** [{ side, docType }] */
  required: jsonb("required").notNull().default([]),
  note: text("note"),
  approvedBy: text("approved_by").references(() => users.id),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  updatedAt: updatedAt(),
  version: version(),
});

/** Check-in (Kunde oder Freelancer) am Einsatz. */
export const checkins = pgTable(
  "checkins",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    engagementId: text("engagement_id").notNull().references(() => engagements.id),
    side: text("side").notNull(), // KUNDE | FREELANCER
    ownerUserId: text("owner_user_id").notNull().references(() => users.id),
    dueDate: date("due_date").notNull(),
    status: text("status").notNull().default("FAELLIG"), // FAELLIG | ANGEFRAGT | GEPLANT | ERLEDIGT | VERSCHOBEN | ABGESAGT
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    heldAt: timestamp("held_at", { withTimezone: true }),
    participants: text("participants"),
    note: text("note"),
    risks: text("risks"),
    openPoints: text("open_points"),
    nextStep: text("next_step"),
    salesHint: text("sales_hint"),
    salesSignalId: text("sales_signal_id").references(() => signals.id),
    ruleKey: text("rule_key"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("checkins_eng_idx").on(t.engagementId), index("checkins_owner_idx").on(t.ownerUserId, t.status), uniqueIndex("checkins_rule_uq").on(t.ruleKey)],
);

/** Verlängerungsentscheidung je Einsatz (kein Einsatzstatus). */
/**
 * Ziele der Principals (Etappe 38, Use Case 7): die Geschäftsführung setzt je Principal und Quartal Köpfe je Kunde,
 * Neukunden und Verlängerungsquote (Prozent). Stichtag ist das Quartalsende. Kein Umsatz.
 */
export const principalTargets = pgTable(
  "principal_targets",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    principalUserId: text("principal_user_id").notNull().references(() => users.id),
    quarter: text("quarter").notNull(), // z. B. 2026-Q4
    metric: text("metric").notNull(), // KOEPFE (je Kunde) | NEUKUNDEN | VERLAENGERUNGSQUOTE
    accountId: text("account_id").references(() => accounts.id), // nur bei KOEPFE
    target: integer("target").notNull(),
    setBy: text("set_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("principal_targets_idx").on(t.principalUserId, t.quarter)],
);

/** Vereinbarungen aus dem Gespräch GF ↔ Principal – jede wird ein Vorgang beim Principal. */
export const principalAgreements = pgTable(
  "principal_agreements",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    principalUserId: text("principal_user_id").notNull().references(() => users.id),
    quarter: text("quarter").notNull(),
    text: text("text").notNull(),
    dueDate: date("due_date"),
    workItemId: text("work_item_id").references(() => workItems.id),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("principal_agreements_idx").on(t.principalUserId, t.quarter)],
);

/** Kundenrunde (Etappe 45): alle zwei Wochen Geschäftsführung mit den Kundenverantwortlichen. Eine Zeile je abgehaltener Runde. */
export const customerRounds = pgTable("customer_rounds", {
  id: id(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
  heldOn: date("held_on").notNull(),
  note: text("note"),
  createdBy: text("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
});

/** Vorbereitung je Kunde: bestätigt und kommentiert vom Kundenverantwortlichen; mit dem Abschluss der Runde festgeschrieben. */
export const roundNotes = pgTable(
  "round_notes",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    accountId: text("account_id").notNull().references(() => accounts.id),
    roundId: text("round_id").references(() => customerRounds.id), // null = Vorbereitung der nächsten Runde
    authorUserId: text("author_user_id").notNull().references(() => users.id),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [index("round_notes_account_idx").on(t.accountId, t.roundId)],
);

export const renewalDecisions = pgTable(
  "renewal_decisions",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    engagementId: text("engagement_id").notNull().references(() => engagements.id),
    triggerDate: date("trigger_date"),
    status: text("status").notNull().default("ZU_KLAEREN"), // ZU_KLAEREN | MOEGLICH | IN_ABSTIMMUNG | ANGEBOTEN | BESTAETIGT | ABGELEHNT | ERLEDIGT
    /** e60: Wiedervorlage für eine mögliche Verlängerung (Stufe MOEGLICH) */
    followUpDate: date("follow_up_date"),
    proposedFrom: date("proposed_from"),
    proposedTo: date("proposed_to"),
    conditionsNote: text("conditions_note"),
    /** Neue Bestellnummer zur Verlängerung (e44), sobald sie vorliegt */
    orderReference: text("order_reference"),
    /** Angebot zur Verlängerung (e48e): Nummer aus Moco und Link auf die Datei in SharePoint */
    offerNumber: text("offer_number"),
    offerLink: text("offer_link"),
    availabilityNote: text("availability_note"),
    commercialOwnerUserId: text("commercial_owner_user_id").references(() => users.id),
    contractFollowUp: text("contract_follow_up"),
    resultPeriodId: text("result_period_id").references(() => engagementPeriods.id),
    decidedBy: text("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [index("renewal_decisions_eng_idx").on(t.engagementId)],
);


// ---------------------------------------------------------------------------
// Moco-Anbindung (Etappe 31): Startimport mit Prüfliste, Sync-Hinweise, Webhook-Ereignisse
// ---------------------------------------------------------------------------

export const mocoImportStatusEnum = pgEnum("moco_import_status", ["ENTWURF", "UEBERNOMMEN", "VERWORFEN"]);

/** Ein Importlauf: Momentaufnahme aus Moco, Vorschläge je Zeile, Entscheidungen der prüfenden Person, Ergebnis. */
/** Moco (Etappe 48): beim Import bewusst übersprungene Objekte – erscheinen in späteren Prüflisten nicht wieder. */
export const mocoIgnores = pgTable(
  "moco_ignores",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    itemKey: text("item_key").notNull(),
    label: text("label").notNull(),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("moco_ignores_uq").on(t.workspaceId, t.itemKey)],
);

export const mocoImports = pgTable("moco_imports", {
  id: id(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
  status: mocoImportStatusEnum("status").notNull().default("ENTWURF"),
  /** Vorschlagsliste (Items mit Vorschlag und Kandidaten) – keine Rohdaten über das Nötige hinaus */
  items: jsonb("items").notNull().$type<unknown[]>(),
  decisions: jsonb("decisions").notNull().default({}).$type<Record<string, unknown>>(),
  result: jsonb("result").$type<Record<string, unknown>>(),
  summary: text("summary"),
  createdBy: text("created_by").notNull().references(() => users.id),
  createdAt: createdAt(),
  appliedAt: timestamp("applied_at", { withTimezone: true }),
});

export const mocoHintStatusEnum = pgEnum("moco_hint_status", ["OFFEN", "UEBERNOMMEN", "VERWORFEN"]);

/** Abweichung zwischen Moco und AM – wird nie still übernommen, sondern mit einem Klick bestätigt oder verworfen. */
export const mocoHints = pgTable(
  "moco_hints",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    subjectType: text("subject_type").notNull(), // ENGAGEMENT | SETUP | USER | PROJECT
    subjectId: text("subject_id"),
    kind: text("kind").notNull(), // ENDE_GEAENDERT | PROJEKT_BEENDET | CONTRACT_INAKTIV | NEUER_CONTRACT | GRUPPE_GEWECHSELT | NUTZER_INAKTIV | NEUES_PROJEKT
    title: text("title").notNull(),
    payload: jsonb("payload").notNull().default({}).$type<Record<string, unknown>>(),
    status: mocoHintStatusEnum("status").notNull().default("OFFEN"),
    dedupeKey: text("dedupe_key").notNull(),
    createdAt: createdAt(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: text("resolved_by").references(() => users.id),
  },
  (t) => [uniqueIndex("moco_hints_dedupe_uq").on(t.dedupeKey), index("moco_hints_subject_idx").on(t.subjectType, t.subjectId, t.status)],
);

/** Eingegangene Webhook-Ereignisse (nur Kopfdaten, keine Nutzlast). */
export const mocoEvents = pgTable("moco_events", {
  id: id(),
  target: text("target").notNull(),
  event: text("event").notNull(),
  mocoId: integer("moco_id"),
  signatureOk: boolean("signature_ok").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  error: text("error"),
});

/** e75: Tagesstände der GF-Kennzahlen für Trends (ein Stand je Tag; der letzte des Tages gilt). */
export const kpiSnapshots = pgTable(
  "kpi_snapshots",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    day: date("day").notNull(),
    values: jsonb("values").$type<Record<string, number | null>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("kpi_snapshots_day_uq").on(t.workspaceId, t.day)],
);

/** Hintergrundläufe (Heartbeat, Ergebnis, Fehler) – sichtbar in der Verwaltung. */
export const jobRuns = pgTable(
  "job_runs",
  {
    id: id(),
    name: text("name").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    ok: boolean("ok"),
    error: text("error"),
    counts: jsonb("counts"),
  },
  (t) => [index("job_runs_name_idx").on(t.name, t.startedAt)],
);

export type Role = (typeof roleEnum.enumValues)[number];
export type PlaybookScope = (typeof playbookScopeEnum.enumValues)[number];
export type PlaybookRunStatus = (typeof playbookRunStatusEnum.enumValues)[number];
export type PlaybookStepStatus = (typeof playbookStepStatusEnum.enumValues)[number];
export type AccessClass = (typeof accessClassEnum.enumValues)[number];
export type SignalStatus = (typeof signalStatusEnum.enumValues)[number];
export type ActionStatus = (typeof actionStatusEnum.enumValues)[number];
export type ActionChannel = (typeof actionChannelEnum.enumValues)[number];
export type HandoverStatus = (typeof handoverStatusEnum.enumValues)[number];
export type SetupStatus = (typeof setupStatusEnum.enumValues)[number];
export type MembershipContribution = (typeof membershipContributionEnum.enumValues)[number];
export type RelationshipState = (typeof relationshipStateEnum.enumValues)[number];
export type AccessStepKind = (typeof accessStepKindEnum.enumValues)[number];
export type AccessPlanStatus = (typeof accessPlanStatusEnum.enumValues)[number];
export type ReviewStatus = (typeof reviewStatusEnum.enumValues)[number];
export type PriorityKind = (typeof priorityKindEnum.enumValues)[number];
export type PriorityStatus = (typeof priorityStatusEnum.enumValues)[number];
export type ArtifactStatus = (typeof artifactStatusEnum.enumValues)[number];
export type ArtifactVariant = (typeof artifactVariantEnum.enumValues)[number];
export type SuggestionStatus = (typeof suggestionStatusEnum.enumValues)[number];
export type PriorityCategory = (typeof priorityCategoryEnum.enumValues)[number];
export type ImportJobStatus = (typeof importJobStatusEnum.enumValues)[number];
export type ImportKind = (typeof importKindEnum.enumValues)[number];
export type SupportRequestStatus = (typeof supportRequestStatusEnum.enumValues)[number];
export type GoalStatus = (typeof goalStatusEnum.enumValues)[number];
export type OpportunityStatus = (typeof opportunityStatusEnum.enumValues)[number];
export type DecisionRole = (typeof decisionRoleEnum.enumValues)[number];
export type OfferStatus = (typeof offerStatusEnum.enumValues)[number];
export type OrderStatus = (typeof orderStatusEnum.enumValues)[number];
export type EngagementStatus = (typeof engagementStatusEnum.enumValues)[number];
export type RequirementStatus = (typeof requirementStatusEnum.enumValues)[number];
export type SourceType = (typeof sourceTypeEnum.enumValues)[number];
export type ExtractStatus = (typeof extractStatusEnum.enumValues)[number];
export type IntakeStatus = (typeof intakeStatusEnum.enumValues)[number];
export type InterviewKind = (typeof interviewKindEnum.enumValues)[number];
export type InterviewStatus = (typeof interviewStatusEnum.enumValues)[number];
export type Stance = (typeof stanceEnum.enumValues)[number];
export type AssistantContext = (typeof assistantContextEnum.enumValues)[number];
export type Influence = (typeof influenceEnum.enumValues)[number];
export type ChanceKind = (typeof chanceKindEnum.enumValues)[number];
export type RoleFamily = (typeof roleFamilyEnum.enumValues)[number];

/**
 * Mail-Eingang (Etappe 49): Weiterleitungen an das Accountmeister-Postfach. Je Nachricht ein Eintrag – verhindert
 * doppelte Auswertung und hält fest, was mit ihr geschah. Bei abgelehnten Nachrichten wird kein Inhalt gespeichert.
 */
export const mailInboxItems = pgTable(
  "mail_inbox_items",
  {
    id: id(),
    workspaceId: text("workspace_id").references(() => workspaces.id),
    messageId: text("message_id").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    /** nur bei bekannten Absendern gesetzt */
    userId: text("user_id").references(() => users.id),
    subject: text("subject"),
    status: text("status").notNull(), // AUSGEWERTET | ABGELEHNT | FEHLER
    reason: text("reason"),
    sourceId: text("source_id").references(() => sources.id, { onDelete: "set null" }),
    cardCount: integer("card_count").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("mail_inbox_items_msg_uq").on(t.messageId), index("mail_inbox_items_received_idx").on(t.receivedAt)],
);

/**
 * Konvertierungsvorgang (Etappe 51): führt eine Chance von der Anfrage bis zum laufenden Einsatz. Je Chance höchstens
 * ein laufender Vorgang. Die Schritte ergeben sich aus dem Stand der Chance, der Positionen, der Unterlagen und den
 * hier gehaltenen Zeitpunkten – es gibt keinen zweiten Status neben dem der Chance.
 */
export const conversions = pgTable(
  "conversions",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    opportunityId: text("opportunity_id").notNull().references(() => opportunities.id),
    /** Ein Vorgang je Position (e43); leer nur, solange an der Chance noch keine Position angelegt ist */
    positionId: text("position_id").references(() => staffingPositions.id, { onDelete: "set null" }),
    status: text("status").notNull().default("LAUFEND"), // LAUFEND | RUHEND | ABGEBROCHEN | ABGESCHLOSSEN
    /** 2 Klärung */
    clarifiedAt: timestamp("clarified_at", { withTimezone: true }),
    /** Freelancer über Vermittler: Prüfhinweis bestätigt */
    intermediaryCheckedAt: timestamp("intermediary_checked_at", { withTimezone: true }),
    intermediaryCheckedBy: text("intermediary_checked_by").references(() => users.id),
    intermediaryCheckNote: text("intermediary_check_note"),
    /** 4 Angebot: Moco-Angebotsnummer (bis zur Moco-Anbindung von Hand), Fassung, Abgabe, Link zur Datei */
    offerNumber: text("offer_number"),
    offerVersion: integer("offer_version").notNull().default(1),
    offerSentAt: timestamp("offer_sent_at", { withTimezone: true }),
    offerLink: text("offer_link"),
    /** Zusage des Kunden (mündlich oder per Mail): wer, wann, was */
    commitAt: timestamp("commit_at", { withTimezone: true }),
    commitNote: text("commit_note"),
    /** 6 Beauftragung */
    orderReference: text("order_reference"),
    orderLink: text("order_link"),
    orderAt: timestamp("order_at", { withTimezone: true }),
    /** Start mit Zusage per Mail vor Eingang der Bestellung (individuell vereinbart) */
    provisionalStart: boolean("provisional_start").notNull().default(false),
    endedReason: text("ended_reason"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [
    uniqueIndex("conversions_running_pos_uq").on(t.positionId).where(sql`status in ('LAUFEND', 'RUHEND') and position_id is not null`),
    uniqueIndex("conversions_running_open_uq").on(t.opportunityId).where(sql`status in ('LAUFEND', 'RUHEND') and position_id is null`),
    index("conversions_opp_idx").on(t.opportunityId),
    index("conversions_ws_idx").on(t.workspaceId, t.status),
  ],
);

/**
 * Übergabe ans Backoffice (Etappe 51): je Ereignis genau eine – vorläufig beauftragt, beauftragt, Bestellung nachgereicht,
 * verlängert, beendet. Der Vorgang hält alle Angaben (Momentaufnahme); die Benachrichtigung ist nur der Hinweis darauf.
 * Quittiert wird mit dem Moco-Projekt, damit die Projektnummer am Einsatz steht und kein doppelter Einsatz entsteht.
 */
export const backofficeHandovers = pgTable(
  "backoffice_handovers",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    engagementId: text("engagement_id").notNull().references(() => engagements.id),
    conversionId: text("conversion_id").references(() => conversions.id, { onDelete: "set null" }),
    kind: text("kind").notNull(), // VORLAEUFIG | BEAUFTRAGT | BESTELLUNG_NACHGEREICHT | VERLAENGERT | KONDITIONEN | BEENDET
    /** Momentaufnahme der Pflichtangaben (ohne Dateien; Links zeigen auf die Unterlagen) */
    payload: jsonb("payload").notNull().default({}).$type<Record<string, unknown>>(),
    status: text("status").notNull().default("OFFEN"), // OFFEN | QUITTIERT | ZURUECKGEZOGEN
    mocoProjectId: integer("moco_project_id"),
    ackNote: text("ack_note"),
    ackBy: text("ack_by").references(() => users.id),
    ackAt: timestamp("ack_at", { withTimezone: true }),
    remindedAt: timestamp("reminded_at", { withTimezone: true }),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("backoffice_handovers_status_idx").on(t.workspaceId, t.status), index("backoffice_handovers_eng_idx").on(t.engagementId)],
);

/**
 * Auftragseingang (e67, Konzept Offer-to-Order v2): ein Vorgang „Angebot → Bestellung“ je Person. Entsteht nur durch einen
 * Upload (oder ein Angebot ohne Dokument) im Assignmentmanager; daraus schreibt die App Chance, Angebot, Auftrag und Einsatz
 * fort. Moco und SharePoint werden als Soll-Zustand je System geführt (zunächst Probelauf: geplant, nicht geschrieben).
 */
export const orderCases = pgTable(
  "order_cases",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    /** Vorgangsnummer, z. B. VG-2026-0007 */
    number: text("number").notNull(),
    channel: text("channel").notNull().default("DIREKT"), // DIREKT | VERMITTLER
    status: text("status").notNull().default("ENTWURF"), // ENTWURF | ANGEBOT_VERSENDET | BEAUFTRAGT | ABGESAGT | STORNIERT
    /** Vertragspartner: Direktkunde bzw. Vermittler */
    partnerAccountId: text("partner_account_id").references(() => accounts.id),
    /** Endkunde (beim Vermittler oft erst später bekannt) */
    endCustomerAccountId: text("end_customer_account_id").references(() => accounts.id),
    endCustomerHint: text("end_customer_hint"),
    personName: text("person_name"),
    freelancerId: text("freelancer_id").references(() => freelancers.id),
    internalUserId: text("internal_user_id").references(() => users.id),
    role: text("role"),
    startDate: date("start_date"),
    endDate: date("end_date"),
    dailyRate: numeric("daily_rate", { precision: 10, scale: 2 }),
    /** e95e: Personentage, auch halbe (z. B. 260 Stunden = 32,5 Tage) */
    days: numeric("days", { precision: 8, scale: 2, mode: "number" }),
    /** e111: Reisekosten-Budget der Bestellung in Euro (Pauschale, nicht Tage × Satz) */
    travelBudget: numeric("travel_budget", { precision: 12, scale: 2, mode: "number" }),
    offerNumber: text("offer_number"),
    brokerRef: text("broker_ref"),
    orderNumber: text("order_number"),
    /** e74: Position in einer Sammelbestellung (0 = ganze Bestellung) – mehrere Vorgänge teilen dieselbe Bestellnummer */
    orderPosition: integer("order_position").notNull().default(0),
    /** Bestellung verlängert einen laufenden Einsatz statt einen neuen anzulegen */
    isRenewal: boolean("is_renewal").notNull().default(false),
    opportunityId: text("opportunity_id").references(() => opportunities.id),
    offerId: text("offer_id").references(() => offers.id),
    orderId: text("order_id").references(() => orders.id),
    engagementId: text("engagement_id").references(() => engagements.id),
    /** e104: Strang */
    strandId: text("strand_id").references((): import("drizzle-orm/pg-core").AnyPgColumn => strands.id, { onDelete: "set null" }),
    /** Leseergebnis der letzten Datei (Feld → { value, evidence }) */
    parsed: jsonb("parsed").$type<Record<string, unknown>>(),
    /** Soll-Zustand je System: { moco: { state, steps[] }, sharepoint: { state, note } } */
    systems: jsonb("systems").$type<Record<string, unknown>>(),
    statusReason: text("status_reason"),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [
    uniqueIndex("order_cases_number_uq").on(t.workspaceId, t.number),
    // R7: dieselbe Bestellung desselben Vertragspartners nur einmal
    uniqueIndex("order_cases_order_uq").on(t.workspaceId, t.partnerAccountId, t.orderNumber, t.orderPosition).where(sql`order_number IS NOT NULL AND status NOT IN ('STORNIERT', 'ENTWURF', 'ABGESAGT')`),
    index("order_cases_status_idx").on(t.workspaceId, t.status),
  ],
);

/** Dateien eines Vorgangs (Angebot, Bestellung, Mail als Beleg); die Unterlage selbst ist eine contract_document. */
export const orderCaseDocuments = pgTable(
  "order_case_documents",
  {
    caseId: text("case_id").notNull().references(() => orderCases.id),
    documentId: text("document_id").notNull().references(() => contractDocuments.id),
    kind: text("kind").notNull(), // ANGEBOT | BESTELLUNG | SONSTIGES
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.caseId, t.documentId] })],
);

/**
 * e89: KI-Vorschläge zur Kundenentwicklung mit ihrem Schicksal. Ein Principal oder die Geschäftsführung stößt für
 * einen Kunden oder einen BD Vorschläge an (batchId), prüft sie und weist sie als Aufgabe zu oder verwirft sie mit
 * Grund. Aus zugewiesen/verworfen und dem Ausgang der Aufgabe entsteht die Erfahrung, die der nächste Vorschlag mitbekommt.
 */
export const aiMoves = pgTable(
  "ai_moves",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    batchId: text("batch_id").notNull(),
    origin: text("origin").notNull(), // KUNDE | BD
    accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
    setupId: text("setup_id").references(() => projectSetups.id, { onDelete: "set null" }),
    forUserId: text("for_user_id").references(() => users.id),
    category: text("category").notNull(),
    title: text("title").notNull(),
    why: text("why").notNull().default(""),
    evidence: text("evidence").notNull().default(""),
    dueDate: date("due_date"),
    status: text("status").notNull().default("OFFEN"), // OFFEN | ZUGEWIESEN | VERWORFEN
    rejectReason: text("reject_reason"),
    edited: boolean("edited").notNull().default(false),
    actionId: text("action_id").references(() => actions.id, { onDelete: "set null" }),
    source: text("source").notNull().default("REGEL"), // KI | REGEL
    aiJobId: text("ai_job_id"),
    createdBy: text("created_by").notNull().references(() => users.id),
    decidedBy: text("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("ai_moves_ws_status_idx").on(t.workspaceId, t.status), index("ai_moves_account_idx").on(t.accountId)],
);

/**
 * e90: Wochenfragen – die Anwendung fragt je Person höchstens drei Dinge, die im Lagebild der Kunden fehlen oder veraltet
 * sind. Jede Frage nennt ihren Grund; Antworten fließen in die Kundenentwicklung. Teilnahme (beantwortet, übersprungen,
 * offen) ist für die Geschäftsführung auswertbar – das steht auch an der Fragenkarte.
 */
export const knowledgeAsks = pgTable(
  "knowledge_asks",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    weekStart: date("week_start").notNull(),
    userId: text("user_id").notNull().references(() => users.id),
    accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
    /** Art der Lücke und Gegenstand – zusammen der Schlüssel, um nicht dieselbe Frage zu wiederholen */
    kind: text("kind").notNull(),
    subjectId: text("subject_id").notNull(),
    question: text("question").notNull(),
    why: text("why").notNull().default(""),
    choices: jsonb("choices").$type<string[]>().notNull().default([]),
    link: text("link"),
    status: text("status").notNull().default("OFFEN"), // OFFEN | BEANTWORTET | UEBERSPRUNGEN
    answer: text("answer"),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    remindedAt: timestamp("reminded_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("knowledge_asks_uq").on(t.weekStart, t.userId, t.kind, t.subjectId), index("knowledge_asks_user_idx").on(t.userId, t.status), index("knowledge_asks_account_idx").on(t.accountId)],
);

/**
 * e92: Timesheets – genau ein Vorgang je Einsatz und Abrechnungsmonat. Der Berater (bzw. das Backoffice für Freelancer)
 * lädt hoch, die Anwendung liest Tage und Stunden, der Hochladende bestätigt die Summe, dann geht das Original nach
 * SharePoint. Ein zweiter Upload ist eine neue Fassung desselben Vorgangs (frühere Fassungen in `versions`).
 * Abrechnung (Rechnung bzw. Gutschriftverfahren, bei Freelancern Zahlungsanweisung) hakt das Backoffice ab. Stufe 1 bucht nicht in Moco.
 */
export const timesheets = pgTable(
  "timesheets",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    engagementId: text("engagement_id").notNull().references(() => engagements.id, { onDelete: "cascade" }),
    /** Abrechnungsmonat JJJJ-MM */
    month: text("month").notNull(),
    status: text("status").notNull().default("HOCHGELADEN"), // HOCHGELADEN | BESTAETIGT | KLAERUNG
    versionNo: integer("version_no").notNull().default(1),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sha256: text("sha256").notNull(),
    storagePath: text("storage_path"),
    /** gelesene Tageswerte [{date, hours, approved, note}] */
    entries: jsonb("entries").$type<{ date: string; hours: number; approved: boolean | null; note: string }[]>().notNull().default([]),
    readHours: numeric("read_hours", { precision: 8, scale: 2 }),
    statedHours: numeric("stated_hours", { precision: 8, scale: 2 }),
    orderNumbers: text("order_numbers").array().notNull().default([]),
    /** Hinweise der Prüfung [{level, text}] */
    checks: jsonb("checks").$type<{ level: "warn" | "info"; text: string }[]>().notNull().default([]),
    readSource: text("read_source").notNull().default("REGEL"), // REGEL | KI | KEINE
    confirmedHours: numeric("confirmed_hours", { precision: 8, scale: 2 }),
    /** Freigabe des Kunden laut Hochladendem bzw. Prüfung */
    customerApproved: boolean("customer_approved"),
    confirmedBy: text("confirmed_by").references(() => users.id),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    clarifyNote: text("clarify_note"),
    spWebUrl: text("sp_web_url"),
    spDriveId: text("sp_drive_id"),
    spItemId: text("sp_item_id"),
    spFileName: text("sp_file_name"),
    spError: text("sp_error"),
    /** Rechnung geschrieben bzw. (Gutschriftverfahren) Gutschrift erhalten */
    billedAt: timestamp("billed_at", { withTimezone: true }),
    billedBy: text("billed_by").references(() => users.id),
    /** e113: aus Moco erkannt – Rechnung (ID und Nummer) bzw. „Stunden in Moco abgerechnet“ */
    billedMocoInvoiceId: integer("billed_moco_invoice_id"),
    billedRef: text("billed_ref"),
    /** e189: Stand der verknüpften Moco-Rechnung (created | sent | overdue | partially_paid | paid), täglich nachgezogen */
    billedInvoiceStatus: text("billed_invoice_status"),
    /** e189: Tag, an dem der Abgleich die Rechnung zum ersten Mal als versendet gesehen hat (Moco nennt kein Versanddatum) */
    billedSentAt: timestamp("billed_sent_at", { withTimezone: true }),
    /** e189: Zahlungseingang laut Moco (Zahlungsdatum, sonst der Tag, an dem „bezahlt“ gesehen wurde) */
    billedPaidAt: timestamp("billed_paid_at", { withTimezone: true }),
    /** e189: Gutschriftverfahren – Timesheet im Kundenportal eingereicht („Gutschrift ausgelöst“), setzt das Backoffice */
    creditRequestedAt: timestamp("credit_requested_at", { withTimezone: true }),
    creditRequestedBy: text("credit_requested_by").references(() => users.id),
    /** Freelancer-Rechnung gegen das Timesheet geprüft und zur Zahlung angewiesen */
    payoutAt: timestamp("payout_at", { withTimezone: true }),
    payoutBy: text("payout_by").references(() => users.id),
    versions: jsonb("versions").$type<{ versionNo: number; fileName: string; storagePath: string | null; uploadedAt: string; uploadedBy: string; hours: string | null; spWebUrl: string | null }[]>().notNull().default([]),
    /** e93: Moco-Buchung – GEBUCHT | VORHANDEN (stand schon in Moco) | KONFLIKT | FEHLER; null = nicht gebucht */
    mocoState: text("moco_state"),
    /** von hier angelegte Moco-Zeiteinträge – nur diese werden beim Umbuchen gelöscht */
    mocoActivities: jsonb("moco_activities").$type<{ id: number; date: string; hours: number }[]>().notNull().default([]),
    mocoHours: numeric("moco_hours", { precision: 8, scale: 2 }),
    mocoBookedAt: timestamp("moco_booked_at", { withTimezone: true }),
    mocoError: text("moco_error"),
    /** Auswahl, wenn das Moco-Projekt mehrere Leistungen hat */
    mocoTasks: jsonb("moco_tasks").$type<{ id: number; name: string }[]>(),
    uploadedBy: text("uploaded_by").notNull().references(() => users.id),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (t) => [uniqueIndex("timesheets_eng_month_uq").on(t.engagementId, t.month), index("timesheets_ws_month_idx").on(t.workspaceId, t.month)],
);

/**
 * e181: Offene Rechnungen laut Moco – der letzte Abruf je Arbeitsraum (täglich und auf Knopfdruck). Nur gelesen; Moco führt.
 * Sichtbar für Backoffice und Geschäftsführung (Kennzahl „Ausstehende Forderungen“).
 */
export const receivablesSnapshots = pgTable("receivables_snapshots", {
  workspaceId: text("workspace_id").primaryKey().references(() => workspaces.id),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  ok: boolean("ok").notNull().default(true),
  note: text("note"),
  invoices: jsonb("invoices").$type<{ id: number; identifier: string; title: string; date: string; dueDate: string | null; status: string; gross: number; paid: number; customerId: number | null; projectId: number | null; currency: string | null }[]>().notNull().default([]),
});

/** e93: Stunden je Einsatz und Monat laut Moco (Tagesabgleich) – Vergleich mit dem Timesheet. */
export const mocoHours = pgTable(
  "moco_hours",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    engagementId: text("engagement_id").notNull().references(() => engagements.id, { onDelete: "cascade" }),
    month: text("month").notNull(),
    hours: numeric("hours", { precision: 8, scale: 2 }).notNull(),
    entries: integer("entries").notNull().default(0),
    /** e113: davon in Moco schon abgerechnet (Zeiteintrag „billed“) */
    billedEntries: integer("billed_entries").notNull().default(0),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("moco_hours_eng_month_uq").on(t.engagementId, t.month)],
);

/** e93: Rückmeldungen aus dem Pilot (Timesheets und Moco-Buchung). */
export const timesheetFeedback = pgTable(
  "timesheet_feedback",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    timesheetId: text("timesheet_id").references(() => timesheets.id, { onDelete: "set null" }),
    userId: text("user_id").notNull().references(() => users.id),
    verdict: text("verdict").notNull(), // PASST | FEHLER | IDEE
    note: text("note").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    handledAt: timestamp("handled_at", { withTimezone: true }),
    handledBy: text("handled_by").references(() => users.id),
  },
  (t) => [index("timesheet_feedback_ws_idx").on(t.workspaceId, t.createdAt)],
);

/** e95: Timesheet hochgeladen, Einsatz noch nicht gewählt – die Anwendung schlägt den Einsatz vor und fragt, wenn es nicht eindeutig ist. */
export const timesheetUploads = pgTable(
  "timesheet_uploads",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id),
    fileName: text("file_name").notNull(),
    storagePath: text("storage_path").notNull(),
    sha256: text("sha256").notNull(),
    month: text("month").notNull(),
    candidates: jsonb("candidates").$type<{ engagementId: string; label: string; score: number; reasons: string[] }[]>().notNull().default([]),
    createdAt: createdAt(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    /** e95c: geparkt – der passende Einsatz fehlt in der Anwendung; das Backoffice ordnet zu, sobald er angelegt ist */
    parkedAt: timestamp("parked_at", { withTimezone: true }),
    note: text("note"),
  },
  (t) => [index("timesheet_uploads_user_idx").on(t.userId, t.createdAt)],
);

/**
 * e104 (Etappe A des Strang-Konzepts): ein Strang = alles, was eine Person (intern oder Freelancer) bei einem Kunden
 * bzw. dessen Konzern tut – Vormerkung, Vorstellung, Bestellung, Einsatz, Folgebestellungen. Die bestehenden Tabellen
 * bleiben die Abschnitte und zeigen über strand_id auf ihren Strang. Zwei Stränge derselben Person im selben Konzern
 * gibt es nur für bewusst bestätigte parallele Einsätze.
 */
export const strands = pgTable(
  "strands",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    /** oberster Kunde des Konzerns (parent_account_id bis nach oben) */
    groupAccountId: text("group_account_id").notNull().references(() => accounts.id),
    freelancerId: text("freelancer_id").references(() => freelancers.id),
    internalUserId: text("internal_user_id").references(() => users.id),
    /** bewusst paralleler zweiter Strang (sonst null) */
    parallelNote: text("parallel_note"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("strands_person_idx").on(t.workspaceId, t.groupAccountId, t.freelancerId, t.internalUserId)],
);

/**
 * e114: Ratecard – Level, Stufe und Sätze. Sichtbar für Sales Operations, Backoffice, Geschäftsführung und
 * Teamleitungen; „Satz/h“ und „max. Zielgehalt“ nur Geschäftsführung und Teamleitungen. Pflege der Tabelle: GF.
 */
export const rateCardLevels = pgTable(
  "rate_card_levels",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    code: text("code").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    title: text("title").notNull(),
    baseHourly: numeric("base_hourly", { precision: 10, scale: 2, mode: "number" }),
    dayRate: numeric("day_rate", { precision: 10, scale: 2, mode: "number" }),
    hourlyRate: numeric("hourly_rate", { precision: 10, scale: 2, mode: "number" }),
    maxSalary: numeric("max_salary", { precision: 12, scale: 2, mode: "number" }),
    updatedBy: text("updated_by").references(() => users.id),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("rate_card_levels_ws_code_uq").on(t.workspaceId, t.code)],
);

/** e114: Ratecard-Level je interner Person – gepflegt von der Teamleitung (Teammitglieder) bzw. der GF; nie von der Person selbst. */
export const userRateLevels = pgTable("user_rate_levels", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
  levelCode: text("level_code").notNull(),
  setBy: text("set_by").references(() => users.id),
  setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * e117: Geleisteter Netto-Umsatz je interner Person und Monat – abrechenbare Stunden laut Moco × Verkaufssatz.
 * Sichtbar wie das Ratecard-Level: Teamleitung für ihr Team, Geschäftsführung für alle.
 */
export const userRevenueMonths = pgTable(
  "user_revenue_months",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    month: text("month").notNull(),
    hours: numeric("hours", { precision: 8, scale: 2, mode: "number" }).notNull().default(0),
    revenue: numeric("revenue", { precision: 12, scale: 2, mode: "number" }).notNull().default(0),
    /** abrechenbare Stunden, für die kein Satz zu ermitteln war (nicht im Umsatz enthalten) */
    unpricedHours: numeric("unpriced_hours", { precision: 8, scale: 2, mode: "number" }).notNull().default(0),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("user_revenue_months_uq").on(t.userId, t.month)],
);

/**
 * e123: Credits (Vergütungsmodell 2026). Je Person und Monat die gebuchten Stunden auf internen [Credit]-Projekten
 * (Kunde = eigene Firma, Projektname beginnt mit „[Credit]“). Fakturastunden stehen in user_revenue_months.
 */
export const userCreditHours = pgTable(
  "user_credit_hours",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    month: text("month").notNull(),
    mocoProjectId: integer("moco_project_id").notNull(),
    projectName: text("project_name").notNull(),
    hours: numeric("hours", { precision: 8, scale: 2, mode: "number" }).notNull().default(0),
  },
  (t) => [uniqueIndex("user_credit_hours_uq").on(t.userId, t.month, t.mocoProjectId)],
);

/** e123: Freigegebenes Budget je Person auf einem [Credit]-Projekt (aus Moco, Budget an der Zuordnung) – Deckel = Budget ÷ 100. */
export const creditBudgets = pgTable(
  "credit_budgets",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    mocoProjectId: integer("moco_project_id").notNull(),
    mocoUserId: integer("moco_user_id").notNull(),
    projectName: text("project_name").notNull(),
    budget: numeric("budget", { precision: 12, scale: 2, mode: "number" }),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("credit_budgets_uq").on(t.workspaceId, t.mocoProjectId, t.mocoUserId)],
);

/**
 * e184: Pitch für ein internes Credit-Projekt. Die Person reicht ein, Teamleitung (bis 5 Credits) oder Geschäftsführung
 * geben frei; danach wird das Projekt in Moco angelegt. Credits zählen erst nach der Abnahme.
 */
export const creditPitches = pgTable(
  "credit_pitches",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id),
    /** Jahr, in dem das Projekt läuft – es endet spätestens am 31.12. dieses Jahres */
    year: integer("year").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    benefit: text("benefit").notNull(),
    effortDays: numeric("effort_days", { precision: 6, scale: 1, mode: "number" }).notNull(),
    doneCriteria: text("done_criteria").notNull(),
    plannedDone: date("planned_done").notNull(),
    status: text("status").notNull().default("ENTWURF"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    approvedCredits: numeric("approved_credits", { precision: 6, scale: 1, mode: "number" }),
    decidedBy: text("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
    mocoProjectId: integer("moco_project_id"),
    mocoTaskId: integer("moco_task_id"),
    mocoContractId: integer("moco_contract_id"),
    /** die Anlage in Moco läuft gerade – verhindert zwei gleichzeitige Anlagen */
    mocoStartedAt: timestamp("moco_started_at", { withTimezone: true }),
    doneNote: text("done_note"),
    doneAt: timestamp("done_at", { withTimezone: true }),
    acceptedCredits: numeric("accepted_credits", { precision: 6, scale: 1, mode: "number" }),
    acceptedBy: text("accepted_by").references(() => users.id),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptNote: text("accept_note"),
    /** Zuordnung in Moco auf inaktiv gesetzt (ausgeschöpft, abgenommen oder Jahresende) */
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockReason: text("lock_reason"),
    /** Hinweise aus dem Tageslauf: ab 80 %, bei 100 %, Anfang Dezember – je einmal */
    warnedAt: timestamp("warned_at", { withTimezone: true }),
    fullAt: timestamp("full_at", { withTimezone: true }),
    yearEndAt: timestamp("year_end_at", { withTimezone: true }),
    /** Erinnerungen statt Kalendereinträgen: Halbzeit (Tag steht bei der Freigabe fest) und Zieltag – je einmal */
    checkinOn: date("checkin_on"),
    checkinAt: timestamp("checkin_at", { withTimezone: true }),
    dueAt: timestamp("due_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("credit_pitches_user_ix").on(t.workspaceId, t.userId, t.year),
    uniqueIndex("credit_pitches_moco_uq").on(t.workspaceId, t.mocoProjectId),
    check("credit_pitches_status_ck", sql`${t.status} in ('ENTWURF','EINGEREICHT','ZURUECK','ABGELEHNT','ZURUECKGEZOGEN','FREIGEGEBEN','ANGELEGT','FERTIG','ABGENOMMEN')`),
  ],
);

/**
 * e192: weitere Teilnehmer eines Credit-Pitches – je Person eigene Credits, eigene Zuordnung (Budget) in Moco und eigene
 * Sperre. Die einreichende Person steht weiter am Pitch selbst (credit_pitches.user_id, effort_days, approved_credits …);
 * gelesen werden beide zusammen über `shares()` in modules/credits/pitches.ts.
 */
export const creditPitchMembers = pgTable(
  "credit_pitch_members",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    pitchId: text("pitch_id").notNull().references(() => creditPitches.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => users.id),
    /** beantragte Credits (Tage) dieser Person */
    credits: numeric("credits", { precision: 6, scale: 1, mode: "number" }).notNull(),
    /** freigegeben – 0 heißt: nimmt nicht teil */
    approvedCredits: numeric("approved_credits", { precision: 6, scale: 1, mode: "number" }),
    acceptedCredits: numeric("accepted_credits", { precision: 6, scale: 1, mode: "number" }),
    mocoContractId: integer("moco_contract_id"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockReason: text("lock_reason"),
    warnedAt: timestamp("warned_at", { withTimezone: true }),
    fullAt: timestamp("full_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("credit_pitch_members_uq").on(t.pitchId, t.userId), index("credit_pitch_members_user_ix").on(t.workspaceId, t.userId)],
);

// ---------------------------------------------------------------------------------------------------------------------
// e129: Kompetenzen (eigener Bereich). Der Katalog kommt aus der Academy (führend dort), Skillprofile, Zuordnungen und
// Praxisbestätigungen führt der Accountmeister. Sichtbarkeit: die Person selbst, ihre Teamleitung, die Geschäftsführung.
// ---------------------------------------------------------------------------------------------------------------------

/** Katalogeintrag (VK-0001 …) – Abbild des Academy-Katalogs; Nummern werden nie neu vergeben. */
export const skillEntries = pgTable(
  "skill_entries",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    code: text("code").notNull(),
    area: text("area").notNull(), // CORE | CRAFT | TOOL | TECHNOLOGY | METHOD | INDUSTRY | LANGUAGE
    groupName: text("group_name"),
    name: text("name").notNull(),
    description: text("description"),
    scale: text("scale").notNull().default("LEVEL_4"), // LEVEL_4 | CEFR
    anchors: jsonb("anchors").$type<Record<string, string | null> | null>(),
    tracksLastUsed: boolean("tracks_last_used").notNull().default(false),
    status: text("status").notNull().default("VALID"), // VALID | DRAFT | RETIRED
    successors: jsonb("successors").$type<string[]>().notNull().default([]),
    legacyRef: text("legacy_ref"),
    catalogVersion: text("catalog_version").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("skill_entries_ws_code_uq").on(t.workspaceId, t.code),
    check("skill_entries_code_ck", sql`${t.code} ~ '^VK-[0-9]{4}$'`),
    check("skill_entries_scale_ck", sql`${t.scale} in ('LEVEL_4','CEFR')`),
    check("skill_entries_status_ck", sql`${t.status} in ('VALID','DRAFT','RETIRED')`),
    check("skill_entries_area_ck", sql`${t.area} in ('CORE','CRAFT','TOOL','TECHNOLOGY','METHOD','INDUSTRY','LANGUAGE')`),
  ],
);

/** Skillprofil (VP-0001 …): Zielstufen je Katalogeintrag. Gepflegt und freigegeben von der Geschäftsführung. */
export const skillProfiles = pgTable(
  "skill_profiles",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    status: text("status").notNull().default("DRAFT"), // DRAFT | VALID | RETIRED
    version: integer("version").notNull().default(1),
    createdBy: text("created_by").references(() => users.id),
    updatedBy: text("updated_by").references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("skill_profiles_ws_code_uq").on(t.workspaceId, t.code),
    check("skill_profiles_code_ck", sql`${t.code} ~ '^VP-[0-9]{4}$'`),
    check("skill_profiles_status_ck", sql`${t.status} in ('DRAFT','VALID','RETIRED')`),
  ],
);

export const skillProfileRequirements = pgTable(
  "skill_profile_requirements",
  {
    id: id(),
    profileId: text("profile_id").notNull().references(() => skillProfiles.id, { onDelete: "cascade" }),
    entryId: text("entry_id").notNull().references(() => skillEntries.id),
    level: text("level").notNull(), // "1".."4" oder "A1".."C2"
  },
  (t) => [uniqueIndex("skill_profile_requirements_uq").on(t.profileId, t.entryId), check("skill_profile_requirements_level_ck", sql`${t.level} in ('1','2','3','4','A1','A2','B1','B2','C1','C2')`)],
);

/** Zuordnung Person ↔ Profil: CURRENT (hat das Profil) oder TARGET (Zielprofil). Mehrere je Person möglich. */
export const personSkillProfiles = pgTable(
  "person_skill_profiles",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    profileId: text("profile_id").notNull().references(() => skillProfiles.id),
    kind: text("kind").notNull(), // CURRENT | TARGET
    assignedBy: text("assigned_by").references(() => users.id),
    assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("person_skill_profiles_uq").on(t.userId, t.profileId, t.kind), index("person_skill_profiles_ws_idx").on(t.workspaceId), check("person_skill_profiles_kind_ck", sql`${t.kind} in ('CURRENT','TARGET')`)],
);

/** Angaben je Person: Selbsteinschätzung (SELF – bis zum Stichtag aus der Academy, danach hier abgegeben, e172) und Kursbeleg (COURSE, immer aus der Academy). */
export const personSkillAssessments = pgTable(
  "person_skill_assessments",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    entryId: text("entry_id").notNull().references(() => skillEntries.id),
    kind: text("kind").notNull(), // SELF | COURSE
    level: text("level").notNull(),
    course: text("course").notNull().default(""), // VC-Nummer bei COURSE, sonst leer
    lastUsed: integer("last_used"),
    at: timestamp("at", { withTimezone: true }).notNull(),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("person_skill_assessments_uq").on(t.userId, t.entryId, t.kind, t.course),
    index("person_skill_assessments_ws_idx").on(t.workspaceId),
    check("person_skill_assessments_kind_ck", sql`${t.kind} in ('SELF','COURSE')`),
    check("person_skill_assessments_level_ck", sql`${t.level} in ('1','2','3','4','A1','A2','B1','B2','C1','C2')`),
  ],
);

/** Praxisbestätigung: Die Teamleitung (oder Geschäftsführung) bezeugt eine Stufe. Zurücknahme bleibt als Historie stehen. */
export const personSkillConfirmations = pgTable(
  "person_skill_confirmations",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    entryId: text("entry_id").notNull().references(() => skillEntries.id),
    level: text("level").notNull(),
    note: text("note").notNull(),
    confirmedBy: text("confirmed_by").notNull().references(() => users.id),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull().defaultNow(),
    revokedBy: text("revoked_by").references(() => users.id),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    index("person_skill_confirmations_user_idx").on(t.userId, t.entryId),
    // höchstens eine gültige Bestätigung je Person und Eintrag
    uniqueIndex("person_skill_confirmations_active_uq").on(t.userId, t.entryId).where(sql`${t.revokedAt} is null`),
    // niemand bestätigt sich selbst – auch dann nicht, wenn ein Fehler im Programm die Prüfung umginge
    check("person_skill_confirmations_not_self_ck", sql`${t.confirmedBy} <> ${t.userId}`),
    check("person_skill_confirmations_level_ck", sql`${t.level} in ('1','2','3','4','A1','A2','B1','B2','C1','C2')`),
  ],
);

/** Vereinbarte Entwicklungsziele je Person (Freitext, gepflegt von Teamleitung oder Geschäftsführung). */
export const personDevelopment = pgTable("person_development", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
  goals: text("goals").notNull().default(""),
  updatedBy: text("updated_by").references(() => users.id),
  updatedAt: updatedAt(),
});

/** Zugriffsprotokoll: wer hat wann den Bereich einer anderen Person geöffnet (ein Eintrag je Tag). Die Person sieht es. */
export const skillAccessLog = pgTable(
  "skill_access_log",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    actorUserId: text("actor_user_id").notNull().references(() => users.id),
    subjectUserId: text("subject_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    relation: text("relation").notNull(), // LEAD | CEO
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("skill_access_log_uq").on(t.actorUserId, t.subjectUserId, t.day),
    index("skill_access_log_subject_idx").on(t.subjectUserId),
    check("skill_access_log_relation_ck", sql`${t.relation} in ('LEAD','CEO')`),
    check("skill_access_log_not_self_ck", sql`${t.actorUserId} <> ${t.subjectUserId}`),
  ],
);

/** Stand des Austauschs mit der Academy je Arbeitsraum. */
export const skillSyncState = pgTable("skill_sync_state", {
  workspaceId: text("workspace_id").primaryKey().references(() => workspaces.id),
  catalogVersion: text("catalog_version"),
  catalogSyncedAt: timestamp("catalog_synced_at", { withTimezone: true }),
  assessmentsSyncedAt: timestamp("assessments_synced_at", { withTimezone: true }),
  lastError: text("last_error"),
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  /** e183: Prüfsumme und Zeitpunkt der zuletzt angekommenen Skillprofile (Abruf 8) */
  profilesSentHash: text("profiles_sent_hash"),
  profilesSentAt: timestamp("profiles_sent_at", { withTimezone: true }),
});

/** Ausstehende Sendungen an die Academy (Ziel-Skills, Bestätigungen) je Person – vollständige Liste, wiederholbar. */
export const skillOutbox = pgTable(
  "skill_outbox",
  {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    kind: text("kind").notNull(), // PERSON | TARGETS | CONFIRMATIONS | ASSESSMENTS
    dirtyAt: timestamp("dirty_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    /** e172: Prüfsumme der zuletzt angekommenen Personendaten – so fällt jede Änderung auf, gleich woher sie kommt */
    sentHash: text("sent_hash"),
    /** e172: „braucht Klärung“ – die Academy hat abgelehnt (z. B. Mail gehört zu anderer Kennung); kein erneuter Versuch bis zur nächsten Änderung */
    blockedReason: text("blocked_reason"),
  },
  (t) => [uniqueIndex("skill_outbox_uq").on(t.userId, t.kind), check("skill_outbox_kind_ck", sql`${t.kind} in ('PERSON','TARGETS','CONFIRMATIONS','ASSESSMENTS')`)],
);

/**
 * e173: Bestätigung der Datenschutzinformation zu Kompetenzen und Academy – je Person, mit dem Stand des Textes.
 * Ändert sich der Text (neue Version), wird neu bestätigt; frühere Bestätigungen bleiben im Audit.
 */
export const skillPrivacyAcks = pgTable("skill_privacy_acks", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
  version: text("version").notNull(),
  ackAt: timestamp("ack_at", { withTimezone: true }).notNull().defaultNow(),
});

/** e172: Hochgeladene CV-Datei je Person – nur Name, Prüfsumme, Kennung und Zeitpunkt; die Datei selbst wird nicht aufbewahrt. */
export const skillCvUploads = pgTable(
  "skill_cv_uploads",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    uploadedBy: text("uploaded_by").notNull().references(() => users.id),
    fileName: text("file_name").notNull(),
    checksum: text("checksum").notNull(),
    profilId: text("profil_id").notNull(),
    status: text("status").notNull().default("PREVIEW"), // PREVIEW | APPLIED | SUPERSEDED (durch einen neueren ersetzt) | REVOKED
    nameMismatch: boolean("name_mismatch").notNull().default(false),
    /** e174: Die Datei hatte keine bekannte Form und wurde vom KI-Dienst gedeutet (ohne Kontaktdaten) */
    viaAi: boolean("via_ai").notNull().default(false),
    positions: jsonb("positions").$type<string[]>().notNull().default([]),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
  },
  (t) => [index("skill_cv_uploads_user_idx").on(t.userId), check("skill_cv_uploads_status_ck", sql`${t.status} in ('PREVIEW','APPLIED','SUPERSEDED','REVOKED')`)],
);

/** e172: Bereinigte Begriffe eines CV mit Beleg (Projekte, Kalendermonate, letztes Jahr) – kein Profiltext, keine Kunden, keine Aufgaben. */
export const skillCvTerms = pgTable(
  "skill_cv_terms",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    uploadId: text("upload_id").notNull().references(() => skillCvUploads.id, { onDelete: "cascade" }),
    term: text("term").notNull(), // bereinigt, klein geschrieben
    label: text("label").notNull(), // wie im CV, ohne Klammerzusatz
    source: text("source").notNull(), // KOMPETENZ | ZERTIFIKAT | BRANCHE | SPRACHE | ABGELEITET (e174: vom KI-Dienst aus der Erfahrung abgeleitet)
    projects: integer("projects").notNull().default(0),
    months: integer("months").notNull().default(0),
    lastYear: integer("last_year"),
    level: text("level"), // bei Sprachen: Niveau aus dem CV; bei ABGELEITET: Stufe 1 oder 2
    /** Zuordnung in der Vorschau: Katalognummer oder "-" für „kein Eintrag“ */
    choice: text("choice"),
    /** e175: wer die Zuordnung gesetzt hat – KI (Vorschlag des KI-Dienstes) | HAND (Teamleitung oder Geschäftsführung) */
    choiceBy: text("choice_by"),
  },
  (t) => [uniqueIndex("skill_cv_terms_uq").on(t.uploadId, t.source, t.term), index("skill_cv_terms_ws_term_idx").on(t.workspaceId, t.term), check("skill_cv_terms_source_ck", sql`${t.source} in ('KOMPETENZ','ZERTIFIKAT','BRANCHE','SPRACHE','ABGELEITET')`)],
);

/** e172: Vorschlag aus dem CV je Person und Katalogeintrag – keine Einstufung, bis die Person entscheidet. */
export const skillCvSuggestions = pgTable(
  "skill_cv_suggestions",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    entryId: text("entry_id").notNull().references(() => skillEntries.id),
    level: text("level").notNull(),
    projects: integer("projects").notNull().default(0),
    months: integer("months").notNull().default(0),
    lastYear: integer("last_year"),
    terms: jsonb("terms").$type<string[]>().notNull().default([]),
    status: text("status").notNull().default("OPEN"), // OPEN | ACCEPTED | REJECTED
    createdAt: createdAt(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("skill_cv_suggestions_uq").on(t.userId, t.entryId), index("skill_cv_suggestions_ws_idx").on(t.workspaceId), check("skill_cv_suggestions_status_ck", sql`${t.status} in ('OPEN','ACCEPTED','REJECTED')`)],
);

/**
 * e172: Zuordnungstabelle CV-Begriff → Katalog. Vier Schubladen: MAP (andere Schreibweise oder Produkt unter einem
 * allgemeinen Eintrag), WISH (Katalogwunsch an die Academy), KEYWORD (bleibt Stichwort); PROPOSED = Vorschlag einer
 * Teamleitung, über den die Geschäftsführung noch entscheidet.
 */
export const skillTermMap = pgTable(
  "skill_term_map",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    term: text("term").notNull(),
    label: text("label").notNull(),
    kind: text("kind").notNull(), // MAP | WISH | KEYWORD | PROPOSED
    entryCodes: jsonb("entry_codes").$type<string[]>().notNull().default([]),
    decidedBy: text("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("skill_term_map_uq").on(t.workspaceId, t.term), check("skill_term_map_kind_ck", sql`${t.kind} in ('MAP','WISH','KEYWORD','PROPOSED')`)],
);

/**
 * e136: Abweichungen zwischen Accountmeister und Moco bzw. SharePoint – eine Liste „Nicht im Gleichlauf“. Jede Zeile
 * spiegelt eine Quelle (Moco-Hinweis, Abgleich aus „Angebot & Bestellung“, Übergabe von Hand, Einsatz ohne Moco-Projekt);
 * die Tabelle hält nur fest, seit wann die Abweichung besteht und wer schon alarmiert wurde. Behoben wird an der Quelle.
 */
export const syncDeviations = pgTable(
  "sync_deviations",
  {
    id: id(),
    workspaceId: text("workspace_id").notNull().references(() => workspaces.id),
    key: text("key").notNull(),
    source: text("source").notNull(), // MOCO_HINWEIS | ABGLEICH | UEBERGABE | EINSATZ_OHNE_PROJEKT
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    detail: text("detail").notNull().default(""),
    href: text("href").notNull(),
    external: text("external"),
    ownerUserId: text("owner_user_id").references(() => users.id, { onDelete: "set null" }),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    alertedOpsAt: timestamp("alerted_ops_at", { withTimezone: true }),
    alertedCeoAt: timestamp("alerted_ceo_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("sync_deviations_key_uq").on(t.workspaceId, t.key),
    index("sync_deviations_open_idx").on(t.workspaceId, t.resolvedAt),
    check("sync_deviations_source_ck", sql`${t.source} in ('MOCO_HINWEIS','ABGLEICH','UEBERGABE','EINSATZ_OHNE_PROJEKT')`),
  ],
);

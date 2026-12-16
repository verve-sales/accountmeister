import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL fehlt"),
  AUTH_MODE: z.enum(["development", "oidc"]).default("development"),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET muss mindestens 32 Zeichen haben"),
  /** KI-Anbieter: disabled | test (nur Entwicklung) | langdock (Produktiv, OpenAI-kompatible API von Langdock) | production (gesperrter Platzhalter) */
  AI_PROVIDER: z.enum(["disabled", "test", "langdock", "production"]).default("disabled"),
  /** Langdock: API-Schlüssel (nur auf dem Server) und Basis-URL der OpenAI-kompatiblen Schnittstelle (Region eu) */
  LANGDOCK_API_KEY: z.string().min(1).optional(),
  LANGDOCK_BASE_URL: z.string().url().default("https://api.langdock.com/openai/eu/v1"),
  /** Standardmodell, wenn für eine Aufgabe noch keines konfiguriert ist (Verwaltung → KI) */
  LANGDOCK_DEFAULT_MODEL: z.string().default("gpt-4o-mini"),
  /** Ablage hochgeladener Dokumente (außerhalb des Codes; im Container ein Volume) */
  UPLOAD_DIR: z.string().default("./data/uploads"),
  /** Maximale Dateigröße je Upload in Megabyte */
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(200).default(25),
  /** Nutzungsgrenze: KI-Aufträge je Arbeitsraum und Tag (Briefing 17.4) */
  AI_DAILY_JOB_LIMIT: z.coerce.number().int().min(1).max(100000).default(200),
  /** Unternehmensanmeldung (OIDC, Microsoft Entra ID): nur bei AUTH_MODE=oidc erforderlich */
  OIDC_ISSUER: z.string().url().optional(),
  OIDC_CLIENT_ID: z.string().min(1).optional(),
  OIDC_CLIENT_SECRET: z.string().min(1).optional(),
  OIDC_REDIRECT_URI: z.string().url().optional(),
  /** Kommagetrennte E-Mail-Adressen, die beim ersten Anmelden die Verwaltungsrolle (ADMIN) erhalten */
  ADMIN_EMAILS: z.string().optional(),
  /** Unbekannte, erfolgreich angemeldete Personen als Zugang ohne Rolle anlegen (Standard: nein) */
  OIDC_AUTO_CREATE_USERS: z.enum(["true", "false"]).default("false"),
  /** Name des Arbeitsraums, der beim ersten Admin-Login angelegt wird, falls keiner existiert */
  WORKSPACE_NAME: z.string().default("Verve Consulting"),
  /** Basis-URL für Links in E-Mails (sonst aus OIDC_REDIRECT_URI abgeleitet) */
  APP_BASE_URL: z.string().url().optional(),
  /** E-Mail-Versand der Benachrichtigungen: off (Standard) | file (Entwicklung, schreibt .eml-Dateien) | graph (Microsoft Graph, Mail.Send) */
  MAIL_TRANSPORT: z.enum(["off", "file", "graph"]).default("off"),
  /** Absender-Postfach für Graph (UPN, z. B. accountmeister@verveconsulting.de) */
  MAIL_SENDER: z.string().email().optional(),
  MAIL_FILE_DIR: z.string().default("./data/mails"),
  /** Mandant für Graph; Standard: aus OIDC_ISSUER */
  MAIL_GRAPH_TENANT_ID: z.string().min(1).optional(),
  /** Mail-Eingang (Etappe 49): off (Standard) | graph (Postfach MAIL_INBOX per Microsoft Graph lesen) | fixture (Tests) */
  MAIL_INBOX_MODE: z.enum(["off", "graph", "fixture"]).default("off"),
  /** Postfach, an das weitergeleitet wird (UPN, z. B. sales@verveconsulting.de) – wird nur gelesen */
  MAIL_INBOX: z.string().email().optional(),
  /** Nur Absender aus dem eigenen Microsoft-Mandanten annehmen (Schutz vor gefälschten Absendern) */
  MAIL_INBOX_REQUIRE_INTERNAL: z.enum(["true", "false"]).default("true"),
  /** Lieferbereich Besetzung (Etappe 28): Navigation, Seiten und Aktionen; kein Ersatz für serverseitige Rechte */
  FEATURE_BESETZUNG: z.enum(["true", "false"]).default("true"),
  /**
   * Verlängerungs-Automatik der Auftragsschicht (e44): „on“ legt 90 Tage vor Ende die Aktion „Verlängerung ansprechen“ an und
   * startet 8 Wochen vor Ende das Vorgehen „Verlängerung vor Einsatzende“. Standard „off“: Die Verlängerung läuft allein über
   * die Karte am Einsatz (anstoßen, bestätigen); das Vorgehen bleibt als Checkliste von Hand startbar.
   */
  RENEWAL_AUTOMATION: z.enum(["on", "off"]).default("off"),
  /** Vorlagenkatalog „Artefakte“ in Menü, Projekt und Chance zeigen (e44: Standard aus) */
  FEATURE_ARTEFAKTE: z.enum(["true", "false"]).default("false"),
  /** e68: Weeklys (Termin-Protokolle je Projekt) – laut Nutzung abgeschaltet; Daten bleiben gespeichert */
  FEATURE_WEEKLYS: z.enum(["true", "false"]).default("false"),
  /** e68: Vorgehensmuster (Playbooks) – laut Nutzung abgeschaltet; laufende Vorgehen bleiben sichtbar */
  FEATURE_VORGEHEN: z.enum(["true", "false"]).default("false"),
  /**
   * SharePoint-Ablage (e45): off (Standard) | graph (Microsoft Graph mit der App des Accountmeisters, Recht über Sites.Selected)
   * | fixture (im Speicher, nur Entwicklung/Tests). SHAREPOINT_SITE_ID = die Graph-Site-ID „<host>,<guid>,<guid>“.
   */
  SHAREPOINT_MODE: z.enum(["off", "graph", "fixture"]).default("off"),
  SHAREPOINT_SITE_ID: z.string().min(3).optional(),
  /** Uhrzeit (Europe/Berlin) des Tagesdigests */
  MAIL_DIGEST_HOUR: z.coerce.number().int().min(0).max(23).default(7),
  /** Moco-Anbindung (Etappe 31): off (Standard) | http (echte Moco-API) | fixture (Testdaten aus tests/fixtures/moco, nur Entwicklung/Tests) */
  MOCO_MODE: z.enum(["off", "http", "fixture"]).default("off"),
  /** e70: Auftragseingang schreibt Projekte nach Moco – „off“ (nur Plan, Standard) oder „on“ (Knopf „In Moco anlegen“ am Vorgang) */
  MOCO_WRITE: z.enum(["off", "on"]).default("off"),
  /** e70: Lead-Phase für versendete Angebote (Name oder Teil davon, wie in Moco) */
  MOCO_OFFER_PHASE: z.string().default("90% - Verhandlung"),
  /** Subdomain der Moco-Instanz (https://<subdomain>.mocoapp.com) */
  MOCO_SUBDOMAIN: z.string().min(1).optional(),
  /** API-Key eines technischen Moco-Nutzers mit Leserechten (nie persönlicher Key) */
  MOCO_API_KEY: z.string().min(1).optional(),
  /** Schlüssel (32 Hex-Zeichen) aus der Moco-Webhook-Übersicht zur Signaturprüfung */
  MOCO_WEBHOOK_SECRET: z.string().min(1).optional(),
  /** Name des Moco-Teams, dessen Mitglieder Freelancer sind */
  MOCO_FREELANCER_UNIT: z.string().default("Freelancer"),
  /** Name der Moco-Rolle, die Teamleiter kennzeichnet */
  MOCO_TEAMLEAD_ROLE: z.string().default("Teamleiter"),
  /** Moco-Nutzer, die beim Personen-Import/Sync ignoriert werden (technische Konten), kommagetrennt */
  MOCO_IGNORE_EMAILS: z.string().default("salesagent@verveconsulting.de"),
  /** Moco-Kunden, die Verve selbst sind (interne Projekte) – werden nie importiert oder vorgeschlagen (kommagetrennt) */
  MOCO_INTERNAL_COMPANIES: z.string().default("Verve Consulting"),
  /** Verzeichnis der Fixture-Dateien im Modus fixture */
  MOCO_FIXTURE_DIR: z.string().default("./tests/fixtures/moco"),
  /**
   * e129: Austausch mit der Verve Academy – off (Standard) | http (Schnittstelle der Academy) | fixture (Tests).
   * Der Accountmeister ruft auf, er bietet selbst keine Schnittstelle an. ACADEMY_BASE_URL muss https sein.
   */
  ACADEMY_MODE: z.enum(["off", "http", "fixture"]).default("off"),
  ACADEMY_BASE_URL: z.string().url().refine((u) => u.startsWith("https://"), "ACADEMY_BASE_URL muss mit https:// beginnen").optional(),
  /** Schlüssel für „Authorization: Bearer …“ – mindestens 32 Zeichen, nur auf dem Server */
  ACADEMY_API_KEY: z.string().min(32).optional(),
  /**
   * e172: Personendaten (Name, dienstliche Mail, Academy-Rolle, aktiv) an die Academy senden – off (Standard) | on.
   * Erst einschalten, wenn die Academy PUT /api/v1/persons/{oid} anbietet. Wirkt nur, wenn ACADEMY_EMAIL_DOMAINS gesetzt
   * ist – ohne Domains geht keine Person hinaus.
   */
  ACADEMY_PERSON_SYNC: z.enum(["off", "on"]).default("off"),
  /**
   * e183: Freigegebene Skillprofile (Name, Beschreibung, verlangte Stufen) an die Academy liefern – PUT /api/v1/profiles.
   * Erst einschalten, wenn die Academy den Aufruf anbietet und das Format bestätigt hat. Keine Personendaten.
   */
  ACADEMY_PROFILE_SYNC: z.enum(["off", "on"]).default("off"),
  /**
   * e172: Wo die Selbsteinschätzung abgegeben wird – academy (Standard, bisher) | accountmeister (ab dem Stichtag).
   * Bei „accountmeister“ nimmt der Abruf nur noch Kursbelege an und die Selbsteinschätzungen gehen an die Academy.
   * Der Schalter kennt nur eine Richtung: Ein Zurückschalten würde hier abgegebene Einschätzungen beim nächsten Abruf
   * durch den Stand der Academy ersetzen.
   */
  ACADEMY_SELF_SOURCE: z.enum(["academy", "accountmeister"]).default("academy"),
  /** e172: Nur Personen mit einer Mail dieser Domains (kommagetrennt) gehen an die Academy; leer = der Personenabgleich bleibt aus */
  ACADEMY_EMAIL_DOMAINS: z.string().default(""),
});

export type AppConfig = z.infer<typeof envSchema>;

let cached: AppConfig | undefined;

/**
 * Liest und validiert die Konfiguration. Unsichere Produktivkonfigurationen
 * (Entwicklungsanmeldung oder Test-KI in Produktion) führen zum Abbruch (Briefing 17.4, S09).
 */
/** Leere Werte (z. B. `LANGDOCK_API_KEY=` aus Compose) gelten als nicht gesetzt, damit Standardwerte und Optionalität greifen. */
export function normalizeEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && v.trim() !== "") out[k] = v;
  return out;
}

/** e142: Fehler in den Academy-Einstellungen – der Accountmeister läuft weiter, nur der Austausch bleibt aus. */
let academyConfigProblem: string | null = null;
export function academyConfigError(): string | null {
  getConfig();
  return academyConfigProblem;
}

export function getConfig(): AppConfig {
  if (cached) return cached;
  const env = normalizeEnv(process.env);
  let parsed = envSchema.safeParse(env);
  // e142: Eine fehlerhafte Academy-Zeile darf nicht den ganzen Accountmeister lahmlegen (so geschehen mit einer
  // unlesbaren ACADEMY_BASE_URL). Betreffen alle Fehler nur ACADEMY_*, bleibt der Austausch aus und die Seite
  // „Austausch Academy“ nennt den Fehler; alles andere startet normal.
  academyConfigProblem = null;
  if (!parsed.success && parsed.error.issues.every((i) => String(i.path[0] ?? "").startsWith("ACADEMY_"))) {
    academyConfigProblem = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    console.error("Academy-Austausch abgeschaltet – Einstellung fehlerhaft:", academyConfigProblem);
    const rest = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith("ACADEMY_")));
    parsed = envSchema.safeParse(rest);
  }
  if (!parsed.success) {
    throw new Error("Ungültige Konfiguration: " + parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  }
  const cfg = parsed.data;
  if (cfg.ACADEMY_MODE === "http" && (!cfg.ACADEMY_BASE_URL || !cfg.ACADEMY_API_KEY)) {
    academyConfigProblem = `ACADEMY_MODE=http verlangt ${[!cfg.ACADEMY_BASE_URL && "ACADEMY_BASE_URL", !cfg.ACADEMY_API_KEY && "ACADEMY_API_KEY"].filter(Boolean).join(" und ")}`;
    cfg.ACADEMY_MODE = "off";
  }
  assertSafeForEnvironment(cfg);
  cached = cfg;
  return cfg;
}

export function assertSafeForEnvironment(cfg: Pick<AppConfig, "NODE_ENV" | "AUTH_MODE" | "AI_PROVIDER" | "SESSION_SECRET"> & Partial<Pick<AppConfig, "OIDC_ISSUER" | "OIDC_CLIENT_ID" | "OIDC_CLIENT_SECRET" | "OIDC_REDIRECT_URI" | "LANGDOCK_API_KEY">>): void {
  const problems: string[] = [];
  if (cfg.AI_PROVIDER === "langdock" && !cfg.LANGDOCK_API_KEY) problems.push("AI_PROVIDER=langdock verlangt LANGDOCK_API_KEY");
  if (cfg.AUTH_MODE === "oidc") {
    const missing = (["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_REDIRECT_URI"] as const).filter((k) => !cfg[k]);
    if (missing.length > 0) problems.push("AUTH_MODE=oidc verlangt: " + missing.join(", "));
  }
  if (cfg.NODE_ENV === "production") {
    if (cfg.AUTH_MODE === "development") problems.push("AUTH_MODE=development ist in Produktion nicht zulässig");
    if (cfg.AI_PROVIDER === "test") problems.push("AI_PROVIDER=test ist in Produktion nicht zulässig");
    if (cfg.SESSION_SECRET.startsWith("entwicklung-")) problems.push("SESSION_SECRET ist der Entwicklungs-Beispielwert");
  }
  if (problems.length > 0) throw new Error("Start verweigert – unsichere Konfiguration: " + problems.join("; "));
}

export function resetConfigCacheForTests(): void {
  cached = undefined;
}

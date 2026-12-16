import { readFile } from "node:fs/promises";
import path from "node:path";
import { getConfig } from "@/lib/config";

/**
 * Moco-Anbindung (Etappe 31): schmaler, lesender Client auf die Moco-REST-API v1.
 * Quelle: https://everii-group.github.io/mocoapp-api-docs/ (Authentifizierung `Authorization: Token token=…`,
 * Pagination über `page`/`per_page` und Kopfzeile `X-Total`, Limit 120 Anfragen je 2 Minuten im Standardplan).
 *
 * Es werden nur die Felder abgebildet, die der Accountmeister braucht. Personenbezogene Felder wie IBAN,
 * Privatadresse oder Geburtstag werden bewusst nicht übernommen (Whitelist in `pickUser`).
 */

export type MocoUser = {
  id: number;
  firstname: string;
  lastname: string;
  email: string | null;
  active: boolean;
  external: boolean;
  unit: { id: number; name: string } | null;
  role: { id: number; name: string } | null;
  updated_at?: string;
};

export type MocoCompany = {
  id: number;
  type: "customer" | "supplier" | "organization";
  name: string;
  identifier: string | null;
  active?: boolean;
  updated_at?: string;
};

export type MocoProjectGroup = {
  id: number;
  name: string;
  company: { id: number; name: string } | null;
  user: { id: number; firstname: string; lastname: string } | null;
  projects?: { id: number; name: string }[];
};

export type MocoContract = {
  id: number;
  user_id: number;
  firstname: string;
  lastname: string;
  billable: boolean;
  active: boolean;
  budget: number | null;
  hourly_rate: number | null;
};

export type MocoProject = {
  id: number;
  identifier: string | null;
  name: string;
  active: boolean;
  billable: boolean;
  start_date: string | null;
  finish_date: string | null;
  hourly_rate: number | null;
  currency: string | null;
  customer: { id: number; name: string } | null;
  leader: { id: number; firstname: string; lastname: string } | null;
  project_group: { id: number; name: string } | null;
  deal: { id: number; name: string } | null;
  tags: string[];
  contracts: MocoContract[];
  updated_at?: string;
  /** e74: Zusatzfelder (z. B. Bestellnummer) – nur gelesen für den Abgleich */
  custom_properties?: Record<string, string>;
  /** e111: Leistungen des Projekts (nur gelesen, z. B. um eine vorhandene Reisekosten-Leistung zu erkennen) */
  tasks?: { id: number; name: string; budget: number | null; hourlyRate?: number | null; active?: boolean; billable?: boolean }[];
  /** e120: Abrechnungsart – Satz je Projekt, je Leistung („nach Leistung“) oder je Person */
  billing_variant?: "project" | "task" | "user" | null;
};

/** Lead-Phase in Moco (Akquise → Phasen), mit Wahrscheinlichkeit in Prozent. */
export type MocoDealCategory = { id: number; name: string; probability: number };

export type MocoDeal = {
  id: number;
  name: string;
  status: "potential" | "pending" | "won" | "lost" | "dropped";
  money: number;
  currency: string;
  reminder_date: string | null;
  company: { id: number; name: string } | null;
  user: { id: number; firstname: string; lastname: string } | null;
  category: { id: number; name: string } | null;
  info: string | null;
  tags: string[];
};

/** Felder, die der Accountmeister beim Anlegen eines Leads an Moco schickt (POST /deals). */
export type MocoDealCreate = {
  name: string;
  currency: string;
  money: number;
  reminder_date: string;
  user_id: number;
  deal_category_id: number;
  company_id?: number;
  info?: string;
  status?: MocoDeal["status"];
  tags?: string[];
};

export interface MocoClient {
  readonly kind: "http" | "fixture";
  users(opts?: { includeArchived?: boolean }): Promise<MocoUser[]>;
  companies(opts?: { type?: "customer" | "supplier" | "organization" }): Promise<MocoCompany[]>;
  projectGroups(): Promise<MocoProjectGroup[]>;
  projects(opts?: { includeArchived?: boolean; updatedFrom?: string }): Promise<MocoProject[]>;
  project(id: number): Promise<MocoProject | null>;
  /** Lead-Phasen (Akquise-Pipeline) */
  dealCategories(): Promise<MocoDealCategory[]>;
  /** Alle Leads (zur Dublettenprüfung vor dem Push) */
  deals(): Promise<MocoDeal[]>;
  /** Schreibend: Lead anlegen (Etappe 32, Lead-Push AM → Moco). */
  createDeal(payload: MocoDealCreate): Promise<MocoDeal>;
  /** Schreibend: Projektende nach bestätigter Verlängerung (Etappe 33, Use Case 1). Einziges Projektfeld, das der AM schreibt. */
  /** e108: optional die neue Bestellnummer (Projektfeld „Bestellnummer“) mitschreiben */
  updateProjectFinishDate(projectId: number, finishDate: string, extra?: { orderNumber?: string | null }): Promise<MocoProject>;
}

/**
 * e70: Schreibzugriffe für den Auftragseingang (Projektanlage aus einer Bestellung). Eigene Schnittstelle, damit alle
 * übrigen Stellen beim lesenden Client bleiben. Nichts wird gelöscht; jede Methode legt an oder ändert genau ein Objekt.
 */
export type MocoContact = { id: number; firstname: string; lastname: string; companyId: number | null; jobPosition: string | null };
export type MocoProjectCreate = {
  name: string;
  currency: string;
  start_date: string;
  finish_date: string;
  fixed_price: boolean;
  retainer: boolean;
  leader_id: number;
  customer_id: number;
  deal_id?: number;
  billing_variant?: "project" | "task" | "user";
  hourly_rate?: number;
  budget?: number;
  contact_id?: number;
  billing_contact_id?: number;
  info?: string;
  tags?: string[];
  custom_properties?: Record<string, string>;
};
export interface MocoWriteClient {
  createCompany(p: { name: string; type: "customer"; currency: string }): Promise<MocoCompany>;
  contacts(term: string): Promise<MocoContact[]>;
  createContact(p: { lastname: string; firstname?: string; gender: "F" | "M" | "U"; company_id: number; job_position?: string }): Promise<MocoContact>;
  updateDeal(id: number, p: Partial<{ name: string; status: MocoDeal["status"]; company_id: number; money: number; deal_category_id: number }>): Promise<MocoDeal>;
  /** e98: Lead löschen – nur Leads, die der Accountmeister selbst angelegt hat (Prüfung beim Aufrufer) */
  deleteDeal(id: number): Promise<void>;
  createProject(p: MocoProjectCreate): Promise<MocoProject>;
  createProjectTask(projectId: number, p: { name: string; billable: boolean; hourly_rate?: number; budget?: number }): Promise<{ id: number; name: string }>;
  createProjectContract(projectId: number, p: { user_id: number; billable: boolean; active: boolean; hourly_rate?: number; budget?: number }): Promise<{ id: number }>;
  /**
   * e163: Zuweisung aus dem Projektteam nehmen – nur in einem Projekt, das der Accountmeister gerade selbst angelegt hat
   * (Moco trägt die Projektleitung dabei von sich aus ins Team ein). Löschen; geht das nicht, inaktiv setzen.
   */
  removeProjectContract(projectId: number, contractId: number): Promise<void>;
  /** e184: Zuordnung einer Person ändern – aktiv/inaktiv (Sperre der Zeiterfassung) und Budget. Nur an Projekten, die der Accountmeister selbst angelegt hat. */
  updateProjectContract(projectId: number, contractId: number, p: { active?: boolean; budget?: number }): Promise<void>;
}
/**
 * e93: Zeiterfassung (Timesheets Stufe 2). Gebucht wird stellvertretend für die Person (Kopfzeile
 * X-IMPERSONATE-USER-ID; der API-Schlüssel braucht dafür Administrationsrechte in Moco). Gelöscht werden ausschließlich
 * Einträge, die der Accountmeister selbst angelegt hat (IDs stehen am Timesheet).
 */
export type MocoActivity = { id: number; date: string; hours: number; description: string; billed: boolean; locked: boolean; projectId: number | null; taskId: number | null; userId: number | null; /** e117: abrechenbar und Stundensatz laut Moco (für den geleisteten Umsatz) */ billable?: boolean; hourlyRate?: number | null; /** e123: Kunde und Projektname (interne [Credit]-Projekte) */ customerName?: string | null; projectName?: string | null };
export type MocoTask = { id: number; name: string; active: boolean; billable: boolean };
/** e113: Rechnung in Moco (nur gelesen) – Projekt und Leistungszeitraum für den Abgleich mit den Timesheets */
export type MocoInvoice = { id: number; identifier: string; title: string; date: string; status: string; projectId: number | null; servicePeriodFrom: string | null; servicePeriodTo: string | null; netTotal: number | null; /** e181: für offene Forderungen */ dueDate?: string | null; grossTotal?: number | null; customerId?: number | null; currency?: string | null };
/** e181: Zahlungseingang zu einer Rechnung (nur gelesen) */
export type MocoPayment = { invoiceId: number; date: string; paidTotal: number };
export function pickPayment(raw: Record<string, unknown>): MocoPayment {
  const inv = (raw.invoice ?? {}) as Record<string, unknown>;
  return { invoiceId: Number(inv.id ?? raw.invoice_id), date: String(raw.date ?? ""), paidTotal: Number(raw.paid_total ?? 0) || 0 };
}
export function pickInvoice(raw: Record<string, unknown>): MocoInvoice {
  const s = (k: string) => (raw[k] ? String(raw[k]) : null);
  return { id: Number(raw.id), identifier: String(raw.identifier ?? raw.id), title: String(raw.title ?? ""), date: String(raw.date ?? ""), status: String(raw.status ?? ""), projectId: raw.project_id != null ? Number(raw.project_id) : null, servicePeriodFrom: s("service_period_from"), servicePeriodTo: s("service_period_to"), netTotal: raw.net_total != null ? Number(raw.net_total) : null, dueDate: s("due_date"), grossTotal: raw.gross_total != null ? Number(raw.gross_total) : null, customerId: raw.customer_id != null ? Number(raw.customer_id) : null, currency: s("currency") };
}
export interface MocoTimeClient {
  /** e113: Rechnungen im Zeitraum (Rechnungsdatum); braucht in Moco das Leserecht für Rechnungen */
  invoices?(p: { from: string; to: string; /** e181: nur diese Status (Moco: draft, created, sent, partially_paid, paid, overdue, ignored) */ status?: string[] }): Promise<MocoInvoice[]>;
  /** e181: Zahlungseingänge im Zeitraum (Zahlungsdatum) */
  invoicePayments?(p: { from: string; to: string }): Promise<MocoPayment[]>;
  activities(p: { from: string; to: string; projectId?: number; userId?: number }): Promise<MocoActivity[]>;
  projectTasks(projectId: number): Promise<MocoTask[]>;
  createActivity(p: { date: string; project_id: number; task_id: number; hours: number; description: string }, asUserId: number): Promise<MocoActivity>;
  deleteActivity(id: number, asUserId: number): Promise<void>;
}
export type MocoFullClient = MocoClient & MocoWriteClient & MocoTimeClient;

export function pickActivity(raw: Record<string, unknown>): MocoActivity {
  const o = (k: string) => (raw[k] && typeof raw[k] === "object" ? (raw[k] as Record<string, unknown>) : null);
  return { id: Number(raw.id), date: String(raw.date ?? ""), hours: Number(raw.hours ?? 0), description: String(raw.description ?? ""), billed: raw.billed === true, locked: raw.locked === true, projectId: o("project") ? Number(o("project")!.id) : null, taskId: o("task") ? Number(o("task")!.id) : null, userId: o("user") ? Number(o("user")!.id) : null, billable: raw.billable !== false, hourlyRate: raw.hourly_rate == null ? null : Number(raw.hourly_rate), customerName: o("customer") ? String(o("customer")!.name ?? "") : null, projectName: o("project") ? String(o("project")!.name ?? "") : null };
}

function pickContact(raw: Record<string, unknown>): MocoContact {
  const c = raw.company && typeof raw.company === "object" ? (raw.company as Record<string, unknown>) : null;
  return { id: Number(raw.id), firstname: String(raw.firstname ?? ""), lastname: String(raw.lastname ?? ""), companyId: c ? Number(c.id) : null, jobPosition: raw.job_position ? String(raw.job_position) : null };
}

export class MocoConfigError extends Error {}

/** Whitelist der Nutzerfelder – alles andere (IBAN, Adresse, Geburtstag …) wird verworfen. */
export function pickUser(raw: Record<string, unknown>): MocoUser {
  const unit = raw.unit as { id: number; name: string } | null | undefined;
  const role = raw.role as { id: number; name: string } | null | undefined;
  return {
    id: Number(raw.id),
    firstname: String(raw.firstname ?? ""),
    lastname: String(raw.lastname ?? ""),
    email: raw.email ? String(raw.email).toLowerCase() : null,
    active: raw.active !== false,
    external: raw.external === true || raw.extern === true,
    unit: unit ? { id: Number(unit.id), name: String(unit.name) } : null,
    role: role ? { id: Number(role.id), name: String(role.name) } : null,
    updated_at: raw.updated_at ? String(raw.updated_at) : undefined,
  };
}

export function pickProject(raw: Record<string, unknown>): MocoProject {
  const rel = (k: string) => (raw[k] && typeof raw[k] === "object" ? (raw[k] as Record<string, unknown>) : null);
  const customer = rel("customer");
  const leader = rel("leader");
  const group = rel("project_group");
  const deal = rel("deal");
  const contracts = Array.isArray(raw.contracts) ? (raw.contracts as Record<string, unknown>[]) : [];
  return {
    id: Number(raw.id),
    identifier: raw.identifier ? String(raw.identifier) : null,
    name: String(raw.name ?? ""),
    active: raw.active !== false,
    billable: raw.billable !== false,
    start_date: raw.start_date ? String(raw.start_date) : null,
    finish_date: raw.finish_date ? String(raw.finish_date) : null,
    hourly_rate: raw.hourly_rate == null ? null : Number(raw.hourly_rate),
    currency: raw.currency ? String(raw.currency) : null,
    customer: customer ? { id: Number(customer.id), name: String(customer.name) } : null,
    leader: leader ? { id: Number(leader.id), firstname: String(leader.firstname ?? ""), lastname: String(leader.lastname ?? "") } : null,
    project_group: group ? { id: Number(group.id), name: String(group.name) } : null,
    deal: deal ? { id: Number(deal.id), name: String(deal.name ?? "") } : null,
    tags: Array.isArray(raw.tags) ? (raw.tags as unknown[]).map(String) : [],
    contracts: contracts.map((c) => ({
      id: Number(c.id),
      user_id: Number(c.user_id),
      firstname: String(c.firstname ?? ""),
      lastname: String(c.lastname ?? ""),
      billable: c.billable !== false,
      active: c.active !== false,
      budget: c.budget == null ? null : Number(c.budget),
      hourly_rate: c.hourly_rate == null ? null : Number(c.hourly_rate),
    })),
    updated_at: raw.updated_at ? String(raw.updated_at) : undefined,
    custom_properties: raw.custom_properties && typeof raw.custom_properties === "object" ? Object.fromEntries(Object.entries(raw.custom_properties as Record<string, unknown>).map(([k, v]) => [k, v == null ? "" : String(v)])) : undefined,
    tasks: Array.isArray(raw.tasks) ? (raw.tasks as Record<string, unknown>[]).map((t) => ({ id: Number(t.id), name: String(t.name ?? ""), budget: t.budget == null ? null : Number(t.budget), hourlyRate: t.hourly_rate == null ? null : Number(t.hourly_rate), active: t.active !== false, billable: t.billable !== false })) : undefined,
    billing_variant: raw.billing_variant === "project" || raw.billing_variant === "task" || raw.billing_variant === "user" ? raw.billing_variant : null,
  };
}

function pickCompany(raw: Record<string, unknown>): MocoCompany {
  return { id: Number(raw.id), type: (raw.type as MocoCompany["type"]) ?? "customer", name: String(raw.name ?? ""), identifier: raw.identifier ? String(raw.identifier) : null, active: raw.active !== false, updated_at: raw.updated_at ? String(raw.updated_at) : undefined };
}

export function pickDeal(raw: Record<string, unknown>): MocoDeal {
  const rel = (k: string) => (raw[k] && typeof raw[k] === "object" ? (raw[k] as Record<string, unknown>) : null);
  const company = rel("company");
  const user = rel("user");
  const cat = rel("category") ?? rel("deal_category");
  return {
    id: Number(raw.id),
    name: String(raw.name ?? ""),
    status: (String(raw.status ?? "potential") as MocoDeal["status"]),
    money: raw.money == null ? 0 : Number(raw.money),
    currency: String(raw.currency ?? "EUR"),
    reminder_date: raw.reminder_date ? String(raw.reminder_date) : null,
    company: company ? { id: Number(company.id), name: String(company.name ?? "") } : null,
    user: user ? { id: Number(user.id), firstname: String(user.firstname ?? ""), lastname: String(user.lastname ?? "") } : null,
    category: cat ? { id: Number(cat.id), name: String(cat.name ?? "") } : null,
    info: raw.info ? String(raw.info) : null,
    tags: Array.isArray(raw.tags) ? (raw.tags as unknown[]).map(String) : [],
  };
}

function pickDealCategory(raw: Record<string, unknown>): MocoDealCategory {
  return { id: Number(raw.id), name: String(raw.name ?? ""), probability: raw.probability == null ? 0 : Number(raw.probability) };
}

function pickGroup(raw: Record<string, unknown>): MocoProjectGroup {
  const company = raw.company && typeof raw.company === "object" ? (raw.company as Record<string, unknown>) : null;
  const user = raw.user && typeof raw.user === "object" ? (raw.user as Record<string, unknown>) : null;
  return {
    id: Number(raw.id),
    name: String(raw.name ?? ""),
    company: company ? { id: Number(company.id), name: String(company.name) } : null,
    user: user ? { id: Number(user.id), firstname: String(user.firstname ?? ""), lastname: String(user.lastname ?? "") } : null,
    projects: Array.isArray(raw.projects) ? (raw.projects as Record<string, unknown>[]).map((p) => ({ id: Number(p.id), name: String(p.name ?? "") })) : undefined,
  };
}

// ---------------------------------------------------------------------------
// HTTP-Client (Produktion)
// ---------------------------------------------------------------------------

export class HttpMocoClient implements MocoClient, MocoWriteClient, MocoTimeClient {
  readonly kind = "http" as const;
  constructor(private readonly subdomain: string, private readonly apiKey: string, private readonly fetchImpl: typeof fetch = fetch) {}

  /** Lesende Aufrufe: ausschließlich GET. */
  private async get(url: URL | string): Promise<Response> {
    return this.fetchImpl(url, { method: "GET", headers: { Authorization: `Token token=${this.apiKey}`, Accept: "application/json" } });
  }

  /** Schreibende Aufrufe laufen nur über die benannten Methoden (Leads anlegen/ändern/löschen, Firmen und Projekte bei
   *  Angebot & Bestellung, Projektende, Zeiteinträge im Timesheet-Pilot). Gelöscht wird nur, was der Accountmeister
   *  selbst angelegt hat. */
  private async post(pathname: string, body: unknown, method: "POST" | "PUT" | "DELETE" = "POST"): Promise<Response> {
    return this.fetchImpl(`https://${this.subdomain}.mocoapp.com/api/v1/${pathname}`, {
      method,
      headers: { Authorization: `Token token=${this.apiKey}`, Accept: "application/json", "Content-Type": "application/json" },
      ...(method === "DELETE" ? {} : { body: JSON.stringify(body) }),
    });
  }

  private async getAll(pathname: string, params: Record<string, string | undefined> = {}): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    // e162: früher war bei 50 Seiten (5.000 Zeilen) stillschweigend Schluss – bei den Zeiteinträgen eines Monats fehlten
    // dann genau die zuletzt angelegten, also nachgebuchte Stunden. Jetzt bis zum Ende; reicht selbst das nicht, wird
    // der Abruf als Fehler gemeldet statt unvollständig weiterzurechnen.
    const MAX_PAGES = 1000;
    for (let page = 1; page <= MAX_PAGES + 1; page++) {
      if (page > MAX_PAGES) throw new Error(`Moco ${pathname}: mehr als ${MAX_PAGES * 100} Zeilen – Abruf unvollständig`);
      const url = new URL(`https://${this.subdomain}.mocoapp.com/api/v1/${pathname}`);
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, v);
      url.searchParams.set("page", String(page));
      url.searchParams.set("per_page", "100");
      const res = await this.get(url);
      if (res.status === 429) {
        // Ratenbegrenzung: kurz warten und dieselbe Seite erneut holen
        await new Promise((r) => setTimeout(r, 5000));
        page--;
        continue;
      }
      if (!res.ok) throw new Error(`Moco ${pathname}: HTTP ${res.status}`);
      const body = (await res.json()) as unknown;
      const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : [];
      out.push(...rows);
      const total = Number(res.headers.get("X-Total") ?? "0");
      if (rows.length < 100 || (total && out.length >= total)) break;
    }
    return out;
  }

  async users(opts: { includeArchived?: boolean } = {}) {
    return (await this.getAll("users", { include_archived: opts.includeArchived ? "true" : undefined })).map(pickUser);
  }
  async companies(opts: { type?: "customer" | "supplier" | "organization" } = {}) {
    return (await this.getAll("companies", { type: opts.type })).map(pickCompany);
  }
  async projectGroups() {
    return (await this.getAll("projects/groups")).map(pickGroup);
  }
  async projects(opts: { includeArchived?: boolean; updatedFrom?: string } = {}) {
    return (await this.getAll("projects", { include_archived: opts.includeArchived ? "true" : undefined, include_company: "true", updated_from: opts.updatedFrom })).map(pickProject);
  }
  async project(id: number) {
    const url = `https://${this.subdomain}.mocoapp.com/api/v1/projects/${id}`;
    const res = await this.get(url);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Moco projects/${id}: HTTP ${res.status}`);
    return pickProject((await res.json()) as Record<string, unknown>);
  }
  async dealCategories() {
    return (await this.getAll("deal_categories")).map(pickDealCategory);
  }
  async deals() {
    return (await this.getAll("deals")).map(pickDeal);
  }
  async createDeal(payload: MocoDealCreate) {
    const res = await this.post("deals", payload);
    if (!res.ok) {
      let detail = "";
      try {
        detail = JSON.stringify(await res.json()).slice(0, 300);
      } catch {
        /* keine Details */
      }
      throw new Error(`Moco deals (anlegen): HTTP ${res.status}${detail ? ` – ${detail}` : ""}`);
    }
    return pickDeal((await res.json()) as Record<string, unknown>);
  }
  // e70: Schreibzugriffe des Auftragseingangs
  private async write(pathname: string, body: unknown, what: string, method: "POST" | "PUT" = "POST"): Promise<Record<string, unknown>> {
    const res = await this.post(pathname, body, method);
    if (!res.ok) {
      let detail = "";
      try {
        detail = JSON.stringify(await res.json()).slice(0, 400);
      } catch {
        /* keine Details */
      }
      const err = new Error(`Moco ${what}: HTTP ${res.status}${detail ? ` – ${detail}` : ""}`) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    return (await res.json()) as Record<string, unknown>;
  }
  async createCompany(p: { name: string; type: "customer"; currency: string }) {
    return pickCompany(await this.write("companies", p, "Firma anlegen"));
  }
  async contacts(term: string) {
    return (await this.getAll("contacts/people", { term })).map(pickContact);
  }
  async createContact(p: { lastname: string; firstname?: string; gender: "F" | "M" | "U"; company_id: number; job_position?: string }) {
    return pickContact(await this.write("contacts/people", p, "Kontakt anlegen"));
  }
  async updateDeal(id: number, p: Partial<{ name: string; status: MocoDeal["status"]; company_id: number; money: number; deal_category_id: number }>) {
    return pickDeal(await this.write(`deals/${id}`, p, "Lead ändern", "PUT"));
  }
  async deleteDeal(id: number) {
    const res = await this.post(`deals/${id}`, {}, "DELETE");
    if (!res.ok && res.status !== 404) throw new Error(`Moco Lead löschen ${id}: HTTP ${res.status} ${await HttpMocoClient.detail(res)}`.trim());
  }
  async createProject(p: MocoProjectCreate) {
    return pickProject(await this.write("projects", p, "Projekt anlegen"));
  }
  async createProjectTask(projectId: number, p: { name: string; billable: boolean; hourly_rate?: number; budget?: number }) {
    const r = await this.write(`projects/${projectId}/tasks`, p, "Leistung anlegen");
    return { id: Number(r.id), name: String(r.name ?? p.name) };
  }
  async createProjectContract(projectId: number, p: { user_id: number; billable: boolean; active: boolean; hourly_rate?: number; budget?: number }) {
    const r = await this.write(`projects/${projectId}/contracts`, p, "Person eintragen");
    return { id: Number(r.id) };
  }
  async removeProjectContract(projectId: number, contractId: number) {
    const del = await this.post(`projects/${projectId}/contracts/${contractId}`, {}, "DELETE");
    if (del.ok || del.status === 404) return;
    const off = await this.post(`projects/${projectId}/contracts/${contractId}`, { active: false }, "PUT");
    if (!off.ok) throw new Error(`Moco Zuweisung entfernen ${contractId}: HTTP ${del.status}/${off.status} ${await HttpMocoClient.detail(off)}`.trim());
  }
  async updateProjectContract(projectId: number, contractId: number, p: { active?: boolean; budget?: number }) {
    const res = await this.post(`projects/${projectId}/contracts/${contractId}`, p, "PUT");
    if (!res.ok) throw new Error(`Moco Zuweisung ändern ${contractId}: HTTP ${res.status} ${await HttpMocoClient.detail(res)}`.trim());
  }
  async invoices(p: { from: string; to: string; status?: string[] }) {
    return (await this.getAll("invoices", { date_from: p.from, date_to: p.to, status: p.status?.length ? p.status.join(",") : undefined })).map(pickInvoice);
  }
  async invoicePayments(p: { from: string; to: string }) {
    return (await this.getAll("invoices/payments", { date_from: p.from, date_to: p.to })).map(pickPayment);
  }
  // e93: Zeiterfassung
  async activities(p: { from: string; to: string; projectId?: number; userId?: number }) {
    return (await this.getAll("activities", { from: p.from, to: p.to, project_id: p.projectId ? String(p.projectId) : undefined, user_id: p.userId ? String(p.userId) : undefined })).map(pickActivity);
  }
  async projectTasks(projectId: number) {
    return (await this.getAll(`projects/${projectId}/tasks`)).map((t) => ({ id: Number(t.id), name: String(t.name ?? ""), active: t.active !== false, billable: t.billable !== false }));
  }
  private async asUser(pathname: string, method: "POST" | "DELETE", asUserId: number, body?: unknown): Promise<Response> {
    for (let i = 0; i < 4; i++) {
      const res = await this.fetchImpl(`https://${this.subdomain}.mocoapp.com/api/v1/${pathname}`, {
        method,
        headers: { Authorization: `Token token=${this.apiKey}`, Accept: "application/json", "Content-Type": "application/json", "X-IMPERSONATE-USER-ID": String(asUserId) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.status !== 429) return res;
      await new Promise((r) => setTimeout(r, 5000));
    }
    throw new Error(`Moco ${pathname}: Ratenbegrenzung`);
  }
  private static async detail(res: Response): Promise<string> {
    try {
      return JSON.stringify(await res.json()).slice(0, 300);
    } catch {
      return "";
    }
  }
  async createActivity(p: { date: string; project_id: number; task_id: number; hours: number; description: string }, asUserId: number) {
    const res = await this.asUser("activities", "POST", asUserId, p);
    if (!res.ok) throw new Error(`Moco Zeit buchen ${p.date}: HTTP ${res.status} ${await HttpMocoClient.detail(res)}`.trim());
    return pickActivity((await res.json()) as Record<string, unknown>);
  }
  async deleteActivity(id: number, asUserId: number) {
    const res = await this.asUser(`activities/${id}`, "DELETE", asUserId);
    if (!res.ok && res.status !== 404) throw new Error(`Moco Zeit löschen ${id}: HTTP ${res.status} ${await HttpMocoClient.detail(res)}`.trim());
  }
  async updateProjectFinishDate(projectId: number, finishDate: string, extra: { orderNumber?: string | null } = {}) {
    const res = await this.post(`projects/${projectId}`, { finish_date: finishDate, ...(extra.orderNumber ? { custom_properties: { Bestellnummer: extra.orderNumber } } : {}) }, "PUT");
    if (!res.ok) {
      let detail = "";
      try {
        detail = JSON.stringify(await res.json()).slice(0, 300);
      } catch {
        /* keine Details */
      }
      throw new Error(`Moco projects/${projectId} (Ende setzen): HTTP ${res.status}${detail ? ` – ${detail}` : ""}`);
    }
    return pickProject((await res.json()) as Record<string, unknown>);
  }
}

// ---------------------------------------------------------------------------
// Fixture-Client (Tests, Entwicklung ohne Moco-Zugang) – liest JSON-Dateien im Format der Moco-API
// ---------------------------------------------------------------------------

export class FixtureMocoClient implements MocoClient, MocoWriteClient, MocoTimeClient {
  readonly kind = "fixture" as const;
  constructor(private readonly dir: string) {}
  private async load(name: string): Promise<Record<string, unknown>[]> {
    try {
      const txt = await readFile(path.join(this.dir, `${name}.json`), "utf8");
      const parsed = JSON.parse(txt) as unknown;
      return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
    } catch {
      return [];
    }
  }
  async users(opts: { includeArchived?: boolean } = {}) {
    const rows = (await this.load("users")).map(pickUser);
    return opts.includeArchived ? rows : rows.filter((u) => u.active);
  }
  async companies(opts: { type?: "customer" | "supplier" | "organization" } = {}) {
    const rows = [...(await this.load("companies")).map(pickCompany), ...FixtureMocoClient.createdCompanies];
    return opts.type ? rows.filter((c) => c.type === opts.type) : rows;
  }
  async projectGroups() {
    return (await this.load("project_groups")).map(pickGroup);
  }
  /** Im Prozess gesetzte Projektenden (Tests, Entwicklung) */
  private static finishDates = new Map<number, string>();
  private withOverrides(rows: MocoProject[]): MocoProject[] {
    return [...rows, ...FixtureMocoClient.createdProjects].map((p) => ({ ...(FixtureMocoClient.finishDates.has(p.id) ? { ...p, finish_date: FixtureMocoClient.finishDates.get(p.id)! } : p), ...(FixtureMocoClient.patches.get(p.id) ?? {}) }));
  }
  /** Tests: Änderung von Hand in Moco nachstellen */
  private static patches = new Map<number, Partial<MocoProject>>();
  static patchProject(id: number, patch: Partial<MocoProject>) { FixtureMocoClient.patches.set(id, { ...(FixtureMocoClient.patches.get(id) ?? {}), ...patch }); }
  static patchDeal(id: number, patch: Partial<MocoDeal>) { const d = FixtureMocoClient.createdDeals.find((x) => x.id === id); if (d) Object.assign(d, patch); }
  async projects(opts: { includeArchived?: boolean; updatedFrom?: string } = {}) {
    let rows = this.withOverrides((await this.load("projects")).map(pickProject));
    if (!opts.includeArchived) rows = rows.filter((p) => p.active);
    if (opts.updatedFrom) rows = rows.filter((p) => !p.updated_at || p.updated_at.slice(0, 10) >= opts.updatedFrom!);
    return rows;
  }
  async project(id: number) {
    return this.withOverrides((await this.load("projects")).map(pickProject)).find((p) => p.id === id) ?? null;
  }
  async updateProjectFinishDate(projectId: number, finishDate: string, extra: { orderNumber?: string | null } = {}) {
    const p = await this.project(projectId);
    if (!p) throw new Error(`Moco projects/${projectId} (Ende setzen): HTTP 404`);
    FixtureMocoClient.finishDates.set(projectId, finishDate);
    if (extra.orderNumber) FixtureMocoClient.written.push({ what: "project.order_number", payload: { projectId, orderNumber: extra.orderNumber } });
    return { ...p, finish_date: finishDate };
  }
  // e70: Schreibzugriffe im Speicher (Tests, Entwicklung); `written` protokolliert jede Anlage
  static written: { what: string; payload: unknown }[] = [];
  private static createdCompanies: MocoCompany[] = [];
  private static createdContacts: MocoContact[] = [];
  private static createdProjects: MocoProject[] = [];
  private static seq = 70000;
  static resetWrites() {
    FixtureMocoClient.written = [];
    FixtureMocoClient.createdCompanies = [];
    FixtureMocoClient.createdContacts = [];
    FixtureMocoClient.createdProjects = [];
    FixtureMocoClient.patches.clear();
  }
  async createCompany(p: { name: string; type: "customer"; currency: string }) {
    const c: MocoCompany = { id: ++FixtureMocoClient.seq, type: "customer", name: p.name, identifier: null, active: true };
    FixtureMocoClient.createdCompanies.push(c);
    FixtureMocoClient.written.push({ what: "company", payload: p });
    return c;
  }
  async contacts(term: string) {
    return FixtureMocoClient.createdContacts.filter((c) => `${c.firstname} ${c.lastname}`.toLowerCase().includes(term.toLowerCase()));
  }
  async createContact(p: { lastname: string; firstname?: string; gender: "F" | "M" | "U"; company_id: number; job_position?: string }) {
    const c: MocoContact = { id: ++FixtureMocoClient.seq, firstname: p.firstname ?? "", lastname: p.lastname, companyId: p.company_id, jobPosition: p.job_position ?? null };
    FixtureMocoClient.createdContacts.push(c);
    FixtureMocoClient.written.push({ what: "contact", payload: p });
    return c;
  }
  async updateDeal(id: number, p: Partial<{ name: string; status: MocoDeal["status"]; company_id: number; money: number; deal_category_id: number }>) {
    const d = (await this.deals()).find((x) => x.id === id);
    if (!d) throw new Error(`Moco Lead ändern: HTTP 404`);
    if (p.status) d.status = p.status;
    if (p.name) d.name = p.name;
    FixtureMocoClient.written.push({ what: "deal.update", payload: { id, ...p } });
    return d;
  }
  async deleteDeal(id: number) {
    FixtureMocoClient.written.push({ what: "deal.delete", payload: { id } });
    FixtureMocoClient.createdDeals = FixtureMocoClient.createdDeals.filter((x) => x.id !== id);
  }
  async createProject(p: MocoProjectCreate) {
    const pr: MocoProject = { id: ++FixtureMocoClient.seq, identifier: `P${FixtureMocoClient.seq}`, name: p.name, active: true, billable: true, start_date: p.start_date, finish_date: p.finish_date, hourly_rate: p.hourly_rate ?? null, currency: p.currency, customer: { id: p.customer_id, name: "" }, leader: { id: p.leader_id, firstname: "", lastname: "" }, project_group: null, deal: p.deal_id ? { id: p.deal_id, name: "" } : null, tags: p.tags ?? [], contracts: [{ id: ++FixtureMocoClient.seq, user_id: p.leader_id, firstname: "Projekt", lastname: "Leitung", billable: true, active: true, budget: null, hourly_rate: null }], custom_properties: p.custom_properties };
    FixtureMocoClient.createdProjects.push(pr);
    FixtureMocoClient.written.push({ what: "project", payload: p });
    return pr;
  }
  async createProjectTask(projectId: number, p: { name: string; billable: boolean; hourly_rate?: number; budget?: number }) {
    FixtureMocoClient.written.push({ what: "task", payload: { projectId, ...p } });
    return { id: ++FixtureMocoClient.seq, name: p.name };
  }
  async createProjectContract(projectId: number, p: { user_id: number; billable: boolean; active: boolean; hourly_rate?: number; budget?: number }) {
    FixtureMocoClient.written.push({ what: "contract", payload: { projectId, ...p } });
    return { id: ++FixtureMocoClient.seq };
  }
  async removeProjectContract(projectId: number, contractId: number) {
    FixtureMocoClient.written.push({ what: "contract.remove", payload: { projectId, contractId } });
    const pr = FixtureMocoClient.createdProjects.find((x) => x.id === projectId);
    if (pr) pr.contracts = pr.contracts.filter((c) => c.id !== contractId);
  }
  async updateProjectContract(projectId: number, contractId: number, p: { active?: boolean; budget?: number }) {
    if (FixtureMocoClient.failContractUpdate) throw new Error("Moco Zuweisung ändern: HTTP 503");
    FixtureMocoClient.written.push({ what: "contract.update", payload: { projectId, contractId, ...p } });
  }
  static failContractUpdate = false;
  // e93: Zeiterfassung im Speicher; Tests legen „fremde“ Einträge mit addActivity an
  static activityRows: (MocoActivity & { userId: number })[] = [];
  static taskRows = new Map<number, MocoTask[]>();
  static failDates = new Set<string>();
  static addActivity(a: Omit<MocoActivity, "id"> & { userId: number }) { const row = { ...a, id: ++FixtureMocoClient.seq }; FixtureMocoClient.activityRows.push(row); return row; }
  static resetActivities() { FixtureMocoClient.activityRows = []; FixtureMocoClient.taskRows.clear(); FixtureMocoClient.failDates.clear(); FixtureMocoClient.invoiceRows = []; FixtureMocoClient.paymentRows = []; }
  static invoiceRows: MocoInvoice[] = [];
  async invoices(p: { from: string; to: string; status?: string[] }) {
    return FixtureMocoClient.invoiceRows.filter((i) => i.date >= p.from && i.date <= p.to && (!p.status?.length || p.status.includes(i.status))).map((i) => ({ ...i }));
  }
  static paymentRows: MocoPayment[] = [];
  async invoicePayments(p: { from: string; to: string }) {
    return FixtureMocoClient.paymentRows.filter((x) => x.date >= p.from && x.date <= p.to).map((x) => ({ ...x }));
  }
  async activities(p: { from: string; to: string; projectId?: number; userId?: number }) {
    return FixtureMocoClient.activityRows.filter((a) => a.date >= p.from && a.date <= p.to && (!p.projectId || a.projectId === p.projectId) && (!p.userId || a.userId === p.userId)).map((a) => ({ ...a }));
  }
  async projectTasks(projectId: number) {
    return FixtureMocoClient.taskRows.get(projectId) ?? [{ id: 5000 + (projectId % 1000), name: "Beratung", active: true, billable: true }];
  }
  async createActivity(p: { date: string; project_id: number; task_id: number; hours: number; description: string }, asUserId: number) {
    if (FixtureMocoClient.failDates.has(p.date)) throw new Error(`Moco Zeit buchen ${p.date}: HTTP 422 {"message":"Zeitraum gesperrt"}`);
    FixtureMocoClient.written.push({ what: "activity", payload: { ...p, asUserId } });
    return FixtureMocoClient.addActivity({ date: p.date, hours: p.hours, description: p.description, billed: false, locked: false, projectId: p.project_id, taskId: p.task_id, userId: asUserId });
  }
  async deleteActivity(id: number, asUserId: number) {
    const a = FixtureMocoClient.activityRows.find((x) => x.id === id);
    if (a?.billed || a?.locked) throw new Error(`Moco Zeit löschen ${id}: HTTP 422 {"message":"abgerechnet"}`);
    FixtureMocoClient.written.push({ what: "activity.delete", payload: { id, asUserId } });
    FixtureMocoClient.activityRows = FixtureMocoClient.activityRows.filter((x) => x.id !== id);
  }
  /** Angelegte Leads bleiben nur im Prozess (Tests, Entwicklung); neue IDs ab 90001. */
  private static createdDeals: MocoDeal[] = [];
  async dealCategories() {
    const rows = (await this.load("deal_categories")).map(pickDealCategory);
    return rows.length ? rows : [{ id: 1, name: "Kontakt", probability: 10 }, { id: 2, name: "Qualifiziert", probability: 40 }, { id: 3, name: "Angebot", probability: 70 }];
  }
  async deals() {
    return [...(await this.load("deals")).map(pickDeal), ...FixtureMocoClient.createdDeals];
  }
  async createDeal(payload: MocoDealCreate) {
    const cats = await this.dealCategories();
    const cat = cats.find((c) => c.id === payload.deal_category_id) ?? null;
    const companies = await this.companies();
    const company = companies.find((c) => c.id === payload.company_id) ?? null;
    const user = (await this.users({ includeArchived: true })).find((u) => u.id === payload.user_id) ?? null;
    const deal: MocoDeal = {
      id: 90001 + FixtureMocoClient.createdDeals.length,
      name: payload.name,
      status: payload.status ?? "potential",
      money: payload.money,
      currency: payload.currency,
      reminder_date: payload.reminder_date,
      company: company ? { id: company.id, name: company.name } : null,
      user: user ? { id: user.id, firstname: user.firstname, lastname: user.lastname } : null,
      category: cat ? { id: cat.id, name: cat.name } : null,
      info: payload.info ?? null,
      tags: payload.tags ?? [],
    };
    FixtureMocoClient.createdDeals.push(deal);
    return deal;
  }
}

/** Freelancer in Moco: Mitglied des Freelancer-Teams (Name konfigurierbar; zusätzlich alles, was nach „Freelancer/Extern/Freiberufler“
 *  klingt) oder in Moco als extern (`extern`/`external`) markiert. */
export function isFreelancerMocoUser(u: { unit: { name: string } | null; external: boolean }): boolean {
  const configured = getConfig().MOCO_FREELANCER_UNIT.trim().toLowerCase();
  const unit = (u.unit?.name ?? "").trim().toLowerCase();
  if (unit && unit === configured) return true;
  if (/freelanc|extern|freiberuf|subunternehm|partner/.test(unit)) return true;
  return u.external === true;
}

/** Technische Konten (z. B. der Key-Inhaber) werden nicht als Personen übernommen. */
export function isIgnoredMocoUser(u: { email: string | null; firstname: string; lastname: string }): boolean {
  const ignore = getConfig().MOCO_IGNORE_EMAILS.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (u.email && ignore.includes(u.email.toLowerCase())) return true;
  return /accountmeister|salesagent/i.test(`${u.firstname} ${u.lastname}`);
}

/** Interner Moco-Kunde (Verve selbst)? Interne Projekte werden nie importiert oder als neu gemeldet (Etappe 48). */
export function isInternalMocoCompany(name: string | null | undefined): boolean {
  if (!name) return false;
  const n = name.toLowerCase().replace(/\b(gmbh|ag|se|kg|co)\b/g, " ").replace(/[^a-zäöüß0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  return getConfig().MOCO_INTERNAL_COMPANIES.split(",").map((x) => x.trim().toLowerCase().replace(/\b(gmbh|ag|se|kg|co)\b/g, " ").replace(/[^a-zäöüß0-9 ]/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean).some((x) => n === x || n.startsWith(`${x} `));
}

export function mocoEnabled(): boolean {
  const c = getConfig();
  return c.MOCO_MODE === "fixture" || (c.MOCO_MODE === "http" && !!c.MOCO_SUBDOMAIN && !!c.MOCO_API_KEY);
}

export function getMocoClient(): MocoFullClient {
  const c = getConfig();
  if (c.MOCO_MODE === "fixture") return new FixtureMocoClient(c.MOCO_FIXTURE_DIR);
  if (c.MOCO_MODE === "http") {
    if (!c.MOCO_SUBDOMAIN || !c.MOCO_API_KEY) throw new MocoConfigError("MOCO_SUBDOMAIN und MOCO_API_KEY fehlen.");
    return new HttpMocoClient(c.MOCO_SUBDOMAIN, c.MOCO_API_KEY);
  }
  throw new MocoConfigError("Die Moco-Anbindung ist nicht eingeschaltet (MOCO_MODE=off).");
}

export function mocoDealUrl(dealId: number): string | null {
  const c = getConfig();
  return c.MOCO_SUBDOMAIN ? `https://${c.MOCO_SUBDOMAIN}.mocoapp.com/deals/${dealId}` : null;
}

export function mocoInvoiceUrl(invoiceId: number): string | null {
  const c = getConfig();
  return c.MOCO_SUBDOMAIN ? `https://${c.MOCO_SUBDOMAIN}.mocoapp.com/invoices/${invoiceId}` : null;
}

export function mocoProjectUrl(projectId: number): string | null {
  const c = getConfig();
  return c.MOCO_SUBDOMAIN ? `https://${c.MOCO_SUBDOMAIN}.mocoapp.com/projects/${projectId}` : null;
}

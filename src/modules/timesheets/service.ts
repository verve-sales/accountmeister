import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { getConfig } from "@/lib/config";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { fmtDate } from "@/lib/labels";
import { recordAudit } from "@/modules/audit/audit";
import { hasAnyContentRole, type Actor } from "@/modules/identity/actor";
import { isBackoffice } from "@/modules/conversion/profile";
import { canonicalMime, extensionOf, extractDocumentText } from "@/modules/documents/extract";
import { readStoredFile, relativePathFor, storeFile } from "@/modules/documents/storage";
import { addWorkdays, holidaysNrw, isWorkday, plusDaysIso, todayIso } from "@/modules/work/calendar";
import { bookingFor } from "./booking";
import { billingState, normRoute, proofOpen, settled, type BillingRoute, type BillingState } from "./billing";
import { MAX_HOURS_PER_DAY, daysOf, fmtHours, lastFirst, mentionsPerson, parseTimesheetText, sumHours, tooLongDays, type TsEntry, type TsParse } from "./parse";
import { ABRECHENBAR } from "@/modules/kennzahlen/regeln";

/**
 * e92: Timesheets, Stufe 1 – hochladen, lesen, prüfen, bestätigen, in SharePoint ablegen; Monatstafel für das Backoffice.
 * Noch kein Buchen in Moco (Stufe 2) und keine Fristen-Mails (Stufe 3). Konzept: Claude Doc „Konzept: Timesheets im Accountmeister“.
 *
 * Rechte: Berater (interne Person eines Einsatzes) sehen und laden nur ihre eigenen Einsätze. Das Backoffice (Team
 * „Backoffice“) lädt für Freelancer hoch, sieht die Monatstafel, stellt Freigabe-Regel und Abrechnungsweg ein und hakt
 * die Abrechnung ab. Sonst niemand bearbeitet etwas; der Stand erscheint an der Einsatzakte.
 */

export type TimesheetRow = typeof schema.timesheets.$inferSelect;
export type ApprovalRule = "UNTERSCHRIFT" | "APPROVED" | "KEINE";
export type { BillingRoute } from "./billing";
export const approvalLabel: Record<ApprovalRule, string> = { UNTERSCHRIFT: "Unterschrift des Kunden", APPROVED: "jede Zeile „Approved“", KEINE: "keine Freigabe nötig" };
export { routeLabel, routeShort, billingState, proofOpen, settled } from "./billing";
export const statusLabel: Record<string, string> = { ERWARTET: "fehlt", HOCHGELADEN: "zu bestätigen", BESTAETIGT: "bestätigt", KLAERUNG: "in Klärung" };

const ALLOWED = ["pdf", "xlsx", "csv", "txt"];

// ── Monate und Fristen ─────────────────────────────────────────────────
export const monthOfDate = (iso: string) => iso.slice(0, 7);
export function previousMonth(today = todayIso()): string {
  const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}
export function monthBounds(month: string): { from: string; to: string } {
  const from = `${month}-01`;
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return { from, to: plusDaysIso(d.toISOString().slice(0, 10), -1) };
}
/** n-ter Arbeitstag (NRW) nach Ende des Abrechnungsmonats – Berater 3, Backoffice 5. */
export const workdayAfter = (month: string, n: number) => addWorkdays(monthBounds(month).to, n);
export function monthLabel(month: string): string {
  const names = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
  return `${names.at(Number(month.slice(5, 7)) - 1) ?? month} ${month.slice(0, 4)}`;
}

// ── Einstellungen: Freigabe-Regel je Kunde, Abrechnungsweg je Einsatz ──
export type BookingMode = "AUS" | "PILOT" | "ALLE";
export type TsSettings = {
  approval: Record<string, ApprovalRule>;
  routes: Record<string, BillingRoute>;
  /** e189: Abrechnungsweg je Kunde – gilt für alle Einsätze des Kunden, solange am Einsatz nichts anderes steht */
  accountRoutes: Record<string, BillingRoute>;
  /** e93: Moco-Buchung – aus, nur Pilotpersonen oder alle */
  moco: { mode: BookingMode; pilot: string[] };
  /** e93: gewählte Moco-Leistung je Einsatz (wenn das Projekt mehrere hat) */
  tasks: Record<string, number>;
  /** e113: letzter Rechnungsabgleich mit Moco (Leserecht vorhanden?) */
  invoices?: { at: string; ok: boolean; note: string | null };
  /** e117: Monate, deren Umsatz je Person schon aus Moco nachgeladen ist */
  revenueMonths?: string[];
  /** e118: letzter Umsatz-Lauf (für die Anzeige in „Mein Team“) */
  revenueSync?: { at: string; ok: boolean; note: string | null };
  /** e123: Stand der nachgeladenen Monate (2 = mit [Credit]-Stunden) */
  revenueVersion?: number;
  /** e161: Tag, an dem zuletzt alle früheren Monate des Jahres vollständig aus Moco geladen wurden (wöchentlich neu) */
  revenueFullAt?: string;
};
export async function loadTsSettings(workspaceId: string): Promise<TsSettings> {
  const ws = await db.query.workspaces.findFirst({ where: eq(schema.workspaces.id, workspaceId), columns: { settings: true } });
  const t = ((ws?.settings ?? {}) as { timesheets?: Partial<TsSettings> }).timesheets ?? {};
  const routeMap = (m: unknown) => Object.fromEntries(Object.entries((m ?? {}) as Record<string, unknown>).map(([k, v]) => [k, normRoute(v)]).filter((x): x is [string, BillingRoute] => !!x[1]));
  return { approval: t.approval ?? {}, routes: routeMap(t.routes), accountRoutes: routeMap(t.accountRoutes), moco: { mode: t.moco?.mode ?? "AUS", pilot: t.moco?.pilot ?? [] }, tasks: t.tasks ?? {}, ...(t.invoices ? { invoices: t.invoices } : {}), ...(t.revenueMonths ? { revenueMonths: t.revenueMonths } : {}), ...(t.revenueSync ? { revenueSync: t.revenueSync } : {}), ...(t.revenueVersion ? { revenueVersion: t.revenueVersion } : {}), ...(t.revenueFullAt ? { revenueFullAt: t.revenueFullAt } : {}) };
}
export async function saveTsSettings(workspaceId: string, patch: (s: TsSettings) => TsSettings) {
  const ws = await db.query.workspaces.findFirst({ where: eq(schema.workspaces.id, workspaceId) });
  const settings = (ws?.settings ?? {}) as Record<string, unknown>;
  const next = patch(await loadTsSettings(workspaceId));
  await db.update(schema.workspaces).set({ settings: { ...settings, timesheets: next }, updatedAt: new Date() }).where(eq(schema.workspaces.id, workspaceId));
}
export async function setApprovalRule(actor: Actor, accountId: string, rule: string) {
  await requireBackoffice(actor);
  if (!["UNTERSCHRIFT", "APPROVED", "KEINE"].includes(rule)) throw new ValidationError("Unbekannte Freigabe-Regel.");
  await saveTsSettings(actor.workspaceId, (s) => ({ ...s, approval: { ...s.approval, [accountId]: rule as ApprovalRule } }));
  await recordAudit(db, actor, "timesheet.approval_rule", "ACCOUNT", accountId, { regel: rule });
}
/**
 * Abrechnungsweg einstellen (Backoffice). Am Einsatz – oder mit `forAccount` für den ganzen Kunden: dann gilt er für alle
 * Einsätze des Kunden, auch künftige; der Einsatz selbst folgt wieder dem Kunden. Berater stellen hier nichts ein.
 */
export async function setBillingRoute(actor: Actor, engagementId: string, route: string, forAccount = false) {
  await requireBackoffice(actor);
  if (route !== "RECHNUNG" && route !== "GUTSCHRIFT") throw new ValidationError("Unbekannter Abrechnungsweg.");
  const e = await db.query.engagements.findFirst({ where: and(eq(schema.engagements.id, engagementId), eq(schema.engagements.workspaceId, actor.workspaceId)), columns: { id: true, accountId: true } });
  if (!e) throw new NotFoundError("Einsatz");
  if (forAccount) {
    await saveTsSettings(actor.workspaceId, (s) => {
      const routes = { ...s.routes };
      delete routes[e.id];
      return { ...s, routes, accountRoutes: { ...s.accountRoutes, [e.accountId]: route } };
    });
    await recordAudit(db, actor, "timesheet.billing_route", "ACCOUNT", e.accountId, { weg: route, gilt: "alle Einsätze des Kunden" });
    return;
  }
  await saveTsSettings(actor.workspaceId, (s) => ({ ...s, routes: { ...s.routes, [engagementId]: route } }));
  await recordAudit(db, actor, "timesheet.billing_route", "ENGAGEMENT", engagementId, { weg: route });
}
/**
 * Abrechnungsweg: am Einsatz eingestellt, sonst der des Kunden, sonst Gutschriftverfahren, wenn der Einsatz über Hays
 * läuft (Kunde oder Vertragspartner im Auftragseingang), sonst Rechnung.
 */
export async function routesFor(workspaceId: string, engs: { id: string; accountId: string }[], settings: TsSettings): Promise<Map<string, BillingRoute>> {
  const out = new Map<string, BillingRoute>();
  const ids = engs.map((e) => e.id);
  const cases = ids.length ? await db.query.orderCases.findMany({ where: and(eq(schema.orderCases.workspaceId, workspaceId), inArray(schema.orderCases.engagementId, ids)), columns: { engagementId: true, partnerAccountId: true } }) : [];
  const accIds = [...new Set([...engs.map((e) => e.accountId), ...cases.map((c) => c.partnerAccountId).filter((x): x is string => !!x)])];
  const names = new Map((accIds.length ? await db.query.accounts.findMany({ where: inArray(schema.accounts.id, accIds), columns: { id: true, name: true } }) : []).map((a) => [a.id, a.name]));
  for (const e of engs) {
    const viaHays = /\bhays\b/i.test(names.get(e.accountId) ?? "") || cases.some((c) => c.engagementId === e.id && /\bhays\b/i.test(names.get(c.partnerAccountId ?? "") ?? ""));
    out.set(e.id, settings.routes[e.id] ?? settings.accountRoutes[e.accountId] ?? (viaHays ? "GUTSCHRIFT" : "RECHNUNG"));
  }
  return out;
}

// ── Rechte ─────────────────────────────────────────────────────────────
/**
 * e164: Timesheets für alle hochladen, lesen lassen, bestätigen, verschieben und zurückziehen – Backoffice (Team) und
 * Sales Operations (Rolle). Abrechnen, Klären, Freigabe-Regeln und Abrechnungsweg bleiben beim Backoffice.
 */
export async function canUploadForAll(actor: Actor): Promise<boolean> {
  return actor.roles.has("SALES_OPS") || (await isBackoffice(actor));
}
/** Monatstafel öffnen: wer für alle hochladen darf. Was dort nur das Backoffice darf, prüft die jeweilige Funktion. */
export async function canUseBoard(actor: Actor): Promise<boolean> {
  return canUploadForAll(actor);
}
async function requireBackoffice(actor: Actor) {
  if (!(await isBackoffice(actor))) throw new ForbiddenError("Das macht das Backoffice.");
}
/** Berater = interne Person mindestens eines Einsatzes (laufend oder in den letzten drei Monaten beendet). */
export async function isConsultant(actor: Actor): Promise<boolean> {
  const e = await db.query.engagements.findFirst({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), eq(schema.engagements.internalUserId, actor.userId)), columns: { id: true } });
  return !!e;
}
/** Nur-Berater: keine fachliche Rolle, kein Backoffice – sieht nur „Timesheet hochladen“. */
export async function isConsultantOnly(actor: Actor): Promise<boolean> {
  if (hasAnyContentRole(actor) || actor.roles.has("ADMIN") || actor.roles.has("CEO")) return false;
  if (await isBackoffice(actor)) return false;
  return isConsultant(actor);
}
async function requireEngagementForUpload(actor: Actor, engagementId: string) {
  const e = await db.query.engagements.findFirst({ where: and(eq(schema.engagements.id, engagementId), eq(schema.engagements.workspaceId, actor.workspaceId)) });
  if (!e) throw new NotFoundError("Einsatz");
  const backoffice = await isBackoffice(actor);
  if (e.internalUserId !== actor.userId && !backoffice && !actor.roles.has("SALES_OPS")) throw new ForbiddenError(e.freelancerId ? "Timesheets von Freelancern laden Sales Operations oder das Backoffice hoch." : "Das ist nicht dein Einsatz.");
  return { e, backoffice };
}

// ── Lesen und Prüfen ───────────────────────────────────────────────────
export type ReadOutcome = TsParse & { source: "REGEL" | "KI" | "KEINE" };

/** Regeln zuerst; findet keine Regel Tageswerte, liest die KI (wenn eingeschaltet). */
export async function readTimesheet(actor: Actor, text: string, fileName: string): Promise<ReadOutcome> {
  const rules = parseTimesheetText(text);
  if (rules.granularity !== "UNBEKANNT" || !text.trim()) return { ...rules, source: rules.entries.length ? "REGEL" : "KEINE" };
  const { getAIProvider } = await import("@/modules/ai");
  const provider = getAIProvider();
  if (!provider.info().enabled || !provider.readTimesheet) return { ...rules, source: "KEINE" };
  try {
    const { runAiJob, evidenceFound } = await import("@/modules/ai/jobs");
    const { timesheetReadSchema } = await import("@/modules/ai/schemas");
    const run = await runAiJob<{ granularity: string; entries: TsEntry[]; statedHours: number | null; orderNumbers: string[] }>(actor, { task: "TIMESHEET_READ", promptVersion: "timesheet-read.v1", inputText: text.slice(0, 30000), dedupeKey: `timesheet:${createHash("sha256").update(text).digest("hex")}` }, async (p, opts) => {
      const parsed = timesheetReadSchema.safeParse(await p.readTimesheet!({ text: text.slice(0, 30000), fileName }, opts));
      if (!parsed.success) throw new ValidationError("Die KI-Antwort entsprach nicht dem Schema.");
      let rejected = 0;
      const entries: TsEntry[] = [];
      for (const x of parsed.data.entries) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(x.date) || !(x.hours > 0) || x.hours > 24 || !evidenceFound(text, x.evidence)) { rejected++; continue; }
        entries.push({ date: x.date, hours: x.hours, approved: x.approved ?? null, note: (x.note ?? "").slice(0, 200) });
      }
      return { result: { ...parsed.data, entries }, itemCount: entries.length, rejectedCount: rejected };
    });
    const r = run.result;
    const c = new Map<string, number>();
    for (const e of r.entries) c.set(e.date.slice(0, 7), (c.get(e.date.slice(0, 7)) ?? 0) + 1);
    return { granularity: r.granularity === "WOCHE" ? "WOCHE" : r.entries.length ? "TAG" : "UNBEKANNT", entries: r.entries, statedHours: r.statedHours ?? null, statedDays: null, orderNumbers: [...new Set([...rules.orderNumbers, ...(r.orderNumbers ?? [])])], month: [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null, source: r.entries.length ? "KI" : "KEINE" };
  } catch {
    return { ...rules, source: "KEINE" };
  }
}

type EngLite = { plannedStart: string | null; actualStart: string | null; plannedEnd: string | null; actualEnd: string | null; orderReference: string | null };

/** Prüfung gegen den Einsatz – Hinweise, die nicht blockieren. */
export function checkTimesheet(r: TsParse, text: string, ctx: { e: EngLite; personName: string; month: string; rule: ApprovalRule; orderNumbers: string[] }): { checks: { level: "warn" | "info"; text: string }[]; approved: boolean | null } {
  const checks: { level: "warn" | "info"; text: string }[] = [];
  if (!r.entries.length) checks.push({ level: "warn", text: "Keine Tageswerte lesbar (z. B. ein Scan) – bitte die Gesamtstunden selbst eintragen." });
  if (ctx.personName && text.trim() && !mentionsPerson(text, ctx.personName)) checks.push({ level: "warn", text: `„${lastFirst(ctx.personName)}“ kommt im Timesheet nicht vor – richtige Person?` });
  const sum = sumHours(r.entries);
  if (r.statedHours !== null && r.entries.length && Math.abs(r.statedHours - sum) > 0.01) checks.push({ level: "warn", text: `Summe im Timesheet ${fmtHours(r.statedHours)} h, Tageszeilen ergeben ${fmtHours(sum)} h.` });
  const other = r.entries.filter((x) => x.date.slice(0, 7) !== ctx.month);
  if (other.length) checks.push({ level: "warn", text: `${other.length} ${other.length === 1 ? "Tag liegt" : "Tage liegen"} außerhalb von ${monthLabel(ctx.month)}.` });
  const start = ctx.e.actualStart ?? ctx.e.plannedStart;
  const end = ctx.e.actualEnd ?? ctx.e.plannedEnd;
  const outside = r.entries.filter((x) => (start && x.date < start) || (end && x.date > end));
  if (outside.length) checks.push({ level: "warn", text: `${outside.length} ${outside.length === 1 ? "Tag liegt" : "Tage liegen"} außerhalb der Laufzeit des Einsatzes (${start ? fmtDate(start) : "?"} – ${end ? fmtDate(end) : "offen"}).` });
  const off = r.entries.filter((x) => !isWorkday(x.date));
  if (off.length) checks.push({ level: "info", text: `${off.length} ${off.length === 1 ? "Eintrag" : "Einträge"} an Wochenende oder Feiertag (NRW): ${off.slice(0, 4).map((x) => fmtDate(x.date)).join(", ")}.` });
  // Bestellnummer: steht die des Einsatzes im Timesheet?
  const known = ctx.orderNumbers.filter(Boolean);
  if (known.length && text.trim()) {
    const digits = text.replace(/\s+/g, "");
    if (!known.some((n) => digits.includes(n.replace(/\s+/g, "")))) checks.push({ level: "warn", text: `Bestellnummer des Einsatzes (${known.join(", ")}) steht nicht im Timesheet${r.orderNumbers.length ? ` – dort: ${r.orderNumbers.join(", ")}` : ""}.` });
  }
  // Freigabe nach Regel des Kunden
  let approved: boolean | null = null;
  if (ctx.rule === "APPROVED") {
    const missing = r.entries.filter((x) => x.approved !== true);
    approved = r.entries.length > 0 && missing.length === 0;
    if (!approved) checks.push({ level: "warn", text: r.entries.length ? `${missing.length} ${missing.length === 1 ? "Zeile ist" : "Zeilen sind"} nicht „Approved“.` : "Freigabe „Approved“ nicht lesbar." });
  } else if (ctx.rule === "KEINE") approved = true;
  return { checks, approved };
}

// ── Hochladen ──────────────────────────────────────────────────────────
export type UploadFile = { name: string; type: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> };

async function fileBuffer(file: UploadFile | null): Promise<{ name: string; ext: string; buf: Buffer }> {
  if (!file || file.size === 0) throw new ValidationError("Bitte eine Datei auswählen.");
  if (file.size > getConfig().MAX_UPLOAD_MB * 1024 * 1024) throw new ValidationError(`Die Datei ist größer als ${getConfig().MAX_UPLOAD_MB} MB.`);
  const ext = extensionOf(file.name);
  if (!ext || !ALLOWED.includes(ext)) throw new ValidationError("Bitte das Timesheet als PDF oder Excel (.xlsx) hochladen.");
  return { name: file.name, ext, buf: Buffer.from(await file.arrayBuffer()) };
}

export async function uploadTimesheet(actor: Actor, input: { engagementId: string; month?: string; replace?: boolean }, file: UploadFile | null): Promise<{ ts: TimesheetRow; unchanged: boolean }> {
  const { e } = await requireEngagementForUpload(actor, input.engagementId);
  return uploadTimesheetBuffer(actor, { ...input, engagementId: e.id }, await fileBuffer(file));
}

async function uploadTimesheetBuffer(actor: Actor, input: { engagementId: string; month?: string; replace?: boolean }, f: { name: string; ext: string; buf: Buffer }): Promise<{ ts: TimesheetRow; unchanged: boolean }> {
  const { e, backoffice } = await requireEngagementForUpload(actor, input.engagementId);
  const file = { name: f.name };
  const ext = f.ext;
  const buf = f.buf;
  const sha = createHash("sha256").update(buf).digest("hex");
  // dieselbe Datei an einem anderen Vorgang → ablehnen; am selben → unverändert
  const same = await db.query.timesheets.findMany({ where: and(eq(schema.timesheets.workspaceId, actor.workspaceId), eq(schema.timesheets.sha256, sha)) });
  const sameOther = same.find((t) => t.engagementId !== e.id);
  if (sameOther) throw new ConflictError(`Diese Datei ist schon als Timesheet ${monthLabel(sameOther.month)} eines anderen Einsatzes hochgeladen – dort „anderem Einsatz zuordnen“ oder zurückziehen.`);
  const extract = await extractDocumentText(buf, ext as never);
  const read = await readTimesheet(actor, extract.text, file.name);
  if (read.granularity === "WOCHE") throw new ValidationError("Dieses Timesheet enthält nur Wochensummen. Gebucht wird je Tag – bitte den Export mit Tageswerten hochladen.");
  assertDailyLimit(read.entries, "upload");
  const month = read.month ?? (input.month && /^\d{4}-\d{2}$/.test(input.month) ? input.month : previousMonth());
  const existing = await db.query.timesheets.findFirst({ where: and(eq(schema.timesheets.engagementId, e.id), eq(schema.timesheets.month, month)) });
  if (existing && existing.sha256 === sha) return { ts: existing, unchanged: true };
  if (existing?.billedAt && !backoffice) throw new ForbiddenError(`${monthLabel(month)} ist schon abgerechnet – eine Korrektur bitte über das Backoffice.`);
  // e189: im Gutschriftverfahren liegt das Timesheet dann schon im Portal des Kunden
  if (existing?.creditRequestedAt && !backoffice) throw new ForbiddenError(`${monthLabel(month)} ist schon beim Kunden eingereicht – eine Korrektur bitte über das Backoffice.`);
  if (existing?.status === "BESTAETIGT" && !input.replace) throw new ValidationError(`Für ${monthLabel(month)} gibt es schon eine bestätigte Fassung vom ${fmtDate(existing.uploadedAt.toISOString().slice(0, 10))}. Zum Ersetzen „neue Fassung hochladen“ wählen.`);

  const [acc, person, settings, cases] = await Promise.all([
    db.query.accounts.findFirst({ where: eq(schema.accounts.id, e.accountId), columns: { id: true } }),
    personNameOf(e),
    loadTsSettings(actor.workspaceId),
    db.query.orderCases.findMany({ where: and(eq(schema.orderCases.engagementId, e.id), isNotNull(schema.orderCases.orderNumber)), columns: { orderNumber: true } }),
  ]);
  const rule: ApprovalRule = settings.approval[acc?.id ?? ""] ?? "UNTERSCHRIFT";
  const orderNumbers = [...new Set([e.orderReference, ...cases.map((c) => c.orderNumber)].filter((x): x is string => !!x))];
  const { checks, approved } = checkTimesheet(read, extract.text, { e, personName: person, month, rule, orderNumbers });
  if (read.source === "KI") checks.push({ level: "info", text: "Von der KI gelesen – jeder Tageswert hat eine Belegstelle im Dokument." });
  const versionNo = (existing?.versionNo ?? 0) + 1;
  const rel = relativePathFor(actor.workspaceId, `ts-${e.id}-${month}-v${versionNo}`, ext);
  await storeFile(rel, buf).catch(async (err) => {
    // gleiche Fassungsnummer schon im Dateisystem (z. B. nach abgebrochenem Upload) → mit Zeitstempel ablegen
    if (String((err as Error).message).includes("EEXIST")) return storeFile(relativePathFor(actor.workspaceId, `ts-${e.id}-${month}-v${versionNo}-${Date.now()}`, ext), buf);
    throw err;
  });
  const values = {
    status: "HOCHGELADEN", versionNo, fileName: file.name.slice(0, 255), mimeType: canonicalMime(ext as never), sha256: sha, storagePath: rel,
    entries: read.entries, readHours: read.entries.length ? String(sumHours(read.entries)) : null, statedHours: read.statedHours !== null ? String(read.statedHours) : null,
    orderNumbers: read.orderNumbers, checks, readSource: read.source, confirmedHours: null, customerApproved: approved, confirmedBy: null, confirmedAt: null, clarifyNote: null,
    // e93: Steht eine frühere Fassung schon in Moco, wird sie beim nächsten Bestätigen umgebucht
    mocoState: existing?.mocoActivities.length ? "VERALTET" : null, mocoError: null,
    uploadedBy: actor.userId, uploadedAt: new Date(), updatedAt: new Date(),
  };
  const ts = await db.transaction(async (tx) => {
    let row: TimesheetRow;
    if (existing) {
      const versions = [...existing.versions, { versionNo: existing.versionNo, fileName: existing.fileName, storagePath: existing.storagePath, uploadedAt: existing.uploadedAt.toISOString(), uploadedBy: existing.uploadedBy, hours: existing.confirmedHours ?? existing.readHours, spWebUrl: existing.spWebUrl }];
      [row] = await tx.update(schema.timesheets).set({ ...values, versions, spWebUrl: null, spDriveId: null, spItemId: null, spFileName: null, spError: null, version: existing.version + 1 }).where(eq(schema.timesheets.id, existing.id)).returning() as [TimesheetRow];
    } else {
      [row] = await tx.insert(schema.timesheets).values({ ...values, workspaceId: actor.workspaceId, engagementId: e.id, month }).returning() as [TimesheetRow];
    }
    await recordAudit(tx, actor, "timesheet.uploaded", "ENGAGEMENT", e.id, { monat: month, fassung: versionNo, stunden: values.readHours, gelesen: read.source });
    return row;
  });
  return { ts, unchanged: false };
}

async function personNameOf(e: { freelancerId: string | null; internalUserId: string | null; title: string }): Promise<string> {
  if (e.freelancerId) return (await db.query.freelancers.findFirst({ where: eq(schema.freelancers.id, e.freelancerId), columns: { displayName: true } }))?.displayName ?? e.title;
  if (e.internalUserId) return (await db.query.users.findFirst({ where: eq(schema.users.id, e.internalUserId), columns: { displayName: true } }))?.displayName ?? e.title;
  return e.title;
}

async function requireTimesheet(actor: Actor, id: string) {
  const ts = await db.query.timesheets.findFirst({ where: and(eq(schema.timesheets.id, id), eq(schema.timesheets.workspaceId, actor.workspaceId)) });
  if (!ts) throw new NotFoundError("Timesheet");
  const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, ts.engagementId) }))!;
  const backoffice = await isBackoffice(actor);
  const own = e.internalUserId === actor.userId;
  if (!own && !backoffice && !actor.roles.has("SALES_OPS")) throw new ForbiddenError("Dieses Timesheet bearbeiten der Berater, Sales Operations oder das Backoffice.");
  return { ts, e, backoffice, own };
}

/**
 * e176: Ein Timesheet mit mehr als 10 Stunden an einem Tag wird abgelehnt – beim Hochladen und beim Bestätigen, für
 * alle, die hochladen (Berater, Sales Operations, Backoffice). Die Meldung nennt die Tage. Genau 10 Stunden sind erlaubt.
 */
export function assertDailyLimit(entries: { date: string; hours: number }[], at: "upload" | "confirm"): void {
  const long = tooLongDays(entries);
  if (!long.length) return;
  const days = long.slice(0, 6).map((d) => `${fmtDate(d.date)} (${fmtHours(d.hours)} h)`).join(", ");
  const more = long.length > 6 ? ` und ${long.length - 6} weitere` : "";
  throw new ValidationError(
    `Mehr als ${MAX_HOURS_PER_DAY} Stunden an einem Tag werden nicht angenommen: ${days}${more}. ` +
      (at === "upload" ? "Das Timesheet wurde nicht gespeichert – bitte korrigieren und neu hochladen." : "Bitte die Tageswerte korrigieren oder ein korrigiertes Timesheet hochladen."),
  );
}

/**
 * Bestätigen – niederschwellig auf Basis der Gesamtstunden. Danach liegt das Original in SharePoint
 * (Bibliothek „Timesheets“, Ordner JJJJ-MM, „Nachname, Vorname – Kunde – JJJJ-MM“).
 */
export async function confirmTimesheet(actor: Actor, raw: Record<string, string | undefined> & { id?: string; hours?: string; customerApproved?: string; note?: string }): Promise<TimesheetRow> {
  const { ts, e, backoffice } = await requireTimesheet(actor, raw.id ?? "");
  if (ts.billedAt) throw new ValidationError("Dieser Monat ist schon abgerechnet.");
  if (ts.creditRequestedAt && !backoffice) throw new ForbiddenError("Dieser Monat ist schon beim Kunden eingereicht – eine Korrektur bitte über das Backoffice.");
  // e93: Tageswerte korrigieren (Felder day.<JJJJ-MM-TT> und newDate.n/newHours.n) – dann gilt die Summe der Tage
  const days = editedEntries(ts.entries, raw);
  const given = (raw.hours ?? "").trim();
  const hours = days ? sumHours(days) : given ? parseHours(given) : Number(ts.readHours ?? NaN);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 400) throw new ValidationError(days ? "Die Tageswerte ergeben keine gültige Summe." : "Bitte die Gesamtstunden des Monats eintragen (z. B. 160).");
  const entries = days ?? ts.entries;
  assertDailyLimit(entries, "confirm"); // gilt auch für Timesheets, die vor e176 hochgeladen wurden
  const approved = raw.customerApproved === "on" || raw.customerApproved === "true" ? true : ts.customerApproved;
  const corrected = ts.readHours !== null && Math.abs(Number(ts.readHours) - hours) > 0.01;
  const changedDays = days ? days.filter((d) => ts.entries.find((x) => x.date === d.date)?.hours !== d.hours).length + ts.entries.filter((x) => !days.some((d) => d.date === x.date)).length : 0;
  const note = raw.note ? ` – ${raw.note.slice(0, 200)}` : "";
  const checks = [...ts.checks];
  if (corrected) checks.push({ level: "warn" as const, text: `Summe beim Bestätigen geändert: gelesen ${fmtHours(ts.readHours)} h, bestätigt ${fmtHours(hours)} h${note}.` });
  else if (changedDays) checks.push({ level: "info" as const, text: `${changedDays} Tageswert(e) beim Bestätigen korrigiert${note}.` });
  const [u] = await db.update(schema.timesheets).set({ status: "BESTAETIGT", entries, confirmedHours: String(hours), customerApproved: approved ?? null, confirmedBy: actor.userId, confirmedAt: new Date(), checks, version: ts.version + 1, updatedAt: new Date() }).where(and(eq(schema.timesheets.id, ts.id), eq(schema.timesheets.version, ts.version))).returning();
  if (!u) throw new ConflictError();
  await recordAudit(db, actor, "timesheet.confirmed", "ENGAGEMENT", e.id, { monat: ts.month, stunden: hours, korrigiert: corrected, tageKorrigiert: changedDays });
  let out = (await fileToSharePoint(u, e).catch(async (err) => {
    const [x] = await db.update(schema.timesheets).set({ spError: (err as Error).message.slice(0, 300) }).where(eq(schema.timesheets.id, u.id)).returning();
    return x!;
  })) ?? u;
  // e93: Moco-Buchung für Pilotpersonen bzw. alle
  const { bookingApplies, bookTimesheet } = await import("./moco");
  if (await bookingApplies(actor.workspaceId, e, out)) out = await bookTimesheet(actor, out.id);
  return out;
}

export const parseHours = (s: string) => Number(s.trim().replace(/\s/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));

/** Korrigierte Tageswerte aus dem Formular; null, wenn keine Tagesfelder gesendet wurden. 0 oder leer entfernt den Tag. */
export function editedEntries(entries: TsEntry[], raw: Record<string, string | undefined>): TsEntry[] | null {
  const keys = Object.keys(raw).filter((k) => k.startsWith("day.") || k.startsWith("newDate."));
  if (!keys.length) return null;
  const out: TsEntry[] = [];
  for (const x of entries) {
    const v = raw[`day.${x.date}`];
    if (v === undefined) { out.push(x); continue; }
    const h = v.trim() ? parseHours(v) : 0;
    if (!Number.isFinite(h) || h < 0 || h > 24) throw new ValidationError(`Ungültiger Wert am ${fmtDate(x.date)}.`);
    if (h > 0) out.push({ ...x, hours: h });
  }
  for (const k of Object.keys(raw).filter((x) => x.startsWith("newDate."))) {
    const d = (raw[k] ?? "").trim();
    const hv = (raw[`newHours.${k.slice(8)}`] ?? "").trim();
    if (!d && !hv) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new ValidationError("Bitte für den zusätzlichen Tag ein Datum wählen.");
    const h = parseHours(hv);
    if (!Number.isFinite(h) || h <= 0 || h > 24) throw new ValidationError(`Ungültige Stunden am ${fmtDate(d)}.`);
    const same = out.find((x) => x.date === d);
    if (same) same.hours = Math.round((same.hours + h) * 100) / 100;
    else out.push({ date: d, hours: h, approved: null, note: "nachgetragen" });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

async function fileToSharePoint(ts: TimesheetRow, e: typeof schema.engagements.$inferSelect): Promise<TimesheetRow | null> {
  if (!ts.storagePath) return null;
  const { fileTimesheet } = await import("@/modules/sharepoint/documents");
  const [acc, person] = await Promise.all([db.query.accounts.findFirst({ where: eq(schema.accounts.id, e.accountId), columns: { name: true } }), personNameOf(e)]);
  const ext = (ts.fileName.split(".").pop() ?? "pdf").toLowerCase();
  const clean = (s: string) => s.replace(/\s*\(.*?\)\s*/g, " ").replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").trim();
  const name = `${clean(lastFirst(person))} – ${clean(acc?.name ?? "Kunde")} – ${ts.month}${ts.versionNo > 1 ? ` (Fassung ${ts.versionNo})` : ""}.${ext}`;
  const bytes = await readStoredFile(ts.storagePath);
  const res = await fileTimesheet({ month: ts.month, fileName: name, bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, fields: { Kunde: acc?.name ?? null, Person: clean(person), Bestellnummer: e.orderReference ?? null, MocoProjekt: e.mocoProjectId ? String(e.mocoProjectId) : null } });
  if (!res) return null;
  const [u] = await db.update(schema.timesheets).set({ spWebUrl: res.webUrl, spDriveId: res.driveId, spItemId: res.itemId, spFileName: name, spError: null }).where(eq(schema.timesheets.id, ts.id)).returning();
  return u ?? null;
}

/** Backoffice: in Klärung nehmen (mit Notiz) bzw. zurück zu „zu bestätigen“. */
export async function clarifyTimesheet(actor: Actor, raw: { id?: string; note?: string }) {
  const { ts, e, backoffice } = await requireTimesheet(actor, raw.id ?? "");
  if (!backoffice) throw new ForbiddenError("Das macht das Backoffice.");
  const note = (raw.note ?? "").trim().slice(0, 500);
  if (note.length < 3) throw new ValidationError("Bitte kurz notieren, was zu klären ist.");
  await db.update(schema.timesheets).set({ status: "KLAERUNG", clarifyNote: note, updatedAt: new Date(), version: ts.version + 1 }).where(eq(schema.timesheets.id, ts.id));
  await recordAudit(db, actor, "timesheet.clarify", "ENGAGEMENT", e.id, { monat: ts.month, notiz: note });
}

/**
 * Backoffice: Abrechnung bzw. Freelancer-Zahlungsanweisung abhaken – oder zurücknehmen. Im Gutschriftverfahren zwei
 * Schritte: CREDIT_REQUESTED („Gutschrift ausgelöst“ = im Kundenportal eingereicht) und BILLED („abgerechnet“ =
 * Gutschrift erhalten, auf Wunsch mit Gutschrift-Nummer in `ref`).
 */
export async function markTimesheet(actor: Actor, raw: { id?: string; what?: string; undo?: string; ref?: string }) {
  const { ts, e, backoffice } = await requireTimesheet(actor, raw.id ?? "");
  if (!backoffice) throw new ForbiddenError("Das macht das Backoffice.");
  const undo = raw.undo === "1";
  if (!undo && ts.status !== "BESTAETIGT") throw new ValidationError("Abgehakt wird erst, wenn das Timesheet bestätigt ist.");
  // e113: von Hand zurückgenommen → der Moco-Abgleich setzt es nicht wieder („-“ merkt die Entscheidung)
  const route = (await routesFor(actor.workspaceId, [e], await loadTsSettings(actor.workspaceId))).get(e.id) ?? "RECHNUNG";
  if (raw.what === "BILLED") {
    // Gutschriftverfahren: die Nummer der Gutschrift ist der Bezug; eine Moco-Rechnung (Buchungsbeleg) bleibt verknüpft
    const ref = (raw.ref ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60);
    // schon abgehakt (doppelt abgeschickt): nichts überschreiben – Datum und Gutschrift-Nummer bleiben
    if (!undo && ts.billedAt) return;
    if (route === "GUTSCHRIFT") await db.update(schema.timesheets).set(undo ? { billedAt: null, billedBy: null, billedRef: null } : { billedAt: new Date(), billedBy: actor.userId, billedRef: ref ? `Gutschrift ${ref}` : null }).where(eq(schema.timesheets.id, ts.id));
    // Rücknahme merkt sich „-“ (Moco setzt es nicht wieder); wer danach selbst wieder abhakt, hebt das auf – der Abgleich verknüpft die Rechnung dann neu
    else await db.update(schema.timesheets).set(undo ? { billedAt: null, billedBy: null, billedRef: "-", billedMocoInvoiceId: null, billedInvoiceStatus: null, billedSentAt: null, billedPaidAt: null } : { billedAt: new Date(), billedBy: actor.userId, billedRef: null }).where(eq(schema.timesheets.id, ts.id));
  } else if (raw.what === "CREDIT_REQUESTED") {
    if (!undo && route !== "GUTSCHRIFT") throw new ValidationError("„Gutschrift ausgelöst“ gibt es nur im Gutschriftverfahren – der Abrechnungsweg dieses Einsatzes ist die Rechnung.");
    if (undo && ts.billedAt) throw new ValidationError("Die Gutschrift ist schon als erhalten abgehakt – bitte zuerst „abgerechnet“ zurücknehmen.");
    await db.update(schema.timesheets).set(undo ? { creditRequestedAt: null, creditRequestedBy: null } : { creditRequestedAt: ts.creditRequestedAt ?? new Date(), creditRequestedBy: ts.creditRequestedBy ?? actor.userId }).where(eq(schema.timesheets.id, ts.id));
  }
  else if (raw.what === "PAYOUT") {
    if (!e.freelancerId) throw new ValidationError("Zahlungsanweisung gibt es nur bei Freelancern.");
    await db.update(schema.timesheets).set(undo ? { payoutAt: null, payoutBy: null } : { payoutAt: new Date(), payoutBy: actor.userId }).where(eq(schema.timesheets.id, ts.id));
  } else throw new ValidationError("Unbekannter Schritt.");
  await recordAudit(db, actor, undo ? "timesheet.unmarked" : "timesheet.marked", "ENGAGEMENT", e.id, { monat: ts.month, schritt: raw.what });
}

/** Originaldatei (Berater des Einsatzes oder Backoffice). */
export async function timesheetFile(actor: Actor, id: string): Promise<{ data: Buffer; fileName: string; mimeType: string }> {
  const { ts } = await requireTimesheet(actor, id);
  if (!ts.storagePath) throw new NotFoundError("Datei");
  return { data: await readStoredFile(ts.storagePath), fileName: ts.fileName, mimeType: ts.mimeType };
}

// ── Sichten ────────────────────────────────────────────────────────────
type EngRow = typeof schema.engagements.$inferSelect;
/** Lief der Einsatz im Monat? Dann wird für ihn ein Timesheet erwartet (Freelancer wie Interne). */
export const activeIn = (e: Pick<EngRow, "status" | "actualStart" | "plannedStart" | "actualEnd" | "plannedEnd">, month: string) => {
  const { from, to } = monthBounds(month);
  const start = e.actualStart ?? e.plannedStart;
  const end = e.actualEnd ?? e.plannedEnd;
  return ABRECHENBAR.includes(e.status) && (!start || start <= to) && (!end || end >= from);
};

/** Berater: eigene Einsätze, die im Monat liefen, mit dem Timesheet-Stand. */
export async function myTimesheets(actor: Actor, month = previousMonth()) {
  const all = (await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), eq(schema.engagements.internalUserId, actor.userId)) })).filter((e) => e.status !== "ABGEBROCHEN");
  const [accs, rows] = await Promise.all([
    all.length ? db.query.accounts.findMany({ where: inArray(schema.accounts.id, all.map((e) => e.accountId)), columns: { id: true, name: true } }) : [],
    all.length ? db.query.timesheets.findMany({ where: and(inArray(schema.timesheets.engagementId, all.map((e) => e.id)), eq(schema.timesheets.month, month)) }) : [],
  ]);
  // e95d: Einsätze mit Timesheet im Monat zählen immer mit – auch wenn ihre Laufzeit in der Anwendung nicht passt
  const engs = all.filter((e) => activeIn(e, month) || rows.some((r) => r.engagementId === e.id));
  const others = all.filter((e) => !engs.includes(e) && e.status !== "ABGESCHLOSSEN");
  const an = new Map(accs.map((a) => [a.id, a.name]));
  const view = (e: (typeof all)[number]) => ({ id: e.id, title: e.title, accountName: an.get(e.accountId) ?? "?", orderReference: e.orderReference, start: e.actualStart ?? e.plannedStart, end: e.actualEnd ?? e.plannedEnd, inMonth: activeIn(e, month) });
  return { month, due: workdayAfter(month, 3), items: engs.map((e) => ({ engagement: view(e), ts: rows.find((r) => r.engagementId === e.id) ?? null })), others: others.map(view) };
}

export type BoardRow = {
  engagementId: string; person: string; kind: "INTERN" | "FREELANCER"; accountId: string; accountName: string; title: string; bdName: string; teamLeads: string[];
  ts: TimesheetRow | null; status: "ERWARTET" | "HOCHGELADEN" | "BESTAETIGT" | "KLAERUNG"; hours: number | null; route: BillingRoute; rule: ApprovalRule;
  /** e189: Stand der Abrechnung (eine Regel: billing.ts) und ob der Weg vom Kunden kommt */
  billing: BillingState; routeFrom: "EINSATZ" | "KUNDE" | "VORGABE";
  billed: boolean; payoutOpen: boolean; revenue: number | null; warnings: number;
  /** e93: Stunden laut Moco (Tagesabgleich) und ob für diesen Einsatz in Moco gebucht wird */
  mocoMonth: number | null; mocoSyncedAt: Date | null; booking: boolean;
};

/** e189: „abzurechnen“ heißt: das Backoffice ist am Zug. „Gutschrift ausgelöst“ wartet auf den Kunden und steht unter „Versand / Gutschrift offen“. */
const toBill = (r: Pick<BoardRow, "status" | "billed" | "billing">) => r.status === "BESTAETIGT" && !r.billed && r.billing.stage !== "AUSGELOEST";

/** e112: Filter der Monatstafel – eine Stelle für Seite und ZIP-Download. */
export function filterBoardRows(rows: BoardRow[], filter: string): BoardRow[] {
  return rows.filter((r) => filter === "fehlt" ? r.status === "ERWARTET" : filter === "pruefen" ? r.status === "HOCHGELADEN" || r.status === "KLAERUNG" : filter === "abrechnen" ? toBill(r) || (r.status === "BESTAETIGT" && r.payoutOpen) : filter === "nachweis" ? proofOpen(r.billing) : filter === "erledigt" ? r.billed : true);
}

/**
 * e112: Originale der Timesheets eines Monats als ZIP (Backoffice, für die Rechnungsstellung). Ordner je Kunde,
 * Dateiname mit Person, damit nichts doppelt heißt. Optional nur ein Kunde bzw. ein Filter der Tafel.
 */
export async function timesheetZip(actor: Actor, month: string, opts: { filter?: string; accountId?: string } = {}): Promise<{ data: Buffer; fileName: string; count: number }> {
  const b = await board(actor, month);
  const rows = filterBoardRows(b.rows, opts.filter ?? "alle").filter((r) => r.ts?.storagePath && (!opts.accountId || r.accountId === opts.accountId));
  if (!rows.length) throw new NotFoundError("Timesheets");
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  const safe = (s: string) => s.replace(/ \(.*\)$/, "").replace(/[\\/:*?"<>|]+/g, "_").trim() || "_";
  const used = new Set<string>();
  for (const r of rows) {
    const ts = r.ts!;
    const ext = /\.[a-z0-9]{2,5}$/i.exec(ts.fileName)?.[0] ?? "";
    const base = `${safe(r.accountName)}/${month}_${safe(r.person)}_${safe(ts.fileName.replace(/\.[a-z0-9]{2,5}$/i, ""))}`;
    let name = `${base}${ext}`;
    for (let i = 2; used.has(name); i++) name = `${base}_${i}${ext}`;
    used.add(name);
    zip.file(name, await readStoredFile(ts.storagePath!));
  }
  const data = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const acc = opts.accountId ? rows[0]!.accountName : null;
  return { data, fileName: `Timesheets_${month}${acc ? `_${safe(acc).replace(/\s+/g, "-")}` : ""}.zip`, count: rows.length };
}

/**
 * e181: Die Einsätze, für die es im Monat ein Timesheet geben soll oder gibt – die eine Regel für die Monatstafel und die
 * Kennzahl „Timesheets eingereicht“: der Einsatz lief im Monat, oder es liegt für den Monat schon ein Timesheet vor.
 */
export async function engagementsDueIn(workspaceId: string, month: string): Promise<EngRow[]> {
  const withTs = new Set((await db.query.timesheets.findMany({ where: and(eq(schema.timesheets.workspaceId, workspaceId), eq(schema.timesheets.month, month)), columns: { engagementId: true } })).map((t) => t.engagementId));
  return (await db.query.engagements.findMany({ where: eq(schema.engagements.workspaceId, workspaceId) })).filter((e) => activeIn(e, month) || withTs.has(e.id));
}

/** Monatstafel des Backoffice: jeder Einsatz, der im Monat lief, mit Stand, Menge, Abrechnungsweg und Abrechnung. */
export async function board(actor: Actor, month = previousMonth()) {
  if (!(await canUploadForAll(actor))) throw new ForbiddenError("Die Monatstafel sehen Sales Operations und das Backoffice.");
  const today = todayIso();
  const engs = await engagementsDueIn(actor.workspaceId, month);
  const ids = engs.map((e) => e.id);
  const userIds = [...new Set(engs.flatMap((e) => [e.bdUserId, e.internalUserId]).filter((x): x is string => !!x))];
  const [accs, fls, users, rows, settings, periods, members, mh] = await Promise.all([
    ids.length ? db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(engs.map((e) => e.accountId))]), columns: { id: true, name: true } }) : [],
    ids.length ? db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, [...new Set(engs.map((e) => e.freelancerId).filter((x): x is string => !!x)), "-"]), columns: { id: true, displayName: true } }) : [],
    userIds.length ? db.query.users.findMany({ where: inArray(schema.users.id, userIds), columns: { id: true, displayName: true } }) : [],
    ids.length ? db.query.timesheets.findMany({ where: and(inArray(schema.timesheets.engagementId, ids), eq(schema.timesheets.month, month)) }) : [],
    loadTsSettings(actor.workspaceId),
    ids.length ? db.query.engagementPeriods.findMany({ where: inArray(schema.engagementPeriods.engagementId, ids) }) : [],
    teamLeadsOf(actor.workspaceId, engs.map((e) => e.internalUserId).filter((x): x is string => !!x)),
    ids.length ? db.query.mocoHours.findMany({ where: and(inArray(schema.mocoHours.engagementId, ids), eq(schema.mocoHours.month, month)) }) : [],
  ]);
  const routes = await routesFor(actor.workspaceId, engs, settings);
  const an = new Map(accs.map((a) => [a.id, a.name]));
  const fn = new Map(fls.map((f) => [f.id, f.displayName]));
  const un = new Map(users.map((u) => [u.id, u.displayName]));
  const { from, to } = monthBounds(month);
  const vkOf = (engId: string) => {
    const ps = periods.filter((p) => p.engagementId === engId && !p.supersededById && p.validFrom <= to && (!p.validTo || p.validTo >= from)).sort((a, b) => b.validFrom.localeCompare(a.validFrom));
    const p = ps[0];
    return p?.vk ? { vk: Number(p.vk), unit: p.rateUnit } : null;
  };
  const out: BoardRow[] = engs.map((e) => {
    const ts = rows.find((r) => r.engagementId === e.id) ?? null;
    const hours = ts ? Number(ts.confirmedHours ?? ts.readHours ?? NaN) : NaN;
    const rate = vkOf(e.id);
    return {
      engagementId: e.id, person: e.freelancerId ? fn.get(e.freelancerId) ?? e.title : e.internalUserId ? un.get(e.internalUserId) ?? e.title : e.title, kind: (e.freelancerId ? "FREELANCER" : "INTERN") as BoardRow["kind"],
      accountId: e.accountId, accountName: an.get(e.accountId) ?? "?", title: e.title, bdName: un.get(e.bdUserId) ?? "?", teamLeads: e.internalUserId ? members.get(e.internalUserId) ?? [] : [],
      ts, status: (ts?.status ?? "ERWARTET") as BoardRow["status"], hours: Number.isFinite(hours) ? hours : null, route: routes.get(e.id) ?? "RECHNUNG", rule: settings.approval[e.accountId] ?? "UNTERSCHRIFT",
      billing: billingState(ts, routes.get(e.id) ?? "RECHNUNG"), routeFrom: (settings.routes[e.id] ? "EINSATZ" : settings.accountRoutes[e.accountId] ? "KUNDE" : "VORGABE") as BoardRow["routeFrom"],
      billed: !!ts?.billedAt, payoutOpen: !!e.freelancerId && !!ts && ts.status === "BESTAETIGT" && !ts.payoutAt,
      revenue: Number.isFinite(hours) && rate ? Math.round(rate.unit === "STUNDE" ? hours * rate.vk : daysOf(hours) * rate.vk) : null,
      warnings: ts?.checks.filter((c) => c.level === "warn").length ?? 0,
      mocoMonth: mh.find((x) => x.engagementId === e.id) ? Number(mh.find((x) => x.engagementId === e.id)!.hours) : null, mocoSyncedAt: mh.find((x) => x.engagementId === e.id)?.syncedAt ?? null,
      booking: bookingFor(settings, e, ts),
    };
  }).sort((a, b) => a.accountName.localeCompare(b.accountName, "de") || a.person.localeCompare(b.person, "de"));
  const dueConsultant = workdayAfter(month, 3);
  const dueBilling = workdayAfter(month, 5);
  const byCustomer = [...new Map(out.map((r) => [r.accountName, out.filter((x) => x.accountName === r.accountName)])).entries()].map(([name, rs]) => ({ name, hours: rs.reduce((s, r) => s + (r.hours ?? 0), 0), revenue: rs.reduce((s, r) => s + (r.revenue ?? 0), 0), count: rs.length, missing: rs.filter((r) => r.status === "ERWARTET").length }));
  return {
    month, today, dueConsultant, dueBilling, rows: out, byCustomer,
    counts: {
      // e154: Zähler der Filter aus derselben Funktion, die die Liste filtert
      byFilter: Object.fromEntries(["fehlt", "pruefen", "abrechnen", "nachweis", "erledigt"].map((f) => [f, filterBoardRows(out, f).length])) as Record<"fehlt" | "pruefen" | "abrechnen" | "nachweis" | "erledigt", number>,
      expected: out.length, missing: out.filter((r) => r.status === "ERWARTET").length, toConfirm: out.filter((r) => r.status === "HOCHGELADEN").length, clarify: out.filter((r) => r.status === "KLAERUNG").length,
      billable: out.filter(toBill).length, billed: out.filter((r) => r.billed).length, payoutOpen: out.filter((r) => r.payoutOpen).length,
      warnings: out.filter((r) => r.warnings > 0 && !r.billed).length,
      hours: out.reduce((s, r) => s + (r.hours ?? 0), 0), revenue: out.reduce((s, r) => s + (r.revenue ?? 0), 0),
    },
    overdueConsultant: today > dueConsultant, overdueBilling: today > dueBilling,
    holidays: [...holidaysNrw(Number(month.slice(0, 4)))].filter((d) => d.startsWith(month)),
  };
}

/** Teamleitung je Person: Leitungen der Teams (aus Moco), in denen sie Mitglied ist. */
async function teamLeadsOf(workspaceId: string, userIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!userIds.length) return out;
  const mine = await db.query.teamMembers.findMany({ where: inArray(schema.teamMembers.userId, userIds) });
  const teamIds = [...new Set(mine.map((m) => m.teamId))];
  if (!teamIds.length) return out;
  const teams = await db.query.teams.findMany({ where: and(eq(schema.teams.workspaceId, workspaceId), inArray(schema.teams.id, teamIds), isNotNull(schema.teams.mocoUnitId)), columns: { id: true } });
  const leads = teams.length ? await db.query.teamMembers.findMany({ where: and(inArray(schema.teamMembers.teamId, teams.map((t) => t.id)), eq(schema.teamMembers.role, "LEITUNG")) }) : [];
  const names = new Map((leads.length ? await db.query.users.findMany({ where: inArray(schema.users.id, [...new Set(leads.map((l) => l.userId))]), columns: { id: true, displayName: true } }) : []).map((u) => [u.id, u.displayName]));
  for (const u of userIds) {
    const t = new Set(mine.filter((m) => m.userId === u && teams.some((x) => x.id === m.teamId)).map((m) => m.teamId));
    out.set(u, [...new Set(leads.filter((l) => t.has(l.teamId) && l.userId !== u).map((l) => names.get(l.userId) ?? "?"))]);
  }
  return out;
}

/** Einsatzakte: Stand der letzten Monate (ohne Sätze) – für alle, die den Einsatz sehen. */
/**
 * e150: Sammelerinnerung für fehlende Timesheets eines Monats. Interne werden selbst erinnert, bei Freelancern der BD des
 * Einsatzes (er hat den Kontakt). Höchstens einmal am Tag je Einsatz; keine Sätze, keine Stunden in der Meldung.
 */
export async function remindMissingTimesheets(actor: Actor, month = previousMonth()): Promise<{ erinnert: number; einsaetze: number }> {
  if (!(await canUploadForAll(actor))) throw new ForbiddenError("Erinnern können Sales Operations und das Backoffice.");
  const b = await board(actor, month);
  const missing = b.rows.filter((r) => r.status === "ERWARTET");
  if (!missing.length) return { erinnert: 0, einsaetze: 0 };
  const engs = await db.query.engagements.findMany({ where: inArray(schema.engagements.id, missing.map((r) => r.engagementId)), columns: { id: true, internalUserId: true, bdUserId: true } });
  const { notify } = await import("@/modules/notifications/service");
  const day = todayIso();
  let n = 0;
  for (const r of missing) {
    const e = engs.find((x) => x.id === r.engagementId);
    const to = e?.internalUserId ?? e?.bdUserId;
    if (!to) continue;
    n += await notify(db, {
      workspaceId: actor.workspaceId, userIds: [to], kind: "UEBERFAELLIG", actorUserId: actor.userId,
      title: e?.internalUserId ? `Timesheet ${monthLabel(month)} fehlt: ${r.accountName} – bitte hochladen` : `Timesheet ${monthLabel(month)} fehlt: ${r.person} bei ${r.accountName} – bitte beim Freelancer anfordern`,
      link: e?.internalUserId ? "/timesheets" : `/einsaetze/${r.engagementId}`, dedupeKey: `ts-erinnerung:${r.engagementId}:${month}:${day}`,
    });
  }
  await recordAudit(db, actor, "timesheet.reminded", "WORKSPACE", actor.workspaceId, { monat: month, einsaetze: missing.length, erinnert: n });
  return { erinnert: n, einsaetze: missing.length };
}

export async function timesheetsOfEngagement(engagementId: string) {
  return db.query.timesheets.findMany({ where: eq(schema.timesheets.engagementId, engagementId), columns: { id: true, month: true, status: true, confirmedHours: true, readHours: true, billedAt: true, spWebUrl: true }, orderBy: (t, { desc }) => desc(t.month), limit: 6 });
}

/** Backoffice: SharePoint-Ablage eines bestätigten Timesheets nachholen. */
export async function refileTimesheet(actor: Actor, id: string): Promise<TimesheetRow> {
  const { ts, e, backoffice } = await requireTimesheet(actor, id);
  if (!backoffice) throw new ForbiddenError("Das macht das Backoffice.");
  if (ts.status !== "BESTAETIGT") throw new ValidationError("Abgelegt wird erst nach dem Bestätigen.");
  try {
    return (await fileToSharePoint(ts, e)) ?? ts;
  } catch (err) {
    const [x] = await db.update(schema.timesheets).set({ spError: (err as Error).message.slice(0, 300) }).where(eq(schema.timesheets.id, ts.id)).returning();
    return x!;
  }
}


// ── e95: Einsatz erkennen, umhängen, zurückziehen ──────────────────────
type Cand = { engagementId: string; label: string; score: number; reasons: string[] };
const norm = (x: string) => x.toLocaleLowerCase("de").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss");
const STOP = new Set(["gmbh", "group", "fiktiv", "deutschland", "germany", "holding", "projekt", "einsatz", "und", "the", "fuer", "der", "die", "das"]);
const words = (x: string) => norm(x).replace(/\(.*?\)/g, " ").split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w));

/** Passt das Timesheet zu diesem Einsatz? Punkte für Bestellnummer, Kundenname, Begriffe aus dem Einsatztitel und Laufzeit. */
export function scoreEngagement(text: string, r: TsParse, e: { title: string; accountName: string; orderNumbers: string[]; start: string | null; end: string | null }): { score: number; reasons: string[] } {
  const t = norm(text);
  const compact = t.replace(/\s+/g, "");
  let score = 0;
  const reasons: string[] = [];
  const order = e.orderNumbers.find((n) => n && compact.includes(norm(n).replace(/\s+/g, "")));
  if (order) { score += 6; reasons.push(`Bestellnummer ${order}`); }
  const acc = words(e.accountName).filter((w) => t.includes(w));
  if (acc.length) { score += 2; reasons.push(`Kunde „${e.accountName}“`); }
  const title = [...new Set(words(e.title).filter((w) => !words(e.accountName).includes(w) && t.includes(w)))];
  if (title.length) { score += Math.min(3, title.length); reasons.push(`Begriffe aus dem Einsatz: ${title.slice(0, 3).join(", ")}`); }
  if (r.entries.length) {
    const outside = r.entries.filter((x) => (e.start && x.date < e.start) || (e.end && x.date > e.end)).length;
    if (outside === 0) { score += 1; reasons.push("alle Tage in der Laufzeit"); }
    else { score -= 3; reasons.push(`${outside} Tage außerhalb der Laufzeit`); }
  }
  return { score, reasons };
}

/**
 * Hochladen ohne vorher gewählten Einsatz: Die Anwendung liest das Timesheet, bewertet die eigenen Einsätze des Monats
 * und ordnet nur zu, wenn es eindeutig ist (sonst fragt sie). Die Datei liegt bis dahin als Entwurf.
 */
export async function uploadAndMatch(actor: Actor, file: UploadFile | null, monthHint?: string): Promise<{ ts: TimesheetRow; unchanged: boolean; auto: Cand } | { pendingId: string; candidates: Cand[] }> {
  const f = await fileBuffer(file);
  const extract = await extractDocumentText(f.buf, f.ext as never);
  const read = parseTimesheetText(extract.text);
  if (read.granularity === "WOCHE") throw new ValidationError("Dieses Timesheet enthält nur Wochensummen. Gebucht wird je Tag – bitte den Export mit Tageswerten hochladen.");
  assertDailyLimit(read.entries, "upload");
  const month = read.month ?? (monthHint && /^\d{4}-\d{2}$/.test(monthHint) ? monthHint : previousMonth());
  const allOwn = (await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), eq(schema.engagements.internalUserId, actor.userId)) })).filter((e) => e.status !== "ABGEBROCHEN");
  const own = allOwn.filter((e) => activeIn(e, month));
  // e95c: auch eigene Einsätze, die laut Anwendung im Monat nicht liefen (z. B. Startdatum falsch) – nie automatisch, nur zur Auswahl
  const other = allOwn.filter((e) => !activeIn(e, month) && !["ABGESCHLOSSEN"].includes(e.status));
  if (!own.length && !other.length) throw new ValidationError(`Für ${monthLabel(month)} ist dir kein Einsatz zugeordnet – bitte dem Backoffice Bescheid geben.`);
  const [accs, cases] = await Promise.all([
    db.query.accounts.findMany({ where: inArray(schema.accounts.id, allOwn.map((e) => e.accountId).concat("-")), columns: { id: true, name: true } }),
    db.query.orderCases.findMany({ where: and(inArray(schema.orderCases.engagementId, allOwn.map((e) => e.id).concat("-")), isNotNull(schema.orderCases.orderNumber)), columns: { engagementId: true, orderNumber: true } }),
  ]);
  const an = new Map(accs.map((a) => [a.id, a.name]));
  const extra: Cand[] = other.map((e) => ({ engagementId: e.id, label: `${an.get(e.accountId) ?? "?"} · ${e.title}`, score: -10, reasons: [`läuft laut Anwendung im ${monthLabel(month)} nicht (${e.actualStart ?? e.plannedStart ?? "?"} – ${e.actualEnd ?? e.plannedEnd ?? "offen"}) – Laufzeit am Einsatz prüfen`] }));
  const cands: Cand[] = own.map((e) => {
    const s = scoreEngagement(extract.text, read, { title: e.title, accountName: an.get(e.accountId) ?? "", orderNumbers: [e.orderReference, ...cases.filter((c) => c.engagementId === e.id).map((c) => c.orderNumber)].filter((x): x is string => !!x), start: e.actualStart ?? e.plannedStart, end: e.actualEnd ?? e.plannedEnd });
    return { engagementId: e.id, label: `${an.get(e.accountId) ?? "?"} · ${e.title}`, ...s };
  }).sort((a, b) => b.score - a.score).concat(extra);
  const [best, second] = cands;
  const clear = (own.length === 1 && !other.length) || (!!best && best.score >= 3 && (!second || best.score - second.score >= 3));
  if (clear && best) {
    const r = await uploadTimesheetBuffer(actor, { engagementId: best.engagementId, month }, f);
    return { ...r, auto: best };
  }
  const sha = createHash("sha256").update(f.buf).digest("hex");
  const rel = relativePathFor(actor.workspaceId, `ts-entwurf-${sha.slice(0, 16)}-${Date.now()}`, f.ext);
  await storeFile(rel, f.buf);
  const [p] = await db.insert(schema.timesheetUploads).values({ workspaceId: actor.workspaceId, userId: actor.userId, fileName: f.name.slice(0, 255), storagePath: rel, sha256: sha, month, candidates: cands }).returning();
  return { pendingId: p!.id, candidates: cands };
}

export async function pendingUpload(actor: Actor, id: string) {
  const p = await db.query.timesheetUploads.findFirst({ where: and(eq(schema.timesheetUploads.id, id), eq(schema.timesheetUploads.workspaceId, actor.workspaceId)) });
  if (!p || p.usedAt) return null;
  // die eigene Datei – oder geparkte Dateien für das Backoffice
  if (p.userId !== actor.userId && !(p.parkedAt && (await isBackoffice(actor)))) return null;
  return p;
}

/** Entwurf einem Einsatz zuordnen (Auswahl der Person). */
export async function assignPending(actor: Actor, id: string, engagementId: string): Promise<{ ts: TimesheetRow; unchanged: boolean }> {
  const p = await pendingUpload(actor, id);
  if (!p) throw new NotFoundError("Hochgeladene Datei");
  const buf = await readStoredFile(p.storagePath);
  const r = await uploadTimesheetBuffer(actor, { engagementId, month: p.month }, { name: p.fileName, ext: extensionOf(p.fileName) ?? "pdf", buf });
  await db.update(schema.timesheetUploads).set({ usedAt: new Date() }).where(eq(schema.timesheetUploads.id, p.id));
  const { deleteStoredFile } = await import("@/modules/documents/storage");
  await deleteStoredFile(p.storagePath).catch(() => undefined);
  return r;
}

async function ensureMovable(ts: TimesheetRow) {
  if (ts.billedAt) throw new ValidationError("Dieser Monat ist schon abgerechnet – das Backoffice nimmt die Abrechnung zuerst zurück.");
  if (ts.creditRequestedAt) throw new ValidationError("Dieser Monat ist schon im Kundenportal eingereicht – das Backoffice nimmt „Gutschrift ausgelöst“ zuerst zurück.");
  if (ts.mocoActivities.length) throw new ValidationError("Dieses Timesheet ist schon in Moco gebucht – bitte das Backoffice, die Buchung zu entfernen.");
}

/** Einem anderen Einsatz zuordnen – Berater (eigene Einsätze) oder Backoffice; danach neu prüfen und bestätigen. */
export async function moveTimesheet(actor: Actor, raw: { id?: string; engagementId?: string }): Promise<TimesheetRow> {
  const { ts, e: from } = await requireTimesheet(actor, raw.id ?? "");
  await ensureMovable(ts);
  const { e: to } = await requireEngagementForUpload(actor, raw.engagementId ?? "");
  if (to.id === from.id) throw new ValidationError("Das ist schon dieser Einsatz.");
  if (await db.query.timesheets.findFirst({ where: and(eq(schema.timesheets.engagementId, to.id), eq(schema.timesheets.month, ts.month)), columns: { id: true } })) throw new ConflictError(`Für diesen Einsatz liegt für ${monthLabel(ts.month)} schon ein Timesheet vor – das bitte zuerst zurückziehen.`);
  // Prüfung gegen den neuen Einsatz wiederholen
  const buf = ts.storagePath ? await readStoredFile(ts.storagePath) : null;
  const text = buf ? (await extractDocumentText(buf, (extensionOf(ts.fileName) ?? "pdf") as never)).text : "";
  const [person, settings, cases] = await Promise.all([personNameOf(to), loadTsSettings(actor.workspaceId), db.query.orderCases.findMany({ where: and(eq(schema.orderCases.engagementId, to.id), isNotNull(schema.orderCases.orderNumber)), columns: { orderNumber: true } })]);
  const read: TsParse = { granularity: "TAG", entries: ts.entries, statedHours: ts.statedHours ? Number(ts.statedHours) : null, statedDays: null, orderNumbers: ts.orderNumbers, month: ts.month };
  const { checks, approved } = checkTimesheet(read, text, { e: to, personName: person, month: ts.month, rule: settings.approval[to.accountId] ?? "UNTERSCHRIFT", orderNumbers: [to.orderReference, ...cases.map((c) => c.orderNumber)].filter((x): x is string => !!x) });
  const spNote = ts.spFileName ? [{ level: "warn" as const, text: `In SharePoint liegt noch „${ts.spFileName}“ unter dem alten Einsatz – nach dem Bestätigen wird neu abgelegt; die alte Datei bitte löschen.` }] : [];
  const [u] = await db.update(schema.timesheets).set({ engagementId: to.id, status: "HOCHGELADEN", billedMocoInvoiceId: null, billedInvoiceStatus: null, billedSentAt: null, billedPaidAt: null, checks: [...checks, ...spNote], customerApproved: approved, confirmedHours: null, confirmedBy: null, confirmedAt: null, clarifyNote: null, spWebUrl: null, spDriveId: null, spItemId: null, spFileName: null, spError: null, mocoState: null, mocoError: null, mocoTasks: null, version: ts.version + 1, updatedAt: new Date() }).where(and(eq(schema.timesheets.id, ts.id), eq(schema.timesheets.version, ts.version))).returning();
  if (!u) throw new ConflictError();
  await recordAudit(db, actor, "timesheet.moved", "ENGAGEMENT", to.id, { monat: ts.month, von: from.id, nach: to.id });
  return u;
}

/** Zurückziehen – solange nicht abgerechnet und nicht in Moco gebucht. Die Datei bleibt im Verlauf des Einsatzes. */
export async function withdrawTimesheet(actor: Actor, id: string): Promise<{ month: string; engagementId: string }> {
  const { ts, e } = await requireTimesheet(actor, id);
  await ensureMovable(ts);
  await db.delete(schema.timesheets).where(eq(schema.timesheets.id, ts.id));
  await recordAudit(db, actor, "timesheet.withdrawn", "ENGAGEMENT", e.id, { monat: ts.month, datei: ts.fileName, sharepoint: ts.spFileName });
  return { month: ts.month, engagementId: e.id };
}

/**
 * Einsätze, auf die ein Timesheet umgehängt werden kann: zuerst alle Einsätze derselben Person (auch wenn sie laut
 * Anwendung im Monat nicht liefen – dann mit Vermerk), danach für das Backoffice alle Einsätze des Monats.
 */
export async function moveTargets(actor: Actor, ts: { engagementId: string | null; month: string }, personUserId?: string) {
  const e = ts.engagementId ? await db.query.engagements.findFirst({ where: eq(schema.engagements.id, ts.engagementId) }) : null;
  const backoffice = await isBackoffice(actor);
  const personUser = e?.internalUserId ?? personUserId ?? null;
  const all = (await db.query.engagements.findMany({ where: eq(schema.engagements.workspaceId, actor.workspaceId) })).filter((x) => x.id !== e?.id && x.status !== "ABGEBROCHEN");
  const samePerson = (x: typeof all[number]) => (personUser ? x.internalUserId === personUser : !!e?.freelancerId && x.freelancerId === e.freelancerId);
  const mine = (x: typeof all[number]) => x.internalUserId === actor.userId;
  const pool = all.filter((x) => samePerson(x) || (activeIn(x, ts.month) && (backoffice || mine(x))));
  const [accs, users, fls] = await Promise.all([
    pool.length ? db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(pool.map((x) => x.accountId))]), columns: { id: true, name: true } }) : [],
    pool.length ? db.query.users.findMany({ where: inArray(schema.users.id, [...new Set(pool.map((x) => x.internalUserId).filter((y): y is string => !!y)), "-"]), columns: { id: true, displayName: true } }) : [],
    pool.length ? db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, [...new Set(pool.map((x) => x.freelancerId).filter((y): y is string => !!y)), "-"]), columns: { id: true, displayName: true } }) : [],
  ]);
  const who = (x: typeof all[number]) => (x.internalUserId ? users.find((u) => u.id === x.internalUserId)?.displayName : fls.find((f) => f.id === x.freelancerId)?.displayName) ?? "?";
  return pool
    .map((x) => ({ id: x.id, label: `${who(x)} · ${accs.find((a) => a.id === x.accountId)?.name ?? "?"} · ${x.title}${activeIn(x, ts.month) ? "" : ` (läuft laut Anwendung im ${monthLabel(ts.month)} nicht)`}`, rank: samePerson(x) ? (activeIn(x, ts.month) ? 0 : 1) : mine(x) ? 2 : 3 }))
    .sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label, "de"))
    .map(({ id, label }) => ({ id, label }));
}

// ── e95c: Einsatz fehlt – Timesheet parken, bis das Backoffice zuordnen kann ──
async function notifyParked(actor: Actor, fileName: string, month: string, note: string) {
  const { backofficeUserIds } = await import("@/modules/conversion/profile");
  const { notify } = await import("@/modules/notifications/service");
  const bo = (await backofficeUserIds(actor.workspaceId)).filter((u) => u !== actor.userId);
  if (bo.length) await notify(db, { workspaceId: actor.workspaceId, userIds: bo, kind: "KOMMENTAR", title: `Timesheet ohne Einsatz von ${actor.displayName} (${monthLabel(month)}): ${fileName}${note ? ` – ${note}` : ""}`, link: `/abrechnung?monat=${month}#geparkt`, dedupeKey: `ts-park:${actor.userId}:${fileName}:${month}` });
}

/** Hochgeladene Datei ohne passenden Einsatz parken (aus der Auswahl „Keiner davon“). */
export async function parkUpload(actor: Actor, id: string, note: string) {
  const p = await pendingUpload(actor, id);
  if (!p) throw new NotFoundError("Hochgeladene Datei");
  await db.update(schema.timesheetUploads).set({ parkedAt: new Date(), note: note.trim().slice(0, 500) || null }).where(eq(schema.timesheetUploads.id, p.id));
  await recordAudit(db, actor, "timesheet.parked", "WORKSPACE", actor.workspaceId, { datei: p.fileName, monat: p.month });
  await notifyParked(actor, p.fileName, p.month, note.trim());
}

/** Ein schon zugeordnetes Timesheet vom (falschen) Einsatz lösen und parken – der richtige fehlt in der Anwendung. */
export async function parkTimesheet(actor: Actor, raw: { id?: string; note?: string }) {
  const { ts, e } = await requireTimesheet(actor, raw.id ?? "");
  await ensureMovable(ts);
  if (!ts.storagePath) throw new ValidationError("Zu diesem Timesheet liegt keine Datei vor.");
  const person = e.internalUserId ?? ts.uploadedBy;
  await db.transaction(async (tx) => {
    await tx.insert(schema.timesheetUploads).values({ workspaceId: actor.workspaceId, userId: person, fileName: ts.fileName, storagePath: ts.storagePath!, sha256: ts.sha256, month: ts.month, candidates: [], parkedAt: new Date(), note: (raw.note ?? "").trim().slice(0, 500) || "Einsatz fehlt in der Anwendung" });
    await tx.delete(schema.timesheets).where(eq(schema.timesheets.id, ts.id));
    await recordAudit(tx, actor, "timesheet.parked", "ENGAGEMENT", e.id, { monat: ts.month, datei: ts.fileName, sharepoint: ts.spFileName });
  });
  await notifyParked(actor, ts.fileName, ts.month, (raw.note ?? "").trim());
}

/** Backoffice: geparkte Timesheets (ohne Einsatz). */
export async function listParked(actor: Actor) {
  if (!(await isBackoffice(actor))) return [];
  const rows = await db.query.timesheetUploads.findMany({ where: and(eq(schema.timesheetUploads.workspaceId, actor.workspaceId), isNotNull(schema.timesheetUploads.parkedAt)), orderBy: (t, { desc }) => desc(t.parkedAt) });
  const open = rows.filter((r) => !r.usedAt);
  const users = open.length ? await db.query.users.findMany({ where: inArray(schema.users.id, [...new Set(open.map((r) => r.userId))]), columns: { id: true, displayName: true } }) : [];
  return Promise.all(open.map(async (r) => ({ ...r, person: users.find((u) => u.id === r.userId)?.displayName ?? "?", targets: await moveTargets(actor, { engagementId: null, month: r.month }, r.userId) })));
}

/** Geparkte Datei verwerfen (z. B. doppelt hochgeladen). */
export async function discardParked(actor: Actor, id: string) {
  const p = await pendingUpload(actor, id);
  if (!p) throw new NotFoundError("Hochgeladene Datei");
  await db.update(schema.timesheetUploads).set({ usedAt: new Date(), note: `${p.note ?? ""} · verworfen von ${actor.displayName}`.slice(0, 500) }).where(eq(schema.timesheetUploads.id, p.id));
  await recordAudit(db, actor, "timesheet.parked_discarded", "WORKSPACE", actor.workspaceId, { datei: p.fileName, monat: p.month });
}

/**
 * e95b: Timesheets dieser Person (oder von ihr hochgeladen), die im Monat an einem anderen Einsatz hängen – damit man
 * sie von der richtigen Zeile aus „hierher holen“ kann.
 */
export async function strayTimesheets(actor: Actor, engagementId: string, month: string) {
  const e = await db.query.engagements.findFirst({ where: and(eq(schema.engagements.id, engagementId), eq(schema.engagements.workspaceId, actor.workspaceId)) });
  if (!e) return [];
  const rows = await db.query.timesheets.findMany({ where: and(eq(schema.timesheets.workspaceId, actor.workspaceId), eq(schema.timesheets.month, month)) });
  if (!rows.length) return [];
  const engs = await db.query.engagements.findMany({ where: inArray(schema.engagements.id, [...new Set(rows.map((r) => r.engagementId))]) });
  const accs = await db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(engs.map((x) => x.accountId))]), columns: { id: true, name: true } });
  return rows
    .filter((r) => r.engagementId !== e.id)
    .filter((r) => {
      const x = engs.find((y) => y.id === r.engagementId);
      return !!x && ((e.internalUserId && (x.internalUserId === e.internalUserId || r.uploadedBy === e.internalUserId)) || (e.freelancerId && x.freelancerId === e.freelancerId));
    })
    .map((r) => {
      const x = engs.find((y) => y.id === r.engagementId)!;
      return { ts: r, label: `${accs.find((a) => a.id === x.accountId)?.name ?? "?"} · ${x.title}`, movable: !settled(r) && !r.mocoActivities.length };
    });
}

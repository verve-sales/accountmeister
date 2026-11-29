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
import { daysOf, fmtHours, lastFirst, mentionsPerson, parseTimesheetText, sumHours, type TsEntry, type TsParse } from "./parse";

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
export type BillingRoute = "RECHNUNG" | "HAYS";
export const approvalLabel: Record<ApprovalRule, string> = { UNTERSCHRIFT: "Unterschrift des Kunden", APPROVED: "jede Zeile „Approved“", KEINE: "keine Freigabe nötig" };
export const routeLabel: Record<BillingRoute, string> = { RECHNUNG: "Rechnung aus Moco", HAYS: "Hays-Lieferantenportal" };
export const statusLabel: Record<string, string> = { ERWARTET: "fehlt", HOCHGELADEN: "zu bestätigen", BESTAETIGT: "bestätigt", KLAERUNG: "in Klärung" };

const RUNNING = ["GEPLANT", "AKTIV", "PAUSIERT", "ENDET", "ABGESCHLOSSEN"];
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
  /** e93: Moco-Buchung – aus, nur Pilotpersonen oder alle */
  moco: { mode: BookingMode; pilot: string[] };
  /** e93: gewählte Moco-Leistung je Einsatz (wenn das Projekt mehrere hat) */
  tasks: Record<string, number>;
};
export async function loadTsSettings(workspaceId: string): Promise<TsSettings> {
  const ws = await db.query.workspaces.findFirst({ where: eq(schema.workspaces.id, workspaceId), columns: { settings: true } });
  const t = ((ws?.settings ?? {}) as { timesheets?: Partial<TsSettings> }).timesheets ?? {};
  return { approval: t.approval ?? {}, routes: t.routes ?? {}, moco: { mode: t.moco?.mode ?? "AUS", pilot: t.moco?.pilot ?? [] }, tasks: t.tasks ?? {} };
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
export async function setBillingRoute(actor: Actor, engagementId: string, route: string) {
  await requireBackoffice(actor);
  if (!["RECHNUNG", "HAYS"].includes(route)) throw new ValidationError("Unbekannter Abrechnungsweg.");
  await saveTsSettings(actor.workspaceId, (s) => ({ ...s, routes: { ...s.routes, [engagementId]: route as BillingRoute } }));
  await recordAudit(db, actor, "timesheet.billing_route", "ENGAGEMENT", engagementId, { weg: route });
}
/** Abrechnungsweg: eingestellt, sonst Hays, wenn der Einsatz über Hays läuft (Kunde oder Vertragspartner im Auftragseingang). */
async function routesFor(workspaceId: string, engs: { id: string; accountId: string }[], settings: TsSettings): Promise<Map<string, BillingRoute>> {
  const out = new Map<string, BillingRoute>();
  const ids = engs.map((e) => e.id);
  const cases = ids.length ? await db.query.orderCases.findMany({ where: and(eq(schema.orderCases.workspaceId, workspaceId), inArray(schema.orderCases.engagementId, ids)), columns: { engagementId: true, partnerAccountId: true } }) : [];
  const accIds = [...new Set([...engs.map((e) => e.accountId), ...cases.map((c) => c.partnerAccountId).filter((x): x is string => !!x)])];
  const names = new Map((accIds.length ? await db.query.accounts.findMany({ where: inArray(schema.accounts.id, accIds), columns: { id: true, name: true } }) : []).map((a) => [a.id, a.name]));
  for (const e of engs) {
    const viaHays = /\bhays\b/i.test(names.get(e.accountId) ?? "") || cases.some((c) => c.engagementId === e.id && /\bhays\b/i.test(names.get(c.partnerAccountId ?? "") ?? ""));
    out.set(e.id, settings.routes[e.id] ?? (viaHays ? "HAYS" : "RECHNUNG"));
  }
  return out;
}

// ── Rechte ─────────────────────────────────────────────────────────────
export async function canUseBoard(actor: Actor): Promise<boolean> {
  return isBackoffice(actor);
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
  if (e.internalUserId !== actor.userId && !backoffice) throw new ForbiddenError(e.freelancerId ? "Timesheets von Freelancern lädt das Backoffice hoch." : "Das ist nicht dein Einsatz.");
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
  const long = r.entries.filter((x) => x.hours > 10);
  if (long.length) checks.push({ level: "warn", text: `${long.length} ${long.length === 1 ? "Tag hat" : "Tage haben"} mehr als 10 Stunden.` });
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

export async function uploadTimesheet(actor: Actor, input: { engagementId: string; month?: string; replace?: boolean }, file: UploadFile | null): Promise<{ ts: TimesheetRow; unchanged: boolean }> {
  const { e, backoffice } = await requireEngagementForUpload(actor, input.engagementId);
  if (!file || file.size === 0) throw new ValidationError("Bitte eine Datei auswählen.");
  if (file.size > getConfig().MAX_UPLOAD_MB * 1024 * 1024) throw new ValidationError(`Die Datei ist größer als ${getConfig().MAX_UPLOAD_MB} MB.`);
  const ext = extensionOf(file.name);
  if (!ext || !ALLOWED.includes(ext)) throw new ValidationError("Bitte das Timesheet als PDF oder Excel (.xlsx) hochladen.");
  const buf = Buffer.from(await file.arrayBuffer());
  const sha = createHash("sha256").update(buf).digest("hex");
  // dieselbe Datei an einem anderen Vorgang → ablehnen; am selben → unverändert
  const same = await db.query.timesheets.findMany({ where: and(eq(schema.timesheets.workspaceId, actor.workspaceId), eq(schema.timesheets.sha256, sha)) });
  const sameOther = same.find((t) => t.engagementId !== e.id);
  if (sameOther) throw new ConflictError(`Diese Datei ist schon als Timesheet ${monthLabel(sameOther.month)} eines anderen Einsatzes hochgeladen.`);
  const extract = await extractDocumentText(buf, ext as never);
  const read = await readTimesheet(actor, extract.text, file.name);
  if (read.granularity === "WOCHE") throw new ValidationError("Dieses Timesheet enthält nur Wochensummen. Gebucht wird je Tag – bitte den Export mit Tageswerten hochladen.");
  const month = read.month ?? (input.month && /^\d{4}-\d{2}$/.test(input.month) ? input.month : previousMonth());
  const existing = await db.query.timesheets.findFirst({ where: and(eq(schema.timesheets.engagementId, e.id), eq(schema.timesheets.month, month)) });
  if (existing && existing.sha256 === sha) return { ts: existing, unchanged: true };
  if (existing?.billedAt && !backoffice) throw new ForbiddenError(`${monthLabel(month)} ist schon abgerechnet – eine Korrektur bitte über das Backoffice.`);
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
  if (!own && !backoffice) throw new ForbiddenError("Dieses Timesheet bearbeitet der Berater oder das Backoffice.");
  return { ts, e, backoffice, own };
}

/**
 * Bestätigen – niederschwellig auf Basis der Gesamtstunden. Danach liegt das Original in SharePoint
 * (Bibliothek „Timesheets“, Ordner JJJJ-MM, „Nachname, Vorname – Kunde – JJJJ-MM“).
 */
export async function confirmTimesheet(actor: Actor, raw: Record<string, string | undefined> & { id?: string; hours?: string; customerApproved?: string; note?: string }): Promise<TimesheetRow> {
  const { ts, e } = await requireTimesheet(actor, raw.id ?? "");
  if (ts.billedAt) throw new ValidationError("Dieser Monat ist schon abgerechnet.");
  // e93: Tageswerte korrigieren (Felder day.<JJJJ-MM-TT> und newDate.n/newHours.n) – dann gilt die Summe der Tage
  const days = editedEntries(ts.entries, raw);
  const given = (raw.hours ?? "").trim();
  const hours = days ? sumHours(days) : given ? parseHours(given) : Number(ts.readHours ?? NaN);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 400) throw new ValidationError(days ? "Die Tageswerte ergeben keine gültige Summe." : "Bitte die Gesamtstunden des Monats eintragen (z. B. 160).");
  const entries = days ?? ts.entries;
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

/** Backoffice: Abrechnung (Rechnung bzw. Hays-Portal) bzw. Freelancer-Zahlungsanweisung abhaken – oder zurücknehmen. */
export async function markTimesheet(actor: Actor, raw: { id?: string; what?: string; undo?: string }) {
  const { ts, e, backoffice } = await requireTimesheet(actor, raw.id ?? "");
  if (!backoffice) throw new ForbiddenError("Das macht das Backoffice.");
  const undo = raw.undo === "1";
  if (!undo && ts.status !== "BESTAETIGT") throw new ValidationError("Abgehakt wird erst, wenn das Timesheet bestätigt ist.");
  if (raw.what === "BILLED") await db.update(schema.timesheets).set(undo ? { billedAt: null, billedBy: null } : { billedAt: new Date(), billedBy: actor.userId }).where(eq(schema.timesheets.id, ts.id));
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
const activeIn = (e: EngRow, month: string) => {
  const { from, to } = monthBounds(month);
  const start = e.actualStart ?? e.plannedStart;
  const end = e.actualEnd ?? e.plannedEnd;
  return RUNNING.includes(e.status) && (!start || start <= to) && (!end || end >= from);
};

/** Berater: eigene Einsätze, die im Monat liefen, mit dem Timesheet-Stand. */
export async function myTimesheets(actor: Actor, month = previousMonth()) {
  const engs = (await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), eq(schema.engagements.internalUserId, actor.userId)) })).filter((e) => activeIn(e, month));
  const [accs, rows] = await Promise.all([
    engs.length ? db.query.accounts.findMany({ where: inArray(schema.accounts.id, engs.map((e) => e.accountId)), columns: { id: true, name: true } }) : [],
    engs.length ? db.query.timesheets.findMany({ where: and(inArray(schema.timesheets.engagementId, engs.map((e) => e.id)), eq(schema.timesheets.month, month)) }) : [],
  ]);
  const an = new Map(accs.map((a) => [a.id, a.name]));
  return { month, due: workdayAfter(month, 3), items: engs.map((e) => ({ engagement: { id: e.id, title: e.title, accountName: an.get(e.accountId) ?? "?", orderReference: e.orderReference }, ts: rows.find((r) => r.engagementId === e.id) ?? null })) };
}

export type BoardRow = {
  engagementId: string; person: string; kind: "INTERN" | "FREELANCER"; accountId: string; accountName: string; title: string; bdName: string; teamLeads: string[];
  ts: TimesheetRow | null; status: "ERWARTET" | "HOCHGELADEN" | "BESTAETIGT" | "KLAERUNG"; hours: number | null; route: BillingRoute; rule: ApprovalRule;
  billed: boolean; payoutOpen: boolean; revenue: number | null; warnings: number;
  /** e93: Stunden laut Moco (Tagesabgleich) und ob für diesen Einsatz in Moco gebucht wird */
  mocoMonth: number | null; mocoSyncedAt: Date | null; booking: boolean;
};

/** Monatstafel des Backoffice: jeder Einsatz, der im Monat lief, mit Stand, Menge, Abrechnungsweg und Abrechnung. */
export async function board(actor: Actor, month = previousMonth()) {
  await requireBackoffice(actor);
  const today = todayIso();
  const engs = (await db.query.engagements.findMany({ where: eq(schema.engagements.workspaceId, actor.workspaceId) })).filter((e) => activeIn(e, month));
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
      expected: out.length, missing: out.filter((r) => r.status === "ERWARTET").length, toConfirm: out.filter((r) => r.status === "HOCHGELADEN").length, clarify: out.filter((r) => r.status === "KLAERUNG").length,
      billable: out.filter((r) => r.status === "BESTAETIGT" && !r.billed).length, billed: out.filter((r) => r.billed).length, payoutOpen: out.filter((r) => r.payoutOpen).length,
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

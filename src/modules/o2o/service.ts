import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db/client";
import { getConfig } from "@/lib/config";
import { ConflictError, ForbiddenError, NotFoundError, TransitionError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { canViewAccount } from "@/modules/identity/authz";
import { todayIso } from "@/modules/work/calendar";
import type { OrderPosition } from "./parse";
import { bestEngagementFor, type BestandDoc } from "./bestand";
import { RUNNING } from "@/modules/kennzahlen/regeln";
import { canonicalMime, extensionOf, extractDocumentText } from "@/modules/documents/extract";
import { relativePathFor, storeFile } from "@/modules/documents/storage";
import type { ParsedDoc } from "./parse";
import { openPoints, plan, type CaseFacts, type PlanStep } from "./plan";

/**
 * Auftragseingang (e67, Konzept Offer-to-Order v2): Angebote und Bestellungen werden im Assignmentmanager hochgeladen
 * (oder ein Angebot ohne Dokument erfasst). Die App liest vor, die Person bestätigt, dann entstehen Chance, Angebot,
 * Auftrag, Einsatz und Unterlagen. Moco wird als Soll-Zustand geplant (Probelauf), SharePoint wird beschrieben, wenn
 * die Anbindung eingerichtet ist. Beim Vermittler darf der Endkunde offen bleiben und wird später nachgezogen.
 */

export type CaseRow = typeof schema.orderCases.$inferSelect;
export const caseStatusLabel: Record<string, string> = { ENTWURF: "zu bestätigen", ANGEBOT_VERSENDET: "Angebot versendet", BEAUFTRAGT: "beauftragt", ABGESAGT: "abgesagt", STORNIERT: "storniert" };
export const channelLabel: Record<string, string> = { DIREKT: "direkt", VERMITTLER: "über Vermittler" };

export async function canUseOrderIntake(actor: Actor): Promise<boolean> {
  if (hasRole(actor, "BD") || hasRole(actor, "PRINCIPAL")) return true;
  const { canUseAssignments } = await import("@/modules/assignments/service");
  return canUseAssignments(actor);
}

async function requireIntake(actor: Actor) {
  if (!(await canUseOrderIntake(actor))) throw new ForbiddenError("Angebote und Bestellungen laden BD, Principal, Sales Operations, Backoffice und Geschäftsführung hoch.");
}

/** Sales Operations, Backoffice, GF und Admin sehen alle Vorgänge; BD und Principal die ihrer Kunden und ihre eigenen. */
async function seesAll(actor: Actor): Promise<boolean> {
  const { canUseAssignments } = await import("@/modules/assignments/service");
  return canUseAssignments(actor);
}

async function canSeeCase(actor: Actor, c: CaseRow): Promise<boolean> {
  if (c.workspaceId !== actor.workspaceId) return false;
  if (c.createdBy === actor.userId || (await seesAll(actor))) return true;
  const ids = [c.partnerAccountId, c.endCustomerAccountId].filter((x): x is string => !!x);
  if (!ids.length) return false;
  const accs = await db.query.accounts.findMany({ where: inArray(schema.accounts.id, ids) });
  return accs.some((a) => canViewAccount(actor, a));
}

export async function requireCase(actor: Actor, id: string): Promise<CaseRow> {
  const c = await db.query.orderCases.findFirst({ where: and(eq(schema.orderCases.id, id), eq(schema.orderCases.workspaceId, actor.workspaceId)) });
  if (!c || !(await canSeeCase(actor, c))) throw new NotFoundError("Vorgang");
  return c;
}

async function nextNumber(workspaceId: string): Promise<string> {
  const year = todayIso().slice(0, 4);
  const rows = await db.query.orderCases.findMany({ where: eq(schema.orderCases.workspaceId, workspaceId), columns: { number: true } });
  const max = rows.map((r) => /^VG-(\d{4})-(\d+)$/.exec(r.number)).filter((m) => m && m[1] === year).reduce((n, m) => Math.max(n, Number(m![2])), 0);
  return `VG-${year}-${String(max + 1).padStart(4, "0")}`;
}

async function insertCase(actor: Actor, values: Omit<typeof schema.orderCases.$inferInsert, "workspaceId" | "number" | "createdBy">): Promise<CaseRow> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const number = await nextNumber(actor.workspaceId);
    const rows = await db.insert(schema.orderCases).values({ ...values, workspaceId: actor.workspaceId, number, createdBy: actor.userId }).onConflictDoNothing().returning();
    if (rows[0]) return rows[0];
  }
  throw new ConflictError("Vorgangsnummer konnte nicht vergeben werden – bitte erneut versuchen.");
}

// ---------------------------------------------------------------------------
// Datei ablegen und vorlesen
// ---------------------------------------------------------------------------

export type UploadedFile = { name: string; type: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> };

/** Datei als persönliche Quelle ablegen; sie wird einem Projekt zugeordnet, sobald der Vorgang bestätigt ist. */
async function storeUpload(actor: Actor, file: UploadedFile) {
  const cfg = getConfig();
  if (!file || file.size === 0) throw new ValidationError("Bitte eine Datei auswählen.");
  if (file.size > cfg.MAX_UPLOAD_MB * 1024 * 1024) throw new ValidationError(`Die Datei ist größer als ${cfg.MAX_UPLOAD_MB} MB.`);
  const ext = extensionOf(file.name);
  if (!ext) throw new ValidationError("Dateityp nicht unterstützt. Möglich sind PDF, Word (.docx), Excel (.xlsx), Text und E-Mail (.eml).");
  const buf = Buffer.from(await file.arrayBuffer());
  const extract = await extractDocumentText(buf, ext);
  if (extract.status === "FEHLER") throw new ValidationError(extract.note ?? "Die Datei konnte nicht gelesen werden.");
  const title = file.name.replace(/\.[a-z0-9]+$/i, "").slice(0, 200) || "Dokument";
  const { sourceId, documentId, rel } = await db.transaction(async (tx) => {
    const [source] = await tx.insert(schema.sources).values({ workspaceId: actor.workspaceId, setupId: null, type: "DOKUMENT", title, body: extract.text || null, origin: `Angebot & Bestellung ${file.name}`, sourceTime: new Date(), ownerUserId: actor.userId, accessClass: "PERSOENLICH" }).returning();
    await tx.insert(schema.sourceVersions).values({ sourceId: source!.id, versionNo: 1, body: extract.text || null, contentHash: createHash("sha256").update(extract.text).digest("hex") });
    const [doc] = await tx
      .insert(schema.documents)
      .values({ workspaceId: actor.workspaceId, sourceId: source!.id, fileName: file.name.slice(0, 255), mimeType: canonicalMime(ext), sizeBytes: file.size, sha256: createHash("sha256").update(buf).digest("hex"), storagePath: null, extractStatus: extract.status, extractNote: extract.note, pageCount: extract.pageCount, uploadedBy: actor.userId })
      .returning();
    const rel = relativePathFor(actor.workspaceId, doc!.id, ext);
    await tx.update(schema.documents).set({ storagePath: rel }).where(eq(schema.documents.id, doc!.id));
    await recordAudit(tx, actor, "document.uploaded", "SOURCE", source!.id, { auftragseingang: true, sizeBytes: file.size, extractStatus: extract.status });
    return { sourceId: source!.id, documentId: doc!.id, rel };
  });
  try {
    await storeFile(rel, buf);
  } catch (e) {
    await db.update(schema.documents).set({ storagePath: null, extractNote: `Datei konnte nicht abgelegt werden: ${e instanceof Error ? e.message.slice(0, 120) : "Fehler"}` }).where(eq(schema.documents.id, documentId));
  }
  return { sourceId, documentId, text: extract.text, extractStatus: extract.status, fileName: file.name, title, buf, ext };
}

const personTokens = (n: string) => n.replace(/\(.*?\)/g, " ").replace(/,/g, " ").toLocaleLowerCase("de").split(/\s+/).filter((t) => t.length >= 2);

/**
 * Gelesenen Namen auf eine bekannte Person abbilden (e68): gleicher Name (auch „Nachname, Vorname“), sonst eindeutig
 * über den Vornamen, wenn die Person nur so geführt ist, sonst eindeutig über den Nachnamen. Mehrdeutig → keine Zuordnung.
 */
export function matchKnownPerson(name: string, persons: { freelancers: { id: string; displayName: string }[]; users: { id: string; displayName: string }[] }): { kind: "FREELANCER" | "INTERN"; id: string; name: string } | null {
  const want = personTokens(name);
  if (!want.length) return null;
  const all = [...persons.freelancers.map((f) => ({ kind: "FREELANCER" as const, id: f.id, name: f.displayName })), ...persons.users.map((u) => ({ kind: "INTERN" as const, id: u.id, name: u.displayName }))];
  const same = all.filter((p) => { const t = personTokens(p.name); return t.length === want.length && t.every((x) => want.includes(x)); });
  if (same.length === 1) return same[0]!;
  if (same.length > 1) return null;
  const firstOnly = all.filter((p) => { const t = personTokens(p.name); return t.length === 1 && t[0] === want[0]; });
  if (firstOnly.length === 1 && want.length >= 2) return firstOnly[0]!;
  const last = want[want.length - 1]!;
  const byLast = all.filter((p) => { const t = personTokens(p.name); return t.length >= 2 && t.includes(last) && t.some((x) => x[0] === want[0]![0]); });
  return byLast.length === 1 ? byLast[0]! : null;
}

/** Namen von Freelancern und internen Personen für die Personenerkennung. */
async function knownPersons(workspaceId: string) {
  const [fls, users] = await Promise.all([
    db.query.freelancers.findMany({ where: eq(schema.freelancers.workspaceId, workspaceId), columns: { id: true, displayName: true, mergedIntoId: true } }),
    db.query.users.findMany({ where: and(eq(schema.users.workspaceId, workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true, displayName: true } }),
  ]);
  return { freelancers: fls.filter((f) => !f.mergedIntoId), users };
}

const normName = (n: string) => n.toLocaleLowerCase("de").replace(/\(.*?\)/g, " ").replace(/\b(gmbh|ag|eg|se|kg|mbh|co|e\.?v\.?|deutschland|germany)\b/g, " ").replace(/[^a-z0-9äöüß]+/g, " ").trim();

/** e157: passender bestehender Einsatz zu einer Bestellung – Kandidaten sind alle nicht beendeten Einsätze. */
async function suggestExistingEngagement(actor: Actor, doc: BestandDoc): Promise<{ id: string; label: string; reasons: string[]; person: { kind: "FREELANCER" | "INTERN"; id: string } | null } | null> {
  const { groupRoot } = await import("@/modules/strands/service");
  const accs = await db.query.accounts.findMany({ where: eq(schema.accounts.workspaceId, actor.workspaceId), columns: { id: true, name: true, parentAccountId: true } });
  const par = new Map(accs.map((a) => [a.id, a.parentAccountId]));
  const roots = new Set(doc.accountIds.map((id) => groupRoot(par, id)));
  const accountIds = accs.filter((a) => roots.has(groupRoot(par, a.id))).map((a) => a.id);
  const engs = await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), inArray(schema.engagements.status, [...RUNNING])) });
  if (!engs.length) return null;
  const ids = engs.map((e) => e.id);
  const [fls, us, periods] = await Promise.all([
    db.query.freelancers.findMany({ where: eq(schema.freelancers.workspaceId, actor.workspaceId), columns: { id: true, displayName: true } }),
    db.query.users.findMany({ where: eq(schema.users.workspaceId, actor.workspaceId), columns: { id: true, displayName: true } }),
    db.query.engagementPeriods.findMany({ where: inArray(schema.engagementPeriods.engagementId, ids), columns: { engagementId: true, validFrom: true, vk: true, rateUnit: true } }),
  ]);
  const nameOf = (e: (typeof engs)[number]) => (e.freelancerId ? fls.find((f) => f.id === e.freelancerId)?.displayName : us.find((u) => u.id === e.internalUserId)?.displayName) ?? null;
  const vkOf = (id: string) => {
    const p = periods.filter((x) => x.engagementId === id && x.vk != null && x.rateUnit === "TAG").sort((a, b) => b.validFrom.localeCompare(a.validFrom))[0];
    return p ? Number(p.vk) : null;
  };
  // Nur Bestand ohne Bestellung (von Hand angelegt, aus Moco übernommen) – oder dieselbe Bestellnummer. Hat der Einsatz
  // schon eine andere Bestellung, ist eine weitere im selben Zeitraum ein eigener Auftrag (Rückfrage, e71).
  const withOrder = new Set((await db.query.orderCases.findMany({ where: and(eq(schema.orderCases.workspaceId, actor.workspaceId), inArray(schema.orderCases.engagementId, ids), eq(schema.orderCases.status, "BEAUFTRAGT")), columns: { engagementId: true } })).map((c) => c.engagementId));
  const sameNo = (a: string | null, b: string | null) => !!a && !!b && a.replace(/\s+/g, "").toLowerCase() === b.replace(/\s+/g, "").toLowerCase();
  const open = engs.filter((e) => sameNo(e.orderReference, doc.orderNumber) || (!e.orderReference && !withOrder.has(e.id)));
  const best = bestEngagementFor({ ...doc, accountIds }, open.map((e) => ({ id: e.id, accountId: e.accountId, start: e.actualStart ?? e.plannedStart, end: e.actualEnd ?? e.plannedEnd, orderReference: e.orderReference, freelancerId: e.freelancerId, internalUserId: e.internalUserId, personName: nameOf(e), title: e.title, vk: vkOf(e.id) })));
  if (!best) return null;
  const e = engs.find((x) => x.id === best.id)!;
  const de = (d: string | null) => (d ? d.split("-").reverse().join(".") : "?");
  return {
    id: e.id,
    label: `${nameOf(e) ?? e.title} · ${accs.find((a) => a.id === e.accountId)?.name ?? "?"} · ${de(e.actualStart ?? e.plannedStart)}–${de(e.actualEnd ?? e.plannedEnd)}`,
    reasons: best.reasons,
    person: e.freelancerId ? { kind: "FREELANCER", id: e.freelancerId } : e.internalUserId ? { kind: "INTERN", id: e.internalUserId } : null,
  };
}

/** Kunde zu einem Namen: exakter Treffer nach Normalisierung, sonst ein eindeutiger Treffer über das erste Wort. */
async function findAccountByName(actor: Actor, name: string) {
  const n = normName(name);
  if (n.length < 2) return null;
  const all = await db.query.accounts.findMany({ where: and(eq(schema.accounts.workspaceId, actor.workspaceId), inArray(schema.accounts.status, ["ACTIVE", "DORMANT"])) });
  const exact = all.filter((a) => normName(a.name) === n || a.aliases.some((x) => normName(x) === n));
  if (exact.length === 1) return exact[0]!;
  const first = n.split(" ")[0]!;
  const loose = first.length >= 4 ? all.filter((a) => normName(a.name).split(" ").includes(first)) : [];
  return loose.length === 1 ? loose[0]! : null;
}

export type Suggestion = {
  parsed: ParsedDoc;
  partnerAccountId: string | null;
  partnerReason: string | null;
  endCustomerAccountId: string | null;
  personKind: "FREELANCER" | "INTERN" | null;
  personId: string | null;
  /** passender offener Vorgang (Bestellung zum Angebot) und laufender Einsatz derselben Person (Verlängerung) */
  matchCaseId: string | null;
  matchReason: string | null;
  renewalEngagementId: string | null;
  /** e157: der Vorschlag ist ein bestehender Einsatz, zu dem die Bestellung nachgezogen wird (Bezeichnung und Gründe) */
  bestand?: { label: string; reasons: string[] };
  sourceId: string | null;
  fileName: string | null;
  extractStatus: string | null;
  /** wie gelesen wurde: KI (mit Modell) oder Regeln */
  /** dieselbe Person läuft im selben Zeitraum schon beim Kunden – Rückfrage statt Annahme */
  parallelNote?: string;
  readMode?: "KI" | "REGELN";
  readNote?: string;
  /** e74: Sammelbestellung – je Position der vorgeschlagene offene Angebots-Vorgang (über Zeitraum, Tagessatz, Tage) */
  positions?: PositionMatch[];
};

export type PositionMatch = OrderPosition & { matchCaseId: string | null; matchReason: string | null };

/**
 * e74: Positionen einer Sammelbestellung den offenen Angeboten zuordnen. Beim Kunden steht oft keine Angebotsnummer
 * und keine Person in der Bestellung – dann bleiben Tagessatz (muss passen), Zeitraum und Tage. Jedes Angebot wird
 * höchstens einer Position zugeordnet; Gleichstand bleibt offen statt geraten.
 */
export async function matchPositions(actor: Actor, partnerAccountId: string | null, positions: OrderPosition[]): Promise<PositionMatch[]> {
  const open = (await db.query.orderCases.findMany({ where: and(eq(schema.orderCases.workspaceId, actor.workspaceId), eq(schema.orderCases.status, "ANGEBOT_VERSENDET")) }))
    .filter((c) => !partnerAccountId || c.partnerAccountId === partnerAccountId || c.endCustomerAccountId === partnerAccountId);
  const pairs: { pi: number; c: CaseRow; score: number; why: string[] }[] = [];
  positions.forEach((p, pi) => {
    for (const c of open) {
      if (c.dailyRate == null || Math.abs(Number(c.dailyRate) - p.rate) > 0.5) continue;
      const why = [`Tagessatz ${p.rate} €`];
      let score = 4;
      if (p.start && p.end && c.startDate === p.start && c.endDate === p.end) { score += 2; why.push("gleicher Zeitraum"); }
      else if (p.start && p.end && c.startDate && c.endDate && c.startDate <= p.end && p.start <= c.endDate) { score += 1; why.push("Zeitraum überschneidet sich"); }
      if (c.days != null && Number(c.days) === p.days) { score += 1; why.push(`${p.days} Tage`); }
      // e111: Bezeichnung der Position (z. B. „Business Analyst (System X)“) gegen die Rolle des Angebots
      const words = (t: string | null | undefined) => new Set((t ?? "").toLowerCase().split(/[^a-zäöüß0-9]+/).filter((w) => w.length >= 5));
      const pw = words(p.label);
      const common = [...words(c.role)].filter((w) => pw.has(w));
      const distinct = common.filter((w) => positions.filter((q) => words(q.label).has(w)).length < positions.length);
      if (distinct.length) { score += 3; why.push(`Bezeichnung „${distinct.slice(0, 2).join(" ")}“`); }
      pairs.push({ pi, c, score, why });
    }
  });
  pairs.sort((a, b) => b.score - a.score);
  const out: PositionMatch[] = positions.map((p) => ({ ...p, matchCaseId: null, matchReason: null }));
  const usedCase = new Set<string>();
  const donePos = new Set<number>();
  for (const pr of pairs) {
    if (usedCase.has(pr.c.id) || donePos.has(pr.pi)) continue;
    // eindeutig? gleich gute Alternative für dieselbe Position oder dasselbe Angebot → offen lassen
    // e111: Gleichwertig heißt hier austauschbar – gleiche Positionen bzw. gleiche Angebote derselben Person: dann ist die
    // Reihenfolge egal und es wird trotzdem zugeordnet
    const samePos = (a: number, b: number) => { const x = positions[a]!, y = positions[b]!; return x.rate === y.rate && x.days === y.days && x.start === y.start && x.end === y.end && (x.label ?? "") === (y.label ?? ""); };
    const sameOffer = (a: CaseRow, b: CaseRow) => a.dailyRate === b.dailyRate && a.startDate === b.startDate && a.endDate === b.endDate && a.days === b.days && (a.freelancerId ?? a.internalUserId ?? a.personName) === (b.freelancerId ?? b.internalUserId ?? b.personName) && !!(a.freelancerId ?? a.internalUserId ?? a.personName);
    const rival = pairs.find((x) => x !== pr && x.score === pr.score && !usedCase.has(x.c.id) && !donePos.has(x.pi) && ((x.pi === pr.pi && !sameOffer(x.c, pr.c)) || (x.c.id === pr.c.id && !samePos(x.pi, pr.pi))));
    if (rival) continue;
    out[pr.pi] = { ...out[pr.pi]!, matchCaseId: pr.c.id, matchReason: pr.why.join(", ") };
    usedCase.add(pr.c.id);
    donePos.add(pr.pi);
  }
  return out;
}

/** Hochladen: Datei ablegen, vorlesen, Kunde, Person und passenden Vorgang vorschlagen; der Vorgang steht dann „zu bestätigen“. */
export async function uploadForCase(actor: Actor, file: UploadedFile, opts: { forCaseId?: string } = {}): Promise<CaseRow> {
  await requireIntake(actor);
  const base = opts.forCaseId ? await requireCase(actor, opts.forCaseId) : null;
  // B8: dieselbe Datei nicht zweimal – ein offener Entwurf wird wieder geöffnet, ein bestätigter Vorgang genannt
  if (file && file.size > 0) {
    const sha = createHash("sha256").update(Buffer.from(await file.arrayBuffer())).digest("hex");
    const same = await db.query.documents.findMany({ where: and(eq(schema.documents.workspaceId, actor.workspaceId), eq(schema.documents.sha256, sha)), columns: { sourceId: true } });
    if (same.length) {
      const srcIds = new Set(same.map((d) => d.sourceId));
      const cases = await db.query.orderCases.findMany({ where: and(eq(schema.orderCases.workspaceId, actor.workspaceId), inArray(schema.orderCases.status, ["ENTWURF", "ANGEBOT_VERSENDET", "BEAUFTRAGT"])) });
      const hit = cases.find((c) => srcIds.has(String((c.parsed as { sourceId?: string } | null)?.sourceId ?? "")));
      // e74: eigener offener Entwurf derselben Datei → neu lesen (z. B. nach einem Update der Erkennung), alten Entwurf verwerfen
      if (hit?.status === "ENTWURF" && hit.createdBy === actor.userId) await db.delete(schema.orderCases).where(eq(schema.orderCases.id, hit.id));
      else if (hit?.status === "ENTWURF") return hit;
      // e128: bestätigte Sammelbestellung mit noch offenen Positionen → den Vorgang öffnen statt abzulehnen
      else if (hit && hit.status === "BEAUFTRAGT" && (await remainingPositions(actor, hit)).length) return hit;
      else if (hit) throw new ConflictError(`Diese Datei ist bereits als ${hit.number} erfasst.`);
    }
  }
  const up = await storeUpload(actor, file);
  const persons = await knownPersons(actor.workspaceId);
  const accountNames = (await db.query.accounts.findMany({ where: and(eq(schema.accounts.workspaceId, actor.workspaceId), inArray(schema.accounts.status, ["ACTIVE", "DORMANT"])), columns: { name: true } })).map((a) => a.name);
  const { readDocument } = await import("./ai");
  const read = await readDocument(actor, { text: up.text, fileName: up.fileName, knownPersons: [...persons.freelancers.map((f) => f.displayName), ...persons.users.map((u) => u.displayName)], knownAccounts: accountNames });
  const parsed = read.parsed;
  // e71: bekanntes Angebotsformular (Excel) – Werte direkt aus den Zellen schlagen KI und Texterkennung
  if (up.ext === "xlsx") {
    const { readOfferTemplate } = await import("./template");
    const t = await readOfferTemplate(up.buf);
    if (t) for (const [k, v] of Object.entries(t)) if (v) (parsed as Record<string, unknown>)[k] = v;
  }
  // Vertragspartner: zuerst die Vertragspartei laut Dokument (bekannt → Kunde, unbekannt → als neuer Name vorbelegt);
  // nur wenn das Dokument keine nennt, die allgemeine Erkennung (Kennung, Domäne, Name) – ohne den genannten Endkunden
  let partnerAccountId: string | null = base?.partnerAccountId ?? null;
  let partnerReason: string | null = base ? "vom Vorgang" : null;
  if (!partnerAccountId && parsed.sender) {
    const senderAcc = await findAccountByName(actor, parsed.sender.value);
    if (senderAcc) {
      partnerAccountId = senderAcc.id;
      partnerReason = `Vertragspartei „${parsed.sender.value}“ im Dokument`;
    } else partnerReason = `Vertragspartei „${parsed.sender.value}“ ist noch nicht angelegt – wird beim Bestätigen neu angelegt`;
  }
  if (!partnerAccountId && !parsed.sender && up.text) {
    const { routeText } = await import("@/modules/eingang/service");
    const withoutEnd = parsed.endCustomer ? up.text.split(parsed.endCustomer.value).join(" ") : up.text;
    const r = await routeText(actor, withoutEnd.slice(0, 20000)).catch(() => null);
    if (r?.account) {
      partnerAccountId = r.account.id;
      partnerReason = r.reason;
    }
  }
  const endCustomer = base?.endCustomerAccountId ? { id: base.endCustomerAccountId } : parsed.endCustomer ? await findAccountByName(actor, parsed.endCustomer.value) : null;
  if (endCustomer && partnerAccountId === endCustomer.id && !base) {
    partnerAccountId = null;
    partnerReason = null;
  }
  const partner = partnerAccountId ? await db.query.accounts.findFirst({ where: eq(schema.accounts.id, partnerAccountId) }) : null;
  // Person: der gelesene Name (KI oder Regel) wird auf bekannte Freelancer bzw. interne Personen abgebildet –
  // auch wenn sie im Tool nur mit Vornamen oder „Nachname, Vorname“ geführt sind
  const match = parsed.person ? matchKnownPerson(parsed.person.value, persons) : null;
  const fl = match?.kind === "FREELANCER" ? persons.freelancers.find((f) => f.id === match.id) ?? null : null;
  const us = match?.kind === "INTERN" ? persons.users.find((u) => u.id === match.id) ?? null : null;
  if (parsed.person && match && match.name !== parsed.person.value) parsed.person = { ...parsed.person, value: match.name, evidence: `${parsed.person.evidence} → bekannt als „${match.name}“` };
  const sug: Suggestion = {
    parsed,
    partnerAccountId,
    partnerReason,
    endCustomerAccountId: endCustomer?.id ?? null,
    personKind: fl ? "FREELANCER" : us ? "INTERN" : null,
    personId: fl?.id ?? us?.id ?? null,
    matchCaseId: base?.id ?? null,
    matchReason: base ? "Upload am Vorgang" : null,
    renewalEngagementId: null,
    sourceId: up.sourceId,
    fileName: up.fileName,
    extractStatus: up.extractStatus,
    readMode: read.mode,
    readNote: read.note,
  };
  if (!base && parsed.kind?.value === "BESTELLUNG") {
    const m = await matchOpenCase(actor, { offerNumber: parsed.offerNumber?.value ?? null, brokerRef: parsed.brokerRef?.value ?? null, partnerAccountId, freelancerId: fl?.id ?? null, internalUserId: us?.id ?? null });
    if (m) {
      sug.matchCaseId = m.case.id;
      sug.matchReason = m.reason;
    }
  }
  // Verlängerung: dieselbe Person läuft schon beim Vertragspartner bzw. Endkunden
  if (fl || us) {
    const direct = [partnerAccountId, endCustomer?.id ?? null, base?.endCustomerAccountId ?? null].filter((x): x is string => !!x);
    // e106: der ganze Konzern zählt als „dieser Kunde“ (ITERGO ↔ ERGO Group)
    const { groupRoot } = await import("@/modules/strands/service");
    const allAcc = await db.query.accounts.findMany({ where: eq(schema.accounts.workspaceId, actor.workspaceId), columns: { id: true, parentAccountId: true } });
    const par = new Map(allAcc.map((a) => [a.id, a.parentAccountId]));
    const roots = new Set(direct.map((id) => groupRoot(par, id)));
    const accIds = allAcc.filter((a) => roots.has(groupRoot(par, a.id))).map((a) => a.id);
    // e101: laufende Einsätze der Person bei allen Kunden – eine Bestellung kommt oft von der Konzernmutter oder über
    // einen Vermittler, während der Einsatz beim Tochterunternehmen läuft
    const running = await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), inArray(schema.engagements.status, [...RUNNING]), fl ? eq(schema.engagements.freelancerId, fl.id) : eq(schema.engagements.internalUserId, us!.id)) });
    const start = parsed.start?.value ?? null;
    const fit = followUpOf(running, start, accIds);
    if (fit && !sug.matchCaseId) {
      sug.renewalEngagementId = fit.id;
      if (!accIds.includes(fit.accountId)) sug.parallelNote = `${parsed.person?.value ?? "Die Person"} läuft schon in einem Einsatz bei einem anderen Kunden („${fit.title}“) – die Bestellung wird ihm als Verlängerung zugeordnet. Ist es wirklich ein zweiter, paralleler Einsatz, unten „– neuer Einsatz –“ wählen und das bestätigen.`;
    } else if (running.some((e) => accIds.includes(e.accountId))) {
      const n = running.filter((e) => accIds.includes(e.accountId)).length;
      sug.parallelNote = `${parsed.person?.value ?? "Die Person"} hat bei diesem Kunden bereits ${n === 1 ? "einen laufenden Einsatz" : `${n} laufende Einsätze`} im selben Zeitraum. Soll ein laufender verlängert werden, unten „Gehört zu bestehendem Einsatz“ wählen; ein weiterer, eigener Einsatz muss bestätigt werden.`;
    }
  }
  // e157: Bestellung zu einem bestehenden Einsatz (von Hand angelegt oder aus Moco übernommen) – auch ohne erkannte
  // Person und auch, wenn der Zeitraum derselbe ist. Nur ein eindeutiger Treffer wird vorgeschlagen.
  if (parsed.kind?.value === "BESTELLUNG" && !sug.matchCaseId && !sug.renewalEngagementId) {
    const hit = await suggestExistingEngagement(actor, {
      start: parsed.start?.value ?? null, end: parsed.end?.value ?? null, rate: parsed.dailyRate?.value ?? null, orderNumber: parsed.orderNumber?.value ?? null,
      personName: parsed.person?.value ?? null, freelancerId: fl?.id ?? null, internalUserId: us?.id ?? null,
      accountIds: [partnerAccountId, endCustomer?.id ?? null].filter((x): x is string => !!x),
    });
    if (hit) {
      sug.renewalEngagementId = hit.id;
      sug.bestand = { label: hit.label, reasons: hit.reasons };
      delete sug.parallelNote;
      if (!sug.personId && hit.person) {
        sug.personKind = hit.person.kind;
        sug.personId = hit.person.id;
      }
    }
  }
  // e74: Sammelbestellung – mehrere Positionen: je Position das passende Angebot vorschlagen; Einzelwerte bleiben leer,
  // damit nicht ein Satz aus einer Position für die ganze Bestellung gilt. Eine Position füllt fehlende Werte auf.
  const pos = parsed.positions ?? [];
  if (pos.length >= 2) {
    if (!parsed.kind) parsed.kind = { value: "BESTELLUNG", evidence: "mehrere Bestellpositionen", by: "REGEL" };
    sug.positions = await matchPositions(actor, partnerAccountId, pos);
    sug.matchCaseId = null;
    sug.matchReason = null;
    sug.renewalEngagementId = null;
    const s0 = pos[0]!;
    // e110: gleicher Satz in allen Positionen ist eindeutig – der bleibt; Tage nur, wenn es eine Person sein könnte, nicht
    parsed.dailyRate = pos.every((p) => p.rate === s0.rate) ? { value: s0.rate, evidence: s0.evidence, by: "REGEL" } : null;
    parsed.days = null;
    if (pos.every((p) => p.start === s0.start && p.end === s0.end) && s0.start && s0.end) {
      parsed.start = { value: s0.start, evidence: s0.evidence, by: "REGEL" };
      parsed.end = { value: s0.end, evidence: s0.evidence, by: "REGEL" };
    }
  } else if (pos.length === 1) {
    const p0 = pos[0]!;
    if (!parsed.dailyRate) parsed.dailyRate = { value: p0.rate, evidence: p0.evidence, by: "REGEL" };
    if (!parsed.days) parsed.days = { value: p0.days, evidence: p0.evidence, by: "REGEL" };
    if (!parsed.start && p0.start) parsed.start = { value: p0.start, evidence: p0.evidence, by: "REGEL" };
    if (!parsed.end && p0.end) parsed.end = { value: p0.end, evidence: p0.evidence, by: "REGEL" };
  }
  // Vermittler: als solcher geführt, laut KI ein Vermittler, oder das Dokument nennt einen Endkunden neben dem Vertragspartner
  const channel = partner?.accountKind === "VERMITTLER" || parsed.intermediary?.value === true || (!base && parsed.endCustomer && parsed.endCustomer.value !== parsed.sender?.value) ? "VERMITTLER" : base?.channel ?? "DIREKT";
  const c = await insertCase(actor, {
    channel,
    status: "ENTWURF",
    partnerAccountId,
    endCustomerAccountId: sug.endCustomerAccountId,
    endCustomerHint: parsed.endCustomer?.value ?? null,
    personName: parsed.person?.value ?? base?.personName ?? null,
    freelancerId: fl?.id ?? null,
    internalUserId: us?.id ?? null,
    role: parsed.role?.value ?? base?.role ?? null,
    startDate: parsed.start?.value ?? null,
    endDate: parsed.end?.value ?? null,
    dailyRate: parsed.dailyRate ? String(parsed.dailyRate.value) : base?.dailyRate ?? null,
    days: parsed.days?.value ?? null,
    travelBudget: parsed.travelBudget?.value ?? null,
    offerNumber: parsed.offerNumber?.value ?? base?.offerNumber ?? null,
    brokerRef: parsed.brokerRef?.value ?? base?.brokerRef ?? null,
    orderNumber: parsed.orderNumber?.value ?? null,
    parsed: sug as unknown as Record<string, unknown>,
  });
  await recordAudit(db, actor, "order_case.uploaded", "ORDER_CASE", c.id, { datei: up.fileName, art: parsed.kind?.value ?? null, vorgang: sug.matchCaseId });
  return c;
}

/** Zuordnung einer Bestellung zum Angebot: Moco-Angebotsnummer, Vermittler-Referenz oder Person beim selben Vertragspartner. */
export async function matchOpenCase(actor: Actor, k: { offerNumber: string | null; brokerRef: string | null; partnerAccountId: string | null; freelancerId: string | null; internalUserId: string | null }): Promise<{ case: CaseRow; reason: string } | null> {
  const open = await db.query.orderCases.findMany({ where: and(eq(schema.orderCases.workspaceId, actor.workspaceId), eq(schema.orderCases.status, "ANGEBOT_VERSENDET")) });
  if (k.offerNumber) {
    const m = open.filter((c) => c.offerNumber && c.offerNumber.toLowerCase() === k.offerNumber!.toLowerCase());
    if (m.length === 1) return { case: m[0]!, reason: `Angebotsnummer ${k.offerNumber}` };
  }
  if (k.brokerRef) {
    const m = open.filter((c) => c.brokerRef && c.brokerRef.toLowerCase() === k.brokerRef!.toLowerCase() && (!k.partnerAccountId || c.partnerAccountId === k.partnerAccountId));
    if (m.length === 1) return { case: m[0]!, reason: `Referenz ${k.brokerRef}` };
  }
  if (k.freelancerId || k.internalUserId) {
    const m = open.filter((c) => (k.freelancerId ? c.freelancerId === k.freelancerId : c.internalUserId === k.internalUserId) && (!k.partnerAccountId || c.partnerAccountId === k.partnerAccountId))
      // e72: trägt das Dokument eine andere Angebotsnummer, ist es ein weiteres Angebot – keine neue Fassung des vorhandenen
      .filter((c) => !(k.offerNumber && c.offerNumber && c.offerNumber.toLowerCase() !== k.offerNumber.toLowerCase()));
    if (m.length === 1) return { case: m[0]!, reason: "dieselbe Person beim selben Vertragspartner" };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Bestätigen
// ---------------------------------------------------------------------------

const opt = (n: number) => z.string().trim().max(n).optional().default("");
const dateOpt = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal("")).optional().default("");

/** e106: Beschaffungsweg am Kunden aus der Bestellung lernen (nur wenn leer). */
async function learnProcurement(c: CaseRow) {
  if (c.status !== "BEAUFTRAGT") return;
  const target = c.channel === "VERMITTLER" ? c.endCustomerAccountId : c.partnerAccountId;
  if (!target) return;
  await db.update(schema.accounts).set({ procurementChannel: c.channel === "VERMITTLER" ? "VERMITTLER" : "DIREKT", updatedAt: new Date() }).where(and(eq(schema.accounts.id, target), isNull(schema.accounts.procurementChannel)));
}

/** e106: nach dem Bestätigen automatisch nach Moco – nur wenn eingeschaltet und die Person schreiben darf. */
async function autoWriteMoco(actor: Actor, c: CaseRow) {
  const m = await import("./moco");
  if (!m.mocoWriteOn() || !m.canWriteMoco(actor)) return;
  if (c.isRenewal) return; // Verlängerung: Projektende schreibt die Verlängerung selbst fort
  if (c.status !== "BEAUFTRAGT" && c.status !== "ANGEBOT_VERSENDET") return;
  if (c.channel === "VERMITTLER" && c.status === "BEAUFTRAGT" && !c.endCustomerAccountId) return;
  await m.writeCaseToMoco(actor, c.id, {});
}

/**
 * e101: Zu welchem laufenden Einsatz gehört eine Bestellung ab `start`? Ein Einsatz, in dessen Laufzeit der Start fällt
 * oder an den er innerhalb eines Monats anschließt. Eindeutig muss es sein; Einsätze beim Vertragspartner/Endkunden
 * gehen vor.
 */
export function followUpOf<T extends { id: string; accountId: string; actualStart: string | null; plannedStart: string | null; actualEnd: string | null; plannedEnd: string | null }>(running: T[], start: string | null, preferAccountIds: string[]): T | null {
  if (!running.length) return null;
  const plus = (iso: string, d: number) => { const x = new Date(`${iso}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); };
  const fits = running.filter((e) => {
    if (!start) return true;
    const s = e.actualStart ?? e.plannedStart ?? "0000-01-01";
    const end = e.actualEnd ?? e.plannedEnd;
    return s < start && (!end || start <= plus(end, 31));
  });
  const pref = fits.filter((e) => preferAccountIds.includes(e.accountId));
  if (pref.length === 1) return pref[0]!;
  if (!pref.length && fits.length === 1) return fits[0]!;
  return null;
}

export const confirmInput = z.object({
  kind: z.enum(["ANGEBOT", "BESTELLUNG"]),
  channel: z.enum(["DIREKT", "VERMITTLER"]),
  partnerAccountId: opt(100),
  partnerNewName: opt(200),
  endCustomerAccountId: opt(100),
  endCustomerNewName: opt(200),
  endCustomerHint: opt(200),
  personKind: z.enum(["FREELANCER", "INTERN", ""]).optional().default(""),
  freelancerId: opt(100),
  internalUserId: opt(100),
  personNewName: opt(200),
  role: opt(200),
  startDate: dateOpt,
  endDate: dateOpt,
  dailyRate: z.string().trim().regex(/^(\d{1,5}([.,]\d{1,2})?)?$/, "Tagessatz bitte als Zahl, z. B. 960 oder 960,50").optional().default(""),
  days: z.string().trim().regex(/^(\d{1,4}([.,]\d{1,2})?)?$/, "Tage bitte als Zahl, z. B. 32 oder 32,5").optional().default(""),
  /** e111: Reisekosten-Budget in Euro */
  travelBudget: z.string().trim().regex(/^(\d{1,3}(\.\d{3})*([,]\d{1,2})?|\d{1,7}([.,]\d{1,2})?)?$/, "Reisekosten bitte als Betrag, z. B. 2000 oder 2.000,00").optional().default(""),
  offerNumber: opt(100),
  brokerRef: opt(100),
  orderNumber: opt(100),
  /** e74: Position in einer Sammelbestellung */
  orderPosition: z.string().trim().regex(/^\d{0,3}$/).optional().default(""),
  /** Bestellung gehört zu diesem Vorgang (Angebot) */
  matchCaseId: opt(100),
  /** Bestellung verlängert diesen laufenden Einsatz */
  renewalEngagementId: opt(100),
  /** verantwortlicher BD, wenn der Kunde noch keinen hat */
  bdUserId: opt(100),
  /** e101: bewusst ein weiterer, paralleler Einsatz derselben Person */
  parallelOk: z.union([z.literal("on"), z.literal("true"), z.literal("")]).optional().default(""),
  /** Abweichungen zum Angebot bewusst bestätigt (B7) */
  deviationsOk: z.union([z.literal("on"), z.literal("true"), z.literal("")]).optional().default(""),
  note: opt(1000),
});
export type ConfirmInput = z.infer<typeof confirmInput>;

async function ensureAccount(actor: Actor, id: string, newName: string, kind: "KUNDE" | "VERMITTLER"): Promise<typeof schema.accounts.$inferSelect | null> {
  if (id) {
    const a = await db.query.accounts.findFirst({ where: and(eq(schema.accounts.id, id), eq(schema.accounts.workspaceId, actor.workspaceId)) });
    if (!a) throw new NotFoundError("Kunde");
    return a;
  }
  if (!newName) return null;
  // R3: nie still eine Dublette anlegen – ein gleichnamiger Kunde wird genommen
  const existing = await findAccountByName(actor, newName);
  if (existing) return existing;
  const { createAccount } = await import("@/modules/accounts/service");
  const a = await createAccount(actor, { name: newName, orgType: "SONSTIGE", responsibleBdUserId: hasRole(actor, "BD") ? actor.userId : null });
  if (kind === "VERMITTLER") await db.update(schema.accounts).set({ accountKind: "VERMITTLER", procurementChannel: "VERMITTLER" }).where(eq(schema.accounts.id, a.id));
  return (await db.query.accounts.findFirst({ where: eq(schema.accounts.id, a.id) }))!;
}

/**
 * Verantwortlich für Chance und Einsatz: der BD des Kunden, sonst der des Vertragspartners, sonst die gewählte Person,
 * sonst wer hochlädt (wenn BD oder Principal). Hat der Kunde noch keinen BD, wird die gewählte Person dort eingetragen.
 */
async function ownerFor(actor: Actor, target: typeof schema.accounts.$inferSelect, i: ConfirmInput): Promise<string> {
  if (target.responsibleBdUserId) return target.responsibleBdUserId;
  const partner = i.partnerAccountId ? await db.query.accounts.findFirst({ where: eq(schema.accounts.id, i.partnerAccountId), columns: { responsibleBdUserId: true } }) : null;
  const pick = i.bdUserId || partner?.responsibleBdUserId || (hasRole(actor, "BD") || hasRole(actor, "PRINCIPAL") ? actor.userId : "");
  if (!pick) throw new ValidationError(`Für ${target.name} ist noch kein BD hinterlegt – bitte im Formular „Verantwortlicher BD“ wählen.`);
  const u = await db.query.users.findFirst({ where: and(eq(schema.users.id, pick), eq(schema.users.workspaceId, actor.workspaceId)) });
  if (!u) throw new NotFoundError("BD");
  await db.update(schema.accounts).set({ responsibleBdUserId: u.id, updatedAt: new Date() }).where(and(eq(schema.accounts.id, target.id), eq(schema.accounts.workspaceId, actor.workspaceId)));
  const has = await db.query.roleAssignments.findFirst({ where: and(eq(schema.roleAssignments.userId, u.id), eq(schema.roleAssignments.accountId, target.id), eq(schema.roleAssignments.role, "BD")) });
  if (!has) await db.insert(schema.roleAssignments).values({ workspaceId: actor.workspaceId, userId: u.id, role: "BD", scope: "ACCOUNT", accountId: target.id });
  return u.id;
}

/** Projekt als Gruppierung: das jüngste offene Projekt des Kunden, sonst „Allgemein“. */
async function ensureSetup(actor: Actor, account: typeof schema.accounts.$inferSelect): Promise<string> {
  const setups = (await db.query.projectSetups.findMany({ where: eq(schema.projectSetups.accountId, account.id), orderBy: desc(schema.projectSetups.updatedAt) })).filter((s) => s.status !== "ARCHIVIERT");
  const general = setups.find((s) => s.name === "Allgemein") ?? setups[0];
  if (general) return general.id;
  const { createSetup } = await import("@/modules/setups/service");
  const s = await createSetup(actor, { accountId: account.id, name: "Allgemein", contextNote: "Angelegt aus „Angebot & Bestellung“.", bdUserId: account.responsibleBdUserId ?? (hasRole(actor, "BD") ? actor.userId : null) });
  return s.id;
}

async function resolvePersonFields(actor: Actor, i: ConfirmInput) {
  if (i.personKind === "INTERN" && i.internalUserId) {
    const u = await db.query.users.findFirst({ where: and(eq(schema.users.id, i.internalUserId), eq(schema.users.workspaceId, actor.workspaceId)) });
    if (!u) throw new NotFoundError("Person");
    return { personName: u.displayName, freelancerId: null, internalUserId: u.id };
  }
  if (i.personKind === "FREELANCER" && i.freelancerId) {
    const f = await db.query.freelancers.findFirst({ where: and(eq(schema.freelancers.id, i.freelancerId), eq(schema.freelancers.workspaceId, actor.workspaceId)) });
    if (!f) throw new NotFoundError("Freelancer");
    return { personName: f.displayName, freelancerId: f.id, internalUserId: null };
  }
  // e116: neu eingetippter Name einer internen Person → die interne Person (nie ein zweiter Datensatz)
  if (i.personNewName) {
    const intern = await (await import("@/modules/cleanup/internal-person")).internalUserFor(actor.workspaceId, { name: i.personNewName });
    if (intern) return { personName: intern.displayName, freelancerId: null, internalUserId: intern.id };
  }
  return { personName: i.personNewName || null, freelancerId: null, internalUserId: null };
}

/** Datei des Vorgangs als Unterlage beim richtigen Kunden; Quelle dem Projekt zuordnen; SharePoint, falls eingerichtet. */
async function attachFile(actor: Actor, c: CaseRow, kind: "ANGEBOT" | "BESTELLUNG", accountId: string, setupId: string, engagementId: string | null, title: string): Promise<{ documentId: string; sharepoint: { state: string; note: string | null; link: string | null } } | null> {
  const sug = (c.parsed ?? {}) as Partial<Suggestion>;
  if (!sug.sourceId) return null;
  const src = await db.query.sources.findFirst({ where: eq(schema.sources.id, sug.sourceId) });
  if (src && !src.setupId) await db.update(schema.sources).set({ setupId, accessClass: "ACCOUNT_TEAM" }).where(eq(schema.sources.id, src.id));
  const [d] = await db
    .insert(schema.contractDocuments)
    .values({ workspaceId: actor.workspaceId, accountId, side: "KUNDE", docType: kind, title, signedStatus: kind === "BESTELLUNG" ? "UNTERSCHRIEBEN" : "VERSENDET", sourceId: sug.sourceId, reference: kind === "BESTELLUNG" ? c.orderNumber : c.offerNumber, validFrom: c.startDate, validTo: c.endDate, reviewNote: `Angebot & Bestellung ${c.number}`, reviewedBy: actor.userId, reviewedAt: new Date(), createdBy: actor.userId })
    .returning();
  await db.insert(schema.orderCaseDocuments).values({ caseId: c.id, documentId: d!.id, kind }).onConflictDoNothing();
  if (engagementId) await db.insert(schema.engagementDocuments).values({ engagementId, documentId: d!.id }).onConflictDoNothing();
  // e74: Ablage nach Konzept (Dateiname, Wartebereich beim Vermittler, Spalten Endkunde/Vorgang) – gemeinsam mit Wiederholung und Abgleich
  const { fileCaseDocuments } = await import("./files");
  const sharepoint = await fileCaseDocuments(c.id).catch((err: Error) => ({ state: "FEHLER" as const, note: err.message.slice(0, 200), link: null }));
  return { documentId: d!.id, sharepoint };
}

async function facts(c: CaseRow): Promise<CaseFacts> {
  const ids = [c.partnerAccountId, c.endCustomerAccountId].filter((x): x is string => !!x);
  const accs = ids.length ? await db.query.accounts.findMany({ where: inArray(schema.accounts.id, ids), columns: { id: true, name: true, responsibleBdUserId: true } }) : [];
  const an = new Map(accs.map((a) => [a.id, a]));
  const target = an.get(c.endCustomerAccountId ?? "") ?? an.get(c.partnerAccountId ?? "");
  const bd = target?.responsibleBdUserId ? await db.query.users.findFirst({ where: eq(schema.users.id, target.responsibleBdUserId), columns: { displayName: true } }) : null;
  return {
    channel: c.channel === "VERMITTLER" ? "VERMITTLER" : "DIREKT",
    status: c.status,
    partnerName: an.get(c.partnerAccountId ?? "")?.name ?? null,
    endCustomerName: an.get(c.endCustomerAccountId ?? "")?.name ?? (c.channel === "DIREKT" ? an.get(c.partnerAccountId ?? "")?.name ?? null : null),
    personName: c.personName,
    role: c.role,
    startDate: c.startDate,
    endDate: c.endDate,
    dailyRate: c.dailyRate != null ? Number(c.dailyRate) : null,
    days: c.days,
    offerNumber: c.offerNumber,
    brokerRef: c.brokerRef,
    orderNumber: c.orderNumber,
    isRenewal: c.isRenewal,
    bdName: bd?.displayName ?? null,
  };
}

type Systems = { moco: { mode: "PROBELAUF"; steps: PlanStep[] }; sharepoint: { state: string; note: string | null; link: string | null }; accountmeister: { state: string } };

async function refreshSystems(c: CaseRow, sharepoint?: Systems["sharepoint"]): Promise<CaseRow> {
  const f = await facts(c);
  const prev = (c.systems ?? {}) as Partial<Systems>;
  const sp = sharepoint ?? prev.sharepoint ?? { state: "AUS", note: "SharePoint ist nicht eingerichtet.", link: null };
  const systems: Systems = {
    // e70: gemerkte Moco-IDs und Schrittergebnisse bleiben beim Neuberechnen des Plans erhalten
    moco: { ...((prev.moco ?? {}) as object), mode: ((prev.moco as { mode?: string } | undefined)?.mode ?? "PROBELAUF") as "PROBELAUF", steps: plan(f).filter((s) => s.system === "MOCO") },
    sharepoint: sp.state === "AUS" || sp.state === "FEHLER" ? { ...sp, note: sp.note ?? plan(f).find((s) => s.system === "SHAREPOINT")?.detail ?? null } : sp,
    accountmeister: { state: c.status === "BEAUFTRAGT" ? (c.engagementId ? "ERLEDIGT" : "AUSSTEHEND") : c.opportunityId ? "ERLEDIGT" : "AUSSTEHEND" },
  };
  const [row] = await db.update(schema.orderCases).set({ systems: systems as unknown as Record<string, unknown>, updatedAt: new Date() }).where(eq(schema.orderCases.id, c.id)).returning();
  return row!;
}

/**
 * e108: Ergebnis einer Verlängerung in Moco am Vorgang festhalten. Ohne Moco-Projekt am Einsatz oder ohne Schreibzugriff
 * steht dort klar, was von Hand zu tun ist – nicht mehr „Plan (Probelauf)“.
 */
async function markRenewalMoco(c: CaseRow, projectId: number | null, written: boolean, error: string | null, what: string): Promise<CaseRow> {
  const { mocoProjectUrl } = await import("@/modules/moco/client");
  const { mocoWriteOn } = await import("./moco");
  const prev = (c.systems ?? {}) as Record<string, unknown>;
  const detail = written ? `${what} – in Moco gesetzt` : !projectId ? "Der Einsatz ist mit keinem Moco-Projekt verknüpft – Projektende und Bestellnummer bitte in Moco von Hand setzen (oder das Projekt beim nächsten Moco-Abgleich verknüpfen)." : error ? `Moco hat abgelehnt: ${error.slice(0, 200)} – bitte in Moco von Hand setzen.` : !mocoWriteOn() ? "Das Schreiben nach Moco ist ausgeschaltet – bitte in Moco von Hand setzen." : `${what} – nichts zu ändern`;
  const moco = { ...((prev.moco ?? {}) as object), mode: written ? "GESCHRIEBEN" : "TEILWEISE", results: [{ key: "projekt", title: "Projekt fortschreiben", state: written ? "ERLEDIGT" : "OFFEN", detail }], writtenAt: new Date().toISOString(), projectUrl: projectId ? mocoProjectUrl(projectId) : null };
  const [row] = await db.update(schema.orderCases).set({ systems: { ...prev, moco }, updatedAt: new Date() }).where(eq(schema.orderCases.id, c.id)).returning();
  return row!;
}

/** Feld-für-Feld-Vergleich Bestellung ↔ Angebot (B7). */
export function deviations(offer: Pick<CaseRow, "dailyRate" | "startDate" | "endDate" | "days" | "freelancerId" | "internalUserId" | "personName">, order: { dailyRate: string | null; startDate: string | null; endDate: string | null; days: number | null; freelancerId: string | null; internalUserId: string | null; personName: string | null }): string[] {
  const out: string[] = [];
  const r1 = offer.dailyRate != null ? Number(offer.dailyRate) : null;
  const r2 = order.dailyRate != null ? Number(order.dailyRate) : null;
  if (r1 != null && r2 != null && Math.abs(r1 - r2) > 0.005) out.push(`Satz ${r1} € → ${r2} €${Math.abs(r2 - r1) / r1 > 0.2 ? " (mehr als 20 % Abweichung)" : ""}`);
  if (offer.startDate && order.startDate && offer.startDate !== order.startDate) out.push(`Start ${offer.startDate} → ${order.startDate}`);
  if (offer.endDate && order.endDate && offer.endDate !== order.endDate) out.push(`Ende ${offer.endDate} → ${order.endDate}`);
  if (offer.days && order.days && offer.days !== order.days) out.push(`Tage ${offer.days} → ${order.days}`);
  const p1 = offer.freelancerId ?? offer.internalUserId ?? offer.personName;
  const p2 = order.freelancerId ?? order.internalUserId ?? order.personName;
  if (p1 && p2 && p1 !== p2) out.push(`Person ${offer.personName ?? "?"} → ${order.personName ?? "?"}`);
  return out;
}

/** Plausibilität (R2): Ende vor Start, Laufzeit über 24 Monate. */
function plausibility(i: { startDate: string; endDate: string }) {
  if (i.startDate && i.endDate && i.endDate < i.startDate) throw new ValidationError("Das Ende liegt vor dem Start.");
  if (i.startDate && i.endDate) {
    const months = (Date.parse(i.endDate) - Date.parse(i.startDate)) / (30.4 * 86400000);
    if (months > 24) throw new ValidationError("Die Laufzeit ist länger als 24 Monate – bitte Datum prüfen.");
  }
}

export async function confirmCase(actor: Actor, caseId: string, raw: unknown): Promise<CaseRow> {
  await requireIntake(actor);
  const p = confirmInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues.map((x) => x.message).join("; "));
  const i = p.data;
  const draft = await requireCase(actor, caseId);
  if (draft.status !== "ENTWURF") throw new TransitionError("Dieser Vorgang ist bereits bestätigt.");
  plausibility(i);
  const partner = await ensureAccount(actor, i.partnerAccountId, i.partnerNewName, i.channel === "VERMITTLER" ? "VERMITTLER" : "KUNDE");
  if (!partner) throw new ValidationError(i.channel === "VERMITTLER" ? "Bitte den Vermittler wählen oder eintragen." : "Bitte den Kunden wählen oder eintragen.");
  const endCustomer = i.channel === "VERMITTLER" ? await ensureAccount(actor, i.endCustomerAccountId, i.endCustomerNewName, "KUNDE") : null;
  const person = await resolvePersonFields(actor, i);
  const rate = i.dailyRate ? i.dailyRate.replace(",", ".") : null;
  const common = {
    channel: i.channel,
    partnerAccountId: partner.id,
    endCustomerAccountId: endCustomer?.id ?? null,
    endCustomerHint: i.endCustomerHint || null,
    ...person,
    role: i.role || null,
    startDate: i.startDate || null,
    endDate: i.endDate || null,
    dailyRate: rate,
    days: i.days ? Number(i.days.replace(",", ".")) : null,
    travelBudget: parseEuro(i.travelBudget),
    offerNumber: i.offerNumber || null,
    brokerRef: i.brokerRef || null,
    orderNumber: i.orderNumber || null,
    orderPosition: i.orderPosition ? Number(i.orderPosition) : 0,
    statusReason: i.note || null,
  };
  try {
    const row = i.kind === "ANGEBOT" ? await confirmOffer(actor, draft, common, i) : await confirmOrder(actor, draft, common, i);
    if (i.kind !== "ANGEBOT") {
      // e102: Bestellung als Folgeeinsatz → offene Verlängerung des Vorgängers ist erledigt
      await (await import("@/modules/engagements/care")).settleRenewalsBySuccessor(actor.workspaceId).catch((e) => console.error("Verlängerung erledigen", (e as Error).message));
      // e106 (Etappe C): die Bestellung lehrt den Beschaffungsweg, wenn am Kunden noch keiner steht
      await learnProcurement(row).catch((e) => console.error("Beschaffungsweg", (e as Error).message));
    }
    // e106 (Etappe C): der Accountmeister schreibt selbst nach Moco – Lead beim Angebot, Projekt/Vertrag/Zuweisung bei
    // der Bestellung. Neue Firmen nur ausdrücklich (am Vorgang); was fehlt, wird ein offener Punkt am Einsatz.
    await autoWriteMoco(actor, row).catch((e) => console.error("Moco automatisch", (e as Error).message));
    // e106: in den Strang einordnen (sobald die Überführung freigegeben ist)
    await (await import("@/modules/strands/service")).touchStrands(actor.workspaceId).catch((e) => console.error("Strang", (e as Error).message));
    return (await db.query.orderCases.findFirst({ where: eq(schema.orderCases.id, row.id) })) ?? row;
  } catch (err) {
    // R7: gleichzeitiger zweiter Upload derselben Bestellung (eindeutiger Schlüssel) – verständlich statt „unerwarteter Fehler“
    if ((err as { code?: string }).code === "23505" || /order_cases_order_uq/.test(String((err as Error).message))) {
      throw new ConflictError(`Die Bestellung ${common.orderNumber ?? ""}${common.orderPosition ? ` (Position ${common.orderPosition})` : ""} ist bei diesem Vertragspartner bereits erfasst. Bei einer Sammelbestellung je Position bestätigen.`);
    }
    throw err;
  }
}

type Common = Omit<Partial<typeof schema.orderCases.$inferInsert>, "id">;

/** e75: Entwürfe, die vor der Positionserkennung gelesen wurden, bekommen die Positionen beim Öffnen nachgetragen. */
export async function ensurePositions(actor: Actor, c: CaseRow): Promise<PositionMatch[]> {
  const sug = (c.parsed ?? {}) as Partial<Suggestion>;
  if (c.status !== "ENTWURF") return [];
  if (sug.positions) return sug.positions;
  if (!sug.sourceId) return [];
  const src = await db.query.sources.findFirst({ where: eq(schema.sources.id, sug.sourceId), columns: { body: true } });
  const { detectPositions, detectOrderNumber } = await import("./parse");
  const pos = src?.body ? detectPositions(src.body) : [];
  const positions = pos.length >= 2 ? await matchPositions(actor, c.partnerAccountId, pos) : [];
  const orderNumber = c.orderNumber ?? (pos.length >= 2 && src?.body ? detectOrderNumber(src.body)?.value ?? null : null);
  await db.update(schema.orderCases).set({ parsed: { ...sug, positions } as unknown as Record<string, unknown>, orderNumber }).where(eq(schema.orderCases.id, c.id));
  return positions;
}

/**
 * e74: Sammelbestellung bestätigen – je Position ein eigener Vorgang (dieselbe Bestellnummer, Position 1…n), jeweils mit
 * dem gewählten Angebot zusammengeführt. Erst wird alles geprüft (Zuordnung eindeutig, Abweichungen, schon erfasst),
 * dann angelegt; so entsteht kein halber Zustand durch eine vorhersehbare Ablehnung.
 * Eingabe: pos_<n> = Vorgang des Angebots oder leer (Position nicht übernehmen), deviationsOk.
 */
export async function confirmCollection(actor: Actor, caseId: string, raw: Record<string, string | undefined>): Promise<CaseRow[]> {
  await requireIntake(actor);
  const draft = await requireCase(actor, caseId);
  if (draft.status !== "ENTWURF") throw new TransitionError("Dieser Vorgang ist bereits bestätigt.");
  const sug = (draft.parsed ?? {}) as Partial<Suggestion>;
  const positions = sug.positions ?? [];
  if (positions.length < 2) throw new ValidationError("Diese Bestellung hat keine einzelnen Positionen – bitte normal bestätigen.");
  const orderNumber = (raw.orderNumber ?? draft.orderNumber ?? "").trim();
  if (!orderNumber) throw new ValidationError("Bitte die Bestellnummer angeben.");
  const lines = positions.map((p) => ({ p, offerId: (raw[`pos_${p.no}`] ?? "").trim() })).filter((l) => l.offerId);
  if (!lines.length) throw new ValidationError("Bitte mindestens einer Position ein Angebot zuordnen.");
  const ids = lines.map((l) => l.offerId);
  if (new Set(ids).size !== ids.length) throw new ValidationError("Ein Angebot ist mehreren Positionen zugeordnet – je Angebot nur eine Position.");
  const offers = await Promise.all(lines.map((l) => requireCase(actor, l.offerId)));
  const problems: string[] = [];
  const okDev = raw.deviationsOk === "on" || raw.deviationsOk === "true";
  for (const [k, l] of lines.entries()) {
    const o = offers[k]!;
    if (o.status !== "ANGEBOT_VERSENDET") problems.push(`Position ${l.p.no}: ${o.number} hat kein offenes Angebot`);
    const dup = await db.query.orderCases.findFirst({ where: and(eq(schema.orderCases.workspaceId, actor.workspaceId), eq(schema.orderCases.partnerAccountId, o.partnerAccountId!), eq(schema.orderCases.orderNumber, orderNumber), eq(schema.orderCases.orderPosition, l.p.no), inArray(schema.orderCases.status, ["BEAUFTRAGT"])) });
    if (dup) problems.push(`Position ${l.p.no} ist bereits als ${dup.number} erfasst`);
    if (!okDev) {
      const dev = deviations(o, { dailyRate: String(l.p.rate), startDate: l.p.start, endDate: l.p.end, days: l.p.days, freelancerId: null, internalUserId: null, personName: null });
      if (dev.length) problems.push(`Position ${l.p.no} ↔ ${o.number}: ${dev.join("; ")}`);
    }
  }
  if (problems.length) throw new ValidationError(`${problems.join(" · ")}.${problems.some((x) => x.includes("↔")) && !okDev ? " Abweichungen prüfen und „Abweichungen bestätigt“ anhaken." : ""}`);
  const out: CaseRow[] = [];
  for (const [k, l] of lines.entries()) {
    const o = offers[k]!;
    const d = k === 0 ? draft : await insertCase(actor, { channel: draft.channel, status: "ENTWURF", partnerAccountId: draft.partnerAccountId, orderNumber, parsed: draft.parsed as Record<string, unknown> });
    if (k === 0) await db.update(schema.orderCases).set({ orderNumber }).where(eq(schema.orderCases.id, d.id));
    out.push(await confirmCase(actor, d.id, {
      kind: "BESTELLUNG",
      channel: o.channel,
      partnerAccountId: o.partnerAccountId ?? "",
      endCustomerAccountId: o.endCustomerAccountId ?? "",
      endCustomerHint: o.endCustomerHint ?? "",
      startDate: l.p.start ?? "",
      endDate: l.p.end ?? "",
      dailyRate: String(l.p.rate),
      days: l.p.days != null && Number.isFinite(l.p.days) ? String(l.p.days).replace(".", ",") : "",
      // e111: Reisekosten der Sammelbestellung gleichmäßig auf die übernommenen Positionen
      travelBudget: draft.travelBudget ? String(Math.round((draft.travelBudget / lines.length) * 100) / 100).replace(".", ",") : "",
      offerNumber: o.offerNumber ?? "",
      brokerRef: o.brokerRef ?? "",
      orderNumber,
      orderPosition: String(l.p.no),
      matchCaseId: o.id,
      deviationsOk: "on",
      // e111: dieselbe Person in mehreren Positionen derselben Bestellung ist gewollt (z. B. zwei Leistungen)
      parallelOk: raw.parallelOk === "on" || raw.parallelOk === "true" || offers.slice(0, k).some((x) => (x.freelancerId && x.freelancerId === o.freelancerId) || (x.internalUserId && x.internalUserId === o.internalUserId)) ? "on" : "",
      note: `Sammelbestellung ${orderNumber}, Position ${l.p.no} von ${positions.length}`,
    }));
  }
  // nicht übernommene Positionen: der erste Entwurf ist bestätigt; nichts bleibt halb liegen
  await recordAudit(db, actor, "order_case.collection_confirmed", "ORDER_CASE", out[0]!.id, { bestellnummer: orderNumber, positionen: lines.map((l) => l.p.no) });
  return out;
}

/** e111: „2.000,00“, „2000“, „1000.5“ → Zahl; leer → null */
export function parseEuro(v: string | null | undefined): number | null {
  const t = (v ?? "").trim();
  if (!t) return null;
  const n = /,\d{1,2}$/.test(t) ? Number(t.replace(/\./g, "").replace(",", ".")) : /^\d{1,3}(\.\d{3})+$/.test(t) ? Number(t.replace(/\./g, "")) : Number(t.replace(",", "."));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/**
 * e122: Konditionen aus einer Bestellung am Einsatz festhalten (bestätigte Periode ab Start der Bestellung). Nur wenn
 * die Bestellung einen Tagessatz hat und am Starttag nicht schon genau dieser Satz gilt.
 */
async function conditionsFromOrder(actor: Actor, engagementId: string, common: Common, caseNumber: string) {
  if (!common.dailyRate || !(Number(common.dailyRate) > 0)) return;
  const from = common.startDate ?? todayIso();
  const { periodOn, vkDayOf } = await import("@/modules/engagements/service");
  const periods = await db.query.engagementPeriods.findMany({ where: eq(schema.engagementPeriods.engagementId, engagementId) });
  if (vkDayOf(periodOn(periods, from)) === Number(common.dailyRate)) return;
  await db.insert(schema.engagementPeriods).values({ workspaceId: actor.workspaceId, engagementId, kind: "BESTAETIGT", validFrom: from, validTo: common.endDate ?? null, vk: String(common.dailyRate), rateUnit: "TAG", source: `Bestellung ${common.orderNumber ?? caseNumber}`, confirmedBy: actor.userId, confirmedAt: new Date(), createdBy: actor.userId });
  await recordAudit(db, actor, "engagement.conditions_from_order", "ENGAGEMENT", engagementId, { vkTag: Number(common.dailyRate), ab: from, bestellung: common.orderNumber ?? caseNumber });
}

async function confirmOffer(actor: Actor, draft: CaseRow, common: Common, i: ConfirmInput): Promise<CaseRow> {
  if (!common.role) throw new ValidationError("Bitte die Rolle angeben (wird Titel der Chance).");
  // Angebot zur Verlängerung: am laufenden Einsatz, kein neuer Lead
  if (i.renewalEngagementId) {
    const { startRenewal } = await import("@/modules/engagements/care");
    if (!common.endDate) throw new ValidationError("Für das Verlängerungsangebot bitte das neue Ende angeben.");
    await startRenewal(actor, i.renewalEngagementId, { newEnd: common.endDate, vk: common.dailyRate ?? "", rateUnit: "TAG", offerNumber: common.offerNumber ?? "", note: `Angebot ${draft.number}` });
    const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, i.renewalEngagementId) }))!;
    let [row] = await db.update(schema.orderCases).set({ ...common, isRenewal: true, engagementId: e.id, opportunityId: e.opportunityId, endCustomerAccountId: common.channel === "VERMITTLER" ? e.accountId : null, status: "ANGEBOT_VERSENDET", updatedAt: new Date(), version: draft.version + 1 }).where(eq(schema.orderCases.id, draft.id)).returning();
    const file = await attachFile(actor, row!, "ANGEBOT", e.accountId, e.setupId, e.id, `Angebot Verlängerung ${row!.number}`);
    row = await refreshSystems(row!, file?.sharepoint);
    await recordAudit(db, actor, "order_case.offer_confirmed", "ORDER_CASE", row.id, { verlaengerung: e.id });
    return row;
  }
  // Neue Fassung eines bestehenden Angebots (A10)
  const base = i.matchCaseId ? await requireCase(actor, i.matchCaseId) : null;
  const target = (common.endCustomerAccountId ? await db.query.accounts.findFirst({ where: eq(schema.accounts.id, common.endCustomerAccountId) }) : null) ?? (await db.query.accounts.findFirst({ where: eq(schema.accounts.id, common.partnerAccountId!) }))!;
  const owner = await ownerFor(actor, target, i);
  const setupId = await ensureSetup(actor, { ...target, responsibleBdUserId: owner });
  const intermediary = common.channel === "VERMITTLER" ? (await db.query.accounts.findFirst({ where: eq(schema.accounts.id, common.partnerAccountId!) }))!.name : null;
  let opportunityId = base?.opportunityId ?? null;
  if (!opportunityId) {
    const [opp] = await db
      .insert(schema.opportunities)
      .values({ workspaceId: actor.workspaceId, accountId: target.id, setupId, title: common.role!, needDescription: `Angebot ${draft.number}${intermediary ? ` über ${intermediary}` : ""}${common.personName ? ` mit ${common.personName}` : ""}.`, endCustomerNote: common.endCustomerAccountId ? null : common.endCustomerHint ?? null, status: "PROFIL_ANGEBOT_VORGESTELLT", kind: common.internalUserId ? "VERVE_EXPERTE" : "FREELANCER_EXPERTE", headcount: 1, ownerUserId: owner, confirmedAt: new Date(), confirmedNote: `Angebot & Bestellung ${draft.number}`, createdBy: actor.userId })
      .returning();
    opportunityId = opp!.id;
  } else {
    await db.update(schema.offers).set({ status: "ZURUECKGEZOGEN", statusReason: `ersetzt durch neue Fassung ${draft.number}`, updatedAt: new Date() }).where(and(eq(schema.offers.opportunityId, opportunityId), inArray(schema.offers.status, ["ENTWURF", "GEPRUEFT", "VORGESTELLT", "RUECKMELDUNG_OFFEN"])));
  }
  const [offer] = await db.insert(schema.offers).values({ workspaceId: actor.workspaceId, opportunityId, title: `Angebot ${common.offerNumber ?? draft.number}${common.personName ? ` – ${common.personName}` : ""}`, summary: [common.dailyRate ? `${common.dailyRate} €/Tag` : null, common.days ? `${common.days} Tage` : null, common.startDate && common.endDate ? `${common.startDate} bis ${common.endDate}` : null].filter(Boolean).join(" · ") || null, status: "VORGESTELLT", presentedAt: new Date(), createdBy: actor.userId }).returning();
  const caseId = base?.id ?? draft.id;
  let [row] = await db.update(schema.orderCases).set({ ...common, opportunityId, offerId: offer!.id, status: "ANGEBOT_VERSENDET", parsed: draft.parsed, updatedAt: new Date() }).where(eq(schema.orderCases.id, caseId)).returning();
  if (base) await db.delete(schema.orderCases).where(eq(schema.orderCases.id, draft.id));
  const file = await attachFile(actor, row!, "ANGEBOT", target.id, setupId, null, `Angebot ${row!.offerNumber ?? row!.number}`);
  row = await refreshSystems(row!, file?.sharepoint);
  await recordAudit(db, actor, "order_case.offer_confirmed", "ORDER_CASE", row.id, { chance: opportunityId, neueFassung: !!base });
  return row;
}

/**
 * e128: Positionen einer bestätigten Bestellung, die noch nicht als eigener Vorgang erfasst sind (Sammelbestellung, bei
 * der zunächst nur ein Teil übernommen wurde – oder die als einzelne Bestellung gebucht wurde).
 */
export async function remainingPositions(actor: Actor, c: CaseRow): Promise<PositionMatch[]> {
  const sug = (c.parsed ?? {}) as Partial<Suggestion>;
  const pos = sug.positions ?? [];
  if (c.status !== "BEAUFTRAGT" || pos.length < 2 || !c.orderNumber) return [];
  const done = await db.query.orderCases.findMany({ where: and(eq(schema.orderCases.workspaceId, actor.workspaceId), eq(schema.orderCases.orderNumber, c.orderNumber), eq(schema.orderCases.status, "BEAUFTRAGT")), columns: { orderPosition: true } });
  const taken = new Set(done.map((d) => d.orderPosition));
  return pos.filter((p) => !taken.has(p.no));
}

/** e128: laufende und geplante Einsätze beim Kunden der Bestellung (und im selben Konzern) – für Positionen ohne Angebot. */
export async function engagementChoicesForCase(actor: Actor, c: CaseRow): Promise<{ id: string; label: string }[]> {
  const base = [c.partnerAccountId, c.endCustomerAccountId].filter((x): x is string => !!x);
  if (!base.length) return [];
  const accs = await db.query.accounts.findMany({ where: eq(schema.accounts.workspaceId, actor.workspaceId), columns: { id: true, name: true, parentAccountId: true } });
  const { groupRoot } = await import("@/modules/strands/service");
  const parent = new Map(accs.map((a) => [a.id, a.parentAccountId]));
  const roots = new Set(base.map((b) => groupRoot(parent, b)));
  const ids = accs.filter((a) => roots.has(groupRoot(parent, a.id))).map((a) => a.id);
  const engs = await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), inArray(schema.engagements.accountId, ids), inArray(schema.engagements.status, [...RUNNING])) });
  const [fls, us] = await Promise.all([
    db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, engs.map((e) => e.freelancerId).filter((x): x is string => !!x).concat("-")), columns: { id: true, displayName: true } }),
    db.query.users.findMany({ where: inArray(schema.users.id, engs.map((e) => e.internalUserId).filter((x): x is string => !!x).concat("-")), columns: { id: true, displayName: true } }),
  ]);
  const de = (d: string | null) => (d ? d.split("-").reverse().join(".") : "?");
  return engs
    .map((e) => ({ id: e.id, label: `${(e.freelancerId ? fls.find((f) => f.id === e.freelancerId)?.displayName : us.find((u) => u.id === e.internalUserId)?.displayName) ?? "?"} · ${accs.find((a) => a.id === e.accountId)?.name ?? ""} · ${de(e.actualStart ?? e.plannedStart)}–${de(e.actualEnd ?? e.plannedEnd)}` }))
    .sort((a, b) => a.label.localeCompare(b.label, "de"));
}

/**
 * e128: Eine weitere Position einer schon bestätigten Bestellung übernehmen – entweder zu einem offenen Angebot oder,
 * wenn es kein Angebot gab, zu einem bestehenden Einsatz (Laufzeit und Satz der Position gelten dann dort).
 */
export async function addOrderPosition(actor: Actor, caseId: string, raw: { pos?: string; offerId?: string; engagementId?: string }): Promise<CaseRow> {
  await requireIntake(actor);
  const c = await requireCase(actor, caseId);
  const p = (await remainingPositions(actor, c)).find((x) => String(x.no) === String(raw.pos ?? ""));
  if (!p) throw new ValidationError("Diese Position ist nicht (mehr) offen.");
  const offerId = (raw.offerId ?? "").trim();
  const engagementId = (raw.engagementId ?? "").trim();
  if (!offerId === !engagementId) throw new ValidationError("Bitte entweder ein Angebot oder einen bestehenden Einsatz wählen.");
  const common = { startDate: p.start ?? "", endDate: p.end ?? "", dailyRate: String(p.rate), days: Number.isFinite(p.days) ? String(p.days).replace(".", ",") : "", orderNumber: c.orderNumber!, orderPosition: String(p.no), deviationsOk: "on", parallelOk: "on", note: `Bestellung ${c.orderNumber}, Position ${p.no} (nachträglich übernommen aus ${c.number})` };
  const d = await insertCase(actor, { channel: c.channel, status: "ENTWURF", partnerAccountId: c.partnerAccountId, orderNumber: c.orderNumber, parsed: c.parsed as Record<string, unknown> });
  try {
    if (offerId) {
      const o = await requireCase(actor, offerId);
      if (o.status !== "ANGEBOT_VERSENDET") throw new ValidationError(`${o.number} hat kein offenes Angebot.`);
      return await confirmCase(actor, d.id, { kind: "BESTELLUNG", channel: o.channel, partnerAccountId: o.partnerAccountId ?? "", endCustomerAccountId: o.endCustomerAccountId ?? "", endCustomerHint: o.endCustomerHint ?? "", offerNumber: o.offerNumber ?? "", brokerRef: o.brokerRef ?? "", matchCaseId: o.id, ...common });
    }
    const e = await db.query.engagements.findFirst({ where: and(eq(schema.engagements.id, engagementId), eq(schema.engagements.workspaceId, actor.workspaceId)) });
    if (!e) throw new ValidationError("Der gewählte Einsatz wurde nicht gefunden.");
    return await confirmCase(actor, d.id, { kind: "BESTELLUNG", channel: c.channel, partnerAccountId: c.partnerAccountId ?? "", endCustomerAccountId: c.channel === "VERMITTLER" ? e.accountId : "", personKind: e.internalUserId ? "INTERN" : "FREELANCER", freelancerId: e.freelancerId ?? "", internalUserId: e.internalUserId ?? "", role: e.title, renewalEngagementId: e.id, ...common });
  } catch (err) {
    // kein halber Zustand: den Hilfs-Entwurf wieder entfernen
    await db.delete(schema.orderCases).where(and(eq(schema.orderCases.id, d.id), eq(schema.orderCases.status, "ENTWURF")));
    throw err;
  }
}

/** e127: Bestellungen derselben Person, zu denen ein offenes Angebot nachträglich gehören kann. */
export async function orderCandidatesForOffer(actor: Actor, offerCaseId: string): Promise<{ id: string; label: string }[]> {
  const o = await requireCase(actor, offerCaseId);
  if (o.status !== "ANGEBOT_VERSENDET" || (!o.freelancerId && !o.internalUserId)) return [];
  // über die Einsätze der Person – am Vorgang selbst steht die Person nicht immer (z. B. neu eingetippter Name)
  const engs = await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), o.freelancerId ? eq(schema.engagements.freelancerId, o.freelancerId) : eq(schema.engagements.internalUserId, o.internalUserId!)), columns: { id: true } });
  const all = await db.query.orderCases.findMany({ where: and(eq(schema.orderCases.workspaceId, actor.workspaceId), eq(schema.orderCases.status, "BEAUFTRAGT")) });
  const rows = all.filter((c) => (c.engagementId && engs.some((e) => e.id === c.engagementId)) || (o.freelancerId ? c.freelancerId === o.freelancerId : c.internalUserId === o.internalUserId));
  return rows.sort((a, b) => (b.startDate ?? "").localeCompare(a.startDate ?? "")).map((c) => ({ id: c.id, label: `${c.number} · Bestellung ${c.orderNumber ?? "ohne Nummer"}${c.startDate ? ` · ${c.startDate.split("-").reverse().join(".")}–${(c.endDate ?? "").split("-").reverse().join(".")}` : ""}` }));
}

/**
 * e127: Ein offenes Angebot nachträglich einer schon erfassten Bestellung zuordnen (Altfälle: die Bestellung wurde als
 * Verlängerung gebucht und das Angebot blieb offen). Unterlagen und Angebotsnummer gehen an die Bestellung, das Angebot
 * gilt als angenommen, die dafür angelegte Chance ist erledigt, der Angebotsvorgang entfällt.
 */
export async function linkOfferToOrder(actor: Actor, offerCaseId: string, orderCaseId: string): Promise<CaseRow> {
  await requireIntake(actor);
  const offer = await requireCase(actor, offerCaseId);
  const order = await requireCase(actor, orderCaseId);
  if (offer.status !== "ANGEBOT_VERSENDET") throw new TransitionError("Dieser Vorgang hat kein offenes Angebot.");
  if (order.status !== "BEAUFTRAGT" || !order.engagementId) throw new TransitionError("Der gewählte Vorgang ist keine bestätigte Bestellung mit Einsatz.");
  const eng = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, order.engagementId) }))!;
  if ((offer.freelancerId ?? offer.internalUserId) !== (eng.freelancerId ?? eng.internalUserId)) throw new ValidationError("Angebot und Bestellung gehören zu verschiedenen Personen.");
  await db.update(schema.orderCaseDocuments).set({ caseId: order.id }).where(eq(schema.orderCaseDocuments.caseId, offer.id));
  const numbers = [...new Set([order.offerNumber, offer.offerNumber].filter((x): x is string => !!x))].join(", ") || null;
  const [row] = await db.update(schema.orderCases).set({ offerNumber: numbers, updatedAt: new Date() }).where(eq(schema.orderCases.id, order.id)).returning();
  // der Angebotsvorgang wird wie der Entwurf in absorbOffer behandelt: er geht in der Bestellung auf
  await absorbOffer(actor, offer, { ...offer, id: order.id, opportunityId: offer.opportunityId, offerId: offer.offerId }, eng.id, eng.opportunityId, order.orderNumber ?? order.number);
  await recordAudit(db, actor, "order_case.offer_linked", "ORDER_CASE", order.id, { angebot: offer.number, angebotsnummer: offer.offerNumber, einsatz: eng.id });
  return row!;
}

/** e127: vor dem Umschreiben auf den Angebotsvorgang die Bestellnummer am Entwurf leeren (eindeutiger Schlüssel). */
async function beforeAbsorb(draft: CaseRow, base: CaseRow | null) {
  if (base) await db.update(schema.orderCases).set({ orderNumber: null }).where(eq(schema.orderCases.id, draft.id));
}

/**
 * e127: Bestellung zu einem offenen Angebot, die einen laufenden Einsatz fortsetzt. Der Angebotsvorgang ist jetzt die
 * Bestellung; Unterlagen des Entwurfs ziehen um, der Entwurf entfällt. Die Chance, die für das Angebot angelegt wurde,
 * ist damit erledigt (sie ging im laufenden Einsatz auf) – samt Angebot und Moco-Lead („gewonnen“).
 */
async function absorbOffer(actor: Actor, draft: CaseRow, base: CaseRow | null, engagementId: string, engagementOppId: string | null, orderLabel: string) {
  if (!base) return;
  await db.update(schema.orderCaseDocuments).set({ caseId: base.id }).where(eq(schema.orderCaseDocuments.caseId, draft.id));
  await db.delete(schema.orderCases).where(eq(schema.orderCases.id, draft.id));
  const offerDocs = await db.query.orderCaseDocuments.findMany({ where: and(eq(schema.orderCaseDocuments.caseId, base.id), eq(schema.orderCaseDocuments.kind, "ANGEBOT")) });
  for (const d of offerDocs) await db.insert(schema.engagementDocuments).values({ engagementId, documentId: d.documentId }).onConflictDoNothing();
  if (base.offerId) await db.update(schema.offers).set({ status: "AKZEPTIERT", statusReason: `Bestellung ${orderLabel}`, updatedAt: new Date() }).where(eq(schema.offers.id, base.offerId));
  if (base.opportunityId && base.opportunityId !== engagementOppId) {
    const opp = await db.query.opportunities.findFirst({ where: eq(schema.opportunities.id, base.opportunityId) });
    // nur schließen, wenn an der Chance sonst nichts hängt (kein eigener Einsatz, kein anderer offener Vorgang)
    const [eng, other] = await Promise.all([
      db.query.engagements.findFirst({ where: eq(schema.engagements.opportunityId, base.opportunityId), columns: { id: true } }),
      db.query.orderCases.findFirst({ where: and(eq(schema.orderCases.opportunityId, base.opportunityId), eq(schema.orderCases.status, "ANGEBOT_VERSENDET")), columns: { id: true } }),
    ]);
    if (opp && !eng && !other && opp.status !== "BEENDET") {
      await db.update(schema.opportunities).set({ status: "BEENDET", updatedAt: new Date() }).where(eq(schema.opportunities.id, opp.id));
      await recordAudit(db, actor, "opportunity.closed", "OPPORTUNITY", opp.id, { grund: `Beauftragt als Fortsetzung des laufenden Einsatzes (Bestellung ${orderLabel})`, einsatz: engagementId });
      if (opp.mocoDealId) {
        try {
          const { mocoWriteOn } = await import("./moco");
          if (mocoWriteOn()) await (await import("@/modules/moco/client")).getMocoClient().updateDeal(opp.mocoDealId, { status: "won" });
        } catch (e) {
          console.error("Moco-Lead auf gewonnen", (e as Error).message);
        }
      }
    }
  }
}

async function confirmOrder(actor: Actor, draft: CaseRow, common: Common, i: ConfirmInput): Promise<CaseRow> {
  const base = i.matchCaseId ? await requireCase(actor, i.matchCaseId) : null;
  if (base && base.status !== "ANGEBOT_VERSENDET") throw new TransitionError("Der gewählte Vorgang hat kein offenes Angebot.");
  // R7 / B8: dieselbe Bestellnummer desselben Vertragspartners gibt es nur einmal
  if (common.orderNumber) {
    const dup = await db.query.orderCases.findFirst({ where: and(eq(schema.orderCases.workspaceId, actor.workspaceId), eq(schema.orderCases.partnerAccountId, common.partnerAccountId!), eq(schema.orderCases.orderNumber, common.orderNumber), eq(schema.orderCases.orderPosition, common.orderPosition ?? 0), inArray(schema.orderCases.status, ["BEAUFTRAGT", "ANGEBOT_VERSENDET"])) });
    if (dup && dup.id !== base?.id) throw new ConflictError(`Die Bestellung ${common.orderNumber}${common.orderPosition ? ` (Position ${common.orderPosition})` : ""} ist bereits als ${dup.number} erfasst.`);
  }
  if (base && i.deviationsOk !== "on" && i.deviationsOk !== "true") {
    const dev = deviations(base, { dailyRate: common.dailyRate ?? null, startDate: common.startDate ?? null, endDate: common.endDate ?? null, days: common.days ?? null, freelancerId: common.freelancerId ?? null, internalUserId: common.internalUserId ?? null, personName: common.personName ?? null });
    if (dev.length) throw new ValidationError(`Die Bestellung weicht vom Angebot ab: ${dev.join("; ")}. Bitte prüfen und „Abweichungen bestätigt“ anhaken.`);
  }
  // Verlängerung eines laufenden Einsatzes
  if (i.renewalEngagementId) {
    if (!common.endDate) throw new ValidationError("Für die Verlängerung bitte das neue Ende angeben.");
    // e101: Moco hat das Ende schon verlängert (oder die Bestellung deckt einen Teil der Laufzeit) – dann nur zuordnen
    const cur = await db.query.engagements.findFirst({ where: and(eq(schema.engagements.id, i.renewalEngagementId), eq(schema.engagements.workspaceId, actor.workspaceId)) });
    if (!cur) throw new ValidationError("Der gewählte Einsatz wurde nicht gefunden.");
    const curEnd = cur.actualEnd ?? cur.plannedEnd;
    // e109: neue Bestellnummer für den Zeitraum danach = neuer Abschnitt mit eigenem Moco-Projekt (nicht verlängern).
    // Dieselbe Nummer (Nachtrag) verlängert weiter das bestehende Projekt.
    const normNo = (x: string | null | undefined) => (x ?? "").replace(/\s+/g, "").toLowerCase();
    const newSection = !!common.orderNumber && !!cur.orderReference && normNo(common.orderNumber) !== normNo(cur.orderReference) && !!curEnd && !!common.startDate && common.startDate > curEnd;
    if (newSection) {
      if (common.channel === "VERMITTLER" && !common.endCustomerAccountId) common.endCustomerAccountId = cur.accountId;
      return confirmOrder(actor, draft, common, { ...i, renewalEngagementId: "", parallelOk: "on" });
    }
    // e127: Die Bestellung gehört zu einem offenen Angebot → der Angebotsvorgang wird zur Bestellung (kein zweiter
    // Vorgang, das Angebot bleibt nicht offen stehen) – auch wenn sie einen laufenden Einsatz verlängert
    const caseId = base?.id ?? draft.id;
    if (curEnd && common.endDate <= curEnd) {
      await db.update(schema.engagements).set({ ...(common.orderNumber ? { orderReference: common.orderNumber } : {}), updatedAt: new Date() }).where(eq(schema.engagements.id, cur.id));
      // e122: der Accountmeister führt die Konditionen – der Tagessatz der Bestellung gilt ab ihrem Start
      await conditionsFromOrder(actor, cur.id, common, draft.number);
      await beforeAbsorb(draft, base);
      await beforeAbsorb(draft, base);
    let [row] = await db.update(schema.orderCases).set({ ...common, parsed: draft.parsed, isRenewal: true, engagementId: cur.id, opportunityId: cur.opportunityId, orderId: cur.orderId, endCustomerAccountId: common.channel === "VERMITTLER" ? cur.accountId : null, status: "BEAUFTRAGT", updatedAt: new Date() }).where(eq(schema.orderCases.id, caseId)).returning();
      await absorbOffer(actor, draft, base, cur.id, cur.opportunityId, common.orderNumber ?? draft.number);
      const file = await attachFile(actor, row!, "BESTELLUNG", cur.accountId, cur.setupId, cur.id, `Bestellung ${row!.orderNumber ?? row!.number}`);
      row = await refreshSystems(row!, file?.sharepoint);
      // e108: Ende steht in Moco schon – nur die neue Bestellnummer am Moco-Projekt nachtragen
      let written = false;
      let err: string | null = null;
      const { mocoWriteOn } = await import("./moco");
      // e109: nur nachtragen, wenn der Einsatz noch keine Bestellnummer hatte – eine bestehende bleibt in Moco erhalten
      if (cur.mocoProjectId && common.orderNumber && !cur.orderReference && mocoWriteOn()) {
        try {
          await (await import("@/modules/moco/client")).getMocoClient().updateProjectFinishDate(cur.mocoProjectId, curEnd, { orderNumber: common.orderNumber });
          written = true;
        } catch (e2) {
          err = (e2 as Error).message;
        }
      }
      row = await markRenewalMoco(row, cur.mocoProjectId, written, err, `Ende bleibt ${curEnd}${common.orderNumber ? `, Bestellnummer ${common.orderNumber}` : ""}`);
      await recordAudit(db, actor, "order_case.order_confirmed", "ORDER_CASE", row.id, { zugeordnet: cur.id, bestellnummer: common.orderNumber ?? null, endeSchonBis: curEnd });
      return row;
    }
    const { startRenewal, decideRenewal } = await import("@/modules/engagements/care");
    await startRenewal(actor, i.renewalEngagementId, { newEnd: common.endDate, vk: common.dailyRate ?? "", rateUnit: "TAG", orderReference: common.orderNumber ?? "", offerNumber: common.offerNumber ?? "", note: `Bestellung ${draft.number}` }, { direct: true });
    const dec = await decideRenewal(actor, i.renewalEngagementId, { decision: "BESTAETIGEN", orderReference: common.orderNumber ?? "" });
    const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, i.renewalEngagementId) }))!;
    await beforeAbsorb(draft, base);
    let [row] = await db.update(schema.orderCases).set({ ...common, parsed: draft.parsed, isRenewal: true, engagementId: e.id, opportunityId: e.opportunityId, orderId: e.orderId, endCustomerAccountId: common.channel === "VERMITTLER" ? e.accountId : null, status: "BEAUFTRAGT", updatedAt: new Date() }).where(eq(schema.orderCases.id, caseId)).returning();
    await absorbOffer(actor, draft, base, e.id, e.opportunityId, common.orderNumber ?? draft.number);
    const file = await attachFile(actor, row!, "BESTELLUNG", e.accountId, e.setupId, e.id, `Bestellung Verlängerung ${row!.orderNumber ?? row!.number}`);
    row = await refreshSystems(row!, file?.sharepoint);
    // e108: was die Verlängerung in Moco tatsächlich geschrieben hat, steht am Vorgang (statt „Plan/Probelauf“)
    row = await markRenewalMoco(row, e.mocoProjectId, dec.mocoWritten, dec.mocoError, `Projektende ${common.endDate}${common.orderNumber ? `, Bestellnummer ${common.orderNumber}` : ""}`);
    await recordAudit(db, actor, "order_case.order_confirmed", "ORDER_CASE", row.id, { verlaengerung: e.id, bestellnummer: common.orderNumber ?? null });
    return row;
  }
  if (!common.role && !base?.role) throw new ValidationError("Bitte die Rolle angeben.");
  // e101: kein zweiter Einsatz derselben Person im selben Zeitraum, außer ausdrücklich bestätigt
  const pFl = common.freelancerId ?? base?.freelancerId ?? null;
  const pUs = common.internalUserId ?? base?.internalUserId ?? null;
  if ((pFl || pUs) && i.parallelOk !== "on" && i.parallelOk !== "true") {
    const running = await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), inArray(schema.engagements.status, [...RUNNING]), pFl ? eq(schema.engagements.freelancerId, pFl) : eq(schema.engagements.internalUserId, pUs!)) });
    const s0 = common.startDate ?? null;
    const e0 = common.endDate ?? null;
    const clash = running.filter((e) => {
      const s = e.actualStart ?? e.plannedStart ?? "0000-01-01";
      const end = e.actualEnd ?? e.plannedEnd ?? "9999-12-31";
      return (!s0 || s0 <= end) && (!e0 || e0 >= s);
    });
    if (clash.length) {
      const names = await db.query.accounts.findMany({ where: inArray(schema.accounts.id, clash.map((c) => c.accountId)), columns: { id: true, name: true } });
      throw new ValidationError(`Diese Person hat schon ${clash.length === 1 ? "einen Einsatz" : `${clash.length} Einsätze`} im selben Zeitraum: ${clash.map((c) => `„${c.title}“ bei ${names.find((n) => n.id === c.accountId)?.name ?? "?"} bis ${c.actualEnd ?? c.plannedEnd ?? "offen"}`).join("; ")}. Gehört die Bestellung dazu, bitte „Gehört zu bestehendem Einsatz“ wählen; ist es wirklich ein zusätzlicher Einsatz, „weiterer paralleler Einsatz“ anhaken.`);
    }
  }
  if (!common.personName && !base?.personName) throw new ValidationError("Bitte die Person angeben (oder „Person offen“ als Name eintragen, wenn die Bestellung keine nennt).");
  const merged = { ...common, role: common.role || base?.role || null, personName: common.personName || base?.personName || null, freelancerId: common.freelancerId ?? base?.freelancerId ?? null, internalUserId: common.internalUserId ?? base?.internalUserId ?? null, offerNumber: common.offerNumber || base?.offerNumber || null, brokerRef: common.brokerRef || base?.brokerRef || null };
  const target = (merged.endCustomerAccountId ? await db.query.accounts.findFirst({ where: eq(schema.accounts.id, merged.endCustomerAccountId) }) : null) ?? (await db.query.accounts.findFirst({ where: eq(schema.accounts.id, merged.partnerAccountId!) }))!;
  const owner = await ownerFor(actor, target, i);
  const setupId = base?.opportunityId ? (await db.query.opportunities.findFirst({ where: eq(schema.opportunities.id, base.opportunityId) }))!.setupId : await ensureSetup(actor, { ...target, responsibleBdUserId: owner });
  const t = todayIso();
  const started = !!merged.startDate && merged.startDate <= t;
  // Chance: aus dem Angebot (B1/B2) oder neu als beauftragt (B5)
  let opportunityId = base?.opportunityId ?? null;
  if (opportunityId) {
    await db.update(schema.opportunities).set({ status: "BEAUFTRAGT", updatedAt: new Date() }).where(eq(schema.opportunities.id, opportunityId));
    if (base?.offerId) await db.update(schema.offers).set({ status: "AKZEPTIERT", updatedAt: new Date() }).where(eq(schema.offers.id, base.offerId));
  } else {
    const [opp] = await db
      .insert(schema.opportunities)
      .values({ workspaceId: actor.workspaceId, accountId: target.id, setupId, title: merged.role!, needDescription: `Bestellung ${draft.number} ohne vorheriges Angebot.`, endCustomerNote: merged.endCustomerAccountId ? null : merged.endCustomerHint ?? null, status: "BEAUFTRAGT", kind: merged.internalUserId ? "VERVE_EXPERTE" : "FREELANCER_EXPERTE", headcount: 1, ownerUserId: owner, confirmedAt: new Date(), confirmedNote: `Angebot & Bestellung ${draft.number}`, createdBy: actor.userId })
      .returning();
    opportunityId = opp!.id;
  }
  const [order] = await db
    .insert(schema.orders)
    .values({ workspaceId: actor.workspaceId, opportunityId, offerId: base?.offerId ?? null, orderReference: merged.orderNumber, evidenceNote: `Angebot & Bestellung ${draft.number}`, plannedStart: merged.startDate, plannedEnd: merged.endDate, consultantUserId: merged.internalUserId, consultantName: merged.personName, status: "BEAUFTRAGUNG_BESTAETIGT", confirmedAt: new Date(), confirmedBy: actor.userId, engagementStatus: started ? "GESTARTET" : "GEPLANT", startedAt: started ? new Date(merged.startDate!) : null, createdBy: actor.userId })
    .returning();
  // Einsatz über die Schnellbesetzung (Position, Kandidatur, Einsatzakte); EK kommt erst mit dem Projekteinzelvertrag
  const { quickFill } = await import("@/modules/staffing/service");
  const r = await quickFill(
    actor,
    opportunityId,
    {
      title: merged.role!,
      resourceKind: merged.internalUserId ? "INTERN" : "FREELANCER",
      ...(merged.internalUserId ? { internalUserId: merged.internalUserId } : merged.freelancerId ? { freelancerId: merged.freelancerId } : { newName: merged.personName! }),
      vkRate: merged.dailyRate ?? "",
      rateUnit: "TAG",
      desiredStart: merged.startDate ?? "",
      plannedEnd: merged.endDate ?? "",
      endOpen: merged.endDate ? "false" : "on",
      bdUserId: owner,
      reason: `Bestellung ${draft.number} (Angebot & Bestellung).`,
    },
    { trusted: true, allowMissingEk: true },
  );
  const [e] = await db
    .update(schema.engagements)
    .set({ orderId: order!.id, orderReference: merged.orderNumber, ...(started ? { status: "AKTIV", actualStart: merged.startDate } : { status: "GEPLANT" }), updatedAt: new Date() })
    .where(eq(schema.engagements.id, r.engagement.id))
    .returning();
  const caseId = base?.id ?? draft.id;
  // e75: der Entwurf trägt dieselbe Bestellnummer wie gleich der Angebotsvorgang – vorher leeren (eindeutiger Schlüssel)
  if (base) await db.update(schema.orderCases).set({ orderNumber: null }).where(eq(schema.orderCases.id, draft.id));
  let [row] = await db.update(schema.orderCases).set({ ...merged, opportunityId, orderId: order!.id, engagementId: e!.id, status: "BEAUFTRAGT", parsed: draft.parsed, updatedAt: new Date() }).where(eq(schema.orderCases.id, caseId)).returning();
  if (base) {
    // Unterlagen des Entwurfs gehören jetzt zum Angebotsvorgang
    await db.update(schema.orderCaseDocuments).set({ caseId: base.id }).where(eq(schema.orderCaseDocuments.caseId, draft.id));
    await db.delete(schema.orderCases).where(eq(schema.orderCases.id, draft.id));
  }
  const file = await attachFile(actor, row!, "BESTELLUNG", target.id, e!.setupId, e!.id, `Bestellung ${row!.orderNumber ?? row!.number}`);
  // Angebotsunterlagen auch am Einsatz zeigen
  const offerDocs = await db.query.orderCaseDocuments.findMany({ where: and(eq(schema.orderCaseDocuments.caseId, row!.id), eq(schema.orderCaseDocuments.kind, "ANGEBOT")) });
  for (const d of offerDocs) await db.insert(schema.engagementDocuments).values({ engagementId: e!.id, documentId: d.documentId }).onConflictDoNothing();
  row = await refreshSystems(row!, file?.sharepoint);
  await recordAudit(db, actor, "order_case.order_confirmed", "ORDER_CASE", row.id, { einsatz: e!.id, bestellnummer: merged.orderNumber, ohneAngebot: !base });
  return row;
}

// ---------------------------------------------------------------------------
// Ohne Dokument, Endkunde nachtragen, Absage
// ---------------------------------------------------------------------------

/** Angebot ohne Dokument (A4): beim Vermittler oft nur mündlich oder per kurzer Mail – dieselben Felder, kein Upload. */
export async function createOfferWithoutDocument(actor: Actor, raw: unknown): Promise<CaseRow> {
  await requireIntake(actor);
  // e149: nicht nur beim Vermittler – auch ein Angebot direkt an den Kunden lässt sich ohne Dokument erfassen
  const channel = (raw as Record<string, string | undefined> | null)?.channel === "DIREKT" ? "DIREKT" : "VERMITTLER";
  const draft = await insertCase(actor, { channel, status: "ENTWURF", parsed: { manual: true } });
  try {
    // e74: Angebotsnotiz als PDF – damit auch das mündliche Angebot mit einem Dokument beginnt (Ablage wie jedes Angebot)
    const r = (raw ?? {}) as Record<string, string | undefined>;
    const [partner, fl, bd] = await Promise.all([
      r.partnerAccountId ? db.query.accounts.findFirst({ where: eq(schema.accounts.id, r.partnerAccountId), columns: { name: true } }) : null,
      r.freelancerId ? db.query.freelancers.findFirst({ where: eq(schema.freelancers.id, r.freelancerId), columns: { displayName: true } }) : null,
      r.bdUserId ? db.query.users.findFirst({ where: eq(schema.users.id, r.bdUserId), columns: { displayName: true } }) : null,
    ]);
    const person = fl?.displayName ?? r.personNewName ?? null;
    const de = (x?: string) => (x ? x.split("-").reverse().join(".") : null);
    const { offerNotePdf } = await import("./note");
    const pdf = await offerNotePdf({
      caseNumber: draft.number,
      date: todayIso(),
      author: actor.displayName,
      rows: [
        [channel === "DIREKT" ? "Kunde" : "Vermittler", partner?.name ?? r.partnerNewName],
        ["Referenz des Vermittlers", r.brokerRef],
        ["Endkunde", r.endCustomerHint],
        ["Person", person],
        ["Rolle", r.role],
        ["Zeitraum", r.startDate || r.endDate ? `${de(r.startDate) ?? "offen"} bis ${de(r.endDate) ?? "offen"}` : null],
        ["Tagessatz", r.dailyRate ? `${r.dailyRate} €` : null],
        ["Verantwortlicher BD", bd?.displayName],
      ],
    });
    const fileName = `Angebotsnotiz_${draft.number}${person ? `_${person.replace(/\(.*?\)/g, "").trim().split(/\s+/).at(-1)}` : ""}.pdf`;
    const stored = await storeUpload(actor, new File([Buffer.from(pdf)], fileName, { type: "application/pdf" }));
    await db.update(schema.orderCases).set({ parsed: { manual: true, sourceId: stored.sourceId } }).where(eq(schema.orderCases.id, draft.id));
    return await confirmCase(actor, draft.id, { ...(raw as Record<string, unknown>), channel, kind: "ANGEBOT" });
  } catch (err) {
    await db.delete(schema.orderCases).where(and(eq(schema.orderCases.id, draft.id), eq(schema.orderCases.status, "ENTWURF")));
    throw err;
  }
}

/**
 * Endkunde nachtragen (das häufigste Nachziehen): Chance, Position, Einsatz und Unterlagen ziehen zum Endkunden,
 * der Vermittler bleibt Vertragspartner. Danach wird der Soll-Zustand neu berechnet.
 */
export async function setEndCustomer(actor: Actor, caseId: string, raw: unknown): Promise<CaseRow> {
  await requireIntake(actor);
  const p = z.object({ endCustomerAccountId: opt(100), endCustomerNewName: opt(200) }).safeParse(raw);
  if (!p.success) throw new ValidationError("Bitte den Endkunden angeben.");
  const c = await requireCase(actor, caseId);
  if (c.channel !== "VERMITTLER") throw new TransitionError("Einen Endkunden gibt es nur beim Vertrieb über Vermittler.");
  if (["ABGESAGT", "STORNIERT", "ENTWURF"].includes(c.status)) throw new TransitionError("Der Vorgang ist nicht offen.");
  const acc = await ensureAccount(actor, p.data.endCustomerAccountId, p.data.endCustomerNewName, "KUNDE");
  if (!acc) throw new ValidationError("Bitte den Endkunden wählen oder eintragen.");
  if (acc.id === c.partnerAccountId) throw new ValidationError("Der Endkunde ist nicht der Vermittler.");
  const setupId = await ensureSetup(actor, acc);
  await db.transaction(async (tx) => {
    if (c.opportunityId) {
      await tx.update(schema.opportunities).set({ accountId: acc.id, setupId, endCustomerNote: null, updatedAt: new Date() }).where(eq(schema.opportunities.id, c.opportunityId));
      await tx.update(schema.staffingPositions).set({ accountId: acc.id, setupId, updatedAt: new Date() }).where(eq(schema.staffingPositions.opportunityId, c.opportunityId));
      await tx.update(schema.engagements).set({ accountId: acc.id, setupId, updatedAt: new Date() }).where(eq(schema.engagements.opportunityId, c.opportunityId));
    }
    const docs = await tx.query.orderCaseDocuments.findMany({ where: eq(schema.orderCaseDocuments.caseId, c.id) });
    if (docs.length) await tx.update(schema.contractDocuments).set({ accountId: acc.id, updatedAt: new Date() }).where(inArray(schema.contractDocuments.id, docs.map((d) => d.documentId)));
    await tx.update(schema.orderCases).set({ endCustomerAccountId: acc.id, version: c.version + 1, updatedAt: new Date() }).where(eq(schema.orderCases.id, c.id));
    await recordAudit(tx, actor, "order_case.end_customer", "ORDER_CASE", c.id, { endkunde: acc.name });
  });
  // e74: Dateien ziehen aus dem Wartebereich beim Vermittler zum Endkunden; Lead-Name in Moco um den Endkunden ergänzen
  let sharepoint: Systems["sharepoint"] | undefined;
  try {
    const { moveCaseDocumentsToEndCustomer } = await import("./files");
    await moveCaseDocumentsToEndCustomer(c.id);
  } catch (err) {
    sharepoint = { state: "FEHLER", note: `Umzug zum Endkunden: ${(err as Error).message.slice(0, 160)}`, link: null };
  }
  try {
    const { renameLeadForEndCustomer } = await import("./moco");
    await renameLeadForEndCustomer(c.id, acc.name);
  } catch {
    /* Lead-Name ist Komfort – der Abgleich zeigt Abweichungen */
  }
  return refreshSystems((await db.query.orderCases.findFirst({ where: eq(schema.orderCases.id, c.id) }))!, sharepoint);
}

/**
 * e76: Rolle am bestätigten Vorgang korrigieren (z. B. zu lang aus dem Angebotsformular gelesen). Zieht den Titel der
 * Chance und des Einsatzes mit, wenn sie die alte Rolle tragen; Moco bleibt unberührt – offene Schritte nutzen die neue Rolle.
 */
export async function renameCaseRole(actor: Actor, caseId: string, roleRaw: string): Promise<CaseRow> {
  await requireIntake(actor);
  const role = roleRaw.replace(/\s+/g, " ").trim();
  if (role.length < 2 || role.length > 200) throw new ValidationError("Bitte eine Rolle mit 2 bis 200 Zeichen angeben.");
  const c = await requireCase(actor, caseId);
  if (c.status === "ENTWURF") throw new TransitionError("Im Entwurf die Rolle bitte direkt im Formular ändern.");
  const old = c.role ?? "";
  if (c.opportunityId && !c.isRenewal) {
    const o = await db.query.opportunities.findFirst({ where: eq(schema.opportunities.id, c.opportunityId), columns: { id: true, title: true } });
    if (o && (!old || o.title === old)) await db.update(schema.opportunities).set({ title: role, updatedAt: new Date() }).where(eq(schema.opportunities.id, o.id));
  }
  if (c.engagementId && !c.isRenewal && old) {
    const e = await db.query.engagements.findFirst({ where: eq(schema.engagements.id, c.engagementId), columns: { id: true, title: true } });
    if (e && e.title.includes(old)) await db.update(schema.engagements).set({ title: e.title.replace(old, role), updatedAt: new Date() }).where(eq(schema.engagements.id, e.id));
  }
  const [row] = await db.update(schema.orderCases).set({ role, version: c.version + 1, updatedAt: new Date() }).where(eq(schema.orderCases.id, c.id)).returning();
  await recordAudit(db, actor, "order_case.role_renamed", "ORDER_CASE", c.id, { alt: old.slice(0, 200), neu: role });
  return refreshSystems(row!);
}

/**
 * e168: Angaben an einem bestätigten Angebot nachtragen oder ändern – Person, Zeitraum, Tagessatz, Tage, Angebotsnummer.
 * Bisher nannte der Vorgang nur, was fehlt („Person offen“), ohne dass es sich eintragen ließ. Nach der Beauftragung
 * führt der Einsatz diese Angaben; dann wird dort geändert.
 */
export async function amendOfferCase(actor: Actor, caseId: string, raw: Record<string, string | undefined>): Promise<CaseRow> {
  await requireIntake(actor);
  const c = await requireCase(actor, caseId);
  if (c.status !== "ANGEBOT_VERSENDET") throw new TransitionError(c.status === "ENTWURF" ? "Im Entwurf die Angaben bitte direkt im Formular eintragen." : "Nach der Beauftragung werden Person, Laufzeit und Satz am Einsatz geändert.");
  const t = (k: string) => (raw[k] ?? "").trim();
  const date = (k: string) => { const v = t(k); if (!v) return null; if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new ValidationError("Bitte ein gültiges Datum angeben."); return v; };
  const person = t("freelancerId") || t("internalUserId") || t("personNewName")
    ? await resolvePersonFields(actor, { personKind: t("internalUserId") && !t("freelancerId") ? "INTERN" : t("freelancerId") && !t("internalUserId") ? "FREELANCER" : t("personKind") === "INTERN" ? "INTERN" : "FREELANCER", freelancerId: t("freelancerId"), internalUserId: t("internalUserId"), personNewName: t("personNewName").replace(/\s+/g, " ").slice(0, 200) } as ConfirmInput)
    : { personName: c.personName, freelancerId: c.freelancerId, internalUserId: c.internalUserId };
  const startDate = date("startDate");
  const endDate = date("endDate");
  plausibility({ startDate: startDate ?? "", endDate: endDate ?? "" });
  const rate = t("dailyRate") ? parseEuro(t("dailyRate")) : null;
  if (t("dailyRate") && (rate == null || rate <= 0)) throw new ValidationError("Bitte den Tagessatz als Zahl angeben.");
  const days = t("days") ? Number(t("days").replace(",", ".")) : null;
  if (days != null && (!Number.isFinite(days) || days <= 0 || days > 2000)) throw new ValidationError("Bitte die Tage als Zahl angeben.");
  const offerNumber = t("offerNumber").slice(0, 60) || null;
  const next = { personName: person.personName, freelancerId: person.freelancerId, internalUserId: person.internalUserId, startDate, endDate, dailyRate: rate != null ? String(rate) : null, days: days != null ? Math.round(days) : null, offerNumber };
  const [row] = await db.update(schema.orderCases).set({ ...next, version: c.version + 1, updatedAt: new Date() }).where(eq(schema.orderCases.id, c.id)).returning();
  // dieselben Angaben stehen am Angebot der Chance – dort mitziehen, damit es keine zwei Stände gibt
  if (c.offerId) {
    await db.update(schema.offers).set({
      title: `Angebot ${next.offerNumber ?? c.number}${next.personName ? ` – ${next.personName}` : ""}`,
      summary: [next.dailyRate ? `${next.dailyRate} €/Tag` : null, next.days ? `${next.days} Tage` : null, next.startDate && next.endDate ? `${next.startDate} bis ${next.endDate}` : null].filter(Boolean).join(" · ") || null,
      updatedAt: new Date(),
    }).where(eq(schema.offers.id, c.offerId));
  }
  if (c.opportunityId && (next.freelancerId || next.internalUserId)) await db.update(schema.opportunities).set({ kind: next.internalUserId ? "VERVE_EXPERTE" : "FREELANCER_EXPERTE", updatedAt: new Date() }).where(eq(schema.opportunities.id, c.opportunityId));
  const changed = (["personName", "startDate", "endDate", "dailyRate", "days", "offerNumber"] as const).filter((k) => String(c[k] ?? "") !== String(next[k] ?? ""));
  await recordAudit(db, actor, "order_case.offer_amended", "ORDER_CASE", c.id, { geaendert: changed });
  return refreshSystems(row!);
}

/** Absage oder Rückzug (A12): Vorgang „abgesagt“ mit Grund, Chance zurückgestellt, Angebot abgelehnt, Datei bleibt. */
export async function cancelCase(actor: Actor, caseId: string, reason: string): Promise<CaseRow> {
  await requireIntake(actor);
  const c = await requireCase(actor, caseId);
  if (c.status === "ENTWURF") {
    await db.delete(schema.orderCases).where(eq(schema.orderCases.id, c.id));
    await recordAudit(db, actor, "order_case.discarded", "ORDER_CASE", c.id, {});
    return { ...c, status: "VERWORFEN" };
  }
  if (c.status !== "ANGEBOT_VERSENDET") throw new TransitionError("Absagen lässt sich nur ein offenes Angebot; ein beauftragter Einsatz wird am Einsatz beendet.");
  const why = reason.trim() || "abgesagt";
  if (c.offerId) await db.update(schema.offers).set({ status: "ABGELEHNT", statusReason: why, updatedAt: new Date() }).where(eq(schema.offers.id, c.offerId));
  if (c.opportunityId && !c.isRenewal) await db.update(schema.opportunities).set({ status: "ZURUECKGESTELLT", statusReason: why, updatedAt: new Date() }).where(eq(schema.opportunities.id, c.opportunityId));
  const [row] = await db.update(schema.orderCases).set({ status: "ABGESAGT", statusReason: why, version: c.version + 1, updatedAt: new Date() }).where(eq(schema.orderCases.id, c.id)).returning();
  await recordAudit(db, actor, "order_case.cancelled", "ORDER_CASE", c.id, { grund: why });
  return refreshSystems(row!);
}

// ---------------------------------------------------------------------------
// Listen und Detail
// ---------------------------------------------------------------------------

export type CaseView = CaseRow & { partnerName: string | null; endCustomerName: string | null; open: string[]; creatorName: string; documents: { id: string; kind: string; title: string; link: string | null; sourceId: string | null; fileId: string | null; fileName: string | null }[] };

async function views(rows: CaseRow[]): Promise<CaseView[]> {
  const accIds = [...new Set(rows.flatMap((r) => [r.partnerAccountId, r.endCustomerAccountId]).filter((x): x is string => !!x))];
  const [accs, users, docLinks] = await Promise.all([
    accIds.length ? db.query.accounts.findMany({ where: inArray(schema.accounts.id, accIds), columns: { id: true, name: true } }) : Promise.resolve([]),
    rows.length ? db.query.users.findMany({ where: inArray(schema.users.id, [...new Set(rows.map((r) => r.createdBy))]), columns: { id: true, displayName: true } }) : Promise.resolve([]),
    rows.length ? db.query.orderCaseDocuments.findMany({ where: inArray(schema.orderCaseDocuments.caseId, rows.map((r) => r.id)) }) : Promise.resolve([]),
  ]);
  const docs = docLinks.length ? await db.query.contractDocuments.findMany({ where: inArray(schema.contractDocuments.id, docLinks.map((d) => d.documentId)), columns: { id: true, title: true, link: true, sourceId: true } }) : [];
  const srcIds = docs.map((d) => d.sourceId).filter((x): x is string => !!x);
  const files = srcIds.length ? await db.query.documents.findMany({ where: inArray(schema.documents.sourceId, srcIds), columns: { id: true, sourceId: true, fileName: true } }) : [];
  const an = new Map(accs.map((a) => [a.id, a.name]));
  const un = new Map(users.map((u) => [u.id, u.displayName]));
  const out: CaseView[] = [];
  for (const r of rows) {
    const f = await facts(r);
    out.push({
      ...r,
      partnerName: an.get(r.partnerAccountId ?? "") ?? null,
      endCustomerName: an.get(r.endCustomerAccountId ?? "") ?? null,
      open: r.status === "ENTWURF" || r.status === "ABGESAGT" || r.status === "STORNIERT" ? [] : openPoints(f),
      creatorName: un.get(r.createdBy) ?? "?",
      documents: docLinks
        .filter((d) => d.caseId === r.id)
        .map((d) => {
          const doc = docs.find((x) => x.id === d.documentId);
          const f = doc?.sourceId ? files.find((x) => x.sourceId === doc.sourceId) : null;
          return doc ? { kind: d.kind, ...doc, fileId: f?.id ?? null, fileName: f?.fileName ?? null } : null;
        })
        .filter((d): d is NonNullable<typeof d> => !!d),
    });
  }
  return out;
}

export async function listCases(actor: Actor, filter: "offen" | "alle" = "offen"): Promise<CaseView[]> {
  await requireIntake(actor);
  const all = await db.query.orderCases.findMany({ where: and(eq(schema.orderCases.workspaceId, actor.workspaceId), filter === "offen" ? inArray(schema.orderCases.status, ["ENTWURF", "ANGEBOT_VERSENDET", "BEAUFTRAGT"]) : undefined), orderBy: desc(schema.orderCases.updatedAt) });
  const visible: CaseRow[] = [];
  for (const c of all) if (await canSeeCase(actor, c)) visible.push(c);
  const v = await views(visible);
  // „offen“: Beauftragte nur, solange noch etwas fehlt
  return filter === "offen" ? v.filter((c) => c.status !== "BEAUFTRAGT" || c.open.length > 0) : v;
}

/** e149: die Vorgänge einer Chance bzw. eines Einsatzes – für die Kette „Wo der Vorgang steht“ an Chance und Einsatz. */
export async function casesFor(actor: Actor, by: { opportunityId?: string; engagementId?: string }): Promise<CaseView[]> {
  if (!(await canUseOrderIntake(actor))) return [];
  const cond = by.engagementId ? eq(schema.orderCases.engagementId, by.engagementId) : by.opportunityId ? eq(schema.orderCases.opportunityId, by.opportunityId) : null;
  if (!cond) return [];
  const rows = await db.query.orderCases.findMany({ where: and(eq(schema.orderCases.workspaceId, actor.workspaceId), cond, inArray(schema.orderCases.status, ["ANGEBOT_VERSENDET", "BEAUFTRAGT"])), orderBy: desc(schema.orderCases.createdAt) });
  const visible: CaseRow[] = [];
  for (const c of rows) if (await canSeeCase(actor, c)) visible.push(c);
  return views(visible.slice(0, 3));
}

export async function getCase(actor: Actor, id: string): Promise<CaseView> {
  const c = await requireCase(actor, id);
  return (await views([c]))[0]!;
}

/** Auswahl für das Bestätigungsformular. */
export async function caseChoices(actor: Actor) {
  const [accounts, persons, open, running] = await Promise.all([
    db.query.accounts.findMany({ where: and(eq(schema.accounts.workspaceId, actor.workspaceId), inArray(schema.accounts.status, ["ACTIVE", "DORMANT"])), columns: { id: true, name: true, accountKind: true }, orderBy: (a, { asc }) => [asc(a.name)] }),
    knownPersons(actor.workspaceId),
    db.query.orderCases.findMany({ where: and(eq(schema.orderCases.workspaceId, actor.workspaceId), eq(schema.orderCases.status, "ANGEBOT_VERSENDET")), orderBy: desc(schema.orderCases.updatedAt) }),
    db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), inArray(schema.engagements.status, [...RUNNING])), columns: { id: true, title: true, accountId: true, plannedEnd: true } }),
  ]);
  const an = new Map(accounts.map((a) => [a.id, a.name]));
  const bdRoles = await db.query.roleAssignments.findMany({ where: and(eq(schema.roleAssignments.workspaceId, actor.workspaceId), inArray(schema.roleAssignments.role, ["BD", "PRINCIPAL"])), columns: { userId: true } });
  const bdIds = new Set(bdRoles.map((r) => r.userId));
  return {
    bds: persons.users.filter((u) => bdIds.has(u.id)).map((u) => ({ id: u.id, name: u.displayName })),
    accounts: accounts.map((a) => ({ id: a.id, name: a.name, broker: a.accountKind === "VERMITTLER" })),
    freelancers: persons.freelancers.map((f) => ({ id: f.id, name: f.displayName })),
    users: persons.users.map((u) => ({ id: u.id, name: u.displayName })),
    openOffers: open.map((c) => ({ id: c.id, label: `${c.number} · ${an.get(c.partnerAccountId ?? "") ?? "?"} · ${c.personName ?? "Person offen"} · ${c.role ?? ""}`.trim() })),
    running: running.map((e) => ({ id: e.id, label: `${e.title} · ${an.get(e.accountId) ?? "?"}${e.plannedEnd ? ` · bis ${e.plannedEnd.split("-").reverse().join(".")}` : ""}` })),
  };
}

/** Kurzzählung für Navigation und Start: zu bestätigen und offene Angaben. */
export async function intakeCounts(actor: Actor): Promise<{ drafts: number; open: number }> {
  if (!(await canUseOrderIntake(actor))) return { drafts: 0, open: 0 };
  const rows = await db.query.orderCases.findMany({ where: and(eq(schema.orderCases.workspaceId, actor.workspaceId), or(eq(schema.orderCases.status, "ENTWURF"), eq(schema.orderCases.status, "ANGEBOT_VERSENDET"), eq(schema.orderCases.status, "BEAUFTRAGT"))), columns: { id: true } });
  if (!rows.length) return { drafts: 0, open: 0 };
  const v = await listCases(actor, "offen");
  return { drafts: v.filter((c) => c.status === "ENTWURF" && c.createdBy === actor.userId).length, open: v.filter((c) => c.open.length > 0).length };
}

/**
 * Abgleich (e71): was am Auftragseingang vorbeigelaufen oder noch nicht fertig ist – laufende Einsätze ohne Vorgang
 * (Altbestand oder von Hand erfasst), beauftragte Vorgänge ohne Moco-Projekt, Angebote ohne Antwort seit 10 bzw. 60 Tagen.
 */
export async function reconcile(actor: Actor) {
  await requireIntake(actor);
  const all = await seesAll(actor);
  const cases = (await db.query.orderCases.findMany({ where: eq(schema.orderCases.workspaceId, actor.workspaceId) })).filter((c) => c.status !== "ENTWURF");
  const visible: CaseRow[] = [];
  for (const c of cases) if (all || (await canSeeCase(actor, c))) visible.push(c);
  const withCase = new Set(cases.map((c) => c.engagementId).filter((x): x is string => !!x));
  const engs = all ? await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), inArray(schema.engagements.status, [...RUNNING])), columns: { id: true, title: true, accountId: true, mocoProjectId: true } }) : [];
  const accs = engs.length ? await db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(engs.map((e) => e.accountId))]), columns: { id: true, name: true } }) : [];
  const an = new Map(accs.map((a) => [a.id, a.name]));
  const dl = await (await import("@/modules/settings/deadlines")).loadDeadlines();
  const now = Date.now();
  const age = (c: CaseRow) => Math.floor((now - c.updatedAt.getTime()) / 86400000);
  return {
    withoutCase: engs.filter((e) => !withCase.has(e.id)).map((e) => ({ id: e.id, title: e.title, accountName: an.get(e.accountId) ?? "?" })),
    notInMoco: visible.filter((c) => c.status === "BEAUFTRAGT" && !c.isRenewal && ((c.systems as { moco?: { mode?: string } } | null)?.moco?.mode ?? "") !== "GESCHRIEBEN").map((c) => ({ id: c.id, number: c.number, label: `${c.role ?? ""}${c.personName ? ` – ${c.personName}` : ""}` })),
    followUp: visible.filter((c) => c.status === "ANGEBOT_VERSENDET" && age(c) >= dl.offerFollowUpDays).map((c) => ({ id: c.id, number: c.number, label: `${c.role ?? ""}${c.personName ? ` – ${c.personName}` : ""}`, days: age(c), expired: age(c) >= dl.offerExpiryDays })),
  };
}


/**
 * e109: Eine als Verlängerung gebuchte Bestellung mit NEUER Bestellnummer nachträglich zum eigenen Abschnitt machen:
 * Verlängerung zurücknehmen (Ende im Accountmeister und in Moco wieder wie vorher), dann die Bestellung als
 * Folgeeinsatz im selben Strang anlegen – mit eigenem Moco-Projekt.
 */
export async function splitRenewalCase(actor: Actor, caseId: string): Promise<CaseRow> {
  await requireIntake(actor);
  const c = await requireCase(actor, caseId);
  if (c.status !== "BEAUFTRAGT" || !c.isRenewal || !c.engagementId) throw new TransitionError("Nur eine bestätigte Verlängerungsbestellung lässt sich als eigener Abschnitt anlegen.");
  const e = await db.query.engagements.findFirst({ where: eq(schema.engagements.id, c.engagementId) });
  if (!e) throw new NotFoundError("Einsatz");
  const { revertRenewal } = await import("@/modules/engagements/care");
  const decisions = await db.query.renewalDecisions.findMany({ where: and(eq(schema.renewalDecisions.engagementId, e.id), eq(schema.renewalDecisions.status, "BESTAETIGT")), orderBy: desc(schema.renewalDecisions.createdAt) });
  const r = decisions.find((d) => c.orderNumber && d.orderReference === c.orderNumber) ?? decisions[0];
  if (r && r.proposedTo && c.endDate && r.proposedTo === c.endDate) await revertRenewal(actor, e.id, r.id);
  // die bisherige Bestellnummer gilt wieder am Einsatz (aus dem Auftrag), die neue gehört zum neuen Abschnitt
  const order = e.orderId ? await db.query.orders.findFirst({ where: eq(schema.orders.id, e.orderId), columns: { orderReference: true } }) : null;
  const prevRef = order?.orderReference && order.orderReference !== c.orderNumber ? order.orderReference : null;
  await db.update(schema.engagements).set({ orderReference: prevRef, updatedAt: new Date() }).where(eq(schema.engagements.id, e.id));
  await db.update(schema.orderCases).set({ status: "ENTWURF", isRenewal: false, engagementId: null, opportunityId: null, orderId: null, systems: {}, updatedAt: new Date() }).where(eq(schema.orderCases.id, c.id));
  await recordAudit(db, actor, "order_case.split_from_renewal", "ORDER_CASE", c.id, { einsatz: e.id, bestellnummer: c.orderNumber });
  return confirmCase(actor, c.id, {
    kind: "BESTELLUNG",
    channel: c.channel,
    partnerAccountId: c.partnerAccountId ?? "",
    endCustomerAccountId: c.channel === "VERMITTLER" ? c.endCustomerAccountId ?? e.accountId : "",
    personKind: c.internalUserId ? "INTERN" : "FREELANCER",
    freelancerId: c.freelancerId ?? "",
    internalUserId: c.internalUserId ?? "",
    personNewName: !c.freelancerId && !c.internalUserId ? c.personName ?? "" : "",
    role: c.role ?? e.title,
    startDate: c.startDate ?? "",
    endDate: c.endDate ?? "",
    dailyRate: c.dailyRate ? String(c.dailyRate).replace(/\.00$/, "") : "",
    days: c.days != null ? String(c.days).replace(".", ",") : "",
    travelBudget: c.travelBudget != null ? String(c.travelBudget).replace(".", ",") : "",
    offerNumber: c.offerNumber ?? "",
    brokerRef: c.brokerRef ?? "",
    orderNumber: c.orderNumber ?? "",
    orderPosition: c.orderPosition ? String(c.orderPosition) : "",
    parallelOk: "on",
    note: "Aus Verlängerung gelöst: neue Bestellnummer, eigener Abschnitt mit eigenem Moco-Projekt",
  });
}

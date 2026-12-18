import { isoDe } from "@/lib/labels";
import { createAction } from "@/modules/actions/service";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, notInArray, or } from "drizzle-orm";
import { z } from "zod";
import { db, schema, type Tx } from "@/db/client";
import { getConfig } from "@/lib/config";
import { ForbiddenError, NotFoundError, TransitionError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import { hasRole, type Actor, readsAlongOnly } from "@/modules/identity/actor";
import { canCreateAccount, canCreateSetup, canEditSetup, canReassignResponsibility, canViewSetup, loadSetupContext, type SetupContext } from "@/modules/identity/authz";
import { getAIProvider } from "@/modules/ai";
import { createInitiative, parseDueHint, procurementLabel, updateProcurement } from "@/modules/agenda/service";
import { createSos } from "@/modules/sos/service";
import { getHealth, matchUserByName, recordExistingEngagement, riskLabel, saveHealthAnswer } from "@/modules/health/service";
import { createPriority } from "@/modules/accountplan/service";
import { priorityKindLabel } from "@/lib/labels";

import { buildHelpText } from "@/modules/help/service";
import { looksLikeHowTo, type HelpSection } from "@/modules/help/knowledge";
import { ASSISTANT_PROMPT_VERSION, type AIProvider, type AssistantInput, type TaskOptions } from "@/modules/ai/provider";
import { ASSISTANT_CARDS_MARKER, assistantItemSchema, interviewTopicLabel, interviewTopicValues, type AssistantCard, type AssistantItem } from "@/modules/ai/schemas";
import { resolveTaskOptions } from "@/modules/ai/settings";
import { parseJsonLoose } from "@/modules/ai/providers/langdock";
import { UsageLimitError } from "@/modules/suggestions/service";
import { getAccount, createAccount, listVisibleAccounts, reassignAccountBd } from "@/modules/accounts/service";
import { addMember, createSetup } from "@/modules/setups/service";
import { createPerson } from "@/modules/people/service";
import { createOpportunity } from "@/modules/opportunities/service";
import { createAccountGoal } from "@/modules/leadership/service";
import { upsertAssessment, getBuyingCenter } from "@/modules/people/assessments";
import { insertSuggestionCard } from "./suggestions";
import { createWorkItem } from "@/modules/work/service";
import { changePositionStatus, createPosition, openReadiness, quickFill } from "@/modules/staffing/service";
import { ensureDefaultTeams } from "@/modules/work/teams";
import { parseRelativeDue, plusDaysIso, todayIso } from "@/modules/work/calendar";
import { RUNNING } from "@/modules/kennzahlen/regeln";

/**
 * Assistent (Etappe 8, E-041): ein Dialog je Nutzer und Kontext (allgemein, Kunde, Projekt). Der Assistent antwortet
 * in Prosa, legt Vorschlagskarten daneben (Personen, Signale, Chancen, Aktionen, Kontaktaufnahmen, Fragen, Kunde,
 * Projekt) und benennt, was ihm für weitere Vorschläge fehlt. Er sieht nur, was die Person sieht; er schreibt nichts
 * ohne Klick; jede Karte braucht eine Textstelle aus dem Dialog oder dem Kontext. Der Dialog wird bei der ersten
 * Übernahme zur Quelle (Typ INTERVIEW) und bleibt als Beleg erhalten.
 */

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, " ").replace(/[„“"'.,;:!?()\-–]/g, "").trim();

export type AssistantContextRef = { type: "GLOBAL" | "ACCOUNT" | "SETUP"; id: string | null };

export const contextInput = z.object({ type: z.enum(["GLOBAL", "ACCOUNT", "SETUP"]).default("GLOBAL"), id: z.string().optional().or(z.literal("")) });

export type Resolved = { ref: AssistantContextRef; ctx: SetupContext | null; account: typeof schema.accounts.$inferSelect | null; canWrite: boolean };

/** Kontext auflösen und Rechte prüfen. Ungültige oder unsichtbare Kontexte fallen auf „allgemein“ zurück. */
export async function resolveContext(actor: Actor, raw: unknown): Promise<Resolved> {
  const parsed = contextInput.safeParse(raw);
  const c = parsed.success ? parsed.data : { type: "GLOBAL" as const, id: "" };
  if (c.type === "SETUP" && c.id) {
    const ctx = await loadSetupContext(actor, c.id);
    if (ctx && canViewSetup(actor, ctx) && !readsAlongOnly(actor, ctx.account.id)) return { ref: { type: "SETUP", id: ctx.setup.id }, ctx, account: ctx.account, canWrite: canEditSetup(actor, ctx) };
  }
  if (c.type === "ACCOUNT" && c.id) {
    try {
      const account = await getAccount(actor, c.id);
      // e191: Backoffice liest die Akte mit, arbeitet aber nicht per Assistent am Kunden – Kontext fällt auf „allgemein“
      if (!readsAlongOnly(actor, account.id)) return { ref: { type: "ACCOUNT", id: account.id }, ctx: null, account, canWrite: canCreateSetup(actor, account) };
    } catch {
      /* unten */
    }
  }
  return { ref: { type: "GLOBAL", id: null }, ctx: null, account: null, canWrite: canCreateAccount(actor) };
}

export async function getOrCreateThread(actor: Actor, ref: AssistantContextRef) {
  const existing = await db.query.assistantThreads.findFirst({
    where: and(eq(schema.assistantThreads.userId, actor.userId), eq(schema.assistantThreads.contextType, ref.type), ref.id ? eq(schema.assistantThreads.contextId, ref.id) : isNull(schema.assistantThreads.contextId), isNull(schema.assistantThreads.archivedAt)),
    orderBy: desc(schema.assistantThreads.createdAt),
  });
  if (existing) return existing;
  const title = ref.type === "GLOBAL" ? "Assistent" : ref.type === "ACCOUNT" ? "Assistent · Kunde" : "Assistent · Projekt";
  const [t] = await db.insert(schema.assistantThreads).values({ workspaceId: actor.workspaceId, userId: actor.userId, contextType: ref.type, contextId: ref.id, title }).returning();
  if (!t) throw new Error("Gesprächsfaden");
  return t;
}

async function requireThread(actor: Actor, threadId: string) {
  const t = await db.query.assistantThreads.findFirst({ where: and(eq(schema.assistantThreads.id, threadId), eq(schema.assistantThreads.workspaceId, actor.workspaceId)) });
  if (!t || t.userId !== actor.userId) throw new NotFoundError("Gespräch");
  return t;
}

export type OpenPoint = { kind: string; text: string; href: string | null };

/**
 * Offene Punkte – deterministisch aus den Daten, ohne KI: adressierte Vorschläge, überfällige Aktionen, Lücken im
 * Buying Center, offene Fragen, Stillstand. Je Kontext gefiltert; Rechte über die bestehenden Regeln.
 */
export async function computeOpenPoints(actor: Actor, res: Resolved): Promise<OpenPoint[]> {
  const points: OpenPoint[] = [];
  const setupIds: string[] = [];
  if (res.ref.type === "SETUP" && res.ctx) setupIds.push(res.ctx.setup.id);
  else if (res.ref.type === "ACCOUNT" && res.account) {
    const setups = await db.query.projectSetups.findMany({ where: eq(schema.projectSetups.accountId, res.account.id) });
    for (const s of setups) {
      const c = await loadSetupContext(actor, s.id);
      if (c && canViewSetup(actor, c)) setupIds.push(s.id);
    }
  } else {
    const memberships = await db.query.setupMemberships.findMany({ where: eq(schema.setupMemberships.userId, actor.userId) });
    setupIds.push(...memberships.map((m) => m.setupId));
  }
  const setupName = new Map<string, string>();
  if (setupIds.length) for (const s of await db.query.projectSetups.findMany({ where: inArray(schema.projectSetups.id, setupIds) })) setupName.set(s.id, s.name);
  const tag = (sid: string | null) => (res.ref.type === "SETUP" || !sid ? "" : ` (${setupName.get(sid) ?? "Projekt"})`);

  if (setupIds.length) {
    // Adressierte / offene Vorschläge
    const sugg = await db.query.suggestions.findMany({ where: and(inArray(schema.suggestions.setupId, setupIds), or(eq(schema.suggestions.status, "NEU"), eq(schema.suggestions.status, "GEPRUEFT"))), orderBy: desc(schema.suggestions.computedAt), limit: 30 });
    const mine = sugg.filter((s) => s.proposedOwnerUserId === actor.userId);
    for (const s of mine.slice(0, 3)) points.push({ kind: "VORSCHLAG", text: `An dich adressierter Vorschlag: ${s.title}${tag(s.setupId)}`, href: `/setups/${s.setupId}` });
    const others = sugg.length - mine.length;
    if (others > 0) points.push({ kind: "VORSCHLAG", text: `${others} offene Vorschläge warten auf Entscheidung${setupIds.length === 1 ? "" : " in deinen Projekten"}.`, href: res.ref.type === "SETUP" ? `/setups/${setupIds[0]}` : "/meine-arbeit" });
    // Überfällige Aktionen des Akteurs
    const today = new Date().toISOString().slice(0, 10);
    const overdue = await db.query.actions.findMany({ where: and(inArray(schema.actions.setupId, setupIds), eq(schema.actions.ownerUserId, actor.userId), lt(schema.actions.dueDate, today), inArray(schema.actions.status, ["VORGESCHLAGEN", "ANGENOMMEN", "IN_ARBEIT"])), limit: 5 });
    for (const a of overdue) points.push({ kind: "AKTION", text: `Überfällig seit ${a.dueDate ? isoDe(a.dueDate) : "?"}: ${a.title}${tag(a.setupId)}`, href: `/setups/${a.setupId ?? ""}` });
    // Offene Fragen
    const [oq] = await db.select({ n: count() }).from(schema.openQuestions).where(and(inArray(schema.openQuestions.setupId, setupIds), eq(schema.openQuestions.status, "OFFEN")));
    if (Number(oq?.n ?? 0) > 0) points.push({ kind: "FRAGE", text: `${oq!.n} offene Frage(n) fürs nächste Kundengespräch.`, href: res.ref.type === "SETUP" ? `/setups/${setupIds[0]}` : "/meine-arbeit" });
    // Stillstand: keine Aktualisierung seit 14 Tagen
    const stale = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    const staleSetups = await db.query.projectSetups.findMany({ where: and(inArray(schema.projectSetups.id, setupIds), lt(schema.projectSetups.updatedAt, stale), inArray(schema.projectSetups.status, ["ENTWURF", "AKTIV"])), limit: 5 });
    for (const s of staleSetups) points.push({ kind: "STILLSTAND", text: `„${s.name}“ hat seit über zwei Wochen keine Änderung.`, href: `/setups/${s.id}` });
  }
  // Buying-Center-Lücken nur im Projekt-Kontext (bewertungsberechtigt)
  if (res.ref.type === "SETUP" && res.ctx) {
    try {
      const bc = await getBuyingCenter(actor, res.ctx.setup.id);
      for (const g of bc.gaps.slice(0, 4)) points.push({ kind: "BUYINGCENTER", text: g, href: `/setups/${res.ctx.setup.id}/personen` });
    } catch {
      /* keine Sicht */
    }
  }
  return points.slice(0, 12);
}

/**
 * Kontextprüfung: Was fehlt, damit der Assistent überhaupt Vorschläge machen kann – als konkrete Fragen.
 * Das ist die Grundregel aus E-041: Wenn Vorschläge nicht möglich sind, wird gefragt und gesagt, was fehlt.
 */
export async function computeMissing(actor: Actor, res: Resolved): Promise<string[]> {
  const m: string[] = [];
  if (res.ref.type === "GLOBAL") {
    m.push("Um welchen Kunden oder welches Vorhaben geht es? Nenn mir Organisation (mit Rechtsform) und Anlass – dann schlage ich Kunde und Projekt vor.");
    return m;
  }
  if (res.ref.type === "ACCOUNT" && res.account) {
    const setups = await db.query.projectSetups.findMany({ where: eq(schema.projectSetups.accountId, res.account.id) });
    if (setups.length === 0) m.push(`Für ${res.account.name} gibt es noch kein Projekt. Woran arbeitet der Kunde gerade, und warum seid ihr im Gespräch? Daraus mache ich einen Projekt-Vorschlag.`);
    const persons = await db.query.persons.findMany({ where: eq(schema.persons.accountId, res.account.id) });
    if (persons.length === 0) m.push("Es sind noch keine Ansprechpartner erfasst. Mit wem hast du gesprochen – Name, Funktion, Zuständigkeit?");
    return m;
  }
  if (res.ctx) {
    if (!res.ctx.setup.contextNote) m.push("Dem Projekt fehlt die Kontextnotiz: Was läuft hier, in ein bis zwei Sätzen?");
    const persons = await db.query.persons.findMany({ where: eq(schema.persons.accountId, res.ctx.account.id) });
    if (persons.length === 0) m.push("Noch keine Ansprechpartner: Mit wem hast du gesprochen – Name, Funktion, Zuständigkeit?");
    const [opps] = await db.select({ n: count() }).from(schema.opportunities).where(eq(schema.opportunities.setupId, res.ctx.setup.id));
    if (Number(opps?.n ?? 0) === 0) m.push("Kein Chance erfasst: Was will der Kunde erreichen, in seinen Worten – und woran macht er fest, dass ihm etwas fehlt?");
    const [sig] = await db.select({ n: count() }).from(schema.signals).where(eq(schema.signals.setupId, res.ctx.setup.id));
    if (Number(sig?.n ?? 0) === 0) m.push("Keine Beobachtungen: Was wurde im letzten Gespräch konkret gesagt oder gezeigt?");
    if (persons.length > 0) {
      const assessed = await db.query.personAssessments.findMany({ where: eq(schema.personAssessments.setupId, res.ctx.setup.id) });
      if (!assessed.some((a) => a.decisionRole === "BUDGETVERANTWORTUNG")) m.push("Wer entscheidet über das Budget? Dafür fehlt noch eine Person mit dieser Rolle.");
    }
  }
  return m.slice(0, 5);
}

/** Berechtigter Kontext als Text für das Modell – nur, was die Person selbst sieht. */
const nameKey = (n: string) => n.toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-zäöüß\- ]/g, " ").replace(/\s+/g, " ").trim();

export type RunningEngagementRef = { id: string; person: string; accountId: string; accountName: string; setupId: string; setupName: string; end: string | null; contact: string | null; orderContact: string | null; approach: string | null; canEdit: boolean };

/**
 * Laufende Einsätze, die der Akteur sieht – im Kunden-/Projekt-Kontext alle des Kunden, sonst die der im Text genannten
 * Personen (Nachname genügt). Damit kennt der Assistent Kunde und Projekt eines Einsatzes, ohne danach zu fragen.
 */
export async function findRunningEngagements(actor: Actor, opts: { accountId?: string | null; mention?: string; personName?: string }): Promise<RunningEngagementRef[]> {
  const rows = await db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), inArray(schema.engagements.status, RUNNING), opts.accountId ? eq(schema.engagements.accountId, opts.accountId) : undefined) });
  if (!rows.length) return [];
  const [fls, users] = await Promise.all([
    db.query.freelancers.findMany({ where: inArray(schema.freelancers.id, [...new Set(rows.map((r) => r.freelancerId).filter((x): x is string => !!x)), "-"]), columns: { id: true, displayName: true } }),
    db.query.users.findMany({ where: eq(schema.users.workspaceId, actor.workspaceId), columns: { id: true, displayName: true } }),
  ]);
  const fn = new Map(fls.map((f) => [f.id, f.displayName]));
  const un = new Map(users.map((u) => [u.id, u.displayName]));
  const personOf = (r: (typeof rows)[number]) => (r.freelancerId ? fn.get(r.freelancerId) : r.internalUserId ? un.get(r.internalUserId) : null) ?? "";
  const text = opts.mention ? ` ${nameKey(opts.mention)} ` : null;
  const wanted = opts.personName ? nameKey(opts.personName) : null;
  const hit = rows.filter((r) => {
    const k = nameKey(personOf(r));
    if (!k) return false;
    const last = k.split(" ").pop()!;
    if (wanted) return k === wanted || (wanted.split(" ").pop() === last && (wanted.split(" ").length === 1 || k.split(" ")[0] === wanted.split(" ")[0]));
    if (text) return last.length >= 3 && text.includes(` ${last} `);
    return true;
  }).slice(0, 30);
  if (!hit.length) return [];
  const { engagementAccess } = await import("@/modules/engagements/authz");
  const { loadRenewalContacts } = await import("@/modules/engagements/contacts");
  const visible: { r: (typeof rows)[number]; canEdit: boolean }[] = [];
  for (const r of hit) {
    const a = await engagementAccess(actor, r);
    if (a) visible.push({ r, canEdit: a.manage || a.care });
  }
  if (!visible.length) return [];
  const [accounts, setups, contacts] = await Promise.all([
    db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(visible.map((v) => v.r.accountId))]), columns: { id: true, name: true } }),
    db.query.projectSetups.findMany({ where: inArray(schema.projectSetups.id, [...new Set(visible.map((v) => v.r.setupId))]), columns: { id: true, name: true } }),
    loadRenewalContacts(visible.map((v) => v.r)),
  ]);
  const an = new Map(accounts.map((a) => [a.id, a.name]));
  const sn = new Map(setups.map((x) => [x.id, x.name]));
  return visible.map(({ r, canEdit }) => {
    const c = contacts.get(r.id);
    return { id: r.id, person: personOf(r), accountId: r.accountId, accountName: an.get(r.accountId) ?? "?", setupId: r.setupId, setupName: sn.get(r.setupId) ?? "?", end: r.actualEnd ?? r.plannedEnd, contact: c?.renewal?.name ?? null, orderContact: c?.order?.name ?? null, approach: c?.approach ?? null, canEdit };
  });
}

export async function buildContextText(actor: Actor, res: Resolved, mention?: string): Promise<string> {
  const lines: string[] = [`Angemeldet: ${actor.displayName} (Rollen: ${[...actor.roles].join(", ") || "keine"})`];
  if (res.ref.type === "GLOBAL") {
    // Einsortierung (Etappe 14): nur so kann das Modell einen eingefügten Text/E-Mail-Text einem bekannten Kunden zuordnen.
    const known = (await listVisibleAccounts(actor)).filter((a) => a.status !== "ARCHIVED").map((a) => a.name);
    if (known.length) lines.push(`Bekannte Kunden (nur exakt so vorschlagen, wenn einer davon gemeint ist – nie abwandeln oder neue Namen erfinden): ${known.join("; ")}`);
    // e53: Fragen zum Bestand – für im Gespräch genannte Kunden den Stand mitgeben
    if (mention) {
      // e96: genannte Kunden mit Kurzstand und Kundenbild (wie im Kundenkontext), höchstens zwei mit Kundenbild
      const { mentionedAccounts } = await import("./knowledge");
      const accs = mentionedAccounts((await listVisibleAccounts(actor)).filter((a) => a.status !== "ARCHIVED"), mention, 3);
      for (const [i, a] of accs.entries()) {
        lines.push(await accountBrief(actor, a.id, a.name));
        if (i < 2) {
          try {
            const { accountPicture, pictureText } = await import("@/modules/picture/service");
            lines.push(pictureText(await accountPicture(actor, a.id), 25));
          } catch {
            /* ohne Kundenbild */
          }
        }
      }
    }
  }
  // e57: Verve-Kolleg:innen (für „Jens“, „Pat“ in Vorschlägen an Vermittler)
  if (mention !== undefined) {
    // e96: der Assistent kennt den Bestand – alle Verve-Personen mit Rolle, Team und Einsatz, Kundenübersicht, Details zu Genannten
    const { assistantKnowledge } = await import("./knowledge");
    lines.push(await assistantKnowledge(actor, { text: mention, global: res.ref.type === "GLOBAL" }));
  } else {
    const team = await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")), columns: { displayName: true } });
    if (team.length) lines.push(`Verve-Kolleg:innen (keine Kundenpersonen): ${team.map((u) => u.displayName.replace(/\s*\(.*?\)\s*/g, " ").trim()).join("; ")}`);
  }
  // e53: eigene offene Aufgaben (für „was steht an?“)
  const today = todayIso();
  const [myWork, myActions] = await Promise.all([
    db.query.workItems.findMany({ where: and(eq(schema.workItems.workspaceId, actor.workspaceId), eq(schema.workItems.assigneeUserId, actor.userId), notInArray(schema.workItems.status, ["ERLEDIGT", "ABGELEHNT", "VERWORFEN"])), columns: { title: true, dueDate: true, priority: true }, limit: 30 }),
    db.query.actions.findMany({ where: and(eq(schema.actions.workspaceId, actor.workspaceId), eq(schema.actions.ownerUserId, actor.userId), inArray(schema.actions.status, ["ANGENOMMEN", "IN_ARBEIT"])), columns: { title: true, dueDate: true, priority: true }, limit: 30 }),
  ]);
  const mine = [...myWork, ...myActions].sort((x, y) => (x.dueDate ?? "9999").localeCompare(y.dueDate ?? "9999")).slice(0, 12);
  if (mine.length) lines.push(`Meine offenen Aufgaben (heute ${today}): ${mine.map((m) => `${m.title}${m.dueDate ? ` [fällig ${m.dueDate}${m.dueDate < today ? ", überfällig" : ""}]` : ""}${m.priority === "HOCH" ? " [hoch]" : ""}`).join("; ")}`);
  else lines.push(`Meine offenen Aufgaben: keine (heute ${today}).`);
  if (res.account) lines.push(`Kunde: ${res.account.name} (${res.account.orgType})`);
  if (res.ctx) {
    lines.push(`Projekt: ${res.ctx.setup.name} [${res.ctx.setup.status}]${res.ctx.setup.contextNote ? ` – ${res.ctx.setup.contextNote}` : ""}`);
    const [persons, fns, opps, signals, actions, oq] = await Promise.all([
      db.query.persons.findMany({ where: eq(schema.persons.accountId, res.ctx.account.id) }),
      db.query.personFunctions.findMany({}),
      db.query.opportunities.findMany({ where: eq(schema.opportunities.setupId, res.ctx.setup.id) }),
      db.query.signals.findMany({ where: eq(schema.signals.setupId, res.ctx.setup.id), orderBy: desc(schema.signals.createdAt), limit: 10 }),
      db.query.actions.findMany({ where: eq(schema.actions.setupId, res.ctx.setup.id), orderBy: desc(schema.actions.createdAt), limit: 10 }),
      db.query.openQuestions.findMany({ where: and(eq(schema.openQuestions.setupId, res.ctx.setup.id), eq(schema.openQuestions.status, "OFFEN")), limit: 10 }),
    ]);
    if (persons.length) lines.push(`Bekannte Personen: ${persons.map((p) => `${p.displayName}${fns.find((f) => f.personId === p.id && !f.validTo)?.functionTitle ? ` (${fns.find((f) => f.personId === p.id && !f.validTo)!.functionTitle})` : ""}`).join("; ")}`);
    if (opps.length) lines.push(`Chancen: ${opps.map((o) => `${o.title} [${o.status}${o.kind ? `, ${o.kind}` : ""}${o.horizon ? `, ${o.horizon}` : ""}]`).join("; ")}`);
    else lines.push("Chancen: noch keine – worauf läuft es hinaus?");
    if (signals.length) lines.push(`Letzte Beobachtungen: ${signals.map((s) => s.observation.slice(0, 160)).join(" | ")}`);
    if (actions.length) lines.push(`Aktionen: ${actions.map((a) => `${a.title} [${a.status}${a.dueDate ? `, bis ${a.dueDate}` : ""}]`).join("; ")}`);
    if (oq.length) lines.push(`Offene Fragen: ${oq.map((q) => q.question).join(" | ")}`);
  } else if (res.account) {
    const [setups, persons] = await Promise.all([db.query.projectSetups.findMany({ where: eq(schema.projectSetups.accountId, res.account.id) }), db.query.persons.findMany({ where: eq(schema.persons.accountId, res.account.id) })]);
    const visible = [];
    for (const s of setups) {
      const c = await loadSetupContext(actor, s.id);
      if (c && canViewSetup(actor, c)) visible.push(s.name);
    }
    if (visible.length) lines.push(`Projekte: ${visible.join("; ")}`);
    if (persons.length) lines.push(`Bekannte Personen: ${persons.map((p) => p.displayName).join("; ")}`);
  }
  if (mention !== undefined) {
    const engs = await findRunningEngagements(actor, res.account ? { accountId: res.account.id } : { mention }).catch(() => []);
    if (engs.length) {
      lines.push("Laufende Einsätze (Kunde und Projekt sind damit bekannt – nicht danach fragen):");
      for (const e of engs) lines.push(`- ${e.person} – Kunde ${e.accountName}, Projekt „${e.setupName}“, Ende ${e.end ?? "offen"}; Verlängerung fachlich über: ${e.contact ?? "offen"}; Bestellung/Vertrag über: ${e.orderContact ?? "offen"}; spricht an: ${e.approach ?? "offen"}`);
    }
  }
  // e91: das Kundenbild – alle KI-Funktionen mit Kundenbezug (Assistent, Strategiefaden, Chancen- und Buying-Center-
  // Berater, Schritt-Assistent, Formularvorschläge) bekommen dasselbe Gesamtbild mit Quelle und Alter je Aussage
  if (res.account) {
    try {
      const { accountPicture, pictureText } = await import("@/modules/picture/service");
      lines.push(pictureText(await accountPicture(actor, res.account.id), 40));
    } catch (e) {
      console.error("Kundenbild", (e as Error).message);
    }
  }
  return lines.join("\n");
}

/** e53: Kurzstand eines Kunden für Fragen zum Bestand – laufende Einsätze mit Ende, offene Chancen. */
async function accountBrief(actor: Actor, accountId: string, name: string): Promise<string> {
  const [engs, setups] = await Promise.all([findRunningEngagements(actor, { accountId }).catch(() => []), db.query.projectSetups.findMany({ where: eq(schema.projectSetups.accountId, accountId), columns: { id: true } })]);
  const opps = setups.length ? await db.query.opportunities.findMany({ where: and(inArray(schema.opportunities.setupId, setups.map((x) => x.id)), notInArray(schema.opportunities.status, ["BEENDET", "BEAUFTRAGT"])), columns: { title: true, status: true }, limit: 15 }) : [];
  const parts = [`Stand ${name}:`];
  parts.push(engs.length ? `laufende Einsätze ${engs.map((e) => `${e.person} (Ende ${e.end ?? "offen"})`).join(", ")}` : "keine laufenden Einsätze");
  parts.push(opps.length ? `offene Chancen ${opps.map((o) => `${o.title} [${o.status}]`).join(", ")}` : "keine offenen Chancen");
  return parts.join(" ");
}

export async function getThreadView(actor: Actor, rawContext: unknown) {
  const res = await resolveContext(actor, rawContext);
  const thread = await getOrCreateThread(actor, res.ref);
  const messages = await db.query.assistantMessages.findMany({ where: eq(schema.assistantMessages.threadId, thread.id), orderBy: asc(schema.assistantMessages.seq) });
  const [openPoints, missing] = await Promise.all([computeOpenPoints(actor, res), computeMissing(actor, res)]);
  const provider = getAIProvider().info();
  return {
    thread: { id: thread.id, title: thread.title, contextType: thread.contextType, contextId: thread.contextId, interviewMode: thread.interviewMode },
    context: { label: res.ctx ? `${res.account?.name} · ${res.ctx.setup.name}` : res.account ? res.account.name : "Allgemein", canWrite: res.canWrite },
    messages: messages.map((m) => ({ id: m.id, role: m.role, text: m.text, cards: m.cards as AssistantCard[], missing: m.missing as string[], createdAt: m.createdAt })),
    openPoints,
    missing,
    ai: { enabled: provider.enabled, description: provider.description },
  };
}

export const messageInput = z.object({ threadId: z.string().min(1), text: z.string().trim().min(1, "Bitte etwas schreiben.").max(8000) });

/**
 * Nachricht senden: Nutzertext speichern, Modell antworten lassen (gestreamt), Karten prüfen und speichern.
 * Ohne KI antwortet der Assistent mit den offenen Punkten und fehlenden Informationen – er schweigt nie.
 */
export async function sendMessage(actor: Actor, raw: unknown, deps: { provider?: AIProvider; onDelta?: (chunk: string) => void } = {}) {
  const parsed = messageInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues.map((i) => i.message).join("; "));
  const { threadId, text } = parsed.data;
  const thread = await requireThread(actor, threadId);
  if (thread.archivedAt) throw new TransitionError("Dieses Gespräch ist archiviert.");
  const res = await resolveContext(actor, { type: thread.contextType, id: thread.contextId ?? "" });
  const prior = await db.query.assistantMessages.findMany({ where: eq(schema.assistantMessages.threadId, threadId), orderBy: asc(schema.assistantMessages.seq) });
  await db.insert(schema.assistantMessages).values({ threadId, seq: prior.length + 1, role: "NUTZER", text });
  const history = [...prior.map((m) => ({ role: (m.role === "NUTZER" ? "NUTZER" : "ASSISTENT") as "NUTZER" | "ASSISTENT", text: m.text })), { role: "NUTZER" as const, text }];
  // Hilfe-Wissen (Etappe 25): Suche über die letzte und die vorletzte Nutzernachricht (Rückfragen wie „und wer darf das?“)
  const prevUser = [...prior].reverse().find((m) => m.role === "NUTZER")?.text ?? "";
  const [contextText, openPoints, missingNow, help] = await Promise.all([buildContextText(actor, res, [...prior.filter((m) => m.role === "NUTZER").map((m) => m.text), text].join("\n")), computeOpenPoints(actor, res), computeMissing(actor, res), buildHelpText(actor, text.split(/\s+/).length < 8 && prevUser ? `${text}\n${prevUser}` : text)]);
  const howTo = looksLikeHowTo(text) && help.sections.length > 0;
  const openPointsText = [...openPoints.map((p) => `- ${p.text}`), ...missingNow.map((m) => `- Fehlt: ${m}`)].join("\n");

  const provider = deps.provider ?? getAIProvider();
  const info = provider.info();
  let replyText = "";
  let cards: AssistantCard[] = [];
  let missing: string[] = [];
  let aiJobId: string | null = null;
  let executeIdx: number[] = [];

  if (info.enabled && provider.assistantReply) {
    const cfg = getConfig();
    const since = new Date();
    since.setHours(0, 0, 0, 0);
    const [cnt] = await db.select({ n: count() }).from(schema.aiJobs).where(and(eq(schema.aiJobs.workspaceId, actor.workspaceId), gte(schema.aiJobs.startedAt, since)));
    if (Number(cnt?.n ?? 0) >= cfg.AI_DAILY_JOB_LIMIT) throw new UsageLimitError(cfg.AI_DAILY_JOB_LIMIT);
    const taskOpts: TaskOptions = await resolveTaskOptions(actor.workspaceId, "ASSISTANT", info.id);
    const input: AssistantInput = { contextText, history, interviewMode: thread.interviewMode, openPoints: openPointsText, helpText: help.text };
    const inputText = JSON.stringify(input);
    const [job] = await db
      .insert(schema.aiJobs)
      .values({ workspaceId: actor.workspaceId, type: "ASSISTANT", actorUserId: actor.userId, setupId: res.ctx?.setup.id ?? null, provider: info.id, model: taskOpts.model ?? info.model, promptVersion: ASSISTANT_PROMPT_VERSION, inputHash: sha(inputText), inputChars: inputText.length, dedupeKey: sha(`assistant:${threadId}:${prior.length + 1}`) })
      .returning();
    aiJobId = job?.id ?? null;
    let full = "";
    let markerSeen = false;
    let carry = "";
    try {
      full = await provider.assistantReply(input, taskOpts, (chunk) => {
        if (markerSeen || !deps.onDelta) return;
        // Prosa streamen, aber den Marker (auch über Chunk-Grenzen) zurückhalten
        carry += chunk;
        const idx = carry.indexOf(ASSISTANT_CARDS_MARKER);
        if (idx >= 0) {
          deps.onDelta(carry.slice(0, idx));
          markerSeen = true;
          carry = "";
          return;
        }
        const keep = ASSISTANT_CARDS_MARKER.length - 1;
        if (carry.length > keep) {
          deps.onDelta(carry.slice(0, carry.length - keep));
          carry = carry.slice(carry.length - keep);
        }
      });
      if (!markerSeen && carry && deps.onDelta) deps.onDelta(carry);
      const parsedOut = splitReply(full);
      replyText = parsedOut.prose;
      const usage = provider.lastUsage?.() ?? null;
      const allowedText = `${history.map((h) => h.text).join("\n")}\n${contextText}`;
      // Karten je Element prüfen (ein fehlerhaftes Element verwirft nicht alle), fehlende Karten im JSON-Modus nachziehen
      let outcome = validateCards(parsedOut.json, allowedText);
      let secondStep = false;
      if (outcome.items.length === 0 && (parsedOut.json === null || outcome.invalid > 0 || /karte|vorschl|angelegt|erstellt|vorbereitet/i.test(replyText)) && provider.assistantCards) {
        try {
          const raw = await provider.assistantCards({ ...input, prose: replyText }, taskOpts);
          const second = validateCards(raw, allowedText);
          if (second.items.length > 0 || second.missing.length > 0) {
            outcome = second;
            secondStep = true;
          }
        } catch {
          /* zweiter Schritt fehlgeschlagen – unten wird es gesagt */
        }
      }
      await settleResourceKinds(actor.workspaceId, outcome.items);
      cards = outcome.items.map((item) => ({ id: randomUUID(), item, status: "NEU" as const }));
      missing = outcome.missing;
      executeIdx = outcome.execute;
      // e53: keine Meta-Hinweise mehr im Gespräch (verworfene Karten, zweiter Schritt) – das steht im KI-Protokoll
      if (cards.length === 0 && /\b(angelegt|erstellt|gespeichert|eingetragen)\b/i.test(replyText)) replyText = `${replyText}\n\nAchtung: Dabei ist nichts angelegt worden – schreib mir kurz, was genau ich anlegen soll (z. B. „lege Kunde X an“).`;
      if (job) await db.update(schema.aiJobs).set({ status: cards.length > 0 || parsedOut.json !== null || secondStep ? "ERFOLGREICH" : "FEHLER", itemCount: cards.length, rejectedCount: outcome.rejected + outcome.invalid, error: cards.length === 0 && parsedOut.json === null && !secondStep ? "Keine Karten" : null, tokensIn: usage?.tokensIn ?? null, tokensOut: usage?.tokensOut ?? null, model: usage?.model || job.model, finishedAt: new Date() }).where(eq(schema.aiJobs.id, job.id));
      if (!replyText.trim()) replyText = cards.length ? `Ich habe ${cards.length} Vorschläge abgeleitet.` : "Ich konnte daraus nichts Belastbares ableiten.";
    } catch (e) {
      const msg = (e instanceof Error ? e.message : "Anbieterfehler").slice(0, 300);
      if (job) await db.update(schema.aiJobs).set({ status: "ABGELEHNT", error: msg, finishedAt: new Date() }).where(eq(schema.aiJobs.id, job.id));
      replyText = howTo ? helpReply(help.sections, `Die KI ist gerade nicht erreichbar (${msg}); hier der passende Abschnitt aus der Hilfe.`) : fallbackReply(openPoints, missingNow, `Die KI ist gerade nicht erreichbar (${msg}).`);
      missing = missingNow;
      deps.onDelta?.(replyText);
    }
  } else {
    replyText = howTo ? helpReply(help.sections, "Die KI ist deaktiviert – hier der passende Abschnitt aus der Hilfe.") : fallbackReply(openPoints, missingNow, "Die KI ist deaktiviert; ich kann dir die offenen Punkte zeigen und sagen, was fehlt.");
    missing = howTo ? [] : missingNow;
    deps.onDelta?.(replyText);
  }
  // e53: Aufträge sofort ausführen – nur, was die Person in ihrer letzten Nachricht ausdrücklich verlangt hat
  let curThread = thread;
  const done: string[] = [];
  const failed: string[] = [];
  if (executeIdx.length) {
    const lastNorm = normalize(text);
    const chosen = executeIdx.map((i) => cards[i]!).filter((c) => c && EXECUTABLE.has(c.item.type) && (text.includes(c.item.evidenceQuote) || lastNorm.includes(normalize(c.item.evidenceQuote))));
    chosen.sort((a, b) => (EXEC_ORDER.indexOf(a.item.type) + 1 || 9) - (EXEC_ORDER.indexOf(b.item.type) + 1 || 9));
    let curRes = res;
    for (const c of chosen) {
      try {
        const r = await applyItem(actor, curThread, curRes, c.item);
        c.status = "UEBERNOMMEN";
        c.auto = true;
        c.resultType = r.type;
        c.resultId = r.id;
        c.note = r.note;
        done.push((r.note ?? "").replace(/\s\/[a-z][\w/#-]*$/i, ""));
        await recordAudit(db, actor, "assistant.card_applied", "ASSISTANT_CARD", c.id, { type: c.item.type, resultType: r.type, resultId: r.id, auftrag: true });
        if (r.rebind) {
          await db.update(schema.assistantThreads).set({ contextType: r.rebind.type, contextId: r.rebind.id, title: r.rebind.title, updatedAt: new Date() }).where(eq(schema.assistantThreads.id, threadId));
          curThread = await requireThread(actor, threadId);
          curRes = await resolveContext(actor, { type: curThread.contextType, id: curThread.contextId ?? "" });
        }
      } catch (e) {
        c.error = e instanceof Error ? e.message.slice(0, 300) : "Fehler";
        failed.push(c.error);
      }
    }
  }
  if (done.length || failed.length) {
    const head = [done.length ? `Erledigt: ${done.join(" ")}` : "", failed.length ? `Nicht geklappt: ${failed.join(" ")}` : ""].filter(Boolean).join("\n\n");
    // „Mach ich.“ o. Ä. ist nach der Erledigung überflüssig
    const rest = replyText.trim().replace(/^(mach ich|erledige ich|lege ich (gleich )?an|wird gemacht|gerne)[.!]?\s*/i, "");
    replyText = rest ? `${head}\n\n${rest}` : head;
  }
  const [saved] = await db.insert(schema.assistantMessages).values({ threadId, seq: prior.length + 2, role: "ASSISTENT", text: replyText, cards, missing, aiJobId }).returning();
  await db.update(schema.assistantThreads).set({ updatedAt: new Date() }).where(eq(schema.assistantThreads.id, threadId));
  return { message: saved!, cards, missing, thread: curThread !== thread ? { contextType: curThread.contextType, contextId: curThread.contextId, title: curThread.title } : null };
}

/** Ohne KI: Bedienfragen direkt mit dem passenden Hilfe-Abschnitt beantworten (wörtlich, nichts dazuerfunden). */
function helpReply(sections: HelpSection[], head: string): string {
  const [first, ...rest] = sections;
  const parts = [head, `${first!.title} – Wo: ${first!.where}`, first!.body];
  if (rest.length) parts.push(`Siehe auch: ${rest.map((r) => r.title).join(" · ")} (Seite „Hilfe“).`);
  return parts.join("\n\n");
}

function fallbackReply(openPoints: OpenPoint[], missing: string[], head: string): string {
  const parts = [head];
  if (openPoints.length) parts.push(`Offene Punkte: ${openPoints.slice(0, 4).map((p) => p.text).join(" · ")}`);
  if (missing.length) parts.push(`Damit ich Vorschläge machen kann, fehlt mir: ${missing[0]}`);
  return parts.join("\n\n");
}

/** Antwort in Prosa und Karten-JSON trennen – tolerant gegenüber Markervarianten, Codezäunen und fehlendem Marker. */
export function splitReply(full: string): { prose: string; json: unknown | null } {
  const markerRe = /^[ \t]*`{0,3}[ \t]*={2,}\s*KARTEN\s*={2,}[ \t]*`{0,3}[ \t]*$|^\s*KARTEN\s*:\s*$/im;
  const m = markerRe.exec(full);
  let prose: string;
  let rest: string;
  if (m) {
    prose = full.slice(0, m.index).trim();
    rest = full.slice(m.index + m[0].length).trim();
  } else {
    // Kein Marker: JSON-Objekt mit "items" im Text suchen (typisch am Ende, ggf. in einem Codezaun)
    const idx = full.search(/\{\s*"items"\s*:/);
    if (idx < 0) return { prose: full.replace(/```(?:json)?\s*```/g, "").trim(), json: null };
    prose = full.slice(0, idx).replace(/```(?:json)?\s*$/, "").trim();
    rest = full.slice(idx).trim();
  }
  try {
    return { prose, json: parseJsonLoose(rest) };
  } catch {
    return { prose, json: null };
  }
}

/** Karten einzeln prüfen: Schema je Element, Textstelle im erlaubten Text. */
export function validateCards(json: unknown, allowedText: string): { items: AssistantItem[]; missing: string[]; rejected: number; invalid: number; execute: number[] } {
  if (!json || typeof json !== "object") return { items: [], missing: [], rejected: 0, invalid: 0, execute: [] };
  const obj = json as { items?: unknown; missing?: unknown; execute?: unknown };
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const wanted = new Set(Array.isArray(obj.execute) ? obj.execute.filter((x): x is number => typeof x === "number" && Number.isInteger(x)) : []);
  const norm = normalize(allowedText);
  const items: AssistantItem[] = [];
  const execute: number[] = [];
  let rejected = 0;
  let invalid = 0;
  rawItems.slice(0, 40).forEach((raw, idx) => {
    const r = assistantItemSchema.safeParse(raw);
    if (!r.success) {
      invalid++;
      return;
    }
    const q = r.data.evidenceQuote;
    if (allowedText.includes(q) || norm.includes(normalize(q))) {
      if (wanted.has(idx)) execute.push(items.length);
      items.push(r.data);
    } else rejected++;
  });
  const missing = Array.isArray(obj.missing) ? obj.missing.filter((x): x is string => typeof x === "string" && x.trim().length >= 3).map((x) => x.trim().slice(0, 300)).slice(0, 8) : [];
  return { items: items.slice(0, 30), missing, rejected, invalid, execute: execute.filter((i) => i < 30) };
}

/**
 * e96: Wer unter den Verve-Zugängen steht, ist intern – unabhängig davon, was das Modell schätzt. Damit wird eine
 * interne Kollegin nie als Freelancer angelegt (und umgekehrt kein Freelancer als intern, wenn der Name keinem Zugang gehört).
 */
export async function settleResourceKinds(workspaceId: string, items: AssistantItem[]): Promise<void> {
  for (const it of items) {
    if (it.type === "BESETZUNG" && it.personName) {
      if (await matchColleague(workspaceId, it.personName)) it.resourceKind = "INTERN";
    }
    if (it.type === "VERMITTLER_ANFRAGE") {
      for (const c of it.candidates) if (c.name && (await matchColleague(workspaceId, c.name))) c.resourceKind = "INTERN";
    }
  }
}

/** e53: Diese Kartenarten führt der Assistent bei einem ausdrücklichen Auftrag sofort aus. */
const EXECUTABLE = new Set(["VERMITTLER_ANFRAGE", "KUNDE", "EINSORTIERUNG", "SETUP", "PERSON", "CHANCE", "BESETZUNG", "VORGANG", "ANSPRECHPARTNER", "SIGNAL", "EINSATZ_VERLAENGERN"]);
const EXEC_ORDER = ["VERMITTLER_ANFRAGE", "KUNDE", "EINSORTIERUNG", "SETUP"];

// ---------------------------------------------------------------------------
// Karten übernehmen / verwerfen
// ---------------------------------------------------------------------------

export const cardDecisionInput = z.object({ threadId: z.string().min(1), messageId: z.string().min(1), cardId: z.string().min(1), decision: z.enum(["UEBERNEHMEN", "VERWERFEN"]) });

/** Dialog als Quelle führen (einmal je Gespräch anlegen, danach Text aktualisieren). */
async function ensureThreadSource(tx: Tx, actor: Actor, thread: typeof schema.assistantThreads.$inferSelect, setupId: string | null) {
  const msgs = await tx.query.assistantMessages.findMany({ where: eq(schema.assistantMessages.threadId, thread.id), orderBy: asc(schema.assistantMessages.seq) });
  const body = msgs.map((m) => `${m.role === "NUTZER" ? "Ich" : "Assistent"}: ${m.text}`).join("\n\n");
  if (thread.sourceId) {
    const src = await tx.query.sources.findFirst({ where: eq(schema.sources.id, thread.sourceId) });
    if (src) {
      const versions = await tx.query.sourceVersions.findMany({ where: eq(schema.sourceVersions.sourceId, src.id) });
      await tx.update(schema.sources).set({ body, setupId: src.setupId ?? setupId, accessClass: src.setupId || !setupId ? src.accessClass : "SETUP" }).where(eq(schema.sources.id, src.id));
      await tx.insert(schema.sourceVersions).values({ sourceId: src.id, versionNo: versions.length + 1, body, contentHash: sha(body) });
      return src.id;
    }
  }
  const [src] = await tx
    .insert(schema.sources)
    .values({ workspaceId: actor.workspaceId, setupId, type: "INTERVIEW", title: `Assistent-Dialog ${new Date().toLocaleDateString("de-DE")}`, body, origin: "Assistent", sourceTime: new Date(), ownerUserId: actor.userId, accessClass: setupId ? "SETUP" : "PERSOENLICH" })
    .returning();
  if (!src) throw new Error("Quelle");
  await tx.insert(schema.sourceVersions).values({ sourceId: src.id, versionNo: 1, body, contentHash: sha(body) });
  await tx.update(schema.assistantThreads).set({ sourceId: src.id }).where(eq(schema.assistantThreads.id, thread.id));
  return src.id;
}

export async function decideCard(actor: Actor, raw: unknown) {
  const parsed = cardDecisionInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues.map((i) => i.message).join("; "));
  const { threadId, messageId, cardId, decision } = parsed.data;
  const thread = await requireThread(actor, threadId);
  const msg = await db.query.assistantMessages.findFirst({ where: and(eq(schema.assistantMessages.id, messageId), eq(schema.assistantMessages.threadId, threadId)) });
  if (!msg) throw new NotFoundError("Nachricht");
  const cards = (msg.cards as AssistantCard[]).map((c) => ({ ...c }));
  const card = cards.find((c) => c.id === cardId);
  if (!card) throw new NotFoundError("Karte");
  if (card.status !== "NEU") throw new TransitionError("Diese Karte wurde bereits entschieden.");

  if (decision === "VERWERFEN") {
    card.status = "VERWORFEN";
    await db.transaction(async (tx) => {
      await tx.update(schema.assistantMessages).set({ cards }).where(eq(schema.assistantMessages.id, messageId));
      await recordAudit(tx, actor, "assistant.card_discarded", "ASSISTANT_CARD", cardId, { type: card.item.type });
    });
    return { card, thread };
  }

  const res = await resolveContext(actor, { type: thread.contextType, id: thread.contextId ?? "" });
  const result = await applyItem(actor, thread, res, card.item);
  card.status = "UEBERNOMMEN";
  card.resultType = result.type;
  card.resultId = result.id;
  card.note = result.note;
  await db.transaction(async (tx) => {
    await tx.update(schema.assistantMessages).set({ cards }).where(eq(schema.assistantMessages.id, messageId));
    if (result.rebind) await tx.update(schema.assistantThreads).set({ contextType: result.rebind.type, contextId: result.rebind.id, title: result.rebind.title, updatedAt: new Date() }).where(eq(schema.assistantThreads.id, threadId));
    await recordAudit(tx, actor, "assistant.card_applied", "ASSISTANT_CARD", cardId, { type: card.item.type, resultType: result.type, resultId: result.id });
  });
  return { card, thread: await requireThread(actor, threadId) };
}

/** Chance eines Projekts nach Titel finden (unscharf) – für das Wofür der Karten. */
async function matchOpportunity(setupId: string, purpose: string) {
  const opps = await db.query.opportunities.findMany({ where: eq(schema.opportunities.setupId, setupId) });
  const q = purpose.trim().toLowerCase();
  if (!q) return null;
  return opps.find((o) => o.title.toLowerCase() === q) ?? opps.find((o) => o.title.toLowerCase().includes(q) || q.includes(o.title.toLowerCase())) ?? null;
}

export type ApplyResult = { type: string; id: string; note?: string; rebind?: { type: "SETUP" | "ACCOUNT"; id: string; title: string } };

async function applyItem(actor: Actor, thread: typeof schema.assistantThreads.$inferSelect, res: Resolved, item: AssistantItem): Promise<ApplyResult> {
  return applyCard(actor, res, item, { origin: "Assistent-Dialog", sourceFor: (setupId) => db.transaction(async (tx) => ensureThreadSource(tx, actor, thread, setupId)) });
}

/** Umgebung einer Kartenübernahme: Herkunft (Text) und Quelle (Beleg) – Assistent-Dialog oder Eingangs-Auswertung. */
export type CardEnv = {
  origin: string;
  sourceFor: (setupId: string | null) => Promise<string>;
  /** Eingangs-Auswertung: die Karte IST schon der Vorschlag – Aktion/Frage/Kontakt werden direkt angelegt statt erneut vorgeschlagen. */
  intake?: boolean;
  /** Fälligkeit (JJJJ-MM-TT) für AKTION aus der Eingangs-Auswertung */
  dueDate?: string;
  /** Wofür: bereits aufgelöste Chance (Kürzel) */
  opportunityId?: string | null;
};

const orgKey = (n: string) => n.toLowerCase().replace(/\b(gmbh|ag|se|kg|co|mbh|ug|e\.?v|inc|ltd|group|gruppe|holding|deutschland)\b\.?/g, " ").replace(/[^a-z0-9äöüß]+/g, "");

/** Verve-Kolleg:in per Namen – voller Name, sonst eindeutiger Vorname bzw. Vornamensanfang („Pat“ → „Patriot …“). */
async function matchColleague(workspaceId: string, name: string) {
  const full = await matchUserByName(workspaceId, name);
  if (full) return full;
  const q = name.toLowerCase().replace(/\(.*?\)/g, "").trim();
  if (q.length < 3 || q.includes(" ")) return null;
  const users = await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true, displayName: true } });
  const hit = users.filter((u) => (u.displayName.toLowerCase().split(/\s+/)[0] ?? "").startsWith(q));
  return hit.length === 1 ? hit[0]! : null;
}

/**
 * e57: Vermittler-Anfrage (Hays, Gulp …). Der Vermittler ist der Kunde (Kundenart VERMITTLER, Projekt „Anfragen“);
 * je vorgeschlagener Person entsteht eine eigene Chance mit Position und Kandidatur – das ist später je ein Lead in
 * Moco (übertragen erst ab „Profil/Angebot verschickt“). Ohne Personen entsteht eine Chance mit offener Position.
 */
async function applyIntermediaryRequest(actor: Actor, res: Resolved, item: Extract<AssistantItem, { type: "VERMITTLER_ANFRAGE" }>, env: CardEnv): Promise<ApplyResult> {
  const { isSalesOpsOnly } = await import("@/modules/identity/actor");
  const iso = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
  // 1) Vermittler als Kunde (bestehend oder neu)
  const known = (await listVisibleAccounts(actor)).find((a) => orgKey(a.name) === orgKey(item.intermediaryName) && orgKey(item.intermediaryName).length >= 3) ?? (res.account && orgKey(res.account.name) === orgKey(item.intermediaryName) ? res.account : undefined);
  let account = known ? await getAccount(actor, known.id) : null;
  if (!account) {
    if (!canCreateAccount(actor)) throw new ForbiddenError("Kunden legen BD, Principal, Geschäftsführung oder Sales Operations an.");
    account = await createAccount(actor, { name: item.intermediaryName, orgType: "SONSTIGE", responsibleBdUserId: isSalesOpsOnly(actor) ? null : actor.userId });
  }
  if (account.accountKind !== "VERMITTLER") await db.update(schema.accounts).set({ accountKind: "VERMITTLER", updatedAt: new Date() }).where(eq(schema.accounts.id, account.id));
  // 2) Projekt „Anfragen“
  const setups = await db.query.projectSetups.findMany({ where: eq(schema.projectSetups.accountId, account.id) });
  let setupRow = setups.find((x) => x.status !== "ARCHIVIERT" && x.name.toLowerCase() === "anfragen") ?? null;
  if (!setupRow) {
    const ceo = await db.query.roleAssignments.findFirst({ where: and(eq(schema.roleAssignments.workspaceId, actor.workspaceId), eq(schema.roleAssignments.role, "CEO")) });
    const bd = isSalesOpsOnly(actor) ? account.responsibleBdUserId ?? ceo?.userId ?? null : actor.userId;
    setupRow = await createSetup(actor, { accountId: account.id, name: "Anfragen", contextNote: `Anfragen von ${account.name} (Vermittler) – je vorgeschlagener Person eine Chance.`, bdUserId: bd, creatorContribution: "ANKER_KONTEXT" });
  }
  const ctx = await loadSetupContext(actor, setupRow.id);
  if (!ctx || !canEditSetup(actor, ctx)) throw new ForbiddenError(`Das Projekt „Anfragen“ bei ${account.name} darfst du nicht bearbeiten.`);
  await env.sourceFor(ctx.setup.id).catch(() => null);
  const notes: string[] = [];
  // 3) Ansprechpartner beim Vermittler
  if (item.contactName.trim().length >= 3) {
    const persons = await db.query.persons.findMany({ where: eq(schema.persons.accountId, account.id), columns: { id: true, displayName: true } });
    if (!persons.some((p) => p.displayName.toLowerCase() === item.contactName.trim().toLowerCase())) {
      const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item.contactEmail.trim()) ? item.contactEmail.trim() : "";
      await createPerson(actor, { accountId: account.id, displayName: item.contactName.trim(), functionTitle: item.contactFunction, knownResponsibility: "", email, phone: item.contactPhone.trim().slice(0, 50), setupId: ctx.setup.id, accessClass: "ACCOUNT_TEAM" });
      notes.push(`Ansprechpartner ${item.contactName.trim()} angelegt.`);
    }
  }
  // 4) je Person eine Chance mit Position und Kandidatur
  const description = [item.endCustomer ? `Endkunde laut ${account.name}: ${item.endCustomer}` : "", item.durationHint ? `Laufzeit: ${item.durationHint}` : "", item.tasks].filter(Boolean).join("\n").slice(0, 4000) || item.evidenceQuote;
  const posBase = { title: item.title.slice(0, 200), tasks: item.tasks, mustHave: item.mustHave, niceToHave: item.niceToHave, location: item.location, language: item.language, desiredStart: iso(item.desiredStart), plannedEnd: iso(item.plannedEnd), endOpen: "false", scopeAmount: item.scopeAmount ?? "", scopeUnit: item.scopeUnit, internalNotes: `Vermittler-Anfrage ${account.name} (${env.origin}).` };
  const people = item.candidates.length ? item.candidates : [null];
  const created: string[] = [];
  let firstOpp: string | null = null;
  for (const c of people) {
    const intern = c?.resourceKind === "INTERN";
    const user = c && intern ? await matchColleague(actor.workspaceId, c.name) : null;
    let freelancerId: string | null = null;
    if (c && !intern) {
      const { findSameFreelancer } = await import("@/modules/staffing/dedupe");
      const { createFreelancer } = await import("@/modules/staffing/service");
      freelancerId = (await findSameFreelancer(db, actor.workspaceId, { name: c.name }))?.id ?? (await createFreelancer(actor, { displayName: c.name, availabilitySource: `Vermittler-Anfrage ${account.name}` })).id;
    }
    const who = user?.displayName ?? (c ? c.name : "");
    const opp = await createOpportunity(actor, { setupId: ctx.setup.id, title: `${item.title}${who ? ` – ${who.replace(/\s*\(.*?\)/g, "")}` : ""}`.slice(0, 300), needDescription: description, trigger: env.origin, kind: intern ? "VERVE_EXPERTE" : "FREELANCER_EXPERTE", roleName: item.title.slice(0, 200), headcount: 1, horizon: iso(item.desiredStart).slice(0, 7), anticipated: false });
    firstOpp ??= opp.id;
    const sent = c?.status === "VORGESTELLT";
    await db.update(schema.opportunities).set({ endCustomerNote: item.endCustomer || null, ...(sent ? { status: "PROFIL_ANGEBOT_VORGESTELLT" as const } : {}), updatedAt: new Date() }).where(eq(schema.opportunities.id, opp.id));
    const pos = await createPosition(actor, opp.id, { ...posBase, resourceKind: intern ? "INTERN" : "FREELANCER" });
    if (!openReadiness(pos).length) await changePositionStatus(actor, pos.id, { version: pos.version, status: "OFFEN" });
    if (c && (user || freelancerId)) {
      const [cand] = await db.insert(schema.candidacies).values({ workspaceId: actor.workspaceId, positionId: pos.id, freelancerId, internalUserId: user?.id ?? null, handlerUserId: actor.userId, createdBy: actor.userId, status: sent ? "VORGESTELLT" : "VORGESCHLAGEN", vkRate: /^\d+([.,]\d{1,2})?$/.test(c.rate.trim()) ? c.rate.trim().replace(",", ".") : null, rateUnit: c.rateUnit === "STUNDE" ? "STUNDE" : "TAG", notes: c.note || null }).returning();
      await db.insert(schema.candidacyEvents).values({ workspaceId: actor.workspaceId, candidacyId: cand!.id, kind: "STATUS", toStatus: cand!.status, createdBy: actor.userId });
      created.push(`${who}${sent ? " (Profil verschickt)" : ""}${c.rate ? `, ${c.rate} €/${c.rateUnit === "STUNDE" ? "Std." : "Tag"}` : ""}`);
    } else if (c) {
      created.push(`${c.name} (nicht eindeutig unter den Kolleg:innen – bitte an der Position wählen)`);
    }
    await recordAudit(db, actor, "intermediary.request", "OPPORTUNITY", opp.id, { vermittler: account.name, person: who || null });
  }
  // 5) Rückmeldefrist als Aufgabe
  const due = iso(item.replyBy);
  if (due && due >= todayIso()) {
    await createAction(actor, { setupId: ctx.setup.id, title: `Rückmeldung an ${account.name}: ${item.title}`.slice(0, 300), ownerUserId: actor.userId, dueDate: due, priority: "HOCH", opportunityId: firstOpp ?? "", agreedInConversation: true });
    notes.push(`Rückmeldung bis ${due.split("-").reverse().join(".")} als Aufgabe.`);
  }
  const head = created.length ? `${created.length === 1 ? "Eine Chance" : `${created.length} Chancen`} bei ${account.name} (Vermittler) angelegt: ${created.join("; ")}.` : `Chance „${item.title}“ bei ${account.name} (Vermittler) mit offener Position angelegt.`;
  return { type: "OPPORTUNITY", id: firstOpp!, note: [head, ...notes].join(" "), rebind: { type: "SETUP", id: ctx.setup.id, title: "Assistent · Projekt" } };
}

/**
 * e56: Karten, die ein Projekt brauchen, im Kundenkontext ohne Rückfrage zuordnen – das zuletzt bearbeitete Projekt, das
 * die Person bearbeiten darf, sonst ein neues „Allgemein“.
 */
async function ensureSetupContext(actor: Actor, res0: Resolved, origin: string): Promise<{ res: Resolved; note: string }> {
  let res = res0;
  let autoSetupNote = "";
  if (!res.ctx && res.account) {
    const setups = (await db.query.projectSetups.findMany({ where: eq(schema.projectSetups.accountId, res.account.id), orderBy: desc(schema.projectSetups.updatedAt) })).filter((x) => x.status !== "ARCHIVIERT");
    let chosen: SetupContext | null = null;
    for (const x of setups) {
      const c = await loadSetupContext(actor, x.id);
      if (c && canEditSetup(actor, c)) {
        chosen = c;
        break;
      }
    }
    if (!chosen && canCreateSetup(actor, res.account)) {
      const created = await createSetup(actor, { accountId: res.account.id, name: "Allgemein", contextNote: `Angelegt aus ${origin}.`, bdUserId: hasRole(actor, "BD") ? actor.userId : null, creatorContribution: "ANKER_KONTEXT" });
      chosen = await loadSetupContext(actor, created.id);
    }
    if (chosen) {
      res = { ...res, ctx: chosen };
      autoSetupNote = ` (Projekt „${chosen.setup.name}“)`;
    }
  }
  return { res, note: autoSetupNote };
}

const NEEDS_SETUP = new Set(["SIGNAL", "BESETZUNG", "CHANCE", "AKTION", "KONTAKT", "FRAGE"]);

/** Eine Karte übernehmen (Assistent und Eingangs-Auswertung teilen sich diese Logik). */
export async function applyCard(actor: Actor, res0: Resolved, item: AssistantItem, env: CardEnv): Promise<ApplyResult> {
  // e58: Chance zu einem laufenden Einsatz (mögliche Verlängerung) – immer im Projekt dieses Einsatzes
  if (item.type === "CHANCE" && item.engagementPerson.trim()) {
    const found = await findRunningEngagements(actor, { accountId: res0.account?.id ?? null, personName: item.engagementPerson });
    const pool = found.length ? found : await findRunningEngagements(actor, { personName: item.engagementPerson });
    if (new Set(pool.map((f) => f.accountId)).size === 1) {
      const f = [...pool].sort((x, y) => (y.end ?? "").localeCompare(x.end ?? ""))[0]!;
      const ctx = await loadSetupContext(actor, f.setupId);
      if (!ctx || !canEditSetup(actor, ctx)) throw new ForbiddenError(`Im Projekt „${f.setupName}“ bei ${f.accountName} darfst du keine Chancen anlegen – bitte den zuständigen BD.`);
      const e = await db.query.engagements.findFirst({ where: eq(schema.engagements.id, f.id), columns: { freelancerId: true } });
      const chance = { ...item, kind: e?.freelancerId ? ("FREELANCER_EXPERTE" as const) : ("VERVE_EXPERTE" as const), headcount: 1, positions: [] };
      const r = await applyCardInner(actor, { ref: { type: "SETUP", id: ctx.setup.id }, ctx, account: ctx.account, canWrite: true }, chance, env);
      return { ...r, note: `Chance „${item.title}“ für ${f.person} bei ${f.accountName} im Projekt „${f.setupName}“ angelegt${f.end ? ` (Einsatz läuft bis ${f.end.split("-").reverse().join(".")})` : ""}. /chancen/${r.id}`, rebind: { type: "SETUP", id: ctx.setup.id, title: "Assistent · Projekt" } };
    }
  }
  if (!res0.ctx && res0.account && NEEDS_SETUP.has(item.type)) {
    const { res, note } = await ensureSetupContext(actor, res0, env.origin);
    const r = await applyCardInner(actor, res, item, env);
    const withNote = note && r.note ? { ...r, note: r.note.replace(/^([^.]*)\./, `$1${note}.`) } : r;
    // Gespräch hängt danach am Projekt – Folgekarten brauchen dann nichts mehr aufzulösen
    return res.ctx && !withNote.rebind ? { ...withNote, rebind: { type: "SETUP", id: res.ctx.setup.id, title: "Assistent · Projekt" } } : withNote;
  }
  return applyCardInner(actor, res0, item, env);
}

async function applyCardInner(actor: Actor, res: Resolved, item: AssistantItem, env: CardEnv): Promise<ApplyResult> {
  const origin = env.origin;
  if (item.type === "KUNDE") {
    if (!canCreateAccount(actor)) throw new ForbiddenError("Kunden legen BD, Principal, Geschäftsführung oder Sales Operations an.");
    // e53: Dublettencheck – gibt es den Kunden schon (Schreibweise, Rechtsform egal), wird er weiterverwendet
    const key = (n: string) => n.toLowerCase().replace(/\b(gmbh|ag|se|kg|co|mbh|ug|e\.?v|inc|ltd|group|gruppe)\b\.?/g, " ").replace(/[^a-z0-9äöüß]+/g, "");
    const existing = (await listVisibleAccounts(actor)).find((a) => key(a.name) === key(item.name) && key(item.name).length >= 3);
    const account = existing ?? (await createAccount(actor, { name: item.name, orgType: item.orgType, responsibleBdUserId: hasRole(actor, "BD") ? actor.userId : null }));
    if (existing) {
      const setups = await db.query.projectSetups.findMany({ where: eq(schema.projectSetups.accountId, existing.id) });
      const same = setups.find((x) => x.name.toLowerCase() === item.setupName.toLowerCase()) ?? (setups.length === 1 ? setups[0] : undefined);
      if (same) return { type: "SETUP", id: same.id, note: `Kunde „${existing.name}“ gibt es schon – das Gespräch gehört jetzt zu „${existing.name} · ${same.name}“.`, rebind: { type: "SETUP", id: same.id, title: "Assistent · Projekt" } };
    }
    const setup = await createSetup(actor, { accountId: account.id, name: item.setupName, contextNote: item.contextNote || `Angelegt aus ${origin}.`, bdUserId: hasRole(actor, "BD") ? actor.userId : null, creatorContribution: "ANKER_KONTEXT" });
    await env.sourceFor(setup.id);
    return { type: "SETUP", id: setup.id, note: existing ? `Kunde „${account.name}“ gibt es schon; Projekt „${setup.name}“ dort angelegt.` : `Kunde „${account.name}“ mit Projekt „${setup.name}“ angelegt.`, rebind: { type: "SETUP", id: setup.id, title: "Assistent · Projekt" } };
  }
  if (item.type === "SETUP") {
    if (!res.account) throw new ValidationError("Für ein Projekt fehlt der Kunde – sag mir zuerst, um welche Organisation es geht.");
    const setup = await createSetup(actor, { accountId: res.account.id, name: item.name, contextNote: item.contextNote || `Angelegt aus ${origin}.`, bdUserId: hasRole(actor, "BD") ? actor.userId : null, creatorContribution: "ANKER_KONTEXT" });
    await env.sourceFor(setup.id);
    return { type: "SETUP", id: setup.id, note: `Projekt „${setup.name}“ angelegt; das Gespräch gehört jetzt zu diesem Projekt.`, rebind: { type: "SETUP", id: setup.id, title: "Assistent · Projekt" } };
  }
  if (item.type === "PERSON") {
    if (!res.account) throw new ValidationError("Für eine Person fehlt der Kunde – lege zuerst den Kunden an (Karte „Kunde“).");
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item.email.trim()) ? item.email.trim() : "";
    const person = await createPerson(actor, { accountId: res.account.id, displayName: item.displayName, functionTitle: item.functionTitle, knownResponsibility: item.knownResponsibility, email, phone: item.phone.trim().slice(0, 50), setupId: res.ctx?.setup.id ?? "", accessClass: "ACCOUNT_TEAM" });
    let note = `Person „${person.displayName}“ angelegt.`;
    if (res.ctx && (item.decisionRole || item.stance !== "UNBEKANNT" || item.influence !== "UNBEKANNT")) {
      const sourceId = await env.sourceFor(res.ctx!.setup.id);
      await upsertAssessment(actor, { personId: person.id, setupId: res.ctx.setup.id, decisionRole: item.decisionRole ?? "", stance: item.stance, influence: item.influence, note: item.assessmentNote, sourceId, confirm: false });
      note += " Einschätzung als Hypothese gespeichert.";
    }
    return { type: "PERSON", id: person.id, note };
  }
  if (item.type === "ACCOUNTZIEL") {
    if (!res.account) throw new ValidationError("Für ein Accountziel fehlt der Kunde – öffne den Assistenten auf der Kundenseite.");
    if (!hasRole(actor, "PRINCIPAL") && !hasRole(actor, "CEO")) throw new ForbiddenError("Accountziele legen Principal oder CEO an.");
    const goal = await createAccountGoal(actor, { accountId: res.account.id, title: item.title, desiredOutcome: item.desiredOutcome, roleFamily: item.roleFamily ?? "", targetHeadcount: item.targetHeadcount ?? undefined, horizon: item.horizon, successCriterion: item.successCriterion });
    return { type: "GOAL", id: goal.id, note: `Accountziel „${goal.title}“ als Entwurf angelegt – zur Abstimmung mit dem CEO bereit (Ziele → „${goal.title}“).` };
  }
  if (item.type === "ANSPRECHPARTNER") {
    // Rechte hängen am Einsatz (BD-Kontext, Sales Operations, Betreuung, CEO) – nicht am Gesprächskontext
    const found = await findRunningEngagements(actor, { accountId: res.account?.id ?? null, personName: item.engagementPerson });
    if (!found.length) throw new ValidationError(`Kein laufender Einsatz von „${item.engagementPerson}“ gefunden${res.account ? ` bei ${res.account.name}` : ""}.`);
    const accountsHit = new Set(found.map((f) => f.accountId));
    if (accountsHit.size > 1) throw new ValidationError(`„${item.engagementPerson}“ hat laufende Einsätze bei mehreren Kunden (${[...new Set(found.map((f) => f.accountName))].join(", ")}) – bitte sag, welcher gemeint ist, oder trage es am Einsatz ein.`);
    const editable = found.filter((f) => f.canEdit);
    if (!editable.length) throw new ForbiddenError("Die Ansprechpartner dieses Einsatzes pflegen BD, Principal am Kunden, Sales Operations, die Betreuung oder die Geschäftsführung.");
    const { ensureContactPerson, setEngagementContacts, approachLabel } = await import("@/modules/engagements/contacts");
    const before = await db.query.persons.findMany({ where: eq(schema.persons.accountId, editable[0]!.accountId), columns: { id: true } });
    const personId = await ensureContactPerson(actor, editable[0]!.accountId, item.contactName, item.email, item.functionTitle);
    const created = !before.some((p) => p.id === personId);
    for (const f of editable) {
      const e = (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, f.id) }))!;
      await setEngagementContacts(actor, f.id, {
        renewalContactPersonId: item.role === "FACHLICH" ? personId : e.renewalContactPersonId ?? "",
        orderContactPersonId: item.role === "BESTELLUNG" ? personId : e.orderContactPersonId ?? "",
        renewalApproach: item.approach || e.renewalApproach || "",
      });
    }
    await env.sourceFor(editable[0]!.setupId).catch(() => null);
    const f = editable[0]!;
    return { type: "ENGAGEMENT", id: f.id, note: `${item.contactName} ${created ? `bei ${f.accountName} neu angelegt und ` : ""}als Ansprechpartner (${item.role === "FACHLICH" ? "fachlich" : "Bestellung/Vertrag"}) für die Verlängerung von ${f.person} eingetragen – ${f.accountName}, Projekt „${f.setupName}“${item.approach ? `; spricht an: ${approachLabel[item.approach]}` : ""}${editable.length > 1 ? ` (${editable.length} Einsätze)` : ""}. /einsaetze/${f.id}#ansprechpartner` };
  }
  if (item.type === "VERMITTLER_ANFRAGE") return applyIntermediaryRequest(actor, res, item, env);
  // e56: Verlängerung eines laufenden Einsatzes – Signal am Einsatz (Sales Ops und Backoffice setzen um), keine Chance
  if (item.type === "EINSATZ_VERLAENGERN") {
    const found = await findRunningEngagements(actor, { accountId: res.account?.id ?? null, personName: item.engagementPerson });
    const pool = found.length ? found : res.account ? await findRunningEngagements(actor, { personName: item.engagementPerson }) : [];
    if (!pool.length) throw new ValidationError(`Kein laufender Einsatz von „${item.engagementPerson}“ gefunden${res.account ? ` bei ${res.account.name}` : ""}.`);
    if (new Set(pool.map((f) => f.accountId)).size > 1) throw new ValidationError(`„${item.engagementPerson}“ hat laufende Einsätze bei mehreren Kunden (${[...new Set(pool.map((f) => f.accountName))].join(", ")}) – bitte sag, welcher gemeint ist.`);
    const f = [...pool].sort((x, y) => (y.end ?? "").localeCompare(x.end ?? ""))[0]!;
    const wishEnd = /^\d{4}-\d{2}-\d{2}$/.test(item.wishEnd) ? item.wishEnd : parseDueHint(item.endHint || item.wishEnd) ?? "";
    const { signalRenewal } = await import("@/modules/engagements/care");
    const followUp = /^\d{4}-\d{2}-\d{2}$/.test(item.followUp) ? item.followUp : parseRelativeDue(item.followUpHint) ?? parseDueHint(item.followUpHint) ?? "";
    await signalRenewal(actor, f.id, { signal: item.signal, wishEnd, note: item.note, followUp });
    const de = (d: string) => d.split("-").reverse().join(".");
    if (item.signal === "MOEGLICH") return { type: "ENGAGEMENT", id: f.id, note: `Am Einsatz von ${f.person} bei ${f.accountName} vermerkt: Verlängerung möglich${wishEnd ? ` bis ${de(wishEnd)}` : ""}, noch kein Angebot${followUp ? ` – Wiedervorlage ${de(followUp)}` : ""}. Steht in der Zeitleiste; Sales Operations wird erst mit „Jetzt umsetzen“ aktiv. /einsaetze/${f.id}` };
    return { type: "ENGAGEMENT", id: f.id, note: item.signal === "ENDET" ? `Am Einsatz von ${f.person} bei ${f.accountName} vermerkt: endet${f.end ? ` zum ${de(f.end)}` : ""}. Sales Operations und Backoffice sind informiert. /einsaetze/${f.id}` : `Verlängerung für ${f.person} bei ${f.accountName} (Projekt „${f.setupName}“) angestoßen${wishEnd ? ` – Wunschende ${de(wishEnd)}` : ""}. Sales Operations und Backoffice setzen um. /einsaetze/${f.id}` };
  }
  if (item.type === "EINSORTIERUNG") {
    const accounts = await listVisibleAccounts(actor);
    const account = accounts.find((a) => a.name === item.accountName);
    if (!account) throw new ValidationError(`Kunde „${item.accountName}“ wurde nicht gefunden oder ist für dich nicht sichtbar.`);
    let matchedSetup: typeof schema.projectSetups.$inferSelect | null = null;
    if (item.setupName) {
      const setups = await db.query.projectSetups.findMany({ where: eq(schema.projectSetups.accountId, account.id) });
      matchedSetup = setups.find((s) => s.name.toLowerCase() === item.setupName.toLowerCase()) ?? null;
    }
    if (matchedSetup) {
      const ctx = await loadSetupContext(actor, matchedSetup.id);
      if (!ctx || !canViewSetup(actor, ctx)) throw new ForbiddenError("Dieses Projekt ist für dich nicht sichtbar.");
      return { type: "SETUP", id: matchedSetup.id, note: `Zuordnung übernommen – das Gespräch bezieht sich jetzt auf „${account.name} · ${matchedSetup.name}“.`, rebind: { type: "SETUP", id: matchedSetup.id, title: "Assistent · Projekt" } };
    }
    return { type: "ACCOUNT", id: account.id, note: `Zuordnung übernommen – das Gespräch bezieht sich jetzt auf „${account.name}“. Als Nächstes kannst du z. B. ein Projekt vorschlagen lassen.`, rebind: { type: "ACCOUNT", id: account.id, title: "Assistent · Kunde" } };
  }
  // Etappe 27: Vorgang – an Kunde/Projekt/Chance des Gesprächs, an mich, eine Person oder Sales Operations
  if (item.type === "VORGANG") {
    // e53: im allgemeinen Kontext den genannten Kunden zuordnen (nur exakte, sichtbare Treffer)
    const named = !res.account && item.accountName ? (await listVisibleAccounts(actor)).find((a) => a.name.toLowerCase() === item.accountName.trim().toLowerCase()) : undefined;
    const subject = res.ctx ? { subjectType: "SETUP", subjectId: res.ctx.setup.id } : res.account ? { subjectType: "KUNDE", subjectId: res.account.id } : named ? { subjectType: "KUNDE", subjectId: named.id } : { subjectType: "OHNE", subjectId: "" };
    let target = "me";
    let who = "dich";
    let serviceTypeId = "";
    let fields: Record<string, string> = {};
    if (item.target === "SALES_OPS") {
      await ensureDefaultTeams(actor.workspaceId);
      const team = await db.query.teams.findFirst({ where: and(eq(schema.teams.workspaceId, actor.workspaceId), eq(schema.teams.key, "SALES_OPS")) });
      if (!team) throw new ValidationError("Team Sales Operations nicht gefunden.");
      target = `team:${team.id}`;
      who = team.name;
      const service = item.serviceKey ? await db.query.serviceTypes.findFirst({ where: and(eq(schema.serviceTypes.teamId, team.id), eq(schema.serviceTypes.key, item.serviceKey), eq(schema.serviceTypes.isActive, true)) }) : undefined;
      // Anfrageart nur, wenn keine Pflichtangabe fehlt – sonst freie Anfrage mit Hinweis im Titel
      if (service && !(service.fields as { required: boolean }[]).some((f) => f.required)) serviceTypeId = service.id;
      else if (service) fields = { hinweis: service.name };
    } else if (item.target === "BD" && res.account?.responsibleBdUserId && res.account.responsibleBdUserId !== actor.userId) {
      target = res.account.responsibleBdUserId;
      who = "den zuständigen BD";
    } else if (item.target === "PERSON" || item.target === "PRINCIPAL" || item.target === "BD") {
      const u = item.personName ? await matchUserByName(actor.workspaceId, item.personName) : null;
      if (!u) throw new ValidationError(`Ich finde ${item.personName ? `„${item.personName}“` : "die Person"} nicht eindeutig unter den Zugängen – lege die Aufgabe bitte selbst an und wähle die Person aus.`);
      if (u.id !== actor.userId) {
        target = u.id;
        who = u.displayName;
      }
    }
    const title = fields.hinweis ? `${fields.hinweis}: ${item.title}`.slice(0, 300) : item.title;
    const w = await createWorkItem(actor, { title, description: item.description, ...subject, target, serviceTypeId, dueDate: parseRelativeDue(item.dueHint) ?? parseDueHint(item.dueHint) ?? plusDaysIso(todayIso(), 7), priority: item.priority === "HOCH" ? "HOCH" : "NORMAL", reviewRequired: target !== "me" ? "on" : "false" });
    const when = w.dueDate ? ` – fällig ${w.dueDate.split("-").reverse().join(".")}${w.priority === "HOCH" ? ", Priorität hoch" : ""}` : "";
    return { type: "VORGANG", id: w.id, note: target === "me" ? `Aufgabe für dich angelegt${when} (Startseite, Zeitleiste).` : `Anfrage an ${who} gesendet${when} – wartet auf Annahme.` };
  }
  // Etappe 26: Karten auf Kundenebene (Kundenagenda, Beschaffung, Risiko, Hebel, Team, SOS)
  if (item.type === "INITIATIVE" || item.type === "BESCHAFFUNG" || item.type === "RISIKO" || item.type === "HEBEL" || item.type === "TEAM" || item.type === "SOS") {
    if (!res.account) throw new ValidationError("Dafür fehlt der Kunde – übernimm zuerst die Karte „Kunde“ oder öffne den Assistenten auf der Kundenseite.");
    const account = await getAccount(actor, res.account.id);
    if (item.type === "INITIATIVE") {
      const ini = await createInitiative(actor, { accountId: account.id, kind: item.kind, title: item.title, description: item.description, dueHint: item.dueHint });
      return { type: "INITIATIVE", id: ini.id, note: `In die Kundenagenda aufgenommen${ini.dueDate ? ` (Termin ${isoDe(ini.dueDate)} – der Accountmeister erinnert rechtzeitig)` : ""}.` };
    }
    if (item.type === "BESCHAFFUNG") {
      await updateProcurement(actor, account.id, { version: account.version, procurementChannel: item.channel, intermediaryName: item.intermediaryName, procurementNote: item.note });
      return { type: "ACCOUNT", id: account.id, note: `Beschaffungsweg gespeichert: ${procurementLabel[item.channel]}${item.intermediaryName ? ` (${item.intermediaryName})` : ""}.` };
    }
    if (item.type === "RISIKO") {
      const h = await getHealth(actor, account.id);
      const items = [...new Set([...(h.answers.risks?.items ?? []), item.risk])];
      const note = [h.answers.risks?.note, item.note].filter(Boolean).join(" · ").slice(0, 1000);
      await saveHealthAnswer(actor, account.id, { key: "RISKS", items, note });
      return { type: "ACCOUNT", id: account.id, note: `Risiko „${riskLabel[item.risk] ?? item.risk}“ im Health-Check vermerkt.` };
    }
    if (item.type === "HEBEL") {
      const pr = await createPriority(actor, { accountId: account.id, setupId: res.ctx?.setup.id ?? "", kind: item.lever, title: item.title, rationale: item.rationale || `Aus dem Assistenten: „${item.evidenceQuote.slice(0, 300)}“` });
      return { type: "PRIORITY", id: pr.id, note: `Als Vorhaben (${priorityKindLabel[item.lever] ?? item.lever}) in den Accountplan aufgenommen – zur Abstimmung vorgeschlagen.` };
    }
    if (item.type === "SOS") {
      const sos = await createSos(actor, { accountId: account.id, setupId: res.ctx?.setup.id ?? "", kind: item.kind, title: item.title, situation: item.situation, need: item.need });
      return { type: "SOS", id: sos.id, note: "SOS ausgelöst – BD und Principal sehen es sofort auf der Startseite." };
    }
    // TEAM: Verve-Kolleginnen und -Kollegen per Namen zuordnen – nur eindeutige Treffer, nichts wird geraten
    const notes: string[] = [];
    if (item.bdName) {
      const u = await matchUserByName(actor.workspaceId, item.bdName);
      if (!u) notes.push(`BD „${item.bdName}“ nicht eindeutig gefunden.`);
      else if (u.id === account.responsibleBdUserId) notes.push(`${u.displayName} ist bereits zuständiger BD.`);
      else if (!canReassignResponsibility(actor, account)) notes.push(`BD ${u.displayName} bitte von Principal oder zuständigem BD umstellen lassen.`);
      else {
        await reassignAccountBd(actor, account.id, { version: account.version, responsibleBdUserId: u.id });
        notes.push(`Zuständiger BD: ${u.displayName}.`);
      }
    }
    for (const name of item.ankerNames) {
      const u = await matchUserByName(actor.workspaceId, name);
      if (!u) notes.push(`Kontaktpate „${name}“ nicht eindeutig gefunden.`);
      else if (!res.ctx) notes.push(`Kontaktpate ${u.displayName}: bitte im Projekt als Beteiligung eintragen.`);
      else {
        await addMember(actor, res.ctx.setup.id, { userId: u.id, contribution: "ANKER_KONTEXT", contributionNote: "Aus dem Assistenten übernommen (Account-Kontaktpate)." });
        notes.push(`${u.displayName} als Kontaktpate im Projekt „${res.ctx.setup.name}“ eingetragen.`);
      }
    }
    if (item.principalName) notes.push(`Principal „${item.principalName}“: Die kundenbezogene Principal-Rolle vergibt die Betriebsverwaltung (Verwaltung → Rolle zuweisen).`);
    if (item.consultantName) notes.push(`Operativer Berater „${item.consultantName}“: wird am Einsatz eingetragen (Karte „Einsatz“ oder Health-Check → Einsätze).`);
    return { type: "ACCOUNT", id: account.id, note: notes.join(" ") || "Nichts zuzuordnen." };
  }
  if (item.type === "EINSATZ") {
    if (!res.account || !res.ctx) throw new ValidationError("Für einen laufenden Einsatz braucht es Kunde und Projekt – übernimm zuerst die Karte „Kunde“.");
    const plannedEnd = /^\d{4}-\d{2}-\d{2}$/.test(item.plannedEnd) ? item.plannedEnd : parseDueHint(item.endHint || item.plannedEnd) ?? "";
    const order = await recordExistingEngagement(actor, res.account.id, { setupId: res.ctx.setup.id, title: item.title, kind: item.kind, plannedEnd, evidenceText: `Aus dem Assistenten übernommen: „${item.evidenceQuote.slice(0, 400)}“`, consultantName: item.consultantName });
    return { type: "ORDER", id: order.id, note: `Laufender Einsatz nachgetragen${plannedEnd ? ` (Ende ${isoDe(plannedEnd)} – die Verlängerungsregel greift rechtzeitig)` : " – Einsatzende bitte im Health-Check ergänzen"}.` };
  }
  if (!res.ctx) throw new ValidationError(res.account ? `Bei ${res.account.name} gibt es kein Projekt, das du bearbeiten darfst – bitte den zuständigen BD fragen.` : "Dafür fehlt der Kunde – sag mir, um welchen Kunden es geht.");
  if (!canEditSetup(actor, res.ctx)) throw new ForbiddenError("Du bist an diesem Projekt nicht bearbeitend beteiligt.");
  const setupId = res.ctx.setup.id;
  const sourceId = await env.sourceFor(setupId);
  // Wofür (E-045): purpose gegen bestehende Chancen des Projekts auflösen (Titel, unscharf)
  const purpose = "purpose" in item ? item.purpose : "";
  const linkedOpp = purpose ? await matchOpportunity(setupId, purpose) : null;
  const purposeNote = linkedOpp ? ` Wofür: „${linkedOpp.title}“.` : purpose ? ` Wofür (noch ohne Chance): ${purpose}.` : "";
  if (item.type === "SIGNAL") {
    const id = await db.transaction(async (tx) => {
      const [signal] = await tx.insert(schema.signals).values({ workspaceId: actor.workspaceId, setupId, observation: item.observation, relevanceHypothesis: item.relevanceHypothesis || (purpose && !linkedOpp ? `Wofür: ${purpose}` : null), opportunityId: linkedOpp?.id ?? null, status: "NEU", sourceId, createdBy: actor.userId }).returning();
      if (!signal) throw new Error("Beobachtung");
      const [assertion] = await tx.insert(schema.assertions).values({ workspaceId: actor.workspaceId, setupId, subjectType: "SETUP", subjectId: setupId, content: item.observation, epistemicStatus: "AUSSAGE_WIEDERGEGEBEN", createdBy: actor.userId }).returning();
      if (assertion) await tx.insert(schema.assertionEvidence).values({ assertionId: assertion.id, sourceId, excerpt: item.observation.slice(0, 500) });
      await recordAudit(tx, actor, "signal.created", "SIGNAL", signal.id, { setupId, herkunft: "ASSISTENT" });
      return signal.id;
    });
    return { type: "SIGNAL", id, note: `Beobachtung (neu) angelegt.${purposeNote}` };
  }
  // Etappe 30: Besetzung – Position an einer (ggf. neuen) Chance; bei feststehender interner Person direkt Einsatz
  if (item.type === "BESETZUNG") {
    if (getConfig().FEATURE_BESETZUNG !== "true") throw new ValidationError("Der Bereich Besetzung ist in dieser Umgebung nicht eingeschaltet.");
    const intern = item.resourceKind === "INTERN";
    let opp = item.chanceTitle ? await matchOpportunity(setupId, item.chanceTitle) : null;
    if (!opp) opp = (await matchOpportunity(setupId, item.title)) ?? null;
    if (opp && ["BEENDET"].includes(opp.status)) opp = null;
    const createdOpp = !opp;
    if (!opp) {
      opp = await createOpportunity(actor, { setupId, title: item.title, needDescription: [item.mustHave || item.tasks || item.evidenceQuote, `Besetzung: ${item.title}`].join("\n").slice(0, 4000), trigger: origin, kind: intern ? "VERVE_EXPERTE" : "FREELANCER_EXPERTE", roleName: item.title, headcount: 1, horizon: item.desiredStart ? item.desiredStart.slice(0, 7) : "", anticipated: false });
    }
    const base = { title: item.title, resourceKind: item.resourceKind, tasks: item.tasks, mustHave: item.mustHave, niceToHave: item.niceToHave, location: item.location, language: item.language, desiredStart: /^\d{4}-\d{2}-\d{2}$/.test(item.desiredStart) ? item.desiredStart : "", plannedEnd: /^\d{4}-\d{2}-\d{2}$/.test(item.plannedEnd) ? item.plannedEnd : "", endOpen: item.endOpen ? "on" : "false", scopeAmount: item.scopeAmount ?? "", scopeUnit: item.scopeUnit };
    const oppNote = createdOpp ? ` Chance „${opp.title}“ neu angelegt.` : ` An Chance „${opp.title}“.`;
    // Interne Person steht fest → Schnellbesetzung (Position besetzt, Einsatzakte angelegt)
    const user = intern && item.personName ? await matchColleague(actor.workspaceId, item.personName) : null;
    // e97: ohne Zusage des Kunden nur vormerken (Position + Kandidatur) – ein Einsatz entsteht erst mit der Zusage
    const { needsCustomerYes, earmarkPerson } = await import("@/modules/staffing/service");
    if (needsCustomerYes(opp.status) && item.personName && (user || !intern)) {
      const r = await earmarkPerson(actor, opp.id, { ...base, resourceKind: user ? "INTERN" : "FREELANCER", internalUserId: user?.id ?? "", newName: user ? "" : item.personName, reason: `Aus dem Assistenten: „${item.evidenceQuote.slice(0, 200)}“` });
      return { type: "POSITION", id: r.position.id, note: `${user?.displayName ?? item.personName} für „${r.position.title}“ vorgesehen – noch kein Einsatz (der Kunde hat noch nicht zugesagt).${oppNote} /besetzung/${r.position.id}` };
    }
    if (user) {
      const r = await quickFill(actor, opp.id, { ...base, internalUserId: user.id, reason: `Aus dem Assistenten: „${item.evidenceQuote.slice(0, 200)}“` });
      return { type: "ENGAGEMENT", id: r.engagement.id, note: `Position „${r.position.title}“ intern mit ${user.displayName} besetzt, Einsatzakte angelegt.${oppNote} /einsaetze/${r.engagement.id}` };
    }
    const pos = await createPosition(actor, opp.id, { ...base, internalNotes: `Aus dem Assistenten (${origin}).${item.personName ? ` Genannte Person: ${item.personName}.` : ""}` });
    const missing = openReadiness(pos);
    if (!missing.length) await changePositionStatus(actor, pos.id, { version: pos.version, status: "OFFEN" });
    const personNote = item.personName ? (intern ? ` „${item.personName}“ habe ich nicht eindeutig unter den Zugängen gefunden – bitte an der Position per Schnellbesetzung wählen.` : ` Freelancer „${item.personName}“: an der Position per Schnellbesetzung mit EK besetzen.`) : "";
    return { type: "POSITION", id: pos.id, note: `Position „${pos.title}“ ${missing.length ? `als Entwurf angelegt (für „offen“ fehlt: ${missing.join(", ")})` : "angelegt und offen"}.${oppNote}${personNote} /besetzung/${pos.id}` };
  }
  if (item.type === "CHANCE") {
    const opp = await createOpportunity(actor, { setupId, title: item.title, needDescription: item.needDescription, trigger: origin, kind: item.kind, roleName: item.roleName, headcount: item.headcount ?? undefined, horizon: item.horizon, anticipated: item.anticipated });
    // e48: „zwei Scrum Master“ → zwei Positionen (je Platz eine), sofern der Kunde den Bedarf ausspricht
    let posNote = "";
    if (getConfig().FEATURE_BESETZUNG === "true" && !item.anticipated) {
      const iso = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
      const plan = item.positions?.length
        ? item.positions
        : item.headcount && item.headcount > 0
          ? Array.from({ length: Math.min(item.headcount, 20) }, () => ({ title: item.roleName || item.title, resourceKind: item.kind === "VERVE_EXPERTE" ? ("INTERN" as const) : ("FREELANCER" as const), tasks: "", mustHave: "", niceToHave: "", location: "", language: "", desiredStart: "", plannedEnd: "", endOpen: false, scopeAmount: null, scopeUnit: "" as const }))
          : [];
      for (const p of plan) {
        const pos = await createPosition(actor, opp.id, { title: p.title, resourceKind: p.resourceKind, tasks: p.tasks, mustHave: p.mustHave, niceToHave: p.niceToHave, location: p.location, language: p.language, desiredStart: iso(p.desiredStart), plannedEnd: iso(p.plannedEnd), endOpen: p.endOpen ? "on" : "false", scopeAmount: p.scopeAmount ?? "", scopeUnit: p.scopeUnit, internalNotes: `Aus dem Eingang (${origin}).` });
        if (!openReadiness(pos).length) await changePositionStatus(actor, pos.id, { version: pos.version, status: "OFFEN" });
      }
      if (plan.length) posNote = ` ${plan.length === 1 ? "Eine Position" : `${plan.length} Positionen`} angelegt.`;
    }
    return { type: "OPPORTUNITY", id: opp.id, note: `Chance (${item.anticipated ? "antizipiert" : "in Klärung"}) angelegt${item.roleName ? ` – Rolle „${item.roleName}“` : ""}.${posNote}` };
  }
  const linkedOppId = env.opportunityId ?? linkedOpp?.id ?? null;
  if (env.intake && item.type === "AKTION") {
    const owner = item.ownerRole === "BD" && res.ctx.setup.bdUserId ? res.ctx.setup.bdUserId : actor.userId;
    const a = await createAction(actor, { setupId, title: item.title.slice(0, 300), agreement: item.description, ownerUserId: owner, dueDate: env.dueDate ?? "", agreedInConversation: owner === actor.userId, opportunityId: linkedOppId ?? "" });
    return { type: "ACTION", id: a.id, note: `Aufgabe angelegt${env.dueDate ? ` (bis ${env.dueDate.split("-").reverse().join(".")})` : ""}${owner !== actor.userId ? " – als Vorschlag beim BD" : ""}.${purposeNote}` };
  }
  if (env.intake && item.type === "KONTAKT") {
    const a = await createAction(actor, { setupId, title: `Kontaktaufnahme ${item.personName}: ${item.occasion}`.slice(0, 300), agreement: item.draftMessage, ownerUserId: actor.userId, agreedInConversation: true, opportunityId: linkedOppId ?? "" });
    return { type: "ACTION", id: a.id, note: `Kontaktaufnahme als Aufgabe angelegt (Entwurf im Text – Versand bleibt Handarbeit).${purposeNote}` };
  }
  if (env.intake && item.type === "FRAGE") {
    const [qq] = await db.insert(schema.openQuestions).values({ workspaceId: actor.workspaceId, setupId, opportunityId: linkedOppId, question: item.question.slice(0, 1000), possibleSource: `Aus ${origin}`, ownerUserId: actor.userId, createdBy: actor.userId }).returning();
    return { type: "OPEN_QUESTION", id: qq!.id, note: `Offene Frage angelegt.${purposeNote}` };
  }
  if (item.type === "AKTION") {
    const id = await db.transaction(async (tx) => insertSuggestionCard(tx, actor, setupId, sourceId, origin, { type: "AKTION", title: item.title.slice(0, 200), targetRole: item.ownerRole, observation: item.description || item.title, evidenceQuote: item.evidenceQuote, nextStep: item.title, whyNow: item.dueHint ? `Frist/Hinweis: ${item.dueHint}` : "", uncertainty: "Vorschlag aus dem Assistenten – erst die Annahme macht daraus eine Aufgabe.", priority: "KONKRETE_ANFRAGE", opportunityId: linkedOpp?.id ?? null, purpose }));
    return { type: "SUGGESTION", id, note: `Als Vorschlag für ${item.ownerRole} in „Meine Arbeit“ abgelegt.${purposeNote}` };
  }
  if (item.type === "KONTAKT") {
    const id = await db.transaction(async (tx) => insertSuggestionCard(tx, actor, setupId, sourceId, origin, { type: "KONTAKTAUFNAHME", title: `Kontaktaufnahme ${item.personName}`.slice(0, 200), targetRole: "ANKER", observation: item.occasion, evidenceQuote: item.evidenceQuote, hypothesis: item.viaVerveName ? `Möglicher Weg: über ${item.viaVerveName}` : "", nextStep: item.draftMessage, mentionedPersonName: item.personName, uncertainty: "Entwurf zum Bearbeiten – wird nie automatisch versendet.", priority: "ZUGANGSLUECKE", opportunityId: linkedOpp?.id ?? null, purpose }));
    return { type: "SUGGESTION", id, note: `Als Kontaktaufnahme-Vorschlag für den Kontaktpaten abgelegt.${purposeNote}` };
  }
  if (item.type === "FRAGE") {
    const id = await db.transaction(async (tx) => insertSuggestionCard(tx, actor, setupId, sourceId, origin, { type: "OFFENE_FRAGE", title: item.question.slice(0, 200), targetRole: "BD", observation: item.question, evidenceQuote: item.evidenceQuote, proposedQuestion: item.question, uncertainty: "Vor der Bestätigung zu klären.", priority: "NEUE_INFORMATION", opportunityId: linkedOpp?.id ?? null, purpose }));
    return { type: "SUGGESTION", id, note: `Als offene Frage vorgemerkt.${purposeNote}` };
  }
  throw new ValidationError("Unbekannter Kartentyp.");
}

export const modeInput = z.object({ threadId: z.string().min(1), interviewMode: z.union([z.boolean(), z.enum(["true", "false"])]) });

export async function setInterviewMode(actor: Actor, raw: unknown) {
  const parsed = modeInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError("Ungültige Eingabe.");
  const thread = await requireThread(actor, parsed.data.threadId);
  const on = parsed.data.interviewMode === true || parsed.data.interviewMode === "true";
  await db.update(schema.assistantThreads).set({ interviewMode: on, updatedAt: new Date() }).where(eq(schema.assistantThreads.id, thread.id));
  if (on) {
    const prior = await db.query.assistantMessages.findMany({ where: eq(schema.assistantMessages.threadId, thread.id) });
    const intro = `Gut, ich führe dich durch die Erfassung. Themen: ${interviewTopicValues.map((t) => interviewTopicLabel[t]).join(", ")}. Erzähl einfach los – gern mehrere Dinge auf einmal; ich frage nach, was fehlt. Womit fangen wir an: Um welche Organisation geht es und was ist der Anlass?`;
    await db.insert(schema.assistantMessages).values({ threadId: thread.id, seq: prior.length + 1, role: "ASSISTENT", text: intro, cards: [], missing: [] });
  }
  return { interviewMode: on };
}

export async function archiveThread(actor: Actor, threadId: string) {
  const thread = await requireThread(actor, threadId);
  await db.update(schema.assistantThreads).set({ archivedAt: new Date(), updatedAt: new Date() }).where(eq(schema.assistantThreads.id, thread.id));
  return getOrCreateThread(actor, { type: thread.contextType, id: thread.contextId });
}

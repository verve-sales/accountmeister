import { and, desc, eq, gte, inArray, isNull, or } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { fmtDate, opportunityStatusLabel } from "@/lib/labels";
import { recordAudit } from "@/modules/audit/audit";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { loadRenewalContacts } from "@/modules/engagements/contacts";
import { chanceFacts } from "@/modules/opportunities/facts";
import { recentlyDocumented } from "@/modules/picture/service";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { RENEWAL_DECIDED } from "@/modules/kennzahlen/regeln";

/**
 * e90: Wochenfragen. Einmal je Woche fragt die Anwendung jede Person höchstens drei Dinge, die im Lagebild ihrer Kunden
 * fehlen oder veraltet sind – genau die Person, die es am ehesten weiß (Betreuung, BD, Kontaktpate, Principal). Jede
 * Frage nennt ihren Grund und ist mit einem Klick oder einem Satz beantwortbar. Antworten fließen als „Auskunft“ in die
 * Kundenentwicklung. Nur in der Anwendung, keine E-Mail.
 *
 * Teilnahme ist nachvollziehbar: Die Geschäftsführung sieht je Person gefragt / beantwortet / übersprungen / offen und
 * kann erinnern. Das steht offen an der Fragenkarte – niemand wird heimlich ausgewertet.
 */

export type AskRow = typeof schema.knowledgeAsks.$inferSelect;
export const MAX_ASKS = 3;
const RUNNING = ["AKTIV", "PAUSIERT"] as const;
const OPEN_OPP = ["ANTIZIPIERT", "IN_KLAERUNG", "BESTAETIGT", "PROFIL_ANGEBOT_VORGESTELLT", "AUSWAHL_BESTELLUNG"] as const;

/** Montag der Woche (ISO-Datum). */
export function weekStartOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const wd = (d.getUTCDay() + 6) % 7;
  return plusDaysIso(day, -wd);
}
export function weekLabel(weekStart: string): string {
  const d = new Date(`${weekStart}T00:00:00Z`);
  const thu = new Date(d.getTime() + 3 * 86400000);
  const jan1 = new Date(Date.UTC(thu.getUTCFullYear(), 0, 1));
  return `KW ${Math.ceil(((thu.getTime() - jan1.getTime()) / 86400000 + 1) / 7)}`;
}

type Candidate = { userId: string; accountId: string; kind: string; subjectId: string; question: string; why: string; choices: string[]; link: string; weight: number };

/** Lücken im Lagebild des Arbeitsraums – als Fragen an die Person, die es am ehesten weiß. */
export async function candidates(workspaceId: string, today = todayIso()): Promise<Candidate[]> {
  const accounts = (await db.query.accounts.findMany({ where: eq(schema.accounts.workspaceId, workspaceId), columns: { id: true, name: true, status: true, responsibleBdUserId: true } })).filter((a) => a.status !== "ARCHIVED");
  if (!accounts.length) return [];
  const an = new Map(accounts.map((a) => [a.id, a]));
  const ids = accounts.map((a) => a.id);
  const [engs, opps, roles] = await Promise.all([
    db.query.engagements.findMany({ where: and(inArray(schema.engagements.accountId, ids), inArray(schema.engagements.status, [...RUNNING])) }),
    db.query.opportunities.findMany({ where: and(inArray(schema.opportunities.accountId, ids), inArray(schema.opportunities.status, [...OPEN_OPP])) }),
    db.query.roleAssignments.findMany({ where: and(eq(schema.roleAssignments.workspaceId, workspaceId), inArray(schema.roleAssignments.role, ["ANKER", "PRINCIPAL"]), or(isNull(schema.roleAssignments.validTo), gte(schema.roleAssignments.validTo, today))), columns: { userId: true, role: true, accountId: true } }),
  ]);
  const engIds = engs.map((e) => e.id);
  const [contacts, cares, held, decisions, freelancers, internals, facts] = await Promise.all([
    loadRenewalContacts(engs),
    engIds.length ? db.query.careAssignments.findMany({ where: and(inArray(schema.careAssignments.engagementId, engIds), eq(schema.careAssignments.role, "CUSTOMER_CARE"), isNull(schema.careAssignments.toDate)), columns: { engagementId: true, userId: true } }) : Promise.resolve([]),
    engIds.length ? db.query.checkins.findMany({ where: and(inArray(schema.checkins.engagementId, engIds), eq(schema.checkins.side, "KUNDE"), eq(schema.checkins.status, "ERLEDIGT")), columns: { engagementId: true, heldAt: true, updatedAt: true } }) : Promise.resolve([]),
    engIds.length ? db.query.renewalDecisions.findMany({ where: inArray(schema.renewalDecisions.engagementId, engIds), columns: { engagementId: true, status: true } }) : Promise.resolve([]),
    db.query.freelancers.findMany({ where: eq(schema.freelancers.workspaceId, workspaceId), columns: { id: true, displayName: true } }),
    db.query.users.findMany({ where: eq(schema.users.workspaceId, workspaceId), columns: { id: true, displayName: true, status: true } }),
    chanceFacts(opps),
  ]);
  const active = new Set(internals.filter((u) => u.status === "ACTIVE").map((u) => u.id));
  const fn = new Map(freelancers.map((f) => [f.id, f.displayName]));
  const un = new Map(internals.map((u) => [u.id, u.displayName]));
  const person = (e: (typeof engs)[number]) => (e.freelancerId ? fn.get(e.freelancerId) : e.internalUserId ? un.get(e.internalUserId) : null) ?? e.title;
  const careOf = new Map(cares.map((c) => [c.engagementId, c.userId]));
  const decided = new Set(decisions.filter((d) => (RENEWAL_DECIDED as readonly string[]).includes(d.status)).map((d) => d.engagementId));
  const lastHeld = new Map<string, number>();
  for (const c of held) { const t = (c.heldAt ?? c.updatedAt).getTime(); if (t > (lastHeld.get(c.engagementId) ?? 0)) lastHeld.set(c.engagementId, t); }
  // e91: nicht fragen, was kürzlich schon dokumentiert wurde (Beobachtung, Frage, Check-in-Notiz, Kundenrunde, Berater)
  const recent = await recentlyDocumented(workspaceId, 42);
  const fresh = (m: Map<string, string>, key: string, days: number) => { const d = m.get(key); return !!d && d >= plusDaysIso(today, -days); };
  const renewalMoving = new Set(decisions.filter((d) => ["IN_ABSTIMMUNG", "ANGEBOTEN"].includes(d.status)).map((d) => d.engagementId));
  const out: Candidate[] = [];
  const add = (c: Candidate) => {
    if (!active.has(c.userId)) return;
    if (c.kind === "STIMMUNG" && fresh(recent.bySubject, c.subjectId, 42)) return;
    if (c.kind === "CHANCE_STAND" && fresh(recent.bySubject, c.subjectId, 14)) return;
    if (c.kind === "PULS" && fresh(recent.byAccount, c.accountId, 21)) return;
    if (c.kind === "VERLAENGERUNG_ABSICHT" && renewalMoving.has(c.subjectId)) return;
    out.push(c);
  };
  const daysTo = (d: string) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);

  for (const e of engs) {
    const a = an.get(e.accountId);
    if (!a) continue;
    const who = careOf.get(e.id) ?? e.bdUserId;
    const name = person(e);
    const link = `/einsaetze/${e.id}`;
    const left = e.plannedEnd ? daysTo(e.plannedEnd) : null;
    if (left !== null && left >= 0 && left <= 56 && !decided.has(e.id)) add({ userId: who, accountId: a.id, kind: "VERLAENGERUNG_ABSICHT", subjectId: e.id, link, weight: 100 + (56 - left), choices: ["Ja, sicher", "Wahrscheinlich", "Unklar", "Nein"],
      question: `Will ${a.name} ${name} über den ${fmtDate(e.plannedEnd!)} hinaus behalten?`, why: `Der Einsatz endet am ${fmtDate(e.plannedEnd!)}, die Verlängerung ist noch nicht entschieden.` });
    if (!contacts.get(e.id)?.renewal) add({ userId: e.bdUserId, accountId: a.id, kind: "VERLAENGERUNG_ANSPRECHPARTNER", subjectId: e.id, link: `${link}#verlaengerung`, weight: 55 + (left !== null && left <= 90 ? 20 : 0), choices: [],
      question: `Wer entscheidet bei ${a.name} über die Verlängerung von ${name}? (Name und Funktion)`, why: "Am Einsatz ist kein Verlängerungs-Ansprechpartner hinterlegt – ohne ihn kann niemand die Verlängerung anstoßen." });
    const since = lastHeld.has(e.id) ? Math.floor((Date.now() - lastHeld.get(e.id)!) / 86400000) : null;
    if (since === null || since > 42) add({ userId: who, accountId: a.id, kind: "STIMMUNG", subjectId: e.id, link: `${link}#checkins`, weight: 50 + Math.min(30, since ?? 30), choices: ["Sehr zufrieden", "Zufrieden", "Gemischt", "Unzufrieden"],
      question: `Wie zufrieden ist ${a.name} gerade mit ${name}?`, why: since === null ? "Zu diesem Einsatz ist noch kein Kunden-Check-in festgehalten." : `Der letzte Kunden-Check-in ist ${since} Tage her.` });
  }
  for (const o of opps) {
    const a = an.get(o.accountId);
    const f = facts.get(o.id);
    if (!a || !f || f.stageLag || f.daysInStage < 14) continue;
    add({ userId: o.ownerUserId, accountId: a.id, kind: "CHANCE_STAND", subjectId: o.id, link: `/chancen/${o.id}`, weight: 70 + Math.min(30, f.daysInStage), choices: ["Kommt voran", "Wartet auf den Kunden", "Wackelt", "Hat sich erledigt"],
      question: `Was ist der Stand bei „${o.title}“ (${a.name})?`, why: `Die Chance steht seit ${f.daysInStage} Tagen auf „${opportunityStatusLabel[o.status] ?? o.status}“.` });
  }
  for (const a of accounts) {
    const myEngs = engs.filter((e) => e.accountId === a.id);
    if (!myEngs.length) continue;
    for (const r of roles.filter((x) => x.accountId === a.id && x.role === "ANKER")) add({ userId: r.userId, accountId: a.id, kind: "PULS", subjectId: a.id, link: `/kunden/${a.id}`, weight: 40, choices: [],
      question: `Was tut sich gerade bei ${a.name}, das wir wissen sollten? (ein Satz genügt)`, why: "Du bist als Kontaktpate am nächsten dran – Veränderungen im Projekt, im Team oder beim Budget sieht sonst niemand früh." });
    const openChance = opps.some((o) => o.accountId === a.id && !facts.get(o.id)?.stageLag);
    if (!openChance) for (const r of roles.filter((x) => x.accountId === a.id && x.role === "PRINCIPAL")) add({ userId: r.userId, accountId: a.id, kind: "AUSBAU", subjectId: a.id, link: `/kunden/${a.id}`, weight: 45 + myEngs.length, choices: [],
      question: `Wo siehst du bei ${a.name} in den nächsten drei Monaten weiteren Bedarf?`, why: `Bei ${a.name} laufen ${myEngs.length} Einsätze, aber es gibt keine offene Chance.` });
  }
  return out.sort((x, y) => y.weight - x.weight);
}

type AskSettings = { lastWeek?: string };
async function loadAskSettings(workspaceId: string): Promise<{ settings: Record<string, unknown>; asks: AskSettings }> {
  const ws = await db.query.workspaces.findFirst({ where: eq(schema.workspaces.id, workspaceId), columns: { settings: true } });
  const settings = (ws?.settings ?? {}) as Record<string, unknown>;
  return { settings, asks: (settings.asks ?? {}) as AskSettings };
}

/**
 * Stellt die Fragen der laufenden Woche (einmal je Woche, beim ersten Aufruf). Je Person höchstens drei, höchstens zwei
 * derselben Art; was in den letzten vier Wochen beantwortet oder übersprungen wurde, wird nicht wiederholt.
 * Beim Wochenwechsel bekommt die Geschäftsführung den Stand der Vorwoche als Benachrichtigung.
 */
export async function ensureWeeklyAsks(workspaceId: string, today = todayIso(), opts: { force?: boolean } = {}): Promise<{ created: number; week: string }> {
  const week = weekStartOf(today);
  const { settings, asks } = await loadAskSettings(workspaceId);
  if (asks.lastWeek === week && !opts.force) return { created: 0, week };
  // zuerst die Woche merken – parallele Aufrufe stellen dann nicht doppelt
  await db.update(schema.workspaces).set({ settings: { ...settings, asks: { ...asks, lastWeek: week } }, updatedAt: new Date() }).where(eq(schema.workspaces.id, workspaceId));
  const recent = await db.query.knowledgeAsks.findMany({ where: and(eq(schema.knowledgeAsks.workspaceId, workspaceId), gte(schema.knowledgeAsks.weekStart, plusDaysIso(week, -28))), columns: { userId: true, kind: true, subjectId: true, status: true, weekStart: true } });
  const settled = new Set(recent.filter((r) => r.status !== "OFFEN").map((r) => `${r.userId}|${r.kind}|${r.subjectId}`));
  const perUser = new Map<string, Candidate[]>();
  for (const c of await candidates(workspaceId, today)) {
    if (settled.has(`${c.userId}|${c.kind}|${c.subjectId}`)) continue;
    const mine = perUser.get(c.userId) ?? [];
    if (mine.length >= MAX_ASKS || mine.filter((x) => x.kind === c.kind).length >= 2 || mine.some((x) => x.kind === c.kind && x.subjectId === c.subjectId)) continue;
    mine.push(c);
    perUser.set(c.userId, mine);
  }
  const rows = [...perUser.values()].flat().map((c) => ({ workspaceId, weekStart: week, userId: c.userId, accountId: c.accountId, kind: c.kind, subjectId: c.subjectId, question: c.question.slice(0, 400), why: c.why.slice(0, 400), choices: c.choices, link: c.link }));
  const inserted = rows.length ? await db.insert(schema.knowledgeAsks).values(rows).onConflictDoNothing().returning({ userId: schema.knowledgeAsks.userId }) : [];
  // Benachrichtigung in der Anwendung (keine E-Mail)
  const byUser = new Map<string, number>();
  for (const r of inserted) byUser.set(r.userId, (byUser.get(r.userId) ?? 0) + 1);
  if (byUser.size) await db.insert(schema.notifications).values([...byUser.entries()].map(([userId, n]) => ({ workspaceId, userId, kind: "ZUGEWIESEN", title: `${n === 1 ? "Eine Frage" : `${n} Fragen`} zu deinen Kunden – zwei Minuten (${weekLabel(week)})`, link: "/start#fragen", dedupeKey: `fragen:${week}:${userId}` })));
  await reportToLeadership(workspaceId, plusDaysIso(week, -7));
  return { created: inserted.length, week };
}

/** Stand einer abgeschlossenen Woche an die Geschäftsführung – nur wenn in der Woche gefragt wurde. */
async function reportToLeadership(workspaceId: string, week: string) {
  const rows = await db.query.knowledgeAsks.findMany({ where: and(eq(schema.knowledgeAsks.workspaceId, workspaceId), eq(schema.knowledgeAsks.weekStart, week)), columns: { userId: true, status: true } });
  if (!rows.length) return;
  const users = [...new Set(rows.map((r) => r.userId))];
  const silent = users.filter((u) => rows.filter((r) => r.userId === u).every((r) => r.status === "OFFEN"));
  const names = new Map((await db.query.users.findMany({ where: inArray(schema.users.id, users), columns: { id: true, displayName: true } })).map((u) => [u.id, u.displayName]));
  const ceos = await db.query.roleAssignments.findMany({ where: and(eq(schema.roleAssignments.workspaceId, workspaceId), eq(schema.roleAssignments.role, "CEO")), columns: { userId: true } });
  const title = `Wochenfragen ${weekLabel(week)}: ${users.length - silent.length} von ${users.length} haben mitgemacht${silent.length ? ` – ohne Antwort: ${silent.map((u) => names.get(u) ?? "?").slice(0, 6).join(", ")}${silent.length > 6 ? " …" : ""}` : ""}`;
  const targets = [...new Set(ceos.map((c) => c.userId))];
  if (targets.length) await db.insert(schema.notifications).values(targets.map((userId) => ({ workspaceId, userId, kind: "KOMMENTAR", title: title.slice(0, 300), link: "/fragen/bericht", dedupeKey: `fragen-bericht:${week}:${userId}` })));
}

export async function myAsks(actor: Actor, today = todayIso()): Promise<{ week: string; label: string; open: (AskRow & { accountName: string })[]; done: number; total: number }> {
  const week = weekStartOf(today);
  let rows = await db.query.knowledgeAsks.findMany({ where: and(eq(schema.knowledgeAsks.userId, actor.userId), eq(schema.knowledgeAsks.weekStart, week)), orderBy: desc(schema.knowledgeAsks.createdAt) });
  const accs = rows.length ? await db.query.accounts.findMany({ where: inArray(schema.accounts.id, [...new Set(rows.map((r) => r.accountId))]), columns: { id: true, name: true } }) : [];
  const an = new Map(accs.map((a) => [a.id, a.name]));
  // e141: die Frage „wird verlängert?“ entfällt, sobald die Verlängerung am Einsatz entschieden ist
  const askedEngs = rows.filter((r) => r.status === "OFFEN" && r.kind === "VERLAENGERUNG_ABSICHT" && r.subjectId).map((r) => r.subjectId!);
  const settledEngs = new Set((askedEngs.length ? await db.query.renewalDecisions.findMany({ where: and(inArray(schema.renewalDecisions.engagementId, askedEngs), inArray(schema.renewalDecisions.status, [...RENEWAL_DECIDED])), columns: { engagementId: true } }) : []).map((d) => d.engagementId));
  rows = rows.filter((r) => !(r.status === "OFFEN" && r.kind === "VERLAENGERUNG_ABSICHT" && r.subjectId && settledEngs.has(r.subjectId)));
  return { week, label: weekLabel(week), open: rows.filter((r) => r.status === "OFFEN").map((r) => ({ ...r, accountName: an.get(r.accountId) ?? "?" })), done: rows.filter((r) => r.status !== "OFFEN").length, total: rows.length };
}

/** Antworten (ein Klick oder ein Satz) oder überspringen („weiß ich nicht“) – nur die gefragte Person. */
export async function answerAsk(actor: Actor, raw: { askId?: string; answer?: string; skip?: string }): Promise<AskRow> {
  const a = await db.query.knowledgeAsks.findFirst({ where: and(eq(schema.knowledgeAsks.id, raw.askId ?? ""), eq(schema.knowledgeAsks.workspaceId, actor.workspaceId)) });
  if (!a) throw new NotFoundError("Frage");
  if (a.userId !== actor.userId) throw new ForbiddenError("Diese Frage ging an jemand anderen.");
  if (a.status !== "OFFEN") throw new ValidationError("Diese Frage ist schon beantwortet.");
  const skip = !!raw.skip;
  const answer = (raw.answer ?? "").trim().slice(0, 1000);
  if (!skip && answer.length < 2) throw new ValidationError("Bitte eine Antwort eintragen – oder „Weiß ich nicht“ wählen.");
  return db.transaction(async (tx) => {
    const [u] = await tx.update(schema.knowledgeAsks).set({ status: skip ? "UEBERSPRUNGEN" : "BEANTWORTET", answer: skip ? null : answer, answeredAt: new Date() }).where(and(eq(schema.knowledgeAsks.id, a.id), eq(schema.knowledgeAsks.status, "OFFEN"))).returning();
    if (!u) throw new ValidationError("Diese Frage ist schon beantwortet.");
    if (!skip) await recordAudit(tx, actor, "ask.answered", "ACCOUNT", a.accountId, { frage: a.question, antwort: answer });
    return u;
  });
}

/** Auskünfte der letzten 60 Tage zu Kunden – als Text für die Kundenentwicklung und zur Anzeige am Kunden. */
export async function knowledgeFor(accountIds: string[]): Promise<{ accountId: string; at: Date; who: string; question: string; answer: string }[]> {
  if (!accountIds.length) return [];
  const rows = await db.query.knowledgeAsks.findMany({ where: and(inArray(schema.knowledgeAsks.accountId, accountIds), eq(schema.knowledgeAsks.status, "BEANTWORTET"), gte(schema.knowledgeAsks.answeredAt, new Date(Date.now() - 60 * 86400000))), orderBy: desc(schema.knowledgeAsks.answeredAt), limit: 200 });
  const users = rows.length ? await db.query.users.findMany({ where: inArray(schema.users.id, [...new Set(rows.map((r) => r.userId))]), columns: { id: true, displayName: true } }) : [];
  const un = new Map(users.map((u) => [u.id, u.displayName]));
  return rows.map((r) => ({ accountId: r.accountId, at: r.answeredAt!, who: un.get(r.userId) ?? "?", question: r.question, answer: r.answer ?? "" }));
}

export function canSeeParticipation(actor: Actor): boolean {
  return hasRole(actor, "CEO");
}

export type ParticipationRow = { userId: string; name: string; asked: number; answered: number; skipped: number; open: number; rate: number; medianHours: number | null; lastAnswer: Date | null; thisWeekOpen: number; thisWeekAsked: number; remindedAt: Date | null; tasksAssigned: number; tasksDone: number; tasksOverdue: number; streakSilent: number };

/** Bericht für die Geschäftsführung: wer macht mit, wer nicht – über die letzten Wochen, dazu Aufgaben aus der Kundenentwicklung. */
export async function participationReport(actor: Actor, weeks = 4, today = todayIso()): Promise<{ week: string; label: string; weeks: { week: string; label: string; asked: number; reacted: number; people: number; peopleReacted: number }[]; rows: ParticipationRow[] }> {
  if (!canSeeParticipation(actor)) throw new ForbiddenError("Den Bericht zur Teilnahme sieht die Geschäftsführung.");
  const week = weekStartOf(today);
  const from = plusDaysIso(week, -7 * (weeks - 1));
  const asks = await db.query.knowledgeAsks.findMany({ where: and(eq(schema.knowledgeAsks.workspaceId, actor.workspaceId), gte(schema.knowledgeAsks.weekStart, from)) });
  const moves = await db.query.aiMoves.findMany({ where: and(eq(schema.aiMoves.workspaceId, actor.workspaceId), eq(schema.aiMoves.status, "ZUGEWIESEN"), gte(schema.aiMoves.createdAt, new Date(Date.now() - 90 * 86400000))), columns: { forUserId: true, actionId: true } });
  const actionIds = moves.map((m) => m.actionId).filter((x): x is string => !!x);
  const actions = new Map((actionIds.length ? await db.query.actions.findMany({ where: inArray(schema.actions.id, actionIds), columns: { id: true, status: true, dueDate: true } }) : []).map((a) => [a.id, a]));
  const userIds = [...new Set([...asks.map((a) => a.userId), ...moves.map((m) => m.forUserId).filter((x): x is string => !!x)])];
  const users = userIds.length ? await db.query.users.findMany({ where: inArray(schema.users.id, userIds), columns: { id: true, displayName: true, status: true } }) : [];
  const weekList = Array.from({ length: weeks }, (_, k) => plusDaysIso(week, -7 * k));
  const rows: ParticipationRow[] = users.filter((u) => u.status === "ACTIVE").map((u) => {
    const mine = asks.filter((a) => a.userId === u.id);
    const answered = mine.filter((a) => a.status === "BEANTWORTET");
    const skipped = mine.filter((a) => a.status === "UEBERSPRUNGEN");
    const hours = [...answered, ...skipped].map((a) => (a.answeredAt!.getTime() - a.createdAt.getTime()) / 3600000).sort((x, y) => x - y);
    const tw = mine.filter((a) => a.weekStart === week);
    const myMoves = moves.filter((m) => m.forUserId === u.id).map((m) => (m.actionId ? actions.get(m.actionId) : null)).filter(Boolean);
    let streak = 0;
    for (const w of weekList) { const wk = mine.filter((a) => a.weekStart === w); if (!wk.length) continue; if (wk.every((a) => a.status === "OFFEN")) streak++; else break; }
    return {
      userId: u.id, name: u.displayName, asked: mine.length, answered: answered.length, skipped: skipped.length, open: mine.length - answered.length - skipped.length,
      rate: mine.length ? Math.round(((answered.length + skipped.length) / mine.length) * 100) : 0,
      medianHours: hours.length ? Math.round(hours[Math.floor(hours.length / 2)]!) : null,
      lastAnswer: [...answered, ...skipped].map((a) => a.answeredAt!).sort((x, y) => y.getTime() - x.getTime())[0] ?? null,
      thisWeekOpen: tw.filter((a) => a.status === "OFFEN").length, thisWeekAsked: tw.length,
      remindedAt: tw.map((a) => a.remindedAt).filter((x): x is Date => !!x).sort((x, y) => y.getTime() - x.getTime())[0] ?? null,
      tasksAssigned: myMoves.length, tasksDone: myMoves.filter((a) => a!.status === "ERLEDIGT").length, tasksOverdue: myMoves.filter((a) => !["ERLEDIGT", "VERWORFEN"].includes(a!.status) && a!.dueDate && a!.dueDate < today).length,
      streakSilent: streak,
    };
  }).sort((x, y) => y.streakSilent - x.streakSilent || x.rate - y.rate || x.name.localeCompare(y.name, "de"));
  const weekRows = weekList.map((w) => {
    const wk = asks.filter((a) => a.weekStart === w);
    const people = [...new Set(wk.map((a) => a.userId))];
    return { week: w, label: weekLabel(w), asked: wk.length, reacted: wk.filter((a) => a.status !== "OFFEN").length, people: people.length, peopleReacted: people.filter((p) => wk.some((a) => a.userId === p && a.status !== "OFFEN")).length };
  });
  return { week, label: weekLabel(week), weeks: weekRows, rows };
}

/** Erinnern: eine Benachrichtigung in der Anwendung, höchstens einmal am Tag je Person. */
export async function remind(actor: Actor, userId: string, today = todayIso()): Promise<{ name: string; open: number }> {
  if (!canSeeParticipation(actor)) throw new ForbiddenError("Erinnern kann die Geschäftsführung.");
  const week = weekStartOf(today);
  const open = await db.query.knowledgeAsks.findMany({ where: and(eq(schema.knowledgeAsks.workspaceId, actor.workspaceId), eq(schema.knowledgeAsks.userId, userId), eq(schema.knowledgeAsks.weekStart, week), eq(schema.knowledgeAsks.status, "OFFEN")) });
  const u = await db.query.users.findFirst({ where: and(eq(schema.users.id, userId), eq(schema.users.workspaceId, actor.workspaceId)), columns: { displayName: true } });
  if (!u) throw new NotFoundError("Person");
  if (!open.length) throw new ValidationError(`${u.displayName} hat diese Woche keine offenen Fragen.`);
  if (open.some((a) => a.remindedAt && a.remindedAt.toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10))) throw new ValidationError(`${u.displayName} wurde heute schon erinnert.`);
  await db.transaction(async (tx) => {
    await tx.update(schema.knowledgeAsks).set({ remindedAt: new Date() }).where(inArray(schema.knowledgeAsks.id, open.map((a) => a.id)));
    await tx.insert(schema.notifications).values({ workspaceId: actor.workspaceId, userId, kind: "ZUGEWIESEN", title: `${actor.displayName} bittet dich um deine ${open.length === 1 ? "offene Antwort" : `${open.length} offenen Antworten`} zu den Wochenfragen`, link: "/start#fragen", actorUserId: actor.userId });
    await recordAudit(tx, actor, "ask.reminded", "USER", userId, { offen: open.length, woche: week });
  });
  return { name: u.displayName, open: open.length };
}

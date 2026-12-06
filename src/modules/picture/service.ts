import { and, desc, eq, gte, inArray, isNull, notInArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { decisionRoleLabel, epistemicLabel, fmtDate, opportunityStatusLabel } from "@/lib/labels";
import type { Actor } from "@/modules/identity/actor";
import { getAccount } from "@/modules/accounts/service";
import { listSetupsForAccount } from "@/modules/setups/service";
import { listEngagements } from "@/modules/engagements/service";
import { renewalStatusLabel } from "@/modules/engagements/care";
import { chanceFacts } from "@/modules/opportunities/facts";
import { computeHealthFor, feedbackToneLabel, levelLabel, listingLabel, riskLabel } from "@/modules/health/service";
import { todayIso } from "@/modules/work/calendar";

/**
 * e91: Das Kundenbild – alles, was die Anwendung über einen Kunden weiß, an einer Stelle und in vier Schichten:
 *
 *  - FAKT: was feststeht (Einsätze, Chancen und ihre Stufen, Personen mit Funktion, Buying Center)
 *  - AUSSAGE: was jemand gesagt oder beobachtet hat – mit Urheber, Datum und Quelle (Check-ins, Beobachtungen,
 *    offene Fragen, Wochenfragen, Kundenrunde, Entscheidungen, Health-Angaben)
 *  - EINSCHAETZUNG: was daraus folgt (Health-Check, Strategiefaden, Chancen-Berater, Buying-Center-Berater)
 *  - PLAN: Prioritäten, Kundenagenda, Züge – und AUFGABE: was schon jemand tut
 *
 * Jede Zeile hat ihr Alter. Die Seite „Kundenbild“ zeigt es, und alle KI-Funktionen lesen ihren Kundenkontext daraus
 * (über buildContextText bzw. die Kundenentwicklung). Es respektiert die Sichtbarkeit des Betrachters: nur sichtbare
 * Projekte, nur zugängliche Einsätze. Nie enthalten: Einkaufssätze, vertrauliche Notizen, Personeneinschätzungen.
 * Das Kundenbild ist eine Sicht, kein neues Datenmodell – es wird bei jedem Aufruf aus den Quellen gelesen.
 */

export type Layer = "FAKT" | "AUSSAGE" | "EINSCHAETZUNG" | "PLAN" | "AUFGABE";
export const layerLabel: Record<Layer, string> = { FAKT: "Fakten", AUSSAGE: "Aussagen", EINSCHAETZUNG: "Einschätzungen", PLAN: "Plan", AUFGABE: "Aufgaben" };

export type PictureItem = {
  key: string;
  layer: Layer;
  /** Thema für die Gruppierung: Einsatz, Chance, Kunde, Person … */
  topic: string;
  text: string;
  /** Woher: „Check-in Kunde“, „Beobachtung“, „Wochenfrage“ … */
  source: string;
  href: string | null;
  who: string | null;
  /** ISO-Datum der Aussage bzw. des letzten Stands */
  at: string | null;
  ageDays: number | null;
  setupId: string | null;
  opportunityId: string | null;
  engagementId: string | null;
};

export type Gap = { text: string; href: string | null; who: "BD" | "BETREUUNG" | "KONTAKTPATE" | "PRINCIPAL" };

export type AccountPicture = {
  account: { id: string; name: string; orgType: string; bdUserId: string | null; bdName: string | null };
  today: string;
  items: PictureItem[];
  gaps: Gap[];
  health: { score: number | null; level: string; coverage: number } | null;
  counts: Record<Layer, number>;
  /** jüngste Aussage – „wann hat zuletzt jemand etwas über diesen Kunden gesagt“ */
  lastStatementAt: string | null;
  setupIds: string[];
};

const OPEN_OPP = ["ANTIZIPIERT", "IN_KLAERUNG", "BESTAETIGT", "PROFIL_ANGEBOT_VORGESTELLT", "AUSWAHL_BESTELLUNG"] as const;
const OPEN_ACTION = ["VORGESCHLAGEN", "ANGENOMMEN", "IN_ARBEIT", "BLOCKIERT"] as const;
const DAY = 86400000;
const iso = (d: Date | string | null | undefined) => (d ? (typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10)) : null);
const clip = (s: string | null | undefined, n = 300) => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export async function accountPicture(actor: Actor, accountId: string, opts: { sinceDays?: number } = {}): Promise<AccountPicture> {
  const account = await getAccount(actor, accountId);
  const today = todayIso();
  const since = new Date(Date.now() - (opts.sinceDays ?? 180) * DAY);
  const ageOf = (at: string | null) => (at ? Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${at}T00:00:00Z`)) / DAY)) : null);
  const setups = (await listSetupsForAccount(actor, accountId)).filter((s) => s.status !== "ARCHIVIERT");
  const sIds = setups.map((s) => s.id);
  const setupName = new Map(setups.map((s) => [s.id, s.name]));
  const none = Promise.resolve([] as never[]);

  const [engs, opps, persons, health, users] = await Promise.all([
    listEngagements(actor, "laufend").then((r) => r.items.filter((e) => e.accountId === accountId)),
    sIds.length ? db.query.opportunities.findMany({ where: and(inArray(schema.opportunities.setupId, sIds), inArray(schema.opportunities.status, [...OPEN_OPP, "BEAUFTRAGT"])) }) : none,
    db.query.persons.findMany({ where: and(eq(schema.persons.accountId, accountId), notInArray(schema.persons.accessClass, ["PERSOENLICH"])), columns: { id: true, displayName: true, updatedAt: true } }),
    computeHealthFor([{ id: accountId, name: account.name }]).then((h) => h[0] ?? null).catch(() => null),
    db.query.users.findMany({ where: eq(schema.users.workspaceId, actor.workspaceId), columns: { id: true, displayName: true } }),
  ]);
  const un = new Map(users.map((u) => [u.id, u.displayName]));
  const who = (id: string | null | undefined) => (id ? un.get(id) ?? null : null);
  const oIds = opps.map((o) => o.id);
  const eIds = engs.map((e) => e.id);
  const pIds = persons.map((p) => p.id);

  const [fns, participations, signals, questions, checkins, asks, roundNotes, decisions, threads, advice, bcAdvice, priorities, initiatives, actions, facts] = await Promise.all([
    pIds.length ? db.query.personFunctions.findMany({ where: and(inArray(schema.personFunctions.personId, pIds), isNull(schema.personFunctions.validTo)) }) : none,
    oIds.length ? db.query.decisionParticipations.findMany({ where: inArray(schema.decisionParticipations.opportunityId, oIds) }) : none,
    sIds.length ? db.query.signals.findMany({ where: and(inArray(schema.signals.setupId, sIds), notInArray(schema.signals.status, ["BEENDET"]), gte(schema.signals.updatedAt, since)), orderBy: desc(schema.signals.createdAt), limit: 40 }) : none,
    sIds.length ? db.query.openQuestions.findMany({ where: and(inArray(schema.openQuestions.setupId, sIds), gte(schema.openQuestions.updatedAt, since)), orderBy: desc(schema.openQuestions.updatedAt), limit: 30 }) : none,
    eIds.length ? db.query.checkins.findMany({ where: and(inArray(schema.checkins.engagementId, eIds), eq(schema.checkins.status, "ERLEDIGT"), gte(schema.checkins.updatedAt, since)), orderBy: desc(schema.checkins.updatedAt), limit: 40 }) : none,
    db.query.knowledgeAsks.findMany({ where: and(eq(schema.knowledgeAsks.accountId, accountId), eq(schema.knowledgeAsks.status, "BEANTWORTET"), gte(schema.knowledgeAsks.answeredAt, since)), orderBy: desc(schema.knowledgeAsks.answeredAt), limit: 30 }),
    db.query.roundNotes.findMany({ where: and(eq(schema.roundNotes.accountId, accountId), gte(schema.roundNotes.createdAt, since)), orderBy: desc(schema.roundNotes.createdAt), limit: 10 }),
    sIds.length ? db.query.decisions.findMany({ where: and(inArray(schema.decisions.setupId, sIds), gte(schema.decisions.createdAt, since)), orderBy: desc(schema.decisions.createdAt), limit: 15 }) : none,
    sIds.length ? db.query.strategyThreads.findMany({ where: inArray(schema.strategyThreads.setupId, sIds), orderBy: desc(schema.strategyThreads.versionNo) }) : none,
    oIds.length ? db.query.opportunityAdvice.findMany({ where: inArray(schema.opportunityAdvice.opportunityId, oIds), orderBy: desc(schema.opportunityAdvice.versionNo) }) : none,
    oIds.length ? db.query.buyingCenterAdvice.findMany({ where: inArray(schema.buyingCenterAdvice.opportunityId, oIds), orderBy: desc(schema.buyingCenterAdvice.versionNo) }) : none,
    db.query.accountPriorities.findMany({ where: and(eq(schema.accountPriorities.accountId, accountId), inArray(schema.accountPriorities.status, ["VORGESCHLAGEN", "VEREINBART"])) }),
    db.query.accountInitiatives.findMany({ where: eq(schema.accountInitiatives.accountId, accountId) }),
    sIds.length ? db.query.actions.findMany({ where: and(inArray(schema.actions.setupId, sIds), inArray(schema.actions.status, [...OPEN_ACTION])), orderBy: desc(schema.actions.updatedAt), limit: 40 }) : none,
    chanceFacts(opps.filter((o) => o.status !== "BEAUFTRAGT")),
  ]);

  const items: Omit<PictureItem, "key" | "ageDays">[] = [];
  const add = (i: Omit<PictureItem, "key" | "ageDays">) => { if (i.text) items.push(i); };
  const oppTitle = new Map(opps.map((o) => [o.id, o.title]));
  const engName = new Map(engs.map((e) => [e.id, e.personName]));
  const base = { setupId: null, opportunityId: null, engagementId: null } as const;

  // ── FAKTEN ───────────────────────────────────────────────────────────
  for (const e of engs) {
    const renewal = e.renewalStatus ? renewalStatusLabel[e.renewalStatus] ?? e.renewalStatus : "nicht angestoßen";
    add({ ...base, layer: "FAKT", topic: `Einsatz ${e.personName}`, source: "Einsatz", href: `/einsaetze/${e.id}`, who: e.bdName, at: iso(e.updatedAt), setupId: e.setupId, engagementId: e.id,
      text: `${e.personName} (${e.title.replace(e.personName, "").replace(/^[\s–-]+|[\s–-]+$/g, "") || "Einsatz"}) läuft bis ${e.plannedEnd ? fmtDate(e.plannedEnd) : "offen"}${e.daysToEnd !== null ? ` (noch ${e.daysToEnd} Tage)` : ""}; Verlängerung: ${renewal}${e.renewalTo ? ` bis ${fmtDate(e.renewalTo)}` : ""}; Verlängerungs-Ansprechpartner: ${e.contacts.renewal ? `${e.contacts.renewal.name}${e.contacts.renewal.role ? ` (${e.contacts.renewal.role})` : ""}` : "nicht hinterlegt"}; Betreuung: ${e.careNames.join(", ") || "offen"}.` });
  }
  for (const o of opps) {
    const f = facts.get(o.id);
    add({ ...base, layer: "FAKT", topic: `Chance ${o.title}`, source: "Chance", href: `/bedarfe/${o.id}`, who: who(o.ownerUserId), at: iso(o.updatedAt), setupId: o.setupId, opportunityId: o.id,
      text: `Chance „${o.title}“ (${setupName.get(o.setupId) ?? "Projekt"}): ${opportunityStatusLabel[o.status] ?? o.status}${f ? `, seit ${f.daysInStage} Tagen in dieser Stufe` : ""}${f?.stageLag ? ", Einsatz läuft schon – Stufe nachziehen" : ""}${f?.next ? `; nächster Schritt: ${f.next}` : ""}.` });
  }
  for (const p of persons) {
    const fn = fns.find((x) => x.personId === p.id);
    const roles = participations.filter((x) => x.personId === p.id).map((x) => `${decisionRoleLabel[x.role] ?? x.role} bei „${oppTitle.get(x.opportunityId) ?? "Chance"}“ (${epistemicLabel[x.epistemicStatus] ?? x.epistemicStatus})`);
    if (!fn && !roles.length) continue;
    add({ ...base, layer: "FAKT", topic: `Person ${p.displayName}`, source: "Person beim Kunden", href: null, who: null, at: iso(p.updatedAt),
      text: `${p.displayName}${fn?.functionTitle ? `, ${fn.functionTitle}` : ""}${fn?.knownResponsibility ? (/^Zuständigkeit\b/i.test(fn.knownResponsibility) ? ` – ${clip(fn.knownResponsibility, 120)}` : ` – zuständig für ${clip(fn.knownResponsibility, 120)}`) : ""}${roles.length ? `; im Buying Center: ${roles.join("; ")}` : ""}.` });
  }
  for (const o of opps.filter((x) => x.status !== "BEAUFTRAGT")) {
    const roles = participations.filter((x) => x.opportunityId === o.id);
    if (!roles.length && ["BESTAETIGT", "PROFIL_ANGEBOT_VORGESTELLT", "AUSWAHL_BESTELLUNG"].includes(o.status))
      add({ ...base, layer: "FAKT", topic: `Chance ${o.title}`, source: "Buying Center", href: `/bedarfe/${o.id}?reiter=buying`, who: null, at: null, setupId: o.setupId, opportunityId: o.id, text: `Buying Center von „${o.title}“: noch keine Rolle erfasst.` });
  }

  // ── AUSSAGEN ─────────────────────────────────────────────────────────
  for (const c of checkins) {
    const parts = [c.note && `Notiz: ${clip(c.note, 260)}`, c.risks && `Risiken: ${clip(c.risks, 160)}`, c.openPoints && `offen: ${clip(c.openPoints, 160)}`, c.nextStep && `nächster Schritt: ${clip(c.nextStep, 120)}`, c.salesHint && `Vertriebshinweis: ${clip(c.salesHint, 160)}`].filter(Boolean);
    if (!parts.length) continue;
    const name = engName.get(c.engagementId) ?? "Einsatz";
    add({ ...base, layer: "AUSSAGE", topic: `Einsatz ${name}`, source: c.side === "KUNDE" ? "Check-in Kunde" : "Check-in Freelancer", href: `/einsaetze/${c.engagementId}#checkins`, who: who(c.ownerUserId), at: iso(c.heldAt ?? c.updatedAt), engagementId: c.engagementId,
      text: `${c.side === "KUNDE" ? "Kunden" : "Freelancer"}-Check-in zu ${name}: ${parts.join(" · ")}` });
  }
  for (const s of signals) add({ ...base, layer: "AUSSAGE", topic: s.opportunityId ? `Chance ${oppTitle.get(s.opportunityId) ?? ""}`.trim() : "Kunde", source: "Beobachtung", href: `/setups/${s.setupId}?reiter=wissen`, who: who(s.createdBy), at: iso(s.createdAt), setupId: s.setupId, opportunityId: s.opportunityId,
    text: `${clip(s.observation, 300)}${s.relevanceHypothesis ? ` – vermutlich wichtig, weil: ${clip(s.relevanceHypothesis, 140)}` : ""}${s.usageLimit ? ` [Nutzungsgrenze: ${clip(s.usageLimit, 80)}]` : ""}` });
  for (const q of questions) add({ ...base, layer: "AUSSAGE", topic: q.opportunityId ? `Chance ${oppTitle.get(q.opportunityId) ?? ""}`.trim() : "Kunde", source: q.status === "BEANTWORTET" ? "Beantwortete Frage" : "Offene Frage", href: `/setups/${q.setupId}?reiter=wissen`, who: who(q.ownerUserId ?? q.createdBy), at: iso(q.updatedAt), setupId: q.setupId, opportunityId: q.opportunityId,
    text: q.status === "BEANTWORTET" && q.answer ? `${clip(q.question, 160)} → ${clip(q.answer, 200)}` : `Offen: ${clip(q.question, 200)}${q.decisionImpact ? ` (entscheidet über: ${clip(q.decisionImpact, 100)})` : ""}` });
  for (const a of asks) add({ ...base, layer: "AUSSAGE", topic: a.kind.startsWith("CHANCE") ? `Chance ${oppTitle.get(a.subjectId) ?? ""}`.trim() : engName.has(a.subjectId) ? `Einsatz ${engName.get(a.subjectId)}` : "Kunde", source: "Wochenfrage", href: a.link, who: who(a.userId), at: iso(a.answeredAt), engagementId: engName.has(a.subjectId) ? a.subjectId : null, opportunityId: oppTitle.has(a.subjectId) ? a.subjectId : null,
    text: `${clip(a.question, 160)} → ${clip(a.answer, 240)}` });
  for (const r of roundNotes) add({ ...base, layer: "AUSSAGE", topic: "Kunde", source: "Kundenrunde", href: "/kundenrunde", who: who(r.authorUserId), at: iso(r.createdAt), text: clip(r.note, 300) });
  for (const d of decisions) add({ ...base, layer: "AUSSAGE", topic: "Kunde", source: "Entscheidung", href: d.setupId ? `/setups/${d.setupId}` : null, who: who(d.createdBy), at: d.decidedOn ?? iso(d.createdAt), setupId: d.setupId,
    text: `Entschieden: ${clip(d.content, 220)}${d.rationale ? ` – weil ${clip(d.rationale, 120)}` : ""}` });
  const ans = health?.answers;
  if (ans?.feedback) add({ ...base, layer: "AUSSAGE", topic: "Kunde", source: "Health-Angabe Feedback", href: `/kunden/${accountId}/health`, who: who(ans.feedback.by), at: ans.feedback.date ?? iso(ans.feedback.at), text: `Feedback des Kunden: ${feedbackToneLabel[ans.feedback.tone] ?? ans.feedback.tone}${ans.feedback.note ? ` – ${clip(ans.feedback.note, 200)}` : ""}` });
  if (ans?.risks && (ans.risks.items.length || ans.risks.note)) add({ ...base, layer: "AUSSAGE", topic: "Kunde", source: "Health-Angabe Risiken", href: `/kunden/${accountId}/health`, who: who(ans.risks.by), at: iso(ans.risks.at), text: `Bekannte Risiken: ${ans.risks.items.map((r) => riskLabel[r] ?? r).join(", ") || "keine genannt"}${ans.risks.note ? ` – ${clip(ans.risks.note, 200)}` : ""}` });
  if (ans?.listing) add({ ...base, layer: "AUSSAGE", topic: "Kunde", source: "Health-Angabe Listung", href: `/kunden/${accountId}/health`, who: who(ans.listing.by), at: iso(ans.listing.at), text: `Listung: ${listingLabel[ans.listing.status] ?? ans.listing.status}${ans.listing.validUntil ? ` bis ${fmtDate(ans.listing.validUntil)}` : ""}${ans.listing.note ? ` – ${clip(ans.listing.note, 120)}` : ""}` });

  // ── EINSCHÄTZUNGEN ───────────────────────────────────────────────────
  if (health && health.score !== null) add({ ...base, layer: "EINSCHAETZUNG", topic: "Kunde", source: "Health-Check", href: `/kunden/${accountId}/health`, who: null, at: today,
    text: `Health-Check ${health.score} von 100 (${levelLabel[health.level] ?? health.level}, Datenlage ${health.coverage} %)${health.dimensions.filter((d) => d.known && d.points < d.max / 2).length ? `; schwach: ${health.dimensions.filter((d) => d.known && d.points < d.max / 2).map((d) => d.label).join(", ")}` : ""}.` });
  const seenSetup = new Set<string>();
  for (const t of threads) {
    if (seenSetup.has(t.setupId)) continue;
    seenSetup.add(t.setupId);
    add({ ...base, layer: "EINSCHAETZUNG", topic: `Projekt ${setupName.get(t.setupId) ?? ""}`.trim(), source: "Strategiefaden", href: `/setups/${t.setupId}/strategie`, who: who(t.createdBy), at: iso(t.createdAt), setupId: t.setupId, text: `${clip(t.summary, 280)} Nächster Schritt: ${clip(t.nextStep, 140)}` });
    for (const m of ((t.moves as { title?: string; done?: boolean; ownerRole?: string }[] | null) ?? []).filter((m) => m.title && !m.done).slice(0, 3))
      add({ ...base, layer: "PLAN", topic: `Projekt ${setupName.get(t.setupId) ?? ""}`.trim(), source: "Zug im Strategiefaden", href: `/setups/${t.setupId}/strategie`, who: who(t.createdBy), at: iso(t.createdAt), setupId: t.setupId, text: `${clip(m.title, 200)}${m.ownerRole ? ` (${m.ownerRole})` : ""}` });
  }
  const seenOpp = new Set<string>();
  for (const a of advice) {
    if (seenOpp.has(a.opportunityId)) continue;
    seenOpp.add(a.opportunityId);
    add({ ...base, layer: "EINSCHAETZUNG", topic: `Chance ${oppTitle.get(a.opportunityId) ?? ""}`.trim(), source: "Chancen-Berater", href: `/bedarfe/${a.opportunityId}`, who: who(a.createdBy), at: iso(a.createdAt), opportunityId: a.opportunityId, text: `${clip(a.summary, 260)} Nächster Schritt: ${clip(a.nextStep, 140)}` });
  }
  const seenBc = new Set<string>();
  for (const a of bcAdvice) {
    if (seenBc.has(a.opportunityId)) continue;
    seenBc.add(a.opportunityId);
    add({ ...base, layer: "EINSCHAETZUNG", topic: `Chance ${oppTitle.get(a.opportunityId) ?? ""}`.trim(), source: "Buying-Center-Berater", href: `/bedarfe/${a.opportunityId}?reiter=buying`, who: who(a.createdBy), at: iso(a.createdAt), opportunityId: a.opportunityId, text: clip(a.summary, 260) });
  }

  // ── PLAN UND AUFGABEN ────────────────────────────────────────────────
  for (const p of priorities) add({ ...base, layer: "PLAN", topic: "Kunde", source: p.status === "VEREINBART" ? "Vereinbarte Priorität" : "Vorgeschlagene Priorität", href: `/kunden/${accountId}?b=strategie`, who: who(p.createdBy), at: iso(p.updatedAt), setupId: p.setupId,
    text: `${clip(p.title, 160)}${p.rationale ? ` – ${clip(p.rationale, 160)}` : ""}` });
  for (const i of initiatives.filter((x) => !["ERLEDIGT", "VERWORFEN", "ABGESCHLOSSEN"].includes(x.status))) add({ ...base, layer: "PLAN", topic: "Kunde", source: "Kundenagenda", href: `/kunden/${accountId}?b=strategie`, who: who(i.createdBy), at: iso(i.updatedAt),
    text: `${clip(i.title, 160)}${i.dueDate ? ` (bis ${fmtDate(i.dueDate)})` : i.dueHint ? ` (${clip(i.dueHint, 40)})` : ""}${i.description ? ` – ${clip(i.description, 140)}` : ""}` });
  for (const a of actions) add({ ...base, layer: "AUFGABE", topic: a.opportunityId ? `Chance ${oppTitle.get(a.opportunityId) ?? ""}`.trim() : "Kunde", source: "Aufgabe", href: "/meine-arbeit", who: who(a.ownerUserId), at: iso(a.updatedAt), setupId: a.setupId, opportunityId: a.opportunityId,
    text: `${clip(a.title, 180)} – ${who(a.ownerUserId) ?? "?"}, ${a.status === "VORGESCHLAGEN" ? "vorgeschlagen" : "offen"}${a.dueDate ? `, fällig ${fmtDate(a.dueDate)}${a.dueDate < today ? " (überfällig)" : ""}` : ""}` });

  // ── LÜCKEN: was fehlt oder veraltet ist, und wer es am ehesten weiß ──
  const gaps: Gap[] = [];
  const statements = items.filter((i) => i.layer === "AUSSAGE" && i.at).map((i) => i.at!).sort().reverse();
  const lastStatementAt = statements[0] ?? null;
  // gleiche Person mit zwei Einsätzen: Einsatz dazuschreiben
  const twice = new Set(engs.map((e) => e.personName).filter((n, i, a) => a.indexOf(n) !== i));
  const label = (e: (typeof engs)[number]) => (twice.has(e.personName) ? `${e.personName} (${e.title.replace(e.personName, "").replace(/^[\s–-]+|[\s–-]+$/g, "") || "Einsatz"})` : e.personName);
  for (const e of engs) {
    if (!e.contacts.renewal) gaps.push({ text: `Verlängerungs-Ansprechpartner für ${label(e)} fehlt`, href: `/einsaetze/${e.id}#verlaengerung`, who: "BD" });
    const lastCk = checkins.filter((c) => c.engagementId === e.id && c.side === "KUNDE").map((c) => iso(c.heldAt ?? c.updatedAt)!).sort().reverse()[0];
    const age = ageOf(lastCk ?? null);
    if (age === null || age > 42) gaps.push({ text: age === null ? `Zu ${label(e)} ist noch keine Kundenstimmung festgehalten` : `Kundenstimmung zu ${label(e)} ist ${age} Tage alt`, href: `/einsaetze/${e.id}#checkins`, who: "BETREUUNG" });
  }
  for (const o of opps.filter((x) => x.status !== "BEAUFTRAGT")) {
    if (["BESTAETIGT", "PROFIL_ANGEBOT_VORGESTELLT", "AUSWAHL_BESTELLUNG"].includes(o.status) && !participations.some((p) => p.opportunityId === o.id)) gaps.push({ text: `Buying Center von „${o.title}“ ist leer`, href: `/bedarfe/${o.id}?reiter=buying`, who: "BD" });
  }
  if (setups.length && !threads.length) gaps.push({ text: "Noch kein Strategiefaden zu diesem Kunden", href: setups[0] ? `/setups/${setups[0].id}/strategie` : null, who: "PRINCIPAL" });
  const ageLast = ageOf(lastStatementAt);
  if ((engs.length || opps.length) && (ageLast === null || ageLast > 30)) gaps.push({ text: ageLast === null ? "Noch keine Aussage von Beteiligten festgehalten" : `Letzte Aussage über den Kunden ist ${ageLast} Tage alt`, href: null, who: "KONTAKTPATE" });
  for (const q of (health?.questions ?? []).slice(0, 2)) gaps.push({ text: `Health-Check: ${q.text}`, href: `/kunden/${accountId}/health`, who: "BD" });

  // Reihenfolge innerhalb jeder Schicht: jüngstes zuerst
  const order: Layer[] = ["FAKT", "AUSSAGE", "EINSCHAETZUNG", "PLAN", "AUFGABE"];
  const sorted = items.sort((x, y) => order.indexOf(x.layer) - order.indexOf(y.layer) || (y.at ?? "").localeCompare(x.at ?? ""));
  const prefix: Record<Layer, string> = { FAKT: "F", AUSSAGE: "A", EINSCHAETZUNG: "E", PLAN: "P", AUFGABE: "T" };
  const nums: Record<string, number> = {};
  const withKeys: PictureItem[] = sorted.map((i) => { nums[i.layer] = (nums[i.layer] ?? 0) + 1; return { ...i, key: `${prefix[i.layer]}${nums[i.layer]}`, ageDays: ageOf(i.at) }; });
  const counts = Object.fromEntries(order.map((l) => [l, withKeys.filter((i) => i.layer === l).length])) as Record<Layer, number>;
  return {
    account: { id: account.id, name: account.name, orgType: account.orgType, bdUserId: account.responsibleBdUserId ?? null, bdName: who(account.responsibleBdUserId) },
    today,
    items: withKeys,
    gaps,
    health: health ? { score: health.score, level: health.level, coverage: health.coverage } : null,
    counts,
    lastStatementAt,
    setupIds: sIds,
  };
}

export function ageLabel(days: number | null): string {
  if (days === null) return "";
  if (days === 0) return "heute";
  if (days === 1) return "gestern";
  if (days < 14) return `vor ${days} Tagen`;
  if (days < 60) return `vor ${Math.round(days / 7)} Wochen`;
  return `vor ${Math.round(days / 30)} Monaten`;
}

/**
 * Textfassung für die KI: Zeilen „[A3|AUSSAGE|Check-in Kunde · David Demo · vor 2 Wochen] …“. Höchstens `max` Zeilen –
 * Fakten und Aufgaben vollständig (sie sind kurz und verhindern Doppelungen), danach die jüngsten Aussagen, dann
 * Einschätzungen und Plan.
 */
export function pictureText(p: AccountPicture, max = 45): string {
  const pick = (l: Layer, n: number) => p.items.filter((i) => i.layer === l).slice(0, n);
  const chosen = [...pick("FAKT", 14), ...pick("AUFGABE", 10), ...pick("AUSSAGE", 14), ...pick("EINSCHAETZUNG", 6), ...pick("PLAN", 8)].slice(0, max);
  const lines = chosen.map((i) => `[${i.key}|${i.layer}|${[i.source, i.who, ageLabel(i.ageDays)].filter(Boolean).join(" · ")}] ${i.text}`);
  if (p.gaps.length) lines.push(`Lücken: ${p.gaps.slice(0, 6).map((g) => g.text).join(" | ")}`);
  return [`=== KUNDENBILD ${p.account.name} (Stand ${fmtDate(p.today)}; BD ${p.account.bdName ?? "offen"}) ===`, ...lines].join("\n");
}

/** Wochenfragen (e91): wann zuletzt etwas dokumentiert wurde – je Kunde, Chance und Einsatz, ohne Sichtbarkeitsprüfung (Systemlauf). */
export async function recentlyDocumented(workspaceId: string, sinceDays: number): Promise<{ byAccount: Map<string, string>; bySubject: Map<string, string> }> {
  const since = new Date(Date.now() - sinceDays * DAY);
  const [signals, questions, checkins, notes, advice, setups, engs] = await Promise.all([
    db.query.signals.findMany({ where: and(eq(schema.signals.workspaceId, workspaceId), gte(schema.signals.createdAt, since)), columns: { setupId: true, opportunityId: true, createdAt: true } }),
    db.query.openQuestions.findMany({ where: and(eq(schema.openQuestions.workspaceId, workspaceId), gte(schema.openQuestions.updatedAt, since)), columns: { setupId: true, opportunityId: true, updatedAt: true } }),
    db.query.checkins.findMany({ where: and(eq(schema.checkins.workspaceId, workspaceId), eq(schema.checkins.status, "ERLEDIGT"), gte(schema.checkins.updatedAt, since)), columns: { engagementId: true, side: true, note: true, updatedAt: true } }),
    db.query.roundNotes.findMany({ where: and(eq(schema.roundNotes.workspaceId, workspaceId), gte(schema.roundNotes.createdAt, since)), columns: { accountId: true, createdAt: true } }),
    db.query.opportunityAdvice.findMany({ where: and(eq(schema.opportunityAdvice.workspaceId, workspaceId), gte(schema.opportunityAdvice.createdAt, since)), columns: { opportunityId: true, createdAt: true } }),
    db.query.projectSetups.findMany({ where: eq(schema.projectSetups.workspaceId, workspaceId), columns: { id: true, accountId: true } }),
    db.query.engagements.findMany({ where: eq(schema.engagements.workspaceId, workspaceId), columns: { id: true, accountId: true } }),
  ]);
  const acc = new Map(setups.map((s) => [s.id, s.accountId]));
  const engAcc = new Map(engs.map((e) => [e.id, e.accountId]));
  const byAccount = new Map<string, string>();
  const bySubject = new Map<string, string>();
  const put = (m: Map<string, string>, k: string | null | undefined, d: Date) => { if (!k) return; const v = d.toISOString().slice(0, 10); if (v > (m.get(k) ?? "")) m.set(k, v); };
  for (const s of signals) { put(byAccount, acc.get(s.setupId), s.createdAt); put(bySubject, s.opportunityId, s.createdAt); }
  for (const q of questions) { put(byAccount, acc.get(q.setupId), q.updatedAt); put(bySubject, q.opportunityId, q.updatedAt); }
  for (const c of checkins) { if (!c.note) continue; put(byAccount, engAcc.get(c.engagementId), c.updatedAt); if (c.side === "KUNDE") put(bySubject, c.engagementId, c.updatedAt); }
  for (const n of notes) put(byAccount, n.accountId, n.createdAt);
  for (const a of advice) put(bySubject, a.opportunityId, a.createdAt);
  return { byAccount, bySubject };
}

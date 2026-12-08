import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { fmtDate, opportunityStatusLabel } from "@/lib/labels";
import { recordAudit } from "@/modules/audit/audit";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { listVisibleAccounts } from "@/modules/accounts/service";
import { getAIProvider } from "@/modules/ai";
import type { AIProvider } from "@/modules/ai/provider";
import { runAiJob } from "@/modules/ai/jobs";
import { developmentCategories, developmentProposalSchema, type DevelopmentCategory } from "@/modules/ai/schemas";
import { listEngagements } from "@/modules/engagements/service";
import { chanceFacts } from "@/modules/opportunities/facts";
import { computeHealthFor } from "@/modules/health/service";
import { notify } from "@/modules/notifications/service";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { knowledgeFor } from "@/modules/asks/service";
import { accountPicture, pictureText, type AccountPicture } from "@/modules/picture/service";
import { regel } from "@/modules/kennzahlen/regeln";
import { OFFENE_STUFEN } from "@/modules/kennzahlen/chancen";
import { HEALTH_SATTELFEST_AB, healthStufe } from "@/modules/kennzahlen/health";

/**
 * e89: KI-Vorschläge zur Kundenentwicklung. Principal oder Geschäftsführung stoßen sie an – für einen Kunden oder für
 * alle Kunden eines BD –, prüfen jeden Zug und weisen ihn dem BD als Aufgabe zu oder verwerfen ihn mit Grund. Die KI
 * vergibt nie selbst Aufgaben.
 *
 * Lernen: Jeder Vorschlag behält sein Schicksal (zugewiesen, geändert, verworfen mit Grund; erledigt über die Aufgabe).
 * Daraus entsteht die „Erfahrung“, die jeder neue Vorschlag mitbekommt – die KI als Text, der regelbasierte Weg als
 * Reihenfolge. Ohne KI-Anbieter entstehen die Vorschläge regelbasiert aus demselben Lagebild.
 */

export const DEVELOPMENT_PROMPT_VERSION = "development.v1";
export type AiMoveRow = typeof schema.aiMoves.$inferSelect;

export const categoryLabel: Record<string, string> = {
  VERLAENGERUNG: "Verlängerung",
  ANSPRECHPARTNER: "Ansprechpartner",
  CHANCE: "Chance voranbringen",
  PIPELINE_PFLEGE: "Pipeline pflegen",
  KONTAKT: "Kontakt halten",
  HEALTH: "Health-Check",
  AUSBAU: "Ausbau",
  SONSTIGES: "Sonstiges",
};
export const rejectReasons = ["Schon erledigt", "Nicht relevant", "Falscher Zeitpunkt", "Sachlich falsch", "Macht jemand anderes"] as const;

/** Wer Vorschläge anstoßen und zuweisen darf: Geschäftsführung überall, Principals an ihren Kunden. */
export function canLeadDevelopment(actor: Actor, accountId?: string): boolean {
  return hasRole(actor, "CEO") || (accountId ? hasRole(actor, "PRINCIPAL", accountId) : actor.roles.has("PRINCIPAL") || [...actor.accountRoles.values()].some((r) => r.has("PRINCIPAL")));
}

type Line = { key: string; category: DevelopmentCategory; /** e91: Quelle des Belegs und Gegenstand (für Abgleich mit offenen Aufgaben) */ source?: string; subject?: string; opportunityId?: string | null; accountId: string; accountName: string; setupId: string | null; bdUserId: string | null; fact: string; step: string; weight: number; dueInDays: number };

/** Grundgewicht je Art – Fristen und Umsatz zuerst, Pflege zuletzt. */
const BASE: Record<DevelopmentCategory, number> = { VERLAENGERUNG: 100, CHANCE: 70, KONTAKT: 60, AUSBAU: 55, HEALTH: 45, PIPELINE_PFLEGE: 35, ANSPRECHPARTNER: 30, SONSTIGES: 10 };

/** Lagebild der Kunden als Zeilen „Sachverhalt → naheliegender Schritt“. Keine Einkaufssätze, keine Personenbewertung. */
export async function situation(actor: Actor, accountIds: string[]): Promise<Line[]> {
  if (!accountIds.length) return [];
  const accounts = (await listVisibleAccounts(actor)).filter((a) => accountIds.includes(a.id));
  const ids = accounts.map((a) => a.id);
  if (!ids.length) return [];
  const [engs, opps, setups, health, lastActions] = await Promise.all([
    listEngagements(actor, "laufend").then((r) => r.items.filter((e) => ids.includes(e.accountId))),
    db.query.opportunities.findMany({ where: and(inArray(schema.opportunities.accountId, ids), inArray(schema.opportunities.status, [...OFFENE_STUFEN])) }),
    db.query.projectSetups.findMany({ where: inArray(schema.projectSetups.accountId, ids), columns: { id: true, accountId: true, name: true, status: true, updatedAt: true } }),
    computeHealthFor(accounts.map((a) => ({ id: a.id, name: a.name }))).catch(() => []),
    db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.workspaceId, actor.workspaceId), gte(schema.auditEvents.at, new Date(Date.now() - 60 * 86400000))), columns: { objectId: true, at: true, actorUserId: true }, orderBy: desc(schema.auditEvents.at), limit: 4000 }),
  ]);
  const facts = await chanceFacts(opps);
  const out: Omit<Line, "key">[] = [];
  for (const a of accounts) {
    const mySetups = setups.filter((s) => s.accountId === a.id && s.status !== "ARCHIVIERT");
    const fallbackSetup = mySetups[0]?.id ?? null;
    const base = { accountId: a.id, accountName: a.name, bdUserId: a.responsibleBdUserId ?? null };
    const myEngs = engs.filter((e) => e.accountId === a.id);
    const myOpps = opps.filter((o) => o.accountId === a.id);

    // Verlängerungen: Ende in acht Wochen und noch nicht entschieden
    for (const e of myEngs) {
      // e153: dieselbe Regel wie überall (kennzahlen/regeln)
      if (regel.endetOhneEntscheidung(e) && e.plannedEnd && e.daysToEnd !== null) {
        const talking = ["IN_ABSTIMMUNG", "ANGEBOTEN"].includes(e.renewalStatus ?? "");
        out.push({ ...base, category: "VERLAENGERUNG", source: "Einsatzakte", subject: e.personName, setupId: e.setupId, weight: BASE.VERLAENGERUNG + Math.max(0, 56 - e.daysToEnd), dueInDays: e.daysToEnd <= 21 ? 2 : 5,
          fact: `Einsatz ${e.personName} bei ${a.name} endet am ${fmtDate(e.plannedEnd)}, Verlängerung ${talking ? "in Abstimmung, noch nicht bestätigt" : "noch nicht geklärt"}${e.contacts.renewal ? `; Ansprechpartner ${e.contacts.renewal.name}` : "; kein Verlängerungs-Ansprechpartner hinterlegt"}`,
          step: talking ? `Verlängerung von ${e.personName} mit dem Kunden zum Abschluss bringen` : `Verlängerung von ${e.personName} mit dem Kunden klären` });
      }
    }
    // Ansprechpartner fehlt – ein Zug je Kunde
    const noContact = myEngs.filter((e) => !e.contacts.renewal);
    if (noContact.length) out.push({ ...base, category: "ANSPRECHPARTNER", source: "Einsatzakten", subject: "Ansprechpartner", setupId: noContact[0]!.setupId, weight: BASE.ANSPRECHPARTNER + noContact.length, dueInDays: 10,
      fact: `Bei ${noContact.length} von ${myEngs.length} laufenden Einsätzen bei ${a.name} fehlt der Verlängerungs-Ansprechpartner (${[...new Set(noContact.map((e) => e.personName))].slice(0, 4).join(", ")})`,
      step: `Verlängerungs-Ansprechpartner bei ${a.name} hinterlegen` });
    // Chancen: Stufe hängt nach, oder steht seit zwei Wochen
    const lag = myOpps.filter((o) => facts.get(o.id)?.stageLag);
    if (lag.length) out.push({ ...base, category: "PIPELINE_PFLEGE", source: "Chancen", subject: "Beauftragung", opportunityId: lag.length === 1 ? lag[0]!.id : null, setupId: lag[0]!.setupId, weight: BASE.PIPELINE_PFLEGE + lag.length, dueInDays: 7,
      fact: `Bei ${lag.length} ${lag.length === 1 ? "Chance" : "Chancen"} von ${a.name} läuft der Einsatz schon, die Stufe steht noch davor (${lag.slice(0, 3).map((o) => o.title).join(", ")})`,
      step: `Beauftragung an ${lag.length === 1 ? `„${lag[0]!.title}“` : `${lag.length} Chancen bei ${a.name}`} nachziehen` });
    for (const o of myOpps) {
      const f = facts.get(o.id);
      if (!f || f.stageLag || f.daysInStage < 14) continue;
      out.push({ ...base, category: "CHANCE", source: "Chance", subject: o.title, opportunityId: o.id, setupId: o.setupId, weight: BASE.CHANCE + Math.min(30, f.daysInStage), dueInDays: 5,
        fact: `Chance „${o.title}“ bei ${a.name} steht seit ${f.daysInStage} Tagen auf „${opportunityStatusLabel[o.status] ?? o.status}“${f.planned ? `; geplant: ${f.planned.title}` : "; nichts geplant"}`,
        step: `Chance „${o.title}“ voranbringen: ${f.next ?? "nächsten Schritt festlegen"}` });
    }
    // Kontakt: seit mehr als zwei Wochen nichts dokumentiert
    const touched = new Set([a.id, ...mySetups.map((s) => s.id), ...myOpps.map((o) => o.id), ...myEngs.map((e) => e.id)]);
    const last = lastActions.find((x) => x.actorUserId && touched.has(x.objectId))?.at ?? null;
    const silent = last ? Math.floor((Date.now() - last.getTime()) / 86400000) : 61;
    if (silent > 14 && (myEngs.length || myOpps.length)) out.push({ ...base, category: "KONTAKT", source: "Protokoll der Anwendung", setupId: fallbackSetup, weight: BASE.KONTAKT + Math.min(30, silent), dueInDays: 5,
      fact: `Bei ${a.name} ist seit ${silent > 60 ? "über 60" : silent} Tagen nichts dokumentiert (${myEngs.length} laufende Einsätze, ${myOpps.length} offene Chancen)`,
      step: `Bei ${a.name} melden und den Stand festhalten` });
    // Health-Check
    const h = health.find((x) => x.accountId === a.id);
    if (h && h.score !== null && healthStufe(h.score) !== "SATTELFEST") out.push({ ...base, category: "HEALTH", source: "Health-Check", subject: "Health", setupId: fallbackSetup, weight: BASE.HEALTH + (HEALTH_SATTELFEST_AB - h.score), dueInDays: 7,
      fact: `Health-Check ${a.name}: ${h.score} von 100${h.questions.length ? `, ${h.questions.length} Angaben offen (${h.questions.slice(0, 2).map((q) => q.text).join(" · ")})` : ""}`,
      step: h.questions.length ? `Health-Check bei ${a.name} vervollständigen und das größte Risiko ansprechen` : `Größtes Risiko im Health-Check von ${a.name} mit dem Kunden ansprechen` });
    // Ausbau: Einsätze laufen, aber keine Chance in Arbeit
    if (myEngs.length > 0 && myOpps.filter((o) => !facts.get(o.id)?.stageLag).length === 0) out.push({ ...base, category: "AUSBAU", source: "Einsätze und Chancen", setupId: fallbackSetup, weight: BASE.AUSBAU + myEngs.length, dueInDays: 14,
      fact: `Bei ${a.name} laufen ${myEngs.length} Einsätze, aber es gibt keine offene Chance auf weitere Rollen`,
      step: `Bei ${a.name} nach weiterem Bedarf im Team fragen` });
  }
  return out.sort((x, y) => y.weight - x.weight).map((l, i) => ({ ...l, key: `K${i + 1}` }));
}

export type Experience = { category: string; assigned: number; rejected: number; done: number; reasons: string[] }[];

/** Erfahrung der letzten 180 Tage: je Art zugewiesen, verworfen (mit Gründen), erledigt. */
export async function experience(workspaceId: string): Promise<Experience> {
  const rows = await db.query.aiMoves.findMany({ where: and(eq(schema.aiMoves.workspaceId, workspaceId), inArray(schema.aiMoves.status, ["ZUGEWIESEN", "VERWORFEN"]), gte(schema.aiMoves.createdAt, new Date(Date.now() - 180 * 86400000))) });
  const actionIds = rows.map((r) => r.actionId).filter((x): x is string => !!x);
  const done = new Set((actionIds.length ? await db.query.actions.findMany({ where: and(inArray(schema.actions.id, actionIds), eq(schema.actions.status, "ERLEDIGT")), columns: { id: true } }) : []).map((a) => a.id));
  return developmentCategories.map((c) => {
    const mine = rows.filter((r) => r.category === c);
    return { category: c, assigned: mine.filter((r) => r.status === "ZUGEWIESEN").length, rejected: mine.filter((r) => r.status === "VERWORFEN").length, done: mine.filter((r) => r.actionId && done.has(r.actionId)).length, reasons: [...new Set(mine.filter((r) => r.rejectReason).map((r) => r.rejectReason!))].slice(0, 3) };
  }).filter((e) => e.assigned + e.rejected > 0);
}

export function experienceText(exp: Experience): string {
  return exp.map((e) => `${categoryLabel[e.category] ?? e.category} (${e.category}): ${e.assigned} zugewiesen, davon ${e.done} erledigt; ${e.rejected} verworfen${e.reasons.length ? ` – Gründe: ${e.reasons.join(", ")}` : ""}`).join("\n");
}

/** Gelerntes Gewicht: Arten, die hier meist verworfen werden, rücken nach hinten; was erledigt wird, nach vorn. */
export function learnedFactor(exp: Experience, category: string): number {
  const e = exp.find((x) => x.category === category);
  if (!e || e.assigned + e.rejected < 4) return 1;
  const accept = e.assigned / (e.assigned + e.rejected);
  const doneRate = e.assigned ? e.done / e.assigned : 0;
  return Math.max(0.3, Math.min(1.5, 0.4 + accept + 0.3 * doneRate));
}

const lineText = (l: Line) => `[${l.key}|${l.category}] ${l.fact} → ${l.step}`;

export type ProposeResult = { batchId: string; created: number; source: "KI" | "REGEL"; note: string };

/** Vorschläge anstoßen – für einen Kunden oder für alle Kunden eines BD. Offene Vorschläge desselben Zuschnitts werden ersetzt. */
export async function proposeDevelopment(actor: Actor, target: { accountId?: string; bdUserId?: string }, deps: { provider?: AIProvider } = {}): Promise<ProposeResult> {
  const visible = (await listVisibleAccounts(actor)).filter((a) => a.status !== "ARCHIVED");
  let accounts = visible;
  let scope: "KUNDE" | "BD" = "KUNDE";
  let subject = "";
  if (target.accountId) {
    accounts = visible.filter((a) => a.id === target.accountId);
    if (!accounts.length) throw new NotFoundError("Kunde");
    if (!canLeadDevelopment(actor, target.accountId)) throw new ForbiddenError("Vorschläge zur Kundenentwicklung stoßen Principal und Geschäftsführung an.");
    subject = accounts[0]!.name;
  } else if (target.bdUserId) {
    scope = "BD";
    accounts = visible.filter((a) => a.responsibleBdUserId === target.bdUserId && canLeadDevelopment(actor, a.id));
    const bd = await db.query.users.findFirst({ where: and(eq(schema.users.id, target.bdUserId), eq(schema.users.workspaceId, actor.workspaceId)), columns: { displayName: true } });
    if (!bd) throw new NotFoundError("BD");
    if (!accounts.length) throw new ForbiddenError("Für diesen BD siehst du keine Kunden, an denen du Principal bist.");
    subject = bd.displayName;
  } else throw new ValidationError("Bitte einen Kunden oder einen BD wählen.");

  const exp = await experience(actor.workspaceId);
  // e91: das Kundenbild je Kunde – Aussagen, Einschätzungen, Plan und offene Aufgaben mit Quelle und Alter
  const pictures = (await Promise.all(accounts.slice(0, 12).map((a) => accountPicture(actor, a.id).catch(() => null)))).filter((p): p is AccountPicture => !!p);
  const pictureOf = new Map(pictures.map((p) => [p.account.id, p]));
  // Was schon jemand tut, wird nicht noch einmal vorgeschlagen: offene Aufgabe zur selben Chance oder zum selben Gegenstand
  const coveredBy = (l: Omit<Line, "key">): string | null => {
    const tasks = pictureOf.get(l.accountId)?.items.filter((i) => i.layer === "AUFGABE") ?? [];
    const hit = tasks.find((t) => (l.opportunityId && t.opportunityId === l.opportunityId) || (l.subject && l.subject.length > 3 && t.text.toLowerCase().includes(l.subject.toLowerCase())));
    return hit ? hit.text : null;
  };
  const weighted = (await situation(actor, accounts.map((a) => a.id)))
    .map((l) => { const cov = coveredBy(l); return { ...l, weight: l.weight * learnedFactor(exp, l.category) * (cov ? 0.25 : 1), fact: cov ? `${l.fact} – dazu gibt es schon eine offene Aufgabe: ${cov}` : l.fact, covered: !!cov }; })
    .sort((x, y) => y.weight - x.weight);
  // Mischung statt Serie: je Art zunächst höchstens drei, der Rest dahinter – sonst verdrängen z. B. Verlängerungen alles andere
  const seen = new Map<string, number>();
  const front: typeof weighted = [];
  const rest: typeof weighted = [];
  // Abgedecktes bleibt draußen – die KI sieht die Aufgabe im Kundenbild (T…) und kann bei Überfälligem nachhaken lassen
  for (const l of weighted.filter((x) => !x.covered)) { const n = seen.get(l.category) ?? 0; seen.set(l.category, n + 1); (n < 3 ? front : rest).push(l); }
  const lines = [...front, ...rest].map((l, i) => ({ ...l, key: `K${i + 1}` }));
  if (!lines.length) return { batchId: "", created: 0, source: "REGEL", note: weighted.length ? `Für ${subject} ist alles, was das Lagebild hergibt, schon als offene Aufgabe in Arbeit.` : `Für ${subject} gibt es gerade keinen Ansatzpunkt: keine Frist, keine hängende Chance, keine Lücke.` };
  const maxMoves = scope === "BD" ? 6 : 5;
  const byKey = new Map(lines.map((l) => [l.key, l]));
  type Draft = { title: string; why: string; category: DevelopmentCategory; line: Line; dueInDays: number };
  let drafts: Draft[] = lines.filter((l) => !l.covered).slice(0, maxMoves).map((l) => ({ title: l.step, why: l.fact, category: l.category, line: l, dueInDays: l.dueInDays }));
  // Kundenbild-Zeilen als Belege: bei mehreren Kunden mit Kennung je Kunde (B1A3 = Kunde 1, Aussage 3)
  const pictureLine = new Map<string, Line>();
  const pictureTexts = pictures.map((p, idx) => {
    const pre = pictures.length > 1 ? `B${idx + 1}` : "";
    for (const it of p.items) pictureLine.set(`${pre}${it.key}`, { key: `${pre}${it.key}`, category: "SONSTIGES", accountId: p.account.id, accountName: p.account.name, setupId: it.setupId ?? p.setupIds[0] ?? null, bdUserId: p.account.bdUserId, opportunityId: it.opportunityId, fact: it.text, step: "", weight: 0, dueInDays: 7, source: [it.source, it.who, it.at ? fmtDate(it.at) : null].filter(Boolean).join(", ") });
    return pre ? pictureText(p, 30).replace(/^\[([A-Z])(\d+)\|/gm, `[${pre}$1$2|`) : pictureText(p, 45);
  });
  let source: "KI" | "REGEL" = "REGEL";
  let aiJobId: string | null = null;
  let note = "";
  const provider = deps.provider ?? getAIProvider();
  if (provider.info().enabled && provider.planDevelopment) {
    // e90: Auskünfte aus den Wochenfragen (letzte 60 Tage) – was die Beteiligten selbst gesagt haben
    const told = (await knowledgeFor(accounts.map((a) => a.id))).slice(0, 25).map((k) => `Auskunft ${k.who} am ${fmtDate(k.at.toISOString().slice(0, 10))} (${accounts.find((a) => a.id === k.accountId)?.name ?? "?"}) – ${k.question} Antwort: ${k.answer}`);
    const input = { scope, subject, situationText: lines.slice(0, 40).map(lineText).join("\n"), pictureText: pictureTexts.join("\n\n"), knowledgeText: told.join("\n"), experienceText: experienceText(exp), maxMoves };
    try {
      const run = await runAiJob(actor, { task: "DEVELOPMENT", promptVersion: DEVELOPMENT_PROMPT_VERSION, inputText: JSON.stringify(input), dedupeKey: `development:${target.accountId ?? target.bdUserId}:${Date.now()}`, provider }, async (p, opts) => {
        const parsed = developmentProposalSchema.safeParse(await p.planDevelopment!(input, opts));
        if (!parsed.success) throw new ValidationError("Die KI-Antwort entsprach nicht dem Schema.");
        let rejected = 0;
        const ok: Draft[] = [];
        for (const m of parsed.data.moves) {
          const refs = m.refs.map((r) => r.replace(/[[\]\s]/g, ""));
          // ein Zug braucht eine Zeile aus Lagebild oder Kundenbild; Belege aus beiden werden zusammengeführt
          const line = refs.map((r) => byKey.get(r)).find(Boolean) ?? refs.map((r) => pictureLine.get(r)).find(Boolean);
          if (!line) { rejected++; continue; }
          const extra = refs.map((r) => pictureLine.get(r)).filter((x): x is Line => !!x && x !== line).map((x) => `${x.source}: ${x.fact}`);
          ok.push({ title: m.title, why: m.why || line.fact, category: m.category, line: extra.length ? { ...line, fact: `${line.fact} | ${extra.join(" | ")}`.slice(0, 600) } : line, dueInDays: m.dueInDays });
        }
        return { result: { ok: ok.slice(0, maxMoves), rejected }, itemCount: ok.length, rejectedCount: rejected };
      });
      if (run.result.ok.length) { drafts = run.result.ok; source = "KI"; aiJobId = run.jobId; }
      if (run.result.rejected) note = `${run.result.rejected} Vorschlag/Vorschläge ohne Bezug zum Lagebild wurden verworfen.`;
    } catch (e) {
      note = `KI nicht erreichbar – Vorschläge regelbasiert aus dem Lagebild (${(e as Error).message.slice(0, 80)}).`;
    }
  } else note = "KI deaktiviert – Vorschläge regelbasiert aus dem Lagebild.";

  if (!drafts.length) return { batchId: "", created: 0, source, note: `Für ${subject} ist alles, was das Lagebild hergibt, schon als offene Aufgabe in Arbeit.` };
  const batchId = randomUUID();
  const today = todayIso();
  await db.transaction(async (tx) => {
    // offene Vorschläge desselben Zuschnitts ersetzen – sonst stapeln sich Wiederholungen
    await tx.delete(schema.aiMoves).where(and(eq(schema.aiMoves.workspaceId, actor.workspaceId), eq(schema.aiMoves.status, "OFFEN"), eq(schema.aiMoves.createdBy, actor.userId), inArray(schema.aiMoves.accountId, accounts.map((a) => a.id))));
    await tx.insert(schema.aiMoves).values(drafts.map((d) => ({ workspaceId: actor.workspaceId, batchId, origin: scope, accountId: d.line.accountId, setupId: d.line.setupId, forUserId: scope === "BD" ? target.bdUserId! : d.line.bdUserId, category: d.category, title: d.title.slice(0, 200), why: d.why.slice(0, 600), evidence: `${d.line.source ? `${d.line.source}: ` : ""}${d.line.fact}`.slice(0, 600), dueDate: plusDaysIso(today, d.dueInDays), source, aiJobId, createdBy: actor.userId })));
    await recordAudit(tx, actor, "development.proposed", "ACCOUNT", accounts[0]!.id, { zuschnitt: scope, anzahl: drafts.length, quelle: source });
  });
  return { batchId, created: drafts.length, source, note };
}

export const decideInput = z.object({
  moveId: z.string().min(1),
  decision: z.enum(["ZUWEISEN", "VERWERFEN"]),
  title: z.string().trim().max(200).optional().or(z.literal("")),
  forUserId: z.string().optional().or(z.literal("")),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal("")),
  reason: z.string().trim().max(200).optional().or(z.literal("")),
});

/** Prüfen: als Aufgabe zuweisen (ggf. geändert) oder mit Grund verwerfen. */
export async function decideMove(actor: Actor, raw: unknown): Promise<AiMoveRow> {
  const p = decideInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues.map((i) => i.message).join("; "));
  const i = p.data;
  const m = await db.query.aiMoves.findFirst({ where: and(eq(schema.aiMoves.id, i.moveId), eq(schema.aiMoves.workspaceId, actor.workspaceId)) });
  if (!m) throw new NotFoundError("Vorschlag");
  if (!canLeadDevelopment(actor, m.accountId)) throw new ForbiddenError("Vorschläge prüfen Principal und Geschäftsführung.");
  if (m.status !== "OFFEN") throw new ValidationError("Über diesen Vorschlag ist schon entschieden.");
  if (i.decision === "VERWERFEN") {
    const [u] = await db.update(schema.aiMoves).set({ status: "VERWORFEN", rejectReason: i.reason || "ohne Grund", decidedBy: actor.userId, decidedAt: new Date() }).where(eq(schema.aiMoves.id, m.id)).returning();
    return u!;
  }
  const owner = i.forUserId || m.forUserId;
  if (owner && !(await db.query.users.findFirst({ where: and(eq(schema.users.id, owner), eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true } }))) throw new ValidationError("Verantwortliche Person nicht gefunden.");
  if (!owner) throw new ValidationError("Bitte wählen, wer die Aufgabe bekommt – am Kunden ist kein BD hinterlegt.");
  if (!m.setupId) throw new ValidationError("Der Kunde hat noch kein Projekt – Aufgaben hängen an einem Projekt. Bitte zuerst ein Projekt anlegen.");
  const title = i.title || m.title;
  // Zuweisen ist Führungsaufgabe: Principal und Geschäftsführung brauchen dafür kein Bearbeitungsrecht am Projekt
  const due = i.dueDate || m.dueDate || plusDaysIso(todayIso(), 7);
  const action = await db.transaction(async (tx) => {
    const [a] = await tx.insert(schema.actions).values({ workspaceId: actor.workspaceId, setupId: m.setupId, title, agreement: `Aus der Kundenentwicklung (${actor.displayName}): ${m.why}`.slice(0, 1000), ownerUserId: owner, status: "ANGENOMMEN", dueDate: due, priority: m.category === "VERLAENGERUNG" ? "HOCH" : "NORMAL", createdBy: actor.userId }).returning();
    await recordAudit(tx, actor, "action.created", "ACTION", a!.id, { status: "ANGENOMMEN", owner, quelle: "Kundenentwicklung" });
    if (owner !== actor.userId) await notify(tx, { workspaceId: actor.workspaceId, userIds: [owner], kind: "ZUGEWIESEN", title: `Aufgabe von ${actor.displayName}: ${title}`, link: "/meine-arbeit", actorUserId: actor.userId });
    return a!;
  });
  const [u] = await db.update(schema.aiMoves).set({ status: "ZUGEWIESEN", title, forUserId: owner, dueDate: i.dueDate || m.dueDate, edited: title !== m.title || owner !== m.forUserId, actionId: action.id, decidedBy: actor.userId, decidedAt: new Date() }).where(eq(schema.aiMoves.id, m.id)).returning();
  return u!;
}

export type MoveView = AiMoveRow & { accountName: string; forName: string | null; actionStatus: string | null; /** e141: der Sachverhalt gilt nach heutigem Stand nicht mehr (z. B. Verlängerung inzwischen entschieden) */ outdated?: boolean };

/** Für die Prüfseite: offene Vorschläge (eigene; Geschäftsführung alle), jüngst Entschiedenes und die Trefferquote. */
export async function developmentOverview(actor: Actor) {
  if (!canLeadDevelopment(actor)) throw new ForbiddenError("Die Kundenentwicklung sehen Principal und Geschäftsführung.");
  const visible = new Map((await listVisibleAccounts(actor)).map((a) => [a.id, a]));
  const all = (await db.query.aiMoves.findMany({ where: and(eq(schema.aiMoves.workspaceId, actor.workspaceId), gte(schema.aiMoves.createdAt, new Date(Date.now() - 180 * 86400000))), orderBy: desc(schema.aiMoves.createdAt) }))
    .filter((m) => visible.has(m.accountId) && (hasRole(actor, "CEO") || m.createdBy === actor.userId || canLeadDevelopment(actor, m.accountId)));
  const userIds = [...new Set(all.flatMap((m) => [m.forUserId, m.createdBy]).filter((x): x is string => !!x))];
  const users = new Map((userIds.length ? await db.query.users.findMany({ where: inArray(schema.users.id, userIds), columns: { id: true, displayName: true } }) : []).map((u) => [u.id, u.displayName]));
  const actionIds = all.map((m) => m.actionId).filter((x): x is string => !!x);
  const actionStatus = new Map((actionIds.length ? await db.query.actions.findMany({ where: inArray(schema.actions.id, actionIds), columns: { id: true, status: true } }) : []).map((a) => [a.id, a.status as string]));
  const view = (m: AiMoveRow): MoveView => ({ ...m, accountName: visible.get(m.accountId)?.name ?? "?", forName: m.forUserId ? users.get(m.forUserId) ?? null : null, actionStatus: m.actionId ? actionStatus.get(m.actionId) ?? null : null });
  // e141: ein offener Vorschlag zur Verlängerung wird gegen den heutigen Stand geprüft – ist die Verlängerung
  // inzwischen entschieden, steht das am Vorschlag, statt dass er dem Einsatz widerspricht
  const renewalOpenMoves = all.filter((m) => m.status === "OFFEN" && m.category === "VERLAENGERUNG");
  const lines = renewalOpenMoves.length ? (await situation(actor, [...new Set(renewalOpenMoves.map((m) => m.accountId))])).filter((l) => l.category === "VERLAENGERUNG") : [];
  const stillTrue = (m: AiMoveRow) => m.category !== "VERLAENGERUNG" || lines.some((l) => l.accountId === m.accountId && (!l.subject || `${m.title} ${m.why} ${m.evidence}`.includes(l.subject)));
  const open = all.filter((m) => m.status === "OFFEN").map((m) => ({ ...view(m), outdated: !stillTrue(m) }));
  const decided = all.filter((m) => m.status !== "OFFEN").map(view);
  const assigned = decided.filter((m) => m.status === "ZUGEWIESEN");
  const stats = { proposed: all.length, open: open.length, assigned: assigned.length, edited: assigned.filter((m) => m.edited).length, rejected: decided.filter((m) => m.status === "VERWORFEN").length, done: assigned.filter((m) => m.actionStatus === "ERLEDIGT").length };
  const exp = await experience(actor.workspaceId);
  const bds = [...new Map([...visible.values()].filter((a) => a.status !== "ARCHIVED" && a.responsibleBdUserId && canLeadDevelopment(actor, a.id)).map((a) => [a.responsibleBdUserId!, true])).keys()];
  const bdUsers = bds.length ? await db.query.users.findMany({ where: and(inArray(schema.users.id, bds), eq(schema.users.status, "ACTIVE")), columns: { id: true, displayName: true } }) : [];
  const accounts = [...visible.values()].filter((a) => a.status !== "ARCHIVED" && canLeadDevelopment(actor, a.id)).map((a) => ({ id: a.id, name: a.name })).sort((x, y) => x.name.localeCompare(y.name, "de"));
  return { open, decided: decided.slice(0, 30), stats, experience: exp.map((e) => ({ ...e, factor: learnedFactor(exp, e.category) })), bds: bdUsers, accounts };
}

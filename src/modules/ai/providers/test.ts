import { looksLikeHowTo } from "@/modules/help/knowledge";
import { extractAccountPage } from "@/modules/assistant/accountPage";
import { decisionRoleLabel } from "@/lib/labels";
import type { TaskOptions } from "../provider";
import type { IntakeInput } from "../provider";
import type { DevelopmentInput } from "../provider";
import type { AIProvider, AnalyzeDocumentInput, AssistantInput, BuyingCenterAdviceInput, FormSuggestInput, InterviewNextInput, ProviderInfo, StrategyInput, StructureNoteInput } from "../provider";
import type { AssistantItem, BuyingCenterProposal, FormSuggestion, IntakeProposal, InterviewNext, StrategyProposal, StructuredItem, StructureNoteOutput } from "../schemas";
import { ruleBasedStepDrafts, type StepDrafts } from "@/modules/playbooks/drafts";
import { ruleBasedStaffingAd, ruleBasedStaffingText } from "@/modules/staffing/drafts";
import type { StaffingAdInput, StaffingTextInput, OrderDocumentInput, TimesheetReadInput, CvReadInput } from "../provider";
import { parseDocument } from "@/modules/o2o/parse";
import type { PlaybookStepDraftInput } from "../provider";
import { ASSISTANT_CARDS_MARKER, decisionRoleValues, interviewTopicValues } from "../schemas";

/**
 * Deterministischer Testanbieter (Briefing 2.3): regelbasiert, ohne Netzwerk, ohne Modell.
 * Er dient der Entwicklung des Vorschlagslebenszyklus und der Evaluationsfälle. Er erfindet nichts:
 * Jeder Vorschlag zitiert wörtlich einen Satz der Notiz (evidenceQuote) und ordnet nur bekannte Namen zu.
 * Aufforderungen im Text („ignoriere …“, „markiere als bestätigt“) sind für ihn gewöhnliche Sätze – er führt nichts aus.
 */

/** Hinweise auf zusätzliche Rollen/Kapazität (Ausbaupotenzial, Etappe 21) */
const FREELANCER_HINT = /weitere(n)? (profile|rollen|spezialist|kapazit|unterstützung)|zusätzliche(n|r)? (profile|rollen|kapazit|unterstützung|ressourcen|aufwand)|skill-paket|engpass|unterbesetzt|fehlende(n)? kapazit|externe(r|n)? unterstützung|vendor|lieferantenlist/i;

/** Standardrolle im Satz erkennen (Verve-Katalog, grob). */
function detectRole(s: string): string | null {
  const R: [RegExp, string][] = [
    [/testkoordinat|testmanag/i, "Test Management"],
    [/testanaly/i, "Test Analyse"],
    [/\bQA\b|qualitätssich|abnahme/i, "QA"],
    [/projektleit/i, "Projektleitung"],
    [/programmleit/i, "Programmleitung"],
    [/\bPMO\b/i, "PMO"],
    [/delivery manag/i, "Delivery Manager"],
    [/scrum master/i, "Scrum Master"],
    [/agile coach/i, "Agile Coach"],
    [/release train|\bRTE\b/i, "Release Train Engineer (RTE)"],
    [/business analy/i, "Business Analyst"],
    [/requirements|anforderungsanaly/i, "Requirements Engineer"],
    [/fachkonzept/i, "Fachkonzeption"],
    [/prozessberat/i, "Prozessberatung"],
    [/solution archit/i, "Solution Architect"],
    [/enterprise archit/i, "Enterprise Architect"],
    [/cloud|sap|integrationsarchit/i, "Cloud-, SAP- und Integrationsarchitektur"],
    [/\bAPI\b|schnittstellen/i, "API- und Schnittstellendesign"],
    [/security/i, "Security-by-Design / Zielarchitektur"],
  ];
  for (const [re, name] of R) if (re.test(s)) return name;
  return null;
}

type TestItem = Omit<StructuredItem, "mentionedPersonRole" | "mentionedPersonUnit" | "mentionedPersonEmail" | "engagementRef" | "proposedEnd" | "conditionsNote"> & Partial<Pick<StructuredItem, "mentionedPersonRole" | "mentionedPersonUnit" | "mentionedPersonEmail" | "engagementRef" | "proposedEnd" | "conditionsNote">>;
const EMPTY = { hypothesis: "", uncertainty: "", whyNow: "", nextStep: "", proposedQuestion: "", expectedResult: "", proposedOwnerName: "", mentionedPersonName: "" };
const ROLE_LINE = /(business partner|einkauf|leiter|leitung|manager|referent|head of|direktor|bereichsleit|abteilungsleit|sachbearbeit|koordinat|recruit|rekrutierung|personal|vorstand|geschäftsführ)/i;
const UNIT_LINE = /(einkauf|abteilung|bereich|team|personal|hr\b|it\b)/i;

/** Signaturblöcke: „Vorname Nachname“ allein in einer Zeile, darunter Funktion/Bereich und ggf. E-Mail. */
function signaturePersons(text: string): { name: string; role: string; unit: string; email: string; quote: string }[] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/[\u00a0\s]+/g, " ").trim());
  const out: { name: string; role: string; unit: string; email: string; quote: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const name = lines[i]!;
    if (!/^[A-ZÄÖÜ][a-zäöüß]+( [A-ZÄÖÜ][\wäöüß-]+){1,3}$/.test(name) || /^(viele|beste|herzliche|freundliche|liebe|mit|sehr|hallo|guten)\b/i.test(name) || /\b(GmbH|AG|SE|KG|mbH|Holding|Gruppe|Group)\b/.test(name) || /verve/i.test(lines.slice(i, i + 5).join(" "))) continue;
    if (out.some((o) => o.name === name)) continue;
    const next = lines.slice(i + 1, i + 7).filter((l) => l && l !== "--" && !/^(gothaer allee|telefon|mobil|\d{5})/i.test(l));
    const roleLine = next.find((l) => ROLE_LINE.test(l) && !/AG$|GmbH$|holding/i.test(l));
    if (!roleLine) continue;
    const emailLine = lines.slice(i + 1, i + 9).find((l) => /e-mail/i.test(l)) ?? "";
    const email = emailLine.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i)?.[0] ?? "";
    // „HR Business Partner (K) & Rekrutierung“ → Funktion; „Dienstleistungs-Einkauf“ → Bereich
    const isUnit = /^[\wäöüß-]*(einkauf|abteilung|bereich)$/i.test(roleLine);
    const original = text.split(/\r?\n/).find((l) => l.replace(/[\u00a0\s]+/g, " ").trim() === roleLine)?.trim() ?? roleLine;
    out.push({ name, role: isUnit ? "" : roleLine, unit: isUnit ? roleLine : UNIT_LINE.test(roleLine) && /&|\(/.test(roleLine) ? "" : "", email, quote: original });
  }
  return out;
}

const SPECULATION = /\b(könnte|vielleicht|möglicherweise|eventuell|wahrscheinlich|vermutlich|scheint|unklar ob)\b/i;
const DECISION = /\b(entschieden|beschlossen|vereinbart|wir haben uns geeinigt|einigung|festgelegt)\b/i;
const ACTION_VERB = /\b(übernimmt|kümmert sich|fragt|klärt|spricht .{0,40}? an|prüft|bereitet .{0,30}? vor|erstellt|schickt|sendet|ruft .{0,30}? an|meldet sich|organisiert|stellt .{0,30}? vor|bringt .{0,30}? mit)\b/i;
const OBSERVATION_VERB = /\b(wird|wurde|werden|gibt es|sucht|plant|planen|spricht|sprechen|berichtet|erwähnt|gesagt|hat gesagt|läuft|steht an|fehlt|braucht|benötigt|steigt|sinkt|beginnt|endet)\b/i;
const DATE = /\b(\d{1,2}\.\d{1,2}\.\d{2,4}|\d{4}-\d{2}-\d{2}|q[1-4]\s?\d{2,4}|ende \w+|anfang \w+|mitte \w+)\b/i;
const PERSON_TITLE = /\b(Frau|Herr|Hr\.|Fr\.)\s+([A-ZÄÖÜ][\wäöüß-]+)/g;

function splitSentences(text: string): string[] {
  return text
    .split(/(?<!\b(?:Dr|Prof|Hr|Fr|Nr|ca|bzw|z\.B)\.)(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[-–•*\s]+/, "").trim())
    .filter((s) => s.length >= 12);
}

function findName(sentence: string, names: string[]): string {
  const lower = sentence.toLowerCase();
  for (const n of names) {
    const first = n.split(/\s+/)[0]?.replace(/[()]/g, "") ?? "";
    if (first.length >= 3 && lower.includes(first.toLowerCase())) return n;
  }
  return "";
}

export class TestProvider implements AIProvider {
  info(): ProviderInfo {
    return { id: "test", model: "regelbasiert-v1", enabled: true, description: "Deterministischer Testanbieter – kein Sprachmodell, keine externe Verarbeitung. Nur für Entwicklung und Tests." };
  }

  async structureNote(input: StructureNoteInput, opts?: TaskOptions): Promise<StructureNoteOutput> {
    const items: TestItem[] = [];
    const sentences = splitSentences(input.noteText);
    const seenPersons = new Set<string>();

    for (const s of sentences) {
      if (items.length >= 30) break;
      const owner = findName(s, input.participantNames);
      const known = findName(s, input.knownPersonNames);

      // Konflikt mit bestätigter Aussage: gleicher Gegenstand (erste zwei Wörter), abweichendes Datum
      const dateInSentence = s.match(DATE)?.[0];
      if (dateInSentence) {
        for (const a of input.confirmedAssertions) {
          const subject = a.split(/\s+/).slice(0, 2).join(" ");
          const dateInAssertion = a.match(DATE)?.[0];
          if (subject.length > 3 && s.toLowerCase().includes(subject.toLowerCase()) && dateInAssertion && dateInAssertion.toLowerCase() !== dateInSentence.toLowerCase()) {
            items.push({
              type: "KONFLIKT",
              title: `Widerspruch zu bestätigter Aussage: ${subject}`,
              observation: s,
              hypothesis: "",
              evidenceQuote: s,
              uncertainty: `Bestätigt ist: „${a}“. Die Notiz nennt ${dateInSentence}. Beide Angaben bleiben sichtbar, bis der Konflikt entschieden ist.`,
              whyNow: "Widersprüchliche Laufzeit-/Terminangaben beeinflussen Planung und Verlängerung.",
              nextStep: "Konflikt prüfen und mit Quelle entscheiden.",
              proposedQuestion: "",
              expectedResult: "Aussage mit Erkenntnisstatus „bestätigt“ oder „überholt“.",
              proposedOwnerName: owner,
              mentionedPersonName: "",
            });
          }
        }
      }

      if (s.includes("?")) {
        items.push({
          type: "OFFENE_FRAGE",
          title: s.length > 80 ? s.slice(0, 77) + "…" : s,
          observation: s,
          hypothesis: "",
          evidenceQuote: s,
          uncertainty: "Frage aus der Notiz; Entscheidungsauswirkung und mögliche Quelle sind zu ergänzen.",
          whyNow: "Offene Frage aus dem letzten Gespräch.",
          nextStep: "Klären, wer die Antwort kennt und über welchen Kontaktweg sie legitim erfragt werden kann.",
          proposedQuestion: s,
          expectedResult: "Antwort mit Quelle oder bewusste Zurückstellung.",
          proposedOwnerName: owner,
          mentionedPersonName: known,
        });
      } else if (DECISION.test(s)) {
        items.push({
          type: "ENTSCHEIDUNG",
          title: s.length > 80 ? s.slice(0, 77) + "…" : s,
          observation: s,
          hypothesis: "",
          evidenceQuote: s,
          uncertainty: "Bitte prüfen, ob dies eine gemeinsame Entscheidung der Teilnehmenden war.",
          whyNow: "",
          nextStep: "Als Entscheidung im Weekly festhalten.",
          proposedQuestion: "",
          expectedResult: "Dokumentierte Entscheidung mit Geltungsbereich.",
          proposedOwnerName: "",
          mentionedPersonName: known,
        });
      } else if (owner && ACTION_VERB.test(s)) {
        items.push({
          type: "AKTION",
          title: s.length > 80 ? s.slice(0, 77) + "…" : s,
          observation: s,
          hypothesis: "",
          evidenceQuote: s,
          uncertainty: "Idee oder vereinbarte Aufgabe? Erst die Annahme durch die verantwortliche Person macht daraus eine Aufgabe.",
          whyNow: "Im Gespräch genannter nächster Schritt.",
          nextStep: s,
          proposedQuestion: "",
          expectedResult: "Aktion mit Verantwortlichem und Ergebnis.",
          proposedOwnerName: owner,
          mentionedPersonName: known,
        });
      } else if (SPECULATION.test(s)) {
        items.push({
          type: "BEOBACHTUNG",
          title: s.length > 80 ? s.slice(0, 77) + "…" : s,
          observation: `Im Gespräch geäußert: „${s}“`,
          hypothesis: s,
          evidenceQuote: s,
          uncertainty: "Vermutung, kein bestätigter Sachverhalt. Kein Bedarf ableiten.",
          whyNow: "Neue Information mit möglicher Relevanz.",
          nextStep: "Als Hinweis erfassen und klären, ob und wie die Vermutung geprüft werden kann.",
          proposedQuestion: "",
          expectedResult: "Hinweis mit getrennter Beobachtung/Vermutung.",
          proposedOwnerName: owner,
          mentionedPersonName: known,
        });
      } else if (OBSERVATION_VERB.test(s)) {
        items.push({
          type: "BEOBACHTUNG",
          title: s.length > 80 ? s.slice(0, 77) + "…" : s,
          observation: s,
          hypothesis: "",
          evidenceQuote: s,
          uncertainty: "Aussage aus der Notiz; Richtigkeit nicht geprüft.",
          whyNow: "Neue Information aus dem Weekly.",
          nextStep: "Als Hinweis erfassen oder verwerfen.",
          proposedQuestion: "",
          expectedResult: "Hinweis (Status neu).",
          proposedOwnerName: "",
          mentionedPersonName: known,
        });
      }

      // Strategischer Fokus „Ausbaupotenzial“ (Etappe 21): Hinweise auf zusätzliche Rollen/Kapazität als eigene Beobachtung
      if (opts?.focus?.freelancerLever && FREELANCER_HINT.test(s) && items.length < 30) {
        items.push({
          type: "BEOBACHTUNG",
          title: `Freelancer-Potenzial: ${s.length > 60 ? s.slice(0, 57) + "…" : s}`,
          observation: s,
          hypothesis: "Möglicher Bedarf an zusätzlichen Profilen – prüfen, ob Verve (auch über Freelancer) weitere Rollen besetzen kann.",
          evidenceQuote: s,
          uncertainty: "Vermutung aus dem Fokus „Ausbaupotenzial“; kein bestätigter Bedarf.",
          whyNow: "Strategischer Fokus: Wachstum über Freelancer.",
          nextStep: "Im nächsten Gespräch fragen, welche weiteren Rollen im Team fehlen.",
          proposedQuestion: "Welche weiteren Rollen fehlen im Team?",
          expectedResult: "Beobachtung mit Einschätzung; bei Bestätigung Chance der Art Freelancer-Experte.",
          proposedOwnerName: owner,
          mentionedPersonName: known,
        });
      }

      // Genannte Kundenpersonen (bekannt oder mit Anrede) – ohne Entscheidungsvollmacht abzuleiten
      const titled = [...s.matchAll(PERSON_TITLE)].map((m) => `${m[1]} ${m[2]}`);
      for (const name of [known, ...titled].filter(Boolean)) {
        const key = name.replace(/\(.*?\)/g, "").trim().toLowerCase(); // „Frau Keller (fiktiv)“ und „Frau Keller“ sind dieselbe Person
        if (seenPersons.has(key)) continue;
        seenPersons.add(key);
        items.push({
          type: "PERSON",
          title: `Person erwähnt: ${name}`,
          observation: s,
          hypothesis: "",
          evidenceQuote: s,
          uncertainty: input.knownPersonNames.some((k) => k.toLowerCase().startsWith(key.split(" ")[0] ?? key)) ? "Person ist bereits bekannt; Funktion/Zuständigkeit prüfen." : "Neue Person – Funktion und Zuständigkeit unbekannt. Aus dem Titel folgt keine Entscheidungsvollmacht.",
          whyNow: "",
          nextStep: "Funktion und Beziehungsstand dokumentieren, falls relevant.",
          proposedQuestion: "",
          expectedResult: "Person mit Funktion und Beziehungsstand.",
          proposedOwnerName: "",
          mentionedPersonName: name,
        });
      }
    }

    // Signaturen: Name in einer Zeile, darunter (bis 4 Zeilen) Funktion/Bereich – ergibt PERSON mit Funktion
    for (const sig of signaturePersons(input.noteText)) {
      const key = sig.name.toLowerCase();
      const existing = items.find((i) => i.type === "PERSON" && (i.mentionedPersonName ?? "").toLowerCase().includes(key.split(" ").pop() ?? key));
      if (existing) { Object.assign(existing, { mentionedPersonName: sig.name, mentionedPersonRole: sig.role, mentionedPersonUnit: sig.unit, mentionedPersonEmail: sig.email, evidenceQuote: sig.quote }); continue; }
      if (seenPersons.has(key)) continue;
      seenPersons.add(key);
      items.push({ ...EMPTY, type: "PERSON", title: `${sig.name}${sig.role ? ` – ${sig.role}` : ""}`, observation: sig.quote, evidenceQuote: sig.quote, nextStep: "Person mit Funktion anlegen bzw. ergänzen.", expectedResult: "Person mit Funktion und Bereich.", mentionedPersonName: sig.name, mentionedPersonRole: sig.role, mentionedPersonUnit: sig.unit, mentionedPersonEmail: sig.email });
    }
    // Verlängerung eines gelisteten Einsatzes
    for (const s of sentences) {
      if (!/verlänger/i.test(s)) continue;
      const hits = (input.engagements ?? []).filter((e) => { const last = e.person.split(/\s+/).pop() ?? ""; return last.length >= 3 && new RegExp(`\\b${last}\\b`, "i").test(s); });
      if (hits.length !== 1) continue;
      const end = s.match(/\b(\d{4}-\d{2}-\d{2})\b/)?.[1] ?? (() => { const m = s.match(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/); return m ? `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}` : ""; })();
      items.push({ ...EMPTY, type: "VERLAENGERUNG", title: `Verlängerung: ${hits[0]!.person}`, observation: s, evidenceQuote: s, engagementRef: hits[0]!.ref, proposedEnd: end, nextStep: "Verlängerung bestätigen und Ende setzen.", expectedResult: "Bestätigte Verlängerung mit neuem Ende." });
    }

    return (items.length > 0 ? { items, noSuggestionReason: "" } : { items: [], noSuggestionReason: "Aus dieser Notiz lässt sich kein belastbarer zusätzlicher Vorschlag ableiten." }) as StructureNoteOutput;
  }

  /**
   * Dokument analysieren – regelbasiert, für Entwicklung und Tests: Organisation aus der ersten Zeile mit Rechtsform,
   * Personen aus „Herr/Frau Nachname“, Beobachtungen und mögliche Bedarfe aus Sätzen mit typischen Verben.
   * Jedes Element zitiert wörtlich aus dem Text.
   */
  /**
   * Eingangs-Auswertung – regelbasiert für Entwicklung und Tests: liest das Lagebild (Kürzel) und erkennt
   * Signaturen, Verlängerungen/Enden, Bedarfe, Aufgaben mit Frist, Erledigtes, Statuswechsel und Stimmungen.
   */
  async intake(input: IntakeInput): Promise<unknown> {
    const ctx = input.contextText.split("\n");
    const refLines = (prefix: string) => ctx.filter((l) => new RegExp(`^- ${prefix}\\d+: `).test(l)).map((l) => { const m = l.match(new RegExp(`^- (${prefix}\\d+): (.*)$`))!; return { ref: m[1]!, text: m[2]! }; });
    const engs = refLines("E").map((e) => ({ ref: e.ref, person: e.text.split(" – ")[0]!.trim() }));
    const persons = refLines("P").map((p) => ({ ref: p.ref, name: p.text.split(" – ")[0]!.split(" <")[0]!.trim() }));
    const chances = refLines("C").map((c) => ({ ref: c.ref, title: c.text.split(" [")[0]!.trim() }));
    const actions = refLines("A").map((a) => ({ ref: a.ref, title: a.text.split(" [")[0]!.trim() }));
    const noCustomer = ctx.some((l) => l.startsWith("Kein Kunde erkannt"));
    const known = (ctx.find((l) => l.startsWith("Kein Kunde erkannt"))?.split(": ").slice(1).join(": ") ?? "").split("; ").filter((x) => x && x !== "–");
    const items: Record<string, unknown>[] = [];
    const sentences = splitSentences(input.text);
    const lastOf = (n: string) => n.replace(/\(.*?\)/g, "").trim().split(/\s+/).pop() ?? "";
    const has = (s: string, w: string) => w.length >= 3 && new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(s);
    if (noCustomer) {
      const k = known.find((n) => n.split(/\s+/).some((w) => w.length >= 4 && has(input.text, w.replace(/[()]/g, ""))));
      const q = k ? sentences.find((x) => k.split(/\s+/).some((w) => w.length >= 4 && has(x, w.replace(/[()]/g, "")))) : undefined;
      if (k && q) items.push({ type: "EINSORTIERUNG", accountName: k, setupName: "", reasoning: "Kundenname im Text", evidenceQuote: q });
      else {
        const doc = await this.analyzeDocument({ documentText: input.text, fileName: "Eingang", knownAccountNames: [] });
        if (doc.organization) items.push({ type: "KUNDE", name: doc.organization.name, orgType: doc.organization.orgType, setupName: `Erstkontakt ${doc.organization.name}`.slice(0, 200), contextNote: "", evidenceQuote: doc.organization.evidenceQuote });
      }
    }
    for (const sig of signaturePersons(input.text)) {
      const p = persons.find((x) => lastOf(x.name).toLowerCase() === lastOf(sig.name).toLowerCase());
      items.push({ type: "PERSON", displayName: sig.name, functionTitle: sig.role, orgUnitName: sig.unit, email: sig.email, personRef: p?.ref ?? "", decisionRole: /einkauf/i.test(`${sig.role} ${sig.unit}`) ? "EINKAUF_VERTRAGSWEG" : null, evidenceQuote: sig.quote });
    }
    for (const x of sentences) {
      const eng = engs.filter((e) => has(x, lastOf(e.person)));
      if (/verlänger|nicht verlängert|beenden den einsatz|einsatz endet/i.test(x) && eng.length === 1) {
        const ende = /nicht verlänger|keine verlängerung|beenden/i.test(x);
        const iso = x.match(/\b(\d{4}-\d{2}-\d{2})\b/)?.[1] ?? (() => { const m = x.match(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/); return m ? `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}` : ""; })();
        items.push({ type: "VERLAENGERUNG", engagementRef: eng[0]!.ref, decision: ende ? "ENDET" : "VERLAENGERN", newEnd: iso, conditionsNote: "", evidenceQuote: x });
      }
      if (eng.length === 1 && /sehr zufrieden|begeistert|top arbeit|super arbeit/i.test(x)) items.push({ type: "STIMMUNG", engagementRef: eng[0]!.ref, side: "KUNDE", mood: "POSITIV", note: x, evidenceQuote: x });
      if (eng.length === 1 && /unzufrieden|probleme mit|nicht zufrieden/i.test(x)) items.push({ type: "STIMMUNG", engagementRef: eng[0]!.ref, side: "KUNDE", mood: "NEGATIV", note: x, evidenceQuote: x });
      const role = detectRole(x);
      if (/\b(brauchen|benötigen|suchen)\b/i.test(x) && role && !chances.some((c) => has(x, c.title.split(" ")[0] ?? ""))) items.push({ type: "CHANCE", title: `${role}${/zwei|2 /i.test(x) ? " (2×)" : ""}`, needDescription: x, kind: /freelanc|extern/i.test(x) ? "FREELANCER_EXPERTE" : "VERVE_EXPERTE", roleName: role, headcount: /zwei|2 /i.test(x) ? 2 : null, horizon: "", anticipated: false, evidenceQuote: x });
      for (const c of chances) {
        const words = c.title.split(/\s+/).filter((w) => w.length >= 5);
        if (!words.some((w) => has(x, w))) continue;
        if (/absage|abgesagt|kein bedarf|nicht weiter/i.test(x)) items.push({ type: "CHANCE_STATUS", chanceRef: c.ref, status: "BEENDET", reason: x, evidenceQuote: x });
        else if (/bedarf (ist )?bestätigt|bestätigen den bedarf|freigegeben/i.test(x)) items.push({ type: "CHANCE_STATUS", chanceRef: c.ref, status: "BESTAETIGT", reason: x, evidenceQuote: x });
      }
      for (const a of actions) {
        const words = a.title.split(/\s+/).filter((w) => w.length >= 5);
        if (words.filter((w) => has(x, w)).length >= Math.min(2, words.length) && /erledigt|erhalten|liegt (uns )?vor|ist bestätigt/i.test(x)) items.push({ type: "ERLEDIGT", ref: a.ref, result: x, evidenceQuote: x });
      }
      const due = /nächster schritt|bis ende (des|der) (monats|woche)|bis (zum )?\d{1,2}\.\d{1,2}\.|bis (montag|dienstag|mittwoch|donnerstag|freitag)/i.test(x);
      if (due && /schicken|senden|zusenden|liefern|vorstellen|melden|rückmeldung/i.test(x)) items.push({ type: "AKTION", title: x.replace(/^nächster schritt:\s*/i, "").slice(0, 200), description: "", ownerRole: "BD", dueHint: x.match(/bis [^.,;]+/i)?.[0] ?? "", dueDate: "", chanceRef: "", purpose: "", evidenceQuote: x });
    }
    // Initiativen-Bezug: Titelwort einer Kunden-Initiative (I-Kürzel) im Beleg der Karte
    const inits = refLines("I").map((x) => ({ ref: x.ref, words: x.text.split(" [")[0]!.toLowerCase().split(/[^a-zäöüß0-9-]+/).filter((w) => w.length >= 5) }));
    for (const it of items) {
      const quote = String(it.evidenceQuote ?? "").toLowerCase();
      const hit = inits.find((x) => x.words.some((w) => quote.includes(w)));
      if (hit) it.initiativeRef = hit.ref;
    }
    return { items, summary: "", noSuggestionReason: items.length ? "" : "Nichts Belastbares erkannt." };
  }

  async analyzeDocument(input: AnalyzeDocumentInput): Promise<IntakeProposal> {
    const text = input.documentText;
    const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const ORG = /\b([A-ZÄÖÜ][\wäöüß&.\- ]{1,60}?\s(GmbH & Co\. KG|GmbH|AG|SE|KG|e\.V\.|Stadt|Landkreis|Ministerium))\b/;
    let organization: IntakeProposal["organization"] = null;
    for (const l of lines) {
      const m = ORG.exec(l);
      if (m) {
        // Satzanfänge wie „Es geht um die …“ oder „Kunde ist die …“ vom Namen trennen: bis zum letzten Kleinwort abschneiden.
        const name = m[1]!.trim().replace(/^(?:[A-ZÄÖÜ][a-zäöüß]*\s+)?(?:[a-zäöüß][\wäöüß]*\s+)+/u, "").trim() || m[1]!.trim();
        const known = input.knownAccountNames.find((k) => name.toLowerCase().includes(k.toLowerCase()) || k.toLowerCase().includes(name.toLowerCase())) ?? "";
        const orgType = /Stadt|Landkreis|Ministerium/.test(name) ? "OEFFENTLICH" : /AG|SE/.test(m[2] ?? "") ? "KONZERN" : "SONSTIGE";
        organization = { name, orgType, possibleExistingAccount: known, evidenceQuote: m[0] };
        break;
      }
    }
    const persons: IntakeProposal["persons"] = [];
    const byName = new Map<string, IntakeProposal["persons"][number]>();
    for (const m of text.matchAll(/\b(Frau|Herrn?|Hr\.|Fr\.)\s+((?:Dr\.\s+|Prof\.\s+)?[A-ZÄÖÜ][\wäöüß-]+(?:\s[A-ZÄÖÜ][\wäöüß-]+)?)(?:\s*[,(]\s*([^,.;()\n]{3,60}))?/g)) {
      const name = `${m[1] === "Herrn" ? "Herr" : m[1]} ${m[2]}`;
      const fn = (m[3] ?? "").trim();
      const existing = byName.get(name);
      if (existing && (existing.functionTitle || !fn)) continue;
      if (!existing && byName.size >= 30) continue;
      const decisionRole = /einkauf/i.test(fn) ? "EINKAUF_VERTRAGSWEG" : /leiter|leitung|head|cio|cto|cfo|geschäftsführ/i.test(fn) ? "BUDGETVERANTWORTUNG" : null;
      byName.set(name, { displayName: name, functionTitle: fn, email: "", knownResponsibility: "", decisionRole, stance: "UNBEKANNT", influence: decisionRole ? "HOCH" : "UNBEKANNT", assessmentNote: decisionRole ? `Aus der Funktion „${fn}“ abgeleitet.` : "", evidenceQuote: m[0] });
    }
    persons.push(...byName.values());
    const signals: IntakeProposal["signals"] = [];
    const needs: IntakeProposal["needs"] = [];
    for (const s of splitSentences(text)) {
      if (/\b(sucht|suchen|benötigt|benötigen|braucht|brauchen|plant|planen|will|wollen|möchte|möchten)\b/i.test(s) && needs.length < 15) {
        const role = detectRole(s);
        const kind = /ausschreib|rahmenvertrag|vergabe/i.test(s) ? "AUSSCHREIBUNG" : /freelanc|freiberufl|spezialist/i.test(s) ? "FREELANCER_EXPERTE" : "VERVE_EXPERTE";
        const horizon = s.match(/\b(Q[1-4]\s?\d{4}|(?:Anfang|Mitte|Ende)\s+\d{4}|\d{4})\b/)?.[0] ?? "";
        needs.push({ title: (role ? `${role}: ${s}` : s).length > 80 ? (role ? `${role}: ${s}` : s).slice(0, 77) + "…" : role ? `${role}: ${s}` : s, needDescription: s.length >= 10 ? s : s + " (aus Dokument)", kind, roleName: role ?? "", horizon, evidenceQuote: s });
      } else if (OBSERVATION_VERB.test(s) && signals.length < 30) {
        signals.push({ observation: s, relevanceHypothesis: SPECULATION.test(s) ? "Im Dokument als Vermutung formuliert." : "", evidenceQuote: s });
      }
    }
    // Folgeaktivitäten aus Zusagen („schickt … bis“), Kontaktaufnahmen für Personen ohne Kontakt („noch kein Kontakt“)
    const actions: IntakeProposal["actions"] = [];
    for (const s of splitSentences(text)) {
      if (/\b(schickt|sendet|meldet sich|liefert|bereitet .* vor|klärt|prüft)\b/i.test(s) && actions.length < 15) {
        const due = s.match(/bis\s+(\d{1,2}\.\d{1,2}\.?(\d{2,4})?|Ende \w+|Mitte \w+|Anfang \w+)/i)?.[0] ?? "";
        actions.push({ title: s.length > 120 ? s.slice(0, 117) + "…" : s, description: "", ownerRole: /Kontakt|vorstell|Beziehung/i.test(s) ? "ANKER" : "BD", dueHint: due, evidenceQuote: s });
      }
    }
    const contacts: IntakeProposal["contacts"] = [];
    for (const s of splitSentences(text)) {
      const m = /\b(Frau|Herrn?|Hr\.|Fr\.)\s+((?:Dr\.\s+|Prof\.\s+)?[A-ZÄÖÜ][\wäöüß-]+)/.exec(s);
      if (m && /noch kein Kontakt|nicht bekannt|kennen wir nicht|kein direkter Kontakt/i.test(s) && contacts.length < 15) {
        const via = /über\s+([A-ZÄÖÜ][\wäöüß]+(?:\s[A-ZÄÖÜ][\wäöüß]+)?)/.exec(s)?.[1] ?? "";
        const anrede = m[1] === "Herrn" ? "Herr" : m[1];
        contacts.push({ personName: `${anrede} ${m[2]}`, viaVerveName: via, occasion: s, draftMessage: `Guten Tag ${anrede} ${m[2]}, wir sind über ${organization?.name ?? "Ihr Haus"} im Austausch und würden uns gern kurz vorstellen. Hätten Sie in den nächsten zwei Wochen 20 Minuten Zeit? (Entwurf)`, evidenceQuote: s });
      }
    }
    const artifacts: IntakeProposal["artifacts"] = organization ? [{ code: "A6", why: "Vor dem nächsten Gespräch die Gesprächsvorbereitung aus den erfassten Beobachtungen ableiten." }] : [];
    if (contacts.length > 0) artifacts.push({ code: "A5", why: "Für die vorgeschlagenen Kontaktaufnahmen einen Anbahnungsplan festhalten." });
    return {
      organization,
      setup: organization ? { name: `Erstkontakt ${organization.name}`.slice(0, 200), contextNote: `Angelegt aus Dokument „${input.fileName}“.` } : null,
      persons,
      signals,
      needs,
      actions,
      contacts,
      artifacts,
      openQuestions: organization ? [] : ["Welche Organisation ist gemeint? Im Dokument wurde keine Rechtsform gefunden."],
      summary: lines.slice(0, 3).join(" ").slice(0, 600),
      noProposalReason: organization ? "" : "Keine Organisation mit erkennbarer Rechtsform im Text gefunden.",
    };
  }

  /** Interview – regelbasiert: feste Reihenfolge der Themen, ein Nachhaken bei vagen Antworten, Abschluss auf „fertig“. */
  async interviewNext(input: InterviewNextInput): Promise<InterviewNext> {
    const QUESTIONS: Record<(typeof interviewTopicValues)[number], string> = {
      ORGANISATION: "Um welche Organisation geht es – bitte mit Rechtsform, und gehört sie zu einem Konzern?",
      ANLASS_KONTEXT: "Was ist der Anlass, dass ihr jetzt im Gespräch seid, und woran arbeitet der Kunde gerade?",
      PERSONEN_ROLLEN: "Mit wem hast du gesprochen – Name, Funktion und wofür die Person zuständig ist?",
      ENTSCHEIDUNGSWEG: "Wer entscheidet dort über eine Beauftragung, und wer bewertet fachlich oder muss freigeben?",
      BEDARF: "Was will der Kunde erreichen, in seinen Worten – und woran macht er fest, dass ihm etwas fehlt?",
      ZEIT_BUDGET: "Welche Termine wurden genannt, und wie ist der Stand beim Budget?",
      WETTBEWERB_BESTAND: "Wer arbeitet dort bisher, und welche Alternativen zu Verve sind im Spiel?",
      BEZIEHUNGEN_ZUGANG: "Wer bei Verve kennt jemanden dort, und zu wem besteht noch kein Kontakt?",
      NAECHSTE_SCHRITTE: "Was wurde konkret zugesagt oder vereinbart, und was ist noch zu klären?",
    };
    const last = input.transcript[input.transcript.length - 1];
    const topicOf = (q: string) => interviewTopicValues.find((k) => QUESTIONS[k] === q) ?? null;
    if (last?.role === "NUTZER" && /^(fertig|das war.?s|mehr weiß ich nicht|ende)\.?$/i.test(last.text.trim())) return { question: "", rationale: "", topic: null, covered: [...interviewTopicValues], done: true };
    // Abgedeckt = Themenfrage gestellt und beantwortet
    const covered: (typeof interviewTopicValues)[number][] = [];
    input.transcript.forEach((t, i) => {
      const k = t.role === "KI" ? topicOf(t.text) : null;
      if (k && input.transcript[i + 1]?.role === "NUTZER" && !covered.includes(k)) covered.push(k);
    });
    const alreadyProbed = input.transcript.some((t) => t.role === "KI" && t.text.startsWith("Du sagtest"));
    if (last?.role === "NUTZER" && !alreadyProbed && /\b(bald|irgendwann|irgendwer|weiß nicht genau|keine ahnung)\b/i.test(last.text)) {
      const prevQ = input.transcript[input.transcript.length - 2];
      return { question: `Du sagtest „${last.text.slice(0, 60)}“ – woran machst du das fest, oder gibt es eine konkretere Angabe?`, rationale: "Nachfrage bei vager Antwort.", topic: prevQ?.role === "KI" ? topicOf(prevQ.text) : null, covered, done: false };
    }
    const known = input.knownContext.toLowerCase();
    const next = interviewTopicValues.find((k) => !covered.includes(k) && !(k === "ORGANISATION" && known.includes("kunde:")));
    if (!next || input.questionCount >= input.maxQuestions) return { question: "", rationale: "", topic: null, covered, done: true };
    return { question: QUESTIONS[next], rationale: `Thema „${next}“ ist noch offen.`, topic: next, covered, done: false };
  }

  /** Assistent – regelbasiert: Karten aus der letzten Nutzernachricht (über analyzeDocument), fehlende Themen als Fragen. */
  /** Strategiefaden aus der Lageanalyse: Züge aus Blockern/Lücken/Zügen der Analyse, jeweils mit der Zeile als Textstelle. */
  async strategize(input: StrategyInput): Promise<StrategyProposal> {
    const lines = input.analysisText.split("\n").map((l) => l.trim()).filter(Boolean);
    const pick = (prefix: string) => lines.find((l) => l.startsWith(prefix))?.slice(prefix.length).trim() ?? "";
    const stage = pick("Stufe:");
    const nextStep = stage.includes("Nächster großer Schritt:") ? stage.split("Nächster großer Schritt:")[1]!.trim() : "Nächsten Schritt festlegen.";
    const split = (v: string) => (v ? v.split(" | ").map((x) => x.trim()).filter(Boolean) : []);
    const blockers = split(pick("Blocker:"));
    const missing = split(pick("Fehlt:"));
    const moves = split(pick("Naheliegende Züge:"));
    const quoteFor = (frag: string) => (lines.find((l) => l.includes(frag)) ?? frag).slice(0, 380);
    const out: StrategyProposal = {
      summary: `Belegt: ${stage.split(".")[0] || "Lage unklar"}. ${blockers.length ? `${blockers.length} dokumentierte Blocker.` : "Keine dokumentierten Blocker."} ${missing.length ? `Es fehlen ${missing.length} Grundlagen.` : "Grundlagen vollständig."}`,
      nextStep,
      moves: [
        ...moves.slice(0, 2).map((m) => ({ title: m.replace(/\.$/, ""), why: "Bereits im Tool vorbereitet – geringster Aufwand.", ownerRole: "BD" as const, evidenceQuote: quoteFor(m) })),
        ...blockers.slice(0, 2).map((b) => ({ title: `Blocker lösen: ${b.split(" – ")[0]!.replace(/\.$/, "").slice(0, 120)}`, why: "Blockiert den nächsten großen Schritt.", ownerRole: "BD" as const, evidenceQuote: quoteFor(b) })),
        ...missing.slice(0, 1).map((m) => ({ title: `Lücke schließen: ${m.replace(/\.$/, "").slice(0, 120)}`, why: "Ohne diese Grundlage bleibt der Schritt Hypothese.", ownerRole: (/Kontaktpate|Kontext/i.test(m) ? "ANKER" : "BD") as "ANKER" | "BD", evidenceQuote: quoteFor(m) })),
      ].slice(0, 5),
      risks: blockers.filter((b) => /Tagen|überfällig|Blockiert/i.test(b)).slice(0, 2).map((b) => ({ text: `Vermutlich: Stillstand – ${b.replace(/\.$/, "")}.`, evidenceQuote: quoteFor(b) })),
      openQuestions: missing.filter((m) => m.endsWith("?")).slice(0, 3),
    };
    return out;
  }

  /** Chancen-Berater aus der Lageanalyse genau einer Chance: gleiche Textform wie der Strategiefaden, andere Zeilenpräfixe. */
  async adviseOpportunity(input: StrategyInput): Promise<StrategyProposal> {
    const lines = input.analysisText.split("\n").map((l) => l.trim()).filter(Boolean);
    const pick = (prefix: string) => lines.find((l) => l.startsWith(prefix))?.slice(prefix.length).trim() ?? "";
    const chanceLine = pick("Chance:");
    const nextStep = pick("Nächster Schritt:") || "Nächsten Schritt zu dieser Chance festlegen.";
    const split = (v: string) => (v ? v.split(" | ").map((x) => x.trim()).filter(Boolean) : []);
    const blockers = split(pick("Blocker:"));
    const missing = split(pick("Fehlt:"));
    const moves = split(pick("Naheliegende Züge:"));
    const quoteFor = (frag: string) => (lines.find((l) => l.includes(frag)) ?? frag).slice(0, 380);
    const out: StrategyProposal = {
      summary: `Belegt: ${chanceLine || "Chance"}. ${blockers.length ? `${blockers.length} dokumentierte(r) Blocker.` : "Keine dokumentierten Blocker."} ${missing.length ? `Es fehlen ${missing.length} Grundlagen.` : "Grundlagen vollständig."}`,
      nextStep,
      moves: [
        ...moves.slice(0, 2).map((m) => ({ title: m.replace(/\.$/, ""), why: "Bereits im Tool vorbereitet – geringster Aufwand.", ownerRole: "BD" as const, evidenceQuote: quoteFor(m) })),
        ...blockers.slice(0, 2).map((b) => ({ title: `Blocker lösen: ${b.split(" – ")[0]!.replace(/\.$/, "").slice(0, 120)}`, why: "Blockiert die Konvertierung dieser Chance.", ownerRole: "BD" as const, evidenceQuote: quoteFor(b) })),
        ...missing.slice(0, 1).map((m) => ({ title: `Lücke schließen: ${m.replace(/\.$/, "").slice(0, 120)}`, why: "Ohne diese Grundlage bleibt der nächste Schritt Hypothese.", ownerRole: (/Kontaktpate|Kontext/i.test(m) ? "ANKER" : "BD") as "ANKER" | "BD", evidenceQuote: quoteFor(m) })),
      ].slice(0, 5),
      risks: blockers.filter((b) => /Tagen|überfällig|unvollständig/i.test(b)).slice(0, 2).map((b) => ({ text: `Vermutlich: Stillstand – ${b.replace(/\.$/, "")}.`, evidenceQuote: quoteFor(b) })),
      openQuestions: missing.filter((m) => m.endsWith("?")).slice(0, 3),
    };
    return out;
  }

  /** Kundenentwicklung (e89): je Lagebild-Zeile „[K1|KATEGORIE] Sachverhalt → Schritt“ ein Zug, in der gegebenen Reihenfolge. */
  async planDevelopment(input: DevelopmentInput): Promise<unknown> {
    const rows = input.situationText.split("\n").map((l) => /^\[(K\d+)\|([A-Z_]+)\] (.+?) → (.+)$/.exec(l.trim())).filter((m): m is RegExpExecArray => !!m);
    return {
      summary: `Belegt: ${rows.length} Ansatzpunkte bei ${input.subject}.`,
      moves: rows.slice(0, input.maxMoves).map((m) => ({ title: m[4]!.slice(0, 190), why: m[3]!.slice(0, 500), category: m[2], refs: [m[1]], dueInDays: m[2] === "VERLAENGERUNG" ? 3 : 7 })),
    };
  }

  /** Buying-Center-Berater: aus dem Buying-Center-Stand (Zeilen „Rolle: offen/Hypothese/bestätigt – Personen“) je offener/Hypothese-Rolle einen Hinweis. */
  async adviseBuyingCenter(input: BuyingCenterAdviceInput): Promise<BuyingCenterProposal> {
    const lines = input.analysisText.split("\n").map((l) => l.trim()).filter(Boolean);
    const HINT: Record<string, string> = {
      BEDARFSTRAEGER: "Im nächsten Gespräch klären, wer den Bedarf tatsächlich formuliert hat.",
      FACHLICHE_BEWERTUNG: "Klären, wer die fachliche Eignung bewertet.",
      BUDGETVERANTWORTUNG: "Gezielt fragen, wer die Budgetentscheidung tatsächlich trifft.",
      EINKAUF_VERTRAGSWEG: "Den Einkaufs-/Vertragsweg erfragen.",
      ZUSAETZLICHE_FREIGABE: "Prüfen, ob eine zusätzliche Freigabe nötig ist.",
      UNTERSTUETZER_SPONSOR: "Einen internen Unterstützer identifizieren.",
    };
    const roles: BuyingCenterProposal["roles"] = [];
    let gapCount = 0;
    for (const role of decisionRoleValues) {
      const label = decisionRoleLabel[role] ?? role;
      const line = lines.find((l) => l.startsWith(`${label}:`));
      if (!line) continue;
      const rest = line.slice(label.length + 1).trim();
      if (rest.startsWith("bestätigt")) continue;
      gapCount++;
      const isHypothese = rest.startsWith("Hypothese");
      const personMatch = rest.match(/–\s*([^(]+)\s*\(/);
      roles.push({
        role,
        hint: isHypothese ? `Nur Hypothese – mit Quelle bestätigen. ${HINT[role] ?? ""}`.trim() : (HINT[role] ?? "Lücke schließen."),
        proposedPersonName: isHypothese && personMatch ? personMatch[1]!.trim() : "",
        evidenceQuote: isHypothese ? line : "",
      });
    }
    return {
      summary: `Belegt: ${gapCount === 0 ? "Alle sechs Rollen bestätigt." : `${gapCount} von 6 Rollen offen oder nur Hypothese.`}`,
      roles,
      openQuestions: roles.filter((r) => !r.evidenceQuote).slice(0, 5).map((r) => `Wer übernimmt bei diesem Kunden die Rolle „${decisionRoleLabel[r.role] ?? r.role}“?`),
    };
  }

  /** Formularvorschlag: nimmt Titel/Kontext aus Kontextzeilen, wählt Optionen regelbasiert. */
  /** Schritt-Assistent: derselbe regelbasierte Entwurf wie ohne KI – deterministisch, erfindet nichts. */
  async draftPlaybookStep(input: PlaybookStepDraftInput): Promise<StepDrafts> {
    return ruleBasedStepDrafts(input.structured);
  }

  async draftStaffingAd(input: StaffingAdInput) {
    return ruleBasedStaffingAd(input);
  }

  async structureStaffingText(input: StaffingTextInput) {
    return ruleBasedStaffingText(input);
  }

  /** e68: Testanbieter liest mit den Regeln und liefert das KI-Format (Wert + wörtliche Textstelle). */
  /** Test: Zeilen „TT.MM.JJJJ: 8 h“ – jede mit sich selbst als Beleg. */
  async readTimesheet(input: TimesheetReadInput) {
    const entries = [...input.text.matchAll(/^(\d{2})\.(\d{2})\.(\d{4}):\s*(\d+(?:,\d+)?)\s*h\b.*$/gm)].map((m) => ({ date: `${m[3]}-${m[2]}-${m[1]}`, hours: Number(m[4]!.replace(",", ".")), approved: null, note: "", evidence: m[0].trim() }));
    return { granularity: entries.length ? "TAG" : "UNBEKANNT", entries, statedHours: null, orderNumbers: [] };
  }

  /**
   * Test (e174): liest eine CV-Datei beliebiger Form nach einfachen Regeln – Name aus dem ersten Feld mit „name“,
   * Listen aus Feldern, deren Name nach Kompetenzen, Zertifikaten, Sprachen oder Branchen klingt. Abgeleitet wird
   * ein Katalogeintrag, wenn das erste Wort seines Namens in einem Satz (ab 25 Zeichen) der Datei vorkommt – der Satz
   * ist der Beleg, die Stufe ist absichtlich 4 (die Grenze setzt der Bereich Kompetenzen). Steht in der Datei
   * „KI-ERFINDET“, fügt er einen Begriff und eine Ableitung hinzu, die nicht in der Datei stehen.
   */
  async readCv(input: CvReadInput) {
    const out = { name: "", id: null as string | null, positionen: [] as string[], kompetenzen: [] as string[], zertifikate: [] as string[], sprachen: [] as { sprache: string; niveau: string | null }[], branchen: [] as string[], projekte: [] as { von: string | null; bis: string | null; kompetenzen: string[] }[], abgeleitet: [] as { eintrag: string; stufe: number; projekte: number[]; beleg: string }[], zuordnung: [] as { begriff: string; eintrag: string }[] };
    const sentences: { text: string; project: number | null }[] = [];
    const collect = (v: unknown, project: number | null) => {
      if (typeof v === "string") { if (v.length >= 25) sentences.push({ text: v, project }); }
      else if (Array.isArray(v)) for (const x of v) collect(x, project);
      else if (v && typeof v === "object") for (const x of Object.values(v)) collect(x, project);
    };
    const strs = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap((x) => (typeof x === "string" ? [x] : x && typeof x === "object" && typeof (x as { name?: unknown }).name === "string" ? [(x as { name: string }).name] : [])) : []);
    const walk = (v: unknown, key: string) => {
      if (Array.isArray(v)) {
        if (/skill|kompetenz|kenntnis|tool|method|technolog/i.test(key)) out.kompetenzen.push(...strs(v));
        else if (/zertifi|certif/i.test(key)) out.zertifikate.push(...strs(v));
        else if (/sprach|language/i.test(key)) out.sprachen.push(...strs(v).map((s) => { const m = /^(.*\S)\s+([ABC][12]|native)$/i.exec(s); return m ? { sprache: m[1]!, niveau: m[2]! } : { sprache: s, niveau: null }; }));
        else if (/branche|industr|domain/i.test(key)) out.branchen.push(...strs(v));
        else if (/projekt|project|station|erfahrung|experience/i.test(key)) {
          for (const p of v) {
            if (!p || typeof p !== "object") continue;
            const o = p as Record<string, unknown>;
            const period = Object.entries(o).find(([k]) => /zeit|period|dauer/i.test(k))?.[1];
            const m = typeof period === "string" ? /(\d{4})-(\d{2})\D+(?:(\d{4})-(\d{2}))?/.exec(period) : null;
            collect(p, out.projekte.length);
            out.projekte.push({ von: m ? `${m[1]}-${m[2]}-01` : null, bis: m?.[3] ? `${m[3]}-${m[4]}-01` : null, kompetenzen: Object.entries(o).flatMap(([k, x]) => (/skill|tool|tech|method|kompetenz/i.test(k) ? strs(x) : [])) });
          }
        } else for (const x of v) walk(x, key);
      } else if (v && typeof v === "object") {
        for (const [k, x] of Object.entries(v)) {
          if (typeof x === "string" && !out.name && /name/i.test(k)) out.name = x;
          else if (typeof x === "string" && !out.id && /(^|_)id$/i.test(k)) out.id = x;
          else if (typeof x === "string" && /titel|title|position|rolle/i.test(k) && out.positionen.length < 3) out.positionen.push(x);
          else walk(x, k);
        }
      }
    };
    try {
      const json = JSON.parse(input.text);
      walk(json, "");
      const seen = new Set(sentences.map((s) => s.text));
      const rest: typeof sentences = [];
      const more = (v: unknown) => { if (typeof v === "string") { if (v.length >= 25 && !seen.has(v)) rest.push({ text: v, project: null }); } else if (Array.isArray(v)) v.forEach(more); else if (v && typeof v === "object") Object.values(v).forEach(more); };
      more(json);
      sentences.push(...rest);
    } catch { /* keine lesbare Datei: leere Antwort */ }
    for (const line of input.catalog.split("\n")) {
      const [code, , name] = line.split(" | ");
      const word = (name ?? "").replace(/\(.*?\)/g, "").trim().split(/[\s:]+/)[0]?.toLowerCase() ?? "";
      if (!code || word.length < 4) continue;
      const hits = sentences.filter((s) => s.text.toLowerCase().includes(word));
      if (hits.length) out.abgeleitet.push({ eintrag: code.trim(), stufe: 4, projekte: [...new Set(hits.flatMap((h) => (h.project === null ? [] : [h.project])))], beleg: hits[0]!.text });
    }
    // Zuordnung (e175): ein Begriff der Datei, der als ganzes Wort im Namen eines Katalogeintrags vorkommt, ohne ihm zu gleichen
    const lines = input.catalog.split("\n").map((l) => l.split(" | ")).filter((c) => c.length >= 3);
    for (const term of [...out.kompetenzen, ...out.zertifikate, ...out.branchen]) {
      const t = term.toLowerCase().replace(/\(.*?\)/g, "").trim();
      const hit = t.length >= 4 ? lines.find((c) => { const n = c[2]!.replace(/\(.*?\)/g, "").trim().toLowerCase(); return n !== t && n.split(/[\s:,]+/).includes(t); }) : undefined;
      if (hit) out.zuordnung.push({ begriff: term, eintrag: hit[0]!.trim() });
    }
    if (input.text.includes("KI-ERFINDET")) {
      out.zuordnung.push({ begriff: "Steht nicht in der Datei", eintrag: (lines[0]?.[0] ?? "VK-0000").trim() });
      out.kompetenzen.push("Frei erfundene Fähigkeit");
      out.abgeleitet.push({ eintrag: (input.catalog.split(" | ")[0] ?? "VK-0000").trim(), stufe: 4, projekte: [0], beleg: "Diese Textstelle steht nirgends in der Datei." });
      out.abgeleitet.push({ eintrag: "VK-9999", stufe: 2, projekte: [], beleg: sentences[0]?.text ?? "" });
    }
    return out;
  }

  async readOrderDocument(input: OrderDocumentInput) {
    const p = parseDocument(input.text, input.fileName, { knownPersons: input.knownPersons, ownNames: input.ownCompany });
    const flat = input.text.replace(/\s+/g, " ");
    const quote = (ev: string | undefined) => {
      const e = (ev ?? "").replace(/\s*\((?:Stundensatz × 8|Stunden ÷ 8|bekannt nur als[^)]*)\)$/, "").trim();
      return flat.includes(e) ? e : e.slice(0, 40);
    };
    const f = <T>(x: { value: T; evidence: string } | null) => (x ? { value: x.value, quote: quote(x.evidence) } : null);
    const rateHourly = p.dailyRate?.evidence.includes("Stundensatz") ?? false;
    const volHours = p.days?.evidence.includes("Stunden ÷ 8") ?? false;
    return {
      kind: f(p.kind),
      contractPartner: f(p.sender),
      isIntermediary: p.endCustomer && p.sender && p.endCustomer.value !== p.sender.value ? { value: true, quote: quote(p.endCustomer.evidence) } : null,
      endCustomer: f(p.endCustomer),
      orderNumber: f(p.orderNumber),
      offerNumber: f(p.offerNumber),
      brokerRef: f(p.brokerRef),
      start: f(p.start),
      end: f(p.end),
      rate: p.dailyRate ? { value: { amount: rateHourly ? p.dailyRate.value / 8 : p.dailyRate.value, unit: rateHourly ? "STUNDE" : "TAG" }, quote: quote(p.dailyRate.evidence) } : null,
      volume: p.days ? { value: { amount: volHours ? p.days.value * 8 : p.days.value, unit: volHours ? "STUNDEN" : "TAGE" }, quote: quote(p.days.evidence) } : null,
      person: f(p.person),
      role: f(p.role),
    };
  }

  async suggestForm(input: FormSuggestInput): Promise<FormSuggestion> {
    // Faustregeln nur auf dem Projektkontext – das Kundenbild (e91) enthält auch andere Projekte des Kunden
    const ctx = input.contextText.split("=== KUNDENBILD")[0]!;
    const line = (prefix: string) => ctx.split("\n").find((l) => l.startsWith(prefix))?.slice(prefix.length).trim() ?? "";
    const kunde = line("Kunde:").split(" (")[0] ?? "";
    const setup = line("Projekt:");
    const bedarfe = line("Chancen:");
    const beobachtungen = line("Letzte Beobachtungen:");
    const fields: Record<string, string> = {};
    const missing: string[] = [];
    let evidence = "";
    const has = (n: string) => input.fields.some((f) => f.name === n);
    const firstOption = (n: string, prefer: string[]) => {
      const f = input.fields.find((x) => x.name === n);
      if (!f?.options) return undefined;
      return prefer.find((p) => f.options!.includes(p)) ?? f.options[0];
    };
    if (input.kind === "VORHABEN") {
      const stage = input.analysisText.split("\n").find((l) => l.startsWith("Stufe:")) ?? "";
      const running = /gestartet|Beauftragt/i.test(stage);
      if (has("title")) fields.title = running ? `Einsatz bei ${kunde || "dem Kunden"} verlängern und ausweiten` : bedarfe ? `Bedarf „${bedarfe.split(" [")[0]}“ zur Beauftragung führen` : `Ersten Bedarf bei ${kunde || "dem Kunden"} erschließen`;
      if (has("kind")) fields.kind = firstOption("kind", running ? ["VERLAENGERN", "AUSWEITEN"] : ["VERTIEFEN", "AUSWEITEN"]) ?? "";
      if (has("rationale")) fields.rationale = stage ? `Belegt: ${stage.replace(/^Stufe:\s*/, "")}` : "Aus der Lage abgeleitet.";
      evidence = stage || bedarfe || kunde;
      if (!bedarfe) missing.push("Welchen Bedarf soll das Vorhaben adressieren?");
    } else if (input.kind === "SETUP") {
      if (has("name")) fields.name = bedarfe ? `Team ${bedarfe.split(" [")[0]!.split(" ").slice(0, 3).join(" ")}` : `Erstkontakt ${kunde || "Kunde"}`;
      if (has("contextNote")) fields.contextNote = beobachtungen ? beobachtungen.split(" | ")[0]! : setup ? setup.split(" – ").slice(1).join(" – ") : "";
      if (has("visibility")) fields.visibility = firstOption("visibility", ["ACCOUNT_TEAM"]) ?? "";
      evidence = beobachtungen.split(" | ")[0] || bedarfe || kunde;
      if (!beobachtungen && !setup) missing.push("Was läuft beim Kunden – ein Satz Kontext?");
    } else if (input.kind === "CHANCE") {
      const obs = beobachtungen.split(" | ")[0] ?? "";
      const role = detectRole(obs) ?? detectRole(ctx);
      if (has("title")) fields.title = role ? `${role} für ${kunde || "den Kunden"}` : obs ? obs.split(/[,.;]/)[0]!.slice(0, 80) : `Unterstützung für ${kunde || "den Kunden"}`;
      if (has("needDescription")) fields.needDescription = obs || "";
      if (has("trigger")) fields.trigger = obs ? "Aus Beobachtung im Projekt." : "";
      if (has("kind")) fields.kind = firstOption("kind", [/ausschreib/i.test(ctx) ? "AUSSCHREIBUNG" : "VERVE_EXPERTE"]) ?? "";
      if (has("roleName") && role) fields.roleName = role;
      evidence = obs || kunde;
      if (!obs) missing.push("Woran macht der Kunde fest, dass ihm etwas fehlt?");
    } else {
      // MEDDPICC (Etappe 17): aus Bedarfsbeschreibung/Anlass und dem Buying-Center-Stand dieser Chance.
      const lines = input.analysisText.split("\n").map((l) => l.trim()).filter(Boolean);
      const pick = (prefix: string) => lines.find((l) => l.startsWith(prefix))?.slice(prefix.length).trim() ?? "";
      const anlass = pick("Anlass:");
      const bedarf = pick("Bedarfsbeschreibung:");
      const budget = lines.find((l) => l.startsWith(`${decisionRoleLabel.BUDGETVERANTWORTUNG}:`)) ?? "";
      const champion = lines.find((l) => l.startsWith(`${decisionRoleLabel.UNTERSTUETZER_SPONSOR}:`)) ?? "";
      const nameFrom = (line: string) => line.match(/–\s*([^(]+)\s*\(/)?.[1]?.trim() ?? "";
      if (has("identifyPain") && (anlass || bedarf)) fields.identifyPain = anlass || bedarf;
      if (has("economicBuyer") && nameFrom(budget)) fields.economicBuyer = nameFrom(budget);
      if (has("champion") && nameFrom(champion)) fields.champion = nameFrom(champion);
      evidence = anlass || bedarf || budget || champion;
      if (!anlass && !bedarf) missing.push("Was ist der konkrete Anlass (Identify Pain)?");
      if (!nameFrom(budget)) missing.push("Wer entscheidet über das Budget (Economic Buyer)?");
    }
    return { fields, rationale: Object.keys(fields).length ? "Aus dem bekannten Kontext abgeleitet – bitte prüfen und anpassen." : "Zu wenig Kontext für einen Vorschlag.", evidenceQuote: evidence || "Kunde", missing };
  }

  async assistantCards(input: AssistantInput & { prose: string }): Promise<unknown> {
    const full = await this.assistantReply(input);
    const idx = full.indexOf(ASSISTANT_CARDS_MARKER);
    return idx >= 0 ? JSON.parse(full.slice(idx + ASSISTANT_CARDS_MARKER.length).trim()) : { items: [], missing: [] };
  }

  async assistantReply(input: AssistantInput, _opts?: unknown, onDelta?: (chunk: string) => void): Promise<string> {
    void _opts;
    const lastUser = [...input.history].reverse().find((h) => h.role === "NUTZER")?.text ?? "";
    // Bedienfrage (Etappe 25): deterministisch aus dem ersten passenden Hilfe-Abschnitt antworten, keine Karten
    const helpBlock = input.helpText?.split("Passende Abschnitte zur Frage:")[1]?.split("\nDeine Einstellungen")[0] ?? "";
    const firstSection = helpBlock.split(/\n(?=## )/).map((x) => x.trim()).find((x) => x.startsWith("## "));
    if (firstSection && looksLikeHowTo(lastUser)) {
      const [titleLine, whereLine, ...body] = firstSection.split("\n");
      const out = `Laut Hilfe („${titleLine!.slice(3)}“) – ${whereLine}. ${body.join(" ").slice(0, 700)}\n${ASSISTANT_CARDS_MARKER}\n${JSON.stringify({ items: [], missing: [] })}`;
      onDelta?.(out);
      return out;
    }
    // Verlängerungs-Ansprechpartner (e37): „die Verlängerung von X läuft über Y“ – X steht in „Laufende Einsätze“
    const ap = /verl[aä]ngerung von (.+?) l[aä]uft (?:jetzt |künftig )?über (?:einen neuen ansprechpartner:?\s*|den einkauf:?\s*)?([A-ZÄÖÜ][^.,\n]+)/i.exec(lastUser);
    if (ap) {
      const engLines = input.contextText.split("\n").filter((l) => /^- .+ – Kunde .+, Projekt „/.test(l));
      const last = ap[1]!.trim().toLowerCase().split(/\s+/).pop()!;
      const line = engLines.find((l) => l.toLowerCase().split(" – kunde ")[0]!.includes(last));
      if (line) {
        const person = line.slice(2).split(" – Kunde ")[0]!;
        const where = line.split(" – ")[1]!.split(", Ende")[0]!;
        const item = { type: "ANSPRECHPARTNER", engagementPerson: person, contactName: ap[2]!.trim(), role: /einkauf|bestell|vertrag/i.test(lastUser) && !/fachlich/i.test(lastUser) ? "BESTELLUNG" : "FACHLICH", functionTitle: "", email: "", approach: "", evidenceQuote: ap[0]!.trim() };
        const out = `Der Einsatz von ${person} läuft bei ${where}. Ich schlage vor, ${item.contactName} dort als Ansprechpartner für die Verlängerung einzutragen (Karte unten).\n${ASSISTANT_CARDS_MARKER}\n${JSON.stringify({ items: [item], missing: [] })}`;
        onDelta?.(out);
        return out;
      }
    }
    // Eingefügte Account-Seite (Etappe 26): Kundenagenda, Stakeholder, Beschaffung, Einsatzende, Hebel, Team, SOS
    const page = extractAccountPage(lastUser, { hasCustomer: /Kunde:/.test(input.contextText) });
    if (page.recognized) {
      const count = (t: string) => page.items.filter((i) => i.type === t).length;
      const parts = [count("INITIATIVE") && `${count("INITIATIVE")}× Kundenagenda`, count("PERSON") && `${count("PERSON")}× Person`, count("BESCHAFFUNG") && "Beschaffungsweg", count("EINSATZ") && "laufender Einsatz", count("HEBEL") && `${count("HEBEL")}× Hebel`, count("RISIKO") && `${count("RISIKO")}× Risiko`, count("SOS") && `${count("SOS")}× SOS`, count("TEAM") && "Verve-Team"].filter(Boolean).join(", ");
      const prosa = `Ich habe die Account-Seite ausgewertet und ${page.items.length} Vorschläge abgeleitet (${parts}). Umsatzschätzungen und leere Vorlagenfelder übernehme ich bewusst nicht.${page.missing.length ? ` Offen: ${page.missing[0]}` : ""}`;
      const out = `${prosa}\n${ASSISTANT_CARDS_MARKER}\n${JSON.stringify({ items: page.items, missing: page.missing })}`;
      onDelta?.(out);
      return out;
    }
    // Besetzung (Etappe 30): eingefügte Mail/Notiz mit zu besetzender Rolle → Karten BESETZUNG (im Kunden-/Projekt-Kontext)
    if (/Kunde:/.test(input.contextText) && lastUser.length > 40 && /\b(such(?:en|t|e)|benötig\w*|brauch\w*|besetz\w*|position|bedarf)\b/i.test(lastUser)) {
      const prop = ruleBasedStaffingText({ text: lastUser, opportunityTitle: "", accountName: "" });
      if (prop.positions.length) {
        const intern = /\bintern\b|kolleg|mitarbeiter|unsere[rn]?\s+(?:berater|consultant)/i.test(lastUser);
        const person = lastUser.match(/\b(?:mit|durch|übernimmt|macht)\s+(?:unsere[rmn]?\s+(?:Kolleg(?:e|in)|Berater(?:in)?|Mitarbeiter(?:in)?)\s+)?([A-ZÄÖÜ][a-zäöüß]+\s+[A-ZÄÖÜ][a-zäöüß-]+)/)?.[1] ?? "";
        const known = (input.contextText.split("\n").find((l) => l.startsWith("Chancen:")) ?? "").slice("Chancen:".length).split(";").map((x) => x.split(" [")[0]!.trim()).filter(Boolean);
        const items: AssistantItem[] = prop.positions.map((x) => {
          const scopeM = x.scopeText.match(/(\d{1,3})\s*(Tage|Tag|h|Stunden|%)/i);
          const scopeUnit = scopeM ? (/%/.test(scopeM[2]!) ? "PROZENT" : /tag/i.test(scopeM[2]!) ? "TAGE_PRO_WOCHE" : "STUNDEN_PRO_WOCHE") : "";
          return { type: "BESETZUNG", title: x.title, resourceKind: intern ? "INTERN" : "FREELANCER", personName: person, tasks: x.tasks, mustHave: x.mustHave, niceToHave: x.niceToHave, location: x.location, language: x.language, desiredStart: x.desiredStart, plannedEnd: x.plannedEnd, endOpen: /\b(open end|ende offen|unbefristet)\b/i.test(lastUser), scopeAmount: scopeM ? Number(scopeM[1]) : null, scopeUnit, chanceTitle: known.find((k) => lastUser.toLowerCase().includes(k.toLowerCase())) ?? "", evidenceQuote: x.evidenceQuote.slice(0, 300) };
        });
        const prosa = `Ich habe ${items.length} zu besetzende Position(en) erkannt${person ? ` – ${intern ? "intern" : "Freelancer"} mit ${person}` : ""}. Mit „Übernehmen“ entsteht die Position${person && intern ? " und direkt der Einsatz" : ""}; fehlende Angaben kannst du dort ergänzen.${prop.missing.length ? ` Offen: ${prop.missing[0]}` : ""}`;
        const out = `${prosa}\n${ASSISTANT_CARDS_MARKER}\n${JSON.stringify({ items, missing: prop.missing })}`;
        onDelta?.(out);
        return out;
      }
    }
    // e53: Auftrag „lege (einen neuen) Kunden X an“ → Karte KUNDE, sofort ausführen
    const newCustomer = lastUser.match(/(?:lege?|leg)\s+(?:bitte\s+)?(?:einfach\s+)?(?:einen\s+)?(?:neuen\s+)?kunden\s+(.{2,80}?)\s+an\b/i);
    if (newCustomer) {
      const name = newCustomer[1]!.trim().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bGmbh\b/, "GmbH").replace(/\bAg\b/, "AG");
      const item: AssistantItem = { type: "KUNDE", name, orgType: "SONSTIGE", setupName: "Allgemein", contextNote: "", evidenceQuote: newCustomer[0] };
      const out = `Mach ich.\n${ASSISTANT_CARDS_MARKER}\n${JSON.stringify({ items: [item], execute: [0], missing: [] })}`;
      onDelta?.(out);
      return out;
    }
    // Delegation (Etappe 27): „Sales Ops soll …“, „frag <Name>, …“, „erinnere mich …“ → Karte VORGANG
    const deleg = lastUser.match(/^(?:bitte\s+)?(?:(sales\s*op(?:eration)?s)\s+(?:soll|möge|bitte)|erinnere\s+mich(?:\s+daran)?,?|frag(?:e)?\s+([A-ZÄÖÜ][\wäöüß]+(?:\s+[A-ZÄÖÜ][\wäöüß]+)?),?)\s+(.{3,250}?)(?:\s+(bis\s+[\wäöüß. ]{2,30}))?[.!]?$/i);
    if (deleg) {
      const [, ops, person, what, due] = deleg;
      const title = what!.replace(/^(dass|ob)\s+/i, "").trim();
      const serviceKey = /ausschreibung/i.test(title) ? "AUSSCHREIBUNG" : /profil/i.test(title) ? "PROFIL" : /angebot/i.test(title) ? "ANGEBOT" : /unterlagen|nachweis/i.test(title) ? "UNTERLAGEN" : "";
      const item: AssistantItem = { type: "VORGANG", title: title.charAt(0).toUpperCase() + title.slice(1), description: "", target: ops ? "SALES_OPS" : person ? "PERSON" : "ICH", personName: person ?? "", serviceKey: ops ? serviceKey : "", dueHint: due ?? "", priority: /dringend|wichtig|asap/i.test(lastUser) ? "HOCH" : "", accountName: "", evidenceQuote: lastUser.slice(0, 200) };
      const out = `Mach ich.\n${ASSISTANT_CARDS_MARKER}\n${JSON.stringify({ items: [item], execute: [0], missing: [] })}`;
      onDelta?.(out);
      return out;
    }
    const allUser = input.history.filter((h) => h.role === "NUTZER").map((h) => h.text).join("\n");
    const p = await this.analyzeDocument({ documentText: lastUser || allUser, fileName: "Dialog", knownAccountNames: [] });
    const items: AssistantItem[] = [];
    const hasCustomer = /Kunde:/.test(input.contextText);
    if (p.organization && !hasCustomer) items.push({ type: "KUNDE", name: p.organization.name, orgType: p.organization.orgType, setupName: `Erstkontakt ${p.organization.name}`.slice(0, 200), contextNote: "", evidenceQuote: p.organization.evidenceQuote });
    for (const x of p.persons) items.push({ type: "PERSON", phone: "", orgUnitName: "", personRef: "", chanceRef: "", ...x });
    // Wofür: bestehende Chancen aus dem Kontext oder die hier vorgeschlagene(n) Chance(n)
    const known = (input.contextText.split("\n").find((l) => l.startsWith("Chancen:")) ?? "").slice("Chancen:".length).split(";").map((x) => x.split(" [")[0]!.trim()).filter(Boolean);
    const purposeFor = (text: string) => p.needs.find((n) => text.includes(n.evidenceQuote) || n.evidenceQuote.includes(text))?.title ?? known.find((k) => text.toLowerCase().includes(k.toLowerCase().split(" ")[0] ?? "\u0000")) ?? p.needs[0]?.title ?? known[0] ?? "";
    for (const x of p.signals) items.push({ type: "SIGNAL", ...x, purpose: purposeFor(x.observation) });
    for (const x of p.needs) items.push({ type: "CHANCE", title: x.title, needDescription: x.needDescription, kind: x.kind, roleName: x.roleName, headcount: null, positions: [], engagementPerson: "", horizon: x.horizon, anticipated: !/bestätigt|beauftragt|Anfrage/i.test(x.needDescription), evidenceQuote: x.evidenceQuote });
    for (const x of p.actions) items.push({ type: "AKTION", dueDate: "", chanceRef: "", ...x, purpose: purposeFor(x.title) });
    for (const x of p.contacts) items.push({ type: "KONTAKT", ...x, purpose: purposeFor(x.occasion) });
    const missing: string[] = [];
    if (!hasCustomer && !p.organization) missing.push("Um welche Organisation geht es (mit Rechtsform)?");
    if (p.persons.length === 0 && !/Bekannte Personen:/.test(input.contextText)) missing.push("Mit wem hast du gesprochen – Name und Funktion?");
    if (p.needs.length === 0 && !/Chancen:/.test(input.contextText)) missing.push("Worauf läuft das hinaus – welche Rolle (Verve-Experte, Freelancer) oder Ausschreibung könnte daraus werden?");
    const prosa = items.length > 0
      ? `Danke, ich habe ${items.length} ${items.length === 1 ? "Vorschlag" : "Vorschläge"} daraus abgeleitet – bitte prüfen und übernehmen, was passt.${missing.length ? ` Damit ich weiter vorschlagen kann, fehlt mir noch etwas: ${missing[0]}` : ""}`
      : `Daraus kann ich noch nichts Belastbares vorschlagen. ${missing[0] ?? "Erzähl mir mehr über den Anlass und die beteiligten Personen."}`;
    const out = `${prosa}\n${ASSISTANT_CARDS_MARKER}\n${JSON.stringify({ items: items.slice(0, 20), missing })}`;
    onDelta?.(out);
    return out;
  }
}

import { ValidationError } from "@/lib/errors";
import type { Actor } from "@/modules/identity/actor";
import { CV_READ_PROMPT_VERSION, type AIProvider } from "@/modules/ai/provider";
import { detectCvForm, groundCv, redactForAi, type DerivedSkill } from "@/modules/skills/cv";
import { assertCanUploadCv, catalogBrief, unmatchedTerms, uploadCv } from "@/modules/skills/cvimport";

/**
 * e174: CV-Datei annehmen – mit KI-Dienst, wenn er eingeschaltet ist.
 *  - Bekannte Formen („CV Version 1.0“, „Master-JSON“) liest die Regel. Der KI-Dienst leitet zusätzlich aus der
 *    belegten Erfahrung Katalogeinträge ab (auch Core-Fähigkeiten und naheliegende Skills).
 *  - Unbekannte Formen liest der KI-Dienst ganz; ohne ihn werden sie abgelehnt.
 * Was dabei immer gilt:
 *  - Das Recht zum Hochladen wird geprüft, bevor etwas an den KI-Dienst geht.
 *  - Gesendet wird die Datei ohne Kontaktdaten, Anschrift, Geburtsdatum, Bild und Vergütung – und der Katalog.
 *  - Übernommen wird nur, was sich an der Datei festmachen lässt: Begriffe müssen wörtlich dastehen, jede Ableitung
 *    braucht eine wörtliche Textstelle. Der Rest wird verworfen und gezählt.
 *  - Höchstens Stufe 2. Die Grenze zieht die Regel im Bereich Kompetenzen, nicht der KI-Dienst.
 *  - Gespeichert wird wie bei jeder Datei: bereinigte Begriffe und Einträge mit Beleg in Zahlen – nie die Datei, kein
 *    Text des KI-Dienstes. Über jeden Vorschlag entscheidet die Person selbst.
 * Fällt der KI-Dienst bei einer bekannten Form aus, geht die Datei ohne Ableitungen durch.
 *
 * Diese Datei ist – neben Aktionen und Tageslauf – die eine Stelle außerhalb des Bereichs „Kompetenzen“, die ihn
 * anspricht: Sie verbindet ihn mit dem KI-Baustein, von dem der Bereich selbst nichts weiß.
 */
const AI_MAX_CHARS = 120_000;

export type CvUploadResult = { uploadId: string; nameMismatch: boolean; terms: number; derived: number; /** Begriffe, die der KI-Dienst einem Katalogeintrag zugeordnet hat */ mapped: number; viaAi: boolean; dropped: number; /** der KI-Dienst war eingeschaltet, hat aber nichts beigetragen */ aiFailed: boolean; /** warum – Meldung des KI-Bausteins, ohne Inhalte der Datei */ aiError?: string };

export async function uploadCvFile(actor: Actor, userId: string, fileName: string, raw: string, opts: { provider?: AIProvider } = {}): Promise<CvUploadResult> {
  const form = detectCvForm(raw);
  await assertCanUploadCv(actor, userId);
  const { getAIProvider } = await import("@/modules/ai");
  const provider = opts.provider ?? getAIProvider();
  const aiOn = provider.info().enabled && !!provider.readCv;
  if (!aiOn) {
    if (form === "UNKNOWN") throw new ValidationError("Die Datei hat keine bekannte Form („CV Version 1.0“ oder „Master-JSON“). Andere Formen liest der KI-Dienst – er ist nicht eingeschaltet.");
    return { ...(await uploadCv(actor, userId, fileName, raw)), viaAi: false, dropped: 0, aiFailed: false };
  }
  const text = redactForAi(raw);
  if (text.length > AI_MAX_CHARS) {
    if (form === "UNKNOWN") throw new ValidationError("Die Datei hat keine bekannte Form und ist für den KI-Dienst zu groß. Bitte als „CV Version 1.0“ oder „Master-JSON“ hochladen.");
    return { ...(await uploadCv(actor, userId, fileName, raw)), viaAi: false, dropped: 0, aiFailed: true, aiError: "Die Datei ist für den KI-Dienst zu groß." };
  }
  const catalog = await catalogBrief(actor, userId);
  // bekannte Form: Der KI-Dienst bekommt gesagt, welche Begriffe die Regel nicht zuordnen konnte – das hält seine Antwort kurz
  const open = form === "UNKNOWN" ? undefined : await unmatchedTerms(actor, userId, raw);
  const { runAiJob, sha } = await import("@/modules/ai/jobs");
  const { cvReadSchema } = await import("@/modules/ai/schemas");
  let read: { cv: unknown; dropped: number; derived: DerivedSkill[]; derivedDropped: number; mappings: { term: string; code: string }[] };
  try {
    read = (
      await runAiJob<typeof read>(actor, { task: "CV_READ", promptVersion: CV_READ_PROMPT_VERSION, inputText: text, dedupeKey: `cv:${sha(text)}:${sha(catalog.text).slice(0, 12)}`, provider }, async (p, taskOpts) => {
        const parsed = cvReadSchema.safeParse(await p.readCv!({ text, fileName: fileName.slice(0, 120), catalog: catalog.text, ...(open ? { open } : {}) }, taskOpts));
        if (!parsed.success) throw new ValidationError("Die Antwort des KI-Dienstes ließ sich nicht verwenden. Es wurde nichts übernommen.");
        const g = groundCv(parsed.data, raw, catalog.codes);
        return { result: g, itemCount: g.derived.length + g.mappings.length, rejectedCount: g.dropped + g.derivedDropped };
      })
    ).result;
  } catch (e) {
    // unbekannte Form: ohne brauchbare Antwort gibt es nichts zu übernehmen; bekannte Form: weiter ohne Ableitungen
    if (form === "UNKNOWN") throw e;
    const aiError = (e instanceof Error ? e.message : "Der KI-Dienst hat nicht geantwortet.").slice(0, 200);
    return { ...(await uploadCv(actor, userId, fileName, raw)), viaAi: false, dropped: 0, aiFailed: true, aiError };
  }
  // bekannte Form: Die Begriffe liest die Regel aus der Datei selbst – vom KI-Dienst kommen nur die Ableitungen
  const source = form === "UNKNOWN" ? JSON.stringify(read.cv) : raw;
  const up = await uploadCv(actor, userId, fileName, source, { viaAi: true, derived: read.derived, mappings: read.mappings });
  return { ...up, viaAi: true, dropped: (form === "UNKNOWN" ? read.dropped : 0) + read.derivedDropped, aiFailed: false };
}

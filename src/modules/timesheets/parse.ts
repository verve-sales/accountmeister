/**
 * e92: Timesheets lesen – Regeln für die Formate, die wir kennen; die KI nur, wenn die Regeln nichts finden.
 *
 *  - Verve-Vorlage „Zeitnachweis für externe Mitarbeiter“: Zeile je Tag „01.06.2026 Mo 8:30 17:30 1:00 8,00 1,00 Tätigkeit“
 *    (Start/Ende/Pause optional), Summe „Arbeitszeit in Stunden 160,00“.
 *  - Kundenportal-Export je Tag (z. B. Clarity): „Approved 2026-05-04 / 10 04/05/2026 8 …“ – Status je Zeile, Summe „Summe 67,5“.
 *  - Kundenportal-Export je Woche („Time Period“, „Total Hours“, nur Wochensummen): wird abgelehnt – gebucht wird nur je Tag.
 *
 * Reine Funktionen ohne Datenbank; die Prüfung gegen den Einsatz macht der Service.
 */

export type TsEntry = { date: string; hours: number; approved: boolean | null; note: string };
export type TsParse = {
  granularity: "TAG" | "WOCHE" | "UNBEKANNT";
  entries: TsEntry[];
  statedHours: number | null;
  statedDays: number | null;
  orderNumbers: string[];
  /** Monat JJJJ-MM, in dem die meisten Einträge liegen */
  month: string | null;
};

const num = (s: string) => Number(s.replace(/\./g, "").replace(",", "."));
const numDot = (s: string) => Number(s.replace(",", "."));
const pad = (n: number) => String(n).padStart(2, "0");

/** „01.06.2026“, „01.09.26“ oder „04/05/2026“ → ISO; sonst null. */
export function toIsoDate(s: string): string | null {
  let m = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/.exec(s.trim());
  if (!m) m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s.trim());
  if (!m) return null;
  const d = Number(m[1]);
  const mo = Number(m[2]);
  let y = Number(m[3]);
  if (y < 100) y += 2000;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const iso = `${y}-${pad(mo)}-${pad(d)}`;
  return Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) ? null : iso;
}

/** Bestellnummern: 8–12 Ziffern nach „Bestell“, „PO“, „Kundenreferenz“ – oder alleinstehend neben solchen Wörtern. */
export function findOrderNumbers(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:bestell[-\s]*(?:nr|nummer)\.?|purchase order|\bpo\b|kundenreferenz)[^0-9A-Z]{0,40}([0-9A-Z]{8,14})/gi)) if (/\d{6,}/.test(m[1]!)) out.add(m[1]!);
  return [...out];
}

function monthOf(entries: TsEntry[]): string | null {
  const c = new Map<string, number>();
  for (const e of entries) c.set(e.date.slice(0, 7), (c.get(e.date.slice(0, 7)) ?? 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export function parseTimesheetText(text: string): TsParse {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\t/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean);
  const orderNumbers = findOrderNumbers(text);
  // Wochenexport: Spaltenkopf „Time Period“ + „Total Hours“ und keine Zeile mit einem Tagesdatum und Stunden
  const weekly = /time\s*period/i.test(text) && /total\s*hours/i.test(text);

  const entries: TsEntry[] = [];
  // Portal-Export je Tag: „<Status> 2026-05-04 / 10 04/05/2026 8 …“
  const portal = /^(Approved|Submitted|Open|Rejected|Posted|Genehmigt|Eingereicht|Offen|Abgelehnt)\s+\d{4}-\d{2}-\d{2}\s*\/\s*\d{1,2}\s+(\d{1,2}\/\d{1,2}\/\d{4})\s+(\d{1,2}(?:[.,]\d{1,2})?)\b(.*)$/i;
  // Vorlage je Tag: „01.06.2026 Mo … 8,00 1,00 Tätigkeit“
  const tmpl = /^(\d{1,2}\.\d{1,2}\.(?:\d{4}|\d{2}))\s+(Mo|Di|Mi|Do|Fr|Sa|So)\b(.*)$/;
  for (const l of lines) {
    const p = portal.exec(l);
    if (p) {
      const date = toIsoDate(p[2]!);
      const hours = numDot(p[3]!);
      if (date && hours > 0) entries.push({ date, hours, approved: /^(approved|genehmigt)$/i.test(p[1]!), note: p[4]!.trim().slice(0, 200) });
      continue;
    }
    const t = tmpl.exec(l);
    if (t) {
      const date = toIsoDate(t[1]!);
      // Stunden und Tage: die ersten beiden Dezimalzahlen mit Komma (Uhrzeiten haben einen Doppelpunkt)
      const m = /(\d{1,2},\d{1,2})\s+(\d{1,2},\d{1,2})(.*)$/.exec(t[3]!);
      if (date && m) {
        const hours = num(m[1]!);
        if (hours > 0) entries.push({ date, hours, approved: null, note: m[3]!.trim().slice(0, 200) });
      }
    }
  }
  let statedHours: number | null = null;
  let statedDays: number | null = null;
  const sh = /arbeitszeit in stunden\s*([\d.]+,\d{1,2}|\d+)/i.exec(text) ?? /\bsumme\s*([\d.]+(?:,\d{1,2})?)\b/i.exec(text) ?? /total\s*hours[^\d]{0,20}([\d.]+(?:[.,]\d{1,2})?)/i.exec(text);
  if (sh) statedHours = num(sh[1]!);
  const sd = /arbeitszeit in tagen\s*([\d.]+,\d{1,2}|\d+)/i.exec(text);
  if (sd) statedDays = num(sd[1]!);
  const granularity = entries.length ? "TAG" : weekly ? "WOCHE" : "UNBEKANNT";
  return { granularity, entries, statedHours: statedHours !== null && Number.isFinite(statedHours) ? statedHours : null, statedDays: statedDays !== null && Number.isFinite(statedDays) ? statedDays : null, orderNumbers, month: monthOf(entries) };
}

/** „Mara Klein (fiktiv)“ → „Klein, Mara“; bereits „Nachname, Vorname“ bleibt. */
export function lastFirst(name: string): string {
  const clean = name.replace(/\s*\(.*?\)\s*/g, " ").replace(/\s+/g, " ").trim();
  if (clean.includes(",")) return clean;
  const parts = clean.split(" ");
  if (parts.length < 2) return clean;
  return `${parts.at(-1)}, ${parts.slice(0, -1).join(" ")}`;
}

/** Nachname kommt im Text vor (Groß/Kleinschreibung und Umlaute egal). */
export function mentionsPerson(text: string, name: string): boolean {
  const norm = (s: string) => s.toLocaleLowerCase("de").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss");
  const last = norm(lastFirst(name).split(",")[0]!.trim());
  return last.length >= 2 && norm(text).includes(last);
}

export const sumHours = (entries: { hours: number }[]) => Math.round(entries.reduce((s, e) => s + e.hours, 0) * 100) / 100;
export const fmtHours = (h: number | string | null | undefined) => (h === null || h === undefined || h === "" ? "–" : Number(h).toLocaleString("de-DE", { maximumFractionDigits: 2 }));
export const daysOf = (h: number) => Math.round((h / 8) * 100) / 100;

/** e176: Mehr als so viele Stunden an einem Tag nimmt der Accountmeister nicht an (genau 10 ist erlaubt). */
export const MAX_HOURS_PER_DAY = 10;
/** Tage, deren Stunden zusammen über der Grenze liegen – mehrere Zeilen desselben Tages zählen zusammen. */
export function tooLongDays(entries: { date: string; hours: number }[]): { date: string; hours: number }[] {
  const perDay = new Map<string, number>();
  for (const e of entries) perDay.set(e.date, Math.round(((perDay.get(e.date) ?? 0) + e.hours) * 100) / 100);
  return [...perDay].filter(([, h]) => h > MAX_HOURS_PER_DAY).map(([date, hours]) => ({ date, hours })).sort((a, b) => a.date.localeCompare(b.date));
}

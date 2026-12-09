/**
 * e157: Bestellung zu einem bestehenden Einsatz finden. Viele Einsätze sind von Hand angelegt oder aus Moco übernommen;
 * die Bestellung wird später nachgezogen. Dann soll der Accountmeister den passenden Einsatz vorschlagen – über Person,
 * Zeitraum, Tagessatz, Kunde und Bestellnummer. Vorgeschlagen wird nur ein eindeutiger Treffer; bestätigt wird von Hand.
 */
export type BestandDoc = { start: string | null; end: string | null; rate: number | null; orderNumber: string | null; personName: string | null; freelancerId: string | null; internalUserId: string | null; accountIds: string[] };
export type BestandCandidate = { id: string; accountId: string; start: string | null; end: string | null; orderReference: string | null; freelancerId: string | null; internalUserId: string | null; personName: string | null; title: string; vk: number | null };
export type BestandMatch = { id: string; reasons: string[]; score: number };

/** Mindestpunktzahl für einen Vorschlag und Mindestabstand zum zweitbesten Einsatz. */
const MINDEST = 70;
const ABSTAND = 20;

const tokens = (s: string | null | undefined) => (s ?? "").toLocaleLowerCase("de").replace(/\(.*?\)/g, " ").split(/[^a-zäöüß]+/).filter((t) => t.length >= 3 && !["herr", "herrn", "frau"].includes(t));
const normNo = (x: string | null | undefined) => (x ?? "").replace(/\s+/g, "").toLowerCase();
const days = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

export function scoreEngagement(doc: BestandDoc, c: BestandCandidate): BestandMatch {
  const reasons: string[] = [];
  let score = 0;
  let who = false;
  if (doc.orderNumber && c.orderReference && normNo(doc.orderNumber) === normNo(c.orderReference)) {
    score += 100;
    who = true;
    reasons.push("gleiche Bestellnummer");
  }
  if ((doc.freelancerId && doc.freelancerId === c.freelancerId) || (doc.internalUserId && doc.internalUserId === c.internalUserId)) {
    score += 50;
    who = true;
    reasons.push("gleiche Person");
  } else if (doc.personName) {
    const want = tokens(doc.personName);
    const have = new Set([...tokens(c.personName), ...tokens(c.title)]);
    const last = want[want.length - 1];
    // Nachname muss vorkommen; steht auch der Vorname da, ist es sicherer
    if (last && have.has(last)) {
      const all = want.every((t) => have.has(t));
      score += all ? 45 : 30;
      who = true;
      reasons.push(all ? "Name der Person passt" : "Nachname passt");
    }
  }
  if (doc.start && c.start) {
    if (doc.start === c.start) { score += 30; reasons.push("gleicher Start"); }
    else if (days(doc.start, c.start) <= 7) { score += 15; reasons.push("Start bis auf wenige Tage gleich"); }
  }
  if (doc.end && c.end && doc.end === c.end) { score += 20; reasons.push("gleiches Ende"); }
  if (doc.rate != null && c.vk != null && Math.abs(doc.rate - c.vk) < 0.005) { score += 20; reasons.push("gleicher Tagessatz"); }
  if (doc.accountIds.includes(c.accountId)) { score += 20; reasons.push("gleicher Kunde"); }
  // ohne Person oder Bestellnummer nur, wenn Kunde, Start und noch ein Merkmal stimmen – und dann zählt es schwächer
  if (!who && !(doc.accountIds.includes(c.accountId) && doc.start === c.start && score >= MINDEST)) score = 0;
  return { id: c.id, reasons, score };
}

/** Der eindeutig beste Einsatz – oder keiner. Mindestens 70 Punkte und klarer Abstand zum zweiten. */
export function bestEngagementFor(doc: BestandDoc, candidates: BestandCandidate[]): BestandMatch | null {
  const ranked = candidates.map((c) => scoreEngagement(doc, c)).filter((m) => m.score >= MINDEST).sort((a, b) => b.score - a.score);
  if (!ranked.length) return null;
  if (ranked.length > 1 && ranked[0]!.score - ranked[1]!.score < ABSTAND) return null;
  return ranked[0]!;
}

import { desc, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { EXPIRY_URGENT_DAYS, EXPIRY_WINDOW_DAYS } from "@/lib/window";
import { todayIso } from "@/modules/work/calendar";
import { planStrands, type PlannedLane } from "./service";
import { MOCO_PFLICHTIG, RUNNING, STARTED } from "@/modules/kennzahlen/regeln";

/**
 * e105 – Etappe B des Strang-Konzepts: EINE Ableitung für Stand und offene Punkte.
 *
 * Aus dem Strang (Person × Konzern, Abschnitte in zeitlicher Folge) wird abgeleitet, was gilt und was zu tun ist.
 * Alle Aufgabenlisten lesen nur noch hieraus; ein Punkt verschwindet, sobald der Strang ihn nicht mehr hergibt – es
 * gibt nichts getrennt zu „erledigen“. Die Regeln (auch auf der Hilfeseite):
 *
 *  FOLGE         Der laufende Abschnitt endet in ≤ 8 Wochen, es gibt keinen Folgeabschnitt (Einsatz, Bestellung,
 *                Angebot) und niemand hat „endet“ gesagt → Folge klären (kommt / möglich / wird nicht verlängert).
 *                Ist eine Verlängerung schon vereinbart (Wunschende), heißt der Punkt „umsetzen“.
 *  NACHHALTEN    Ein Folgeangebot ist verschickt, aber noch nicht bestellt → nachhalten (nur Hinweis, keine Frist).
 *  ENDE          Das Ende ist überschritten, kein Folgeabschnitt → abschließen.
 *  BESTELLNUMMER Ein laufender oder geplanter Abschnitt hat keine Bestellnummer, auch nicht über seine Bestellung.
 *
 * Läuft der Strang ohne Zuordnung (Etappe A noch nicht überführt), bildet die Ableitung ihn im Speicher – sie hängt
 * nicht davon ab, dass strand_id schon gesetzt ist.
 */

export type PointKind = "FOLGE" | "NACHHALTEN" | "ENDE" | "BESTELLNUMMER" | "MOCO";
export type PointAction = "FOLGT" | "MOEGLICH" | "ENDET" | "ABSCHLIESSEN" | "BESTELLNUMMER" | "MOCO";
export type OpenPoint = { key: string; kind: PointKind; engagementId: string; title: string; detail: string; due: string | null; overdue: boolean; actions: PointAction[]; /** e106: Vorgang (Angebot & Bestellung), an dem die Aktion hängt */ caseId?: string };
export type Successor = { kind: "EINSATZ" | "BESTELLUNG" | "ANGEBOT"; start: string | null; end: string | null; label: string };
export type StrandState = { key: string; person: string; groupName: string; currentId: string | null; successor: Successor | null; points: OpenPoint[] };

type Eng = PlannedLane["engagements"][number];
const startOf = (e: Eng) => e.actualStart ?? e.plannedStart ?? null;
const endOf = (e: Eng) => e.actualEnd ?? e.plannedEnd ?? null;
const days = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
const de = (d: string | null) => (d ? d.split("-").reverse().join(".") : "offen");

export async function strandStates(workspaceId: string, today = todayIso()): Promise<{ states: StrandState[]; byEngagement: Map<string, StrandState> }> {
  const plan = await planStrands(workspaceId);
  const writeOn = (await import("@/modules/o2o/moco")).mocoWriteOn();
  const engIds = plan.strands.flatMap((s) => s.lanes.flatMap((l) => l.engagements.map((e) => e.id)));
  const decisions = engIds.length ? await db.query.renewalDecisions.findMany({ where: inArray(schema.renewalDecisions.engagementId, engIds), orderBy: desc(schema.renewalDecisions.createdAt) }) : [];
  const latest = new Map<string, (typeof decisions)[number]>();
  for (const d of decisions) if (!latest.has(d.engagementId)) latest.set(d.engagementId, d);
  const states: StrandState[] = [];
  const byEngagement = new Map<string, StrandState>();
  for (const s of plan.strands) for (const [i, l] of s.lanes.entries()) {
    const st: StrandState = { key: `${s.key}#${i}`, person: s.person, groupName: s.groupName, currentId: null, successor: null, points: [] };
    const live = l.engagements.filter((e) => RUNNING.includes(e.status)).sort((a, b) => (startOf(a) ?? "").localeCompare(startOf(b) ?? ""));
    // laufender Abschnitt: der zuletzt begonnene laufende, sonst der früheste geplante
    const running = live.filter((e) => STARTED.includes(e.status));
    const current = running.at(-1) ?? live[0] ?? null;
    st.currentId = current?.id ?? null;
    if (current) {
      const cStart = startOf(current) ?? "0000-01-01";
      const cEnd = endOf(current);
      const nextEng = live.find((e) => e.id !== current.id && (startOf(e) ?? "") > cStart && (!cEnd || (endOf(e) ?? "9999-12-31") > cEnd));
      const cases = l.cases.filter((c) => c.engagementId !== current.id && (c.startDate ?? "") > cStart && (!cEnd || (c.endDate ?? "9999-12-31") > cEnd));
      const order = cases.find((c) => c.status === "BEAUFTRAGT");
      const offer = cases.find((c) => c.status === "ANGEBOT_VERSENDET");
      st.successor = nextEng ? { kind: "EINSATZ", start: startOf(nextEng), end: endOf(nextEng), label: nextEng.title } : order ? { kind: "BESTELLUNG", start: order.startDate, end: order.endDate, label: `Bestellung ${order.orderNumber ?? order.number}` } : offer ? { kind: "ANGEBOT", start: offer.startDate, end: offer.endDate, label: `Angebot ${offer.offerNumber ?? offer.number}` } : null;
      const dec = latest.get(current.id);
      const said = dec && ["ABGELEHNT", "ERLEDIGT"].includes(dec.status);
      const agreed = dec && ["IN_ABSTIMMUNG", "ANGEBOTEN"].includes(dec.status) && dec.proposedTo;
      const toEnd = cEnd ? days(cEnd, today) : null;
      const href = current.id;
      if (cEnd && toEnd !== null && toEnd < 0 && current.status !== "ABGESCHLOSSEN" && (!st.successor || st.successor.kind === "ANGEBOT")) {
        st.points.push({ key: `ende:${href}`, kind: "ENDE", engagementId: current.id, title: "Ende überschritten – abschließen oder verlängern", detail: `Ende war ${de(cEnd)}`, due: cEnd, overdue: true, actions: ["ABSCHLIESSEN"] });
      } else if (st.successor?.kind === "ANGEBOT" && current.status !== "ENDET") {
        st.points.push({ key: `ren:${href}`, kind: "NACHHALTEN", engagementId: current.id, title: `Folgeangebot ist verschickt – wartet auf die Bestellung des Kunden (${st.successor.label})`, detail: `angeboten bis ${de(st.successor.end)} · dieser Einsatz endet in ${toEnd ?? "?"} Tagen · erledigt sich, sobald die Bestellung hochgeladen ist`, due: cEnd, overdue: toEnd !== null && toEnd <= EXPIRY_URGENT_DAYS, actions: ["ENDET"] });
      } else if (!st.successor && current.status !== "ENDET" && !said && toEnd !== null && (toEnd <= EXPIRY_WINDOW_DAYS || !!agreed) && STARTED.includes(current.status)) {
        st.points.push(agreed
          ? { key: `ren:${href}`, kind: "FOLGE", engagementId: current.id, title: `Verlängerung bis ${de(dec!.proposedTo)} umsetzen (Angebot, Bestellung, Vertrag)`, detail: `endet in ${toEnd} Tagen`, due: cEnd, overdue: toEnd <= EXPIRY_URGENT_DAYS, actions: ["ENDET"] }
          : { key: `ren:${href}`, kind: "FOLGE", engagementId: current.id, title: dec?.status === "MOEGLICH" ? `Verlängerung möglich${dec.proposedTo ? ` bis ${de(dec.proposedTo)}` : ""} – BD klärt` : "Verlängerung klären", detail: `endet in ${toEnd} Tagen`, due: cEnd, overdue: toEnd <= EXPIRY_URGENT_DAYS, actions: ["FOLGT", "MOEGLICH", "ENDET"] });
      }
    }
    for (const e of live.filter((x) => [...MOCO_PFLICHTIG].includes(x.status))) {
      const viaCase = l.cases.some((c) => c.engagementId === e.id && c.orderNumber);
      if (!e.orderReference && !viaCase) st.points.push({ key: `po:${e.id}`, kind: "BESTELLNUMMER", engagementId: e.id, title: "Bestellnummer fehlt", detail: "", due: null, overdue: false, actions: ["BESTELLNUMMER"] });
      // e106 (Etappe C): Bestellung bestätigt, aber in Moco fehlt das Projekt – nur wenn der Accountmeister nach Moco schreibt
      const order = l.cases.find((c) => c.engagementId === e.id && c.status === "BEAUFTRAGT" && !c.isRenewal);
      if (writeOn && order && !e.mocoProjectId) {
        const moco = ((order.systems ?? {}) as { moco?: { results?: { state: string; title: string; detail: string }[] } }).moco;
        const why = moco?.results?.find((r) => r.state !== "ERLEDIGT");
        st.points.push({ key: `moco:${e.id}`, kind: "MOCO", engagementId: e.id, title: "In Moco fehlt das Projekt", detail: why ? `${why.title}: ${why.detail}` : "noch nicht übertragen", due: null, overdue: false, actions: ["MOCO"], caseId: order.id });
      }
    }
    states.push(st);
    for (const e of l.engagements) byEngagement.set(e.id, st);
  }
  return { states, byEngagement };
}

/** Offene Punkte genau eines Einsatzes (für die Einsatzakte). */
export async function pointsForEngagement(workspaceId: string, engagementId: string): Promise<{ points: OpenPoint[]; successor: Successor | null; isCurrent: boolean }> {
  const { byEngagement } = await strandStates(workspaceId);
  const st = byEngagement.get(engagementId);
  if (!st) return { points: [], successor: null, isCurrent: false };
  return { points: st.points.filter((p) => p.engagementId === engagementId), successor: st.currentId === engagementId ? st.successor : null, isCurrent: st.currentId === engagementId };
}


/**
 * e107 – Etappe D: die Abschnitte des Strangs, zu dem ein Einsatz gehört – für den Kopf der Akte. Vormerkungen und
 * Vorstellungen (Kandidaturen ohne Einsatz), Angebote und Bestellungen (Vorgänge) und Einsätze in zeitlicher Folge.
 * Sichtbarkeit: wer die Akte sieht, sieht ihre Abschnitte; Links führen auf die eigenen Seiten (dort gelten deren Rechte).
 */
export type StrandSection = { kind: "VORGEMERKT" | "VORGESTELLT" | "ANGEBOT" | "BESTELLUNG" | "EINSATZ"; id: string; label: string; status: string; start: string | null; end: string | null; href: string; current: boolean };

export async function strandSections(workspaceId: string, engagementId: string): Promise<{ person: string; groupName: string; sections: StrandSection[] } | null> {
  const plan = await planStrands(workspaceId);
  for (const s of plan.strands) for (const l of s.lanes) {
    if (!l.engagements.some((e) => e.id === engagementId)) continue;
    const out: StrandSection[] = [];
    const engByCand = new Set(l.engagements.map((e) => e.candidacyId));
    const posIds = [...new Set(l.candidacies.map((c) => c.positionId))];
    const positions = posIds.length ? await db.query.staffingPositions.findMany({ where: inArray(schema.staffingPositions.id, posIds), columns: { id: true, title: true, opportunityId: true, desiredStart: true, plannedEnd: true } }) : [];
    for (const c of l.candidacies) {
      if (engByCand.has(c.id)) continue;
      const p = positions.find((x) => x.id === c.positionId);
      out.push({ kind: ["VORGESTELLT", "INTERVIEW", "AUSGEWAEHLT"].includes(c.status) ? "VORGESTELLT" : "VORGEMERKT", id: c.id, label: p?.title ?? "Position", status: c.status.toLowerCase(), start: c.availableFrom ?? p?.desiredStart ?? null, end: c.availableTo ?? p?.plannedEnd ?? null, href: p ? `/chancen/${p.opportunityId}` : "#", current: false });
    }
    for (const c of l.cases) {
      if (c.engagementId && c.status === "BEAUFTRAGT" && !c.isRenewal) continue; // die Bestellung steckt im Einsatz
      out.push({ kind: c.status === "BEAUFTRAGT" ? "BESTELLUNG" : "ANGEBOT", id: c.id, label: c.status === "BEAUFTRAGT" ? `Bestellung ${c.orderNumber ?? c.number}${c.isRenewal ? " (Verlängerung)" : ""}` : `Angebot ${c.offerNumber ?? c.number}`, status: c.status === "BEAUFTRAGT" ? "bestellt" : c.status === "ANGEBOT_VERSENDET" ? "verschickt" : c.status.toLowerCase(), start: c.startDate, end: c.endDate, href: `/angebot-bestellung/${c.id}`, current: false });
    }
    for (const e of l.engagements) out.push({ kind: "EINSATZ", id: e.id, label: e.title, status: e.status.toLowerCase(), start: e.actualStart ?? e.plannedStart, end: e.actualEnd ?? e.plannedEnd, href: `/einsaetze/${e.id}`, current: e.id === engagementId });
    out.sort((a, b) => (a.start ?? "9999").localeCompare(b.start ?? "9999"));
    return { person: s.person, groupName: s.groupName, sections: out };
  }
  return null;
}

/** e107: Strang-Schlüssel je Einsatz (für die Zeitleiste: Abschnitte eines Strangs verbinden). */
export async function strandKeysFor(workspaceId: string): Promise<Map<string, string>> {
  const plan = await planStrands(workspaceId);
  const m = new Map<string, string>();
  for (const s of plan.strands) for (const [i, l] of s.lanes.entries()) for (const e of l.engagements) m.set(e.id, `${s.key}#${i}`);
  return m;
}

import { PLAN_TAGE_JE_MONAT } from "./regeln";
/**
 * e154 EINE QUELLE für Chancen und Pipeline (siehe kennzahlen/regeln für Einsätze). Hier steht, welche Stufen „offen“
 * sind, was „in der Pipeline“ heißt und wie der Monatswert und sein Gewicht gerechnet werden. Seiten und Module nutzen
 * diese Regeln und rechnen nichts selbst; tests/kennzahlen.test.ts sucht nach Kopien.
 */

/** Offene Stufen einer Chance – weder beauftragt noch zurückgestellt noch beendet. */
export const OFFENE_STUFEN = ["ANTIZIPIERT", "IN_KLAERUNG", "BESTAETIGT", "PROFIL_ANGEBOT_VORGESTELLT", "AUSWAHL_BESTELLUNG"] as const;
/** In Arbeit: offen und vom Kunden ausgesprochen (nicht nur antizipiert). */
export const IN_ARBEIT_STUFEN = ["IN_KLAERUNG", "BESTAETIGT", "PROFIL_ANGEBOT_VORGESTELLT", "AUSWAHL_BESTELLUNG"] as const;
/** Wahrscheinlichkeit je Stufe. */
export const STUFEN_GEWICHT: Record<string, number> = { ANTIZIPIERT: 0.1, IN_KLAERUNG: 0.25, BESTAETIGT: 0.5, PROFIL_ANGEBOT_VORGESTELLT: 0.7, AUSWAHL_BESTELLUNG: 0.9 };

const has = (list: readonly string[], v: string | null | undefined) => !!v && list.includes(v);

export const chance = {
  offen: (o: { status: string }) => has(OFFENE_STUFEN, o.status),
  inArbeit: (o: { status: string }) => has(IN_ARBEIT_STUFEN, o.status),
  antizipiert: (o: { status: string }) => o.status === "ANTIZIPIERT",
  /** In der Pipeline zählt eine offene Chance nur, solange ihr Einsatz noch nicht läuft (sonst steht sie im laufenden Umsatz). */
  inPipeline: (o: { status: string }, einsatzLaeuft: boolean) => chance.offen(o) && !einsatzLaeuft,
  gewicht: (status: string) => STUFEN_GEWICHT[status] ?? 0,
  /** Monatswert: Tagessatz × Köpfe × Plantage je Monat (e180: 18, wie beim Planumsatz der Einsätze). */
  monatswert: (vkProTag: number | null | undefined, koepfe = 1) => (vkProTag ?? 0) * koepfe * PLAN_TAGE_JE_MONAT,
  gewichteterMonatswert: (vkProTag: number | null | undefined, koepfe: number, status: string) => chance.monatswert(vkProTag, koepfe) * chance.gewicht(status),
} as const;

export const CHANCEN_LABEL = {
  offen: "offene Chancen",
  inPipeline: "Chancen in der Pipeline",
  pipelineGewichtet: "Pipeline gewichtet je Monat",
  pipelineUngewichtet: "Pipeline ungewichtet je Monat",
} as const;

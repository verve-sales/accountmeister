import { cache } from "react";
import type { Actor } from "@/modules/identity/actor";
import { listEngagements } from "@/modules/engagements/service";
import { listRenewalCards } from "@/modules/engagements/care";
import { freelancerContractStatus } from "@/modules/freelancers/overview";
import { KENNZAHL_KEYS, regel, type KennzahlKey } from "./regeln";

/**
 * e153: die Einsatz-Kennzahlen einer Person – einmal gerechnet, überall dieselben Zahlen. Grundlage sind die Einsätze,
 * die die Person sehen darf (wie in der Einsatzliste), und ihre Verlängerungskarten. Je Kennzahl die Einsatz-IDs, damit
 * jede Seite dieselbe Menge auch filtern und verlinken kann.
 */
export type EinsatzKennzahlen = { ids: Record<KennzahlKey, string[]>; n: Record<KennzahlKey, number>; freelancerVertragOffenPersonen: number };

async function compute(actor: Actor): Promise<EinsatzKennzahlen> {
  const [{ items }, cards] = await Promise.all([listEngagements(actor, "alle"), listRenewalCards(actor).catch(() => [])]);
  const flEngs = items.filter((e) => e.freelancerId && regel.laufendUndGeplant(e));
  const contracts = await freelancerContractStatus(flEngs.map((e) => e.id));
  const pick = (f: (e: (typeof items)[number]) => boolean) => items.filter(f).map((e) => e.id);
  const toStart = [...new Set(cards.filter((c) => c.mode === "ANSTOSSEN").map((c) => c.engagementId))];
  const toDecide = [...new Set(cards.filter((c) => c.mode === "ENTSCHEIDEN").map((c) => c.engagementId))];
  const ids: Record<KennzahlKey, string[]> = {
    laufendUndGeplant: pick(regel.laufendUndGeplant),
    gestartet: pick(regel.gestartet),
    endeUeberschritten: pick(regel.endeUeberschritten),
    endetImFenster: pick((e) => regel.endetImFenster(e)),
    endetOhneEntscheidung: pick((e) => regel.endetOhneEntscheidung(e)),
    verlaengerungAnzustossen: toStart,
    verlaengerungZuEntscheiden: toDecide,
    verlaengerungOffen: [...new Set([...toStart, ...toDecide])],
    ohneVerlaengerungsAnsprechpartner: pick(regel.ohneVerlaengerungsAnsprechpartner),
    unterlagenOffen: pick(regel.unterlagenOffen),
    bestellnummerFehlt: pick(regel.bestellnummerFehlt),
    freelancerVertragOffen: flEngs.filter((e) => regel.freelancerVertragOffen(e, contracts.get(e.id))).map((e) => e.id),
  };
  const n = Object.fromEntries(KENNZAHL_KEYS.map((k) => [k, ids[k].length])) as Record<KennzahlKey, number>;
  const open = new Set(ids.freelancerVertragOffen);
  return { ids, n, freelancerVertragOffenPersonen: new Set(flEngs.filter((e) => open.has(e.id)).map((e) => e.freelancerId)).size };
}

/** Je Anfrage einmal gerechnet (mehrere Bausteine einer Seite teilen sich das Ergebnis). */
export const einsatzKennzahlen = cache(compute);

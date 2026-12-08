


import { ForbiddenError } from "@/lib/errors";

import { hasRole, type Actor } from "@/modules/identity/actor";

import { listEngagements } from "@/modules/engagements/service";
import { listRenewalCards } from "@/modules/engagements/care";
import { einsatzKennzahlen } from "@/modules/kennzahlen/einsaetze";
import { regel } from "@/modules/kennzahlen/regeln";


/**
 * Sales-Ops-Sicht (e37): ein Arbeitsplatz für Sales Operations – was ist anzustoßen, wo fehlen Ansprechpartner oder
 * Unterlagen, was ist aufzuräumen – und eine Schnellerfassung für neue Assignments (Einsatz mit Auftrag/Bestellung).
 * Sales Operations trifft dabei keine kommerzielle Entscheidung; die Verlängerung bestätigt weiter der BD-Kontext.
 */

export function canUseSalesOps(actor: Actor): boolean {
  return actor.roles.has("SALES_OPS") || hasRole(actor, "CEO") || actor.roles.has("ADMIN");
}

export async function salesOpsOverview(actor: Actor) {
  if (!canUseSalesOps(actor)) throw new ForbiddenError("Die Sales-Ops-Sicht nutzen Sales Operations und Geschäftsführung.");
  const [{ items: running }, cards, kz] = await Promise.all([listEngagements(actor, "laufend"), listRenewalCards(actor), einsatzKennzahlen(actor)]);
  // e136: Moco-Hinweise, Abgleich und Übergaben stehen in einer Liste „Nicht im Gleichlauf“
  const gleichlauf = await (await import("@/modules/gleichlauf/service")).driftCounts(actor);
  const ending = running.filter((e) => regel.endetImFenster(e)).sort((a, b) => (a.endDate ?? "").localeCompare(b.endDate ?? ""));
  const toStart = cards.filter((c) => c.mode === "ANSTOSSEN");
  return {
    // e153: alle Zahlen aus der einen Kennzahlen-Quelle
    kpis: {
      anzustossen: kz.n.verlaengerungAnzustossen,
      inEntscheidung: kz.n.verlaengerungZuEntscheiden,
      ohneAnsprechpartner: kz.n.ohneVerlaengerungsAnsprechpartner,
      unterlagenOffen: kz.n.unterlagenOffen,
      endeUeberschritten: kz.n.endeUeberschritten,
      laufend: kz.n.laufendUndGeplant,
      nichtImGleichlauf: gleichlauf.offen,
      gleichlaufUeberfaellig: gleichlauf.ueberfaellig,
    },
    ending,
    renewalCards: toStart,
  };
}



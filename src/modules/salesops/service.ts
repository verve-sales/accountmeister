import { EXPIRY_WINDOW_DAYS } from "@/lib/window";



import { ForbiddenError } from "@/lib/errors";

import { hasRole, type Actor } from "@/modules/identity/actor";
import { todayIso, plusDaysIso } from "@/modules/work/calendar";

import { listEngagements } from "@/modules/engagements/service";
import { listRenewalCards } from "@/modules/engagements/care";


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
  const [{ items: running, counts }, cards] = await Promise.all([listEngagements(actor, "laufend"), listRenewalCards(actor)]);
  // e136: Moco-Hinweise, Abgleich und Übergaben stehen in einer Liste „Nicht im Gleichlauf“
  const gleichlauf = await (await import("@/modules/gleichlauf/service")).driftCounts(actor);
  const t = todayIso();
  const horizon = plusDaysIso(t, EXPIRY_WINDOW_DAYS);
  const ending = running.filter((e) => e.endDate && e.endDate <= horizon).sort((a, b) => (a.endDate ?? "").localeCompare(b.endDate ?? ""));
  const toStart = cards.filter((c) => c.mode === "ANSTOSSEN");
  const inDecision = cards.filter((c) => c.mode === "ENTSCHEIDEN" || c.status === "IN_ABSTIMMUNG" || c.status === "ANGEBOTEN");
  return {
    kpis: {
      anzustossen: toStart.length,
      inEntscheidung: inDecision.length,
      ohneAnsprechpartner: counts.ohne_ansprechpartner,
      unterlagenOffen: counts.vertrag_offen,
      endeUeberschritten: counts.ende_ueberschritten,
      laufend: counts.laufend,
      nichtImGleichlauf: gleichlauf.offen,
      gleichlaufUeberfaellig: gleichlauf.ueberfaellig,
    },
    ending,
    renewalCards: toStart,
  };
}



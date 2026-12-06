"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "./Icon";

/** e139: „?“ in der Kopfzeile – öffnet das Hilfekapitel zur aktuellen Seite (längster passender Pfad). */
const TOPICS: [string, string][] = [
  ["/kunden/anlage", "anlegen"], ["/kunden/:id/bild", "kundenbild"], ["/kunden/:id/health", "health"], ["/kunden/:id", "accountseite"], ["/kunden", "kundenansicht"],
  ["/meine-bds", "kundenansicht"], ["/kundenrunde", "kundenrunde"], ["/entwicklung", "kundenentwicklung"], ["/setups", "strategie"], ["/artefakte", "artefakte"],
  ["/chancen/:id", "chance-seite"], ["/chancen", "chance-status"], ["/besetzung/freelancer", "freelancer-profil"], ["/besetzung", "besetzung"], ["/vorgehen", "vorgehen"],
  ["/einsaetze/:id", "einsatz"], ["/einsaetze", "einsatz"], ["/assignments/checkins", "checkin"], ["/assignments", "einsatz"], ["/angebot-bestellung", "auftragseingang"],
  ["/gleichlauf", "gleichlauf"], ["/uebergaben", "gleichlauf"], ["/sales-ops", "sales-ops"], ["/vertragsbuero", "sales-ops"], ["/timesheets", "timesheets"], ["/abrechnung", "timesheets"],
  ["/ziele", "ziele"], ["/kundenverantwortliche", "meine-principals"], ["/meine-principals", "meine-principals"], ["/mein-team", "teams"], ["/ratecard", "teams"], ["/fragen", "wochenfragen"],
  ["/weeklys", "weekly"], ["/provision", "provision"], ["/kompetenzen", "kompetenzen"], ["/rechte", "rollen"], ["/moco", "moco"], ["/bereinigung", "bereinigung"], ["/straenge", "straenge"],
  ["/start", "start"], ["/meine-arbeit", "vorgaenge"], ["/aufgaben", "vorgaenge"], ["/team", "teams"], ["/eingang", "eingang"], ["/einstellungen", "einstellungen"], ["/benachrichtigungen", "benachrichtigungen"],
];

function topicFor(path: string): string | null {
  for (const [pattern, id] of TOPICS) {
    const re = new RegExp(`^${pattern.replace(/:id/g, "[^/]+")}(/|$)`);
    if (re.test(path)) return id;
  }
  return null;
}

export function HelpButton() {
  const path = usePathname() ?? "/";
  const id = topicFor(path);
  const href = id ? `/hilfe?thema=${id}#${id}` : "/hilfe";
  return (
    <Link href={href} className="icon-btn" aria-label="Hilfe zu dieser Seite" title="Hilfe zu dieser Seite">
      <Icon name="help" size={19} />
    </Link>
  );
}

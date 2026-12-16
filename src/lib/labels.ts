/** Deutsche Anzeigetexte für Zustände – Status immer als Text (Briefing 18.1). */
export const signalStatusLabel: Record<string, string> = {
  NEU: "Neu",
  PRUEFUNG_UEBERNOMMEN: "Prüfung übernommen",
  IN_KLAERUNG: "In Klärung",
  MIT_BEDARF_VERKNUEPFT: "Mit Chance verknüpft",
  ZURUECKGESTELLT: "Zurückgestellt",
  BEENDET: "Beendet",
};
export const actionStatusLabel: Record<string, string> = {
  VORGESCHLAGEN: "Vorgeschlagen",
  ANGENOMMEN: "Angenommen",
  IN_ARBEIT: "In Arbeit",
  BLOCKIERT: "Blockiert",
  ERLEDIGT: "Erledigt",
  VERWORFEN: "Verworfen",
};
export const handoverStatusLabel: Record<string, string> = {
  ENTWURF: "Entwurf",
  ANGEFRAGT: "Angefragt",
  ANGENOMMEN: "Angenommen",
  ZURUECKGEGEBEN: "Zurückgegeben",
  ABGESCHLOSSEN: "Abgeschlossen",
};
export const setupStatusLabel: Record<string, string> = { ENTWURF: "Entwurf", AKTIV: "Aktiv", RUHEND: "Ruhend", ARCHIVIERT: "Archiviert" };
export const visibilityLabel: Record<string, string> = { MITGLIEDER: "Nur Beteiligte", ACCOUNT_TEAM: "Kundenteam", WORKSPACE: "Gesamter Arbeitsraum" };
export const contributionLabel: Record<string, string> = {
  ANKER_KONTEXT: "Kontaktpate – Kontextbeitrag",
  ANKER_RUECKFRAGEN: "Kontaktpate – fachliche Rückfragen",
  ANKER_EINFUEHRUNG: "Kontaktpate – Einführung möglich",
  BD_ZUSTAENDIG: "BD – zuständig",
  BEOBACHTER: "Beobachter",
  PRINCIPAL_ZUSTAENDIG: "Principal – zuständig",
};
export const accessClassLabel: Record<string, string> = {
  PERSOENLICH: "Persönlich (nur Quelleninhaber)",
  SETUP: "Projekt-Beteiligte",
  ACCOUNT_TEAM: "Kundenteam",
  WORKSPACE: "Arbeitsraum",
};
export const epistemicLabel: Record<string, string> = {
  UNGEPRUEFT_EXTRAHIERT: "Ungeprüft extrahiert",
  AUSSAGE_WIEDERGEGEBEN: "Aussage wiedergegeben",
  SACHVERHALT_BESTAETIGT: "Sachverhalt bestätigt",
  HYPOTHESE: "Hypothese",
  WIDERSPRUECHLICH: "Widersprüchlich",
  UEBERHOLT: "Überholt",
};
export const sourceTypeLabel: Record<string, string> = { NOTIZ: "Notiz", PROTOKOLL: "Protokoll", EMAIL: "E-Mail", TERMIN: "Termin", OEFFENTLICH: "Öffentliche Quelle", DOKUMENT: "Dokument", INTERVIEW: "Interview", CHAT: "Teams-Chat" };
export const accountStatusLabel: Record<string, string> = { ACTIVE: "aktiv", DORMANT: "ruhend", ARCHIVED: "archiviert" };
export const orgTypeLabel: Record<string, string> = { KONZERN: "Konzern", TOCHTERGESELLSCHAFT: "Tochtergesellschaft", EINZELUNTERNEHMEN: "Einzelunternehmen", OEFFENTLICH: "Öffentliche Einrichtung", SONSTIGE: "Sonstige" };
export const stanceLabel: Record<string, string> = { UNBEKANNT: "unbekannt", POSITIV: "positiv", NEUTRAL: "neutral", KRITISCH: "kritisch" };
export const influenceLabel: Record<string, string> = { UNBEKANNT: "unbekannt", HOCH: "hoch", MITTEL: "mittel", NIEDRIG: "niedrig" };
export const interviewStatusLabel: Record<string, string> = { LAUFEND: "Läuft", ABGESCHLOSSEN: "Abgeschlossen", VERWORFEN: "Verworfen" };
export const extractStatusLabel: Record<string, string> = { OK: "Vollständig", TEILWEISE: "Teilweise", LEER: "Kein Text", FEHLER: "Fehler" };
export const intakeStatusLabel: Record<string, string> = { ENTWURF: "Entwurf", UEBERNOMMEN: "Übernommen", VERWORFEN: "Verworfen" };
export const roleLabel: Record<string, string> = { ANKER: "Kontaktpate", BD: "BD", PRINCIPAL: "Principal", CEO: "Geschäftsführung", ADMIN: "Administration", SALES_OPS: "Sales Operations", COACH: "Coach (nur lesen)", CREDIT_PATE: "Credit-Pate (gibt Credit-Pitches frei)" };

export function fmtDate(d: string | Date | null | undefined, tz = "Europe/Berlin"): string {
  if (!d) return "–";
  const date = typeof d === "string" ? (d.length === 10 ? new Date(d + "T00:00:00") : new Date(d)) : d;
  return date.toLocaleDateString("de-DE", { timeZone: typeof d === "string" && d.length === 10 ? undefined : tz });
}
export function fmtDateTime(d: Date | string | null | undefined, tz = "Europe/Berlin"): string {
  if (!d) return "–";
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleString("de-DE", { timeZone: tz, dateStyle: "medium", timeStyle: "short" });
}

export const relationshipStateLabel: Record<string, string> = {
  NAME_FUNKTION_BEKANNT: "Name/Funktion bekannt",
  VORSTELLUNG_ANGEFRAGT: "Vorstellung angefragt",
  VORGESTELLT: "Vorgestellt",
  IM_AUSTAUSCH: "Im Austausch",
  KONKRETE_ZUSAMMENARBEIT: "Konkrete Zusammenarbeit",
  NICHT_AKTIV: "Derzeit nicht aktiv",
};
export const actionChannelLabel: Record<string, string> = {
  GESPRAECH: "Gespräch",
  TELEFON: "Telefon",
  EMAIL: "E-Mail",
  LINKEDIN: "LinkedIn",
  SONSTIGE: "Sonstige",
};
export const accessPlanStatusLabel: Record<string, string> = {
  ENTWURF: "Entwurf",
  IN_ABSTIMMUNG: "In Abstimmung",
  VERMITTLUNG_ZUGESAGT: "Vermittlung zugesagt",
  VORGESTELLT: "Vorgestellt",
  NICHT_MOEGLICH: "Derzeit nicht möglich",
  BEENDET: "Beendet",
};
export const stepKindLabel: Record<string, string> = { BELEGT: "Belegt", GEPLANT: "Geplant", HYPOTHETISCH: "Hypothetisch" };
export const readinessLabel: Record<string, string> = { UNBEKANNT: "Bereitschaft unbekannt", ANGEFRAGT: "Vermittlung angefragt", BEREIT: "Bereit zu vermitteln", ABGELEHNT: "Vermittlung abgelehnt" };
export const reviewStatusLabel: Record<string, string> = {
  GEPLANT: "Geplant",
  IN_VORBEREITUNG: "In Vorbereitung",
  LAUFEND: "Laufend",
  BESTAETIGUNG_OFFEN: "Bestätigung offen",
  BESTAETIGT: "Bestätigt",
};
export const priorityKindLabel: Record<string, string> = { VERLAENGERN: "Verlängern", AUSWEITEN: "Ausweiten", VERTIEFEN: "Vertiefen", UEBERTRAGEN: "Auf andere Bereiche übertragen", REAKTIVIEREN: "Reaktivieren" };
export const priorityStatusLabel: Record<string, string> = { VORGESCHLAGEN: "Vorgeschlagen", VEREINBART: "Vereinbart", ZURUECKGESTELLT: "Bewusst zurückgestellt", ERREICHT: "Erreicht", VERWORFEN: "Verworfen" };
export const artifactStatusLabel: Record<string, string> = { ENTWURF: "Entwurf", GEPRUEFT: "Geprüft", FREIGEGEBEN: "Freigegeben", UEBERHOLT: "Überholt" };
export const artifactVariantLabel: Record<string, string> = { INTERN: "Interne Notiz", EXTERN: "Kundentext" };
export const implementationLabel: Record<string, string> = { ANSICHT: "Als Ansicht umgesetzt", TEXTENTWURF: "Textentwurf verfügbar", FOLGT: "Textentwurf verfügbar; Objektbezug folgt" };
export const suggestionStatusLabel: Record<string, string> = { NEU: "Neu", GEPRUEFT: "Geprüft", ANGENOMMEN: "Angenommen", VERAENDERT: "Verändert übernommen", ZURUECKGESTELLT: "Zurückgestellt", ABGELEHNT: "Abgelehnt", ERLEDIGT: "Erledigt", UEBERHOLT: "Überholt" };
export const suggestionTypeLabel: Record<string, string> = { BEOBACHTUNG: "Beobachtung", AKTION: "Aktion (Vorschlag)", ENTSCHEIDUNG: "Entscheidung", OFFENE_FRAGE: "Offene Frage", PERSON: "Person erwähnt", KONFLIKT: "Widerspruch", KONTAKTAUFNAHME: "Kontaktaufnahme (Vorschlag)", VERLAENGERUNG: "Verlängerung", KARTE: "Eingang" };
export const priorityCategoryLabel: Record<string, string> = { KONKRETE_ANFRAGE: "Konkrete Anfrage / Termin", BLOCKIERTE_AKTION: "Blockierte Aktion", NEUE_INFORMATION: "Neue Information", ZUGANGSLUECKE: "Zugangslücke", PLANUNGSANLASS: "Planungs-/Verlängerungsanlass", VERBESSERUNGSIDEE: "Verbesserungsidee" };
export const feedbackReasonLabel: Record<string, string> = { FALSCHE_ANNAHME: "Falsche Annahme", BEREITS_ERLEDIGT: "Bereits erledigt", UNPASSEND: "Unpassend", NICHT_ZULAESSIG: "Nicht zulässig", KEIN_AKTUELLER_ANLASS: "Kein aktueller Anlass", SONSTIGES: "Sonstiges" };
export const importStatusLabel: Record<string, string> = { VORGESCHLAGEN: "Vorgeschlagen", UEBERNOMMEN: "Übernommen", AUSGEWERTET: "Ausgewertet", BESTAETIGT: "Bestätigt", FEHLER: "Fehler", VERWORFEN: "Verworfen" };
export const importKindLabel: Record<string, string> = { PROTOKOLL_TEXT: "Protokolltext", PROTOKOLL_DATEI: "Protokolldatei", MAIL: "E-Mail", TERMIN: "Termin", CHAT: "Teams-Chat" };
export const integrationStatusLabel: Record<string, string> = { VERBUNDEN_FIXTURE: "Verbunden (Fixture-Modus)", VERBUNDEN: "Verbunden", ABGELAUFEN: "Abgelaufen – erneut anmelden", WIDERRUFEN: "Widerrufen", FEHLER: "Fehler" };
export const supportStatusLabel: Record<string, string> = { ANGEFRAGT: "Angefragt", ANGENOMMEN: "Angenommen", ZURUECKGEGEBEN: "Zurückgegeben", ERLEDIGT: "Erledigt", ZURUECKGEZOGEN: "Zurückgezogen" };
export const goalStatusLabel: Record<string, string> = { ENTWURF: "Entwurf", ZUR_ABSTIMMUNG: "Zur Abstimmung", VEREINBART: "Vereinbart", GEAENDERT: "Geändert – erneute Abstimmung", BEENDET: "Beendet" };
export const reviewTypeLabel: Record<string, string> = { BD_ANKER_WEEKLY: "BD-/Kontaktpaten-Weekly", PRINCIPAL_BD_WEEKLY: "Principal-/BD-Weekly", CEO_PRINCIPAL_ZIELGESPRAECH: "CEO-/Principal-Zielgespräch" };
export const opportunityStatusLabel: Record<string, string> = { ANTIZIPIERT: "Antizipiert", IN_KLAERUNG: "In Klärung", BESTAETIGT: "Bestätigt", PROFIL_ANGEBOT_VORGESTELLT: "Profil/Angebot vorgestellt", AUSWAHL_BESTELLUNG: "Auswahl/Bestellung", BEAUFTRAGT: "Beauftragt", ZURUECKGESTELLT: "Zurückgestellt", BEENDET: "Beendet" };
export const decisionRoleLabel: Record<string, string> = { BEDARFSTRAEGER: "Bedarfsträger", FACHLICHE_BEWERTUNG: "Fachliche Bewertung / Profilauswahl", BUDGETVERANTWORTUNG: "Budgetverantwortung", EINKAUF_VERTRAGSWEG: "Einkauf und Vertragsweg", ZUSAETZLICHE_FREIGABE: "Zusätzliche Freigabe", UNTERSTUETZER_SPONSOR: "Belegter Unterstützer / Sponsor" };
export const offerStatusLabel: Record<string, string> = { ENTWURF: "Entwurf", GEPRUEFT: "Geprüft", VORGESTELLT: "Tatsächlich vorgestellt", RUECKMELDUNG_OFFEN: "Rückmeldung offen", AKZEPTIERT: "Akzeptiert", ABGELEHNT: "Abgelehnt", ZURUECKGEZOGEN: "Zurückgezogen" };
export const orderStatusLabel: Record<string, string> = { IN_VORBEREITUNG: "In Vorbereitung", NACHWEISE_UNVOLLSTAENDIG: "Nachweise unvollständig", BEAUFTRAGUNG_BESTAETIGT: "Beauftragung bestätigt", BEENDET_STORNIERT: "Beendet / storniert" };
export const engagementStatusLabel: Record<string, string> = { GEPLANT: "Einsatz geplant", STARTBEREIT: "Startbereit", GESTARTET: "Gestartet", BEENDET: "Beendet" };
export const requirementStatusLabel: Record<string, string> = { OFFEN: "Offen", NACHWEIS_VORGELEGT: "Nachweis vorgelegt", BESTAETIGT: "Bestätigt", NICHT_ANWENDBAR: "Nicht anwendbar (begründet)" };

// Vorgehensmuster (Etappe 20)
export const playbookScopeLabel: Record<string, string> = { ACCOUNT: "Kunde", SETUP: "Projekt", OPPORTUNITY: "Chance" };
export const playbookRunStatusLabel: Record<string, string> = { AKTIV: "läuft", ABGESCHLOSSEN: "abgeschlossen", ZURUECKGESTELLT: "zurückgestellt" };
export const playbookStepStatusLabel: Record<string, string> = { WARTET: "wartet", OFFEN: "aktuell", ERLEDIGT: "erledigt", UEBERSPRUNGEN: "übersprungen" };

/** „heute“, „gestern“, „vor 5 Tagen“ – statt „vor 0 Tag(en)“; ab 999 Tagen „nie“. */
export function agoLabel(days: number): string {
  if (days >= 999) return "nie";
  if (days <= 0) return "heute";
  if (days === 1) return "gestern";
  return `vor ${days} Tagen`;
}

/** e62: Zahl mit richtiger Ein-/Mehrzahl („1 Chance“, „3 Chancen“) statt „Chance(n)“. */
export function pl(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** e64: Einsatztitel ohne den angehängten Personennamen („Testmanagement – Jana Jung (fiktiv)“ → „Testmanagement“), wenn die Person ohnehin daneben steht. */
export function titleWithoutPerson(title: string, person: string | null | undefined): string {
  if (!person) return title;
  const p = person.replace(/\s*\(intern\)$/, "").trim();
  const t = title.replace(new RegExp(`\\s*[–-]\\s*${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`), "").trim();
  return t || title;
}

/** e64: ISO-Datum (JJJJ-MM-TT) für Texte in deutscher Form (16.12.2026); alles andere unverändert. */
export function isoDe(d: string | null | undefined): string {
  if (!d) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  return m ? `${Number(m[3])}.${Number(m[2])}.${m[1]}` : d;
}

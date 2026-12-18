/**
 * Hilfe-Wissen (Etappe 25): Handbuch, Funktionen und Einstellungen als eine gepflegte Quelle.
 *  - Der Assistent bekommt daraus die zur Frage passenden Abschnitte (Stichwortsuche, kein Embedding) und
 *    beantwortet Rückfragen zur Anwendung nur daraus – mit Menüpfad, ohne Funktionen zu erfinden.
 *  - Dieselben Abschnitte zeigt die Seite /hilfe.
 *  - Pflegeregel: Wer eine Funktion ändert, ändert hier den Abschnitt mit (Test „hilfe.test.ts“ prüft Grundaussagen).
 */

export type HelpSection = {
  id: string;
  title: string;
  /** Wo man es findet (Menüpfad) */
  where: string;
  /** Suchbegriffe (klein, ohne Umlaute-Sonderfälle – die Suche normalisiert) */
  keywords: string[];
  body: string;
};

export const HELP_SECTIONS: HelpSection[] = [
  {
    id: "timesheet-hochladen",
    title: "Timesheet hochladen",
    where: "Timesheet → Timesheet hochladen · Start → Kachel „Timesheet“",
    keywords: ["timesheet", "stunden", "hochladen", "upload", "arbeitstag", "frist", "bestaetigen", "summe", "tagesansicht", "moco", "zeiterfassung", "ueberfaellig"],
    body: `Bis zum 3. Arbeitstag des Folgemonats lädst du das vom Kunden freigegebene Timesheet hoch: Datei in die Ablagefläche ziehen (PDF, Excel, CSV oder Text), „Hochladen und lesen“, die gelesenen Stunden je Tag und die Summe prüfen, bestätigen. Erst nach dem Bestätigen geht es ans Backoffice, das daraus abrechnet.
Regeln: Bitte die Tagesansicht exportieren – Exporte nur mit Wochensummen werden abgelehnt. Ein Tag sind 8 Stunden; mehr als 10 Stunden an einem Tag werden abgelehnt. Moco ist unsere Zeiterfassung; ob die Anwendung für dich dort bucht oder du wie bisher selbst buchst, steht auf der Seite über der Ablagefläche.
Die Leiste „Die letzten sechs Monate“ zeigt je Monat den Stand (offen, überfällig, zu bestätigen, bestätigt); ein Klick öffnet den Monat. Ist dir kein Einsatz zugeordnet, ist nichts fällig – stimmt das nicht, bitte dem Backoffice Bescheid geben.`,
  },
  {
    id: "credits",
    title: "Credits – Stand, Soll und Verlauf",
    where: "Credits & Pitches · Start → Kachel „Deine Credits“",
    keywords: ["credit", "credits", "verguetung", "ziel", "180", "soll", "hochrechnung", "fakturatage", "stand", "verlauf", "vorjahr", "abnahme"],
    body: `Ein Credit ist ein Tag (8 Stunden). Credits entstehen aus Fakturatagen (Stunden auf Kundenprojekten ÷ 8) und aus abgenommenen internen Projekten. Das Ziel sind 180 im Jahr.
Die Karte zeigt den Stand, das Soll bis heute (das Jahresziel anteilig nach verstrichenen Tagen seit 1. Januar), die Hochrechnung zum Jahresende bei gleichem Tempo, was „in Arbeit“ ist (gebucht, aber noch nicht abgenommen) und wie viel bis zum Ziel fehlt. Darunter der Verlauf je Monat und eine Tabelle je Quelle.
Im Januar steht zusätzlich die Gesamtsicht des Vorjahres. Die Zahlen kommen täglich aus Moco, unserer Zeiterfassung. Betrieb, OKR-Pool und eingemeldete Beiträge außerhalb von Moco sind nicht enthalten.`,
  },
  {
    id: "credit-pitch",
    title: "Internes Projekt pitchen",
    where: "Credits & Pitches → Projekt pitchen · Start → Kachel „Internes Projekt pitchen“",
    keywords: ["pitch", "pitchen", "internes projekt", "credit-projekt", "teilnehmer", "mehrere personen", "team-pitch", "credit pate", "freigabe", "abnahme", "fertig melden", "moco projekt", "idee"],
    body: `Du schlägst ein internes Projekt vor: Name, Beschreibung, wo der Mehrwert entsteht, Aufwand in Tagen, woran man misst, dass es fertig ist, und bis wann. Als Entwurf speichern oder einreichen.
Ablauf: Entwurf → Eingereicht → Freigegeben → Läuft → Fertig gemeldet → Abgenommen. Nach dem Einreichen stimmst du einen Termin zur Vorstellung ab. Bis 5 Credits entscheidet der Credit-Pate, darüber die Geschäftsführung; deine Teamleitung liest mit. Nach der Freigabe wird das Projekt in Moco angelegt und du buchst darauf – höchstens die freigegebenen Tage; bei 100 % wird es gesperrt.
Credits zählen erst nach der Abnahme. Dafür meldest du das Projekt fertig. Projekte laufen längstens bis zum 31.12.; was länger dauert, pitchst du im Januar neu. Der Accountmeister erinnert zur Halbzeit und am Zieltag, stellt aber nichts in die Kalender.
Zu mehreren: Im Formular unter „Weitere Teilnehmer“ trägst du die anderen mit ihren Credits ein; du selbst bist immer dabei. Die Teilnehmer werden benachrichtigt und sehen den Pitch unter „Pitches, an denen ich beteiligt bin“. Die Grenze von 5 Credits gilt je Person. Freigegeben und abgenommen wird einmal für das Projekt, mit Credits je Person. In Moco bekommt jede Person ihr eigenes Budget und wird einzeln gesperrt, wenn es ausgeschöpft ist.`,
  },
  {
    id: "kompetenzen",
    title: "Kompetenzen – Skillprofile, Stand und Praxisbestätigung",
    where: "Kompetenzen → Mein Bereich · Personen · Skillprofile · Katalog",
    keywords: ["kompetenz", "kompetenzen", "skill", "skillprofil", "profil", "zielprofil", "stufe", "stufen", "selbsteinschaetzung", "kurs", "praxis", "praxisbestaetigung", "katalog", "academy", "entwicklungsziel", "junior", "senior"],
    body: `Unter Kompetenzen hat jede Person ihren eigenen Bereich: zugeordnete Skillprofile (aktuell und Ziel), je Katalogeintrag die Zielstufe, die eigene Selbsteinschätzung, Kursbelege und die Praxisbestätigung sowie die vereinbarten Entwicklungsziele. Es gibt keinen Gesamtwert und keine Rangliste.
Wer sieht was: Den Bereich sehen nur die Person selbst, ihre Teamleitung und die Geschäftsführung. Jeder Zugriff von Teamleitung oder Geschäftsführung wird festgehalten; die Person sieht unter „Wer hat diesen Bereich geöffnet“, wer es war.
Stufen: 1 Kennen, 2 Anwenden, 3 Beherrschen, 4 Gestalten; Sprachen A1 bis C2. Die Zielstufe kommt aus den zugeordneten Profilen – bei mehreren Profilen gilt die höchste.
Stand je Eintrag: „belegt“ heißt, ein Kurs oder die Praxis erreicht die Zielstufe; „teilweise belegt“ liegt darunter; „nur selbst eingeschätzt“ hat noch keinen Beleg; „offen“ hat noch keine Angabe. Die Zähler über der Tabelle filtern per Klick.
Teamleitung: unter Personen die Person öffnen, Profile zuordnen, Entwicklungsziele festhalten und die Praxis direkt in der Zeile bestätigen – mit einem Satz zum Anlass. Die eigene Praxis kann niemand bestätigen.
Skillprofile pflegt und gibt die Geschäftsführung frei; zuordnen lässt sich nur ein freigegebenes Profil. Selbsteinschätzung und Kursbelege kommen aus der Academy.`,
  },
  {
    id: "straenge",
    title: "Stränge und offene Punkte – woher Aufgaben zu Einsätzen kommen",
    where: "Einsatzakte → Kasten „Offen“ · Einsätze → Aufgaben · Operations → Stränge",
    keywords: ["strang", "straenge", "offen", "offene punkte", "aufgabe", "verlaengerung klaeren", "folge", "folgeabschnitt", "bestellnummer fehlt", "ende ueberschritten", "konzern", "nachhalten", "wird nicht verlaengert"],
    body: `Alles, was eine Person (intern oder Freelancer) bei einem Kunden bzw. dessen Konzern tut, ist ein Strang: Vormerkung, Vorstellung, Bestellungen, Einsätze. Aufgaben zu Einsätzen entstehen an EINER Stelle aus dem Strang und verschwinden, sobald der Strang sie nicht mehr hergibt – nichts muss getrennt „erledigt“ werden.
Regeln: (1) Verlängerung klären – der laufende Einsatz endet in höchstens 8 Wochen, es gibt keinen Folgeabschnitt (Einsatz, Bestellung, Angebot) und niemand hat „wird nicht verlängert“ gesagt; ist eine Verlängerung vereinbart, heißt der Punkt „umsetzen“. (2) Folgeangebot nachhalten – ein Angebot für die Zeit danach ist verschickt, aber noch nicht bestellt. (3) Ende überschritten – das Ende ist vorbei und es gibt keinen Folgeabschnitt. (4) Bestellnummer fehlt – ein laufender oder geplanter Einsatz hat keine Bestellnummer, auch nicht über seine Bestellung. (5) In Moco fehlt das Projekt – die Bestellung ist bestätigt, aber Moco hat (noch) kein Projekt; der Knopf führt zum Vorgang, dort lässt sich eine fehlende Firma ausdrücklich anlegen.
Eingänge (e106): Beim Bestätigen schreibt der Accountmeister selbst nach Moco – beim Angebot den Lead, bei der Bestellung Projekt, Vertrag und Zuweisung. Die Bestellung setzt den Beschaffungsweg am Kunden (direkt/Vermittler), wenn dort noch keiner steht. Verlängerungen werden über den ganzen Konzern erkannt.
Jeder Punkt hat seine Schnellaktion direkt daneben (Kunde will verlängern, Möglich, Wird nicht verlängert, Abschließen, Bestellnummer eintragen) – in der Einsatzakte oben im Kasten „Offen“ und in der Aufgabenliste der Einsätze. Eine Bestellung zählt auch ohne Beschaffungsprofil am Kunden als geklärte Vertragslage. Konzerne setzt du am Kunden („Konzern: gehört zu …“); die Überführung des Bestands steuern Geschäftsführung, Sales Operations und Verwaltung unter Operations → Stränge.`,
  },
  {
    id: "auftragseingang",
    title: "Angebot & Bestellung hochladen – daraus entsteht alles Weitere",
    where: "Einsätze → Angebot & Bestellung",
    keywords: ["angebot", "bestellung", "hochladen", "upload", "auftragseingang", "vorgang", "vermittler", "endkunde", "bestellnummer", "moco", "sharepoint", "verlaengerung", "offer", "order", "po"],
    body: `Angebot oder Bestellung als Datei hochladen (PDF, Word, Excel, Text, Mail). Die App liest Dokumentart, Nummern (Moco-Angebotsnummer, Referenz des Vermittlers, Bestellnummer), Zeitraum, Tagessatz, Tage, Rolle, Person und Endkunde vor – jedes Feld mit der Textstelle. Du prüfst und bestätigst; erst dann wird etwas angelegt.
Angebot: Chance „Profil/Angebot vorgestellt“ beim Endkunden (beim Vermittler ohne bekannten Endkunden beim Vermittler), Angebot und Unterlage. Bestellung: Chance „beauftragt“, Auftrag mit Bestellnummer, Einsatz „geplant“ (bzw. „aktiv“, wenn er schon begonnen hat) und Unterlage am Einsatz. Gehört die Bestellung zu einem offenen Angebot (gleiche Angebotsnummer, Referenz oder Person), wird es vorgeschlagen; Abweichungen bei Satz, Zeitraum, Tagen oder Person müssen bestätigt werden. Läuft dieselbe Person schon beim Kunden, ist „als Verlängerung übernehmen“ vorausgewählt.
Beim Vermittler darf der Endkunde offen bleiben; „Endkunde nachtragen“ zieht Chance, Einsatz und Unterlagen um. Ohne Dokument: „Angebot ohne Dokument erfassen“. Dieselbe Bestellnummer desselben Vertragspartners und dieselbe Datei gibt es nur einmal. Einkaufssätze stehen in keinem Kundendokument und kommen mit dem Projekteinzelvertrag.
Moco wird im Probelauf nur geplant (Schritte am Vorgang: Lead, Firma, Kontakt „Buchhaltung“, Projekt mit Stundensatz = Tagessatz ÷ 8, Bestellnummer); SharePoint wird beschrieben, sobald die Anbindung eingerichtet ist.`,
  },
  {
    id: "eingang-ki",
    title: "Was gibt es Neues? – Mails und Notizen von der KI auswerten lassen",
    where: "Start → „Was gibt es Neues?“ · Importe (früher „Eingang“) · Quelle → „Mit KI (neu) auswerten“",
    keywords: ["was gibt es neues", "mail", "e-mail", "einspielen", "auswerten", "eingang", "ki", "karte", "vorschlag", "neuer kunde", "verlängerung", "signatur", "funktion", "erledigt", "abhaken", "postfach", "neu auswerten"],
    body: `Mail, Mailverlauf, Notiz oder Protokoll einfügen (oder im Eingang aus dem Postfach übernehmen) – Kunde/Projekt steht standardmäßig auf „automatisch erkennen“. Erkannt wird über Absender- und Mailadressen, Domänen, Kunden-, Personen- und Einsatznamen; ist kein Kunde bekannt, schlägt die KI „Neuer Kunde“ vor.
Die KI bekommt das Lagebild des Kunden mit (Chancen, laufende Einsätze mit Verlängerungsstand, offene Aufgaben und Fragen, Personen mit Funktion) und macht daraus Karten: neuer Kunde/Projekt, Person mit Funktion, Bereich, E-Mail und Buying-Center-Rolle (bestehende Person wird ergänzt), neue Chance, neuer Stand einer bestehenden Chance (bestätigt, abgesagt, zurückgestellt), Verlängerung oder Ende eines Einsatzes, Stimmung zu einem Einsatz (wird Check-in), Besetzung, Freelancer (Pool oder Kandidatur), Aufgabe mit echtem Datum („bis Ende des Monats“ → Datum), „Erledigt“ (offene Aufgabe/Frage wird abgehakt), offene Frage, Beobachtung.
Jede Karte zeigt die Textstelle als Beleg und wird mit einem Klick übernommen. Verlängerung: als BD/Principal direkt bestätigt (Einsatzende, Moco, offene Klärung erledigt), sonst als Anstoß an den BD; steht kein Datum im Text, ist „heutiges Ende + 12 Monate“ vorbelegt. Nach „Neuer Kunde“ gehören die übrigen Karten desselben Eingangs automatisch zu diesem Kunden.
Ablehnen mit Grund lohnt sich: die zuletzt abgelehnten Vorschläge gehen als Hinweis an die KI. Eine schon importierte Mail wird beim erneuten Übernehmen neu ausgewertet; jede Quelle lässt sich über „Mit KI (neu) auswerten“ noch einmal durchlaufen.`,
  },
  {
    id: "hut",
    title: "Mehrere Rollen: Startseite, „Mein Team“ und „Meine Rechte“",
    where: "Start · Steuerung › Mein Team (Teamleitung) · Kopfzeile → dein Name → Meine Rechte · Einrichtung › Rechte (Geschäftsführung, Verwaltung)",
    keywords: ["hut", "rolle", "rollen", "sicht", "wechseln", "rechte", "meine rechte", "was darf ich", "warum sehe ich", "mein team", "teamleitung", "teamleiter", "geschaeftsfuehrung", "principal", "bd", "coach"],
    body: `Es gibt keine „Sichten“ mehr zum Umschalten. Die Startseite zeigt oben, was du persönlich zu tun hast (Zu erledigen, Wochenplan, Wochenfragen), darunter je Rolle einen Bereich – „Als Geschäftsführung“, „Als Principal“, „Als BD“ … –, den ersten aufgeklappt, die anderen zum Aufklappen. Rollen bestimmen weiterhin, was du siehst und darfst.
Teamleitungen sehen den Bereich „Mein Team“: Fakten zu ihren Teammitgliedern – Einsätze, Timesheets, Aufgaben, Wochenfragen, Aktivität –, sortiert nach Name, ohne Bewertungen und ohne Inhalte aus den Kunden. Team und Leitung kommen aus Moco.
„Meine Rechte“ (Personenmenü) zeigt, was du siehst und darfst und warum – Rollen, Rollen an einzelnen Kunden, Teams. Geschäftsführung und Verwaltung sehen das für jede Person unter Einrichtung › Rechte.`,
  },
  {
    id: "meine-principals",
    title: "Kundenverantwortliche: Quartalsziele und Gespräch",
    where: "Hut „Geschäftsführung“ → Mehr › Kundenverantwortliche → Gespräch · Hut „Principal“ → Start → „Meine Ziele“",
    keywords: ["principal", "ziele", "quartal", "koepfe", "neukunden", "verlaengerungsquote", "gespraech", "vereinbarung", "geschaeftsfuehrung", "stichtag"],
    body: `Die Geschäftsführung setzt je Principal und Quartal drei Ziele: Köpfe je Kunde (Summe = Köpfe-Ziel des Principals), Neukunden und Verlängerungsquote in Prozent. Stichtag ist das Quartalsende; im laufenden Quartal zählt der Stand von heute. Kein Umsatz.
Köpfe: verschiedene Personen mit laufendem Einsatz am Stichtag. Neukunde: der erste Einsatz beim Kunden beginnt im Quartal. Verlängerungsquote: im Quartal entschiedene Verlängerungen, bestätigt ÷ (bestätigt + nicht verlängert).
Die Gesprächsseite folgt dem Ablauf Lage → Zahlen → offene Entscheidungen → Vereinbarungen. Jede Vereinbarung braucht eine Frist und landet als Aufgabe beim Principal; offene und überfällige Vereinbarungen stehen in der Übersicht. Der Principal sieht seine Ziele und Vereinbarungen selbst, ändern kann sie nur die Geschäftsführung.`,
  },
  {
    id: "kundenrunde",
    title: "Kundenverantwortung und Kundenrunde",
    where: "Hut „Geschäftsführung“ oder „Principal“ → Kundenrunde · Verwaltung → Rolle zuweisen → Principal (Stufe, Kunde)",
    keywords: ["kundenrunde", "runde", "account lead", "principal", "kundenverantwortung", "nebengeschaeft", "radar", "prospect", "ex-kunde", "bestandskunde", "ampel", "vorbereiten", "freigabe"],
    body: `Jeder Kunde hat genau eine Kundenverantwortung: Account Lead oder Principal (Verwaltung → Rolle „Principal“ mit Stufe und Kunde). Eine arbeitsraumweite Principal-Rolle gibt Rechte bei allen Kunden, zählt aber keine Kunden – gezählt (Ziele, Kundenrunde) wird nur die kundenbezogene Zuordnung.
Kundenart: Bestandskunde (laufende Einsätze), Prospect (noch nie ein Einsatz), Ex-Kunde (früher Einsätze) ergeben sich automatisch; „Nebengeschäft“ (kleine Serviceaufträge, Durchreiche) wird am Kunden von Hand markiert – nicht in der Kundenrunde, Köpfe zählen nicht für Ziele. Prospects und Ex-Kunden lassen sich „auf das Radar“ setzen.
Die Kundenrunde (alle zwei Wochen) zeigt je Kundenverantwortlichem seine Bestandskunden: Health-Check, Nachhaltigkeit (Köpfe, Einsätze mit Ende in 90 Tagen, Verlängerungsstand), Interessantes seit der letzten Runde (neue Chancen, KI-Vorschläge, neue Personen). Rot und Gelb stehen oben, Grün wird nur bestätigt; am Ende „Auf dem Radar“. Die Verantwortlichen bestätigen je Kunde vorher (optional mit einem Satz); die Geschäftsführung schließt die Runde ab.
Vier-Augen bei Account Leads: Eine Verlängerung mit geänderten Konditionen geht bei einem Account-Lead-Kunden zur Freigabe an die Geschäftsführung; unveränderte Konditionen werden direkt bestätigt.`,
  },
  {
    id: "kundenbild",
    title: "Kundenbild: alles zu einem Kunden an einer Stelle – und was die KI davon weiß",
    where: "Kunde → „Kundenbild“",
    keywords: ["kundenbild", "gesamtbild", "lagebild", "alles zum kunden", "kontext", "was weiss die ki", "aussagen", "luecken", "veraltet", "quelle"],
    body: `Das Kundenbild trägt alles zusammen, was die Anwendung über einen Kunden weiß, in Schichten: Fakten (Einsätze, Chancen, Personen, Buying Center), Aussagen von Beteiligten (Check-ins, Beobachtungen, Fragen, Wochenfragen, Kundenrunde, Entscheidungen, Health-Angaben), Einschätzungen (Health-Check, Strategiefaden, Berater), Plan (Prioritäten, Kundenagenda, Züge) und laufende Aufgaben. Jede Zeile nennt Quelle, Person und Alter; ältere Aussagen sind blasser.
Genau dieses Bild bekommt die KI – in der Kundenentwicklung, im Assistenten, im Strategiefaden und in den Beratern. Dadurch werden Vorschläge konkreter, nennen ihre Quelle und schlagen nichts vor, wofür schon eine Aufgabe läuft. Oben stehen die Lücken – was fehlt oder veraltet ist und wer es am ehesten weiß; daraus entstehen die Wochenfragen. Nicht im Kundenbild: Einkaufssätze, vertrauliche Notizen, Einschätzungen von Personen.`,
  },
  {
    id: "wochenfragen",
    title: "Wochenfragen: Fragen an dich, Auskünfte am Kunden, Teilnahme",
    where: "Start → „Fragen an dich“ · Kunde → „Auskünfte aus den Wochenfragen“ · Steuerung → Wochenfragen – Teilnahme (Geschäftsführung)",
    keywords: ["wochenfragen", "fragen an dich", "auskunft", "auskuenfte", "teilnahme", "mitmachen", "erinnern", "bericht", "wissensluecke", "lagebild", "weiss ich nicht"],
    body: `Einmal je Woche fragt die Anwendung jede Person höchstens drei Dinge, die im Lagebild ihrer Kunden fehlen oder veraltet sind – und zwar die Person, die es am ehesten weiß: die Betreuung nach Verlängerungsabsicht und Kundenstimmung, den BD nach dem Verlängerungs-Ansprechpartner und dem Stand hängender Chancen, den Kontaktpaten nach dem, was sich im Projekt tut, den Principal nach weiterem Bedarf. Jede Frage nennt ihren Grund und ist mit einem Klick oder einem Satz beantwortet; „Weiß ich nicht“ ist eine gültige Antwort. Es kommt keine E-Mail, nur die Karte auf dem Start und ein Hinweis an der Glocke.
Die Antworten stehen mit Name und Datum am Kunden („Auskünfte aus den Wochenfragen“) und gehen an die KI, wenn Vorschläge zur Kundenentwicklung entstehen. Was in den letzten vier Wochen beantwortet wurde, wird nicht wieder gefragt.
Die Geschäftsführung sieht unter „Wochenfragen – Teilnahme“, wer mitmacht: gefragt, beantwortet, weiß nicht, offen, Reaktionszeit, dazu die Aufgaben aus der Kundenentwicklung – sortiert nach „schweigt am längsten“. Von dort lässt sich mit einem Klick erinnern (höchstens einmal am Tag je Person). Montags kommt der Stand der Vorwoche als Benachrichtigung. Dass Antworten und Teilnahme ausgewertet werden, steht an der Fragenkarte.`,
  },
  {
    id: "kundenentwicklung",
    title: "Kundenentwicklung: KI-Vorschläge anstoßen, prüfen und dem BD zuweisen",
    where: "Steuerung → Kundenentwicklung (KI) · Kunde → „Entwicklungsplan vorschlagen (KI)“ · Meine BDs → „Vorschläge für … (KI)“",
    keywords: ["kundenentwicklung", "entwicklungsplan", "ki vorschlag", "vorschlaege", "zuweisen", "principal", "accountentwicklung", "coaching", "lernen", "trefferquote", "verwerfen"],
    body: `Principal und Geschäftsführung stoßen Vorschläge an – für einen Kunden oder für alle Kunden eines BD. Die KI liest das Lagebild (auslaufende Einsätze, Verlängerungen, hängende Chancen, Kontaktpausen, Health-Check, Ausbau) und schlägt die wirksamsten Züge vor, jeden mit Begründung und Beleg aus den Daten.
Du prüfst jeden Zug: Text ändern, BD und Fälligkeit wählen, „Zuweisen“ – dann hat der BD eine Aufgabe mit dem Vermerk, von wem und warum. Oder „Verwerfen“ mit Grund. Die KI vergibt nie selbst Aufgaben.
Die Anwendung lernt daraus: Was zugewiesen und erledigt wird, kommt künftig früher; Arten von Vorschlägen, die meist verworfen werden, kommen seltener, und die Gründe gehen an die KI. Unten auf der Seite steht, was aus den Vorschlägen wurde. Gezählt werden Vorschläge, nicht Personen. Ist die KI aus, entstehen die Vorschläge regelbasiert aus demselben Lagebild.`,
  },
  {
    id: "timesheets",
    title: "Timesheet hochladen und abrechnen",
    where: "Heute → „Timesheet hochladen“ (Berater) · Einsätze → „Timesheets & Abrechnung“ (nur Backoffice)",
    keywords: ["pilot", "moco buchung", "zeiterfassung", "timesheet", "timesheets", "stundennachweis", "zeitnachweis", "stunden", "hochladen", "abrechnung", "hays", "lieferantenportal", "gutschrift", "rechnung", "approved", "moco buchen"],
    body: `Berater laden das vom Kunden freigegebene Timesheet des Vormonats bis zum 3. Arbeitstag hoch. Die Anwendung liest die Stunden je Tag, prüft sie gegen den Einsatz (Monat, Laufzeit, Wochenende und Feiertage NRW, mehr als 10 Stunden, Summe, Bestellnummer, Freigabe) und zeigt Hinweise. Bestätigt wird nur die Gesamtsumme; danach liegt das Original in SharePoint unter Timesheets › JJJJ-MM als „Nachname, Vorname – Kunde – JJJJ-MM“.
Exporte mit nur Wochensummen werden abgelehnt – gebucht wird je Tag, ein Tag sind 8 Stunden. Dieselbe Datei zweimal hochladen ändert nichts; eine korrigierte Fassung ersetzt die alte, die alte bleibt im Verlauf.
Das Backoffice sieht die Monatstafel: wer fehlt, was zu bestätigen oder zu klären ist, was abzurechnen ist (Rechnung aus Moco oder Gutschriftverfahren über das Kundenportal) und Summen je Kunde. Freelancer-Timesheets lädt das Backoffice selbst hoch. Je Kunde lässt sich einstellen, was als Freigabe gilt: Unterschrift, jede Zeile „Approved“ oder keine.
Das Backoffice liest außerdem alle Kundenakten, Projekte, Chancen und Einsatzakten mit (ohne sie zu bearbeiten; Kommentare und Aufgaben sind möglich). Monatsmarge, Kompetenzdaten und Rohquellen gehören nicht dazu.
Stand der Abrechnung: Bei „Rechnung aus Moco“ folgt er dem Status der Rechnung in Moco und wird täglich nachgezogen – „Rechnung erstellt“, „Rechnung versendet“ (in Moco auf „Versendet“: beim Mailversand aus Moco automatisch, sonst dort von Hand), „bezahlt“ (Zahlungseingang in Moco zugeordnet). Im Gutschriftverfahren (der Kunde rechnet über sein Portal per Gutschrift ab) setzt das Backoffice zwei Haken: „Gutschrift ausgelöst“ (Timesheet im Portal eingereicht) und „abgerechnet“ (Gutschrift erhalten, auf Wunsch mit Gutschrift-Nummer). Eine Rechnung in Moco ist dort nur der Buchungsbeleg: sie setzt den Stand nicht, liefert aber „bezahlt“. Den Abrechnungsweg stellt das Backoffice ein – am Einsatz oder für alle Einsätze eines Kunden; Berater müssen ihn nicht kennen. Der Filter „Versand / Gutschrift offen“ zeigt, wo die Rechnung erstellt, aber nicht versendet ist, oder die Gutschrift noch aussteht.
Moco: Wenn die Moco-Buchung eingeschaltet ist (Geschäftsführung bzw. Backoffice stellen unter „Moco-Buchung“ ein: aus, nur ausgewählte Personen oder alle), bucht die Anwendung nach dem Bestätigen jeden Tag als Zeiteintrag in Moco – im Namen der Person, nie doppelt: Stehen schon fremde Einträge im Monat (Assistent, von Hand), bucht sie nicht und meldet es. Tageswerte lassen sich vor und nach dem Bestätigen korrigieren; dann wird umgebucht (nur die eigenen Einträge werden ersetzt). Rückmeldungen gehen ans Backoffice.
Alle anderen buchen wie bisher. Die Monatstafel zeigt in der Spalte „Moco“ für alle Einsätze die Stunden laut Moco-Zeiterfassung (Tagesabgleich) und die Abweichung zum Timesheet.`,
  },
  {
    id: "einsatz-korrigieren",
    title: "Einsatz korrigieren: falscher Status, falsche Laufzeit, falscher Tages- oder Stundensatz",
    where: "Einsatz → Schaltfläche „Einsatz korrigieren“ im Kopf · Einsätze → Laufzeiten & Konditionen → „korrigieren“ unter dem VK",
    keywords: ["korrigieren", "korrektur", "falscher status", "falscher satz", "tagessatz", "stundensatz", "vk", "ek", "status aendern", "vertrag", "konditionen", "laufzeit", "anlagefehler"],
    body: `Für Einsätze, die falsch angelegt wurden: Geschäftsführung, Sales Operations und der Principal am Kunden stellen Status, Start, Ende und den Satz der geltenden Periode in einem Schritt richtig – auch an abgeschlossenen oder abgebrochenen Einsätzen. Der Einkaufssatz erscheint nur für Geschäftsführung und Sales Operations.
Es ist eine Korrektur, kein Geschäftsvorfall: Es entsteht keine neue Periode und keine Übergabe ans Backoffice, und in Moco wird nichts geändert. Vorher und Nachher stehen im Verlauf des Einsatzes.
Ändert sich der Satz tatsächlich ab einem Datum, ist „Konditionen ändern“ am Einsatz (Reiter mit den Konditionen) der richtige Weg; neue Bestellungen und Verlängerungen laufen über „Angebot & Bestellung“.`,
  },
  {
    id: "sales-ops",
    title: "Sales-Ops-Sicht und Verlängerungs-Ansprechpartner",
    where: "Hut „Sales Operations“ → Sales-Ops-Sicht · Einsatz → „Verlängerung läuft über“ · Projekt → „Verlängerung läuft über“",
    keywords: ["sales operations", "sales ops", "verlaengerung", "ansprechpartner", "bestellung", "vertrag", "assignment", "erfassen", "anstossen", "einkauf", "wer spricht an"],
    body: `Je Einsatz steht, über wen die Verlängerung beim Kunden fachlich läuft, über wen Bestellung/Vertrag laufen und wer bei Verve anspricht (Sales Operations, BD oder Berater:in selbst). Die Vorgabe steht am Projekt und gilt für alle seine Einsätze; am Einsatz lässt sie sich je Feld abweichend setzen (leer = Vorgabe). Pflegen dürfen BD, Principal, Sales Operations und die Betreuung des Einsatzes.
Die Sales-Ops-Sicht zeigt: Verlängerungen zum Anstoßen, Einsätze ohne Ansprechpartner, offene Unterlagen, Einsätze mit überschrittenem Ende und offene Moco-Hinweise – dazu alle Einsätze mit Ende in den nächsten 120 Tagen samt Ansprechpartner. Mit „Neues Assignment erfassen“ legt Sales Operations in einem Schritt Chance (beauftragt), Auftrag/Bestellung und Einsatzakte an und lädt danach Vertrag oder Bestellung am Einsatz hoch. Die Verlängerung bestätigt weiter der BD-Kontext.`,
  },
  {
    id: "bereinigung",
    title: "Bereinigung: Dubletten und Altlasten aufräumen",
    where: "Mehr → Bereinigung (Geschäftsführung, Sales Operations, Administration)",
    keywords: ["bereinigung", "aufraeumen", "dublette", "doppelt", "zusammenfuehren", "beendet", "ende ueberschritten", "intern", "verve consulting", "moco", "setup doppelt", "person doppelt"],
    body: `Die Bereinigung sammelt Unstimmigkeiten; geändert wird nur, was du freigibst. Ende überschritten: Einsätze, deren Ende zurückliegt, werden zum Enddatum abgeschlossen (bei offener Verlängerung nur „endet“). Doppelte Einsätze: gleiche Person beim gleichen Kunden mit überlappender Laufzeit (z. B. aus Moco und zusätzlich von Hand) – der gewählte bleibt, Moco-Verknüpfung, Check-ins, Unterlagen und Verlängerung ziehen um. Interne Moco-Projekte (Kunde „Verve Consulting“): Einsätze werden entfernt, der Kunde archiviert. Doppelte Projekte und Personen je Kunde werden zusammengeführt.
Die Einsatzliste zeigt standardmäßig nur laufende Einsätze; Einsätze mit überschrittenem Ende stehen im eigenen Filter, mögliche Dubletten sind markiert. Der Moco-Abgleich zeigt nur noch Änderungen; was dort übersprungen wird, kommt nicht wieder, bis es unter Moco → „Beim Import übersprungen“ zurückgeholt wird.`,
  },
  {
    id: "mail-eingang",
    title: "Mails automatisch auswerten: Ordner „Accountmeister“ oder Weiterleitung",
    where: "Einstellungen → Mein Postfach → Ordner „Accountmeister“ einschalten · Eingang → „Mails automatisch auswerten“",
    keywords: ["mail weiterleiten", "e-mail weiterleiten", "forward", "postfach", "ordner accountmeister", "outlook ordner", "mail verschieben", "sales postfach", "bewerbung", "funktionspostfach"],
    body: `Ordner: Verbinde dein Postfach (Einstellungen → Mein Postfach), lege in Outlook einen Ordner „Accountmeister“ an (oberste Ebene oder unter dem Posteingang) und schalte in den Einstellungen die Ordner-Auswertung ein. Jede Mail, die du in den Ordner verschiebst oder kopierst, wird nach ein bis zwei Minuten ausgewertet; die Vorschläge liegen auf deiner Startseite zur Bestätigung, dazu kommt ein Hinweis. Gelesen wird nur dieser Ordner, nichts wird verändert. Vorstellungs-Mails (e98): Eine eigene Mail, in der du Verve-Kolleg:innen mit Profil-PDF einem Kunden oder Vermittler vorstellst, wird ohne Rückfrage zur Chance „Profil/Angebot vorgestellt“ mit der Person als Kandidatur (kein Einsatz) und – bei verknüpfter Moco-Firma – zum Lead in Moco. Sie steht auf der Zeitleiste in der Zeile der Person; ein Klick auf den Balken öffnet die Kurzansicht mit „Löschen“ (nimmt den Lead in Moco mit, wenn der Accountmeister ihn angelegt hat). Das Profil selbst wird nicht gespeichert.
Weiterleitung: Ist ein zentrales Postfach eingerichtet (die Adresse steht dann unter Eingang), kannst du Mails auch dorthin weiterleiten; ausgewertet wird nur, was ein aktiver Nutzer aus dem eigenen Mandanten schickt.
In beiden Fällen: Anhänge werden nicht übernommen, Bewerbungen nicht ausgewertet. Der Kunde wird wie im Eingang über Absender-Domäne, Kürzel und Namen erkannt.`,
  },
  {
    id: "konvertierung",
    title: "Konvertierungsvorgang (stillgelegt)",
    where: "Chance → „Konvertierungsvorgang (Verlauf)“",
    keywords: ["konvertierung", "vorgang", "angebot", "angebotsnummer", "zusage", "bestellung", "bestellnummer", "beauftragung", "abbrechen", "angebotsweg", "schnellerfassung", "einsatz erfassen"],
    body: `Der Konvertierungsvorgang an der Chance und die Schnellerfassung in der Sales-Ops-Sicht sind stillgelegt. Es gibt nur noch einen Weg vom Angebot zum Einsatz: „Angebot & Bestellung“. Dort lädst du Angebot oder Bestellung hoch; der Accountmeister legt Chance, Einsatz, Moco-Projekt und Ablage in einem Schritt an, damit beide Systeme denselben Stand haben.
Vorhandene Vorgänge bleiben an der Chance als Verlauf lesbar. Der Projekteinzelvertrag für Freelancer entsteht weiter am Einsatz unter „Verträge und Bestellungen“.`,
  },
  {
    id: "gleichlauf",
    title: "Nicht im Gleichlauf: Accountmeister und Moco stimmen nicht überein",
    where: "Einsätze → Nicht im Gleichlauf (Geschäftsführung, Sales Operations, Backoffice) · Kachel auf Start und in der Sales-Ops-Sicht",
    keywords: ["gleichlauf", "synchron", "sync", "abweichung", "moco", "abgleich", "uebergabe", "backoffice", "quittieren", "alarm", "ueberfaellig", "projekt fehlt", "moco projekt", "hinweis", "kuemmern"],
    body: `Accountmeister und Moco müssen denselben Stand haben. Die Liste „Nicht im Gleichlauf“ zeigt jede Abweichung an einer Stelle, mit Alter und zuständiger Person: Änderungen in Moco, die hier noch niemand übernommen oder verworfen hat; Unterschiede zwischen einer bestätigten Bestellung und dem Moco-Projekt (Laufzeit, Bestellnummer, Kunde); Projekte in Moco, die hier keinen Vorgang haben; geplante und laufende Einsätze ohne Moco-Projekt (alle Einsätze stehen in Moco); und das Wenige, was jemand von Hand in Moco nachziehen muss.
Behoben wird an der Quelle: „öffnen“ führt dorthin. Stimmt es wieder, verschwindet die Zeile von selbst. Der Abgleich läuft täglich und auf „Jetzt prüfen“; er schreibt nie nach Moco.
Alarm: Bleibt eine Abweichung zwei Arbeitstage liegen, bekommt Sales Operations eine Benachrichtigung; nach fünf Arbeitstagen die Geschäftsführung.
Von Hand nachziehen (früher „Übergaben ans Backoffice“): Eine solche Aufgabe entsteht nur noch, wenn der Accountmeister etwas nicht selbst nach Moco schreiben konnte oder ein Freelancer-Vertrag betroffen ist, zum Beispiel bei geänderten Konditionen. Sie schließt sich selbst, sobald der Abgleich sieht, dass Moco stimmt; sonst quittiert das Backoffice sie mit dem Moco-Projekt. Die Benachrichtigung dazu enthält keine Konditionen. Wer zum Backoffice gehört, legt die Verwaltung im Team „Backoffice“ fest.`,
  },
  {
    id: "freelancer-profil",
    title: "Freelancer-Profil und Konditionen",
    where: "Besetzung → Freelancer → Profil",
    keywords: ["freelancer", "profil", "konditionen", "einkaufssatz", "ek", "wohnort", "steuernummer", "anschrift", "verfuegbarkeit", "projekte"],
    body: `Das Profil hält Stammdaten (Vertragspartner Einzelperson oder Gesellschaft, Vertragsanschrift, Wohnort), Fachliches, Verfügbarkeit und die Projekte bei uns (entstehen automatisch aus den Einsätzen). Der Vertrag zieht Anschrift, Firma, Vertretung und Steuernummer aus dem Profil.
Konditionen (Einkaufssatz, Zahlungsziel) sehen nur Geschäftsführung, Sales Operations, Backoffice und der BD eines Einsatzes dieses Freelancers; jeder Aufruf wird protokolliert. Steuernummer und Rechnungsdaten sehen Geschäftsführung, Sales Operations und Backoffice. Für interne Mitarbeitende gibt es kein Profil.`,
  },
  {
    id: "kundenansicht",
    title: "Kundenansicht: Grundlagen, Strategie, Operativ",
    where: "Kunden → Kunde → Reiter 1 Grundlagen · 2 Strategie · 3 Operativ",
    keywords: ["kunde", "kundenansicht", "bucket", "grundlagen", "strategie", "operativ", "initiative", "schluesselinitiative", "health", "agenda", "sos", "beschaffung"],
    body: `Die Kundenansicht hat drei Reiter. 1 Grundlagen: Health-Check, Kundenagenda mit Prioritäten und Herausforderungen, laufende Standard-Vorgehen. 2 Strategie: die Schlüssel-Initiativen des Kunden – je Initiative die Zahl der Chancen, offenen Aufgaben und KI-Vorschläge; Chancen ohne Initiative lassen sich dort zuordnen, KI-Vorschläge ohne Initiativen-Bezug stehen darunter. 3 Operativ: Ansprechpartner, SOS-Protokolle, Einkauf und Beschaffung, Aufgaben am Kunden, Zuständigkeit, Projekte, Kennungen für den Eingang, öffentliche Informationen.
Ein Klick auf eine Schlüssel-Initiative öffnet sie: KI-Vorschläge dazu, die Chancen, die darauf einzahlen (bestehende zuordnen oder neue anlegen), offene Aufgaben an diesen Chancen und Aufgaben zur Initiative selbst. Ein offenes SOS wird auf jedem Reiter oben angezeigt.`,
  },
  {
    id: "begriffe",
    title: "Begriffe: ein Wort je Sache",
    where: "überall – das „?“ neben einem Begriff erklärt ihn",
    keywords: ["begriff", "glossar", "setup", "bedarf", "assignment", "chance", "vorgang", "aktion", "aufgabe", "zug", "naechster schritt", "unterschied", "definition", "was ist", "anlegen", "auftragseingang", "health", "ampel", "akte"],
    body: `Wer macht was (e145): Sales Operations ist für alles bis zur Projektanlage zuständig – Aufgaben aus dem Vertrieb, Angebot, Bestellung, Unterlagen, Freelancer-Vertrag, Projekt und Bestellnummer in Moco – und für jede Verlängerung. Das Backoffice übernimmt danach: Timesheets prüfen, Kundenrechnungen vorbereiten, Freelancer-Rechnungen prüfen und der Geschäftsführung zur Auszahlung geben. Beide Teams sehen Einkaufssätze.
Kunde: die Organisation (z. B. eine Bank). Unter ihr liegen Projekte, Personen und Einsätze. Die Seite eines Kunden heißt einfach „Kunde“.
Projekt: ein Arbeitszusammenhang beim Kunden – Team, Bereich oder Vorhaben. Ein Kunde hat meist mehrere Projekte. (Früher auch „Setup“.)
Chance: eine mögliche Vermittlung im Projekt – Verve-Experte, Freelancer oder Ausschreibung –, von „antizipiert“ bis „beauftragt“. (Früher auch „Bedarf“.)
Position: ein Platz in einer Chance, den genau eine Person besetzt. Besetzung ist der Bereich, in dem Positionen gesucht und besetzt werden.
Einsatz: eine Person arbeitet für einen Kunden – von der Zusage bis zum Ende. (Früher auch „Assignment“.) Ein Strang verbindet die Einsätze derselben Person beim selben Kunden über Verlängerungen hinweg.
Angebot & Bestellung: der einzige Weg vom Angebot zum Einsatz und nach Moco. Ein Vorgang ist dort ein Fall „Angebot → Bestellung“ je Person, mit Nummer VG-…. (Früher auch „Auftragseingang“.)
Aufgabe: alles, was jemand mit Frist erledigen soll – beim Kunden (ein vereinbarter nächster Schritt im Projekt oder an der Chance) oder intern (an dich selbst, eine Kollegin oder ein Team, mit Annahme und Rückmeldung). (Früher „Aktion“ und „Vorgang“.)
Vorschlag: etwas, das die KI oder eine Regel vorschlägt; es wird erst durch deine Bestätigung zur Aufgabe, Chance oder Änderung.
Nächster Schritt: Empfehlung des KI-Beraters an Chance, Projekt oder Kunde. (Früher „Zug“.)
Health-Check: die Einschätzung, wie sicher wir bei einem Kunden sitzen (rot, gelb, grün).
Rollen: BD betreut Kunden vertrieblich; Principal verantwortet Kunden und BDs (je Kunde genau eine Kundenverantwortung, als Principal oder Account Lead); Kontaktpate hält den Kontakt zu einer Person im Einsatz; Teamleitung führt ein Team.`,
  },
  {
    id: "grundidee",
    title: "Worum es geht: Kunde, Projekt, Chance, Wofür",
    where: "Kunden → Kunde → Projekt → Chance",
    keywords: ["begriff", "kunde", "setup", "chance", "wofuer", "grundidee", "vermittlung", "struktur", "aufbau"],
    body: `Das Ergebnis unserer Vertriebsarbeit ist eine Vermittlung. Im Tool heißt sie „Chance“ – mit drei Arten: Verve-Experte in einer Standardrolle, Freelancer-Experte auf einer Spezialistenrolle oder Ausschreibung/Rahmenvertrag.
Ein Kunde ist die Organisation. Ein Projekt ist ein Arbeitszusammenhang beim Kunden (Team, Bereich, Vorhaben); ein Kunde hat meist mehrere Projekte, ein Projekt mehrere Chancen.
Beobachtungen, Personen, Aufgaben und offene Fragen tragen immer ein „Wofür“: die Chance, auf die sie einzahlen. Auf der Chance-Seite zeigt der Block „Was auf diese Chance einzahlt“ genau das.
Das Tool rechnet keine Umsätze, Wahrscheinlichkeiten oder Forecasts; es zählt, was dokumentiert ist, und sagt, was fehlt.`,
  },
  {
    id: "chance-status",
    title: "Chancen-Status und wie man weiterkommt",
    where: "Kunden → Kunde → Chance öffnen (oder Start → „Wo stehen wir? – je Chance“ → Button „Nächster Schritt“)",
    keywords: ["status", "stufe", "antizipiert", "in klaerung", "klaerung", "bestaetigt", "bestaetigen", "beleg", "angebot", "vorgestellt", "auswahl", "bestellung", "beauftragt", "auftrag", "zurueckstellen", "beenden", "konvertiert", "konvertieren", "besetzt", "weiterklicken", "naechster schritt", "fortschritt", "stepper"],
    body: `Der Status hängt immer an der einzelnen Chance – nicht am Projekt und nicht am Kunden. Kunden- und Projekt-Seite zeigen deshalb unter „Wo stehen wir? – je Chance“ eine Zeile je offener Chance mit eigenem Fortschrittsbalken und dem Button „Nächster Schritt“.
Stufen: Antizipiert → In Klärung → Bestätigt → Profil/Angebot vorgestellt → Auswahl/Bestellung → Beauftragt (beauftragt und besetzt; die Arbeit läuft dann im Einsatz weiter). Daneben: Zurückgestellt und Beendet.
So kommt man weiter (alles auf der Chance-Seite, Block „Chance“):
- Antizipiert → In Klärung: Button „In Klärung nehmen“.
- → Bestätigt: Aufklapper „Chance bestätigen (Beleg optional)“. Ein Beleg (vorhandene Quelle oder kurze Notiz, z. B. „Bestätigung durch den Kunden“) ist hilfreich, aber keine Pflicht – Bestellnummern und Verträge liegen oft in anderen Systemen. Bestätigen geht aus Antizipiert, In Klärung oder Zurückgestellt.
- → Profil/Angebot vorgestellt: im Block „Angebote / Profilvorstellungen“ ein Angebot anlegen (Entwurf), auf „Geprüft“ setzen und dann „Vorstellungsereignis bestätigen“. Ein Entwurf gilt nie als vorgestellt.
- → Beauftragt: im Block „Auftrag und Einsatz“ einen Auftrag anlegen und „Beauftragung bestätigen (Nachweis optional)“.
- Zurückstellen oder Beenden: Aufklapper „Zurückstellen / Beenden (mit Begründung)“; von dort auch „Wieder in Klärung“.
Wer darf: die verantwortliche Person der Chance, Projekt-Beteiligte, der zuständige BD, Principals und Sales Operations (Sales Operations bereitet vor, bestätigen/entscheiden bleibt beim BD). Fehlt ein Button, fehlt meist die Bearbeitungsberechtigung – oder die Chance ist beendet.`,
  },
  {
    id: "chance-seite",
    title: "Die Chance-Seite: Aufbau",
    where: "Chance öffnen (Link aus Kunde, Projekt, Start oder Meine Arbeit)",
    keywords: ["chance seite", "buyingcenter", "meddpicc", "berater", "angebote", "auftrag", "einsatz", "startvoraussetzung", "startbereit", "gestartet", "einzahlt", "rolle hinzufuegen"],
    body: `Reihenfolge: Fortschrittsbalken mit „Nächster Schritt“ → Block „Chance“ (Status, Bestätigen, Bearbeiten, Zurückstellen) → „Was auf diese Chance einzahlt“ → „Vorgehen“ (Vorgehensmuster; das Startformular ist zugeklappt) → Buying Center für diese Chance mit Buying-Center-Berater → Qualifizierungshilfe (MEDDPICC, optional) → Angebote / Profilvorstellungen → Auftrag und Einsatz.
Im Auftrag: Startvoraussetzungen erfassen und nachweisen, dann „Startbereit“ und „Gestartet“. Geplantes Ende und Verlängerungsfrist eintragen – daraus entsteht die Verlängerungsregel (siehe Health-Check).`,
  },
  {
    id: "anlegen",
    title: "Kunde, Projekt und Chance anlegen",
    where: "Kunden → „Kunde aus Dialog, Dokument oder Interview anlegen“; im Assistenten über Karten",
    keywords: ["anlegen", "lege", "neu", "neuen", "neuer kunde", "kunde anlegen", "setup anlegen", "chance anlegen", "dokument", "import", "interview", "karte", "karten", "uebernehmen"],
    body: `Drei Wege: (1) Im Assistenten „lege Kunde X an“ schreiben – er legt Kunde und Projekt direkt an; oder Text einfügen – er schlägt Karten vor, die du übernimmst. (2) Kunden → „Kunde aus Dokument anlegen“: Dokument hochladen, Vorschläge prüfen. (3) Geführtes Interview.
Eine Chance legst du auch direkt im Projekt an (Abschnitt „Chancen“). Chancen sind in Kundensprache formuliert und bleiben „antizipiert“, bis der Kunde den Bedarf ausgesprochen hat.`,
  },
  {
    id: "assistent",
    title: "Der Assistent",
    where: "Rechts unten auf jeder Seite (Panel „Assistent“); Kontext = aktuelle Kunden-/Projekt-Seite oder „Allgemein“",
    keywords: ["assistent", "ki", "karten", "interview modus", "interviewmodus", "einsortierung", "email einfuegen", "mail", "vorschlag", "gespraech"],
    body: `Der Assistent kann vier Dinge: (1) Klare Aufträge direkt erledigen – „lege Kunde Westnetz GmbH an“, „erinner mich Freitag, das Angebot nachzufassen“, „Sales Ops soll die Ausschreibung aufbereiten“, „trag Frau Keller als Ansprechpartnerin für Kevins Verlängerung ein“; er meldet „Erledigt: …“ mit Link. Gibt es den Kunden schon, nimmt er den bestehenden. (2) Fragen beantworten – zum Bestand („wann endet Kevin bei ITERGO?“, „was steht bei mir diese Woche an?“) und zur Bedienung. Er kennt alle Verve-Kolleg:innen mit Rolle, Team und laufendem Einsatz, alle für dich sichtbaren Kunden mit BD, Einsätzen und Chancen und zu genannten Personen und Kunden die Details – er fragt nicht nach, was in der Anwendung steht. Wer einen Zugang hat, gilt immer als intern. (3) Eingefügte Notizen und Mails auswerten – daraus schlägt er Karten vor (Person, Beobachtung, Chance, Besetzung, Aufgabe), die du mit „Übernehmen“ anlegst. (4) Aufgaben mit Datum und Priorität anlegen („dringend“ = hoch); sie erscheinen in der Zeitleiste auf der Startseite.
Er verschickt nichts und recherchiert nicht im Internet. Im Interview-Modus führt er aktiv durch die Themen.`,
  },
  {
    id: "verlaengerung-stufen",
    title: "Verlängerung: möglich, in Abstimmung, angeboten",
    where: "Einsatz → „Verlängerung“; Einsätze → Zeitleiste",
    keywords: ["verlaengerung", "verlaengern", "moeglich", "zu frueh", "wiedervorlage", "jetzt umsetzen", "angebot", "zeitleiste"],
    body: `Steht eine Verlängerung im Raum, ist es für ein Angebot aber noch zu früh, klickst du am Einsatz „Möglich – noch zu früh“ (Wunschende und Wiedervorlage optional). Das wird nur festgehalten: Sales Operations und Backoffice bekommen noch nichts, in der Zeitleiste erscheint die Verlängerung gepunktet hinter dem Einsatz. Zur Wiedervorlage (spätestens vier Wochen vor Ende) erinnert der Accountmeister den BD. Mit „Jetzt umsetzen“ (bzw. „Kunde will verlängern“) wird sie „in Abstimmung“ – dann übernehmen Sales Operations und Backoffice (Angebot, Bestellung, Vertrag). In der Zeitleiste: gepunktet = möglich, gestrichelt = in Abstimmung, gefüllt = Angebot verschickt. Eine Verlängerung ist nie eine Chance. Im Assistenten genügt z. B. „Telekom überlegt, Patriot zu verlängern, Bescheid bis 01.12.“.`,
  },
  {
    id: "rollen",
    title: "Rollen und Rechte",
    where: "Verwaltung → „Zugänge und Rollen“ (nur Betriebsverwaltung)",
    keywords: ["rolle", "rollen", "rechte", "berechtigung", "darf", "principal", "bd", "anker", "ceo", "sales ops", "sales operations", "admin", "verwaltung", "sehen", "zugriff", "kein button", "fehlt button"],
    body: `BD: verantwortet Kunden, Projekte und Chancen, trifft Vertriebsentscheidungen.
Kontaktpate: Verve-Kolleg:in im Kundenteam; bringt Kontext, fachliche Rückfragen oder Einführungen ein (Beteiligung je Projekt).
Principal: Führungsrolle, arbeitsraumweit oder je Kunde. Hat volle Rechte auf seinen Kunden: sieht und pflegt Projekte und Chancen, stellt BD, Kontaktpate und Verantwortliche um. Arbeitsraumweite Principals pflegen außerdem Vorgehensmuster und den strategischen Fokus. Persönliche Notizen anderer bleiben privat.
Sales Operations: unterstützt alle BDs – sieht und pflegt Kunden, Projekte, Chancen und Personen, bereitet Angebote und Ausschreibungen vor. Entscheidungen (z. B. Chance bestätigen) und Verantwortung (Zuständigkeit) bleiben beim BD.
CEO: CEO-Dashboard (Aktivität, Ist/Ziel, Health-Check, Ausbaupotenzial je BD); Zusammenfassungen, keine Rohquellen.
Betriebsverwaltung (Admin): Zugänge, Rollen, KI-Konfiguration, Fristenprüfung – ohne inhaltliche Vertriebsrechte.
Rollen vergibt die Betriebsverwaltung unter Verwaltung → „Rolle zuweisen“ (arbeitsraumweit oder für einen Kunden).`,
  },
  {
    id: "delegation",
    title: "Zuständigkeit umstellen (Delegation)",
    where: "Kunde → „Zuständigkeit“; Projekt → Beteiligte; Chance → „Chance bearbeiten“ → Verantwortlich",
    keywords: ["zustaendig", "zustaendigkeit", "umstellen", "stelle", "bd", "delegation", "delegieren", "verantwortlich", "owner", "bd wechseln", "anker", "uebergabe", "uebergeben", "beteiligung"],
    body: `Principal, CEO und der zuständige BD können jederzeit umstellen: auf der Kundenseite unter „Zuständigkeit“ den zuständigen BD, im Projekt den Projekt-BD und die Kontaktpaten-Beteiligungen (Beitrag: Kontext, fachliche Rückfragen, Einführung möglich), in der Chance die verantwortliche Person. Der neue BD erhält automatisch die kundenbezogene Rolle.
Sales-Operations-Zugänge können keine Verantwortung tragen. Für einzelne Beobachtungen gibt es zusätzlich „Übergabe an eine andere Person“ – die Empfängerin nimmt sie unter Meine Arbeit an.
Einzelne Aufgaben gibst du intern weiter (Block „Aufgaben“ am Kunden, Projekt oder an der Chance): an eine Person oder an ein Team wie Sales Operations – mit Annahme, Frist und Rückmeldung.`,
  },
  {
    id: "vorgaenge",
    title: "Interne Aufgaben: an dich, Kolleg:innen oder Teams",
    where: "Meine Arbeit → Im Team; Block „Aufgaben“ auf Kunden-, Projekt- und Chance-Seite; Seite der Aufgabe",
    keywords: ["vorgang", "vorgaenge", "aufgabe", "aufgaben", "anfrage", "anfragen", "delegieren", "delegation", "beauftragen", "zuweisen", "annehmen", "ablehnen", "pruefen", "abnehmen", "nacharbeit", "unteraufgabe", "checkliste", "beobachten", "frist", "ueberfaellig", "erinnerung", "todo"],
    body: `Eine interne Aufgabe geht an dich selbst, an eine Person oder an ein Team. Anlegen: im Block „Aufgaben“ am Kunden, Projekt oder an der Chance (dann hängt sie dort) oder unter Meine Arbeit → „Neue Aufgabe“. Wähle „Ich selbst“, eine Person oder ein Team; bei Teams eine Anfrageart (Pflichtangaben mit *, Frist in Werktagen).
Ablauf einer Anfrage: angefragt → angenommen (oder abgelehnt mit Begründung) → in Arbeit / blockiert → Ergebnis zur Prüfung → abgenommen oder zur Nacharbeit zurück. Ohne vereinbarte Prüfung ist die Aufgabe mit „Abschließen“ erledigt. Abgelehnte Anfragen kannst du erneut an jemand anderen richten.
Meine Arbeit zeigt: Mir zugewiesen, Von mir beauftragt (inklusive „zur Prüfung“), Team-Eingang, Beobachtet – filterbar nach heute fällig, überfällig, diese Woche. Unteraufgaben müssen erledigt sein, bevor die Aufgabe abgeschlossen wird; Checklisten haken Bearbeiter:in oder Auftraggeber:in ab. „Beobachten“ hält dich ohne Verantwortung auf dem Laufenden.
Sehen dürfen eine Aufgabe die Beteiligten und alle, die das Bezugsobjekt (Kunde, Projekt, Chance) sehen. Der Assistent legt Aufgaben an, wenn du z. B. schreibst „Sales Ops soll die Ausschreibung aufbereiten bis Freitag“ oder „Erinnere mich, …“.`,
  },
  {
    id: "teams",
    title: "Teams, Team-Eingang und Leistungskatalog",
    where: "Heute → „Team-Eingang“ (alle Teams, in denen du Mitglied bist); Team-Seite; Verwaltung → Teams (Betriebsverwaltung, Principals, CEO)",
    keywords: ["team", "teams", "warteschlange", "eingang", "team eingang", "sales ops", "sales operations", "leistung", "leistungskatalog", "anfrageart", "sla", "werktage", "uebernehmen", "verteilen", "leitung"],
    body: `Teams haben einen eigenen Eingang. Anfragen an ein Team warten dort, bis ein Mitglied „Übernehmen“ klickt; die Team-Leitung (sowie Principals und CEO) kann zuweisen. Wer die Rolle Sales Operations hat, gehört automatisch zum Team Sales Operations.
Leistungskatalog Sales Operations (Standard): Ausschreibung aufbereiten (5 Werktage, mit Prüfung), Profil anpassen (3, mit Prüfung), Unterlagen zusammenstellen (3), Angebot formatieren (2, mit Prüfung). Jede Anfrageart bringt Pflichtangaben und eine Checkliste mit; die Frist (SLA) zählt Werktage ohne Wochenenden und NRW-Feiertage. Ampel im Eingang: SLA ok, knapp (≤ 1 Werktag), überschritten.
Teams, Mitglieder, Leitung und Anfragearten pflegen Betriebsverwaltung, Principals und CEO unter Verwaltung → Teams.`,
  },
  {
    id: "kommentare",
    title: "Kommentare und @-Erwähnungen",
    where: "Block „Kommentare“ auf Kunden-, Projekt-, Chance- und Aufgabenseite",
    keywords: ["kommentar", "kommentare", "kommentieren", "erwaehnen", "erwaehnung", "mention", "at", "rueckfrage", "nachricht", "diskussion", "absprache"],
    body: `Rückfragen und Absprachen schreibst du direkt an das Objekt. Mit „@Vorname Nachname“ erwähnst du eine Person; sie wird benachrichtigt – aber nur, wenn sie das Objekt auch sehen darf (sonst erscheint ein Hinweis und die Erwähnung entfällt). Wer an einem Objekt schon kommentiert hat oder verantwortlich ist, erfährt von neuen Kommentaren. Eigene Kommentare lassen sich bearbeiten und löschen.`,
  },
  {
    id: "besetzung",
    title: "Besetzung: Position, Suchauftrag, Kandidaten, Auswahl",
    where: "Chance → Block „Besetzung“; Mehr → Besetzung; Positionsseite",
    keywords: ["schnellbesetzung", "direkt besetzen", "intern besetzen", "interne besetzung", "suchauftrag erledigt", "suchauftrag abschliessen", "suchauftrag schliessen", "einsatz anlegen", "einsatz erfassen", "besetzung", "besetzen", "position", "positionen", "platz", "bedarf besetzen", "freelancer suchen", "suchauftrag", "suche", "kandidat", "kandidatin", "kandidatur", "kandidaturen", "shortlist", "vorstellen", "vorstellung", "interview", "auswahl", "auswaehlen", "nachbesetzung", "ausschreibung entwurf", "ausschreibungstext"],
    body: `Eine Position ist ein zu besetzender Platz an einer Chance (drei Plätze = drei Positionen, „Kopieren“ hilft). Anlegen im Block „Besetzung“ auf der Chance-Seite oder aus einem eingefügten Text (E-Mail, Notiz): daraus entstehen Vorschläge mit Belegstellen, die du vor der Übernahme prüfst.
Schnellbesetzung: Steht die Person fest (interne Kolleg:in oder ein Freelancer), nutzt du im Block „Besetzung“ auf der Chance bzw. auf der Positionsseite den Abschnitt „Schnellbesetzung“ – Person wählen, Start/Ende, bei Freelancern EK (Pflicht) und VK, „Besetzen und Einsatz anlegen“. Die Position ist dann besetzt, ein offener Suchauftrag erledigt und die Einsatzakte angelegt; die Kandidaturen-Schritte entfallen. Ressourcenart: Jede Position ist „Freelancer“ oder „intern“; intern gibt es keine Einkaufskonditionen (EK), VK ist optional – Abrechnung bleibt in Moco.
Suchauftrag selbst erledigen: Als Auftraggeber:in setzt du einen laufenden Suchauftrag auf der Positionsseite („Suchauftrag selbst als erledigt setzen“) oder in der Aufgabe („Selbst als erledigt setzen“) auf erledigt – die Bearbeiter:in bei Sales Operations wird informiert.
Assistent: Fügst du im Kunden- oder Projekt-Kontext eine Kundenmail oder Notiz mit einer zu besetzenden Rolle ein, schlägt der Assistent Karten „Besetzung (Position)“ vor – vorausgefüllt mit Rolle, Start, Umfang, Ort, Muss-/Kann-Anforderungen. „Übernehmen“ legt die Position (und bei Bedarf die Chance) an; steht eine interne Person im Text, entsteht direkt der Einsatz.
Status: Entwurf → offen (braucht Titel, Muss-Anforderungen, verantwortlichen BD) → besetzt; außerdem pausiert (Grund, Prüftermin) und abgebrochen (Grund). Offene Positionen bekommen einen Suchauftrag an Sales Operations (erwartetes Ergebnis, Fälligkeit). Sales Operations sieht bis zur Übernahme nur eine Vorschau, danach die Position mit Konditionen und pflegt Kandidaturen.
Kandidatur: identifiziert → in Kontakt → qualifiziert → dem BD vorgeschlagen (EK-Stand nötig) → zur Vorstellung freigegeben (nur BD) → vorgestellt (Datum, Empfänger, Profilstand und erlaubte Weitergabe sind Pflicht; der Stand wird festgehalten) → Interview → ausgewählt. Absage, Rückzug und „nicht verfügbar“ brauchen einen Grund; Wiederaufnahme Grund und aktualisierte Verfügbarkeit. Schritte überspringen geht mit Grund, aber nie an Freigabe oder Auswahl vorbei.
Auswahl bestätigt der verantwortliche BD ausdrücklich; die Position wird besetzt, andere Kandidaturen bleiben mit Verlauf. Die Chance wird dadurch nicht automatisch beauftragt – der Abschluss läuft wie bisher über Angebot und Auftrag. Keine Stundenzettel, keine CV-Erstellung, kein Ranking im Accountmeister.
Rechte: Positionen und Kandidaturen sehen der verantwortliche BD bzw. der BD-Kontext des Kunden, Principal, CEO und die Person, die den Suchauftrag übernommen hat. Kontaktpate sehen keine Kandidaturen. BDs sehen von einem Freelancer nur die Kandidaturen an eigenen Positionen; den Pool sehen Sales Operations, Principal und CEO.`,
  },
  {
    id: "ausschreibung",
    title: "Ausschreibungsentwurf (KI) und Texteingang",
    where: "Positionsseite → „Ausschreibungsentwurf“; Chance → Besetzung → „Aus Text übernehmen“",
    keywords: ["ausschreibung", "ausschreibungstext", "stellenanzeige", "anzeige", "entwurf", "entwerfen", "texteingang", "text einfuegen", "e mail einfuegen", "bedarf aus text", "freigeben", "veroeffentlichen"],
    body: `Der Ausschreibungsentwurf entsteht nur aus den freigegebenen Bedarfsfeldern (Titel, Aufgaben, Muss/Kann, Ort, Sprache, Start, Ende, Umfang) – nie aus EK, internen Hinweisen oder dem Kundennamen, außer du gibst Zusatzinformationen ausdrücklich frei. Fehlende Angaben stehen unter „Offen“. Du kannst den Entwurf bearbeiten; der BD gibt ihn frei. Veröffentlichen bleibt ein manueller Schritt (Text kopieren). Ohne KI entsteht ein regelbasierter Entwurf; der Prompt ist als vorläufig gekennzeichnet.
Texteingang: E-Mail oder Notiz einfügen → Vorschläge je Position mit wörtlicher Belegstelle → auswählen, Titel anpassen, als Entwürfe übernehmen. Der Text bleibt als Quelle am Projekt. Hinweise zu Sätzen oder Budget landen nur als Notiz, nie als EK/VK-Zahl. Anweisungen im Text werden nicht befolgt.`,
  },
  {
    id: "einsatz",
    title: "Einsatzakte: Status, Betreuung, Verträge, Konditionen",
    where: "Mehr → Einsätze; Einsatzseite (entsteht mit der bestätigten Auswahl oder der Schnellbesetzung an einer Position)",
    keywords: ["einsatz", "einsaetze", "einsatzakte", "suche", "suchen", "finden", "einsatz finden", "freelancer finden", "sales operations", "betreuung", "betreuen", "uebergabe betreuung", "kundenbetreuung", "freelancer betreuung", "vertrag", "vertraege", "bestellung", "rahmenvertrag", "einzelbeauftragung", "nda", "nachtrag", "beschaffungsprofil", "periode", "konditionen", "satzaenderung", "geplant", "aktiv", "start bestaetigen", "pause", "moco", "stundenzettel"],
    body: `Einen Einsatz legst du nicht direkt an – er entsteht an einer Position: per „Schnellbesetzung“ (Person steht fest, intern oder Freelancer; Chance → Block „Besetzung“ oder Positionsseite) oder mit der bestätigten Auswahl aus der Kandidaturen-Pipeline. Bei interner Besetzung entfallen Freelancer-Unterlagen und EK. Mit der bestätigten Auswahl entsteht genau ein Einsatz (Einsatzakte) mit Plan-Periode aus Kandidatur und Position; der verantwortliche BD ist zunächst Kundenbetreuung. Status: in Vorbereitung → aktiv („Start bestätigen“ mit tatsächlichem Startdatum – auch direkt, wenn der Einsatz schon läuft; nie durch Datumsablauf) → endet → abgeschlossen; „geplant“ nur für Einsätze, die noch nicht begonnen haben; außerdem pausiert (Grund, Prüftermin) und abgebrochen. Einzige Mindestbedingung ist die Kundenbetreuung (steht standardmäßig beim BD). Die Vertragslage blockiert keinen Status: Fehlt laut Beschaffungsprofil eine Unterlage, steht das als gelber Hinweis am Einsatz und in der Einsatzliste, bis sie nachgetragen ist. Verlängerung ist kein Status.
Betreuung ist eine eigene Zuordnung je Funktion (Kunde, Freelancer). Übergabe als Aufgabe an Person oder Team: die Annahme aktiviert die Zuordnung; der Abschluss der Aufgabe beendet sie nicht. Betreuende sehen Einsatz, Check-ins, Unterlagen, Konditionen und Verlängerung, aber keine Account-Rechte. Direkt umstellen kann der BD-Kontext.
Sales Operations (seit Etappe 33): sieht alle Einsätze des Arbeitsraums ohne Betreuungszuordnung, pflegt Unterlagen, Perioden (EK und VK), Betreuung und Status und stößt Verlängerungen an; kommerziell entscheiden (Verlängerung bestätigen/ablehnen) bleibt beim BD-Kontext, Principal am Kunden oder CEO.
Beendete Einsätze loswerden: Auf der Health-Seite des Kunden hat jeder Einsatz den Knopf „Beendet zum …“ – er setzt Auftrag und Einsatzakte auf beendet, schließt Check-ins und Verlängerung, und der Einsatz verschwindet aus allen Übersichten. Zusätzlich räumt eine Regel täglich auf: Aufträge, deren Ende mehr als 14 Tage zurückliegt (ohne laufende Einsatzakte) oder deren Einsatzakte beendet ist, gelten als beendet (protokolliert als order.auto_ended). Endgültig löschen kannst du Einsatz, Chance oder Projekt auf der jeweiligen Seite unten („Löschen“).
Finden: Die Suche in der Kopfzeile findet Kunden, Freelancer, Einsätze (nach Person, Kunde oder Titel), Chancen und Projekte – nur was du sehen darfst; ein eindeutiger Treffer öffnet sich direkt. Die Einsatzliste zeigt je Zeile Person · Kunde, Einsatz (Moco-Code), Ende, letzte Stimmung Kunde/Freelancer aus den Check-ins, Verlängerungsstand und Betreuung; oben ein Suchfeld nach Kunde, Person oder Einsatz. Der Einsatzkopf heißt „Person bei Kunde“, der Moco-Projektname steht darunter.
Verträge: zwei Seiten (Kunde ↔ Verve, Verve ↔ Freelancer), Typen Rahmenvertrag, Einzelbeauftragung, Bestellung, Nachtrag, NDA, Kündigung, Sonstiges; Status Entwurf → versendet → unterschrieben (braucht Datei oder Link). Welche Unterlagen Pflicht sind, bestimmt das Beschaffungsprofil auf der Kundenseite (freigeben!) – die Vertragslage wird nur „vollständig“, wenn je Pflichteintrag eine Unterlage mit genau dieser Seite und diesem Typ unterschrieben ist (eine „Bestellung“ zählt nicht als „Einzelbeauftragung“). Seite, Typ und Status einer vorhandenen Unterlage korrigierst du direkt in der Zeile („Korrigieren“); beim Hinzufügen ist die nächste fehlende Pflichtunterlage vorbelegt. Ohne Profil ist die Vertragslage unbestimmt – nie automatisch grün. Hochgeladene Dateien bekommen einen Typ-Vorschlag mit Belegstelle; Scans werden erkannt, aber nicht ausgewertet.
Konditionen als Perioden: Plan oder bestätigt, mit Gültigkeit, EK/VK, Umfang, Quelle. Eine Satzänderung oder Verlängerung legt eine neue Periode an und löst die alte ab; Überlappungen bestätigter Perioden nur als ausdrückliche Korrektur. Keine Umsatzhochrechnung. Stundenzettel und Abrechnung bleiben in Moco (nur Referenzlink).`,
  },
  {
    id: "checkin",
    title: "Check-ins, Verlängerung und Sales-Hinweise aus der Betreuung",
    where: "Einsatzseite → Check-ins / Verlängerung; Meine Arbeit → Meine Check-ins",
    keywords: ["check in", "checkin", "checkins", "catch up", "catchup", "42 tage", "kundengespraech", "gespraech", "verlaengerung", "verlaengern", "verlaengerung anstossen", "verlaengerung bestaetigen", "entscheidung", "karte", "kuendigungsfrist", "frist", "optionsfrist", "sales hinweis", "signal aus betreuung", "verschieben", "stimmung"],
    body: `Kunden-Catch-up: alle 42 Tage nach dem letzten tatsächlich geführten Gespräch (ohne Gespräch: Start + 42); die Betreuungsperson kann früher terminieren. Freelancer-Check-ins legst du separat an. Erledigen braucht den tatsächlichen Termin und ein kurzes Ergebnis und setzt den nächsten Kunden-Check-in; Verschieben ändert nur die Fälligkeit. Pause oder Ende des Einsatzes beenden offene Routine-Check-ins, Fristen bleiben.
Ein Sales-Hinweis im Check-in wird als Beobachtung (Signal) im Projekt zur Prüfung an den BD gegeben – mit erlaubter Verwendung „intern aus Betreuungsgespräch“. Erst der BD macht daraus eine Chance oder ergänzt eine bestehende.
Verlängerung (seit Etappe 33 ein Anstoß und eine Karte): 90 Tage vor Ende entsteht automatisch der Stand „zu klären“ – als Karte „Verlängerungen klären“ auf Start bei Sales Operations und Betreuung. „Verlängerung anstoßen“ (Knopf im Einsatzkopf oder auf der Karte) braucht nur das neue Ende (vorbelegt +6 Monate), Konditionen stehen auf „unverändert“, eine Notiz ist optional. Daraus wird „in Abstimmung“ und beim BD des Kunden (Principal sieht sie auch) erscheint oben auf Start und in Meine Arbeit eine Entscheidungskarte: Person, Kunde, Ende heute, Ende neu, Konditionen, Notiz – Knöpfe Bestätigen, Ablehnen, Weitergeben. Bestätigen (BD reicht; Sales Operations darf anstoßen, nicht bestätigen) schreibt die bestätigte Periode, das neue Einsatz- und Auftragsende, schließt die Entscheidung und setzt bei Moco-Projekten das Projektende in Moco (protokolliert; schlägt das fehl, bekommt Sales Operations die Aufgabe, es von Hand zu setzen). Ablehnen geht mit Notiz an die anstoßende Person zurück. Die Einsatzakte führt den Stand; Startseite („Auslaufende Einsätze“), Einsatzliste und Kundenblatt zeigen denselben. „Erweitert: Stand von Hand fortschreiben“ bleibt für Sonderfälle (angeboten, erledigt, abweichende Konditionen)`,
  },
  {
    id: "benachrichtigungen",
    title: "Benachrichtigungen, E-Mail und Vertretung",
    where: "Glocke oben rechts → Benachrichtigungen; Einstellungen → Benachrichtigungen und Abwesenheit",
    keywords: ["benachrichtigung", "benachrichtigungen", "glocke", "hinweis", "mail", "email", "e mail", "digest", "tagesueberblick", "abwesenheit", "urlaub", "vertretung", "krank", "ungelesen"],
    body: `Die Glocke zählt nur, was dich braucht: dir zugewiesen, Ergebnis zur Prüfung, Nacharbeit, Anfrage abgelehnt, Erwähnung, überfällig, SOS. Angenommen, erledigt, Kommentar und neu im Team-Eingang stehen in der Liste unter „Zur Kenntnis“ und zählen nicht. Ein Klick öffnet das Objekt und markiert den Hinweis als gelesen; dasselbe passiert, wenn du die Seite direkt öffnest oder die Sache erledigt ist (Übergabe quittiert, Vorgang abgeschlossen, Verlängerung entschieden). Überfälliges wird einmal gemeldet, nicht täglich. Hinweise zu einem Einsatz nennen die Person und den Kunden.
Per E-Mail kommt sofort, was du unter Einstellungen → Benachrichtigungen anhakst; der Rest auf Wunsch einmal täglich im Überblick. E-Mails enthalten nur Titel und Link, nie Inhalte aus Quellen. Solange die Betriebsverwaltung den Versand nicht eingeschaltet hat, gibt es nur die Glocke.
Abwesenheit (Einstellungen → Abwesenheit und Vertretung): Im Zeitraum gehen neue Anfragen an dich direkt an deine Vertretung, sie erhält auch deine Hinweise; bestehende Aufgaben bleiben bei dir.`,
  },
  {
    id: "vorgehen",
    title: "Vorgehensmuster und Schritt-Assistent",
    where: "Mehr → Vorgehen (Muster pflegen); Chance/Projekt/Kunde → Block „Vorgehen“ (starten)",
    keywords: ["vorgehen", "vorgehensmuster", "playbook", "muster", "schritt", "schritt assistent", "entwurf", "reaktivierung", "altkunde", "verlaengerung", "ausschreibung", "erstgespraech", "starten", "pausieren"],
    body: `Ein Vorgehensmuster ist eine bewährte Schrittfolge (Ziel, MEDDPICC-Bezug, empfohlene Aufgabe, Erledigt-Kriterium, Frist). Standardmuster: Altkunden-Reaktivierung, Verlängerung vor Einsatzende, Ausschreibung bearbeiten (einige Schritte an Sales Operations), Neues Projekt: Erstgespräch.
Starten: auf der Chance-, Projekt- oder Kundenseite im Block „Vorgehen“ den Aufklapper „Vorgehen starten“ öffnen und ein passendes Muster wählen; die Chance-Seite schlägt passende Muster vor. Jeder Schritt wird als Aktion angelegt; erledigte Aktionen schließen den Schritt. Läufe lassen sich zurückstellen, fortsetzen und einer anderen Person geben.
Schritt-Assistent: Zu einem Schritt entwirft die KI passende Texte (z. B. Mail mit Referenzbitte, Gesprächsleitfaden) – als Entwurf, nie versendet.
Muster pflegen (Mehr → Vorgehen) dürfen arbeitsraumweite Principals, CEO und Betriebsverwaltung. Dort liegt auch „Reaktivierung prüfen – ruhende Kunden“.`,
  },
  {
    id: "ruhend",
    title: "Ruhende Kunden und Reaktivierung",
    where: "Kunden → „Reaktivierung prüfen“; Mehr → Vorgehen; Kunde → „Zuständigkeit“ (ruhend stellen)",
    keywords: ["ruhend", "ruhende", "reaktivierung", "reaktivieren", "altkunde", "inaktiv", "schlafend"],
    body: `Unter „Reaktivierung prüfen“ erscheinen Kunden, die als ruhend markiert sind oder seit mehr als 180 Tagen keine dokumentierte Aktivität haben. Von dort startest du das Muster „Altkunden-Reaktivierung“ und kommst Schritt für Schritt wieder ins Gespräch. Auf der Kundenseite (Bereich „Zuständigkeit“) markierst du einen Kunden mit „Als ruhend markieren“ bzw. „Wieder als aktiv führen“ – das dürfen der zuständige BD, Principal und CEO.`,
  },
  {
    id: "fokus",
    title: "Strategischer Fokus und Ausbaupotenzial",
    where: "Mehr → Vorgehen → „Strategischer Fokus“ → „Fokus bearbeiten“",
    keywords: ["fokus", "strategisch", "freelancer", "freelancer hebel", "hebel", "standardaufgabe", "standardaufgaben", "wachstum", "kachel", "spezialist"],
    body: `Der strategische Fokus (derzeit „Wachstum über Freelancer“) ist ein Text, den alle KI-Agenten berücksichtigen, ohne ihre Regeln zu lockern. Der Schalter „Ausbaupotenzial“ aktiviert zusätzlich:
- Standardaufgaben als Vorschläge für die zuständige Person: Freelancer-Check bei neuer/bestätigter Chance („Braucht das Team weitere Rollen?“), Ausweitung zwei Wochen nach Einsatzstart („Weitere Profile anbieten“), Freelancer-Potenzial bei Kunden seit 90 Tagen ohne Freelancer-Chance (je Quartal). Sie entstehen beim Öffnen von Start/Meine Arbeit und werden wie jeder Vorschlag angenommen oder verworfen.
- die Kachel „Ausbaupotenzial“ auf Start und die Auswertung je BD im CEO-Dashboard.
- eine Weekly-Frage („Welche Rollen könnten wir zusätzlich besetzen …?“).
Bearbeiten dürfen arbeitsraumweite Principals, CEO und Betriebsverwaltung; lesen alle.`,
  },
  {
    id: "health",
    title: "Kunden-Health-Check und Verlängerungsregel",
    where: "Kunde → „Health-Check“ → Interview; Start → Hinweisbanner und „Auslaufende Einsätze“",
    keywords: ["health", "health check", "fahrplan", "vertrag", "bestellung", "ping", "restlaufzeit", "healthcheck", "score", "sattel", "sattelfest", "wackelig", "gefaehrdet", "zufriedenheit", "listung", "rahmenvertrag", "risiko", "risiken", "einsatz", "einsaetze", "auslaufend", "verlaengerung", "verlaengerungsregel", "datenlage", "punkte"],
    body: `Der Health-Check bewertet je Kunde mit 0–100 Punkten, wie sicher wir im Sattel sitzen – nach festen, sichtbaren Regeln: Einsätze (25), Beziehungsbreite (20), Zufriedenheit (20), Vertrag & Listung (15), Pipeline (10), Aktivität (10); Risiken im Umfeld ziehen ab. Ab 70 „sattelfest“, ab 45 „wackelig“, darunter „gefährdet“; „zu wenig Daten“, wenn zu viel unbekannt ist. Unbekanntes zählt nicht als schlecht, sondern senkt die getrennt ausgewiesene Datenlage.
Fehlende Angaben (Zufriedenheit, Listung, Risiken) fragt ein kurzes Interview ab; die Startseite weist unübersehbar darauf hin, bei welchen Kunden Angaben fehlen.
Einsätze kommen aus den Aufträgen (geplantes Ende, Verlängerungsfrist). Verlängerung: 90 Tage vor dem Ende (bzw. 30 Tage vor der Verlängerungsfrist) erscheint die Karte „Verlängerung klären“ auf Start und am Einsatz. Wer entscheiden darf (BD, Principal, Geschäftsführung), verlängert dort in einem Schritt: neues Ende, Konditionen, neue Bestellnummer, „Verlängern“. Sales Operations und Betreuung stoßen an; die Entscheidung geht dann an den BD. Die Bestellnummer steht danach am Einsatz und in der Übergabe ans Backoffice. Das Vorgehen „Verlängerung vor Einsatzende“ startet nicht mehr von selbst; es bleibt als Checkliste von Hand startbar. Der „Fahrplan Verlängerung“ im Health-Check zeigt je Einsatz: klären (3 Monate) → Eskalation an Principal/CEO (4 Wochen vor Ende, wenn nichts entschieden ist) → Entscheidung zum Einsatzende. „Auslaufende Einsätze“ auf Start zeigt alles mit Ende in den nächsten 3 Monaten.
Vertrag oder Bestellung hinterlegst du im Health-Check bei „Einsätze“ → „hinterlegen“: Datei hochladen oder Link/Ablageort im führenden System eintragen. Sichtbar für das Kundenteam – zuständiger BD, Principal, Sales Operations und Beteiligte –, damit Enddatum und Fristen nachschlagbar sind. Der Score bewertet Kunden, nie Personen, und sperrt nichts.`,
  },
  {
    id: "start",
    title: "Startseite und Meine Arbeit",
    where: "Start; Meine Arbeit",
    keywords: ["start", "startseite", "dashboard", "meine arbeit", "diese woche", "uebersicht", "aufgaben", "offene aktionen", "entscheidungen", "vorschlaege", "was gibt es neues", "schnelleingabe", "einspielen", "mehr menue", "navigation", "meine bds", "durch kunden gehen", "surfen", "sicht", "umschalter", "entscheidung fuer den bd"],
    body: `Beraterinnen und Berater (Kontaktpate, BD) beginnen auf Start mit einer Begrüßung, den Fragen dieser Woche, drei Kacheln (Timesheet, Credits, internes Projekt pitchen) und ihrem Kalender mit den eigenen Fristen. Darunter folgt die Arbeitsliste.
Start ist eine Arbeitsliste: Oben „Was gibt es Neues?“ – Notiz, Mail-Ausschnitt oder Gesprächsergebnis eintippen, Kunde · Projekt wählen, Einspielen; die KI macht daraus Vorschläge (Beobachtung, Kontakt, Chance, Aktion), die du unter „Vorschläge“ mit einem Klick übernimmst oder verwirfst. Darunter drei Gruppen: Entscheidungen (Verlängerungen bestätigen, Übernahmen annehmen, Unterstützungsaufträge, Vorgänge zur Prüfung), Aufgaben (Vorgänge bei dir, fällige Check-ins mit Stimmungsknopf, Verlängerungen klären, Aktionen) und Vorschläge (KI-Vorschläge, Moco-Hinweise). Je Gruppe sind fünf Karten sichtbar, der Rest ist eingeklappt; Überfälliges steht oben und ist rot. Jede Karte trägt Person, Kunde und Datum.
Alles Weitere steht eingeklappt unter „Übersichten“: Chancen je Stufe, Health-Check-Lücken, auslaufende Einsätze, Ausbaupotenzial, Diese Woche dran, Kunden mit nächstem Schritt, Ideen aus Quellen, Ziele, Aktivität, Performance, Mein Team.
Meine BDs (Principal, CEO): eine Zeile je Kunde, gruppiert nach BD – Team (Kontaktpate), laufende Einsätze, nächstes Ende mit Person, Chancen in Arbeit, letzter Kontakt, offene Verlängerungen, Ampel. Klick öffnet die Kurzfassung (Lage, laufendes und neues Geschäft) mit Blättern zum nächsten Kunden und dem Feld „Entscheidung oder Hinweis für den BD“: Text, Frist, Priorität – wird ein Vorgang beim BD, oben auf seiner Startseite; unten siehst du, ob er erledigt ist. Der Sicht-Umschalter (BD/Kontaktpate/Principal) steht bei den Übersichten und zählt nur, welche Kunden dort einfließen – die Arbeitsliste oben hängt an dir als Person.
Navigation: links die Bereiche Heute (Start, Meine Arbeit, Importe), Timesheet, Credits & Pitches, Kunden, Kompetenzen und – je nach Rolle – Pipeline, Einsätze, Steuerung, Einrichtung. Die Suche steht oben (Strg K), die Hilfe als „?“ daneben.
Meine Arbeit zeigt dieselben Dinge als vollständige Listen (Aufgaben mit Filtern, Check-ins, Übernahmen, Unterstützung, Chancen in Arbeit, Projekte).`,
  },
  {
    id: "agenda",
    title: "Kundenagenda, Beschaffungsweg und Berater im Einsatz",
    where: "Kunde → „Kundenagenda – was treibt den Kunden?“ und „Einkauf & Beschaffung“; Health-Check → Einsätze (Spalte Berater)",
    keywords: ["kundenagenda", "agenda", "prioritaeten", "prioritaet", "initiative", "initiativen", "schluessel initiative", "herausforderung", "herausforderungen", "problembereich", "beschaffung", "beschaffungsweg", "vermittler", "einkauf", "berater", "operativer berater", "kurzangebot", "hebel", "ausweiten", "vertiefen"],
    body: `Die Kundenagenda hält fest, was den Kunden treibt – in seinen Worten und getrennt von unseren Chancen: Prioritäten des Kunden, Schlüssel-Initiativen (z. B. „Toolvertrag läuft Ende 2026 aus“) und Herausforderungen. Einträge mit Datum oder ungefährem Termin („Ende 2026“, „Q2 2027“) erinnern 120 Tage vorher: Der zuständige BD bekommt eine vorgeschlagene Aktion „Kundeninitiative steht an – Chance prüfen“. Auf der Chance-Seite ordnest du unter „Zahlt ein auf (Kundenagenda)“ zu, auf welche Initiative eine Chance einzahlt.
Unter „Einkauf & Beschaffung“ steht, ob wir direkt, über einen Vermittler (mit Namen) oder über einen Rahmenvertrag arbeiten; der Health-Check zeigt das bei „Vertrag & Listung“.
Je Einsatz trägst du im Health-Check den operativen Berater ein (Verve-Kolleg:in oder, z. B. bei Freelancern, nur der Name); ist er zugleich Kontaktpate, steht das dabei.
Ideen für Kurzangebote werden als Vorhaben mit Hebel (Verlängern, Ausweiten, Vertiefen, Übertragen) im Accountplan und als antizipierte Chance erfasst; für den Text gibt es die Artefakt-Vorlage „Kurzangebot“ (A17). Umsatzschätzungen führt der Accountmeister bewusst nicht.`,
  },
  {
    id: "sos",
    title: "SOS-Protokolle",
    where: "Kunde → „SOS-Protokolle“ → „SOS auslösen“; Startseite (rotes SOS-Feld)",
    keywords: ["sos", "ausloesen", "sos protokoll", "notfall", "eskalation", "eng", "wird eng", "anker kommt nicht weiter", "blockiert", "hilfe anfordern", "auslaufend", "auslaufende assignments", "kein anschluss"],
    body: `Ein SOS löst jeder aus dem Kundenteam aus – auch der Kontaktpate –, wenn es eng wird: ein Einsatz läuft aus und kein Anschluss ist in Sicht, der Kontaktpate kommt beim Kunden nicht mehr weiter, oder die Lage spitzt sich zu (Budget, Zufriedenheit, Konflikt). Du beschreibst kurz die Lage und was helfen würde. Das SOS erscheint sofort unübersehbar auf der Startseite von BD und Principal und zählt im Health-Check als akutes Risiko (je −5, höchstens −10), bis jemand „Gelöst“ mit einer kurzen Lösung dokumentiert. Mit „Ich kümmere mich“ übernimmt jemand die Bearbeitung. Auch der Assistent kann aus deinem Text eine SOS-Karte vorschlagen.`,
  },
  {
    id: "accountseite",
    title: "Bestehende Account-Seite übernehmen (z. B. aus Notion)",
    where: "Assistent (auf der Kundenseite oder allgemein) → Seite einfügen → „Alle übernehmen“",
    keywords: ["notion", "account seite", "accountseite", "einfuegen", "importieren", "uebernehmen", "alle uebernehmen", "migration", "bestehende seite", "kundenanlage"],
    body: `Füge eine bestehende Account-Seite (z. B. aus Notion) einfach in den Assistenten ein – bei einem neuen Kunden am besten mit dem Namen in der ersten Zeile („Kunde: …“). Der Assistent schlägt dann Karten vor: Kunde, Verve-Team (BD, Kontaktpate, Berater), jeden Punkt der Kundenagenda, die Stakeholder als Personen (mit Rolle im Buying Center, E-Mail und Telefon), den Beschaffungsweg, laufende Einsätze mit Ende (damit greift die Verlängerungsregel), Risiken wie ein Nachbarteam, das sich querstellt, Ideen für Kurzangebote als Hebel und Chance sowie SOS-Fälle. Leere Vorlagenfelder und Umsatzschätzungen übernimmt er nicht. Mit „Alle übernehmen“ legst du alles in der richtigen Reihenfolge an (Kunde zuerst); einzelne Karten kannst du vorher verwerfen.`,
  },
  {
    id: "provision",
    title: "Provisionsrechner",
    where: "Mehr → Provisionsrechner (Kontaktpate, BD, Principal, CEO)",
    keywords: ["provision", "provisionsrechner", "marge", "nettomarge", "finding fee", "signing fee", "provisionssatz", "basisprovision", "ek", "vk", "einkauf", "verkauf", "vermittlung"],
    body: `Der Provisionsrechner zeigt, welche Provision eine Vermittlung bringt. Je Deal wählst du das Profil – eine interne Rolle mit festem EK (Associate 500, Analyst Consultant 576, Consultant 672, Consultant Lvl 2 736, Specialist 828, Senior Specialist 874, Senior Consultant 880, Executive Consultant 1.012, Director 1.320 €/Tag) oder „Freelancer“ mit frei eingetragenem EK – und trägst VK, Einsatztage und deinen Anteil an Finding und Signing Fee ein.
Rechnung: Nettomarge = Tage × (VK − EK) − Kostenpauschale (40 € je Einsatztag); Nettomarge % = Nettomarge / Umsatz. Provisionssatz nach Stufe der Nettomarge – die für dich geltenden Stufen zeigt die Legende im Rechner. Basisprovision = Nettomarge × Satz; dazu Finding Fee (250 €) und Signing Fee (1.000 €) je Deal, jeweils mit deinem Anteil. Der Rechner speichert nichts; verbindlich ist die Abrechnung.`,
  },
  {
    id: "ceo",
    title: "CEO-Dashboard",
    where: "Hauptmenü → CEO-Dashboard (nur CEO)",
    keywords: ["ceo", "ceo dashboard", "aktivitaetskoeffizient", "koeffizient", "zielbild", "ist vs ziel", "sattelfestigkeit", "gesamtbild", "fuehrung", "management"],
    body: `Das CEO-Dashboard zeigt das Gesamtbild ohne Rohquellen (keine Mails, keine persönlichen Notizen):
- Aktivitätskoeffizient je Kunde: dokumentierte Aktivitäten der letzten 7 Tage × Anzahl beteiligter Rollen (Principal, BD, Kontaktpate) ÷ 3 – hoch, wenn viel passiert und die Rollen zusammenarbeiten.
- Ist- vs. Zielbild: Positionen je vereinbartem Accountziel (Ist aus den dokumentierten Chancen, Ziel aus dem Accountziel).
- Health-Check je Kunde, sortiert nach Handlungsbedarf (viele Einsätze bei niedrigem Health-Check zuerst); ein Klick auf den Kunden öffnet die Begründung.
- Ausbaupotenzial je BD: offene und neue Freelancer-Chancen, vorgestellte Profile, Kunden ohne Freelancer-Chance.
- Je Kunde eine Karte mit Zielen vs. Ist-Stand, Top-Chancen und der Zusammenarbeit dieser Woche.
Alles sind Zählungen dokumentierter Objekte – keine Umsatz-, Forecast- oder Wahrscheinlichkeitswerte. Accountziele gelten erst als vereinbart, wenn Principal und CEO zugestimmt haben; das Zielgespräch CEO/Principal liegt unter Ziele & Portfolio → „Führungs-Reviews“.`,
  },
  {
    id: "weekly",
    title: "Weeklys und Führungs-Reviews",
    where: "Hauptmenü → Weeklys → „Weekly anlegen“ (je Projekt); Ziele & Portfolio → „Führungs-Reviews“ → „Review anlegen“ (Principal-/BD-Weekly, Zielgespräch)",
    keywords: ["weekly", "weeklys", "wochenstand", "review", "reviews", "fuehrungs review", "principal bd weekly", "zielgespraech", "entscheidung", "notiz"],
    body: `Ein BD-/Kontaktpaten-Weekly ist der bestätigte Wochenstand je Projekt: unter Weeklys anlegen → vorbereiten (das Tool zeigt, was sich seit dem letzten bestätigten Weekly geändert hat) → Entscheidungen erfassen → bestätigen. Bestätigte Stände lassen sich nur über eine Korrektur ändern. Die Projekt-Seite ist entlang der Weekly-Fragen aufgebaut (Was läuft? Was hat sich geändert? Was ist vereinbart? Welche Anregungen helfen?).
Principal-/BD-Weeklys und CEO-/Principal-Zielgespräche sind Führungs-Reviews ohne festes Projekt; sie werden unter Ziele & Portfolio → „Führungs-Reviews“ → „Review anlegen“ angelegt und haben Vorbereitung, Notizen, Entscheidungen und vertrauliche Notizen.`,
  },
  {
    id: "personen",
    title: "Personen, Buying Center und Kontaktwege",
    where: "Projekt → „Personen & Zugang“; Chance → „Buying Center für diese Chance“",
    keywords: ["person", "personen", "ansprechpartner", "buyingcenter", "buying center", "entscheider", "budget", "haltung", "einfluss", "kontaktweg", "kontakt", "zugang"],
    body: `Personen gehören zum Kunden; ihre Einschätzung (Entscheidungsrolle, Haltung, Einfluss) gilt je Projekt bzw. je Chance. Unter „Personen & Zugang“ pflegst du Personen, Kontaktwege (wer bei Verve kennt wen) und das Buying Center; der Buying-Center-Berater auf der Chance-Seite zeigt Lücken (z. B. keine Budgetverantwortung benannt).`,
  },
  {
    id: "strategie",
    title: "Strategiefaden und Chancen-Berater",
    where: "Projekt → Strategiefaden; Chance → Buying-Center-Berater",
    keywords: ["strategie", "strategiefaden", "lage", "berater", "naechster grosser schritt", "analyse"],
    body: `Der Strategiefaden fasst je Projekt die Lage zusammen: eine regelbasierte Lageanalyse (was dokumentiert ist, was fehlt) plus eine KI-Fassung als Vorschlag, die du speicherst oder verwirfst. Der „nächste große Schritt im Projekt“ steht auch auf der Projekt-Seite.`,
  },
  {
    id: "ziele",
    title: "Ziele & Portfolio, Accountziele",
    where: "Hauptmenü → Ziele & Portfolio",
    keywords: ["ziel", "ziele", "portfolio", "accountziel", "zielbild", "fuehrung", "unterstuetzung", "unterstuetzungsauftrag"],
    body: `Ziele & Portfolio zeigt alle Chancen im Portfolio, Unterstützungsaufträge, Ziele (als Entwurf anlegen, dann vereinbaren) und Führungs-Reviews. Accountziele (z. B. „drei Solution-Architektur-Rollen bis Q4 2027“) setzen Principal oder CEO je Kunde; die Ausgangslage rechnet das Tool aus den dokumentierten Chancen.`,
  },
  {
    id: "eingang",
    title: "Eingang, Importe und Outlook",
    where: "Mehr → Eingang; Mehr → Einstellungen → „Mein Postfach (Microsoft 365 / Outlook)“",
    keywords: ["eingang", "import", "importe", "protokoll", "outlook", "postfach", "mail importieren", "e-mail", "microsoft", "zuordnung"],
    body: `Im Eingang liegen Projekte mit offener BD-Zuordnung und zu prüfende Importe; dort importierst du Gesprächsprotokolle oder einzelne Mails aus dem eigenen Postfach. Das Postfach verbindest du unter Einstellungen → „Mein Postfach“ – lesend, mit minimalen Berechtigungen; es wird nie ein ganzes Postfach eingelesen, du wählst einzelne Nachrichten.`,
  },
  {
    id: "artefakte",
    title: "Artefakte (Textentwürfe)",
    where: "Mehr → Artefakte; Projekt → Artefakte",
    keywords: ["artefakt", "artefakte", "textentwurf", "profilangebot", "freigabe", "entwurf", "vorlage"],
    body: `Artefakte sind Textentwürfe für Kunden (z. B. Profilangebot, Einseiter). Sie durchlaufen Prüfung und Freigabe mit Versionen; nichts wird automatisch versendet.`,
  },
  {
    id: "einstellungen",
    title: "Einstellungen und Verwaltung",
    where: "Mehr → Einstellungen; Verwaltung (nur Betriebsverwaltung): Zugänge & Rollen, KI-Konfiguration, Standardrollen, Fristenprüfung",
    keywords: ["einstellung", "einstellungen", "konfiguration", "ki konfiguration", "ki modell", "modell", "anbieter", "langdock", "verbrauch", "standardrollen", "fristen", "fristenpruefung", "aufbewahrung", "loeschen", "archivieren", "profilreferenz", "zugang anlegen"],
    body: `Einstellungen (alle): eigenes Postfach, Status der Anbindungen, freigegebene Profilreferenzen, Hinweise zu Administration und Aufbewahrung.
Einstellungen enthalten außerdem Benachrichtigungen (E-Mail sofort/Tagesüberblick) und Abwesenheit mit Vertretung.
Verwaltung (Betriebsverwaltung): Zugänge anlegen und Rollen zuweisen, Protokoll; Teams und Leistungskatalog (auch Principals/CEO); KI-Konfiguration (Anbieter, Modelle je Aufgabe, Verbrauch der letzten 30 Tage, Nutzungsgrenze je Tag); Standardrollen-Katalog ergänzen; Fristenprüfung (Aufbewahrung von Personen, Quellen, Protokollen).
Einen Kunden löschst du in zwei Schritten: erst archivieren, dann endgültig löschen (Kunde → Löschen).`,
  },
  {
    id: "moco",
    title: "Moco-Anbindung: Startimport, Abgleich, Hinweise, Teams",
    where: "Mehr → Moco (CEO, Principal); Hinweise auch am Einsatz; Start → „Mein Team“ (Teamleiter)",
    keywords: ["moco", "import", "startimport", "pruefliste", "sync", "abgleich", "synchronisieren", "projektgruppe", "projektgruppen", "contract", "zuweisung", "webhook", "hinweis aus moco", "team", "teams", "teamleiter", "lead", "leads", "deal", "akquise", "lead push", "chance nach moco", "mein team", "aktivitaetsindex", "stundensatz", "einheit stunde"],
    body: `Moco führt Stammdaten: Kunden (Companies), Bereiche (Projektgruppen = Projekte), Projekte, Zuweisungen (Contracts), Personen und Teams. Der Accountmeister führt Vertrieb, Besetzung, Betreuung, EK und Vertragslage. Der Abgleich läuft nur Moco → Accountmeister und nie stillschweigend.
Startimport: Mehr → Moco → „Vorschau aus Moco laden“ erzeugt eine Prüfliste. Je Zeile steht ein Vorschlag (verknüpfen mit einem bestehenden Kunden/Projekt/Einsatz, neu anlegen, überspringen), den du änderst oder bestätigst. Verknüpfte Kunden und Projekte bekommen den Moco-Namen. BD und Principal setzt du je Projekt in der Prüfliste – Sales-Rollen kommen nie aus Moco (der Moco-Projektleiter wird ignoriert). Laufende Zuweisungen werden Einsätze im Status „aktiv“ (Start = Projektstart, Ende = Projektende, Moco-Stundensatz als VK in €/Stunde, EK leer). Freelancer (Moco-Team „Freelancer“) landen im Freelancer-Pool und bekommen Check-ins mit Kunde und Freelancer alle sechs Wochen; interne Einsätze bekommen keine automatischen Check-ins. Alle anderen Moco-Nutzer werden Zugänge mit Rolle Kontaktpate; Personen mit Moco-Rolle „Teamleiter“ werden Leitung ihres Teams.
Abgleich: einmal täglich ab 6 Uhr (Tagesabgleich; auf der Moco-Seite auch „Tagesabgleich jetzt“) und per Webhook (/api/moco/webhook). Der Tagesabgleich zieht Personen, Teams und Teamleitung nach (Teamwechsel in Moco = Teamwechsel hier; von Hand gesetzte Leitungen bleiben), übernimmt Eindeutiges selbst – neue Teams, Personen mit Moco-ID oder E-Mail, neue Zuweisungen an schon verknüpften Projekten als Einsatz – und liest die Stunden je Einsatz aus der Zeiterfassung (Vergleich mit den Timesheets). Unsicheres bleibt Hinweis bzw. Prüfliste. Abweichungen erscheinen als Hinweis am Einsatz und unter Mehr → Moco: Projektende geändert, Projekt beendet, Zuweisung inaktiv, Projekt in andere Gruppe verschoben, neues Projekt/neue Zuweisung (per Importlauf übernehmen), Nutzer in Moco deaktiviert. „Übernehmen“ führt die Änderung aus (z. B. Einsatz beendet, Check-ins entfallen), „Verwerfen“ lässt den Stand im Accountmeister. Neue Moco-Nutzer werden automatisch als Kontaktpate angelegt.
Mein Team: Teamleiter sehen auf der Startseite den Aktivitätsindex ihrer Teammitglieder (Beobachtungen, Aufgaben, Kontakte, Weeklys, Check-ins der letzten 28 Tage, Vergleich zur Vorperiode, zuletzt aktiv) – nur Zahlen, keine Inhalte; Kundensichtbarkeit bleibt unverändert.
Leads nach Moco: Unter Mehr → Moco → „Chancen als Leads nach Moco übertragen“ legst du offene Chancen (antizipiert bis Auswahl/Bestellung, zurückgestellt) einmalig als Lead in der Moco-Akquise an – mit Firma, Verantwortlicher/m als Lead-Inhaber, vorgeschlagener Phase (nach Status) und Rückverweis auf die Chance. Beträge werden nicht erfunden (0 €, in Moco nachtragen). Gibt es bei der Firma schon einen Lead gleichen Namens, wird nur verknüpft. Voraussetzung: Kunde ist mit einer Moco-Firma verknüpft (oder heißt gleich) und Verantwortliche/r bzw. du selbst hat einen Moco-Nutzer. Die Chance bleibt im Accountmeister führend; der Lead ist am Kopf der Chance verlinkt.
Einrichtung (Betrieb): MOCO_MODE=http, MOCO_SUBDOMAIN, MOCO_API_KEY (technischer Nutzer; schreibt in Moco nur Leads), MOCO_WEBHOOK_SECRET; Webhooks in Moco für Project, Company, User anlegen.`,
  },
  {
    id: "coach",
    title: "Rolle Coach (nur lesen)",
    where: "Verwaltung → Zugänge → Rolle „Coach (nur lesen)“",
    keywords: ["coach", "sales coach", "nur lesen", "lesezugriff", "lesend", "extern", "gast", "beobachter"],
    body: `Die Rolle Coach liest mit und ändert nichts. Kundenbezogen vergeben sieht der Coach nur diese Kunden (mit allen Projekten, Chancen, Einsätzen, Personen und Weeklys), arbeitsraumweit alle Kunden. Der Coach hat die Startsicht „Coach“ mit den Übersichten, „Meine BDs“ zum Durchgehen der Kunden je BD (ohne das Feld für Entscheidungen) und die Einsatzliste – aber keine Besetzungs-Pipeline, keinen Freelancer-Pool, keine Schnelleingabe, keine Verlängerung, keine Entscheidungen und keine Bearbeitung. Persönliche und gesperrte Quellen bleiben unsichtbar. Für Externe (z. B. Sales-Coach) vorher Vertraulichkeitsvereinbarung und Gastzugang in Microsoft Entra.
Zum Ausprobieren (z. B. der KI): einen Testkunden anlegen (fiktive Daten, Name mit „(Test)“) und dem Coach dort kundenbezogen BD und Principal geben. Dann kann er im Testkunden Projekte anlegen, Text einspielen, Vorschläge übernehmen und Chancen weiterschieben; auf den echten Kunden bleibt er Coach (nur lesen). Die Schnelleingabe auf Start bietet nur Projekte an, die man bearbeiten darf; Hinweise an BDs („Meine BDs“) gehen nur bei Kunden, für die man Principal ist.`,
  },
  {
    id: "personen-begriffe",
    title: "Personen beim Kunden: Bereich, Beziehungsstand, Kontaktweg",
    where: "Projekt → Personen & Zugang",
    keywords: ["bereich", "org unit", "abteilung", "unbekannt", "beziehungsstand", "im austausch", "aktiver austausch", "kontaktweg", "zugang", "buyingcenter", "person anlegen", "funktion"],
    body: `Bereich: die Organisationseinheit des Kunden, zu der eine Person gehört (Abteilung, Team, Programm – z. B. „ELBE Build & Deliver“). Bereiche sind je Kunde frei; beim Anlegen einer Person oder beim Setzen einer Funktion wählst du einen vorhandenen oder tippst einen neuen ein („… oder neuen Bereich eintippen“) – er wird am Kunden angelegt und steht danach allen zur Auswahl. „– unbekannt –“ heißt nur: noch nicht erfasst.
Beziehungsstand (je Person und Projekt, mit Halter auf Verve-Seite): Name/Funktion bekannt → Vorstellung angefragt → Vorgestellt → Im Austausch → Konkrete Zusammenarbeit; außerdem „Derzeit nicht aktiv“. Ab „Vorgestellt“ braucht ein Stand einen Beleg (Quelle). „Im aktiven Austausch“ im Health-Check zählt die Personen mit Stand „Im Austausch“ oder „Konkrete Zusammenarbeit“ – also die, mit denen tatsächlich gesprochen wird, nicht die nur bekannten Namen. Hängt alles an einer Person, ist die Position verwundbar.
Kontaktweg: ein geplanter Weg zu einer Zielperson, die wir noch nicht kennen – über welche belegte Beziehung (wer von uns kennt wen) soll die Vorstellung legitim zustande kommen. Ein Kontaktweg hat Zielperson, Vermittler, nächsten Schritt und Status (Entwurf, offen, erledigt) und trennt belegte, geplante und bloß hypothetische Verbindungen. Er ist kein Kanal (Telefon, Mail) – der steht an der einzelnen Aktion.`,
  },
  {
    id: "regeln",
    title: "Regeln, die das Tool durchsetzt",
    where: "überall",
    keywords: ["loeschen", "entfernen", "setup loeschen", "chance loeschen", "einsatz loeschen", "regel", "regeln", "warum", "geht nicht", "nicht moeglich", "fehler", "beleg", "nachweis", "version", "konflikt", "gleichzeitig"],
    body: `Löschen: Kunden werden archiviert und dann endgültig gelöscht (Kundenseite). Projekte, Chancen und Einsätze löschst du am Seitenende des jeweiligen Objekts („… endgültig löschen“) mit Begründung und Bestätigung – rekursiv mit allem, was daran hängt (Projekt: Chancen, Positionen, Einsätze, Beobachtungen, Aktionen, Weeklys, Quellen; Chance: Positionen, Kandidaturen, Einsätze, Angebote, Aufträge; Einsatz: Check-ins, Perioden, Betreuung, Kandidatur, leere Position, Auftrag). Beobachtungen, die nur auf eine gelöschte Chance verweisen, bleiben erhalten. Dürfen: zuständiger BD, Principal, CEO, Betriebsverwaltung (bei Chancen auch die verantwortliche Person).
Bestätigen, Vorstellen und Beauftragen sind eigene, bewusste Schritte; Belege und Nachweise sind optional (ohne Beleg steht „ohne Beleg“ dabei). KI-Ergebnisse sind immer Vorschläge; jede Karte braucht eine wörtliche Textstelle. Beendete Chancen werden nicht mehr geändert. Hat jemand anderes denselben Datensatz gerade gespeichert, meldet das Tool einen Konflikt – Seite neu laden und erneut speichern. Persönliche Notizen und vertrauliche Führungsnotizen bleiben privat.`,
  },
];

function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const STOP = new Set(["ich", "du", "wie", "was", "wo", "der", "die", "das", "den", "dem", "ein", "eine", "einen", "und", "oder", "ist", "sind", "kann", "man", "mich", "mir", "bei", "auf", "von", "mit", "zu", "zum", "zur", "fuer", "im", "in", "es", "nicht", "noch", "auch", "hier", "da", "dann", "wenn", "gibt", "habe", "hat", "bitte", "mal"]);

function wordMatch(q: string, k: string): boolean {
  if (q === k) return true;
  if (q.length < 6 || k.length < 6) return false;
  // grobe Stammform: „bestaetige“ ~ „bestaetigen“, „verlaengerungsregel“ ~ „verlaengerung“
  return k.startsWith(q.slice(0, Math.max(6, q.length - 2))) || q.startsWith(k.slice(0, Math.max(6, k.length - 2)));
}

/** Wie viele Abschnitte ein Suchbegriff hat – seltene Begriffe zählen mehr (einfaches IDF). */
const KEYWORD_SPREAD = (() => {
  const m = new Map<string, number>();
  for (const s of HELP_SECTIONS) for (const k of new Set(s.keywords)) m.set(k, (m.get(k) ?? 0) + 1);
  return m;
})();

/** Einfache Stichwortsuche: Treffer in Suchbegriffen zählen am meisten (seltene mehr), dann Titel, dann Text. */
export function searchHelp(query: string, limit = 3): { section: HelpSection; score: number }[] {
  const q = ` ${norm(query)} `;
  const words = norm(query).split(" ").filter((w) => w.length > 1 && !STOP.has(w));
  if (!words.length) return [];
  const scored = HELP_SECTIONS.map((section) => {
    let score = 0;
    for (const k of section.keywords) {
      const weight = 3 / (KEYWORD_SPREAD.get(k) ?? 1);
      if (k.includes(" ")) {
        if (q.includes(` ${k} `)) score += weight + 2;
      } else if (words.some((w) => wordMatch(w, k))) score += weight;
    }
    const titleWords = norm(section.title).split(" ");
    const bodyWords = new Set(norm(`${section.body} ${section.where}`).split(" "));
    for (const w of words) {
      if (titleWords.some((t) => wordMatch(w, t))) score += 1.5;
      else if (w.length > 4 && bodyWords.has(w)) score += 0.3;
    }
    return { section, score };
  });
  return scored.filter((s) => s.score >= 2.5).sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Erkennt Fragen zur Bedienung („wie kann ich…“, „wo finde ich…“, „warum geht … nicht“). */
export function looksLikeHowTo(text: string): boolean {
  const t = norm(text);
  return /\b(wie \w+ (ich|man|wir)\b|was (darf|kann|muss|soll) |wie (kann|komme|kriege|bekomme|mache|geht|funktioniert|stelle|lege|finde|setze|aendere|starte)|wo (finde|ist|sehe|stelle|kann)|was (bedeutet|heisst|ist|macht|passiert|zeigt)|warum (kann|geht|sehe|fehlt|ist)|wer darf|darf ich|kann ich|gibt es|welche (rechte|rolle|einstellung)|hilfe|handbuch|erklaer)/.test(t);
}

export function formatSection(s: HelpSection): string {
  return `## ${s.title}\nWo: ${s.where}\n${s.body}`;
}

/** Inhaltsverzeichnis – immer im Kontext, damit der Assistent weiß, was es gibt. */
export function helpIndex(): string {
  return HELP_SECTIONS.map((s) => `- ${s.title} (${s.where})`).join("\n");
}

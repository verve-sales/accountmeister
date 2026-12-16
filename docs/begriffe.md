# Begriffe im Accountmeister

Ein Wort je Sache (festgelegt in e138). Neue Oberflächentexte halten sich daran; die Hilfe „Begriffe“ erklärt dasselbe.

| Begriff | Bedeutung | Nicht mehr verwenden |
|---|---|---|
| Kunde | die Organisation; die Seite eines Kunden heißt „Kunde“ | Kundenakte, Account |
| Projekt | Arbeitszusammenhang beim Kunden (Team, Bereich, Vorhaben) | Setup, Zielsetup |
| Chance | mögliche Vermittlung im Projekt, antizipiert bis beauftragt; Adresse `/chancen/…` | Bedarf (als Objekt) |
| Position | ein Platz in einer Chance; Besetzung = der Bereich dafür | – |
| Einsatz | Person arbeitet für einen Kunden | Assignment, Assignmentmanager |
| Strang | verbindet Einsätze derselben Person beim selben Kunden | – |
| Angebot & Bestellung | einziger Weg vom Angebot zum Einsatz und nach Moco; Adresse `/angebot-bestellung` | Auftragseingang, Angebot/Auftrag |
| Vorgang | nur: ein Fall in Angebot & Bestellung (VG-…) | Vorgang für Aufgaben |
| Aufgabe | alles mit Frist und Verantwortlichem – beim Kunden oder intern; Adresse `/aufgaben/…` | Aktion, Vorgang |
| Vorschlag | KI- oder Regelvorschlag, wird erst durch Bestätigung wirksam | – |
| Nächster Schritt | Empfehlung des KI-Beraters | Zug, Züge |
| Health-Check | Einschätzung, wie sicher wir beim Kunden sitzen | Ampel (als Name) |
| Stufen der Chance | Antizipiert · In Klärung · Bestätigt · Profil/Angebot vorgestellt · Auswahl/Bestellung · Beauftragt | konvertiert, im Angebot |

Rollen: BD, Principal (je Kunde eine Kundenverantwortung: Principal oder Account Lead), Kontaktpate, Teamleitung,
Sales Operations, Backoffice, Geschäftsführung.

Interne Bezeichner im Code (z. B. `setups`, `workItems`, `actions`, `orderCases`) bleiben unverändert.

## Farben (e139)

Eine Skala für alle Seiten: **Rot** = jetzt handeln (gefährdet, überfällig, unter 70 % des Ziels, Einsatz endet in
höchstens 4 Wochen ohne Klärung). **Gelb/Orange** = im Blick behalten oder fehlende Angabe (wackelig, Ende in 8 Wochen
offen, ab 70 % des Ziels, fehlende Bestellnummer oder fehlender Vertrag). **Grün** = erreicht bzw. nichts offen.
Wo eine Farbe nicht selbsterklärend ist, steht die Legende daneben. Die Farbe der Kundenrunde ist nicht der Health-Check;
beide stehen benannt nebeneinander.

## Kennzahlen – je Zahl eine Definition (e141)

| Zahl | Bedeutung | Liste dahinter |
|---|---|---|
| läuft aus | laufender Einsatz, dessen Ende im Auslauf-Fenster liegt – gleichgültig, wie weit die Verlängerung ist | Start der Geschäftsführung „Laufen aus“, Einsätze |
| ohne Entscheidung | Teilmenge von „läuft aus“: Verlängerung weder bestätigt noch abgelehnt | dieselbe Liste, Spalte Verlängerung |
| Verlängerung anzustoßen | Verlängerung steht auf „zu klären“ – noch niemand hat sie begonnen | Vertragsbüro „anzustoßen“, Einsätze |
| Verlängerungen offen | anzustoßen plus zu entscheiden (angestoßen, Antwort fehlt) | Start „Verlängerungen offen“ |
| überfällige Aufgaben und Check-ins | Aufgaben mit Fälligkeit vor heute plus Check-ins, die fällig oder angefragt und nicht erledigt sind, je zuständiger Person | Start „Team“ |
| Freelancer-Check-in überfällig | je Einsatz der älteste überfällige Check-in der Freelancer-Seite – auch wenn ein Kunden-Check-in früher fällig ist | Check-ins |
| Pipeline gewichtet | Satz × 18 Plantage × Gewicht der Stufe; Chancen, deren Einsatz schon läuft, zählen nicht mit (sie stehen im laufenden Umsatz) | Pipeline, BDs im Vergleich, Start der Geschäftsführung |

Regel: Dieselbe Zahl trägt überall dieselbe Bezeichnung und führt per Klick zu ihrer Liste. Fristen stehen als Datum, nicht als „in N Tagen“ in gespeicherten Texten – die werden sonst mit jedem Tag falsch.

## Wer macht was: Sales Operations und Backoffice (e145)

| Schritt | Zuständig |
|---|---|
| Aufgaben aus dem Vertrieb, Angebot, Bestellung, Vertragsunterlagen, Freelancer-Vertrag | Sales Operations |
| Einsatz und Projekt in Moco anlegen, Bestellnummer nachtragen | Sales Operations |
| Verlängerung umsetzen (Angebot, Bestellung, Laufzeit in Moco) | Sales Operations |
| „Nicht im Gleichlauf“ und „In Moco nachzuziehen“ | Sales Operations (Alarm nach 2 Arbeitstagen, GF nach 5) |
| Timesheets einsammeln und prüfen | Backoffice |
| Kundenrechnung vorbereiten | Backoffice |
| Freelancer-Rechnung prüfen, zur Auszahlung an die Geschäftsführung | Backoffice (noch nicht im Accountmeister) |

Beide Teams sehen Einkaufssätze. Zwei Teams, zwei Eingänge im Menü.

## Ein Ort je Aufgabe (e147)

- **Verlängerungen:** Die eine Liste ist Einsätze › Verlängerungen (Ansprechpartner, wer spricht an, Beschaffungsweg, Frist, Unterlagen, Anstoßen und Entscheiden). Start, Sales-Ops-Sicht und Einsatzliste zählen dieselben Fälle und verweisen dorthin.
- **Team-Eingang:** ein Menüpunkt für alle Teams, in denen ich Mitglied bin (Meine Arbeit › Aufgaben im Team › Team-Eingang).
- **Importe:** der bisherige Menüpunkt „Eingang“ – Mails, Notizen und Protokolle auswerten lassen.
- **Aufgabe:** zeigt unter „Wo die Arbeit liegt“ die laufenden Einsätze des Kunden und die passenden Arbeitsorte.
- **Umsatz laufend:** nur gestartete Einsätze; geplante stehen daneben.
- **Freelancer (e148):** eigener Menüpunkt unter Einsätze (bisher „Freelancer-Pool“ unter Pipeline). Die Liste zeigt je Person Einsatz, frei ab, Einkaufssatz, Vertrag und Vollständigkeit; das Profil dieselbe Checkliste „Für Vertrag und Abrechnung“.
- **Angebot (e149):** kein eigenes zweites Objekt – das Angebot ist der Vorgang im Stand „Angebot versendet“. Erfassen per Upload oder ohne Dokument (beim Vermittler oder direkt beim Kunden), auch aus Chance und Einsatz heraus mit Vorbelegung. Die Sicht „Angebote ohne Antwort“ zeigt das Alter; ab 14 Tagen „nachfassen“. Die Kette „Wo der Vorgang steht“ erscheint auch an Chance und Einsatz.
- **Sales-Ops-Arbeitsplatz (e150):** Für Sales Operations ist der Start die Sales-Ops-Sicht (vier Kennzahlen, alles Weitere als Zeile darunter); der eigene Menüpunkt entfällt für sie. Aufgaben ans Team stehen als „Zu übernehmen“ oben auf Start und Meine Arbeit – kein eigener Team-Eingang im Menü, kein Team-Reiter.
- **Moco-Import und Abgleich:** dürfen Geschäftsführung, Principal und Sales Operations anstoßen.
- **Fehlende Timesheets erinnern:** Knopf auf der Monatstafel; Interne direkt, bei Freelancern der BD des Einsatzes, höchstens einmal am Tag je Einsatz.
- **Auswertung (e151):** Steuerung › Auswertung – Umsatz und Marge je Kunde, auslaufender Umsatz je Monat, Auslastung der Internen. Nur für die Geschäftsführung; alle anderen bekommen „nicht gefunden“, jeder Aufruf wird protokolliert. Marge = Verkauf − Einkauf je Monat nach den Regeln des Planumsatzes, nur Freelancer-Einsätze mit Einkaufssatz.
- **Prüfen und bestätigen (e151):** bei einer Sammelbestellung erst die Weiche (Sammelbestellung oder ein einzelner Vorgang), dann nur ein Formular; rechts der gelesene Text des Dokuments mit markierten Fundstellen.
- **Einsatzseite (e152):** direkt unter dem Kopf steht eine Leiste „Als Nächstes“ – die Entscheidung zur Verlängerung, dann die offenen Punkte (überfällige zuerst), sonst der nächste Schritt aus der Kette. Die Kette „Angebot und Bestellung“ und der Strang stehen im Reiter Überblick.

## Kennzahlen aus einer Quelle (e153)

Maßgeblich ist `src/modules/kennzahlen/regeln.ts`. Die Bezeichnungen dort sind die einzigen in der Oberfläche:
Einsätze, laufend und geplant · Einsätze, gestartet · Ende überschritten · enden in 8 Wochen · enden in 8 Wochen ohne
Entscheidung · Verlängerung anzustoßen · Verlängerung zu entscheiden · Verlängerungen offen (= anzustoßen + zu
entscheiden) · Einsätze ohne Verlängerungs-Ansprechpartner · Einsätze mit offenen Unterlagen · Einsätze ohne
Bestellnummer · Einsätze ohne unterschriebenen Freelancer-Vertrag.

- **Abgleich mit Moco:** ein Menüpunkt mit drei Reitern – Nicht im Gleichlauf, In Moco nachzuziehen, Import und Verbindung.
- **Spanne/Marge:** nur für die Geschäftsführung (Auswertung und Spalte „Spanne“ in den Konditionen).
- **Verlängerung bestätigen:** BD, Principal, Geschäftsführung, Sales Operations und Backoffice (steht jetzt auch auf der Rechteseite).

## Chancen, Pipeline, Health-Check, Timesheets aus je einer Quelle (e154)

- **Chancen und Pipeline** (`src/modules/kennzahlen/chancen.ts`): offen = antizipiert, in Klärung, bestätigt, Profil/Angebot vorgestellt, Auswahl/Bestellung. Zurückgestellte, beauftragte und beendete Chancen sind nicht offen. In der Pipeline zählt eine offene Chance nur, solange ihr Einsatz nicht läuft. Monatswert = Tagessatz × Köpfe × 18 (Plantage, e180); gewichtet mit 10/25/50/70/90 % je Stufe.
- **Health-Check** (`src/modules/kennzahlen/health.ts`): ab 70 sattelfest, ab 45 wackelig, darunter gefährdet – überall dieselben Schwellen (Kurzansicht bisher 65, KI-Vorschläge bisher 60).
- **Timesheets:** Die Zähler der Filter kommen aus derselben Funktion, die die Monatstafel filtert; „abrechnen“ zählt einen Einsatz einmal.

- **Planumsatz und Ist-Umsatz (e180)** (`src/modules/kennzahlen/planumsatz.ts`): Planumsatz je Einsatz und Monat = Satz je Tag × Plantage. Plantage: 18 je Monat, anteilig nach vereinbartem Umfang (Tage je Woche ÷ 5, Stunden je Woche ÷ 40, Prozent ÷ 100); ein Kontingent („Tage gesamt“) begrenzt auf den Rest nach den Timesheets bis zum Vormonat; pausiert = 0; je Person zusammen höchstens 18 (anteilig gekürzt). Ist-Umsatz eines Monats = Stunden der Timesheets × Verkaufssatz je Stunde; bestätigte zählen, alle anderen stehen als „vorläufig“. Kachel „Planumsatz je Monat“ (Start der Geschäftsführung, Sales-Ops-Sicht), Ausblick und Auswertung nutzen dieselbe Funktion.

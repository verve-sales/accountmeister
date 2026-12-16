# Credits und Credit-Projekte (Stand e184)

**Rechnung.** 1 Credit = 1 Tag = 8 Stunden = 100 € Budget (Stundensatz 12,50 € an der Person im Moco-Projekt).
Fakturatage (Stunden auf Kundenprojekten ÷ 8) zählen wie bisher. Ziel 180 = 100 %.

**Anzeige.** Das laufende Jahr; im Januar zusätzlich die Gesamtsicht des Vorjahres (Startseite, Timesheets, Credits,
„Mein Team“). Im Januar lädt der Abgleich das Vorjahr mit, damit nachgebuchte Dezember-Stunden ankommen.

**Pitches (`src/modules/credits`).** Jede Person pitcht unter „Credits“ ein internes Projekt: Name, Beschreibung,
Mehrwert, Aufwand in Tagen, Fertig-Kriterium, „geplant fertig bis“. Projekte laufen längstens bis 31.12.; was länger
dauert, wird im Januar neu gepitcht.

| Rolle | sieht | darf |
| --- | --- | --- |
| Person | eigene Pitches | anlegen, bis zur Entscheidung ändern, zurückziehen, fertig melden |
| Teamleitung (Linienteam) | eingereichte Pitches ihrer Mitglieder | lesen |
| Credit-Pate | alle eingereichten Pitches | bis 5 Credits freigeben, in Moco anlegen, abnehmen |
| Geschäftsführung | alle eingereichten Pitches | unbegrenzt; legt den Paten fest |

Der Credit-Pate ist die Rolle „Credit-Pate“ unter Einrichtung › Verwaltung › Zugänge und Rollen. Nur die Geschäftsführung vergibt sie, nur
arbeitsraumweit und nur an eine Teamleitung; sie wirkt nur, solange die Person ein Linienteam leitet. Niemand entscheidet über den eigenen Pitch.
Sind mehr als 5 Credits beantragt, entscheidet über den Pitch nur die Geschäftsführung – auch wenn sie weniger freigibt.
Alle Rechte stehen in `credits/pitches.ts` (`relationTo`, `mayDecide`).

**Moco.** Nach der Freigabe legt ein Knopf das Projekt an: „[Credit] Name“, Kunde = eigene Firma, im Team nur die
Person, 12,50 €/Std., Budget an Person und Projekt = Credits × 100 €, Ende 31.12. Nur mit `MOCO_WRITE=on`. Bisher nur
gegen Testdaten geprüft, nicht gegen das echte Moco.

**Zählen.** Ab 2027 zählt ein internes Projekt nur mit Pitch und erst nach der Abnahme: das Kleinste aus gebuchten
Tagen, Deckel und abgenommener Zahl, im Jahr der Buchung. Teilabnahme zum Jahresende möglich; Abnahme bis 31.1. des
Folgejahres. Für 2026 zählen bestehende „[Credit]“-Projekte wie bisher.

**Nicht überbuchen.** Moco sperrt nicht von sich aus. Der Tageslauf (`runCreditGuard`) meldet ab 80 % der Person den
Rest, setzt bei 100 % die Zuordnung in Moco inaktiv und sperrt nach der Abnahme sowie nach Ablauf der Abnahmefrist
(31.1.); bis dahin lassen sich Dezember-Stunden nachbuchen. Stunden außerhalb des Projektjahres zählen nie. Zwischen zwei
Läufen kann bis zu einem Tag zu viel gebucht werden – diese Stunden zählen nicht.

**Erinnerungen.** Der Accountmeister stellt keine Termine in Kalender. Er erinnert als Benachrichtigung: nach dem
Einreichen an die Abstimmung eines Vorstellungstermins, zur Halbzeit (Mitte zwischen Freigabe und „geplant fertig bis“,
ab 14 Tagen Laufzeit) an einen Austausch zum Stand, am Zieltag an Fertigmeldung und Abnahme, Anfang Dezember an offene
Projekte.

**Teamleitung** ist überall dieselbe Regel (`identity/line.ts`): Leitung eines aktiven Linienteams – Kompetenzen,
Ratecard, Umsatz und Credits in „Mein Team“, Credit-Pitches.

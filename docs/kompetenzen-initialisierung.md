# Kompetenzen: Initialisierung im Accountmeister (e172)

Konzept mit Red-Team-Prüfung: Claude-Doc „Konzept: Kompetenzen – Initialisierung im Accountmeister“ (13.12.2026).
Diese Datei hält fest, was gebaut ist, wie es eingeschaltet wird und was später weg kann.

## Was gebaut ist

| Teil | Wo | Schalter |
| --- | --- | --- |
| CV-Upload, Zuordnung, Vorschau, Vorschläge (höchstens Stufe 2) | `skills/cv.ts` (reine Rechnung), `skills/cvimport.ts`, `/kompetenzen/cv/[id]`, Karte an der Person | keiner – wirkt sofort |
| KI-Dienst liest mit (e174): leitet aus der belegten Erfahrung Katalogeinträge ab, auch Core-Fähigkeiten; liest Dateien unbekannter Form. Kontaktdaten gehen nicht mit, jede Ableitung braucht eine wörtliche Textstelle, höchstens Stufe 2 | `cvread/service.ts` (Annahmestelle), `ai/prompts` (`CV_READ_SYSTEM`), Prüfung in `skills/cv.ts` (`groundCv`) | wirkt, sobald `AI_PROVIDER` eingeschaltet ist; Modell je Aufgabe unter Verwaltung → KI („CV-Datei lesen und Skills ableiten“) |
| Begriffe ohne Katalogeintrag (zuordnen, Katalogwunsch, Stichwort; Liste ab drei Personen; Nachziehen) | `skills/terms.ts`, `/kompetenzen/begriffe` | keiner |
| Selbsteinschätzung im Accountmeister | `skills/self.ts`, `/kompetenzen/einschaetzung` | `ACADEMY_SELF_SOURCE=accountmeister` (Standard `academy`) |
| Personendaten an die Academy (Abruf `PUT /persons/{oid}`) | `skills/academy.ts` | `ACADEMY_PERSON_SYNC=on` **und** `ACADEMY_EMAIL_DOMAINS` gesetzt (Standard aus) |
| Selbsteinschätzungen an die Academy (`PUT /persons/{oid}/assessments`), Abruf nimmt nur noch Kursbelege | `skills/academy.ts` | `ACADEMY_SELF_SOURCE=accountmeister` |
| Vollabgleich vor dem Stichtag | Reiter „Austausch Academy“ | – |
| Teilnahme an der Academy und Academy-Rolle je Person | Karte an der Person (nur Geschäftsführung) | – |
| Datenschutzinformation bestätigen (e173): vor der ersten Nutzung des Bereichs; ohne sie keine Selbsteinschätzung und keine Meldung an die Academy | `skills/privacy.ts`, `kompetenzen/layout.tsx`, `/kompetenzen/datenschutz` | keiner – gilt sofort für alle |
| Mail folgt bei der Anmeldung dem Identitätsanbieter | `identity/oidc.ts` | keiner – eigene Änderung, gilt immer |

Mit den Standardschaltern ändert sich am Austausch mit der Academy nichts: Es gehen weder Namen noch Mailadressen
hinaus, und die Selbsteinschätzung kommt weiter aus der Academy. Die Schalter legt die Geschäftsführung auf dem Server um.

## Reihenfolge beim Einschalten

1. `ACADEMY_EMAIL_DOMAINS=verveconsulting.de,verveconsulting.ai` setzen, je Person prüfen, wer teilnimmt.
2. `ACADEMY_PERSON_SYNC=on`, sobald die Academy den Personenaufruf live hat. Der nächste Versand meldet alle Teilnehmenden.
3. Nur falls die Selbsteinschätzung in den Accountmeister zieht: Vollabgleich ohne Abweichung, dann am vereinbarten
   Stichtag `ACADEMY_SELF_SOURCE=accountmeister`. Der Schalter kennt nur diese Richtung – ein Zurückschalten würde hier
   abgegebene Einschätzungen beim nächsten Abruf durch den Stand der Academy ersetzen.

## Entschieden am 13.12.2026

- Die Selbsteinschätzung zieht in den Accountmeister um; die Academy schließt ihre Eingabe sofort (live gab es keine).
  Die Academy bekommt keinen CV-Import; CVs werden nur hier eingelesen.
- Die Entra-Kennung bleibt der Schlüssel. Nachschlagen bei Microsoft entfällt: Die Person meldet sich für die
  Einschätzung ohnehin zuerst hier an (Onboarding: erst Accountmeister, dann Academy).
- Löschfrist in der Academy: sechs Wochen nach dem Austritt. Die Beschäftigten bestätigen eine digitale
  Datenschutzinformation vor der Nutzung (e173). Der Text steht in `skills/privacy.ts`; ändert er sich, steigt
  `PRIVACY_VERSION`, und alle bestätigen vor der nächsten Nutzung neu. Eine laufende Übermittlung an die Academy hält
  eine neue Fassung nicht an.

## Entschieden am 14.12.2026

- Der KI-Dienst (Langdock) liest beim CV-Upload mit und soll herausholen, was die Erfahrung hergibt – höchstens auf
  Junior-Niveau (Stufe 2), weil ohnehin die Teamleitung sieht und die Person entscheidet. Damit gilt die frühere
  Aussage „kein CV-Inhalt an einen KI-Dienst“ nicht mehr; die Datenschutzinformation nennt den KI-Dienst (Fassung
  2026-12.2, alle bestätigen neu). An die Academy geht weiterhin kein CV-Inhalt.
- Zwei Dateiformen liest die Regel ohne KI: „CV Version 1.0“ und „Master-JSON“ (für eine Ausschreibung aufbereiteter
  CV; gebunden wird an `berater_id`, die Kontaktmail der Datei wird nicht gelesen).

## e175: Trefferquote

Der erste echte Upload traf unter zehn Prozent. Drei Ursachen, alle behoben:
- Die Antwort des KI-Dienstes wurde von der Ausgabegrenze der Aufgabeneinstellung (4000) mitten im JSON abgeschnitten
  und war damit unbrauchbar – der Upload lief still nach Regel weiter. Jetzt gilt mindestens 12000, und der Grund eines
  Ausfalls steht in der Rückmeldung.
- Der direkte Treffer verlangte den genauen Katalognamen. Jetzt zählen auch der Werkzeugname vor dem Doppelpunkt
  („Jira“ → „Jira: Vorgänge pflegen“), der Begriff ohne Herstellernamen und ohne Zertifikatsstufe oder Versionsnummer
  („Microsoft Excel“, „PRINCE2 Foundation“, „Python 3“).
- Übliche Schreibweisen mussten von Hand geladen werden. Jetzt gelten sie von selbst (`standard-terms.ts`); der Knopf
  ist entfallen. Eine Entscheidung der Geschäftsführung zu einem Begriff geht immer vor.
Dazu ordnet der KI-Dienst jeden Begriff, den die Regel nicht kennt, dem passenden Katalogeintrag zu (Teil C des
Prompts). Die Teamleitung sieht das in der Vorschau; bei der Übernahme geht die Zuordnung der Geschäftsführung als
Vorschlag für die Tabelle zu – so lernt die Tabelle mit.
Was bleibt, ist der Katalog: Er führt nur Deutsch und Englisch und keine Fachgebiete außerhalb der IT-Beratung.

## Offen

- Der CV-Upload durch die Teamleitung ist auch möglich, bevor die Person die Datenschutzinformation bestätigt hat
  (so kann vor dem ersten Arbeitstag vorbereitet werden). Soll er erst danach gehen, ist das eine Zeile in `uploadCv`.
- Was mit den Kompetenzdaten im Accountmeister nach einem Austritt geschieht, ist nicht festgelegt; die sechs Wochen
  gelten für die Academy.
- Vorgang für Wiedereintritt mit neuem Microsoft-Konto – nicht gebaut; die Academy antwortet mit 409, der Fall steht
  unter „braucht Klärung“.
- Kennzeichnung der Teams als fachliche Linie – seit e183 gebaut: Teams aus Moco sind Linie, andere nicht; die Geschäftsführung ändert das unter Kompetenzen › Personen › Linienteams. Nur die Leitung eines Linienteams gilt im Bereich Kompetenzen als Teamleitung.

## Architektur

- **Eine Wahrheit:** Wer was darf, steht nur in `skills/policy.ts`. Die Zuordnung Begriff → Katalog steht nur in
  `cv.ts` (`matchTerm`); Vorschau, Übernahme, Nachziehen und die Begriffsliste rechnen alle damit. Ob sich Personendaten
  geändert haben, entscheidet ein Vergleich mit dem zuletzt angekommenen Stand (`markChangedPersons`) – es gibt keine
  einzelnen Auslöser an Deaktivieren, Umbenennen oder Import, die man vergessen könnte.
- **Abhängigkeiten:** Der Bereich hängt weiter nur an Identität, Audit, Fehlern, Konfiguration und Datenbank. Die
  Benachrichtigung der Person schicken Aktion und Tageslauf, nicht der Bereich selbst.
- **KI-Dienst nur an einer Stelle:** Der Bereich Kompetenzen kennt den KI-Baustein nicht. `cvread/service.ts`
  verbindet beide: erst das Recht, dann die Datei ohne Kontaktdaten an den KI-Dienst, dann die Prüfung jeder Angabe an
  der Datei. Gespeichert wird kein Text des KI-Dienstes und kein Beleg-Zitat – nur Eintrag, Stufe und Zahlen.
- **Keine Stufe von außen:** Upload, Vorschau und Übernahme nehmen keine Stufe entgegen; einschätzen kann nur die
  Person selbst (die Dienste nehmen keine fremde Person an). Beides prüfen Architekturtests in `tests/e172.test.ts`.

## Kann Altes weg?

- **Jetzt:** nichts. Alles Bisherige wird mit den Standardschaltern noch gebraucht.
- **Wenn die Selbsteinschätzung in der Academy bleibt:** `skills/self.ts`, die Seite „Meine Einschätzung“, Abruf 7
  (`putAssessments`, `buildAssessments`), `reconcileSelf` mit Knopf, der Schalter `ACADEMY_SELF_SOURCE` samt
  `selfInAccountmeister`, `courseOnly` in `toRows`, und in `skill_cv_suggestions` der Status der Entscheidung (die
  Person entscheidet dann in der Academy).
- **Wenn sie umzieht, nach dem Stichtag:** der Schalter `ACADEMY_SELF_SOURCE` samt den `source`-Parametern, der
  SELF-Zweig und die Rücknahme-Logik in `toRows`/`pullAssessments`, `reconcileSelf`, die Textvarianten „in der Academy“.
- **Sobald die Academy den Personenaufruf fest anbietet:** der Schalter `ACADEMY_PERSON_SYNC`.

## Skillprofile an die Academy (e183, Abruf 8)

Hinter dem Schalter `ACADEMY_PROFILE_SYNC` (Standard `off`). Eingeschaltet schickt der Accountmeister die vollständige
Liste der freigegebenen Profile per `PUT /api/v1/profiles`:

```json
{ "profiles": [ { "id": "VP-0001", "version": 2, "name": "…", "description": "…", "requirements": [ { "entry": "VK-0027", "level": 3 }, { "entry": "VK-0119", "level": "B2" } ] } ] }
```

Gesendet wird im Tageslauf nur nach einer Änderung (Prüfsumme), von Hand über „Ausstehendes senden“ immer. Keine
Personendaten. Erst einschalten, wenn die Academy den Abruf anbietet – sonst meldet jeder Lauf einen Fehler.

# Kompetenzen: Initialisierung im Accountmeister (e172)

Konzept mit Red-Team-Prüfung: Claude-Doc „Konzept: Kompetenzen – Initialisierung im Accountmeister“ (13.12.2026).
Diese Datei hält fest, was gebaut ist, wie es eingeschaltet wird und was später weg kann.

## Was gebaut ist

| Teil | Wo | Schalter |
| --- | --- | --- |
| CV-Upload, Zuordnung, Vorschau, Vorschläge (höchstens Stufe 2) | `skills/cv.ts` (reine Rechnung), `skills/cvimport.ts`, `/kompetenzen/cv/[id]`, Karte an der Person | keiner – wirkt sofort |
| Begriffe ohne Katalogeintrag (zuordnen, Katalogwunsch, Stichwort; Liste ab drei Personen; Nachziehen) | `skills/terms.ts`, `/kompetenzen/begriffe` | keiner |
| Selbsteinschätzung im Accountmeister | `skills/self.ts`, `/kompetenzen/einschaetzung` | `ACADEMY_SELF_SOURCE=accountmeister` (Standard `academy`) |
| Personendaten an die Academy (Abruf `PUT /persons/{oid}`) | `skills/academy.ts` | `ACADEMY_PERSON_SYNC=on` **und** `ACADEMY_EMAIL_DOMAINS` gesetzt (Standard aus) |
| Selbsteinschätzungen an die Academy (`PUT /persons/{oid}/assessments`), Abruf nimmt nur noch Kursbelege | `skills/academy.ts` | `ACADEMY_SELF_SOURCE=accountmeister` |
| Vollabgleich vor dem Stichtag | Reiter „Austausch Academy“ | – |
| Teilnahme an der Academy und Academy-Rolle je Person | Karte an der Person (nur Geschäftsführung) | – |
| Mail folgt bei der Anmeldung dem Identitätsanbieter | `identity/oidc.ts` | keiner – eigene Änderung, gilt immer |

Mit den Standardschaltern ändert sich am Austausch mit der Academy nichts: Es gehen weder Namen noch Mailadressen
hinaus, und die Selbsteinschätzung kommt weiter aus der Academy. Die Schalter legt die Geschäftsführung auf dem Server um.

## Reihenfolge beim Einschalten

1. `ACADEMY_EMAIL_DOMAINS=verveconsulting.de,verveconsulting.ai` setzen, je Person prüfen, wer teilnimmt.
2. `ACADEMY_PERSON_SYNC=on`, sobald die Academy den Personenaufruf live hat. Der nächste Versand meldet alle Teilnehmenden.
3. Nur falls die Selbsteinschätzung in den Accountmeister zieht: Vollabgleich ohne Abweichung, dann am vereinbarten
   Stichtag `ACADEMY_SELF_SOURCE=accountmeister`. Der Schalter kennt nur diese Richtung – ein Zurückschalten würde hier
   abgegebene Einschätzungen beim nächsten Abruf durch den Stand der Academy ersetzen.

## Offen (Stand 13.12.2026)

- **Wo die Selbsteinschätzung liegt.** Das Academy-Team empfiehlt, sie in der Academy zu lassen und die CV-Vorschläge
  über ihren Abruf `PUT /persons/{oid}/suggestions` zu schicken. Dann entfallen Stichtag, Vollabgleich und der Bereich
  „Meine Einschätzung“; dazu käme ein Versand der Vorschläge. Entscheidet die Geschäftsführung.
- Nachschlagen der Entra-Kennung neuer Personen bei Microsoft (braucht die Freigabe im Entra-Admin) – nicht gebaut.
  Bis dahin wartet eine Person, bis sie sich einmal angemeldet hat.
- Vorgang für Wiedereintritt mit neuem Microsoft-Konto – nicht gebaut; die Academy antwortet mit 409, der Fall steht
  unter „braucht Klärung“.
- Kennzeichnung der Teams als fachliche Linie – nicht gebaut; als Teamleitung zählt wie bisher jede Leitung außer
  Sales Operations.
- Datenschutz (Information der Beschäftigten, Zweck des CV, Löschfrist nach Austritt) – vor dem Einschalten klären.

## Architektur

- **Eine Wahrheit:** Wer was darf, steht nur in `skills/policy.ts`. Die Zuordnung Begriff → Katalog steht nur in
  `cv.ts` (`matchTerm`); Vorschau, Übernahme, Nachziehen und die Begriffsliste rechnen alle damit. Ob sich Personendaten
  geändert haben, entscheidet ein Vergleich mit dem zuletzt angekommenen Stand (`markChangedPersons`) – es gibt keine
  einzelnen Auslöser an Deaktivieren, Umbenennen oder Import, die man vergessen könnte.
- **Abhängigkeiten:** Der Bereich hängt weiter nur an Identität, Audit, Fehlern, Konfiguration und Datenbank. Die
  Benachrichtigung der Person schicken Aktion und Tageslauf, nicht der Bereich selbst.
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

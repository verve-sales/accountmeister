# Arbeitsweise je Stand

Gilt für jeden ausgelieferten Stand des Accountmeisters (Vorgabe der Geschäftsführung, Dezember 2026). Nach der
eigentlichen Umsetzung und vor der Auslieferung laufen drei Zusatzdurchläufe. Was sie ergeben, steht im Lieferbericht.

## 1. Gesamtstruktur und Architektur

- Hält der Stand die Modulgrenzen ein (Seiten sprechen mit Diensten, nicht mit der Datenbank; Rechte an einer Stelle)?
- Ist Neues dort gebaut, wo es fachlich hingehört, oder neben etwas, das dasselbe schon tut?
- Gibt es Lesewege mit Nebenwirkungen, doppelte Rechteprüfungen, Zustände an zwei Stellen?

## 2. Eine Wahrheit

- Führt jetzt mehr als ein Weg zu demselben Ergebnis (Einsatz, Moco-Projekt, Aufgabe, Hinweis)?
- Liegt dieselbe Angabe an zwei Stellen, die auseinanderlaufen können?
- Hat der Stand ein älteres Feature überflüssig gemacht? Dann: stilllegen oder entfernen, nicht daneben stehen lassen.
- Unerreichbarer Code des abgelösten Wegs wird im selben Stand entfernt.
- Accountmeister und Moco müssen übereinstimmen: alle Einsätze stehen in Moco; jede Abweichung gehört in die Liste
  „Nicht im Gleichlauf“.

Funktionen werden nur nach ausdrücklicher Rücksprache hinzugefügt oder weggenommen. Der Durchlauf liefert sonst
Vorschläge.

## 3. Produktverbesserung (Blindprüfung)

Ein bis zwei Runden je Stand: Ein ungebriefter Subagent in der Rolle eines Senior Product Designers und UX-Experten für
hochwertige B2B-SaaS-Produkte geht alle Seiten und Unterseiten durch – aus Sicht der Geschäftsleitung, eines Principals
und eines BD-Managers – und trägt Verbesserungsvorschläge priorisiert zusammen. Grundregel: Es gehen keine Informationen
und keine Funktionen verloren.

Zu bewerten, jeweils 1 bis 10 und mit Empfehlungen gestützt: Intuitivität, visuelle Qualität, visuelle Hierarchie,
Informationsarchitektur, Entscheidungsunterstützung, Designkonsistenz, Nutzungsmotivation, Interaktionsqualität,
Informationsdichte. Maßstab: 5 zweckmäßiges internes Business-Tool, 7 professionelles SaaS-Produkt, 9 führendes
SaaS-Produkt, 10 nachweisliche Referenzqualität.

Kernfrage: „Wenn diese Anwendung als eigenes kommerzielles SaaS-Produkt verkauft werden müsste, welche konzeptionellen,
visuellen und interaktiven Defizite würden einem erfolgreichen Vertrieb des Produkts im Wege stehen?“

Umgesetzt werden aus den Vorschlägen nur funktional gleiche Umordnungen und optische Aufwertungen. Die Prüfung läuft
ausschließlich mit fiktiven Daten der Entwicklungsdatenbank.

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

## Stand e141 (Kennzahl-Widersprüche)

Blindprüfung: 5,9 gesamt (GF 5,9 · Principal 5,8 · BD 6,1), vorher 5,3. Offen aus der Prüfung, für die nächste Runde:
Kundenrunde-Farbe und Health-Check sind zwei Maße mit denselben Farben; Arbeitsvorrat auf dem BD-Start dreifach gezählt
(Zu erledigen, Wochenplan, Glocke); gleiches Startgerüst für alle Rollen; eine Hauptaktion je Detailseite.
Architektur-Durchlauf: Die Statusliste „laufender Einsatz“ steht wörtlich in 24 Dateien – in eine gemeinsame Konstante ziehen.

## Stand e144 (Blindprüfung Sales Operations)

Blindprüfung aus Sicht Sales Operations: 4,7 gesamt (Usecases: Aufgaben annehmen 3, Angebote 4, Bestellungen 5,
Freelancer 3, Verlängerungen 5, Sonstiges 5). Umgesetzt: Liste „Zu übernehmen“ auf Start und Meine Arbeit, Team im Menü
auch über die Rolle, Team-Eingang zählt an der Glocke, Gleichlauf zeigt Entscheiden nur, wo die Rolle es darf,
„anzustoßen“ überall aus den Verlängerungskarten. Offen, als Entwurf vorzulegen: Vorgangsformular (vorbelegen, gliedern),
Kette über die Systeme auf der Vorgangsseite, Verlängerungstafel, eine Einsatzliste mit Sichten, Freelancer-Bereich.

## Eine Quelle je Kennzahl (e153) – Grundregel der Architektur

Jede Einsatz-Kennzahl ist genau einmal definiert: `src/modules/kennzahlen/regeln.ts` (Bedeutung und Bezeichnung) und
`src/modules/kennzahlen/einsaetze.ts` (Zahlen und Einsatz-IDs je Person). Seiten und Module rechnen nicht selbst – sie
rufen `einsatzKennzahlen(actor)` oder die Regeln auf und nehmen die Bezeichnung aus `KENNZAHL_LABEL`.
`tests/kennzahlen.test.ts` vergleicht Start/Sales-Ops-Sicht, Einsatzliste, Zeitleiste, Verlängerungen und Freelancer
mit dieser Quelle und sucht im Code nach nachgebauten Regeln. Eine neue Zählung entsteht zuerst dort, dann in der Seite.
Vorher (bis e152) hatte jede Seite ihre eigene Rechnung; Beschriftungen anzugleichen hat das nicht behoben.

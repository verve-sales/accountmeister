# Konzept: ein Kundenbild, ein Plan, ein Kreislauf

Stand: e91, 29.11.2026. Beschlossen mit Ivo Seifert: Stufe 1 umgesetzt, Stufen 2 und 3 vorgemerkt.

## Ausgangslage

Jede Funktion hatte ihren eigenen Ausschnitt eines Kunden: Der Health-Check kannte seine Antworten, der Strategiefaden seinen Text, die Kundenentwicklung die Einsätze, der Chancen-Berater das Projekt. Weder Mensch noch KI sah alles zusammen, und die KI-Vorschläge blieben dadurch generisch.

## Zielbild

Je Kunde genau ein Kundenbild, und jede Funktion ist ein Fenster darauf. Das Kundenbild hat vier Schichten:

1. **Fakten** – was feststeht: Einsätze, Laufzeiten, Chancen und Stufen, Personen mit Funktion, Buying Center. Quelle: Moco, Auftragseingang, Pflege.
2. **Aussagen** – was jemand gesagt oder beobachtet hat, datiert, mit Urheber und Quelle: Check-ins, Beobachtungen, offene und beantwortete Fragen, Wochenfragen, Kundenrunde, Entscheidungen, Health-Angaben.
3. **Einschätzungen** – was daraus folgt: Health-Check, Strategiefaden, Chancen-Berater, Buying-Center-Berater.
4. **Plan** – Prioritäten, Kundenagenda, Züge – und die **Aufgaben**, die schon laufen.

Darüber ein Kreislauf: Erfassen (Wochenfragen, Eingang) → Verdichten (KI) → Planen (Principal, BD) → Handeln (Aufgaben) → Lernen (was wurde daraus, zurück in die Vorschläge).

Leitideen: Aussagen veralten sichtbar; Widersprüche werden sichtbar; jeder Vorschlag ist bis zur Aussage mit Name und Datum rückverfolgbar; Ziele der Geschäftsführung greifen bis auf den Kunden durch; Kundenrunde, Termin-Vorbereitung, Montagsbriefing und Übergabe sind Ausgaben desselben Bildes.

## Stufe 1 – Kundenbild zum Lesen (umgesetzt in e91)

- `src/modules/picture/service.ts`: `accountPicture(actor, accountId)` trägt alles zu einem Kunden zusammen, mit Quelle, Urheber und Alter je Zeile, sichtbarkeitsgerecht. Kein neues Datenmodell – eine Sicht über die vorhandenen Tabellen.
- Nie enthalten: Einkaufssätze, vertrauliche Notizen, Personeneinschätzungen, persönliche Quellen.
- Seite `/kunden/[id]/bild` („Kundenbild“) mit Lücken („was fehlt oder veraltet ist, und wer es am ehesten weiß“).
- Alle KI-Funktionen mit Kundenbezug lesen daraus: `buildContextText` hängt das Kundenbild an (Assistent, Strategiefaden, Chancen- und Buying-Center-Berater, Schritt-Assistent, Formularvorschläge); die Kundenentwicklung bekommt es als eigene Schicht und darf darauf verweisen.
- Keine Doppelvorschläge: Was schon als offene Aufgabe läuft, schlägt die Kundenentwicklung nicht noch einmal vor.
- Beleg mit Quelle: Jeder Vorschlag nennt, woher sein Beleg stammt.
- Wochenfragen fragen nicht, was kürzlich dokumentiert wurde (`recentlyDocumented`).

## Stufe 2 – ein Plan (vorgemerkt)

Kundenziel, Züge und Aufgaben als ein Objekt je Kunde. Strategiefaden (Projekt) und Chancen-Berater (Chance) werden Ebenen dieses Plans, Kundenplan-Snapshot und Prioritäten gehen darin auf, die Kundenentwicklung schreibt ihre zugewiesenen Züge hinein. Dazu die Verbindung zu den Zielen der Geschäftsführung: Was soll dieser Kunde zum Umsatz- und Köpfeziel beitragen, und wo laufen Plan und Lage auseinander.

Risiko: Überführung der bestehenden Fassungen. Voraussetzung laut Absprache: zwei bis drei Principals arbeiten mit der Kundenentwicklung.

## Stufe 3 – Aussagen als eigene Schicht (vorgemerkt)

Freitexte (Check-in-Notizen, Weekly, Mails) werden in einzelne, datierte Aussagen zerlegt; Alter, Widersprüche (BD sagt „verlängert sicher“, Kontaktpate „Budget wird gekürzt“) und gezieltes Nachfragen werden möglich. Widersprüche werden Thema der Kundenrunde.

Risiko: falsch zugeordnete Aussagen mit echten Namen – braucht Prüfung oder klare Kennzeichnung. Entscheidung abhängig davon, ob Stufe 1 zeigt, dass genug Text vorhanden ist, und wie die Teilnahme an den Wochenfragen läuft (Bericht „Wochenfragen – Teilnahme“).

## Woran wir den Erfolg messen

Nicht an Blindprüfungen, sondern an: Anteil zugewiesener statt verworfener Vorschläge, Anteil erledigter Aufgaben aus der Kundenentwicklung, Beteiligung an den Wochenfragen, und ob Verlängerungen früher geklärt werden.

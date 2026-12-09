<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

Vor jeder Auslieferung: die drei Zusatzdurchläufe aus docs/arbeitsweise.md (Architektur, eine Wahrheit, Blindprüfung).

Eine Quelle je Kennzahl: Zählungen zu Einsätzen stehen nur in src/modules/kennzahlen (Regeln, Bezeichnungen, Zahlen). Keine Seite rechnet selbst; tests/kennzahlen.test.ts prüft das.

Eine Quelle je Statusauswahl: Welche Einsätze nach Status „zählen“ (laufend, beauftragt, gestartet …), steht nur als benannte Liste in src/modules/kennzahlen/regeln.ts. Kein Modul schreibt eine eigene Statusliste; tests/kennzahlen.test.ts (K06) prüft das.

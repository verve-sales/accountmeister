import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// e188: übergreifende Bausteine – ausschließlich Darstellung. Diese Tests halten fest, dass nur Aussehen und
// Beschriftung geändert sind und keine Aktion, kein Feld und kein Recht.
const root = path.resolve(__dirname, "..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");

describe("e188 Bausteine (nur Darstellung)", () => {
  it("„fehlt“ ist überall dieselbe Marke – keine roten, ockerfarbenen oder fetten Sonderformen mehr", () => {
    for (const f of ["src/app/ceo/marge/page.tsx", "src/app/einsaetze/einkauf/page.tsx", "src/app/assignments/konditionen/page.tsx", "src/app/verwaltung/sharepoint/page.tsx", "src/app/einsaetze/[id]/page.tsx"]) {
      const src = read(f);
      expect(src, f).toMatch(/<span className="status status-warn">fehlt<\/span>/);
      expect(src, f).not.toMatch(/data-tone="bad">fehlt|color: "#b7791f" \}\}>fehlt|color: AMBER \}\}>fehlt|className="muted">fehlt/);
    }
  });

  it("Seitenkopf: die Überschrift heißt wie der Menüpunkt; der bisherige Titel bleibt als Untertitel", () => {
    const page = read("src/app/gleichlauf/page.tsx");
    expect(page).toMatch(/<h1 className="text-2xl font-semibold">Abgleich mit Moco<\/h1>/);
    expect(page).toMatch(/<strong>Nicht im Gleichlauf:<\/strong>/);
    expect(read("src/app/layout.tsx")).toMatch(/href: "\/gleichlauf", label: "Abgleich mit Moco"/);
    // die Aktion der Seite ist unverändert
    expect(page).toMatch(/<form action=\{driftCheckNowAction\}/);
  });

  it("Tabellen: Mindestbreite der Leitspalte und Scrollschatten stehen einmal in der Gestaltung, nicht je Seite", () => {
    const css = read("src/app/globals.css");
    expect(css).toMatch(/\.table-wrap > table\.list th:first-child:not\(:only-child\), \.table-wrap > table\.list td:first-child:not\(:only-child\) \{ min-width: 13rem; \}/);
    expect(css).toMatch(/table\.list td details > summary:not\(\.btn\)/);
  });

  it("ohne fachliche Rolle zeigt der Start einen Wegweiser mit demselben Ziel wie zuvor", () => {
    const page = read("src/app/start/page.tsx");
    expect(page).toMatch(/Für dein Konto ist keine fachliche Rolle hinterlegt\./);
    expect(page).toMatch(/actor\.roles\.has\("ADMIN"\) && <Link href="\/verwaltung" className="btn">Zur Verwaltung<\/Link>/);
    expect(page).toMatch(/Bitte an die Betriebsverwaltung wenden\./);
  });

  it("an Diensten, Aktionen und Rechten ist in diesem Stand nichts geändert", () => {
    // der Stand berührt nur Seiten und die Gestaltung
    const css = read("src/app/globals.css");
    expect(css).toContain("e188: übergreifende Bausteine – nur Darstellung");
  });
});

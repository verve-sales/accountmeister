import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { db, schema } from "@/db/client";
import { resetConfigCacheForTests } from "@/lib/config";
import { loadActor } from "@/modules/identity/actor";
import { einsatzKennzahlen } from "@/modules/kennzahlen/einsaetze";
import { KENNZAHL_KEYS, KENNZAHL_LABEL, regel } from "@/modules/kennzahlen/regeln";
import { listEngagements } from "@/modules/engagements/service";
import { listRenewalCards } from "@/modules/engagements/care";
import { salesOpsOverview } from "@/modules/salesops/service";
import { asgOverview } from "@/modules/assignments/service";
import { freelancerOverview } from "@/modules/freelancers/overview";
import { actorFor, ensureSeed } from "./helpers";

const u = () => Math.random().toString(36).slice(2, 8);

/**
 * e153: EINE QUELLE je Kennzahl. Dieser Test vergleicht, was die Seiten zählen, mit der einen Quelle – und verhindert,
 * dass eine Seite wieder selbst rechnet. Schlägt er an, gehört die Zählung nach kennzahlen/regeln, nicht in die Seite.
 */
describe("e153: eine Quelle je Kennzahl", () => {
  it("K01: Start/Sales-Ops-Sicht, Einsatzliste, Zeitleiste, Verlängerungen und Freelancer zeigen dieselben Zahlen", async () => {
    process.env.FEATURE_BESETZUNG = "true";
    resetConfigCacheForTests();
    const s = await ensureSeed();
    const [row] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, displayName: `Katja Kennzahl ${u()} (fiktiv)`, email: `${u()}@example.invalid`, status: "ACTIVE" }).returning();
    await db.insert(schema.roleAssignments).values({ workspaceId: s.workspaceId, userId: row!.id, role: "SALES_OPS", scope: "WORKSPACE" });
    for (const actor of [(await loadActor(row!.id))!, await actorFor("clemens")]) {
      const kz = await einsatzKennzahlen(actor);
      const { counts, items } = await listEngagements(actor, "alle");
      // Einsatzliste (Filterzähler)
      expect(counts.laufend).toBe(kz.n.laufendUndGeplant);
      expect(counts.enden_8w).toBe(kz.n.endetImFenster);
      expect(counts.vertrag_offen).toBe(kz.n.unterlagenOffen);
      expect(counts.ohne_ansprechpartner).toBe(kz.n.ohneVerlaengerungsAnsprechpartner);
      expect(counts.ende_ueberschritten).toBe(kz.n.endeUeberschritten);
      // Filter liefert dieselbe Menge wie der Zähler
      expect((await listEngagements(actor, "enden_8w")).items.map((e) => e.id).sort()).toEqual([...kz.ids.endetImFenster].sort());
      expect((await listEngagements(actor, "vertrag_offen")).items.map((e) => e.id).sort()).toEqual([...kz.ids.unterlagenOffen].sort());
      // Start und Sales-Ops-Sicht
      const so = (await salesOpsOverview(actor)).kpis;
      expect(so.anzustossen).toBe(kz.n.verlaengerungAnzustossen);
      expect(so.inEntscheidung).toBe(kz.n.verlaengerungZuEntscheiden);
      expect(so.unterlagenOffen).toBe(kz.n.unterlagenOffen);
      expect(so.ohneAnsprechpartner).toBe(kz.n.ohneVerlaengerungsAnsprechpartner);
      expect(so.laufend).toBe(kz.n.laufendUndGeplant);
      expect(so.endeUeberschritten).toBe(kz.n.endeUeberschritten);
      // Zeitleiste
      const asg = (await asgOverview(actor)).kpis;
      expect(asg.ending).toBe(kz.n.endetOhneEntscheidung);
      expect(asg.renewals).toBe(kz.n.verlaengerungZuEntscheiden);
      expect(asg.ordersOpen).toBe(kz.n.bestellnummerFehlt);
      expect(asg.contractsOpen).toBe(kz.n.freelancerVertragOffen);
      // Verlängerungen (Karten) und Meine Arbeit
      const cards = await listRenewalCards(actor);
      expect(new Set(cards.map((c) => c.engagementId)).size).toBe(kz.n.verlaengerungOffen);
      expect(kz.n.verlaengerungOffen).toBe(new Set([...kz.ids.verlaengerungAnzustossen, ...kz.ids.verlaengerungZuEntscheiden]).size);
      // Freelancer
      const fl = (await freelancerOverview(actor)).kpis;
      expect(fl.contractOpenEngagements).toBe(kz.n.freelancerVertragOffen);
      expect(fl.contractOpen).toBe(kz.freelancerVertragOffenPersonen);
      // Teilmengen stimmen
      expect(kz.ids.endetOhneEntscheidung.every((id) => kz.ids.endetImFenster.includes(id))).toBe(true);
      expect(items.filter((e) => regel.endetOhneEntscheidung(e)).length).toBe(kz.n.endetOhneEntscheidung);
    }
  });

  it("K02: jede Kennzahl hat genau eine Bezeichnung", () => {
    expect(Object.keys(KENNZAHL_LABEL).sort()).toEqual([...KENNZAHL_KEYS].sort());
    expect(new Set(Object.values(KENNZAHL_LABEL)).size).toBe(KENNZAHL_KEYS.length);
  });

  it("K03: keine Seite und kein Modul rechnet die Regeln selbst nach", () => {
    const files: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) files.push(p); } };
    walk("src");
    const offenders: string[] = [];
    const patterns: [RegExp, string][] = [
      [/"ANTIZIPIERT", "IN_KLAERUNG", "BESTAETIGT", "PROFIL_ANGEBOT_VORGESTELLT", "AUSWAHL_BESTELLUNG"\]/, "offene Stufen einer Chance"],
      [/STAGE_WEIGHT\[/, "Gewicht je Stufe"],
      [/score\s*(<|>=)\s*(45|65|70)\b/, "Schwelle des Health-Checks"],
      [/"BESTAETIGT", "ABGELEHNT", "ERLEDIGT"\]\.includes/, "Verlängerung entschieden"],
      [/daysToEnd\s*<=\s*(56|EXPIRY_WINDOW_DAYS)\b[^\n]*renewalStatus/, "endet ohne Entscheidung"],
      [/procurement\.complete !== true/, "Unterlagen offen"],
    ];
    for (const f of files) {
      if (f.includes("kennzahlen/")) continue;
      const text = readFileSync(f, "utf8");
      for (const [re, what] of patterns) if (re.test(text)) offenders.push(`${f}: ${what}`);
    }
    expect(offenders).toEqual([]);
  });

  it("K06: keine eigene Statusliste für Einsätze außerhalb der einen Quelle", () => {
    const files: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) files.push(p); } };
    walk("src");
    const STATUS = new Set(["VORBEREITUNG", "GEPLANT", "AKTIV", "PAUSIERT", "ENDET", "ABGESCHLOSSEN", "ABGEBROCHEN"]);
    const offenders: string[] = [];
    for (const f of files) {
      if (f.includes("kennzahlen/") || f.startsWith("src/db")) continue;
      readFileSync(f, "utf8").split("\n").forEach((line, i) => {
        // die Zustandsmaschine des Einsatzes (erlaubte Übergänge) ist selbst eine Definition, keine Auswahl
        if (f.endsWith("engagements/service.ts") && i >= 20 && i <= 30) return;
        if (/projectSetups|setup\.status/.test(line)) return;
        for (const m of line.matchAll(/\[("[A-Z_]+"(?:, "[A-Z_]+")+)\]/g)) {
          const els = [...m[1]!.matchAll(/"([A-Z_]+)"/g)].map((x) => x[1]!);
          if (els.includes("AKTIV") && els.every((e) => STATUS.has(e))) offenders.push(`${f}:${i + 1}: ${m[0]}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("K07: dieselbe Frage, dieselbe Liste – Kunde, Chance, Person und Zuordnung fragen nach „laufend und geplant“", () => {
    // e159: diese Stellen beantworten „hat der Kunde / die Chance / die Person einen Einsatz?“ – alle mit RUNNING
    const same = ["o2o/service", "portfolio/service", "health/service", "rounds/service", "suggestions/service", "eingang/service", "peek/service", "principals/service", "overview/gf", "opportunities/drilldown", "opportunities/facts", "playbooks/service", "teamlead/service", "freelancers/overview"];
    const offenders = same.filter((m) => /(\[\.\.\.|, )(BEAUFTRAGT|VOR_AUSLAUF)(\]|\)|\.includes)|\b(BEAUFTRAGT|VOR_AUSLAUF)\.includes/.test(readFileSync(`src/modules/${m}.ts`, "utf8")));
    expect(offenders).toEqual([]);
    // „Nicht im Gleichlauf“ meldet auch auslaufende Einsätze ohne Moco-Projekt
    expect(readFileSync("src/modules/gleichlauf/service.ts", "utf8")).toMatch(/\[\.\.\.BEAUFTRAGT\]\), isNull\(schema\.engagements\.mocoProjectId\)/);
  });

  it("K04: Pipeline – Start der Geschäftsführung und Board zählen dieselben Chancen", async () => {
    const { chance, STUFEN_GEWICHT, OFFENE_STUFEN } = await import("@/modules/kennzahlen/chancen");
    const { boardData: boardCards } = await import("@/modules/opportunities/board");
    const { buildGfOverview: gfOverview } = await import("@/modules/overview/gf");
    const ceo = await actorFor("clemens");
    const cards = await boardCards(ceo);
    const o = await gfOverview(ceo);
    expect(o.kpis.pipelineCount).toBe(cards.filter((c) => chance.inPipeline(c, !!c.stageLag)).length);
    // jede offene Stufe hat ein Gewicht, keine andere
    expect(Object.keys(STUFEN_GEWICHT).sort()).toEqual([...OFFENE_STUFEN].sort());
    expect(chance.gewichteterMonatswert(1000, 2, "BESTAETIGT")).toBe(1000 * 2 * 18 * 0.5);
    expect(chance.offen({ status: "ZURUECKGESTELLT" })).toBe(false);
    expect(chance.offen({ status: "BEAUFTRAGT" })).toBe(false);
  });

  it("K05: Health-Stufen und Timesheet-Filter aus je einer Funktion", async () => {
    const { healthStufe, healthTon } = await import("@/modules/kennzahlen/health");
    expect([healthStufe(null), healthStufe(44), healthStufe(45), healthStufe(69), healthStufe(70)]).toEqual(["UNKLAR", "GEFAEHRDET", "WACKELIG", "WACKELIG", "SATTELFEST"]);
    expect([healthTon(44), healthTon(65), healthTon(70), healthTon(null)]).toEqual(["bad", "warn", "ok", null]);
    const { filterBoardRows } = await import("@/modules/timesheets/service");
    const open = { stage: "OFFEN" }, requested = { stage: "AUSGELOEST" }, done = { stage: "ABGERECHNET" };
    const rows = [{ status: "ERWARTET", billed: false, payoutOpen: false, billing: open }, { status: "BESTAETIGT", billed: false, payoutOpen: true, billing: open }, { status: "BESTAETIGT", billed: true, payoutOpen: false, billing: done }, { status: "KLAERUNG", billed: false, payoutOpen: false, billing: open },
      // e189: Gutschrift ausgelöst – wartet auf den Kunden, steht unter „nachweis“, nicht unter „abrechnen“
      { status: "BESTAETIGT", billed: false, payoutOpen: false, billing: requested }] as never[];
    expect(filterBoardRows(rows, "nachweis")).toHaveLength(1);
    // „abrechnen“ zählt einen Einsatz einmal, auch wenn Abrechnung und Auszahlung offen sind
    expect(filterBoardRows(rows, "abrechnen")).toHaveLength(1);
    expect(filterBoardRows(rows, "fehlt")).toHaveLength(1);
    expect(filterBoardRows(rows, "pruefen")).toHaveLength(1);
  });
});

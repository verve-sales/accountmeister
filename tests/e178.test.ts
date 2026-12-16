import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { NotFoundError } from "@/lib/errors";
import { loadActor } from "@/modules/identity/actor";
import { applyCatalog, type CatalogPayload } from "@/modules/skills/catalog";
import { ackPrivacy } from "@/modules/skills/privacy";
import { decideSuggestions, selfView, setSelf, setSelfMany } from "@/modules/skills/self";
import { ensureSeed } from "./helpers";

// Nur fiktive Daten.
const u = () => Math.random().toString(36).slice(2, 8);
const oid = () => "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
const AM = "accountmeister";
const entry = (id: string, area: string, name: string, extra: Record<string, unknown> = {}) => ({ id, area, group: null, name: `${name} (fiktiv)`, description: null, scale: "LEVEL_4", anchors: null, tracksLastUsed: false, status: "VALID", successors: [], legacyRef: null, ...extra });
const CATALOG = { catalogVersion: "E178.1", entries: [entry("VK-0027", "CRAFT", "Anforderungen validieren"), entry("VK-0028", "CRAFT", "Testfälle entwerfen"), entry("VK-0081", "TECHNOLOGY", "React", { tracksLastUsed: true }), entry("VK-0082", "TECHNOLOGY", "Vue", { tracksLastUsed: true }), entry("VK-0900", "TOOL", "Altwerkzeug", { status: "RETIRED", successors: ["VK-0901"] }), entry("VK-0901", "TOOL", "Neuwerkzeug")] } as unknown as CatalogPayload;

type World = Awaited<ReturnType<typeof world>>;
async function world() {
  const s = await ensureSeed();
  await applyCatalog(s.workspaceId, CATALOG);
  const [team] = await db.insert(schema.teams).values([{ workspaceId: s.workspaceId, key: `test:${u()}`, isLine: true, name: `Team A ${u()} (fiktiv)` }]).returning();
  const entries = await db.query.skillEntries.findMany({ where: eq(schema.skillEntries.workspaceId, s.workspaceId) });
  const member = async (ack = true) => {
    const row = (await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `${u()}@verve.example`, displayName: `Nora Neu ${u()} (fiktiv)`, externalSubject: oid() }).returning())[0]!;
    await db.insert(schema.teamMembers).values({ teamId: team!.id, userId: row.id, role: "MITGLIED" });
    const actor = (await loadActor(row.id))!;
    if (ack) await ackPrivacy(actor);
    return { row, actor };
  };
  return { ws: s.workspaceId, member, e: (code: string) => entries.find((x) => x.code === code)!.id };
}
const selfOf = async (userId: string) => db.query.personSkillAssessments.findMany({ where: and(eq(schema.personSkillAssessments.userId, userId), eq(schema.personSkillAssessments.kind, "SELF")) });
const levelsOf = async (w: World, userId: string) => Object.fromEntries((await selfOf(userId)).map((r) => [r.entryId, r.level]));
const suggest = async (w: World, userId: string, code: string, level = "1") => (await db.insert(schema.skillCvSuggestions).values({ workspaceId: w.ws, userId, entryId: w.e(code), level }).returning())[0]!;
const statusOf = async (id: string) => (await db.query.skillCvSuggestions.findFirst({ where: eq(schema.skillCvSuggestions.id, id) }))?.status;
const audits = async (userId: string, action: string) => (await db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, userId), eq(schema.auditEvents.action, action)) })).length;

describe("e178 Selbsteinschätzung in einem Arbeitsgang", () => {
  let w: World;
  beforeAll(async () => { w = await world(); });

  it("mehrere Stufen auf einmal: alle stehen danach, jede mit Protokollzeile", async () => {
    const p = await w.member();
    const r = await setSelfMany(p.actor, [{ entryId: w.e("VK-0027"), level: "2", lastUsed: null }, { entryId: w.e("VK-0028"), level: "3", lastUsed: null }, { entryId: w.e("VK-0081"), level: "1", lastUsed: 2025 }], AM);
    expect(r).toEqual({ saved: 3 });
    expect(await levelsOf(w, p.row.id)).toEqual({ [w.e("VK-0027")]: "2", [w.e("VK-0028")]: "3", [w.e("VK-0081")]: "1" });
    expect((await selfOf(p.row.id)).find((x) => x.entryId === w.e("VK-0081"))!.lastUsed).toBe(2025);
    expect(await audits(p.row.id, "skills.self_set")).toBe(3);
  });

  it("geschrieben wird nur das Geänderte: eine unveränderte Zeile behält ihr Datum und bekommt keine Protokollzeile", async () => {
    const p = await w.member();
    await setSelf(p.actor, w.e("VK-0027"), "2", null, AM);
    const old = new Date("2026-01-15T10:00:00Z");
    await db.update(schema.personSkillAssessments).set({ at: old }).where(eq(schema.personSkillAssessments.userId, p.row.id));
    const r = await setSelfMany(p.actor, [{ entryId: w.e("VK-0027"), level: "2", lastUsed: null }, { entryId: w.e("VK-0028"), level: "1", lastUsed: null }], AM);
    expect(r).toEqual({ saved: 1 });
    const rows = await selfOf(p.row.id);
    expect(rows.find((x) => x.entryId === w.e("VK-0027"))!.at).toEqual(old);
    expect(rows.find((x) => x.entryId === w.e("VK-0028"))!.at.getTime()).toBeGreaterThan(old.getTime());
    expect(await audits(p.row.id, "skills.self_set")).toBe(2);
  });

  it("nichts geändert: nichts gespeichert, auch bei leerer Eingabe", async () => {
    const p = await w.member();
    await setSelf(p.actor, w.e("VK-0027"), "2", null, AM);
    expect(await setSelfMany(p.actor, [{ entryId: w.e("VK-0027"), level: "2", lastUsed: null }, { entryId: w.e("VK-0028"), level: null, lastUsed: null }], AM)).toEqual({ saved: 0 });
    expect(await setSelfMany(p.actor, [], AM)).toEqual({ saved: 0 });
    expect(await selfOf(p.row.id)).toHaveLength(1);
  });

  it("„keine Angabe“ nimmt eine bestehende Einschätzung zurück, die übrigen bleiben", async () => {
    const p = await w.member();
    await setSelfMany(p.actor, [{ entryId: w.e("VK-0027"), level: "2", lastUsed: null }, { entryId: w.e("VK-0028"), level: "3", lastUsed: null }], AM);
    expect(await setSelfMany(p.actor, [{ entryId: w.e("VK-0027"), level: null, lastUsed: null }, { entryId: w.e("VK-0028"), level: "3", lastUsed: null }], AM)).toEqual({ saved: 1 });
    expect(await levelsOf(w, p.row.id)).toEqual({ [w.e("VK-0028")]: "3" });
    expect(await audits(p.row.id, "skills.self_retracted")).toBe(1);
  });

  it("„zuletzt genutzt“: eine Änderung nur am Jahr wird gespeichert; ohne Stufe und bei Einträgen ohne das Feld zählt das Jahr nicht", async () => {
    const p = await w.member();
    await setSelfMany(p.actor, [{ entryId: w.e("VK-0081"), level: "2", lastUsed: 2024 }], AM);
    expect(await setSelfMany(p.actor, [{ entryId: w.e("VK-0081"), level: "2", lastUsed: 2026 }], AM)).toEqual({ saved: 1 });
    expect((await selfOf(p.row.id))[0]!.lastUsed).toBe(2026);
    expect(await setSelfMany(p.actor, [{ entryId: w.e("VK-0082"), level: null, lastUsed: 2020 }], AM)).toEqual({ saved: 0 });
    await setSelfMany(p.actor, [{ entryId: w.e("VK-0027"), level: "1", lastUsed: 2020 }], AM);
    expect((await selfOf(p.row.id)).find((x) => x.entryId === w.e("VK-0027"))!.lastUsed).toBeNull();
    expect(await setSelfMany(p.actor, [{ entryId: w.e("VK-0027"), level: "1", lastUsed: 2021 }], AM)).toEqual({ saved: 0 });
  });

  it.each<[string, (w: World) => { entryId: string; level: string | null; lastUsed: number | null }, RegExp]>([
    ["Stufe außerhalb der Skala", (w) => ({ entryId: w.e("VK-0028"), level: "9", lastUsed: null }), /passt nicht zur Skala/],
    ["Jahr in der Zukunft", (w) => ({ entryId: w.e("VK-0081"), level: "2", lastUsed: 2999 }), /Jahr zwischen 1970 und heute/],
    ["Jahr keine ganze Zahl", (w) => ({ entryId: w.e("VK-0081"), level: "2", lastUsed: 2020.5 }), /Jahr zwischen 1970 und heute/],
    ["stillgelegter Eintrag", (w) => ({ entryId: w.e("VK-0900"), level: "2", lastUsed: null }), /stillgelegten Eintrag/],
  ])("alles oder nichts: %s – auch die gültige Zeile davor wird nicht gespeichert", async (_n, bad, msg) => {
    const p = await w.member();
    await expect(setSelfMany(p.actor, [{ entryId: w.e("VK-0027"), level: "2", lastUsed: null }, bad(w)], AM)).rejects.toThrow(msg);
    expect(await selfOf(p.row.id)).toHaveLength(0);
    expect(await audits(p.row.id, "skills.self_set")).toBe(0);
  });

  it("unbekannter Eintrag und doppelter Eintrag werden abgelehnt", async () => {
    const p = await w.member();
    await expect(setSelfMany(p.actor, [{ entryId: oid(), level: "2", lastUsed: null }], AM)).rejects.toBeInstanceOf(NotFoundError);
    await expect(setSelfMany(p.actor, [{ entryId: w.e("VK-0027"), level: "1", lastUsed: null }, { entryId: w.e("VK-0027"), level: "2", lastUsed: null }], AM)).rejects.toThrow(/doppelt/);
    expect(await selfOf(p.row.id)).toHaveLength(0);
  });

  it("gesperrt wie die einzelne Angabe: solange nicht freigeschaltet und ohne Datenschutzbestätigung", async () => {
    const p = await w.member();
    await expect(setSelfMany(p.actor, [{ entryId: w.e("VK-0027"), level: "2", lastUsed: null }], "academy")).rejects.toThrow(/noch nicht freigeschaltet/);
    const s = await suggest(w, p.row.id, "VK-0028");
    await expect(decideSuggestions(p.actor, [{ suggestionId: s.id, decision: "ACCEPT", level: null }], "academy")).rejects.toThrow(/noch nicht freigeschaltet/);
    const q = await w.member(false);
    await expect(setSelfMany(q.actor, [{ entryId: w.e("VK-0027"), level: "2", lastUsed: null }], AM)).rejects.toThrow(/zuerst die Datenschutzinformation/);
    const t = await suggest(w, q.row.id, "VK-0028");
    await expect(decideSuggestions(q.actor, [{ suggestionId: t.id, decision: "ACCEPT", level: null }], AM)).rejects.toThrow(/zuerst die Datenschutzinformation/);
    expect(await selfOf(p.row.id)).toHaveLength(0);
    expect(await selfOf(q.row.id)).toHaveLength(0);
    expect(await statusOf(s.id)).toBe("OPEN");
    expect(await statusOf(t.id)).toBe("OPEN");
  });

  it("eine selbst gesetzte Stufe erledigt den offenen Vorschlag zum selben Eintrag", async () => {
    const p = await w.member();
    const s = await suggest(w, p.row.id, "VK-0027");
    await setSelfMany(p.actor, [{ entryId: w.e("VK-0027"), level: "3", lastUsed: null }], AM);
    expect(await statusOf(s.id)).toBeUndefined();
    expect((await selfView(p.actor)).suggestions).toHaveLength(0);
  });

  it("alle Vorschläge mit einem Klick bestätigen: vorgeschlagene Stufe, eigene Stufe und verwerfen in einem Schritt", async () => {
    const p = await w.member();
    const a = await suggest(w, p.row.id, "VK-0027", "2");
    const b = await suggest(w, p.row.id, "VK-0028", "1");
    const c = await suggest(w, p.row.id, "VK-0081", "2");
    const r = await decideSuggestions(p.actor, [{ suggestionId: a.id, decision: "ACCEPT", level: null }, { suggestionId: b.id, decision: "ACCEPT", level: "3" }, { suggestionId: c.id, decision: "REJECT", level: null }], AM);
    expect(r).toEqual({ accepted: 2, rejected: 1 });
    expect(await levelsOf(w, p.row.id)).toEqual({ [w.e("VK-0027")]: "2", [w.e("VK-0028")]: "3" });
    expect([await statusOf(a.id), await statusOf(b.id), await statusOf(c.id)]).toEqual(["ACCEPTED", "ACCEPTED", "REJECTED"]);
    expect(await audits(p.row.id, "skills.suggestion_accepted")).toBe(2);
    expect(await audits(p.row.id, "skills.suggestion_rejected")).toBe(1);
    expect((await selfView(p.actor)).suggestions).toHaveLength(0);
  });

  it("„später entscheiden“: was nicht in der Eingabe steht, bleibt offen", async () => {
    const p = await w.member();
    const a = await suggest(w, p.row.id, "VK-0027");
    const b = await suggest(w, p.row.id, "VK-0028");
    await decideSuggestions(p.actor, [{ suggestionId: a.id, decision: "ACCEPT", level: null }], AM);
    expect(await statusOf(b.id)).toBe("OPEN");
    expect((await selfView(p.actor)).suggestions.map((x) => x.id)).toEqual([b.id]);
    expect(await decideSuggestions(p.actor, [], AM)).toEqual({ accepted: 0, rejected: 0 });
  });

  it("fremde Vorschläge gibt es nicht: ein fremder in der Liste lässt alles scheitern, nichts wird entschieden", async () => {
    const p = await w.member();
    const q = await w.member();
    const mine = await suggest(w, p.row.id, "VK-0027");
    const theirs = await suggest(w, q.row.id, "VK-0027");
    await expect(decideSuggestions(p.actor, [{ suggestionId: mine.id, decision: "ACCEPT", level: null }, { suggestionId: theirs.id, decision: "ACCEPT", level: null }], AM)).rejects.toBeInstanceOf(NotFoundError);
    expect(await statusOf(mine.id)).toBe("OPEN");
    expect(await statusOf(theirs.id)).toBe("OPEN");
    expect(await selfOf(p.row.id)).toHaveLength(0);
    expect(await selfOf(q.row.id)).toHaveLength(0);
  });

  it("alles oder nichts bei Vorschlägen: ungültige Stufe, schon entschieden, doppelt", async () => {
    const p = await w.member();
    const a = await suggest(w, p.row.id, "VK-0027");
    const b = await suggest(w, p.row.id, "VK-0028");
    await expect(decideSuggestions(p.actor, [{ suggestionId: a.id, decision: "ACCEPT", level: null }, { suggestionId: b.id, decision: "ACCEPT", level: "9" }], AM)).rejects.toThrow(/passt nicht zur Skala/);
    expect(await selfOf(p.row.id)).toHaveLength(0);
    expect(await statusOf(a.id)).toBe("OPEN");
    await expect(decideSuggestions(p.actor, [{ suggestionId: a.id, decision: "ACCEPT", level: null }, { suggestionId: a.id, decision: "REJECT", level: null }], AM)).rejects.toThrow(/doppelt/);
    await decideSuggestions(p.actor, [{ suggestionId: a.id, decision: "REJECT", level: null }], AM);
    await expect(decideSuggestions(p.actor, [{ suggestionId: a.id, decision: "ACCEPT", level: null }, { suggestionId: b.id, decision: "ACCEPT", level: null }], AM)).rejects.toThrow(/bereits entschieden/);
    expect(await statusOf(b.id)).toBe("OPEN");
    expect(await selfOf(p.row.id)).toHaveLength(0);
  });

  it("zwei gleichzeitige Absendungen: nur eine gilt, es gibt genau eine Protokollzeile", async () => {
    const p = await w.member();
    const a = await suggest(w, p.row.id, "VK-0027");
    const r = await Promise.allSettled([decideSuggestions(p.actor, [{ suggestionId: a.id, decision: "ACCEPT", level: null }], AM), decideSuggestions(p.actor, [{ suggestionId: a.id, decision: "REJECT", level: null }], AM)]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect((r.find((x) => x.status === "rejected") as PromiseRejectedResult).reason.message).toMatch(/bereits entschieden/);
    const st = await statusOf(a.id);
    expect(await selfOf(p.row.id)).toHaveLength(st === "ACCEPTED" ? 1 : 0);
    expect((await audits(p.row.id, "skills.suggestion_accepted")) + (await audits(p.row.id, "skills.suggestion_rejected"))).toBe(1);
  });

  it("die einzelne Angabe schreibt immer (bekräftigt den Stand mit neuem Datum), der Arbeitsgang nur Geändertes; die Fehlermeldung nennt den Eintrag", async () => {
    const p = await w.member();
    await setSelf(p.actor, w.e("VK-0027"), "2", null, AM);
    const old = new Date("2026-01-15T10:00:00Z");
    await db.update(schema.personSkillAssessments).set({ at: old }).where(eq(schema.personSkillAssessments.userId, p.row.id));
    await setSelf(p.actor, w.e("VK-0027"), "2", null, AM);
    expect((await selfOf(p.row.id))[0]!.at.getTime()).toBeGreaterThan(old.getTime());
    await expect(setSelfMany(p.actor, [{ entryId: w.e("VK-0081"), level: "2", lastUsed: 1900 }], AM)).rejects.toThrow(/Jahr zwischen 1970 und heute \(React \(fiktiv\)\)/);
  });

  it("ein Vorschlag zu einem inzwischen stillgelegten Eintrag lässt sich nur verwerfen", async () => {
    const p = await w.member();
    const a = await suggest(w, p.row.id, "VK-0900");
    await expect(decideSuggestions(p.actor, [{ suggestionId: a.id, decision: "ACCEPT", level: null }], AM)).rejects.toThrow(/nur verwerfen/);
    expect(await decideSuggestions(p.actor, [{ suggestionId: a.id, decision: "REJECT", level: null }], AM)).toEqual({ accepted: 0, rejected: 1 });
  });

  it("jede Änderung meldet die Person für den Versand an die Academy an", async () => {
    const p = await w.member();
    await setSelfMany(p.actor, [{ entryId: w.e("VK-0027"), level: "2", lastUsed: null }], AM);
    const out = await db.query.skillOutbox.findMany({ where: and(eq(schema.skillOutbox.userId, p.row.id), eq(schema.skillOutbox.kind, "ASSESSMENTS")) });
    expect(out.length).toBeGreaterThan(0);
  });

  describe("Seite und Aktionen", () => {
    const read = (f: string) => readFileSync(path.join(process.cwd(), f), "utf8");
    const page = read("src/app/kompetenzen/einschaetzung/page.tsx");
    const actions = read("src/app/actions.ts");
    it("je Bereich ein Formular: die Zeilen haben keinen eigenen Speichern-Knopf mehr, der Bereich bleibt nach dem Speichern offen", () => {
      expect(page).toMatch(/name=\{`level:\$\{e\.id\}`\}/);
      expect(page).toMatch(/name=\{`lastUsed:\$\{e\.id\}`\}/);
      expect(page).not.toMatch(/name="entryId" value=\{e\.id\}/);
      expect(page).toMatch(/open=\{openArea === a\.area\}/);
      expect(actions).toMatch(/\?bereich=\$\{area\}#bereich-\$\{area\}/);
    });
    it("der aufzuklappende Bereich kommt nur aus der festen Liste der Bereiche", () => {
      expect(page).toMatch(/AREAS\.find\(\(a\) => a === sp\.bereich\)/);
      expect(actions).toMatch(/fdText\(fd, "area", 20\)\.replace\(\/\[\^A-Z\]\/g, ""\)/);
    });
    it("die Vorschläge sind eine Liste mit einem Knopf; verwerfen und später entscheiden bleiben je Zeile wählbar", () => {
      expect(page).toMatch(/Alle wie angezeigt bestätigen/);
      expect(page).toMatch(/<option value="REJECT">verwerfen<\/option>/);
      expect(page).toMatch(/<option value="">später entscheiden<\/option>/);
      expect(page.match(/action=\{skillsSuggestionAction\}/g)).toHaveLength(1);
    });
    it("gespeichert wird nur, was im Formular angefasst wurde: jede Zeile schickt ihren Stand beim Laden mit, ein veraltetes Feld ändert nichts", () => {
      expect(page).toMatch(/name=\{`was:\$\{e\.id\}`\} value=\{`\$\{e\.level \?\? ""\}\|\$\{e\.tracksLastUsed \? e\.lastUsed \?\? "" : ""\}`\}/);
      expect(page).toMatch(/key=\{`\$\{e\.level \?\? ""\}\|\$\{e\.lastUsed \?\? ""\}`\}/);
      const block = actions.slice(actions.indexOf("export async function skillsSelfSetAction"), actions.indexOf("export async function skillsSuggestionAction"));
      expect(block).toMatch(/if \(`\$\{value\}\|\$\{lu\}` === String\(fd\.get\(`was:\$\{entryId\}`\)[^)]*\)\) continue;/);
    });
    it("die Eingabetaste im Listenfilter sendet kein Formular ab", () => {
      expect(read("src/components/TableTools.tsx")).toMatch(/input\.addEventListener\("keydown", \(e\) => \{ if \(e\.key === "Enter"\) e\.preventDefault\(\); \}\);/);
    });
    it("die Aktionen nehmen keine Person entgegen und prüfen die Kennungen", () => {
      const block = actions.slice(actions.indexOf("export async function skillsSelfSetAction"), actions.indexOf("export async function skillsSuccessorAction"));
      expect(block).not.toMatch(/userId"/);
      expect(block.match(/FORM_UUID\.test/g)).toHaveLength(2);
      expect(block).toMatch(/setSelfMany\(actor, items\)/);
      expect(block).toMatch(/decideSuggestions\(actor, items\)/);
    });
  });
});

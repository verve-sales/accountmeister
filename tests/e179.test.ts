import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ConflictError, NotFoundError } from "@/lib/errors";
import { resetConfigCacheForTests } from "@/lib/config";
import { createAccount } from "@/modules/accounts/service";
import type { Actor } from "@/modules/identity/actor";
import { connectMailbox } from "@/modules/integrations/service";
import { confirmImport, discardImport, ignoreMailboxItem, ignoredMailboxKeys, importMailboxItem, importProtocol, listMyImports, reassignImport, unignoreMailboxItem } from "@/modules/imports/service";
import { createSetup } from "@/modules/setups/service";
import { actorFor, ensureSeed } from "./helpers";

// Nur fiktive Daten.
const u = () => Math.random().toString(36).slice(2, 8);
const text = () => `Protokoll ${u()}: Frau Keller berichtet, dass das Migrationsteam zusätzliche Testtermine plant. Möglicherweise wird externe Testkoordination gebraucht (${u()}).`;

describe("e179 Import umhängen, verwerfen und Postfachobjekte ignorieren", () => {
  let david: Actor, lars: Actor, seedSetup: string, other: { setupId: string; accountId: string; setupName: string }, sameAccount: { setupId: string };
  beforeAll(async () => {
    process.env.AI_PROVIDER = "test";
    resetConfigCacheForTests();
    const s = await ensureSeed();
    seedSetup = s.setupId;
    david = await actorFor("david");
    lars = await actorFor("lars");
    const acc = await createAccount(david, { name: `Umhaeng ${u()} AG (fiktiv)`, responsibleBdUserId: david.userId });
    const st = await createSetup(david, { accountId: acc.id, name: `Zielprojekt ${u()}`, contextNote: "Kontext", bdUserId: david.userId });
    other = { setupId: st.id, accountId: acc.id, setupName: st.name };
    const st2 = await createSetup(david, { accountId: s.accountId, name: `Zweitprojekt ${u()}`, contextNote: "Kontext", bdUserId: david.userId });
    sameAccount = { setupId: st2.id };
  });
  const imp = (structure = true) => importProtocol(david, { title: `Protokoll ${u()}`, text: text(), setupId: seedSetup, accessClass: "SETUP", structure });
  const sugg = (sourceId: string) => db.query.suggestions.findMany({ where: eq(schema.suggestions.workspaceId, david.workspaceId) }).then((r) => r.filter((x) => x.sourceIds.includes(sourceId)));
  const jobOf = (id: string) => db.query.importJobs.findFirst({ where: eq(schema.importJobs.id, id) });
  const sourceOf = (id: string) => db.query.sources.findFirst({ where: eq(schema.sources.id, id) });
  const audit = (id: string, action: string) => db.query.auditEvents.findMany({ where: and(eq(schema.auditEvents.objectId, id), eq(schema.auditEvents.action, action)) });

  it("umhängen zu einem anderen Kunden: Auftrag, Quelle und offene Vorschläge ziehen mit, Bezüge auf den alten Kunden sind gelöst", async () => {
    const r = await imp();
    const before = await sugg(r.sourceId);
    expect(before.length).toBeGreaterThan(0);
    const out = await reassignImport(david, { importJobId: r.job.id, setupId: other.setupId });
    expect(out).toMatchObject({ setupName: other.setupName, moved: before.length, kept: 0, accountChanged: true });
    expect(await jobOf(r.job.id)).toMatchObject({ setupId: other.setupId, accountId: other.accountId, version: r.job.version + 1 });
    expect((await sourceOf(r.sourceId))!.setupId).toBe(other.setupId);
    for (const s of await sugg(r.sourceId)) {
      expect(s.setupId).toBe(other.setupId);
      expect(s.accountId).toBe(other.accountId);
      expect([s.opportunityId, s.objectId, s.objectType, s.reviewId]).toEqual([null, null, null, null]);
    }
    const a = await audit(r.job.id, "import.reassigned");
    expect(a).toHaveLength(1);
    expect(a[0]!.changes).toMatchObject({ von: seedSetup, nach: other.setupId, kundeGewechselt: true });
  });

  it("umhängen innerhalb desselben Kunden: der Kunde bleibt, das Projekt wechselt", async () => {
    const r = await imp();
    const out = await reassignImport(david, { importJobId: r.job.id, setupId: sameAccount.setupId });
    expect(out.accountChanged).toBe(false);
    for (const s of await sugg(r.sourceId)) expect(s.setupId).toBe(sameAccount.setupId);
  });

  it("nach dem Umhängen lässt sich der Import im neuen Projekt bestätigen; danach ist er fest", async () => {
    const r = await imp(false);
    await reassignImport(david, { importJobId: r.job.id, setupId: other.setupId });
    const j = (await jobOf(r.job.id))!;
    await db.update(schema.mergeReviewItems).set({ status: "IGNORIERT" }).where(eq(schema.mergeReviewItems.importJobId, j.id));
    await confirmImport(david, { importJobId: j.id, version: j.version });
    await expect(reassignImport(david, { importJobId: j.id, setupId: seedSetup })).rejects.toThrow(/schon bestätigt/);
    await expect(discardImport(david, { importJobId: j.id, sure: "on" })).rejects.toThrow(/schon bestätigt/);
  });

  it("schon Übernommenes bleibt, wo es ist, und wird gemeldet", async () => {
    const r = await imp();
    const first = (await sugg(r.sourceId))[0]!;
    await db.update(schema.suggestions).set({ status: "ANGENOMMEN" }).where(eq(schema.suggestions.id, first.id));
    const out = await reassignImport(david, { importJobId: r.job.id, setupId: other.setupId });
    expect(out.kept).toBe(1);
    expect((await db.query.suggestions.findFirst({ where: eq(schema.suggestions.id, first.id) }))!.setupId).toBe(seedSetup);
  });

  it("umhängen wird abgelehnt: dasselbe Projekt, kein Projekt gewählt, fremdes Projekt, fremder Import", async () => {
    const r = await imp(false);
    await expect(reassignImport(david, { importJobId: r.job.id, setupId: seedSetup })).rejects.toThrow(/schon in diesem Projekt/);
    await expect(reassignImport(david, { importJobId: r.job.id, setupId: "" })).rejects.toThrow(/richtige Projekt/);
    await expect(reassignImport(david, { importJobId: r.job.id, setupId: "gibt-es-nicht" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(reassignImport(lars, { importJobId: r.job.id, setupId: other.setupId })).rejects.toBeInstanceOf(NotFoundError);
    await expect(discardImport(lars, { importJobId: r.job.id, sure: "on" })).rejects.toBeInstanceOf(NotFoundError);
    expect((await jobOf(r.job.id))!.setupId).toBe(seedSetup);
  });

  it("verwerfen löscht Quelle, Fassungen, Prüfliste, Vorschläge und Auftrag; das Protokoll nennt keinen Titel", async () => {
    const r = await imp();
    expect((await sugg(r.sourceId)).length).toBeGreaterThan(0);
    const out = await discardImport(david, { importJobId: r.job.id, sure: "on" });
    expect(out).toMatchObject({ title: r.job.title, ignored: false });
    expect(out.suggestions).toBeGreaterThan(0);
    expect(await jobOf(r.job.id)).toBeUndefined();
    expect(await sourceOf(r.sourceId)).toBeUndefined();
    expect(await db.query.sourceVersions.findMany({ where: eq(schema.sourceVersions.sourceId, r.sourceId) })).toHaveLength(0);
    expect(await sugg(r.sourceId)).toHaveLength(0);
    expect((await listMyImports(david)).some((j) => j.id === r.job.id)).toBe(false);
    const a = await audit(r.job.id, "import.discarded");
    expect(a).toHaveLength(1);
    expect(JSON.stringify(a[0]!.changes)).not.toContain(r.job.title);
  });

  it("verwerfen braucht die ausdrückliche Bestätigung", async () => {
    const r = await imp(false);
    await expect(discardImport(david, { importJobId: r.job.id })).rejects.toThrow(/Bitte bestätigen/);
    await expect(discardImport(david, { importJobId: r.job.id, sure: "nein" })).rejects.toThrow(/Bitte bestätigen/);
    expect(await sourceOf(r.sourceId)).toBeDefined();
  });

  it("verwerfen geht nicht mehr, sobald etwas übernommen wurde – nichts wird gelöscht", async () => {
    const r = await imp();
    const all = await sugg(r.sourceId);
    await db.update(schema.suggestions).set({ status: "ANGENOMMEN" }).where(eq(schema.suggestions.id, all[0]!.id));
    await expect(discardImport(david, { importJobId: r.job.id, sure: true })).rejects.toBeInstanceOf(ConflictError);
    await expect(discardImport(david, { importJobId: r.job.id, sure: true })).rejects.toThrow(/schon 1 Vorschlag übernommen/);
    expect(await sourceOf(r.sourceId)).toBeDefined();
    expect(await sugg(r.sourceId)).toHaveLength(all.length);
    expect(await jobOf(r.job.id)).toBeDefined();
  });

  it("ein Vorschlag aus mehreren Quellen verliert beim Verwerfen nur diese Quelle", async () => {
    const r = await imp();
    const keep = await imp(false);
    const first = (await sugg(r.sourceId))[0]!;
    await db.update(schema.suggestions).set({ sourceIds: [r.sourceId, keep.sourceId] }).where(eq(schema.suggestions.id, first.id));
    await discardImport(david, { importJobId: r.job.id, sure: "on" });
    expect((await db.query.suggestions.findFirst({ where: eq(schema.suggestions.id, first.id) }))!.sourceIds).toEqual([keep.sourceId]);
  });

  it("wird die Quelle schon als Beleg verwendet, lehnt das Verwerfen verständlich ab und löscht nichts", async () => {
    const r = await imp(false);
    const [ass] = await db.insert(schema.assertions).values({ workspaceId: david.workspaceId, setupId: seedSetup, subjectType: "SETUP", content: `Aussage ${u()} (fiktiv)`, createdBy: david.userId } as typeof schema.assertions.$inferInsert).returning();
    await db.insert(schema.assertionEvidence).values({ assertionId: ass!.id, sourceId: r.sourceId });
    await expect(discardImport(david, { importJobId: r.job.id, sure: "on" })).rejects.toThrow(/an anderer Stelle verwendet/);
    expect(await sourceOf(r.sourceId)).toBeDefined();
    expect(await jobOf(r.job.id)).toBeDefined();
    expect(await db.query.sourceVersions.findMany({ where: eq(schema.sourceVersions.sourceId, r.sourceId) })).toHaveLength(1);
  });

  it("ein verworfener Postfach-Import wird ignoriert und lässt sich später trotzdem neu importieren", async () => {
    await connectMailbox(david, { fixture: true });
    const m = await importMailboxItem(david, { kind: "MAIL", externalId: "AAMkFIXTURE-0002", setupId: seedSetup });
    const out = await discardImport(david, { importJobId: m.job.id, sure: "on" });
    expect(out.ignored).toBe(true);
    expect((await ignoredMailboxKeys(david)).has("MAIL:AAMkFIXTURE-0002")).toBe(true);
    const again = await importMailboxItem(david, { kind: "MAIL", externalId: "AAMkFIXTURE-0002", setupId: other.setupId });
    expect(again.repeated).toBe(false);
    expect(again.job.setupId).toBe(other.setupId);
    await discardImport(david, { importJobId: again.job.id, sure: "on" });
    expect([...(await ignoredMailboxKeys(david))].filter((k) => k === "MAIL:AAMkFIXTURE-0002")).toHaveLength(1);
  });

  it("Karten der Eingangs-Auswertung ziehen beim Umhängen mit – auf demselben Weg wie „anderem Projekt zuordnen“ an der Karte", async () => {
    const r = await imp();
    const tpl = (await sugg(r.sourceId))[0]!;
    const { id: _id, createdAt: _c, ...rest } = tpl as typeof tpl & { createdAt?: Date };
    void _id; void _c;
    const [card] = await db.insert(schema.suggestions).values({ ...rest, type: "KARTE", dedupeKey: `karte-${u()}`, objectType: "ENGAGEMENT", objectId: "alt", payload: { item: { type: "AKTION" }, resolved: { engagementId: "alt", dueDate: "2027-01-10" } } }).returning();
    const out = await reassignImport(david, { importJobId: r.job.id, setupId: other.setupId });
    expect(out.moved).toBe((await sugg(r.sourceId)).length);
    const now = (await db.query.suggestions.findFirst({ where: eq(schema.suggestions.id, card!.id) }))!;
    expect(now).toMatchObject({ setupId: other.setupId, accountId: other.accountId, objectId: null, objectType: null });
    expect((now.payload as { resolved: Record<string, unknown> }).resolved).toEqual({ dueDate: "2027-01-10" });
    expect(await audit(card!.id, "suggestion.moved")).toHaveLength(1);
    await discardImport(david, { importJobId: r.job.id, sure: "on" });
    expect(await sugg(r.sourceId)).toHaveLength(0);
  });

  it("eine gesperrte Quelle lässt sich weder umhängen noch löschen", async () => {
    const r = await imp(false);
    await db.update(schema.sources).set({ isLocked: true }).where(eq(schema.sources.id, r.sourceId));
    await expect(reassignImport(david, { importJobId: r.job.id, setupId: other.setupId })).rejects.toThrow(/gesperrt/);
    await expect(discardImport(david, { importJobId: r.job.id, sure: "on" })).rejects.toThrow(/gesperrt/);
    expect((await sourceOf(r.sourceId))!.setupId).toBe(seedSetup);
  });

  it("solange eine Auswertung läuft, wird weder umgehängt noch gelöscht; eine alte, hängen gebliebene Auswertung blockiert nicht", async () => {
    const r = await imp(false);
    const [run] = await db.insert(schema.aiJobs).values({ workspaceId: david.workspaceId, type: "EINGANG", actorUserId: david.userId, setupId: null, provider: "test", model: "test", promptVersion: "t", inputHash: "x", inputChars: 1, dedupeKey: `lauf-${u()}`, status: "GESTARTET" } as typeof schema.aiJobs.$inferInsert).returning();
    await expect(reassignImport(david, { importJobId: r.job.id, setupId: other.setupId })).rejects.toThrow(/läuft noch eine Auswertung/);
    await expect(discardImport(david, { importJobId: r.job.id, sure: "on" })).rejects.toThrow(/läuft noch eine Auswertung/);
    await db.update(schema.aiJobs).set({ startedAt: new Date(Date.now() - 20 * 60_000) }).where(eq(schema.aiJobs.id, run!.id));
    await expect(discardImport(david, { importJobId: r.job.id, sure: "on" })).resolves.toMatchObject({ ignored: false });
    await db.update(schema.aiJobs).set({ status: "FEHLER" }).where(eq(schema.aiJobs.id, run!.id));
  });

  it("was einzeln woandershin verschoben wurde oder aus mehreren Quellen stammt, zieht nicht mit und wird gezählt", async () => {
    const r = await imp();
    const extra = await imp(false);
    const all = await sugg(r.sourceId);
    const [tplRow] = all;
    const clone = async (patch: Record<string, unknown>) => {
      const { id: _i, ...rest } = tplRow!;
      void _i;
      return (await db.insert(schema.suggestions).values({ ...rest, dedupeKey: `k-${u()}`, ...patch }).returning())[0]!;
    };
    const moved = await clone({ setupId: sameAccount.setupId });
    const multi = await clone({ sourceIds: [r.sourceId, extra.sourceId] });
    const out = await reassignImport(david, { importJobId: r.job.id, setupId: other.setupId });
    expect(out).toMatchObject({ moved: all.length, elsewhere: 2, kept: 0 });
    expect((await db.query.suggestions.findFirst({ where: eq(schema.suggestions.id, moved.id) }))!.setupId).toBe(sameAccount.setupId);
    expect((await db.query.suggestions.findFirst({ where: eq(schema.suggestions.id, multi.id) }))!.setupId).toBe(seedSetup);
  });

  it("eine beim alten Kunden aus der Prüfliste angelegte Person wird beim Kundenwechsel gemeldet", async () => {
    const r = await imp(false);
    await db.insert(schema.mergeReviewItems).values({ workspaceId: david.workspaceId, importJobId: r.job.id, mentionedName: "Petra Probe (fiktiv)", status: "NEUE_PERSON" } as typeof schema.mergeReviewItems.$inferInsert);
    expect((await reassignImport(david, { importJobId: r.job.id, setupId: sameAccount.setupId })).persons).toBe(0);
    expect((await reassignImport(david, { importJobId: r.job.id, setupId: other.setupId })).persons).toBe(1);
  });

  it("zwei gleichzeitige Anfragen: nur eine gilt", async () => {
    const r = await imp(false);
    const res = await Promise.allSettled([discardImport(david, { importJobId: r.job.id, sure: "on" }), reassignImport(david, { importJobId: r.job.id, setupId: other.setupId })]);
    expect(res.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const job = await jobOf(r.job.id);
    if (job) expect((await sourceOf(r.sourceId))!.setupId).toBe(other.setupId);
    else expect(await sourceOf(r.sourceId)).toBeUndefined();
  });

  it("steckt die Quelle schon in einer Unterlage, wird nicht gelöscht", async () => {
    const r = await imp(false);
    const av = await db.query.artifactVersions.findFirst();
    if (!av) return; // ohne Unterlage in den Testdaten gibt es nichts zu prüfen
    const before = av.sourceIds;
    await db.update(schema.artifactVersions).set({ sourceIds: [...before, r.sourceId] }).where(eq(schema.artifactVersions.id, av.id));
    await expect(discardImport(david, { importJobId: r.job.id, sure: "on" })).rejects.toThrow(/an anderer Stelle verwendet/);
    expect(await sourceOf(r.sourceId)).toBeDefined();
    expect(await jobOf(r.job.id)).toBeDefined();
    await db.update(schema.artifactVersions).set({ sourceIds: before }).where(eq(schema.artifactVersions.id, av.id));
  });

  it("ein Weg: die Karte zieht nach derselben Regel um wie beim Verschieben an der Karte selbst", () => {
    const svc = readFileSync(path.join(process.cwd(), "src/modules/imports/service.ts"), "utf8");
    const eingang = readFileSync(path.join(process.cwd(), "src/modules/eingang/service.ts"), "utf8");
    expect(svc).toMatch(/set\(cardMovePatch\(s, ctx\)\)/);
    expect(eingang.match(/cardMovePatch\(s, ctx\)/g)).toHaveLength(1);
    expect(eingang).toMatch(/export function cardMovePatch/);
    // die vorhandenen Wege an der Karte nehmen den offenen Importauftrag mit
    expect(eingang.match(/update\(schema\.importJobs\)/g)!.length).toBeGreaterThanOrEqual(2);
  });

  it("ignorieren: nur die Kennung wird gespeichert, je Person getrennt, wiederholbar und rücknehmbar", async () => {
    const id = `AAMk-${u()}`;
    await ignoreMailboxItem(david, { kind: "MAIL", externalId: id });
    await ignoreMailboxItem(david, { kind: "MAIL", externalId: id });
    await ignoreMailboxItem(david, { kind: "CHAT", externalId: id });
    expect((await ignoredMailboxKeys(david)).has(`MAIL:${id}`)).toBe(true);
    expect((await ignoredMailboxKeys(david)).has(`TERMIN:${id}`)).toBe(false);
    expect((await ignoredMailboxKeys(lars)).has(`MAIL:${id}`)).toBe(false);
    const rows = await db.query.mailboxIgnored.findMany({ where: and(eq(schema.mailboxIgnored.userId, david.userId), eq(schema.mailboxIgnored.externalId, id)) });
    expect(rows).toHaveLength(2);
    expect(Object.keys(rows[0]!).sort()).toEqual(["createdAt", "externalId", "id", "kind", "userId", "workspaceId"]);
    await unignoreMailboxItem(lars, { kind: "MAIL", externalId: id });
    expect((await ignoredMailboxKeys(david)).has(`MAIL:${id}`)).toBe(true);
    await unignoreMailboxItem(david, { kind: "MAIL", externalId: id });
    expect((await ignoredMailboxKeys(david)).has(`MAIL:${id}`)).toBe(false);
    expect((await ignoredMailboxKeys(david)).has(`CHAT:${id}`)).toBe(true);
    await expect(ignoreMailboxItem(david, { kind: "DATEI", externalId: id })).rejects.toThrow();
    await expect(ignoreMailboxItem(david, { kind: "MAIL", externalId: "" })).rejects.toThrow();
  });

  describe("Seite", () => {
    const page = readFileSync(path.join(process.cwd(), "src/app/eingang/page.tsx"), "utf8");
    it("jeder zu prüfende Import lässt sich umhängen und verwerfen; ohne Projekt gibt es keinen Bestätigen-Knopf, der scheitern müsste", () => {
      expect(page).toMatch(/action=\{reassignImportAction\}/);
      expect(page).toMatch(/action=\{discardImportAction\}/);
      expect(page).toMatch(/name="sure" required/);
      expect(page).toMatch(/\{j\.setupId \? \(\s*<form action=\{confirmImportAction\}/);
    });
    it("die Postfach-Auswahl blendet Ignoriertes aus, zeigt es auf Wunsch und holt es zurück", () => {
      expect(page).toMatch(/selectable\.filter\(\(it\) => isIgnored\(it\) === showIgnored\)/);
      expect(page).toMatch(/action=\{ignoreMailboxItemAction\}/);
      expect(page).toMatch(/action=\{unignoreMailboxItemAction\}/);
      expect(page).toMatch(/Ignorierte anzeigen/);
    });
  });
});

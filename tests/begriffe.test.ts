import { globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { groupNotifications, listNotifications, notify, unreadCount } from "@/modules/notifications/service";
import { buildRound } from "@/modules/rounds/service";
import { actorFor, ensureSeed } from "./helpers";

/** e138: ein Wort je Sache (docs/begriffe.md) – alte Doppelbegriffe tauchen in Oberflächentexten nicht mehr auf. */
const FORBIDDEN = ["Zielsetup", "Assignmentmanager", "Kundenakte", "Naheliegende Züge", "Neuer Vorgang", "Vorgang anlegen oder anfragen", ">Auftragseingang", "\"Auftragseingang", "konvertiert\"", "Angebot/Auftrag<"];

function uiLines(): { file: string; line: string }[] {
  const files = [...globSync("src/app/**/*.tsx"), ...globSync("src/components/**/*.tsx")];
  return files.flatMap((file) => readFileSync(file, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).map((line) => ({ file, line })));
}

describe("e138: Begriffe, gebündelte Hinweise, Principal-Sicht", () => {
  it("B01: keine alten Doppelbegriffe in Oberflächentexten", () => {
    const hits = uiLines().filter(({ line }) => FORBIDDEN.some((w) => line.includes(w))).map(({ file, line }) => `${file}: ${line.trim().slice(0, 120)}`);
    expect(hits).toEqual([]);
  });

  it("B02: Adressen heißen wie die Sache; alte Adressen leiten weiter", () => {
    const cfg = readFileSync("next.config.ts", "utf8");
    for (const [from, to] of [["/bedarfe/:path*", "/chancen/:path*"], ["/vorgaenge/:path*", "/aufgaben/:path*"], ["/auftragseingang", "/angebot-bestellung"]]) expect(cfg).toContain(`source: "${from}", destination: "${to}"`);
    expect(globSync("src/app/bedarfe/**").length + globSync("src/app/vorgaenge/**").length + globSync("src/app/auftragseingang/**").length).toBe(0);
  });

  it("B03: je Sache ein aktueller Hinweis – der neue ersetzt ältere ungelesene, die Liste fasst zusammen", async () => {
    const s = await ensureSeed();
    const nina = await actorFor("nina");
    const link = `/einsaetze/e138-${Date.now().toString(36)}#checkins`;
    await notify(db, { workspaceId: s.workspaceId, userIds: [s.users.nina], kind: "ZUGEWIESEN", title: "Fälliger Check-in (fiktiv)", link });
    const before = await unreadCount(nina);
    await notify(db, { workspaceId: s.workspaceId, userIds: [s.users.nina], kind: "UEBERFAELLIG", title: "Überfälliger Check-in (fiktiv)", link });
    expect(await unreadCount(nina)).toBe(before); // ersetzt, nicht dazu
    const mine = (await listNotifications(nina, 500)).filter((n) => n.link === link);
    expect(mine).toHaveLength(2);
    expect(mine.filter((n) => !n.readAt).map((n) => n.kind)).toEqual(["UEBERFAELLIG"]);
    const groups = groupNotifications(await listNotifications(nina, 500)).filter((g) => g.link.split("#")[0] === link.split("#")[0]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.kind).toBe("UEBERFAELLIG");
    expect(groups[0]!.earlier.map((e) => e.kind)).toEqual(["ZUGEWIESEN"]);
    await db.delete(schema.notifications).where(eq(schema.notifications.link, link));
  });

  it("B04: Kundenrunde – Principal ohne eigene Kundenverantwortung sieht ersatzweise die Kunden seiner BDs, nur lesend", async () => {
    const petra = await actorFor("petra");
    const r = await buildRound(petra);
    expect(typeof r.fallback).toBe("boolean");
    if (r.fallback) for (const g of r.groups) for (const a of g.accounts) expect(a.mayPrepare).toBe(false);
  });
});

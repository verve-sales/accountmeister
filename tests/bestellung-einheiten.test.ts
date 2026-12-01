import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { detectPositions } from "@/modules/o2o/parse";
import { resolvePersonMoco } from "@/modules/o2o/moco";
import type { MocoFullClient, MocoUser } from "@/modules/moco/client";
import { actorFor, ensureSeed } from "./helpers";

/** e110: Positionen in „Power Unit“ und Moco-Nutzer per Name. Nur fiktive Daten. */
const uniq = () => Date.now().toString(36) + Math.floor(Math.random() * 1000);

describe("e110 Bestellpositionen mit Einheit „Power Unit“", () => {
  it("zwei Leistungspositionen werden erkannt, Reisekostenzeilen nicht", () => {
    const text = [
      "Pos Material Beschreibung Liefertermin Menge Einheit Preis Gesamt",
      "1 DL Business Analyst (System Fiktiva) 2027-01-01 - 2027-",
      "12-31 120 \"Power",
      "Unit",
      "1,260.00 151,200.00",
      "2 DL Reisekosten 2027-01-01 - 2027-12-31 1 Unit 1.00 1.00",
      "3 DL Business Analyst (System Beispiel) 2027-01-01 - 2027-",
      "12-31 120 \"Power",
      "Unit",
      "1,260.00 151,200.00",
      "4 DL Reisekosten 2027-01-01 - 2027-12-31 1 Unit 1.00 1.00",
    ].join("\n");
    const pos = detectPositions(text);
    expect(pos.map((p) => [p.start, p.end, p.days, p.rate, p.total])).toEqual([
      ["2027-01-01", "2027-12-31", 120, 1260, 151200],
      ["2027-01-01", "2027-12-31", 120, 1260, 151200],
    ]);
  });
});

describe("e110 Moco-Nutzer der Person", () => {
  const users: MocoUser[] = [
    { id: 9101, firstname: "Frieda", lastname: "Fiktivia", email: "frieda@fiktiv.example", active: true, external: true, unit: { id: 1, name: "Freelancer" }, role: null },
    { id: 9102, firstname: "Gleich", lastname: "Name", email: null, active: true, external: true, unit: null, role: null },
    { id: 9103, firstname: "Gleich", lastname: "Name", email: null, active: true, external: true, unit: null, role: null },
  ];
  const client = { users: async () => users } as unknown as MocoFullClient;

  it("ohne gemerkte ID: eindeutiger Name wird gefunden und gemerkt; doppelter Name nicht", async () => {
    const s = await ensureSeed();
    const tag = uniq();
    const [a] = await db.insert(schema.freelancers).values({ workspaceId: s.workspaceId, createdBy: (await actorFor("clemens")).userId, displayName: "Frieda Fiktivia" }).returning();
    // Dublette mit derselben ID darf es schon geben – dann nur nicht erneut merken
    await db.update(schema.freelancers).set({ mocoUserId: null }).where(eq(schema.freelancers.mocoUserId, 9101));
    expect(await resolvePersonMoco(client, { internalUserId: null, freelancerId: a!.id, personName: null })).toBe(9101);
    expect((await db.query.freelancers.findFirst({ where: eq(schema.freelancers.id, a!.id) }))?.mocoUserId).toBe(9101);
    const [b] = await db.insert(schema.freelancers).values({ workspaceId: s.workspaceId, createdBy: (await actorFor("clemens")).userId, displayName: `Gleich Name` }).returning();
    expect(await resolvePersonMoco(client, { internalUserId: null, freelancerId: b!.id, personName: null })).toBeNull();
    const [c] = await db.insert(schema.freelancers).values({ workspaceId: s.workspaceId, createdBy: (await actorFor("clemens")).userId, displayName: `Niemand ${tag.replace(/\d/g, "x")}` }).returning();
    expect(await resolvePersonMoco(client, { internalUserId: null, freelancerId: c!.id, personName: null })).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { db, schema } from "@/db/client";
import { loadActor } from "@/modules/identity/actor";
import { createOpportunity } from "@/modules/opportunities/service";
import { listComments } from "@/modules/comments/service";
import { Comments } from "@/components/Work";
import { actorFor, ensureSeed } from "./helpers";

// e190: Die Einsatzakte zeigt die Kommentare der Chance. Wer die Akte sieht, aber nicht die Chance, bekommt den Block
// nicht – statt dass die ganze Seite mit einem Fehler abbricht. Nur fiktive Daten.
const u = () => Math.random().toString(36).slice(2, 8);

describe("e190 Kommentar-Block ohne Zugriff auf das Objekt", () => {
  it("ohne Zugriff: kein Block und kein Fehler; die Kommentare selbst bleiben verschlossen. BD: Block wie bisher", async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const opp = await createOpportunity(david, { setupId: s.setupId, title: `Kommentar-Zugriff ${u()}`, needDescription: "Bedarf für den Test des Kommentar-Blocks, fiktiv.", kind: "VERVE_EXPERTE", ownerUserId: david.userId });
    // jemand ohne Rolle und ohne Team: sieht die Chance nicht (seit e191 liest das Backoffice Chancen mit)
    const [nu] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `gast-${u()}@verve.example`, displayName: `Gabi Gast ${u()} (fiktiv)` }).returning();
    const guest = (await loadActor(nu!.id))!;
    await expect(listComments(guest, "CHANCE", opp.id)).rejects.toThrow(/nicht gefunden oder keine Berechtigung/);
    expect(await Comments({ actor: guest, subjectType: "CHANCE", subjectId: opp.id, back: "/einsaetze/x" })).toBeNull();
    expect(await Comments({ actor: david, subjectType: "CHANCE", subjectId: opp.id, back: "/einsaetze/x" })).not.toBeNull();
  });
});

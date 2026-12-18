import { describe, expect, it } from "vitest";
import { db, schema } from "@/db/client";
import { loadActor } from "@/modules/identity/actor";
import { ensureBackofficeTeam } from "@/modules/conversion/profile";
import { createOpportunity } from "@/modules/opportunities/service";
import { listComments } from "@/modules/comments/service";
import { Comments } from "@/components/Work";
import { actorFor, ensureSeed } from "./helpers";

// e190: Die Einsatzakte zeigt die Kommentare der Chance. Das Backoffice sieht die Einsatzakte, aber nicht die Chance –
// der Block bleibt dann weg, statt dass die ganze Seite mit einem Fehler abbricht. Nur fiktive Daten.
const u = () => Math.random().toString(36).slice(2, 8);

describe("e190 Kommentar-Block ohne Zugriff auf das Objekt", () => {
  it("Backoffice: kein Block und kein Fehler; die Kommentare selbst bleiben verschlossen. BD: Block wie bisher", async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const opp = await createOpportunity(david, { setupId: s.setupId, title: `Kommentar-Zugriff ${u()}`, needDescription: "Bedarf für den Test des Kommentar-Blocks, fiktiv.", kind: "VERVE_EXPERTE", ownerUserId: david.userId });
    const [bu] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `bo-${u()}@verve.example`, displayName: `Bea Beleg ${u()} (fiktiv)` }).returning();
    const team = await ensureBackofficeTeam(s.workspaceId);
    await db.insert(schema.teamMembers).values({ teamId: team.id, userId: bu!.id, role: "MITGLIED" }).onConflictDoNothing();
    const backoffice = (await loadActor(bu!.id))!;
    await expect(listComments(backoffice, "CHANCE", opp.id)).rejects.toThrow(/nicht gefunden oder keine Berechtigung/);
    expect(await Comments({ actor: backoffice, subjectType: "CHANCE", subjectId: opp.id, back: "/einsaetze/x" })).toBeNull();
    expect(await Comments({ actor: david, subjectType: "CHANCE", subjectId: opp.id, back: "/einsaetze/x" })).not.toBeNull();
  });
});

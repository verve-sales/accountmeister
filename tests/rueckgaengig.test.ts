import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { changeActionStatus, undoActionDone } from "@/modules/actions/service";
import { actorFor, ensureSeed } from "./helpers";

describe("e81 Rückgängig nach Erledigt", () => {
  it("nimmt eine eben erledigte Aufgabe zurück; nach 15 Minuten und für Fremde nicht", async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const [a] = await db.insert(schema.actions).values({ workspaceId: s.workspaceId, setupId: s.setupId, title: "Rückruf vereinbaren (fiktiv)", ownerUserId: david.userId, status: "ANGENOMMEN", createdBy: david.userId }).returning();
    const done = await changeActionStatus(david, a!.id, { status: "ERLEDIGT", version: a!.version, result: "" });
    expect(done.status).toBe("ERLEDIGT");
    await expect(undoActionDone(await actorFor("lars"), a!.id)).rejects.toThrow();
    const back = await undoActionDone(david, a!.id);
    expect(back.status).toBe("ANGENOMMEN");
    await expect(undoActionDone(david, a!.id)).rejects.toThrow(/nicht \(mehr\) erledigt/);
    const again = await changeActionStatus(david, a!.id, { status: "ERLEDIGT", version: back.version, result: "" });
    await db.update(schema.actions).set({ updatedAt: new Date(Date.now() - 16 * 60 * 1000) }).where(eq(schema.actions.id, again.id));
    await expect(undoActionDone(david, a!.id)).rejects.toThrow(/15 Minuten/);
  });
});

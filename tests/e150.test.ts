import { describe, expect, it } from "vitest";
import { db, schema } from "@/db/client";
import { loadActor } from "@/modules/identity/actor";
import { ForbiddenError } from "@/lib/errors";
import { canRunMocoImport } from "@/modules/moco/import";
import { remindMissingTimesheets } from "@/modules/timesheets/service";
import { actorFor, ensureSeed } from "./helpers";

const u = () => Math.random().toString(36).slice(2, 8);

describe("e150: Sales Operations stößt Moco-Import und Abgleich an", () => {
  it("M01: Recht für Geschäftsführung, Principal und Sales Operations – nicht für BD", async () => {
    const s = await ensureSeed();
    const [row] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, displayName: `Sina Sync ${u()} (fiktiv)`, email: `${u()}@example.invalid`, status: "ACTIVE" }).returning();
    await db.insert(schema.roleAssignments).values({ workspaceId: s.workspaceId, userId: row!.id, role: "SALES_OPS", scope: "WORKSPACE" });
    const ops = (await loadActor(row!.id))!;
    expect(canRunMocoImport(ops)).toBe(true);
    expect(canRunMocoImport(await actorFor("clemens"))).toBe(true);
    expect(canRunMocoImport(await actorFor("petra"))).toBe(true);
    expect(canRunMocoImport(await actorFor("david"))).toBe(false);
  });

  it("M02: Sammelerinnerung für Timesheets macht nur das Backoffice", async () => {
    await expect(remindMissingTimesheets(await actorFor("david"))).rejects.toBeInstanceOf(ForbiddenError);
  });
});

import { describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { loadActor } from "@/modules/identity/actor";
import { actOnWorkItem, createWorkItem, listMyWork, myTeamLinks } from "@/modules/work/service";
import { ensureDefaultTeams } from "@/modules/work/teams";
import { unreadCount } from "@/modules/notifications/service";
import { listRenewalCards } from "@/modules/engagements/care";
import { listDrift } from "@/modules/gleichlauf/service";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { actorFor, ensureSeed } from "./helpers";

const u = () => Math.random().toString(36).slice(2, 8);
async function ops(workspaceId: string, name: string) {
  const [row] = await db.insert(schema.users).values({ workspaceId, displayName: name, email: `${u()}@example.invalid`, status: "ACTIVE" }).returning();
  await db.insert(schema.roleAssignments).values({ workspaceId, userId: row!.id, role: "SALES_OPS", scope: "WORKSPACE" });
  return (await loadActor(row!.id))!;
}

describe("e144: Aufgaben ans Team kommen beim Team an", () => {
  it("T01: Sales Operations sieht das Team im Menü, die Aufgabe in der Liste und an der Glocke; nach dem Übernehmen ist der Hinweis der anderen erledigt", async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const a = await ops(s.workspaceId, `Olga Ops ${u()} (fiktiv)`);
    const b = await ops(s.workspaceId, `Otto Ops ${u()} (fiktiv)`);
    await ensureDefaultTeams(s.workspaceId);
    const team = (await db.query.teams.findFirst({ where: and(eq(schema.teams.workspaceId, s.workspaceId), eq(schema.teams.key, "SALES_OPS")) }))!;
    expect((await myTeamLinks(a)).map((t) => t.id)).toContain(team.id); // Mitglied über die Rolle, ohne Eintrag in team_members
    const before = await unreadCount(b);
    const w = await createWorkItem(david, { title: `Konditionen bestätigt ${u()} (fiktiv)`, description: "", subjectType: "OHNE", subjectId: "", target: `team:${team.id}`, serviceTypeId: "", dueDate: plusDaysIso(todayIso(), 3), priority: "HOCH" });
    expect((await listMyWork(a)).queue.map((q) => q.id)).toContain(w.id);
    expect(await unreadCount(b)).toBe(before + 1);
    await actOnWorkItem(a, w.id, { action: "ANNEHMEN", version: w.version });
    expect((await listMyWork(a)).assigned.map((q) => q.id)).toContain(w.id);
    expect((await listMyWork(b)).queue.map((q) => q.id)).not.toContain(w.id);
    const open = await db.query.notifications.findMany({ where: and(eq(schema.notifications.userId, b.userId), eq(schema.notifications.link, `/aufgaben/${w.id}`), eq(schema.notifications.kind, "TEAM_EINGANG"), isNull(schema.notifications.readAt)) });
    expect(open).toHaveLength(0);
  });

  it("T02: Gleichlauf nennt je Zeile, ob die angemeldete Person selbst entscheiden darf", async () => {
    const s = await ensureSeed();
    const a = await ops(s.workspaceId, `Ina Ops ${u()} (fiktiv)`);
    const ceo = await actorFor("clemens");
    const [h] = await db.insert(schema.mocoHints).values({ workspaceId: s.workspaceId, subjectType: "PROJEKT", subjectId: null, kind: "NEUES_PROJEKT", title: `Neues Projekt in Moco ${u()} (fiktiv)`, payload: {}, dedupeKey: `e144:${u()}`, status: "OFFEN" }).returning();
    const rowOps = (await listDrift(a)).rows.find((r) => r.hint?.id === h!.id)!;
    const rowCeo = (await listDrift(ceo)).rows.find((r) => r.hint?.id === h!.id)!;
    expect(rowOps.canDecide).toBe(true); // e150: Sales Operations darf Moco-Import und Abgleich anstoßen
    expect(rowCeo.canDecide).toBe(true);
    await db.update(schema.mocoHints).set({ status: "VERWORFEN", resolvedAt: new Date() }).where(eq(schema.mocoHints.id, h!.id));
  });

  it("T03: „anzustoßen“ kommt überall aus den Verlängerungskarten", async () => {
    const ceo = await actorFor("clemens");
    const cards = await listRenewalCards(ceo);
    expect(cards.every((c) => !!c.engagementId && (c.mode === "ANSTOSSEN" || c.mode === "ENTSCHEIDEN"))).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { isReadOnlyFor, loadActor, viewsOnly } from "@/modules/identity/actor";
import { canCreateSetup, canEditSetup, canViewAccount, canViewSetup, canViewSource, loadSetupContext } from "@/modules/identity/authz";
import { ensureBackofficeTeam } from "@/modules/conversion/profile";
import { getAccount } from "@/modules/accounts/service";
import { createOpportunity } from "@/modules/opportunities/service";
import { listComments, canComment } from "@/modules/comments/service";
import { createSos, sosKindValues } from "@/modules/sos/service";
import { resolveContext } from "@/modules/assistant/service";
import { suggestFormFields } from "@/modules/strategy/formsuggest";
import { readsAlongOnly } from "@/modules/identity/actor";
import { actorFor, ensureSeed } from "./helpers";

// e191: Das Backoffice liest Kundenakten, Projekte und Chancen arbeitsraumweit mit – ohne Bearbeitungsrechte.
// Marge, Kompetenzen und Rohquellen folgen ihren eigenen Regeln. Nur fiktive Daten.
const u = () => Math.random().toString(36).slice(2, 8);

describe("e191 Backoffice liest mit", () => {
  it("sieht Kunde, Projekt und Chance, bearbeitet nichts; Rohquellen bleiben zu; ohne Team ändert sich nichts", async () => {
    const s = await ensureSeed();
    const david = await actorFor("david");
    const opp = await createOpportunity(david, { setupId: s.setupId, title: `Backoffice liest ${u()}`, needDescription: "Bedarf für den Test der Backoffice-Leserechte, fiktiv.", kind: "VERVE_EXPERTE", ownerUserId: david.userId });
    const [bu] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `bo-${u()}@verve.example`, displayName: `Bea Beleg ${u()} (fiktiv)` }).returning();
    const [nu] = await db.insert(schema.users).values({ workspaceId: s.workspaceId, email: `gast-${u()}@verve.example`, displayName: `Gabi Gast ${u()} (fiktiv)` }).returning();
    const before = (await loadActor(bu!.id))!;
    expect(before.backoffice).toBeUndefined();
    const team = await ensureBackofficeTeam(s.workspaceId);
    await db.insert(schema.teamMembers).values({ teamId: team.id, userId: bu!.id, role: "MITGLIED" }).onConflictDoNothing();
    const bo = (await loadActor(bu!.id))!;
    const guest = (await loadActor(nu!.id))!;
    expect(bo.backoffice).toBe(true);
    expect(guest.backoffice).toBeUndefined();

    const setup = (await db.query.projectSetups.findFirst({ where: eq(schema.projectSetups.id, s.setupId) }))!;
    const account = (await db.query.accounts.findFirst({ where: eq(schema.accounts.id, setup.accountId) }))!;
    const ctx = (await loadSetupContext(bo, s.setupId))!;
    // sehen
    expect(canViewAccount(bo, account)).toBe(true);
    expect((await getAccount(bo, account.id)).id).toBe(account.id);
    expect(canViewSetup(bo, ctx)).toBe(true);
    expect(Array.isArray(await listComments(bo, "CHANCE", opp.id))).toBe(true);
    // nicht bearbeiten
    expect(canEditSetup(bo, ctx)).toBe(false);
    expect(canCreateSetup(bo, account)).toBe(false);
    expect(viewsOnly(bo, account.id)).toBe(true); // Kundenakte ohne Eingabefelder
    expect(isReadOnlyFor(bo, account.id)).toBe(false); // Kommentare und Aufgaben bleiben möglich
    expect(await canComment(bo, "CHANCE", opp.id)).toBe(true);
    // Rohquellen: weder Projekt- noch Kundenteam- noch arbeitsraumweite Quellen
    for (const accessClass of ["SETUP", "ACCOUNT_TEAM", "WORKSPACE", "PERSOENLICH"] as const) {
      expect(canViewSource(bo, { workspaceId: s.workspaceId, isLocked: false, ownerUserId: david.userId, accessClass } as never, ctx)).toBe(false);
    }
    // anderer Arbeitsraum bleibt zu
    expect(canViewAccount(bo, { ...account, workspaceId: "anderer-arbeitsraum" })).toBe(false);
    // ohne Team: wie bisher nichts
    expect(canViewAccount(guest, account)).toBe(false);
    await expect(getAccount(guest, account.id)).rejects.toThrow();
    expect(canViewSetup(guest, (await loadSetupContext(guest, s.setupId))!)).toBe(false);
    expect(viewsOnly(guest, account.id)).toBe(false);
    // Dienste, deren einzige Hürde „sehen“ war: SOS, KI-Formularvorschlag, Assistent im Kundenkontext
    expect(readsAlongOnly(bo, account.id)).toBe(true);
    expect(readsAlongOnly(david, account.id)).toBe(false);
    await expect(createSos(bo, { accountId: account.id, kind: sosKindValues[0], title: "Test-SOS (fiktiv)", situation: "Darf das Backoffice nicht auslösen – fiktiv.", urgency: "HOCH" })).rejects.toThrow(/Backoffice liest Kundenakten mit/);
    for (const req of [{ kind: "SETUP", setupId: s.setupId, fields: [{ name: "name", label: "Name" }] }, { kind: "CHANCE", accountId: account.id, fields: [{ name: "title", label: "Titel" }] }]) {
      await expect(suggestFormFields(bo, req)).rejects.toThrow(/Backoffice liest Kundenakten mit/);
    }
    expect((await resolveContext(bo, { type: "ACCOUNT", id: account.id })).ref.type).toBe("GLOBAL");
    expect((await resolveContext(bo, { type: "SETUP", id: s.setupId })).ref.type).toBe("GLOBAL");
    expect((await resolveContext(david, { type: "SETUP", id: s.setupId })).ref.type).toBe("SETUP");
    // wer zusätzlich eine fachliche Rolle am Kunden hat, sieht die Kundenakte mit Eingabefeldern
    expect(viewsOnly({ ...bo, accountRoles: new Map([[account.id, new Set(["BD"] as const)]]) } as never, account.id)).toBe(false);
  });
});

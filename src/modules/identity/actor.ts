import { and, eq, isNull, or, gte, lte, sql } from "drizzle-orm";
import { db, schema } from "@/db/client";
import type { Role } from "@/db/schema";

/**
 * Der Akteur ist der geladene Berechtigungsstand einer Person zum Zeitpunkt der Anfrage.
 * Er wird pro Anfrage (nicht aus Caches) geladen, damit entzogene Rechte sofort wirken (Briefing 14.4).
 */
export type Actor = {
  userId: string;
  workspaceId: string;
  displayName: string;
  email: string;
  /** Arbeitsraum-weite Rollen */
  roles: ReadonlySet<Role>;
  /** Rollen mit Account-Scope: accountId -> Rollen */
  accountRoles: ReadonlyMap<string, ReadonlySet<Role>>;
  /**
   * e191: Mitglied des Teams „Backoffice“. Das Backoffice liest Kundenakten, Projekte und Chancen arbeitsraumweit mit
   * (authz.ts: canViewAccount, canViewSetup) – ohne Bearbeitungs- oder Entscheidungsrechte. Marge (nur Geschäftsführung),
   * Kompetenzdaten und Rohquellen folgen weiter ihren eigenen Regeln.
   */
  backoffice?: boolean;
};

export async function loadActor(userId: string): Promise<Actor | null> {
  const user = await db.query.users.findFirst({ where: and(eq(schema.users.id, userId), eq(schema.users.status, "ACTIVE")) });
  if (!user) return null;
  const today = sql`current_date`;
  const assignments = await db
    .select()
    .from(schema.roleAssignments)
    .where(
      and(
        eq(schema.roleAssignments.userId, userId),
        lte(schema.roleAssignments.validFrom, today),
        or(isNull(schema.roleAssignments.validTo), gte(schema.roleAssignments.validTo, today)),
      ),
    );
  const roles = new Set<Role>();
  const accountRoles = new Map<string, Set<Role>>();
  for (const a of assignments) {
    if (a.scope === "WORKSPACE") roles.add(a.role);
    else if (a.accountId) {
      const set = accountRoles.get(a.accountId) ?? new Set<Role>();
      set.add(a.role);
      accountRoles.set(a.accountId, set);
    }
  }
  const [bo] = await db.select({ id: schema.teamMembers.userId }).from(schema.teamMembers).innerJoin(schema.teams, eq(schema.teams.id, schema.teamMembers.teamId))
    .where(and(eq(schema.teamMembers.userId, userId), eq(schema.teams.workspaceId, user.workspaceId), eq(schema.teams.key, "BACKOFFICE"))).limit(1);
  return { userId: user.id, workspaceId: user.workspaceId, displayName: user.displayName, email: user.email, roles, accountRoles, ...(bo ? { backoffice: true } : {}) };
}

export function hasRole(actor: Actor, role: Role, accountId?: string): boolean {
  if (actor.roles.has(role)) return true;
  if (accountId) return actor.accountRoles.get(accountId)?.has(role) ?? false;
  return false;
}

/** Fachliche (inhaltliche) Rollen – ADMIN ist Betriebsverwaltung ohne automatischen Inhaltszugriff (16.2). */
export function hasAnyContentRole(actor: Actor): boolean {
  const content: Role[] = ["ANKER", "BD", "PRINCIPAL", "CEO", "SALES_OPS"];
  if (content.some((r) => actor.roles.has(r))) return true;
  for (const set of actor.accountRoles.values()) if (content.some((r) => set.has(r))) return true;
  return false;
}

/**
 * Coach (Etappe 33): liest mit, ändert nichts. Kundenbezogen vergeben sieht der Coach nur diese Kunden,
 * arbeitsraumweit alle. Keine Entscheidungs-, Pflege- oder Betreuungsrechte, keine Rohquellen außer Team-Freigaben.
 */
export function isCoach(actor: Actor, accountId?: string): boolean {
  return hasRole(actor, "COACH", accountId);
}

/** Nur Coach – keine weitere fachliche Rolle: Oberfläche blendet Eingaben aus (die Services lehnen sie ohnehin ab). */
export function isReadOnlyActor(actor: Actor): boolean {
  if (!isCoach(actor) && ![...actor.accountRoles.values()].some((s) => s.has("COACH"))) return false;
  const other: Role[] = ["ANKER", "BD", "PRINCIPAL", "CEO", "SALES_OPS"];
  if (other.some((r) => actor.roles.has(r))) return false;
  for (const set of actor.accountRoles.values()) if (other.some((r) => set.has(r))) return false;
  return true;
}

/**
 * Nur lesend für diesen Kunden: Coach (arbeitsraumweit oder für den Kunden) ohne eine fachliche Rolle, die hier schreiben darf.
 * Wichtig für gemischte Zugänge (Coach auf echten Kunden, BD/Principal auf dem eigenen Testkunden).
 */
export function isReadOnlyFor(actor: Actor, accountId: string | null | undefined): boolean {
  if (!accountId) return isReadOnlyActor(actor);
  if (!isCoach(actor, accountId)) return false;
  const other: Role[] = ["ANKER", "BD", "PRINCIPAL", "CEO", "SALES_OPS"];
  return !other.some((r) => hasRole(actor, r, accountId));
}

/**
 * e191: Oberfläche der Kundenakte ohne Eingaben – Coach wie oben, und Backoffice ohne fachliche Rolle an diesem Kunden
 * (liest mit; die Services lehnen Änderungen ohnehin über ihre eigenen Regeln ab). Kommentare und Aufgaben bleiben dem
 * Backoffice erlaubt, deshalb zählt es NICHT in isReadOnlyFor.
 */
export function viewsOnly(actor: Actor, accountId: string): boolean {
  return isReadOnlyFor(actor, accountId) || readsAlongOnly(actor, accountId);
}

/**
 * e191: Backoffice ohne fachliche Rolle an diesem Kunden – liest mit, sonst nichts. Dienste, deren einzige Hürde „sehen“
 * ist und die mehr tun als Kommentar oder Aufgabe (SOS, KI-Vorschläge, Assistent im Kundenkontext, Eingang), fragen hier.
 */
export function readsAlongOnly(actor: Actor, accountId: string): boolean {
  if (!actor.backoffice) return false;
  const other: Role[] = ["ANKER", "BD", "PRINCIPAL", "CEO", "SALES_OPS"];
  return !other.some((r) => hasRole(actor, r, accountId));
}

/** Sales Operations (Etappe 22): bereitet vor, pflegt und hält nach – arbeitsraumweit, ohne Entscheidungsrechte. */
export function isSalesOps(actor: Actor): boolean {
  return actor.roles.has("SALES_OPS");
}

/** Nur Sales Operations, keine weitere fachliche Rolle (weder arbeitsraumweit noch kundenbezogen). */
export function isSalesOpsOnly(actor: Actor): boolean {
  if (!actor.roles.has("SALES_OPS")) return false;
  const deciding: Role[] = ["ANKER", "BD", "PRINCIPAL", "CEO"];
  if (deciding.some((r) => actor.roles.has(r))) return false;
  for (const set of actor.accountRoles.values()) if (deciding.some((r) => set.has(r))) return false;
  return true;
}

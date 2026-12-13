import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { getConfig } from "@/lib/config";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { hasRole, type Actor } from "@/modules/identity/actor";

/**
 * e129 Kompetenzen – die eine Stelle, an der entschieden wird, wer was darf. Grundsatz: alles ist verboten, was hier
 * nicht ausdrücklich erlaubt ist. Seiten, Aktionen und Dienste fragen ausschließlich diese Funktionen.
 *
 * Beziehung zur Person:
 *  - SELF: die Person selbst
 *  - LEAD: der Akteur leitet ein aktives Team, in dem die Person Mitglied ist. Teamleitungen untereinander sehen sich
 *          nicht; die Daten einer Teamleitung sieht außer ihr selbst nur die Geschäftsführung.
 *  - CEO:  Geschäftsführung (sieht alle)
 *  - NONE: alle anderen – auch Sales Operations, Backoffice, Verwaltung (ADMIN) und Coach
 */
export type Relation = "SELF" | "LEAD" | "CEO" | "NONE";

export const PERSON_CAPS = ["person.view", "person.assignProfile", "person.confirm", "person.goals", "person.accessLog", "person.cvUpload", "person.selfAssess"] as const;
export type PersonCap = (typeof PERSON_CAPS)[number];
export const AREA_CAPS = ["catalog.view", "catalog.import", "catalog.edit", "profiles.viewAll", "profiles.manage", "roster.view", "exchange.run", "terms.manage", "academy.persons"] as const;
export type AreaCap = (typeof AREA_CAPS)[number];

/** Erlaubnisse je Beziehung. Was hier nicht steht, ist verboten. */
const PERSON_MATRIX: Record<PersonCap, ReadonlyArray<Relation>> = {
  "person.view": ["SELF", "LEAD", "CEO"],
  "person.assignProfile": ["LEAD", "CEO"],
  "person.confirm": ["LEAD", "CEO"], // nie für sich selbst – auch nicht die Geschäftsführung
  "person.goals": ["LEAD", "CEO"],
  "person.accessLog": ["SELF", "CEO"],
  // e172: CV-Datei hochladen und Vorschläge anlegen – nicht die Person selbst (Ausnahme wie bei Profilen: die
  // Geschäftsführung hat niemanden über sich, siehe CEO_SELF); für Teamleitungen nur die Geschäftsführung
  // (eine Teamleitung ist für keine andere Teamleitung LEAD)
  "person.cvUpload": ["LEAD", "CEO"],
  // e172: einschätzen kann sich nur die Person selbst – niemand für einen anderen, auch nicht die Geschäftsführung
  "person.selfAssess": ["SELF"],
};
/** Die Geschäftsführung hat niemanden über sich: Profile und Ziele darf sie auch für sich selbst pflegen. */
const CEO_SELF: ReadonlyArray<PersonCap> = ["person.assignProfile", "person.goals", "person.cvUpload"];

const isCeo = (a: Actor) => hasRole(a, "CEO");

/** Teams, die der Akteur leitet (aktiv, im eigenen Arbeitsraum, ohne das Funktionsteam Sales Operations). */
async function ledTeamIds(actor: Actor): Promise<string[]> {
  const rows = await db.query.teamMembers.findMany({ where: and(eq(schema.teamMembers.userId, actor.userId), eq(schema.teamMembers.role, "LEITUNG")), columns: { teamId: true } });
  if (!rows.length) return [];
  const teams = await db.query.teams.findMany({ where: and(inArray(schema.teams.id, rows.map((r) => r.teamId)), eq(schema.teams.workspaceId, actor.workspaceId), eq(schema.teams.isActive, true)), columns: { id: true, key: true } });
  return teams.filter((t) => t.key !== "SALES_OPS").map((t) => t.id);
}

export async function isTeamLead(actor: Actor): Promise<boolean> {
  return (await ledTeamIds(actor)).length > 0;
}

/** Personen, deren Bereich der Akteur als Teamleitung sehen darf (ohne sich selbst, ohne Teamleitungen). */
async function ledMemberIds(actor: Actor): Promise<Set<string>> {
  const out = new Set<string>();
  const teams = await ledTeamIds(actor);
  if (!teams.length) return out;
  const members = await db.query.teamMembers.findMany({ where: inArray(schema.teamMembers.teamId, teams), columns: { userId: true } });
  const ids = [...new Set(members.map((m) => m.userId))];
  if (!ids.length) return out;
  const [leads, active] = await Promise.all([
    db.query.teamMembers.findMany({ where: and(inArray(schema.teamMembers.userId, ids), eq(schema.teamMembers.role, "LEITUNG")), columns: { userId: true } }),
    db.query.users.findMany({ where: and(inArray(schema.users.id, ids), eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true } }),
  ]);
  const leadIds = new Set(leads.map((l) => l.userId));
  for (const u of active) if (!leadIds.has(u.id) && u.id !== actor.userId) out.add(u.id);
  return out;
}

export async function relationTo(actor: Actor, subjectUserId: string): Promise<Relation> {
  if (!subjectUserId) return "NONE";
  if (subjectUserId === actor.userId) return "SELF";
  const subject = await db.query.users.findFirst({ where: and(eq(schema.users.id, subjectUserId), eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true } });
  if (!subject) return "NONE";
  if (isCeo(actor)) return "CEO";
  return (await ledMemberIds(actor)).has(subjectUserId) ? "LEAD" : "NONE";
}

export function relationAllows(relation: Relation, cap: PersonCap, actorIsCeo: boolean): boolean {
  if (PERSON_MATRIX[cap].includes(relation)) return true;
  return relation === "SELF" && actorIsCeo && CEO_SELF.includes(cap);
}

export async function canPerson(actor: Actor, cap: PersonCap, subjectUserId: string): Promise<boolean> {
  return relationAllows(await relationTo(actor, subjectUserId), cap, isCeo(actor));
}

/**
 * Wirft, wenn nicht erlaubt. Ohne Sichtrecht lautet die Antwort „nicht gefunden“ – so verrät die Anwendung nicht, ob
 * es die Person gibt. Mit Sichtrecht, aber ohne das verlangte Recht, kommt eine klare Ablehnung.
 */
export async function requirePerson(actor: Actor, cap: PersonCap, subjectUserId: string): Promise<Relation> {
  const relation = await relationTo(actor, subjectUserId);
  const ceo = isCeo(actor);
  if (!relationAllows(relation, "person.view", ceo)) throw new NotFoundError("Person");
  if (!relationAllows(relation, cap, ceo)) throw new ForbiddenError(DENIED[cap]);
  return relation;
}

const DENIED: Record<PersonCap, string> = {
  "person.view": "Diesen Bereich sehen nur die Person selbst, ihre Teamleitung und die Geschäftsführung.",
  "person.assignProfile": "Profile ordnen die Teamleitung der Person und die Geschäftsführung zu.",
  "person.confirm": "Eine Praxisbestätigung trägt die Teamleitung der Person oder die Geschäftsführung ein – nie die Person selbst.",
  "person.goals": "Entwicklungsziele hält die Teamleitung der Person oder die Geschäftsführung fest.",
  "person.accessLog": "Das Zugriffsprotokoll sehen die Person selbst und die Geschäftsführung.",
  "person.cvUpload": "Die CV-Datei lädt die Teamleitung der Person oder die Geschäftsführung hoch – für Teamleitungen nur die Geschäftsführung.",
  "person.selfAssess": "Die Selbsteinschätzung gibt nur die Person selbst ab.",
};

/**
 * e131: Solange der Austausch mit der Academy ausgeschaltet ist, führt die Geschäftsführung den Katalog hier. Sobald er
 * eingeschaltet ist, führt die Academy – dann ist der Katalog im Accountmeister schreibgeschützt.
 */
export function catalogEditable(actor: Actor, mode: string = getConfig().ACADEMY_MODE): boolean {
  return isCeo(actor) && mode === "off";
}

/** e172: Ab dem Stichtag gibt jede Person ihre Selbsteinschätzung im Accountmeister ab (Schalter ACADEMY_SELF_SOURCE). */
export function selfInAccountmeister(source: string = getConfig().ACADEMY_SELF_SOURCE): boolean {
  return source === "accountmeister";
}

export async function canArea(actor: Actor, cap: AreaCap): Promise<boolean> {
  switch (cap) {
    case "catalog.view":
      return true; // der Katalog enthält keine Personendaten
    case "catalog.import":
    case "profiles.manage":
    case "terms.manage": // e172: Zuordnungstabelle und Begriffe ohne Katalogeintrag
    case "academy.persons": // e172: wer an der Academy teilnimmt und mit welcher Rolle
      return isCeo(actor);
    case "catalog.edit":
      return catalogEditable(actor);
    case "profiles.viewAll":
    case "roster.view":
      return isCeo(actor) || (await isTeamLead(actor));
    case "exchange.run":
      return isCeo(actor) || actor.roles.has("ADMIN"); // Betrieb: Stand und Auslösen, keine Inhalte
    default:
      return false;
  }
}

const AREA_DENIED: Record<AreaCap, string> = {
  "catalog.view": "Kein Zugriff auf den Katalog.",
  "catalog.import": "Den Katalog übernimmt die Geschäftsführung.",
  "catalog.edit": "Den Katalog bearbeitet die Geschäftsführung – und nur, solange der Austausch mit der Academy ausgeschaltet ist. Danach führt ihn die Academy.",
  "profiles.viewAll": "Die Profilbibliothek sehen Teamleitungen und die Geschäftsführung.",
  "profiles.manage": "Skillprofile pflegt und gibt die Geschäftsführung frei.",
  "roster.view": "Die Personenliste sehen Teamleitungen und die Geschäftsführung.",
  "exchange.run": "Den Austausch mit der Academy steuern Geschäftsführung und Verwaltung.",
  "terms.manage": "Die Zuordnung von CV-Begriffen zum Katalog pflegt die Geschäftsführung.",
  "academy.persons": "Wer an der Academy teilnimmt und mit welcher Rolle, legt die Geschäftsführung fest.",
};

export async function requireArea(actor: Actor, cap: AreaCap): Promise<void> {
  if (!(await canArea(actor, cap))) throw new ForbiddenError(AREA_DENIED[cap]);
}

/** Alle Personen, deren Bereich der Akteur sehen darf – für Listen. Abfragen filtern damit in der Datenbank. */
export async function visibleUserIds(actor: Actor): Promise<Set<string>> {
  if (isCeo(actor)) {
    const users = await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true } });
    return new Set(users.map((u) => u.id));
  }
  const out = await ledMemberIds(actor);
  out.add(actor.userId);
  return out;
}

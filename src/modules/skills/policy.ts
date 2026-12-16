import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { getConfig } from "@/lib/config";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { ledLineTeamIds, lineMemberIds } from "@/modules/identity/line";

/**
 * e129 Kompetenzen – die eine Stelle, an der entschieden wird, wer was darf. Grundsatz: alles ist verboten, was hier
 * nicht ausdrücklich erlaubt ist. Seiten, Aktionen und Dienste fragen ausschließlich diese Funktionen.
 *
 * Beziehung zur Person:
 *  - SELF: die Person selbst
 *  - LEAD: der Akteur leitet ein aktives LINIENTEAM (e183: Kennzeichen am Team, Moco-Teams sind es von selbst), in dem
 *          die Person Mitglied ist. Die Leitung eines anderen Teams (Backoffice, Sales Operations, Arbeitsgruppen)
 *          ist keine Teamleitung im Sinne der Kompetenzen. Teamleitungen untereinander sehen sich nicht; die Daten einer Teamleitung sieht außer ihr selbst nur die Geschäftsführung.
 *  - CEO:  Geschäftsführung (sieht alle)
 *  - NONE: alle anderen – auch Sales Operations, Backoffice, Verwaltung (ADMIN) und Coach
 */
export type Relation = "SELF" | "LEAD" | "CEO" | "NONE";

export const PERSON_CAPS = ["person.view", "person.assignProfile", "person.confirm", "person.goals", "person.accessLog", "person.cvUpload", "person.selfAssess"] as const;
export type PersonCap = (typeof PERSON_CAPS)[number];
export const AREA_CAPS = ["catalog.view", "catalog.import", "catalog.edit", "profiles.viewAll", "profiles.manage", "roster.view", "exchange.run", "terms.manage", "academy.persons", "teams.line", "exchange.names"] as const;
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

export async function isTeamLead(actor: Actor): Promise<boolean> {
  return (await ledLineTeamIds(actor)).length > 0;
}

/** Personen, deren Bereich der Akteur als Teamleitung sehen darf (ohne sich selbst, ohne Teamleitungen) – die Regel steht in identity/line. */
const ledMemberIds = (actor: Actor): Promise<Set<string>> => lineMemberIds(actor);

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
    case "teams.line": // e183: welches Team fachliche Linie ist
    case "exchange.names": // e183: welche Personen hinter ausstehenden Sendungen stehen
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
  "teams.line": "Welches Team fachliche Linie ist, legt die Geschäftsführung fest.",
  "exchange.names": "Wer hinter einer ausstehenden Sendung steht, sieht nur die Geschäftsführung.",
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

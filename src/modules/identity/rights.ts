import { and, eq, inArray, isNull, or, gte } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { roleLabel } from "@/lib/labels";
import { hasAnyContentRole, hasRole, loadActor, type Actor } from "./actor";

/**
 * e94: Seite „Rechte“ (Stufe 1 des Rechte-Konzepts) – zeigt je Person, welche Rollen, Teams und Zuordnungen sie hat und
 * was sie daraus sieht und darf, jeweils mit Grund. Nur lesend: ausgewertet werden dieselben Regeln, die die Anwendung
 * heute anwendet (keine zweite Rechtelogik). Sehen dürfen Geschäftsführung und Verwaltung – und jede Person sich selbst.
 */

export function canViewRights(viewer: Actor, userId: string): boolean {
  return viewer.userId === userId || hasRole(viewer, "CEO") || viewer.roles.has("ADMIN");
}

export type Capability = { area: string; level: "alle" | "eigene" | "keine" | "ja"; text: string; reason: string };

export async function rightsOf(viewer: Actor, userId: string) {
  if (!canViewRights(viewer, userId)) throw new ForbiddenError("Rechte anderer Personen sehen Geschäftsführung und Verwaltung.");
  const user = await db.query.users.findFirst({ where: and(eq(schema.users.id, userId), eq(schema.users.workspaceId, viewer.workspaceId)) });
  if (!user) throw new NotFoundError("Person");
  const a = (await loadActor(userId)) ?? { userId, workspaceId: user.workspaceId, displayName: user.displayName, email: user.email, roles: new Set(), accountRoles: new Map() } as Actor;
  const today = new Date().toISOString().slice(0, 10);
  const assignments = await db.query.roleAssignments.findMany({ where: and(eq(schema.roleAssignments.userId, userId), or(isNull(schema.roleAssignments.validTo), gte(schema.roleAssignments.validTo, today))) });
  const accIds = [...new Set(assignments.map((r) => r.accountId).filter((x): x is string => !!x))];
  const [accs, memberships, setups, responsible, engagements] = await Promise.all([
    accIds.length ? db.query.accounts.findMany({ where: inArray(schema.accounts.id, accIds), columns: { id: true, name: true } }) : [],
    db.query.teamMembers.findMany({ where: eq(schema.teamMembers.userId, userId) }),
    db.query.setupMemberships.findMany({ where: eq(schema.setupMemberships.userId, userId) }),
    db.query.accounts.findMany({ where: and(eq(schema.accounts.workspaceId, viewer.workspaceId), eq(schema.accounts.responsibleBdUserId, userId)), columns: { id: true, name: true } }),
    db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, viewer.workspaceId), or(eq(schema.engagements.internalUserId, userId), eq(schema.engagements.bdUserId, userId))), columns: { id: true, internalUserId: true, bdUserId: true, status: true } }),
  ]);
  const teams = memberships.length ? await db.query.teams.findMany({ where: inArray(schema.teams.id, memberships.map((m) => m.teamId)) }) : [];
  const an = new Map(accs.map((x) => [x.id, x.name]));
  const ws = assignments.filter((r) => r.scope === "WORKSPACE").map((r) => ({ role: r.role, label: roleLabel[r.role] ?? r.role, since: r.validFrom, until: r.validTo }));
  const perAccount = assignments.filter((r) => r.scope === "ACCOUNT" && r.accountId).map((r) => ({ role: r.role, label: roleLabel[r.role] ?? r.role, accountId: r.accountId!, accountName: an.get(r.accountId!) ?? "?", since: r.validFrom, until: r.validTo })).sort((x, y) => x.accountName.localeCompare(y.accountName, "de"));
  const teamRows = memberships.map((m) => { const t = teams.find((x) => x.id === m.teamId); return { id: m.teamId, name: t?.name ?? "?", key: t?.key ?? "", lead: m.role === "LEITUNG", fromMoco: t?.mocoUnitId != null }; }).sort((x, y) => x.name.localeCompare(y.name, "de"));

  // Fähigkeiten – mit denselben Prüfungen wie die Anwendung
  const { isBackoffice, canSeeContractual } = await import("@/modules/conversion/profile");
  const { canUseSalesOps } = await import("@/modules/salesops/service");
  const { canUseAssignments } = await import("@/modules/assignments/service");
  const { canUseOrderIntake } = await import("@/modules/o2o/service");
  const { canRunMocoImport } = await import("@/modules/moco/import");
  const { canSetTargets } = await import("@/modules/principals/service");
  const { canClean } = await import("@/modules/cleanup/service");
  const [backoffice, contractual, assignmentsOk, intake] = await Promise.all([isBackoffice(a), canSeeContractual(a), canUseAssignments(a), canUseOrderIntake(a)]);
  const ceo = a.roles.has("CEO");
  const salesOps = a.roles.has("SALES_OPS");
  const wsPrincipal = a.roles.has("PRINCIPAL");
  const coach = a.roles.has("COACH");
  const accountSet = new Set([...perAccount.map((x) => x.accountId), ...responsible.map((x) => x.id)]);
  const caps: Capability[] = [];
  const add = (area: string, level: Capability["level"], text: string, reason: string) => caps.push({ area, level, text, reason });

  if (ceo || salesOps || wsPrincipal || coach) add("Kunden", "alle", coach && !ceo && !salesOps && !wsPrincipal ? "alle Kunden lesen" : "alle Kunden sehen", ceo ? "Geschäftsführung" : salesOps ? "Sales Operations" : wsPrincipal ? "Principal für alle Kunden" : "Coach");
  else if (a.backoffice) add("Kunden", "alle", "alle Kunden, Projekte und Chancen lesen (Kommentare und Aufgaben möglich)", "Team Backoffice");
  else if (accountSet.size || setups.length) add("Kunden", "eigene", `${accountSet.size} Kunden direkt${setups.length ? `, dazu Kunden über ${setups.length} Projektmitgliedschaften` : ""}`, "Rolle am Kunden, zuständiger BD oder Mitglied im Projekt");
  else add("Kunden", "keine", "keine Kunden", "keine Rolle an einem Kunden und keine Projektmitgliedschaft");

  const decides = ceo || ["BD", "ANKER", "PRINCIPAL"].some((r) => a.roles.has(r as never) || [...a.accountRoles.values()].some((s) => s.has(r as never)));
  add("Chancen entscheiden", decides ? (ceo ? "alle" : "eigene") : "keine", decides ? (ceo ? "an allen Kunden" : "an den eigenen Kunden") : salesOps ? "vorbereiten, nicht entscheiden" : "nein", ceo ? "Geschäftsführung" : decides ? "BD, Principal oder Kontaktpate" : salesOps ? "Sales Operations bereitet vor" : "keine Rolle mit Entscheidungsrecht");
  // e153: steht so im Code (decideRenewal) – bisher fehlte die Zeile, die Seite las sich wie „nur vorbereiten“
  add("Verlängerung bestätigen oder ablehnen", ceo || salesOps || backoffice ? "alle" : decides ? "eigene" : "keine", ceo || salesOps || backoffice ? "ja, sobald der Kunde zugesagt hat (setzt das neue Ende, auch in Moco)" : decides ? "an den eigenen Kunden" : "nein", ceo ? "Geschäftsführung" : salesOps ? "Sales Operations setzt Verlängerungen um" : backoffice ? "Backoffice" : decides ? "BD oder Principal am Kunden" : "–");
  add("Angebote und Bestellungen hochladen", intake ? "ja" : "keine", intake ? "ja" : "nein", intake ? (ceo ? "Geschäftsführung" : salesOps ? "Sales Operations" : backoffice ? "Backoffice" : "BD oder Principal") : "nur BD, Principal, Sales Operations, Backoffice, Geschäftsführung");
  // e164: steht so im Code (timesheets: canUploadForAll) – eigene Timesheets lädt jede eingesetzte Person selbst hoch
  add("Timesheets für andere hochladen und bestätigen", salesOps || backoffice ? "alle" : "eigene", salesOps || backoffice ? "für alle Einsätze, auch Freelancer" : "nur das eigene", salesOps ? "Sales Operations" : backoffice ? "Backoffice" : "für andere: Sales Operations oder Backoffice");
  add("Timesheets abrechnen und klären", backoffice ? "alle" : "keine", backoffice ? "Rechnung, Zahlung, Klärung, Freigabe-Regeln" : "nein", backoffice ? "Backoffice (Team)" : "nur das Team Backoffice");
  add("Verträge und Rechnungsdaten", contractual ? "alle" : "keine", contractual ? "sehen" : "nicht sehen", contractual ? (ceo ? "Geschäftsführung" : salesOps ? "Sales Operations" : "Backoffice") : "nur Geschäftsführung, Sales Operations, Backoffice");
  const bdOf = engagements.filter((e) => e.bdUserId === userId).length;
  add("Einkaufssätze (EK)", contractual ? "alle" : bdOf ? "eigene" : "keine", contractual ? "alle sehen" : bdOf ? `bei ${bdOf} Einsätzen, deren BD die Person ist` : "keine", contractual ? (ceo ? "Geschäftsführung" : salesOps ? "Sales Operations" : "Backoffice") : bdOf ? "BD des Einsatzes" : "Einkäufe sehen nur GF, Sales Operations, Backoffice und der BD des Einsatzes");
  add("Einsatzübersicht aller Einsätze", assignmentsOk ? "alle" : "keine", assignmentsOk ? "ja" : "nein", assignmentsOk ? (ceo ? "Geschäftsführung" : salesOps ? "Sales Operations" : backoffice ? "Backoffice" : "Verwaltung") : "nur Sales Operations, Backoffice, Geschäftsführung");
  add("Sales-Ops-Sicht", canUseSalesOps(a) ? "ja" : "keine", canUseSalesOps(a) ? "ja" : "nein", canUseSalesOps(a) ? (salesOps ? "Sales Operations" : ceo ? "Geschäftsführung" : "Verwaltung") : "–");
  add("Timesheets: Monatstafel und Abrechnung", backoffice ? "alle" : "keine", backoffice ? "ja" : "nein", backoffice ? "Mitglied im Team Backoffice" : "nur Team Backoffice");
  const own = engagements.filter((e) => e.internalUserId === userId).length;
  add("Timesheets: eigene hochladen", own ? "eigene" : "keine", own ? (own === 1 ? "für 1 eigenen Einsatz" : `für ${own} eigene Einsätze`) : "kein eigener Einsatz", own ? "als Person am Einsatz eingetragen" : "nicht als Person an einem Einsatz eingetragen");
  const leads = teamRows.filter((t) => t.lead && t.key !== "SALES_OPS");
  add("Teamleitung", ceo ? "alle" : leads.length ? "eigene" : "keine", ceo ? "Fakten zu allen Teams" : leads.length ? `Fakten zu ${leads.map((t) => t.name).join(", ")}` : "nein", ceo ? "Geschäftsführung" : leads.length ? "Leitung im Team (aus Moco oder von Hand)" : "leitet kein Team");
  add("Ratecard-Level aller internen Berater", ceo || salesOps ? "alle" : "keine", ceo ? "sehen und pflegen" : salesOps ? "sehen (Level, Stufe, Tagessatz – ohne Satz/h und Zielgehalt)" : "nein", ceo ? "Geschäftsführung" : salesOps ? "Sales Operations" : "nur Geschäftsführung und Sales Operations; Teamleitungen für ihr Team");
  add("Ziele für Principals setzen", canSetTargets(a) ? "ja" : "keine", canSetTargets(a) ? "ja" : "nein", canSetTargets(a) ? "Geschäftsführung" : "–");
  add("Moco-Import und Abgleich", canRunMocoImport(a) ? "ja" : "keine", canRunMocoImport(a) ? "ja" : "nein", canRunMocoImport(a) ? (ceo ? "Geschäftsführung" : a.roles.has("PRINCIPAL") ? "Principal" : "Sales Operations") : "nur Geschäftsführung, Principal und Sales Operations");
  add("Bereinigung", canClean(a) ? "ja" : "keine", canClean(a) ? "ja" : "nein", canClean(a) ? "Geschäftsführung oder Sales Operations" : "–");
  add("Verwaltung (Betrieb)", a.roles.has("ADMIN") ? "ja" : "keine", a.roles.has("ADMIN") ? "ja – ohne automatischen Inhaltszugriff" : "nein", a.roles.has("ADMIN") ? "Rolle Administration" : "–");

  return {
    user: { id: user.id, name: user.displayName, email: user.email, status: user.status, mocoLinked: user.mocoUserId != null },
    workspaceRoles: ws, accountRoles: perAccount, teams: teamRows,
    responsibleFor: responsible.map((x) => x.name).sort((x, y) => x.localeCompare(y, "de")),
    projectMemberships: setups.length,
    contentRole: hasAnyContentRole(a),
    capabilities: caps,
  };
}

/** Übersicht aller Personen mit Kurzfassung ihrer Rollen (Geschäftsführung, Verwaltung). */
export async function rightsList(viewer: Actor) {
  if (!hasRole(viewer, "CEO") && !viewer.roles.has("ADMIN")) throw new ForbiddenError("Die Rechte-Übersicht sehen Geschäftsführung und Verwaltung.");
  const today = new Date().toISOString().slice(0, 10);
  const [users, roles, members, teams] = await Promise.all([
    db.query.users.findMany({ where: eq(schema.users.workspaceId, viewer.workspaceId), columns: { id: true, displayName: true, status: true } }),
    db.query.roleAssignments.findMany({ where: and(eq(schema.roleAssignments.workspaceId, viewer.workspaceId), or(isNull(schema.roleAssignments.validTo), gte(schema.roleAssignments.validTo, today))) }),
    db.query.teamMembers.findMany(),
    db.query.teams.findMany({ where: eq(schema.teams.workspaceId, viewer.workspaceId), columns: { id: true, name: true } }),
  ]);
  const tn = new Map(teams.map((t) => [t.id, t.name]));
  return users.filter((u) => u.status === "ACTIVE").map((u) => {
    const r = roles.filter((x) => x.userId === u.id);
    const wsRoles = [...new Set(r.filter((x) => x.scope === "WORKSPACE").map((x) => roleLabel[x.role] ?? x.role))];
    const acc = r.filter((x) => x.scope === "ACCOUNT");
    const t = members.filter((m) => m.userId === u.id && tn.has(m.teamId)).map((m) => `${tn.get(m.teamId)}${m.role === "LEITUNG" ? " (Leitung)" : ""}`);
    return { id: u.id, name: u.displayName, wsRoles, accountRoles: acc.length, teams: t };
  }).sort((x, y) => x.name.localeCompare(y.name, "de"));
}

import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import { hasRole, type Actor } from "@/modules/identity/actor";
import { higher, rank, validLevel } from "./levels";
import { canArea, relationAllows, requireArea, requirePerson, visibleUserIds, type PersonCap, type Relation } from "./policy";
import { privacyAckOf } from "./privacy";
import { markDirty } from "./profiles";

/**
 * e129 Bereich je Person: zugeordnete Profile, Angaben je Katalogeintrag (Ziel aus den Profilen, Selbsteinschätzung und
 * Kursbeleg aus der Academy, Praxisbestätigung der Teamleitung) und vereinbarte Entwicklungsziele.
 * Es gibt bewusst keinen Gesamtwert und keine Rangliste über Personen.
 */

export type RosterRow = { userId: string; name: string; teams: string[]; self: boolean; current: string[]; target: string[] };

/** Personen, deren Bereich der Akteur öffnen darf – nach Name, ohne Stufen. */
export async function roster(actor: Actor): Promise<RosterRow[]> {
  await requireArea(actor, "roster.view");
  const ids = [...(await visibleUserIds(actor))];
  if (!ids.length) return [];
  const [users, members, assigned] = await Promise.all([
    db.query.users.findMany({ where: and(eq(schema.users.workspaceId, actor.workspaceId), inArray(schema.users.id, ids)), columns: { id: true, displayName: true } }),
    db.query.teamMembers.findMany({ where: inArray(schema.teamMembers.userId, ids), columns: { userId: true, teamId: true } }),
    db.query.personSkillProfiles.findMany({ where: and(eq(schema.personSkillProfiles.workspaceId, actor.workspaceId), inArray(schema.personSkillProfiles.userId, ids)) }),
  ]);
  const teamIds = [...new Set(members.map((m) => m.teamId))];
  const teams = teamIds.length ? await db.query.teams.findMany({ where: and(eq(schema.teams.workspaceId, actor.workspaceId), inArray(schema.teams.id, teamIds), eq(schema.teams.isActive, true)), columns: { id: true, name: true, key: true } }) : [];
  const teamName = new Map(teams.filter((t) => t.key !== "SALES_OPS").map((t) => [t.id, t.name]));
  const profileIds = [...new Set(assigned.map((a) => a.profileId))];
  const profiles = profileIds.length ? await db.query.skillProfiles.findMany({ where: and(eq(schema.skillProfiles.workspaceId, actor.workspaceId), inArray(schema.skillProfiles.id, profileIds)), columns: { id: true, code: true, name: true } }) : [];
  const pName = new Map(profiles.map((p) => [p.id, `${p.code} ${p.name}`]));
  const of = (userId: string, kind: string) => assigned.filter((a) => a.userId === userId && a.kind === kind).flatMap((a) => (pName.get(a.profileId) ? [pName.get(a.profileId)!] : [])).sort();
  return users
    .map((u) => ({ userId: u.id, name: u.displayName, self: u.id === actor.userId, teams: members.filter((m) => m.userId === u.id).flatMap((m) => (teamName.get(m.teamId) ? [teamName.get(m.teamId)!] : [])).sort(), current: of(u.id, "CURRENT"), target: of(u.id, "TARGET") }))
    .sort((a, b) => a.name.localeCompare(b.name, "de"));
}

export type SkillRow = {
  entryId: string; code: string; name: string; area: string; group: string | null; scale: string; entryStatus: string; anchors: Record<string, string | null> | null;
  /** höchste Zielstufe aus den zugeordneten Profilen, mit Herkunft */
  target: { level: string; from: { code: string; name: string; kind: "CURRENT" | "TARGET" }[] } | null;
  self: { level: string; at: Date; lastUsed: number | null } | null;
  course: { level: string; at: Date; courses: string[] } | null;
  practice: { id: string; level: string; at: Date; note: string; by: string } | null;
  /** true, wenn eine Zielstufe gesetzt ist und weder Kurs noch Praxis sie belegen */
  open: boolean;
};

export type PersonView = {
  userId: string; name: string; email: string; teams: { name: string; lead: string[] }[];
  relation: Relation; caps: Record<PersonCap, boolean>;
  profiles: { assignmentId: string; profileId: string; code: string; name: string; kind: "CURRENT" | "TARGET"; version: number; status: string }[];
  assignable: { id: string; code: string; name: string }[];
  rows: SkillRow[];
  goals: { text: string; updatedAt: Date | null };
  accessLog: { name: string; relation: string; day: string }[] | null;
  linked: boolean;
};

/** Bereich einer Person. Öffnet ihn die Teamleitung oder die Geschäftsführung, wird das protokolliert (ein Eintrag je Tag). */
export async function personView(actor: Actor, userId: string): Promise<PersonView> {
  const relation = await requirePerson(actor, "person.view", userId);
  const ws = actor.workspaceId;
  const user = await db.query.users.findFirst({ where: and(eq(schema.users.id, userId), eq(schema.users.workspaceId, ws), eq(schema.users.status, "ACTIVE")) });
  if (!user) throw new NotFoundError("Person");
  if (relation === "LEAD" || relation === "CEO") {
    await db.insert(schema.skillAccessLog).values({ workspaceId: ws, actorUserId: actor.userId, subjectUserId: userId, day: new Date().toISOString().slice(0, 10), relation }).onConflictDoNothing();
  }
  const ceo = hasRole(actor, "CEO");
  const caps = Object.fromEntries((["person.view", "person.assignProfile", "person.confirm", "person.goals", "person.accessLog"] as const).map((c) => [c, relationAllows(relation, c, ceo)])) as Record<PersonCap, boolean>;

  const [memberships, assigned, assessments, confirmations, dev] = await Promise.all([
    db.query.teamMembers.findMany({ where: eq(schema.teamMembers.userId, userId), columns: { teamId: true } }),
    db.query.personSkillProfiles.findMany({ where: and(eq(schema.personSkillProfiles.userId, userId), eq(schema.personSkillProfiles.workspaceId, ws)) }),
    db.query.personSkillAssessments.findMany({ where: and(eq(schema.personSkillAssessments.userId, userId), eq(schema.personSkillAssessments.workspaceId, ws)) }),
    db.query.personSkillConfirmations.findMany({ where: and(eq(schema.personSkillConfirmations.userId, userId), eq(schema.personSkillConfirmations.workspaceId, ws), isNull(schema.personSkillConfirmations.revokedAt)), orderBy: desc(schema.personSkillConfirmations.confirmedAt) }),
    db.query.personDevelopment.findFirst({ where: and(eq(schema.personDevelopment.userId, userId), eq(schema.personDevelopment.workspaceId, ws)) }),
  ]);

  // Teams und ihre Leitungen (Namen sichtbar – die Person soll wissen, wer ihren Bereich sieht)
  const teamIds = memberships.map((m) => m.teamId);
  const teamRows = teamIds.length ? await db.query.teams.findMany({ where: and(eq(schema.teams.workspaceId, ws), inArray(schema.teams.id, teamIds), eq(schema.teams.isActive, true), eq(schema.teams.isLine, true)), columns: { id: true, name: true, key: true } }) : [];
  // e183: nur Linienteams – ihre Leitung sieht den Bereich, die Leitung anderer Teams nicht
  const realTeams = teamRows.filter((t) => t.key !== "SALES_OPS");
  const leadRows = realTeams.length ? await db.query.teamMembers.findMany({ where: and(inArray(schema.teamMembers.teamId, realTeams.map((t) => t.id)), eq(schema.teamMembers.role, "LEITUNG")), columns: { teamId: true, userId: true } }) : [];

  const profileIds = [...new Set(assigned.map((a) => a.profileId))];
  const [profiles, reqs] = profileIds.length
    ? await Promise.all([
        db.query.skillProfiles.findMany({ where: and(eq(schema.skillProfiles.workspaceId, ws), inArray(schema.skillProfiles.id, profileIds)) }),
        db.query.skillProfileRequirements.findMany({ where: inArray(schema.skillProfileRequirements.profileId, profileIds) }),
      ])
    : [[], []];
  const pById = new Map(profiles.map((p) => [p.id, p]));

  const entryIds = new Set<string>([...reqs.map((r) => r.entryId), ...assessments.map((a) => a.entryId), ...confirmations.map((c) => c.entryId)]);
  const entries = entryIds.size ? await db.query.skillEntries.findMany({ where: and(eq(schema.skillEntries.workspaceId, ws), inArray(schema.skillEntries.id, [...entryIds])) }) : [];

  const nameIds = new Set<string>([...leadRows.map((l) => l.userId), ...confirmations.map((c) => c.confirmedBy)]);
  const logRows = caps["person.accessLog"] ? await db.query.skillAccessLog.findMany({ where: and(eq(schema.skillAccessLog.subjectUserId, userId), eq(schema.skillAccessLog.workspaceId, ws)), orderBy: desc(schema.skillAccessLog.at), limit: 30 }) : null;
  for (const l of logRows ?? []) nameIds.add(l.actorUserId);
  const names = nameIds.size ? await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, ws), inArray(schema.users.id, [...nameIds])), columns: { id: true, displayName: true } }) : [];
  const nameOf = (id: string) => names.find((n) => n.id === id)?.displayName ?? "–";

  const rows: SkillRow[] = entries
    .map((e) => {
      let target: SkillRow["target"] = null;
      for (const a of assigned) {
        const p = pById.get(a.profileId);
        const r = reqs.find((x) => x.profileId === a.profileId && x.entryId === e.id);
        if (!p || !r || p.status === "RETIRED") continue;
        const origin = { code: p.code, name: p.name, kind: a.kind as "CURRENT" | "TARGET" };
        if (!target || rank(r.level) > rank(target.level)) target = { level: r.level, from: [origin] };
        else if (rank(r.level) === rank(target.level)) target.from.push(origin);
      }
      const selfRow = assessments.filter((a) => a.entryId === e.id && a.kind === "SELF").sort((a, b) => b.at.getTime() - a.at.getTime())[0];
      const courseRows = assessments.filter((a) => a.entryId === e.id && a.kind === "COURSE");
      const courseTop = courseRows.reduce<string | null>((m, c) => higher(m, c.level), null);
      const conf = confirmations.find((c) => c.entryId === e.id);
      const proven = Math.max(rank(courseTop), rank(conf?.level));
      return {
        entryId: e.id, code: e.code, name: e.name, area: e.area, group: e.groupName, scale: e.scale, entryStatus: e.status, anchors: e.anchors ?? null,
        target,
        self: selfRow ? { level: selfRow.level, at: selfRow.at, lastUsed: selfRow.lastUsed } : null,
        course: courseTop ? { level: courseTop, at: courseRows.reduce((m, c) => (c.at > m ? c.at : m), courseRows[0]!.at), courses: [...new Set(courseRows.map((c) => c.course).filter(Boolean))].sort() } : null,
        practice: conf ? { id: conf.id, level: conf.level, at: conf.confirmedAt, note: conf.note, by: nameOf(conf.confirmedBy) } : null,
        open: !!target && proven < rank(target.level),
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code));

  const assignable = caps["person.assignProfile"] ? (await db.query.skillProfiles.findMany({ where: and(eq(schema.skillProfiles.workspaceId, ws), eq(schema.skillProfiles.status, "VALID")), columns: { id: true, code: true, name: true } })).sort((a, b) => a.code.localeCompare(b.code)) : [];

  return {
    userId: user.id, name: user.displayName, email: user.email,
    teams: realTeams.map((t) => ({ name: t.name, lead: leadRows.filter((l) => l.teamId === t.id).map((l) => nameOf(l.userId)).sort() })).sort((a, b) => a.name.localeCompare(b.name, "de")),
    relation, caps,
    profiles: assigned.flatMap((a) => { const p = pById.get(a.profileId); return p ? [{ assignmentId: a.id, profileId: p.id, code: p.code, name: p.name, kind: a.kind as "CURRENT" | "TARGET", version: p.version, status: p.status }] : []; }).sort((a, b) => a.kind.localeCompare(b.kind) || a.code.localeCompare(b.code)),
    assignable, rows,
    goals: { text: dev?.goals ?? "", updatedAt: dev?.updatedAt ?? null },
    accessLog: logRows ? logRows.map((l) => ({ name: nameOf(l.actorUserId), relation: l.relation === "CEO" ? "Geschäftsführung" : "Teamleitung", day: l.day })) : null,
    linked: !!user.externalSubject,
  };
}

/** Recht an der Person hinter einem Objekt prüfen; ohne Sichtrecht dieselbe Antwort wie bei einem unbekannten Objekt. */
async function requireOn(actor: Actor, cap: PersonCap, userId: string, what: string): Promise<void> {
  try {
    await requirePerson(actor, cap, userId);
  } catch (e) {
    throw e instanceof NotFoundError ? new NotFoundError(what) : e;
  }
}

/** Katalogeinträge, für die sich eine Praxisbestätigung eintragen lässt (gültig, nicht stillgelegt). */
export async function confirmableEntries(actor: Actor, userId: string): Promise<{ id: string; code: string; name: string; area: string; scale: string }[]> {
  await requirePerson(actor, "person.confirm", userId);
  const rows = await db.query.skillEntries.findMany({ where: and(eq(schema.skillEntries.workspaceId, actor.workspaceId), eq(schema.skillEntries.status, "VALID")), columns: { id: true, code: true, name: true, area: true, scale: true } });
  return rows.sort((a, b) => a.code.localeCompare(b.code));
}

export async function assignProfile(actor: Actor, userId: string, profileId: string, kind: string): Promise<void> {
  await requirePerson(actor, "person.assignProfile", userId);
  if (kind !== "CURRENT" && kind !== "TARGET") throw new ValidationError("Bitte „aktuelles Profil“ oder „Zielprofil“ wählen.");
  const p = await db.query.skillProfiles.findFirst({ where: and(eq(schema.skillProfiles.id, profileId), eq(schema.skillProfiles.workspaceId, actor.workspaceId)) });
  if (!p) throw new NotFoundError("Profil");
  if (p.status !== "VALID") throw new ValidationError("Zuordnen lässt sich nur ein freigegebenes Profil.");
  await db.transaction(async (tx) => {
    const done = await tx.insert(schema.personSkillProfiles).values({ workspaceId: actor.workspaceId, userId, profileId: p.id, kind, assignedBy: actor.userId }).onConflictDoNothing().returning({ id: schema.personSkillProfiles.id });
    if (!done.length) throw new ValidationError("Dieses Profil ist der Person in dieser Rolle schon zugeordnet.");
    await markDirty(tx, actor.workspaceId, userId, "TARGETS");
    await recordAudit(tx, actor, "skills.profile_assigned", "USER", userId, { profil: p.code, art: kind });
  });
}

export async function unassignProfile(actor: Actor, assignmentId: string): Promise<string> {
  const a = await db.query.personSkillProfiles.findFirst({ where: and(eq(schema.personSkillProfiles.id, assignmentId), eq(schema.personSkillProfiles.workspaceId, actor.workspaceId)) });
  // erst das Recht an der Person prüfen – ohne Sichtrecht ist die Antwort dieselbe wie bei einer unbekannten Zuordnung
  if (!a) throw new NotFoundError("Zuordnung");
  await requireOn(actor, "person.assignProfile", a.userId, "Zuordnung");
  await db.transaction(async (tx) => {
    await tx.delete(schema.personSkillProfiles).where(and(eq(schema.personSkillProfiles.id, a.id), eq(schema.personSkillProfiles.workspaceId, actor.workspaceId)));
    await markDirty(tx, actor.workspaceId, a.userId, "TARGETS");
    await recordAudit(tx, actor, "skills.profile_unassigned", "USER", a.userId, { profilId: a.profileId, art: a.kind });
  });
  return a.userId;
}

/** Praxisbestätigung: die Teamleitung bezeugt eine Stufe, auf Wunsch mit einem Satz zum Anlass. Eine neue ersetzt die bisherige. */
export async function confirmPractice(actor: Actor, userId: string, entryId: string, level: string, note: string): Promise<void> {
  await requirePerson(actor, "person.confirm", userId);
  const e = await db.query.skillEntries.findFirst({ where: and(eq(schema.skillEntries.id, entryId), eq(schema.skillEntries.workspaceId, actor.workspaceId)) });
  if (!e) throw new NotFoundError("Katalogeintrag");
  if (e.status !== "VALID") throw new ValidationError("Für diesen Eintrag lässt sich nichts mehr bestätigen – er ist nicht gültig.");
  if (!validLevel(e.scale, level)) throw new ValidationError("Bitte eine Stufe wählen, die zur Skala des Eintrags passt.");
  const text = note.trim().replace(/\s+/g, " ");
  // e135: der Anlass ist freiwillig – ein Satz hilft der Person, die Bestätigung einzuordnen
  if (text.length > 300) throw new ValidationError("Der Anlass darf höchstens 300 Zeichen lang sein.");
  await db.transaction(async (tx) => {
    await tx.update(schema.personSkillConfirmations).set({ revokedAt: new Date(), revokedBy: actor.userId }).where(and(eq(schema.personSkillConfirmations.userId, userId), eq(schema.personSkillConfirmations.entryId, e.id), eq(schema.personSkillConfirmations.workspaceId, actor.workspaceId), isNull(schema.personSkillConfirmations.revokedAt)));
    await tx.insert(schema.personSkillConfirmations).values({ workspaceId: actor.workspaceId, userId, entryId: e.id, level, note: text, confirmedBy: actor.userId });
    await markDirty(tx, actor.workspaceId, userId, "CONFIRMATIONS");
    // die Stufe steht bewusst nicht im Audit – dort nur, dass und wofür bestätigt wurde
    await recordAudit(tx, actor, "skills.practice_confirmed", "USER", userId, { eintrag: e.code });
  });
}

/**
 * e165: Ein ganzes Profil zur Bestätigung vorlegen. Die Teamleitung sieht jeden Eintrag des Profils mit der Stufe, die es
 * verlangt, und was schon bestätigt ist – sie wählt aus, was sie bezeugt. Nichts wird ungesehen gesetzt.
 */
export type ProfileConfirmView = { profile: { id: string; code: string; name: string }; assignedCurrent: boolean; rows: { entryId: string; code: string; name: string; scale: string; required: string; confirmed: string | null }[] };
export async function profileForConfirmation(actor: Actor, userId: string, profileId: string): Promise<ProfileConfirmView | null> {
  await requirePerson(actor, "person.confirm", userId);
  const p = await db.query.skillProfiles.findFirst({ where: and(eq(schema.skillProfiles.id, profileId), eq(schema.skillProfiles.workspaceId, actor.workspaceId)) });
  if (!p || p.status !== "VALID") return null;
  const reqs = await db.query.skillProfileRequirements.findMany({ where: eq(schema.skillProfileRequirements.profileId, p.id) });
  const [entries, confs, assigned] = await Promise.all([
    reqs.length ? db.query.skillEntries.findMany({ where: and(eq(schema.skillEntries.workspaceId, actor.workspaceId), inArray(schema.skillEntries.id, reqs.map((r) => r.entryId))) }) : Promise.resolve([]),
    db.query.personSkillConfirmations.findMany({ where: and(eq(schema.personSkillConfirmations.userId, userId), eq(schema.personSkillConfirmations.workspaceId, actor.workspaceId), isNull(schema.personSkillConfirmations.revokedAt)) }),
    db.query.personSkillProfiles.findMany({ where: and(eq(schema.personSkillProfiles.userId, userId), eq(schema.personSkillProfiles.workspaceId, actor.workspaceId), eq(schema.personSkillProfiles.profileId, p.id)) }),
  ]);
  const rows = reqs.flatMap((r) => {
    const e = entries.find((x) => x.id === r.entryId);
    return e && e.status === "VALID" ? [{ entryId: e.id, code: e.code, name: e.name, scale: e.scale, required: r.level, confirmed: confs.find((c) => c.entryId === e.id)?.level ?? null }] : [];
  }).sort((a, b) => a.code.localeCompare(b.code));
  return { profile: { id: p.id, code: p.code, name: p.name }, assignedCurrent: assigned.some((a) => a.kind === "CURRENT"), rows };
}

/** e165: die ausgewählten Einträge eines Profils in einem Zug bestätigen; auf Wunsch wird es zugleich aktuelles Profil. */
export async function confirmProfile(actor: Actor, userId: string, profileId: string, items: { entryId: string; level: string }[], note: string, assign: boolean): Promise<{ confirmed: number; assigned: boolean }> {
  await requirePerson(actor, "person.confirm", userId);
  const view = await profileForConfirmation(actor, userId, profileId);
  if (!view) throw new NotFoundError("Profil");
  const text = note.trim().replace(/\s+/g, " ");
  if (text.length > 300) throw new ValidationError("Der Anlass darf höchstens 300 Zeichen lang sein.");
  const chosen = items.flatMap((i) => { const r = view.rows.find((x) => x.entryId === i.entryId); return r ? [{ ...r, level: i.level }] : []; });
  if (!chosen.length && !assign) throw new ValidationError("Bitte mindestens einen Eintrag auswählen.");
  for (const c of chosen) if (!validLevel(c.scale, c.level)) throw new ValidationError(`Bitte für „${c.name}“ eine Stufe wählen, die zur Skala passt.`);
  let assigned = false;
  if (assign && !view.assignedCurrent) await requirePerson(actor, "person.assignProfile", userId);
  await db.transaction(async (tx) => {
    for (const c of chosen) {
      await tx.update(schema.personSkillConfirmations).set({ revokedAt: new Date(), revokedBy: actor.userId }).where(and(eq(schema.personSkillConfirmations.userId, userId), eq(schema.personSkillConfirmations.entryId, c.entryId), eq(schema.personSkillConfirmations.workspaceId, actor.workspaceId), isNull(schema.personSkillConfirmations.revokedAt)));
      await tx.insert(schema.personSkillConfirmations).values({ workspaceId: actor.workspaceId, userId, entryId: c.entryId, level: c.level, note: text, confirmedBy: actor.userId });
    }
    if (chosen.length) await markDirty(tx, actor.workspaceId, userId, "CONFIRMATIONS");
    if (assign && !view.assignedCurrent) {
      const done = await tx.insert(schema.personSkillProfiles).values({ workspaceId: actor.workspaceId, userId, profileId, kind: "CURRENT", assignedBy: actor.userId }).onConflictDoNothing().returning({ id: schema.personSkillProfiles.id });
      assigned = done.length > 0;
      if (assigned) await markDirty(tx, actor.workspaceId, userId, "TARGETS");
    }
    // Stufen stehen bewusst nicht im Audit – dort nur, dass und wofür bestätigt wurde
    await recordAudit(tx, actor, "skills.profile_confirmed", "USER", userId, { profil: view.profile.code, eintraege: chosen.length, zugeordnet: assigned });
  });
  return { confirmed: chosen.length, assigned };
}

export async function revokeConfirmation(actor: Actor, confirmationId: string): Promise<string> {
  const c = await db.query.personSkillConfirmations.findFirst({ where: and(eq(schema.personSkillConfirmations.id, confirmationId), eq(schema.personSkillConfirmations.workspaceId, actor.workspaceId), isNull(schema.personSkillConfirmations.revokedAt)) });
  if (!c) throw new NotFoundError("Bestätigung");
  await requireOn(actor, "person.confirm", c.userId, "Bestätigung");
  await db.transaction(async (tx) => {
    await tx.update(schema.personSkillConfirmations).set({ revokedAt: new Date(), revokedBy: actor.userId }).where(and(eq(schema.personSkillConfirmations.id, c.id), eq(schema.personSkillConfirmations.workspaceId, actor.workspaceId)));
    await markDirty(tx, actor.workspaceId, c.userId, "CONFIRMATIONS");
    await recordAudit(tx, actor, "skills.practice_revoked", "USER", c.userId, { bestaetigung: c.id });
  });
  return c.userId;
}

export async function saveGoals(actor: Actor, userId: string, text: string): Promise<void> {
  await requirePerson(actor, "person.goals", userId);
  const goals = text.trim();
  if (goals.length > 4000) throw new ValidationError("Bitte höchstens 4.000 Zeichen.");
  await db.transaction(async (tx) => {
    await tx.insert(schema.personDevelopment).values({ userId, workspaceId: actor.workspaceId, goals, updatedBy: actor.userId }).onConflictDoUpdate({ target: schema.personDevelopment.userId, set: { goals, updatedBy: actor.userId, updatedAt: new Date() } });
    await recordAudit(tx, actor, "skills.goals_saved", "USER", userId, { zeichen: goals.length });
  });
}

export type AcademyMembership = { participant: boolean; role: "learner" | "author"; canEdit: boolean; /** e173: wann die Person die Datenschutzinformation bestätigt hat (null = noch nicht) */ privacyAckAt: Date | null };

/** e172: Nimmt die Person an der Academy teil, und mit welcher Rolle? Sichtbar für die Person, ihre Teamleitung und die Geschäftsführung. */
export async function academyMembership(actor: Actor, userId: string): Promise<AcademyMembership> {
  await requirePerson(actor, "person.view", userId);
  const u = await db.query.users.findFirst({ where: and(eq(schema.users.id, userId), eq(schema.users.workspaceId, actor.workspaceId)), columns: { academyParticipant: true, academyRole: true } });
  if (!u) throw new NotFoundError("Person");
  return { participant: u.academyParticipant, role: u.academyRole === "author" ? "author" : "learner", canEdit: await canArea(actor, "academy.persons"), privacyAckAt: await privacyAckOf(actor, userId) };
}

/** e172: Teilnahme und Academy-Rolle festlegen – nur die Geschäftsführung. „Admin“ gibt es hier nicht; das vergibt die Academy. */
export async function setAcademyMembership(actor: Actor, userId: string, participant: boolean, role: string): Promise<void> {
  await requireArea(actor, "academy.persons");
  if (role !== "learner" && role !== "author") throw new ValidationError("Die Academy-Rolle ist „learner“ oder „author“.");
  const u = await db.query.users.findFirst({ where: and(eq(schema.users.id, userId), eq(schema.users.workspaceId, actor.workspaceId)), columns: { id: true, academyParticipant: true, academyRole: true } });
  if (!u) throw new NotFoundError("Person");
  await db.update(schema.users).set({ academyParticipant: participant, academyRole: role, updatedAt: new Date() }).where(eq(schema.users.id, u.id));
  await recordAudit(db, actor, "skills.academy_membership", "USER", u.id, { teilnahme: participant, rolle: role, vorher: { teilnahme: u.academyParticipant, rolle: u.academyRole } });
}

export type LineTeam = { id: string; name: string; isLine: boolean; fromMoco: boolean; members: number; leads: string[] };

/** e183: Teams mit dem Kennzeichen „Linie“ – für die Geschäftsführung. Keine Stufen, keine Kompetenzdaten. */
export async function lineTeams(actor: Actor): Promise<LineTeam[]> {
  await requireArea(actor, "teams.line");
  const teams = (await db.query.teams.findMany({ where: and(eq(schema.teams.workspaceId, actor.workspaceId), eq(schema.teams.isActive, true)) })).filter((t) => t.key !== "SALES_OPS");
  if (!teams.length) return [];
  const members = await db.query.teamMembers.findMany({ where: inArray(schema.teamMembers.teamId, teams.map((t) => t.id)) });
  const leadIds = [...new Set(members.filter((m) => m.role === "LEITUNG").map((m) => m.userId))];
  const names = new Map((leadIds.length ? await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, actor.workspaceId), inArray(schema.users.id, leadIds)), columns: { id: true, displayName: true } }) : []).map((u) => [u.id, u.displayName]));
  return teams
    .map((t) => ({ id: t.id, name: t.name, isLine: t.isLine, fromMoco: t.mocoUnitId != null, members: members.filter((m) => m.teamId === t.id).length, leads: members.filter((m) => m.teamId === t.id && m.role === "LEITUNG").map((m) => names.get(m.userId) ?? "?").sort() }))
    .sort((a, b) => Number(b.isLine) - Number(a.isLine) || a.name.localeCompare(b.name, "de"));
}

/** e183: ein Team als fachliche Linie kennzeichnen oder das Kennzeichen nehmen – nur die Geschäftsführung. */
export async function setLineTeam(actor: Actor, teamId: string, isLine: boolean): Promise<void> {
  await requireArea(actor, "teams.line");
  const team = await db.query.teams.findFirst({ where: and(eq(schema.teams.id, teamId), eq(schema.teams.workspaceId, actor.workspaceId)) });
  if (!team || team.key === "SALES_OPS") throw new NotFoundError("Team");
  if (team.isLine === isLine) return;
  await db.transaction(async (tx) => {
    await tx.update(schema.teams).set({ isLine, updatedAt: new Date() }).where(and(eq(schema.teams.id, team.id), eq(schema.teams.workspaceId, actor.workspaceId)));
    await recordAudit(tx, actor, "skills.line_team_set", "TEAM", team.id, { linie: isLine });
  });
}

import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db/client";
import type { ActionStatus } from "@/db/schema";
import { ConflictError, ForbiddenError, NotFoundError, TransitionError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import { notify } from "@/modules/notifications/service";
import type { Actor } from "@/modules/identity/actor";
import { canEditAction, canViewAction, loadSetupContext } from "@/modules/identity/authz";
import { requireEditableSetup } from "@/modules/setups/service";
import { syncRunStepFromAction } from "@/modules/playbooks/service";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";

/**
 * Aktion (Briefing 6.2 „Aktionen“, 9.2): Verantwortlicher, Vereinbarung, Termin, Ergebnis.
 * Eine im Protokoll genannte Idee ist keine vereinbarte Aufgabe (F07): Aktionen starten als
 * „vorgeschlagen“ und werden vom Verantwortlichen angenommen.
 */
export const createActionInput = z.object({
  setupId: z.string().min(1),
  signalId: z.string().optional().or(z.literal("")),
  title: z.string().trim().min(3, "Titel fehlt").max(300),
  agreement: z.string().trim().max(2000).optional().or(z.literal("")),
  ownerUserId: z.string().min(1, "Verantwortliche Person fehlt"),
  dueDate: z.string().optional().or(z.literal("")),
  /** e50: Priorität; leer = normal */
  priority: z.enum(["HOCH", "NORMAL", "NIEDRIG", ""]).optional(),
  /** true = im Gespräch gemeinsam vereinbart, direkt „angenommen“; false = Vorschlag */
  agreedInConversation: z.union([z.boolean(), z.enum(["true", "false", "on"])]).optional(),
  reviewId: z.string().optional().or(z.literal("")), // im Weekly vereinbart
  /** Wofür (Etappe 10): Chance, auf die die Aktion einzahlt */
  opportunityId: z.string().optional().or(z.literal("")),
  /** Kanal (Etappe 18); leer = nicht angegeben. */
  channel: z.enum(schema.actionChannelEnum.enumValues).optional().or(z.literal("")),
  /** Nur bei channel=LINKEDIN sinnvoll; keine Anbindung, nur ein Deep-Link zum Nachfassen. */
  linkedinUrl: z
    .string()
    .trim()
    .max(500)
    .optional()
    .or(z.literal(""))
    .refine((v) => !v || /^https:\/\/([a-z0-9-]+\.)*linkedin\.com\//i.test(v), "Bitte einen linkedin.com-Link angeben."),
});

export async function createAction(actor: Actor, raw: unknown) {
  const parsed = createActionInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues.map((i) => i.message).join("; "));
  const input = parsed.data;
  await requireEditableSetup(actor, input.setupId);
  const owner = await db.query.users.findFirst({ where: and(eq(schema.users.id, input.ownerUserId), eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")) });
  if (!owner) throw new ValidationError("Verantwortliche Person nicht gefunden.");
  const agreed = input.agreedInConversation === true || input.agreedInConversation === "true" || input.agreedInConversation === "on";
  // Selbst übernommene Aufgaben gelten als angenommen; fremde nur, wenn im Gespräch vereinbart.
  const status: ActionStatus = agreed || input.ownerUserId === actor.userId ? "ANGENOMMEN" : "VORGESCHLAGEN";

  return db.transaction(async (tx) => {
    const [a] = await tx
      .insert(schema.actions)
      .values({
        workspaceId: actor.workspaceId,
        setupId: input.setupId,
        signalId: input.signalId || null,
        reviewId: input.reviewId || null,
        opportunityId: input.opportunityId || null,
        title: input.title,
        agreement: input.agreement || null,
        ownerUserId: input.ownerUserId,
        status,
        // e50: jede Aufgabe hat ein Datum – ohne Angabe in einer Woche
        dueDate: /^\d{4}-\d{2}-\d{2}$/.test(input.dueDate ?? "") ? input.dueDate! : plusDaysIso(todayIso(), 7),
        priority: input.priority || "NORMAL",
        channel: input.channel || null,
        linkedinUrl: input.linkedinUrl || null,
        createdBy: actor.userId,
      })
      .returning();
    if (!a) throw new Error("Aktion konnte nicht angelegt werden");
    await recordAudit(tx, actor, "action.created", "ACTION", a.id, { status, owner: input.ownerUserId });
    await notify(tx, { workspaceId: actor.workspaceId, userIds: [input.ownerUserId], kind: "ZUGEWIESEN", title: `Aktion von ${actor.displayName}: ${a.title}`, link: "/meine-arbeit", actorUserId: actor.userId });
    return a;
  });
}

export const priorityValues = ["HOCH", "NORMAL", "NIEDRIG"] as const;
export const priorityLabel: Record<string, string> = { HOCH: "hoch", NORMAL: "normal", NIEDRIG: "niedrig" };
export const planActionInput = z.object({
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Bitte ein Datum angeben."),
  priority: z.enum(priorityValues),
});

/** Datum und Priorität einer offenen Aufgabe ändern (e50) – für die verantwortliche Person und alle, die das Projekt bearbeiten. */
export async function planAction(actor: Actor, actionId: string, raw: unknown) {
  const p = planActionInput.safeParse(raw);
  if (!p.success) throw new ValidationError(p.error.issues.map((i) => i.message).join("; "));
  const a = await db.query.actions.findFirst({ where: and(eq(schema.actions.id, actionId), eq(schema.actions.workspaceId, actor.workspaceId)) });
  if (!a) throw new NotFoundError("Aufgabe");
  if (a.ownerUserId !== actor.userId) {
    if (!a.setupId) throw new ForbiddenError();
    await requireEditableSetup(actor, a.setupId);
  }
  if (["ERLEDIGT", "VERWORFEN"].includes(a.status)) throw new TransitionError("Die Aufgabe ist abgeschlossen.");
  await db.update(schema.actions).set({ dueDate: p.data.dueDate, priority: p.data.priority, updatedAt: new Date() }).where(eq(schema.actions.id, a.id));
  await recordAudit(db, actor, "action.planned", "ACTION", a.id, { faellig: p.data.dueDate, prioritaet: p.data.priority });
}

const transitions: Record<ActionStatus, ActionStatus[]> = {
  VORGESCHLAGEN: ["ANGENOMMEN", "VERWORFEN"],
  ANGENOMMEN: ["IN_ARBEIT", "BLOCKIERT", "ERLEDIGT", "VERWORFEN"],
  IN_ARBEIT: ["BLOCKIERT", "ERLEDIGT", "VERWORFEN"],
  BLOCKIERT: ["IN_ARBEIT", "ERLEDIGT", "VERWORFEN"],
  ERLEDIGT: [],
  VERWORFEN: [],
};

export function assertActionTransition(from: ActionStatus, to: ActionStatus): void {
  if (!transitions[from].includes(to)) throw new TransitionError(`Übergang von „${from}“ nach „${to}“ ist nicht vorgesehen.`);
}

export const changeActionStatusInput = z.object({
  version: z.coerce.number().int().positive(),
  status: z.enum(schema.actionStatusEnum.enumValues),
  result: z.string().trim().max(4000).optional().or(z.literal("")),
});

/**
 * e81: „Rückgängig“ direkt nach „Erledigt“ – innerhalb von 15 Minuten, nur für die Person, die erledigt hat bzw. verantwortlich
 * ist, und nicht für Schritte eines Vorgehensmusters (dort ist das Vorgehen schon weitergerückt).
 */
export async function undoActionDone(actor: Actor, actionId: string) {
  const action = await db.query.actions.findFirst({ where: and(eq(schema.actions.id, actionId), eq(schema.actions.workspaceId, actor.workspaceId)) });
  if (!action) throw new NotFoundError("Aktion");
  const ctx = action.setupId ? await loadSetupContext(actor, action.setupId) : null;
  if (!canViewAction(actor, action, ctx)) throw new NotFoundError("Aktion");
  if (!canEditAction(actor, action, ctx)) throw new ForbiddenError();
  if (action.status !== "ERLEDIGT") throw new ValidationError("Die Aufgabe ist nicht (mehr) erledigt.");
  if (Date.now() - action.updatedAt.getTime() > 15 * 60 * 1000) throw new ValidationError("„Rückgängig“ geht nur in den ersten 15 Minuten.");
  const step = await db.query.playbookRunSteps.findFirst({ where: eq(schema.playbookRunSteps.actionId, action.id) });
  if (step) throw new ValidationError("Diese Aufgabe gehört zu einem Vorgehensmuster – dort ist der nächste Schritt schon angelegt.");
  const [updated] = await db.update(schema.actions).set({ status: "ANGENOMMEN", version: action.version + 1, updatedAt: new Date() }).where(and(eq(schema.actions.id, actionId), eq(schema.actions.version, action.version))).returning();
  if (!updated) throw new ConflictError();
  await recordAudit(db, actor, "action.status_changed", "ACTION", actionId, { von: "ERLEDIGT", nach: "ANGENOMMEN", rueckgaengig: true });
  return updated;
}

export async function changeActionStatus(actor: Actor, actionId: string, raw: unknown) {
  const parsed = changeActionStatusInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError(parsed.error.issues.map((i) => i.message).join("; "));
  const input = parsed.data;
  const action = await db.query.actions.findFirst({ where: and(eq(schema.actions.id, actionId), eq(schema.actions.workspaceId, actor.workspaceId)) });
  if (!action) throw new NotFoundError("Aktion");
  const ctx = action.setupId ? await loadSetupContext(actor, action.setupId) : null;
  if (!canViewAction(actor, action, ctx)) throw new NotFoundError("Aktion");
  if (!canEditAction(actor, action, ctx)) throw new ForbiddenError();
  // Annehmen darf nur die verantwortliche Person selbst.
  if (input.status === "ANGENOMMEN" && action.status === "VORGESCHLAGEN" && action.ownerUserId !== actor.userId) {
    throw new ForbiddenError("Nur die verantwortliche Person kann eine vorgeschlagene Aktion annehmen.");
  }
  assertActionTransition(action.status, input.status);
  // „Erledigt“ dokumentiert das Ergebnis (9.3).
  if (input.status === "BLOCKIERT" && !input.result) throw new ValidationError("Bitte kurz festhalten, was blockiert.");

  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(schema.actions)
      .set({ status: input.status, result: input.result || action.result, version: input.version + 1, updatedAt: new Date() })
      .where(and(eq(schema.actions.id, actionId), eq(schema.actions.version, input.version)))
      .returning();
    if (!updated) throw new ConflictError();
    await recordAudit(tx, actor, "action.status_changed", "ACTION", actionId, { von: action.status, nach: input.status });
    // Gehört die Aktion zu einem Vorgehensmuster, rückt das Vorgehen zum nächsten Schritt vor (Etappe 20).
    await syncRunStepFromAction(tx, actor, updated);
    return updated;
  });
}

/** Offene Aktionen des Akteurs für „Meine Arbeit“. */
export async function listMyOpenActions(actor: Actor) {
  const rows = await db.query.actions.findMany({
    where: and(eq(schema.actions.workspaceId, actor.workspaceId), eq(schema.actions.ownerUserId, actor.userId), ne(schema.actions.status, "ERLEDIGT"), ne(schema.actions.status, "VERWORFEN")),
    orderBy: [asc(schema.actions.dueDate), asc(schema.actions.createdAt)],
  });
  // e50: hohe Priorität zuerst, dann nach Datum
  const rank: Record<string, number> = { HOCH: 0, NORMAL: 1, NIEDRIG: 2 };
  rows.sort((a, b) => (rank[a.priority] ?? 1) - (rank[b.priority] ?? 1) || (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"));
  const setupIds = [...new Set(rows.map((r) => r.setupId).filter((x): x is string => !!x))];
  const setups = setupIds.length ? await db.query.projectSetups.findMany({ where: inArray(schema.projectSetups.id, setupIds) }) : [];
  const names = new Map(setups.map((s) => [s.id, s.name]));
  return rows.map((r) => ({ ...r, setupName: r.setupId ? names.get(r.setupId) ?? "" : "" }));
}

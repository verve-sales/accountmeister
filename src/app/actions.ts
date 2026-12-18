"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { DomainError, ValidationError } from "@/lib/errors";
import { WEITER_COOKIE, safeReturn } from "@/lib/weiter";
import { getCurrentActor, getSession, touchSession } from "@/modules/identity/session";
import { headers } from "next/headers";
import { checkRateLimit, LIMITS } from "@/lib/ratelimit";
import { resolveDevLoginUser } from "@/modules/identity/dev-login";
import type { Actor } from "@/modules/identity/actor";
import { createSetup, updateSetup, addMember, removeMember, reassignSetupBd } from "@/modules/setups/service";
import { captureObservation, changeSignalStatus, takeOverSignal } from "@/modules/signals/service";
import { createHandover, respondToHandover } from "@/modules/handovers/service";
import { changeActionStatus, createAction } from "@/modules/actions/service";
import { createAccount, reassignAccountBd } from "@/modules/accounts/service";
import { proposeStepDrafts } from "@/modules/playbooks/assistant";
import { updateFocus } from "@/modules/focus/service";
import { recordExistingEngagement, saveHealthAnswer, updateOrderDates } from "@/modules/health/service";
import { addPlaybookStep, completeRunStep, createPlaybook, movePlaybookStep, pauseRun, reassignRunOwner, removePlaybookStep, resumeRun, setAccountDormant, skipRunStep, startPlaybookRun, updatePlaybook, updatePlaybookStep } from "@/modules/playbooks/service";
import { archiveAccount, deleteAccountPermanently, restoreAccount } from "@/modules/accounts/deletion";
import { formToStrategyInput, saveStrategy } from "@/modules/strategy/service";
import { formToOpportunityAdviceInput, saveOpportunityAdvice } from "@/modules/opportunities/advisor";
import { formToBuyingCenterAdviceInput, saveBuyingCenterAdvice } from "@/modules/opportunities/buyingCenterAdvisor";
import { addRole, setRoleActive } from "@/modules/roles/catalog";
import { createPerson, setPersonFunction, setPersonLinkedIn, setRelationship } from "@/modules/people/service";
import { addAccessPlanStep, changeAccessPlanStatus, createAccessPlan } from "@/modules/accesspaths/service";
import { addDecision, confirmReview, correctReview, createReview, saveReviewDraft } from "@/modules/reviews/service";
import { changePriority, createPriority, saveAccountPlanSnapshot } from "@/modules/accountplan/service";
import { changeArtifactStatus, createDraft, saveNewVersion } from "@/modules/artifacts/service";
import { acceptSuggestion, acceptSuggestionAsChance, giveFeedback, smartDump, structureReviewNote, structureSource } from "@/modules/suggestions/service";
import { connectMailbox, revokeMailbox } from "@/modules/integrations/service";
import { refreshCompanyResearch } from "@/modules/research/service";
import { confirmImport, decideMerge, importMailboxItem, importMailboxItemSmart, importProtocol, validateFileName } from "@/modules/imports/service";
import { eingangFromSource, eingangFromText } from "@/modules/eingang/service";
import { assignRole, createUserAccess, eraseSourceContent, lockSource, purgeExpiredLogs, pseudonymizePerson, revokeRole, setUserStatus, renameUser } from "@/modules/governance/service";
import { addParticipation, addStartRequirement, cancelOrder, changeOfferStatus, changeOpportunityStatus, confirmOpportunity, confirmOrder, createOffer, createOpportunity, createOrder, createProfileReference, markOrderEvidenceIncomplete, markReady, markStarted, presentOffer, reassignOpportunityOwner, removeParticipation, saveMeddpicc, setRequirementStatus, updateOpportunity } from "@/modules/opportunities/service";
import { uploadDocument } from "@/modules/documents/service";
import { applyIntake, discardIntake, formToApplyInput, startIntake } from "@/modules/intake/service";
import { saveTaskSetting, testConnection } from "@/modules/ai/settings";
import { answerInterview, discardInterview, finishInterview, startInterview } from "@/modules/interviews/service";
import { upsertAssessment } from "@/modules/people/assessments";
import { attachContractDocument, createInitiative, linkChanceToInitiative, setContractLink, setInitiativeStatus, setOrderConsultant, updateProcurement } from "@/modules/agenda/service";
import { changeSosStatus, createSos } from "@/modules/sos/service";
import { actOnWorkItem, createWorkItem, reassignWorkItem, setWatching, toggleChecklistItem, updateWorkItem } from "@/modules/work/service";
import { addAbsence, createTeam, removeAbsence, removeTeamMember, saveServiceType, setTeamMember } from "@/modules/work/teams";
import { addComment, deleteComment, editComment } from "@/modules/comments/service";
import { markRead, openNotification, saveMyPrefs } from "@/modules/notifications/service";
import { addCandidacy, changeCandidacyStatus, changePositionStatus, copyPosition, createPosition, quickFill, recordCustomerFeedback, recordInterview, recordPresentation, requestSearch, selectCandidacy, updateCandidacy, updateFreelancer, updatePosition } from "@/modules/staffing/service";
import { applyIntake as applyStaffingIntake, createIntake as createStaffingIntake, generateAdDraft, saveAdDraft } from "@/modules/staffing/ai";
import { getConfig } from "@/lib/config";
import { addContractDocument, addPeriod, changeEngagementStatus, linkContractDocument, saveProcurementProfile, setContractDocumentStatus, updateEngagement } from "@/modules/engagements/service";
import { actOnCheckin, createCheckin, requestCareHandover, setCareDirect, upsertRenewalDecision } from "@/modules/engagements/care";
import { addConfidentialNote, addGoalContribution, addLeadershipDecision, changeGoalStatus, confirmLeadershipReview, createGoal, createLeadershipReview, createSupportRequest, respondToSupportRequest, saveLeadershipDraft, updateGoal } from "@/modules/leadership/service";
import { fmtDate } from "@/lib/labels";

/**
 * Alle Formulare laufen über diese Aktionen. Jede Aktion lädt den Akteur frisch,
 * ruft den geprüften Service auf und meldet Fehler verständlich an die aufrufende Seite zurück.
 */

function formToObject(fd: FormData): Record<string, string> {
  const obj: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (typeof v === "string") obj[k] = v;
  return obj;
}

async function requireActor(): Promise<Actor> {
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  return actor;
}

function withFeedback(target: string, kind: "fehler" | "ok", message: string): never {
  const url = new URL(target, "http://local");
  url.searchParams.set(kind, message);
  redirect(url.pathname + url.search + url.hash);
}

/** Kein Fehler, sondern ein Beobachtung, der die Erfolgsmeldung ersetzt (z. B. „Zustimmung gespeichert, noch nicht vereinbart“). */
class PendingInfo extends Error {
  /** e81: optional anderes Ziel für die Rückmeldung (z. B. mit „Rückgängig“-Kennung) */
  constructor(message: string, readonly target?: string) { super(message); }
}

async function run(back: string, fn: (actor: Actor) => Promise<string | void>, okMessage: string): Promise<never> {
  const actor = await requireActor();
  const rl = checkRateLimit(`write:${actor.userId}`, LIMITS.write.limit, LIMITS.write.windowMs);
  if (!rl.allowed) withFeedback(back, "fehler", `Zu viele Änderungen in kurzer Zeit. Bitte in ${rl.retryAfterSeconds} Sekunden erneut versuchen.`);
  await touchSession();
  let next: string | void;
  try {
    next = await fn(actor);
  } catch (e) {
    if (e instanceof PendingInfo) {
      revalidatePath("/", "layout");
      withFeedback(e.target ?? back, "ok", e.message);
    }
    const msg = e instanceof DomainError ? e.message : "Unerwarteter Fehler. Die Änderung wurde nicht gespeichert.";
    if (!(e instanceof DomainError)) console.error(e);
    withFeedback(back, "fehler", msg);
  }
  revalidatePath("/", "layout");
  withFeedback(next ?? back, "ok", okMessage);
}

// --- Anmeldung -------------------------------------------------------------

async function clientKey(): Promise<string> {
  const h = await headers();
  return (h.get("x-forwarded-for") ?? h.get("x-real-ip") ?? "lokal").split(",")[0]!.trim();
}

export async function devLoginAction(fd: FormData) {
  const rl = checkRateLimit(`login:${await clientKey()}`, LIMITS.login.limit, LIMITS.login.windowMs);
  if (!rl.allowed) withFeedback("/anmelden", "fehler", `Zu viele Anmeldeversuche. Bitte in ${rl.retryAfterSeconds} Sekunden erneut versuchen.`);
  const userId = String(fd.get("userId") ?? "");
  const user = await resolveDevLoginUser(userId);
  if (!user) withFeedback("/anmelden", "fehler", "Nutzer nicht gefunden.");
  const session = await getSession();
  session.userId = user.id;
  session.mode = "development";
  session.issuedAt = Date.now();
  session.lastSeenAt = Date.now();
  await session.save();
  // e166: zurück auf die zuletzt geöffnete Seite
  redirect(safeReturn((await cookies()).get(WEITER_COOKIE)?.value) ?? "/start");
}

export async function logoutAction() {
  const session = await getSession();
  if (session.mode === "oidc") redirect("/api/auth/logout");
  session.destroy();
  (await cookies()).delete(WEITER_COOKIE);
  redirect("/anmelden");
}

// --- Kunden / Projekte ------------------------------------------------------

export async function createAccountAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/kunden", async (actor) => {
    if (!data.orgType) throw new ValidationError("Bitte den Organisationstyp wählen (Pflichtfeld).");
    const a = await createAccount(actor, { ...data, responsibleBdUserId: data.responsibleBdUserId || null });
    return `/kunden/${a.id}`;
  }, "Kunde angelegt.");
}

export async function setAccountOrgTypeAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/kunden/${data.accountId ?? ""}`, async (actor) => {
    const { setAccountOrgType } = await import("@/modules/accounts/service");
    await setAccountOrgType(actor, data.accountId ?? "", data.orgType ?? "");
  }, "Organisationstyp gespeichert.");
}

export async function reassignAccountBdAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.accountId ?? "";
  return run(`/kunden/${id}`, async (actor) => {
    await reassignAccountBd(actor, id, data);
  }, "Kundenzuständigkeit umgestellt.");
}

// --- Strategiefaden ------------------------------------------------------------

export async function saveStrategyAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.setupId ?? "";
  return run(`/setups/${id}/strategie`, async (actor) => {
    await saveStrategy(actor, formToStrategyInput(data));
  }, "Fassung gespeichert.");
}

// --- Chancen-Berater (Etappe 15) -------------------------------------------

export async function saveOpportunityAdviceAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.opportunityId ?? "";
  return run(`/chancen/${id}`, async (actor) => {
    await saveOpportunityAdvice(actor, formToOpportunityAdviceInput(data));
  }, "Fassung gespeichert.");
}

// --- Buying-Center-Berater (Etappe 17) --------------------------------------

export async function saveBuyingCenterAdviceAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.opportunityId ?? "";
  return run(`/chancen/${id}`, async (actor) => {
    await saveBuyingCenterAdvice(actor, formToBuyingCenterAdviceInput(data));
  }, "Fassung gespeichert.");
}

// --- Verwaltung → Rollen ---------------------------------------------------------

export async function addRoleAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/verwaltung/rollen", async (actor) => {
    await addRole(actor, data);
  }, "Rolle ergänzt.");
}

export async function setRoleActiveAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/verwaltung/rollen", async (actor) => {
    await setRoleActive(actor, data.roleId ?? "", data.active === "true");
  }, "Rolle aktualisiert.");
}

// --- Start / Dashboard -------------------------------------------------------

/** Hut wechseln (Etappe 37): nur eine Brille, keine Rechteänderung; gemerkt je Person (Datenbank) und im Cookie. */
export async function setHatAction(fd: FormData) {
  const actor = await requireActor();
  const { setHat } = await import("@/modules/dashboard/service");
  const hat = await setHat(actor, String(fd.get("hat") ?? fd.get("view") ?? ""));
  if (hat) {
    const store = await cookies();
    store.set("am_sicht", hat, { path: "/", httpOnly: true, sameSite: "lax", maxAge: 60 * 60 * 24 * 90 });
  }
  redirect("/start");
}

export async function archiveAccountAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.accountId ?? "";
  return run(`/kunden/${id}`, async (actor) => {
    await archiveAccount(actor, id);
  }, "Kunde archiviert. Alles bleibt erhalten; endgültiges Löschen ist jetzt möglich.");
}

export async function restoreAccountAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.accountId ?? "";
  return run(`/kunden/${id}`, async (actor) => {
    await restoreAccount(actor, id);
  }, "Kunde wiederhergestellt.");
}

export async function deleteAccountAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.accountId ?? "";
  return run(`/kunden/${id}/loeschen`, async (actor) => {
    await deleteAccountPermanently(actor, data);
    return "/kunden";
  }, "Kunde endgültig gelöscht – mit allen Projekten, Ansprechpartnern, Quellen und Vorschlägen. Der Vorgang steht mit Begründung im Prüfprotokoll.");
}

export async function createSetupAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/kunden/${data.accountId}`, async (actor) => {
    const s = await createSetup(actor, data);
    return `/setups/${s.id}`;
  }, "Projekt angelegt. Angaben dürfen schrittweise ergänzt werden.");
}

export async function updateSetupAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.setupId ?? "";
  return run(`/setups/${id}`, async (actor) => {
    await updateSetup(actor, id, data);
  }, "Projekt aktualisiert.");
}

export async function addMemberAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.setupId ?? "";
  return run(`/setups/${id}`, async (actor) => {
    await addMember(actor, id, data);
  }, "Beteiligung gespeichert.");
}

export async function removeMemberAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.setupId ?? "";
  return run(`/setups/${id}`, async (actor) => {
    await removeMember(actor, id, data.userId ?? "");
  }, "Beteiligung entfernt.");
}

export async function reassignSetupBdAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.setupId ?? "";
  return run(`/setups/${id}`, async (actor) => {
    await reassignSetupBd(actor, id, data);
  }, "Projekt-Zuständigkeit umgestellt.");
}

// --- Beobachtungen ---------------------------------------------------------------

export async function captureObservationAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.setupId ?? "";
  return run(data.reviewId ? `/weeklys/${data.reviewId}` : `/setups/${id}`, async (actor) => {
    await captureObservation(actor, data);
  }, "Beobachtung erfasst und als Beobachtung (Neu) gespeichert.");
}

export async function takeOverSignalAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/meine-arbeit", async (actor) => {
    await takeOverSignal(actor, data.signalId ?? "", Number(data.version));
  }, "Prüfung übernommen.");
}

export async function changeSignalStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/meine-arbeit", async (actor) => {
    await changeSignalStatus(actor, data.signalId ?? "", data);
  }, "Beobachtung-Status geändert.");
}

// --- Übergaben --------------------------------------------------------------

export async function createHandoverAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/meine-arbeit", async (actor) => {
    await createHandover(actor, data);
  }, "Übergabe angefragt. Bis zur Annahme bleibt die bisherige Zuständigkeit sichtbar.");
}

export async function respondHandoverAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/meine-arbeit", async (actor) => {
    await respondToHandover(actor, data.handoverId ?? "", data);
  }, "Rückmeldung zur Übergabe gespeichert.");
}

// --- Aktionen ---------------------------------------------------------------

export async function createActionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? `/setups/${data.setupId}`, async (actor) => {
    await createAction(actor, data);
  }, "Aktion gespeichert.");
}

/** e50: Datum und Priorität einer Aufgabe setzen. */
export async function planActionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/start#zeitleiste", async (actor) => {
    const { planAction } = await import("@/modules/actions/service");
    await planAction(actor, data.actionId ?? "", data);
  }, "Termin und Priorität gespeichert.");
}

export async function changeActionStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/meine-arbeit", async (actor) => {
    const a = await changeActionStatus(actor, data.actionId ?? "", data);
    // e81: Erfolgsmoment mit „Rückgängig“ statt neutraler Statusmeldung
    if (a.status === "ERLEDIGT") {
      const u = new URL(data.back ?? "/meine-arbeit", "http://local");
      u.searchParams.set("erledigt", a.id);
      throw new PendingInfo(`Erledigt: ${a.title.slice(0, 80)}`, u.pathname + u.search + u.hash);
    }
    if (a.status === "ANGENOMMEN") throw new PendingInfo("Angenommen – steht jetzt in deinem Wochenplan.");
  }, "Status geändert.");
}

export async function undoActionDoneAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/meine-arbeit", async (actor) => {
    const { undoActionDone } = await import("@/modules/actions/service");
    await undoActionDone(actor, data.actionId ?? "");
  }, "Zurückgenommen – die Aufgabe ist wieder offen.");
}

// --- Personen & Zugang ------------------------------------------------------

export async function createPersonAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? `/kunden/${data.accountId}`, async (actor) => {
    const p = await createPerson(actor, data);
    if ("reused" in p) throw new PendingInfo(`${p.displayName} gab es bei diesem Kunden schon – Angaben ergänzt statt doppelt angelegt.`);
  }, "Person angelegt.");
}

/** Doppelt angelegte Personen zusammenführen (Etappe 40). */
export async function mergePersonsAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/kunden", async (actor) => {
    const { mergePersons } = await import("@/modules/people/service");
    const r = await mergePersons(actor, data.keepId ?? "", (data.dropIds ?? "").split(",").filter(Boolean));
    throw new PendingInfo(`Zusammengeführt: ${r.removed} doppelte(r) Eintrag/Einträge entfernt, Funktionen, Beziehungen und Einschätzungen hängen jetzt an einer Person.`);
  }, "");
}

/** Falsch angelegte Person entfernen (Etappe 40). */
export async function deletePersonAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/kunden", async (actor) => {
    const { deletePerson } = await import("@/modules/people/service");
    const r = await deletePerson(actor, data.personId ?? "");
    throw new PendingInfo(`${r.name} entfernt.`);
  }, "");
}

export async function setPersonLinkedInAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/kunden", async (actor) => {
    await setPersonLinkedIn(actor, data);
  }, "LinkedIn-Profil aktualisiert.");
}

export async function setPersonFunctionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/kunden", async (actor) => {
    await setPersonFunction(actor, data);
  }, "Funktion aktualisiert; die bisherige Funktion wurde zeitlich abgeschlossen.");
}

export async function setRelationshipAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/kunden", async (actor) => {
    await setRelationship(actor, data);
  }, "Beziehungsstand gespeichert.");
}

export async function createAccessPlanAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? `/setups/${data.setupId}/personen`, async (actor) => {
    await createAccessPlan(actor, data);
  }, "Kontaktweg angelegt (Entwurf). Bitte Schritte mit Belegen ergänzen.");
}

export async function addAccessPlanStepAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/kunden", async (actor) => {
    await addAccessPlanStep(actor, data);
  }, "Schritt ergänzt.");
}

export async function changeAccessPlanStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/kunden", async (actor) => {
    await changeAccessPlanStatus(actor, data.accessPlanId ?? "", data);
  }, "Status des Kontaktwegs geändert.");
}

// --- Weeklys ------------------------------------------------------------------

export async function createReviewAction(fd: FormData) {
  const data = formToObject(fd);
  const participantIds = fd.getAll("participantIds").filter((v): v is string => typeof v === "string");
  return run(data.back ?? "/weeklys", async (actor) => {
    const r = await createReview(actor, { ...data, participantIds });
    return `/weeklys/${r.id}`;
  }, "Weekly angelegt.");
}

export async function saveReviewDraftAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.reviewId ?? "";
  return run(`/weeklys/${id}`, async (actor) => {
    await saveReviewDraft(actor, id, data);
  }, data.toStatus === "BESTAETIGUNG_OFFEN" ? "Entwurf gespeichert – Ergebnisvorschau zur Bestätigung." : "Notiz als Entwurf gespeichert.");
}

export async function addDecisionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/weeklys/${data.reviewId}`, async (actor) => {
    await addDecision(actor, data);
  }, "Entscheidung festgehalten.");
}

export async function confirmReviewAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.reviewId ?? "";
  return run(`/weeklys/${id}`, async (actor) => {
    await confirmReview(actor, id, data);
  }, "Weekly bestätigt. Der Stand ist jetzt versioniert; Aufgaben erscheinen in den persönlichen Ansichten.");
}

export async function correctReviewAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.reviewId ?? "";
  return run(`/weeklys/${id}`, async (actor) => {
    await correctReview(actor, id, data);
  }, "Korrekturversion gespeichert; die vorherige Version bleibt nachvollziehbar.");
}

// --- Accountplan ---------------------------------------------------------------

export async function createPriorityAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/kunden/${data.accountId}`, async (actor) => {
    await createPriority(actor, data);
  }, "Vorhaben als Vorschlag aufgenommen.");
}

export async function changePriorityAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/kunden", async (actor) => {
    const r = await changePriority(actor, data.priorityId ?? "", data);
    if (r.pendingAgreement) throw new PendingInfo("Deine Zustimmung ist gespeichert. „Vereinbart“ wird das Vorhaben, sobald BD und Principal zugestimmt haben.");
  }, "Priorität aktualisiert.");
}

export async function saveAccountPlanSnapshotAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/kunden/${data.accountId}`, async (actor) => {
    const s = await saveAccountPlanSnapshot(actor, data);
    return `/kunden/${data.accountId}/staende/${s.id}`;
  }, "Stand des Accountplans gespeichert.");
}

// --- Artefakte -------------------------------------------------------------------

export async function createArtifactDraftAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/setups/${data.setupId}/artefakte`, async (actor) => {
    const v = await createDraft(actor, data);
    return `/artefakte/${v.id}`;
  }, "Entwurf angelegt. Vorbefüllte Inhalte sind Vorschläge aus vorhandenen Daten – bitte prüfen.");
}

export async function saveArtifactVersionAction(fd: FormData) {
  const data = formToObject(fd);
  const content: Record<string, string> = {};
  for (const [k, v] of Object.entries(data)) if (k.startsWith("section:")) content[k.slice(8)] = v;
  const sourceIds = fd.getAll("sourceIds").filter((v): v is string => typeof v === "string");
  return run(`/artefakte/${data.versionId}`, async (actor) => {
    const v = await saveNewVersion(actor, { versionId: data.versionId, title: data.title, content, audience: data.audience || undefined, sourceIds });
    return `/artefakte/${v.id}`;
  }, "Neue Version gespeichert.");
}

export async function changeArtifactStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/artefakte/${data.versionId}`, async (actor) => {
    await changeArtifactStatus(actor, data);
  }, data.status === "FREIGEGEBEN" ? "Freigegeben. Das ist kein Versand und kein Vorstellungsereignis – Kopieren bleibt deine Handlung." : "Status geändert.");
}

// --- KI-Vorschläge -------------------------------------------------------------

export async function structureNoteAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.reviewId ?? "";
  return run(`/weeklys/${id}`, async (actor) => {
    const r = await structureReviewNote(actor, id);
    if (r.repeated) throw new PendingInfo("Diese Notiz wurde bereits strukturiert; es wurden keine neuen Vorschläge erzeugt.");
    if (r.created === 0) throw new PendingInfo(r.noSuggestionReason || `Keine neuen Vorschläge (${r.skipped} bereits bekannt, ${r.rejected ?? 0} zurückgewiesen).`);
    throw new PendingInfo(`${r.created} Vorschlag/Vorschläge erzeugt (${r.skipped} bereits bekannt, ${r.rejected ?? 0} zurückgewiesen). Bitte prüfen – nichts wurde automatisch übernommen.`);
  }, "");
}

export async function acceptSuggestionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/meine-arbeit", async (actor) => {
    const r = await acceptSuggestion(actor, data.suggestionId ?? "", data);
    if (r.message) throw new PendingInfo(r.message);
  }, "Vorschlag angenommen – das Objekt wurde im ungeprüften Zustand angelegt.");
}

export async function acceptSuggestionAsChanceAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/meine-arbeit", async (actor) => {
    await acceptSuggestionAsChance(actor, data.suggestionId ?? "", data);
  }, "Als Chance übernommen – sie steht „in Klärung“ im Projekt unter „Wo stehen wir?“.");
}

export async function suggestionFeedbackAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/meine-arbeit", async (actor) => {
    await giveFeedback(actor, data.suggestionId ?? "", data);
  }, "Rückmeldung gespeichert.");
}

// --- Quellenanbindung / Import -------------------------------------------------

export async function connectMailboxAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/einstellungen", async (actor) => {
    await connectMailbox(actor, { fixture: data.mode !== "echt" });
  }, "Postfach verbunden (Fixture-Modus – fiktive Testquellen, kein echter Abruf).");
}

export async function revokeMailboxAction() {
  return run("/einstellungen", async (actor) => {
    await revokeMailbox(actor);
  }, "Verbindung widerrufen; Zugangsdaten gelöscht.");
}

// --- Öffentliche Unternehmensrecherche (Etappe 16) -------------------------

export async function refreshCompanyResearchAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.accountId ?? "";
  return run(`/kunden/${id}`, async (actor) => {
    await refreshCompanyResearch(actor, id);
  }, "Recherche aktualisiert (Fixture-Daten, kein echter Internetzugriff).");
}

export async function importProtocolAction(fd: FormData) {
  const data = formToObject(fd);
  const file = fd.get("file");
  let text = data.text ?? "";
  let fileName = "";
  if (file instanceof File && file.size > 0) {
    if (file.size > 2_000_000) withFeedback("/eingang", "fehler", "Datei ist größer als 2 MB.");
    fileName = file.name;
    try {
      validateFileName(fileName);
    } catch (e) {
      withFeedback("/eingang", "fehler", e instanceof DomainError ? e.message : "Dateityp nicht zulässig.");
    }
    text = await file.text();
  }
  return run("/eingang", async (actor) => {
    const wantsAi = data.structure === "true" || data.structure === "on";
    const r = await importProtocol(actor, { ...data, text, fileName, structure: false });
    if (wantsAi && r.sourceId) {
      const e = await eingangFromSource(actor, r.sourceId);
      throw new PendingInfo(eingangMessage(e, r.repeated ? "Quelle war bereits importiert – neu ausgewertet" : "Quelle übernommen"));
    }
    if (r.repeated) throw new PendingInfo("Diese Quelle war bereits importiert – kein zweiter Import.");
    if (r.newVersion) throw new PendingInfo("Quelle war bekannt; geänderter Inhalt wurde als neue Version gespeichert.");
    const n = r.structured?.created ?? 0;
    throw new PendingInfo(`Quelle übernommen${r.structured ? ` und ausgewertet: ${n} Vorschlag/Vorschläge zur Prüfung` : ""}. Bitte Prüfliste und Vorschläge im Projekt ansehen.`);
  }, "");
}

export async function importMailboxItemAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/eingang", async (actor) => {
    if (data.structure === "true" || data.structure === "on" || data.kind === "CHAT") {
      return withBudget(importMailboxItemSmart(actor, data), (r) => eingangMessage(r, r.repeated ? `„${r.title}“ war schon importiert – neu ausgewertet` : `„${r.title}“ übernommen`));
    }
    const r = await importMailboxItem(actor, data);
    if (r.repeated) throw new PendingInfo("Dieses Objekt war bereits importiert – kein zweiter Import.");
    throw new PendingInfo(`„${r.job.title}“ übernommen${r.structured ? ` und ausgewertet: ${r.structured.created} Vorschlag/Vorschläge` : ""}. Warnungen: ${r.job.warnings.length}.`);
  }, "");
}

export async function decideMergeAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/eingang", async (actor) => {
    await decideMerge(actor, data);
  }, "Zuordnung entschieden.");
}

export async function confirmImportAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/eingang", async (actor) => {
    await confirmImport(actor, data);
  }, "Import bestätigt und protokolliert.");
}

/** e182: Einkaufssätze und Zahlungsziele mehrerer Freelancer in einem Arbeitsgang speichern */
export async function savePurchaseAction(fd: FormData) {
  return run("/einsaetze/einkauf", async (actor) => {
    const { savePurchaseRates, saveFreelancerTerms } = await import("@/modules/engagements/purchase");
    // erst alles lesen und prüfen, dann speichern – ein Eingabefehler lässt nichts halb gespeichert zurück
    const rates: { engagementId: string; ek: string; validFrom: string; expected: string }[] = [];
    const terms: { freelancerId: string; paymentTermDays: number | null }[] = [];
    for (const [key, value] of fd.entries()) {
      if (typeof value !== "string") continue;
      const v = value.trim();
      if (key.startsWith("ek:") && v) {
        const engagementId = key.slice(3);
        if (!FORM_UUID.test(engagementId)) throw new ValidationError("Unbekannter Einsatz in der Eingabe.");
        rates.push({ engagementId, ek: v, validFrom: String(fd.get(`ab:${engagementId}`) ?? "").trim(), expected: String(fd.get(`was:${engagementId}`) ?? "") });
      } else if (key.startsWith("ab:") && v && !String(fd.get(`ek:${key.slice(3)}`) ?? "").trim()) {
        throw new ValidationError("Zu einem „gilt ab“ fehlt der neue Einkaufssatz – es wurde nichts gespeichert.");
      } else if (key.startsWith("zz:")) {
        const freelancerId = key.slice(3);
        if (!FORM_UUID.test(freelancerId)) throw new ValidationError("Unbekannter Freelancer in der Eingabe.");
        const was = String(fd.get(`zzwas:${freelancerId}`) ?? "");
        const days = v === "" ? null : Number(v);
        if (days !== null && (!Number.isInteger(days) || days < 0 || days > 365)) throw new ValidationError("Zahlungsziel in Tagen (0 bis 365) – es wurde nichts gespeichert.");
        // nur was im Formular angefasst wurde (Stand beim Laden gegen Eingabe, als Zahl verglichen)
        if (days === (was === "" ? null : Number(was))) continue;
        terms.push({ freelancerId, paymentTermDays: days });
      }
    }
    for (const t of terms) await saveFreelancerTerms(actor, t);
    const r = rates.length ? await savePurchaseRates(actor, rates) : { saved: 0, failed: [] };
    const parts = [r.saved ? `${r.saved} ${r.saved === 1 ? "Einkaufssatz" : "Einkaufssätze"} gespeichert` : "", terms.length ? `${terms.length} ${terms.length === 1 ? "Zahlungsziel" : "Zahlungsziele"} gespeichert` : ""].filter(Boolean);
    if (r.failed.length) throw new ValidationError(`${parts.length ? `${parts.join(", ")}. ` : ""}Nicht gespeichert: ${r.failed.slice(0, 4).map((f) => `${f.label} – ${f.error}`).join(" · ")}${r.failed.length > 4 ? ` · und ${r.failed.length - 4} weitere` : ""}`);
    throw new PendingInfo(parts.length ? `${parts.join(", ")}.` : "Nichts geändert – es war nichts zu speichern.");
  }, "");
}

/** e181: offene Rechnungen jetzt aus Moco holen (Backoffice-Kennzahlen) */
export async function refreshReceivablesAction() {
  return run("/abrechnung/kennzahlen#forderungen", async (actor) => {
    const { refreshReceivables } = await import("@/modules/kennzahlen/backoffice");
    const r = await refreshReceivables(actor);
    if (!r.ok) throw new ValidationError(`Moco ließ sich nicht lesen: ${r.note ?? "unbekannter Grund"}`);
    throw new PendingInfo(`${r.invoices} offene ${r.invoices === 1 ? "Rechnung" : "Rechnungen"} aus Moco gelesen.${r.note ? ` ${r.note}` : ""}`);
  }, "");
}

/** e179: falsch zugeordneten Import in das richtige Projekt hängen */
export async function reassignImportAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/eingang", async (actor) => {
    const { reassignImport } = await import("@/modules/imports/service");
    const r = await reassignImport(actor, data);
    throw new PendingInfo(`„${r.title}“ liegt jetzt bei ${r.accountName} · ${r.setupName}.${r.moved ? ` ${r.moved} ${r.moved === 1 ? "offener Vorschlag ist" : "offene Vorschläge sind"} mit umgezogen${r.accountChanged ? "; Bezüge auf den alten Kunden sind gelöst" : ""}.` : ""}${r.kept ? ` ${r.kept} schon ${r.kept === 1 ? "übernommener Vorschlag bleibt" : "übernommene Vorschläge bleiben"}, wo ${r.kept === 1 ? "er ist" : "sie sind"}.` : ""}${r.elsewhere ? ` ${r.elsewhere} ${r.elsewhere === 1 ? "Vorschlag liegt" : "Vorschläge liegen"} schon in einem anderen Projekt oder ${r.elsewhere === 1 ? "stammt" : "stammen"} aus mehreren Quellen und ${r.elsewhere === 1 ? "ist" : "sind"} nicht mit umgezogen.` : ""}${r.persons ? ` Achtung: ${r.persons} aus der Prüfliste angelegte ${r.persons === 1 ? "Person steht" : "Personen stehen"} noch beim alten Kunden – bitte dort prüfen.` : ""}`);
  }, "");
}

/** e179: Import verwerfen und seinen Inhalt löschen */
export async function discardImportAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/eingang", async (actor) => {
    const { discardImport } = await import("@/modules/imports/service");
    const r = await discardImport(actor, data);
    throw new PendingInfo(`„${r.title}“ verworfen: Quelle${r.suggestions ? ` und ${r.suggestions} ${r.suggestions === 1 ? "Vorschlag" : "Vorschläge"}` : ""} gelöscht.${r.ignored ? " Das Postfachobjekt ist ab jetzt ignoriert und taucht in der Auswahl nicht mehr auf." : ""}`);
  }, "");
}

const mailboxBack = (fd: FormData) => {
  const art = String(fd.get("art") ?? "");
  const q = String(fd.get("q") ?? "").slice(0, 120);
  const p = new URLSearchParams();
  if (art === "TERMIN" || art === "CHAT") p.set("art", art);
  if (q) p.set("q", q);
  if (fd.get("zeigen") === "ignorierte") p.set("zeigen", "ignorierte");
  return `/eingang${p.size ? `?${p}` : ""}#postfach`;
};

/** e179: Postfachobjekt nicht importieren – aus der eigenen Auswahl ausblenden */
export async function ignoreMailboxItemAction(fd: FormData) {
  const data = formToObject(fd);
  return run(mailboxBack(fd), async (actor) => {
    const { ignoreMailboxItem } = await import("@/modules/imports/service");
    await ignoreMailboxItem(actor, data);
  }, "Ignoriert – das Objekt taucht in deiner Auswahl nicht mehr auf.");
}

export async function unignoreMailboxItemAction(fd: FormData) {
  const data = formToObject(fd);
  return run(mailboxBack(fd), async (actor) => {
    const { unignoreMailboxItem } = await import("@/modules/imports/service");
    await unignoreMailboxItem(actor, data);
  }, "Wieder in der Auswahl.");
}

// --- Führungsebenen ------------------------------------------------------------

export async function createSupportRequestAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/meine-arbeit", async (actor) => {
    await createSupportRequest(actor, data);
  }, "Unterstützungsauftrag angefragt. Die operative Fallverantwortung bleibt beim BD.");
}

export async function respondSupportRequestAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/meine-arbeit", async (actor) => {
    await respondToSupportRequest(actor, data.requestId ?? "", data);
  }, "Rückmeldung zum Unterstützungsauftrag gespeichert.");
}

export async function createLeadershipReviewAction(fd: FormData) {
  const data = formToObject(fd);
  const participantIds = fd.getAll("participantIds").filter((v): v is string => typeof v === "string");
  return run("/ziele", async (actor) => {
    const r = await createLeadershipReview(actor, { ...data, participantIds });
    return `/fuehrung/${r.id}`;
  }, "Review angelegt.");
}

export async function saveLeadershipDraftAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/fuehrung/${data.reviewId}`, async (actor) => {
    await saveLeadershipDraft(actor, data.reviewId ?? "", { version: Number(data.version), noteDraft: data.noteDraft ?? "" });
  }, "Notiz als Entwurf gespeichert.");
}

export async function addLeadershipDecisionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/fuehrung/${data.reviewId}`, async (actor) => {
    await addLeadershipDecision(actor, { reviewId: data.reviewId ?? "", content: data.content ?? "", scope: data.scope, rationale: data.rationale });
  }, "Entscheidung festgehalten.");
}

export async function confirmLeadershipReviewAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/fuehrung/${data.reviewId}`, async (actor) => {
    await confirmLeadershipReview(actor, data.reviewId ?? "", { version: Number(data.version) });
  }, "Review bestätigt und versioniert.");
}

export async function addConfidentialNoteAction(fd: FormData) {
  const data = formToObject(fd);
  const audienceUserIds = fd.getAll("audienceUserIds").filter((v): v is string => typeof v === "string");
  return run(`/fuehrung/${data.reviewId}`, async (actor) => {
    await addConfidentialNote(actor, { ...data, audienceUserIds });
  }, "Vertrauliche Notiz gespeichert – nur für den gewählten Empfängerkreis sichtbar.");
}

export async function createGoalAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/ziele", async (actor) => {
    const g = await createGoal(actor, data);
    return `/ziele/${g.id}`;
  }, "Ziel als Entwurf angelegt (Version 1).");
}

export async function updateGoalAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/ziele/${data.goalId}`, async (actor) => {
    await updateGoal(actor, data.goalId ?? "", data);
  }, "Neue Zielversion gespeichert.");
}

export async function changeGoalStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/ziele/${data.goalId}`, async (actor) => {
    const r = await changeGoalStatus(actor, data.goalId ?? "", { version: Number(data.version), status: data.status as never });
    if (r.pendingAgreement) throw new PendingInfo("Deine Zustimmung ist gespeichert. „Vereinbart“ wird das Ziel, sobald CEO und Principal zugestimmt haben.");
  }, "Zielstatus geändert.");
}

export async function addGoalContributionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? `/ziele/${data.goalId}`, async (actor) => {
    await addGoalContribution(actor, data);
  }, "Zielbeitrag festgehalten.");
}

// --- Chancen, Angebote, Aufträge (Etappe 5) -----------------------------------------

export async function createOpportunityAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? `/setups/${data.setupId}`, async (actor) => {
    const o = await createOpportunity(actor, data);
    // aus einer Schlüssel-Initiative heraus angelegt (Etappe 44): gleich zuordnen und dort bleiben
    if (data.initiativeId) {
      await linkChanceToInitiative(actor, o.id, data.initiativeId);
      if (data.back) return data.back;
    }
    return `/chancen/${o.id}`;
  }, "Chance angelegt.");
}

export async function updateOpportunityAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await updateOpportunity(actor, data.opportunityId ?? "", data);
  }, "Chance aktualisiert.");
}

export async function reassignOpportunityOwnerAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await reassignOpportunityOwner(actor, data.opportunityId ?? "", data);
  }, "Verantwortlichkeit umgestellt.");
}

export async function saveMeddpiccAction(fd: FormData) {
  const data = formToObject(fd);
  const { opportunityId, version, ...fields } = data;
  return run(`/chancen/${opportunityId}`, async (actor) => {
    await saveMeddpicc(actor, opportunityId ?? "", { version: Number(version), fields });
  }, "Qualifizierungshilfe gespeichert – ohne Bewertung, nur dokumentiert.");
}

export async function confirmOpportunityAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await confirmOpportunity(actor, data.opportunityId ?? "", data);
  }, "Chance bestätigt – mit Quelle und Zeitpunkt dokumentiert.");
}

export async function changeOpportunityStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/chancen/${data.opportunityId}`), async (actor) => {
    await changeOpportunityStatus(actor, data.opportunityId ?? "", { version: Number(data.version), status: data.status as never, reason: data.reason });
  }, "Status der Chance geändert.");
}

export async function addParticipationAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await addParticipation(actor, data);
  }, "Rolle im Buying Center festgehalten.");
}

export async function removeParticipationAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await removeParticipation(actor, data.participationId ?? "");
  }, "Rolle entfernt.");
}

export async function createProfileReferenceAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/einstellungen", async (actor) => {
    await createProfileReference(actor, data);
  }, "Profilreferenz angelegt (nur Verweis, kein Profilinhalt).");
}

export async function createOfferAction(fd: FormData) {
  const data = formToObject(fd);
  const profileReferenceIds = fd.getAll("profileReferenceIds").filter((v): v is string => typeof v === "string");
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await createOffer(actor, { ...data, profileReferenceIds });
  }, "Angebot als Entwurf angelegt. Ein Entwurf gilt nicht als vorgestellt.");
}

export async function presentOfferAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await presentOffer(actor, data.offerId ?? "", data);
  }, "Vorstellungsereignis bestätigt und belegt.");
}

export async function changeOfferStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await changeOfferStatus(actor, data.offerId ?? "", { version: Number(data.version), status: data.status as never, note: data.note });
  }, data.status === "AKZEPTIERT" ? "Rückmeldung festgehalten. Ein akzeptiertes Angebot ist noch kein Auftrag." : "Angebotsstatus geändert.");
}

export async function createOrderAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await createOrder(actor, data);
  }, "Auftrag in Vorbereitung angelegt.");
}

export async function confirmOrderAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await confirmOrder(actor, data.orderId ?? "", data);
  }, "Beauftragung bestätigt.");
}

export async function orderEvidenceIncompleteAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await markOrderEvidenceIncomplete(actor, data.orderId ?? "", { version: Number(data.version), note: data.note ?? "" });
  }, "Fehlender Nachweis festgehalten.");
}

export async function cancelOrderAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await cancelOrder(actor, data.orderId ?? "", { version: Number(data.version), reason: data.reason ?? "" });
  }, "Auftrag beendet/storniert.");
}

export async function addStartRequirementAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await addStartRequirement(actor, data);
  }, "Startvoraussetzung erfasst.");
}

export async function setRequirementStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await setRequirementStatus(actor, data.requirementId ?? "", data);
  }, "Stand der Startvoraussetzung gespeichert.");
}

export async function markReadyAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await markReady(actor, data.orderId ?? "", { version: Number(data.version) });
  }, "Einsatz startbereit – alle erfassten Startvoraussetzungen sind bestätigt oder begründet nicht anwendbar.");
}

export async function markStartedAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId}`, async (actor) => {
    await markStarted(actor, data.orderId ?? "", { version: Number(data.version), startedAt: data.startedAt, note: data.note });
  }, "Start als bestätigtes Ereignis festgehalten.");
}

// --- Governance: Sperren/Löschen, Verwaltung (Etappe 5 Teil B) -----------------------

export async function lockSourceAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? `/quellen/${data.sourceId}`, async (actor) => {
    const r = await lockSource(actor, data.sourceId ?? "", data);
    throw new PendingInfo(`Quelle gesperrt. Zur erneuten Prüfung markiert: ${r.suggestionsSuperseded} Vorschläge, ${r.artifactVersionsSuperseded} Artefaktfassungen, ${r.assertionsSuperseded} Aussagen.`);
  }, "Quelle gesperrt.");
}

export async function eraseSourceAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? `/quellen/${data.sourceId}`, async (actor) => {
    await eraseSourceContent(actor, data.sourceId ?? "", data);
  }, "Inhalt der Quelle entfernt; Metadaten und Protokoll bleiben.");
}

export async function pseudonymizePersonAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/verwaltung/fristen", async (actor) => {
    await pseudonymizePerson(actor, data);
  }, "Ansprechpartner gelöscht (Stammdaten pseudonymisiert).");
}

export async function purgeExpiredLogsAction() {
  return run("/verwaltung/fristen", async (actor) => {
    const r = await purgeExpiredLogs(actor);
    throw new PendingInfo(`Gelöscht: ${r.auditEvents} Protokolleinträge, ${r.aiJobs} KI-Auftragsprotokolle.`);
  }, "Abgelaufene Protokolleinträge gelöscht.");
}

export async function assignRoleAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/verwaltung", async (actor) => {
    // Account Lead = Kundenverantwortung (PRINCIPAL kundenbezogen) mit Stufe ACCOUNT_LEAD
    if (data.role === "ACCOUNT_LEAD") {
      if (!data.accountId) throw new ValidationError("Account Lead wird je Kunde vergeben – bitte einen Kunden wählen.");
      await assignRole(actor, { ...data, role: "PRINCIPAL", level: "ACCOUNT_LEAD" });
    } else await assignRole(actor, { ...data, level: data.role === "PRINCIPAL" ? "PRINCIPAL" : "" });
  }, "Rolle zugewiesen.");
}

export async function revokeRoleAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/verwaltung", async (actor) => {
    await revokeRole(actor, data.roleAssignmentId ?? "");
  }, "Rolle entzogen.");
}

export async function setUserStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/verwaltung", async (actor) => {
    await setUserStatus(actor, data.userId ?? "", data.status === "INACTIVE" ? "INACTIVE" : "ACTIVE");
  }, "Zugangsstatus geändert.");
}

export async function confirmCollectionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/angebot-bestellung/${data.caseId ?? ""}#sammelbestellung`, async (actor) => {
    const { confirmCollection } = await import("@/modules/o2o/service");
    await confirmCollection(actor, data.caseId ?? "", data);
    return "/angebot-bestellung?ansicht=alle";
  }, "Sammelbestellung bestätigt – je Position ein Vorgang mit derselben Bestellnummer.");
}

export async function runOrderSyncAction() {
  return run("/angebot-bestellung#abgleich", async (actor) => {
    const { runSyncNow } = await import("@/modules/o2o/sync");
    const r = await runSyncNow(actor);
    throw new PendingInfo(`Abgleich fertig: ${r.items.length ? `${r.items.length} Hinweis${r.items.length === 1 ? "" : "e"}` : "alles synchron"}${r.retried ? `, ${r.retried} Ablage(n) nachgeholt` : ""}${r.error ? ` – ${r.error}` : ""}.`);
  }, "Abgleich fertig.");
}

export async function hideOrderSyncItemAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back === "/gleichlauf" ? "/gleichlauf" : "/angebot-bestellung#abgleich", async (actor) => {
    const { hideSyncItem } = await import("@/modules/o2o/sync");
    await hideSyncItem(actor, data.key ?? "");
  }, "Hinweis ausgeblendet.");
}

export async function refileCaseAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/angebot-bestellung/${data.caseId ?? ""}`, async (actor) => {
    const { requireCase } = await import("@/modules/o2o/service");
    await requireCase(actor, data.caseId ?? "");
    const { fileCaseDocuments } = await import("@/modules/o2o/files");
    const r = await fileCaseDocuments(data.caseId ?? "");
    if (r.state === "FEHLER") throw new (await import("@/lib/errors")).ValidationError(`SharePoint: ${r.note ?? "Ablage fehlgeschlagen"}`);
    if (r.state !== "ABGELEGT") throw new PendingInfo("Nichts abzulegen – SharePoint ist aus oder es gibt keine Datei.");
  }, "In SharePoint abgelegt.");
}

export async function saveTargetsAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/start#ausblick", async (actor) => {
    const { saveTargets } = await import("@/modules/settings/targets");
    await saveTargets(actor, data);
  }, "Ziele gespeichert.");
}

export async function saveDeadlinesAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/verwaltung#fristen", async (actor) => {
    const { saveDeadlines } = await import("@/modules/settings/deadlines");
    await saveDeadlines(actor, data);
  }, "Fristen gespeichert.");
}

export async function renameUserAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/verwaltung", async (actor) => {
    await renameUser(actor, data.userId ?? "", data.displayName ?? "");
  }, "Name geändert.");
}

export async function createUserAccessAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/verwaltung", async (actor) => {
    await createUserAccess(actor, data);
  }, "Zugang angelegt. Die Person kann sich jetzt mit ihrem Microsoft-365-Konto anmelden; bitte Rollen zuweisen.");
}

// --- Etappe 6: Dokumente, Kundenanlage aus Dokument, KI-Konfiguration ---------

function fileFrom(fd: FormData, name: string): File | null {
  const f = fd.get(name);
  return f instanceof File && f.size > 0 ? f : null;
}

export async function uploadDocumentAction(fd: FormData) {
  const data = formToObject(fd);
  const back = `/setups/${data.setupId ?? ""}`;
  return run(back, async (actor) => {
    const r = await uploadDocument(actor, data, fileFrom(fd, "file"));
    if (r.extract.status !== "OK") throw new PendingInfo(`Dokument gespeichert. ${r.extract.note ?? ""}`.trim());
    return `/quellen/${r.sourceId}`;
  }, "Dokument als Quelle gespeichert. Text wurde extrahiert.");
}

function eingangMessage(r: { created: number; rejected: number; accountName: string | null; reason: string; noSuggestionReason: string }, head: string): string {
  const where = r.accountName ? ` · Kunde ${r.accountName} (erkannt über ${r.reason})` : " · kein bekannter Kunde erkannt – die Karten schlagen Kunde/Zuordnung vor";
  if (r.created === 0) return `${head}${where}. Keine neuen Karten${r.noSuggestionReason ? `: ${r.noSuggestionReason}` : ""}${r.rejected ? ` (${r.rejected} ohne Beleg verworfen)` : ""}.`;
  return `${head}${where}. ${r.created} Karte(n) unter „Vorschläge“ – je ein Klick zum Übernehmen.`;
}

/** „Was gibt es Neues?“ (Etappe 36): Kunde/Projekt automatisch erkennen oder gewähltes Projekt, Karten erzeugen. */

/**
 * Eingangs-Auswertung mit Zeitbudget (Etappe 39): Antwortet die KI nicht innerhalb weniger Sekunden, läuft die Auswertung
 * im Hintergrund weiter (after), die Seite antwortet sofort und zeigt den Lauf unter „Vorschläge“ an – statt eines Knopfes,
 * der minutenlang scheinbar nichts tut.
 */
const EINGANG_BUDGET_MS = 8_000;
async function withBudget<T>(work: Promise<T>, onDone: (r: T) => string): Promise<never> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((res) => { timer = setTimeout(() => res("timeout"), EINGANG_BUDGET_MS); });
  const quiet = work.then((r) => ({ r }), (e: unknown) => ({ e }));
  const first = await Promise.race([quiet, timeout]);
  if (timer) clearTimeout(timer);
  if (first === "timeout") {
    after(async () => { const done = await quiet; if ("e" in done) console.error("Eingang im Hintergrund:", done.e); });
    throw new PendingInfo("Die KI wertet noch aus – das dauert bei langen Mails bis zu zwei Minuten. Die Karten erscheinen unter „Vorschläge“, sobald sie fertig sind; die Seite aktualisiert sich von selbst.");
  }
  if ("e" in first) throw first.e;
  throw new PendingInfo(onDone(first.r));
}

export async function eingangAction(fd: FormData) {
  const data = formToObject(fd);
  const back = backOf(data, "/start#vorschlaege");
  return run(back, async (actor) => {
    return withBudget(eingangFromText(actor, data), (r) => eingangMessage(r, "Eingespielt"));
  }, "");
}

/** Falsch zugeordneter Eingang: anderem Kunden/Projekt zuordnen und neu auswerten (Etappe 42). */
export async function reassignIntakeAction(fd: FormData) {
  const data = formToObject(fd);
  const back = backOf(data, "/start#vorschlaege");
  return run(back, async (actor) => {
    const { reassignIntake } = await import("@/modules/eingang/service");
    return withBudget(reassignIntake(actor, data.suggestionId ?? "", data.setupId ?? "", { learn: data.learn === "true" }), (r) => `${eingangMessage(r, `Neu zugeordnet zu ${r.accountName}`)}${r.learned.length ? ` Kennung gelernt: ${r.learned.join(", ")}.` : ""}`);
  }, "");
}

/** Kunden-Kennungen (Mail-Domänen, Kürzel) pflegen. */
export async function setAccountKeysAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/kunden/${data.accountId ?? ""}#kennungen`, async (actor) => {
    const { setAccountKeys } = await import("@/modules/accounts/keys");
    await setAccountKeys(actor, data.accountId ?? "", data);
  }, "Kennungen gespeichert – Mails von diesen Domänen werden künftig eindeutig diesem Kunden zugeordnet.");
}

/** Quelle (Mail, Notiz, Protokoll) mit der aktuellen Auswertungslogik neu auswerten. */
export async function reevaluateSourceAction(fd: FormData) {
  const data = formToObject(fd);
  const back = backOf(data, "/start#vorschlaege");
  return run(back, async (actor) => {
    return withBudget(eingangFromSource(actor, data.sourceId ?? "", { autoRoute: data.auto === "true" }), (r) => eingangMessage(r, "Neu ausgewertet"));
  }, "");
}

export async function smartDumpAction(fd: FormData) {
  const data = formToObject(fd);
  const back = backOf(data, "/start");
  return run(back, async (actor) => {
    const r = await smartDump(actor, data);
    if (r.repeated) throw new PendingInfo("Dieser Text wurde schon einmal so eingefügt; es wurden keine neuen Vorschläge erzeugt.");
    if (r.created === 0) throw new PendingInfo(r.noSuggestionReason ? `Gespeichert, aber keine Vorschläge: ${r.noSuggestionReason}` : `Gespeichert, aber keine neuen Vorschläge (${r.skipped} bereits vorhanden, ${r.rejected} zurückgewiesen).`);
    if (!data.back) return `/setups/${data.setupId ?? ""}`;
    throw new PendingInfo(`Eingespielt – ${r.created} Vorschlag/Vorschläge unter „Vorschläge“ zum Übernehmen.`);
  }, "Text gespeichert und Vorschläge erzeugt – bitte im Projekt prüfen.");
}

export async function structureSourceAction(fd: FormData) {
  const data = formToObject(fd);
  const back = data.back ?? `/quellen/${data.sourceId ?? ""}`;
  return run(back, async (actor) => {
    const r = await structureSource(actor, data.sourceId ?? "");
    if (r.repeated) throw new PendingInfo("Diese Quelle wurde mit diesem Stand bereits strukturiert; es wurden keine neuen Vorschläge erzeugt.");
    if (r.created === 0) throw new PendingInfo(r.noSuggestionReason ? `Keine Vorschläge: ${r.noSuggestionReason}` : `Keine neuen Vorschläge (${r.skipped} bereits vorhanden, ${r.rejected} zurückgewiesen).`);
    return `/setups/${data.setupId ?? ""}`;
  }, "Vorschläge aus der Quelle erzeugt – bitte im Projekt prüfen.");
}

export async function startIntakeAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/kunden/anlage/neu", async (actor) => {
    const p = await startIntake(actor, data, fileFrom(fd, "file"));
    return `/kunden/anlage/${p.id}`;
  }, "Dokument gelesen. Bitte den Vorschlag prüfen und übernehmen.");
}

export async function applyIntakeAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.proposalId ?? "";
  return run(`/kunden/anlage/${id}`, async (actor) => {
    const r = await applyIntake(actor, id, formToApplyInput(data));
    const summary = `${r.created.persons} Personen, ${r.created.signals} Signale, ${r.created.needs} Chancen, ${r.created.actions + r.created.contacts + r.created.questions} Vorschläge`;
    if (r.problems.length > 0) throw new PendingInfo(`Übernommen (${summary}). Nicht übernommen: ${r.problems.join(" · ")}`);
    return `/setups/${r.setupId}`;
  }, "Übernommen – alles im ungeprüften Zustand; Folgeaktivitäten und Kontaktaufnahmen stehen als Vorschläge bereit.");
}

export async function discardIntakeAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/kunden", async (actor) => {
    await discardIntake(actor, data.proposalId ?? "");
  }, "Anlagevorschlag verworfen. Das Dokument bleibt als persönliche Quelle erhalten.");
}

export async function saveAiTaskSettingAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/verwaltung/ki", async (actor) => {
    await saveTaskSetting(actor, data);
  }, "Einstellung gespeichert.");
}

export async function testAiConnectionAction() {
  return run("/verwaltung/ki", async (actor) => {
    const r = await testConnection(actor);
    throw new PendingInfo(`Verbindung in Ordnung – ${r.detail}`);
  }, "");
}

// --- Etappe 7: Interview, Personenbewertung ----------------------------------

export async function startInterviewAction(fd: FormData) {
  const data = formToObject(fd);
  const back = data.setupId ? `/setups/${data.setupId}` : "/kunden";
  return run(back, async (actor) => {
    const iv = await startInterview(actor, data);
    return `/interviews/${iv.id}`;
  }, "Interview gestartet. Antworte in eigenen Worten – Diktierfunktion (Windows-Taste + H) funktioniert im Textfeld.");
}

export async function answerInterviewAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.interviewId ?? "";
  return run(`/interviews/${id}`, async (actor) => {
    const r = await answerInterview(actor, data);
    if (r.done) throw new PendingInfo("Alle Themen sind abgedeckt – du kannst das Interview abschließen oder weitere Angaben ergänzen.");
  }, "Antwort gespeichert.");
}

export async function finishInterviewAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.interviewId ?? "";
  return run(`/interviews/${id}`, async (actor) => {
    const r = await finishInterview(actor, id);
    return `/kunden/anlage/${r.proposal.id}`;
  }, "Interview ausgewertet. Bitte den Vorschlag prüfen und übernehmen.");
}

export async function discardInterviewAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? "/kunden", async (actor) => {
    await discardInterview(actor, data.interviewId ?? "");
  }, "Interview verworfen.");
}

export async function saveAssessmentAction(fd: FormData) {
  const data = formToObject(fd);
  return run(data.back ?? `/setups/${data.setupId ?? ""}/personen`, async (actor) => {
    await upsertAssessment(actor, data);
  }, "Einschätzung gespeichert.");
}

// --- Vorgehensmuster (Etappe 20) ---------------------------------------------

/** Rücksprung: explizit übergebenes „back“, sonst die Musterübersicht. Nur interne Pfade. */
function backOf(data: Record<string, string | undefined>, fallback: string): string {
  const b = data.back ?? "";
  return b.startsWith("/") && !b.startsWith("//") ? b : fallback;
}

export async function startPlaybookRunAction(fd: FormData) {
  const data = formToObject(fd);
  const back = backOf(data, "/vorgehen");
  return run(back, async (actor) => {
    const r = await startPlaybookRun(actor, data);
    // Bei neuem Projekt direkt dorthin, wo das Vorgehen läuft
    return data.newSetupName && !data.setupId ? `/setups/${r.setupId}` : back;
  }, "Vorgehen gestartet. Der erste Schritt liegt als Aktion bei der verantwortlichen Person.");
}

export async function completeRunStepAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/vorgehen"), async (actor) => {
    await completeRunStep(actor, data.runStepId ?? "", data);
  }, "Schritt erledigt – der nächste Schritt ist angelegt.");
}

export async function skipRunStepAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/vorgehen"), async (actor) => {
    await skipRunStep(actor, data.runStepId ?? "", data);
  }, "Schritt übersprungen (Begründung ist dokumentiert).");
}

export async function pauseRunAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/vorgehen"), async (actor) => {
    await pauseRun(actor, data.runId ?? "", data);
  }, "Vorgehen zurückgestellt.");
}

export async function resumeRunAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/vorgehen"), async (actor) => {
    await resumeRun(actor, data.runId ?? "", { version: data.version ?? "0" });
  }, "Vorgehen wieder aufgenommen.");
}

export async function reassignRunOwnerAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/vorgehen"), async (actor) => {
    await reassignRunOwner(actor, data.runId ?? "", data);
  }, "Verantwortung für das Vorgehen umgestellt.");
}

export async function setAccountDormantAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.accountId ?? "";
  return run(backOf(data, `/kunden/${id}`), async (actor) => {
    await setAccountDormant(actor, id, data.dormant === "true");
  }, data.dormant === "true" ? "Kunde als ruhend markiert." : "Kunde wieder als aktiv geführt.");
}

export async function createPlaybookAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/vorgehen", async (actor) => {
    const p = await createPlaybook(actor, data);
    return `/vorgehen/${p.id}`;
  }, "Vorgehensmuster angelegt – jetzt Schritte ergänzen.");
}

export async function updatePlaybookAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.playbookId ?? "";
  return run(`/vorgehen/${id}`, async (actor) => {
    await updatePlaybook(actor, id, data);
  }, "Vorgehensmuster gespeichert.");
}

export async function addPlaybookStepAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.playbookId ?? "";
  return run(`/vorgehen/${id}`, async (actor) => {
    await addPlaybookStep(actor, id, data);
  }, "Schritt ergänzt.");
}

export async function updatePlaybookStepAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/vorgehen/${data.playbookId ?? ""}`, async (actor) => {
    await updatePlaybookStep(actor, data.stepId ?? "", data);
  }, "Schritt gespeichert.");
}

export async function removePlaybookStepAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/vorgehen/${data.playbookId ?? ""}`, async (actor) => {
    await removePlaybookStep(actor, data.stepId ?? "");
  }, "Schritt entfernt.");
}

export async function movePlaybookStepAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/vorgehen/${data.playbookId ?? ""}`, async (actor) => {
    await movePlaybookStep(actor, data.stepId ?? "", data.direction === "up" ? "up" : "down");
  }, "Reihenfolge geändert.");
}

export async function draftRunStepAction(fd: FormData) {
  const data = formToObject(fd);
  const back = backOf(data, "/vorgehen");
  return run(back, async (actor) => {
    await proposeStepDrafts(actor, data.runStepId ?? "");
    return `${back.split("#")[0]}#vorgehen`;
  }, "Entwürfe erstellt – bitte prüfen und Platzhalter ergänzen.");
}

// --- Strategischer Fokus (Etappe 21) -------------------------------------------

export async function updateFocusAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/vorgehen", async (actor) => {
    await updateFocus(actor, data);
    return "/vorgehen#fokus";
  }, "Strategischer Fokus gespeichert – gilt ab sofort für alle KI-Agenten und Standardaufgaben.");
}

// --- Kunden-Health-Check (Etappe 23) -------------------------------------------

export async function saveHealthAnswerAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.accountId ?? "";
  const items = fd.getAll("items").filter((x): x is string => typeof x === "string");
  return run(`/kunden/${id}/health${data.mode === "edit" ? "#antworten" : ""}`, async (actor) => {
    await saveHealthAnswer(actor, id, { ...data, items });
  }, data.mode === "edit" ? "Antwort geändert – der Health-Check ist neu berechnet." : "Antwort gespeichert – nächste Frage.");
}

export async function updateOrderDatesAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/kunden"), async (actor) => {
    await updateOrderDates(actor, data.orderId ?? "", data);
  }, "Einsatzdaten gespeichert – die Verlängerungsregel richtet sich danach.");
}

export async function endOrderAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/kunden"), async (actor) => {
    const { endOrder } = await import("@/modules/health/service");
    const r = await endOrder(actor, data.orderId ?? "", data);
    throw new PendingInfo(`Einsatz beendet zum ${r.end} – verschwindet aus allen Übersichten${r.engagements ? ` (${r.engagements} Einsatzakte(n) auf „endet“ gesetzt)` : ""}.`);
  }, "Einsatz beendet.");
}

export async function recordExistingEngagementAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.accountId ?? "";
  return run(`/kunden/${id}/health`, async (actor) => {
    await recordExistingEngagement(actor, id, data);
  }, "Laufender Einsatz nachgetragen.");
}

// --- Kundenagenda, Beschaffungsweg, Berater, SOS (Etappe 26) -------------------

export async function createInitiativeAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/kunden/${data.accountId ?? ""}`), async (actor) => {
    await createInitiative(actor, data);
  }, "In die Kundenagenda aufgenommen.");
}

export async function setInitiativeStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/kunden"), async (actor) => {
    await setInitiativeStatus(actor, data.initiativeId ?? "", data);
  }, "Kundenagenda aktualisiert.");
}

export async function linkChanceInitiativeAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/chancen/${data.opportunityId ?? ""}`), async (actor) => {
    await linkChanceToInitiative(actor, data.opportunityId ?? "", data.initiativeId || null);
  }, "Zuordnung zur Kundeninitiative gespeichert.");
}

export async function updateProcurementAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/kunden/${data.accountId ?? ""}`), async (actor) => {
    await updateProcurement(actor, data.accountId ?? "", data);
  }, "Beschaffungsweg gespeichert.");
}

export async function setOrderConsultantAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/kunden"), async (actor) => {
    await setOrderConsultant(actor, data.orderId ?? "", data);
  }, "Berater im Einsatz gespeichert.");
}

export async function createSosAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/kunden/${data.accountId ?? ""}`), async (actor) => {
    await createSos(actor, data);
  }, "SOS ausgelöst – BD und Principal sehen es sofort auf der Startseite.");
}

export async function changeSosStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/start"), async (actor) => {
    await changeSosStatus(actor, data.sosId ?? "", data);
  }, "SOS aktualisiert.");
}

// --- Vertrag am Einsatz (Feedback Pilot) --------------------------------------

export async function setContractLinkAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/kunden"), async (actor) => {
    await setContractLink(actor, data.orderId ?? "", data);
  }, "Verweis auf Vertrag/Bestellung gespeichert.");
}

export async function attachContractAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/kunden"), async (actor) => {
    await attachContractDocument(actor, data.orderId ?? "", fileFrom(fd, "file"));
  }, "Vertrag/Bestellung hochgeladen – sichtbar für das Kundenteam (BD, Principal, Sales Operations, Beteiligte).");
}

// --- Kollaborationskern (Etappe 27) ------------------------------------------

export async function createWorkItemAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/meine-arbeit"), async (actor) => {
    const w = await createWorkItem(actor, data);
    if (data.open === "1") return `/aufgaben/${w.id}`;
  }, "Aufgabe angelegt.");
}

export async function workItemAction(fd: FormData) {
  const data = formToObject(fd);
  const labels: Record<string, string> = {
    ANNEHMEN: "Angenommen.",
    UEBERNEHMEN: "Übernommen – die Aufgabe liegt jetzt bei dir.",
    ABLEHNEN: "Abgelehnt – die Auftraggeber:in ist informiert.",
    STARTEN: "In Arbeit.",
    FORTSETZEN: "Weiter in Arbeit.",
    BLOCKIEREN: "Als blockiert markiert.",
    ABSCHLIESSEN: "Abgeschlossen.",
    ABNEHMEN: "Abgenommen – erledigt.",
    ZURUECKGEBEN: "Zur Nacharbeit zurückgegeben.",
    VERWERFEN: "Verworfen.",
    ERNEUT_ANFRAGEN: "Erneut angefragt.",
  };
  return run(backOf(data, `/aufgaben/${data.workItemId ?? ""}`), async (actor) => {
    const u = await actOnWorkItem(actor, data.workItemId ?? "", data);
    if (data.action === "ABSCHLIESSEN" && u.status === "ZUR_PRUEFUNG") throw new PendingInfo("Ergebnis übergeben – liegt jetzt zur Prüfung bei der Auftraggeber:in.");
  }, labels[data.action ?? ""] ?? "Gespeichert.");
}

/** e171: Betreuungsübergabe mit einem Klick annehmen – Zuordnung am Einsatz und Aufgabe erledigt. */
export async function takeOverCareAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/aufgaben/${data.workItemId ?? ""}`), async (actor) => {
    await (await import("@/modules/engagements/care")).takeOverCare(actor, data.workItemId ?? "");
  }, "Betreuung übernommen – du bist am Einsatz eingetragen, die Aufgabe ist erledigt.");
}

export async function reassignWorkItemAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/aufgaben/${data.workItemId ?? ""}`), async (actor) => {
    await reassignWorkItem(actor, data.workItemId ?? "", data);
  }, "Umverteilt.");
}

export async function updateWorkItemAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/aufgaben/${data.workItemId ?? ""}`), async (actor) => {
    await updateWorkItem(actor, data.workItemId ?? "", data);
  }, "Gespeichert.");
}

export async function toggleChecklistAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/aufgaben/${data.workItemId ?? ""}`), async (actor) => {
    await toggleChecklistItem(actor, data.workItemId ?? "", data);
  }, "Checkliste aktualisiert.");
}

export async function watchWorkItemAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/aufgaben/${data.workItemId ?? ""}`), async (actor) => {
    await setWatching(actor, data.workItemId ?? "", data.watch === "1");
  }, data.watch === "1" ? "Du beobachtest diese Aufgabe." : "Du beobachtest diese Aufgabe nicht mehr.");
}

export async function addCommentAction(fd: FormData) {
  const data = formToObject(fd);
  const back = backOf(data, "/start");
  return run(back, async (actor) => {
    const r = await addComment(actor, data);
    if (r.skipped.length) throw new PendingInfo(`Kommentar gespeichert. Nicht erwähnt, weil ohne Zugriff: ${r.skipped.join(", ")}.`);
  }, "Kommentar gespeichert.");
}

export async function editCommentAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/start"), async (actor) => {
    await editComment(actor, data.commentId ?? "", data);
  }, "Kommentar geändert.");
}

export async function deleteCommentAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/start"), async (actor) => {
    await deleteComment(actor, data.commentId ?? "");
  }, "Kommentar gelöscht.");
}

export async function openNotificationAction(fd: FormData) {
  const data = formToObject(fd);
  const actor = await requireActor();
  const target = await openNotification(actor, data.notificationId ?? "");
  revalidatePath("/", "layout");
  redirect(target);
}

export async function markNotificationsReadAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/benachrichtigungen"), async (actor) => {
    await markRead(actor, data.notificationId || null);
  }, "Als gelesen markiert.");
}

export async function saveNotificationPrefsAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/einstellungen"), async (actor) => {
    await saveMyPrefs(actor, data);
  }, "Benachrichtigungen gespeichert.");
}

export async function addAbsenceAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/einstellungen"), async (actor) => {
    await addAbsence(actor, data);
  }, "Abwesenheit eingetragen – neue Anfragen gehen in dieser Zeit an deine Vertretung.");
}

export async function removeAbsenceAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/einstellungen"), async (actor) => {
    await removeAbsence(actor, data.absenceId ?? "");
  }, "Abwesenheit entfernt.");
}

export async function createTeamAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/verwaltung/teams"), async (actor) => {
    await createTeam(actor, data);
  }, "Team angelegt.");
}

export async function setTeamMemberAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/verwaltung/teams"), async (actor) => {
    if (data.remove === "1") await removeTeamMember(actor, data.teamId ?? "", data.userId ?? "");
    else await setTeamMember(actor, data.teamId ?? "", data);
  }, "Team aktualisiert.");
}

export async function saveServiceTypeAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/verwaltung/teams"), async (actor) => {
    await saveServiceType(actor, data.teamId ?? "", data);
  }, "Anfrageart gespeichert.");
}

// --- Besetzung (Etappe 28, E1) ------------------------------------------------

function requireStaffingFlag() {
  if (getConfig().FEATURE_BESETZUNG !== "true") throw new DomainError("FEATURE_OFF", "Der Bereich Besetzung ist in dieser Umgebung nicht eingeschaltet.", 404);
}

export async function createPositionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/chancen/${data.opportunityId ?? ""}#besetzung`), async (actor) => {
    requireStaffingFlag();
    const p = await createPosition(actor, data.opportunityId ?? "", data);
    if (data.open === "1") return `/besetzung/${p.id}`;
  }, "Position als Entwurf angelegt – Mindestangaben prüfen und auf „offen“ setzen.");
}

export async function quickFillAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/chancen/${data.opportunityId ?? ""}#besetzung`), async (actor) => {
    requireStaffingFlag();
    // e97: ohne Zusage des Kunden entsteht kein Einsatz, außer es wird ausdrücklich bestätigt
    const { assertCustomerYes } = await import("@/modules/staffing/service");
    await assertCustomerYes(data.opportunityId ?? "", data.customerYes === "on");
    const r = await quickFill(actor, data.opportunityId ?? "", data);
    return `/einsaetze/${r.engagement.id}`;
  }, "Besetzt – die Einsatzakte ist angelegt. Start, Betreuung und Unterlagen pflegst du hier; ein offener Suchauftrag wurde erledigt.");
}

export async function earmarkPersonAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/chancen/${data.opportunityId ?? ""}#besetzung`), async (actor) => {
    requireStaffingFlag();
    const { earmarkPerson } = await import("@/modules/staffing/service");
    await earmarkPerson(actor, data.opportunityId ?? "", data);
  }, "Person vorgesehen – noch kein Einsatz. Mit der Zusage des Kunden an der Position „Auswählen“.");
}

export async function updatePositionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/besetzung/${data.positionId ?? ""}`), async (actor) => {
    requireStaffingFlag();
    await updatePosition(actor, data.positionId ?? "", data);
  }, "Position gespeichert.");
}

export async function changePositionStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/besetzung/${data.positionId ?? ""}`), async (actor) => {
    requireStaffingFlag();
    await changePositionStatus(actor, data.positionId ?? "", data);
  }, data.status === "OFFEN" ? "Position ist offen – jetzt kann ein Suchauftrag erteilt werden." : "Status geändert.");
}

export async function copyPositionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/besetzung/${data.positionId ?? ""}`), async (actor) => {
    requireStaffingFlag();
    const p = await copyPosition(actor, data.positionId ?? "");
    return `/besetzung/${p.id}`;
  }, "Position kopiert (Entwurf).");
}

export async function requestSearchAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/besetzung/${data.positionId ?? ""}`), async (actor) => {
    requireStaffingFlag();
    await requestSearch(actor, data.positionId ?? "", data);
  }, "Suchauftrag an Sales Operations gestellt – wartet auf Übernahme.");
}

export async function addCandidacyAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/besetzung/${data.positionId ?? ""}#kandidaturen`), async (actor) => {
    requireStaffingFlag();
    await addCandidacy(actor, data.positionId ?? "", data);
  }, "Kandidatur angelegt.");
}

export async function updateCandidacyAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/besetzung"), async (actor) => {
    requireStaffingFlag();
    await updateCandidacy(actor, data.candidacyId ?? "", data);
  }, "Kandidatur gespeichert.");
}

export async function changeCandidacyStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/besetzung"), async (actor) => {
    requireStaffingFlag();
    await changeCandidacyStatus(actor, data.candidacyId ?? "", data);
  }, "Status der Kandidatur geändert.");
}

export async function recordPresentationAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/besetzung"), async (actor) => {
    requireStaffingFlag();
    await recordPresentation(actor, data.candidacyId ?? "", data);
  }, "Vorstellung dokumentiert.");
}

export async function recordInterviewAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/besetzung"), async (actor) => {
    requireStaffingFlag();
    await recordInterview(actor, data.candidacyId ?? "", data);
  }, "Interview dokumentiert.");
}

export async function recordFeedbackAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/besetzung"), async (actor) => {
    requireStaffingFlag();
    await recordCustomerFeedback(actor, data.candidacyId ?? "", data);
  }, "Kundenrückmeldung festgehalten.");
}

export async function selectCandidacyAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/besetzung"), async (actor) => {
    requireStaffingFlag();
    const r = await selectCandidacy(actor, data.candidacyId ?? "", data);
    if (r.already) throw new PendingInfo("Diese Auswahl war bereits bestätigt – nichts geändert.");
  }, "Auswahl bestätigt – die Position ist besetzt. Weiter unter „Angebot & Bestellung“: Angebot oder Bestellung hochladen.");
}

export async function updateFreelancerAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/besetzung/freelancer/${data.freelancerId ?? ""}`), async (actor) => {
    requireStaffingFlag();
    await updateFreelancer(actor, data.freelancerId ?? "", data);
  }, "Stammdaten gespeichert.");
}

export async function generateAdDraftAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/besetzung/${data.positionId ?? ""}#ausschreibung`), async (actor) => {
    requireStaffingFlag();
    await generateAdDraft(actor, data.positionId ?? "", data);
  }, "Ausschreibungsentwurf erstellt – bitte prüfen, ggf. bearbeiten und freigeben.");
}

export async function saveAdDraftAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/besetzung/${data.positionId ?? ""}#ausschreibung`), async (actor) => {
    requireStaffingFlag();
    await saveAdDraft(actor, data.positionId ?? "", data);
  }, data.approve ? "Ausschreibungstext freigegeben – Veröffentlichen bleibt ein manueller Schritt (Text kopieren)." : data.withdraw ? "Freigabe zurückgenommen." : "Entwurf gespeichert.");
}

export async function createStaffingIntakeAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/chancen/${data.opportunityId ?? ""}#besetzung`), async (actor) => {
    requireStaffingFlag();
    const r = await createStaffingIntake(actor, data.opportunityId ?? "", data);
    return `/besetzung/eingang/${r.id}`;
  }, "Text aufgenommen – bitte die Vorschläge prüfen.");
}

export async function applyStaffingIntakeAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/besetzung/eingang/${data.intakeId ?? ""}`), async (actor) => {
    requireStaffingFlag();
    await applyStaffingIntake(actor, data.intakeId ?? "", data);
    return `/chancen/${data.opportunityId ?? ""}#besetzung`;
  }, data.decision === "VERWERFEN" ? "Texteingang verworfen." : "Positionen als Entwurf übernommen.");
}

// --- Einsatz und Betreuung (Etappe 29, E2) --------------------------------------

export async function updateEngagementAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}`), async (actor) => {
    requireStaffingFlag();
    await updateEngagement(actor, data.engagementId ?? "", data);
  }, "Einsatz gespeichert.");
}

export async function changeEngagementStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}`), async (actor) => {
    requireStaffingFlag();
    await changeEngagementStatus(actor, data.engagementId ?? "", data);
  }, "Einsatzstatus geändert.");
}

/** e49c: Konditionen ändern – neuer Satz ab Datum, sofort bestätigt. */
export async function changeConditionsAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#konditionen`), async (actor) => {
    requireStaffingFlag();
    const { changeConditions } = await import("@/modules/engagements/service");
    await changeConditions(actor, data.engagementId ?? "", data);
  }, "Neue Konditionen gespeichert – Backoffice und Sales Operations sind informiert.");
}

/** e90: Wochenfrage beantworten oder überspringen. */
export async function answerAskAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/start#fragen"), async (actor) => {
    const { answerAsk } = await import("@/modules/asks/service");
    const a = await answerAsk(actor, data);
    throw new PendingInfo(a.status === "BEANTWORTET" ? "Danke – die Antwort steht am Kunden und fließt in die Vorschläge ein." : "Vermerkt: weiß ich nicht.");
  }, "");
}

/** e90: an offene Wochenfragen erinnern (Geschäftsführung). */
export async function remindAskAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/fragen/bericht", async (actor) => {
    const { remind } = await import("@/modules/asks/service");
    const r = await remind(actor, data.userId ?? "");
    throw new PendingInfo(`${r.name} wurde erinnert (${r.open} offen).`);
  }, "");
}

/** e90: Fragen der laufenden Woche jetzt stellen (Geschäftsführung, z. B. nach neuen Daten). */
export async function refreshAsksAction() {
  return run("/fragen/bericht", async (actor) => {
    const { canSeeParticipation, ensureWeeklyAsks } = await import("@/modules/asks/service");
    if (!canSeeParticipation(actor)) throw new DomainError("FORBIDDEN", "Das macht die Geschäftsführung.", 403);
    const r = await ensureWeeklyAsks(actor.workspaceId, undefined, { force: true });
    throw new PendingInfo(r.created ? `${r.created} neue Fragen gestellt.` : "Keine neuen Fragen – alle Lücken sind schon gefragt oder beantwortet.");
  }, "");
}

/** e89: KI-Vorschläge zur Kundenentwicklung anstoßen – für einen Kunden oder alle Kunden eines BD. */
export async function proposeDevelopmentAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/entwicklung"), async (actor) => {
    const { proposeDevelopment } = await import("@/modules/development/service");
    const r = await proposeDevelopment(actor, { accountId: data.accountId || undefined, bdUserId: data.bdUserId || undefined });
    throw new PendingInfo(r.created ? `${r.created} ${r.created === 1 ? "Vorschlag" : "Vorschläge"} zum Prüfen${r.source === "KI" ? " (KI)" : ""}. ${r.note}`.trim() : r.note, "/entwicklung#offen");
  }, "");
}

/** e89: einen Vorschlag zuweisen (ggf. geändert) oder mit Grund verwerfen. */
export async function decideMoveAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/entwicklung#offen", async (actor) => {
    const { decideMove } = await import("@/modules/development/service");
    const m = await decideMove(actor, data);
    throw new PendingInfo(m.status === "ZUGEWIESEN" ? `Zugewiesen: ${m.title.slice(0, 80)}` : "Verworfen – die Begründung fließt in künftige Vorschläge ein.");
  }, "");
}

/** e138: Sammelbearbeitung – angekreuzte Vorschläge unverändert zuweisen oder mit einem Grund verwerfen. */
export async function decideMovesAction(fd: FormData) {
  const ids = fd.getAll("moveId").map(String).filter(Boolean).slice(0, 200);
  const decision = String(fd.get("decision") ?? "");
  const reason = String(fd.get("reason") ?? "");
  return run("/entwicklung#offen", async (actor) => {
    if (!ids.length) throw new ValidationError("Bitte mindestens einen Vorschlag ankreuzen.");
    const { decideMove } = await import("@/modules/development/service");
    let ok = 0;
    const skipped: string[] = [];
    for (const moveId of ids) {
      try { await decideMove(actor, { moveId, decision, reason }); ok++; } catch (e) { skipped.push((e as Error).message.slice(0, 80)); }
    }
    throw new PendingInfo(`${ok} ${decision === "VERWERFEN" ? "verworfen" : "zugewiesen"}.${skipped.length ? ` Übersprungen: ${skipped.join(" · ")}` : ""}`);
  }, "");
}

/** e89: alle offenen Vorschläge eines Laufs unverändert zuweisen. */
export async function assignAllMovesAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/entwicklung#offen", async (actor) => {
    const { decideMove, developmentOverview } = await import("@/modules/development/service");
    const open = (await developmentOverview(actor)).open.filter((m) => m.batchId === data.batchId);
    let ok = 0;
    const skipped: string[] = [];
    for (const m of open) {
      try { await decideMove(actor, { moveId: m.id, decision: "ZUWEISEN" }); ok++; } catch (e) { skipped.push(`${m.title.slice(0, 40)}: ${(e as Error).message.slice(0, 80)}`); }
    }
    throw new PendingInfo(`${ok} zugewiesen.${skipped.length ? ` Übersprungen: ${skipped.join(" · ")}` : ""}`);
  }, "");
}

/** e85: Schnellkorrektur am Einsatz – Status, Laufzeit und Satz in einem Schritt. */
export async function correctEngagementAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}`), async (actor) => {
    requireStaffingFlag();
    const { correctEngagement } = await import("@/modules/engagements/service");
    await correctEngagement(actor, data.engagementId ?? "", data);
  }, "Korrektur gespeichert – steht mit Vorher und Nachher im Verlauf.");
}

export async function removePeriodAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#konditionen`), async (actor) => {
    requireStaffingFlag();
    const { removePlanPeriod } = await import("@/modules/engagements/service");
    await removePlanPeriod(actor, data.engagementId ?? "", data.periodId ?? "");
  }, "Plan-Periode entfernt.");
}

export async function addPeriodAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#konditionen`), async (actor) => {
    requireStaffingFlag();
    await addPeriod(actor, data.engagementId ?? "", data);
  }, "Periode angelegt – der bisherige Stand bleibt erhalten.");
}

export async function saveProcurementProfileAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/kunden/${data.accountId ?? ""}#beschaffungsprofil`), async (actor) => {
    requireStaffingFlag();
    await saveProcurementProfile(actor, data.accountId ?? "", data);
  }, data.approve ? "Beschaffungsprofil freigegeben." : "Beschaffungsprofil gespeichert (noch nicht freigegeben).");
}

export async function addContractDocumentAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#vertraege`), async (actor) => {
    requireStaffingFlag();
    const r = await addContractDocument(actor, data.engagementId ?? "", data, fileFrom(fd, "file"));
    if (r.sharepointError) throw new PendingInfo(`Unterlage gespeichert. SharePoint-Ablage hat nicht geklappt: ${r.sharepointError}`);
    if (r.suggestion?.docType && r.suggestion.docType !== data.docType) throw new PendingInfo(`Unterlage gespeichert. Hinweis aus dem Dokumenttext: Es sieht nach „${r.suggestion.docType}“ aus („${r.suggestion.evidence.slice(0, 80)}…“) – bitte Typ prüfen.`);
    if (r.suggestion?.extractStatus === "LEER") throw new PendingInfo("Unterlage gespeichert. Scan erkannt – der Inhalt wurde nicht ausgewertet; Angaben bitte manuell prüfen.");
  }, "Unterlage gespeichert.");
}

/** e49b: Angebot aus dem letzten Angebot bzw. der Vorlage erzeugen und in SharePoint ablegen. */
export async function generateOfferAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#vertraege`), async (actor) => {
    requireStaffingFlag();
    const { generateOffer } = await import("@/modules/sharepoint/offer");
    const r = await generateOffer(actor, data.engagementId ?? "", data);
    throw new PendingInfo(`Angebot erzeugt und abgelegt: ${r.fileName}${r.personDays !== null ? ` · ${r.personDays} Personentage` : ""}${r.dailyRate !== null ? ` · Tagessatz ${r.dailyRate.toFixed(2).replace(".", ",")} €` : ""}. Bitte in Excel prüfen – der Link steht unten bei den Unterlagen.`);
  }, "");
}

/** e48c: Bestellnummer am Einsatz nachtragen (Backoffice wird informiert, SharePoint nachgeführt). */
export async function setOrderReferenceAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}`), async (actor) => {
    requireStaffingFlag();
    const { setOrderReference } = await import("@/modules/engagements/service");
    const r = await setOrderReference(actor, data.engagementId ?? "", data.orderReference ?? "");
    if (!r.changed) throw new PendingInfo("Diese Bestellnummer steht schon am Einsatz.");
  }, "Bestellnummer gespeichert – das Backoffice ist informiert.");
}

/** e48: unterschriebene Fassung hochladen – Status „unterschrieben“, Ablage in SharePoint, Entwurf „ersetzt“. */
export async function uploadSignedVersionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#vertraege`), async (actor) => {
    requireStaffingFlag();
    const { uploadSignedVersion } = await import("@/modules/engagements/service");
    const r = await uploadSignedVersion(actor, data.engagementId ?? "", data.documentId ?? "", fileFrom(fd, "file"));
    if (r.sharepointError) throw new PendingInfo(`Unterschriebene Fassung gespeichert, Status „unterschrieben“. SharePoint hat nicht geklappt: ${r.sharepointError}`);
  }, "Unterschriebene Fassung gespeichert – Status „unterschrieben“, abgelegt in SharePoint.");
}

export async function setContractDocumentStatusAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#vertraege`), async (actor) => {
    requireStaffingFlag();
    await setContractDocumentStatus(actor, data.engagementId ?? "", data.documentId ?? "", data);
  }, "Vertragsstatus gesetzt.");
}

export async function linkContractDocumentAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#vertraege`), async (actor) => {
    requireStaffingFlag();
    await linkContractDocument(actor, data.engagementId ?? "", data.documentId ?? "");
  }, "Unterlage verknüpft.");
}

export async function requestCareHandoverAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#betreuung`), async (actor) => {
    requireStaffingFlag();
    await requestCareHandover(actor, data.engagementId ?? "", data);
  }, "Betreuungsübergabe angefragt – die Zuordnung wird mit der Annahme wirksam.");
}

export async function setCareDirectAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#betreuung`), async (actor) => {
    requireStaffingFlag();
    await setCareDirect(actor, data.engagementId ?? "", data);
  }, "Betreuung umgestellt.");
}

export async function createCheckinAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#checkins`), async (actor) => {
    requireStaffingFlag();
    await createCheckin(actor, data.engagementId ?? "", data);
  }, "Check-in angelegt.");
}

export async function checkinAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/meine-arbeit#checkins"), async (actor) => {
    requireStaffingFlag();
    const r = await actOnCheckin(actor, data.checkinId ?? "", data);
    if (data.action === "ERLEDIGEN" && data.salesHint && !r.salesSignalId) throw new PendingInfo("Check-in erledigt. Der Sales-Hinweis konnte nicht als Signal angelegt werden (kein Bearbeitungsrecht am Projekt) – der BD wurde benachrichtigt.");
  }, data.action === "ERLEDIGEN" ? "Check-in erledigt – der nächste Kunden-Check-in ist in 42 Tagen fällig." : "Check-in aktualisiert.");
}

export async function renewalDecisionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#verlaengerung`), async (actor) => {
    requireStaffingFlag();
    await upsertRenewalDecision(actor, data.engagementId ?? "", data);
  }, data.status === "BESTAETIGT" ? "Verlängerung bestätigt – neue Periode angelegt, Einsatzende angepasst." : "Verlängerungsstand gespeichert.");
}

/** e49d: bestätigte Verlängerung zurücknehmen (Ende, Perioden, Moco, SharePoint gehen auf den Stand davor). */
export async function revertRenewalAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#verlaengerung`), async (actor) => {
    requireStaffingFlag();
    const { revertRenewal } = await import("@/modules/engagements/care");
    const r = await revertRenewal(actor, data.engagementId ?? "", data.renewalId ?? "");
    throw new PendingInfo(`Verlängerung zurückgenommen – das Ende steht wieder auf ${r.prevEnd.split("-").reverse().join(".")}${r.mocoWritten ? ", Moco ist zurückgesetzt" : ""}. Jetzt über „Verlängern“ neu anlegen.`);
  }, "");
}

/** e49: Signal des BD zur Verlängerung – „Kunde will verlängern“ oder „endet“; Sales Operations und Backoffice übernehmen. */
export async function signalRenewalAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/start"), async (actor) => {
    requireStaffingFlag();
    const { signalRenewal } = await import("@/modules/engagements/care");
    // e60: aus dem Verlängerungsformular kommt das Wunschende als „Neues Ende“
    await signalRenewal(actor, data.engagementId ?? "", { ...data, wishEnd: data.wishEnd || data.newEnd || "" });
    throw new PendingInfo(data.signal === "ENDET" ? "Festgehalten: Der Einsatz endet. Sales Operations und Backoffice sind informiert." : data.signal === "MOEGLICH" ? `Festgehalten: Verlängerung möglich – noch kein Angebot. Steht in der Zeitleiste${data.followUp ? `, Wiedervorlage am ${data.followUp.split("-").reverse().join(".")}` : ""}.` : "Danke – Sales Operations und Backoffice übernehmen die Verlängerung (Angebot, Bestellung, Vertrag).");
  }, "");
}

/** e64: „Möglich – noch zu früh“ als eigene Schaltfläche im Verlängerungsformular (formAction ohne name/value – sonst Hydration-Fehler). */
export async function signalRenewalPossibleAction(fd: FormData) {
  fd.set("signal", "MOEGLICH");
  return signalRenewalAction(fd);
}

export async function startRenewalAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#verlaengerung`), async (actor) => {
    requireStaffingFlag();
    const { startRenewal } = await import("@/modules/engagements/care");
    // e49c: „Neues Angebot erzeugen“ – die Verlängerung bekommt ein eigenes Angebot mit eigener Nummer
    const newOffer = data.offerPick === "NEU";
    if (newOffer && !(data.offerNumber ?? "").trim()) throw new DomainError("VALIDATION", "Für das neue Angebot bitte die Angebotsnummer aus Moco eintragen – oder bei „Angebot“ „kein Angebot“ wählen.", 400);
    const r = await startRenewal(actor, data.engagementId ?? "", newOffer ? { ...data, offerPick: "" } : data, { direct: !!data.direct });
    let offerNote = "";
    if (newOffer) {
      const { offerForRenewal } = await import("@/modules/sharepoint/offer");
      const o = await offerForRenewal(actor, data.engagementId ?? "", { offerNumber: data.offerNumber ?? "", vk: data.vk ?? "", personDays: data.personDays ?? "" });
      offerNote = ` Angebot ${data.offerNumber} erzeugt und abgelegt (${o.fileName}) – bitte in Excel prüfen.`;
    }
    if (data.direct) {
      // e44: wer selbst entscheiden darf, verlängert in einem Schritt
      const { decideRenewal } = await import("@/modules/engagements/care");
      const d = await decideRenewal(actor, data.engagementId ?? "", { decision: "BESTAETIGEN", contractFollowUp: data.contractFollowUp ?? "", orderReference: data.orderReference ?? "" });
      if (d.pendingApproval) throw new PendingInfo("Geänderte Konditionen bei einem Account-Lead-Kunden: Die Verlängerung liegt jetzt zur Freigabe bei der Geschäftsführung.");
      throw new PendingInfo(`Verlängert bis ${d.decision.proposedTo} – Periode, Einsatz- und Auftragsende gesetzt${d.mocoWritten ? ", Projektende in Moco aktualisiert" : d.mocoError ? `; Moco konnte nicht geschrieben werden (${d.mocoError.slice(0, 120)}) – Aufgabe an Sales Operations` : ""}.${offerNote}`);
    }
    throw new PendingInfo(`Verlängerung bis ${r.proposedTo} vorgemerkt – sie wird bestätigt, sobald die Bestellung da ist.${offerNote}`);
  }, "Verlängerung angestoßen.");
}

export async function decideRenewalAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/start#entscheidungen"), async (actor) => {
    requireStaffingFlag();
    const { decideRenewal } = await import("@/modules/engagements/care");
    const r = await decideRenewal(actor, data.engagementId ?? "", data);
    if (data.decision === "BESTAETIGEN" && r.pendingApproval) throw new PendingInfo("Geänderte Konditionen bei einem Account-Lead-Kunden: Die Verlängerung liegt jetzt zur Freigabe bei der Geschäftsführung.");
    if (data.decision === "BESTAETIGEN") throw new PendingInfo(`Verlängerung bestätigt bis ${fmtDate(r.decision.proposedTo)} – Periode, Einsatz- und Auftragsende gesetzt${r.mocoWritten ? ", Projektende in Moco aktualisiert" : r.mocoError ? `; Moco konnte nicht geschrieben werden (${r.mocoError.slice(0, 120)}) – Aufgabe an Sales Operations` : ""}.`);
    if (data.decision === "ABLEHNEN") throw new PendingInfo("Verlängerung abgelehnt – Rückmeldung geht an die anstoßende Person.");
    throw new PendingInfo("Entscheidung weitergegeben.");
  }, "Entschieden.");
}

export async function portfolioDecisionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/meine-bds/${data.accountId ?? ""}`), async (actor) => {
    const { leaveDecision } = await import("@/modules/portfolio/service");
    await leaveDecision(actor, data.accountId ?? "", data);
  }, "Beim BD als Aufgabe hinterlegt – steht bei ihm oben auf Start.");
}

// --- Moco-Anbindung (Etappe 31) -----------------------------------------------

export async function mocoPreviewAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/moco"), async (actor) => {
    const { buildImportPreview } = await import("@/modules/moco/import");
    const imp = await buildImportPreview(actor);
    return `/moco/import/${imp.id}`;
  }, "Vorschau aus Moco geladen – bitte Zeile für Zeile prüfen und dann übernehmen.");
}

export async function mocoSaveDecisionsAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/moco/import/${data.importId ?? ""}`), async (actor) => {
    const { decisionsFromForm, saveDecisions } = await import("@/modules/moco/import");
    await saveDecisions(actor, data.importId ?? "", decisionsFromForm(data));
  }, "Entscheidungen gespeichert.");
}

export async function mocoApplyImportAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/moco/import/${data.importId ?? ""}`), async (actor) => {
    const { applyImport, decisionsFromForm } = await import("@/modules/moco/import");
    const r = await applyImport(actor, data.importId ?? "", decisionsFromForm(data));
    if (r.errors.length) throw new PendingInfo(`Übernommen: ${r.created.einsaetze} Einsätze, ${r.created.setups} Projekte, ${r.created.kunden} Kunden, ${r.created.nutzer} Zugänge, ${r.created.freelancer} Freelancer, ${r.created.verknuepft} Verknüpfungen – ${r.errors.length} Zeile(n) mit Fehler (siehe Ergebnis).`);
  }, "Import übernommen.");
}

export async function mocoDiscardImportAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/moco"), async (actor) => {
    const { discardImport } = await import("@/modules/moco/import");
    await discardImport(actor, data.importId ?? "");
  }, "Vorschau verworfen.");
}

export async function mocoSyncNowAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/moco"), async (actor) => {
    const { canRunMocoImport } = await import("@/modules/moco/import");
    if (!canRunMocoImport(actor)) throw new DomainError("FORBIDDEN", "Den Abgleich stoßen Geschäftsführung, Principal oder Sales Operations an.", 403);
    const { runJob } = await import("@/modules/notifications/worker");
    const { runMocoSync, runDailyMocoSync } = await import("@/modules/moco/sync");
    let counts: Record<string, number> = {};
    // e93: „Tagesabgleich jetzt“ = derselbe Lauf wie jede Nacht (inkl. eindeutiger Übernahmen und Stunden)
    await runJob("moco-sync", async () => (counts = data.full === "daily" ? await runDailyMocoSync() : (await runMocoSync({ since: data.since || undefined, full: data.full === "1" })) as unknown as Record<string, number>));
    throw new PendingInfo(`Abgleich gelaufen: ${counts.projekteGeprueft ?? 0} Projekte geprüft, ${counts.endenUebernommen ?? 0} Enddaten aus Moco übernommen, ${counts.hinweise ?? 0} neue Hinweise, ${counts.neueNutzer ?? 0} neue Zugänge, ${counts.neueFreelancer ?? 0} neue Freelancer${counts.teamWechsel ? `, ${counts.teamWechsel} Team-Zuordnungen nachgezogen` : ""}${data.full === "daily" ? `, ${counts.autoUebernommen ?? 0} eindeutige Übernahmen${counts.autoFehler ? ` (${counts.autoFehler} Fehler)` : ""}, Stunden für ${counts.stundenEinsaetze ?? 0} Einsätze` : ""}.`);
  }, "Abgleich gelaufen.");
}

export async function addOrderPositionAction(fd: FormData) {
  const id = String(fd.get("caseId") ?? "");
  return run(`/angebot-bestellung/${id}#positionen`, async (actor) => {
    const { addOrderPosition } = await import("@/modules/o2o/service");
    const row = await addOrderPosition(actor, id, { pos: String(fd.get("pos") ?? ""), offerId: String(fd.get("offerId") ?? ""), engagementId: String(fd.get("engagementId") ?? "") });
    throw new PendingInfo(`Position ${row.orderPosition} übernommen als ${row.number}.`, `/angebot-bestellung/${row.id}`);
  }, "");
}

export async function linkOfferToOrderAction(fd: FormData) {
  const id = String(fd.get("caseId") ?? "");
  return run(`/angebot-bestellung/${id}`, async (actor) => {
    const { linkOfferToOrder } = await import("@/modules/o2o/service");
    const row = await linkOfferToOrder(actor, id, String(fd.get("orderCaseId") ?? ""));
    throw new PendingInfo(`Angebot der Bestellung ${row.orderNumber ?? row.number} zugeordnet – es ist nicht mehr offen, die Chance ist erledigt.`, `/angebot-bestellung/${row.id}`);
  }, "");
}

export async function mocoAdoptRateAction(fd: FormData) {
  return run("/moco#saetze", async (actor) => {
    const { runRateCheck } = await import("@/modules/moco/sync");
    const all = fd.get("alle") === "1";
    const id = String(fd.get("engagementId") ?? "");
    if (!all && !id) throw new ValidationError("Kein Einsatz gewählt.");
    const r = await runRateCheck(actor, undefined, all ? "ALLE" : [id]);
    const n = (r.rows ?? []).filter((x) => x.result === "aus Moco übernommen").length;
    throw new PendingInfo(`${n} ${n === 1 ? "Satz" : "Sätze"} aus Moco in den Accountmeister übernommen.`, "/moco#saetze");
  }, "");
}

export async function mocoRateCheckAction() {
  return run("/moco", async (actor) => {
    const { runRateCheck } = await import("@/modules/moco/sync");
    const r = await runRateCheck(actor);
    const parts = Object.entries(r.gruende).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n}× ${k}`);
    throw new PendingInfo(`Stundensätze geprüft: ${r.geprueft} laufende Einsätze mit Moco-Projekt, ${r.korrigiert} korrigiert. ${parts.join(" · ")}${r.beispiele.length ? ` — z. B. ${r.beispiele.join("; ")}` : ""}`, "/moco");
  }, "");
}

export async function mocoHintAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/moco"), async (actor) => {
    const { resolveHint } = await import("@/modules/moco/sync");
    await resolveHint(actor, data.hintId ?? "", data.decision === "VERWERFEN" ? "VERWERFEN" : "UEBERNEHMEN");
  }, data.decision === "VERWERFEN" ? "Hinweis verworfen." : "Hinweis übernommen.");
}

export async function mocoRepairFreelancersAction(fd: FormData) {
  const data = formToObject(fd);
  const ids = fd.getAll("userId").map(String).filter(Boolean);
  return run(backOf(data, "/moco"), async (actor) => {
    const { repairFreelancers } = await import("@/modules/moco/import");
    if (!ids.length) throw new DomainError("VALIDATION", "Keine Person ausgewählt.", 400);
    const r = await repairFreelancers(actor, ids);
    throw new PendingInfo(`${r.converted} Person(en) in den Freelancer-Pool überführt, ${r.movedEngagements} Einsatz/Einsätze umgehängt.`);
  }, "Korrektur ausgeführt.");
}

export async function mocoRemoveDuplicatesAction(fd: FormData) {
  const data = formToObject(fd);
  const ids = fd.getAll("engagementId").map(String).filter(Boolean);
  return run(backOf(data, "/moco"), async (actor) => {
    const { removeDuplicateEngagements } = await import("@/modules/moco/import");
    if (!ids.length) throw new DomainError("VALIDATION", "Keine Dublette ausgewählt.", 400);
    const r = await removeDuplicateEngagements(actor, ids);
    throw new PendingInfo(`${r.removed} Dublette(n) entfernt.`);
  }, "Dubletten entfernt.");
}

export async function mocoPushLeadsAction(fd: FormData) {
  const data = formToObject(fd);
  const ids = fd.getAll("opportunityId").map(String).filter(Boolean);
  return run(backOf(data, "/moco#leads"), async (actor) => {
    const { pushLeads } = await import("@/modules/moco/leads");
    if (!ids.length) throw new DomainError("VALIDATION", "Keine Chance ausgewählt.", 400);
    const items = ids.map((id) => {
      const cat = String(fd.get(`cat.${id}`) ?? "").trim();
      return { opportunityId: id, dealCategoryId: cat ? Number(cat) : null };
    });
    const r = await pushLeads(actor, items);
    const parts = [`${r.created.length} Lead(s) in Moco angelegt`];
    if (r.linked.length) parts.push(`${r.linked.length} mit vorhandenem Lead verknüpft`);
    if (r.skipped.length) parts.push(`${r.skipped.length} übersprungen: ${r.skipped.map((x) => `${x.title} (${x.reason})`).join("; ")}`);
    throw new PendingInfo(parts.join(" · "));
  }, "Leads übertragen.");
}

export async function mocoLeadAction(fd: FormData) {
  const data = formToObject(fd);
  const id = String(data.opportunityId ?? "");
  return run(backOf(data, `/chancen/${id}`), async (actor) => {
    const { createMocoLeadFor } = await import("@/modules/opportunities/service");
    const r = await createMocoLeadFor(actor, id, data.createCompany === "on");
    if (!r.dealId) throw new DomainError("VALIDATION", r.note, 400);
    throw new PendingInfo(r.note);
  }, "Lead in Moco angelegt.");
}

// --- Endgültiges Löschen unterhalb des Kunden (Projekt, Chance, Einsatz) ----------

export async function deleteEngagementAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}`), async (actor) => {
    const { deleteEngagementPermanently } = await import("@/modules/deletion/objects");
    const r = await deleteEngagementPermanently(actor, data.engagementId ?? "", data);
    return `/einsaetze?ok=${encodeURIComponent(`Einsatz „${r.title}“ gelöscht.`)}`;
  }, "Einsatz gelöscht.");
}

export async function deleteOpportunityAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/chancen/${data.opportunityId ?? ""}`), async (actor) => {
    const { deleteOpportunityPermanently } = await import("@/modules/deletion/objects");
    const { db, schema } = await import("@/db/client");
    const { eq } = await import("drizzle-orm");
    const opp = await db.query.opportunities.findFirst({ where: eq(schema.opportunities.id, data.opportunityId ?? ""), columns: { setupId: true } });
    const r = await deleteOpportunityPermanently(actor, data.opportunityId ?? "", data);
    if (data.back && !data.back.startsWith(`/chancen/`)) return `${data.back}${data.back.includes("?") ? "&" : "?"}ok=${encodeURIComponent(`Chance „${r.title}“ gelöscht.`)}`;
    return opp ? `/setups/${opp.setupId}?ok=${encodeURIComponent(`Chance „${r.title}“ gelöscht.`)}` : "/kunden";
  }, "Chance gelöscht.");
}

export async function quickDeleteChanceAction(fd: FormData) {
  const data = formToObject(fd);
  const back = data.back && data.back.startsWith("/") && !data.back.startsWith("/chancen/") ? data.back : "/assignments";
  return run(back, async (actor) => {
    const { deleteChanceWithMoco } = await import("@/modules/deletion/objects");
    const r = await deleteChanceWithMoco(actor, data.opportunityId ?? "");
    throw new PendingInfo(`Chance „${r.title}“ gelöscht.${r.moco ? ` ${r.moco}` : ""}`);
  }, "Chance gelöscht.");
}

export async function deleteSetupAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/setups/${data.setupId ?? ""}`), async (actor) => {
    const { deleteSetupPermanently } = await import("@/modules/deletion/objects");
    const { db, schema } = await import("@/db/client");
    const { eq } = await import("drizzle-orm");
    const setup = await db.query.projectSetups.findFirst({ where: eq(schema.projectSetups.id, data.setupId ?? ""), columns: { accountId: true } });
    const r = await deleteSetupPermanently(actor, data.setupId ?? "", data);
    return setup ? `/kunden/${setup.accountId}?ok=${encodeURIComponent(`Projekt „${r.name}“ mit allem Inhalt gelöscht.`)}` : "/kunden";
  }, "Projekt gelöscht.");
}

export async function mocoHintsBulkAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/moco"), async (actor) => {
    const { resolveHintsBulk } = await import("@/modules/moco/sync");
    const n = await resolveHintsBulk(actor, (data.kind ?? "") as never, data.decision === "VERWERFEN" ? "VERWERFEN" : "UEBERNEHMEN");
    throw new PendingInfo(`${n} Hinweis(e) bearbeitet.`);
  }, "Hinweise bearbeitet.");
}

// --- Meine Principals (Etappe 38) --------------------------------------------

/** Ziele eines Principals für ein Quartal speichern (Geschäftsführung). Felder: quarter, head_<accountId>, newCustomers, renewalQuote. */
export async function savePrincipalTargetsAction(fd: FormData) {
  const data = formToObject(fd);
  const pid = data.principalUserId ?? "";
  const back = `/meine-principals/${pid}?q=${encodeURIComponent(data.quarter ?? "")}#zahlen`;
  return run(back, async (actor) => {
    const { saveTargets } = await import("@/modules/principals/service");
    const heads: Record<string, string> = {};
    for (const [k, v] of Object.entries(data)) if (k.startsWith("head_")) heads[k.slice(5)] = v;
    await saveTargets(actor, pid, { quarter: data.quarter, heads, newCustomers: data.newCustomers ?? "", renewalQuote: data.renewalQuote ?? "" });
  }, "Ziele gespeichert.");
}

/** Vereinbarung aus dem Gespräch: wird ein Vorgang mit Frist beim Principal. */
export async function addPrincipalAgreementAction(fd: FormData) {
  const data = formToObject(fd);
  const pid = data.principalUserId ?? "";
  const back = `/meine-principals/${pid}?q=${encodeURIComponent(data.quarter ?? "")}#vereinbarungen`;
  return run(back, async (actor) => {
    const { addAgreement } = await import("@/modules/principals/service");
    await addAgreement(actor, pid, data);
  }, "Vereinbarung festgehalten – sie liegt als Aufgabe mit Frist beim Principal.");
}

// --- Kundenrunde (Etappe 45) -----------------------------------------------------

export async function prepareRoundNoteAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/kundenrunde#k-${data.accountId ?? ""}`, async (actor) => {
    const { prepareRoundNote } = await import("@/modules/rounds/service");
    const r = await prepareRoundNote(actor, data.accountId ?? "", data.note ?? "");
    throw new PendingInfo(`${r.name}: für die Runde bestätigt.`);
  }, "");
}

export async function closeRoundAction(fd: FormData) {
  const data = formToObject(fd);
  return run("/kundenrunde", async (actor) => {
    const { closeRound } = await import("@/modules/rounds/service");
    await closeRound(actor, data);
  }, "Runde abgeschlossen – „seit der letzten Runde“ zählt ab heute neu.");
}

export async function setAccountFlagsAction(fd: FormData) {
  const data = formToObject(fd);
  const back = data.back || `/kunden/${data.accountId ?? ""}`;
  return run(back, async (actor) => {
    const { setAccountFlags } = await import("@/modules/rounds/service");
    await setAccountFlags(actor, data.accountId ?? "", { sideBusiness: data.sideBusiness === undefined ? undefined : data.sideBusiness === "true", onRadar: data.onRadar === undefined ? undefined : data.onRadar === "true" });
  }, "Kundenart gespeichert.");
}

export async function mocoUnignoreAction(fd: FormData) {
  const ids = fd.getAll("ignoreId").filter((x): x is string => typeof x === "string");
  return run("/moco#ignoriert", async (actor) => {
    const { unignoreMoco } = await import("@/modules/moco/import");
    const n = await unignoreMoco(actor, ids);
    throw new PendingInfo(`${n} Objekt(e) wieder aufgenommen – sie erscheinen beim nächsten Abgleich in der Prüfliste.`);
  }, "");
}

// --- e37: Verlängerungs-Ansprechpartner, Bereinigung -------------------------

function contactFields(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ["renewalContactPersonId", "orderContactPersonId", "renewalApproach", "asSetupDefault", "newRenewalName", "newRenewalEmail", "newRenewalFunction", "newOrderName", "newOrderEmail", "newOrderFunction"]) {
    const v = fd.get(k);
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

export async function engagementContactsAction(engagementId: string, fd: FormData) {
  // e146: aus der Verlängerungstafel zurück auf die Tafel
  const from = String(fd.get("back") ?? "");
  return run(from.startsWith("/einsaetze/verlaengerungen") ? from : `/einsaetze/${engagementId}#ansprechpartner`, async (actor) => {
    const { setEngagementContacts } = await import("@/modules/engagements/contacts");
    await setEngagementContacts(actor, engagementId, contactFields(fd));
  }, "Ansprechpartner für die Verlängerung gespeichert.");
}

export async function setupContactsAction(setupId: string, fd: FormData) {
  const back = typeof fd.get("back") === "string" && String(fd.get("back")).startsWith("/") ? String(fd.get("back")) : `/setups/${setupId}#verlaengerung`;
  return run(back, async (actor) => {
    const { setSetupContacts } = await import("@/modules/engagements/contacts");
    await setSetupContacts(actor, setupId, contactFields(fd));
  }, "Vorgabe für die Verlängerung gespeichert – gilt für alle Einsätze des Projekts ohne eigene Angabe.");
}

export async function cleanupCloseOverdueAction(fd: FormData) {
  const ids = fd.getAll("id").filter((x): x is string => typeof x === "string");
  const back = String(fd.get("back") ?? "") || "/bereinigung#ende";
  return run(back, async (actor) => {
    const { closeOverdueEngagements } = await import("@/modules/cleanup/service");
    const r = await closeOverdueEngagements(actor, ids);
    throw new PendingInfo(`${r.closed} abgeschlossen${r.ended ? `, ${r.ended} auf „endet“ gesetzt (Verlängerung noch offen)` : ""}${r.skipped.length ? ` · nicht möglich: ${r.skipped.slice(0, 3).join("; ")}${r.skipped.length > 3 ? " …" : ""}` : ""}.`);
  }, "");
}

export async function cleanupAdoptEngagementAction(fd: FormData) {
  const keep = String(fd.get("keep") ?? "");
  const all = fd.getAll("ids").filter((x): x is string => typeof x === "string");
  const back = String(fd.get("back") ?? "") || "/bereinigung#einsaetze";
  return run(back, async (actor) => {
    const { adoptIntoRunning } = await import("@/modules/cleanup/service");
    await adoptIntoRunning(actor, keep, all.filter((x) => x !== keep));
    throw new PendingInfo("Bestellung dem laufenden Einsatz zugeordnet, doppelter Einsatz entfernt.");
  }, "");
}

export async function cleanupMergeEngagementsAction(fd: FormData) {
  const keep = String(fd.get("keep") ?? "");
  const all = fd.getAll("ids").filter((x): x is string => typeof x === "string");
  const back = String(fd.get("back") ?? "") || "/bereinigung#einsaetze";
  return run(back, async (actor) => {
    const { mergeEngagements } = await import("@/modules/cleanup/service");
    const r = await mergeEngagements(actor, keep, all.filter((x) => x !== keep));
    throw new PendingInfo(`Zusammengeführt: ${r.removed} doppelte(r) Einsatz/Einsätze entfernt, Check-ins, Unterlagen und Verlängerung hängen am behaltenen.`);
  }, "");
}

export async function cleanupMergeSetupsAction(fd: FormData) {
  const keep = String(fd.get("keep") ?? "");
  const all = fd.getAll("ids").filter((x): x is string => typeof x === "string");
  const back = String(fd.get("back") ?? "") || "/bereinigung#setups";
  return run(back, async (actor) => {
    const { mergeSetups } = await import("@/modules/cleanup/service");
    const r = await mergeSetups(actor, keep, all.filter((x) => x !== keep));
    throw new PendingInfo(`Projekte zusammengeführt (${r.removed} entfernt) – Chancen, Einsätze und alles Weitere hängen jetzt am behaltenen Projekt.`);
  }, "");
}

export async function cleanupMergePersonsAction(fd: FormData) {
  const keep = String(fd.get("keep") ?? "");
  const drops = fd.getAll("drop").filter((x): x is string => typeof x === "string");
  return run("/bereinigung#personen", async (actor) => {
    const { mergePersonDuplicates } = await import("@/modules/cleanup/service");
    await mergePersonDuplicates(actor, keep, drops);
    throw new PendingInfo("Personen zusammengeführt.");
  }, "");
}

export async function cleanupMergeFreelancersAction(fd: FormData) {
  const keep = String(fd.get("keep") ?? "");
  const drops = fd.getAll("drop").filter((x): x is string => typeof x === "string");
  return run("/bereinigung#freelancer", async (actor) => {
    const { mergeFreelancers } = await import("@/modules/cleanup/service");
    const r = await mergeFreelancers(actor, keep, drops);
    throw new PendingInfo(r.engagementDuplicates ? `Freelancer zusammengeführt. Jetzt noch die ${r.engagementDuplicates === 1 ? "doppelte Einsatz-Gruppe" : `${r.engagementDuplicates} doppelten Einsatz-Gruppen`} unter „Doppelte Einsätze“ zusammenführen.` : "Freelancer zusammengeführt.");
  }, "");
}

/** e160: am Freelancer-Profil – einen zweiten Datensatz derselben Person (anderer Name) hierher zusammenführen. */
export async function mergeFreelancerIntoAction(fd: FormData) {
  const keep = String(fd.get("keep") ?? "");
  const drop = String(fd.get("drop") ?? "");
  return run(`/besetzung/freelancer/${keep}`, async (actor) => {
    if (!drop) throw new ValidationError("Bitte den zweiten Datensatz wählen.");
    if (fd.get("sure") !== "on") throw new ValidationError("Bitte bestätigen, dass beide Datensätze dieselbe Person sind.");
    const { mergeFreelancers } = await import("@/modules/cleanup/service");
    const r = await mergeFreelancers(actor, keep, [drop]);
    throw new PendingInfo(`Zusammengeführt – Einsätze, Verträge und Kandidaturen des zweiten Datensatzes stehen jetzt hier.${r.engagementDuplicates ? " Unter Einrichtung › Bereinigung stehen jetzt doppelte Einsätze zum Zusammenführen." : ""}`);
  }, "");
}

export async function cleanupInternalAction(fd: FormData) {
  const accountId = String(fd.get("accountId") ?? "");
  return run("/bereinigung#intern", async (actor) => {
    const { cleanInternalAccount } = await import("@/modules/cleanup/service");
    const r = await cleanInternalAccount(actor, accountId);
    throw new PendingInfo(`Interne Firma bereinigt: ${r.removed} Einsatz/Einsätze entfernt, Kunde archiviert.`);
  }, "");
}

export async function watchFolderAction(fd: FormData) {
  const on = fd.get("on") === "1";
  return run("/einstellungen#ordner", async (actor) => {
    const { setWatchFolder, WATCH_FOLDER_NAME } = await import("@/modules/mailin/service");
    const r = await setWatchFolder(actor.userId, on).catch((e) => {
      throw e instanceof DomainError ? e : new ValidationError(e instanceof Error ? e.message : "Der Ordner konnte nicht geprüft werden.");
    });
    if (!r.on) throw new PendingInfo("Ordner-Auswertung ausgeschaltet.");
    throw new PendingInfo(r.folderFound ? `Eingeschaltet – Mails im Ordner „${WATCH_FOLDER_NAME}“ werden ab jetzt ausgewertet (alle zwei Minuten, höchstens fünf je Lauf).` : `Eingeschaltet, aber in deinem Postfach gibt es noch keinen Ordner „${WATCH_FOLDER_NAME}“. Lege ihn in Outlook an (oberste Ebene oder unter dem Posteingang) – er wird dann innerhalb von zehn Minuten gefunden.`);
  }, "");
}

// --- Etappe 51: Konvertierungsvorgang, Freelancer-Profil, Vertrag, Übergabe ----

function fdObject(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (typeof v === "string") out[k] = v;
  return out;
}

export async function saveFreelancerProfileAction(freelancerId: string, fd: FormData) {
  return run(`/besetzung/freelancer/${freelancerId}#profil`, async (actor) => {
    const { saveFreelancerProfile } = await import("@/modules/conversion/profile");
    await saveFreelancerProfile(actor, freelancerId, fdObject(fd));
  }, "Profil gespeichert.");
}

export async function generateContractAction(engagementId: string, fd: FormData) {
  return run(`/einsaetze/${engagementId}#vertraege`, async (actor) => {
    const { generateFreelancerContract } = await import("@/modules/conversion/contractService");
    const r = await generateFreelancerContract(actor, engagementId, fdObject(fd));
    const sp = r.sharepoint ? " Abgelegt in SharePoint unter Freelancer › Verträge." : r.sharepointError ? ` SharePoint-Ablage fehlgeschlagen (${r.sharepointError.slice(0, 160)}) – bitte von Hand ablegen und den Link am Dokument eintragen.` : "";
    const tpl = r.template ? ` Vorlage: „${r.template}“ aus SharePoint.` : " Eingebaute Vorlage – eine eigene Word-Vorlage unter SharePoint › Vorlagen › Vertrag hat Vorrang.";
    throw new PendingInfo(`Vertrag erzeugt: „${r.fileName}“ liegt als Entwurf unter den Unterlagen.${tpl}${sp} Herunterladen, prüfen, unterschreiben und versenden – danach den Stand auf „versendet“ setzen.`);
  }, "");
}

export async function ackHandoverAction(handoverId: string, fd: FormData) {
  return run(`/uebergaben/${handoverId}`, async (actor) => {
    const { acknowledgeHandover } = await import("@/modules/conversion/handover");
    const data = fdObject(fd);
    const r = await acknowledgeHandover(actor, handoverId, { mocoProjectId: data.mocoProjectIdManual || data.mocoProjectId || "", note: data.note ?? "" });
    throw new PendingInfo(`Quittiert${r.mocoProjectId ? ` – Moco-Projekt ${r.mocoProjectId} steht am Einsatz` : ""}.${r.einsatzblatt?.kunde ? " Einsatzblatt für die Buchhaltung liegt in SharePoint." : ""}${r.sharepointError ? ` SharePoint: ${r.sharepointError}` : ""}`);
  }, "");
}

// --- SharePoint-Ablage (e45) ------------------------------------------------------

export async function setupSharePointAction() {
  return run("/verwaltung/sharepoint", async (actor) => {
    const { setupSite } = await import("@/modules/sharepoint/service");
    const r = await setupSite(actor);
    const parts = r.steps.map((s) => `${s.what}: ${s.created} neu, ${s.existing} vorhanden`).join(" · ");
    throw new PendingInfo(`${r.errors.length ? "Eingerichtet mit Fehlern" : "Eingerichtet"} – ${parts}.${r.errors.length ? ` ${r.errors.length} Fehler: ${r.errors.slice(0, 3).join("; ")}` : ""}`);
  }, "");
}

// --- Aufräumen (e47) ---------------------------------------------------------------

export async function moveToSetupAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/start"), async (actor) => {
    const { moveToSetup } = await import("@/modules/move/service");
    const kind = data.kind === "SIGNAL" ? "SIGNAL" : "ACTION";
    await moveToSetup(actor, kind, data.id ?? "", data.setupId ?? "");
  }, data.kind === "SIGNAL" ? "Beobachtung verschoben." : "Aufgabe verschoben.");
}

export async function mergeIntoSetupAction(fd: FormData) {
  const data = formToObject(fd);
  const from = data.fromSetupId ?? "";
  const into = data.intoSetupId ?? "";
  return run(`/setups/${from}#zusammenlegen`, async (actor) => {
    const { mergeSetups } = await import("@/modules/cleanup/service");
    await mergeSetups(actor, into, [from]);
    return `/setups/${into}`;
  }, "Projekte zusammengelegt.");
}

export async function moveIntakeCardAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/start#vorschlaege"), async (actor) => {
    const { moveIntakeCard } = await import("@/modules/eingang/service");
    const r = await moveIntakeCard(actor, data.suggestionId ?? "", data.setupId ?? "");
    throw new PendingInfo(`Karte verschoben zu ${r.accountName} · ${r.setupName}.`);
  }, "");
}

export async function discardIntakeCardsAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/start#vorschlaege"), async (actor) => {
    const { discardIntakeCards } = await import("@/modules/eingang/service");
    const n = await discardIntakeCards(actor, data.suggestionId ?? "", data.all === "1", data.reason ?? "");
    throw new PendingInfo(n === 1 ? "Karte verworfen." : `${n} Karten verworfen.`);
  }, "");
}

/** Rückfrage „welches Projekt?“ einer Mail beantworten (e48). */
export async function assignIntakeSetupAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/start#vorschlaege"), async (actor) => {
    const { assignIntakeSetup } = await import("@/modules/eingang/service");
    const r = await assignIntakeSetup(actor, data.suggestionId ?? "", data.setupId ?? "");
    throw new PendingInfo(`${r.moved === 1 ? "Karte" : `${r.moved} Karten`} jetzt bei „${r.setupName}“.`);
  }, "");
}

/** Überzählige, noch unbesetzte Position einer Chance entfernen – ohne Begründung (e47). */
export async function removePositionAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/chancen/${data.opportunityId ?? ""}#konvertierung`, async (actor) => {
    requireStaffingFlag();
    const { db, schema } = await import("@/db/client");
    const { eq } = await import("drizzle-orm");
    const p = await db.query.staffingPositions.findFirst({ where: eq(schema.staffingPositions.id, data.positionId ?? ""), columns: { version: true, status: true } });
    if (!p) throw new ValidationError("Position nicht gefunden.");
    if (p.status === "BESETZT") throw new ValidationError("Eine besetzte Position wird über den Einsatz beendet, nicht hier.");
    await changePositionStatus(actor, data.positionId ?? "", { version: p.version, status: "ABGEBROCHEN", reason: "Überzählige Position entfernt" });
  }, "Position entfernt.");
}

export async function addSharePointDocumentAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, `/einsaetze/${data.engagementId ?? ""}#vertraege`), async (actor) => {
    const { linkSharePointFile, takeOverOfferFromSharePoint } = await import("@/modules/sharepoint/service");
    // e61: ein Angebot aus SharePoint wirkt wie „Angebot raus“ bei der Verlängerung
    if ((data.pick ?? "").endsWith("|KUNDE_ANGEBOT")) {
      const r = await takeOverOfferFromSharePoint(actor, data.engagementId ?? "", data.pick ?? "", { newEnd: data.newEnd ?? "", reference: data.reference ?? "" });
      throw new PendingInfo(r.note);
    }
    await linkSharePointFile(actor, data.engagementId ?? "", data.pick ?? "", { signedStatus: data.signedStatus ?? "", reference: data.reference ?? "" });
  }, "Unterlage aus SharePoint übernommen.");
}

// e57: Vermittler-Anfragen im Assignmentmanager
export async function requestProfileSentAction(opportunityId: string) {
  return run("/assignments#vermittler", async (actor) => {
    const { markRequestProfileSent } = await import("@/modules/assignments/service");
    await markRequestProfileSent(actor, opportunityId);
    throw new PendingInfo("Als „CV verschickt“ markiert – die Anfrage kann jetzt als Lead nach Moco.");
  }, "");
}

export async function requestCloseAction(opportunityId: string) {
  return run("/assignments#vermittler", async (actor) => {
    const { closeRequest } = await import("@/modules/assignments/service");
    await closeRequest(actor, opportunityId);
    throw new PendingInfo("Anfrage beendet.");
  }, "");
}

// --- Auftragseingang (e67): Angebot und Bestellung hochladen --------------------------------------------------

function formFields(fd: FormData): Record<string, string> {
  const raw: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (typeof v === "string") raw[k] = v;
  return raw;
}

export async function uploadOrderCaseAction(fd: FormData) {
  const forCaseId = String(fd.get("forCaseId") ?? "");
  return run(forCaseId ? `/angebot-bestellung/${forCaseId}` : "/angebot-bestellung", async (actor) => {
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) throw new ValidationError("Bitte eine Datei auswählen.");
    const { uploadForCase } = await import("@/modules/o2o/service");
    const c = await uploadForCase(actor, file, { forCaseId: forCaseId || undefined });
    if (c.status === "BEAUFTRAGT" && !forCaseId) throw new PendingInfo(`Diese Datei ist schon als ${c.number} erfasst. Die Bestellung hat noch offene Positionen – unten unter „Weitere Positionen dieser Bestellung“ zuordnen.`, `/angebot-bestellung/${c.id}#positionen`);
    return `/angebot-bestellung/${c.id}`;
  }, "Gelesen – bitte die Felder prüfen und bestätigen.");
}

export async function confirmOrderCaseAction(fd: FormData) {
  const id = String(fd.get("caseId") ?? "");
  return run(`/angebot-bestellung/${id}`, async (actor) => {
    const { confirmCase } = await import("@/modules/o2o/service");
    const c = await confirmCase(actor, id, formFields(fd));
    // e108: sagen, was in Moco wirklich passiert ist
    const moco = ((c.systems ?? {}) as { moco?: { mode?: string; results?: { state: string; title: string; detail: string }[] } }).moco;
    const open = (moco?.results ?? []).filter((r) => r.state !== "ERLEDIGT");
    const msg = moco?.mode === "GESCHRIEBEN" || moco?.mode === "LEAD" ? "Bestätigt – Accountmeister fortgeschrieben, in Moco eingetragen." : open.length ? `Bestätigt – Accountmeister fortgeschrieben. In Moco noch offen: ${open.map((r) => `${r.title}: ${r.detail}`).join(" · ")}` : "Bestätigt – Accountmeister fortgeschrieben. Nach Moco wird nicht geschrieben (ausgeschaltet).";
    throw new PendingInfo(msg, `/angebot-bestellung/${c.id}`);
  }, "Bestätigt.");
}

export async function offerWithoutDocumentAction(fd: FormData) {
  return run("/angebot-bestellung#ohne-dokument", async (actor) => {
    const { createOfferWithoutDocument } = await import("@/modules/o2o/service");
    const c = await createOfferWithoutDocument(actor, formFields(fd));
    return `/angebot-bestellung/${c.id}`;
  }, "Angebot erfasst.");
}

export async function setEndCustomerAction(fd: FormData) {
  const id = String(fd.get("caseId") ?? "");
  return run(`/angebot-bestellung/${id}`, async (actor) => {
    const { setEndCustomer } = await import("@/modules/o2o/service");
    await setEndCustomer(actor, id, formFields(fd));
  }, "Endkunde eingetragen – Chance, Einsatz und Unterlagen sind umgezogen.");
}

export async function renameCaseRoleAction(fd: FormData) {
  const id = String(fd.get("caseId") ?? "");
  return run(`/angebot-bestellung/${id}`, async (actor) => {
    const { renameCaseRole } = await import("@/modules/o2o/service");
    await renameCaseRole(actor, id, String(fd.get("role") ?? ""));
  }, "Rolle geändert. Offene Moco-Schritte verwenden den neuen Namen.");
}

/** e168: Angaben am bestätigten Angebot nachtragen (Person, Zeitraum, Satz, Tage, Angebotsnummer). */
export async function amendOfferCaseAction(fd: FormData) {
  const id = String(fd.get("caseId") ?? "");
  return run(`/angebot-bestellung/${id}`, async (actor) => {
    const { amendOfferCase } = await import("@/modules/o2o/service");
    await amendOfferCase(actor, id, formToObject(fd));
  }, "Angaben gespeichert.");
}

export async function cancelOrderCaseAction(fd: FormData) {
  const id = String(fd.get("caseId") ?? "");
  return run(`/angebot-bestellung/${id}`, async (actor) => {
    const { cancelCase } = await import("@/modules/o2o/service");
    const c = await cancelCase(actor, id, String(fd.get("reason") ?? ""));
    return c.status === "VERWORFEN" ? "/angebot-bestellung" : `/angebot-bestellung/${id}`;
  }, "Erledigt.");
}

/** e68 (E6): Sammelaktion – mehrere gleichartige Aktionen auf einmal annehmen oder verwerfen (je Aktion „id:version“). */
export async function bulkActionStatusAction(fd: FormData) {
  const back = String(fd.get("back") ?? "/meine-arbeit#aktionen");
  const status = String(fd.get("status") ?? "");
  const items = fd.getAll("item").map(String).filter(Boolean);
  return run(back, async (actor) => {
    if (!["ANGENOMMEN", "VERWORFEN", "ERLEDIGT"].includes(status)) throw new ValidationError("Unbekannte Sammelaktion.");
    if (!items.length) throw new ValidationError("Bitte zuerst Aufgaben ankreuzen.");
    // e82: Sammelaktion auf ausgewählte Aufgaben – was im aktuellen Stand nicht geht (z. B. „annehmen“ bei schon angenommenen), wird übersprungen
    let ok = 0;
    let skipped = 0;
    for (const it of items.slice(0, 100)) {
      const [id, version] = it.split(":");
      try {
        await changeActionStatus(actor, id ?? "", { status, version: version ?? "", result: status === "VERWORFEN" ? "Sammelweise verworfen." : "" });
        ok++;
      } catch (e) {
        if (!(e instanceof DomainError)) throw e;
        skipped++;
      }
    }
    if (!ok) throw new ValidationError("Für die ausgewählten Aufgaben ist das im aktuellen Stand nicht möglich.");
    const word = status === "ANGENOMMEN" ? "angenommen" : status === "ERLEDIGT" ? "erledigt" : "verworfen";
    throw new PendingInfo(`${ok} ${ok === 1 ? "Aufgabe" : "Aufgaben"} ${word}${skipped ? ` · ${skipped} übersprungen (Stand passt nicht)` : ""}.`);
  }, "Erledigt.");
}

/**
 * e69 (E4): Stufe im Pipeline-Board per Ziehen ändern. Erlaubt sind die Schritte, die ohne weitere Angaben gehen
 * (in Klärung, bestätigt ohne Beleg, Auswahl/Bestellung); „vorgestellt“ und „beauftragt“ entstehen weiter über Angebot bzw. Bestellung.
 * Gibt einen Fehlertext zurück statt umzuleiten (das Board bleibt stehen).
 */
export async function moveOpportunityStageAction(id: string, version: number, to: string): Promise<{ ok: boolean; message: string }> {
  const actor = await requireActor();
  try {
    if (to === "BESTAETIGT") {
      const { confirmOpportunity } = await import("@/modules/opportunities/service");
      await confirmOpportunity(actor, id, { version, confirmedNote: "Im Pipeline-Board bestätigt." });
    } else if (to === "PROFIL_ANGEBOT_VORGESTELLT" || to === "BEAUFTRAGT") {
      return { ok: false, message: to === "BEAUFTRAGT" ? "„Beauftragt“ entsteht über die Bestellung – unter Einsätze › Angebot & Bestellung hochladen." : "„Profil/Angebot vorgestellt“ entsteht über das Angebot – an der Chance oder unter Einsätze › Angebot & Bestellung." };
    } else {
      const { changeOpportunityStatus } = await import("@/modules/opportunities/service");
      await changeOpportunityStatus(actor, id, { version, status: to as never });
    }
    revalidatePath("/chancen");
    return { ok: true, message: "Stufe geändert." };
  } catch (e) {
    return { ok: false, message: e instanceof DomainError ? e.message : "Die Stufe konnte nicht geändert werden." };
  }
}

export async function moveOpportunityProjectAction(fd: FormData) {
  const data = formToObject(fd);
  const id = data.opportunityId ?? "";
  return run(`/chancen/${id}`, async (actor) => {
    const { moveOpportunityToProject } = await import("@/modules/opportunities/service");
    await moveOpportunityToProject(actor, id, { setupId: data.setupId, newName: data.newName });
  }, "Projekt geändert.");
}

// --- e70: Auftragseingang schreibt nach Moco ---------------------------------------------------------------------

export async function splitRenewalCaseAction(fd: FormData) {
  const id = String(fd.get("caseId") ?? "");
  return run(`/angebot-bestellung/${id}`, async (actor) => {
    const { splitRenewalCase } = await import("@/modules/o2o/service");
    const c = await splitRenewalCase(actor, id);
    const moco = ((c.systems ?? {}) as { moco?: { mode?: string; results?: { state: string; title: string; detail: string }[] } }).moco;
    const open = (moco?.results ?? []).filter((r) => r.state !== "ERLEDIGT");
    throw new PendingInfo(`Eigener Abschnitt angelegt – der bisherige Einsatz endet wieder zum alten Datum (auch in Moco).${moco?.mode === "GESCHRIEBEN" ? " Neues Moco-Projekt angelegt." : open.length ? ` In Moco noch offen: ${open.map((r) => `${r.title}: ${r.detail}`).join(" · ")}` : ""}`, `/angebot-bestellung/${c.id}`);
  }, "");
}

export async function writeCaseToMocoAction(fd: FormData) {
  const id = String(fd.get("caseId") ?? "");
  return run(`/angebot-bestellung/${id}#moco`, async (actor) => {
    const { writeCaseToMoco } = await import("@/modules/o2o/moco");
    const r = await writeCaseToMoco(actor, id, { allowCreateCustomer: fd.get("createCustomer") === "on", allowCreateBroker: fd.get("createBroker") === "on" });
    const open = r.steps.filter((s) => s.state !== "ERLEDIGT");
    if (open.length) throw new ValidationError(`Noch nicht vollständig: ${open.map((s) => `${s.title} – ${s.detail}`).join(" · ")}`);
  }, "In Moco angelegt.");
}

export async function setCaseTravelBudgetAction(fd: FormData) {
  const id = String(fd.get("caseId") ?? "");
  return run(`/angebot-bestellung/${id}#moco`, async (actor) => {
    const { setCaseTravelBudget } = await import("@/modules/o2o/moco");
    const { parseEuro } = await import("@/modules/o2o/service");
    const raw = String(fd.get("travelBudget") ?? "").trim();
    const amount = parseEuro(raw);
    if (raw && amount == null) throw new ValidationError("Reisekosten bitte als Betrag, z. B. 2000 oder 2.000,00.");
    throw new PendingInfo(await setCaseTravelBudget(actor, id, amount), `/angebot-bestellung/${id}`);
  }, "");
}

export async function mocoBillingCheckAction(fd: FormData) {
  const back = String(fd.get("back") ?? "/abrechnung");
  return run(back.startsWith("/abrechnung") ? back : "/abrechnung", async (actor) => {
    const { runBillingCheck } = await import("@/modules/timesheets/moco");
    const r = await runBillingCheck(actor);
    throw new PendingInfo(`Mit Moco abgeglichen: ${r.abgerechnet ? `${r.abgerechnet} ${r.abgerechnet === 1 ? "Timesheet" : "Timesheets"} als abgerechnet übernommen` : "nichts Neues abgerechnet"}.${r.note ? ` ${r.note}` : ""}`, back);
  }, "");
}

export async function setUserRateLevelAction(fd: FormData) {
  const back = String(fd.get("back") ?? "/mein-team");
  const safeBack = back.startsWith("/mein-team") || back.startsWith("/ratecard") ? back : "/mein-team";
  return run(safeBack, async (actor) => {
    const { setUserLevel } = await import("@/modules/ratecard/service");
    await setUserLevel(actor, String(fd.get("userId") ?? ""), String(fd.get("level") ?? "") || null);
  }, "Ratecard-Level gespeichert.");
}

export async function importRateCardAction(fd: FormData) {
  return run("/ratecard", async (actor) => {
    const { importRateCard, rateCardTextFromFile } = await import("@/modules/ratecard/service");
    // e140: Datei (Excel, CSV) oder eingefügte Tabelle
    const file = fd.get("file");
    const text = file && typeof file === "object" && "arrayBuffer" in file && (file as File).size > 0
      ? await rateCardTextFromFile((file as File).name, Buffer.from(await (file as File).arrayBuffer()))
      : String(fd.get("table") ?? "");
    const n = await importRateCard(actor, text);
    throw new PendingInfo(`Ratecard übernommen: ${n} Level.`, "/ratecard");
  }, "");
}

export async function mergeInternalTwinAction(fd: FormData) {
  return run("/bereinigung#doppelt-gefuehrt", async (actor) => {
    const { mergeInternalTwin } = await import("@/modules/cleanup/service");
    const r = await mergeInternalTwin(actor, String(fd.get("freelancerId") ?? ""));
    throw new PendingInfo(`${r.name} wird jetzt nur noch als interne Person geführt (${r.engagements} ${r.engagements === 1 ? "Einsatz" : "Einsätze"}, ${r.cases} ${r.cases === 1 ? "Vorgang" : "Vorgänge"} umgehängt).${r.engagementDuplicates ? " Unten unter „Doppelte Einsätze“ steht jetzt, welche Einsätze dasselbe sind – dort zusammenführen." : ""}`, r.engagementDuplicates ? "/bereinigung#einsaetze" : "/bereinigung");
  }, "");
}

export async function revenueSyncAction(fd: FormData) {
  const back = String(fd.get("back") ?? "/mein-team");
  const safe = back.startsWith("/mein-team") ? back : "/mein-team";
  return run(safe, async (actor) => {
    const { runRevenueSync } = await import("@/modules/timesheets/moco");
    await runRevenueSync(actor);
    throw new PendingInfo("Der Umsatz wird jetzt im Hintergrund aus Moco geladen. Die letzten Monate stehen nach etwa einer Minute da, das ganze Jahr nach einigen Minuten – Seite dann neu laden. Der Stand steht über der Tabelle.", safe);
  }, "");
}

export async function mocoProbeRunAction() {
  return run("/verwaltung#moco-probelauf", async (actor) => {
    const { mocoProbeRun } = await import("@/modules/o2o/moco");
    const r = await mocoProbeRun(actor);
    const text = r.steps.map((s) => `${s.state === "ERLEDIGT" ? "✓" : s.state === "FEHLER" ? "✗" : "○"} ${s.title}: ${s.detail}`).join(" | ");
    if (!r.done) throw new ValidationError(`Probelauf unvollständig – ${text}`);
    throw new PendingInfo(`Probelauf erfolgreich – ${text}${r.projectUrl ? ` | Projekt: ${r.projectUrl}` : ""}. Bitte in Moco prüfen und die beiden „ZZ Test“-Firmen danach archivieren.`);
  }, "");
}

// --- e92: Timesheets ---------------------------------------------------------

function withoutParam(path: string, key: string): string {
  const u = new URL(path, "http://local");
  u.searchParams.delete(key);
  return u.pathname + u.search + u.hash;
}

/** Timesheet hochladen (Berater für sich, Backoffice auch für Freelancer). Danach Prüfen und Bestätigen auf derselben Seite. */
export async function uploadTimesheetAction(fd: FormData) {
  const data = formToObject(fd);
  const back = backOf(data, "/timesheets");
  return run(back, async (actor) => {
    const { uploadTimesheet, monthLabel } = await import("@/modules/timesheets/service");
    const r = await uploadTimesheet(actor, { engagementId: data.engagementId ?? "", month: data.month, replace: data.replace === "1" }, fileFrom(fd, "file"));
    const u = new URL(back, "http://local");
    u.searchParams.set("pruefen", r.ts.id);
    u.hash = `ts-${r.ts.id}`;
    const target = u.pathname + u.search + u.hash;
    throw new PendingInfo(r.unchanged ? `Diese Datei liegt für ${monthLabel(r.ts.month)} schon vor – nichts geändert.` : `Gelesen: ${monthLabel(r.ts.month)}. Bitte die Summe prüfen und bestätigen.`, target);
  }, "");
}

export async function confirmTimesheetAction(fd: FormData) {
  const data = formToObject(fd);
  const back = backOf(data, "/timesheets");
  return run(back, async (actor) => {
    const { confirmTimesheet } = await import("@/modules/timesheets/service");
    const { fmtHours } = await import("@/modules/timesheets/parse");
    const ts = await confirmTimesheet(actor, data);
    const moco = ts.mocoState === "GEBUCHT" ? ` In Moco gebucht (${ts.mocoActivities.length} Tage).` : ts.mocoState === "VORHANDEN" ? " Stand schon so in Moco." : ts.mocoState ? ` Nicht in Moco gebucht: ${ts.mocoError ?? ""}` : "";
    throw new PendingInfo(`Bestätigt: ${fmtHours(ts.confirmedHours)} h.${moco} ${ts.spWebUrl ? "Das Original liegt in SharePoint unter Timesheets › " + ts.month + "." : ts.spError ? `SharePoint-Ablage fehlgeschlagen (${ts.spError}) – das Backoffice sieht es.` : "Das Backoffice sieht es jetzt."}`, withoutParam(back, "pruefen"));
  }, "");
}

export async function remindMissingTimesheetsAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/abrechnung"), async (actor) => {
    const { remindMissingTimesheets } = await import("@/modules/timesheets/service");
    const r = await remindMissingTimesheets(actor, data.month || undefined);
    throw new PendingInfo(r.einsaetze === 0 ? "Es fehlt kein Timesheet." : r.erinnert === 0 ? `Für ${r.einsaetze} fehlende Timesheets wurde heute schon erinnert.` : `${r.erinnert} Erinnerung(en) verschickt – Interne direkt, bei Freelancern der BD des Einsatzes.`);
  }, "");
}

export async function clarifyTimesheetAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/abrechnung"), async (actor) => {
    const { clarifyTimesheet } = await import("@/modules/timesheets/service");
    await clarifyTimesheet(actor, data);
  }, "In Klärung genommen.");
}

export async function markTimesheetAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/abrechnung"), async (actor) => {
    const { markTimesheet } = await import("@/modules/timesheets/service");
    await markTimesheet(actor, data);
  }, data.undo === "1" ? "Zurückgenommen." : "Abgehakt.");
}

export async function timesheetSettingAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/abrechnung"), async (actor) => {
    const { setApprovalRule, setBillingRoute } = await import("@/modules/timesheets/service");
    if (data.accountId && data.rule) await setApprovalRule(actor, data.accountId, data.rule);
    if (data.engagementId && data.route) await setBillingRoute(actor, data.engagementId, data.route, data.forAccount === "1" || data.forAccount === "on");
  }, "Gespeichert.");
}

/** SharePoint-Ablage nachholen (Backoffice), z. B. nach einem Fehler. */
export async function refileTimesheetAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/abrechnung"), async (actor) => {
    const { refileTimesheet } = await import("@/modules/timesheets/service");
    const ts = await refileTimesheet(actor, data.id ?? "");
    throw new PendingInfo(ts.spWebUrl ? "In SharePoint abgelegt." : `Noch nicht abgelegt: ${ts.spError ?? "SharePoint ist nicht eingerichtet."}`);
  }, "");
}

// --- e93: Timesheets in Moco buchen (Pilot) ------------------------------------

export async function bookTimesheetAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/abrechnung"), async (actor) => {
    const { bookTimesheet, mocoStateLabel } = await import("@/modules/timesheets/moco");
    const ts = await bookTimesheet(actor, data.id ?? "", { accept: data.accept === "1", checked: data.checked === "1" });
    throw new PendingInfo(ts.mocoState === "GEBUCHT" ? `In Moco gebucht: ${ts.mocoActivities.length} Tage.` : data.accept === "1" && ts.mocoState === "VORHANDEN" ? "Moco-Stand übernommen – nichts gebucht." : `${mocoStateLabel[ts.mocoState ?? ""] ?? "Moco"}${ts.mocoError ? ` – ${ts.mocoError}` : ""}`);
  }, "");
}

export async function chooseMocoTaskAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/abrechnung"), async (actor) => {
    const { chooseTask, mocoStateLabel } = await import("@/modules/timesheets/moco");
    const ts = await chooseTask(actor, data.id ?? "", Number(data.taskId));
    throw new PendingInfo(ts.mocoState === "GEBUCHT" ? "Leistung gespeichert und in Moco gebucht." : `Leistung gespeichert. ${mocoStateLabel[ts.mocoState ?? ""] ?? ""}${ts.mocoError ? ` – ${ts.mocoError}` : ""}`);
  }, "");
}

export async function timesheetFeedbackAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/timesheets"), async (actor) => {
    const { giveFeedback } = await import("@/modules/timesheets/moco");
    const r = await giveFeedback(actor, data);
    throw new PendingInfo(r.verdict === "PASST" ? "Danke – vermerkt: passt." : "Danke – das Backoffice ist benachrichtigt.");
  }, "");
}

export async function handleTimesheetFeedbackAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/abrechnung/pilot"), async (actor) => {
    const { handleFeedback } = await import("@/modules/timesheets/moco");
    await handleFeedback(actor, data.id ?? "");
  }, "Als erledigt markiert.");
}

export async function timesheetPilotAction(fd: FormData) {
  const data = formToObject(fd);
  const pilot = fd.getAll("pilot").map(String).filter(Boolean);
  return run(backOf(data, "/abrechnung/pilot"), async (actor) => {
    const { setBookingMode } = await import("@/modules/timesheets/moco");
    await setBookingMode(actor, data.mode ?? "AUS", pilot);
  }, "Gespeichert.");
}

// --- e95: Timesheet ohne vorher gewählten Einsatz hochladen, umhängen, zurückziehen ---------

export async function uploadMatchTimesheetAction(fd: FormData) {
  const data = formToObject(fd);
  const back = backOf(data, "/timesheets");
  return run(back, async (actor) => {
    const { uploadAndMatch, monthLabel } = await import("@/modules/timesheets/service");
    const r = await uploadAndMatch(actor, fileFrom(fd, "file"), data.month);
    const u = new URL(back, "http://local");
    if ("pendingId" in r) {
      u.searchParams.set("zuordnen", r.pendingId);
      u.hash = "zuordnen";
      throw new PendingInfo("Zu welchem Einsatz gehört dieses Timesheet? Bitte einmal wählen.", u.pathname + u.search + u.hash);
    }
    u.searchParams.set("monat", r.ts.month);
    u.searchParams.set("pruefen", r.ts.id);
    u.hash = `ts-${r.ts.id}`;
    throw new PendingInfo(r.unchanged ? `Diese Datei liegt für ${monthLabel(r.ts.month)} schon vor – nichts geändert.` : `Gelesen: ${monthLabel(r.ts.month)}, zugeordnet zu ${r.auto.label} (${r.auto.reasons.join(", ") || "einziger Einsatz"}). Falsch? Unten „anderem Einsatz zuordnen“.`, u.pathname + u.search + u.hash);
  }, "");
}

export async function assignPendingTimesheetAction(fd: FormData) {
  const data = formToObject(fd);
  const back = backOf(data, "/timesheets");
  return run(back, async (actor) => {
    const { assignPending, monthLabel, parkUpload } = await import("@/modules/timesheets/service");
    if (data.engagementId === "__park") {
      await parkUpload(actor, data.pendingId ?? "", data.note ?? "");
      const u0 = new URL(back, "http://local");
      u0.searchParams.delete("zuordnen");
      throw new PendingInfo("Geparkt – das Backoffice ist benachrichtigt und ordnet es zu, sobald der Einsatz angelegt ist.", u0.pathname + u0.search);
    }
    const r = await assignPending(actor, data.pendingId ?? "", data.engagementId ?? "");
    const u = new URL(back, "http://local");
    u.searchParams.delete("zuordnen");
    u.searchParams.set("monat", r.ts.month);
    u.searchParams.set("pruefen", r.ts.id);
    u.hash = `ts-${r.ts.id}`;
    throw new PendingInfo(`Gelesen: ${monthLabel(r.ts.month)}. Bitte die Summe prüfen und bestätigen.`, u.pathname + u.search + u.hash);
  }, "");
}

export async function moveTimesheetAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/timesheets"), async (actor) => {
    const { moveTimesheet } = await import("@/modules/timesheets/service");
    await moveTimesheet(actor, data);
  }, "Umgehängt – bitte am neuen Einsatz prüfen und bestätigen.");
}

export async function withdrawTimesheetAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/timesheets"), async (actor) => {
    const { withdrawTimesheet } = await import("@/modules/timesheets/service");
    await withdrawTimesheet(actor, data.id ?? "");
  }, "Zurückgezogen. Du kannst das Timesheet jetzt neu hochladen.");
}

export async function unbookTimesheetAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/timesheets"), async (actor) => {
    const { unbookTimesheet } = await import("@/modules/timesheets/moco");
    const ts = await unbookTimesheet(actor, data.id ?? "");
    throw new PendingInfo(ts.mocoActivities.length ? `Nicht alles entfernt: ${ts.mocoError ?? ""}` : "Moco-Buchung entfernt. Jetzt lässt sich das Timesheet umhängen oder zurückziehen.");
  }, "");
}

export async function parkTimesheetAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/timesheets"), async (actor) => {
    const { parkTimesheet } = await import("@/modules/timesheets/service");
    await parkTimesheet(actor, data);
  }, "Vom Einsatz gelöst und geparkt – das Backoffice ordnet es zu, sobald der richtige Einsatz angelegt ist.");
}

export async function discardParkedAction(fd: FormData) {
  const data = formToObject(fd);
  return run(backOf(data, "/abrechnung"), async (actor) => {
    const { discardParked } = await import("@/modules/timesheets/service");
    await discardParked(actor, data.pendingId ?? "");
  }, "Verworfen.");
}

/** e95d: Einsätze sind gewollt nebeneinander – keine Dublette. */
export async function cleanupNotDuplicateAction(fd: FormData) {
  const ids = fd.getAll("ids").filter((x): x is string => typeof x === "string");
  const back = String(fd.get("back") ?? "") || "/bereinigung#einsaetze";
  return run(back, async (actor) => {
    const { confirmNotDuplicate } = await import("@/modules/cleanup/service");
    await confirmNotDuplicate(actor, ids);
  }, "Vermerkt: keine Dublette – die Einsätze bleiben beide und erscheinen hier nicht mehr.");
}

// --- e104: Stränge (Etappe A) ----------------------------------------------------------

export async function strandsApplyAction(fd: FormData) {
  void fd;
  return run("/straenge", async (actor) => {
    const { runStrands } = await import("@/modules/strands/service");
    const c = await runStrands(actor);
    throw new PendingInfo(`Überführt: ${c.neu} neue Stränge, ${c.einsaetze} Einsätze, ${c.vorgaenge} Vorgänge, ${c.kandidaturen} Kandidaturen zugeordnet${c.offen ? ` · ${c.offen} unklare Fälle in der Liste` : ""}.`);
  }, "");
}

export async function setAccountGroupAction(fd: FormData) {
  const data = formToObject(fd);
  return run(`/kunden/${data.accountId ?? ""}`, async (actor) => {
    const { setAccountGroup } = await import("@/modules/strands/service");
    await setAccountGroup(actor, data.accountId ?? "", data.parentAccountId || null);
  }, data.parentAccountId ? "Konzern gespeichert – die Stränge sind neu zugeordnet." : "Kunde ist jetzt eigenständig.");
}

// --- e129: Kompetenzen (eigener Bereich) -------------------------------------------------------------------------------
// Die Rechte prüft jeder Dienst selbst über modules/skills/policy; hier werden nur Eingaben entgegengenommen und begrenzt.

const skillsPersonPath = (actor: Actor, userId: string) => (userId === actor.userId ? "/kompetenzen" : `/kompetenzen/person/${encodeURIComponent(userId)}`);
const fdText = (fd: FormData, key: string, max: number) => String(fd.get(key) ?? "").slice(0, max);
const fdId = (fd: FormData, key: string) => { const v = String(fd.get(key) ?? ""); return /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : ""; };

export async function skillsImportCatalogAction(fd: FormData) {
  return run("/kompetenzen/katalog", async (actor) => {
    const { importCatalogJson } = await import("@/modules/skills/catalog");
    const r = await importCatalogJson(actor, fdText(fd, "json", 2_000_001));
    throw new PendingInfo(`Katalog ${r.version} übernommen: ${r.neu} neu, ${r.geaendert} geändert, ${r.unveraendert} unverändert.${r.fehlen.length ? ` Im neuen Stand nicht mehr enthalten (bleiben stehen): ${r.fehlen.slice(0, 8).join(", ")}${r.fehlen.length > 8 ? " …" : ""}.` : ""}`);
  }, "");
}

export async function skillsSaveProfileAction(fd: FormData) {
  const id = fdId(fd, "id");
  return run(id ? `/kompetenzen/profile/${id}` : "/kompetenzen/profile", async (actor) => {
    const { saveProfile } = await import("@/modules/skills/profiles");
    const levels: Record<string, string> = {};
    for (const [k, v] of fd.entries()) if (k.startsWith("lvl:") && typeof v === "string" && v) levels[k.slice(4, 68)] = v.slice(0, 2);
    const r = await saveProfile(actor, { id: id || null, name: fdText(fd, "name", 200), description: fdText(fd, "description", 2100), levels, pasted: fdText(fd, "pasted", 20_000) });
    throw new PendingInfo(`${r.code} gespeichert (Version ${r.version}).`, `/kompetenzen/profile/${r.id}`);
  }, "");
}

export async function skillsProfileStatusAction(fd: FormData) {
  const id = fdId(fd, "id");
  return run(id ? `/kompetenzen/profile/${id}` : "/kompetenzen/profile", async (actor) => {
    const { setProfileStatus } = await import("@/modules/skills/profiles");
    const status = fdText(fd, "status", 10);
    await setProfileStatus(actor, id, status);
    after(async () => { await (await import("@/modules/skills/academy")).pushPending(actor.workspaceId).catch(() => null); });
  }, "Status geändert.");
}

export async function skillsAssignProfileAction(fd: FormData) {
  const actor0 = await getCurrentActor();
  const userId = fdId(fd, "userId");
  return run(actor0 ? skillsPersonPath(actor0, userId) : "/kompetenzen", async (actor) => {
    const { assignProfile } = await import("@/modules/skills/persons");
    await assignProfile(actor, userId, fdId(fd, "profileId"), fdText(fd, "kind", 10));
    after(async () => { await (await import("@/modules/skills/academy")).pushSoon(actor.workspaceId, userId); });
  }, "Profil zugeordnet.");
}

export async function skillsUnassignProfileAction(fd: FormData) {
  const actor0 = await getCurrentActor();
  const userId = fdId(fd, "userId");
  return run(actor0 ? skillsPersonPath(actor0, userId) : "/kompetenzen", async (actor) => {
    const { unassignProfile } = await import("@/modules/skills/persons");
    const subject = await unassignProfile(actor, fdId(fd, "assignmentId"));
    after(async () => { await (await import("@/modules/skills/academy")).pushSoon(actor.workspaceId, subject); });
  }, "Zuordnung entfernt.");
}

export async function skillsConfirmAction(fd: FormData) {
  const actor0 = await getCurrentActor();
  const userId = fdId(fd, "userId");
  return run(actor0 ? skillsPersonPath(actor0, userId) : "/kompetenzen", async (actor) => {
    const { confirmPractice } = await import("@/modules/skills/persons");
    await confirmPractice(actor, userId, fdId(fd, "entryId"), fdText(fd, "level", 2), fdText(fd, "note", 400));
    after(async () => { await (await import("@/modules/skills/academy")).pushSoon(actor.workspaceId, userId); });
  }, "Praxisbestätigung eingetragen.");
}

/** e165: ausgewählte Einträge eines Profils in einem Zug bestätigen. */
export async function skillsConfirmProfileAction(fd: FormData) {
  const actor0 = await getCurrentActor();
  const userId = fdId(fd, "userId");
  return run(actor0 ? `${skillsPersonPath(actor0, userId)}#bestaetigt` : "/kompetenzen", async (actor) => {
    const { confirmProfile } = await import("@/modules/skills/persons");
    const items = [...fd.keys()].filter((k) => k.startsWith("e_") && fd.get(k) === "on").map((k) => k.slice(2)).filter((id) => /^[A-Za-z0-9_-]{1,64}$/.test(id)).map((id) => ({ entryId: id, level: fdText(fd, `l_${id}`, 2) }));
    const r = await confirmProfile(actor, userId, fdId(fd, "profileId"), items, fdText(fd, "note", 400), fd.get("assign") === "on");
    after(async () => { await (await import("@/modules/skills/academy")).pushSoon(actor.workspaceId, userId); });
    throw new PendingInfo(`${r.confirmed} ${r.confirmed === 1 ? "Skill" : "Skills"} bestätigt${r.assigned ? " und das Profil als aktuelles Profil zugeordnet" : ""}.`);
  }, "");
}

export async function skillsRevokeAction(fd: FormData) {
  const actor0 = await getCurrentActor();
  const userId = fdId(fd, "userId");
  return run(actor0 ? skillsPersonPath(actor0, userId) : "/kompetenzen", async (actor) => {
    const { revokeConfirmation } = await import("@/modules/skills/persons");
    const subject = await revokeConfirmation(actor, fdId(fd, "confirmationId"));
    after(async () => { await (await import("@/modules/skills/academy")).pushSoon(actor.workspaceId, subject); });
  }, "Praxisbestätigung zurückgenommen.");
}

export async function skillsGoalsAction(fd: FormData) {
  const actor0 = await getCurrentActor();
  const userId = fdId(fd, "userId");
  return run(actor0 ? skillsPersonPath(actor0, userId) : "/kompetenzen", async (actor) => {
    const { saveGoals } = await import("@/modules/skills/persons");
    await saveGoals(actor, userId, fdText(fd, "goals", 4100));
  }, "Entwicklungsziele gespeichert.");
}

export async function skillsExchangeAction(fd: FormData) {
  return run("/kompetenzen/austausch", async (actor) => {
    const { runExchange } = await import("@/modules/skills/academy");
    const what = fdText(fd, "what", 12);
    if (what !== "catalog" && what !== "assessments" && what !== "push" && what !== "reconcile") throw new ValidationError("Unbekannter Abruf.");
    throw new PendingInfo(await runExchange(actor, what));
  }, "");
}

export async function setEntryDateAction(fd: FormData) {
  const back = fdText(fd, "back", 200);
  return run(back.startsWith("/mein-team") ? back : "/mein-team", async (actor) => {
    const { setEntryDate } = await import("@/modules/teamlead/service");
    await setEntryDate(actor, fdId(fd, "userId"), fdText(fd, "entryDate", 12) || null);
  }, "Eintrittsdatum gespeichert – Credit-Ziel und Soll rechnen im Eintrittsjahr ab diesem Tag.");
}

// --- e184: Credit-Pitches ------------------------------------------------------------------------------------------
const num = (s: string) => (s.trim() === "" ? NaN : Number(s.trim().replace(",", ".")));
/** e192: Credits je weiterem Teilnehmer aus Feldern „mc_<userId>“ */
const memberCredits = (fd: FormData): Record<string, number> => Object.fromEntries([...fd.keys()].filter((k) => k.startsWith("mc_")).map((k) => [k.slice(3), num(String(fd.get(k) ?? ""))]));

export async function creditPitchSaveAction(fd: FormData) {
  const id = fdId(fd, "id");
  const submit = fdText(fd, "submit", 2) === "1";
  return run(id ? `/credits?pitch=${encodeURIComponent(id)}#formular` : "/credits#formular", async (actor) => {
    const { savePitch, submitPitch } = await import("@/modules/credits/pitches");
    // e192: weitere Teilnehmer – Zeilen m_user_<n> / m_credits_<n>; Zeilen ohne Person zählen nicht
    const members = Array.from({ length: 40 }, (_, n) => ({ userId: fdText(fd, `m_user_${n}`, 80), credits: num(fdText(fd, `m_credits_${n}`, 12)) })).filter((m) => m.userId);
    const row = await savePitch(actor, id || null, { title: fdText(fd, "title", 200), description: fdText(fd, "description", 5000), benefit: fdText(fd, "benefit", 5000), effortDays: num(fdText(fd, "effortDays", 12)), doneCriteria: fdText(fd, "doneCriteria", 5000), plannedDone: fdText(fd, "plannedDone", 12), ...(fdText(fd, "membersForm", 2) === "1" ? { members } : {}) });
    if (submit && (row.status === "ENTWURF" || row.status === "ZURUECK")) await submitPitch(actor, row.id);
    throw new PendingInfo(submit ? "Pitch eingereicht – Credit-Pate und Geschäftsführung sind benachrichtigt." : "Gespeichert.", "/credits#pitches");
  }, "");
}

export async function creditPitchStepAction(fd: FormData) {
  const what = fdText(fd, "what", 12);
  return run("/credits#pitches", async (actor) => {
    const p = await import("@/modules/credits/pitches");
    const id = fdId(fd, "id");
    if (what === "submit") await p.submitPitch(actor, id);
    else if (what === "withdraw") await p.withdrawPitch(actor, id);
    else if (what === "done") await p.reportDone(actor, id, fdText(fd, "note", 4100));
    else throw new ValidationError("Unbekannter Schritt.");
  }, what === "submit" ? "Pitch eingereicht." : what === "withdraw" ? "Pitch zurückgezogen." : "Fertig gemeldet – jetzt wird abgenommen.");
}

export async function creditPitchReviewAction(fd: FormData) {
  const id = fdId(fd, "id");
  const what = fdText(fd, "what", 12);
  return run(`/credits/pruefen#p-${id}`, async (actor) => {
    const p = await import("@/modules/credits/pitches");
    if (what === "approve" || what === "return" || what === "reject") {
      await p.decidePitch(actor, id, { decision: what === "approve" ? "APPROVE" : what === "return" ? "RETURN" : "REJECT", credits: num(fdText(fd, "credits", 12)), memberCredits: memberCredits(fd), note: fdText(fd, "note", 2100), seen: fdText(fd, "seen", 40) || undefined });
      throw new PendingInfo(what === "approve" ? "Freigegeben. Als Nächstes: Projekt in Moco anlegen." : what === "return" ? "Zur Überarbeitung zurückgegeben." : "Abgelehnt.");
    }
    if (what === "moco") {
      const { createInMoco } = await import("@/modules/credits/moco");
      await createInMoco(actor, id);
      throw new PendingInfo("Projekt in Moco angelegt – alle Teilnehmer können buchen.");
    }
    if (what === "accept") {
      const { acceptAndLock } = await import("@/modules/credits/moco");
      const r = await acceptAndLock(actor, id, { credits: num(fdText(fd, "credits", 12)), memberCredits: memberCredits(fd), note: fdText(fd, "note", 2100) });
      throw new PendingInfo(`Abgenommen – die Credits zählen.${r.pitch.mocoContractId ? (r.locked ? " Das Projekt ist in Moco gesperrt." : " Das Projekt konnte in Moco nicht vollständig gesperrt werden – bitte dort die Zuordnungen der Teilnehmer deaktivieren.") : ""}`);
    }
    throw new ValidationError("Unbekannter Schritt.");
  }, "");
}

export async function skillsSetLineTeamAction(fd: FormData) {
  const isLine = fdText(fd, "isLine", 2) === "1";
  return run("/kompetenzen/team#linienteams", async (actor) => {
    const { setLineTeam } = await import("@/modules/skills/persons");
    await setLineTeam(actor, fdId(fd, "teamId"), isLine);
  }, isLine ? "Als Linienteam gekennzeichnet." : "Kennzeichen genommen – die Leitung dieses Teams sieht die Kompetenzen der Mitglieder nicht mehr.");
}

export async function skillsSeedStandardProfilesAction() {
  return run("/kompetenzen/profile", async (actor) => {
    const { seedStandardProfiles } = await import("@/modules/skills/profiles");
    const r = await seedStandardProfiles(actor);
    throw new PendingInfo(`${r.angelegt} Entwürfe angelegt${r.vorhanden ? `, ${r.vorhanden} gab es schon` : ""}.${r.fehlendeEintraege.length ? ` Nicht im Katalog und deshalb ausgelassen: ${r.fehlendeEintraege.slice(0, 10).join(", ")}${r.fehlendeEintraege.length > 10 ? " …" : ""}.` : ""} Die Entwürfe kannst du jetzt bearbeiten und freigeben.`);
  }, "");
}

export async function skillsLoadStandardCatalogAction() {
  return run("/kompetenzen/katalog", async (actor) => {
    const { loadStandardCatalog } = await import("@/modules/skills/catalog");
    const r = await loadStandardCatalog(actor);
    throw new PendingInfo(`Katalog ${r.version} geladen: ${r.neu} Einträge.`);
  }, "");
}

export async function skillsSaveEntryAction(fd: FormData) {
  const id = fdId(fd, "id");
  return run(id ? `/kompetenzen/katalog/${id}` : "/kompetenzen/katalog", async (actor) => {
    const { saveEntry } = await import("@/modules/skills/catalog");
    await saveEntry(actor, id, { name: fdText(fd, "name", 220), group: fdText(fd, "group", 140), description: fdText(fd, "description", 1100), status: fdText(fd, "status", 10) || undefined, anchors: { "1": fdText(fd, "a1", 1100), "2": fdText(fd, "a2", 1100), "3": fdText(fd, "a3", 1100), "4": fdText(fd, "a4", 1100) } });
  }, "Eintrag gespeichert.");
}

export async function skillsCreateEntryAction(fd: FormData) {
  return run("/kompetenzen/katalog", async (actor) => {
    const { createEntry } = await import("@/modules/skills/catalog");
    const r = await createEntry(actor, { area: fdText(fd, "area", 12), name: fdText(fd, "name", 220), group: fdText(fd, "group", 140), description: fdText(fd, "description", 1100) });
    throw new PendingInfo(`${r.code} angelegt. Hier kannst du die Stufenanker ergänzen.`, `/kompetenzen/katalog/${r.id}`);
  }, "");
}

export async function skillsReleaseDraftsAction() {
  return run("/kompetenzen/profile", async (actor) => {
    const { releaseAllDrafts } = await import("@/modules/skills/profiles");
    const r = await releaseAllDrafts(actor);
    throw new PendingInfo(`${r.freigegeben} ${r.freigegeben === 1 ? "Profil" : "Profile"} freigegeben.${r.leer ? ` ${r.leer} ohne Anforderungen bleiben Entwurf.` : ""}`);
  }, "");
}

export async function skillsFillAnchorsAction() {
  return run("/kompetenzen/katalog", async (actor) => {
    const { fillSuggestedAnchors } = await import("@/modules/skills/catalog");
    const r = await fillSuggestedAnchors(actor);
    throw new PendingInfo(`Vorschläge in ${r.gefuellt} ${r.gefuellt === 1 ? "Eintrag" : "Einträge"} übernommen.${r.vorhanden ? ` ${r.vorhanden} hatten schon eigene Stufenanker und bleiben unverändert.` : ""} Du kannst jeden Text am Eintrag bearbeiten.`);
  }, "");
}

export async function driftCheckNowAction() {
  return run("/gleichlauf", async (actor) => {
    const { checkDriftNow } = await import("@/modules/gleichlauf/service");
    const r = await checkDriftNow(actor);
    throw new PendingInfo(`Geprüft: ${r.offen} ${r.offen === 1 ? "Abweichung" : "Abweichungen"} offen${r.behoben ? `, ${r.behoben} behoben` : ""}${r.uebergabenGeschlossen ? `, ${r.uebergabenGeschlossen} ${r.uebergabenGeschlossen === 1 ? "Übergabe hat" : "Übergaben haben"} sich geschlossen` : ""}.${r.fehler ? ` Nicht alles erreichbar: ${r.fehler}` : ""}`);
  }, "");
}

/** e140: Beauftragung bei mehreren Chancen nachziehen, deren Einsatz schon läuft (Sammelaktion im Pipeline-Board). */
export async function catchUpCommissionsAction(fd: FormData) {
  const ids = fd.getAll("opportunityId").map(String).filter(Boolean).slice(0, 100);
  return run("/chancen", async (actor) => {
    const { catchUpCommission } = await import("@/modules/opportunities/service");
    let ok = 0;
    const skipped: string[] = [];
    for (const id of ids) {
      try { await catchUpCommission(actor, id); ok++; } catch (e) { skipped.push((e as Error).message.slice(0, 80)); }
    }
    throw new PendingInfo(`${ok} ${ok === 1 ? "Chance" : "Chancen"} auf „Beauftragt“ nachgezogen.${skipped.length ? ` Übersprungen: ${[...new Set(skipped)].join(" · ")}` : ""}`);
  }, "");
}

// ── e172: Kompetenzen – CV-Upload, Selbsteinschätzung, Begriffe ohne Katalogeintrag, Teilnahme an der Academy ──────────

/** Personen benachrichtigen, für die neue Vorschläge aus dem CV bereitstehen. Der Text nennt keine Inhalte. */
async function notifyNewSuggestions(actor: Actor, userIds: string[]): Promise<void> {
  // benachrichtigt wird erst, wenn die Person hier auch entscheiden kann (ab dem Stichtag)
  if (!userIds.length || !(await import("@/modules/skills/policy")).selfInAccountmeister()) return;
  const { notify } = await import("@/modules/notifications/service");
  const { SUGGESTION_NOTICE } = await import("@/modules/skills/cvimport");
  const { db } = await import("@/db/client");
  await notify(db, { workspaceId: actor.workspaceId, userIds, kind: "ZUGEWIESEN", title: SUGGESTION_NOTICE, link: "/kompetenzen/einschaetzung", actorUserId: actor.userId, dedupeKey: `skills-vorschlaege:${new Date().toISOString().slice(0, 10)}` }).catch(() => null);
}

export async function skillsCvUploadAction(fd: FormData) {
  const actor0 = await getCurrentActor();
  const userId = fdId(fd, "userId");
  return run(actor0 ? skillsPersonPath(actor0, userId) : "/kompetenzen", async (actor) => {
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) throw new ValidationError("Bitte eine CV-Datei (JSON) auswählen.");
    if (!/\.json$/i.test(file.name) && file.type !== "application/json") throw new ValidationError("Bitte eine JSON-Datei hochladen.");
    const { uploadCvFile } = await import("@/modules/cvread/service");
    const r = await uploadCvFile(actor, userId, file.name, await file.text());
    throw new PendingInfo(`Datei geprüft: ${r.terms} Begriffe gelesen${r.viaAi ? `, ${r.mapped} davon hat der KI-Dienst einem Katalogeintrag zugeordnet und ${r.derived} ${r.derived === 1 ? "Eintrag" : "Einträge"} aus der Erfahrung abgeleitet${r.dropped ? ` (${r.dropped} Angaben verworfen, weil sie sich nicht an der Datei festmachen ließen)` : ""}` : ""}${r.aiFailed ? ` – der KI-Dienst hat diesmal nichts beigetragen, die Datei wurde nach Regel gelesen${r.aiError ? ` (Grund: ${r.aiError})` : ""}` : ""}. Bitte die Zuordnung ansehen und übernehmen – gespeichert ist bisher nur der Entwurf.`, `/kompetenzen/cv/${r.uploadId}`);
  }, "");
}

export async function skillsCvChoiceAction(fd: FormData) {
  const uploadId = fdId(fd, "uploadId");
  return run(`/kompetenzen/cv/${uploadId}`, async (actor) => {
    const { setCvChoice } = await import("@/modules/skills/cvimport");
    const choice = fdText(fd, "choice", 10);
    await setCvChoice(actor, fdId(fd, "termId"), choice);
  }, "Zuordnung geändert.");
}

export async function skillsCvApplyAction(fd: FormData) {
  const uploadId = fdId(fd, "uploadId");
  return run(`/kompetenzen/cv/${uploadId}`, async (actor) => {
    const { applyCv } = await import("@/modules/skills/cvimport");
    const r = await applyCv(actor, uploadId, fd.get("confirmName") === "on");
    if (r.neu) await notifyNewSuggestions(actor, [r.userId]);
    throw new PendingInfo(`Übernommen: ${r.vorschlaege} ${r.vorschlaege === 1 ? "Vorschlag" : "Vorschläge"}. Über jeden entscheidet die Person selbst.`, skillsPersonPath(actor, r.userId));
  }, "");
}

export async function skillsCvDiscardAction(fd: FormData) {
  const uploadId = fdId(fd, "uploadId");
  return run(`/kompetenzen/cv/${uploadId}`, async (actor) => {
    const { discardCv } = await import("@/modules/skills/cvimport");
    const userId = await discardCv(actor, uploadId);
    throw new PendingInfo("Entwurf verworfen – es wurde nichts übernommen.", skillsPersonPath(actor, userId));
  }, "");
}

export async function skillsCvRevokeAction(fd: FormData) {
  const actor0 = await getCurrentActor();
  const userId = fdId(fd, "userId");
  return run(actor0 ? skillsPersonPath(actor0, userId) : "/kompetenzen", async (actor) => {
    const { revokeCv } = await import("@/modules/skills/cvimport");
    await revokeCv(actor, fdId(fd, "uploadId"));
  }, "Upload zurückgenommen – offene Vorschläge und Begriffe sind entfernt.");
}

export async function skillsCvResetAction(fd: FormData) {
  const actor0 = await getCurrentActor();
  const userId = fdId(fd, "userId");
  return run(actor0 ? skillsPersonPath(actor0, userId) : "/kompetenzen", async (actor) => {
    if (fd.get("sure") !== "on") throw new ValidationError("Bitte bestätigen, dass alles aus dem CV dieser Person entfernt werden soll.");
    const { resetCv } = await import("@/modules/skills/cvimport");
    await resetCv(actor, userId);
  }, "Alles aus dem CV entfernt – Uploads, Begriffe und Vorschläge. Abgegebene Einschätzungen und Bestätigungen sind geblieben.");
}

const FORM_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** e178: Ein Bereich des Katalogs wird in einem Arbeitsgang gespeichert; danach bleibt der Bereich aufgeklappt. */
export async function skillsSelfSetAction(fd: FormData) {
  const area = fdText(fd, "area", 20).replace(/[^A-Z]/g, "");
  return run(`/kompetenzen/einschaetzung${area ? `?bereich=${area}#bereich-${area}` : ""}`, async (actor) => {
    const { setSelfMany } = await import("@/modules/skills/self");
    const items: { entryId: string; level: string | null; lastUsed: number | null }[] = [];
    for (const [key, value] of fd.entries()) {
      if (!key.startsWith("level:") || typeof value !== "string") continue;
      const entryId = key.slice(6);
      if (!FORM_UUID.test(entryId)) throw new ValidationError("Unbekannter Eintrag in der Eingabe.");
      const lu = String(fd.get(`lastUsed:${entryId}`) ?? "").trim().slice(0, 6);
      // Gespeichert wird nur, was die Person in diesem Formular angefasst hat: Stand beim Laden („was“) gegen Eingabe.
      // Ein Feld, das einen älteren Stand zeigt (zweiter Tab, gerade übernommener Vorschlag), ändert so nichts.
      if (`${value}|${lu}` === String(fd.get(`was:${entryId}`) ?? "\u0000")) continue;
      items.push({ entryId, level: value.slice(0, 2) || null, lastUsed: lu ? Number(lu) : null });
    }
    const { saved } = await setSelfMany(actor, items);
    if (!saved) throw new PendingInfo("Nichts geändert – es war nichts zu speichern.");
    after(async () => { await (await import("@/modules/skills/academy")).pushSoon(actor.workspaceId, actor.userId); });
    throw new PendingInfo(saved === 1 ? "1 Einschätzung gespeichert." : `${saved} Einschätzungen gespeichert.`);
  }, "");
}

/** e178: Die Vorschläge aus dem CV werden als Liste bestätigt – je Zeile eine Stufe, „verwerfen“ oder „später“. */
export async function skillsSuggestionAction(fd: FormData) {
  return run("/kompetenzen/einschaetzung", async (actor) => {
    const { decideSuggestions } = await import("@/modules/skills/self");
    const items: { suggestionId: string; decision: "ACCEPT" | "REJECT"; level: string | null }[] = [];
    for (const [key, value] of fd.entries()) {
      if (!key.startsWith("s:") || typeof value !== "string") continue;
      const suggestionId = key.slice(2);
      if (!FORM_UUID.test(suggestionId)) throw new ValidationError("Unbekannter Vorschlag in der Eingabe.");
      if (value === "") continue; // später entscheiden
      items.push(value === "REJECT" ? { suggestionId, decision: "REJECT", level: null } : { suggestionId, decision: "ACCEPT", level: value.slice(0, 2) });
    }
    if (!items.length) throw new PendingInfo("Nichts entschieden – alle Vorschläge stehen auf „später entscheiden“.");
    const { accepted, rejected } = await decideSuggestions(actor, items);
    after(async () => { await (await import("@/modules/skills/academy")).pushSoon(actor.workspaceId, actor.userId); });
    throw new PendingInfo([accepted ? `${accepted} übernommen – das ${accepted === 1 ? "ist" : "sind"} jetzt deine ${accepted === 1 ? "Einschätzung" : "Einschätzungen"}` : "", rejected ? `${rejected} verworfen – ${rejected === 1 ? "er kommt" : "sie kommen"} nicht wieder` : ""].filter(Boolean).join("; ") + ".");
  }, "");
}

export async function skillsSuccessorAction(fd: FormData) {
  return run("/kompetenzen/einschaetzung", async (actor) => {
    const { moveToSuccessor } = await import("@/modules/skills/self");
    const code = await moveToSuccessor(actor, fdId(fd, "entryId"));
    after(async () => { await (await import("@/modules/skills/academy")).pushSoon(actor.workspaceId, actor.userId); });
    throw new PendingInfo(`Einschätzung auf ${code} umgestellt.`);
  }, "");
}

export async function skillsTermDecideAction(fd: FormData) {
  return run("/kompetenzen/begriffe", async (actor) => {
    const { decideTerm } = await import("@/modules/skills/terms");
    const kind = fdText(fd, "kind", 10);
    const codes = fd.getAll("entry").map((v) => String(v).slice(0, 10)).filter((v) => /^VK-\d{4}$/.test(v));
    const touched = await decideTerm(actor, fdText(fd, "term", 200), kind, codes);
    await notifyNewSuggestions(actor, touched);
    throw new PendingInfo(`Entschieden.${touched.length ? ` ${touched.length} ${touched.length === 1 ? "Person hat" : "Personen haben"} dadurch neue Vorschläge.` : ""}`);
  }, "");
}

export async function skillsTermUndecideAction(fd: FormData) {
  return run("/kompetenzen/begriffe", async (actor) => {
    const { undecideTerm } = await import("@/modules/skills/terms");
    await undecideTerm(actor, fdText(fd, "term", 200));
  }, "Entscheidung zurückgenommen – der Begriff gilt wieder als unsortiert.");
}

export async function skillsAcademyMembershipAction(fd: FormData) {
  const actor0 = await getCurrentActor();
  const userId = fdId(fd, "userId");
  return run(actor0 ? skillsPersonPath(actor0, userId) : "/kompetenzen", async (actor) => {
    const { setAcademyMembership } = await import("@/modules/skills/persons");
    await setAcademyMembership(actor, userId, fd.get("participant") === "on", fdText(fd, "role", 10));
    after(async () => { await (await import("@/modules/skills/academy")).pushSoon(actor.workspaceId, userId); });
  }, "Teilnahme an der Academy gespeichert.");
}

export async function skillsPrivacyAckAction(fd: FormData) {
  const back = fdText(fd, "back", 200);
  return run(/^\/kompetenzen(\/[A-Za-z0-9/_-]*)?$/.test(back) ? back : "/kompetenzen", async (actor) => {
    if (fd.get("gelesen") !== "on") throw new ValidationError("Bitte bestätige, dass du die Information gelesen hast.");
    const { ackPrivacy } = await import("@/modules/skills/privacy");
    await ackPrivacy(actor);
    // ab jetzt darf die Person an die Academy gemeldet werden
    after(async () => { await (await import("@/modules/skills/academy")).pushSoon(actor.workspaceId, actor.userId); });
  }, "Danke – die Datenschutzinformation ist bestätigt.");
}

export async function skillsRetryClarifiedAction() {
  return run("/kompetenzen/austausch", async (actor) => {
    const { retryClarified } = await import("@/modules/skills/academy");
    const n = await retryClarified(actor);
    throw new PendingInfo(n ? `${n} ${n === 1 ? "Fall wird" : "Fälle werden"} beim nächsten Versand erneut gesendet.` : "Es gibt keinen Fall, der Klärung braucht.");
  }, "");
}

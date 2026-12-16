import { cache } from "react";
import Link from "next/link";
import { AsksCard } from "@/components/AsksCard";
import { countWorkload } from "@/lib/workload";
import { Segmented } from "@/components/ViewSwitch";
import { Hint } from "@/components/Hint";
import { KpiRow, KpiTile } from "@/components/Kpi";
import { pl } from "@/lib/labels";
import { PendingButton } from "@/components/PendingButton";
import { AutoRefresh } from "@/components/AutoRefresh";
import { listRunningEingang } from "@/modules/eingang/service";
import { redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { availableViews, buildDashboard, viewLabel, type DashboardView } from "@/modules/dashboard/service";
import { canBrowsePortfolio } from "@/modules/portfolio/service";
import { hasAnyContentRole, hasRole, isCoach, isReadOnlyActor, type Actor } from "@/modules/identity/actor";
import { DetailTabsBar, TabPanel } from "@/components/DetailTabs";
import { buildGfOverview } from "@/modules/overview/gf";
import { GfCustomers, GfExpiring, GfHeadsTrend, GfKpis, GfOutlook, GfPipeline, GfTeam, Trend } from "@/components/GfStart";
import { canEditSetup, loadSetupContext } from "@/modules/identity/authz";
import { MATURITY, maturityLabel } from "@/modules/strategy/chancen";
import { CHANCE_STEPS } from "@/lib/chanceStages";
import { countChancesByStatus } from "@/modules/opportunities/service";
import { BarChart, CHART_COLORS } from "@/components/charts/BarChart";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { Status } from "@/components/Status";
import { fmtDate, goalStatusLabel, opportunityStatusLabel, agoLabel } from "@/lib/labels";
import { ensureStandardTasksSafe, freelancerStats } from "@/modules/focus/standardTasks";
import { getFocus } from "@/modules/focus/service";
import { computeHealthFor } from "@/modules/health/service";
import { ensureRenewalRunsSafe, listRenewals } from "@/modules/health/renewal";
import { listRenewalCards, renewalStatusLabel } from "@/modules/engagements/care";
import { getConfig } from "@/lib/config";
import { HealthBadge } from "@/components/HealthBadge";
import { ensureInitiativeRemindersSafe } from "@/modules/agenda/service";
import { listOpenSosForActor } from "@/modules/sos/service";
import { SosBanner } from "@/components/SosPanel";
import { ensureOverdueNotificationsSafe, listMyWork } from "@/modules/work/service";
import { TeamInbox } from "@/components/TeamInbox";
import { KENNZAHL_LABEL } from "@/modules/kennzahlen/regeln";
import { createActionAction, createOpportunityAction, saveTargetsAction } from "../actions";
import { TaskTimeline, type TimelineTask } from "@/components/TaskTimeline";
import { canSeeTeamTimeline, teamTimeline, type TimelineScope } from "@/modules/tasks/timeline";
import { listMyCheckins } from "@/modules/engagements/care";
import { listMyOpenActions } from "@/modules/actions/service";
import { listMyHandovers } from "@/modules/handovers/service";
import { listMySupportRequests } from "@/modules/leadership/service";
import { getProviderStatus, listMySuggestions } from "@/modules/suggestions/service";
import { listHints } from "@/modules/moco/sync";
import { listVisibleAccounts } from "@/modules/accounts/service";
import { listSetupsForAccount } from "@/modules/setups/service";
import { db, schema } from "@/db/client";
import { buildPrincipalOverview, myPrincipalSummary } from "@/modules/principals/service";
import { roundTeaser } from "@/modules/rounds/service";
import { drillHref } from "@/modules/opportunities/drilldown";
import { TargetProgress } from "@/components/TargetProgress";
import { eq } from "drizzle-orm";
import { Vorschlaege } from "@/components/Arbeitsliste";
import { canUseAssignments } from "@/modules/assignments/service";
import { CreditsCard } from "@/components/CreditsCard";
import { ConsultantHome } from "@/components/ConsultantHome";
import { einsatzKennzahlen } from "@/modules/kennzahlen/einsaetze";
import { chance } from "@/modules/kennzahlen/chancen";

/** e123: eigene Credits (Vergütungsmodell) – nur wenn es gebuchte Stunden gibt */
async function MyCredits({ actor }: { actor: import("@/modules/identity/actor").Actor }) {
  const { myCredits, myPreviousCredits } = await import("@/modules/teamlead/revenue");
  const today = new Date().toISOString().slice(0, 10);
  const [c, prev] = await Promise.all([myCredits(actor, today).catch(() => null), myPreviousCredits(actor, today).catch(() => null)]);
  // e184: im Januar bleibt die Gesamtsicht des Vorjahres zusätzlich stehen
  return <>{c && <CreditsCard c={c} />}{prev && <CreditsCard c={prev} previous />}</>;
}

/** Sekunden seit einem Zeitpunkt (für Laufzeit-Hinweise; außerhalb der Komponente, damit das Rendern rein bleibt). */
function secondsSince(ms: number): number {
  return Math.max(1, Math.round((Date.now() - ms) / 1000));
}
/** So viele Kunden mit dem größten Aufmerksamkeitsbedarf werden ausführlich gezeigt. */
const FOCUS = 5;

export default async function StartPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  // e92: wer nur Berater ist (keine fachliche Rolle), landet direkt beim Timesheet
  if (await (await import("@/modules/timesheets/service")).isConsultantOnly(actor).catch(() => false)) redirect("/timesheets");
  const available = await availableViews(actor);
  // e94: keine Sichten mehr – die Startseite zeigt alle Bereiche der eigenen Rollen untereinander, ohne Umschalten
  const views = ORDER.filter((v) => (available ?? []).includes(v));
  const hat: DashboardView | null = views[0] ?? null;
  // Fällige Standardaufgaben (Fokus Freelancer) erzeugen, bevor „Diese Woche dran“ geladen wird
  await ensureStandardTasksSafe(actor);
  // Verlängerungsregel: am Auslösetag das Vorgehen „Verlängerung“ anstoßen (Etappe 23)
  await ensureRenewalRunsSafe(actor);
  await ensureInitiativeRemindersSafe(actor);
  await ensureOverdueNotificationsSafe(actor);
  const work = await listMyWork(actor);
  const openSos = await listOpenSosForActor(actor);
  const staffing = getConfig().FEATURE_BESETZUNG === "true";
  const today = new Date().toISOString().slice(0, 10);
  const ai = getProviderStatus();
  const [renewalCards, checkins, actions, handovers, support, suggestions, hints, eingangJobs, users] = await Promise.all([
    staffing ? listRenewalCards(actor).catch(() => []) : Promise.resolve([]),
    staffing ? listMyCheckins(actor).catch(() => []) : Promise.resolve([]),
    listMyOpenActions(actor).catch(() => []),
    listMyHandovers(actor).catch(() => []),
    listMySupportRequests(actor).catch(() => []),
    ai.enabled ? listMySuggestions(actor).catch(() => []) : Promise.resolve([]),
    // e138: ein Ort je Aufgabe – wer die Liste „Nicht im Gleichlauf“ sieht, bearbeitet Moco-Hinweise dort (Start zeigt den Hinweis „bitte kümmern“)
    (async () => ((await (await import("@/modules/gleichlauf/service")).canSeeDrift(actor).catch(() => false)) ? [] : listHints(actor, { status: "OFFEN" }).catch(() => [])))(),
    ai.enabled ? listRunningEingang(actor).catch(() => ({ running: [], lastError: null })) : Promise.resolve({ running: [], lastError: null }),
    db.query.users.findMany({ where: eq(schema.users.status, "ACTIVE"), columns: { id: true, displayName: true } }),
  ]);
  const userNames = new Map(users.map((u) => [u.id, u.displayName]));
  const openIncoming = handovers.filter((h) => h.receiverUserId === actor.userId && h.status === "ANGEFRAGT");
  const reviewItems = work.requested.filter((w) => w.status === "ZUR_PRUEFUNG");
  // Schnelleingabe: alle Projekte, die ich bearbeiten darf (auch ohne Dashboard-Sicht)
  // parallel statt nacheinander (e48: Start war langsam)
  const quickSetups: { id: string; label: string }[] = (
    await Promise.all(
      (await listVisibleAccounts(actor).catch(() => [])).map(async (a) =>
        Promise.all(
          (await listSetupsForAccount(actor, a.id).catch(() => []))
            .filter((st) => st.status !== "ARCHIVIERT")
            .map(async (st) => {
              const ctx = await loadSetupContext(actor, st.id).catch(() => null);
              return ctx && canEditSetup(actor, ctx) ? { id: st.id, label: `${a.name} · ${st.name}` } : null;
            }),
        ),
      ),
    )
  ).flat().filter((x): x is { id: string; label: string } => !!x);
  const back = "/start";
  // Hut (Etappe 37): die Arbeitsliste ist persönlich – Verlängerungen der BDs erscheinen bei Principal/GF nur „im Blick“
  // e49: Wer nicht im Assignmentmanager arbeitet (BD, Principal), gibt bei Verlängerungen nur das Signal
  const asgUser = await canUseAssignments(actor);
  const myRenewals = renewalCards.filter((c) => c.forMe && (asgUser || c.mode === "ANSTOSSEN"));
  const teamRenewals = renewalCards.filter((c) => !c.forMe);
  // e67: dieselbe Zählung wie „Meine Arbeit“ – jede Verlängerungsentscheidung, die an mich geht
  const load = countWorkload({ renewalCards, openIncoming: openIncoming.length, supportAsked: support.filter((x) => x.isAddressee && x.status === "ANGEFRAGT").length, supportAccepted: support.filter((x) => x.isAddressee && x.status === "ANGENOMMEN").length, reviewItems: reviewItems.length, assigned: work.assigned.length, checkins: checkins.length, actions: actions.length, suggested: actions.filter((a) => a.status === "VORGESCHLAGEN").length, checkinPeople: new Set(checkins.map((c) => c.engagementId)).size });
  const nDecide = load.decide;
  const nTasks = load.total - load.decide;
  const nSuggest = suggestions.length + hints.length + eingangJobs.running.length + (eingangJobs.lastError ? 1 : 0);
  const eingangStatus = (eingangJobs.running.length > 0 || eingangJobs.lastError) && (
    <div id="auswertung" className="text-sm">
      {eingangJobs.running.length > 0 && (
        <p className="card" style={{ borderLeft: "4px solid #2c5aa0" }}>
          <strong>KI wertet aus …</strong> {eingangJobs.running.length === 1 ? "Eine Auswertung läuft" : `${eingangJobs.running.length} Auswertungen laufen`} seit {secondsSince(Math.min(...eingangJobs.running.map((j) => j.startedAt.getTime())))} s – die Karten erscheinen hier von selbst, bitte nicht erneut einspielen.
          <AutoRefresh />
        </p>
      )}
      {eingangJobs.lastError && eingangJobs.running.length === 0 && (
        <p className="card" style={{ borderLeft: "4px solid #c0392b" }}><strong>Letzte Auswertung fehlgeschlagen</strong> ({agoLabel(Math.round(secondsSince(eingangJobs.lastError.at.getTime()) / 86400))}): {eingangJobs.lastError.error}. Bitte noch einmal auswerten; bleibt es dabei, an die Verwaltung melden.</p>
      )}
    </div>
  );
  const plus = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const timelineTasks: TimelineTask[] = [
    ...actions.filter((x) => x.status !== "VORGESCHLAGEN").map((x) => ({ key: `a-${x.id}`, kind: "AUFGABE" as const, title: x.title, context: x.setupName, due: x.dueDate, priority: (x.priority as TimelineTask["priority"]) ?? "NORMAL", href: x.setupId ? `/setups/${x.setupId}#aktionen` : "/start#aufgaben" })),
    ...work.assigned.map((w) => ({ key: `w-${w.id}`, kind: "VORGANG" as const, title: w.title, context: w.accountName ?? "", due: w.dueDate, priority: (w.priority === "HOCH" ? "HOCH" : "NORMAL") as TimelineTask["priority"], href: `/aufgaben/${w.id}` })),
    ...checkins.map((c) => ({ key: `c-${c.id}`, kind: "CHECKIN" as const, title: `Check-in ${c.side === "KUNDE" ? "Kunde" : "Freelancer"}: ${c.personName}`, context: c.accountName, due: c.dueDate, priority: "NORMAL" as const, href: `/einsaetze/${c.engagementId}#checkins` })),
    ...myRenewals.filter((r) => r.mode === "ANSTOSSEN").map((r) => ({ key: `r-${r.decisionId}`, kind: "VERLAENGERUNG" as const, title: `Verlängerung: ${r.person}`, context: r.accountName, due: r.currentEnd ? (plus(56) >= r.currentEnd ? today : new Date(Date.parse(`${r.currentEnd}T00:00:00Z`) - 56 * 86400000).toISOString().slice(0, 10)) : today, priority: (r.daysToEnd !== null && r.daysToEnd <= 28 ? "HOCH" : "NORMAL") as TimelineTask["priority"], href: `/einsaetze/${r.engagementId}#verlaengerung` })),
  ];
  const arbeitsliste =
    nDecide + nTasks + nSuggest === 0 ? (
      <section className="card text-sm" id="arbeitsliste">
        <strong>Keine persönlichen Aufgaben.</strong> <span className="muted">Für dich ist nichts zu entscheiden, nichts fällig und kein Vorschlag offen.</span>
      </section>
    ) : (
      <>
        {nDecide + nTasks > 0 ? (
          <ToDoSummary
            today={today}
            counts={load.parts}
            next={[...timelineTasks].sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999")).slice(0, 5)}
          />
        ) : null}
        {nSuggest > 0 ? <Vorschlaege suggestions={suggestions} hints={hints} userNames={userNames} users={users} back={back} aiEnabled={ai.enabled} status={eingangStatus || null} /> : null}
        {[nDecide ? null : "nichts zu entscheiden", nTasks ? null : "nichts fällig", nSuggest ? null : "keine offenen KI-Vorschläge"].filter(Boolean).length > 0 && (
          <p className="muted text-sm">Außerdem: {[nDecide ? null : "nichts zu entscheiden", nTasks ? null : "nichts fällig", nSuggest ? null : "keine offenen KI-Vorschläge"].filter(Boolean).join(" · ")}.</p>
        )}
      </>
    );
  const readOnly = isReadOnlyActor(actor);
  // e50: Zeitleiste der eigenen Aufgaben (Wunsch der BDs) – ganz oben bei der Erfassung
  // e140: das Formular steht hinter einem Knopf – der Wochenplan zeigt zuerst, was ansteht
  const taskEntry = !readOnly && quickSetups.length > 0 && (
    <details className="mb-3" id="neue-aufgabe">
    <summary>Neue Aufgabe</summary>
    <form action={createActionAction} className="flex flex-wrap gap-2 items-end text-sm mt-2">
      <input type="hidden" name="back" value="/start#zeitleiste" />
      <input type="hidden" name="ownerUserId" value={actor.userId} />
      <div style={{ flex: "2 1 16rem" }}><label className="label" htmlFor="tlTitle">Neue Aufgabe</label><input id="tlTitle" name="title" className="input" required minLength={3} maxLength={300} placeholder="z. B. Profil an Frau Keller schicken" /></div>
      <div style={{ flex: "1 1 12rem" }}><label className="label" htmlFor="tlSetup">Kunde · Projekt</label><select id="tlSetup" name="setupId" className="select" required defaultValue={quickSetups.length === 1 ? quickSetups[0]!.id : ""}><option value="" disabled>Bitte wählen …</option>{quickSetups.map((q) => <option key={q.id} value={q.id}>{q.label}</option>)}</select></div>
      <div><label className="label" htmlFor="tlDue">Fällig</label><input id="tlDue" type="date" name="dueDate" className="input" required defaultValue={plus(7)} /></div>
      <div><label className="label" htmlFor="tlPrio">Priorität</label><select id="tlPrio" name="priority" className="select" defaultValue="NORMAL"><option value="HOCH">hoch</option><option value="NORMAL">normal</option><option value="NIEDRIG">niedrig</option></select></div>
      <PendingButton className="btn btn-small" busy="Speichere …">Eintragen</PendingButton>
    </form>
    </details>
  );
  // e50: Aufgaben je Rolle – Principal und GF schalten auf „Team“
  const teamAllowed = canSeeTeamTimeline(actor, hat);
  const scope: TimelineScope = teamAllowed && (params as { zl?: string }).zl === "team" ? "team" : "mine";
  const shownTasks = scope === "team" ? await teamTimeline(actor, hat) : timelineTasks;
  const scopeSwitch = teamAllowed ? (
    <Segmented label="Wessen Aufgaben" className="mb-2" items={[{ href: "/start#zeitleiste", label: "Meine", active: scope === "mine" }, { href: "/start?zl=team#zeitleiste", label: hat === "CEO" ? "Ganzes Team" : "Team meiner Kunden", active: scope === "team" }]} />
  ) : null;
  // e78: Fortschritt der Woche – eigene Aufgaben, die diese Woche erledigt wurden, gegen die noch offenen bis Sonntag
  const weekProgress = scope === "mine" ? await (async () => {
    const dd = new Date(`${today}T00:00:00Z`);
    const monday = new Date(dd.getTime() - ((dd.getUTCDay() + 6) % 7) * 86400000);
    const sunday = new Date(monday.getTime() + 6 * 86400000).toISOString().slice(0, 10);
    const { db: dbp, schema: sp2 } = await import("@/db/client");
    const { and: andp, eq: eqp, gte: gtep } = await import("drizzle-orm");
    const done = (await dbp.query.actions.findMany({ where: andp(eqp(sp2.actions.ownerUserId, actor.userId), eqp(sp2.actions.status, "ERLEDIGT"), gtep(sp2.actions.updatedAt, monday)), columns: { id: true } })).length;
    const openThisWeek = shownTasks.filter((x) => x.due && x.due <= sunday).length;
    // e81: was diese Woche geschafft wurde – Check-ins, die ich geführt habe, und Beauftragungen, die ich bestätigt habe
    const checkinsDone = (await dbp.query.checkins.findMany({ where: andp(eqp(sp2.checkins.ownerUserId, actor.userId), eqp(sp2.checkins.status, "ERLEDIGT"), gtep(sp2.checkins.heldAt, monday)), columns: { id: true } })).length;
    const orders = (await dbp.query.orderCases.findMany({ where: andp(eqp(sp2.orderCases.workspaceId, actor.workspaceId), eqp(sp2.orderCases.status, "BEAUFTRAGT"), gtep(sp2.orderCases.updatedAt, monday)), columns: { id: true, createdBy: true, opportunityId: true } }));
    const myOpps = orders.length ? new Set((await dbp.query.opportunities.findMany({ where: eqp(sp2.opportunities.ownerUserId, actor.userId), columns: { id: true } })).map((o) => o.id)) : new Set<string>();
    const won = orders.filter((o) => o.createdBy === actor.userId || (o.opportunityId && myOpps.has(o.opportunityId))).length;
    return { done, total: done + openThisWeek, checkinsDone, won };
  })().catch(() => null) : null;
  const wins = weekProgress && weekProgress.done + weekProgress.checkinsDone + weekProgress.won > 0 ? (
    <section className="wins" aria-label="Diese Woche geschafft">
      <span className="wins-title">Diese Woche geschafft</span>
      {weekProgress.won > 0 && <span><strong>{weekProgress.won}</strong> {weekProgress.won === 1 ? "Beauftragung" : "Beauftragungen"}</span>}
      {weekProgress.done > 0 && <span><strong>{weekProgress.done}</strong> {weekProgress.done === 1 ? "Aufgabe erledigt" : "Aufgaben erledigt"}</span>}
      {weekProgress.checkinsDone > 0 && <span><strong>{weekProgress.checkinsDone}</strong> {weekProgress.checkinsDone === 1 ? "Check-in geführt" : "Check-ins geführt"}</span>}
      {weekProgress.total > 0 && weekProgress.done >= weekProgress.total && <span className="wins-title">· Wochenplan geschafft</span>}
    </section>
  ) : null;
  const timeline = !readOnly && hasAnyContentRole(actor) && <TaskTimeline canAdd={scope === "mine" && !!taskEntry} progress={weekProgress} tasks={shownTasks} today={today} title={scope === "team" ? (hat === "CEO" ? "Aufgaben im Team" : "Aufgaben an meinen Kunden") : undefined}>{scopeSwitch}{scope === "mine" ? taskEntry : null}</TaskTimeline>;

  if (!hat) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-semibold">Start</h1>
        <Feedback params={params} />
        {actor.roles.has("SALES_OPS") && <SalesOpsKpis actor={actor} />}
        {wins}
        <MyCredits actor={actor} />
        <AsksCard actor={actor} />
        {timeline}
        {arbeitsliste}
        {actor.roles.has("SALES_OPS") ? (
          <SalesOpsStart actor={actor} />
        ) : (
          <section className="card empty-guide">
            <div style={{ flex: 1, minWidth: "16rem" }}><strong>Für dein Konto ist keine fachliche Rolle hinterlegt.</strong><span className="muted text-sm">{actor.roles.has("ADMIN") ? "Als Betriebsverwaltung pflegst du Zugänge, Rollen, Fristen und Einstellungen – Kundeninhalte siehst du nicht." : "Bitte an die Betriebsverwaltung wenden."}</span></div>
            {actor.roles.has("ADMIN") && <Link href="/verwaltung" className="btn">Zur Verwaltung</Link>}
          </section>
        )}
      </div>
    );
  }
  const overdueMine = timelineTasks.filter((t) => t.due && t.due < today).length;
  const leads = await (await import("@/modules/teamlead/service")).ledTeams(actor, { own: true }).catch(() => []);
  const backoffice = await (await import("@/modules/conversion/profile")).isBackoffice(actor).catch(() => false);
  const props = { actor, today, overdueMine, teamRenewals, readOnly };
  // e133: fehlende eigene Timesheets des Abrechnungsmonats stehen jetzt auch hier (bisher nur unter „Timesheet hochladen“)
  const tsMod = await import("@/modules/timesheets/service");
  const myTs = (await tsMod.isConsultant(actor).catch(() => false)) ? await tsMod.myTimesheets(actor).catch(() => null) : null;
  const tsMissing = myTs ? myTs.items.filter((i) => !i.ts) : [];
  const tsLate = !!myTs && today > myTs.due;
  // e133: direkter Einstieg zur vorhandenen Erfassung im Projekt
  const { db: dbs, schema: ss } = await import("@/db/client");
  const { eq: eqs, inArray: inAs, and: ands } = await import("drizzle-orm");
  const memberOf = readOnly ? [] : await dbs.query.setupMemberships.findMany({ where: eqs(ss.setupMemberships.userId, actor.userId), columns: { setupId: true } });
  const obsSetups = memberOf.length ? (await dbs.query.projectSetups.findMany({ where: ands(eqs(ss.projectSetups.workspaceId, actor.workspaceId), inAs(ss.projectSetups.id, memberOf.map((m) => m.setupId))), columns: { id: true, name: true } })).sort((a, b) => a.name.localeCompare(b.name, "de")) : [];
  // e186: Beraterinnen und Berater (Kontaktpate, BD) beginnen mit ihren vier Aufgaben und ihrem Kalender
  const consultantView = !readOnly && (views[0] === "ANKER" || views[0] === "BD");
  const calParam = (params as { kal?: string }).kal;
  const calMonth = calParam && /^\d{4}-(0[1-9]|1[0-2])$/.test(calParam) ? calParam : today.slice(0, 7);
  const home = consultantView ? await (await import("@/modules/overview/consultant")).consultantHome(actor, today).catch((e) => { console.error("Berater-Einstieg", (e as Error).message); return null; }) : null;
  const firstName = actor.displayName.replace(/\(.*?\)/g, "").trim().split(/\s+/)[0] ?? actor.displayName;
  // Kontaktpaten ohne offene Aufgaben: die Vertriebssicht (Wochenplan, Lage) bleibt vollständig erhalten, steht aber eingeklappt darunter
  const quietSales = !!home && views[0] === "ANKER" && nDecide + nTasks + nSuggest === 0;
  const roleAreas = views.map((v, i) => views.length === 1 ? (
        <RoleArea key={v} view={v} kpisShown={i === 0} {...props} />
      ) : (
        <details key={v} className="role-area" open={i === 0}>
          <summary><span className="role-area-title">Als {viewLabel[v]}</span><span className="muted text-sm"> · {AREA_HINT[v]}</span></summary>
          <div className="space-y-6 mt-4"><RoleArea view={v} kpisShown={i === 0} {...props} /></div>
        </details>
      ));
  return (
    <div className="space-y-6">
      {home && <ConsultantHome h={home} firstName={firstName} today={today} calMonth={calMonth}><AsksCard actor={actor} /></ConsultantHome>}
      <div className="flex flex-wrap items-center gap-3">
        {home ? <h2 className="start-section" style={{ margin: 0 }}>Deine Kunden und Aufgaben</h2> : <h1 className="text-2xl font-semibold">Start</h1>}
        {obsSetups.length === 1 && <Link href={`/setups/${obsSetups[0]!.id}?reiter=wissen&neu=beobachtung#beobachtung`} className="btn btn-secondary btn-small ml-auto">+ Beobachtung melden</Link>}
        {obsSetups.length > 1 && (
          <details className="nav-more ml-auto" data-inline>
            <summary className="btn btn-secondary btn-small">+ Beobachtung melden</summary>
            <div className="nav-more-menu" style={{ left: "auto", right: 0 }}>{obsSetups.slice(0, 12).map((s) => <Link key={s.id} href={`/setups/${s.id}?reiter=wissen&neu=beobachtung#beobachtung`}>{s.name}</Link>)}</div>
          </details>
        )}
      </div>
      <Feedback params={params} />
      {!home && tsMissing.length > 0 && myTs && (
        <section className="card due-card" aria-label="Für dich fällig">
          <div className="eyebrow">Für dich fällig</div>
          {tsMissing.map((i) => (
            <div key={i.engagement.id} className="due-row">
              <div><strong>Timesheet {tsMod.monthLabel(myTs.month)}</strong> · {i.engagement.accountName}<div className="muted text-xs">{tsLate ? `war fällig am ${myTs.due.split("-").reverse().join(".")}` : `fällig bis ${myTs.due.split("-").reverse().join(".")}`}</div></div>
              <span className={tsLate ? "status status-warn" : "status"}>{tsLate ? "überfällig" : "offen"}</span>
              <Link href="/timesheets" className="btn btn-small">Jetzt hochladen</Link>
            </div>
          ))}
        </section>
      )}
      <SosBanner sos={openSos} />
      {wins}
      {!home && <MyCredits actor={actor} />}
      {!home && <AsksCard actor={actor} />}
      <DriftNotice actor={actor} />
      {/* e140: ein Raster für alle – oben die Kennzahlen der Rolle in einer Leiste, dann Erledigen, dann die Lage */}
      {views[0] === "CEO" && hasRole(actor, "CEO") && <CeoKpiStrip actor={actor} />}
      {views[0] === "SALES_OPS" && <SalesOpsKpis actor={actor} />}
      {/* e132: Teamleitungen sehen ihr Team zuerst – dieselben Angaben, nur weiter oben */}
      {leads.length > 0 && <TeamLeadArea actor={actor} />}
      {!readOnly && <TeamInbox items={work.queue} back="/start#zu-uebernehmen" />}
      {!readOnly && !(tsMissing.length > 0 && nDecide + nTasks + nSuggest === 0) && !(work.queue.length > 0 && nDecide + nTasks + nSuggest === 0) ? arbeitsliste : null}
      {!quietSales && timeline}
      {work.myTeams.length > 0 && !(quietSales && work.queue.length === 0) && (
        <p className="flex flex-wrap gap-2 text-sm">{work.myTeams.map((t) => <Link key={t.id} href={`/team/${t.id}`} className="chip"><strong>{work.queue.filter((q) => q.teamId === t.id).length}</strong> im Eingang {t.name}</Link>)}</p>
      )}
      {backoffice && <BackofficeArea actor={actor} />}
      {quietSales ? (
        <details className="role-area role-area-quiet">
          <summary><span className="role-area-title">Wochenplan und Lage deiner Kunden</span><span className="muted text-sm"> · Aufgabenplan, Chancen, Einsätze, Health-Check – gerade ist nichts offen</span></summary>
          <div className="space-y-6 mt-4">
            {work.myTeams.length > 0 && work.queue.length === 0 && <p className="flex flex-wrap gap-2 text-sm">{work.myTeams.map((t) => <Link key={t.id} href={`/team/${t.id}`} className="chip"><strong>0</strong> im Eingang {t.name}</Link>)}</p>}
            {timeline}{roleAreas}
          </div>
        </details>
      ) : (
        <>
          {roleAreas.length > 0 && <h2 className="start-section">Lage</h2>}
          {roleAreas}
        </>
      )}
      <LevelOverviewCard actor={actor} />
    </div>
  );
}

/** e170: Interne Berater und ihre Ratecard-Einordnung – für Geschäftsführung und Sales Operations (ohne Satz/h und Zielgehalt). */
async function LevelOverviewCard({ actor }: { actor: Actor }) {
  const { canSeeLevelOverview, levelOverview } = await import("@/modules/ratecard/service");
  if (!canSeeLevelOverview(actor)) return null;
  const o = await levelOverview(actor).catch(() => null);
  if (!o) return null;
  const eur = (n: number | null) => (n == null ? "–" : `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 }).format(n)} €`);
  const ceo = hasRole(actor, "CEO");
  return (
    <section className="card" id="ratecard-level" aria-label="Interne Berater und Ratecard-Level">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">Interne Berater · Ratecard-Level</h2>
        <span className="muted text-sm">{o.rows.length} {o.rows.length === 1 ? "Person" : "Personen"}{o.withoutLevel ? ` · ${o.withoutLevel} ohne Level` : ""}</span>
        <Link href="/ratecard" className="ml-auto text-sm">{ceo ? "Ratecard und Level pflegen" : "Ratecard öffnen"}</Link>
      </div>
      {o.rows.length === 0 ? (
        <p className="muted mt-2 text-sm">Noch keine internen Berater in einem Team und noch kein Level vergeben.</p>
      ) : (
        <>
          <p className="mt-2 flex flex-wrap gap-2 text-sm">
            {o.byLevel.filter((l) => l.count > 0).map((l) => <span key={l.code} className="chip"><strong>{l.count}</strong> Level {l.code} · {l.title}</span>)}
            {o.withoutLevel > 0 && <span className="chip" data-tone="warn"><strong>{o.withoutLevel}</strong> ohne Level</span>}
          </p>
          <details className="mt-3" open={o.rows.length <= 12}>
            <summary className="cursor-pointer text-sm">Alle Personen mit Level, Stufe und Ratecard-Tagessatz</summary>
            <div className="mt-2 overflow-x-auto">
              <table className="list text-sm">
                <thead><tr><th>Person</th><th>Team</th><th>Level</th><th>Stufe</th><th style={{ textAlign: "right" }}>Ratecard / Tag</th></tr></thead>
                <tbody>
                  {o.rows.map((r) => (
                    <tr key={r.userId}>
                      <td>{r.name}{r.lead && <span className="muted"> · Teamleitung</span>}</td>
                      <td>{r.teams.join(", ") || "–"}</td>
                      <td>{r.level ? <strong>{r.level.code}</strong> : <span className="muted">ohne Level</span>}</td>
                      <td>{r.level?.title ?? "–"}</td>
                      <td style={{ textAlign: "right" }}>{r.level ? eur(r.level.dayRate) : "–"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          <p className="muted mt-2 text-xs">Das Level vergibt die Teamleitung für ihr Team bzw. die Geschäftsführung. Hier steht nur die Einordnung – kein Satz/h und kein Zielgehalt.</p>
        </>
      )}
    </section>
  );
}

const ORDER: DashboardView[] = ["CEO", "PRINCIPAL", "BD", "SALES_OPS", "ANKER", "COACH"];
const AREA_HINT: Record<DashboardView, string> = {
  CEO: "Kennzahlen, Ausblick, Auslaufendes, Bestandskunden, Pipeline, Team",
  PRINCIPAL: "Kunden deiner BDs, Ziele, Kundenrunde",
  BD: "deine Kunden, Chancen, Performance",
  SALES_OPS: "Verlängerungen, Unterlagen, Übergaben",
  ANKER: "Kunden, an denen du Kontaktpate bist",
  COACH: "lesender Zugang",
};


type AreaProps = { actor: Actor; today: string; overdueMine: number; teamRenewals: Awaited<ReturnType<typeof listRenewalCards>>; readOnly: boolean };

async function RoleArea(p: AreaProps & { view: DashboardView; kpisShown?: boolean }) {
  if (p.view === "CEO" && hasRole(p.actor, "CEO")) return <CeoArea actor={p.actor} />;
  if (p.view === "SALES_OPS") return <>{!p.kpisShown && <SalesOpsKpis actor={p.actor} />}<SalesOpsStart actor={p.actor} /></>;
  return <GeneralArea {...p} />;
}

/** e94: Bereich „Mein Team“ für Teamleitungen – Fakten, keine Bewertungen; Details unter /mein-team. */
async function TeamLeadArea({ actor }: { actor: Actor }) {
  const { ledTeams, teamFacts } = await import("@/modules/teamlead/service");
  const teams = await ledTeams(actor, { own: true });
  if (!teams.length) return null;
  const facts = await Promise.all(teams.map((t) => teamFacts(actor, t.id).catch(() => null)));
  return (
    <section className="card" aria-label="Mein Team">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">Mein Team</h2>
        <Link href="/mein-team" className="text-sm ml-auto">Alle Fakten je Person</Link>
      </div>
      {facts.filter((f): f is NonNullable<typeof f> => !!f).map((f) => (
        <div key={f.team.id} className="mt-3">
          <Link href={`/mein-team?team=${f.team.id}`} className="font-medium text-sm">{f.team.name}</Link>
          <div className="kpi-row mt-2">
            <Link href={`/mein-team?team=${f.team.id}`} className="kpi kpi-compact"><div className="kpi-value">{f.summary.members}</div><div className="kpi-label">Mitglieder</div></Link>
            <Link href={`/mein-team?team=${f.team.id}`} className="kpi kpi-compact"><div className="kpi-value">{f.summary.inEngagement}</div><div className="kpi-label">im Einsatz</div></Link>
            {f.summary.withoutEngagement > 0 && <Link href={`/mein-team?team=${f.team.id}`} className="kpi kpi-compact"><div className="kpi-value">{f.summary.withoutEngagement}</div><div className="kpi-label">ohne Einsatz</div></Link>}
            {f.summary.endingSoon > 0 && <Link href={`/mein-team?team=${f.team.id}`} className="kpi kpi-compact kpi-warn"><div className="kpi-value tone-warn">{f.summary.endingSoon}</div><div className="kpi-label">{f.summary.endingSoon === 1 ? "Einsatz endet" : "Einsätze enden"} in 8 Wochen</div></Link>}
            {f.summary.timesheetsMissing > 0 && <Link href={`/mein-team?team=${f.team.id}`} className="kpi kpi-compact kpi-warn"><div className="kpi-value tone-warn">{f.summary.timesheetsMissing}</div><div className="kpi-label">Timesheets fehlen</div></Link>}
          </div>
        </div>
      ))}
    </section>
  );
}

/** e94: Bereich Backoffice – Stand der Timesheets des Vormonats und offene Übergaben. */
async function BackofficeArea({ actor }: { actor: Actor }) {
  const { board, monthLabel, previousMonth } = await import("@/modules/timesheets/service");
  const b = await board(actor, previousMonth()).catch(() => null);
  if (!b) return null;
  return (
    <section className="card" aria-label="Backoffice">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">Backoffice · Timesheets {monthLabel(b.month)}</h2>
        <Link href="/abrechnung" className="text-sm ml-auto">Zur Monatstafel</Link>
      </div>
      <div className="flex flex-wrap gap-2 mt-2 text-sm">
        <Link href="/abrechnung?filter=fehlt" className="chip"><strong>{b.counts.missing}</strong> fehlen</Link>
        <Link href="/abrechnung?filter=pruefen" className="chip"><strong>{b.counts.toConfirm + b.counts.clarify}</strong> zu bestätigen</Link>
        <Link href="/abrechnung?filter=abrechnen" className="chip"><strong>{b.counts.billable}</strong> abzurechnen</Link>
        <span className="chip"><strong>{b.counts.billed}</strong> erledigt</span>
        <Link href="/gleichlauf" className="chip">Nicht im Gleichlauf</Link>
      </div>
    </section>
  );
}

const gfOverview = cache((actor: Actor) => buildGfOverview(actor));
async function CeoKpiStrip({ actor }: { actor: Actor }) {
  return <GfKpis o={await gfOverview(actor)} />;
}

async function CeoArea({ actor }: { actor: Actor }) {
  const o = await gfOverview(actor);
  return (
    <>
      <GfOutlook o={o} saveAction={saveTargetsAction} />
      <DetailTabsBar label="Übersichten" initial="laeuft-aus" tabs={[{ key: "laeuft-aus", label: "Läuft aus", count: o.expiring.length }, { key: "kunden", label: "Bestandskunden", count: o.customers.length }, { key: "pipeline", label: "Pipeline", count: o.pipeline.length }, { key: "team", label: "Team" }, { key: "koepfe", label: "Köpfe-Verlauf" }]} />
      <TabPanel tab="laeuft-aus" initial="laeuft-aus"><GfExpiring o={o} /></TabPanel>
      <TabPanel tab="kunden" initial="laeuft-aus"><GfCustomers o={o} /></TabPanel>
      <TabPanel tab="pipeline" initial="laeuft-aus"><GfPipeline o={o} /></TabPanel>
      <TabPanel tab="team" initial="laeuft-aus"><GfTeam o={o} /></TabPanel>
      <TabPanel tab="koepfe" initial="laeuft-aus"><GfHeadsTrend o={o} /></TabPanel>
    </>
  );
}

async function GeneralArea({ actor, view, today, overdueMine, teamRenewals, readOnly }: AreaProps & { view: DashboardView }) {
  const d = await buildDashboard(actor, view);
  if (!d) return null;
  const focus = await getFocus(actor.workspaceId);
  const fl = focus.freelancerLever ? await freelancerStats(actor, d.accounts.map((c) => c.accountId)) : null;
  const healthAll = await computeHealthFor(d.accounts.map((c) => ({ id: c.accountId, name: c.accountName })));
  // Unübersehbar: Kunden, bei denen Angaben fehlen – zuerst die mit den meisten Einsätzen
  const healthGaps = healthAll.filter((h) => h.questions.length > 0).sort((a, b) => b.engagements.length - a.engagements.length || a.coverage - b.coverage);
  const renewals = await listRenewals(d.accounts.map((c) => c.accountId));
  const healthBy = new Map(healthAll.map((h) => [h.accountId, h]));
  const chanceCounts = await countChancesByStatus(d.accounts.map((c) => c.accountId));
  // Principal/GF-Hut: erst „Bei deinen BDs im Blick“, dann die persönliche Arbeitsliste
  const leader = d.view === "PRINCIPAL" || d.view === "CEO";
  // e86: Start zählt Kunden mit Projekt, die Kundenliste alle sichtbaren – die Kachel nennt beide Zahlen
  const visibleAccounts = d.view === "BD" ? 0 : (await listVisibleAccounts(actor)).filter((a) => a.status !== "ARCHIVED").length;
  const round = d.view === "CEO" || d.view === "PRINCIPAL" ? await roundTeaser(actor).catch(() => null) : null;
  const principalsQ = d.view === "CEO" ? await buildPrincipalOverview(actor).catch(() => null) : null;
  const mine = d.view === "PRINCIPAL" ? await myPrincipalSummary(actor).catch(() => null) : null;
  const atRisk = healthAll.filter((h) => h.level === "GEFAEHRDET").sort((a, b) => (a.score ?? 0) - (b.score ?? 0));
  const quiet = d.accounts.filter((c) => c.daysSinceActivity > 14).sort((a, b) => b.daysSinceActivity - a.daysSinceActivity);
  const kindLabel: Record<string, string> = { AKTION: "Aufgabe", UEBERGABE: "Übergabe", VORSCHLAG: "Vorschlag", UNTERSTUETZUNG: "Unterstützung", REVIEW: "Weekly", FRAGE: "Frage" };

  // e64: dieselbe Zählung wie „Einsätze › enden in 8 Wochen“ (laufende Einsätze, nicht nur bestätigte Aufträge)
  const in56 = new Date(Date.parse(`${today}T00:00:00Z`) + 56 * 86400000).toISOString().slice(0, 10);
  const endingSoon = new Set(healthAll.flatMap((h) => h.engagements.filter((x) => x.plannedEnd && x.plannedEnd >= today && x.plannedEnd <= in56).map((x) => x.engagementId ?? x.orderId))).size;
  // e79: persönliche Kennzahlen mit Trend und „Köpfe im Einsatz“ auch für BD und Principal (eigene Kunden)
  const openChances = Object.entries(chanceCounts).filter(([k]) => chance.offen({ status: k })).reduce((a, [, b]) => a + b, 0);
  const personal = d.view === "BD" || d.view === "PRINCIPAL" ? await (async () => {
    const { db: dbt, schema: st } = await import("@/db/client");
    const { and: andt, inArray: inA, notInArray: notIn } = await import("drizzle-orm");
    const { recordPersonal, personalBaseline, headsTrendOf } = await import("@/modules/overview/trend");
    const ids = d.accounts.map((c) => c.accountId);
    const rows = ids.length ? await dbt.query.engagements.findMany({ where: andt(inA(st.engagements.accountId, ids), notIn(st.engagements.status, ["ABGEBROCHEN", "VORBEREITUNG"])), columns: { id: true, freelancerId: true, internalUserId: true, plannedStart: true, actualStart: true, plannedEnd: true, actualEnd: true } }) : [];
    const headsTrend = headsTrendOf(rows, today);
    const now = { kunden: d.accounts.length, chancen: openChances, enden: endingSoon, health: healthGaps.length, ueberfaellig: overdueMine, koepfe: headsTrend[12]?.value ?? 0 };
    await recordPersonal(actor.workspaceId, today, actor.userId, d.view, now).catch(() => null);
    const base = await personalBaseline(actor.workspaceId, today, actor.userId, d.view).catch(() => null);
    return { headsTrend, base, since: base ? base.day.split("-").reverse().slice(0, 2).join(".") + "." : "" };
  })().catch(() => null) : null;
  const pt = (key: string, nowVal: number, goodUp: boolean) => (personal?.base ? <Trend now={nowVal} base={personal.base.values[key]} since={personal.since} goodUp={goodUp} /> : null);
  const headsTrendCard = personal && personal.headsTrend.some((x) => x.value > 0) && <GfHeadsTrend o={personal} title={d.view === "BD" ? "Köpfe im Einsatz bei meinen Kunden – Verlauf und Ausblick" : "Köpfe im Einsatz bei den Kunden meiner BDs – Verlauf und Ausblick"} />;
  return (
    <div className="space-y-6">
      {d.view === "SALES_OPS" ? <SalesOpsKpis actor={actor} /> : (
        <div>
        {d.view === "ANKER" && <h2 className="eyebrow" style={{ marginBottom: ".5rem" }}>Meine Kunden als Kontaktpate</h2>}
        <KpiRow>
          {personal && <KpiTile value={personal.headsTrend[12]?.value ?? 0} label={<>Köpfe im Einsatz{pt("koepfe", personal.headsTrend[12]?.value ?? 0, true)}</>} href="#koepfe" />}
          <KpiTile value={d.accounts.length} label={<>{d.view === "BD" ? "meine Kunden" : visibleAccounts > d.accounts.length ? `Kunden mit Projekt · ${visibleAccounts} in der Kundenliste` : "Kunden im Blick"}{pt("kunden", d.accounts.length, true)}</>} href="/kunden" />
          <KpiTile value={openChances} label={<>offene Chancen{pt("chancen", openChances, true)}</>} href="/chancen" />
          <KpiTile value={endingSoon} label={<>{d.view === "ANKER" ? "Einsätze bei meinen Kunden enden in 8 Wochen" : "Einsätze enden in 8 Wochen"}{pt("enden", endingSoon, false)}</>} href="/einsaetze?f=enden_8w" tone={endingSoon ? "warn" : null} />
          <KpiTile value={healthGaps.length} label={<>Kunden mit fehlenden Health-Angaben{pt("health", healthGaps.length, false)}</>} href="#uebersicht-health" tone={healthGaps.length ? "warn" : null} />
          <KpiTile value={overdueMine} label={<>meine überfälligen Aufgaben und Check-ins{pt("ueberfaellig", overdueMine, false)}</>} href="#zeitleiste" tone={overdueMine ? "danger" : null} />
        </KpiRow>
        </div>
      )}
      {!leader && headsTrendCard}
      {readOnly ? (
        <section className="card text-sm">
          <strong>Coach-Zugang (nur lesen).</strong> Zum Durchgehen: <Link href="/meine-bds">Kunden nach BD</Link> (Kunden je BD mit Stand) · <Link href="/kunden">Kunden</Link> · <Link href="/einsaetze">Einsätze</Link>. Unten die Übersichten zum Aufklappen. Änderungen sind in diesem Zugang nicht möglich.
        </section>
      ) : (
        <>
          {view === "COACH" && (isCoach(actor) || [...actor.accountRoles.values()].some((r) => r.has("COACH"))) && (
            <section className="card text-sm">
              <strong>Coach-Zugang.</strong> Echte Kunden siehst du nur lesend; in deinem Testkunden darfst du alles ausprobieren. Zum Durchgehen: <Link href="/meine-bds">Kunden nach BD</Link> · <Link href="/kunden">Kunden</Link> · <Link href="/einsaetze">Einsätze</Link>.
            </section>
          )}

        </>
      )}
      {(d.view === "PRINCIPAL" || d.view === "CEO") && (
        <section className="card" id="im-blick" aria-label="Bei deinen BDs im Blick">
          <div className="flex flex-wrap items-baseline gap-3">
            <h2 className="font-semibold">Bei deinen BDs im Blick</h2>
            <span className="ml-auto flex flex-wrap gap-4 text-sm">{(actor.roles.has("CEO") || actor.roles.has("PRINCIPAL")) && <Link href="/entwicklung">Vorschläge der KI für deine BDs</Link>}{canBrowsePortfolio(actor) && <Link href="/meine-bds">Kunden je BD durchgehen</Link>}</span>
          </div>
          {teamRenewals.length + atRisk.length + quiet.length === 0 ? (<p className="empty">Keine offenen Verlängerungen bei den BDs, kein gefährdeter Kunde, überall Bewegung in den letzten 14 Tagen.</p>
          ) : (
            <div className="grid md:grid-cols-3 gap-4 mt-2 text-sm">
              <div>
                <div className="font-medium mb-1">Verlängerungen offen ({teamRenewals.length}{teamRenewals.length ? `: ${teamRenewals.filter((c) => c.mode !== "ENTSCHEIDEN").length} anzustoßen, ${teamRenewals.filter((c) => c.mode === "ENTSCHEIDEN").length} zu entscheiden` : ""}) <span className="muted text-xs font-normal">– alle offenen, auch mit Ende nach den 8 Wochen</span></div>
                {teamRenewals.length === 0 ? <p className="muted">Keine.</p> : (
                  <ul className="space-y-1">
                    {teamRenewals.slice(0, 5).map((c) => (
                      <li key={c.decisionId}>
                        <Link href={`/einsaetze/${c.engagementId}#verlaengerung`}>{c.person} · {c.accountName}</Link>
                        <span className="muted"> · {c.mode === "ENTSCHEIDEN" ? "zu entscheiden" : "anzustoßen"}{c.bdName ? ` von ${c.bdName}` : ""}{c.daysToEnd !== null ? ` · Ende in ${c.daysToEnd} T.` : ""}</span>
                      </li>
                    ))}
                    {teamRenewals.length > 5 && <li className="muted">… und {teamRenewals.length - 5} weitere</li>}
                  </ul>
                )}
              </div>
              <div>
                <div className="font-medium mb-1">Gefährdete Kunden ({atRisk.length})</div>
                {atRisk.length === 0 ? <p className="muted">Keiner.</p> : (
                  <ul className="space-y-1">
                    {atRisk.slice(0, 5).map((h) => (
                      <li key={h.accountId} className="flex flex-wrap gap-2 items-center"><Link href={`/kunden/${h.accountId}/health`}>{h.accountName}</Link><HealthBadge score={h.score} level={h.level} coverage={h.coverage} /></li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <div className="font-medium mb-1">Seit über 14 Tagen nichts dokumentiert ({quiet.length})</div>
                {quiet.length === 0 ? <p className="muted">Überall Bewegung.</p> : (
                  <ul className="space-y-1">
                    {quiet.slice(0, 5).map((c) => (
                      <li key={c.accountId}><Link href={`/kunden/${c.accountId}`}>{c.accountName}</Link><span className="muted"> · {c.responsibleBdName ? `BD ${c.responsibleBdName}` : "BD offen"} · {agoLabel(c.daysSinceActivity)}</span></li>
                    ))}
                    {quiet.length > 5 && <li className="muted">… und {quiet.length - 5} weitere</li>}
                  </ul>
                )}
              </div>
            </div>
          )}
        </section>
      )}
      {/* e86: bei Principal und Geschäftsführung steht „Bei deinen BDs im Blick“ vor dem Diagramm */}
      {leader && headsTrendCard}
      {round && round.accounts + (round.radar ?? 0) > 0 && (
        <section className="card flex flex-wrap items-center gap-4 text-sm" aria-label="Kundenrunde">
          <strong>Kundenrunde</strong>
          <span>{round.accounts} Bestandskunden</span>
          {round.red > 0 && <span style={{ color: "var(--danger)", fontWeight: 600 }}>{round.red} rot</span>}
          {round.yellow > 0 && <span style={{ color: "#b7791f", fontWeight: 600 }}>{round.yellow} gelb</span>}
          <span className={round.prepared < round.accounts ? undefined : "muted"}>{round.prepared < round.accounts ? `${round.accounts - round.prepared} noch vorzubereiten` : "alle vorbereitet"}</span>
          <span className="muted">{round.lastRound ? `letzte Runde ${fmtDate(round.lastRound.heldOn)}` : "noch keine Runde"}</span>
          <Link href="/kundenrunde" className="btn btn-small ml-auto">{d.view === "CEO" ? "Zur Kundenrunde" : "Vorbereiten"}</Link>
        </section>
      )}
      {d.view === "CEO" && principalsQ && (
        <section className="card" id="ziele" aria-label="Principals im Quartal">
          <div className="flex flex-wrap items-baseline gap-3">
            <h2 className="font-semibold">Kundenverantwortliche {principalsQ.quarter.label}</h2>
            <span className="muted text-xs">Köpfe · Neukunden · Verlängerungsquote gegen Ziel</span>
            <Link href="/meine-principals" className="text-sm ml-auto">Kundenverantwortliche</Link>
          </div>
          {principalsQ.rows.length === 0 ? <p className="empty">Noch keine Principals zugeordnet.</p> : (
            <div className="table-wrap"><table className="list text-sm mt-1">
              <tbody>
                {principalsQ.rows.map((r) => (
                  <tr key={r.principal.userId}>
                    <td><Link href={`/meine-principals/${r.principal.userId}`}><strong>{r.principal.name}</strong></Link></td>
                    <td><TargetProgress actual={r.actuals.ref ? r.actuals.headsTotal : null} target={r.targets.headsTotal} /></td>
                    <td><TargetProgress actual={r.actuals.ref ? r.actuals.newCustomers.length : null} target={r.targets.newCustomers} /></td>
                    <td><TargetProgress actual={r.actuals.renewals.quote} target={r.targets.renewalQuote} unit=" %" /></td>
                    <td className="text-xs">{r.overdueAgreements ? <span style={{ color: "var(--danger)", fontWeight: 600 }}>{pl(r.overdueAgreements, "Vereinbarung", "Vereinbarungen")} überfällig</span> : r.openAgreements ? `${pl(r.openAgreements, "Vereinbarung", "Vereinbarungen")} offen` : null}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
          {d.goals.length > 0 && <p className="muted text-xs mt-2">Weitere Ziele: <Link href="/ziele">{d.goals.length} unter Ziele & Portfolio</Link></p>}
        </section>
      )}
      {d.view === "PRINCIPAL" && mine && (
        <section className="card" id="meine-ziele" aria-label="Meine Ziele">
          <div className="flex flex-wrap items-baseline gap-3">
            <h2 className="font-semibold">Meine Ziele {mine.quarter.label}</h2>
            <Link href={`/meine-principals/${actor.userId}`} className="text-sm ml-auto">Details & Vereinbarungen</Link>
          </div>
          <div className="grid sm:grid-cols-4 gap-3 mt-2 text-sm">
            <div><div className="muted text-xs">Köpfe</div><TargetProgress actual={mine.actuals.ref ? mine.actuals.headsTotal : null} target={mine.targets.headsTotal} /></div>
            <div><div className="muted text-xs">Neukunden</div><TargetProgress actual={mine.actuals.ref ? mine.actuals.newCustomers.length : null} target={mine.targets.newCustomers} /></div>
            <div><div className="muted text-xs">Verlängerungsquote</div><TargetProgress actual={mine.actuals.renewals.quote} target={mine.targets.renewalQuote} unit=" %" /></div>
            <div><div className="muted text-xs">Vereinbarungen</div>{mine.openAgreements ? <span>{mine.openAgreements} offen{mine.overdueAgreements ? <span style={{ color: "var(--danger)", fontWeight: 600 }}> · {mine.overdueAgreements} überfällig</span> : null}</span> : <span className="muted">keine offen</span>}</div>
          </div>
        </section>
      )}

      {d.empty && <p className="card text-sm">{d.empty}</p>}
      {d.accounts.length > 0 && (
        <details className="card" open>
          <summary className="font-semibold" id="uebersicht-chancen">Chancen je Stufe ({openChances} offen{(chanceCounts["BEAUFTRAGT"] ?? 0) > 0 ? ` · ${chanceCounts["BEAUFTRAGT"]} beauftragt` : ""}{(chanceCounts["ZURUECKGESTELLT"] ?? 0) > 0 ? ` · ${chanceCounts["ZURUECKGESTELLT"]} zurückgestellt` : ""})</summary>
          <BarChart
            title="Chancen je Stufe"
            labelWidth={220}
            bars={[...CHANCE_STEPS, "ZURUECKGESTELLT"].map((s, i) => ({
              label: opportunityStatusLabel[s] ?? s,
              value: chanceCounts[s] ?? 0,
              color: s === "ZURUECKGESTELLT" ? CHART_COLORS.track : CHART_COLORS.sequential[Math.min(Math.floor((i / CHANCE_STEPS.length) * CHART_COLORS.sequential.length), CHART_COLORS.sequential.length - 1)],
              detail: "Chancen",
            }))}
          />
          <p className="text-sm mt-2 flex flex-wrap gap-x-4 gap-y-1">{[...CHANCE_STEPS, "ZURUECKGESTELLT"].filter((st) => (chanceCounts[st] ?? 0) > 0).map((st) => <Link key={st} href={drillHref({ sicht: d.view, stufe: st })}>{opportunityStatusLabel[st] ?? st}: {chanceCounts[st]}</Link>)}</p>
          <Hint>Jede Chance zählt mit ihrem eigenen Stand – ein Kunde mit drei Chancen erscheint dreimal. Sicht: {viewLabel[d.view]} – jede Rolle sieht nur ihren eigenen Zuordnungsbereich.</Hint>
        </details>
      )}

      {/* e68: alles Weitere eine Ebene tiefer – Start zeigt Kennzahlen, Zu erledigen, Wochenplan und Pipeline */}
      <details className="overview-more" id="uebersichten">
        <summary>
          <span className="font-semibold">Weitere Übersichten</span>
          <span className="muted text-sm"> · Health-Check, Verlängerungen, Ausbaupotenzial, Ideen, Performance und mehr · als {viewLabel[d.view]}: {pl(d.accounts.length, "Kunde", "Kunden")}</span>
        </summary>
        <div className="space-y-4 mt-3">

      {healthGaps.length > 0 && (
        <details className="card" aria-label="Health-Check: fehlende Angaben" id="uebersicht-health">
          <summary className="font-semibold" style={{ color: "var(--warn)" }}>Health-Check: Angaben fehlen bei {pl(healthGaps.length, "Kunde", "Kunden")}</summary>
          <Hint>Ohne diese Angaben ist der Health-Check unklar – und Verlängerungen werden nicht rechtzeitig angestoßen.</Hint>
          <ul className="space-y-2">
            {healthGaps.slice(0, 3).map((h) => (
              <li key={h.accountId} className="flex flex-wrap items-center gap-3 text-sm">
                <strong>{h.accountName}</strong>
                <HealthBadge score={h.score} level={h.level} coverage={h.coverage} />
                <span className="grow">{h.questions.slice(0, 2).map((q) => q.text).join(" · ")}</span>
                <Link href={`/kunden/${h.accountId}/health#interview`} className="btn btn-small">Interview starten</Link>
              </li>
            ))}
          </ul>
          {healthGaps.length > 3 && <p className="text-sm mt-2">… und {healthGaps.length - 3} weitere Kunden.</p>}
        </details>
      )}

      {renewals.length > 0 && (
        <details className="card">
          <summary className="font-semibold" id="uebersicht-auslaufend">Auslaufende Einsätze – nächste 8 Wochen ({renewals.length}){renewals.some((r) => r.escalate) ? <span style={{ color: "var(--danger)" }}> · {renewals.filter((r) => r.escalate).length} eskaliert</span> : null}</summary>
          <div className="table-wrap"><table className="list">
            <thead><tr><th>Person · Kunde</th><th>Einsatz</th><th>Ende</th><th>Verlängerung</th></tr></thead>
            <tbody>
              {renewals.map((r) => (
                <tr key={r.orderId}>
                  <td>{r.engagementId ? <Link href={`/einsaetze/${r.engagementId}`}><strong>{r.person ?? "?"}</strong></Link> : <strong>{r.person ?? "?"}</strong>} · {r.accountName}</td>
                  <td className="text-sm muted"><Link href={r.engagementId ? `/einsaetze/${r.engagementId}` : `/chancen/${r.opportunityId}`}>{r.title}</Link></td>
                  <td className="text-sm" style={{ fontVariantNumeric: "tabular-nums" }}>{fmtDate(r.plannedEnd)} (noch {r.daysToEnd} Tage)</td>
                  <td className="text-sm">
                    {r.escalate && <Status label="Eskalation: ohne Fortschritt" />} {r.decisionStatus ? `${renewalStatusLabel[r.decisionStatus] ?? r.decisionStatus}${r.decisionTo ? ` bis ${fmtDate(r.decisionTo)}` : ""}` : r.runStatus === "LAEUFT" ? `Vorgehen läuft – ${r.currentStep ?? "Schritt offen"}` : r.runStatus === "ABGESCHLOSSEN" ? "Vorgehen abgeschlossen" : "offen"}
                    {r.engagementId && (!r.decisionStatus || r.decisionStatus === "ZU_KLAEREN") && <> · <Link href={`/einsaetze/${r.engagementId}#verlaengerung`} className="btn btn-small btn-quiet">anstoßen</Link></>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
          <Hint>Stand aus der Einsatzakte. Eskalation: weniger als 4 Wochen bis zum Ende und noch nichts angestoßen.</Hint>
        </details>
      )}

      {fl && (
        <details className="card">
          <summary className="font-semibold">Ausbaupotenzial <span className="muted text-xs font-normal">– strategischer Fokus, 90 Tage · <Link href="/vorgehen#fokus">Was ist der Fokus?</Link></span></summary>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {[
              { v: fl.openFreelancerChances, l: "offene Freelancer-Chancen", href: drillHref({ sicht: d.view, art: "FREELANCER_EXPERTE", stufe: "offen" }) },
              { v: fl.newFreelancerChances90d, l: "neue Freelancer-Chancen (90 Tage)", href: drillHref({ sicht: d.view, art: "FREELANCER_EXPERTE", neu: "90" }) },
              { v: fl.presentedOffers90d, l: "vorgestellte Angebote/Profile (90 Tage)", href: drillHref({ sicht: d.view, art: "FREELANCER_EXPERTE", vorgestellt: "90" }) },
              { v: `${fl.accountsWithoutFreelancerChance} / ${fl.accountsTotal}`, l: "Kunden ohne Freelancer-Chance", href: drillHref({ sicht: d.view, ohne: "FREELANCER_EXPERTE" }) },
              { v: fl.openChecks, l: "offene Freelancer-Standardaufgaben", href: "/meine-arbeit" },
            ].map((t) => (
              <div key={t.l} className="p-3" style={{ background: "var(--surface-2)", borderRadius: 8 }}>
                <div className="text-2xl font-semibold" style={{ fontVariantNumeric: "tabular-nums" }}>{t.href ? <Link href={t.href}>{t.v}</Link> : t.v}</div>
                <div className="muted text-xs">{t.l}</div>
              </div>
            ))}
          </div>
          <Hint>Nur Zählungen aus dokumentierten Chancen und Angeboten der Art „Freelancer-Experte“ – keine Umsatz- oder Wahrscheinlichkeitswerte.</Hint>
        </details>
      )}

      <div className="space-y-4">
        <details className="card">
          <summary className="font-semibold">Diese Woche dran ({d.week.length})</summary>
          {d.week.length === 0 ? (<p className="empty">Nichts Fälliges bis Wochenende. Unten steht, wo der nächste große Schritt hängt.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {d.week.map((w, i) => (
                <li key={i} className="flex gap-2 items-baseline" style={w.overdue ? { color: "#a12b1e" } : w.today ? { fontWeight: 600 } : undefined}>
                  <span className="status shrink-0">{kindLabel[w.kind] ?? w.kind}</span>
                  <span>
                    <Link href={w.href}>{w.text}</Link>
                    {w.due && <span className="muted"> · {w.overdue ? "überfällig seit" : w.today ? "heute" : "fällig"} {w.today ? "" : w.due}</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </details>

        <details className="card space-y-4">
          <summary className="font-semibold">Kunden – wo der nächste große Schritt hängt ({d.accounts.length})</summary>
          {d.accounts.length === 0 && !d.empty && <p className="muted text-sm card">Keine aktiven Projekte im Bereich dieser Sicht.</p>}
          {d.accounts.slice(0, FOCUS).map((c) => (
            <article key={c.accountId} className="card">
              <div className="flex flex-wrap items-baseline gap-3">
                <h3 className="font-semibold text-lg"><Link href={`/kunden/${c.accountId}`}>{c.accountName}</Link></h3>
                {healthBy.get(c.accountId) && <HealthBadge score={healthBy.get(c.accountId)!.score} level={healthBy.get(c.accountId)!.level} coverage={healthBy.get(c.accountId)!.coverage} />}
                <span className="muted text-sm">{pl(c.chanceCount, "Chance", "Chancen")} · {pl(c.setups.length, "Projekt", "Projekte")}{c.responsibleBdName ? ` · BD ${c.responsibleBdName}` : " · BD offen"} · letzte Änderung {agoLabel(c.daysSinceActivity)}</span>
              </div>
              <p className="text-sm mt-2"><span className="muted">Wofür: </span>{c.chanceCount ? <strong>{c.purpose}</strong> : <span style={{ color: "#8a6d1f" }}>{c.purpose}</span>}</p>
              <p className="text-sm mt-1"><span className="muted">Nächster großer Schritt: </span>{c.nextStep}</p>
              <div className="grid sm:grid-cols-3 gap-4 mt-3 text-sm">
                <div>
                  <div className="font-medium mb-1">Blockiert</div>
                  {c.blockers.length === 0 ? <p className="muted">Nichts Dokumentiertes.</p> : <ul className="space-y-1">{c.blockers.map((b, i) => <li key={i} style={{ color: "#a12b1e" }}>{b}</li>)}</ul>}
                </div>
                <div>
                  <div className="font-medium mb-1">Was fehlt</div>
                  {c.missing.length === 0 ? <p className="muted">Grundlagen vollständig.</p> : <ul className="space-y-1">{c.missing.map((m, i) => <li key={i}>{m}</li>)}</ul>}
                </div>
                <div>
                  <div className="font-medium mb-1">Nächste Schritte</div>
                  {c.moves.length === 0 ? <p className="muted">Nichts vorbereitet – Assistent fragen.</p> : <ul className="space-y-1">{c.moves.map((m, i) => <li key={i}><Link href={m.href}>{m.text}</Link></li>)}</ul>}
                </div>
              </div>
              <details className="mt-3 text-sm">
                <summary className="muted">Projekte im Detail</summary>
                <ul className="mt-2 space-y-1">
                  {c.setups.map((s) => (
                    <li key={s.setupId}>
                      <Link href={`/setups/${s.setupId}`}>{s.setupName}</Link>
                      <span className="muted"> · {pl(s.counts.openActions, "Aufgabe", "Aufgaben")}{s.counts.overdueActions ? `, ${s.counts.overdueActions} überfällig` : ""} · {pl(s.counts.opportunities, "Chance", "Chancen")} · {pl(s.counts.persons, "Person", "Personen")}{s.counts.openSuggestions ? ` · ${s.counts.openSuggestions} Vorschläge` : ""}</span>
                      <span className="ml-2"><Link href={`/setups/${s.setupId}/strategie`}>Strategiefaden</Link> · <Link href={`/setups/${s.setupId}?assistent=1`}>Assistent</Link></span>
                    </li>
                  ))}
                </ul>
              </details>
            </article>
          ))}
          {d.accounts.length > FOCUS && (
            <details className="card">
              <summary>Weitere Kunden ({d.accounts.length - FOCUS}) – weniger Aufmerksamkeit nötig</summary>
              <div className="table-wrap"><table className="list mt-2 text-sm">
                <thead><tr><th>Kunde</th><th>Health-Check</th><th>Blockiert</th><th>Fehlt</th><th>Nächste Schritte</th><th>Letzte Änderung</th></tr></thead>
                <tbody>
                  {d.accounts.slice(FOCUS).map((c) => (
                    <tr key={c.accountId}>
                      <td><Link href={`/kunden/${c.accountId}`}>{c.accountName}</Link></td>
                      <td>{healthBy.get(c.accountId) ? <HealthBadge score={healthBy.get(c.accountId)!.score} level={healthBy.get(c.accountId)!.level} coverage={healthBy.get(c.accountId)!.coverage} /> : "–"}</td>
                      <td>{c.blockers.length}</td>
                      <td>{c.missing.length}</td>
                      <td>{c.moves.length}</td>
                      <td>{agoLabel(c.daysSinceActivity)}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            </details>
          )}
        </details>
      </div>

      <div className="space-y-4">
        {d.view !== "CEO" && (
          <details className="card">
            <summary className="font-semibold">Ideen aus den Quellen ({d.ideas.length})</summary>
            {d.ideas.length === 0 ? (<p className="empty">Keine offenen KI-Vorschläge im Bereich. Neue entstehen aus Weekly-Notizen, Dokumenten und dem Assistenten.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {d.ideas.map((i, k) => (
                  <li key={k}>
                    <Link href={i.href}>{i.text}</Link>
                    <span className="muted"> · {i.setupName}</span>
                    {i.detail && <div className="muted text-xs">{i.detail.slice(0, 160)}</div>}
                  </li>
                ))}
              </ul>
            )}
          </details>
        )}
        {d.view === "PRINCIPAL" && (
          <details className="card">
            <summary className="font-semibold">Ziele ({d.goals.length})</summary>
            {d.goals.length === 0 ? (<p className="empty">Keine laufenden Ziele. <Link href="/ziele">Zu Ziele & Portfolio</Link></p>
            ) : (
              <ul className="space-y-1 text-sm">{d.goals.map((g, i) => <li key={i}><Link href={g.href}>{g.title}</Link> <Status label={goalStatusLabel[g.status] ?? g.status} /></li>)}</ul>
            )}
          </details>
        )}
      </div>
      {d.view === "PRINCIPAL" && (
        <details className="card">
          <summary className="font-semibold">Zusammenarbeit der letzten Woche &amp; Top-Chancen je Kunde</summary>
          {d.activity.length === 0 ? (<p className="empty">Keine sichtbaren Kunden mit Aktivität.</p>
          ) : (
            <>
            <BarChart
              title="Aktivitätskoeffizient je Kunde"
              bars={d.activity.map((a) => ({ label: a.accountName, value: a.coefficient, detail: "Aktivitätskoeffizient" }))}
            />
            <div className="table-wrap"><table className="list text-sm">
              <thead>
                <tr>
                  <th>Kunde</th>
                  <th>Kontaktpate</th>
                  <th>BD</th>
                  <th>Koeffizient</th>
                  <th>Top-Chancen</th>
                </tr>
              </thead>
              <tbody>
                {d.activity.map((a) => {
                  const total = (c: (typeof a.byRole)["ANKER"]) => c.weeklysBestaetigt + c.beobachtungenErfasst + c.aktionenErfasstOderErledigt + c.vorschlaegeEntschieden + c.kontakteGepflegt;
                  const chances = d.topOpportunities[a.accountId] ?? [];
                  return (
                    <tr key={a.accountId}>
                      <td><Link href={`/kunden/${a.accountId}`}>{a.accountName}</Link></td>
                      <td>{total(a.byRole.ANKER)}</td>
                      <td>{total(a.byRole.BD)}</td>
                      <td>{a.coefficient}</td>
                      <td>{chances.length === 0 ? <span className="muted">keine aktive Chance</span> : chances.map((c) => `${c.title} (${maturityLabel[c.maturity]})`).join("; ")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>
            </>
          )}
          <Hint>Aktivität der letzten 7 Tage, gezählt aus dokumentierten Objekten (Weeklys, Beobachtungen, Aufgaben, Vorschläge, Kontakte). Aktivitätskoeffizient: Menge × Anzahl beteiligter Rollen (Principal, BD, Kontaktpate) ÷ 3.</Hint>
        </details>
      )}

      {d.view === "PRINCIPAL" && (
        <details className="card">
          <summary className="font-semibold">Hinweise der KI: möglicherweise neue Chancen ({d.opportunityHints.length})</summary>
          {d.opportunityHints.length === 0 ? (<p className="empty">Keine offenen Beobachtungen, die auf eine neue Chance hindeuten.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {d.opportunityHints.map((h, i) => (
                <li key={i}>
                  <Link href={h.href}>{h.text}</Link>
                  <span className="muted"> · {h.accountName}</span>
                  {h.detail && <div className="muted text-xs">{h.detail.slice(0, 160)}</div>}
                </li>
              ))}
            </ul>
          )}
          <Hint>Unentschiedene, von der KI abgeleitete Beobachtungen (Kategorie „Neue Information“) aus Weekly-Notizen und Dokumenten – ein Hinweis, keine Vorhersage; ob daraus eine Chance wird, entscheidest du im Projekt.</Hint>
        </details>
      )}

      {d.view === "BD" && d.bdPerformance && (
        <details className="card" open>
          <summary className="font-semibold">Meine Performance</summary>
          <div className="grid sm:grid-cols-2 gap-4 text-sm">
            <div>
              <div className="font-medium mb-1">Eigene Aktivität (letzte {d.bdPerformance.sinceDays} Tage): {d.bdPerformance.totalMyActivities}</div>
              <ul className="space-y-1">
                <li>Beobachtungen erfasst: {d.bdPerformance.myActivities.beobachtungenErfasst}</li>
                <li>Aufgaben erfasst/erledigt: {d.bdPerformance.myActivities.aktionenErfasstOderErledigt}</li>
                <li>Vorschläge entschieden: {d.bdPerformance.myActivities.vorschlaegeEntschieden}</li>
                <li>Weeklys bestätigt: {d.bdPerformance.myActivities.weeklysBestaetigt}</li>
                <li>Kontakte gepflegt: {d.bdPerformance.myActivities.kontakteGepflegt}</li>
              </ul>
            </div>
            <div>
              <div className="font-medium mb-1">Eigene Chancen: {d.bdPerformance.opportunities.active} aktiv, davon {d.bdPerformance.opportunities.converted} beauftragt · {d.bdPerformance.opportunities.createdRecently} neu diese Woche</div>
              <BarChart
                title="Eigene Chancen nach Reifegrad"
                bars={MATURITY.map((m, i) => ({ label: maturityLabel[m], value: d.bdPerformance!.opportunities.byMaturity[m], color: CHART_COLORS.sequential[i], detail: "eigene Chancen" }))}
              />
            </div>
          </div>
          {d.bdPerformance.accounts.length > 0 && (
            <div className="table-wrap"><table className="list text-sm mt-3">
              <thead><tr><th>Kunde</th><th>Eigene Aktivität</th><th>Aktive Chancen</th><th>Beauftragt</th></tr></thead>
              <tbody>
                {d.bdPerformance.accounts.map((a) => (
                  <tr key={a.accountId}>
                    <td><Link href={`/kunden/${a.accountId}`}>{a.accountName}</Link></td>
                    <td>{a.totalMyActivities}</td>
                    <td>{a.activeOpportunities}</td>
                    <td>{a.convertedOpportunities}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
          <Hint>{d.bdPerformance.note} Personenbezogen (nicht rollengebündelt): nur eigene dokumentierte Ereignisse und eigene Chancen (Verantwortlich = ich).</Hint>
        </details>
      )}

      {d.view === "BD" && (
        <details className="card">
          <summary className="font-semibold">Neue Idee zu einer Opportunity eintragen</summary>
          <p className="muted text-sm mb-2">Wird als antizipierte Chance angelegt – vom Kunden noch nicht ausgesprochen; im Projekt dann bestätigen, sobald der Kunde den Bedarf ausspricht.</p>
          {d.accounts.every((c) => c.setups.length === 0) ? (
            <p className="muted text-sm">Noch kein Projekt, dem eine Idee zugeordnet werden könnte.</p>
          ) : (
            <form action={createOpportunityAction} className="grid sm:grid-cols-2 gap-3 text-sm">
              <input type="hidden" name="anticipated" value="true" />
              <input type="hidden" name="back" value="/start" />
              <div className="sm:col-span-2">
                <label className="label" htmlFor="ideaSetup">Projekt</label>
                <select id="ideaSetup" name="setupId" className="select" required defaultValue="">
                  <option value="">– wählen –</option>
                  {d.accounts.map((c) => c.setups.map((s) => <option key={s.setupId} value={s.setupId}>{c.accountName} · {s.setupName}</option>))}
                </select>
              </div>
              <div className="sm:col-span-2"><label className="label" htmlFor="ideaTitle">Titel</label><input id="ideaTitle" name="title" className="input" required minLength={3} maxLength={200} /></div>
              <div className="sm:col-span-2"><label className="label" htmlFor="ideaNeed">Beschreibung in Kundensprache</label><textarea id="ideaNeed" name="needDescription" className="textarea" required minLength={10} rows={3} /></div>
              <div className="sm:col-span-2"><button className="btn" type="submit">Idee als Chance anlegen</button></div>
            </form>
          )}
        </details>
      )}

        </div>
      </details>

      <Hint>{d.note}</Hint>
    </div>
  );
}

/** e136/e137: „bitte kümmern“ auf dem Start – für alle, die die Liste „Nicht im Gleichlauf“ sehen, sobald etwas offen ist. */
async function DriftNotice({ actor }: { actor: Actor }) {
  // Sales Operations hat dafür die Kachel in der eigenen Kennzahlenzeile
  if (getConfig().FEATURE_BESETZUNG !== "true" || actor.roles.has("SALES_OPS")) return null;
  const { driftCounts, OPS_AFTER_WORKDAYS } = await import("@/modules/gleichlauf/service");
  const c = await driftCounts(actor).catch(() => ({ offen: 0, ueberfaellig: 0 }));
  if (!c.offen) return null;
  return (
    <div className="callout" data-tone={c.ueberfaellig ? "warn" : undefined} role="note">
      <div>
        <strong>{c.offen} {c.offen === 1 ? "Abweichung" : "Abweichungen"} zwischen Accountmeister und Moco.</strong>{" "}
        {c.ueberfaellig ? `${c.ueberfaellig} davon ${c.ueberfaellig === 1 ? "liegt" : "liegen"} länger als ${OPS_AFTER_WORKDAYS} Arbeitstage – bitte kümmern. ` : ""}
        <Link href="/gleichlauf">Nicht im Gleichlauf öffnen</Link>
      </div>
    </div>
  );
}

/** e64: Sales Operations sieht auf dem Start dieselben Kennzahlen wie in der Sales-Ops-Sicht (keine leere Startseite). */
async function SalesOpsKpis({ actor }: { actor: Actor }) {
  const { canUseSalesOps, salesOpsOverview } = await import("@/modules/salesops/service");
  if (getConfig().FEATURE_BESETZUNG !== "true" || !canUseSalesOps(actor)) return null;
  const k = (await salesOpsOverview(actor)).kpis;
  const t = (n: number) => (n > 0 ? ("warn" as const) : null);
  // e68 (E3): Wertblick wie bei der Geschäftsführung – laufender Monatsumsatz und was in 8 Wochen ohne Entscheidung ausläuft
  const { listEngagements } = await import("@/modules/engagements/service");
  const { revenueKpis } = await import("@/modules/overview/gf");
  const all = (await listEngagements(actor, "laufend").catch(() => ({ items: [] as { id: string; status: string; daysToEnd: number | null; renewalStatus: string | null }[] }))).items;
  // e147: „laufend“ heißt gestartet – geplante Einsätze stehen daneben (wie auf dem Start der Geschäftsführung)
  const running = all.filter((e) => !["VORBEREITUNG", "GEPLANT"].includes(e.status));
  const planned = (await revenueKpis(all.filter((e) => ["VORBEREITUNG", "GEPLANT"].includes(e.status)).map((e) => e.id), new Set())).revenueMonth;
  const rev = await revenueKpis(running.map((e) => e.id), new Set((await einsatzKennzahlen(actor)).ids.endetOhneEntscheidung));
  const eur = (n: number) => `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 }).format(n)} €`;
  const { canClean, cleanupCount } = await import("@/modules/cleanup/service");
  const cleanOk = canClean(actor);
  const cleanN = cleanOk ? await cleanupCount(actor).catch(() => 0) : 0;
  const spOk = (await import("@/modules/sharepoint/service")).canManageSharePoint(actor);
  return (
    <div>
      {/* e150: vier Kennzahlen, die heute eine Handlung verlangen; alles Weitere als Zeile darunter – nichts fällt weg */}
      <KpiRow>
        {rev.revenueMonth != null && <KpiTile value={eur(rev.revenueMonth)} label={`Planumsatz je Monat, laufend${rev.expiringMonth ? ` · ${eur(rev.expiringMonth)} davon ohne Entscheidung` : ""}${planned ? ` · ${eur(planned)} geplant` : ""}`} href="/einsaetze/verlaengerungen" />}
        <KpiTile value={k.anzustossen} label={KENNZAHL_LABEL.verlaengerungAnzustossen} href="/einsaetze/verlaengerungen#anstossen" tone={t(k.anzustossen)} />
        <KpiTile value={k.nichtImGleichlauf} label={k.gleichlaufUeberfaellig ? `nicht im Gleichlauf mit Moco · ${k.gleichlaufUeberfaellig} überfällig` : "nicht im Gleichlauf mit Moco"} href="/gleichlauf" tone={t(k.nichtImGleichlauf)} />
        <KpiTile value={k.unterlagenOffen} label={KENNZAHL_LABEL.unterlagenOffen} href="/einsaetze?f=vertrag_offen" tone={t(k.unterlagenOffen)} />
      </KpiRow>
      <p className="flex flex-wrap gap-2 text-sm mt-2">
        <Link href="/einsaetze/verlaengerungen?z=alle" className="chip"><strong>{k.ohneAnsprechpartner}</strong> {KENNZAHL_LABEL.ohneVerlaengerungsAnsprechpartner}</Link>
        <Link href={cleanOk ? "/bereinigung#ende" : "/einsaetze?f=ende_ueberschritten"} className="chip"><strong>{k.endeUeberschritten}</strong> {KENNZAHL_LABEL.endeUeberschritten}</Link>
        <Link href="/einsaetze" className="chip"><strong>{k.laufend}</strong> {KENNZAHL_LABEL.laufendUndGeplant}</Link>
        {cleanOk && <Link href="/bereinigung" className="chip"><strong>{cleanN}</strong> in der Bereinigung</Link>}
        <Link href="/angebot-bestellung" className="chip">Angebot &amp; Bestellung</Link>
        {spOk && <Link href="/verwaltung/sharepoint" className="chip">SharePoint-Ablage</Link>}
      </p>
    </div>
  );
}

function SalesOpsStart({ actor }: { actor: Actor }) {
  void actor;
  return (
    <section className="card text-sm">
      <h2 className="font-semibold">Weiter zu</h2>
      <div className="flex flex-wrap gap-2 mt-1">
        <Link href="/einsaetze/verlaengerungen" className="btn btn-secondary btn-small">Verlängerungen</Link>
        <Link href="/besetzung/freelancer" className="btn btn-secondary btn-small">Freelancer</Link>
        <Link href="/angebot-bestellung" className="btn btn-secondary btn-small">Angebot &amp; Bestellung</Link>
        <Link href="/einsaetze" className="btn btn-secondary btn-small">Alle Einsätze</Link>
        <Link href="/besetzung" className="btn btn-secondary btn-small">Besetzung</Link>
        <Link href="/meine-arbeit" className="btn btn-secondary btn-small">Meine Arbeit</Link>
      </div>
    </section>
  );
}

/** e65: Start zeigt die Lage – was ansteht, mit Zählern und den nächsten fünf Punkten; abgearbeitet wird in „Meine Arbeit“. */
function ToDoSummary({ counts, next = [], today = "" }: { counts: { label: string; n: number; href: string; extra?: boolean }[]; next?: TimelineTask[]; today?: string }) {
  const total = counts.filter((c) => !c.extra).reduce((s, c) => s + c.n, 0);
  const extra = counts.filter((c) => c.extra).reduce((s, c) => s + c.n, 0);
  return (
    <section className="card" id="arbeitsliste">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">Zu erledigen ({total}){extra > 0 && <span className="muted text-sm font-normal"> · dazu {extra} {extra === 1 ? "vorgeschlagene Aufgabe" : "vorgeschlagene Aufgaben"}</span>}</h2>
        <Link href="/meine-arbeit" className="btn btn-small ml-auto">In Meine Arbeit abarbeiten</Link>
      </div>
      <div className="flex flex-wrap gap-2 mt-2">
        {counts.filter((c) => c.n > 0).map((c) => <Link key={c.label} href={c.href} className="chip" style={c.extra ? { opacity: 0.75 } : undefined}><strong>{c.n}</strong> {c.label}</Link>)}
      </div>
      {/* e83: „Heute zuerst“ – die drei dringendsten Punkte (überfällig, dann nächste Fälligkeit); alles Weitere in Meine Arbeit */}
      {next.length > 0 && (
        <div className="first-up">
          <span className="first-up-title">Heute zuerst</span>
          <ol>
            {[...next].sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || (a.priority === "HOCH" ? -1 : 1)).slice(0, 3).map((t) => (
              <li key={t.key}>
                <Link href={t.href}>{t.title}</Link>
                <span className="muted text-xs">{t.context}</span>
                <span className={`text-xs${t.due && t.due < today ? " tone-danger" : ""}`}>{t.due ? (t.due < today ? `überfällig seit ${fmtDate(t.due)}` : t.due === today ? "heute fällig" : `fällig ${fmtDate(t.due)}`) : "ohne Termin"}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

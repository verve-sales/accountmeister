import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import "./globals.css";
import { getConfig } from "@/lib/config";
import { getCurrentActor } from "@/modules/identity/session";
import { logoutAction } from "./actions";
import { availableViews, viewLabel } from "@/modules/dashboard/service";
import { ALL_LINKS } from "@/modules/dashboard/hat";
import { canSetTargets } from "@/modules/principals/service";
import { canSeeRound } from "@/modules/rounds/service";
import { roleLabel } from "@/lib/labels";
import { AssistantButton, AssistantPanel } from "@/components/AssistantPanel";
import { provisionAccess } from "@/modules/provision/access";
import { canBrowsePortfolio } from "@/modules/portfolio/service";
import { unreadCount } from "@/modules/notifications/service";
import { CloseMenus } from "@/components/CloseMenus";
import { AppShell, type NavItem, type NavSection } from "@/components/AppShell";
import { SearchBox } from "@/components/SearchBox";
import { NotificationBell } from "@/components/NotificationBell";
import { HelpButton } from "@/components/HelpButton";
import { canUseAssignments } from "@/modules/assignments/service";
import type { Actor } from "@/modules/identity/actor";
import { canBrowseFreelancerPool } from "@/modules/staffing/authz";

/** Navigationseintrag „Besetzung“ für BD, Principal, CEO und Sales Operations (keine Sicherheitsgrenze – die liegt in den Services). */
function staffingNav(actor: Actor): boolean {
  const roles = new Set<string>(actor.roles);
  for (const set of actor.accountRoles.values()) for (const r of set) roles.add(r);
  return ["BD", "PRINCIPAL", "CEO", "SALES_OPS"].some((r) => roles.has(r));
}

/** Coach liest Einsätze mit, aber keine Besetzungs-Pipeline. */
function coachNav(actor: Actor): boolean {
  if (actor.roles.has("COACH")) return true;
  for (const set of actor.accountRoles.values()) if (set.has("COACH")) return true;
  return false;
}

export const metadata: Metadata = { title: "Accountmeister – Verve AI", description: "Interne Sales-Arbeitsumgebung von Verve Consulting", icons: { icon: "/verve-ai-lockup.png" } };
import { canUseSalesOps } from "@/modules/salesops/service";
import { canClean } from "@/modules/cleanup/service";

export const dynamic = "force-dynamic";


export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const cfg = getConfig();
  const actor = await getCurrentActor();
  if (actor) await (await import("@/modules/settings/deadlines")).loadDeadlines().catch(() => null);
  const roles = actor ? [...actor.roles].filter((r) => r !== "ADMIN").map((r) => roleLabel[r] ?? r) : [];
  if (actor && actor.accountRoles.size > 0) roles.push("kundenbezogene Rollen");
  // e94: keine Sichten mehr – im Personenmenü stehen nur noch die Rollen
  const available = actor ? await availableViews(actor).catch(() => []) : [];
  const hat = (["CEO", "PRINCIPAL", "BD", "SALES_OPS", "ANKER", "COACH"] as const).find((v) => available.includes(v)) ?? null;
  const staffing = cfg.FEATURE_BESETZUNG === "true";
  const allowed = new Set<string>(["start", "kunden", "ziele"]);
  if (actor && canBrowsePortfolio(actor)) allowed.add("bds");
  if (actor && canSetTargets(actor)) allowed.add("principals");
  if (actor && canSeeRound(actor)) allowed.add("runde");
  if (actor && staffing && (staffingNav(actor) || coachNav(actor))) allowed.add("einsaetze");
  if (actor && staffing && staffingNav(actor)) allowed.add("besetzung");
  // e150: Wer als Sales Operations startet, hat die Sales-Ops-Sicht auf dem Start – kein zweiter Menüpunkt
  if (actor && staffing && canUseSalesOps(actor) && hat !== "SALES_OPS") allowed.add("salesops");
  if (actor && canClean(actor)) allowed.add("bereinigung");
  const unread = actor ? await unreadCount(actor).catch(() => 0) : 0;
  // Moco (Etappe 31): Link für Importberechtigte, wenn die Anbindung an ist, oder bei offenen Hinweisen für die Person
  const mocoLink = actor && cfg.MOCO_MODE !== "off" && (actor.roles.has("CEO") || actor.roles.has("PRINCIPAL") || actor.roles.has("SALES_OPS") || (await (await import("@/modules/moco/sync")).openHintCount(actor).catch(() => 0)) > 0);
  const asgAllowed = actor ? await canUseAssignments(actor).catch(() => false) : false;
  // e136: eine Liste für alles, was zwischen Accountmeister und Moco nicht übereinstimmt (löst „Übergaben“ im Menü ab)
  const driftAllowed = actor && staffing ? await (await import("@/modules/gleichlauf/service")).canSeeDrift(actor).catch(() => false) : false;
  // e67: Auftragseingang (Angebot und Bestellung hochladen) – BD, Principal, Sales Operations, Backoffice, GF
  const { canUseOrderIntake, intakeCounts } = await import("@/modules/o2o/service");
  const intakeAllowed = actor && staffing ? await canUseOrderIntake(actor).catch(() => false) : false;
  const intake = intakeAllowed && actor ? await intakeCounts(actor).catch(() => ({ drafts: 0, open: 0 })) : { drafts: 0, open: 0 };
  // e92: Timesheets – Berater laden hoch (eigener Einstieg), das Backoffice sieht die Monatstafel; Nur-Berater sehen nur das
  const tsMod = actor ? await import("@/modules/timesheets/service") : null;
  const [tsConsultant, tsBoard, tsOnly] = actor && tsMod ? await Promise.all([tsMod.isConsultant(actor).catch(() => false), tsMod.canUseBoard(actor).catch(() => false), tsMod.isConsultantOnly(actor).catch(() => false)]) : [false, false, false];
  // e94: Bereich „Mein Team“ für Teamleitungen (und die Geschäftsführung)
  const teamLead = actor ? (await (await import("@/modules/teamlead/service")).ledTeams(actor).catch(() => [])).length > 0 : false;
  const rateCard = actor ? await (await import("@/modules/ratecard/service")).canSeeRateCard(actor).catch(() => false) : false;
  // e133: Menüpunkt je Team-Eingang (bisher nur als Verweis auf der Startseite erreichbar)
  const teamInbox: NavItem[] = actor ? (await (await import("@/modules/work/service")).myTeamLinks(actor).catch(() => [])).slice(0, 0).map(() => ({ href: "/meine-arbeit#zu-uebernehmen", label: "Team-Eingang", icon: "inbox" })) : []; // e150: Aufgaben ans Team stehen oben auf Start und Meine Arbeit
  // e133: ohne Vertriebs-, Betriebs- oder Backoffice-Rolle gilt die Reihenfolge „das Eigene zuerst“
  const anyRole = (r: string) => !!actor && (actor.roles.has(r as never) || [...actor.accountRoles.values()].some((set) => set.has(r as never)));
  // e182: Einkaufskonditionen – Geschäftsführung, Sales Operations, Backoffice
  const purchase = !!actor && (await (await import("@/modules/engagements/purchase")).canSeePurchase(actor).catch(() => false));
  // e181: Backoffice-Kennzahlen – Team Backoffice und Geschäftsführung
  const boKpis = !!actor && (await (await import("@/modules/kennzahlen/backoffice")).canSeeBackofficeKpis(actor).catch(() => false));
  const plainNav = !!actor && !tsOnly && !tsBoard && !["CEO", "PRINCIPAL", "BD", "SALES_OPS", "ADMIN", "COACH"].some(anyRole);
  // e64: eine Oberfläche – Seitenleiste mit Bereichen (Accountmeister und Assignmentmanager), dieselben Ziele wie zuvor
  const L = (key: string, icon: string): NavItem | null => (allowed.has(key) ? { ...ALL_LINKS[key]!, icon } : null);
  // e66: sieben Bereiche statt bis zu 24 Menüpunkten – die Seiten eines Bereichs erscheinen als Reiter über dem Inhalt (alle Adressen bleiben)
  const only = (xs: Array<NavItem | null>) => xs.filter((x): x is NavItem => !!x);
  const sections: NavSection[] = actor && tsOnly
    ? [{ label: "Heute", icon: "home", items: [{ href: "/timesheets", label: "Timesheet hochladen", icon: "file" }, { href: "/credits", label: "Credits & Pitches", icon: "calculator" }] }, { label: "Kompetenzen", icon: "user", items: [{ href: "/kompetenzen", label: "Kompetenzen", icon: "user" }] }, { label: "Wissen & Werkzeuge", icon: "book", items: [{ href: "/hilfe", label: "Hilfe", icon: "help" }] }]
    : actor && plainNav
    ? ([
        // e133: Berater, Kontaktpaten und Teamleitungen ohne Vertriebsrolle – das Eigene zuerst, Vertrieb in einer Gruppe. Es entfällt nichts.
        { label: "Heute", icon: "home", items: only([{ href: "/start", label: "Start", icon: "home" }, { href: "/meine-arbeit", label: "Meine Arbeit", icon: "check" }, { href: "/eingang", label: "Importe", icon: "file" }, ...teamInbox]) },
        { label: "Mein Team", icon: "users", items: only([teamLead ? { href: "/mein-team", label: "Mein Team", icon: "users" } : null, rateCard ? { href: "/ratecard", label: "Ratecard", icon: "calculator" } : null]) },
        // e186: die Aufgaben fast aller – an derselben Stelle für alle: Timesheet, dann Credits & Pitches
        { label: "Timesheet", icon: "calendar", items: [{ href: "/timesheets", label: "Timesheet hochladen", icon: "calendar" }] },
        { label: "Credits & Pitches", icon: "calculator", items: [{ href: "/credits", label: "Credits & Pitches", icon: "calculator" }] },
        { label: "Meine Kunden", icon: "building", items: only([L("kunden", "building"), L("runde", "refresh"), staffing ? { href: "/einsaetze", label: "Einsätze", icon: "briefcase" } : null]) },
        { label: "Meine Kompetenzen", icon: "user", items: [{ href: "/kompetenzen", label: "Kompetenzen", icon: "user" }] },
        // e187: was Beraterinnen und Berater selten brauchen, steht vollständig in einer Gruppe „Mehr“
        { label: "Mehr", icon: "book", items: only([{ href: "/chancen", label: "Chancen", icon: "target" }, L("ziele", "chart"), provisionAccess(actor).allowed ? { href: "/provision", label: "Provisionsrechner", icon: "calculator" } : null, cfg.FEATURE_WEEKLYS === "true" ? { href: "/weeklys", label: "Weeklys", icon: "calendar" } : null, cfg.FEATURE_VORGEHEN === "true" ? { href: "/vorgehen", label: "Vorgehensmuster", icon: "route" } : null, cfg.FEATURE_ARTEFAKTE === "true" ? { href: "/artefakte", label: "Artefakte", icon: "book" } : null, { href: "/hilfe", label: "Hilfe", icon: "help" }]) },
      ] as NavSection[]).filter((s) => s.items.length > 0)
    : actor
    ? [
        // e139: Bereiche nach Aufgaben – jede Seite hat genau einen Ort; Hilfe steht als „?“ in der Kopfzeile
        { label: "Heute", icon: "home", items: only([{ href: "/start", label: "Start", icon: "home" }, { href: "/meine-arbeit", label: "Meine Arbeit", icon: "check" }, { href: "/eingang", label: "Importe", icon: "file" }, ...teamInbox]) },
        // e186: für alle Beraterinnen und Berater an derselben Stelle – auch ohne eigenen Einsatz (die Seite erklärt dann, warum nichts fällig ist)
        { label: "Timesheet", icon: "calendar", items: only([!tsBoard || tsConsultant ? { href: "/timesheets", label: "Timesheet hochladen", icon: "calendar" } : null]) },
        { label: "Credits & Pitches", icon: "calculator", items: [{ href: "/credits", label: "Credits & Pitches", icon: "calculator" }] },
        { label: "Kunden", icon: "building", items: only([{ href: "/kunden", label: "Kunden", icon: "building" }, L("runde", "refresh"), ...(actor.roles.has("CEO") || actor.roles.has("PRINCIPAL") || [...actor.accountRoles.values()].some((r) => r.has("PRINCIPAL")) ? [{ href: "/entwicklung", label: "Kundenentwicklung (KI)", icon: "route" }] : []), cfg.FEATURE_ARTEFAKTE === "true" ? { href: "/artefakte", label: "Artefakte", icon: "book" } : null]) },
        { label: "Pipeline", icon: "target", items: only([{ href: "/chancen", label: "Chancen", icon: "target" }, L("besetzung", "userplus"), cfg.FEATURE_VORGEHEN === "true" ? { href: "/vorgehen", label: "Vorgehensmuster", icon: "route" } : null]) },
        { label: "Einsätze", icon: "briefcase", items: only([asgAllowed || allowed.has("einsaetze") ? { href: "/einsaetze", label: "Einsätze", icon: "briefcase" } : null, asgAllowed || allowed.has("einsaetze") ? { href: "/einsaetze/verlaengerungen", label: "Verlängerungen", icon: "refresh" } : null, allowed.has("besetzung") && canBrowseFreelancerPool(actor) ? { href: "/besetzung/freelancer", label: "Freelancer", icon: "users" } : null, ...(intakeAllowed ? [{ href: "/angebot-bestellung", label: "Angebot & Bestellung", icon: "file", badge: intake.drafts }] : []), ...(driftAllowed ? [{ href: "/gleichlauf", label: "Abgleich mit Moco", icon: "swap" }] : []), L("salesops", "clipboard"), ...(tsBoard ? [{ href: "/abrechnung", label: "Timesheets & Abrechnung", icon: "calculator" }] : []), ...(purchase ? [{ href: "/einsaetze/einkauf", label: "Einkaufskonditionen", icon: "calculator" }] : []), ...(boKpis ? [{ href: "/abrechnung/kennzahlen", label: "Backoffice-Kennzahlen", icon: "chart" }] : []), ...(actor.roles.has("CEO") ? [{ href: "/abrechnung/pilot", label: "Timesheet-Pilot", icon: "calendar" }] : [])]) },
        { label: "Steuerung", icon: "chart", items: only([L("ziele", "chart"), actor.roles.has("CEO") ? { href: "/ceo/auswertung", label: "Auswertung", icon: "chart" } : null, actor.roles.has("CEO") ? { href: "/ceo/marge", label: "Monatsmarge", icon: "calculator" } : null, L("principals", "users"), ...(teamLead ? [{ href: "/mein-team", label: "Mein Team", icon: "users" }] : []), ...(rateCard ? [{ href: "/ratecard", label: "Ratecard", icon: "calculator" }] : []), ...(actor.roles.has("CEO") ? [{ href: "/fragen/bericht", label: "Wochenfragen – Teilnahme", icon: "users" }] : []), ...(cfg.FEATURE_WEEKLYS === "true" ? [{ href: "/weeklys", label: "Weeklys", icon: "calendar" }] : []), provisionAccess(actor).allowed ? { href: "/provision", label: "Provisionsrechner", icon: "calculator" } : null]) },
        // e129: eigener Bereich – jede Person sieht ihren Bereich; was sie darüber hinaus sieht, entscheiden Seiten und Dienste
        { label: "Kompetenzen", icon: "user", items: [{ href: "/kompetenzen", label: "Kompetenzen", icon: "user" }] },
        { label: "Einrichtung", icon: "settings", items: only([...(actor.roles.has("CEO") || actor.roles.has("ADMIN") ? [{ href: "/rechte", label: "Rechte", icon: "users" }] : []), ...(mocoLink && !driftAllowed ? [{ href: "/moco", label: "Moco", icon: "link" }] : []), L("bereinigung", "broom"), ...(actor && canClean(actor) ? [{ href: "/straenge", label: "Stränge", icon: "link" }] : []), ...(asgAllowed && (actor.roles.has("CEO") || actor.roles.has("ADMIN")) ? [{ href: "/verwaltung/sharepoint", label: "SharePoint-Ablage", icon: "file" }] : []), ...(actor.roles.has("ADMIN") ? [{ href: "/verwaltung", label: "Verwaltung", icon: "settings" }] : [])]) },
      ].filter((s) => s.items.length > 0)
    : [];
  const initials = actor ? actor.displayName.replace(/\(.*?\)/g, "").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase() : "";
  const brand = (
    <Link href="/start" className="brand" aria-label="Verve AI – Accountmeister, zur Startseite">
      {/* Logo: public/verve-ai-lockup.png (Verve AI Lockup); Höhe 26px, Breite folgt dem Seitenverhältnis 815:200 */}
      <Image src="/verve-ai-lockup.png" alt="Verve AI" width={90} height={22} priority style={{ height: 22, width: "auto" }} />
      <span className="brand-name">Accountmeister</span>
    </Link>
  );
  const topbar = actor ? (
    <>
      <SearchBox />
      <div className="topbar-actions">
        <AssistantButton />
        <HelpButton />
        <NotificationBell actor={actor} unread={unread} />
        {/* e62: ein Personenmenü – Name, Rolle bzw. Startseiten-Ansicht, Einstellungen, Abmelden */}
        <details className="nav-more nav-hat" aria-label="Mein Konto">
          <summary title="Mein Konto: Rollen, Rechte, Einstellungen, Abmelden" className="user-chip">
            <span className="avatar" aria-hidden="true">{initials}</span>
            <span className="user-chip-text">
              <span className="user-chip-name">{actor.displayName}</span>
              {hat || teamLead ? <span className="user-chip-role">{[teamLead && !actor.roles.has("CEO") ? "Teamleitung" : null, plainNav && tsConsultant && !teamLead ? "Im Einsatz" : null, hat ? viewLabel[hat] : null].filter(Boolean).join(" · ")}{available.length > 1 ? ` +${available.length - 1}` : ""}</span> : null}
            </span>
          </summary>
          <div className="nav-more-menu" style={{ minWidth: 260 }}>
            <span className="muted text-xs" style={{ padding: "4px 8px" }}>Rollen: {roles.join(", ") || "keine fachliche Rolle"}{actor.roles.has("ADMIN") ? " · Betriebsverwaltung" : ""}</span>
            <Link href={`/rechte/${actor.userId}`}>Meine Rechte</Link>
            <Link href="/einstellungen">Einstellungen</Link>
            <form action={logoutAction} style={{ padding: "4px 8px" }}>
              <button className="btn btn-secondary btn-small" type="submit" style={{ width: "100%" }}>
                Abmelden
              </button>
            </form>
          </div>
        </details>
      </div>
    </>
  ) : null;
  return (
    <html lang="de">
      <body className="min-h-screen">
        <CloseMenus />
        {cfg.AUTH_MODE === "development" && (
          <div className="notice-dev" role="status">
            Entwicklungsmodus: Anmeldung ohne Passwort, ausschließlich fiktive Daten. KI-Anbieter: {cfg.AI_PROVIDER === "disabled" ? "deaktiviert" : "Testanbieter"}. Kein Produktivbetrieb.
          </div>
        )}
        {actor ? (
          <AppShell sections={sections} brand={brand} topbar={topbar}>
            {children}
          </AppShell>
        ) : (
          <>
            <header className="topbar topbar-public">{brand}</header>
            <main className="page page-public">{children}</main>
          </>
        )}
        {actor ? <AssistantPanel signedIn /> : null}
      </body>
    </html>
  );
}

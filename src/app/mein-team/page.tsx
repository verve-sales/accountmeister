import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { DomainError } from "@/lib/errors";
import { fmtDate } from "@/lib/labels";
import { KpiRow, KpiTile } from "@/components/Kpi";
import { ALL_TEAMS, ledTeams, teamFacts } from "@/modules/teamlead/service";
import { monthLabel } from "@/modules/timesheets/service";
import { listRateCard } from "@/modules/ratecard/service";
import { CreditBar } from "@/components/CreditsCard";
import { PendingButton } from "@/components/PendingButton";
import { revenueSyncAction, setEntryDateAction, setUserRateLevelAction } from "../actions";
import { Feedback } from "@/components/Feedback";
import { loadTsSettings } from "@/modules/timesheets/service";
import { hasRole } from "@/modules/identity/actor";
import { mocoEnabled } from "@/modules/moco/client";

const eur = (n: number) => `${n.toLocaleString("de-DE", { maximumFractionDigits: 0 })} €`;

export const metadata = { title: "Mein Team" };

const statusLabel: Record<string, string> = { GEPLANT: "geplant", AKTIV: "läuft", PAUSIERT: "pausiert", ENDET: "endet" };

/**
 * e94: Bereich für Teamleitungen – Fakten zu den Teammitgliedern, keine Bewertungen. Sortiert nach Name.
 * Umsätze je Person sind bewusst (noch) nicht enthalten. e114: Ratecard-Level und VK-Tagessatz nebeneinander;
 * Aufgaben, Wochenfragen und Aktivität sind aus Datenschutzgründen entfernt.
 */
export default async function MeinTeamPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const teams = await ledTeams(actor);
  if (!teams.length) notFound();
  const own = await ledTeams(actor, { own: true });
  const ceo = hasRole(actor, "CEO");
  // e126: Geschäftsführung – Gesamtübersicht über alle Teams (Standard, wenn sie selbst kein Team leitet)
  const teamId = ceo && (sp.team === ALL_TEAMS || (!sp.team && !own.length)) ? ALL_TEAMS : teams.some((t) => t.id === sp.team) ? sp.team! : (own[0] ?? teams[0]!).id;
  let f;
  try {
    f = await teamFacts(actor, teamId);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }
  const card = await listRateCard(actor).catch(() => null);
  const revSync = (await loadTsSettings(actor.workspaceId)).revenueSync ?? null;
  const mayLoad = mocoEnabled() && hasRole(actor, "CEO");
  // e134: verlinkt wird nur, was die Person als Akte öffnen darf
  const openable = await (await import("@/modules/engagements/authz")).openableEngagementIds(actor, f.rows.flatMap((r) => [...r.engagements.map((e) => e.id), ...r.timesheets.missing.map((x) => x.id)]));
  const soon = new Date(Date.parse(`${f.today}T00:00:00Z`) + 56 * 86400000).toISOString().slice(0, 10);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">{f.team.all ? "Alle Mitarbeitenden" : `Mein Team: ${f.team.name}`}</h1>
        {teams.length > 1 && (
          <nav className="pills ml-auto" aria-label="Team">
            {ceo && <Link href={`/mein-team?team=${ALL_TEAMS}`} className="pill" aria-current={teamId === ALL_TEAMS ? "page" : undefined}>Alle</Link>}
            {teams.map((t) => <Link key={t.id} href={`/mein-team?team=${t.id}`} className="pill" aria-current={t.id === teamId ? "page" : undefined}>{t.name} <span className="pill-count">{t.members}</span></Link>)}
          </nav>
        )}
      </div>
      <p className="page-lead">Fakten zu deinen Teammitgliedern – Einsätze, Timesheets, Ratecard, VK-Satz, geleisteter Umsatz und Credits im laufenden Jahr. Keine Bewertungen, keine Inhalte aus den Kunden. {f.team.all ? "Alle Personen aus allen Teams in einer Liste." : f.team.fromMoco ? "Team und Leitung kommen aus Moco." : "Team von Hand gepflegt."}</p>

      <Feedback params={sp} />
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="muted">Umsatz aus Moco: {revSync ? `zuletzt geladen ${new Date(revSync.at).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" })}` : "noch nicht geladen – das macht der tägliche Abgleich in der Nacht"}.</span>
        {revSync?.note && <span style={{ color: revSync.ok ? "#8a5a00" : "var(--danger)" }}>{revSync.ok ? revSync.note : `Fehler: ${revSync.note}`}</span>}
        {mayLoad && <form action={revenueSyncAction} data-inline><input type="hidden" name="back" value={`/mein-team?team=${teamId}`} /><PendingButton className="btn btn-secondary btn-small" busy="Lade aus Moco … (kann beim ersten Mal ein paar Minuten dauern)">Jetzt aus Moco laden</PendingButton></form>}
      </div>

      <KpiRow>
        {/* e132: nur Hervorhebung – dieselben Zahlen */}
        <KpiTile value={f.summary.members} label="Teammitglieder" />
        <KpiTile value={f.summary.inEngagement} label="im Einsatz" />
        <KpiTile value={f.summary.withoutEngagement} label="ohne laufenden Einsatz" />
        <KpiTile value={f.summary.endingSoon} label={f.summary.endingSoon === 1 ? "Einsatz endet in 8 Wochen" : "Einsätze enden in 8 Wochen"} tone={f.summary.endingSoon ? "warn" : null} />
        <KpiTile value={f.summary.timesheetsMissing} label={`Timesheets ${monthLabel(f.month)} fehlen`} tone={f.summary.timesheetsMissing ? "warn" : null} />
      </KpiRow>

      <section className="card">
        <div className="table-wrap"><table className="list text-sm">
          <thead>
            <tr>
              <th>Person</th>
              {f.team.all && <th>Team</th>}
              <th>Einsätze</th>
              <th title={`Abrechnungsmonat ${monthLabel(f.month)}`}>Timesheets {monthLabel(f.month)}</th>
              <th title="Ratecard-Level und Ratecard-Tagessatz. Die eigene Ratecard und die anderer Teamleitungen pflegt die Geschäftsführung.">Ratecard</th>
              <th title="Verkaufs-Tagessatz der laufenden Einsätze (aktuelle Konditionen)">VK-Satz</th>
              <th style={{ textAlign: "right" }} title="Geleisteter Netto-Umsatz im laufenden Geschäftsjahr: abrechenbare Stunden laut Moco × Verkaufssatz des jeweiligen Projekts. Näherung – maßgeblich sind die Rechnungen.">Umsatz {f.today.slice(0, 4)} (netto)</th>
              <th title="Credits nach Vergütungsmodell: Fakturatage (8 Std. = 1) plus interne [Credit]-Projekte. 180 = 100 %; im Eintrittsjahr anteilig ab dem Eintrittsdatum.">Credits {f.today.slice(0, 4)}</th>
            </tr>
          </thead>
          <tbody>
            {f.rows.map((r) => (
              <tr key={r.userId}>
                <td style={{ minWidth: 170, whiteSpace: "nowrap" }}><strong>{r.name}</strong>{r.lead && <div className="muted text-xs">Leitung</div>}</td>
                {f.team.all && <td className="text-xs">{r.teams.length ? r.teams.join(", ") : <span className="muted">–</span>}</td>}
                <td style={{ minWidth: 200 }}>
                  {r.engagements.length === 0 ? <span className="muted">kein laufender Einsatz{r.freeSince ? ` · zuletzt bis ${fmtDate(r.freeSince)}` : ""}</span> : (
                    <ul className="space-y-0.5">{r.engagements.map((e) => <li key={e.id}>{openable.has(e.id) ? <Link href={`/einsaetze/${e.id}`} className="link">{e.accountName}</Link> : <span className="font-medium">{e.accountName}</span>} <span className="muted text-xs">· {e.future ? `startet ${fmtDate(e.start!)}` : statusLabel[e.status] ?? e.status}{e.end ? <> bis <span className={!e.future && e.end <= soon ? "tone-warn font-semibold" : undefined}>{fmtDate(e.end)}</span></> : " · offenes Ende"}</span></li>)}</ul>
                  )}
                </td>
                <td>{r.timesheets.expected === 0 ? <span className="muted">–</span> : <><span className={r.timesheets.uploaded < r.timesheets.expected ? "status status-warn" : "status status-ok"}>{r.timesheets.uploaded} von {r.timesheets.expected} hochgeladen</span>{r.timesheets.confirmed < r.timesheets.uploaded ? <span className="muted"> · {r.timesheets.uploaded - r.timesheets.confirmed} unbestätigt</span> : null}{r.timesheets.missing.length > 0 && (r.timesheets.expected > 1 || r.timesheets.missing.length !== r.engagements.length) ? <div className="muted text-xs">fehlt: {r.timesheets.missing.map((x, i) => <span key={x.id}>{i ? ", " : ""}{openable.has(x.id) ? <Link href={`/einsaetze/${x.id}`} className="link">{x.label}</Link> : <span className="font-medium">{x.label}</span>}</span>)}</div> : null}</>}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  {!r.rate.visible ? <span className="muted text-xs">{r.lead ? "pflegt die GF" : "–"}</span> : (
                    <>
                      {r.rate.level ? <><strong>{r.rate.level.code}</strong> {r.rate.level.title}{r.rate.level.dayRate != null && <div className="muted text-xs">{eur(r.rate.level.dayRate)} / Tag</div>}</> : <span className="muted">kein Level</span>}
                      {card && card.levels.length > 0 && (
                        <form action={setUserRateLevelAction} className="flex items-center gap-1 mt-1" data-inline>
                          <input type="hidden" name="userId" value={r.userId} /><input type="hidden" name="back" value={`/mein-team?team=${teamId}`} />
                          <select name="level" className="input" style={{ width: "auto", minWidth: "7.5rem", padding: "2px 22px 2px 6px" }} defaultValue={r.rate.level?.code ?? ""} aria-label={`Ratecard-Level ${r.name}`}>
                            <option value="">– kein –</option>
                            {card.levels.map((l) => <option key={l.code} value={l.code}>{l.code} · {l.title}</option>)}
                          </select>
                          <PendingButton className="btn btn-secondary btn-small" busy="…">Setzen</PendingButton>
                        </form>
                      )}
                      <form action={setEntryDateAction} className="flex items-center gap-1 mt-1" data-inline>
                        <input type="hidden" name="userId" value={r.userId} /><input type="hidden" name="back" value={`/mein-team?team=${teamId}`} />
                        <label className="muted text-xs" htmlFor={`ein-${r.userId}`}>Eintritt</label>
                        <input id={`ein-${r.userId}`} type="date" name="entryDate" className="input" style={{ width: "auto", padding: "2px 6px" }} defaultValue={r.entry ?? ""} title="Im Eintrittsjahr gelten Credit-Ziel und Soll anteilig ab diesem Tag. Leer = ganzes Jahr." />
                        <PendingButton className="btn btn-secondary btn-small" busy="…">Setzen</PendingButton>
                      </form>
                    </>
                  )}
                </td>
                <td style={{ whiteSpace: "nowrap" }}>{r.engagements.length === 0 ? <span className="muted">–</span> : (
                  <ul className="space-y-0.5">{r.engagements.map((e) => <li key={e.id} className={e.future ? "muted" : undefined}>{e.vkDay != null ? eur(e.vkDay) : <span className="muted">offen</span>}{r.engagements.length > 1 || e.future ? <span className="muted text-xs"> · {e.accountName}{e.future ? ` (ab ${fmtDate(e.start!)})` : ""}</span> : null}{e.vkNext ? <div className="muted text-xs">ab {fmtDate(e.vkNext.from)}: {eur(e.vkNext.vkDay)}</div> : null}</li>)}</ul>
                )}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                  {!r.revenue ? <span className="muted text-xs">{r.lead ? "sieht die GF" : "–"}</span> : r.revenue.hours === 0 ? <span className="muted">–</span> : (
                    <>ca. {eur(r.revenue.revenue)}<div className="muted text-xs">{Math.round(r.revenue.hours).toLocaleString("de-DE")} Std.{r.revenue.unpricedHours > 0 ? ` · ${Math.round(r.revenue.unpricedHours)} Std. ohne Satz` : ""}</div></>
                  )}
                </td>
                <td style={{ minWidth: 170 }}>
                  {!r.credits ? <span className="muted text-xs">{r.lead ? "sieht die GF" : "–"}</span> : (
                    <>
                      <div><strong>{r.credits.total.toLocaleString("de-DE", { maximumFractionDigits: 1 })}</strong> <span className="muted text-xs">· {r.credits.pct} %</span></div>
                      <CreditBar c={r.credits} compact />
                      <div className="muted text-xs">{r.credits.faktura.toLocaleString("de-DE", { maximumFractionDigits: 1 })} Faktura{r.credits.internal ? ` · ${r.credits.internal.toLocaleString("de-DE", { maximumFractionDigits: 1 })} intern` : ""}{r.credits.projects.some((p) => p.capped) ? " · gedeckelt" : ""}{r.credits.projects.some((p) => p.cap == null) ? " · Budget fehlt" : ""}{r.credits.projects.some((p) => p.state === "OFFEN") ? " · Abnahme offen" : ""}</div>
                      {r.creditsPrev && <div className="muted text-xs" title="Gesamtsicht des Vorjahres – sichtbar bis 31. Januar">{r.creditsPrev.year} gesamt: <strong>{r.creditsPrev.total.toLocaleString("de-DE", { maximumFractionDigits: 1 })}</strong> · {r.creditsPrev.pct} %</div>}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
        <p className="muted text-xs mt-2">Stand {fmtDate(f.today)}. Sortiert nach Name. Ratecard und VK stehen nebeneinander, ohne Wertung. Umsatz = abrechenbare Stunden laut Moco × Verkaufssatz des jeweiligen Projekts (netto, ca.; täglich aktualisiert). {card ? <Link href="/ratecard" className="link">Zur Ratecard</Link> : null} Einkäufe, Notizen und Einschätzungen bleiben bei den Rechten je Kunde.</p>
      </section>
    </div>
  );
}

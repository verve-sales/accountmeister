import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { DomainError } from "@/lib/errors";
import { fmtDate } from "@/lib/labels";
import { KpiRow, KpiTile } from "@/components/Kpi";
import { ledTeams, teamFacts } from "@/modules/teamlead/service";
import { monthLabel } from "@/modules/timesheets/service";

export const metadata = { title: "Mein Team" };

const statusLabel: Record<string, string> = { GEPLANT: "geplant", AKTIV: "läuft", PAUSIERT: "pausiert", ENDET: "endet" };

/**
 * e94: Bereich für Teamleitungen – Fakten zu den Teammitgliedern, keine Bewertungen. Sortiert nach Name.
 * Umsätze je Person sind bewusst (noch) nicht enthalten.
 */
export default async function MeinTeamPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const teams = await ledTeams(actor);
  if (!teams.length) notFound();
  const own = await ledTeams(actor, { own: true });
  const teamId = teams.some((t) => t.id === sp.team) ? sp.team! : (own[0] ?? teams[0]!).id;
  let f;
  try {
    f = await teamFacts(actor, teamId);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Mein Team: {f.team.name}</h1>
        {teams.length > 1 && (
          <nav className="pills ml-auto" aria-label="Team">
            {teams.map((t) => <Link key={t.id} href={`/mein-team?team=${t.id}`} className="pill" aria-current={t.id === teamId ? "page" : undefined}>{t.name} <span className="pill-count">{t.members}</span></Link>)}
          </nav>
        )}
      </div>
      <p className="muted text-sm">Fakten zu deinen Teammitgliedern – Einsätze, Timesheets, Aufgaben, Wochenfragen und Aktivität. Keine Bewertungen, keine Inhalte aus den Kunden. {f.team.fromMoco ? "Team und Leitung kommen aus Moco." : "Team von Hand gepflegt."}</p>

      <KpiRow>
        <KpiTile value={f.summary.members} label="Teammitglieder" />
        <KpiTile value={f.summary.inEngagement} label="im Einsatz" />
        <KpiTile value={f.summary.withoutEngagement} label="ohne laufenden Einsatz" />
        <KpiTile value={f.summary.endingSoon} label="Einsatz endet in 8 Wochen" />
        <KpiTile value={f.summary.timesheetsMissing} label={`Timesheets ${monthLabel(f.month)} fehlen`} />
        <KpiTile value={f.summary.tasksOverdue} label="überfällige Aufgaben" />
      </KpiRow>

      <section className="card">
        <div className="table-wrap"><table className="list text-sm">
          <thead>
            <tr>
              <th>Person</th>
              <th>Einsätze</th>
              <th title={`Abrechnungsmonat ${monthLabel(f.month)}`}>Timesheets {monthLabel(f.month)}</th>
              <th>Aufgaben</th>
              <th title="Wochenfragen der letzten vier Wochen">Wochenfragen</th>
              <th title={`Dokumentierte Ereignisse der letzten ${f.days} Tage (Beobachtungen, Aktionen, Vorschläge, Weeklys, Kontakte, Check-ins)`}>Aktivität {f.days} Tage</th>
            </tr>
          </thead>
          <tbody>
            {f.rows.map((r) => (
              <tr key={r.userId}>
                <td><strong>{r.name}</strong>{r.lead && <div className="muted text-xs">Leitung</div>}</td>
                <td>
                  {r.engagements.length === 0 ? <span className="muted">kein laufender Einsatz{r.freeSince ? ` · zuletzt bis ${fmtDate(r.freeSince)}` : ""}</span> : (
                    <ul className="space-y-0.5">{r.engagements.map((e) => <li key={e.id}><Link href={`/einsaetze/${e.id}`} className="link">{e.accountName}</Link> <span className="muted text-xs">· {statusLabel[e.status] ?? e.status}{e.end ? ` bis ${fmtDate(e.end)}` : " · offenes Ende"}</span></li>)}</ul>
                  )}
                </td>
                <td>{r.timesheets.expected === 0 ? <span className="muted">–</span> : <>{r.timesheets.uploaded} von {r.timesheets.expected} hochgeladen{r.timesheets.confirmed < r.timesheets.uploaded ? <span className="muted"> · {r.timesheets.uploaded - r.timesheets.confirmed} unbestätigt</span> : null}</>}</td>
                <td>{r.tasks.open} offen{r.tasks.overdue ? ` · ${r.tasks.overdue} überfällig` : ""}<div className="muted text-xs">{r.tasks.doneLast28} erledigt in 28 Tagen</div></td>
                <td>{r.asks.asked ? `${r.asks.answered} von ${r.asks.asked} beantwortet` : <span className="muted">nicht gefragt</span>}</td>
                <td>{r.activity ? <>{r.activity.total} <span className="muted text-xs">(davor {r.activity.previous}) · {r.activity.checkins} Check-ins · {r.activity.lastDays === null ? "noch nie aktiv" : r.activity.lastDays === 0 ? "heute aktiv" : `zuletzt vor ${r.activity.lastDays} Tagen`}</span></> : <span className="muted">–</span>}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
        <p className="muted text-xs mt-2">Stand {fmtDate(f.today)}. Sortiert nach Name. Aktivität zählt dokumentierte Ereignisse, keine Inhalte. Einkäufe, Notizen und Einschätzungen bleiben bei den Rechten je Kunde.</p>
      </section>
    </div>
  );
}

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { fmtDate, fmtDateTime } from "@/lib/labels";
import { canManagePilot, listFeedback, pilotOverview, verdictLabel } from "@/modules/timesheets/moco";
import { canUseBoard, monthLabel, previousMonth } from "@/modules/timesheets/service";
import { handleTimesheetFeedbackAction, timesheetPilotAction } from "../../actions";

export const metadata = { title: "Moco-Buchung" };

/**
 * e93: Pilot „Timesheets bucht Moco“ – Geschäftsführung und Backoffice wählen die Testpersonen, sehen den Stand der
 * Buchungen und die Rückmeldungen. Ein Monat mit ausgewählten Beratern, danach „alle“.
 */
export default async function PilotPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canManagePilot(actor))) notFound();
  const month = previousMonth();
  const [o, fb, board] = await Promise.all([pilotOverview(actor, month), listFeedback(actor), canUseBoard(actor)]);
  const open = fb.filter((f) => !f.handledAt && f.verdict !== "PASST");
  const passt = fb.filter((f) => f.verdict === "PASST").length;
  return (
    <div className="space-y-6" style={{ maxWidth: 980 }}>
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Moco-Buchung der Timesheets</h1>
        {board && <Link href="/abrechnung" className="link text-sm ml-auto">Zur Monatstafel</Link>}
      </div>
      <p className="muted text-sm">{o.settings.moco.mode === "ALLE" ? "Für alle" : o.settings.moco.mode === "PILOT" ? "Für die ausgewählten Personen" : "Wenn eingeschaltet,"} bucht die Anwendung bestätigte Timesheets je Tag in Moco – stellvertretend für die Person, nie doppelt: Stehen in Moco schon Einträge, die nicht von hier stammen, bucht sie nicht und meldet es. Beim Umbuchen löscht sie nur ihre eigenen Einträge. Wer hier bucht, sollte nicht mehr parallel über den Assistenten buchen.</p>
      <Feedback params={sp} />
      {!o.writeOn && <div className="callout" data-tone="warn"><div>Das Schreiben nach Moco ist auf dem Server ausgeschaltet – es wird nichts gebucht. Einschalten kann die Betriebsverwaltung; der Moco-Schlüssel braucht dafür Administrationsrechte, damit für andere Personen gebucht werden darf. <span className="muted text-xs" title="Servereinstellung MOCO_WRITE=on">Technik: Servereinstellung „MOCO_WRITE“.</span></div></div>}

      <section className="kpi-row" aria-label={`Stand ${monthLabel(month)}`}>
        <div className="kpi"><div className="kpi-value">{o.counts.inPilot}</div><div className="kpi-label">Timesheets {monthLabel(month)} mit Moco-Buchung{o.counts.offen ? ` · ${o.counts.offen} noch nicht bestätigt` : ""}</div></div>
        <div className="kpi"><div className="kpi-value" style={{ color: "#1f6b3a" }}>{o.counts.gebucht + o.counts.vorhanden}</div><div className="kpi-label">in Moco gebucht{o.counts.vorhanden ? ` (davon ${o.counts.vorhanden} standen schon drin)` : ""}</div></div>
        <div className="kpi"><div className="kpi-value" style={o.counts.konflikt + o.counts.fehler ? { color: "var(--danger)" } : undefined}>{o.counts.konflikt + o.counts.fehler}</div><div className="kpi-label">bestätigt, aber nicht gebucht</div></div>
        <div className="kpi"><div className="kpi-value">{open.length}</div><div className="kpi-label">offene Rückmeldungen · {passt}× „passt“</div></div>
      </section>

      {o.problems.length > 0 && (
        <section className="card">
          <h2 className="font-semibold mb-2">Nicht gebucht</h2>
          <ul className="text-sm space-y-1">{o.problems.map((p) => <li key={p.id}><Link href={`/einsaetze/${p.engagementId}`} className="link">{p.title}</Link> – <span className="muted">{p.error}</span></li>)}</ul>
          {board && <p className="muted text-xs mt-2">Bearbeiten in der <Link href={`/abrechnung?monat=${month}#ts-${o.problems[0]!.id}`} className="link">Monatstafel</Link> (Spalte Moco).</p>}
        </section>
      )}

      <section className="card">
        <h2 className="font-semibold mb-2">Wer bucht über die Anwendung</h2>
        <form action={timesheetPilotAction} className="space-y-3">
          <input type="hidden" name="back" value="/abrechnung/pilot" />
          <div className="flex flex-wrap gap-4 text-sm">
            {([["AUS", "niemand (aus)"], ["PILOT", "nur die ausgewählten Personen"], ["ALLE", "alle"]] as const).map(([k, v]) => (
              <label key={k} className="flex items-center gap-1"><input type="radio" name="mode" value={k} defaultChecked={o.settings.moco.mode === k} /> {v}</label>
            ))}
          </div>
          {/* Die Auswahl bleibt im Formular (sonst ginge sie beim Speichern verloren), ist aber nur bei „ausgewählte Personen“ aufgeklappt */}
          <details open={o.settings.moco.mode === "PILOT"}>
          <summary className="cursor-pointer text-sm">Auswahl der Personen ({o.settings.moco.pilot.length} gewählt) – gilt nur bei „nur die ausgewählten Personen“</summary>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-1 text-sm mt-2">
            {o.candidates.map((c) => (
              <label key={c.id} className="flex items-center gap-2">
                <input type="checkbox" name="pilot" value={c.id} defaultChecked={o.settings.moco.pilot.includes(c.id)} />
                <span>{c.displayName}{c.backoffice ? <span className="muted"> · Backoffice (Freelancer)</span> : null}{!c.mocoUserId ? <span style={{ color: "#8a5a00" }}> · nicht mit Moco verknüpft</span> : null}</span>
              </label>
            ))}
          </div>
          <p className="muted text-xs mt-2">Berater: ihre eigenen Timesheets. Backoffice: die Freelancer-Timesheets, die diese Person hochlädt oder bestätigt.</p>
          </details>
          <button className="btn btn-small" type="submit">Speichern</button>
        </form>
      </section>

      <section className="card">
        <h2 className="font-semibold mb-2">Schreibvorgänge in Moco – letzte 14 Tage ({o.writes.length})</h2>
        <p className="muted text-xs mb-2">Alles, was die Anwendung in Moco geschrieben oder gelöscht hat. Gebucht wird nur für die Person am Einsatz; für Geschäftsführung und Administration nur, wenn sie es selbst auslösen.</p>
        {o.writes.length === 0 ? <p className="empty">Keine Schreibvorgänge.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Wann</th><th>Wer</th><th>Was</th><th>Einsatz</th><th>Monat</th><th>Umfang</th></tr></thead>
            <tbody>{o.writes.map((w, i) => <tr key={i}><td style={{ whiteSpace: "nowrap" }}>{fmtDateTime(w.at)}</td><td>{w.who}</td><td>{w.what}</td><td><Link href={`/einsaetze/${w.engagementId}`} className="link">{w.title}</Link></td><td>{w.month}</td><td>{w.detail}</td></tr>)}</tbody>
          </table></div>
        )}
      </section>

      <section className="card">
        <h2 className="font-semibold mb-2">Rückmeldungen</h2>
        {fb.length === 0 ? <p className="empty">Noch keine Rückmeldungen.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Wann</th><th>Wer</th><th>Art</th><th>Zu</th><th>Rückmeldung</th><th></th></tr></thead>
            <tbody>{fb.map((f) => (
              <tr key={f.id} style={f.handledAt ? { opacity: 0.6 } : undefined}>
                <td style={{ whiteSpace: "nowrap" }}>{fmtDate(f.createdAt.toISOString().slice(0, 10))}</td>
                <td>{f.name}</td>
                <td><span className="status" data-tone={f.verdict === "PASST" ? "ok" : "warn"}>{verdictLabel[f.verdict] ?? f.verdict}</span></td>
                <td>{f.subject && f.engagementId ? <Link href={`/einsaetze/${f.engagementId}`} className="link">{f.subject}</Link> : <span className="muted">allgemein</span>}</td>
                <td>{f.note || <span className="muted">–</span>}</td>
                <td>{f.verdict === "PASST" ? null : f.handledAt ? <span className="muted text-xs">erledigt ({f.handledName})</span> : <form action={handleTimesheetFeedbackAction} data-inline><input type="hidden" name="id" value={f.id} /><button className="btn btn-secondary btn-small" type="submit">erledigt</button></form>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}

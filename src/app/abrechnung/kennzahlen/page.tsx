import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { fmtDate, fmtDateTime } from "@/lib/labels";
import { getCurrentActor } from "@/modules/identity/session";
import { RECHNUNG_FRIST_ARBEITSTAGE, backofficeKpis, canSeeBackofficeKpis, type InvoiceCase, type KpiLine } from "@/modules/kennzahlen/backoffice";
import { mocoEnabled, mocoInvoiceUrl } from "@/modules/moco/client";
import { canUseBoard, monthLabel } from "@/modules/timesheets/service";
import { refreshReceivablesAction } from "../../actions";

export const metadata = { title: "Backoffice-Kennzahlen" };

const eur = (n: number) => n.toLocaleString("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const pct = (v: number | null) => (v == null ? "–" : `${Math.round(v * 100)} %`);
const tone = (v: number | null) => (v == null ? undefined : v >= 0.95 ? "ok" : v >= 0.8 ? "warn" : "bad");
const who = (l: KpiLine) => `${l.person}${l.kind === "FREELANCER" ? " (Freelancer)" : ""} · ${l.accountName}`;

function Names({ label, lines, extra }: { label: string; lines: KpiLine[]; extra?: (l: KpiLine) => string }) {
  if (!lines.length) return null;
  return (
    <details className="text-sm" open={lines.length <= 8}>
      <summary className="cursor-pointer">{label} ({lines.length})</summary>
      <ul style={{ margin: ".3rem 0 0 1.1rem", listStyle: "disc" }}>{lines.map((l) => <li key={l.engagementId}><Link href={`/einsaetze/${l.engagementId}`}>{who(l)}</Link>{extra ? <span className="muted"> – {extra(l)}</span> : null}</li>)}</ul>
    </details>
  );
}

/**
 * e181: Die drei Kennzahlen des Backoffice auf einer Seite – für das Team Backoffice und die Geschäftsführung.
 * Gerechnet wird in kennzahlen/backoffice; die Seite zeigt nur an.
 */
export default async function BackofficeKennzahlenPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canSeeBackofficeKpis(actor))) notFound();
  const k = await backofficeKpis(actor);
  const board = await canUseBoard(actor);
  const r = k.receivables;
  return (
    <div className="space-y-6">
      <nav className="crumbs" aria-label="Pfad">{board ? <Link href="/abrechnung">Timesheets & Abrechnung</Link> : <span>Abrechnung</span>}<span>Kennzahlen</span></nav>
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Backoffice-Kennzahlen</h1>
        <span className="muted text-sm">Timesheets, Rechnungsstellung und offene Forderungen – für das Backoffice und die Geschäftsführung.</span>
      </div>
      <Feedback params={sp} />

      <section className="card space-y-3" id="timesheets">
        <h2 className="font-semibold">1 · Timesheets eingereicht</h2>
        <p className="muted text-xs" style={{ maxWidth: "52rem" }}>Soll ist jeder Einsatz, der im Monat lief – Freelancer und Interne. Ist sind die Einsätze, für die ein Timesheet hochgeladen ist.</p>
        <div className="table-wrap"><table className="list text-sm" data-noview>
          <thead><tr><th>Monat</th><th>Soll</th><th>Ist</th><th>Quote</th><th>Es fehlen</th></tr></thead>
          <tbody>{k.timesheets.map((m) => (
            <tr key={m.month}>
              <td><strong>{monthLabel(m.month)}</strong><div className="muted text-xs">{m.current ? `läuft noch · fällig bis ${fmtDate(m.due)}` : `fällig war ${fmtDate(m.due)}`}</div></td>
              <td>{m.expected}</td>
              <td>{m.received}</td>
              <td><strong className="kpi-tone" data-tone={m.current ? undefined : tone(m.share)}>{pct(m.share)}</strong></td>
              <td>{m.missing.length === 0 ? (m.expected ? <span className="muted">niemand</span> : <span className="muted">kein Einsatz im Monat</span>) : <Names label={m.current ? "noch nicht eingereicht" : "fehlen"} lines={m.missing} />}</td>
            </tr>
          ))}</tbody>
        </table></div>
        {board && <p className="text-sm"><Link href="/abrechnung?f=fehlt">Zur Monatstafel – fehlende Timesheets erinnern</Link></p>}
      </section>

      <section className="card space-y-3" id="rechnungen">
        <h2 className="font-semibold">2 · Rechnung innerhalb von {RECHNUNG_FRIST_ARBEITSTAGE} Arbeitstagen nach Timesheet-Eingang</h2>
        <p className="muted text-xs" style={{ maxWidth: "52rem" }}>Die Frist beginnt mit dem Hochladen des Timesheets und endet am dritten Arbeitstag danach; eine korrigierte Fassung beginnt sie neu. Abgerechnet heißt: Rechnung in Moco bzw. von Hand abgehakt; im Gutschriftverfahren zählt der Tag, an dem das Timesheet im Kundenportal eingereicht wurde („Gutschrift ausgelöst“). In die Quote zählen Timesheets, die abgerechnet sind oder deren Frist abgelaufen ist. Noch laufende Fristen und Timesheets in Klärung mit dem Kunden zählen nicht mit.</p>
        <div className="table-wrap"><table className="list text-sm" data-noview>
          <thead><tr><th>Abrechnungsmonat</th><th>Gezählt</th><th>Pünktlich</th><th>Quote</th><th>Offen oder verspätet</th></tr></thead>
          <tbody>{k.invoices.map((m) => (
            <tr key={m.month}>
              <td><strong>{monthLabel(m.month)}</strong><div className="muted text-xs">{m.sheets} {m.sheets === 1 ? "Timesheet" : "Timesheets"} eingegangen{m.pending ? ` · ${m.pending} noch in der Frist` : ""}{m.clarify ? ` · ${m.clarify} in Klärung` : ""}</div></td>
              <td>{m.counted}</td>
              <td>{m.onTime}</td>
              <td><strong className="kpi-tone" data-tone={tone(m.share)}>{pct(m.share)}</strong></td>
              <td>
                {m.overdue.length + m.late.length === 0 ? <span className="muted">{m.counted ? "nichts" : "–"}</span> : null}
                <Names label="nicht abgerechnet, Frist abgelaufen" lines={m.overdue} extra={(l) => { const c = l as InvoiceCase; return `Timesheet vom ${fmtDate(c.received)}${c.unconfirmed ? " (noch zu bestätigen)" : ""}, fällig ${fmtDate(c.due)}, ${c.daysLate} ${c.daysLate === 1 ? "Arbeitstag" : "Arbeitstage"} darüber`; }} />
                <Names label="verspätet abgerechnet" lines={m.late} extra={(l) => { const c = l as InvoiceCase; return `Timesheet vom ${fmtDate(c.received)}, abgerechnet am ${fmtDate(c.billed!)} (${c.daysLate} ${c.daysLate === 1 ? "Arbeitstag" : "Arbeitstage"} zu spät)`; }} />
              </td>
            </tr>
          ))}</tbody>
        </table></div>
        {board && <p className="text-sm"><Link href="/abrechnung?f=abrechnen">Zur Monatstafel – abzurechnende Timesheets</Link></p>}
      </section>

      <section className="card space-y-3" id="forderungen">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 className="font-semibold">3 · Ausstehende Forderungen</h2>
          <span className="muted text-sm">{r.fetchedAt ? `Stand aus Moco: ${fmtDateTime(r.fetchedAt)}` : "noch kein Abruf aus Moco"}</span>
          {mocoEnabled() && <form action={refreshReceivablesAction} className="ml-auto" data-inline><PendingButton className="btn btn-secondary btn-small" busy="Moco wird gelesen …">Jetzt aus Moco holen</PendingButton></form>}
        </div>
        {r.note && <p className="text-sm" style={{ color: "var(--warn)" }}>{r.ok || !r.fetchedAt ? r.note : `Der letzte Abruf ist gescheitert: ${r.note}${r.count ? " Angezeigt wird der letzte gute Stand." : ""}`}</p>}
        {r.currencies.length > 1 && <p className="text-sm" style={{ color: "var(--warn)" }}>Die offenen Rechnungen lauten auf mehrere Währungen ({r.currencies.join(", ")}) – die Summen addieren die Beträge ohne Umrechnung.</p>}
        {r.count === 0 ? <p className="empty">{r.fetchedAt && r.ok ? "Keine offenen Rechnungen in Moco." : r.fetchedAt ? "Im letzten guten Stand gab es keine offenen Rechnungen." : mocoEnabled() ? "Noch keine Daten – „Jetzt aus Moco holen“ liest die offenen Rechnungen." : "Keine Daten – Moco ist in dieser Umgebung nicht angebunden."}</p> : (
          <>
            <div className="kpi-row">
              <div className="kpi"><div className="kpi-value">{eur(r.total)}</div><div className="kpi-label">offen aus {r.count} {r.count === 1 ? "Rechnung" : "Rechnungen"} (brutto, Gutschriften abgezogen)</div></div>
              <div className={`kpi${r.overdueCount ? " kpi-warn" : ""}`}><div className="kpi-value">{eur(r.overdueTotal)}</div><div className="kpi-label">davon überfällig · {r.overdueCount} {r.overdueCount === 1 ? "Rechnung" : "Rechnungen"}</div></div>
            </div>
            <div className="table-wrap"><table className="list text-sm" data-noview>
              <thead><tr><th>Rechnungsmonat</th><th>Offene Rechnungen</th><th>Offener Betrag</th><th>davon überfällig</th></tr></thead>
              <tbody>{r.months.map((m) => (
                <tr key={m.month}><td><strong>{monthLabel(m.month)}</strong></td><td>{m.count}</td><td>{eur(m.open)}</td><td>{m.overdueCount ? <span className="kpi-tone" data-tone="bad">{eur(m.overdueOpen)} ({m.overdueCount})</span> : <span className="muted">–</span>}</td></tr>
              ))}</tbody>
            </table></div>
            {r.overdue.length > 0 && (
              <details className="text-sm" open={r.overdue.length <= 10}>
                <summary className="cursor-pointer">Überfällige Rechnungen ({r.overdue.length})</summary>
                <div className="table-wrap mt-1"><table className="list text-sm" data-noview>
                  <thead><tr><th>Rechnung</th><th>Kunde</th><th>Datum</th><th>Fällig</th><th>Offen</th><th>Tage überfällig</th></tr></thead>
                  <tbody>{r.overdue.map((i) => { const url = mocoInvoiceUrl(i.id); return (
                    <tr key={i.id}><td>{url ? <a href={url} target="_blank" rel="noreferrer">{i.identifier}</a> : i.identifier}<div className="muted text-xs">{i.title}</div></td><td>{i.customer ?? <span className="muted">–</span>}</td><td>{fmtDate(i.date)}</td><td>{i.dueDate ? fmtDate(i.dueDate) : "–"}</td><td>{eur(i.open)}</td><td>{i.daysOverdue || "–"}</td></tr>
                  ); })}</tbody>
                </table></div>
              </details>
            )}
          </>
        )}
        <p className="muted text-xs" style={{ maxWidth: "52rem" }}>Offen sind in Moco versendete, teilweise bezahlte und überfällige Rechnungen der letzten drei Jahre; bei teilweise bezahlten ist der Zahlungseingang abgezogen. Moco führt Rechnungen und Zahlungen – hier wird nur gelesen, einmal täglich und auf Knopfdruck.</p>
      </section>
    </div>
  );
}

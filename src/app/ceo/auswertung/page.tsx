import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { canSeeGfReport, gfReport } from "@/modules/reporting/gf";
import { fmtDate } from "@/lib/labels";

export const metadata = { title: "Auswertung" };

const eur = (n: number) => `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 }).format(n)} €`;
const pct = (x: number | null) => (x == null ? "–" : `${Math.round(x * 100)} %`);
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("de-DE", { month: "long", year: "numeric", timeZone: "UTC" });

/** e151: Auswertung mit Marge – ausschließlich für die Geschäftsführung; alle anderen bekommen „nicht gefunden“. */
export default async function GfAuswertungPage() {
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!canSeeGfReport(actor)) notFound();
  const r = await gfReport(actor);
  const maxMonth = Math.max(1, ...r.months.map((m) => m.undecided + m.decided));
  return (
    <div className="space-y-6">
      <nav className="crumbs" aria-label="Pfad"><Link href="/ziele">Steuerung</Link><span>Auswertung</span></nav>
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Auswertung</h1>
        <span className="muted text-sm">Umsatz, Marge, auslaufender Umsatz und Auslastung – nur für die Geschäftsführung sichtbar.</span>
      </div>
      <div className="kpi-row">
        <div className="kpi"><div className="kpi-value">{eur(r.totals.revenue)}</div><div className="kpi-label">Planumsatz je Monat aus {r.totals.engagements} laufenden Einsätzen{r.actual.sheetsConfirmed + r.actual.sheetsProvisional > 0 ? ` · Ist ${r.actual.month.split("-").reverse().join("/")}: ${eur(r.actual.confirmed)} aus ${r.actual.sheetsConfirmed} bestätigten Timesheets${r.actual.provisional ? `, ${eur(r.actual.provisional)} vorläufig (${r.actual.sheetsProvisional})` : ""}` : ""}</div></div>
        <div className="kpi"><div className="kpi-value">{eur(r.totals.margin)}</div><div className="kpi-label">Marge je Monat aus Freelancer-Einsätzen · {pct(r.totals.marginShare)} vom Freelancer-Umsatz</div></div>
        <div className={`kpi${r.months[0] && r.months[0].undecided + (r.months[1]?.undecided ?? 0) > 0 ? " kpi-warn" : ""}`}><div className="kpi-value">{eur((r.months[0]?.undecided ?? 0) + (r.months[1]?.undecided ?? 0))}</div><div className="kpi-label">Umsatz je Monat, der in diesem und im nächsten Monat ohne Entscheidung ausläuft</div></div>
        <div className="kpi"><div className="kpi-value">{pct(r.utilization)}</div><div className="kpi-label">der Internen im Einsatz ({r.internals.filter((i) => i.running.length > 0).length} von {r.internals.length})</div></div>
      </div>

      <section className="card">
        <h2 className="font-semibold mb-2">Umsatz und Marge je Kunde <span className="muted text-sm font-normal">– je Monat, aus den laufenden Einsätzen</span></h2>
        {r.customers.length === 0 ? <p className="empty">Kein laufender Einsatz.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Kunde</th><th style={{ textAlign: "right" }}>Einsätze</th><th style={{ textAlign: "right" }}>Umsatz</th><th style={{ textAlign: "right" }}>davon Freelancer</th><th style={{ textAlign: "right" }}>Einkauf</th><th style={{ textAlign: "right" }}>Marge</th><th style={{ textAlign: "right" }}>Marge in %</th></tr></thead>
            <tbody>
              {r.customers.map((c) => (
                <tr key={c.accountId}>
                  <td><Link href={`/kunden/${c.accountId}`}>{c.accountName}</Link>{c.withoutEk > 0 && <div className="text-xs" style={{ color: "#8a5a00" }}>{c.withoutEk} Freelancer-{c.withoutEk === 1 ? "Einsatz" : "Einsätze"} ohne Einkaufssatz – nicht in der Marge</div>}</td>
                  <td style={{ textAlign: "right" }}>{c.engagements}<div className="muted text-xs">{c.freelancers} Freelancer · {c.internals} intern</div></td>
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{eur(c.revenue)}</td>
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{c.freelancerRevenue ? eur(c.freelancerRevenue) : "–"}</td>
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{c.cost ? eur(c.cost) : "–"}</td>
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600 }}>{c.margin != null ? eur(c.margin) : "–"}</td>
                  <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{pct(c.marginShare)}</td>
                </tr>
              ))}
              <tr style={{ fontWeight: 600 }}>
                <td>Summe</td><td style={{ textAlign: "right" }}>{r.totals.engagements}</td><td style={{ textAlign: "right" }}>{eur(r.totals.revenue)}</td><td style={{ textAlign: "right" }}>{eur(r.totals.freelancerRevenue)}</td><td style={{ textAlign: "right" }}>{eur(r.totals.cost)}</td><td style={{ textAlign: "right" }}>{eur(r.totals.margin)}</td><td style={{ textAlign: "right" }}>{pct(r.totals.marginShare)}</td>
              </tr>
            </tbody>
          </table></div>
        )}
      </section>

      <section className="card">
        <h2 className="font-semibold mb-2">Auslaufender Umsatz <span className="muted text-sm font-normal">– Monatsumsatz der Einsätze, die im jeweiligen Monat enden</span></h2>
        <table className="list text-sm">
          <thead><tr><th>Monat</th><th style={{ textAlign: "right" }}>Einsätze</th><th style={{ textAlign: "right" }}>ohne Entscheidung</th><th style={{ textAlign: "right" }}>Verlängerung entschieden</th><th style={{ width: "40%" }}></th></tr></thead>
          <tbody>
            {r.months.map((m) => (
              <tr key={m.month}>
                <td>{monthName(m.month)}</td>
                <td style={{ textAlign: "right" }}>{m.count}</td>
                <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: m.undecided ? "#8a5a00" : undefined, fontWeight: m.undecided ? 600 : undefined }}>{m.undecided ? eur(m.undecided) : "–"}</td>
                <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{m.decided ? eur(m.decided) : "–"}</td>
                <td><div className="bar2" role="img" aria-label={`${monthName(m.month)}: ohne Entscheidung ${eur(m.undecided)}, entschieden ${eur(m.decided)}`}><span data-kind="open" style={{ width: `${(m.undecided / maxMonth) * 100}%` }} /><span data-kind="done" style={{ width: `${(m.decided / maxMonth) * 100}%` }} /></div></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted text-xs mt-2">Gelb: ohne Entscheidung · Grau: Verlängerung bestätigt, abgelehnt oder umgesetzt. Bearbeiten unter <Link href="/einsaetze/verlaengerungen">Verlängerungen</Link>.</p>
      </section>

      <section className="card">
        <h2 className="font-semibold mb-2">Auslastung der Internen <span className="muted text-sm font-normal">– wer läuft, wer ist frei</span></h2>
        {r.internals.length === 0 ? <p className="empty">Keine internen Personen mit Einsatz in den letzten zwölf Monaten.</p> : (
          <table className="list text-sm">
            <thead><tr><th>Person</th><th>Stand</th><th>Einsatz</th></tr></thead>
            <tbody>
              {r.internals.map((i) => (
                <tr key={i.userId}>
                  <td>{i.name}</td>
                  <td>{i.running.length ? <span className="status" data-tone="ok">im Einsatz</span> : <span className="status" data-tone="warn">ohne Einsatz</span>}</td>
                  <td>{i.running.length ? i.running.map((x, k) => <div key={k}>{x.accountName}{x.end ? <span className="muted"> · bis {fmtDate(x.end)}</span> : null}</div>) : <span className="muted">{i.lastEnd ? `letzter Einsatz endete ${fmtDate(i.lastEnd)}` : "noch kein Einsatz gestartet"}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <p className="muted text-xs">Rechnung (Plan): Tagessatz (Stundensatz × 8) × Plantage, aus dem heute geltenden Satz. Plantage sind höchstens 18 je Person und Monat, anteilig nach vereinbartem Umfang; hat eine Person mehrere Einsätze, teilen sie sich die 18 Tage. Ein Kontingent begrenzt den Plan auf den Rest, der nach den Timesheets noch offen ist; pausierte Einsätze zählen nicht. Ist: Stunden der Timesheets × Verkaufssatz – bestätigte zählen, noch nicht bestätigte stehen als vorläufig. Gezählt werden gestartete Einsätze, deren Ende nicht überschritten ist. Marge = Verkauf − Einkauf, nur für Freelancer-Einsätze mit hinterlegtem Einkaufssatz; Interne haben keinen Einkaufssatz. Geplante, noch nicht gestartete Einsätze zählen nicht mit. Jeder Aufruf dieser Seite wird protokolliert.</p>
    </div>
  );
}

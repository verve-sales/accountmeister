import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { canSeeMarge, monatsmarge, type MargeRow } from "@/modules/kennzahlen/marge";
import { fmtHours } from "@/modules/timesheets/parse";
import { monthLabel, previousMonth } from "@/modules/timesheets/service";
import { todayIso } from "@/modules/work/calendar";

export const metadata = { title: "Monatsmarge" };

const eur = (n: number | null) => (n == null ? "–" : `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 }).format(n)} €`);
const rate = (n: number | null) => (n == null ? "–" : new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2 }).format(n));
const pct = (v: number | null) => (v == null ? "–" : `${Math.round(v * 100)} %`);
const diff = (a: number | null, b: number | null) => (a == null || b == null ? null : a - b);
const signed = (n: number | null, f: (x: number) => string) => (n == null ? "–" : `${n > 0 ? "+" : n < 0 ? "−" : "±"}${f(Math.abs(n))}`);
const SHEET: Record<MargeRow["sheet"], string> = { BESTAETIGT: "bestätigt", VORLAEUFIG: "vorläufig", FEHLT: "fehlt" };
const right = { textAlign: "right" as const, whiteSpace: "nowrap" as const, fontVariantNumeric: "tabular-nums" as const };

/**
 * e182: Monatsmarge der Freelancer – nur für die Geschäftsführung. Ist aus den Timesheets, Soll aus dem Planumsatz,
 * dazu das Restkontingent. Gerechnet wird in kennzahlen/marge; die Seite zeigt nur an.
 */
export default async function MargePage({ searchParams }: { searchParams: Promise<{ monat?: string }> }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!canSeeMarge(actor)) notFound();
  const today = todayIso();
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.monat ?? "") && sp.monat! <= today.slice(0, 7) ? sp.monat! : previousMonth(today);
  const r = await monatsmarge(actor, month, today);
  const s = r.confirmed;
  const all = r.withProvisional;
  const prev = previousMonth(`${month}-15`);
  const next = month < today.slice(0, 7) ? new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 7) : null;
  return (
    <div className="space-y-6">
      <nav className="crumbs" aria-label="Pfad"><Link href="/ziele">Steuerung</Link><Link href="/ceo/auswertung">Auswertung</Link><span>Monatsmarge</span></nav>
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Monatsmarge der Freelancer</h1>
        <span className="muted text-sm">nur für die Geschäftsführung sichtbar</span>
        <span className="ml-auto flex gap-2 items-center text-sm">
          <Link className="btn btn-secondary btn-small" href={`/ceo/marge?monat=${prev}`}>← {monthLabel(prev)}</Link>
          <strong>{monthLabel(month)}{month === today.slice(0, 7) ? " (läuft)" : ""}</strong>
          {next ? <Link className="btn btn-secondary btn-small" href={`/ceo/marge?monat=${next}`}>{monthLabel(next)} →</Link> : null}
        </span>
      </div>

      <div className="kpi-row">
        <div className="kpi"><div className="kpi-value">{eur(s.margin)}</div><div className="kpi-label">Marge Ist · {pct(s.marginShare)} vom Umsatz · aus {r.counts.confirmed} bestätigten Timesheets mit Einkaufssatz{r.counts.provisional ? ` · mit ${r.counts.provisional} vorläufigen: ${eur(all.margin)}` : ""}</div></div>
        <div className="kpi"><div className="kpi-value">{eur(s.revenue)}</div><div className="kpi-label">Umsatz Ist · Einkauf {eur(s.cost)} · {fmtHours(s.hours)} Std.</div></div>
        <div className="kpi"><div className="kpi-value">{eur(s.planMargin)}</div><div className="kpi-label">Marge Soll · Planumsatz {eur(s.planRevenue)} · {month === today.slice(0, 7) ? "Monat läuft – noch kein Vergleich" : `Abweichung Ist (mit vorläufigen) − Soll: ${signed(diff(all.margin, s.planMargin), (n) => eur(n))}`}</div></div>
        <div className={`kpi${r.counts.missing + r.counts.withoutEk ? " kpi-warn" : ""}`}><div className="kpi-value">{r.counts.missing}</div><div className="kpi-label">{r.counts.missing === 1 ? "Timesheet fehlt" : "Timesheets fehlen"} von {r.counts.engagements}{r.counts.withoutEk ? ` · ${r.counts.withoutEk} ohne Einkaufssatz` : ""}{r.counts.withoutVk ? ` · ${r.counts.withoutVk} ohne Verkaufssatz` : ""}</div></div>
      </div>

      <section className="card space-y-3">
        <h2 className="font-semibold">Je Freelancer und Einsatz</h2>
        {r.rows.length === 0 ? <p className="empty">Kein Freelancer-Einsatz in diesem Monat.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Freelancer</th><th>Kunde</th><th>Timesheet</th><th style={right}>Std. Ist</th><th style={right}>Std. Soll</th><th style={right}>VK/Std.</th><th style={right}>EK/Std.</th><th style={right}>Umsatz</th><th style={right}>Einkauf</th><th style={right}>Marge</th><th style={right}>Marge %</th><th style={right}>Marge Soll</th><th>Kontingent</th></tr></thead>
            <tbody>
              {r.rows.map((x) => (
                <tr key={x.engagementId}>
                  <td><Link href={`/einsaetze/${x.engagementId}`}><strong>{x.freelancer}</strong></Link></td>
                  <td>{x.accountName}</td>
                  <td>{x.sheet === "FEHLT" ? <span className="kpi-tone" data-tone="bad">fehlt</span> : x.sheet === "VORLAEUFIG" ? <span className="kpi-tone" data-tone="warn">vorläufig</span> : SHEET[x.sheet]}</td>
                  <td style={right}>{x.hours == null ? "–" : fmtHours(x.hours)}</td>
                  <td style={right}>{x.planHours == null ? "–" : fmtHours(x.planHours)}{x.hours != null && x.planHours != null ? <div className="muted text-xs">{signed(x.hours - x.planHours, (n) => fmtHours(n))}</div> : null}</td>
                  <td style={right}>{rate(x.vkHour)}</td>
                  <td style={right}>{x.ekHour == null ? <span className="kpi-tone" data-tone="bad">fehlt</span> : rate(x.ekHour)}</td>
                  <td style={right}>{eur(x.revenue)}</td>
                  <td style={right}>{eur(x.cost)}</td>
                  <td style={right}><strong>{eur(x.margin)}</strong></td>
                  <td style={right}>{pct(x.marginShare)}</td>
                  <td style={right}>{eur(x.planMargin)}{x.margin != null && x.planMargin != null ? <div className="muted text-xs">{signed(x.margin - x.planMargin, (n) => eur(n))}</div> : null}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{x.quota ? <>{rate(x.quota.left)} von {rate(x.quota.total)} Tagen offen<div className="muted text-xs">{rate(x.quota.used)} verbraucht{x.quota.left === 0 ? " · aufgebraucht" : ""}</div></> : <span className="muted">–</span>}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}><strong>Summe</strong> <span className="muted text-xs">nur Zeilen mit Einkaufssatz · Ist: bestätigt und vorläufig · Soll: alle Einsätze des Monats</span></td>
                <td style={right}><strong>{fmtHours(all.hours)}</strong></td><td style={right}><strong>{fmtHours(all.planHours)}</strong></td><td /><td />
                <td style={right}><strong>{eur(all.revenue)}</strong></td><td style={right}><strong>{eur(all.cost)}</strong></td><td style={right}><strong>{eur(all.margin)}</strong></td><td style={right}><strong>{pct(all.marginShare)}</strong></td><td style={right}><strong>{eur(all.planMargin)}</strong></td><td />
              </tr>
            </tfoot>
          </table></div>
        )}
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Verlauf · sechs Monate</h2>
        <div className="table-wrap"><table className="list text-sm" data-noview data-nofilter data-noexport>
          <thead><tr><th>Monat</th><th style={right}>Umsatz</th><th style={right}>Einkauf</th><th style={right}>Marge</th><th style={right}>Marge %</th><th style={right}>Timesheets</th></tr></thead>
          <tbody>{r.history.map((m) => (
            <tr key={m.month}><td><Link href={`/ceo/marge?monat=${m.month}`}>{monthLabel(m.month)}</Link></td><td style={right}>{eur(m.revenue)}</td><td style={right}>{eur(m.cost)}</td><td style={right}><strong>{eur(m.margin)}</strong></td><td style={right}>{pct(m.marginShare)}</td><td style={right}>{m.sheets}{m.missing ? <span className="kpi-tone" data-tone="bad"> · {m.missing} fehlen</span> : null}</td></tr>
          ))}</tbody>
        </table></div>
      </section>

      <p className="muted text-xs" style={{ maxWidth: "58rem" }}>Ist: Stunden des Timesheets × Satz je Stunde (Tagessatz ÷ 8). Es gilt der Satz vom Monatsletzten, im laufenden Monat der von heute – ändert sich ein Satz mitten im Monat, zählt der spätere für den ganzen Monat. Marge = Umsatz − Einkauf; ohne Einkaufssatz gibt es keine Marge, die Zeile zählt in keiner Summe. Die Kacheln oben zählen nur bestätigte Timesheets, Summenzeile und Verlauf auch die vorläufigen. Soll: Planstunden nach den Regeln des Planumsatzes (höchstens 18 Tage je Person, anteilig nach Umfang, begrenzt durch das Restkontingent) × dieselben Sätze, anteilig für den Teil des Monats, in dem der Einsatz lief; ob ein Einsatz pausiert war, wird dabei nach seinem heutigen Status beurteilt. Kontingent: verbraucht bis einschließlich dieses Monats. Interne haben keinen Einkaufssatz und stehen hier nicht. Jeder Aufruf dieser Seite wird protokolliert.</p>
    </div>
  );
}

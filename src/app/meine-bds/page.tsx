import Link from "next/link";
import { Segmented } from "@/components/ViewSwitch";
import { PendingButton } from "@/components/PendingButton";
import { canLeadDevelopment } from "@/modules/development/service";
import { proposeDevelopmentAction } from "../actions";
import { pl } from "@/lib/labels";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { bdComparison, buildPortfolio, canBrowsePortfolio } from "@/modules/portfolio/service";
import { HealthBadge } from "@/components/HealthBadge";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { fmtDate, agoLabel } from "@/lib/labels";

const RED = "var(--danger)";

export default async function MeineBdsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!canBrowsePortfolio(actor)) notFound();
  const { byBd, rows } = await buildPortfolio(actor);
  const cmp = byBd.length > 0 ? await bdComparison(actor).catch(() => []) : [];
  const mayLead = canLeadDevelopment(actor);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Kunden</h1>
        <Segmented label="Ansicht der Kunden" className="ml-auto" items={[{ href: "/kunden", label: "Alle Kunden", active: false }, { href: "/meine-bds", label: "Nach BD zum Durchgehen", active: true }]} />
        <span className="muted text-sm w-full">{pl(rows.length, "Kunde", "Kunden")} mit Projekt bei {pl(byBd.length, "BD", "BDs")} – eine Zeile je Kunde, Klick öffnet die Kurzfassung zum Durchgehen.</span>
      </div>
      <Feedback params={sp} />
      {byBd.length === 0 && <p className="card muted text-sm">Keine zugeordneten Kunden.</p>}
      {/* e140: die BDs nebeneinander – Zählungen und Werte, keine Bewertung von Personen */}
      {cmp.length > 0 && (
        <section className="card">
          <h2 className="font-semibold mb-1">{cmp.length > 1 ? "BDs im Vergleich" : "BD im Überblick"}</h2>
          <p className="legend text-xs mb-2"><span><i style={{ background: "var(--danger)" }} />gefährdet</span><span><i style={{ background: "#c98a1b" }} />wackelig</span><span><i style={{ background: "#2f8a4a" }} />sattelfest</span><span><i style={{ background: "var(--surface-3)" }} />zu wenig Daten</span></p>
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>BD</th><th style={{ textAlign: "right" }}>Kunden</th><th style={{ textAlign: "right" }}>Einsätze</th><th>Health-Check der Kunden</th><th style={{ textAlign: "right" }}>Aufgaben überfällig</th><th style={{ textAlign: "right" }}>Verlängerungsquote im Quartal</th><th style={{ textAlign: "right" }}>Pipeline gewichtet je Monat</th></tr></thead>
            <tbody>
              {cmp.map((c) => {
                const n = c.health.red + c.health.yellow + c.health.green + c.health.unknown || 1;
                return (
                  <tr key={c.bdUserId ?? "ohne"}>
                    <td><a href={`#bd-${c.bdUserId ?? "ohne"}`}><strong>{c.bdName}</strong></a></td>
                    <td style={{ textAlign: "right" }}>{c.accounts}</td>
                    <td style={{ textAlign: "right" }}>{c.running}</td>
                    <td style={{ minWidth: 180 }}>
                      <div className="health-dist" role="img" aria-label={`${c.health.red} gefährdet, ${c.health.yellow} wackelig, ${c.health.green} sattelfest, ${c.health.unknown} zu wenig Daten`}>
                        {c.health.red > 0 && <span style={{ width: `${(c.health.red / n) * 100}%`, background: "var(--danger)" }} />}
                        {c.health.yellow > 0 && <span style={{ width: `${(c.health.yellow / n) * 100}%`, background: "#c98a1b" }} />}
                        {c.health.green > 0 && <span style={{ width: `${(c.health.green / n) * 100}%`, background: "#2f8a4a" }} />}
                        {c.health.unknown > 0 && <span style={{ width: `${(c.health.unknown / n) * 100}%`, background: "var(--surface-3)" }} />}
                      </div>
                      <div className="muted text-xs">{[c.health.red ? `${c.health.red} gefährdet` : null, c.health.yellow ? `${c.health.yellow} wackelig` : null, c.health.green ? `${c.health.green} sattelfest` : null, c.health.unknown ? `${c.health.unknown} ohne Daten` : null].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td style={{ textAlign: "right", color: c.overdueTasks ? "var(--danger)" : undefined, fontWeight: c.overdueTasks ? 600 : undefined }}>{c.overdueTasks}</td>
                    <td style={{ textAlign: "right" }}>{c.renewals.quote == null ? <span className="muted">noch keine Entscheidung</span> : <>{c.renewals.quote} %<div className="muted text-xs">{c.renewals.confirmed} von {c.renewals.confirmed + c.renewals.rejected}</div></>}</td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{c.pipelineWeighted ? `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 }).format(c.pipelineWeighted)} €` : <span className="muted">ohne Satz</span>}<div className="muted text-xs">{c.pipelineCount} {c.pipelineCount === 1 ? "Chance" : "Chancen"}</div></td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        </section>
      )}
      {byBd.map((g) => (
        <section key={g.bdName} className="card" id={`bd-${g.bdUserId ?? "ohne"}`}>
          <div className="flex flex-wrap items-baseline gap-3 mb-2"><h2 className="font-semibold">{g.bdName} <span className="muted text-sm font-normal">· {pl(g.rows.length, "Kunde", "Kunden")} · {g.rows.reduce((n, r) => n + r.runningEngagements, 0)} Einsätze laufend und geplant · {g.rows.reduce((n, r) => n + r.chancesInWork + r.chancesAnticipated, 0)} offene Chancen{g.rows.some((r) => r.chancesAnticipated) ? ` (davon ${g.rows.reduce((n, r) => n + r.chancesAnticipated, 0)} antizipiert)` : ""}</span></h2>{mayLead && g.bdUserId && <form action={proposeDevelopmentAction} className="ml-auto" data-inline><input type="hidden" name="bdUserId" value={g.bdUserId} /><PendingButton className="btn btn-secondary btn-small" busy="Lese das Lagebild …">Vorschläge für {g.bdName.replace(/ \(.*\)$/, "")} (KI)</PendingButton></form>}</div>
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Kunde</th><th>Team</th><th>Einsätze</th><th>Nächstes Ende</th><th>Chancen</th><th>Letzter Kontakt</th><th>Offen</th><th>Health-Check</th></tr></thead>
            <tbody>
              {g.rows.map((r) => (
                <tr key={r.accountId}>
                  <td><Link href={`/meine-bds/${r.accountId}`}><strong>{r.accountName}</strong></Link><div className="muted text-xs">{r.nextStep}</div></td>
                  <td className="text-xs">{r.ankerNames.length ? `Kontaktpate ${r.ankerNames.join(", ")}` : <span style={{ color: "#b7791f" }}>kein Kontaktpate</span>}</td>
                  <td style={{ fontVariantNumeric: "tabular-nums" }}>{r.runningEngagements}</td>
                  <td className="text-xs" style={{ whiteSpace: "nowrap" }}>{r.nextEnd ? <>{fmtDate(r.nextEnd)}{r.nextEndPerson ? <div className="muted">{r.nextEndPerson}</div> : null}</> : <span className="muted">–</span>}</td>
                  <td className="text-xs">{r.chancesInWork} in Arbeit{r.chancesAnticipated ? <span className="muted"> · {r.chancesAnticipated} antizipiert</span> : null}</td>
                  <td className="text-xs" style={r.daysSinceActivity > 14 ? { color: RED, fontWeight: 600 } : undefined}>{agoLabel(r.daysSinceActivity)}</td>
                  <td className="text-xs">{r.openDecisions ? <span style={{ color: "#b7791f", fontWeight: 600 }}>{pl(r.openDecisions, "Verlängerung", "Verlängerungen")}</span> : <span className="muted">–</span>}</td>
                  <td><HealthBadge score={r.health.score} level={r.health.level} coverage={r.health.coverage} /></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </section>
      ))}
      <p className="muted text-xs">Letzter Kontakt = jüngstes dokumentiertes Ereignis (Weekly, Beobachtung, Aufgabe, Kontakt, Check-in). Zählungen, keine Bewertungen von Personen.</p>
    </div>
  );
}

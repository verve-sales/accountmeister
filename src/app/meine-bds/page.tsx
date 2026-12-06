import Link from "next/link";
import { Segmented } from "@/components/ViewSwitch";
import { PendingButton } from "@/components/PendingButton";
import { canLeadDevelopment } from "@/modules/development/service";
import { proposeDevelopmentAction } from "../actions";
import { pl } from "@/lib/labels";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { buildPortfolio, canBrowsePortfolio } from "@/modules/portfolio/service";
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
      {byBd.map((g) => (
        <section key={g.bdName} className="card">
          <div className="flex flex-wrap items-baseline gap-3 mb-2"><h2 className="font-semibold">{g.bdName} <span className="muted text-sm font-normal">· {pl(g.rows.length, "Kunde", "Kunden")} · {g.rows.reduce((n, r) => n + r.runningEngagements, 0)} laufende Einsätze · {g.rows.reduce((n, r) => n + r.chancesInWork + r.chancesAnticipated, 0)} offene Chancen{g.rows.some((r) => r.chancesAnticipated) ? ` (davon ${g.rows.reduce((n, r) => n + r.chancesAnticipated, 0)} antizipiert)` : ""}</span></h2>{mayLead && g.bdUserId && <form action={proposeDevelopmentAction} className="ml-auto" data-inline><input type="hidden" name="bdUserId" value={g.bdUserId} /><PendingButton className="btn btn-secondary btn-small" busy="Lese das Lagebild …">Vorschläge für {g.bdName.replace(/ \(.*\)$/, "")} (KI)</PendingButton></form>}</div>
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

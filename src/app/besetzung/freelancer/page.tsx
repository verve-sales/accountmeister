import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { getConfig } from "@/lib/config";
import { DomainError } from "@/lib/errors";
import { freelancerOverview } from "@/modules/freelancers/overview";
import { Feedback } from "@/components/Feedback";
import { Segmented } from "@/components/ViewSwitch";
import { EmptyState } from "@/components/EmptyState";
import { fmtDate } from "@/lib/labels";

export const metadata = { title: "Freelancer" };

const CONTRACT: Record<string, { label: string; tone?: string }> = { UNTERSCHRIEBEN: { label: "unterschrieben", tone: "ok" }, VERSENDET: { label: "versendet, Unterschrift fehlt", tone: "warn" }, ENTWURF: { label: "Entwurf", tone: "warn" } };
const FILTERS = [{ key: "alle", label: "alle" }, { key: "einsatz", label: "im Einsatz" }, { key: "frei", label: "ohne Einsatz" }, { key: "vertrag", label: "Vertrag offen" }, { key: "luecken", label: "Angaben fehlen" }] as const;

/**
 * e148: Freelancer als eigener Bereich. Die Liste zeigt je Person Einsatz, frei ab, Einkaufssatz, Vertrag und
 * Vollständigkeit; die bisherigen Spalten des Pools (Firma, Skills, Verfügbarkeit, Kandidaturen) bleiben.
 */
export default async function FreelancerPage({ searchParams }: { searchParams: Promise<{ fehler?: string; ok?: string; erledigt?: string; f?: string }> }) {
  if (getConfig().FEATURE_BESETZUNG !== "true") notFound();
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  let o;
  try {
    o = await freelancerOverview(actor);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }
  const filter = FILTERS.find((x) => x.key === sp.f)?.key ?? "alle";
  const filters = FILTERS.filter((x) => x.key !== "vertrag" || o.contractual);
  const rows = o.rows.filter((r) => filter === "einsatz" ? !!r.engagement : filter === "frei" ? !r.engagement : filter === "vertrag" ? !!r.engagement && r.contract !== "UNTERSCHRIEBEN" : filter === "luecken" ? r.checklist.some((c) => !c.ok) : true);
  const k = o.kpis;
  const eur = (v: string, unit: string) => `${Number(v).toLocaleString("de-DE", { maximumFractionDigits: 2 })} € je ${unit === "TAG" ? "Tag" : "Stunde"}`;
  return (
    <div className="space-y-5">
      <nav className="crumbs" aria-label="Pfad"><Link href="/einsaetze">Einsätze</Link><span>Freelancer</span></nav>
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Freelancer</h1>
        <span className="muted text-sm">Wer ist im Einsatz, wer wird frei, wo fehlen Vertrag oder Angaben.</span>
      </div>
      <Feedback params={sp} />
      <div className="kpi-row">
        <Link href="/besetzung/freelancer?f=einsatz" className="kpi"><div className="kpi-value">{k.inEngagement}</div><div className="kpi-label">im Einsatz · {k.total} im Pool</div></Link>
        <div className="kpi"><div className="kpi-value">{k.freeSoon}</div><div className="kpi-label">werden in 8 Wochen frei</div></div>
        {o.contractual && <Link href="/besetzung/freelancer?f=vertrag" className={`kpi${k.contractOpen ? " kpi-warn" : ""}`}><div className="kpi-value">{k.contractOpen}</div><div className="kpi-label">Personen ohne unterschriebenen Freelancer-Vertrag{k.contractOpenEngagements !== k.contractOpen ? ` · ${k.contractOpenEngagements} Einsätze` : ""}</div></Link>}
        <Link href="/besetzung/freelancer?f=luecken" className={`kpi${k.incomplete ? " kpi-warn" : ""}`}><div className="kpi-value">{k.incomplete}</div><div className="kpi-label">mit fehlenden Angaben für Vertrag und Abrechnung</div></Link>
      </div>
      <Segmented label="Filter" items={filters.map((x) => ({ href: `/besetzung/freelancer?f=${x.key}`, label: x.label, active: x.key === filter }))} />
      <section className="card" style={{ overflowX: "auto" }}>
        {o.rows.length === 0 ? <EmptyState title="Noch keine Freelancer erfasst">Freelancer entstehen an einer Position (Besetzung) oder beim Bestätigen einer Bestellung.</EmptyState>
        : rows.length === 0 ? <p className="empty">Niemand in diesem Filter.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Name</th><th>Aktueller Einsatz</th><th>Frei ab</th>{o.contractual && <th>Einkaufssatz</th>}{o.contractual && <th>Vertrag</th>}<th>Angaben</th><th>Skills</th><th>Verfügbarkeit laut Person</th><th>Kandidaturen</th></tr></thead>
            <tbody>
              {rows.map((r) => {
                const missing = r.checklist.filter((c) => !c.ok);
                const done = r.checklist.length - missing.length;
                return (
                  <tr key={r.id}>
                    <td><Link href={`/besetzung/freelancer/${r.id}`} className="font-medium">{r.name}</Link>{r.company ? <div className="muted text-xs">{r.company}</div> : null}</td>
                    <td>{r.engagement ? <><Link href={`/einsaetze/${r.engagement.id}`}>{r.engagement.accountName}</Link><div className="muted text-xs">{r.engagement.title}{r.engagement.end ? ` · bis ${fmtDate(r.engagement.end)}` : ""}{r.engagement.status === "GEPLANT" ? " · geplant" : ""}{r.moreEngagements ? ` · +${r.moreEngagements} weiterer` : ""}</div></> : <span className="muted">kein Einsatz</span>}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{r.freeFrom ? fmtDate(r.freeFrom) : r.engagement ? <span className="muted">Ende offen</span> : <span className="muted">–</span>}{r.freeFromIfRenewed ? <div className="muted text-xs">bei Verlängerung: {fmtDate(r.freeFromIfRenewed)}</div> : null}</td>
                    {o.contractual && <td style={{ whiteSpace: "nowrap" }}>{r.ek ? eur(r.ek.rate, r.ek.unit) : <span className="muted">–</span>}</td>}
                    {o.contractual && <td>{r.engagement ? (r.contract ? <span className="status" data-tone={CONTRACT[r.contract]?.tone}>{CONTRACT[r.contract]?.label ?? r.contract}</span> : <><span className="status" data-tone="warn">fehlt</span><div><Link href={`/einsaetze/${r.engagement.id}#vertraege`} className="text-xs">Vertrag erzeugen</Link></div></>) : <span className="muted">–</span>}</td>}
                    <td style={{ whiteSpace: "nowrap" }} title={missing.length ? `fehlt: ${missing.map((c) => c.label).join(", ")}` : "alles vorhanden"}>
                      <span className="dots" role="img" aria-label={`${done} von ${r.checklist.length} Angaben vorhanden${missing.length ? `; fehlt: ${missing.map((c) => c.short).join(", ")}` : ""}`}>{r.checklist.map((c) => <span key={c.key} data-ok={c.ok ? "true" : "false"} />)}</span>
                      <span className="muted text-xs"> {done}/{r.checklist.length}</span>
                      {missing.length > 0 && missing.length <= 2 && <div className="muted text-xs">fehlt: {missing.map((c) => c.short).join(", ")}</div>}
                      {missing.length > 2 && <div className="text-xs"><Link href={`/besetzung/freelancer/${r.id}#vollstaendigkeit`}>{missing.length} Angaben fehlen</Link></div>}
                    </td>
                    <td className="text-xs" style={{ maxWidth: "12rem" }}>{r.skills ?? "–"}</td>
                    <td className="text-xs">{r.availabilityNote ? `${r.availabilityNote}${r.availabilityAsOf ? ` (Stand ${fmtDate(r.availabilityAsOf)})` : ""}` : "–"}</td>
                    <td>{r.candidacyCount}</td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        )}
      </section>
      <p className="muted text-xs">Einkaufssatz, Vertrag sowie Steuer- und Zahlungsangaben sehen Geschäftsführung, Sales Operations und Backoffice. „Frei ab“ ist der Tag nach dem letzten geplanten Ende. Kandidaturen entstehen an der Position.</p>
    </div>
  );
}

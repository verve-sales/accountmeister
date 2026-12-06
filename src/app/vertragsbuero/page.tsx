import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { getConfig } from "@/lib/config";
import { canUseSalesOps, salesOpsOverview } from "@/modules/salesops/service";
import { canClean, cleanupCount } from "@/modules/cleanup/service";
import { canManageSharePoint } from "@/modules/sharepoint/service";
import { approachLabel } from "@/modules/engagements/contacts";
import { renewalStatusLabel } from "@/modules/engagements/care";
import { RenewalCards } from "@/components/Renewal";
import { KpiTile } from "@/components/Kpi";
import { Feedback } from "@/components/Feedback";
import { fmtDate } from "@/lib/labels";

export const metadata = { title: "Sales-Ops-Sicht" };

const AMBER = "#b7791f";

function Kpi({ n, label, href, warn }: { n: number; label: string; href: string | null; warn?: boolean }) {
  return <KpiTile value={n} label={label} href={href} tone={warn && n > 0 ? "warn" : null} />;
}

export default async function VertragsbueroPage({ searchParams }: { searchParams: Promise<{ fehler?: string; ok?: string; setup?: string }> }) {
  if (getConfig().FEATURE_BESETZUNG !== "true") notFound();
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!canUseSalesOps(actor)) notFound();
  const [o, cleanN] = await Promise.all([salesOpsOverview(actor), canClean(actor) ? cleanupCount(actor) : Promise.resolve(0)]);
  const k = o.kpis;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Sales-Ops-Sicht</h1>
        <span className="muted text-sm">Verlängerungen anstoßen, Ansprechpartner und Unterlagen pflegen, Gleichlauf mit Moco halten.</span>
        {canManageSharePoint(actor) && <Link href="/verwaltung/sharepoint" className="text-sm ml-auto">SharePoint-Ablage</Link>}
        <Link href="/angebot-bestellung" className={`btn btn-small${canManageSharePoint(actor) ? "" : " ml-auto"}`}>Angebot &amp; Bestellung</Link>
      </div>
      <Feedback params={sp} />

      <div className="kpi-row">
        <Kpi n={k.anzustossen} label="Verlängerung anzustoßen" href="#anstossen" warn />
        <Kpi n={k.ohneAnsprechpartner} label="ohne Verlängerungs-Ansprechpartner" href="/einsaetze?f=ohne_ansprechpartner" warn />
        <Kpi n={k.unterlagenOffen} label="Unterlagen offen" href="/einsaetze?f=vertrag_offen" warn />
        <Kpi n={k.endeUeberschritten} label="Ende überschritten" href={canClean(actor) ? "/bereinigung#ende" : "/einsaetze?f=ende_ueberschritten"} warn />
        <Kpi n={k.nichtImGleichlauf} label={k.gleichlaufUeberfaellig ? `nicht im Gleichlauf mit Moco · ${k.gleichlaufUeberfaellig} überfällig` : "nicht im Gleichlauf mit Moco"} href="/gleichlauf" warn />
        {canClean(actor) && <Kpi n={cleanN} label="in der Bereinigung" href="/bereinigung" warn />}
        <Kpi n={k.laufend} label="Einsätze, laufend und geplant" href="/einsaetze" />
      </div>

      <section className="card space-y-2" id="enden">
        <h2 className="font-semibold">Enden in den nächsten 8 Wochen ({o.ending.length})</h2>
        {o.ending.length === 0 ? <p className="empty">Keine Einsätze mit Ende in den nächsten 8 Wochen.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Person · Kunde</th><th>Ende</th><th>Verlängerung</th><th>läuft über</th><th>Unterlagen</th></tr></thead>
            <tbody>
              {o.ending.map((e) => (
                <tr key={e.id}>
                  <td><Link href={`/einsaetze/${e.id}`}><strong>{e.personName}</strong></Link><div className="muted text-xs">{e.accountName} · BD {e.bdName}</div></td>
                  <td style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{e.endDate ? fmtDate(e.endDate) : "offen"}<div className="muted text-xs">{e.daysToEnd !== null ? `${e.daysToEnd} Tage` : ""}</div></td>
                  <td className="text-xs">{e.renewalStatus ? renewalStatusLabel[e.renewalStatus] ?? e.renewalStatus : <span style={{ color: AMBER }}>nicht angestoßen</span>}<div><Link href={`/einsaetze/${e.id}#verlaengerung`}>{e.renewalStatus ? "ansehen" : "anstoßen"}</Link></div></td>
                  <td className="text-xs">
                    {e.contacts.renewal ? <>{e.contacts.renewal.name}{e.contacts.renewal.email ? <div><a href={`mailto:${e.contacts.renewal.email}`}>{e.contacts.renewal.email}</a></div> : null}</> : <Link href={`/einsaetze/${e.id}#ansprechpartner`} style={{ color: AMBER }}>hinterlegen</Link>}
                    {e.contacts.order && e.contacts.order.id !== e.contacts.renewal?.id ? <div className="muted">Bestellung: {e.contacts.order.name}</div> : null}
                    {e.contacts.approach ? <div className="muted">spricht an: {approachLabel[e.contacts.approach]}</div> : null}
                  </td>
                  <td className="text-xs">{e.procurement.complete === true ? "vollständig" : e.procurementException ? "Ausnahme" : e.procurement.complete === false ? <Link href={`/einsaetze/${e.id}#vertraege`} style={{ color: AMBER }}>{e.procurement.required.filter((r) => r.ok).length}/{e.procurement.required.length} – hinterlegen</Link> : <Link href={`/einsaetze/${e.id}#vertraege`} className="muted">hinterlegen</Link>}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      <section className="card space-y-2" id="anstossen">
        <h2 className="font-semibold">Verlängerung anzustoßen ({o.renewalCards.length})</h2>
        {o.renewalCards.length === 0 ? <p className="empty">Nichts anzustoßen.</p> : <RenewalCards cards={o.renewalCards} back="/vertragsbuero#anstossen" />}
      </section>
    </div>
  );
}

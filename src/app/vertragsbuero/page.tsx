import Link from "next/link";
import { einsatzKennzahlen } from "@/modules/kennzahlen/einsaetze";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { getConfig } from "@/lib/config";
import { canUseSalesOps, salesOpsOverview } from "@/modules/salesops/service";
import { canClean, cleanupCount } from "@/modules/cleanup/service";
import { canManageSharePoint } from "@/modules/sharepoint/service";
import { KpiTile } from "@/components/Kpi";
import { Feedback } from "@/components/Feedback";

export const metadata = { title: "Sales-Ops-Sicht" };


function Kpi({ n, label, href, warn }: { n: number; label: string; href: string | null; warn?: boolean }) {
  return <KpiTile value={n} label={label} href={href} tone={warn && n > 0 ? "warn" : null} />;
}

export default async function VertragsbueroPage({ searchParams }: { searchParams: Promise<{ fehler?: string; ok?: string; setup?: string }> }) {
  if (getConfig().FEATURE_BESETZUNG !== "true") notFound();
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!canUseSalesOps(actor)) notFound();
  // e150: Start und Sales-Ops-Sicht sind für Sales Operations ein Arbeitsplatz
  const { availableViews } = await import("@/modules/dashboard/service");
  const myViews: string[] = await availableViews(actor).catch(() => []);
  const hat = (["CEO", "PRINCIPAL", "BD", "SALES_OPS", "ANKER", "COACH"] as const).find((v) => myViews.includes(v)) ?? null;
  if (hat === "SALES_OPS") redirect("/start");
  const kz = await einsatzKennzahlen(actor);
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
        <Kpi n={k.anzustossen} label="Verlängerung anzustoßen" href="/einsaetze/verlaengerungen#anstossen" warn />
        <Kpi n={k.ohneAnsprechpartner} label="laufende Einsätze ohne Verlängerungs-Ansprechpartner" href="/einsaetze/verlaengerungen?z=alle" warn />
        <Kpi n={k.unterlagenOffen} label="Unterlagen offen" href="/einsaetze?f=vertrag_offen" warn />
        <Kpi n={k.endeUeberschritten} label="Ende überschritten" href={canClean(actor) ? "/bereinigung#ende" : "/einsaetze?f=ende_ueberschritten"} warn />
        <Kpi n={k.nichtImGleichlauf} label={k.gleichlaufUeberfaellig ? `nicht im Gleichlauf mit Moco · ${k.gleichlaufUeberfaellig} überfällig` : "nicht im Gleichlauf mit Moco"} href="/gleichlauf" warn />
        {canClean(actor) && <Kpi n={cleanN} label="in der Bereinigung" href="/bereinigung" warn />}
        <Kpi n={k.laufend} label="Einsätze, laufend und geplant" href="/einsaetze" />
      </div>

      <section className="card" id="enden">
        <span id="anstossen" />
        <h2 className="font-semibold">Verlängerungen</h2>
        <p className="text-sm mt-1">{kz.n.endetImFenster} {kz.n.endetImFenster === 1 ? "Einsatz endet" : "Einsätze enden"} in den nächsten 8 Wochen, davon {kz.n.endetOhneEntscheidung} ohne Entscheidung. Unabhängig vom Enddatum ist bei {kz.n.verlaengerungAnzustossen} die Verlängerung anzustoßen und bei {kz.n.verlaengerungZuEntscheiden} zu entscheiden. Ansprechpartner, Weg, Frist, Unterlagen und das Anstoßen selbst stehen an einer Stelle:</p>
        <p className="mt-2"><Link href="/einsaetze/verlaengerungen" className="btn btn-small">Verlängerungen öffnen</Link></p>
      </section>
    </div>
  );
}

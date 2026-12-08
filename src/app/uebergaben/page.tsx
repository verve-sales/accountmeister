import Link from "next/link";
import { getConfig } from "@/lib/config";
import { MocoTabs } from "@/components/MocoTabs";
import { canRunMocoImport } from "@/modules/moco/import";

import { EmptyState } from "@/components/EmptyState";
import { Segmented } from "@/components/ViewSwitch";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { DomainError } from "@/lib/errors";
import { handoverKindLabel, handoverTask, listHandovers } from "@/modules/conversion/handover";
import { Feedback } from "@/components/Feedback";
import { fmtDate } from "@/lib/labels";

export const metadata = { title: "In Moco nachzuziehen" };

export default async function UebergabenPage({ searchParams }: { searchParams: Promise<{ fehler?: string; ok?: string; f?: string }> }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const filter = sp.f === "alle" ? "alle" : "offen";
  let rows;
  try {
    rows = await listHandovers(actor, filter);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">In Moco nachzuziehen <span className="muted text-base font-normal">– Sales Operations</span></h1>
        <span className="muted text-sm">Beauftragt, verlängert, beendet: was in Moco zu tun ist. Quittiert wird mit dem Moco-Projekt.</span>
      </div>
      <MocoTabs active="nachziehen" showImport={getConfig().MOCO_MODE !== "off" && canRunMocoImport(actor)} />
      <Feedback params={sp} />
      <Segmented label="Ansicht" items={[{ href: "/uebergaben", label: "offen", active: filter === "offen" }, { href: "/uebergaben?f=alle", label: "alle", active: filter === "alle" }]} />
      <section className="card">
        {rows.length === 0 ? (filter === "offen" ? <EmptyState tone="done" title="Nichts von Hand nachzuziehen" action={{ href: "/gleichlauf", label: "Nicht im Gleichlauf öffnen" }} secondary={{ href: "/uebergaben?f=alle", label: "Verlauf ansehen" }}>Was der Accountmeister nicht selbst nach Moco schreiben kann, erscheint hier und in „Nicht im Gleichlauf“. Es schließt sich von selbst, sobald Moco stimmt.</EmptyState> : <p className="empty">Noch keine Übergaben.</p>) : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Was zu tun ist</th><th>Person · Kunde</th><th>Bestellnummer</th><th>Vom</th><th>Stand</th></tr></thead>
            <tbody>
              {rows.map((h) => (
                <tr key={h.id}>
                  <td><Link href={`/uebergaben/${h.id}`}><strong>{handoverTask[h.kind] ?? h.kind}</strong></Link><div className="muted text-xs">{handoverKindLabel[h.kind] ?? h.kind}</div></td>
                  <td>{h.person}<div className="muted text-xs">{h.kunde}</div></td>
                  <td>{h.bestellnummer ?? <span className="muted">–</span>}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{fmtDate(h.createdAt)}</td>
                  <td>{h.status === "QUITTIERT" ? <>quittiert{h.mocoProjectId ? <span className="muted"> · Moco {h.mocoProjectId}</span> : null}</> : <span style={{ color: "#b7791f" }}>offen</span>}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
      <p className="muted text-xs">Zuständig ist Sales Operations (alles bis zur Projektanlage und jede Verlängerung). Backoffice und Geschäftsführung sehen die Liste ebenfalls; das Backoffice übernimmt danach Timesheets und Rechnungen.</p>
    </div>
  );
}

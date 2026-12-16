import Link from "next/link";
import { MocoTabs } from "@/components/MocoTabs";
import { canRunMocoImport } from "@/modules/moco/import";

import { notFound, redirect } from "next/navigation";
import { Feedback } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { fmtDate } from "@/lib/labels";
import { getCurrentActor } from "@/modules/identity/session";
import { getConfig } from "@/lib/config";
import { canSeeDrift, CEO_AFTER_WORKDAYS, listDrift, OPS_AFTER_WORKDAYS, type DriftRow } from "@/modules/gleichlauf/service";
import { driftCheckNowAction, hideOrderSyncItemAction } from "@/app/actions";
import { HintButtons } from "@/components/MocoHints";

export const metadata = { title: "Nicht im Gleichlauf" };

const STAGE: Record<DriftRow["stage"], { label: string; cls: string }> = {
  NEU: { label: "neu", cls: "status status-quiet" },
  SALES_OPS: { label: "überfällig – Sales Operations", cls: "status status-warn" },
  GF: { label: "überfällig – Geschäftsführung", cls: "status status-warn" },
};

export default async function GleichlaufPage({ searchParams }: { searchParams: Promise<{ fehler?: string; ok?: string }> }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canSeeDrift(actor))) notFound();
  const { rows, lastCheckAt, lastCheckError } = await listDrift(actor);
  const mocoOn = getConfig().MOCO_MODE !== "off";
  const overdue = rows.filter((r) => r.stage !== "NEU").length;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Abgleich mit Moco</h1>
        <span className="muted text-sm"><strong>Nicht im Gleichlauf:</strong> wo Accountmeister und Moco gerade nicht übereinstimmen – und seit wann.</span>
        <form action={driftCheckNowAction} className="ml-auto"><PendingButton className="btn btn-secondary btn-small" busy="Prüfe …">Jetzt prüfen</PendingButton></form>
      </div>
      <MocoTabs active="gleichlauf" counts={{ gleichlauf: rows.length }} showImport={mocoOn && canRunMocoImport(actor)} />
      <Feedback params={sp} />
      <p className="page-lead">Beide Systeme müssen denselben Stand haben. Jede Zeile ist eine Abweichung; behoben wird sie dort, wohin „öffnen“ führt, und verschwindet dann von selbst. Bleibt sie liegen, geht nach {OPS_AFTER_WORKDAYS} Arbeitstagen ein Alarm an Sales Operations und nach {CEO_AFTER_WORKDAYS} an die Geschäftsführung.</p>

      <div className="kpi-row">
        <div className="kpi"><div className="kpi-value">{rows.length}</div><div className="kpi-label">Abweichungen offen</div></div>
        <div className={`kpi${overdue ? " kpi-warn" : ""}`}><div className="kpi-value">{overdue}</div><div className="kpi-label">davon länger als {OPS_AFTER_WORKDAYS} Arbeitstage</div></div>
      </div>

      <section className="card">
        {rows.length === 0 ? <p className="empty">Alles im Gleichlauf. Accountmeister und Moco stimmen überein, soweit der letzte Abgleich es sehen konnte.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Seit</th><th>Was nicht stimmt</th><th>Betrifft</th><th>Zuständig</th><th>Stand</th><th></th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{fmtDate(r.since)}<div className="muted text-xs">{r.workdays === 0 ? "heute" : `${r.workdays} ${r.workdays === 1 ? "Arbeitstag" : "Arbeitstage"}`}</div></td>
                  <td><strong>{r.kind}</strong><div className="muted text-xs">{r.sourceLabel}</div></td>
                  <td>{r.title}<div className="muted text-xs" style={{ maxWidth: "36rem" }}>{r.detail}</div></td>
                  <td>{r.ownerName ?? <span className="muted">{r.hint && !r.canDecide ? "Geschäftsführung, Principal oder Sales Operations" : "Sales Operations"}</span>}</td>
                  <td><span className={STAGE[r.stage].cls}>{STAGE[r.stage].label}</span></td>
                  <td style={{ whiteSpace: "nowrap" }}>{r.hint && r.canDecide && <div className="mb-1"><HintButtons id={r.hint.id} kind={r.hint.kind} back="/gleichlauf" /></div>}{r.hint && !r.canDecide && <div className="muted text-xs mb-1" style={{ whiteSpace: "normal", maxWidth: "14rem" }}>Entscheiden Geschäftsführung, Principal oder Sales Operations.</div>}<Link href={r.href} className="btn btn-secondary btn-small">öffnen</Link>{r.external ? <> · <a href={r.external} target="_blank" rel="noreferrer">{r.externalLabel}</a></> : null}{r.hideKey && <form action={hideOrderSyncItemAction} className="mt-1"><input type="hidden" name="key" value={r.hideKey} /><input type="hidden" name="back" value="/gleichlauf" /><button className="btn btn-secondary btn-small" type="submit" title="Für Dateien und Projekte, die bewusst keinen Vorgang bekommen (z. B. alte Verträge, interne Projekte). Der Punkt erscheint dann nicht mehr.">Ausblenden – braucht keinen Vorgang</button></form>}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      <p className="muted text-xs">
        {lastCheckAt ? `Letzter Abgleich mit Moco und SharePoint: ${fmtDate(new Date(lastCheckAt))}.` : "Noch kein Abgleich mit Moco gelaufen."}
        {lastCheckError ? ` Dabei nicht erreichbar: ${lastCheckError}.` : ""} {mocoOn ? "Der Abgleich läuft täglich" : "Die Moco-Anbindung ist in dieser Umgebung ausgeschaltet – verglichen wird nur, was schon hier vorliegt"}; er schreibt nie nach Moco. Quittierte Übergaben stehen unter <Link href="/uebergaben?f=alle">Verlauf der Übergaben</Link>, einzelne Abgleich-Hinweise lassen sich unter <Link href="/angebot-bestellung">Angebot &amp; Bestellung</Link> ausblenden.
      </p>
    </div>
  );
}

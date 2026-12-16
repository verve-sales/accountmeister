import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { fmtDate } from "@/lib/labels";
import { engagementStatusLabel } from "@/modules/engagements/service";
import { canSeePurchase, purchaseOverview, type PurchaseRow } from "@/modules/engagements/purchase";
import { getCurrentActor } from "@/modules/identity/session";
import { savePurchaseAction } from "../../actions";

export const metadata = { title: "Einkaufskonditionen" };

const num = (v: string | null) => (v == null ? "" : new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2 }).format(Number(v)));
const unit = (u: string) => (u === "STUNDE" ? "€/Std." : "€/Tag");
const SCOPE: Record<string, string> = { TAGE_PRO_WOCHE: "Tage je Woche", STUNDEN_PRO_WOCHE: "Std. je Woche", PROZENT: "%", TAGE_GESAMT: "Tage gesamt (Kontingent)" };
const scope = (r: PurchaseRow) => (r.scopeAmount && r.scopeUnit ? `${r.scopeAmount} ${SCOPE[r.scopeUnit] ?? r.scopeUnit}` : "–");

/**
 * e182: Einkaufskonditionen der Freelancer an einer Stelle – für Sales Operations zum Erfassen, für Backoffice zum
 * Nachsehen. Kein Verkaufssatz, keine Marge. Mehrere Zeilen lassen sich in einem Arbeitsgang speichern.
 */
export default async function EinkaufPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canSeePurchase(actor))) notFound();
  const o = await purchaseOverview(actor);
  const firstOfFreelancer = new Set<string>();
  return (
    <div className="space-y-5">
      <nav className="crumbs" aria-label="Pfad"><Link href="/einsaetze">Einsätze</Link><span>Einkaufskonditionen</span></nav>
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Einkaufskonditionen</h1>
        <span className="muted text-sm">Freelancer in laufenden und geplanten Einsätzen – sichtbar für Geschäftsführung, Sales Operations und Backoffice.</span>
      </div>
      <Feedback params={sp} />
      <div className="kpi-row">
        <div className={`kpi${o.missing ? " kpi-warn" : ""}`}><div className="kpi-value">{o.missing}</div><div className="kpi-label">{o.missing === 1 ? "Einsatz" : "Einsätze"} ohne Einkaufssatz – stehen oben</div></div>
        <div className="kpi"><div className="kpi-value">{o.rows.length}</div><div className="kpi-label">Freelancer-Einsätze, laufend und geplant</div></div>
        <div className={`kpi${o.withoutTerm ? " kpi-warn" : ""}`}><div className="kpi-value">{o.withoutTerm}</div><div className="kpi-label">Freelancer ohne Zahlungsziel</div></div>
      </div>
      <section className="card space-y-3">
        {o.rows.length === 0 ? <p className="empty">Keine laufenden oder geplanten Freelancer-Einsätze.</p> : (
          <form action={savePurchaseAction} data-inline>
            {o.canEdit && (
              <div className="flex flex-wrap gap-3 items-center" style={{ marginBottom: ".5rem" }}>
                <PendingButton className="btn btn-small" busy="Speichert …">Änderungen speichern</PendingButton>
                <span className="muted text-xs" style={{ maxWidth: "52rem" }}>Trag ein, was sich ändert – gespeichert wird alles in einem Schritt. Ohne „gilt ab“ wird der geltende Satz richtiggestellt – er gilt dann für die ganze Zeit, seit der er hinterlegt ist, auch rückwirkend. Hat sich der Satz wirklich geändert, bitte „gilt ab“ angeben: Dann gilt der neue Satz ab diesem Tag, die Zeit davor behält den bisherigen.</span>
              </div>
            )}
            <div className="table-wrap"><table className="list text-sm" data-noview>
              <thead><tr><th>Freelancer</th><th>Kunde · Einsatz</th><th>Laufzeit</th><th>Umfang</th><th>Einkaufssatz</th>{o.canEdit && <th data-nosort>Neuer Satz · gilt ab</th>}<th>Zahlungsziel</th></tr></thead>
              <tbody>{o.rows.map((r) => {
                const first = !firstOfFreelancer.has(r.freelancerId);
                firstOfFreelancer.add(r.freelancerId);
                return (
                  <tr key={r.engagementId} data-state={r.missing ? "warn" : undefined}>
                    <td><Link href={`/besetzung/freelancer/${r.freelancerId}`}><strong>{r.freelancer}</strong></Link></td>
                    <td>{r.accountName}<div className="muted text-xs"><Link href={`/einsaetze/${r.engagementId}`}>{r.title}</Link> · {engagementStatusLabel[r.status] ?? r.status}</div></td>
                    <td style={{ whiteSpace: "nowrap" }}>{r.start ? fmtDate(r.start) : "?"} – {r.end ? fmtDate(r.end) : "offen"}</td>
                    <td>{scope(r)}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {r.missing ? <strong className="kpi-tone" data-tone="bad">fehlt</strong> : <><strong>{num(r.ek)}</strong> {unit(r.rateUnit)}</>}
                      <div className="muted text-xs">{r.validFrom && !r.missing ? `seit ${fmtDate(r.validFrom)}` : r.profileEk ? `im Profil: ${num(r.profileEk)} ${unit(r.profileUnit)}` : !r.hasPeriod ? "noch keine Konditionen am Einsatz" : ""}</div>
                      {r.next ? <div className="text-xs">ab {fmtDate(r.next.validFrom)}: {r.next.ek == null ? "kein Satz" : `${num(r.next.ek)} ${unit(r.rateUnit)}`}</div> : null}
                    </td>
                    {o.canEdit && (
                      <td>
                        <div className="flex flex-wrap gap-2 items-center" key={`${r.ek ?? ""}|${r.validFrom ?? ""}`}>
                          <input type="hidden" name={`was:${r.engagementId}`} value={r.ek ?? ""} />
                          <input name={`ek:${r.engagementId}`} className="input" inputMode="decimal" placeholder={unit(r.rateUnit)} style={{ width: "6.5rem" }} aria-label={`Neuer Einkaufssatz für ${r.freelancer} bei ${r.accountName}`} />
                          <input name={`ab:${r.engagementId}`} type="date" className="input" style={{ width: "9.5rem" }} aria-label={`Gilt ab für ${r.freelancer} bei ${r.accountName}`} />
                        </div>
                      </td>
                    )}
                    <td style={{ whiteSpace: "nowrap" }}>
                      {o.canEdit && first ? (
                        <span key={String(r.paymentTermDays ?? "")}>
                          <input type="hidden" name={`zzwas:${r.freelancerId}`} value={r.paymentTermDays ?? ""} />
                          <input name={`zz:${r.freelancerId}`} type="number" min={0} max={365} defaultValue={r.paymentTermDays ?? ""} className="input" style={{ width: "5rem" }} aria-label={`Zahlungsziel in Tagen für ${r.freelancer}`} /> Tage
                        </span>
                      ) : r.paymentTermDays != null ? `${r.paymentTermDays} Tage` : <span className="muted">{first ? "–" : "siehe oben"}</span>}
                      {first && r.invoiceNote ? <div className="muted text-xs" style={{ whiteSpace: "normal", maxWidth: "14rem" }}>{r.invoiceNote}</div> : null}
                    </td>
                  </tr>
                );
              })}</tbody>
            </table></div>
            {o.canEdit && <div style={{ marginTop: ".6rem" }}><PendingButton className="btn btn-small" busy="Speichert …">Änderungen speichern</PendingButton></div>}
          </form>
        )}
      </section>
      <p className="muted text-xs" style={{ maxWidth: "56rem" }}>Der Einkaufssatz steht am Einsatz (er kann je Einsatz abweichen); das Zahlungsziel gehört zum Freelancer. Die Einheit folgt den Konditionen des Einsatzes. Der Satz selbst erscheint in keinem Verlauf und keiner Benachrichtigung – festgehalten wird nur, dass er geändert wurde. Jeder Aufruf dieser Seite wird protokolliert.</p>
    </div>
  );
}

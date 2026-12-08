import Link from "next/link";
import { KENNZAHL_LABEL } from "@/modules/kennzahlen/regeln";
import { EinsatzViews } from "@/components/EinsatzViews";
import { Pills, Segmented } from "@/components/ViewSwitch";
import { KpiRow, KpiTile } from "@/components/Kpi";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { asgIntermediaryRequests, asgOppPhaseLabel, asgOffers, asgOpportunities, asgOverview, asgTaskLabel, canUseAssignments } from "@/modules/assignments/service";
import { AsgTimeline } from "@/components/AsgTimeline";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { fmtDate } from "@/lib/labels";
import { cleanupCloseOverdueAction, mocoSyncNowAction, requestCloseAction, requestProfileSentAction, signalRenewalAction } from "@/app/actions";
import { mocoEnabled } from "@/modules/moco/client";
import { canRunMocoImport } from "@/modules/moco/import";
import { PendingButton } from "@/components/PendingButton";
import { canClean, findEngagementDuplicates, findFreelancerDuplicates } from "@/modules/cleanup/service";

const RED = "var(--danger)";

export default async function AssignmentsPage({ searchParams }: { searchParams: SearchParams & Promise<{ wer?: string; chancen?: string }> }) {
  const params = (await searchParams) as { wer?: string; chancen?: string } & Awaited<SearchParams>;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canUseAssignments(actor))) notFound();
  const o = await asgOverview(actor);
  const wer = params.wer === "freelancer" || params.wer === "intern" ? params.wer : "alle";
  const shown = o.engagements.filter((e) => wer === "alle" || (wer === "freelancer" ? e.kind === "FREELANCER" : e.kind === "INTERN"));
  const k = o.kpis;
  // e100: oben nur, was noch eine Entscheidung braucht (CV verschicken oder nicht). Verschickte Profile stehen als Chance
  // auf der Zeitleiste in der Zeile der Person – dort wird über Zusage (Angebot & Bestellung) oder Absage entschieden.
  const allRequests = await asgIntermediaryRequests(actor);
  const requests = allRequests.filter((r) => r.expiresInDays !== null);
  const sentRequests = allRequests.length - requests.length;
  // e55: Chancen einblenden (Umschalter über der Zeitleiste)
  // e96: Chancen standardmäßig eingeblendet (abschaltbar)
  const withOpps = params.chancen !== "0";
  const oppData = withOpps ? await asgOpportunities(actor, o.engagements) : { items: [], withoutPerson: 0 };
  // e72: versendete Angebote aus „Angebot & Bestellung“ stehen immer auf der Zeitleiste; übrige Chancen über den Umschalter
  const offers = await asgOffers(actor, o.engagements);
  const offerOpps = new Set(offers.map((x) => x.opportunityId));
  const shownOpps = [...offers, ...oppData.items.filter((x) => !offerOpps.has(x.opportunityId))].filter((x) => wer === "alle" || (wer === "freelancer" ? x.kind === "FREELANCER" : x.kind === "INTERN"));
  const q = (w: string, c: boolean) => { const sp = new URLSearchParams(); if (w !== "alle") sp.set("wer", w); if (!c) sp.set("chancen", "0"); const t = sp.toString(); return `/assignments${t ? `?${t}` : ""}#zeitleiste`; };
  const noEnd = shown.filter((e) => !e.end).length;
  const canPull = mocoEnabled() && canRunMocoImport(actor);
  const [flDup, engDup] = canClean(actor) ? await Promise.all([findFreelancerDuplicates(actor), findEngagementDuplicates(actor)]) : [[], []];
  const tiles: { v: number; l: string; href: string; warn?: boolean }[] = [
    { v: k.freelancer, l: "Freelancer im Einsatz", href: "/assignments?wer=freelancer#zeitleiste" },
    { v: k.intern, l: "Interne im Einsatz", href: "/assignments?wer=intern#zeitleiste" },
    { v: k.ending, l: KENNZAHL_LABEL.endetOhneEntscheidung, href: "#aufgaben", warn: k.ending > 0 },
    { v: k.renewals, l: KENNZAHL_LABEL.verlaengerungZuEntscheiden, href: "#aufgaben" },
    { v: k.ordersOpen, l: KENNZAHL_LABEL.bestellnummerFehlt, href: "#aufgaben", warn: k.ordersOpen > 0 },
    { v: k.contractsOpen, l: KENNZAHL_LABEL.freelancerVertragOffen, href: "#aufgaben", warn: k.contractsOpen > 0 },
    { v: k.handovers, l: "von Hand in Moco nachzuziehen", href: "/gleichlauf", warn: k.handovers > 0 },
    { v: k.checkinsOverdue, l: "Freelancer-Check-ins überfällig", href: "/assignments/checkins", warn: k.checkinsOverdue > 0 },
  ];
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3"><h1 className="text-2xl font-semibold">Einsätze</h1><EinsatzViews active="zeitleiste" asg /></div>
      <Feedback params={params} />
      {(flDup.length > 0 || engDup.length > 0) && (
        <p className="card text-sm" style={{ borderLeft: `3px solid ${RED}` }}>
          Dubletten gefunden: {flDup.length > 0 && <>{flDup.length} doppelte Freelancer ({flDup.slice(0, 3).map((g) => g.name).join(", ")}{flDup.length > 3 ? " …" : ""})</>}{flDup.length > 0 && engDup.length > 0 && " · "}{engDup.length > 0 && <>{engDup.length} doppelte Einsätze</>}{" "}
          <Link href={flDup.length ? "/bereinigung#freelancer" : "/bereinigung#einsaetze"}>in der Bereinigung zusammenführen →</Link>
        </p>
      )}
      <KpiRow>
        {tiles.map((t) => <KpiTile key={t.l} value={t.v} label={t.l} href={t.href} tone={t.warn ? "danger" : null} />)}
      </KpiRow>

      {requests.length === 0 && sentRequests > 0 && <p className="muted text-xs">{sentRequests === 1 ? "Eine Vermittler-Anfrage ist" : `${sentRequests} Vermittler-Anfragen sind`} mit verschicktem Profil unterwegs – sie stehen auf der Zeitleiste in der Zeile der Person (Klick auf den Balken: Absage → „Löschen“ bzw. in der Akte beenden; Zusage → Angebot &amp; Bestellung).</p>}
      {requests.length > 0 && (
        <section className="card" id="vermittler">
          <div className="flex flex-wrap items-baseline gap-3 mb-1">
            <h2 className="font-semibold">Vermittler-Anfragen ({requests.length})</h2>
            <span className="muted text-xs">Zu entscheiden: Profil verschicken („CV verschickt“ → Lead in Moco, danach nur noch auf der Zeitleiste) oder „passt nicht“. Ohne Entscheidung nach 14 Tagen automatisch beendet.{sentRequests ? ` ${sentRequests} weitere mit verschicktem Profil stehen auf der Zeitleiste.` : ""}</span>
          </div>
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Anfrage</th><th>Vermittler</th><th>Endkunde</th><th>Person</th><th>Phase</th><th>Satz</th><th>Start</th><th></th></tr></thead>
            <tbody>
              {requests.map((r) => (
                <tr key={r.opportunityId}>
                  <td><Link href={`/chancen/${r.opportunityId}`}><strong>{r.title}</strong></Link></td>
                  <td>{r.intermediary}</td>
                  <td className="muted">{r.endCustomer ?? "–"}</td>
                  <td>{r.person ?? <span className="muted">noch offen</span>}</td>
                  <td>{asgOppPhaseLabel[r.phase]}{r.expiresInDays !== null && <span className="muted text-xs" style={{ color: r.expiresInDays <= 3 ? RED : undefined }}> · läuft in {r.expiresInDays} T. aus</span>}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{r.rate ?? "–"}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{r.start ? fmtDate(r.start) : "–"}</td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    {r.expiresInDays !== null && <form action={requestProfileSentAction.bind(null, r.opportunityId)} style={{ display: "inline" }}><PendingButton busy="…" className="btn btn-small">CV verschickt</PendingButton></form>}{" "}
                    <form action={requestCloseAction.bind(null, r.opportunityId)} style={{ display: "inline" }}><PendingButton busy="…" className="btn btn-secondary btn-small">passt nicht</PendingButton></form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </section>
      )}

      <section className="card" id="zeitleiste">
        <div className="flex flex-wrap items-baseline gap-3 mb-2">
          <h2 className="font-semibold">Wer ist wo bis wann</h2>
          <Segmented label="Wer" items={[["alle", "alle"], ["freelancer", "Freelancer"], ["intern", "Interne"]].map(([v, l]) => ({ href: q(v!, withOpps), label: l!, active: wer === v }))} />
          <Pills label="Einblenden" toggle items={[{ href: q(wer, !withOpps), label: "Chancen", active: withOpps, title: "Offene Chancen einblenden – mit Person in deren Zeile, sonst unter „Noch ohne Person“" }]} />
          <Link href="/assignments/konditionen" className="text-sm ml-auto">als Tabelle mit Konditionen</Link>
        </div>
        {(noEnd > 0 || canPull) && (
          <div className="flex flex-wrap items-center gap-3 mb-2 text-sm">
            {noEnd > 0 && <span className="muted">{noEnd} ohne Enddatum{canPull ? " – das Projektende aus Moco wird übernommen, sobald es dort gepflegt ist." : ""}</span>}
            {canPull && (
              <form action={mocoSyncNowAction} className="ml-auto">
                <input type="hidden" name="back" value="/assignments#zeitleiste" />
                <input type="hidden" name="full" value="1" />
                <PendingButton busy="Hole Enddaten …" className="btn btn-secondary btn-small">Enddaten aus Moco holen</PendingButton>
              </form>
            )}
          </div>
        )}
        {withOpps && <p className="muted text-xs mb-2">Chancen stehen in der Zeile der vorgesehenen Person, solange niemand benannt ist unter „Noch ohne Person“ – Phase von „vermutet“ (hell) bis „ausgewählt“ (kräftig), rot umrandet bei Überschneidung. Zeitraum ohne Angabe geschätzt.{shownOpps.length === 0 ? " Derzeit keine offene Chance." : ""}</p>}
        {offers.length > 0 && <p className="muted text-xs mb-2">{offers.length} versendete{offers.length === 1 ? "s Angebot" : " Angebote"} aus <Link href="/angebot-bestellung">Angebot &amp; Bestellung</Link> – gestrichelt unter den Einsätzen der Person.</p>}
        <AsgTimeline engagements={shown} opportunities={shownOpps} today={o.today} />
      </section>

      <section className="card" id="aufgaben">
        <h2 className="font-semibold">Aufgaben ({o.tasks.length})</h2>
        {o.tasks.length === 0 ? <p className="empty">Nichts offen.</p> : (
          // e138: nach Art gruppiert statt dieselbe Art in jeder Zeile zu wiederholen
          <div className="space-y-3 mt-1">
            {[...new Set(o.tasks.map((t) => t.kind))].map((kind) => {
              const group = o.tasks.filter((t) => t.kind === kind);
              return (
                <div key={kind}>
                  <h3 className="text-sm font-semibold mb-1">{asgTaskLabel[kind]} <span className="muted font-normal">({group.length})</span></h3>
                  <div className="table-wrap"><table className="list text-sm">
                    <thead><tr><th>Person</th><th>Kunde</th><th>Aufgabe</th><th>Fällig</th><th data-nosort></th></tr></thead>
                    <tbody>
                  {group.map((t) => (
                <tr key={t.key}>
                  <td><strong>{t.person}</strong></td>
                  <td>{t.accountName}</td>
                  <td><Link href={t.href}>{t.title}</Link><span className="muted"> · {t.detail}</span></td>
                  <td style={{ whiteSpace: "nowrap", color: t.overdue ? RED : undefined, fontWeight: t.overdue ? 600 : undefined }}>{t.due ? fmtDate(t.due) : "–"}</td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    {/* e103: das Häufigste direkt hier erledigen – ohne Umweg über die Akte */}
                    {t.kind === "VERLAENGERUNG" && t.engagementId && (
                      <form action={signalRenewalAction} data-inline style={{ display: "inline" }}>
                        <input type="hidden" name="engagementId" value={t.engagementId} />
                        <input type="hidden" name="signal" value="ENDET" />
                        <input type="hidden" name="back" value="/assignments#aufgaben" />
                        <PendingButton busy="…" className="btn btn-secondary btn-small" title="Kunde verlängert nicht: Einsatz auf „endet“, Aufgabe erledigt, Sales Operations und Backoffice informiert">Wird nicht verlängert</PendingButton>
                      </form>
                    )}
                    {t.kind === "ENDE" && t.engagementId && (
                      <form action={cleanupCloseOverdueAction} data-inline style={{ display: "inline" }}>
                        <input type="hidden" name="id" value={t.engagementId} />
                        <input type="hidden" name="back" value="/assignments#aufgaben" />
                        <PendingButton busy="…" className="btn btn-secondary btn-small" title="Einsatz ist vorbei: abschließen">Abschließen</PendingButton>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
                    </tbody>
                  </table></div>
                </div>
              );
            })}
          </div>
        )}
        <p className="muted text-xs mt-2">Die Liste entsteht aus dem Stand der Einsätze: Verlängerungen, fehlende Bestellnummern und Verträge, offene Übergaben, überfällige Freelancer-Check-ins. Erledigt ist eine Zeile, sobald der Stand stimmt.</p>
      </section>
    </div>
  );
}

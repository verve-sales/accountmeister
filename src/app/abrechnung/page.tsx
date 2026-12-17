import Link from "next/link";
import { RECHNUNG_FRIST_ARBEITSTAGE } from "@/modules/kennzahlen/backoffice";
import { notFound, redirect } from "next/navigation";
import { isBackoffice } from "@/modules/conversion/profile";
import { getCurrentActor } from "@/modules/identity/session";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { fmtDate } from "@/lib/labels";
import { approvalLabel, board, filterBoardRows, canUseBoard, loadTsSettings, listParked, monthLabel, moveTargets, strayTimesheets, previousMonth, routeLabel, routeShort, settled, statusLabel, type BoardRow } from "@/modules/timesheets/service";
import { daysOf, fmtHours } from "@/modules/timesheets/parse";
import { mocoEnabled, mocoInvoiceUrl } from "@/modules/moco/client";
import { todayIso } from "@/modules/work/calendar";
import { remindMissingTimesheetsAction, assignPendingTimesheetAction, discardParkedAction, parkTimesheetAction, moveTimesheetAction, unbookTimesheetAction, withdrawTimesheetAction, bookTimesheetAction, chooseMocoTaskAction, clarifyTimesheetAction, confirmTimesheetAction, markTimesheetAction, mocoBillingCheckAction, refileTimesheetAction, timesheetSettingAction, uploadTimesheetAction } from "../actions";

export const metadata = { title: "Timesheets & Abrechnung" };

const eur = (n: number) => n.toLocaleString("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const FILTERS = [
  { key: "alle", label: "Alle" },
  { key: "fehlt", label: "Timesheet fehlt" },
  { key: "pruefen", label: "Zu bestätigen / Klärung" },
  { key: "abrechnen", label: "Abzurechnen" },
  { key: "nachweis", label: "Versand / Gutschrift offen" },
  { key: "erledigt", label: "Abgerechnet" },
] as const;

/**
 * e92: Monatstafel des Backoffice – nur für das Team „Backoffice“. Wer fehlt, was ist zu prüfen, was ist abzurechnen
 * (Rechnung aus Moco oder Gutschriftverfahren über das Kundenportal), Summen je Kunde. Freelancer-Timesheets lädt das Backoffice hier hoch.
 */
export default async function AbrechnungPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const q = sp as Record<string, string | undefined>;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canUseBoard(actor))) notFound();
  // e164: Sales Operations lädt hoch, bestätigt und verschiebt; Abrechnen, Klären und Regeln bleiben beim Backoffice
  const bo = await isBackoffice(actor);
  const month = typeof q.monat === "string" && /^\d{4}-\d{2}$/.test(q.monat) ? q.monat : previousMonth();
  const filter = typeof q.filter === "string" ? q.filter : "alle";
  const b = await board(actor, month);
  const back = `/abrechnung?monat=${month}${filter !== "alle" ? `&filter=${filter}` : ""}`;
  const rows = filterBoardRows(b.rows, filter);
  // e112: Originale gesammelt herunterladen (ZIP) – im aktuellen Filter bzw. je Kunde
  const withFile = rows.filter((r) => r.ts?.storagePath);
  const zipHref = (kunde?: string) => `/api/timesheets/zip?monat=${month}${filter !== "alle" ? `&filter=${filter}` : ""}${kunde ? `&kunde=${kunde}` : ""}`;
  const filesByAccount = new Map<string, number>();
  for (const r of b.rows) if (r.ts?.storagePath) filesByAccount.set(r.accountId, (filesByAccount.get(r.accountId) ?? 0) + 1);
  const count = (k: string) => (k in b.counts.byFilter ? b.counts.byFilter[k as keyof typeof b.counts.byFilter] : b.counts.expected);
  const prev = shift(month, -1);
  const next = shift(month, 1);
  // e95: Bearbeiten in einer Detailkarte über der Tabelle (?offen=<Einsatz>) – die Zeilen bleiben schlank
  const openRow = q.offen ? b.rows.find((r) => r.engagementId === q.offen) ?? null : null;
  const targets = openRow?.ts && !openRow.ts.billedAt && !openRow.ts.mocoActivities.length ? await moveTargets(actor, openRow.ts) : [];
  const strays = openRow ? await strayTimesheets(actor, openRow.engagementId, month) : [];
  const parked = await listParked(actor);
  const invCheck = (await loadTsSettings(actor.workspaceId)).invoices ?? null;
  const accountIdByName = new Map(b.rows.map((r) => [r.accountName, r.accountId]));
  const accounts = [...new Map(b.rows.map((r) => [r.accountId, { id: r.accountId, name: r.accountName, rule: r.rule }])).values()];
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Timesheets &amp; Abrechnung</h1>
        <nav className="ml-auto flex items-center gap-2 text-sm" aria-label="Monat">
          <Link href={`/abrechnung?monat=${prev}`} className="btn btn-secondary btn-small">← {monthLabel(prev)}</Link>
          <strong>{monthLabel(month)}</strong>
          {next <= todayIso().slice(0, 7) && <Link href={`/abrechnung?monat=${next}`} className="btn btn-secondary btn-small">{monthLabel(next)} →</Link>}
        </nav>
      </div>
      <p className="muted text-sm">Berater laden bis zum 3. Arbeitstag hoch ({fmtDate(b.dueConsultant)}{b.overdueConsultant ? " – vorbei" : ""}), Ziel des Backoffice: Rechnung innerhalb von {RECHNUNG_FRIST_ARBEITSTAGE} Arbeitstagen nach Eingang des Timesheets (so zählt es die Kennzahl). Für pünktlich eingegangene Timesheets ist das der 5. Arbeitstag ({fmtDate(b.dueBilling)}{b.overdueBilling ? " – vorbei" : ""}). Die Originale liegen in SharePoint unter Timesheets › {month}. Nur das Backoffice sieht diese Seite. Spalte „Moco“: Stunden laut Moco-Zeiterfassung (Tagesabgleich) – im Pilot bucht die Anwendung selbst. <Link href="/abrechnung/pilot" className="link">Pilot &amp; Rückmeldungen</Link></p>
      <Feedback params={sp} />
      {bo && mocoEnabled() && (
        <form action={mocoBillingCheckAction} className="flex flex-wrap items-center gap-2 text-xs" data-inline>
          <input type="hidden" name="back" value={back} />
          <span className="muted">Abgerechnet wird täglich aus Moco übernommen (Rechnung zum Projekt bzw. abgerechnete Zeiteinträge){invCheck ? `, zuletzt ${new Date(invCheck.at).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" })}` : ""}.</span>
          {invCheck?.note && <span style={{ color: "#8a5a00" }}>{invCheck.note}</span>}
          <PendingButton className="btn btn-secondary btn-small" busy="Gleiche ab …">Jetzt mit Moco abgleichen</PendingButton>
        </form>
      )}

      <section className="kpi-row" aria-label="Stand des Monats">
        <div className="kpi"><div className="kpi-value" style={b.counts.missing && b.overdueConsultant ? { color: "var(--danger)" } : undefined}>{b.counts.missing}</div><div className="kpi-label">Timesheets fehlen von {b.counts.expected} Einsätzen</div></div>
        <div className="kpi"><div className="kpi-value">{b.counts.toConfirm + b.counts.clarify}</div><div className="kpi-label">zu bestätigen{b.counts.clarify ? ` · ${b.counts.clarify} in Klärung` : ""}</div></div>
        <div className="kpi"><div className="kpi-value" style={b.counts.billable && b.overdueBilling ? { color: "var(--danger)" } : undefined}>{b.counts.billable}</div><div className="kpi-label">abzurechnen · {b.counts.billed} erledigt{b.counts.payoutOpen ? ` · ${b.counts.payoutOpen} Freelancer-Zahlung offen` : ""}</div></div>
        <div className="kpi"><div className="kpi-value">{fmtHours(b.counts.hours)} h</div><div className="kpi-label">{fmtHours(daysOf(b.counts.hours))} Tage{b.counts.revenue ? ` · ${eur(b.counts.revenue)} nach VK` : ""}</div></div>
      </section>

      {b.counts.missing > 0 && (
        <form action={remindMissingTimesheetsAction} className="flex flex-wrap items-center gap-3">
          <input type="hidden" name="month" value={month} /><input type="hidden" name="back" value={back} />
          <button className="btn btn-secondary btn-small" type="submit">Fehlende erinnern ({b.counts.missing})</button>
          <span className="muted text-xs">Interne werden direkt erinnert, bei Freelancern der BD des Einsatzes. Höchstens einmal am Tag je Einsatz.</span>
        </form>
      )}

      <nav className="pills" aria-label="Filter">
        {FILTERS.map((f) => (
          <Link key={f.key} href={`/abrechnung?monat=${month}${f.key !== "alle" ? `&filter=${f.key}` : ""}`} className="pill" aria-current={filter === f.key ? "page" : undefined} data-empty={count(f.key) === 0 ? "" : undefined}>{f.label} <span className="pill-count">{count(f.key)}</span></Link>
        ))}
      </nav>

      {parked.length > 0 && (
        <section className="card" id="geparkt" style={{ borderLeft: "4px solid #b7791f" }}>
          <h2 className="font-semibold">Timesheets ohne Einsatz ({parked.length})</h2>
          <p className="muted text-sm">Der passende Einsatz fehlt bzw. fehlte in der Anwendung. Sobald er angelegt ist (Moco-Import oder Angebot &amp; Bestellung), hier zuordnen.</p>
          <div className="space-y-2 mt-2 text-sm">
            {parked.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center gap-2">
                <strong>{p.person}</strong>
                <span className="muted">{monthLabel(p.month)} · <a href={`/api/timesheets/upload/${p.id}`} className="link" target="_blank" rel="noreferrer">{p.fileName}</a>{p.note ? ` · ${p.note}` : ""}</span>
                <form action={assignPendingTimesheetAction} className="flex flex-wrap items-center gap-2 ml-auto">
                  <input type="hidden" name="pendingId" value={p.id} /><input type="hidden" name="back" value={back} />
                  <select name="engagementId" className="select" style={{ width: "auto", maxWidth: 420 }} aria-label="Einsatz" required defaultValue="">
                    <option value="" disabled>Einsatz wählen …</option>
                    {p.targets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                  </select>
                  <PendingButton className="btn btn-secondary btn-small" busy="Lese …">Zuordnen</PendingButton>
                </form>
                <form action={discardParkedAction}><input type="hidden" name="pendingId" value={p.id} /><input type="hidden" name="back" value={back} /><button className="btn btn-secondary btn-small" type="submit">Verwerfen</button></form>
              </div>
            ))}
          </div>
        </section>
      )}
      {openRow && <Detail r={openRow} back={back} month={month} targets={targets} strays={strays} bo={bo} />}

      <section className="card">
        {bo && withFile.length > 0 && (
          <div className="flex items-center gap-2 mb-2 text-sm">
            <a href={zipHref()} className="btn btn-secondary btn-small" download>⬇ {withFile.length === 1 ? "Timesheet" : `${withFile.length} Timesheets`} herunterladen (ZIP)</a>
            <span className="muted text-xs">{filter === "alle" ? `alle Originale aus ${monthLabel(month)}` : "Originale in dieser Auswahl"}, Ordner je Kunde</span>
          </div>
        )}
        {rows.length === 0 ? <p className="empty">{b.rows.length ? "Nichts in diesem Filter." : `Im ${monthLabel(month)} lief kein Einsatz.`}</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Person</th><th>Kunde · Einsatz</th><th>Stand</th><th style={{ textAlign: "right" }}>Stunden</th><th style={{ textAlign: "right" }}>Moco</th><th>Weg</th><th></th></tr></thead>
            <tbody>{rows.map((r) => <Row key={r.engagementId} r={r} back={back} month={month} bo={bo} />)}</tbody>
          </table></div>
        )}
      </section>

      <section className="card">
        <h2 className="font-semibold mb-2">Je Kunde</h2>
        <div className="table-wrap"><table className="list text-sm">
          <thead><tr><th>Kunde</th><th style={{ textAlign: "right" }}>Einsätze</th><th style={{ textAlign: "right" }}>Stunden</th><th style={{ textAlign: "right" }}>Tage</th><th style={{ textAlign: "right" }}>Umsatz nach VK</th><th>Fehlt</th><th>Timesheets</th></tr></thead>
          <tbody>{b.byCustomer.map((c) => <tr key={c.name}><td>{c.name}</td><td style={{ textAlign: "right" }}>{c.count}</td><td style={{ textAlign: "right" }}>{fmtHours(c.hours)}</td><td style={{ textAlign: "right" }}>{fmtHours(daysOf(c.hours))}</td><td style={{ textAlign: "right" }}>{c.revenue ? eur(c.revenue) : "–"}</td><td>{c.missing ? <span style={{ color: "var(--danger)" }}>{c.missing}</span> : <span className="muted">–</span>}</td><td>{(() => { const id = accountIdByName.get(c.name); const n = id ? filesByAccount.get(id) ?? 0 : 0; return id && n ? <a href={`/api/timesheets/zip?monat=${month}&kunde=${id}`} className="link" download>⬇ {n} (ZIP)</a> : <span className="muted">–</span>; })()}</td></tr>)}</tbody>
        </table></div>
        <p className="muted text-xs mt-2">Umsatz = bestätigte (sonst gelesene) Stunden × VK des Monats; bei Tagessätzen Stunden ÷ 8. Feiertage NRW im Monat: {b.holidays.length ? b.holidays.map((d) => fmtDate(d)).join(", ") : "keine"}.</p>
      </section>

      {bo && <details className="card">
        <summary className="font-semibold cursor-pointer">Freigabe-Regel je Kunde</summary>
        <p className="muted text-sm mt-1">Was „vom Kunden freigegeben“ heißt: Unterschrift auf dem Blatt (Standard), jede Zeile „Approved“ (z. B. Portal-Exporte ohne Unterschrift) oder keine Freigabe.</p>
        <div className="table-wrap mt-2"><table className="list text-sm"><tbody>
          {accounts.map((a) => (
            <tr key={a.id}><td>{a.name}</td><td>
              <form action={timesheetSettingAction} className="flex items-center gap-2" data-inline>
                <input type="hidden" name="accountId" value={a.id} /><input type="hidden" name="back" value={back} />
                <select name="rule" defaultValue={a.rule} className="input" style={{ width: "auto" }} aria-label={`Freigabe-Regel ${a.name}`}>
                  {Object.entries(approvalLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                <button className="btn btn-secondary btn-small" type="submit">Speichern</button>
              </form>
            </td></tr>
          ))}
        </tbody></table></div>
      </details>}
    </div>
  );
}

const short = (name: string) => name.replace(/ \(.*\)$/, "");

function Row({ r, back, bo }: { r: BoardRow; back: string; month: string; bo: boolean }) {
  const ts = r.ts;
  const bill = r.billing.stage !== "OFFEN"; // e189: Stand der Abrechnung geht vor dem Timesheet-Stand
  const open = `${back}${back.includes("?") ? "&" : "?"}offen=${r.engagementId}#detail`;
  const moco = ts?.mocoState === "GEBUCHT" || ts?.mocoState === "VORHANDEN" ? Number(ts.mocoHours) : r.mocoMonth;
  const diff = moco !== null && r.hours !== null && r.status === "BESTAETIGT" ? Math.round((moco - r.hours) * 100) / 100 : null;
  const mocoProblem = ts?.mocoState === "KONFLIKT" || ts?.mocoState === "FEHLER";
  return (
    <tr id={`row-${r.engagementId}`}>
      <td style={{ whiteSpace: "nowrap" }}><strong>{short(r.person)}</strong><div className="muted text-xs">{r.kind === "FREELANCER" ? "Freelancer" : "intern"}</div></td>
      <td><Link href={`/einsaetze/${r.engagementId}`} className="link">{short(r.accountName)}</Link><div className="muted text-xs" style={{ maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.title}>{r.title}</div></td>
      <td style={{ whiteSpace: "nowrap" }}>
        <span className="status" data-tone={bill ? r.billing.tone : r.status === "BESTAETIGT" ? "ok" : r.status === "ERWARTET" ? undefined : "warn"} title={bill ? r.billing.hint ?? undefined : r.status === "ERWARTET" ? "Das Timesheet (Stundenzettel für den Kunden) ist noch nicht hochgeladen. Die Moco-Spalte zeigt davon unabhängig die dort gebuchten Stunden." : undefined}>{bill ? r.billing.label : r.status === "ERWARTET" ? "Timesheet fehlt" : statusLabel[r.status]}</span>
        {r.billed && ts?.billedRef && ts.billedRef !== "-" && <div className="muted text-xs" title={ts.billedRef.startsWith("Gutschrift ") ? "Gutschrift des Kunden" : ts.billedBy ? "von Hand gesetzt, in Moco bestätigt" : "aus Moco übernommen"}>{r.route === "RECHNUNG" && ts.billedMocoInvoiceId && mocoInvoiceUrl(ts.billedMocoInvoiceId) ? <a href={mocoInvoiceUrl(ts.billedMocoInvoiceId)!} className="link" target="_blank" rel="noreferrer">{ts.billedRef}</a> : ts.billedRef}</div>}
        {r.route === "GUTSCHRIFT" && ts?.billedMocoInvoiceId && mocoInvoiceUrl(ts.billedMocoInvoiceId) && <div className="muted text-xs"><a href={mocoInvoiceUrl(ts.billedMocoInvoiceId)!} className="link" target="_blank" rel="noreferrer" title="Buchungsbeleg zur Gutschrift in Moco – er steuert den Stand hier nicht, liefert aber den Zahlungseingang">Beleg in Moco</a></div>}
        {ts?.storagePath && <a href={`/api/timesheets/${ts.id}`} className="link text-xs" style={{ marginLeft: 6 }} title={`Timesheet herunterladen: ${ts.fileName}`} aria-label={`Timesheet ${short(r.person)} herunterladen`} download>⬇</a>}
        {r.warnings > 0 && !r.billed && <span className="text-xs" style={{ color: "#8a5a00", marginLeft: 6 }} title={ts?.checks.filter((c) => c.level === "warn").map((c) => c.text).join("\n")}>⚠ {r.warnings}</span>}
      </td>
      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{r.hours !== null ? `${fmtHours(r.hours)} h` : <span className="muted">–</span>}</td>
      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
        {moco !== null ? `${fmtHours(moco)} h` : <span className="muted">–</span>}
        {diff !== null && diff !== 0 && <span style={{ color: "var(--danger)", fontWeight: 600 }}> ({diff > 0 ? "+" : ""}{fmtHours(diff)})</span>}
        {diff === 0 && <span style={{ color: "#1f6b3a" }}> ✓</span>}
        {mocoProblem && <span style={{ color: "#8a5a00" }} title={ts?.mocoError ?? undefined}> ⚠</span>}
      </td>
      <td className="text-xs" style={{ whiteSpace: "nowrap" }} title={routeLabel[r.route]}>{routeShort[r.route]}</td>
      <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
        <div className="flex items-center justify-end gap-2">
        {bo && ts && r.status === "BESTAETIGT" && !r.billed ? (r.route === "GUTSCHRIFT" ? (ts.creditRequestedAt ? <Mark id={ts.id} what="BILLED" done={false} back={back} label="Gutschrift erhalten" /> : <Mark id={ts.id} what="CREDIT_REQUESTED" done={false} back={back} label="Gutschrift ausgelöst" />) : <Mark id={ts.id} what="BILLED" done={false} back={back} label="Rechnung geschrieben" />) : null}
        <Link href={open} className="btn btn-secondary btn-small">{r.status === "ERWARTET" ? (r.kind === "FREELANCER" ? "Hochladen" : "Öffnen") : r.status === "BESTAETIGT" ? "Öffnen" : "Prüfen"}</Link>
        </div>
      </td>
    </tr>
  );
}

/** e95: Alles zum Bearbeiten eines Einsatzes im Monat an einer Stelle – statt in der Tabellenzeile. */
function Detail({ r, back, month, targets, strays, bo }: { r: BoardRow; back: string; month: string; bo: boolean; targets: { id: string; label: string }[]; strays: Awaited<ReturnType<typeof strayTimesheets>> }) {
  const ts = r.ts;
  const warns = ts?.checks.filter((c) => c.level === "warn") ?? [];
  const infos = ts?.checks.filter((c) => c.level === "info") ?? [];
  const close = back.split("#")[0] ?? back;
  const here = `${close}${close.includes("?") ? "&" : "?"}offen=${r.engagementId}#detail`;
  return (
    <section className="card space-y-3" id="detail" style={{ borderLeft: "4px solid var(--accent)" }}>
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">{r.person} · {r.accountName}</h2>
        <span className="muted text-sm">{r.title}</span>
        <Link href={close} className="text-sm ml-auto">Schließen</Link>
      </div>
      <p className="text-sm muted">{r.kind === "FREELANCER" ? "Freelancer" : "intern"} · BD {r.bdName}{r.teamLeads.length ? ` · Leitung ${r.teamLeads.join(", ")}` : ""} · Freigabe: {approvalLabel[r.rule]}</p>
      <div className="grid md:grid-cols-2 gap-4 text-sm">
        <div className="space-y-2">
          <div><span className="status" data-tone={r.billed || r.status === "BESTAETIGT" ? "ok" : r.status === "ERWARTET" ? undefined : "warn"}>{r.billed ? "abgerechnet" : statusLabel[r.status]}</span>{r.billed && ts?.billedRef && ts.billedRef !== "-" ? <span className="muted"> · {ts.billedMocoInvoiceId && mocoInvoiceUrl(ts.billedMocoInvoiceId) ? <a href={mocoInvoiceUrl(ts.billedMocoInvoiceId)!} className="link" target="_blank" rel="noreferrer">{ts.billedRef} in Moco</a> : ts.billedRef}{ts.billedBy ? "" : " (aus Moco übernommen)"}</span> : null}{r.hours !== null && <strong> {fmtHours(r.hours)} h</strong>}{r.hours !== null && <span className="muted"> · {fmtHours(daysOf(r.hours))} Tage{r.revenue ? ` · ${eur(r.revenue)} nach VK` : ""}</span>}</div>
          {ts && <div><a href={`/api/timesheets/${ts.id}?ansehen=1`} className="link" target="_blank" rel="noreferrer">Original: {ts.fileName}</a>{ts.versionNo > 1 ? <span className="muted"> · Fassung {ts.versionNo}</span> : null}{ts.spWebUrl ? <> · <a href={ts.spWebUrl} className="link" target="_blank" rel="noreferrer">SharePoint</a></> : ts.status === "BESTAETIGT" ? <form action={refileTimesheetAction} className="inline" data-inline><input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={here} /> · <button type="submit" className="link" title={ts.spError ?? undefined}>{ts.spError ? "Ablage fehlgeschlagen – erneut" : "in SharePoint ablegen"}</button></form> : null}</div>}
          {r.status === "KLAERUNG" && ts?.clarifyNote && <p className="callout" data-tone="warn">In Klärung: {ts.clarifyNote}</p>}
          {warns.length > 0 && <div className="callout" data-tone="warn"><ul className="list-disc pl-5">{warns.map((c) => <li key={c.text}>{c.text}</li>)}</ul></div>}
          {infos.length > 0 && <ul className="muted text-xs list-disc pl-5">{infos.map((c) => <li key={c.text}>{c.text}</li>)}</ul>}
          {ts && r.rule === "UNTERSCHRIFT" && ts.customerApproved === null && r.status === "BESTAETIGT" && <p className="muted text-xs">Unterschrift beim Bestätigen nicht angehakt.</p>}
        </div>
        <div className="space-y-3">
          {ts && (r.status === "HOCHGELADEN" || r.status === "KLAERUNG") && (
            <form action={confirmTimesheetAction} className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={here} />
              <label className="muted">Gesamtstunden</label>
              <input name="hours" className="input" style={{ width: 100 }} defaultValue={ts.readHours ? fmtHours(ts.readHours) : ""} placeholder="Stunden" aria-label="Gesamtstunden" required={!ts.readHours} />
              {ts.customerApproved !== true && <label className="flex items-center gap-1"><input type="checkbox" name="customerApproved" /> vom Kunden freigegeben</label>}
              <PendingButton className="btn btn-primary btn-small" busy="…">Bestätigen</PendingButton>
            </form>
          )}
          {bo && ts && r.status === "HOCHGELADEN" && (
            <form action={clarifyTimesheetAction} className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={here} />
              <input name="note" className="input" style={{ flex: 1, minWidth: 180 }} placeholder="Was ist zu klären?" required />
              <button className="btn btn-secondary btn-small" type="submit">In Klärung nehmen</button>
            </form>
          )}
          {bo && ts && r.status === "BESTAETIGT" && (
            <div className="flex flex-wrap items-center gap-2">
              {r.route === "GUTSCHRIFT" ? <>
                <Mark id={ts.id} what="CREDIT_REQUESTED" done={!!ts.creditRequestedAt} back={here} label="Gutschrift ausgelöst (im Portal eingereicht)" />
                {ts.billedAt ? <Mark id={ts.id} what="BILLED" done back={here} label="abgerechnet (Gutschrift erhalten)" /> : (
                  <form action={markTimesheetAction} className="flex flex-wrap items-center gap-2" data-inline>
                    <input type="hidden" name="id" value={ts.id} /><input type="hidden" name="what" value="BILLED" /><input type="hidden" name="back" value={here} />
                    <input name="ref" className="input" style={{ width: 210 }} maxLength={60} placeholder="Gutschrift-Nr. (optional)" aria-label="Nummer der Gutschrift" />
                    <button type="submit" className="btn btn-secondary btn-small">Abgerechnet (Gutschrift erhalten)</button>
                  </form>
                )}
              </> : <>
                <Mark id={ts.id} what="BILLED" done={!!ts.billedAt} back={here} label="Rechnung geschrieben" />
                {ts.creditRequestedAt && <Mark id={ts.id} what="CREDIT_REQUESTED" done back={here} label="Gutschrift ausgelöst (Weg ist inzwischen Rechnung – zurücknehmen)" />}
              </>}
              {r.kind === "FREELANCER" && <Mark id={ts.id} what="PAYOUT" done={!!ts.payoutAt} back={here} label="Zahlung angewiesen" />}
            </div>
          )}
          {(!ts || !ts.billedAt) && (
            <form action={uploadTimesheetAction} encType="multipart/form-data" className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="engagementId" value={r.engagementId} /><input type="hidden" name="month" value={month} /><input type="hidden" name="back" value={here} />
              {ts?.status === "BESTAETIGT" && <input type="hidden" name="replace" value="1" />}
              <span className="muted">{ts ? "Neue Fassung:" : r.kind === "INTERN" ? `Statt ${short(r.person).split(" ")[0]} hochladen:` : "Timesheet:"}</span>
              <input type="file" name="file" required accept=".pdf,.xlsx,.csv,.txt" aria-label={`Timesheet ${r.person}`} style={{ maxWidth: 220 }} />
              <PendingButton className="btn btn-secondary btn-small" busy="Lese …">Hochladen</PendingButton>
            </form>
          )}
          {ts && r.billing.stage !== "OFFEN" && <p className="text-xs"><strong>Stand der Abrechnung: {r.billing.label}</strong>{r.billing.hint ? <span className="muted"> · {r.billing.hint}</span> : null}{r.route === "RECHNUNG" && r.billing.stage === "ERSTELLT" ? <span className="muted"> Sobald sie in Moco auf „Versendet“ steht (Versand aus Moco oder Status von Hand), zieht der tägliche Abgleich das hier nach.</span> : null}</p>}
          {ts && settled(ts) && <p className="muted text-xs">{ts.billedAt ? "Abgerechnet" : "Im Kundenportal eingereicht"} – umhängen oder zurückziehen geht erst, wenn {ts.billedAt ? `das Häkchen „${r.route === "GUTSCHRIFT" ? "abgerechnet (Gutschrift erhalten)" : "Rechnung geschrieben"}“` : "das Häkchen „Gutschrift ausgelöst“"} zurückgenommen ist (Klick darauf).</p>}
          {ts && !settled(ts) && ts.mocoActivities.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="muted text-xs">In Moco gebucht ({ts.mocoActivities.length} Tage) – zum Umhängen oder Zurückziehen zuerst die Buchung entfernen.</span>
              <form action={unbookTimesheetAction}><input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={here} /><button className="btn btn-secondary btn-small" type="submit">Moco-Buchung entfernen</button></form>
            </div>
          )}
          {ts && !settled(ts) && !ts.mocoActivities.length && (
            <div className="flex flex-wrap items-center gap-2">
              {targets.length > 0 && (
                <form action={moveTimesheetAction} className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={here} />
                  <select name="engagementId" className="select" style={{ width: "auto", maxWidth: "100%" }} aria-label="Anderer Einsatz" required defaultValue=""><option value="" disabled>Richtigen Einsatz wählen …</option>{targets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
                  <button className="btn btn-secondary btn-small" type="submit">Anderem Einsatz zuordnen</button>
                </form>
              )}
              <form action={withdrawTimesheetAction}><input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={here} /><button className="btn btn-secondary btn-small" type="submit">Zurückziehen</button></form>
              <form action={parkTimesheetAction} className="flex flex-wrap items-center gap-2 w-full">
                <input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={close} />
                <input name="note" className="input" style={{ flex: 1, minWidth: 200 }} placeholder="Richtiger Einsatz fehlt? Kunde / Projekt" />
                <button className="btn btn-secondary btn-small" type="submit">Lösen und parken</button>
              </form>
            </div>
          )}
          {strays.length > 0 && (
            <div className="callout" data-tone="warn"><div className="space-y-1">
              <strong>Timesheet von {short(r.person)} an einem anderen Einsatz in {monthLabel(month)}:</strong>
              {strays.map((x) => (
                <div key={x.ts.id} className="flex flex-wrap items-center gap-2">
                  <span>{x.label} · {x.ts.fileName} · {statusLabel[x.ts.status] ?? x.ts.status}</span>
                  {x.movable ? (
                    <form action={moveTimesheetAction}><input type="hidden" name="id" value={x.ts.id} /><input type="hidden" name="engagementId" value={r.engagementId} /><input type="hidden" name="back" value={here} /><button className="btn btn-secondary btn-small" type="submit">Hierher holen</button></form>
                  ) : <Link href={`${close}${close.includes("?") ? "&" : "?"}offen=${x.ts.engagementId}#detail`} className="link text-xs">dort öffnen (abgerechnet oder in Moco gebucht)</Link>}
                </div>
              ))}
            </div></div>
          )}
          {bo && <form action={timesheetSettingAction} className="flex flex-wrap items-center gap-2" data-inline>
            <input type="hidden" name="engagementId" value={r.engagementId} /><input type="hidden" name="back" value={here} />
            <label className="muted">Abrechnungsweg</label>
            <select name="route" defaultValue={r.route} className="select" style={{ width: "auto" }} aria-label="Abrechnungsweg">{Object.entries(routeLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <label className="flex items-center gap-1 text-xs" style={{ whiteSpace: "nowrap" }} title="Gilt dann für alle Einsätze dieses Kunden, auch für künftige – solange an einem Einsatz nichts anderes eingestellt ist."><input type="checkbox" name="forAccount" value="1" /> für alle Einsätze von {short(r.accountName)}</label>
            <button className="btn btn-secondary btn-small" type="submit">Speichern</button>
            <span className="muted text-xs">{r.routeFrom === "EINSATZ" ? "an diesem Einsatz eingestellt" : r.routeFrom === "KUNDE" ? "vom Kunden übernommen" : "Vorgabe"}</span>
          </form>}
          <div><div className="muted mb-1">Moco</div><MocoCell r={r} back={here} /></div>
        </div>
      </div>
    </section>
  );
}

/** e93: Moco-Spalte – Stunden laut Moco, Abweichung zum Timesheet, Stand der Buchung im Pilot. */
function MocoCell({ r, back }: { r: BoardRow; back: string }) {
  const ts = r.ts;
  const moco = ts?.mocoState === "GEBUCHT" || ts?.mocoState === "VORHANDEN" ? Number(ts.mocoHours) : r.mocoMonth;
  const diff = moco !== null && r.hours !== null && r.status === "BESTAETIGT" ? Math.round((moco - r.hours) * 100) / 100 : null;
  const label: Record<string, string> = { GEBUCHT: "gebucht", VORHANDEN: "stand schon drin", KONFLIKT: "fremde Einträge", FEHLER: "nicht gebucht", VERALTET: "alte Fassung" };
  return (
    <div className="space-y-1">
      <div>{moco !== null ? <>{fmtHours(moco)} h{diff !== null && diff !== 0 ? <span style={{ color: "var(--danger)", fontWeight: 600 }}> ({diff > 0 ? "+" : ""}{fmtHours(diff)})</span> : diff === 0 ? <span style={{ color: "#1f6b3a" }}> ✓</span> : null}</> : <span className="muted">–</span>}{r.booking && <span className="muted"> · Pilot</span>}</div>
      {ts?.mocoState && <span className="status" data-tone={ts.mocoState === "GEBUCHT" || ts.mocoState === "VORHANDEN" ? "ok" : "warn"} title={ts.mocoError ?? undefined}>{label[ts.mocoState] ?? ts.mocoState}</span>}
      {ts?.mocoError && (ts.mocoState === "FEHLER" || ts.mocoState === "KONFLIKT") && <div style={{ color: "#8a5a00" }}>{ts.mocoError}</div>}
      {ts && ts.mocoTasks?.length ? (
        <form action={chooseMocoTaskAction} className="flex items-center gap-1" data-inline>
          <input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={back} />
          <select name="taskId" className="input text-xs" style={{ width: "auto", padding: ".2rem .4rem" }} aria-label="Moco-Leistung">{ts.mocoTasks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          <PendingButton className="btn btn-secondary btn-small" busy="…">buchen</PendingButton>
        </form>
      ) : ts && r.booking && r.status === "BESTAETIGT" && ts.mocoState !== "GEBUCHT" && ts.mocoState !== "VORHANDEN" ? (
        <div className="flex flex-wrap gap-1">
          <form action={bookTimesheetAction} data-inline><input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={back} /><PendingButton className="btn btn-secondary btn-small" busy="…">{ts.mocoState ? "erneut buchen" : "in Moco buchen"}</PendingButton></form>
          {ts.mocoState === "FEHLER" && (ts.mocoError ?? "").startsWith("Nicht gebucht:") && <form action={bookTimesheetAction} data-inline><input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="checked" value="1" /><PendingButton className="btn btn-secondary btn-small" busy="…">Geprüft – trotzdem buchen</PendingButton></form>}
          {ts.mocoState === "KONFLIKT" && <form action={bookTimesheetAction} data-inline><input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="accept" value="1" /><PendingButton className="btn btn-secondary btn-small" busy="…">Moco-Stand gilt</PendingButton></form>}
        </div>
      ) : null}
      {r.mocoSyncedAt && <div className="muted" style={{ fontSize: ".68rem" }}>Moco-Stand {fmtDate(r.mocoSyncedAt.toISOString().slice(0, 10))}</div>}
    </div>
  );
}

function Mark({ id, what, done, back, label }: { id: string; what: string; done: boolean; back: string; label: string }) {
  return (
    <form action={markTimesheetAction} data-inline>
      <input type="hidden" name="id" value={id} /><input type="hidden" name="what" value={what} /><input type="hidden" name="back" value={back} />
      {done ? <><input type="hidden" name="undo" value="1" /><button type="submit" className="chip" title="Zurücknehmen">✓ {label}</button></> : <button type="submit" className="btn btn-secondary btn-small">{label}</button>}
    </form>
  );
}

function shift(month: string, n: number): string {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
}

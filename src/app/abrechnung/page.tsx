import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { fmtDate } from "@/lib/labels";
import { approvalLabel, board, canUseBoard, monthLabel, previousMonth, routeLabel, statusLabel, type BoardRow } from "@/modules/timesheets/service";
import { daysOf, fmtHours } from "@/modules/timesheets/parse";
import { todayIso } from "@/modules/work/calendar";
import { bookTimesheetAction, chooseMocoTaskAction, clarifyTimesheetAction, confirmTimesheetAction, markTimesheetAction, refileTimesheetAction, timesheetSettingAction, uploadTimesheetAction } from "../actions";

export const metadata = { title: "Timesheets & Abrechnung" };

const eur = (n: number) => n.toLocaleString("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const FILTERS = [
  { key: "alle", label: "Alle" },
  { key: "fehlt", label: "Fehlt" },
  { key: "pruefen", label: "Zu bestätigen / Klärung" },
  { key: "abrechnen", label: "Abzurechnen" },
  { key: "erledigt", label: "Abgerechnet" },
] as const;

/**
 * e92: Monatstafel des Backoffice – nur für das Team „Backoffice“. Wer fehlt, was ist zu prüfen, was ist abzurechnen
 * (Rechnung aus Moco oder Hays-Lieferantenportal), Summen je Kunde. Freelancer-Timesheets lädt das Backoffice hier hoch.
 */
export default async function AbrechnungPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const q = sp as Record<string, string | undefined>;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canUseBoard(actor))) notFound();
  const month = typeof q.monat === "string" && /^\d{4}-\d{2}$/.test(q.monat) ? q.monat : previousMonth();
  const filter = typeof q.filter === "string" ? q.filter : "alle";
  const b = await board(actor, month);
  const back = `/abrechnung?monat=${month}${filter !== "alle" ? `&filter=${filter}` : ""}`;
  const rows = b.rows.filter((r) => filter === "fehlt" ? r.status === "ERWARTET" : filter === "pruefen" ? r.status === "HOCHGELADEN" || r.status === "KLAERUNG" : filter === "abrechnen" ? r.status === "BESTAETIGT" && (!r.billed || r.payoutOpen) : filter === "erledigt" ? r.billed : true);
  const count = (k: string) => k === "fehlt" ? b.counts.missing : k === "pruefen" ? b.counts.toConfirm + b.counts.clarify : k === "abrechnen" ? b.counts.billable + b.counts.payoutOpen : k === "erledigt" ? b.counts.billed : b.counts.expected;
  const prev = shift(month, -1);
  const next = shift(month, 1);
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
      <p className="muted text-sm">Berater laden bis zum 3. Arbeitstag hoch ({fmtDate(b.dueConsultant)}{b.overdueConsultant ? " – vorbei" : ""}), abgerechnet wird bis zum 5. Arbeitstag ({fmtDate(b.dueBilling)}{b.overdueBilling ? " – vorbei" : ""}). Die Originale liegen in SharePoint unter Timesheets › {month}. Nur das Backoffice sieht diese Seite. Spalte „Moco“: Stunden laut Moco-Zeiterfassung (Tagesabgleich) – im Pilot bucht die Anwendung selbst. <Link href="/abrechnung/pilot" className="link">Pilot &amp; Rückmeldungen</Link></p>
      <Feedback params={sp} />

      <section className="kpi-row" aria-label="Stand des Monats">
        <div className="kpi"><div className="kpi-value" style={b.counts.missing && b.overdueConsultant ? { color: "var(--danger)" } : undefined}>{b.counts.missing}</div><div className="kpi-label">fehlen von {b.counts.expected} Einsätzen</div></div>
        <div className="kpi"><div className="kpi-value">{b.counts.toConfirm + b.counts.clarify}</div><div className="kpi-label">zu bestätigen{b.counts.clarify ? ` · ${b.counts.clarify} in Klärung` : ""}</div></div>
        <div className="kpi"><div className="kpi-value" style={b.counts.billable && b.overdueBilling ? { color: "var(--danger)" } : undefined}>{b.counts.billable}</div><div className="kpi-label">abzurechnen · {b.counts.billed} erledigt{b.counts.payoutOpen ? ` · ${b.counts.payoutOpen} Freelancer-Zahlung offen` : ""}</div></div>
        <div className="kpi"><div className="kpi-value">{fmtHours(b.counts.hours)} h</div><div className="kpi-label">{fmtHours(daysOf(b.counts.hours))} Tage{b.counts.revenue ? ` · ${eur(b.counts.revenue)} nach VK` : ""}</div></div>
      </section>

      <nav className="pills" aria-label="Filter">
        {FILTERS.map((f) => (
          <Link key={f.key} href={`/abrechnung?monat=${month}${f.key !== "alle" ? `&filter=${f.key}` : ""}`} className="pill" aria-current={filter === f.key ? "page" : undefined} data-empty={count(f.key) === 0 ? "" : undefined}>{f.label} <span className="pill-count">{count(f.key)}</span></Link>
        ))}
      </nav>

      <section className="card">
        {rows.length === 0 ? <p className="empty">{b.rows.length ? "Nichts in diesem Filter." : `Im ${monthLabel(month)} lief kein Einsatz.`}</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Person</th><th>Kunde · Einsatz</th><th>Stand</th><th style={{ textAlign: "right" }}>Menge</th><th>Moco</th><th>Weg</th><th>Nächster Schritt</th></tr></thead>
            <tbody>{rows.map((r) => <Row key={r.engagementId} r={r} back={back} month={month} />)}</tbody>
          </table></div>
        )}
      </section>

      <section className="card">
        <h2 className="font-semibold mb-2">Je Kunde</h2>
        <div className="table-wrap"><table className="list text-sm">
          <thead><tr><th>Kunde</th><th style={{ textAlign: "right" }}>Einsätze</th><th style={{ textAlign: "right" }}>Stunden</th><th style={{ textAlign: "right" }}>Tage</th><th style={{ textAlign: "right" }}>Umsatz nach VK</th><th>Fehlt</th></tr></thead>
          <tbody>{b.byCustomer.map((c) => <tr key={c.name}><td>{c.name}</td><td style={{ textAlign: "right" }}>{c.count}</td><td style={{ textAlign: "right" }}>{fmtHours(c.hours)}</td><td style={{ textAlign: "right" }}>{fmtHours(daysOf(c.hours))}</td><td style={{ textAlign: "right" }}>{c.revenue ? eur(c.revenue) : "–"}</td><td>{c.missing ? <span style={{ color: "var(--danger)" }}>{c.missing}</span> : <span className="muted">–</span>}</td></tr>)}</tbody>
        </table></div>
        <p className="muted text-xs mt-2">Umsatz = bestätigte (sonst gelesene) Stunden × VK des Monats; bei Tagessätzen Stunden ÷ 8. Feiertage NRW im Monat: {b.holidays.length ? b.holidays.map((d) => fmtDate(d)).join(", ") : "keine"}.</p>
      </section>

      <details className="card">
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
      </details>
    </div>
  );
}

function Row({ r, back, month }: { r: BoardRow; back: string; month: string }) {
  const ts = r.ts;
  return (
    <tr id={ts ? `ts-${ts.id}` : undefined}>
      <td>
        <strong>{r.person}</strong>
        <div className="muted text-xs">{r.kind === "FREELANCER" ? "Freelancer" : "intern"} · BD {r.bdName}{r.teamLeads.length ? ` · Leitung ${r.teamLeads.join(", ")}` : ""}</div>
      </td>
      <td><Link href={`/einsaetze/${r.engagementId}`} className="link">{r.accountName}</Link><div className="muted text-xs">{r.title}</div></td>
      <td>
        <span className="status" data-tone={r.billed ? "ok" : r.status === "BESTAETIGT" ? "ok" : r.status === "ERWARTET" ? undefined : "warn"}>{r.billed ? "abgerechnet" : statusLabel[r.status]}</span>
        {r.warnings > 0 && !r.billed && <div className="text-xs" style={{ color: "#8a5a00" }} title={ts?.checks.filter((c) => c.level === "warn").map((c) => c.text).join("\n")}>{r.warnings} Hinweis{r.warnings === 1 ? "" : "e"}: {ts?.checks.find((c) => c.level === "warn")?.text}</div>}
        {r.status === "KLAERUNG" && ts?.clarifyNote && <div className="text-xs muted">{ts.clarifyNote}</div>}
        {ts && r.rule === "UNTERSCHRIFT" && ts.customerApproved === null && r.status === "BESTAETIGT" && <div className="text-xs muted">Unterschrift nicht bestätigt</div>}
      </td>
      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
        {r.hours !== null ? <>{fmtHours(r.hours)} h<div className="muted text-xs">{fmtHours(daysOf(r.hours))} T{r.revenue ? ` · ${eur(r.revenue)}` : ""}</div></> : <span className="muted">–</span>}
      </td>
      <td className="text-xs" style={{ minWidth: 150 }}><MocoCell r={r} back={back} /></td>
      <td>
        <form action={timesheetSettingAction} className="flex items-center gap-1" data-inline>
          <input type="hidden" name="engagementId" value={r.engagementId} /><input type="hidden" name="back" value={back} />
          <select name="route" defaultValue={r.route} className="input text-xs" style={{ width: "auto", padding: ".2rem .4rem" }} aria-label={`Abrechnungsweg ${r.person}`}>
            {Object.entries(routeLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <button className="btn btn-secondary btn-small" type="submit" title="Abrechnungsweg speichern">✓</button>
        </form>
      </td>
      <td className="text-xs" style={{ minWidth: 260 }}>
        {ts && (
          <div className="mb-1">
            <a href={`/api/timesheets/${ts.id}?ansehen=1`} className="link" target="_blank" rel="noreferrer">Original</a>
            {ts.spWebUrl ? <> · <a href={ts.spWebUrl} className="link" target="_blank" rel="noreferrer">SharePoint</a></> : ts.status === "BESTAETIGT" ? (
              <form action={refileTimesheetAction} className="inline" data-inline><input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={back} /> · <button type="submit" className="link" title={ts.spError ?? undefined}>{ts.spError ? "Ablage fehlgeschlagen – erneut" : "in SharePoint ablegen"}</button></form>
            ) : null}
          </div>
        )}
        {r.status === "ERWARTET" || (ts && !ts.billedAt && r.status !== "BESTAETIGT") ? (
          r.kind === "INTERN" && r.status === "ERWARTET" ? (
            <details><summary className="cursor-pointer muted">wartet auf {r.person.replace(/ \(.*\)$/, "").split(" ")[0]} · selbst hochladen</summary>
            <form action={uploadTimesheetAction} encType="multipart/form-data" className="flex flex-wrap items-center gap-1 mb-1">
            <input type="hidden" name="engagementId" value={r.engagementId} /><input type="hidden" name="month" value={month} /><input type="hidden" name="back" value={back} />
            <input type="file" name="file" required accept=".pdf,.xlsx,.csv,.txt" className="text-xs" aria-label={`Timesheet ${r.person}`} style={{ maxWidth: 190 }} />
            <PendingButton className="btn btn-secondary btn-small" busy="Lese …">{ts ? "Neue Fassung" : "Hochladen"}</PendingButton>
          </form>
            </details>
          ) : (
            <form action={uploadTimesheetAction} encType="multipart/form-data" className="flex flex-wrap items-center gap-1 mb-1">
            <input type="hidden" name="engagementId" value={r.engagementId} /><input type="hidden" name="month" value={month} /><input type="hidden" name="back" value={back} />
            <input type="file" name="file" required accept=".pdf,.xlsx,.csv,.txt" className="text-xs" aria-label={`Timesheet ${r.person}`} style={{ maxWidth: 190 }} />
            <PendingButton className="btn btn-secondary btn-small" busy="Lese …">{ts ? "Neue Fassung" : "Hochladen"}</PendingButton>
          </form>
          )
        ) : null}
        {ts && (r.status === "HOCHGELADEN" || r.status === "KLAERUNG") && (
          <>
            <form action={confirmTimesheetAction} className="flex items-center gap-1 mb-1">
              <input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={back} />
              <input name="hours" className="input text-xs" style={{ width: 80, padding: ".2rem .4rem" }} defaultValue={ts.readHours ? fmtHours(ts.readHours) : ""} placeholder="Stunden" aria-label="Gesamtstunden" required={!ts.readHours} />
              {ts.customerApproved !== true && <label className="flex items-center gap-1"><input type="checkbox" name="customerApproved" /> freigegeben</label>}
              <PendingButton className="btn btn-primary btn-small" busy="…">Bestätigen</PendingButton>
            </form>
            {r.status !== "KLAERUNG" && (
              <details><summary className="cursor-pointer muted">Klären …</summary>
                <form action={clarifyTimesheetAction} className="flex items-center gap-1 mt-1">
                  <input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={back} />
                  <input name="note" className="input text-xs" style={{ padding: ".2rem .4rem" }} placeholder="Was ist zu klären?" required />
                  <button className="btn btn-secondary btn-small" type="submit">In Klärung</button>
                </form>
              </details>
            )}
          </>
        )}
        {ts && r.status === "BESTAETIGT" && (
          <div className="flex flex-wrap items-center gap-1">
            <Mark id={ts.id} what="BILLED" done={!!ts.billedAt} back={back} label={r.route === "HAYS" ? "im Hays-Portal hochgeladen" : "Rechnung geschrieben"} />
            {r.kind === "FREELANCER" && <Mark id={ts.id} what="PAYOUT" done={!!ts.payoutAt} back={back} label="Zahlung angewiesen" />}
          </div>
        )}
      </td>
    </tr>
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

import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { fmtDate } from "@/lib/labels";
import { todayIso } from "@/modules/work/calendar";
import { canUseBoard, monthLabel, myTimesheets, previousMonth, statusLabel, type TimesheetRow } from "@/modules/timesheets/service";
import { daysOf, fmtHours } from "@/modules/timesheets/parse";
import { confirmTimesheetAction, uploadTimesheetAction } from "../actions";

export const metadata = { title: "Timesheet hochladen" };

/**
 * e92: Einstieg für Berater – Timesheet des Vormonats hochladen, Summe prüfen, bestätigen. Das Original legt die
 * Anwendung in SharePoint ab; das Backoffice rechnet daraus ab. Frist: 3. Arbeitstag des Folgemonats.
 */
export default async function TimesheetsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const q = sp as Record<string, string | undefined>;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const monthParam = typeof q.monat === "string" && /^\d{4}-\d{2}$/.test(q.monat) ? q.monat : previousMonth();
  const [mine, backoffice] = await Promise.all([myTimesheets(actor, monthParam), canUseBoard(actor)]);
  const prev = shift(mine.month, -1);
  const next = shift(mine.month, 1);
  const back = `/timesheets?monat=${mine.month}`;
  const open = typeof q.pruefen === "string" ? q.pruefen : null;
  return (
    <div className="space-y-6" style={{ maxWidth: 860 }}>
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Timesheet hochladen</h1>
        <nav className="ml-auto flex items-center gap-2 text-sm" aria-label="Monat">
          <Link href={`/timesheets?monat=${prev}`} className="btn btn-secondary btn-small">← {monthLabel(prev)}</Link>
          <strong>{monthLabel(mine.month)}</strong>
          {next <= todayIso().slice(0, 7) && <Link href={`/timesheets?monat=${next}`} className="btn btn-secondary btn-small">{monthLabel(next)} →</Link>}
        </nav>
      </div>
      <p className="muted text-sm">Das vom Kunden freigegebene Timesheet als PDF (oder Excel) hochladen, die gelesene Summe prüfen, bestätigen – fertig. Bitte bis zum <strong>3. Arbeitstag</strong> ({fmtDate(mine.due)}). Das Original liegt danach in SharePoint, das Backoffice rechnet daraus ab.{backoffice && <> · <Link href="/abrechnung" className="link">Zur Monatstafel</Link></>}</p>
      <Feedback params={sp} />

      {mine.items.length === 0 ? (
        <section className="card"><p className="empty">Für {monthLabel(mine.month)} ist dir kein Einsatz zugeordnet. Stimmt das nicht, bitte dem Backoffice Bescheid geben – die Zuordnung kommt aus dem Einsatz.</p></section>
      ) : mine.items.map(({ engagement: e, ts }) => (
        <section key={e.id} className="card" id={ts ? `ts-${ts.id}` : `e-${e.id}`}>
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="font-semibold">{e.accountName} <span className="muted font-normal">· {e.title}</span></h2>
            <span className="status ml-auto" data-tone={ts?.status === "BESTAETIGT" ? "ok" : "warn"}>{statusLabel[ts?.status ?? "ERWARTET"]}</span>
          </div>
          {ts && <Reading ts={ts} back={back} open={open === ts.id || ts.status !== "BESTAETIGT"} />}
          {(!ts || ts.status !== "BESTAETIGT" || open === `neu-${e.id}`) && !ts?.billedAt ? (
            <form action={uploadTimesheetAction} encType="multipart/form-data" className="mt-3 flex flex-wrap items-center gap-3">
              <input type="hidden" name="engagementId" value={e.id} />
              <input type="hidden" name="month" value={mine.month} />
              <input type="hidden" name="back" value={back} />
              {ts?.status === "BESTAETIGT" && <input type="hidden" name="replace" value="1" />}
              <input type="file" name="file" required accept=".pdf,.xlsx,.csv,.txt" aria-label={`Timesheet ${e.accountName}`} />
              <PendingButton className="btn btn-primary btn-small" busy="Lese …">{ts ? "Neue Fassung hochladen" : "Hochladen und lesen"}</PendingButton>
            </form>
          ) : ts?.status === "BESTAETIGT" && !ts.billedAt ? (
            <p className="text-sm mt-2"><Link href={`/timesheets?monat=${mine.month}&pruefen=neu-${e.id}#ts-${ts.id}`} className="link">Korrigierte Fassung hochladen</Link></p>
          ) : null}
        </section>
      ))}
      <p className="muted text-xs">Gebucht wird je Tag; ein Tag sind 8 Stunden. Exporte mit nur Wochensummen lehnt die Anwendung ab – bitte die Tagesansicht exportieren. Moco wird in dieser Stufe noch nicht automatisch gebucht; der bisherige Weg läuft einen Monat parallel weiter.</p>
    </div>
  );
}

function Reading({ ts, back, open }: { ts: TimesheetRow; back: string; open: boolean }) {
  const hours = ts.confirmedHours ?? ts.readHours;
  const warns = ts.checks.filter((c) => c.level === "warn");
  const infos = ts.checks.filter((c) => c.level === "info");
  return (
    <div className="mt-2 space-y-2 text-sm">
      <p>
        <a href={`/api/timesheets/${ts.id}?ansehen=1`} className="link" target="_blank" rel="noreferrer">{ts.fileName}</a>
        {ts.versionNo > 1 && <span className="muted"> · Fassung {ts.versionNo}</span>}
        <span className="muted"> · hochgeladen {fmtDate(ts.uploadedAt.toISOString().slice(0, 10))}</span>
        {ts.status === "BESTAETIGT" && <> · <strong>{fmtHours(ts.confirmedHours)} h</strong> ({fmtHours(daysOf(Number(ts.confirmedHours)))} Tage) bestätigt{ts.spWebUrl ? <> · <a href={ts.spWebUrl} className="link" target="_blank" rel="noreferrer">in SharePoint</a></> : null}</>}
        {ts.billedAt && <span className="muted"> · abgerechnet</span>}
      </p>
      {ts.status === "KLAERUNG" && ts.clarifyNote && <p className="callout" data-tone="warn">Backoffice klärt: {ts.clarifyNote}</p>}
      {open && (
        <>
          {ts.entries.length > 0 && (
            <details>
              <summary className="cursor-pointer">{ts.entries.length} Tage gelesen{ts.readSource === "KI" ? " (KI)" : ""} – {fmtHours(ts.readHours)} h</summary>
              <div className="table-wrap mt-1"><table className="list text-xs">
                <thead><tr><th>Tag</th><th style={{ textAlign: "right" }}>Stunden</th><th>Freigabe</th><th>Tätigkeit</th></tr></thead>
                <tbody>{ts.entries.map((x) => <tr key={x.date + x.note}><td>{fmtDate(x.date)}</td><td style={{ textAlign: "right" }}>{fmtHours(x.hours)}</td><td>{x.approved === true ? "approved" : x.approved === false ? "nicht approved" : ""}</td><td>{x.note}</td></tr>)}</tbody>
              </table></div>
            </details>
          )}
          {warns.length > 0 && <div className="callout" data-tone="warn"><ul className="list-disc pl-5">{warns.map((c) => <li key={c.text}>{c.text}</li>)}</ul></div>}
          {infos.length > 0 && <ul className="muted text-xs list-disc pl-5">{infos.map((c) => <li key={c.text}>{c.text}</li>)}</ul>}
          {ts.status !== "BESTAETIGT" && !ts.billedAt && (
            <form action={confirmTimesheetAction} className="flex flex-wrap items-end gap-3 mt-2">
              <input type="hidden" name="id" value={ts.id} />
              <input type="hidden" name="back" value={back} />
              <div>
                <label className="label" htmlFor={`h-${ts.id}`}>Gesamtstunden laut Timesheet</label>
                <input id={`h-${ts.id}`} name="hours" className="input" style={{ width: 140 }} inputMode="decimal" defaultValue={hours ? fmtHours(hours) : ""} placeholder="z. B. 160" required={!hours} />
              </div>
              {ts.customerApproved !== true && (
                <label className="flex items-center gap-2"><input type="checkbox" name="customerApproved" /> vom Kunden freigegeben</label>
              )}
              <input name="note" className="input" style={{ minWidth: 220, flex: 1 }} placeholder="Anmerkung, falls du die Summe änderst" />
              <PendingButton className="btn btn-primary btn-small" busy="Bestätige …">Summe bestätigen</PendingButton>
            </form>
          )}
        </>
      )}
    </div>
  );
}

function shift(month: string, n: number): string {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
}

import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { fmtDate } from "@/lib/labels";
import { todayIso } from "@/modules/work/calendar";
import { canUseBoard, loadTsSettings, monthLabel, moveTargets, myTimesheets, pendingUpload, previousMonth, settled, statusLabel, workdayAfter, type TimesheetRow } from "@/modules/timesheets/service";
import { bookingFor } from "@/modules/timesheets/booking";
import { mocoWriteOn } from "@/modules/o2o/moco";
import { daysOf, fmtHours } from "@/modules/timesheets/parse";
import { FileDrop } from "@/components/FileDrop";
import { Illustration } from "@/components/Illustration";
import { myCredits } from "@/modules/teamlead/revenue";
import { chooseMocoTaskAction, parkTimesheetAction, unbookTimesheetAction, assignPendingTimesheetAction, bookTimesheetAction, confirmTimesheetAction, moveTimesheetAction, timesheetFeedbackAction, uploadMatchTimesheetAction, uploadTimesheetAction, withdrawTimesheetAction } from "../actions";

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
  const [mine, backoffice, settings, credits, creditsPrev] = await Promise.all([myTimesheets(actor, monthParam), canUseBoard(actor), loadTsSettings(actor.workspaceId), myCredits(actor, new Date().toISOString().slice(0, 10)).catch(() => null), Promise.resolve(null)]);
  void creditsPrev;
  // e93: Pilot – bestätigte Tage gehen direkt nach Moco
  const writeOn = mocoWriteOn();
  const books = (ts: TimesheetRow | null) => writeOn && bookingFor(settings, { internalUserId: actor.userId, freelancerId: null }, ts);
  const pilot = writeOn && (settings.moco.mode === "ALLE" || (settings.moco.mode === "PILOT" && settings.moco.pilot.includes(actor.userId)));
  const prev = shift(mine.month, -1);
  const next = shift(mine.month, 1);
  const back = `/timesheets?monat=${mine.month}`;
  const open = typeof q.pruefen === "string" ? q.pruefen : null;
  // e95: ein Upload für alle Einsätze – die Anwendung erkennt den Einsatz und fragt, wenn es nicht eindeutig ist
  const pending = q.zuordnen ? await pendingUpload(actor, q.zuordnen) : null;
  const targets = new Map(await Promise.all(mine.items.filter((i) => i.ts && !settled(i.ts)).map(async (i) => [i.ts!.id, i.ts!.mocoActivities.length ? [] : await moveTargets(actor, i.ts!)] as const)));
  const missing = mine.items.filter((i) => !i.ts).length;
  // e186: ein Statuswort überall – wie auf Start: „offen“ bis zum 3. Arbeitstag, danach „überfällig“
  const late = todayIso() > workdayAfter(mine.month, 3);
  // die letzten sechs Monate mit Stand – ein Klick öffnet den Monat
  const recent = await Promise.all(Array.from({ length: 6 }, (_, i) => shift(previousMonth(), -i)).map(async (m) => {
    const x = m === mine.month ? mine : await myTimesheets(actor, m);
    const done = x.items.filter((i) => i.ts?.status === "BESTAETIGT").length;
    const up = x.items.filter((i) => i.ts).length;
    return { month: m, tone: !x.items.length ? "none" : done === x.items.length ? "ok" : "warn", label: !x.items.length ? (credits?.entry && m < credits.entry.slice(0, 7) ? "vor Eintritt" : "kein Einsatz") : done === x.items.length ? "bestätigt" : up === x.items.length ? "zu bestätigen" : todayIso() > workdayAfter(m, 3) ? "überfällig" : "offen" };
  }));
  return (
    <div className="space-y-6">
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
      <section className="card" aria-label="Die letzten Monate">
        <h2 className="eyebrow">Die letzten sechs Monate</h2>
        <ul className="ts-months">
          {recent.map((m) => (
            <li key={m.month}><Link href={`/timesheets?monat=${m.month}`} aria-current={m.month === mine.month ? "page" : undefined} data-tone={m.tone}><span>{monthLabel(m.month)}</span><em>{m.label}</em></Link></li>
          ))}
        </ul>
      </section>
      {pilot && mine.items.length > 0 && (
        <div className="callout" data-tone="warn"><div><strong>{settings.moco.mode === "PILOT" ? "Du bist im Pilot:" : "Neu:"}</strong> Nach dem Bestätigen bucht die Anwendung deine Stunden je Tag direkt in Moco. Bitte für diese Einsätze nicht mehr zusätzlich über den Langdock-Assistenten oder von Hand buchen. Stimmt etwas nicht, korrigiere die Tageswerte oder schreib eine kurze Rückmeldung – jede hilft.</div></div>
      )}

      {mine.items.length > 0 && mine.items.every((i) => i.ts?.status === "BESTAETIGT") && (
        <div className="win-card" role="status"><Illustration name="geschafft" size={56} /><div><strong>{monthLabel(mine.month)} ist erledigt.</strong><span>Dein Timesheet ist bestätigt und beim Backoffice – danke. Das nächste ist am {workdayAfter(shift(mine.month, 1), 3).split("-").reverse().join(".")} fällig.</span></div></div>
      )}
      {pending && (
        <section className="card" id="zuordnen" style={{ borderLeft: "4px solid var(--accent)" }}>
          <h2 className="font-semibold">Zu welchem Einsatz gehört „{pending.fileName}“?</h2>
          <p className="muted text-sm">Die Anwendung konnte es nicht eindeutig zuordnen. Oben steht, was am besten passt – mit dem Grund.</p>
          <form action={assignPendingTimesheetAction} className="mt-2 space-y-2 text-sm">
            <input type="hidden" name="pendingId" value={pending.id} /><input type="hidden" name="back" value={back} />
            {pending.candidates.map((c, i) => (
              <label key={c.engagementId} className="flex items-start gap-2">
                <input type="radio" name="engagementId" value={c.engagementId} defaultChecked={i === 0} required />
                <span><strong>{c.label}</strong>{c.reasons.length ? <span className="muted"> · {c.reasons.join(", ")}</span> : <span className="muted"> · keine Übereinstimmung im Text</span>}</span>
              </label>
            ))}
            <label className="flex items-start gap-2">
              <input type="radio" name="engagementId" value="__park" />
              <span><strong>Keiner davon – der richtige Einsatz fehlt in der Anwendung</strong><span className="muted"> · das Timesheet wird geparkt, das Backoffice ordnet es zu, sobald der Einsatz angelegt ist</span></span>
            </label>
            <input name="note" className="input" placeholder="Welcher Kunde bzw. welches Projekt? (bei „Keiner davon“)" />
            <PendingButton className="btn btn-primary btn-small" busy="Lese …">Weiter</PendingButton>
          </form>
        </section>
      )}
      {mine.items.length > 0 && !pending && (
        <section className="card">
          <div className="flex flex-wrap items-baseline gap-3 mb-3">
            <h2 className="font-semibold">{missing ? (mine.items.length > 1 ? `Timesheet hochladen – ${missing} von ${mine.items.length} fehlen noch` : `Timesheet ${monthLabel(mine.month)} hochladen`) : "Weiteres Timesheet hochladen"}</h2>
            <ol className="steps ml-auto" aria-label="Ablauf"><li data-on><b>1</b>Hochladen</li><li><b>2</b>Summe prüfen</li><li><b>3</b>Bestätigen</li></ol>
          </div>
          <div className="mb-3">
            <h3 className="eyebrow">Bevor du hochlädst</h3>
            <ul className="rule-list">
              <li>Die <strong>Tagesansicht</strong> exportieren – Exporte nur mit Wochensummen lehnt die Anwendung ab.</li>
              <li>Ein Tag sind 8 Stunden; mehr als <strong>10 Stunden an einem Tag</strong> werden abgelehnt.</li>
              <li>{pilot ? <>Nach dem Bestätigen bucht die Anwendung deine Stunden in Moco (unsere Zeiterfassung) – bitte nicht zusätzlich von Hand.</> : <>In Moco (unsere Zeiterfassung) buchst du <strong>wie bisher selbst</strong> – die Anwendung bucht für dich noch nicht.</>}</li>
            </ul>
          </div>
          <form action={uploadMatchTimesheetAction} encType="multipart/form-data">
            <input type="hidden" name="month" value={mine.month} /><input type="hidden" name="back" value={back} />
            <FileDrop name="file" accept=".pdf,.xlsx,.csv,.txt" label="Timesheet hierher ziehen oder auswählen" hint="Das vom Kunden freigegebene Timesheet als PDF, Excel, CSV oder Text" submit="Hochladen und lesen" busy="Lese …" />
          </form>
          <p className="muted text-sm mt-3">Danach zeigt dir die Anwendung die gelesenen Stunden je Tag und die Summe. Du prüfst, korrigierst bei Bedarf und bestätigst – erst dann geht es ans Backoffice.</p>
          {mine.items.length > 1 && <p className="muted text-xs mt-2">Die Anwendung erkennt den Einsatz an Bestellnummer, Kunde, Projektbegriffen und Laufzeit. Ist es nicht eindeutig, fragt sie nach.</p>}
        </section>
      )}

      {mine.items.length === 0 ? (
        <section className="card"><p className="empty">Für {monthLabel(mine.month)} ist dir kein Einsatz zugeordnet. Stimmt das nicht, bitte dem Backoffice Bescheid geben – die Zuordnung kommt aus dem Einsatz.</p></section>
      ) : mine.items.map(({ engagement: e, ts }) => (
        <section key={e.id} className="card" id={ts ? `ts-${ts.id}` : `e-${e.id}`}>
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="font-semibold">{e.accountName} <span className="muted font-normal">· {e.title}</span></h2>
            <span className="status ml-auto" data-tone={ts?.status === "BESTAETIGT" ? "ok" : "warn"}>{ts ? statusLabel[ts.status] : late ? "überfällig" : "offen"}</span>
          </div>
          {ts && <Reading ts={ts} back={back} open={open === ts.id || ts.status !== "BESTAETIGT"} booking={books(ts)} />}
          {!ts ? (
            <p className="muted text-sm mt-2">Noch kein Timesheet{e.orderReference ? ` · Bestellnummer ${e.orderReference}` : ""}.</p>
          ) : (ts.status !== "BESTAETIGT" || open === `neu-${e.id}`) && !settled(ts) ? (
            <form action={uploadTimesheetAction} encType="multipart/form-data" className="mt-3 flex flex-wrap items-center gap-3">
              <input type="hidden" name="engagementId" value={e.id} />
              <input type="hidden" name="month" value={mine.month} />
              <input type="hidden" name="back" value={back} />
              {ts.status === "BESTAETIGT" && <input type="hidden" name="replace" value="1" />}
              <span className="muted text-sm">Korrigierte Fassung für diesen Einsatz:</span>
              <input type="file" name="file" required accept=".pdf,.xlsx,.csv,.txt" aria-label={`Neue Fassung ${e.accountName}`} />
              <PendingButton className="btn btn-secondary btn-small" busy="Lese …">Neue Fassung hochladen</PendingButton>
            </form>
          ) : ts.status === "BESTAETIGT" && !settled(ts) ? (
            <p className="text-sm mt-2"><Link href={`/timesheets?monat=${mine.month}&pruefen=neu-${e.id}#ts-${ts.id}`} className="link">Korrigierte Fassung hochladen</Link></p>
          ) : null}
          {ts && targets.has(ts.id) && (
            <details className="mt-2 text-sm">
              <summary className="cursor-pointer muted">Falscher Einsatz?</summary>
              <div className="flex flex-wrap items-center gap-3 mt-2">
                {(targets.get(ts.id) ?? []).length > 0 && ts.mocoActivities.length === 0 && (
                  <form action={moveTimesheetAction} className="flex flex-wrap items-center gap-2">
                    <input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={back} />
                    <select name="engagementId" className="select" style={{ width: "auto", maxWidth: "100%" }} aria-label="Anderer Einsatz" required defaultValue=""><option value="" disabled>Richtigen Einsatz wählen …</option>{targets.get(ts.id)!.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
                    <button className="btn btn-secondary btn-small" type="submit">Diesem Einsatz zuordnen</button>
                  </form>
                )}
                {ts.mocoActivities.length > 0 ? (
                  <><span className="muted text-xs">Schon in Moco gebucht – zuerst die Buchung entfernen, dann umhängen oder zurückziehen.</span>
                  <form action={unbookTimesheetAction}><input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={back} /><button className="btn btn-secondary btn-small" type="submit">Moco-Buchung entfernen</button></form></>
                ) : <form action={withdrawTimesheetAction}><input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={back} /><button className="btn btn-secondary btn-small" type="submit">Zurückziehen</button></form>}
                {ts.mocoActivities.length === 0 && (
                  <form action={parkTimesheetAction} className="flex flex-wrap items-center gap-2 w-full">
                    <input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={back} />
                    <input name="note" className="input" style={{ flex: 1, minWidth: 200 }} placeholder="Richtiger Einsatz fehlt? Welcher Kunde / welches Projekt?" />
                    <button className="btn btn-secondary btn-small" type="submit">Lösen und ans Backoffice geben</button>
                  </form>
                )}
              </div>
            </details>
          )}
        </section>
      ))}
      {mine.others.length > 0 && (
        <details className="card text-sm" open={mine.items.length === 0}>
          <summary className="cursor-pointer font-semibold">Weitere Einsätze von dir ({mine.others.length}) – laufen laut Anwendung im {monthLabel(mine.month)} nicht</summary>
          <p className="muted text-xs mt-1">Stimmt die Laufzeit nicht (z. B. Start zu spät eingetragen), kannst du das Timesheet trotzdem hier hochladen. Es wird dann nicht automatisch in Moco gebucht, bis das Backoffice die Laufzeit geprüft hat.</p>
          <div className="space-y-2 mt-2">
            {mine.others.map((o) => (
              <form key={o.id} action={uploadTimesheetAction} encType="multipart/form-data" className="flex flex-wrap items-center gap-2">
                <input type="hidden" name="engagementId" value={o.id} /><input type="hidden" name="month" value={mine.month} /><input type="hidden" name="back" value={back} />
                <span><strong>{o.accountName}</strong> · {o.title} <span className="muted">({o.start ? fmtDate(o.start) : "?"} – {o.end ? fmtDate(o.end) : "offen"})</span></span>
                <input type="file" name="file" required accept=".pdf,.xlsx,.csv,.txt" aria-label={`Timesheet ${o.accountName}`} />
                <PendingButton className="btn btn-secondary btn-small" busy="Lese …">Für {monthLabel(mine.month)} hochladen</PendingButton>
                <Link href={`/einsaetze/${o.id}?korrektur=1#korrektur`} className="link text-xs">Laufzeit korrigieren</Link>
              </form>
            ))}
          </div>
        </details>
      )}
      {/* e186: die Regeln stehen jetzt lesbar über der Ablagefläche; ohne offenen Einsatz bleiben sie hier */}
      {!(mine.items.length > 0 && !pending) && <p className="muted text-xs">Gebucht wird je Tag; ein Tag sind 8 Stunden. Ein Timesheet mit mehr als 10 Stunden an einem Tag wird abgelehnt. Exporte mit nur Wochensummen lehnt die Anwendung ab – bitte die Tagesansicht exportieren. {pilot ? "Für dich bucht die Anwendung in Moco." : "Für dich wird Moco noch nicht automatisch gebucht; bitte wie bisher buchen."}</p>}
      {pilot && (
        <details className="card text-sm">
          <summary className="cursor-pointer font-semibold">Rückmeldung zur Moco-Buchung</summary>
          <form action={timesheetFeedbackAction} className="mt-2 space-y-2">
            <input type="hidden" name="back" value={back} />
            <div className="flex flex-wrap gap-3">
              <label className="flex items-center gap-1"><input type="radio" name="verdict" value="FEHLER" defaultChecked /> etwas stimmt nicht</label>
              <label className="flex items-center gap-1"><input type="radio" name="verdict" value="IDEE" /> Idee / Wunsch</label>
              <label className="flex items-center gap-1"><input type="radio" name="verdict" value="PASST" /> alles gut</label>
            </div>
            <textarea name="note" className="input" rows={3} placeholder="Was ist passiert, was hättest du erwartet?" />
            <button className="btn btn-secondary btn-small" type="submit">Senden</button>
          </form>
        </details>
      )}
      {/* e186: der Credit-Stand steht hier nur noch als eine Zeile – die ganze Karte auf Start und unter Credits & Pitches */}
      {credits && <p className="text-sm"><strong>Deine Credits {credits.year}:</strong> {credits.total.toLocaleString("de-DE", { maximumFractionDigits: 1 })} von {credits.goal.toLocaleString("de-DE", { maximumFractionDigits: 1 })} · {credits.pct} %{credits.entry ? " (anteilig ab Eintritt)" : ""} <Link href="/credits" className="link">Stand im Detail</Link></p>}
    </div>
  );
}

const mocoLabel: Record<string, string> = { GEBUCHT: "in Moco gebucht", VORHANDEN: "stand schon so in Moco", KONFLIKT: "nicht gebucht – in Moco stehen schon Einträge", FEHLER: "nicht in Moco gebucht", VERALTET: "in Moco steht noch die alte Fassung" };

function Reading({ ts, back, open, booking }: { ts: TimesheetRow; back: string; open: boolean; booking: boolean }) {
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
        {ts.billedAt && <span className="muted"> · abgerechnet</span>}{!ts.billedAt && ts.creditRequestedAt && <span className="muted"> · beim Kunden eingereicht</span>}
      </p>
      {ts.status === "KLAERUNG" && ts.clarifyNote && <p className="callout" data-tone="warn">Backoffice klärt: {ts.clarifyNote}</p>}
      {booking && ts.mocoState && (
        <div className="space-y-1">
          <p><span className="status" data-tone={ts.mocoState === "GEBUCHT" || ts.mocoState === "VORHANDEN" ? "ok" : "warn"}>{mocoLabel[ts.mocoState] ?? ts.mocoState}</span>{ts.mocoState === "GEBUCHT" && <span className="muted"> · {ts.mocoActivities.length} Tage, {fmtHours(ts.mocoHours)} h{ts.mocoBookedAt ? ` am ${fmtDate(ts.mocoBookedAt.toISOString().slice(0, 10))}` : ""}</span>}</p>
          {ts.mocoError && <p className="text-xs" style={{ color: "#8a5a00" }}>{ts.mocoError}</p>}
          {ts.mocoTasks?.length ? (
            <form action={chooseMocoTaskAction} className="flex flex-wrap items-center gap-2" data-inline>
              <input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={back} />
              <span className="text-sm">Deine Leistung im Moco-Projekt:</span>
              <select name="taskId" className="select" style={{ width: "auto", maxWidth: "100%" }} required defaultValue="" aria-label="Moco-Leistung"><option value="" disabled>wählen …</option>{ts.mocoTasks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
              <PendingButton className="btn btn-primary btn-small" busy="Buche …">Speichern und buchen</PendingButton>
            </form>
          ) : null}
          {ts.mocoState === "FEHLER" && !ts.mocoTasks?.length && <form action={bookTimesheetAction} data-inline><input type="hidden" name="id" value={ts.id} /><input type="hidden" name="back" value={back} /><PendingButton className="btn btn-secondary btn-small" busy="Buche …">Erneut in Moco buchen</PendingButton></form>}
          {ts.mocoState === "GEBUCHT" && (
            <form action={timesheetFeedbackAction} className="flex flex-wrap items-center gap-2 text-xs">
              <input type="hidden" name="timesheetId" value={ts.id} /><input type="hidden" name="back" value={back} />
              <span className="muted">Stimmt die Buchung in Moco?</span>
              <button className="btn btn-secondary btn-small" type="submit" name="verdict" value="PASST">Ja, passt</button>
              <input name="note" className="input text-xs" style={{ padding: ".2rem .4rem", minWidth: 160, width: "auto", flex: 1 }} placeholder="Wenn nicht: was ist falsch?" />
              <button className="btn btn-secondary btn-small" type="submit" name="verdict" value="FEHLER">Fehler melden</button>
            </form>
          )}
        </div>
      )}
      {open && (
        <>
          {ts.entries.length > 0 && !(booking && ts.status !== "BESTAETIGT") && (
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
          {ts.status !== "BESTAETIGT" && !settled(ts) && (booking && ts.entries.length ? <DaysForm ts={ts} back={back} label="Tage bestätigen und in Moco buchen" /> : (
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
              {booking && <p className="muted text-xs w-full">Ohne lesbare Tageswerte kann nicht in Moco gebucht werden – das Backoffice bucht diesen Monat von Hand.</p>}
            </form>
          ))}
        </>
      )}
      {ts.status === "BESTAETIGT" && booking && !settled(ts) && ts.entries.length > 0 && (
            <details><summary className="cursor-pointer text-sm" title="Tageswerte korrigieren (bucht in Moco um)">Tageswerte korrigieren<span className="sum-note"> (bucht in Moco um)</span></summary><DaysForm ts={ts} back={back} label="Korrektur bestätigen und umbuchen" /></details>
          )}
    </div>
  );
}

/** e93: Tageswerte prüfen und korrigieren – die Summe ergibt sich aus den Tagen; leer oder 0 entfernt einen Tag. */
function DaysForm({ ts, back, label }: { ts: TimesheetRow; back: string; label: string }) {
  return (
    <form action={confirmTimesheetAction} className="mt-2 space-y-2">
      <input type="hidden" name="id" value={ts.id} />
      <input type="hidden" name="back" value={back} />
      <div className="table-wrap"><table className="list text-xs">
        <thead><tr><th>Tag</th><th style={{ textAlign: "right" }}>Stunden</th><th>Tätigkeit</th></tr></thead>
        <tbody>
          {ts.entries.map((x) => (
            <tr key={x.date}><td>{fmtDate(x.date)}</td><td style={{ textAlign: "right" }}><input name={`day.${x.date}`} defaultValue={fmtHours(x.hours)} inputMode="decimal" className="input text-xs" style={{ width: 70, padding: ".15rem .35rem", textAlign: "right" }} aria-label={`Stunden ${fmtDate(x.date)}`} /></td><td>{x.note}</td></tr>
          ))}
          {[0, 1].map((n) => (
            <tr key={`n${n}`}><td><input type="date" name={`newDate.${n}`} className="input text-xs" style={{ padding: ".15rem .35rem" }} aria-label="Zusätzlicher Tag" min={`${ts.month}-01`} max={`${ts.month}-31`} /></td><td style={{ textAlign: "right" }}><input name={`newHours.${n}`} inputMode="decimal" className="input text-xs" style={{ width: 70, padding: ".15rem .35rem", textAlign: "right" }} placeholder="h" aria-label="Stunden zusätzlicher Tag" /></td><td className="muted">fehlender Tag</td></tr>
          ))}
        </tbody>
      </table></div>
      <div className="flex flex-wrap items-center gap-3">
        {ts.customerApproved !== true && <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="customerApproved" /> vom Kunden freigegeben</label>}
        <input name="note" className="input text-sm" style={{ minWidth: 220, flex: 1 }} placeholder="Anmerkung, falls du etwas änderst" />
        <PendingButton className="btn btn-primary btn-small" busy="Buche …">{label}</PendingButton>
      </div>
      <p className="muted text-xs">Gelesen: {fmtHours(ts.readHours)} h. Die bestätigte Summe ergibt sich aus den Tagen; leer oder 0 entfernt einen Tag.</p>
    </form>
  );
}

function shift(month: string, n: number): string {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
}

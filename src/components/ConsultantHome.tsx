import Link from "next/link";
import { Illustration } from "@/components/Illustration";
import { CREDIT_TARGET } from "@/modules/teamlead/revenue";
import { monthGrid, shiftMonth, type CalEvent, type ConsultantHome as Home } from "@/modules/overview/consultant";
import { monthLabel } from "@/modules/timesheets/service";

const n1 = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 1 });
const day = (iso: string) => iso.split("-").reverse().join(".");
const shortDay = (iso: string) => `${Number(iso.slice(8))}.${Number(iso.slice(5, 7))}.`;
const KIND_LABEL: Record<CalEvent["kind"], string> = { timesheet: "Timesheet", credit: "Credit-Projekt", einsatz: "Einsatz", frist: "Frist", aufgabe: "Aufgabe" };

function greeting(now: Date): string {
  const h = Number(new Intl.DateTimeFormat("de-DE", { hour: "numeric", hour12: false, timeZone: "Europe/Berlin" }).format(now));
  return h < 11 ? "Guten Morgen" : h < 18 ? "Hallo" : "Guten Abend";
}

/**
 * e186: Einstieg für Beraterinnen und Berater – Begrüßung, die vier Aufgaben als Kacheln (jede mit Stand und genau
 * einer Handlung) und der eigene Kalender. Nichts davon ersetzt eine Fachseite; jede Kachel führt dorthin.
 */
export function ConsultantHome({ h, firstName, today, calMonth, children }: { h: Home; firstName: string; today: string; calMonth: string; /** steht zwischen Kacheln und Kalender: die Fragen dieser Woche */ children?: React.ReactNode }) {
  const t = h.timesheet;
  const c = h.credits;
  const o = h.outlook;
  const p = h.pitches;
  // e186: eine Zählung – genau das, was darunter als offen steht, einzeln benannt und verlinkt
  const todo: { label: string; href: string }[] = [
    ...(h.asks.open ? [{ label: h.asks.open === 1 ? "1 Frage" : `${h.asks.open} Fragen`, href: "#fragen" }] : []),
    ...(t.openMonths.length ? [{ label: t.openMonths.length === 1 ? `Timesheet ${monthLabel(t.openMonths[0]!)}` : `${t.openMonths.length} Timesheets (ab ${monthLabel(t.openMonths[0]!)})`, href: "/timesheets" }] : []),
    ...(p.drafts ? [{ label: p.drafts === 1 ? "1 Pitch im Entwurf" : `${p.drafts} Pitches im Entwurf`, href: "/credits#pitches" }] : []),
  ];
  const openTasks = todo.length;
  const goal = c?.goal ?? CREDIT_TARGET;
  const pct = c ? Math.min(100, Math.round((c.total / goal) * 100)) : 0;
  const upcoming = h.events.filter((e) => e.date >= today && !e.done).slice(0, 5);
  const weeks = monthGrid(calMonth, today, h.events);
  const pitchLine = [p.running && `${p.running} läuft`, p.done && `${p.done} wartet auf Abnahme`, p.waiting && `${p.waiting} eingereicht`, p.toStart && `${p.toStart} freigegeben`, p.drafts && `${p.drafts} im Entwurf`, p.accepted && `${p.accepted} abgenommen`].filter(Boolean).join(" · ");
  return (
    <div className="chome">
      <section className="chome-hero" aria-label="Begrüßung">
        <div>
          <p className="eyebrow">{new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Berlin" }).format(new Date(`${today}T12:00:00Z`))}</p>
          <h1 className="chome-title">{greeting(new Date())}, {firstName}.</h1>
          <p className="chome-sub">{openTasks === 0 ? "Alles erledigt – Fragen, Timesheet und Pitches sind auf Stand." : <>Offen: {todo.map((x, i) => <span key={x.href}>{i > 0 && " · "}<Link href={x.href} className="link">{x.label}</Link></span>)}.</>}</p>
        </div>
        <Illustration name={openTasks === 0 ? "geschafft" : "hero"} size={openTasks === 0 ? 104 : 124} />
      </section>

      {/* Offene Fragen stehen als Handlungsfeld direkt unter der Begrüßung – dann braucht es keine eigene Kachel dafür */}
      {h.asks.open > 0 && children}

      <div className="chome-tiles" data-n={h.asks.open > 0 ? 3 : 4}>
        {h.asks.open === 0 && <article className="chome-tile" data-state="done">
          <Illustration name="fragen" size={56} />
          <div className="chome-tile-body">
            <h2>Fragen zu deinen Kunden</h2>
            <p className="chome-figure">{h.asks.total ? <><strong>Beantwortet</strong> <span className="muted">· {h.asks.label} · danke</span></> : <><strong>Keine</strong> <span className="muted">in dieser Woche</span></>}</p>
            <p className="muted text-xs">Du bist am nächsten dran: ein Klick oder ein Satz je Frage hilft, Kunden gut zu betreuen.</p>
          </div>
          <Link href="/kunden" className="btn btn-secondary btn-small">Meine Kunden</Link>
        </article>}

        <article className="chome-tile" data-state={!t.consultant ? "idle" : t.openMonths.length ? (t.late || t.openMonths.length > 1 ? "late" : "todo") : "done"}>
          <Illustration name="timesheet" size={56} />
          <div className="chome-tile-body">
            <h2>Timesheet</h2>
            {!t.consultant ? (
              <><p className="chome-figure"><strong>Kein Einsatz</strong> <span className="muted">hinterlegt</span></p><p className="muted text-xs">Ein Timesheet wird fällig, sobald dir ein Einsatz zugeordnet ist. Stimmt das nicht, bitte dem Backoffice Bescheid geben.</p></>
            ) : t.openMonths.length ? (
              <><p className="chome-figure"><strong>{t.openMonths.length > 1 ? `${t.openMonths.length} Monate offen` : t.monthLabel}</strong> <span className={t.late ? "status status-warn" : "status"}>{t.late ? "überfällig" : "offen"}</span></p><p className="muted text-xs">{t.openMonths.length > 1 ? `Ältester: ${monthLabel(t.openMonths[0]!)}. ` : ""}{t.late ? `${t.monthLabel} war fällig am ${day(t.due)}` : `${t.monthLabel} fällig bis ${day(t.due)}`} (3. Arbeitstag){t.expected > 1 ? ` · ${t.missing} von ${t.expected} fehlen` : ""}. PDF hochladen, Summe prüfen, bestätigen.</p></>
            ) : (
              <><p className="chome-figure"><strong>{t.expected ? `${t.monthLabel} ist da` : "Nichts fällig"}</strong>{t.expected > 0 && <span className="status status-ok">erledigt</span>}</p><p className="muted text-xs">Als Nächstes: {t.nextMonthLabel}, fällig bis {day(t.nextDue)}.</p></>
            )}
          </div>
          {t.consultant ? <Link href={t.openMonths.length ? `/timesheets?monat=${t.openMonths[0]}` : "/timesheets"} className={t.openMonths.length ? "btn btn-small" : "btn btn-secondary btn-small"}>{t.openMonths.length ? "Jetzt hochladen" : "Timesheets ansehen"}</Link> : <Link href="/hilfe?q=timesheet" className="btn btn-secondary btn-small">Wie es geht</Link>}
        </article>

        <article className="chome-tile" data-state="info">
          <Illustration name="credits" size={56} />
          <div className="chome-tile-body">
            <h2>Deine Credits {today.slice(0, 4)}</h2>
            <p className="chome-figure"><strong>{n1(c?.total ?? 0)}</strong> <span className="muted">von {n1(goal)} · {c?.pct ?? 0} %{c?.entry ? " · anteilig ab Eintritt" : ""}</span>{c && c.total >= goal && <span className="status status-ok">Ziel erreicht</span>}</p>
            <div className="chome-meter" role="img" aria-label={`${n1(c?.total ?? 0)} von ${n1(goal)} Credits`}><span data-part="faktura" style={{ width: `${pct}%` }} />{o && <i style={{ left: `${Math.min(100, (o.target / Math.max(goal, c?.total ?? 0)) * 100)}%` }} title={`Soll bis heute: ${n1(o.target)}`} />}</div>
            <p className="muted text-xs">{!c ? "Noch keine Buchungen in diesem Jahr. Fakturatage und abgenommene interne Projekte zählen." : o ? `Marke im Balken: Soll heute ${n1(o.target)}. ${o.forecast != null ? `Bei gleichem Tempo ${n1(o.forecast)} zum Jahresende` : "Hochrechnung ab Februar"}${o.pending ? ` · ${n1(o.pending)} in Arbeit, zählen nach der Abnahme` : ""}.` : ""}</p>
          </div>
          <Link href="/credits" className="btn btn-secondary btn-small">Stand im Detail</Link>
        </article>

        <article className="chome-tile" data-state={p.drafts ? "todo" : "info"}>
          <Illustration name="pitch" size={56} />
          <div className="chome-tile-body">
            <h2>Internes Projekt pitchen</h2>
            <p className="chome-figure">{pitchLine ? <span>{pitchLine}</span> : <><strong>Idee?</strong> <span className="muted">In fünf Minuten eingereicht</span></>}</p>
            <p className="muted text-xs">{p.next ? `„${p.next.title}“ – geplant fertig bis ${day(p.next.plannedDone)}.` : "Beschreibe Nutzen, Aufwand und woran man sieht, dass es fertig ist. Freigegebene Projekte bringen Credits."}</p>
          </div>
          <div className="chome-tile-actions">
            <Link href="/credits?neu=1#formular" className="btn btn-small">Projekt pitchen</Link>
            {pitchLine && <Link href="/credits#pitches" className="btn btn-secondary btn-small">Meine Pitches</Link>}
          </div>
        </article>
      </div>

      <section className="card chome-cal" id="kalender" aria-label="Mein Kalender">
        <div className="chome-cal-head">
          <h2 className="font-semibold">Mein Kalender</h2>
          <nav className="chome-cal-nav" aria-label="Monat wechseln">
            <Link href={`/start?kal=${shiftMonth(calMonth, -1)}#kalender`} className="btn btn-secondary btn-small" aria-label="Vorheriger Monat">←</Link>
            <strong>{monthLabel(calMonth)}</strong>
            <Link href={`/start?kal=${shiftMonth(calMonth, 1)}#kalender`} className="btn btn-secondary btn-small" aria-label="Nächster Monat">→</Link>
            {calMonth !== today.slice(0, 7) && <Link href="/start#kalender" className="btn btn-quiet btn-small">Heute</Link>}
          </nav>
        </div>
        <div className="chome-cal-body">
          <table className="chome-grid">
            <thead><tr>{["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].map((d) => <th key={d} scope="col">{d}</th>)}</tr></thead>
            <tbody>
              {weeks.map((w) => (
                <tr key={w[0]!.date}>
                  {w.map((cell) => (
                    <td key={cell.date} data-out={!cell.inMonth || undefined} data-free={cell.free || undefined} data-today={cell.today || undefined} data-has={cell.events.length ? "1" : undefined}>
                      <span className="chome-daynum">{cell.day}</span>
                      {cell.events.map((e, i) => <Link key={i} href={e.href} className="chome-ev" data-kind={e.kind} data-done={e.done || undefined} title={`${KIND_LABEL[e.kind]}: ${e.label}${e.done ? " (erledigt)" : ""}`}><span className="chome-ev-text">{e.label}</span></Link>)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="chome-next">
            <h3 className="eyebrow">Als Nächstes</h3>
            {upcoming.length === 0 ? <p className="muted text-sm">Keine Fristen in Sicht.</p> : (
              <ul>
                {upcoming.map((e, i) => (
                  <li key={i}><span className="chome-date" data-kind={e.kind}>{shortDay(e.date)}</span><Link href={e.href}>{e.label}</Link></li>
                ))}
              </ul>
            )}
            <p className="chome-legend"><span data-kind="timesheet" />Timesheet<span data-kind="credit" />Credit-Projekt<span data-kind="einsatz" />Einsatz<span data-kind="frist" />Frist<span data-kind="aufgabe" />Aufgabe</p>
            <p className="muted text-xs">Deine Fristen für Timesheet, Credit-Projekte und Einsatz sowie Aufgaben mit Datum aus „Meine Arbeit“. Der Accountmeister stellt nichts in deinen Outlook-Kalender.</p>
          </div>
        </div>
      </section>
    </div>
  );
}

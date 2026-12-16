import Link from "next/link";
import { Hint } from "@/components/Hint";
import type { ReactNode } from "react";
import type { GfOverview } from "@/modules/overview/gf";
import { PLAN_TAGE_JE_MONAT } from "@/modules/kennzahlen/regeln";
import { chance } from "@/modules/kennzahlen/chancen";
import { HealthBadge } from "@/components/HealthBadge";
import { fmtDate, opportunityStatusLabel } from "@/lib/labels";
import { EXPIRY_WINDOW_LABEL } from "@/lib/window";
import { KpiTile } from "@/components/Kpi";
import { sinceLabel } from "@/lib/since";
import { BarChart, CHART_COLORS } from "@/components/charts/BarChart";
import { Sparkline, TrendChart } from "@/components/charts/TrendChart";
import { CHANCE_STEPS } from "@/lib/chanceStages";

const AMPEL: Record<string, string> = { ROT: "var(--danger)", GELB: "#b7791f", GRUEN: "#2f7d32" };
const AMPEL_LABEL: Record<string, string> = { ROT: "dringend", GELB: "beobachten", GRUEN: "keiner" };
const MONATE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const monthLabel = (m: string) => MONATE[Number(m.slice(5, 7)) - 1] ?? m;
const eur = (n: number) => `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 }).format(n)} €`;
const MOOD: Record<string, string> = { POSITIV: "positiv", MITTEL: "mittel", NEGATIV: "negativ" };

function Kpi({ value, label, href, warn, trend }: { value: ReactNode; label: string; href: string; warn?: boolean; trend?: ReactNode }) {
  return <KpiTile value={value} label={<>{label}{trend}</>} href={href} tone={warn ? "danger" : null} />;
}

/** e75: Veränderung gegenüber dem Vergleichsstand – Pfeil, Differenz, Farbe nach „gut“ oder „schlecht“. */
export function Trend({ now, base, since, goodUp, money }: { now: number | null; base: number | null | undefined; since: string; goodUp: boolean; money?: boolean }) {
  if (now == null || base == null) return null;
  const d = now - base;
  const fmt = (n: number) => (money ? eur(Math.abs(n)) : String(Math.abs(n)));
  if (d === 0) return <span className="kpi-trend" title={`unverändert seit ${since}`}>→ unverändert</span>;
  const good = d > 0 === goodUp;
  return <span className="kpi-trend" data-tone={good ? "ok" : "bad"} title={`am ${since}: ${money ? eur(base) : base}`}>{d > 0 ? "↑" : "↓"} {fmt(d)} seit {since}</span>;
}

/** Kopfzeile mit Kennzahlen – jede Zahl springt zu ihrem Block. */
export function GfKpis({ o }: { o: GfOverview }) {
  const k = o.kpis;
  const b = o.baseline?.values ?? {};
  const since = o.baseline ? o.baseline.day.split("-").reverse().slice(0, 2).join(".") + "." : "";
  const t = (key: keyof typeof k, goodUp: boolean, money = false, factor = 1) => (o.baseline ? <Trend now={k[key] == null ? null : (k[key] as number) * factor} base={b[key] == null ? null : b[key]! * factor} since={since} goodUp={goodUp} money={money} /> : null);
  return (
    <section className="kpi-row" aria-label="Kennzahlen">
      <KpiTile value={k.persons} label={<>Köpfe im Einsatz<span className="muted"> · {k.heads} Einsätze</span>{t("persons", true)}<Sparkline values={o.headsTrend.map((p) => p.value)} futureFrom={13} /></>} href="#koepfe" />
      <Kpi value={k.endingUndecided} label={`enden in ${EXPIRY_WINDOW_LABEL}, offen`} href="#laeuft-aus" warn={k.endingUndecided > 0} trend={t("endingUndecided", false)} />
      {k.revenueMonth != null && <Kpi value={eur(k.revenueMonth)} label={`Planumsatz je Monat, laufend${k.expiringMonth ? ` · ${eur(k.expiringMonth)} davon ohne Entscheidung` : ""}${k.plannedMonth ? ` · dazu ${eur(k.plannedMonth)} geplant` : ""}${o.actual && o.actual.sheetsConfirmed + o.actual.sheetsProvisional > 0 ? ` · Ist ${monthLabel(o.actual.month)}: ${eur(o.actual.confirmed)} aus ${o.actual.sheetsConfirmed} bestätigten Timesheets${o.actual.provisional ? `, ${eur(o.actual.provisional)} vorläufig (${o.actual.sheetsProvisional} noch nicht bestätigt)` : ""}${o.actual.withoutRate ? `, ${o.actual.withoutRate} ohne Satz` : ""}` : ""}${k.rateExpired ? ` · ${k.rateExpired} mit abgelaufenem Satz` : ""}`} href="#laeuft-aus" trend={t("revenuePlan", true, true)} />}
      <Kpi value={k.pipelinePerDay ? eur(chance.monatswert(k.pipelinePerDay)) : "ohne Satz"} label={`Pipeline je Monat · ${k.pipelineCount} Chancen${k.pipelineWeighted ? ` · gewichtet ${eur(chance.monatswert(k.pipelineWeighted))}` : ""}${k.pipelineRunning ? ` · ohne ${k.pipelineRunning} mit laufendem Einsatz` : ""}`} href="#pipeline" trend={t("pipelineNet", true, true, PLAN_TAGE_JE_MONAT)} />
      <Kpi value={<>{k.red} <span className="text-base font-medium">dringend</span></>} label={`Kunden mit Handlungsbedarf · ${k.yellow} beobachten`} href="#kunden" warn={k.red > 0} trend={t("red", false)} />
      <Kpi value={k.teamOverdue} label="überfällige Aufgaben und Check-ins im Team" href="#team" warn={k.teamOverdue > 0} trend={t("teamOverdue", false)} />
      {k.openSuggestions > 0 && <Kpi value={k.openSuggestions} label="offene KI-Vorschläge" href="/start#vorschlaege" />}
    </section>
  );
}

export function GfExpiring({ o }: { o: GfOverview }) {
  return (
    <section className="card" id="laeuft-aus">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">Laufen aus in {EXPIRY_WINDOW_LABEL} ({o.expiring.length}{o.kpis.endingUndecided !== o.expiring.length ? ` · davon ${o.kpis.endingUndecided} ohne Entscheidung` : ""})</h2>
        <Link href="/einsaetze?f=enden_8w" className="text-sm ml-auto">alle Einsätze</Link>
      </div>
      {o.expiring.length === 0 ? <p className="empty">Kein Einsatz endet in den nächsten {EXPIRY_WINDOW_LABEL}.</p> : (
        <div className="table-wrap"><table className="list text-sm mt-1">
          <thead><tr><th>Person</th><th>Kunde</th><th>Ende</th><th>Verlängerung</th><th>BD</th><th>Stimmung</th></tr></thead>
          <tbody>
            {o.expiring.map((e) => (
              <tr key={e.engagementId}>
                <td><Link href={`/einsaetze/${e.engagementId}#verlaengerung`}><strong>{e.person}</strong></Link></td>
                <td><Link href={`/kunden/${e.accountId}`}>{e.accountName}</Link></td>
                <td style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", color: e.urgent ? "var(--danger)" : undefined, fontWeight: e.urgent ? 600 : undefined }}>{fmtDate(e.end)} · {e.daysToEnd < 0 ? `seit ${-e.daysToEnd} T.` : `${e.daysToEnd} T.`}</td>
                <td style={{ color: e.decided ? "#2f7d32" : undefined }}>{e.renewal}</td>
                <td>{e.owner}</td>
                <td className="muted">{e.mood ? MOOD[e.mood] ?? e.mood : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </section>
  );
}

export function GfCustomers({ o }: { o: GfOverview }) {
  return (
    <section className="card" id="kunden">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">Bestandskunden ({o.customers.length})</h2>
        <Link href="/kundenrunde" className="text-sm ml-auto">Zur Kundenrunde</Link><Link href="/kunden" className="text-sm">alle Kunden</Link>
      </div>
      {o.customers.length === 0 ? <p className="empty">Keine Bestandskunden.</p> : (
        <div className="table-wrap"><table className="list text-sm mt-1">
          <thead><tr><th title="Handlungsbedarf laut Kundenrunde">Bedarf</th><th>Kunde</th><th>Health · Datenlage</th><th style={{ textAlign: "right" }}>Köpfe</th><th>Nächstes Ende</th><th>Verantwortlich</th><th>Warum</th></tr></thead>
          <tbody>
            {o.customers.map((c) => (
              <tr key={c.accountId}>
                <td><span aria-label={AMPEL_LABEL[c.ampel]} title={`Handlungsbedarf: ${AMPEL_LABEL[c.ampel]}`} style={{ display: "inline-block", width: 10, height: 10, borderRadius: 999, background: AMPEL[c.ampel] }} /></td>
                <td><Link href={`/kunden/${c.accountId}`}><strong>{c.name}</strong></Link></td>
                <td style={{ whiteSpace: "nowrap" }}>{c.level ? <Link href={`/kunden/${c.accountId}/health`} className="no-underline"><HealthBadge score={c.score} level={c.level as never} coverage={c.coverage ?? 0} /></Link> : "–"}{c.coverage != null && <span className="muted text-xs"> {c.coverage} %</span>}</td>
                <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{c.heads}{c.headsDelta !== 0 && <span style={{ color: c.headsDelta < 0 ? "var(--danger)" : "#2f7d32" }}> ({c.headsDelta > 0 ? "+" : ""}{c.headsDelta})</span>}</td>
                <td style={{ whiteSpace: "nowrap" }}>{c.nextEnd ? fmtDate(c.nextEnd) : "–"}</td>
                <td>{c.owner}</td>
                <td>{c.sentence}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {o.atRiskOther.length > 0 && (
        <p className="text-sm mt-3">
          <span className="muted">Gefährdet ohne laufenden Einsatz:</span>{" "}
          {o.atRiskOther.map((a, i) => (
            <span key={a.accountId}>{i > 0 && " · "}<Link href={`/kunden/${a.accountId}`}>{a.name}</Link> <Link href={`/kunden/${a.accountId}/health`} className="no-underline"><HealthBadge score={a.score} level={a.level as never} coverage={a.coverage} /></Link></span>
          ))}
        </p>
      )}
    </section>
  );
}

export function GfPipeline({ o }: { o: GfOverview }) {
  return (
    <section className="card" id="pipeline">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">Pipeline ({o.pipeline.length})</h2>
        <span className="muted text-xs">sortiert nach „hängt am längsten“ · VK/Tag = Verkaufssatz × Köpfe{o.kpis.pipelinePerDay ? ` · zusammen ${eur(o.kpis.pipelinePerDay)}/Tag ≈ ${eur(chance.monatswert(o.kpis.pipelinePerDay))}/Monat bei ${PLAN_TAGE_JE_MONAT} Tagen` : ""}{o.kpis.pipelineRunning ? ` · ohne ${o.kpis.pipelineRunning} Chancen mit laufendem Einsatz (stehen schon im Umsatz)` : ""}</span>
      </div>
      {o.pipeline.length > 0 && (
        <div className="mt-2 mb-3">
          <BarChart
            title="Pipeline je Stufe"
            labelWidth={200}
            bars={CHANCE_STEPS.filter((st) => o.pipeline.some((p) => p.status === st)).map((st, i, arr) => ({
              label: opportunityStatusLabel[st] ?? st,
              value: o.pipeline.filter((p) => p.status === st).length,
              color: CHART_COLORS.sequential[Math.min(Math.floor((i / Math.max(arr.length, 1)) * CHART_COLORS.sequential.length), CHART_COLORS.sequential.length - 1)],
              detail: "Chancen",
            }))}
          />
        </div>
      )}
      {o.pipeline.length === 0 ? <p className="empty">Keine offenen Chancen.</p> : (
        <div className="table-wrap"><table className="list text-sm mt-1">
          <thead><tr><th>Chance</th><th>Kunde</th><th>Stufe</th><th style={{ textAlign: "right" }}>seit</th><th>Verantwortlich</th><th style={{ textAlign: "right" }}>Köpfe</th><th style={{ textAlign: "right" }}>VK/Tag</th><th>Nächster Schritt</th></tr></thead>
          <tbody>
            {o.pipeline.map((p) => (
              <tr key={p.opportunityId}>
                <td><Link href={`/chancen/${p.opportunityId}`}><strong>{p.title}</strong></Link></td>
                <td><Link href={`/kunden/${p.accountId}`}>{p.accountName}</Link></td>
                <td>{opportunityStatusLabel[p.status] ?? p.status}{p.stageLag && <span className="chip" data-tone="warn" title="Einsatz läuft bereits – Stufe auf der Chance nachziehen" style={{ marginLeft: 6 }}>Einsatz läuft</span>}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", color: p.daysInStage >= 30 ? "var(--danger)" : p.daysInStage >= 14 ? "#8a5a00" : undefined }}>{sinceLabel(p.daysInStage).replace(/^seit /, "")}</td>
                <td>{p.owner}</td>
                <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{p.heads}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{p.vkPerDay ? eur(p.vkPerDay) : <span className="muted">–</span>}</td>
                <td>{p.stageStep ?? <span className="muted">–</span>}{p.next ? <div className="text-xs" style={{ color: p.overdue ? "var(--danger)" : "var(--muted)" }}>geplant: {p.next}{p.nextDue ? ` · ${fmtDate(p.nextDue)}` : ""}</div> : null}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </section>
  );
}

export function GfTeam({ o }: { o: GfOverview }) {
  return (
    <section className="card" id="team">
      <h2 className="font-semibold">Team – wo etwas liegt</h2>
      {o.team.length === 0 ? <p className="empty">Niemand hat offene Aufgaben.</p> : (
        <div className="table-wrap"><table className="list text-sm mt-1">
          <thead><tr><th>Person</th><th style={{ textAlign: "right" }}>offen</th><th style={{ textAlign: "right" }}>überfällig</th><th>älteste überfällig</th><th>zuletzt aktiv</th></tr></thead>
          <tbody>
            {o.team.map((t) => (
              <tr key={t.userId}>
                <td><strong>{t.name}</strong></td>
                <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{t.open}</td>
                <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: t.overdue ? "var(--danger)" : undefined, fontWeight: t.overdue ? 600 : undefined }}>{t.overdue}</td>
                <td>{t.oldestOverdue ? fmtDate(t.oldestOverdue) : "–"}</td>
                <td className="muted">{t.lastActive ? fmtDate(t.lastActive) : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      <Hint>Gezählt wie im Wochenplan jeder Person: Check-ins, angenommene Aufgaben, Arbeitsaufträge und angefragte Übergaben je Person.</Hint>
    </section>
  );
}

/** e65: Köpfe im Einsatz – 12 Wochen Verlauf und 12 Wochen Ausblick (aus den geplanten Enden): zeigt die „Klippe“. */
export function GfHeadsTrend({ o, title = "Köpfe im Einsatz – Verlauf und Ausblick" }: { o: Pick<GfOverview, "headsTrend">; title?: string }) {
  const t = o.headsTrend;
  const now = t[12]?.value ?? 0;
  const in12 = t.at(-1)?.value ?? 0;
  const ago12 = t[0]?.value ?? 0;
  const dm = (iso: string) => `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}.`;
  return (
    <section className="card" id="koepfe">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">{title}</h2>
        <span className="muted text-sm">vor 12 Wochen {ago12} · heute {now} · in 12 Wochen {in12} ohne Verlängerung{in12 < now ? <span style={{ color: "var(--danger)" }}> ({in12 - now})</span> : null}</span>
        <Link href="/einsaetze?f=enden_8w" className="text-sm ml-auto">auslaufende Einsätze</Link>
      </div>
      <div className="mt-2">
        <TrendChart title="Köpfe im Einsatz je Woche" points={t.map((p) => ({ label: dm(p.date), value: p.value, future: p.future }))} min={0} />
      </div>
      <Hint>Gestrichelt: Stand nach den heute geplanten Enden – jede bestätigte Verlängerung hebt die Linie.</Hint>
    </section>
  );
}

/**
 * e82: Ausblick für die Führung – Soll-Ist gegen die eingestellten Ziele, Umsatz der nächsten sechs Monate
 * (gesichert, mit offener Verlängerung, gewichtete Pipeline) und der Verlauf der letzten zwölf Wochen.
 */
export function GfOutlook({ o, saveAction }: { o: GfOverview; saveAction: (fd: FormData) => Promise<void> }) {
  const out = o.outlook ?? [];
  const k = o.kpis;
  const t = o.targets ?? { revenueMonth: null, heads: null };
  const max = Math.max(1, t.revenueMonth ?? 0, ...out.map((m) => m.secured + m.open + m.weighted));
  const pct = (n: number) => `${Math.max(0, Math.min(100, (n / max) * 100))}%`;
  const mon = (ym: string) => ["Jan", "Feb", "Mrz", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"][Number(ym.slice(5, 7)) - 1] + " " + ym.slice(2, 4);
  const hist = (o.history ?? []).filter((h) => h.values.revenuePlan != null || h.values.persons != null);
  const series = (key: string) => hist.map((h) => h.values[key]).filter((v): v is number => v != null);
  const sollIst = [
    { label: "Planumsatz je Monat (laufend)", ist: k.revenueMonth, soll: t.revenueMonth, money: true },
    { label: "Köpfe im Einsatz", ist: k.persons, soll: t.heads, money: false },
  ];
  return (
    <section className="card" id="ausblick">
      <div className="flex flex-wrap items-baseline gap-3 mb-3">
        <h2 className="font-semibold">Ausblick und Zielvergleich</h2>
        <span className="muted text-sm">gewichtete Pipeline {k.pipelineWeighted ? eur(chance.monatswert(k.pipelineWeighted)) : "–"} je Monat</span>
        <details className="ml-auto">
          <summary>Ziele einstellen</summary>
          <form action={saveAction} className="grid gap-3 mt-2">
            <div><label className="label" htmlFor="tg-rev">Ziel Planumsatz je Monat (€, laufende Einsätze)</label><input id="tg-rev" name="revenueMonth" className="input" inputMode="numeric" defaultValue={t.revenueMonth ?? ""} placeholder="z. B. 250000" /></div>
            <div><label className="label" htmlFor="tg-heads">Ziel Köpfe im Einsatz</label><input id="tg-heads" name="heads" className="input" inputMode="numeric" defaultValue={t.heads ?? ""} placeholder="z. B. 15" /></div>
            <p className="muted text-xs">Leer lassen = kein Ziel. Der Planumsatz rechnet je laufendem Einsatz Verkaufssatz × Plantage: höchstens {PLAN_TAGE_JE_MONAT} Tage je Person, anteilig nach vereinbartem Umfang, begrenzt durch ein Restkontingent; pausierte Einsätze zählen nicht. Bis Dezember 2026 rechnete er mit 20 Tagen ohne diese Regeln – ein älteres Ziel bitte daran messen und bei Bedarf anpassen.</p>
            <button className="btn" type="submit">Speichern</button>
          </form>
        </details>
      </div>
      <div className="grid md:grid-cols-2 gap-x-8 gap-y-3 mb-4">
        {sollIst.map((x) => (
          <div key={x.label} className="sollist">
            <div className="flex items-baseline gap-2"><span className="text-sm">{x.label}</span><strong className="ml-auto">{x.ist == null ? "–" : x.money ? eur(x.ist) : x.ist}</strong>{x.soll ? <span className="muted text-sm">von {x.money ? eur(x.soll) : x.soll}</span> : <span className="muted text-xs">kein Ziel eingestellt</span>}</div>
            {x.soll && x.ist != null ? (
              <>
                <div className="sollist-bar" role="progressbar" aria-valuemin={0} aria-valuemax={x.soll} aria-valuenow={x.ist} aria-label={`${x.label}: Stand gegen Ziel`}><span data-tone={x.ist >= x.soll ? "ok" : x.ist >= x.soll * 0.7 ? "warn" : "bad"} style={{ width: `${Math.min(100, Math.round((x.ist / x.soll) * 100))}%` }} /></div>
                <div className="muted text-xs mt-1">{Math.round((x.ist / x.soll) * 100)} % des Ziels{x.ist < x.soll ? ` · es fehlen ${x.money ? eur(x.soll - x.ist) : x.soll - x.ist}` : " · Ziel erreicht"}</div>
              </>
            ) : null}
          </div>
        ))}
        <p className="legend text-xs" style={{ gridColumn: "1 / -1" }}><span><i style={{ background: "#2f8a4a" }} />Ziel erreicht</span><span><i style={{ background: "#c98a1b" }} />ab 70 % des Ziels</span><span><i style={{ background: "var(--danger)" }} />unter 70 %</span></p>
      </div>
      <h3 className="font-medium text-sm mb-1">Umsatz der nächsten sechs Monate</h3>
      <div className="outlook" role="img" aria-label={`Umsatz-Ausblick: ${out.map((m) => `${mon(m.month)} gesichert ${eur(m.secured)}, offene Verlängerung ${eur(m.open)}, gewichtete Pipeline ${eur(m.weighted)}`).join("; ")}`}>
        {out.map((m) => (
          <div key={m.month} className="outlook-row" title={`${mon(m.month)}: gesichert ${eur(m.secured)} · Verlängerung offen ${eur(m.open)} · Pipeline gewichtet ${eur(m.weighted)}`}>
            <span className="outlook-month">{mon(m.month)}</span>
            <span className="outlook-track">
              <span className="outlook-seg" data-kind="secured" style={{ width: pct(m.secured) }} />
              <span className="outlook-seg" data-kind="open" style={{ width: pct(m.open) }} />
              <span className="outlook-seg" data-kind="weighted" style={{ width: pct(m.weighted) }} />
              {t.revenueMonth ? <span className="outlook-target" style={{ left: pct(t.revenueMonth) }} /> : null}
            </span>
            <span className="outlook-sum" title={`gesichert ${eur(m.secured)} · Verlängerung offen ${eur(m.open)} · Pipeline gewichtet ${eur(m.weighted)}`}>{eur(m.secured + m.open + m.weighted)}</span>
          </div>
        ))}
      </div>
      <p className="muted text-xs mt-2 flex flex-wrap gap-x-4 gap-y-1">
        <span><span className="outlook-key" data-kind="secured" /> gesichert (laufende Einsätze)</span>
        <span><span className="outlook-key" data-kind="open" /> endet in dem Monat, Verlängerung offen</span>
        <span><span className="outlook-key" data-kind="weighted" /> Pipeline, gewichtet nach Stufe (10 / 25 / 50 / 70 / 90 %)</span>
        {t.revenueMonth ? <span><span className="outlook-key" data-kind="target" /> Ziel</span> : null}
        <span>Zahl rechts: Summe der drei Teile</span>
      </p>
      <h3 className="font-medium text-sm mt-4 mb-1">Verlauf der letzten zwölf Wochen</h3>
      {hist.length < 2 ? <p className="muted text-sm">Der Verlauf entsteht aus den täglichen Ständen – ab dem zweiten Tag erscheint hier die Linie für Umsatz, gewichtete Pipeline und Köpfe.</p> : (
        <div className="grid sm:grid-cols-3 gap-4 text-sm">
          {[{ key: "revenuePlan", label: "Planumsatz je Monat", money: true, f: 1 }, { key: "pipelineWeightedNet", label: "Pipeline gewichtet je Monat", money: true, f: PLAN_TAGE_JE_MONAT }, { key: "persons", label: "Köpfe im Einsatz", money: false, f: 1 }].map((c) => {
            const v = series(c.key).map((n) => n * c.f);
            if (v.length < 2) return <div key={c.key}><div className="muted">{c.label}</div><div className="muted text-xs">noch zu wenig Stände</div></div>;
            // e139: keine leere Linie – solange sich der Wert nicht bewegt hat, steht der Stand als Satz da
            if (v.every((n) => n === v[0])) return <div key={c.key}><div className="muted">{c.label}</div><div className="text-xs">unverändert {c.money ? eur(v[0]!) : v[0]} seit {fmtDate(hist[0]!.day)}</div></div>;
            const d = v[v.length - 1]! - v[0]!;
            return (
              <div key={c.key}>
                <div className="muted">{c.label}</div>
                <Sparkline values={v} />
                <div className="text-xs"><span style={{ color: d > 0 ? "#1f6b3a" : d < 0 ? "var(--danger)" : undefined, fontWeight: 600 }}>{d > 0 ? "↑" : d < 0 ? "↓" : "→"} {c.money ? eur(Math.abs(d)) : Math.abs(d)}</span> <span className="muted">seit {hist[0]!.day.split("-").reverse().slice(0, 2).join(".")}.</span></div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

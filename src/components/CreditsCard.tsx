import type { PersonCredits } from "@/modules/teamlead/revenue";
import { CREDIT_TARGET, creditOutlook } from "@/modules/teamlead/revenue";

const n1 = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 1 });
const MONTHS = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
/** Soll je Monat: das Jahresziel gleichmäßig verteilt */
const PER_MONTH = CREDIT_TARGET / 12;

/**
 * e123: Credit-Stand (Vergütungsmodell) – Fakturatage + interne [Credit]-Projekte, Ziel 180 = 100 %.
 * e186: eine Skala und eine Farbsprache überall: 0 bis 180 (bei mehr bis zum Stand), Faktura blau, intern grün.
 */
export function CreditBar({ c, compact = false, target }: { c: PersonCredits; compact?: boolean; /** Soll bis heute als Marke */ target?: number | null }) {
  const max = Math.max(c.goal, c.total);
  const w = (v: number) => `${Math.min(100, (v / max) * 100)}%`;
  return (
    <div className={compact ? "space-y-1" : "space-y-2"}>
      <div className="credit-bar" data-compact={compact || undefined} role="img" aria-label={`${n1(c.total)} von ${n1(c.goal)} Credits, ${c.pct} % des Ziels`}>
        <span data-part="faktura" style={{ left: 0, width: w(c.faktura) }} />
        <span data-part="intern" style={{ left: w(c.faktura), width: w(c.internal) }} />
        {target != null && <i style={{ left: w(target) }} title={`Soll bis heute: ${n1(target)}`} />}
        {c.total > c.goal && <i data-goal style={{ left: w(c.goal) }} title={`Ziel: ${n1(c.goal)}`} />}
      </div>
      {!compact && (
        <div className="credit-scale"><span>0</span>{target != null && target / max <= 0.8 && <span style={{ left: w(target) }} data-mark>Soll heute {n1(target)}</span>}<span data-end>{target != null && target / max > 0.8 ? `Soll heute ${n1(target)} · ` : ""}{c.total > c.goal ? `${n1(c.total)} · Ziel ${n1(c.goal)} erreicht` : `Ziel ${n1(c.goal)}`}</span></div>
      )}
    </div>
  );
}

const stateNote = (p: PersonCredits["projects"][number]): string => {
  if (p.state === "OFFEN") return p.locked ? "gesperrt – wartet auf Abnahme" : "noch nicht abgenommen – zählt noch nicht";
  if (p.state === "ANDERES_JAHR") return "außerhalb des Projektjahres gebucht – zählt nicht";
  if (p.state === "OHNE_PITCH") return "ohne Pitch – zählt nicht";
  if (p.state === "OHNE_BUDGET") return "kein freigegebenes Budget – zählt noch nicht";
  return p.locked ? "abgenommen" : p.capped ? "gedeckelt" : p.cap != null && p.rest === 0 ? "ausgeschöpft" : p.cap != null && p.rest != null && p.rest <= p.cap * 0.2 ? "fast ausgeschöpft" : "zählt";
};

/** Verlauf je Monat: gestapelte Säulen (Faktura, intern gebucht) mit der Linie für das Soll je Monat. */
function MonthChart({ c }: { c: PersonCredits }) {
  const last = Number((c.through ?? `${c.year}-12`).slice(5, 7));
  const rows = MONTHS.slice(0, Math.max(last, 1)).map((label, i) => {
    const m = c.byMonth.find((x) => x.month === `${c.year}-${String(i + 1).padStart(2, "0")}`);
    // Monate vor dem Eintritt sind kein Rückstand – sie werden als solche gekennzeichnet
    return { label, faktura: m?.faktura ?? 0, internal: m?.internal ?? 0, before: !!c.entry && `${c.year}-${String(i + 1).padStart(2, "0")}` < c.entry.slice(0, 7) };
  });
  const max = Math.max(PER_MONTH * 1.25, ...rows.map((r) => r.faktura + r.internal));
  const h = (v: number) => `${(v / max) * 100}%`;
  return (
    <div>
      <div className="credit-chart" role="img" aria-label={`Credits je Monat ${c.year}; Soll je Monat ${n1(PER_MONTH)}`}>
        <i className="credit-chart-soll" style={{ bottom: h(PER_MONTH) }}><em>Soll je Monat {n1(PER_MONTH)}</em></i>
        {rows.map((r) => (
          <div key={r.label} className="credit-col" data-before={r.before || undefined} title={`${r.label} ${c.year}: ${n1(r.faktura)} Fakturatage${r.internal ? ` + ${n1(r.internal)} intern gebucht` : ""}`}>
            <b>{r.faktura + r.internal > 0 ? n1(r.faktura + r.internal) : ""}</b>
            <div className="credit-stack"><span data-part="gebucht" style={{ height: h(r.internal) }} /><span data-part="faktura" style={{ height: h(r.faktura) }} /></div>
            <small>{r.label}</small>
            {r.before && r.faktura + r.internal === 0 && <em>vor Eintritt</em>}
          </div>
        ))}
      </div>
      <p className="credit-legend"><span data-part="faktura" />Fakturatage<span data-part="gebucht" />auf internen Projekten gebucht – zählt erst nach der Abnahme</p>
      <details className="mt-2">
        <summary className="text-xs muted" style={{ cursor: "pointer" }}>Als Tabelle</summary>
        <div className="table-wrap"><table className="list text-sm"><thead><tr><th>Monat</th><th style={{ textAlign: "right" }}>Fakturatage</th><th style={{ textAlign: "right" }}>intern gebucht</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.label}><td>{r.label} {c.year}</td><td style={{ textAlign: "right" }}>{n1(r.faktura)}</td><td style={{ textAlign: "right" }}>{n1(r.internal)}</td></tr>)}</tbody></table></div>
      </details>
    </div>
  );
}

export function CreditsCard({ c, title = "Deine Credits", previous = false }: { c: PersonCredits; title?: string; /** e184: Gesamtsicht des Vorjahres (nur im Januar) */ previous?: boolean }) {
  // e186: Einordnung – Soll bis heute, Hochrechnung, in Arbeit (nur für das laufende Jahr)
  const o = previous ? null : creditOutlook(c, new Date().toISOString().slice(0, 10));
  const open = c.projects.filter((p) => p.state === "OFFEN");
  return (
    <section className="card space-y-4" aria-label={title}>
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">{title} {c.year}{previous ? " – Gesamt" : ""}</h2>
        {c.total >= c.goal && c.goal > 0 && <span className="status status-ok">Ziel erreicht · +{n1(c.total - c.goal)}</span>}
        {c.through && <span className="muted text-xs ml-auto">Stand: Buchungen bis {c.through.split("-").reverse().join(".")} · aus Moco, täglich aktualisiert</span>}
      </div>
      <p className="credit-lead"><strong>{n1(c.total)}</strong> von {n1(c.goal)} Credits <span className="muted">· {c.pct} % des Ziels{c.entry ? ` (anteilig ab Eintritt ${c.entry.split("-").reverse().join(".")}; ganzes Jahr: ${CREDIT_TARGET})` : ""}{o?.forecast != null ? ` · bei gleichem Tempo ${n1(o.forecast)} zum Jahresende` : ""}</span></p>
      <CreditBar c={c} target={o?.target ?? null} />
      <p className="credit-legend"><span data-part="faktura" />Fakturatage<span data-part="intern" />interne Projekte (abgenommen)</p>
      {o && (
        <div className="credit-stats">
          <div className="credit-stat"><b>{n1(o.target)}</b><span>{c.entry ? `Soll bis heute – anteilig seit deinem Eintritt am ${c.entry.split("-").reverse().join(".")}` : "Soll bis heute – das Jahresziel anteilig nach verstrichenen Tagen seit 1. Januar"}</span></div>
          <div className="credit-stat"><b>{o.forecast != null ? n1(o.forecast) : "–"}</b><span>{o.forecast != null ? "Hochrechnung zum Jahresende bei gleichem Tempo" : "Hochrechnung ab Februar"}</span></div>
          <div className="credit-stat"><b>{n1(o.pending)}</b><span>in Arbeit – zählen, sobald das Projekt abgenommen ist</span></div>
          <div className="credit-stat" data-tone={o.toGo <= 0 ? "ok" : undefined}><b>{o.toGo <= 0 ? `+${n1(c.total - c.goal)}` : n1(o.toGo)}</b><span>{o.toGo <= 0 ? `über dem Ziel (${n1(c.goal)}) – Ziel erreicht` : new Date().getUTCMonth() < 11 ? `noch bis zum Ziel (${n1(c.goal)}) – das sind ${n1(o.perMonth)} je Monat bis Jahresende` : `noch bis zum Ziel (${n1(c.goal)})`}</span></div>
        </div>
      )}
      {o && (open.length > 0 || o.toGo > 0) && (
        <div className="credit-next">
          <h3 className="eyebrow">So kommst du voran</h3>
          <ul>
            {open.map((p) => <li key={p.mocoProjectId}><strong>{p.name}</strong>: {n1(Math.min(p.days, p.cap ?? p.days))} Tage gebucht{p.rest ? `, ${n1(p.rest)} noch frei` : ""} – <a href="/credits#pitches" className="link">fertig melden</a>, dann zählen sie nach der Abnahme.</li>)}
            <li>Fakturatage kommen aus deinen Buchungen auf Kundenprojekten (8 Stunden = 1 Credit).</li>
            <li>Eine Idee für ein internes Projekt? <a href="/credits?neu=1#formular" className="link">Projekt pitchen</a> – freigegebene Tage zählen nach der Abnahme als Credits.</li>
          </ul>
        </div>
      )}
      <div>
        <h3 className="eyebrow">Verlauf {c.year}{!previous && (() => { const m = c.byMonth.find((x) => x.month === new Date().toISOString().slice(0, 7)); return m ? ` · ${MONTHS[Number(m.month.slice(5, 7)) - 1]} bisher ${n1(m.faktura + m.internal)} von ${n1(PER_MONTH)}` : ""; })()}</h3>
        <MonthChart c={c} />
      </div>
      <div className="table-wrap">
        <table className="list text-sm">
          <thead><tr><th>Woraus</th><th style={{ textAlign: "right" }}>Credits</th><th style={{ textAlign: "right" }}>gebucht</th><th style={{ textAlign: "right" }}>freigegeben</th><th style={{ textAlign: "right" }}>Rest</th><th>Stand</th></tr></thead>
          <tbody>
            <tr><td><span className="dot" data-part="faktura" />Fakturatage <span className="muted">({n1(c.fakturaHours)} Std. auf Kundenprojekten ÷ 8)</span></td><td style={{ textAlign: "right" }}><strong>{n1(c.faktura)}</strong></td><td style={{ textAlign: "right" }}>{n1(c.faktura)} Tage</td><td /><td /><td>zählt</td></tr>
            {c.projects.map((p) => (
              <tr key={p.mocoProjectId}><td><span className="dot" data-part={p.state === "ZAEHLT" ? "intern" : "offen"} />{p.name}</td><td style={{ textAlign: "right" }}><strong>{n1(p.credits)}</strong></td><td style={{ textAlign: "right" }}>{n1(p.days)} Tage</td><td style={{ textAlign: "right" }}>{p.cap != null ? n1(p.cap) : "–"}</td><td style={{ textAlign: "right" }}>{p.rest != null ? n1(p.rest) : "–"}</td><td>{stateNote(p)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {previous && <p className="muted text-xs">Vorjahressicht, sichtbar bis 31. Januar. Dezember-Stunden werden noch nachgebucht und Projekte bis 31.1. abgenommen – der Stand kann sich bis dahin ändern.</p>}
      <details>
        <summary className="text-xs muted" style={{ cursor: "pointer" }}>Wie gerechnet wird</summary>
        <p className="muted text-xs mt-1">1 Fakturatag (8 Std.) = 1 Credit. Interne Projekte sind in Moco als „[Credit] Name“ angelegt (Moco ist unsere Zeiterfassung); sie zählen bis zum freigegebenen Budget (Budget ÷ 100 €), ab 2027 nur mit Pitch und erst nach der Abnahme. Betrieb, OKR-Pool und eingemeldete Beiträge außerhalb von Moco sind hier nicht enthalten.</p>
      </details>
    </section>
  );
}

/** e186: Leerzustand – die Karte steht immer da, auch ohne Buchung. */
export function CreditsEmpty({ year }: { year: string }) {
  return (
    <section className="card space-y-2" aria-label="Deine Credits">
      <h2 className="font-semibold">Deine Credits {year}</h2>
      <p className="credit-lead"><strong>0</strong> von {CREDIT_TARGET} Credits</p>
      <div className="credit-bar" role="img" aria-label={`0 von ${CREDIT_TARGET} Credits`} />
      <p className="muted text-sm">Noch keine Buchungen in diesem Jahr. Credits entstehen aus Fakturatagen auf Kundenprojekten (8 Stunden = 1 Credit) und aus abgenommenen internen Projekten. Hast du keinen eigenen Kundeneinsatz, kommen deine Credits aus internen Projekten – <a href="/credits?neu=1#formular" className="link">Projekt pitchen</a>.</p>
    </section>
  );
}

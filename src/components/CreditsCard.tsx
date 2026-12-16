import type { PersonCredits } from "@/modules/teamlead/revenue";
import { CREDIT_TARGET } from "@/modules/teamlead/revenue";

const n1 = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 1 });

/** e123: Credit-Stand (Vergütungsmodell 2026) – Fakturatage + interne [Credit]-Projekte, Ziel 180 = 100 %. */
export function CreditBar({ c, compact = false }: { c: PersonCredits; compact?: boolean }) {
  const max = Math.max(CREDIT_TARGET * 1.4, c.total);
  const w = (v: number) => `${Math.min(100, (v / max) * 100)}%`;
  return (
    <div className={compact ? "space-y-1" : "space-y-2"}>
      <div style={{ position: "relative", height: compact ? 8 : 12, background: "var(--surface-2, #eef0f2)", borderRadius: 6, overflow: "hidden" }} role="img" aria-label={`${n1(c.total)} Credits, ${c.pct} % des Ziels`}>
        <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: w(c.faktura), background: "#2f8a3c" }} />
        <div style={{ position: "absolute", left: w(c.faktura), top: 0, bottom: 0, width: w(c.internal), background: "#1b7f86" }} />
        <div style={{ position: "absolute", left: w(CREDIT_TARGET), top: 0, bottom: 0, width: 2, background: "var(--text, #1a2233)" }} title="180 Credits = 100 %" />
      </div>
      {!compact && (
        <div className="muted text-xs" style={{ position: "relative", height: 16 }}>
          <span style={{ position: "absolute", left: 0 }}>0</span>
          <span style={{ position: "absolute", left: w(CREDIT_TARGET), transform: "translateX(-50%)", whiteSpace: "nowrap" }}>180 = 100 %</span>
          <span style={{ position: "absolute", right: 0 }}>nach oben offen →</span>
        </div>
      )}
    </div>
  );
}

const stateNote = (p: PersonCredits["projects"][number]): string => {
  const booked = `${n1(p.days)} Tage gebucht`;
  const cap = p.cap != null ? ` · freigegeben ${n1(p.cap)}${p.rest != null ? ` · Rest ${n1(p.rest)}` : ""}` : "";
  const lock = p.locked ? " · gesperrt" : p.capped ? " · gedeckelt" : p.cap != null && p.rest === 0 ? " · ausgeschöpft" : p.cap != null && p.rest != null && p.rest <= p.cap * 0.2 ? " · fast ausgeschöpft" : "";
  if (p.state === "OFFEN") return `· ${booked}${cap}${lock} · noch nicht abgenommen – zählt noch nicht`;
  if (p.state === "ANDERES_JAHR") return `· ${booked} · außerhalb des Projektjahres gebucht – zählt nicht`;
  if (p.state === "OHNE_PITCH") return `· ${booked} · ohne Pitch – zählt nicht`;
  if (p.state === "OHNE_BUDGET") return `· ${booked} · kein freigegebenes Budget – zählt noch nicht`;
  return `· ${booked}${cap}${lock}`;
};

export function CreditsCard({ c, title = "Deine Credits", previous = false }: { c: PersonCredits; title?: string; /** e184: Gesamtsicht des Vorjahres (nur im Januar) */ previous?: boolean }) {
  return (
    <section className="card space-y-3" aria-label={title}>
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">{title} {c.year}{previous ? " – Gesamt" : ""}</h2>
        <span className="text-2xl font-semibold">{n1(c.total)}</span>
        <span className="muted text-sm">Credits · {c.pct} % des Ziels (180)</span>
      </div>
      <CreditBar c={c} />
      <ul className="text-sm space-y-1">
        <li><span className="sys-dot" style={{ background: "#2f8a3c" }} /> <strong>{n1(c.faktura)}</strong> Fakturatage <span className="muted">({n1(c.fakturaHours)} Std. auf Kundenprojekten ÷ 8)</span></li>
        {c.projects.map((p) => (
          <li key={p.mocoProjectId}><span className="sys-dot" style={{ background: p.state === "ZAEHLT" ? "#1b7f86" : "#9aa3ad" }} /> <strong>{n1(p.credits)}</strong> {p.name} <span className="muted">{stateNote(p)}</span></li>
        ))}
      </ul>
      {previous && <p className="muted text-xs">Vorjahressicht, sichtbar bis 31. Januar. Dezember-Stunden werden noch nachgebucht und Projekte bis 31.1. abgenommen – der Stand kann sich bis dahin ändern.</p>}
      <p className="muted text-xs">Aus Moco, täglich aktualisiert{c.through ? ` (Buchungen bis ${c.through.split("-").reverse().join(".")})` : ""}. 1 Fakturatag (8 Std.) = 1 Credit; interne [Credit]-Projekte zählen bis zum freigegebenen Budget (Budget ÷ 100 €), ab 2027 nur mit Pitch und erst nach der Abnahme. Betrieb, OKR-Pool und eingemeldete Beiträge außerhalb von Moco sind hier nicht enthalten.</p>
    </section>
  );
}

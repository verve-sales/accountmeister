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

export function CreditsCard({ c, title = "Deine Credits" }: { c: PersonCredits; title?: string }) {
  return (
    <section className="card space-y-3" aria-label={title}>
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">{title} {c.year}</h2>
        <span className="text-2xl font-semibold">{n1(c.total)}</span>
        <span className="muted text-sm">Credits · {c.pct} % des Ziels (180)</span>
      </div>
      <CreditBar c={c} />
      <ul className="text-sm space-y-1">
        <li><span className="sys-dot" style={{ background: "#2f8a3c" }} /> <strong>{n1(c.faktura)}</strong> Fakturatage <span className="muted">({n1(c.fakturaHours)} Std. auf Kundenprojekten ÷ 8)</span></li>
        {c.projects.map((p) => (
          <li key={p.mocoProjectId}><span className="sys-dot" style={{ background: "#1b7f86" }} /> <strong>{n1(p.credits)}</strong> {p.name} <span className="muted">· {n1(p.days)} Tage gebucht{p.cap != null ? ` · freigegeben ${n1(p.cap)}` : " · kein freigegebenes Budget – zählt noch nicht"}{p.capped ? " · gedeckelt" : ""}</span></li>
        ))}
      </ul>
      <p className="muted text-xs">Aus Moco, täglich aktualisiert{c.through ? ` (Buchungen bis ${c.through.split("-").reverse().join(".")})` : ""}. 1 Fakturatag (8 Std.) = 1 Credit; interne [Credit]-Projekte zählen bis zum freigegebenen Budget (Budget ÷ 100 €). Betrieb, OKR-Pool und eingemeldete Beiträge außerhalb von Moco sind hier nicht enthalten.</p>
    </section>
  );
}

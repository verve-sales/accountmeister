import Link from "next/link";
import type { CaseView } from "@/modules/o2o/service";
import { systemStates } from "./SystemDots";

type Step = { key: string; label: string; state: "done" | "open" | "off"; note: string; href?: string | null; team: "ops" | "bo" };

/**
 * e145: der Vorgang als Kette über die Systeme – Angebot → Bestellung → Einsatz → Projekt in Moco → Unterlagen,
 * danach die Übergabe ans Backoffice (Timesheets, Rechnung). Zeigt, wo der Fall steht und wer gerade dran ist.
 * Nur Anzeige aus den vorhandenen Angaben des Vorgangs; nichts wird hier geändert.
 */
/** Die Schritte der Kette – auch für die Leiste „Als Nächstes“ am Einsatz. */
export function caseSteps(c: CaseView, mocoProjectId: number | string | null): Step[] | null {
  if (["ABGESAGT", "STORNIERT"].includes(c.status)) return null;
  const sys = systemStates(c);
  const moco = sys.find((s) => s.key === "moco")!;
  const sp = sys.find((s) => s.key === "sp")!;
  const ordered = c.status === "BEAUFTRAGT";
  const offered = ordered || c.status === "ANGEBOT_VERSENDET";
  const mocoDone = !!mocoProjectId || (ordered && moco.tone === "ok" && moco.text === "eingetragen");
  const steps: Step[] = [
    { key: "angebot", label: "Angebot", state: offered ? "done" : "open", note: offered ? (c.offerNumber ? `Nr. ${c.offerNumber}` : "liegt vor") : "zu bestätigen", team: "ops" },
    { key: "bestellung", label: "Bestellung", state: ordered ? (c.orderNumber ? "done" : "open") : "off", note: ordered ? (c.orderNumber ? `Nr. ${c.orderNumber}` : "Bestellnummer fehlt") : "noch keine", team: "ops" },
    { key: "einsatz", label: "Einsatz", state: c.engagementId ? "done" : ordered ? "open" : "off", note: c.engagementId ? "angelegt" : ordered ? "noch nicht angelegt" : "entsteht mit der Bestellung", href: c.engagementId ? `/einsaetze/${c.engagementId}` : null, team: "ops" },
    { key: "moco", label: "Projekt in Moco", state: mocoDone ? "done" : ordered ? "open" : "off", note: mocoDone ? (mocoProjectId ? `Projekt ${mocoProjectId}` : "eingetragen") : moco.text === "–" ? "noch nicht" : moco.text, team: "ops" },
    { key: "unterlagen", label: "Unterlagen", state: sp.tone === "ok" ? "done" : sp.tone === "bad" ? "open" : "off", note: sp.text, team: "ops" },
    { key: "abrechnung", label: "Timesheets und Rechnung", state: mocoDone ? "open" : "off", note: mocoDone ? "läuft beim Backoffice" : "beginnt nach der Projektanlage", href: mocoDone ? "/abrechnung" : null, team: "bo" },
  ];
  return steps;
}

export function CaseChain({ c, mocoProjectId, linkToCase }: { c: CaseView; mocoProjectId: number | string | null; /** an Chance und Einsatz: Überschrift führt zum Vorgang */ linkToCase?: boolean }) {
  const steps = caseSteps(c, mocoProjectId);
  if (!steps) return null;
  const next = steps.find((s) => s.state === "open");
  return (
    <section className="card" aria-label="Stand über die Systeme">
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="font-semibold">{linkToCase ? <>Angebot und Bestellung: <Link href={`/angebot-bestellung/${c.id}`}>{c.number}</Link></> : "Wo der Vorgang steht"}</h2>
        <span className="muted text-sm">{next ? <>Als Nächstes: <strong>{next.label}</strong> – {next.team === "ops" ? "Sales Operations" : "Backoffice"}</> : c.status === "ANGEBOT_VERSENDET" ? <>Als Nächstes: <strong>Bestellung des Kunden</strong> – sobald sie da ist, unten hochladen</> : "Alle Schritte bis zur Projektanlage sind erledigt."}</span>
      </div>
      <ol className="case-chain">
        {steps.map((s, i) => (
          <li key={s.key} data-state={s.state} data-team={s.team} data-handover={s.team === "bo" && steps[i - 1]?.team === "ops" ? "" : undefined}>
            <span className="case-chain-dot" aria-hidden>{s.state === "done" ? "✓" : i + 1}</span>
            <span className="case-chain-label">{s.href ? <Link href={s.href}>{s.label}</Link> : s.label}</span>
            <span className="case-chain-note">{s.note}</span>
          </li>
        ))}
      </ol>
      <p className="muted text-xs mt-2">Bis zur Projektanlage in Moco ist Sales Operations zuständig, danach das Backoffice (Timesheets prüfen, Rechnung vorbereiten).</p>
    </section>
  );
}

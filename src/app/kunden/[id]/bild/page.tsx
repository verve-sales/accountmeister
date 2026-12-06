import Link from "next/link";
import { KundenTabs } from "@/components/KundenTabs";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { DomainError } from "@/lib/errors";
import { fmtDate } from "@/lib/labels";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { HealthBadge } from "@/components/HealthBadge";
import { PendingButton } from "@/components/PendingButton";
import { accountPicture, ageLabel, layerLabel, type AccountPicture, type Layer, type PictureItem } from "@/modules/picture/service";
import { canLeadDevelopment } from "@/modules/development/service";
import { proposeDevelopmentAction } from "../../../actions";

export const metadata = { title: "Kundenbild" };

const WHO: Record<string, string> = { BD: "BD", BETREUUNG: "Betreuung", KONTAKTPATE: "Kontaktpate", PRINCIPAL: "Principal" };
const INTRO: Record<Layer, string> = {
  FAKT: "Was feststeht – Einsätze, Chancen, Personen, Buying Center.",
  AUSSAGE: "Was Beteiligte gesagt oder beobachtet haben, jüngstes zuerst. Ältere Aussagen sind blasser – sie sind ein Hinweis, kein Stand.",
  EINSCHAETZUNG: "Was daraus folgt – Health-Check, Strategiefaden, Chancen- und Buying-Center-Berater.",
  PLAN: "Vereinbarte und vorgeschlagene Prioritäten, Kundenagenda, offene nächste Schritte aus dem Strategiefaden.",
  AUFGABE: "Was gerade jemand tut. Die KI schlägt dazu nichts Doppeltes vor.",
};

/**
 * e91: Kundenbild – alles zu einem Kunden auf einer Seite, in vier Schichten mit Quelle und Alter. Dasselbe Bild bekommen
 * Kundenentwicklung, Assistent, Strategiefaden und die Berater als Kontext.
 */
export default async function KundenbildPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  let p: AccountPicture;
  try {
    p = await accountPicture(actor, id);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }
  const layers: Layer[] = ["FAKT", "AUSSAGE", "EINSCHAETZUNG", "PLAN", "AUFGABE"];
  const byTopic = (items: PictureItem[]) => [...new Map(items.map((i) => [i.topic, items.filter((x) => x.topic === i.topic)])).entries()];
  const lastAge = p.lastStatementAt ? ageLabel(p.items.find((i) => i.layer === "AUSSAGE" && i.at === p.lastStatementAt)?.ageDays ?? null) : null;
  return (
    <div className="space-y-6">
      <nav className="crumbs" aria-label="Pfad"><Link href="/kunden">Kunden</Link><Link href={`/kunden/${p.account.id}`}>{p.account.name}</Link><span>Kundenbild</span></nav>
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">{p.account.name}</h1>
        <span className="flex flex-wrap gap-2 ml-auto">
          {canLeadDevelopment(actor, p.account.id) && (
            <form action={proposeDevelopmentAction} data-inline>
              <input type="hidden" name="accountId" value={p.account.id} />
              <PendingButton className="btn btn-secondary btn-small" busy="Lese das Kundenbild …">Entwicklungsplan vorschlagen (KI)</PendingButton>
            </form>
          )}
        </span>
      </div>
      <KundenTabs accountId={p.account.id} active="bild" development={canLeadDevelopment(actor, p.account.id)} />
      <h2 className="text-lg font-semibold">Kundenbild</h2>
      <p className="muted text-sm">Alles, was die Anwendung über {p.account.name} weiß, an einer Stelle – mit Quelle und Alter je Zeile. Genau dieses Bild bekommt die KI, wenn sie Vorschläge macht, berät oder antwortet. Stand {fmtDate(p.today)}{p.account.bdName ? ` · BD ${p.account.bdName}` : ""}.</p>
      <Feedback params={sp} />

      <section className="kpi-row" aria-label="Überblick">
        <div className="kpi"><div className="kpi-value">{p.health ? <HealthBadge score={p.health.score} level={p.health.level as never} coverage={p.health.coverage} /> : "–"}</div><div className="kpi-label">Health-Check</div></div>
        {layers.map((l) => (
          <a key={l} href={`?offen=${l.toLowerCase()}#${l.toLowerCase()}`} className="kpi"><div className="kpi-value">{p.counts[l]}</div><div className="kpi-label">{layerLabel[l]}{l === "AUSSAGE" ? (lastAge ? ` · letzte ${lastAge}` : " · noch keine") : ""}</div></a>
        ))}
      </section>

      {p.gaps.length > 0 && (
        <section className="card" id="luecken" style={{ borderLeft: "3px solid #c98a1b" }}>
          <h2 className="font-semibold mb-1">Was fehlt oder veraltet ist ({p.gaps.length})</h2>
          <p className="muted text-xs mb-2">Daraus entstehen die Wochenfragen – jeweils an die Person, die es am ehesten weiß.</p>
          <ul className="text-sm space-y-1">
            {p.gaps.map((g, i) => <li key={i} className="flex flex-wrap gap-2 items-baseline"><span className="chip">{WHO[g.who] ?? g.who}</span>{g.href ? <Link href={g.href}>{g.text}</Link> : <span>{g.text}</span>}</li>)}
          </ul>
        </section>
      )}

      {/* e138: Ebenen einklappbar – die ersten beiden offen, die übrigen öffnet der Klick auf die Kennzahl oder die Überschrift */}
      {layers.filter((l) => p.counts[l] > 0).map((l, li) => {
        const items = p.items.filter((i) => i.layer === l);
        return (
          <details key={l} className="card" id={l.toLowerCase()} open={li < 2 || (sp as { offen?: string }).offen === l.toLowerCase()}>
            <summary className="font-semibold">{layerLabel[l]} ({items.length})</summary>
            <p className="muted text-xs mb-3">{INTRO[l]}</p>
            {l === "AUSSAGE" ? (
              <ol className="picture-timeline">
                {items.map((i) => (
                  <li key={i.key} data-stale={i.ageDays !== null && i.ageDays > 60 ? "" : undefined}>
                    <div className="picture-meta"><span className="chip">{i.source}</span><span>{i.topic}</span>{i.who && <span>· {i.who}</span>}{i.at && <span title={fmtDate(i.at)}>· {ageLabel(i.ageDays)}</span>}{i.href && <Link href={i.href}>Quelle</Link>}</div>
                    <p className="text-sm">{i.text}</p>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="space-y-3">
                {byTopic(items).map(([topic, rows]) => (
                  <div key={topic}>
                    <h3 className="text-xs font-semibold muted mb-1" style={{ textTransform: "uppercase", letterSpacing: ".04em" }}>{topic}</h3>
                    <ul className="space-y-1 text-sm">
                      {rows.map((i) => (
                        <li key={i.key} className="picture-row">
                          <span>{i.text}</span>
                          <span className="muted text-xs">{[i.source, i.who, i.at && l !== "FAKT" ? ageLabel(i.ageDays) : null].filter(Boolean).join(" · ")}{i.href ? <> · <Link href={i.href}>öffnen</Link></> : null}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </details>
        );
      })}
      {layers.some((l) => p.counts[l] === 0) && <p className="muted text-sm">Noch leer: {layers.filter((l) => p.counts[l] === 0).map((l) => layerLabel[l]).join(", ")}.</p>}
      <p className="muted text-xs">Nicht im Kundenbild: Einkaufssätze, vertrauliche Notizen, Einschätzungen von Personen und persönliche Quellen. Das Kundenbild sieht jede Person nur so weit, wie sie die Projekte und Einsätze sehen darf.</p>
    </div>
  );
}

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { fmtDate } from "@/lib/labels";
import { canManageStrands, previewStrands } from "@/modules/strands/service";
import { strandsApplyAction } from "../actions";

export const metadata = { title: "Stränge" };

/**
 * e104 – Etappe A des Strang-Konzepts: Probelauf und Überführung. Zeigt, welche Stränge (Person × Konzern) aus dem
 * Bestand entstehen, welche Fälle unklar sind, und überführt erst auf Knopfdruck.
 */
export default async function StraengePage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!canManageStrands(actor)) notFound();
  const plan = await previewStrands(actor);
  const c = plan.counts;
  const todo = c.neu + c.einsaetze + c.vorgaenge + c.kandidaturen;
  const lanes = plan.strands.flatMap((s) => s.lanes.map((l, i) => ({ s, l, i })));
  return (
    <div className="space-y-6" style={{ maxWidth: 1080 }}>
      <div>
        <h1 className="text-2xl font-semibold">Stränge: Überführung des Bestands</h1>
        <p className="muted text-sm mt-1">Etappe A des Konzepts „Ein Strang je Einsatz“. Je Person und Konzern ein Strang, in dem Vormerkung, Vorstellung, Bestellungen und Einsätze zusammenhängen. Diese Seite zeigt zuerst, was entstehen würde; überführt wird erst auf Knopfdruck. Danach ordnet der tägliche Lauf Neues selbst zu. Bestehende Seiten ändern sich in dieser Etappe nicht.</p>
      </div>
      <Feedback params={sp} />

      <section className="kpi-row" aria-label="Probelauf">
        <div className="kpi"><div className="kpi-value">{c.strands}</div><div className="kpi-label">Stränge{c.neu ? ` · ${c.neu} neu` : " · alle angelegt"}</div></div>
        <div className="kpi"><div className="kpi-value">{c.parallel}</div><div className="kpi-label">gewollt parallel (zweiter Strang)</div></div>
        <div className="kpi"><div className="kpi-value">{c.einsaetze + c.vorgaenge + c.kandidaturen}</div><div className="kpi-label">noch zuzuordnen: {c.einsaetze} Einsätze · {c.vorgaenge} Vorgänge · {c.kandidaturen} Vormerkungen</div></div>
        <div className="kpi"><div className="kpi-value" style={c.offen ? { color: "var(--danger)" } : undefined}>{c.offen}</div><div className="kpi-label">unklare Fälle</div></div>
      </section>

      <section className="card">
        {todo ? (
          <form action={strandsApplyAction} className="flex flex-wrap items-center gap-3">
            <PendingButton busy="Überführe …" className="btn">Jetzt überführen</PendingButton>
            <span className="muted text-sm">Legt die Stränge an und ordnet zu. Nichts wird gelöscht oder geändert außer der Zuordnung; unklare Fälle bleiben im ersten Strang und stehen unten zur Klärung.</span>
          </form>
        ) : <p className="text-sm">Alles ist zugeordnet. Neues ordnet der tägliche Lauf selbst zu.</p>}
      </section>

      <section className="card" id="unklar">
        <h2 className="font-semibold mb-1">Unklare Fälle ({plan.unclear.length})</h2>
        <p className="muted text-xs mb-2">Zwei Einsätze derselben Person im selben Konzern überschneiden sich um mehr als einen Monat, ohne Bestätigung, eigene Bestellnummer oder eigenes Moco-Projekt. In der <Link href="/bereinigung#einsaetze" className="link">Bereinigung</Link> zusammenführen, der laufenden Bestellung zuordnen oder als „keine Dublette“ bestätigen – dann trennt die Überführung sie in zwei Stränge.</p>
        {plan.unclear.length === 0 ? <p className="empty">Keine.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Person</th><th>Konzern</th><th>Einsätze</th></tr></thead>
            <tbody>{plan.unclear.map((u, i) => (
              <tr key={`${u.key}-${i}`}>
                <td><strong>{u.person}</strong></td>
                <td>{u.groupName}</td>
                <td>{u.engagements.map((e) => <div key={e.id}><Link href={`/einsaetze/${e.id}`}>{e.title}</Link> <span className="muted text-xs">{e.account} · {e.start ? fmtDate(e.start) : "?"} – {e.end ? fmtDate(e.end) : "offen"}</span></div>)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>

      <section className="card">
        <h2 className="font-semibold mb-1">Alle Stränge ({lanes.length})</h2>
        <p className="muted text-xs mb-2">Konzerne setzt du am Kunden („Konzern: gehört zu …“). Danach werden die Stränge dieses Konzerns neu gebildet.</p>
        <div className="table-wrap"><table className="list text-sm">
          <thead><tr><th>Person</th><th>Konzern</th><th>Einsätze</th><th>Vorgänge</th><th>Vormerkungen</th><th>Stand</th></tr></thead>
          <tbody>{lanes.map(({ s, l, i }) => (
            <tr key={`${s.key}-${i}`}>
              <td><strong>{s.person}</strong>{l.parallel ? <span className="muted text-xs"> · parallel</span> : null}</td>
              <td>{s.groupName}</td>
              <td>{l.engagements.length ? l.engagements.map((e) => <div key={e.id}><Link href={`/einsaetze/${e.id}`}>{fmtDate(e.actualStart ?? e.plannedStart ?? "")} – {e.actualEnd ?? e.plannedEnd ? fmtDate((e.actualEnd ?? e.plannedEnd)!) : "offen"}</Link></div>) : <span className="muted">–</span>}</td>
              <td>{l.cases.length || <span className="muted">–</span>}</td>
              <td>{l.candidacies.length || <span className="muted">–</span>}</td>
              <td className="text-xs">{l.strandId ? "angelegt" : <span style={{ color: "#8a5a00" }}>neu</span>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </section>
    </div>
  );
}

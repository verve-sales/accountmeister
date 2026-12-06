import { EinsatzViews } from "@/components/EinsatzViews";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { asgCheckins, canUseAssignments } from "@/modules/assignments/service";
import { checkinAction } from "@/app/actions";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { fmtDate } from "@/lib/labels";

export default async function AsgCheckinsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canUseAssignments(actor))) notFound();
  const rows = await asgCheckins(actor);
  // e139: eine Zeile je Einsatz – Freelancer- und Kunden-Check-in nebeneinander statt in zwei Tabellen
  const byEng = new Map<string, { freelancer?: (typeof rows)[number]; kunde?: (typeof rows)[number]; person: string; accountName: string; engagementId: string; overdue: boolean; due: string }>();
  for (const r of rows) {
    const g = byEng.get(r.engagementId) ?? { person: r.person, accountName: r.accountName, engagementId: r.engagementId, overdue: false, due: r.due };
    if (r.side === "FREELANCER") { if (!g.freelancer) g.freelancer = r; } else if (!g.kunde) g.kunde = r;
    g.overdue = g.overdue || r.overdue;
    if (r.due < g.due) g.due = r.due;
    byEng.set(r.engagementId, g);
  }
  const lines = [...byEng.values()].sort((x, y) => Number(y.overdue) - Number(x.overdue) || x.due.localeCompare(y.due));
  const Cell = ({ c, note }: { c?: (typeof rows)[number]; note?: string }) => !c ? <span className="muted">–</span> : (
    <div className="space-y-1">
      <div style={{ color: c.overdue ? "var(--danger)" : undefined, fontWeight: c.overdue ? 600 : undefined }}>{c.overdue ? "überfällig seit " : "fällig "}{fmtDate(c.due)}<span className="muted font-normal"> · {c.owner}</span></div>
      {c.lastNote && <div className="muted text-xs">zuletzt: {c.lastNote}</div>}
      {note ? <div className="muted text-xs">{note}</div> : (
        <form action={checkinAction} className="flex flex-wrap gap-1 items-center">
          <input type="hidden" name="checkinId" value={c.id} /><input type="hidden" name="version" value={c.version} /><input type="hidden" name="action" value="ERLEDIGEN" /><input type="hidden" name="back" value="/assignments/checkins" />
          <input name="note" className="input" placeholder="Notiz (optional)" style={{ width: "8.5rem" }} aria-label={`Notiz Check-in ${c.person}`} />
          <button className="mood-btn" data-mood="positiv" type="submit" name="mood" value="POSITIV">positiv</button>
          <button className="mood-btn" data-mood="mittel" type="submit" name="mood" value="MITTEL">mittel</button>
          <button className="mood-btn" data-mood="negativ" type="submit" name="mood" value="NEGATIV">negativ</button>
        </form>
      )}
    </div>
  );
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3"><h1 className="text-2xl font-semibold">Einsätze</h1><EinsatzViews active="checkins" asg /></div>
      <Feedback params={params} />
      <section className="card">
        <h2 className="font-semibold">Offene Check-ins ({lines.length} {lines.length === 1 ? "Einsatz" : "Einsätze"}{lines.some((l) => l.overdue) ? ` · überfällig: ${lines.filter((l) => l.freelancer?.overdue).length} beim Freelancer, ${lines.filter((l) => l.kunde?.overdue).length} beim Kunden` : ""})</h2>
        {lines.length === 0 ? <p className="empty">Nichts offen – alle Check-ins sind geführt.</p> : (
          <div className="table-wrap"><table className="list text-sm mt-1">
            <thead><tr><th>Person · Kunde</th><th>Mit dem Freelancer bzw. der Beraterin</th><th>Mit dem Kunden <span className="muted" style={{ textTransform: "none", fontWeight: 400 }}>(führt der BD)</span></th></tr></thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.engagementId}>
                  <td><Link href={`/einsaetze/${l.engagementId}#checkins`}><strong>{l.person}</strong></Link><div className="muted text-xs">{l.accountName}</div></td>
                  <td><Cell c={l.freelancer} /></td>
                  <td><Cell c={l.kunde} /></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
      <p className="muted text-xs">Ein Klick auf die Stimmung erledigt den Check-in mit heutigem Datum. Ausführlich (Risiken, offene Punkte, Hinweis an den Vertrieb) am Einsatz.</p>
    </div>
  );
}

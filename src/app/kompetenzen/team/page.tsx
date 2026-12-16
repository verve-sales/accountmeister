import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { hasRole } from "@/modules/identity/actor";
import { canArea } from "@/modules/skills/policy";
import { lineTeams, roster } from "@/modules/skills/persons";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { skillsSetLineTeamAction } from "../../actions";
import { SkillTabs } from "../Tabs";

export const metadata = { title: "Kompetenzen – Personen" };

/** e129: Personenliste – Teamleitung sieht ihr Team, die Geschäftsführung alle. Nach Name, ohne Stufen und ohne Rangfolge. */
export default async function SkillRosterPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canArea(actor, "roster.view"))) notFound();
  const rows = (await roster(actor)).filter((r) => !r.self);
  const line = (await canArea(actor, "teams.line")) ? await lineTeams(actor) : null;
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Personen</h1>
      <SkillTabs actor={actor} active="team" />
      <Feedback params={sp} />
      <p className="page-lead">{hasRole(actor, "CEO") ? "Alle internen Personen." : "Die Mitglieder deiner Teams."} Die Liste ist nach Namen sortiert und zeigt bewusst keine Stufen. Wenn du den Bereich einer Person öffnest, wird das festgehalten und die Person sieht es.</p>
      <section className="card">
        {rows.length === 0 ? <p className="empty">Keine Personen.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Person</th><th>Team</th><th>Aktuelles Profil</th><th>Zielprofil</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.userId}>
                <td><Link href={`/kompetenzen/person/${r.userId}`} className="link" style={{ display: "inline-flex", alignItems: "center", gap: ".6rem" }}><span className="avatar" aria-hidden="true">{r.name.replace(/\(.*?\)/g, "").trim().split(/\s+/).map((x) => x[0]).slice(0, 2).join("").toUpperCase()}</span><strong>{r.name}</strong></Link></td>
                <td>{r.teams.join(", ") || "–"}</td>
                <td>{r.current.length ? r.current.map((p) => <div key={p}>{p.replace(/^VP-\d{4} /, "")} <span className="muted text-xs">{p.slice(0, 7)}</span></div>) : <span className="status status-warn">noch keines</span>}</td>
                <td>{r.target.length ? r.target.map((p) => <div key={p}>{p.replace(/^VP-\d{4} /, "")} <span className="muted text-xs">{p.slice(0, 7)}</span></div>) : <span className="status status-quiet">keines</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>
      {line && (
        <section className="card" id="linienteams">
          <h2 className="font-semibold mb-1">Linienteams</h2>
          <p className="muted text-sm mb-2">Nur die Leitung eines Linienteams sieht die Kompetenzen ihrer Mitglieder, ordnet Profile zu und bestätigt Praxis. Teams aus Moco sind als Linie vorbelegt; Arbeitsteams wie ein Projekt- oder Backoffice-Eingang sind es nicht. Nimmst du einem Team das Kennzeichen, verliert seine Leitung den Einblick sofort – gespeicherte Angaben bleiben erhalten. Diese Liste sieht nur die Geschäftsführung.</p>
          {line.length === 0 ? <p className="empty">Keine Teams.</p> : (
            <div className="table-wrap"><table className="list text-sm">
              <thead><tr><th>Team</th><th>Leitung</th><th>Mitglieder</th><th>Herkunft</th><th>Linie</th><th></th></tr></thead>
              <tbody>{line.map((t) => (
                <tr key={t.id}>
                  <td><strong>{t.name}</strong></td>
                  <td>{t.leads.join(", ") || <span className="muted">keine</span>}</td>
                  <td>{t.members}</td>
                  <td className="muted">{t.fromMoco ? "aus Moco" : "im Accountmeister angelegt"}</td>
                  <td>{t.isLine ? <span className="status status-ok">Linie</span> : <span className="status status-quiet">kein Linienteam</span>}</td>
                  <td>
                    <form action={skillsSetLineTeamAction} data-inline>
                      <input type="hidden" name="teamId" value={t.id} />
                      <input type="hidden" name="isLine" value={t.isLine ? "0" : "1"} />
                      <button className="btn btn-secondary btn-small" type="submit">{t.isLine ? "Kennzeichen nehmen" : "Als Linie kennzeichnen"}</button>
                    </form>
                  </td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </section>
      )}
    </div>
  );
}

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { hasRole } from "@/modules/identity/actor";
import { canArea } from "@/modules/skills/policy";
import { roster } from "@/modules/skills/persons";
import { SkillTabs } from "../Tabs";

export const metadata = { title: "Kompetenzen – Personen" };

/** e129: Personenliste – Teamleitung sieht ihr Team, die Geschäftsführung alle. Nach Name, ohne Stufen und ohne Rangfolge. */
export default async function SkillRosterPage() {
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canArea(actor, "roster.view"))) notFound();
  const rows = (await roster(actor)).filter((r) => !r.self);
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Personen</h1>
      <SkillTabs actor={actor} active="team" />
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
    </div>
  );
}

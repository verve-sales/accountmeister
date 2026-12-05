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
      <h1 className="text-2xl font-semibold">Kompetenzen</h1>
      <SkillTabs actor={actor} active="team" />
      <p className="muted text-sm">{hasRole(actor, "CEO") ? "Alle internen Personen." : "Die Mitglieder deiner Teams."} Die Liste ist nach Namen sortiert und zeigt bewusst keine Stufen. Wenn du den Bereich einer Person öffnest, wird das festgehalten und die Person sieht es.</p>
      <section className="card">
        {rows.length === 0 ? <p className="empty">Keine Personen.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Person</th><th>Team</th><th>Aktuelles Profil</th><th>Zielprofil</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.userId}>
                <td><Link href={`/kompetenzen/person/${r.userId}`} className="link"><strong>{r.name}</strong></Link></td>
                <td>{r.teams.join(", ") || "–"}</td>
                <td>{r.current.join(", ") || <span className="muted">keines</span>}</td>
                <td>{r.target.join(", ") || <span className="muted">keines</span>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}

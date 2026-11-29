import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { hasRole } from "@/modules/identity/actor";
import { rightsList } from "@/modules/identity/rights";

export const metadata = { title: "Rechte" };

/** e94: Wer hat welche Rollen und Teams – Einstieg in die Rechte je Person (Geschäftsführung, Verwaltung). */
export default async function RechtePage() {
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!hasRole(actor, "CEO") && !actor.roles.has("ADMIN")) redirect(`/rechte/${actor.userId}`);
  const rows = await rightsList(actor).catch(() => null);
  if (!rows) notFound();
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Rechte</h1>
      <p className="muted text-sm">Je Person: Rollen für alle Kunden, Rollen an einzelnen Kunden und Teams. Ein Klick zeigt, was die Person daraus sieht und darf – und warum. Rollen vergibt die Verwaltung; Teams und Teamleitung kommen aus Moco.</p>
      <section className="card">
        <div className="table-wrap"><table className="list text-sm">
          <thead><tr><th>Person</th><th>Rollen für alle Kunden</th><th style={{ textAlign: "right" }}>Rollen an Kunden</th><th>Teams</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td><Link href={`/rechte/${r.id}`} className="link"><strong>{r.name}</strong></Link></td>
                <td>{r.wsRoles.join(", ") || <span className="muted">–</span>}</td>
                <td style={{ textAlign: "right" }}>{r.accountRoles || <span className="muted">–</span>}</td>
                <td className="text-xs">{r.teams.join(", ") || <span className="muted">–</span>}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </section>
    </div>
  );
}

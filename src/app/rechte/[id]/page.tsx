import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { hasRole } from "@/modules/identity/actor";
import { DomainError } from "@/lib/errors";
import { fmtDate } from "@/lib/labels";
import { rightsOf } from "@/modules/identity/rights";

export const metadata = { title: "Rechte einer Person" };

const tone: Record<string, "ok" | "warn" | undefined> = { alle: "ok", ja: "ok", eigene: "ok", keine: undefined };

/** e94: Was eine Person sieht und darf – mit Grund. Nur lesend; ausgewertet werden die Regeln, die heute gelten. */
export default async function RechtePersonPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  let r;
  try {
    r = await rightsOf(actor, id);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }
  const self = actor.userId === id;
  const overview = hasRole(actor, "CEO") || actor.roles.has("ADMIN");
  return (
    <div className="space-y-5" style={{ maxWidth: 980 }}>
      <div>
        <div><nav className="crumbs" aria-label="Pfad"><span>{self ? "Konto" : "Einrichtung"}</span>{overview ? <Link href="/rechte">Rechte</Link> : <span>{self ? "Meine Rechte" : "Rechte"}</span>}{overview && <span>{self ? "Meine Rechte" : r.user.name}</span>}</nav>
        <h1 className="text-2xl font-semibold">{self ? "Meine Rechte" : `Rechte: ${r.user.name}`}</h1></div>
        <p className="muted text-sm">{r.user.email}{r.user.mocoLinked ? " · mit Moco verknüpft" : " · nicht mit Moco verknüpft"}</p>
      </div>

      <section className="card">
        <h2 className="font-semibold mb-2">Was {self ? "du siehst und darfst" : "die Person sieht und darf"}</h2>
        <div className="table-wrap"><table className="list text-sm">
          <thead><tr><th>Bereich</th><th>Umfang</th><th>Grund</th></tr></thead>
          <tbody>
            {r.capabilities.map((c) => (
              <tr key={c.area}>
                <td><strong>{c.area}</strong></td>
                <td><span className="status" data-tone={tone[c.level]}>{c.text}</span></td>
                <td className="muted">{c.reason}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </section>

      <div className="grid md:grid-cols-2 gap-4">
        <section className="card text-sm">
          <h2 className="font-semibold mb-2">Rollen</h2>
          <p><span className="muted">Für alle Kunden: </span>{r.workspaceRoles.length ? r.workspaceRoles.map((w) => w.label).join(", ") : "keine"}</p>
          {r.accountRoles.length > 0 && (
            <>
              <p className="muted mt-2">An einzelnen Kunden:</p>
              <ul className="space-y-1 mt-1">{r.accountRoles.map((x) => <li key={`${x.accountId}-${x.role}`}><Link href={`/kunden/${x.accountId}`} className="link">{x.accountName}</Link> · {x.label}{x.until ? <span className="muted"> · bis {fmtDate(x.until)}</span> : null}</li>)}</ul>
            </>
          )}
          {r.responsibleFor.length > 0 && <p className="mt-2"><span className="muted">Zuständiger BD bei: </span>{r.responsibleFor.join(", ")}</p>}
          {r.projectMemberships > 0 && <p className="mt-2"><span className="muted">Mitglied in </span>{r.projectMemberships} Projekten</p>}
        </section>
        <section className="card text-sm">
          <h2 className="font-semibold mb-2">Teams</h2>
          {r.teams.length === 0 ? <p className="empty">In keinem Team.</p> : (
            <ul className="space-y-1">{r.teams.map((t) => <li key={t.id}>{t.name}{t.lead ? <strong> · Leitung</strong> : null}<span className="muted">{t.fromMoco ? " · aus Moco" : " · von Hand"}</span></li>)}</ul>
          )}
          <p className="muted text-xs mt-2">Teams und Teamleitung pflegt Moco; der Tagesabgleich übernimmt sie. Das Team Backoffice wird hier gepflegt.</p>
        </section>
      </div>
      <p className="muted text-xs">Rollen vergibt die Verwaltung{actor.roles.has("ADMIN") ? <> (<Link href="/verwaltung" className="link">Verwaltung</Link>)</> : null}. Diese Seite ändert nichts – sie zeigt den Stand, der gerade gilt.</p>
    </div>
  );
}

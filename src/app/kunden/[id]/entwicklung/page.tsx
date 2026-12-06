import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { KundenTabs } from "@/components/KundenTabs";
import { EmptyState } from "@/components/EmptyState";
import { DomainError } from "@/lib/errors";
import { getAccount } from "@/modules/accounts/service";
import { canLeadDevelopment, developmentOverview } from "@/modules/development/service";
import { MoveTable } from "@/app/entwicklung/MoveTable";
import { proposeDevelopmentAction } from "@/app/actions";

export const metadata = { title: "Entwicklung" };

/** e140: Kundenentwicklung im Arbeitsraum des Kunden – dieselbe Prüfliste wie unter „Kundenentwicklung“, nur dieser Kunde. */
export default async function KundeEntwicklungPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!canLeadDevelopment(actor, id)) notFound();
  let account: Awaited<ReturnType<typeof getAccount>>;
  try {
    account = await getAccount(actor, id);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }
  const d = await developmentOverview(actor);
  const open = d.open.filter((m) => m.accountId === id);
  const decided = d.decided.filter((m) => m.accountId === id);
  return (
    <div className="space-y-6">
      <nav className="crumbs" aria-label="Pfad"><Link href="/kunden">Kunden</Link><Link href={`/kunden/${id}`}>{account.name}</Link><span>Entwicklung</span></nav>
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">{account.name}</h1>
        <form action={proposeDevelopmentAction} className="ml-auto" data-inline>
          <input type="hidden" name="accountId" value={id} />
          <PendingButton className="btn btn-small" busy="Lese das Lagebild …">Entwicklungsplan vorschlagen (KI)</PendingButton>
        </form>
      </div>
      <KundenTabs accountId={id} active="entwicklung" development />
      <Feedback params={sp} />
      <section className="card" id="offen">
        <h2 className="font-semibold mb-2">Vorschläge zu prüfen ({open.length})</h2>
        {open.length === 0 ? (
          <EmptyState title="Keine offenen Vorschläge für diesen Kunden" action={null}>Mit „Entwicklungsplan vorschlagen“ liest die KI das Kundenbild und schlägt die wirksamsten nächsten Schritte vor. Du prüfst, änderst und weist sie dem BD als Aufgabe zu.</EmptyState>
        ) : <MoveTable open={open} users={d.bds} />}
      </section>
      {decided.length > 0 && (
        <section className="card">
          <h2 className="font-semibold mb-2">Zuletzt entschieden ({decided.length})</h2>
          <ul className="text-sm space-y-1">{decided.map((m) => <li key={m.id}><strong>{m.title}</strong> <span className="muted">· {m.status === "VERWORFEN" ? `verworfen${m.rejectReason ? ` – ${m.rejectReason}` : ""}` : `zugewiesen an ${m.forName ?? "?"}`}</span></li>)}</ul>
        </section>
      )}
      <p className="muted text-xs">Alle Kunden und was die Anwendung aus früheren Vorschlägen gelernt hat: <Link href="/entwicklung">Kundenentwicklung</Link>.</p>
    </div>
  );
}

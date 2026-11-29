import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { fmtDate } from "@/lib/labels";
import { canLeadDevelopment, categoryLabel, developmentOverview, rejectReasons } from "@/modules/development/service";
import { getAIProvider } from "@/modules/ai";
import { assignAllMovesAction, decideMoveAction, proposeDevelopmentAction } from "../actions";

export const metadata = { title: "Kundenentwicklung" };

/**
 * e89: Kundenentwicklung – die KI schlägt vor, ein Mensch weist zu. Oben anstoßen (Kunde oder BD), darunter prüfen,
 * unten sehen, was aus früheren Vorschlägen wurde und was die Anwendung daraus gelernt hat.
 */
export default async function EntwicklungPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!canLeadDevelopment(actor)) notFound();
  const d = await developmentOverview(actor);
  const ai = getAIProvider().info();
  const batches = [...new Map(d.open.map((m) => [m.batchId, m])).values()];
  const users = d.bds;
  const outcome = (m: (typeof d.decided)[number]) => (m.status === "VERWORFEN" ? `verworfen${m.rejectReason ? ` – ${m.rejectReason}` : ""}` : m.actionStatus === "ERLEDIGT" ? "zugewiesen · erledigt" : m.actionStatus === "VERWORFEN" ? "zugewiesen · vom BD verworfen" : `zugewiesen${m.edited ? " (geändert)" : ""} · offen`);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Kundenentwicklung</h1>
        <p className="muted text-sm">Die KI schlägt aus dem Lagebild die wirksamsten nächsten Züge vor. Du prüfst, änderst und weist sie dem BD als Aufgabe zu – oder verwirfst sie mit Grund. Beides fließt in die nächsten Vorschläge ein.{ai.enabled ? "" : " Die KI ist in dieser Umgebung aus; die Vorschläge entstehen dann regelbasiert aus demselben Lagebild."}</p>
      </div>
      <Feedback params={sp} />

      <section className="card" id="anstossen">
        <h2 className="font-semibold mb-2">Vorschläge anstoßen</h2>
        <div className="grid sm:grid-cols-2 gap-4">
          <form action={proposeDevelopmentAction} className="flex flex-wrap items-end gap-2" data-inline>
            <div style={{ flex: "1 1 14rem" }}>
              <label className="label" htmlFor="devAccount">Für einen Kunden</label>
              <select id="devAccount" name="accountId" className="select" required defaultValue="">
                <option value="" disabled>Kunde wählen …</option>
                {d.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </div>
            <PendingButton className="btn btn-small" busy="Lese das Lagebild …">Entwicklungsplan vorschlagen</PendingButton>
          </form>
          <form action={proposeDevelopmentAction} className="flex flex-wrap items-end gap-2" data-inline>
            <div style={{ flex: "1 1 14rem" }}>
              <label className="label" htmlFor="devBd">Für einen BD (alle seine Kunden)</label>
              <select id="devBd" name="bdUserId" className="select" required defaultValue="" data-native>
                <option value="" disabled>BD wählen …</option>
                {d.bds.map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}
              </select>
            </div>
            <PendingButton className="btn btn-small" busy="Lese das Lagebild …">Vorschläge für den BD</PendingButton>
          </form>
        </div>
        <p className="muted text-xs mt-2">Ein neuer Lauf ersetzt deine noch offenen Vorschläge zu denselben Kunden. Zugewiesenes und Verworfenes bleibt.</p>
      </section>

      <section className="card" id="offen">
        <div className="flex flex-wrap items-baseline gap-3 mb-2">
          <h2 className="font-semibold">Zu prüfen ({d.open.length})</h2>
          {batches.length === 1 && d.open.length > 1 && (
            <form action={assignAllMovesAction} className="ml-auto" data-inline>
              <input type="hidden" name="batchId" value={batches[0]!.batchId} />
              <PendingButton className="btn btn-secondary btn-small" busy="Weise zu …">Alle {d.open.length} unverändert zuweisen</PendingButton>
            </form>
          )}
        </div>
        {d.open.length === 0 ? <p className="empty">Nichts zu prüfen. Oben einen Kunden oder einen BD wählen.</p> : (
          <ul className="space-y-3">
            {d.open.map((m) => (
              <li key={m.id} className="dev-move">
                <form action={decideMoveAction} className="space-y-2" data-inline>
                  <input type="hidden" name="moveId" value={m.id} />
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="chip">{categoryLabel[m.category] ?? m.category}</span>
                    <Link href={`/kunden/${m.accountId}`}>{m.accountName}</Link>
                    <span className="muted">{m.source === "KI" ? "Vorschlag der KI" : "regelbasiert"}</span>
                  </div>
                  <input name="title" className="input font-medium" defaultValue={m.title} maxLength={200} aria-label="Aufgabe für den BD" />
                  <p className="text-sm">{m.why}</p>
                  {m.evidence && (() => {
                    const i = m.evidence.indexOf(": ");
                    const src = i > 0 && i < 80 ? m.evidence.slice(0, i) : null;
                    const rest = src ? m.evidence.slice(i + 2) : m.evidence;
                    return <p className="muted text-xs">{rest === m.why ? <>Quelle: {src ?? "Lagebild"}</> : <>Beleg{src ? ` (${src})` : ""}: {rest}</>}{m.setupId ? <> · <Link href={`/kunden/${m.accountId}/bild`}>Kundenbild</Link></> : null}</p>;
                  })()}
                  <div className="flex flex-wrap items-end gap-2 text-sm">
                    <div><label className="label" htmlFor={`o-${m.id}`}>Aufgabe an</label>
                      <select id={`o-${m.id}`} name="forUserId" className="select" defaultValue={m.forUserId ?? ""} data-native>
                        {!m.forUserId && <option value="">Bitte wählen …</option>}
                        {m.forUserId && !users.some((u) => u.id === m.forUserId) && <option value={m.forUserId}>{m.forName ?? "?"}</option>}
                        {users.map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}
                      </select>
                    </div>
                    <div><label className="label" htmlFor={`d-${m.id}`}>Fällig</label><input id={`d-${m.id}`} type="date" name="dueDate" className="input" defaultValue={m.dueDate ?? ""} /></div>
                    <button className="btn btn-small" name="decision" value="ZUWEISEN" type="submit">Zuweisen</button>
                    <span className="ml-auto flex items-end gap-2">
                      <div><label className="label" htmlFor={`r-${m.id}`}>Grund</label>
                        <select id={`r-${m.id}`} name="reason" className="select" defaultValue={rejectReasons[1]} data-native>{rejectReasons.map((r) => <option key={r} value={r}>{r}</option>)}</select>
                      </div>
                      <button className="btn btn-secondary btn-small" name="decision" value="VERWERFEN" type="submit">Verwerfen</button>
                    </span>
                  </div>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card" id="gelernt">
        <h2 className="font-semibold mb-1">Was daraus wurde – und was die Anwendung gelernt hat</h2>
        <p className="muted text-xs mb-3">Letzte 180 Tage. Gezählt werden Vorschläge, nicht Personen.</p>
        <div className="kpi-row" style={{ marginBottom: "1rem" }}>
          {[[d.stats.proposed, "vorgeschlagen"], [d.stats.assigned, `zugewiesen${d.stats.edited ? ` · ${d.stats.edited} geändert` : ""}`], [d.stats.rejected, "verworfen"], [d.stats.done, "davon erledigt"]].map(([n, l]) => (
            <div key={String(l)} className="kpi"><div className="kpi-value">{n}</div><div className="kpi-label">{l}</div></div>
          ))}
        </div>
        {d.experience.length === 0 ? <p className="muted text-sm">Noch keine Erfahrung. Sobald Vorschläge zugewiesen oder verworfen sind, steht hier, welche Arten sich bewähren – und die nächsten Vorschläge richten sich danach.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Art des Vorschlags</th><th style={{ textAlign: "right" }}>zugewiesen</th><th style={{ textAlign: "right" }}>erledigt</th><th style={{ textAlign: "right" }}>verworfen</th><th>Häufige Gründe</th><th>Wirkung auf neue Vorschläge</th></tr></thead>
            <tbody>
              {d.experience.map((e) => (
                <tr key={e.category}>
                  <td>{categoryLabel[e.category] ?? e.category}</td>
                  <td style={{ textAlign: "right" }}>{e.assigned}</td><td style={{ textAlign: "right" }}>{e.done}</td><td style={{ textAlign: "right" }}>{e.rejected}</td>
                  <td className="muted">{e.reasons.join(", ") || "–"}</td>
                  <td>{e.assigned + e.rejected < 4 ? <span className="muted">noch zu wenig Fälle</span> : e.factor >= 1.1 ? "kommt früher" : e.factor <= 0.8 ? "kommt seltener" : "unverändert"}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
        {d.decided.length > 0 && (
          <details className="mt-3" data-inline>
            <summary className="text-sm">Zuletzt entschieden ({d.decided.length})</summary>
            <ul className="text-sm mt-2 space-y-1">
              {d.decided.map((m) => <li key={m.id}><span className="muted">{m.decidedAt ? fmtDate(m.decidedAt.toISOString().slice(0, 10)) : ""} · {m.accountName} ·</span> {m.title} <span className="muted">– {outcome(m)}{m.forName && m.status === "ZUGEWIESEN" ? ` · ${m.forName}` : ""}</span></li>)}
            </ul>
          </details>
        )}
      </section>
    </div>
  );
}

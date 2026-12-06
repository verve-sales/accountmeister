import Link from "next/link";
import { CheckAll } from "@/components/CheckAll";
import { fmtDate } from "@/lib/labels";
import { categoryLabel, rejectReasons, type MoveView } from "@/modules/development/service";
import { decideMoveAction, decideMovesAction } from "../actions";

/** e140: Prüfliste der Vorschläge – auf „Kundenentwicklung“ und im Reiter „Entwicklung“ des Kunden dieselbe. */
/** e141: früher gespeicherte Texte nannten „in N Tagen“ – das altert; das Datum daneben stimmt weiter. */
const fresh = (t: string) => t.replace(/\s*\(in \d+ Tagen\)/g, "");

export function MoveTable({ open, users, back = "/entwicklung#offen" }: { open: MoveView[]; users: { id: string; displayName: string }[]; back?: string }) {
  void back;
  const d = { open };
  return (
    <>
      {d.open.length === 0 ? <p className="empty">Nichts zu prüfen. Oben einen Kunden oder einen BD wählen.</p> : (
          <>
            {/* e138: Sammelbearbeitung – ankreuzen, dann zuweisen oder mit Grund verwerfen; Ändern bleibt je Zeile möglich */}
            <form id="dev-bulk" action={decideMovesAction} className="bulk-bar" data-inline>
              <span className="text-sm muted">Angekreuzte:</span>
              <button className="btn btn-small" name="decision" value="ZUWEISEN" type="submit">Zuweisen</button>
              <span className="flex items-center gap-1">
                <select name="reason" className="select" defaultValue={rejectReasons[1]} aria-label="Grund für das Verwerfen" data-native>{rejectReasons.map((r) => <option key={r} value={r}>{r}</option>)}</select>
                <button className="btn btn-secondary btn-small" name="decision" value="VERWERFEN" type="submit">Verwerfen</button>
              </span>
            </form>
            <div className="table-wrap"><table className="list text-sm">
              <thead><tr><th data-nosort style={{ width: 1 }}><CheckAll group="dev-move" /></th><th>Vorschlag</th><th>Kunde · Art</th><th>An</th><th>Fällig</th><th data-nosort></th></tr></thead>
              <tbody>
                {d.open.map((m) => (
                  <tr key={m.id}>
                    <td style={{ width: 1 }}><input type="checkbox" name="moveId" value={m.id} form="dev-bulk" data-check="dev-move" aria-label={`„${m.title}“ ankreuzen`} /></td>
                    <td style={{ minWidth: 260 }}>
                      <strong>{m.title}</strong>
                      <div className="muted text-xs">{fresh(m.why)}</div>
                      {m.outdated && <div className="text-xs" style={{ color: "#8a5a00" }}>Inzwischen geklärt: Die Verlängerung ist heute entschieden – der Vorschlag kann verworfen werden.</div>}
                      {m.evidence && (() => {
                        const i = m.evidence.indexOf(": ");
                        const src = i > 0 && i < 80 ? m.evidence.slice(0, i) : null;
                        const rest = src ? m.evidence.slice(i + 2) : m.evidence;
                        return <div className="muted text-xs">{rest === m.why || m.why.includes(rest.slice(0, 60)) ? <>Quelle: {src ?? "Lagebild"}</> : <>Beleg{src ? ` (${src})` : ""}: {rest}</>}{m.setupId ? <> · <Link href={`/kunden/${m.accountId}/bild`}>Kundenbild</Link></> : null}</div>;
                      })()}
                    </td>
                    <td><Link href={`/kunden/${m.accountId}`}>{m.accountName}</Link><div className="muted text-xs">{categoryLabel[m.category] ?? m.category} · {m.source === "KI" ? "KI" : "regelbasiert"}</div></td>
                    <td>{m.forName ?? <span className="muted">offen</span>}</td>
                    <td style={{ whiteSpace: "nowrap", color: m.dueDate && m.dueDate < new Date().toISOString().slice(0, 10) ? "var(--danger)" : undefined, fontWeight: m.dueDate && m.dueDate < new Date().toISOString().slice(0, 10) ? 600 : undefined }}>{m.dueDate ? fmtDate(m.dueDate) : <span className="muted">in 7 Tagen</span>}</td>
                    <td>
                      <details>
                        <summary title="Titel, Person oder Frist ändern und einzeln entscheiden">Ändern</summary>
                        <form action={decideMoveAction} className="space-y-2 mt-2">
                          <input type="hidden" name="moveId" value={m.id} />
                          <div><label className="label" htmlFor={`t-${m.id}`}>Aufgabe für den BD</label><input id={`t-${m.id}`} name="title" className="input font-medium" defaultValue={m.title} maxLength={200} /></div>
                          <div><label className="label" htmlFor={`o-${m.id}`}>Aufgabe an</label>
                            <select id={`o-${m.id}`} name="forUserId" className="select" defaultValue={m.forUserId ?? ""} data-native>
                              {!m.forUserId && <option value="">Bitte wählen …</option>}
                              {m.forUserId && !users.some((u) => u.id === m.forUserId) && <option value={m.forUserId}>{m.forName ?? "?"}</option>}
                              {users.map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}
                            </select>
                          </div>
                          <div><label className="label" htmlFor={`d-${m.id}`}>Fällig</label><input id={`d-${m.id}`} type="date" name="dueDate" className="input" defaultValue={m.dueDate ?? ""} /></div>
                          <button className="btn btn-small" name="decision" value="ZUWEISEN" type="submit">Zuweisen</button>
                          <div><label className="label" htmlFor={`r-${m.id}`}>Grund</label>
                            <select id={`r-${m.id}`} name="reason" className="select" defaultValue={rejectReasons[1]} data-native>{rejectReasons.map((r) => <option key={r} value={r}>{r}</option>)}</select>
                          </div>
                          <button className="btn btn-secondary btn-small" name="decision" value="VERWERFEN" type="submit">Verwerfen</button>
                        </form>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </>
        )}
    </>
  );
}

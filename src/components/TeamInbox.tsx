import Link from "next/link";
import { fmtDate } from "@/lib/labels";
import type { WorkItemView } from "@/modules/work/service";
import { workItemAction } from "@/app/actions";

/**
 * e144: Aufgaben an mein Team, die noch niemand übernommen hat – ganz oben auf Start und Meine Arbeit,
 * mit „Übernehmen“ in der Zeile. Vorher standen sie nur als kleine Marke unter dem Wochenplan.
 */
export function TeamInbox({ items, back }: { items: WorkItemView[]; back: string }) {
  if (items.length === 0) return null;
  return (
    <section className="card" id="zu-uebernehmen" style={{ borderLeft: "3px solid var(--accent, #2f4bd8)" }}>
      <h2 className="font-semibold">Zu übernehmen ({items.length}) <span className="muted text-sm font-normal">– an dein Team gestellt, noch von niemandem übernommen</span></h2>
      <table className="list text-sm mt-2">
        <thead><tr><th>Aufgabe</th><th>Von</th><th>Team</th><th>Fällig</th><th></th></tr></thead>
        <tbody>
          {items.map((w) => (
            <tr key={w.id}>
              <td>
                <Link href={`/aufgaben/${w.id}`} className="font-medium">{w.title}</Link>
                {w.priority === "HOCH" && <span className="status" data-tone="warn" style={{ marginLeft: ".4rem" }}>dringend</span>}
                {(w.accountName || w.serviceName) && <div className="muted text-xs">{[w.accountName, w.serviceName].filter(Boolean).join(" · ")}</div>}
              </td>
              <td>{w.requesterName}</td>
              <td><Link href={`/team/${w.teamId}`}>{w.teamName}</Link></td>
              <td style={{ whiteSpace: "nowrap", color: w.overdue ? "var(--danger)" : undefined, fontWeight: w.overdue ? 600 : undefined }}>{w.dueDate ? fmtDate(w.dueDate) : "–"}</td>
              <td style={{ textAlign: "right" }}>
                <form action={workItemAction}>
                  <input type="hidden" name="workItemId" value={w.id} />
                  <input type="hidden" name="version" value={w.version} />
                  <input type="hidden" name="back" value={back} />
                  <input type="hidden" name="action" value="ANNEHMEN" />
                  <button className="btn btn-small" type="submit">Übernehmen</button>
                </form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

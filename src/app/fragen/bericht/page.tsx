import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { fmtDate } from "@/lib/labels";
import { canSeeParticipation, participationReport } from "@/modules/asks/service";
import { refreshAsksAction, remindAskAction } from "../../actions";

export const metadata = { title: "Wochenfragen – Teilnahme" };

/**
 * e90: Bericht für die Geschäftsführung – wer macht bei den Wochenfragen mit, wer nicht, und was wird aus den Aufgaben der
 * Kundenentwicklung. Sortiert nach „schweigt am längsten“, damit niemand suchen muss. Erinnern mit einem Klick.
 */
export default async function FragenBerichtPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!canSeeParticipation(actor)) notFound();
  const r = await participationReport(actor, 4);
  const now = r.weeks[0]!;
  const silentNow = r.rows.filter((x) => x.thisWeekAsked > 0 && x.thisWeekOpen === x.thisWeekAsked);
  const tone = (rate: number) => (rate >= 80 ? "#1f6b3a" : rate >= 50 ? "#8a5a00" : "var(--danger)");
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Wochenfragen – wer macht mit</h1>
        <form action={refreshAsksAction} className="ml-auto" data-inline><PendingButton className="btn btn-secondary btn-small" busy="Stelle Fragen …">Fragen dieser Woche jetzt ergänzen</PendingButton></form>
      </div>
      <p className="muted text-sm">Jede Woche fragt die Anwendung jede Person höchstens drei Dinge, die im Lagebild ihrer Kunden fehlen. Hier steht, wer antwortet. „Weiß ich nicht“ zählt als mitgemacht. Die Auswertung ist an der Fragenkarte für alle sichtbar angekündigt.</p>
      <Feedback params={sp} />

      <section className="kpi-row" aria-label="Diese Woche">
        <div className="kpi"><div className="kpi-value">{now.peopleReacted} von {now.people}</div><div className="kpi-label">Personen haben diese Woche ({now.label}) mitgemacht</div></div>
        <div className="kpi"><div className="kpi-value">{now.reacted} von {now.asked}</div><div className="kpi-label">Fragen beantwortet oder übersprungen</div></div>
        <div className="kpi"><div className="kpi-value" style={silentNow.length ? { color: "var(--danger)" } : undefined}>{silentNow.length}</div><div className="kpi-label">ohne jede Antwort diese Woche{silentNow.length ? `: ${silentNow.map((x) => x.name.replace(/ \(.*\)$/, "")).join(", ")}` : ""}</div></div>
        <div className="kpi"><div className="kpi-value">{r.weeks.map((w) => (w.people ? `${Math.round((w.peopleReacted / w.people) * 100)} %` : "–")).reverse().join(" · ")}</div><div className="kpi-label">Beteiligung der letzten vier Wochen ({r.weeks.map((w) => w.label).reverse().join(" · ")})</div></div>
      </section>

      <section className="card">
        <h2 className="font-semibold mb-2">Je Person – letzte vier Wochen</h2>
        {r.rows.length === 0 ? <p className="empty">Noch keine Fragen gestellt. Sie entstehen, sobald jemand den Start öffnet und im Lagebild etwas fehlt.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Person</th><th style={{ textAlign: "right" }}>Mitgemacht</th><th>Fragen</th><th title="Mittlere Zeit von der Frage bis zur Antwort">Reaktionszeit</th><th>Letzte Antwort</th><th title="Aufgaben aus der Kundenentwicklung, letzte 90 Tage: erledigt von zugewiesen, dahinter überfällig">Aufgaben</th><th>Diese Woche</th></tr></thead>
            <tbody>
              {r.rows.map((x) => (
                <tr key={x.userId}>
                  <td><strong>{x.name}</strong>{x.streakSilent >= 2 && <div className="text-xs" style={{ color: "var(--danger)", fontWeight: 600 }}>seit {x.streakSilent} Wochen ohne Antwort</div>}</td>
                  <td style={{ textAlign: "right", color: x.asked ? tone(x.rate) : undefined, fontWeight: 600 }}>{x.asked ? `${x.rate} %` : "–"}</td>
                  <td>{x.asked ? <>{x.answered} beantwortet{x.skipped ? ` · ${x.skipped} weiß nicht` : ""}{x.open ? <span style={{ color: "var(--danger)" }}> · {x.open} offen</span> : null} <span className="muted">von {x.asked}</span></> : <span className="muted">–</span>}</td>
                  <td>{x.medianHours === null ? <span className="muted">–</span> : x.medianHours < 24 ? `${Math.max(1, x.medianHours)} Std.` : `${Math.round(x.medianHours / 24)} Tage`}</td>
                  <td>{x.lastAnswer ? fmtDate(x.lastAnswer.toISOString().slice(0, 10)) : <span className="muted">nie</span>}</td>
                  <td>{x.tasksAssigned ? <>{x.tasksDone} von {x.tasksAssigned}{x.tasksOverdue ? <span style={{ color: "var(--danger)", fontWeight: 600 }}> · {x.tasksOverdue} überfällig</span> : null}</> : <span className="muted">–</span>}</td>
                  <td>
                    {x.thisWeekAsked === 0 ? <span className="muted">nicht gefragt</span> : x.thisWeekOpen === 0 ? <span style={{ color: "#1f6b3a" }}>erledigt</span> : (
                      <form action={remindAskAction} className="flex items-center gap-2" style={{ whiteSpace: "nowrap" }} data-inline>
                        <input type="hidden" name="userId" value={x.userId} />
                        <span>{x.thisWeekOpen} offen</span>
                        {x.remindedAt && x.remindedAt.toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10) ? <span className="muted text-xs">heute erinnert</span> : <button className="btn btn-secondary btn-small" type="submit">Erinnern</button>}
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
        <p className="muted text-xs mt-2">Sortiert nach: schweigt am längsten, dann niedrigste Beteiligung. Erinnern schickt eine Benachrichtigung in der Anwendung (keine E-Mail), höchstens einmal am Tag je Person. Montags bekommst du den Stand der Vorwoche als Benachrichtigung.</p>
      </section>
    </div>
  );
}

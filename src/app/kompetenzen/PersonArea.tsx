import Link from "next/link";
import { PendingButton } from "@/components/PendingButton";
import type { Actor } from "@/modules/identity/actor";
import { academyEnabled, refreshPersonQuietly } from "@/modules/skills/academy";
import { AREAS, AREA_LABEL, levelText, type Area } from "@/modules/skills/levels";
import { confirmableEntries, personView } from "@/modules/skills/persons";
import { skillsAssignProfileAction, skillsConfirmAction, skillsGoalsAction, skillsRevokeAction, skillsUnassignProfileAction } from "../actions";

const day = (d: Date | null) => (d ? d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Berlin" }) : "");

/**
 * Bereich einer Person. Der Dienst prüft das Recht und protokolliert den Zugriff der Teamleitung oder Geschäftsführung;
 * diese Komponente zeigt nur, was er zurückgibt.
 */
export async function PersonArea({ actor, userId }: { actor: Actor; userId: string }) {
  await refreshPersonQuietly(actor, userId);
  const v = await personView(actor, userId);
  const self = v.relation === "SELF";
  const entries = v.caps["person.confirm"] ? await confirmableEntries(actor, userId) : [];
  const leads = [...new Set(v.teams.flatMap((t) => t.lead))].filter((n) => n !== v.name);
  return (
    <div className="space-y-5">
      <section className="card">
        <h2 className="font-semibold">{self ? "Meine Stammdaten" : v.name}</h2>
        <p className="text-sm">{v.name} · {v.email}</p>
        <p className="text-sm">{v.teams.length ? v.teams.map((t) => `${t.name}${t.lead.length ? ` (Leitung: ${t.lead.join(", ")})` : ""}`).join(" · ") : "Kein Team zugeordnet"}</p>
        <p className="muted text-xs mt-2">Diesen Bereich sehen: {self ? "du" : v.name}{leads.length ? `, die Teamleitung (${leads.join(", ")})` : ""} und die Geschäftsführung. Sonst niemand. Jeder Zugriff von Teamleitung oder Geschäftsführung wird festgehalten.</p>
        {!v.linked && <p className="muted text-xs mt-1">Noch keine Entra-Kennung hinterlegt – Angaben aus der Academy erscheinen nach der ersten Anmeldung mit dem Firmenkonto.</p>}
      </section>

      <section className="card">
        <h2 className="font-semibold mb-2">Skillprofile</h2>
        {v.profiles.length === 0 ? <p className="empty">Noch kein Profil zugeordnet.{v.caps["person.assignProfile"] ? "" : " Das macht die Teamleitung oder die Geschäftsführung."}</p> : (
          <ul className="space-y-1 text-sm">
            {v.profiles.map((p) => (
              <li key={p.assignmentId} className="flex items-center gap-2 flex-wrap">
                <span className="chip">{p.kind === "TARGET" ? "Zielprofil" : "aktuelles Profil"}</span>
                <Link href={`/kompetenzen/profile/${p.profileId}`} className="link"><strong>{p.code}</strong> {p.name}</Link>
                <span className="muted text-xs">Version {p.version}{p.status === "RETIRED" ? " · stillgelegt" : ""}</span>
                {v.caps["person.assignProfile"] && (
                  <form action={skillsUnassignProfileAction} data-inline>
                    <input type="hidden" name="userId" value={v.userId} /><input type="hidden" name="assignmentId" value={p.assignmentId} />
                    <PendingButton className="btn btn-secondary btn-small" busy="…">Entfernen</PendingButton>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
        {v.caps["person.assignProfile"] && (v.assignable.length === 0 ? <p className="muted text-xs mt-2">Es gibt noch kein freigegebenes Profil.</p> : (
          <form action={skillsAssignProfileAction} className="flex items-center gap-2 flex-wrap mt-3">
            <input type="hidden" name="userId" value={v.userId} />
            <select name="profileId" className="input" style={{ width: "auto" }} aria-label="Profil" required>{v.assignable.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select>
            <select name="kind" className="input" style={{ width: "auto" }} aria-label="Art der Zuordnung"><option value="CURRENT">als aktuelles Profil</option><option value="TARGET">als Zielprofil</option></select>
            <PendingButton className="btn btn-small" busy="Ordne zu …">Zuordnen</PendingButton>
          </form>
        ))}
      </section>

      <section className="card">
        <h2 className="font-semibold mb-2">Vereinbarte Entwicklungsziele</h2>
        {v.caps["person.goals"] ? (
          <form action={skillsGoalsAction} className="space-y-2">
            <input type="hidden" name="userId" value={v.userId} />
            <textarea name="goals" className="input" rows={4} maxLength={4000} defaultValue={v.goals.text} aria-label="Entwicklungsziele" />
            <div className="flex items-center gap-2"><PendingButton className="btn btn-small" busy="Speichere …">Speichern</PendingButton>{v.goals.updatedAt && <span className="muted text-xs">zuletzt geändert am {day(v.goals.updatedAt)}</span>}</div>
          </form>
        ) : v.goals.text ? <p className="text-sm" style={{ whiteSpace: "pre-wrap" }}>{v.goals.text}</p> : <p className="empty">Noch nichts festgehalten. Die Ziele trägt die Teamleitung nach dem gemeinsamen Gespräch ein.</p>}
      </section>

      <section className="card">
        <h2 className="font-semibold mb-1">Kompetenzen</h2>
        <p className="muted text-xs mb-2">Ziel: höchste Stufe aus den zugeordneten Profilen. Selbsteinschätzung und Kursbeleg kommen aus der Academy, die Praxis bestätigt die Teamleitung. „offen“ heißt: Die Zielstufe ist weder durch einen Kurs noch durch die Praxis belegt.{!academyEnabled() && " Der Austausch mit der Academy ist noch nicht eingeschaltet."}</p>
        {v.rows.length === 0 ? <p className="empty">Noch keine Angaben.</p> : (AREAS as readonly Area[]).filter((a) => v.rows.some((r) => r.area === a)).map((a) => (
          <div key={a} className="mb-3">
            <h3 className="font-semibold text-sm mb-1">{AREA_LABEL[a]}</h3>
            <div className="table-wrap"><table className="list text-sm">
              <thead><tr><th>Eintrag</th><th>Ziel</th><th>Selbsteinschätzung</th><th>Kurs</th><th>Praxis</th></tr></thead>
              <tbody>{v.rows.filter((r) => r.area === a).map((r) => (
                <tr key={r.entryId}>
                  <td><strong>{r.code}</strong> {r.name}{r.entryStatus === "RETIRED" && <span className="chip" style={{ marginLeft: 6 }}>stillgelegt</span>}</td>
                  <td>{r.target ? <>{levelText(r.target.level)} <span className="muted text-xs">{r.target.from.join(", ")}</span>{r.open && <span className="chip" style={{ marginLeft: 6 }}>offen</span>}</> : "–"}</td>
                  <td>{r.self ? <>{levelText(r.self.level)} <span className="muted text-xs">{day(r.self.at)}{r.self.lastUsed ? ` · zuletzt ${r.self.lastUsed}` : ""}</span></> : "–"}</td>
                  <td>{r.course ? <>{levelText(r.course.level)} <span className="muted text-xs">{r.course.courses.join(", ")} · {day(r.course.at)}</span></> : "–"}</td>
                  <td>{r.practice ? (
                    <div>
                      {levelText(r.practice.level)} <span className="muted text-xs">{r.practice.by} · {day(r.practice.at)}</span>
                      <div className="muted text-xs">{r.practice.note}</div>
                      {v.caps["person.confirm"] && (
                        <form action={skillsRevokeAction} data-inline>
                          <input type="hidden" name="userId" value={v.userId} /><input type="hidden" name="confirmationId" value={r.practice.id} />
                          <PendingButton className="btn btn-secondary btn-small" busy="…">Zurücknehmen</PendingButton>
                        </form>
                      )}
                    </div>
                  ) : "–"}</td>
                </tr>
              ))}</tbody>
            </table></div>
          </div>
        ))}
        {v.caps["person.confirm"] && (entries.length === 0 ? <p className="muted text-xs">Für eine Praxisbestätigung braucht es zuerst den Katalog.</p> : (
          <details className="mt-2">
            <summary className="font-semibold cursor-pointer text-sm">Praxis bestätigen</summary>
            <form action={skillsConfirmAction} className="space-y-2 mt-2">
              <input type="hidden" name="userId" value={v.userId} />
              <p className="muted text-xs">Du bezeugst, dass du die Fähigkeit bei {v.name} in der Praxis erlebt hast. Eine neue Bestätigung ersetzt die bisherige zum selben Eintrag.</p>
              <div className="flex gap-2 flex-wrap">
                <select name="entryId" className="input" style={{ width: "auto", maxWidth: "100%" }} aria-label="Katalogeintrag" required>{entries.map((e) => <option key={e.id} value={e.id}>{e.code} · {e.name}</option>)}</select>
                <select name="level" className="input" style={{ width: "auto" }} aria-label="Stufe" required>
                  <optgroup label="Stufe">{["1", "2", "3", "4"].map((l) => <option key={l} value={l}>{levelText(l)}</option>)}</optgroup>
                  <optgroup label="Sprachen">{["A1", "A2", "B1", "B2", "C1", "C2"].map((l) => <option key={l} value={l}>{l}</option>)}</optgroup>
                </select>
              </div>
              <input name="note" className="input" minLength={10} maxLength={300} required placeholder="Ein Satz zum Anlass, z. B. Anforderungsreview im Projekt (ohne Kundennamen)" aria-label="Anlass" />
              <PendingButton className="btn btn-small" busy="Trage ein …">Bestätigen</PendingButton>
            </form>
          </details>
        ))}
      </section>

      {v.accessLog && (
        <section className="card">
          <h2 className="font-semibold mb-2">Wer hat diesen Bereich geöffnet</h2>
          {v.accessLog.length === 0 ? <p className="empty">Bisher niemand außer {self ? "dir" : "der Person selbst"}.</p> : (
            <ul className="text-sm space-y-1">{v.accessLog.map((l, i) => <li key={i}>{new Date(`${l.day}T12:00:00Z`).toLocaleDateString("de-DE")} · {l.name} <span className="muted text-xs">({l.relation})</span></li>)}</ul>
          )}
        </section>
      )}
    </div>
  );
}

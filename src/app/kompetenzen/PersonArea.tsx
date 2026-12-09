import Link from "next/link";
import { Icon } from "@/components/Icon";
import { PendingButton } from "@/components/PendingButton";
import type { Actor } from "@/modules/identity/actor";
import { academyEnabled, refreshPersonQuietly } from "@/modules/skills/academy";
import { AREAS, AREA_LABEL, levelText, levelsOf, rank, type Area } from "@/modules/skills/levels";
import { confirmableEntries, personView, type SkillRow } from "@/modules/skills/persons";
import { skillsAssignProfileAction, skillsConfirmAction, skillsGoalsAction, skillsRevokeAction, skillsUnassignProfileAction } from "../actions";
import { Level } from "./Level";

const day = (d: Date | null) => (d ? d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Berlin" }) : "");
const initials = (n: string) => n.replace(/\(.*?\)/g, "").trim().split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();

type State = "ok-practice" | "ok-course" | "partial" | "self" | "open" | "none";
/** Stand einer Zeile – nur aus den vorhandenen Angaben abgeleitet, keine Bewertung. */
function stateOf(r: SkillRow): State {
  if (!r.target) return "none";
  const t = rank(r.target.level);
  if (rank(r.practice?.level) >= t) return "ok-practice";
  if (rank(r.course?.level) >= t) return "ok-course";
  if (r.practice || r.course) return "partial";
  return r.self ? "self" : "open";
}
const STATE: Record<State, { label: string; cls: string }> = {
  "ok-practice": { label: "belegt · Praxis", cls: "status status-ok" },
  "ok-course": { label: "belegt · Kurs", cls: "status status-ok" },
  partial: { label: "teilweise belegt", cls: "status status-warn" },
  self: { label: "selbst eingeschätzt", cls: "status status-info" },
  open: { label: "offen", cls: "status status-quiet" },
  none: { label: "ohne Zielstufe", cls: "status status-quiet" },
};

/**
 * Bereich einer Person. Der Dienst prüft das Recht und protokolliert den Zugriff der Teamleitung oder Geschäftsführung;
 * diese Komponente zeigt nur, was er zurückgibt.
 */
const FILTERS = { offen: ["open"], selbst: ["self"], teilweise: ["partial"], belegt: ["ok-practice", "ok-course"] } as const;
export type SkillFilter = keyof typeof FILTERS;
export const asSkillFilter = (v: string | undefined): SkillFilter | null => (v && v in FILTERS ? (v as SkillFilter) : null);

export async function PersonArea({ actor, userId, filter = null, base }: { actor: Actor; userId: string; filter?: SkillFilter | null; base: string }) {
  await refreshPersonQuietly(actor, userId);
  const v = await personView(actor, userId);
  const self = v.relation === "SELF";
  const entries = v.caps["person.confirm"] ? await confirmableEntries(actor, userId) : [];
  const leads = [...new Set(v.teams.flatMap((t) => t.lead))].filter((n) => n !== v.name);
  const states = new Map(v.rows.map((r) => [r.entryId, stateOf(r)]));
  const withTarget = v.rows.filter((r) => r.target);
  const n = (...s: State[]) => withTarget.filter((r) => s.includes(states.get(r.entryId)!)).length;
  const sum = { total: withTarget.length, practice: n("ok-practice"), course: n("ok-course"), partial: n("partial"), self: n("self"), open: n("open") };
  const pct = (x: number) => (sum.total ? `${(x / sum.total) * 100}%` : "0%");
  const shown = filter ? v.rows.filter((r) => (FILTERS[filter] as readonly string[]).includes(states.get(r.entryId)!)) : v.rows;
  const chip = (key: SkillFilter | null, value: number, label: string, dot: string | null) => (
    <Link href={key ? `${base}?stand=${key}#kompetenzen` : `${base}#kompetenzen`} scroll={false} className="summary-item" aria-current={filter === key ? "true" : undefined} title={key ? `Nur diese ${value} Einträge zeigen` : "Alle Einträge zeigen"}>
      <div className="summary-value">{value}</div>
      <div className={dot ? "summary-label" : "summary-label summary-label-plain"} style={dot ? { ["--dot" as string]: dot } : undefined}>{label}</div>
    </Link>
  );
  const current = v.profiles.filter((p) => p.kind === "CURRENT");
  const target = v.profiles.filter((p) => p.kind === "TARGET");

  const profileLine = (p: (typeof v.profiles)[number]) => (
    <div key={p.assignmentId} className="profile-line">
      <span className={p.kind === "TARGET" ? "status status-info" : "status"}>{p.kind === "TARGET" ? "Ziel" : "aktuell"}</span>
      <span className="profile-line-main"><Link href={`/kompetenzen/profile/${p.profileId}`} className="link"><strong>{p.name}</strong></Link><span className="muted text-xs" style={{ display: "block" }}>{p.code} · Version {p.version}{p.status === "RETIRED" ? " · stillgelegt" : ""}</span></span>
      {v.caps["person.assignProfile"] && (
        <form action={skillsUnassignProfileAction} data-inline>
          <input type="hidden" name="userId" value={v.userId} /><input type="hidden" name="assignmentId" value={p.assignmentId} />
          <PendingButton className="btn btn-secondary btn-small" busy="…" title={`Zuordnung ${p.name} entfernen`}>Entfernen</PendingButton>
        </form>
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      <div className="card person-head">
        <section>
          <div className="eyebrow">{self ? "Meine Stammdaten" : "Person"}</div>
          <div className="person-name">
            <span className="avatar" aria-hidden="true">{initials(v.name)}</span>
            <div style={{ minWidth: 0 }}>
              <div className="font-semibold" style={{ fontSize: "1.02rem", lineHeight: 1.25 }}>{v.name}</div>
              <div className="muted text-xs" style={{ overflowWrap: "anywhere" }}>{v.email}</div>
            </div>
          </div>
          <div className="text-sm" style={{ marginTop: ".7rem" }}>
            {v.teams.length ? v.teams.map((t) => (
              <div key={t.name}><strong>{t.name}</strong>{t.lead.length ? <span className="muted"> · Leitung: {t.lead.join(", ")}</span> : null}</div>
            )) : <span className="muted">Kein Team zugeordnet</span>}
          </div>
        </section>

        <section>
          <div className="eyebrow">Skillprofile</div>
          {v.profiles.length === 0 ? <p className="muted text-sm">Noch kein Profil zugeordnet.{v.caps["person.assignProfile"] ? "" : " Das macht die Teamleitung oder die Geschäftsführung."}</p> : (
            <div className="profile-path">{current.map(profileLine)}{target.map(profileLine)}</div>
          )}
          {v.caps["person.assignProfile"] && (v.assignable.length === 0 ? <p className="muted text-xs mt-2">Es gibt noch kein freigegebenes Profil.</p> : (
            <details data-inline className="row-action" style={{ marginTop: ".6rem" }}>
              <summary>+ Profil zuordnen</summary>
              <form action={skillsAssignProfileAction}>
                <input type="hidden" name="userId" value={v.userId} />
                <select name="profileId" className="input" aria-label="Profil" required>{v.assignable.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.code}</option>)}</select>
                <select name="kind" className="input" aria-label="Art der Zuordnung"><option value="CURRENT">als aktuelles Profil</option><option value="TARGET">als Zielprofil</option></select>
                <div><PendingButton className="btn btn-small" busy="Ordne zu …">Zuordnen</PendingButton></div>
              </form>
            </details>
          ))}
        </section>

        <section>
          <div className="eyebrow">Vereinbarte Entwicklungsziele</div>
          {v.caps["person.goals"] ? (
            <form action={skillsGoalsAction} className="space-y-2">
              <input type="hidden" name="userId" value={v.userId} />
              <textarea name="goals" className="input" rows={4} maxLength={4000} defaultValue={v.goals.text} aria-label="Entwicklungsziele" placeholder="Was habt ihr vereinbart, und was ist der nächste Schritt?" />
              <div className="flex items-center gap-2 flex-wrap"><PendingButton className="btn btn-secondary btn-small" busy="Speichere …">Speichern</PendingButton>{v.goals.updatedAt && <span className="muted text-xs">zuletzt geändert am {day(v.goals.updatedAt)}</span>}</div>
            </form>
          ) : v.goals.text ? (
            <><p className="text-sm" style={{ whiteSpace: "pre-wrap" }}>{v.goals.text}</p>{v.goals.updatedAt && <p className="muted text-xs mt-2">Stand {day(v.goals.updatedAt)}</p>}</>
          ) : <p className="muted text-sm">Noch nichts festgehalten. Die Ziele trägt die Teamleitung nach dem gemeinsamen Gespräch ein.</p>}
        </section>

        <div className="person-head-foot">
          <span style={{ display: "inline-flex", gap: ".45rem", alignItems: "flex-start" }}><Icon name="info" size={14} className="mt-0.5" /><span>Diesen Bereich sehen nur {self ? "du" : v.name}{leads.length ? `, die Teamleitung (${leads.join(", ")})` : ""} und die Geschäftsführung. Jeder Zugriff von Teamleitung oder Geschäftsführung wird festgehalten.</span></span>
          {!v.linked && <span>Noch keine Entra-Kennung – Angaben aus der Academy erscheinen nach der ersten Anmeldung mit dem Firmenkonto.</span>}
          {v.accessLog && (
            <details data-inline className="row-action" style={{ margin: 0 }}>
              <summary>Wer hat diesen Bereich geöffnet ({v.accessLog.length})</summary>
              {v.accessLog.length === 0 ? <p style={{ marginTop: ".3rem" }}>Bisher niemand außer {self ? "dir" : "der Person selbst"}.</p> : (
                <ul style={{ marginTop: ".3rem" }}>{v.accessLog.map((l, i) => <li key={i}>{new Date(`${l.day}T12:00:00Z`).toLocaleDateString("de-DE")} · {l.name} ({l.relation})</li>)}</ul>
              )}
            </details>
          )}
        </div>
      </div>

      <section className="card" id="kompetenzen">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h2 className="font-semibold">Kompetenzen</h2>
            <p className="muted text-xs" style={{ maxWidth: "52rem" }}>Die Zielstufe kommt aus den zugeordneten Profilen. Selbsteinschätzung und Kursbeleg liefert die Academy, die Praxis bestätigt die Teamleitung. Es gibt keinen Gesamtwert.{!academyEnabled() && " Der Austausch mit der Academy ist noch nicht eingeschaltet."}</p>
          </div>
          {v.caps["person.confirm"] && entries.length > 0 && <a href="#praxis" className="btn btn-secondary btn-small">Praxis bestätigen</a>}
        </div>

        {sum.total > 0 && (
          <div style={{ margin: "1rem 0 1.1rem" }}>
            <div className="summary" role="group" aria-label="Stand der Anforderungen – zum Filtern anklicken">
              {chip(null, sum.total, "Anforderungen aus den Profilen · alle zeigen", null)}
              {chip("belegt", sum.practice + sum.course, `belegt (${sum.practice} Praxis, ${sum.course} Kurs)`, "#2f8a4a")}
              {chip("teilweise", sum.partial, "teilweise belegt", "#c98a1b")}
              {chip("selbst", sum.self, "nur selbst eingeschätzt", "#2453c7")}
              {chip("offen", sum.open, "offen", "#cfd4dc")}
            </div>
            <div className="skill-progress" role="img" aria-label={`${sum.practice + sum.course} von ${sum.total} Anforderungen belegt`}>
              <i style={{ width: pct(sum.practice + sum.course), background: "#2f8a4a" }} /><i style={{ width: pct(sum.partial), background: "#e0b252" }} /><i style={{ width: pct(sum.self), background: "#8fa9e8" }} />
            </div>
          </div>
        )}

        {v.rows.length === 0 ? <p className="empty">Noch keine Angaben: Aus der Academy ist für diese Person nichts angekommen, und es ist kein Profil zugeordnet. Mit einem Profil stehen hier die Anforderungen mit ihrem Stand.</p> : shown.length === 0 ? <p className="empty">Kein Eintrag mit diesem Stand. <Link href={`${base}#kompetenzen`} scroll={false} className="link">Alle zeigen</Link></p> : (
          <>
            <div className="legend" style={{ marginBottom: ".4rem" }}>
              <span><span className="origin" data-kind="CURRENT">A</span> Zielstufe aus dem aktuellen Profil</span>
              <span><span className="origin" data-kind="TARGET">Z</span> aus dem Zielprofil</span>
              <span>Stufen: 1 Kennen · 2 Anwenden · 3 Beherrschen · 4 Gestalten</span>
            </div>
            {filter && <p className="text-sm" style={{ margin: ".2rem 0 .5rem" }}>Gefiltert: <strong>{shown.length}</strong> von {v.rows.length} Einträgen. <Link href={`${base}#kompetenzen`} scroll={false} className="link">Filter aufheben</Link></p>}
            {(AREAS as readonly Area[]).filter((a) => shown.some((r) => r.area === a)).map((a) => {
              const rows = shown.filter((r) => r.area === a);
              const all = v.rows.filter((r) => r.area === a && r.target);
              const cnt = (...st: State[]) => all.filter((r) => st.includes(states.get(r.entryId)!)).length;
              const done = cnt("ok-practice", "ok-course");
              const w = (x: number) => (all.length ? `${(x / all.length) * 100}%` : "0%");
              return (
                <details key={a} className="skill-group" open={!!filter}>
                  <summary>
                    <span>{AREA_LABEL[a]}</span>
                    <span className="count">{rows.length} {rows.length === 1 ? "Eintrag" : "Einträge"}{!filter && all.length ? ` · ${done} von ${all.length} belegt` : ""}</span>
                    {!filter && all.length > 0 && <span className="skill-progress progress-mini" aria-hidden="true"><i style={{ width: w(done), background: "#2f8a4a" }} /><i style={{ width: w(cnt("partial")), background: "#e0b252" }} /><i style={{ width: w(cnt("self")), background: "#8fa9e8" }} /></span>}
                  </summary>
                  <div className="table-wrap"><table className="list skill text-sm">
                    <colgroup><col style={{ width: "26%" }} /><col style={{ width: "20%" }} /><col style={{ width: "14%" }} /><col style={{ width: "13%" }} /><col style={{ width: "14%" }} /><col style={{ width: "13%" }} /></colgroup>
                    <thead><tr><th>Eintrag</th><th>Ziel</th><th>Selbst</th><th>Kurs</th><th>Praxis</th><th>Stand</th></tr></thead>
                    <tbody>{rows.map((r) => {
                      const st = states.get(r.entryId)!;
                      return (
                        <tr key={r.entryId} data-state={st.startsWith("ok") ? "ok" : st}>
                          <td><Link href={`/kompetenzen/katalog/${r.entryId}`} className="entry-name" style={{ color: "inherit" }}><span className="entry-code">{r.code}</span>{r.name}</Link>{r.entryStatus === "RETIRED" && <span className="status" style={{ marginLeft: 6 }}>stillgelegt</span>}</td>
                          <td data-label="Ziel">{r.target ? <span className="target-cell"><Level level={r.target.level} tone="target" /><span>{r.target.from.map((f) => <span key={`${f.code}${f.kind}`} className="origin" data-kind={f.kind} title={`${f.kind === "TARGET" ? "Zielprofil" : "Aktuelles Profil"}: ${f.name} (${f.code})`}>{f.kind === "TARGET" ? "Z" : "A"}</span>)}</span></span> : <span className="muted">–</span>}</td>
                          <td data-label="Selbst"><Level level={r.self?.level} sub={r.self ? `${day(r.self.at)}${r.self.lastUsed ? ` · zuletzt ${r.self.lastUsed}` : ""}` : null} /></td>
                          <td data-label="Kurs"><Level level={r.course?.level} tone="ok" sub={r.course ? `${r.course.courses.join(", ")} · ${day(r.course.at)}` : null} /></td>
                          <td data-label="Praxis">
                            <Level level={r.practice?.level} tone="ok" sub={r.practice ? <>{r.practice.by} · {day(r.practice.at)}<br />{r.practice.note}</> : null} />
                            {v.caps["person.confirm"] && r.entryStatus === "VALID" && (
                              <details data-inline className="row-action">
                                <summary>{r.practice ? "neu bestätigen" : "bestätigen"}</summary>
                                <form action={skillsConfirmAction}>
                                  <input type="hidden" name="userId" value={v.userId} /><input type="hidden" name="entryId" value={r.entryId} />
                                  <select name="level" className="input" aria-label={`Stufe für ${r.name}`} required defaultValue={r.target?.level ?? ""}>{levelsOf(r.scale).map((l) => <option key={l} value={l}>{levelText(l)}</option>)}</select>
                                  <input name="note" className="input" maxLength={300} placeholder="Anlass (freiwillig, ohne Kundennamen)" aria-label="Anlass (freiwillig)" />
                                  <div><PendingButton className="btn btn-small" busy="Trage ein …">Bestätigen</PendingButton></div>
                                </form>
                              </details>
                            )}
                            {v.caps["person.confirm"] && r.practice && (
                              <form action={skillsRevokeAction} data-inline style={{ marginTop: ".25rem" }}>
                                <input type="hidden" name="userId" value={v.userId} /><input type="hidden" name="confirmationId" value={r.practice.id} />
                                <PendingButton className="btn btn-secondary btn-small" busy="…">Zurücknehmen</PendingButton>
                              </form>
                            )}
                          </td>
                          <td data-label="Stand" className="col-state"><span className={STATE[st].cls}>{STATE[st].label}</span></td>
                        </tr>
                      );
                    })}</tbody>
                  </table></div>
                </details>
              );
            })}
          </>
        )}

        {v.caps["person.confirm"] && (entries.length === 0 ? <p className="muted text-xs mt-2">Für eine Praxisbestätigung braucht es zuerst den Katalog.</p> : (
          <details className="skill-group" id="praxis">
            <summary>Praxis für einen weiteren Eintrag bestätigen</summary>
            <form action={skillsConfirmAction} className="space-y-2" style={{ maxWidth: "46rem", paddingBottom: ".5rem" }}>
              <input type="hidden" name="userId" value={v.userId} />
              <p className="muted text-xs">Du bezeugst, dass du die Fähigkeit bei {v.name} in der Praxis erlebt hast. Für Einträge aus den Profilen geht das direkt in der Zeile; hier wählst du jeden gültigen Katalogeintrag. Eine neue Bestätigung ersetzt die bisherige zum selben Eintrag.</p>
              <div className="flex gap-2 flex-wrap">
                <select name="entryId" className="input" style={{ width: "auto", maxWidth: "100%" }} aria-label="Katalogeintrag" required>{entries.map((e) => <option key={e.id} value={e.id}>{e.code} · {e.name}</option>)}</select>
                <select name="level" className="input" style={{ width: "auto" }} aria-label="Stufe" required>
                  <optgroup label="Stufe">{["1", "2", "3", "4"].map((l) => <option key={l} value={l}>{levelText(l)}</option>)}</optgroup>
                  <optgroup label="Sprachen">{["A1", "A2", "B1", "B2", "C1", "C2"].map((l) => <option key={l} value={l}>{l}</option>)}</optgroup>
                </select>
              </div>
              <input name="note" className="input" maxLength={300} placeholder="Anlass, z. B. Anforderungsreview im Projekt (freiwillig, ohne Kundennamen)" aria-label="Anlass (freiwillig)" />
              <PendingButton className="btn btn-small" busy="Trage ein …">Bestätigen</PendingButton>
            </form>
          </details>
        ))}
      </section>
    </div>
  );
}

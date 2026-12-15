import { redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { getCurrentActor } from "@/modules/identity/session";
import { AREA_LABEL, AREAS, levelText, levelsOf } from "@/modules/skills/levels";
import { selfView, type SelfEntry } from "@/modules/skills/self";
import { skillsSelfSetAction, skillsSuccessorAction, skillsSuggestionAction } from "../../actions";
import { Level } from "../Level";
import { SkillTabs } from "../Tabs";

export const metadata = { title: "Kompetenzen – Meine Einschätzung" };

const day = (d: Date | null) => (d ? d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Berlin" }) : "");

function Anchors({ e }: { e: Pick<SelfEntry, "scale" | "anchors"> }) {
  const a = e.anchors;
  if (!a || !Object.values(a).some(Boolean)) return null;
  return (
    <details className="text-xs muted"><summary className="cursor-pointer">Was heißt welche Stufe?</summary>
      <ul style={{ margin: ".3rem 0 0 1rem" }}>{/* e177: jede Stufe zeigen – fehlt im Katalog die Beschreibung einer Stufe, steht das da, statt dass die Stufe verschwindet */}{levelsOf(e.scale).map((l) => <li key={l}><strong>{levelText(l)}:</strong> {a[l] || <span className="muted">im Katalog noch nicht beschrieben</span>}</li>)}</ul>
    </details>
  );
}

/** e172: Selbsteinschätzung – nur die Person selbst. Oben die Vorschläge aus dem CV, darunter der ganze Katalog. */
export default async function SelfAssessmentPage({ searchParams }: { searchParams: SearchParams }) {
  const sp: Awaited<SearchParams> & { bereich?: string } = await searchParams;
  // e178: nach dem Speichern eines Bereichs bleibt er aufgeklappt, und die Rückmeldung steht dort, wo man gerade arbeitet
  const openArea = AREAS.find((a) => a === sp.bereich) ?? null;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const v = await selfView(actor);
  const year = new Date().getFullYear();
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Meine Einschätzung</h1>
      <SkillTabs actor={actor} active="einschaetzung" />
      {!openArea && <Feedback params={sp} />}
      <p className="page-lead">Hier schätzt du dich selbst ein – niemand sonst kann das für dich tun. Deine Teamleitung und die Geschäftsführung sehen deine Einschätzung; es gibt keinen Gesamtwert und keine Rangliste.</p>
      {!v.enabled && <p className="empty">Die Selbsteinschätzung im Accountmeister ist noch nicht freigeschaltet. Du siehst hier deinen Stand und die Vorschläge aus deinem CV; übernehmen und ändern kannst du sie, sobald die Geschäftsführung die Selbsteinschätzung hier einschaltet.</p>}

      {v.suggestions.length > 0 && (
        <section className="card space-y-3" id="vorschlaege">
          <h2 className="font-semibold">Vorschläge aus deinem CV ({v.suggestions.length})</h2>
          <p className="muted text-xs" style={{ maxWidth: "52rem" }}>Abgeleitet aus deinem CV – höchstens Stufe 2 (Sprachen mit dem Niveau aus dem CV), denn Dauer ist nicht Können. {v.enabled ? "Sieh die Liste durch und stell je Zeile ein, was gilt: die vorgeschlagene oder eine andere Stufe, „verwerfen“ oder „später entscheiden“. Mit einem Klick unten bestätigst du alles so, wie es angezeigt ist. Ein verworfener Vorschlag kommt nicht wieder." : ""}</p>
          <form action={skillsSuggestionAction} className="space-y-3" data-inline>
            {v.suggestions.map((s) => (
              <div key={s.id} className="text-sm" style={{ borderTop: "1px solid var(--border)", paddingTop: ".6rem" }}>
                <div className="flex flex-wrap items-center gap-2">
                  <strong>{s.name}</strong><span className="muted text-xs">{s.code}</span>
                  {v.enabled ? (
                    <select name={`s:${s.id}`} className="input" style={{ width: "auto", marginLeft: "auto" }} defaultValue={s.level} aria-label={`Entscheidung für ${s.name}`}>
                      {levelsOf(s.scale).map((l) => <option key={l} value={l}>{levelText(l)}{l === s.level ? " (Vorschlag)" : ""}</option>)}
                      <option value="REJECT">verwerfen</option>
                      <option value="">später entscheiden</option>
                    </select>
                  ) : <Level level={s.level} />}
                </div>
                <div className="muted text-xs">Beleg: {s.evidence} · im CV: {s.terms.join(", ")}</div>
                <Anchors e={s} />
              </div>
            ))}
            {v.enabled && (
              <div className="flex flex-wrap gap-3 items-center" style={{ borderTop: "1px solid var(--border)", paddingTop: ".7rem" }}>
                <PendingButton className="btn" busy="Speichert …">Alle wie angezeigt bestätigen</PendingButton>
                <span className="muted text-xs">Übernommene Stufen sind danach deine eigene Einschätzung – du kannst sie im Katalog jederzeit ändern.</span>
              </div>
            )}
          </form>
        </section>
      )}

      {v.retired.length > 0 && (
        <section className="card space-y-2">
          <h2 className="font-semibold">Stillgelegte Einträge</h2>
          <p className="muted text-xs">Diese Einträge gibt es im Katalog nicht mehr; jeder hat genau einen Nachfolger. Deine Einschätzung lässt sich umstellen.</p>
          {v.retired.map((r) => (
            <form key={r.entryId} action={skillsSuccessorAction} className="flex flex-wrap gap-2 items-center text-sm" data-inline>
              <input type="hidden" name="entryId" value={r.entryId} />
              <span>{r.name} ({levelText(r.level)}) → <strong>{r.successor.name}</strong></span>
              {v.enabled && <PendingButton className="btn btn-secondary btn-small" busy="…">Umstellen</PendingButton>}
            </form>
          ))}
        </section>
      )}

      <section className="card space-y-3" id="katalog">
        <div className="flex flex-wrap items-baseline gap-3"><h2 className="font-semibold">Katalog</h2><span className="muted text-sm">{v.assessed} {v.assessed === 1 ? "Eintrag" : "Einträge"} eingeschätzt</span></div>
        {v.areas.length === 0 && <p className="empty">Der Katalog ist noch leer.</p>}
        {v.areas.map((a) => {
          const done = a.entries.filter((e) => e.level).length;
          return (
            <details key={a.area} className="skill-group" id={`bereich-${a.area}`} open={openArea === a.area} style={{ scrollMarginTop: "5rem" }}>
              <summary><span>{AREA_LABEL[a.area]}</span><span className="count">{a.entries.length} {a.entries.length === 1 ? "Eintrag" : "Einträge"} · {done} eingeschätzt</span></summary>
              {openArea === a.area && <Feedback params={sp} />}
              <form action={skillsSelfSetAction} data-inline>
                <input type="hidden" name="area" value={a.area} />
                {v.enabled && (
                  <div className="flex flex-wrap gap-3 items-center" style={{ margin: ".2rem 0 .5rem" }}>
                    <PendingButton className="btn btn-secondary btn-small" busy="Speichert …">Änderungen speichern</PendingButton>
                    <span className="muted text-xs">Stell in diesem Bereich alles ein, was du ändern möchtest – gespeichert wird in einem Schritt, der Bereich bleibt offen.</span>
                  </div>
                )}
                <div className="table-wrap"><table className="list text-sm">
                  <thead><tr><th>Eintrag</th><th>Verlangt</th><th>Meine Stufe</th>{v.enabled && <th>Ändern</th>}</tr></thead>
                  <tbody>{a.entries.map((e) => (
                    <tr key={e.id}>
                      <td><strong>{e.name}</strong> <span className="muted text-xs">{e.code}</span>{e.description && <div className="muted text-xs">{e.description}</div>}<Anchors e={e} /></td>
                      <td>{e.required ? <Level level={e.required} tone="target" /> : <span className="muted">–</span>}</td>
                      <td>{e.level ? <Level level={e.level} sub={[day(e.at), e.lastUsed ? `zuletzt genutzt ${e.lastUsed}` : ""].filter(Boolean).join(" · ")} /> : <span className="muted">–</span>}</td>
                      {v.enabled && (
                        <td>
                          <div className="flex flex-wrap gap-2 items-center" key={`${e.level ?? ""}|${e.lastUsed ?? ""}`}>
                            <input type="hidden" name={`was:${e.id}`} value={`${e.level ?? ""}|${e.tracksLastUsed ? e.lastUsed ?? "" : ""}`} />
                            <select name={`level:${e.id}`} className="input" style={{ width: "auto" }} defaultValue={e.level ?? ""} aria-label={`Meine Stufe für ${e.name}`}><option value="">keine Angabe</option>{levelsOf(e.scale).map((l) => <option key={l} value={l}>{levelText(l)}</option>)}</select>
                            {e.tracksLastUsed && <input name={`lastUsed:${e.id}`} type="number" min={1970} max={year} defaultValue={e.lastUsed ?? ""} placeholder="zuletzt (Jahr)" className="input" style={{ width: "8rem" }} aria-label={`Zuletzt genutzt: ${e.name}`} />}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}</tbody>
                </table></div>
                {v.enabled && <div style={{ marginTop: ".6rem" }}><PendingButton className="btn btn-small" busy="Speichert …">Änderungen speichern</PendingButton></div>}
              </form>
            </details>
          );
        })}
      </section>
    </div>
  );
}

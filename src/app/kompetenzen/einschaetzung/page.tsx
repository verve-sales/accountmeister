import { redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { getCurrentActor } from "@/modules/identity/session";
import { AREA_LABEL, levelText, levelsOf } from "@/modules/skills/levels";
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
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const v = await selfView(actor);
  const year = new Date().getFullYear();
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Meine Einschätzung</h1>
      <SkillTabs actor={actor} active="einschaetzung" />
      <Feedback params={sp} />
      <p className="page-lead">Hier schätzt du dich selbst ein – niemand sonst kann das für dich tun. Deine Teamleitung und die Geschäftsführung sehen deine Einschätzung; es gibt keinen Gesamtwert und keine Rangliste.</p>
      {!v.enabled && <p className="empty">Die Selbsteinschätzung im Accountmeister ist noch nicht freigeschaltet. Du siehst hier deinen Stand und die Vorschläge aus deinem CV; übernehmen und ändern kannst du sie, sobald die Geschäftsführung die Selbsteinschätzung hier einschaltet.</p>}

      {v.suggestions.length > 0 && (
        <section className="card space-y-3" id="vorschlaege">
          <h2 className="font-semibold">Vorschläge aus deinem CV ({v.suggestions.length})</h2>
          <p className="muted text-xs" style={{ maxWidth: "52rem" }}>Das Programm hat sie aus deinem CV abgeleitet – höchstens Stufe 2 (Sprachen mit dem Niveau aus dem CV), denn Dauer ist nicht Können. Bitte jeden einzeln ansehen: übernehmen, eine andere Stufe wählen oder verwerfen. Ein verworfener Vorschlag kommt nicht wieder.</p>
          {v.suggestions.map((s) => (
            <div key={s.id} className="text-sm" style={{ borderTop: "1px solid var(--border)", paddingTop: ".6rem" }}>
              <div className="flex flex-wrap items-baseline gap-2"><strong>{s.name}</strong><span className="muted text-xs">{s.code}</span><Level level={s.level} /></div>
              <div className="muted text-xs">Beleg: {s.evidence} · im CV: {s.terms.join(", ")}</div>
              <Anchors e={s} />
              {v.enabled && (
                <div className="flex flex-wrap gap-2 items-center" style={{ marginTop: ".4rem" }}>
                  <form action={skillsSuggestionAction} className="flex gap-2 items-center" data-inline>
                    <input type="hidden" name="suggestionId" value={s.id} /><input type="hidden" name="decision" value="ACCEPT" />
                    <select name="level" className="input" style={{ width: "auto" }} defaultValue={s.level} aria-label={`Stufe für ${s.name}`}>{levelsOf(s.scale).map((l) => <option key={l} value={l}>{levelText(l)}</option>)}</select>
                    <PendingButton className="btn btn-small" busy="…">Übernehmen</PendingButton>
                  </form>
                  <form action={skillsSuggestionAction} data-inline><input type="hidden" name="suggestionId" value={s.id} /><input type="hidden" name="decision" value="REJECT" /><PendingButton className="btn btn-secondary btn-small" busy="…">Verwerfen</PendingButton></form>
                </div>
              )}
            </div>
          ))}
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
            <details key={a.area} className="skill-group">
              <summary><span>{AREA_LABEL[a.area]}</span><span className="count">{a.entries.length} {a.entries.length === 1 ? "Eintrag" : "Einträge"} · {done} eingeschätzt</span></summary>
              <div className="table-wrap"><table className="list text-sm">
                <thead><tr><th>Eintrag</th><th>Verlangt</th><th>Meine Stufe</th>{v.enabled && <th>Ändern</th>}</tr></thead>
                <tbody>{a.entries.map((e) => (
                  <tr key={e.id} id={e.code}>
                    <td><strong>{e.name}</strong> <span className="muted text-xs">{e.code}</span>{e.description && <div className="muted text-xs">{e.description}</div>}<Anchors e={e} /></td>
                    <td>{e.required ? <Level level={e.required} tone="target" /> : <span className="muted">–</span>}</td>
                    <td>{e.level ? <Level level={e.level} sub={[day(e.at), e.lastUsed ? `zuletzt genutzt ${e.lastUsed}` : ""].filter(Boolean).join(" · ")} /> : <span className="muted">–</span>}</td>
                    {v.enabled && (
                      <td>
                        <form action={skillsSelfSetAction} className="flex flex-wrap gap-2 items-center" data-inline>
                          <input type="hidden" name="entryId" value={e.id} /><input type="hidden" name="anchor" value={e.code} />
                          <select name="level" className="input" style={{ width: "auto" }} defaultValue={e.level ?? ""} aria-label={`Meine Stufe für ${e.name}`}><option value="">keine Angabe</option>{levelsOf(e.scale).map((l) => <option key={l} value={l}>{levelText(l)}</option>)}</select>
                          {e.tracksLastUsed && <input name="lastUsed" type="number" min={1970} max={year} defaultValue={e.lastUsed ?? ""} placeholder="zuletzt (Jahr)" className="input" style={{ width: "8rem" }} aria-label={`Zuletzt genutzt: ${e.name}`} />}
                          <PendingButton className="btn btn-secondary btn-small" busy="…">Speichern</PendingButton>
                        </form>
                      </td>
                    )}
                  </tr>
                ))}</tbody>
              </table></div>
            </details>
          );
        })}
      </section>
    </div>
  );
}

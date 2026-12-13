import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Feedback } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { getCurrentActor } from "@/modules/identity/session";
import { CV_SOURCE_LABEL } from "@/modules/skills/cv";
import { cvPreview } from "@/modules/skills/cvimport";
import { skillsCvApplyAction, skillsCvChoiceAction, skillsCvDiscardAction } from "../../../actions";
import { Level } from "../../Level";
import { SkillTabs } from "../../Tabs";

export const metadata = { title: "Kompetenzen – CV-Vorschau" };

const VIA: Record<string, string> = { DIRECT: "direkter Treffer", MAP: "Zuordnungstabelle", STANDARD: "übliche Schreibweise", CHOICE: "von Hand zugeordnet", WISH: "Katalogwunsch – noch kein Eintrag", KEYWORD: "bleibt Stichwort", NONE: "ohne Katalogeintrag" };

/** e172: Vorschau eines hochgeladenen CV – Zuordnung prüfen, dann übernehmen oder verwerfen. Stufen rechnet nur das Programm. */
export default async function CvPreviewPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ fehler?: string; ok?: string; erledigt?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) notFound();
  const p = await cvPreview(actor, id).catch(() => null);
  if (!p) notFound();
  const personPath = p.upload.userId === actor.userId ? "/kompetenzen" : `/kompetenzen/person/${p.upload.userId}`;
  const preview = p.upload.status === "PREVIEW";
  const open = p.rows.filter((r) => r.entries.length === 0 && r.source !== "ABGELEITET");
  const matched = p.rows.filter((r) => r.entries.length > 0);
  return (
    <div className="space-y-5">
      <nav className="crumbs" aria-label="Pfad"><Link href="/kompetenzen/team">Personen</Link><Link href={personPath}>{p.person}</Link><span>CV-Vorschau</span></nav>
      <h1 className="text-2xl font-semibold">CV-Vorschau: {p.person}</h1>
      <SkillTabs actor={actor} active="team" />
      <Feedback params={sp} />
      <p className="page-lead">Datei „{p.upload.fileName}“. Gespeichert sind nur Begriffe und Katalogeinträge mit Beleg in Zahlen – kein Profiltext, keine Kunden, keine Aufgaben. {preview ? "Bisher ist nur dieser Entwurf gespeichert; ohne Übernahme wird er nach einem Tag gelöscht." : "Dieser Upload ist nicht mehr im Entwurf."}</p>
      {p.upload.viaAi && <p className="text-sm" style={{ color: "var(--warn)" }}>An dieser Datei hat der KI-Dienst mitgelesen – ohne Kontaktdaten. Er hat aus der Erfahrung {p.counts.abgeleitet} {p.counts.abgeleitet === 1 ? "Katalogeintrag" : "Katalogeinträge"} abgeleitet, jeweils mit einer wörtlichen Textstelle aus der Datei und höchstens auf Stufe 2. Bitte besonders genau ansehen: Was nicht passt, unter „Zugeordnete Begriffe“ auf „kein Eintrag“ setzen. Über alles Übrige entscheidet die Person selbst.</p>}
      {p.upload.positions.length > 0 && <p className="text-sm muted">Positionen laut CV (Hinweis für das passende Profil): {p.upload.positions.join(" · ")}</p>}
      <p className="flex flex-wrap gap-2 text-sm">
        <span className="chip"><strong>{p.counts.direkt}</strong> direkte Treffer</span>
        <span className="chip"><strong>{p.counts.tabelle}</strong> über die Zuordnungstabelle</span>
        {p.counts.ki > 0 && <span className="chip"><strong>{p.counts.ki}</strong> vom KI-Dienst zugeordnet</span>}
        <span className="chip"><strong>{p.counts.hand}</strong> von Hand</span>
        {p.counts.abgeleitet > 0 && <span className="chip"><strong>{p.counts.abgeleitet}</strong> vom KI-Dienst abgeleitet</span>}
        <span className="chip"><strong>{p.counts.ohne}</strong> ohne Katalogeintrag</span>
      </p>

      <section className="card space-y-3">
        <h2 className="font-semibold">Vorschläge, die entstehen ({p.suggestions.length})</h2>
        <p className="muted text-xs">Höchstens Stufe 2, Sprachen mit dem Niveau aus dem CV – Stufe 3 und 4 wählt nur die Person selbst. Die Stufe lässt sich hier nicht ändern.</p>
        {p.suggestions.length === 0 ? <p className="empty">Aus dieser Datei entsteht kein Vorschlag.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Katalogeintrag</th><th>Vorschlag</th><th>Beleg</th><th>Begriffe im CV</th></tr></thead>
            <tbody>{p.suggestions.map((s) => (
              <tr key={s.entryId}><td><strong>{s.name}</strong> <span className="muted text-xs">{s.code}</span></td><td><Level level={s.level} /></td><td>{s.evidence}</td><td>{s.terms.join(", ")}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Begriffe ohne Katalogeintrag ({open.length})</h2>
        <p className="muted text-xs">Sie erzeugen keinen Vorschlag und bleiben als Stichwort an der Person. Passt doch ein Eintrag, lässt er sich hier zuordnen – die Geschäftsführung bekommt das als Vorschlag für die Zuordnungstabelle.</p>
        {open.length === 0 ? <p className="empty">Jeder Begriff hat einen Katalogeintrag.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Begriff</th><th>Art</th><th>Beleg</th><th>Stand</th>{preview && <th>Zuordnen</th>}</tr></thead>
            <tbody>{open.map((r) => (
              <tr key={r.termId}>
                <td>{r.label}</td><td>{CV_SOURCE_LABEL[r.source]}</td><td>{r.evidence}</td><td>{r.choice === "-" ? "bewusst ohne Eintrag" : VIA[r.via]}</td>
                {preview && <td><ChoiceForm uploadId={p.upload.id} termId={r.termId} choice={r.choice} options={p.options[r.source]} /></td>}
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>

      <details className="card">
        <summary className="cursor-pointer font-semibold">Zugeordnete Begriffe ({matched.length})</summary>
        <div className="table-wrap" style={{ marginTop: ".6rem" }}><table className="list text-sm">
          <thead><tr><th>Begriff</th><th>Art</th><th>Katalogeintrag</th><th>Weg</th>{preview && <th>Ändern</th>}</tr></thead>
          <tbody>{matched.map((r) => (
            <tr key={r.termId}>
              <td>{r.label}{r.derivedLevel && <span className="muted text-xs"> · Stufe {r.derivedLevel} · {r.evidence}</span>}</td><td>{CV_SOURCE_LABEL[r.source]}</td><td>{r.entries.map((e) => e.name).join(" · ")}</td><td>{r.derivedLevel ? "aus der Erfahrung abgeleitet" : r.byAi ? "vom KI-Dienst zugeordnet" : VIA[r.via]}</td>
              {preview && <td><ChoiceForm uploadId={p.upload.id} termId={r.termId} choice={r.choice} options={p.options[r.source]} /></td>}
            </tr>
          ))}</tbody>
        </table></div>
      </details>

      {preview && (
        <section className="card space-y-3">
          <h2 className="font-semibold">Übernehmen</h2>
          <form action={skillsCvApplyAction} className="space-y-3">
            <input type="hidden" name="uploadId" value={p.upload.id} />
            {p.upload.nameMismatch && (
              <label className="flex items-start gap-2 text-sm" style={{ color: "var(--warn)" }}>
                <input type="checkbox" name="confirmName" required /> <span>Der Name in der Datei passt nicht zum Namen der Person. Ich bestätige, dass diese Datei zu <strong>{p.person}</strong> gehört.</span>
              </label>
            )}
            <p className="muted text-xs">Ein erneuter Upload ersetzt nur offene Vorschläge. Abgegebene Einschätzungen, Bestätigungen und bereits entschiedene Vorschläge bleiben unberührt.</p>
            <PendingButton className="btn" busy="Übernehme …">{p.suggestions.length} {p.suggestions.length === 1 ? "Vorschlag" : "Vorschläge"} anlegen</PendingButton>
          </form>
          <form action={skillsCvDiscardAction}><input type="hidden" name="uploadId" value={p.upload.id} /><PendingButton className="btn btn-secondary btn-small" busy="Verwerfe …">Entwurf verwerfen</PendingButton></form>
        </section>
      )}
    </div>
  );
}

function ChoiceForm({ uploadId, termId, choice, options }: { uploadId: string; termId: string; choice: string | null; options: { code: string; name: string }[] }) {
  return (
    <form action={skillsCvChoiceAction} className="flex gap-2 items-center" data-inline>
      <input type="hidden" name="uploadId" value={uploadId} /><input type="hidden" name="termId" value={termId} />
      <select name="choice" className="input" style={{ width: "auto", maxWidth: "16rem" }} defaultValue={choice ?? ""} aria-label="Katalogeintrag zuordnen">
        <option value="">automatisch</option>
        <option value="-">kein Eintrag</option>
        {options.map((o) => <option key={o.code} value={o.code}>{o.name}</option>)}
      </select>
      <PendingButton className="btn btn-secondary btn-small" busy="…">Setzen</PendingButton>
    </form>
  );
}

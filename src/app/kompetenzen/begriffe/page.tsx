import { notFound, redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { getCurrentActor } from "@/modules/identity/session";
import { canArea } from "@/modules/skills/policy";
import { TERM_KIND_LABEL, TERM_MIN_PERSONS, termBacklog, wishList } from "@/modules/skills/terms";
import { skillsTermDecideAction, skillsTermSeedAction, skillsTermUndecideAction } from "../../actions";
import { SkillTabs } from "../Tabs";

export const metadata = { title: "Kompetenzen – CV-Begriffe" };

function Decide({ term, options, preset = [] }: { term: string; options: { code: string; name: string }[]; preset?: string[] }) {
  return (
    <form action={skillsTermDecideAction} className="flex flex-wrap gap-2 items-center" data-inline>
      <input type="hidden" name="term" value={term} />
      <select name="entry" className="input" style={{ width: "auto", maxWidth: "15rem" }} defaultValue={preset[0] ?? ""} aria-label="Katalogeintrag"><option value="">– Eintrag –</option>{options.map((o) => <option key={o.code} value={o.code}>{o.name}</option>)}</select>
      <select name="entry" className="input" style={{ width: "auto", maxWidth: "15rem" }} defaultValue={preset[1] ?? ""} aria-label="zweiter Katalogeintrag (freiwillig)"><option value="">– zweiter Eintrag (freiwillig) –</option>{options.map((o) => <option key={o.code} value={o.code}>{o.name}</option>)}</select>
      <button className="btn btn-small" name="kind" value="MAP">Zuordnen</button>
      <button className="btn btn-secondary btn-small" name="kind" value="WISH">Katalogwunsch</button>
      <button className="btn btn-secondary btn-small" name="kind" value="KEYWORD">Bleibt Stichwort</button>
    </form>
  );
}

/** e172: Begriffe aus CVs ohne Katalogeintrag – die Geschäftsführung sortiert sie einmal; die Entscheidung gilt dauerhaft. */
export default async function TermsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canArea(actor, "terms.manage"))) notFound();
  const [b, wishes] = await Promise.all([termBacklog(actor), wishList(actor)]);
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">CV-Begriffe ohne Katalogeintrag</h1>
      <SkillTabs actor={actor} active="begriffe" />
      <Feedback params={sp} />
      <p className="page-lead">Nicht jeder Begriff aus einem CV wird ein Katalogeintrag. Jeder wird einmal sortiert: einem vorhandenen Eintrag zuordnen (andere Schreibweise oder Produkt unter einem allgemeinen Eintrag), als Katalogwunsch an die Academy vormerken oder als Stichwort belassen. Nach einer Zuordnung entstehen bei den betroffenen Personen neue Vorschläge – niemand lädt erneut hoch.</p>

      <section className="card space-y-3">
        <h2 className="font-semibold">Zu sortieren ({b.open.length})</h2>
        <p className="muted text-xs">Gezeigt werden Begriffe, die bei mindestens {TERM_MIN_PERSONS} Personen vorkommen – ein Begriff bei einer einzelnen Person wäre eine Angabe über diese Person.{b.rare ? ` ${b.rare} weitere ${b.rare === 1 ? "Begriff kommt" : "Begriffe kommen"} seltener vor.` : ""}</p>
        {b.open.length === 0 ? <p className="empty">Nichts zu sortieren.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Begriff</th><th style={{ textAlign: "right" }}>Personen</th><th>Entscheidung</th></tr></thead>
            <tbody>{b.open.map((t) => <tr key={t.term}><td>{t.label}</td><td style={{ textAlign: "right" }}>{t.persons}</td><td><Decide term={t.term} options={b.options} /></td></tr>)}</tbody>
          </table></div>
        )}
      </section>

      {b.proposals.length > 0 && (
        <section className="card space-y-3">
          <h2 className="font-semibold">Vorschläge der Teamleitungen ({b.proposals.length})</h2>
          <p className="muted text-xs">Eine Teamleitung hat diesen Begriff in einer CV-Vorschau von Hand zugeordnet. Für alle gilt die Zuordnung erst, wenn du sie hier bestätigst. Diese Vorschläge stehen hier auch dann, wenn der Begriff nur in einem CV vorkommt – sonst ließen sie sich nicht entscheiden.</p>
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Begriff</th><th>Vorgeschlagen</th><th>Entscheidung</th></tr></thead>
            <tbody>{b.proposals.map((t) => <tr key={t.term}><td>{t.label}</td><td>{t.entries.map((e) => e.name).join(" · ") || "–"}</td><td><Decide term={t.term} options={b.options} preset={t.entries.map((e) => e.code)} /></td></tr>)}</tbody>
          </table></div>
        </section>
      )}

      <section className="card space-y-3">
        <h2 className="font-semibold">Begriff von Hand sortieren</h2>
        <form action={skillsTermDecideAction} className="flex flex-wrap gap-2 items-center">
          <input name="term" className="input" maxLength={120} required placeholder="Begriff, z. B. MS Excel" aria-label="Begriff" style={{ maxWidth: "16rem" }} />
          <select name="entry" className="input" style={{ width: "auto", maxWidth: "15rem" }} defaultValue="" aria-label="Katalogeintrag"><option value="">– Eintrag –</option>{b.options.map((o) => <option key={o.code} value={o.code}>{o.name}</option>)}</select>
          <button className="btn btn-small" name="kind" value="MAP">Zuordnen</button>
          <button className="btn btn-secondary btn-small" name="kind" value="WISH">Katalogwunsch</button>
          <button className="btn btn-secondary btn-small" name="kind" value="KEYWORD">Bleibt Stichwort</button>
        </form>
        <form action={skillsTermSeedAction}><PendingButton className="btn btn-secondary btn-small" busy="Lade …">Startbestand üblicher Schreibweisen laden</PendingButton> <span className="muted text-xs">Für den Katalogstand 2027.1; vorhandene Entscheidungen bleiben.</span></form>
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Katalogwünsche für die Runde mit der Academy ({wishes.length})</h2>
        {wishes.length === 0 ? <p className="empty">Noch kein Katalogwunsch.</p> : (
          <table className="list text-sm"><thead><tr><th>Begriff</th><th style={{ textAlign: "right" }}>Personen</th></tr></thead><tbody>{wishes.map((w) => <tr key={w.label}><td>{w.label}</td><td style={{ textAlign: "right" }}>{w.persons}</td></tr>)}</tbody></table>
        )}
      </section>

      <details className="card">
        <summary className="cursor-pointer font-semibold">Entschieden ({b.decided.length})</summary>
        <div className="table-wrap" style={{ marginTop: ".6rem" }}><table className="list text-sm">
          <thead><tr><th>Begriff</th><th>Entscheidung</th><th>Katalogeintrag</th><th></th></tr></thead>
          <tbody>{b.decided.map((t) => (
            <tr key={t.term}><td>{t.label}</td><td>{TERM_KIND_LABEL[t.kind] ?? t.kind}</td><td>{t.entries.map((e) => e.name).join(" · ") || "–"}</td>
              <td style={{ textAlign: "right" }}><form action={skillsTermUndecideAction} data-inline><input type="hidden" name="term" value={t.term} /><PendingButton className="btn btn-secondary btn-small" busy="…">Zurücknehmen</PendingButton></form></td></tr>
          ))}</tbody>
        </table></div>
      </details>
    </div>
  );
}

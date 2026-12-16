import Link from "next/link";
import { Illustration } from "@/components/Illustration";
import { redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { HELP_SECTIONS, searchHelp } from "@/modules/help/knowledge";
import { describeMySettings } from "@/modules/help/service";

/** Hilfe (Etappe 25): dieselben Abschnitte, aus denen der Assistent Bedienfragen beantwortet. */
/** e133: Themengruppen – nur Reihenfolge und Zwischenüberschriften, alle Einträge bleiben. */
const GROUPS: [string, string[]][] = [
  // e186: was fast alle tun, steht zuerst
  ["Für alle: Fragen, Timesheet, Credits, Pitch", ["wochenfragen", "timesheet-hochladen", "credits", "credit-pitch"]],
  ["Erste Schritte", ["grundidee", "start", "begriffe", "rollen", "hut", "anlegen", "assistent", "regeln", "einstellungen", "benachrichtigungen"]],
  ["Kunden", ["accountseite", "kundenansicht", "kundenbild", "health", "personen", "personen-begriffe", "strategie", "fokus", "ruhend", "agenda", "kundenrunde", "kundenentwicklung", "weekly", "eingang", "eingang-ki", "mail-eingang", "sos"]],
  ["Chancen und Besetzung", ["chance-status", "chance-seite", "besetzung", "ausschreibung", "freelancer-profil", "konvertierung", "vorgehen", "artefakte", "ziele", "provision"]],
  ["Einsätze und Abrechnung", ["einsatz", "einsatz-korrigieren", "checkin", "verlaengerung-stufen", "straenge", "auftragseingang", "timesheets", "uebergaben", "moco"]],
  ["Team und Zusammenarbeit", ["kompetenzen", "vorgaenge", "teams", "delegation", "kommentare", "meine-principals"]],
  ["Steuerung und Betrieb", ["ceo", "sales-ops", "bereinigung", "coach"]],
];
/**
 * e139: Themen, die nur bestimmte Rollen betreffen. Alles andere gilt für alle. Wer keine dieser Rollen hat, findet das
 * Thema weiter – eingeklappt unter „Themen anderer Rollen“ (es fällt nichts weg).
 */
const TOPIC_ROLES: Record<string, string[]> = {
  ceo: ["CEO"], coach: ["CEO", "ADMIN", "COACH"], "sales-ops": ["CEO", "SALES_OPS"], bereinigung: ["CEO", "SALES_OPS"], straenge: ["CEO", "SALES_OPS"],
  moco: ["CEO", "PRINCIPAL", "SALES_OPS", "ADMIN"], "meine-principals": ["CEO"], kundenrunde: ["CEO", "PRINCIPAL"], kundenentwicklung: ["CEO", "PRINCIPAL"],
  wochenfragen: ["CEO", "PRINCIPAL"], gleichlauf: ["CEO", "SALES_OPS"], "einsatz-korrigieren": ["CEO", "SALES_OPS", "PRINCIPAL"], timesheets: ["CEO", "SALES_OPS", "BACKOFFICE", "CONSULTANT"],
  konvertierung: ["CEO", "SALES_OPS"], uebergaben: ["CEO", "SALES_OPS", "BACKOFFICE"], provision: ["CEO", "PRINCIPAL", "BD"], ziele: ["CEO", "PRINCIPAL", "BD"],
};
function grouped<T extends { id: string }>(sections: T[]): [string, T[]][] {
  const used = new Set<string>();
  const out: [string, T[]][] = GROUPS.map(([label, ids]) => [label, ids.flatMap((id) => { const s = sections.find((x) => x.id === id); if (s) used.add(id); return s ? [s] : []; })]);
  const rest = sections.filter((s) => !used.has(s.id));
  if (rest.length) out.push(["Weiteres", rest]);
  return out.filter(([, xs]) => xs.length > 0);
}

export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string; thema?: string }> }) {
  const params = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const q = typeof params.q === "string" ? params.q.trim() : "";
  const hits = q ? searchHelp(q, 5).map((h) => h.section) : [];
  const myRoles = new Set<string>([...actor.roles, ...[...actor.accountRoles.values()].flatMap((r) => [...r])]);
  const forMe = (id: string) => !TOPIC_ROLES[id] || TOPIC_ROLES[id]!.some((r) => myRoles.has(r)) || myRoles.has("CEO");
  const mineSections = HELP_SECTIONS.filter((s) => forMe(s.id));
  const others = HELP_SECTIONS.filter((s) => !forMe(s.id));
  const sections = q ? hits : mineSections;
  const thema = typeof params.thema === "string" ? params.thema : "";
  const mine = await describeMySettings(actor);
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Hilfe</h1>
      {/* e186: die vier Dinge, die fast alle tun – jeweils in einem Satz und mit direktem Weg */}
      <div className="help-tiles" aria-label="So geht's">
        <Link href="/start#fragen" className="help-tile"><Illustration name="fragen" size={44} /><div><strong>Fragen zu deinen Kunden</strong><span>Montags höchstens drei Fragen auf „Start“. Ein Klick oder ein Satz genügt; „Weiß ich nicht“ ist erlaubt.</span><em>Fragen öffnen →</em></div></Link>
        <Link href="/timesheets" className="help-tile"><Illustration name="timesheet" size={44} /><div><strong>Timesheet hochladen</strong><span>Bis zum 3. Arbeitstag: freigegebenes Timesheet hineinziehen, gelesene Summe prüfen, bestätigen.</span><em>Timesheet öffnen →</em></div></Link>
        <Link href="/credits" className="help-tile"><Illustration name="credits" size={44} /><div><strong>Credit-Stand ansehen</strong><span>1 Credit = 1 Tag. Fakturatage und abgenommene interne Projekte zählen; Ziel sind 180 im Jahr.</span><em>Stand ansehen →</em></div></Link>
        <Link href="/credits?neu=1#formular" className="help-tile"><Illustration name="pitch" size={44} /><div><strong>Internes Projekt pitchen</strong><span>Sechs Angaben einreichen, vorstellen, nach der Freigabe in Moco buchen, fertig melden.</span><em>Projekt pitchen →</em></div></Link>
      </div>
      <p className="muted text-sm">Handbuch, Funktionen und Einstellungen in Kurzform. Dieselben Inhalte kennt der Assistent – frag ihn einfach, z. B. „Wie bestätige ich eine Chance?“ oder „Wer darf den Fokus ändern?“.</p>
      <form className="flex flex-wrap gap-2 items-end" action="/hilfe">
        <div>
          <label className="label" htmlFor="helpQ">Suchen</label>
          <input id="helpQ" name="q" className="input" defaultValue={q} placeholder="z. B. Verlängerung, Rechte, Health-Check" />
        </div>
        <button className="btn btn-secondary" type="submit">Suchen</button>
        {q && <a href="/hilfe" className="text-sm">Alle Abschnitte</a>}
      </form>

      <section className="card">
        <h2 className="font-semibold mb-2">Deine Rollen und Einstellungen</h2>
        <p className="text-sm" style={{ whiteSpace: "pre-wrap" }}>{mine}</p>
      </section>

      {q && sections.length === 0 && <p className="muted">Kein Abschnitt passt zu „{q}“. Versuch einen anderen Begriff oder frag den Assistenten.</p>}

      <div className={q ? "" : "help-layout"}>
        {!q && (
          <nav aria-label="Inhalt" className="help-toc">
            <div className="nav-section-label">Für deine Rollen ({mineSections.length})</div>
            {grouped(mineSections).map(([label, xs]) => (
              <div key={label} style={{ marginBottom: ".6rem" }}>
                <div className="eyebrow" style={{ padding: ".3rem .6rem 0", marginBottom: ".15rem" }}>{label}</div>
                <ul>{xs.map((s) => <li key={s.id}><a href={`#${s.id}`}>{s.title}</a></li>)}</ul>
              </div>
            ))}
          </nav>
        )}
        <div className="space-y-2" style={{ minWidth: 0 }}>
          {(q ? ([["", sections]] as [string, typeof sections][]) : grouped(sections)).map(([label, xs]) => (
            <div key={label || "treffer"} className="space-y-2">
              {label && <h2 className="eyebrow" style={{ margin: "1rem 0 .1rem .2rem" }}>{label} · {xs.length}</h2>}
              {xs.map((s) => (
                <details key={s.id} id={s.id} className="card help-item" open={!!q || thema === s.id}>
                  <summary>
                    <span className="font-semibold">{s.title}</span>
                  </summary>
                  <p className="muted text-sm mb-2 mt-1">Wo: {s.where}</p>
                  <div className="text-sm" style={{ whiteSpace: "pre-wrap" }}>{s.body}</div>
                </details>
              ))}
            </div>
          ))}
          {!q && others.length > 0 && (
            <details className="card" open={others.some((o) => o.id === thema)}>
              <summary className="font-semibold">Themen anderer Rollen ({others.length})</summary>
              <div className="space-y-2 mt-2">
                {others.map((s) => (
                  <details key={s.id} id={s.id} className="help-item" open={thema === s.id}>
                    <summary><span className="font-semibold">{s.title}</span></summary>
                    <p className="muted text-sm mb-2 mt-1">Wo: {s.where}</p>
                    <div className="text-sm" style={{ whiteSpace: "pre-wrap" }}>{s.body}</div>
                  </details>
                ))}
              </div>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}

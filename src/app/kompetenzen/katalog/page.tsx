import Link from "next/link";
import { redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { getCurrentActor } from "@/modules/identity/session";
import { exportCatalog, listCatalog } from "@/modules/skills/catalog";
import { AREAS, AREA_LABEL, type Area } from "@/modules/skills/levels";
import { skillsCreateEntryAction, skillsFillAnchorsAction, skillsImportCatalogAction, skillsLoadStandardCatalogAction } from "../../actions";
import { SkillTabs } from "../Tabs";

export const metadata = { title: "Kompetenzen – Katalog" };

/**
 * e129/e131: Katalog. Solange der Austausch mit der Academy ausgeschaltet ist, pflegt ihn die Geschäftsführung hier;
 * danach führt die Academy und der Katalog ist hier nur lesbar.
 */
export default async function SkillCatalogPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const cat = await listCatalog(actor);
  const json = cat.canImport && cat.entries.length > 0 ? JSON.stringify(await exportCatalog(actor), null, 1) : null;
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Katalog</h1>
      <SkillTabs actor={actor} active="katalog" />
      <Feedback params={sp} />
      <p className="page-lead">{cat.version ? `Katalogstand ${cat.version}, ${cat.entries.length} Einträge.` : "Der Katalog ist noch leer."} {cat.canEdit ? "Du pflegst den Katalog hier, bis der Austausch mit der Academy eingeschaltet ist. Danach führt ihn die Academy." : cat.canImport ? "Der Austausch mit der Academy ist eingeschaltet – den Katalog führt die Academy, hier ist er nur lesbar." : "Den Katalog pflegt die Geschäftsführung."} Eine Nummer wird nie neu vergeben.</p>
      {cat.entries.length > 0 && (
        <div className="legend">
          {[["1", "Kennen"], ["2", "Anwenden"], ["3", "Beherrschen"], ["4", "Gestalten"]].map(([l, n]) => <span key={l} className="status">{l} · {n}</span>)}
          <span>Sprachen: A1 bis C2</span>
          {cat.entries.every((e) => !e.anchors) && <span>· Die Stufenanker je Eintrag werden derzeit erarbeitet.</span>}
        </div>
      )}

      {cat.entries.length === 0 && cat.canImport && (
        <section className="card">
          <h2 className="font-semibold mb-1">Startbestand laden</h2>
          <p className="muted text-xs mb-2">Lädt den Katalogstand 2027.1 aus dem Konzept: 119 Einträge in Core, Craft, Werkzeugen, Technologien, Methoden, Branchen und Sprachen.</p>
          <form action={skillsLoadStandardCatalogAction}><PendingButton className="btn" busy="Lade …">Katalog 2027.1 laden</PendingButton></form>
        </section>
      )}

      {cat.canEdit && cat.entries.some((e) => e.scale === "LEVEL_4" && !e.anchors && e.status !== "RETIRED") && (
        <section className="card">
          <h2 className="font-semibold mb-1">Vorschläge für Stufenanker</h2>
          <p className="muted text-xs mb-2">Trägt in jeden Eintrag ohne eigene Stufenanker einen Vorschlag ein: je Stufe ein Satz mit beobachtbarem Verhalten. Core und Craft sind je Eintrag formuliert, Werkzeuge, Technologien, Methoden und Branchen nach einem Muster. Schon gepflegte Anker bleiben unverändert.</p>
          <form action={skillsFillAnchorsAction}><PendingButton className="btn btn-secondary btn-small" busy="Übernehme …">Vorschläge übernehmen</PendingButton></form>
        </section>
      )}

      {(AREAS as readonly Area[]).filter((a) => cat.entries.some((e) => e.area === a)).map((a) => (
        <details key={a} className="card" open={a === "CORE"}>
          <summary className="font-semibold cursor-pointer">{AREA_LABEL[a]} <span className="muted text-xs">({cat.entries.filter((e) => e.area === a).length})</span></summary>
          <div className="table-wrap mt-2"><table className="list text-sm">
            <thead><tr><th>Nr.</th><th>Eintrag</th><th>Gruppe</th><th>Beschreibung</th><th>Stufenanker</th></tr></thead>
            <tbody>{cat.entries.filter((e) => e.area === a).map((e) => {
              const n = e.anchors ? Object.values(e.anchors).filter(Boolean).length : 0;
              return (
                <tr key={e.id}>
                  <td><span className="muted" style={{ fontVariantNumeric: "tabular-nums", fontWeight: 650, fontSize: ".8rem" }}>{e.code}</span></td>
                  <td><Link href={`/kompetenzen/katalog/${e.id}`} className="link">{e.name}</Link>{e.status !== "VALID" && <span className="status" style={{ marginLeft: 6 }}>{e.status === "RETIRED" ? "stillgelegt" : "Entwurf"}</span>}</td>
                  <td>{e.group ?? "–"}</td>
                  <td className="muted">{e.description ?? ""}</td>
                  <td>{e.scale === "CEFR" ? <span className="muted">A1 bis C2</span> : n === 4 ? <span className="status status-ok">vollständig</span> : n > 0 ? <span className="status status-warn">{n} von 4</span> : <span className="muted">–</span>}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        </details>
      ))}

      {cat.canEdit && cat.entries.length > 0 && (
        <details className="card">
          <summary className="font-semibold cursor-pointer">Neuen Eintrag anlegen</summary>
          <form action={skillsCreateEntryAction} className="space-y-2 mt-2">
            <p className="muted text-xs">Die Nummer vergibt die Anwendung. Stimme neue Einträge mit dem Academy-Team ab, damit dort keine andere Bedeutung unter derselben Nummer entsteht.</p>
            <div className="flex gap-2 flex-wrap">
              <select name="area" className="input" style={{ width: "auto" }} aria-label="Bereich" required>{(AREAS as readonly Area[]).map((a) => <option key={a} value={a}>{AREA_LABEL[a]}</option>)}</select>
              <input name="group" className="input" style={{ width: 260 }} maxLength={120} placeholder="Gruppe (optional)" aria-label="Gruppe" />
            </div>
            <input name="name" className="input" required minLength={2} maxLength={200} placeholder="Name" aria-label="Name" />
            <input name="description" className="input" maxLength={1000} placeholder="Beschreibung in einem Satz" aria-label="Beschreibung" />
            <PendingButton className="btn btn-small" busy="Lege an …">Anlegen</PendingButton>
          </form>
        </details>
      )}

      {json && (
        <details className="card">
          <summary className="font-semibold cursor-pointer" title="Katalog für die Academy (JSON)">Katalog für die Academy<span className="sum-note"> (JSON)</span></summary>
          <p className="muted text-xs mt-2">Der aktuelle Stand in der Form von Abruf 1 – zum Kopieren und Übergeben an das Academy-Team, bevor die Academy die Führung übernimmt.</p>
          <textarea className="input" rows={8} readOnly defaultValue={json} style={{ fontFamily: "monospace", fontSize: 12 }} aria-label="Katalog als JSON" />
        </details>
      )}

      {cat.canImport && (
        <details className="card">
          <summary className="font-semibold cursor-pointer">Katalogstand als Datei übernehmen</summary>
          <form action={skillsImportCatalogAction} className="space-y-2 mt-2">
            <p className="muted text-xs">Inhalt einer Katalogdatei der Academy (JSON, Form wie Abruf 1) einfügen. Einträge werden angelegt oder überschrieben, nie gelöscht – eigene Änderungen an denselben Nummern gehen dabei verloren.</p>
            <textarea name="json" className="input" rows={6} required style={{ fontFamily: "monospace", fontSize: 12 }} aria-label="Katalog als JSON einfügen" />
            <PendingButton className="btn btn-secondary btn-small" busy="Übernehme …">Übernehmen</PendingButton>
          </form>
        </details>
      )}
    </div>
  );
}

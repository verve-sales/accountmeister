import { redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { getCurrentActor } from "@/modules/identity/session";
import { listCatalog } from "@/modules/skills/catalog";
import { AREAS, AREA_LABEL, type Area } from "@/modules/skills/levels";
import { skillsImportCatalogAction } from "../../actions";
import { SkillTabs } from "../Tabs";

export const metadata = { title: "Kompetenzen – Katalog" };

/** e129: Katalog der Academy (nur lesen). Die Geschäftsführung kann einen Katalogstand als Datei übernehmen. */
export default async function SkillCatalogPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const cat = await listCatalog(actor);
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Kompetenzen</h1>
      <SkillTabs actor={actor} active="katalog" />
      <Feedback params={sp} />
      <p className="muted text-sm">Den Katalog führt die Academy. Sie vergibt die Nummern; eine Nummer wird nie neu vergeben. {cat.version ? `Katalogstand ${cat.version}, ${cat.entries.length} Einträge${cat.syncedAt ? `, übernommen am ${cat.syncedAt.toLocaleDateString("de-DE")}` : ""}.` : "Es ist noch kein Katalog übernommen."} Stufen: 1 Kennen · 2 Anwenden · 3 Beherrschen · 4 Gestalten; Sprachen A1 bis C2.</p>
      {(AREAS as readonly Area[]).filter((a) => cat.entries.some((e) => e.area === a)).map((a) => (
        <details key={a} className="card" open={a === "CORE"}>
          <summary className="font-semibold cursor-pointer">{AREA_LABEL[a]} <span className="muted text-xs">({cat.entries.filter((e) => e.area === a).length})</span></summary>
          <div className="table-wrap mt-2"><table className="list text-sm">
            <thead><tr><th>Nr.</th><th>Eintrag</th><th>Gruppe</th><th>Beschreibung</th></tr></thead>
            <tbody>{cat.entries.filter((e) => e.area === a).map((e) => (
              <tr key={e.id}><td><strong>{e.code}</strong></td><td>{e.name}{e.status !== "VALID" && <span className="chip" style={{ marginLeft: 6 }}>{e.status === "RETIRED" ? "stillgelegt" : "Entwurf"}</span>}</td><td>{e.group ?? "–"}</td><td className="muted">{e.description ?? ""}</td></tr>
            ))}</tbody>
          </table></div>
        </details>
      ))}
      {cat.canImport && (
        <details className="card" open={cat.entries.length === 0}>
          <summary className="font-semibold cursor-pointer">Katalogstand als Datei übernehmen</summary>
          <form action={skillsImportCatalogAction} className="space-y-2 mt-2">
            <p className="muted text-xs">Für die Zeit, bis die Schnittstelle der Academy steht: Inhalt der Katalogdatei (JSON, Form wie Abruf 1) einfügen. Einträge werden angelegt oder aktualisiert, nie gelöscht.</p>
            <textarea name="json" className="input" rows={8} required style={{ fontFamily: "monospace", fontSize: 12 }} aria-label="Katalog als JSON" />
            <PendingButton className="btn" busy="Übernehme …">Übernehmen</PendingButton>
          </form>
        </details>
      )}
    </div>
  );
}

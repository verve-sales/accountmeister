import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { DomainError } from "@/lib/errors";
import { getCurrentActor } from "@/modules/identity/session";
import { getEntry } from "@/modules/skills/catalog";
import { AREA_LABEL, LEVEL_NAME } from "@/modules/skills/levels";
import { skillsSaveEntryAction } from "../../../actions";
import { SkillTabs } from "../../Tabs";

export const metadata = { title: "Kompetenzen – Katalogeintrag" };

/** Allgemeine Bedeutung der vier Stufen – gezeigt, solange ein Eintrag keinen eigenen Stufenanker hat. */
const GENERAL: Record<string, string> = { "1": "Versteht Zweck, Begriffe und Grenzen und kann sie erklären.", "2": "Erledigt Standardaufgaben selbstständig und prüft das Ergebnis.", "3": "Löst auch anspruchsvolle, nicht standardisierte Aufgaben selbstständig.", "4": "Gestaltet das Vorgehen, verantwortet die Qualität und befähigt andere." };
const STATUS: Record<string, string> = { VALID: "gültig", DRAFT: "Entwurf", RETIRED: "stillgelegt" };

/** e131: ein Katalogeintrag mit Stufenankern. Die Geschäftsführung bearbeitet ihn, solange der Austausch mit der Academy aus ist. */
export default async function SkillEntryPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const e = await getEntry(actor, id).catch((err) => { if (err instanceof DomainError) return null; throw err; });
  if (!e) notFound();
  const four = e.scale === "LEVEL_4";
  return (
    <div className="space-y-5">
      <nav className="crumbs" aria-label="Pfad"><Link href="/kompetenzen/katalog">Katalog</Link><span>{AREA_LABEL[e.area]}</span><span>{e.code}</span></nav>
      <h1 className="text-2xl font-semibold">{e.name}</h1>
      <SkillTabs actor={actor} active="katalog" />
      <Feedback params={sp} />
      <section className="card">
        <p className="text-sm flex items-center gap-2 flex-wrap"><span className={e.status === "VALID" ? "status status-ok" : "status"}>{STATUS[e.status] ?? e.status}</span><span className="muted">{e.code} · {AREA_LABEL[e.area]}{e.group ? ` · ${e.group}` : ""} · {four ? "vier Stufen" : "Sprachniveau A1 bis C2"} · verwendet in {e.profiles} {e.profiles === 1 ? "Skillprofil" : "Skillprofilen"}{e.legacyRef ? ` · Nummer im alten Katalog: ${e.legacyRef}` : ""}</span></p>
        {e.description && <p className="text-sm mt-2">{e.description}</p>}
        {four && !e.anchors && <p className="muted text-xs mt-2">Die Stufenanker für diesen Eintrag werden derzeit erarbeitet. Bis dahin steht hier die allgemeine Bedeutung der Stufen.</p>}
        {four && (
          <div className="table-wrap mt-3"><table className="list text-sm"><tbody>
            {["1", "2", "3", "4"].map((l) => <tr key={l}><td style={{ width: 150 }}><strong>{l} · {LEVEL_NAME[l]}</strong></td><td>{e.anchors?.[l] || <span className="muted">{GENERAL[l]}</span>}</td></tr>)}
          </tbody></table></div>
        )}
      </section>
      {e.canEdit && (
        <section className="card">
          <h2 className="font-semibold mb-2">Eintrag bearbeiten</h2>
          <form action={skillsSaveEntryAction} className="space-y-2">
            <input type="hidden" name="id" value={e.id} />
            <label className="block text-sm">Name<input name="name" className="input" required minLength={2} maxLength={200} defaultValue={e.name} /></label>
            <label className="block text-sm">Gruppe<input name="group" className="input" maxLength={120} defaultValue={e.group ?? ""} /></label>
            <label className="block text-sm">Beschreibung<input name="description" className="input" maxLength={1000} defaultValue={e.description ?? ""} /></label>
            {four && ["1", "2", "3", "4"].map((l) => (
              <label key={l} className="block text-sm">Stufenanker {l} · {LEVEL_NAME[l]}<textarea name={`a${l}`} className="input" rows={2} maxLength={1000} defaultValue={e.anchors?.[l] ?? ""} placeholder="Ein Satz mit beobachtbarem Verhalten" /></label>
            ))}
            <label className="block text-sm">Status
              <select name="status" className="input" style={{ width: "auto", display: "block" }} defaultValue={e.status} disabled={e.status === "RETIRED"}>
                <option value="VALID">gültig</option><option value="DRAFT">Entwurf</option><option value="RETIRED">stillgelegt</option>
              </select>
            </label>
            <p className="muted text-xs">Nummer, Bereich und Skala lassen sich nicht ändern. Ein stillgelegter Eintrag bleibt an Personen und Profilen lesbar, lässt sich aber nicht neu verwenden und nicht wieder aktivieren.</p>
            <PendingButton className="btn btn-small" busy="Speichere …">Speichern</PendingButton>
          </form>
        </section>
      )}
    </div>
  );
}

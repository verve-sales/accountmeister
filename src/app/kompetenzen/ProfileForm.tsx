import { PendingButton } from "@/components/PendingButton";
import type { CatalogEntry } from "@/modules/skills/catalog";
import { AREAS, AREA_LABEL, levelsOf, levelText, type Area } from "@/modules/skills/levels";
import type { ProfileDetail } from "@/modules/skills/profiles";
import { skillsSaveProfileAction } from "../actions";

/** Formular für ein Skillprofil: Name, Beschreibung und je Katalogeintrag eine Zielstufe (leer = keine Anforderung). */
export function ProfileForm({ profile, entries }: { profile: ProfileDetail | null; entries: CatalogEntry[] }) {
  const current = new Map((profile?.requirements ?? []).map((r) => [r.entryId, r.level]));
  // gültige Einträge und solche, die das Profil schon trägt (auch wenn sie inzwischen stillgelegt sind)
  const usable = entries.filter((e) => e.status === "VALID" || current.has(e.id));
  return (
    <form action={skillsSaveProfileAction} className="space-y-3">
      {profile && <input type="hidden" name="id" value={profile.id} />}
      <label className="block text-sm">Name<input name="name" className="input" required minLength={2} maxLength={120} defaultValue={profile?.name ?? ""} /></label>
      <label className="block text-sm">Beschreibung<textarea name="description" className="input" rows={2} maxLength={2000} defaultValue={profile?.description ?? ""} /></label>
      {(AREAS as readonly Area[]).filter((a) => usable.some((e) => e.area === a)).map((a) => {
        const list = usable.filter((e) => e.area === a);
        const set = list.filter((e) => current.has(e.id)).length;
        return (
          <details key={a} open={set > 0}>
            <summary className="font-semibold cursor-pointer text-sm">{AREA_LABEL[a]} <span className="muted text-xs">({set} von {list.length})</span></summary>
            <div className="table-wrap mt-1"><table className="list text-sm"><tbody>
              {list.map((e) => (
                <tr key={e.id}>
                  <td><strong>{e.code}</strong> {e.name}{e.status !== "VALID" && <span className="chip" style={{ marginLeft: 6 }}>stillgelegt</span>}</td>
                  <td style={{ width: 190 }}>
                    <select name={`lvl:${e.id}`} className="input" style={{ padding: "2px 4px" }} defaultValue={current.get(e.id) ?? ""} aria-label={`Zielstufe ${e.code} ${e.name}`}>
                      <option value="">– keine –</option>
                      {levelsOf(e.scale).map((l) => <option key={l} value={l}>{levelText(l)}</option>)}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody></table></div>
          </details>
        );
      })}
      <details>
        <summary className="font-semibold cursor-pointer text-sm">Anforderungen als Liste einfügen</summary>
        <p className="muted text-xs mt-1">Je Zeile eine Nummer und eine Stufe, zum Beispiel „VK-0027 3“. Die Zeilen ergänzen oder überschreiben die Auswahl oben.</p>
        <textarea name="pasted" className="input" rows={5} style={{ fontFamily: "monospace", fontSize: 12 }} aria-label="Anforderungen als Liste" />
      </details>
      <PendingButton className="btn" busy="Speichere …">{profile ? "Änderungen speichern" : "Profil anlegen"}</PendingButton>
      {profile?.status === "VALID" && <p className="muted text-xs">Das Profil ist freigegeben. Ändern sich die Anforderungen, steigt die Version, und die Ziel-Skills der zugeordneten Personen gehen neu an die Academy.</p>}
    </form>
  );
}

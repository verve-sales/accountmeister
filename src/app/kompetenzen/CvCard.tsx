import Link from "next/link";
import { PendingButton } from "@/components/PendingButton";
import type { Actor } from "@/modules/identity/actor";
import { cvOverview } from "@/modules/skills/cvimport";
import { academyMembership } from "@/modules/skills/persons";
import { canPerson, selfInAccountmeister } from "@/modules/skills/policy";
import { skillsAcademyMembershipAction, skillsCvResetAction, skillsCvRevokeAction, skillsCvUploadAction } from "../actions";

const when = (d: Date) => d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Berlin" });
const STATUS: Record<string, string> = { PREVIEW: "Entwurf – noch nicht übernommen", APPLIED: "übernommen", SUPERSEDED: "durch einen neueren ersetzt", REVOKED: "zurückgenommen" };

/** e172: CV und Academy an einer Person – wer wann hochgeladen hat, Stand der Vorschläge, Stichworte, Teilnahme an der Academy. */
export async function CvCard({ actor, userId, self }: { actor: Actor; userId: string; self: boolean }) {
  const [o, m, canUpload] = await Promise.all([cvOverview(actor, userId), academyMembership(actor, userId), canPerson(actor, "person.cvUpload", userId)]);
  const total = o.open + o.accepted + o.rejected;
  const here = selfInAccountmeister();
  return (
    <section className="card space-y-3" id="cv">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">Erstbefüllung aus dem CV</h2>
        {self && o.open > 0 && here && <Link href="/kompetenzen/einschaetzung" className="btn btn-small">{o.open} {o.open === 1 ? "Vorschlag" : "Vorschläge"} ansehen</Link>}
      </div>
      <p className="muted text-xs" style={{ maxWidth: "52rem" }}>
        {self ? "Deine Teamleitung oder die Geschäftsführung kann deinen CV hochladen. Daraus entstehen Vorschläge – zur Einschätzung werden sie erst, wenn du sie übernimmst." : "Aus der CV-Datei entstehen Vorschläge, höchstens auf Stufe 2 (Sprachen mit dem Niveau aus dem CV). Über jeden entscheidet die Person selbst; die Datei wird nicht aufbewahrt."}
      </p>
      {total > 0 && (
        <p className="flex flex-wrap gap-2 text-sm">
          <span className="chip"><strong>{o.open}</strong> offen</span>
          <span className="chip"><strong>{o.accepted}</strong> übernommen</span>
          <span className="chip"><strong>{o.rejected}</strong> verworfen</span>
        </p>
      )}
      {o.uploads.length > 0 ? (
        <div className="table-wrap"><table className="list text-sm">
          <thead><tr><th>Datei</th><th>Hochgeladen</th><th>Von</th><th>Stand</th><th></th></tr></thead>
          <tbody>{o.uploads.map((u) => (
            <tr key={u.id}>
              <td>{u.fileName}{u.viaAi && <span className="muted text-xs"> · mit KI-Dienst gelesen</span>}</td><td>{when(u.at)}</td><td>{u.by}</td><td>{STATUS[u.status] ?? u.status}</td>
              <td style={{ textAlign: "right" }}>
                {u.status === "PREVIEW" && canUpload && <Link href={`/kompetenzen/cv/${u.id}`} className="btn btn-secondary btn-small">Vorschau öffnen</Link>}
                {u.status === "APPLIED" && canUpload && (
                  <form action={skillsCvRevokeAction} data-inline><input type="hidden" name="userId" value={userId} /><input type="hidden" name="uploadId" value={u.id} /><PendingButton className="btn btn-secondary btn-small" busy="Nehme zurück …">Zurücknehmen</PendingButton></form>
                )}
              </td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : <p className="empty">Noch kein CV hochgeladen.</p>}
      {o.keywords.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm">{o.keywords.length} {o.keywords.length === 1 ? "Stichwort" : "Stichworte"} aus dem CV ohne Katalogeintrag</summary>
          <p className="muted text-xs" style={{ margin: ".4rem 0" }}>Ohne Stufe; sie gehen nicht an die Academy. Sichtbar für die Person, ihre Teamleitung und die Geschäftsführung.</p>
          <p className="flex flex-wrap gap-2 text-sm">{o.keywords.map((k) => <span key={k} className="chip">{k}</span>)}</p>
        </details>
      )}
      {canUpload && (
        <form action={skillsCvUploadAction} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="userId" value={userId} />
          <label className="text-sm">CV-Datei (JSON, höchstens 1 MB – jede Form; der KI-Dienst liest mit, wenn er eingeschaltet ist)<br /><input type="file" name="file" accept=".json,application/json" required className="input" /></label>
          <PendingButton className="btn btn-small" busy="Prüfe …">Hochladen und Vorschau zeigen</PendingButton>
        </form>
      )}
      {m.canEdit && o.uploads.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer muted">Falsche Datei übernommen?</summary>
          <form action={skillsCvResetAction} className="flex flex-wrap items-center gap-3" style={{ marginTop: ".4rem" }}>
            <input type="hidden" name="userId" value={userId} />
            <label className="flex items-center gap-2"><input type="checkbox" name="sure" required /> Uploads, Begriffe und alle Vorschläge dieser Person entfernen (auch entschiedene); die CV-Kennung wird frei</label>
            <PendingButton className="btn btn-secondary btn-small" busy="Entferne …">Alles aus dem CV entfernen</PendingButton>
          </form>
          <p className="muted text-xs">Abgegebene Selbsteinschätzungen und Praxisbestätigungen bleiben.</p>
        </details>
      )}
      <div className="text-sm" style={{ borderTop: "1px solid var(--border)", paddingTop: ".7rem" }}>
        <div style={{ marginBottom: ".3rem" }}><strong>Datenschutzinformation:</strong> {m.privacyAckAt ? `bestätigt am ${when(m.privacyAckAt)}` : <span style={{ color: "var(--warn)" }}>noch nicht bestätigt – {self ? "du wirst" : "die Person wird"} erst danach an die Academy gemeldet</span>}</div>
        <strong>Academy:</strong> {m.participant ? `nimmt teil · Rolle ${m.role === "author" ? "Autor:in" : "Lernende:r"}` : "nimmt nicht teil"}
        {m.canEdit && (
          <form action={skillsAcademyMembershipAction} className="flex flex-wrap items-center gap-3" style={{ marginTop: ".4rem" }}>
            <input type="hidden" name="userId" value={userId} />
            <label className="flex items-center gap-2"><input type="checkbox" name="participant" defaultChecked={m.participant} /> nimmt an der Academy teil</label>
            <label className="flex items-center gap-2">Rolle <select name="role" className="input" style={{ width: "auto" }} defaultValue={m.role}><option value="learner">Lernende:r</option><option value="author">Autor:in</option></select></label>
            <PendingButton className="btn btn-secondary btn-small" busy="Speichere …">Speichern</PendingButton>
          </form>
        )}
      </div>
    </section>
  );
}

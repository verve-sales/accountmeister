import Link from "next/link";
import { redirect } from "next/navigation";
import { CreditsCard, CreditsEmpty } from "@/components/CreditsCard";
import { Illustration } from "@/components/Illustration";
import { Feedback } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { getCurrentActor } from "@/modules/identity/session";
import { hasRole } from "@/modules/identity/actor";
import { canReview, MAX_MEMBERS, myPitchMembers, myPitches, pitchCandidates, pitchStatusLabel, sharedPitches, sponsorNames, SPONSOR_MAX_CREDITS, type PitchStatus } from "@/modules/credits/pitches";
import { myCredits, myPreviousCredits } from "@/modules/teamlead/revenue";
import { creditPitchSaveAction, creditPitchStepAction } from "../actions";

export const metadata = { title: "Credits & Pitches" };

const n1 = (n: number | null | undefined) => (n == null ? "–" : n.toLocaleString("de-DE", { maximumFractionDigits: 1 }));
const day = (iso: string) => iso.split("-").reverse().join(".");
/** Der Weg eines Pitches – als Leiste an jedem Pitch und über dem Formular */
const FLOW: PitchStatus[] = ["ENTWURF", "EINGEREICHT", "FREIGEGEBEN", "ANGELEGT", "FERTIG", "ABGENOMMEN"];
const FLOW_LABEL: Record<string, string> = { ENTWURF: "Entwurf", EINGEREICHT: "Eingereicht", FREIGEGEBEN: "Freigegeben", ANGELEGT: "Läuft", FERTIG: "Fertig gemeldet", ABGENOMMEN: "Abgenommen" };
const tone: Record<PitchStatus, string> = { ENTWURF: "status-quiet", EINGEREICHT: "status-warn", ZURUECK: "status-warn", ABGELEHNT: "status-quiet", ZURUECKGEZOGEN: "status-quiet", FREIGEGEBEN: "status-ok", ANGELEGT: "status-ok", FERTIG: "status-warn", ABGENOMMEN: "status-ok" };

/** e184: Eigene Credits und eigene Pitches für interne Credit-Projekte. Jede Person sieht hier nur das Eigene. */
export default async function CreditsPage({ searchParams }: { searchParams: Promise<{ fehler?: string; ok?: string; erledigt?: string; pitch?: string; neu?: string }> }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const today = new Date().toISOString().slice(0, 10);
  const [pitches, credits, prev, review] = await Promise.all([myPitches(actor), myCredits(actor, today).catch(() => null), myPreviousCredits(actor, today).catch(() => null), canReview(actor)]);
  // e185: die Geschäftsführung sieht hier, wer Credit-Pate ist, und kommt mit einem Klick zum Festlegen
  const sponsors = hasRole(actor, "CEO") ? await sponsorNames(actor) : null;
  const editId = typeof sp.pitch === "string" ? sp.pitch : "";
  const edit = pitches.find((p) => p.id === editId && ["ENTWURF", "EINGEREICHT", "ZURUECK"].includes(p.status)) ?? null;
  // e192: weitere Teilnehmer der eigenen Pitches, Pitches anderer, an denen ich beteiligt bin, und wen ich eintragen kann
  const [team, shared, candidates] = await Promise.all([myPitchMembers(actor, pitches.map((p) => p.id)), sharedPitches(actor), pitchCandidates(actor)]);
  const editTeam = edit ? team.filter((m) => m.pitchId === edit.id) : [];
  const memberRows = Math.min(MAX_MEMBERS, Math.max(editTeam.length + 3, 4));
  const year = Number(today.slice(0, 4));
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Credits &amp; Pitches</h1>
        <span className="ml-auto flex flex-wrap gap-2">
          {review && <Link href="/credits/pruefen" className="btn btn-secondary btn-small">Pitches prüfen</Link>}
          <Link href="/credits?neu=1#formular" className="btn btn-small">Projekt pitchen</Link>
        </span>
      </div>
      <p className="page-lead">Deine Credits und deine Pitches für interne Projekte. Ein Credit ist ein Tag (8 Stunden). Interne Projekte zählen ab {2027} nur mit Pitch und erst nach der Abnahme. Projekte laufen längstens bis zum 31.12.; was länger dauert, pitchst du im Januar neu.</p>
      <Feedback params={sp} />
      {sponsors && (
        <div className="callout" data-tone={sponsors.length ? undefined : "warn"}><div>
          <strong>Credit-Pate:</strong> {sponsors.length ? sponsors.join(", ") : "noch niemand festgelegt – bis dahin entscheidest nur du über Pitches."}{" "}
          <Link href="/verwaltung" className="link">{sponsors.length ? "Ändern unter Einrichtung › Verwaltung › Zugänge und Rollen" : "Jetzt festlegen: Einrichtung › Verwaltung › Zugänge und Rollen, Rolle „Credit-Pate“"}</Link>
        </div></div>
      )}
      {credits ? <CreditsCard c={credits} /> : <CreditsEmpty year={today.slice(0, 4)} />}
      {prev && <CreditsCard c={prev} previous />}

      <details className="card" id="formular" open={!!edit || sp.neu === "1" || pitches.length === 0}>
        <summary className="flex items-center gap-3" style={{ cursor: "pointer" }}>
          <Illustration name="pitch" size={44} />
          <span><strong className="font-semibold">{edit ? `Pitch ändern: ${edit.title}` : "Neues internes Projekt pitchen"}</strong><span className="muted text-sm" style={{ display: "block" }}>Sechs Angaben, etwa fünf Minuten. Du kannst als Entwurf speichern und später einreichen.</span></span>
        </summary>
        <ol className="steps mt-3" aria-label="Ablauf eines Pitches">{FLOW.map((f, i) => <li key={f}><b>{i + 1}</b>{FLOW_LABEL[f]}</li>)}</ol>
        <p className="muted text-sm mb-3 mt-2">Du stellst das Projekt in einem Termin vor, den ihr selbst abstimmt – der Accountmeister erinnert daran, stellt aber nichts in die Kalender. Bis {SPONSOR_MAX_CREDITS} Credits je Person gibt der Credit-Pate frei, darüber die Geschäftsführung. Deine Teamleitung sieht den eingereichten Pitch.</p>
        <form action={creditPitchSaveAction} className="grid sm:grid-cols-2 gap-3">
          {edit && <input type="hidden" name="id" value={edit.id} />}
          <div className="sm:col-span-2"><label className="label" htmlFor="pt">Name des Projekts</label><input id="pt" name="title" className="input" required maxLength={120} defaultValue={edit?.title ?? ""} placeholder="z. B. Vorlagenbibliothek für den Projektstart" /><p className="muted text-xs">Wird zum Projektnamen in Moco: „[Credit] Name“.</p></div>
          <div className="sm:col-span-2"><label className="label" htmlFor="pd">Beschreibung</label><textarea id="pd" name="description" className="input" rows={4} required maxLength={4000} defaultValue={edit?.description ?? ""} placeholder="Was genau entsteht? Für wen? In zwei, drei Sätzen." /></div>
          <div className="sm:col-span-2"><label className="label" htmlFor="pb">Wo entsteht der Mehrwert?</label><textarea id="pb" name="benefit" className="input" rows={3} required maxLength={4000} defaultValue={edit?.benefit ?? ""} placeholder="z. B. Neue Projekte starten schneller, Angebote werden besser, wir gewinnen ein neues Thema." /></div>
          <div><label className="label" htmlFor="pe">Dein Aufwand in Tagen (= deine beantragten Credits)</label><input id="pe" name="effortDays" type="number" className="input" required min={0.5} max={250} step={0.5} defaultValue={edit?.effortDays ?? ""} placeholder="z. B. 3" /><p className="muted text-xs">Bis {SPONSOR_MAX_CREDITS} Tage je Person entscheidet der Credit-Pate, darüber die Geschäftsführung.</p></div>
          <div><label className="label" htmlFor="pp">Geplant fertig bis</label><input id="pp" name="plannedDone" type="date" className="input" required min={today} max={`${year + 1}-12-31`} defaultValue={edit?.plannedDone ?? ""} /><p className="muted text-xs">Spätestens der 31.12. des Jahres, in dem das Projekt läuft.</p></div>
          <div className="sm:col-span-2"><label className="label" htmlFor="pc">Wie würdest du messen, dass das Thema / Projekt fertig ist?</label><textarea id="pc" name="doneCriteria" className="input" rows={3} required maxLength={4000} defaultValue={edit?.doneCriteria ?? ""} placeholder="z. B. Zwölf Vorlagen liegen im Wiki und sind im Team vorgestellt." /></div>
          <details className="sm:col-span-2" open={editTeam.length > 0}>
            <summary className="text-sm" style={{ cursor: "pointer" }}>Weitere Teilnehmer eintragen{editTeam.length ? ` (${editTeam.length})` : " (optional)"}</summary>
            <input type="hidden" name="membersForm" value="1" />
            <p className="muted text-xs mt-2 mb-2">Arbeitet ihr zu mehreren an dem Projekt, trägst du hier die anderen mit ihren Credits ein. Du selbst bist immer dabei (Feld „Dein Aufwand“). Jede Person bekommt in Moco ihr eigenes Budget und kann nur bis dahin buchen. Die Teilnehmer werden beim Einreichen benachrichtigt; zustimmen müssen sie nicht.</p>
            <div className="space-y-2">
              {Array.from({ length: memberRows }, (_, n) => { const m = editTeam[n]; return (
                <div key={n} className="flex flex-wrap gap-2 items-center">
                  <select name={`m_user_${n}`} className="select" style={{ minWidth: "16rem", flex: "1 1 16rem" }} defaultValue={m?.userId ?? ""} aria-label={`Teilnehmer ${n + 1}`}>
                    <option value="">– niemand –</option>
                    {candidates.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
                  </select>
                  <input name={`m_credits_${n}`} type="number" className="input" style={{ width: "8rem" }} min={0.5} max={250} step={0.5} defaultValue={m?.credits ?? ""} placeholder="Credits" aria-label={`Credits für Teilnehmer ${n + 1}`} />
                </div>
              ); })}
            </div>
            {memberRows < MAX_MEMBERS && <p className="muted text-xs mt-2">Mehr als {memberRows} weitere? Erst speichern – danach stehen wieder freie Zeilen bereit (höchstens {MAX_MEMBERS}).</p>}
          </details>
          <div className="sm:col-span-2 flex flex-wrap gap-2">
            <PendingButton className="btn btn-secondary btn-small" busy="Speichert …">{edit ? "Änderungen speichern" : "Als Entwurf speichern"}</PendingButton>
            {(!edit || edit.status !== "EINGEREICHT") && <button className="btn btn-small" type="submit" name="submit" value="1">Speichern und einreichen</button>}
            {edit && <Link href="/credits#pitches" className="btn btn-secondary btn-small">Abbrechen</Link>}
          </div>
        </form>
      </details>

      <section className="card" id="pitches">
        <h2 className="font-semibold mb-2">Meine Pitches</h2>
        {pitches.length === 0 ? <p className="empty">Noch kein Pitch. Mit „Projekt pitchen“ oben schlägst du ein internes Projekt vor.</p> : (
          <div className="space-y-3">
            {pitches.map((p) => {
              const st = p.status as PitchStatus;
              const mine = team.filter((m) => m.pitchId === p.id);
              const maxOne = Math.max(p.effortDays, ...mine.map((m) => m.credits));
              return (
                <details key={p.id} className="pitch-card" open={["ZURUECK", "ANGELEGT", "FREIGEGEBEN", "EINGEREICHT"].includes(st)}>
                  <summary className="flex flex-wrap items-baseline gap-2">
                    <strong>{p.title}</strong>
                    <span className={`status ${tone[st]}`}>{pitchStatusLabel[st]}</span>
                    {FLOW.includes(st) && (
                      <ol className="steps" aria-label="Ablauf" style={{ flexBasis: "100%" }}>
                        {FLOW.map((f, i) => <li key={f} data-done={FLOW.indexOf(st) > i || st === "ABGENOMMEN" || undefined} data-on={f === st && st !== "ABGENOMMEN" || undefined}><b>{FLOW.indexOf(st) > i || st === "ABGENOMMEN" ? "✓" : i + 1}</b>{FLOW_LABEL[f]}</li>)}
                      </ol>
                    )}
                    <span className="muted text-sm">{p.year} · beantragt {n1(p.effortDays)} {p.effortDays === 1 ? "Tag" : "Tage"}{p.approvedCredits != null ? ` · freigegeben ${n1(p.approvedCredits)} Credits` : ""}{p.acceptedCredits != null ? ` · zählen ${n1(p.acceptedCredits)}` : ""}{p.lockedAt ? " · in Moco gesperrt" : ""}</span>
                    {mine.length > 0 && <span className="muted text-sm" style={{ flexBasis: "100%" }}>Mit dabei: {mine.map((m) => `${m.name} (${m.approvedCredits != null ? (m.approvedCredits > 0 ? `${n1(m.approvedCredits)} freigegeben` : "nimmt nicht teil") : n1(m.credits)}${m.acceptedCredits != null ? `, zählen ${n1(m.acceptedCredits)}` : ""})`).join(", ")}</span>}
                  </summary>
                  {st === "EINGEREICHT" && <p className="text-sm mt-2"><strong>Als Nächstes bist du dran:</strong> Stimme einen Termin ab, in dem du das Projekt vorstellst. Eingereicht am {p.submittedAt ? p.submittedAt.toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" }) : "–"} · es entscheidet {maxOne <= SPONSOR_MAX_CREDITS ? `der Credit-Pate (bis 5 Credits${mine.length ? " je Person" : ""}) oder die Geschäftsführung` : `die Geschäftsführung (mehr als 5 Credits${mine.length ? " für eine Person" : ""})`} – beide sind benachrichtigt, deine Teamleitung liest mit.</p>}
                  {st === "ABGENOMMEN" && <div className="win-card mt-2" role="status"><Illustration name="geschafft" size={48} /><div><strong>Abgenommen – {n1(p.acceptedCredits)} {p.acceptedCredits === 1 ? "Credit zählt" : "Credits zählen"}.</strong><span>Sie stehen oben in deinem Stand, soweit die Tage gebucht sind.</span></div></div>}
                  {st === "FREIGEGEBEN" && <div className="win-card mt-2" role="status"><Illustration name="geschafft" size={48} /><div><strong>Freigegeben – {n1(p.approvedCredits)} Credits.</strong><span>Das Projekt wird jetzt in Moco angelegt; du bekommst eine Nachricht, sobald du buchen kannst.</span></div></div>}
                  {st === "ANGELEGT" && <p className="muted text-sm mt-2">Buche in Moco auf „[Credit] {p.title}“ – höchstens {n1(p.approvedCredits)} {p.approvedCredits === 1 ? "Tag" : "Tage"}. Bei 100 % wird das Projekt gesperrt; mehr Stunden zählen nicht. Die Credits zählen, sobald das Projekt abgenommen ist.</p>}
                  <details className="mt-2"><summary className="text-sm muted" style={{ cursor: "pointer" }}>Angaben des Pitches ansehen</summary>
                  <dl className="text-sm mt-2 space-y-2">
                    <div><dt className="muted">Beschreibung</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.description}</dd></div>
                    <div><dt className="muted">Wo entsteht der Mehrwert?</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.benefit}</dd></div>
                    <div><dt className="muted">Woran ist messbar, dass es fertig ist?</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.doneCriteria}</dd></div>
                    <div><dt className="muted">Geplant fertig bis</dt><dd>{day(p.plannedDone)}</dd></div>
                    {p.decisionNote && <div><dt className="muted">Rückmeldung zur Entscheidung</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.decisionNote}</dd></div>}
                    {p.doneNote && <div><dt className="muted">Dein Ergebnis</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.doneNote}</dd></div>}
                    {p.acceptNote && <div><dt className="muted">Rückmeldung zur Abnahme</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.acceptNote}</dd></div>}
                  </dl>
                  </details>
                  <div className="flex flex-wrap gap-2 mt-3 items-end">
                    {["ENTWURF", "EINGEREICHT", "ZURUECK"].includes(st) && <Link href={`/credits?pitch=${p.id}#formular`} className="btn btn-secondary btn-small">Ändern</Link>}
                    {["ENTWURF", "ZURUECK"].includes(st) && <form action={creditPitchStepAction} data-inline><input type="hidden" name="id" value={p.id} /><input type="hidden" name="what" value="submit" /><PendingButton className="btn btn-small" busy="…">Einreichen</PendingButton></form>}
                    {["ENTWURF", "EINGEREICHT", "ZURUECK", "FREIGEGEBEN"].includes(st) && <form action={creditPitchStepAction} data-inline><input type="hidden" name="id" value={p.id} /><input type="hidden" name="what" value="withdraw" /><button className="btn btn-secondary btn-small" type="submit">Zurückziehen</button></form>}
                  </div>
                  {st === "ANGELEGT" && (
                    <details className="mt-3">
                      <summary className="btn btn-small">Projekt fertig melden …</summary>
                      <form action={creditPitchStepAction} className="mt-3 space-y-2">
                        <input type="hidden" name="id" value={p.id} /><input type="hidden" name="what" value="done" />
                        <label className="label" htmlFor={`done-${p.id}`}>Was ist das Ergebnis, gemessen an deinem Kriterium?</label>
                        <textarea id={`done-${p.id}`} name="note" className="input" rows={3} required minLength={10} maxLength={4000} placeholder={`Dein Kriterium war: ${p.doneCriteria.slice(0, 120)}`} />
                        <PendingButton className="btn btn-small" busy="…">Fertig melden</PendingButton>
                      </form>
                    </details>
                  )}
                </details>
              );
            })}
          </div>
        )}
      </section>

      {shared.length > 0 && (
        <section className="card" id="beteiligt">
          <h2 className="font-semibold mb-1">Pitches, an denen ich beteiligt bin</h2>
          <p className="muted text-sm mb-2">Jemand anderes hat diese Projekte eingereicht und dich als Teilnehmer eingetragen. Ändern, zurückziehen und fertig melden macht die einreichende Person.</p>
          <div className="space-y-3">
            {shared.map(({ pitch: p, ownerName, mine: m }) => {
              const st = p.status as PitchStatus;
              return (
                <details key={p.id} className="pitch-card" open={["ANGELEGT", "FREIGEGEBEN", "EINGEREICHT"].includes(st)}>
                  <summary className="flex flex-wrap items-baseline gap-2">
                    <strong>{p.title}</strong>
                    <span className={`status ${tone[st]}`}>{pitchStatusLabel[st]}</span>
                    <span className="muted text-sm">eingereicht von {ownerName} · {p.year} · für dich beantragt {n1(m.credits)} {m.credits === 1 ? "Tag" : "Tage"}{m.approvedCredits != null ? ` · freigegeben ${n1(m.approvedCredits)} Credits` : ""}{m.acceptedCredits != null ? ` · zählen ${n1(m.acceptedCredits)}` : ""}{m.lockedAt ? " · in Moco gesperrt" : ""}</span>
                  </summary>
                  {st === "EINGEREICHT" && <p className="text-sm mt-2">{ownerName} stellt das Projekt vor; über die Freigabe entscheiden Credit-Pate oder Geschäftsführung. Du musst nichts tun.</p>}
                  {st === "FREIGEGEBEN" && <p className="text-sm mt-2">Freigegeben – das Projekt wird in Moco angelegt; du bekommst eine Nachricht, sobald du buchen kannst.</p>}
                  {st === "ANGELEGT" && <p className="muted text-sm mt-2">{m.mocoContractId ? <>Buche in Moco auf „[Credit] {p.title}“ – höchstens {n1(m.approvedCredits)} {m.approvedCredits === 1 ? "Tag" : "Tage"}. Bei 100 % wird das Projekt für dich gesperrt; mehr Stunden zählen nicht.</> : "Deine Zuordnung in Moco fehlt noch."} Die Credits zählen, sobald das Projekt abgenommen ist.</p>}
                  {st === "ABGENOMMEN" && <p className="text-sm mt-2"><strong>Abgenommen – {n1(m.acceptedCredits)} {m.acceptedCredits === 1 ? "Credit zählt" : "Credits zählen"} für dich.</strong> Sie stehen oben in deinem Stand, soweit die Tage gebucht sind.</p>}
                  <details className="mt-2"><summary className="text-sm muted" style={{ cursor: "pointer" }}>Angaben des Pitches ansehen</summary>
                    <dl className="text-sm mt-2 space-y-2">
                      <div><dt className="muted">Beschreibung</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.description}</dd></div>
                      <div><dt className="muted">Wo entsteht der Mehrwert?</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.benefit}</dd></div>
                      <div><dt className="muted">Woran ist messbar, dass es fertig ist?</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.doneCriteria}</dd></div>
                      <div><dt className="muted">Geplant fertig bis</dt><dd>{day(p.plannedDone)}</dd></div>
                    </dl>
                  </details>
                </details>
              );
            })}
          </div>
        </section>
      )}

    </div>
  );
}

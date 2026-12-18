import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { hasRole } from "@/modules/identity/actor";
import { getCurrentActor } from "@/modules/identity/session";
import { mocoWriteOn } from "@/modules/credits/moco";
import { acceptDeadline, canReview, pitchStatusLabel, reviewList, sponsorNames, SPONSOR_MAX_CREDITS, type PitchStatus } from "@/modules/credits/pitches";
import { creditPitchReviewAction } from "../../actions";

export const metadata = { title: "Credits – Pitches prüfen" };

const n1 = (n: number | null | undefined) => (n == null ? "–" : n.toLocaleString("de-DE", { maximumFractionDigits: 1 }));
const day = (iso: string) => iso.split("-").reverse().join(".");
const ORDER: PitchStatus[] = ["EINGEREICHT", "FERTIG", "FREIGEGEBEN", "ANGELEGT", "ZURUECK", "ABGENOMMEN", "ABGELEHNT", "ZURUECKGEZOGEN"];

/** e184: Eingereichte Pitches – Teamleitungen sehen die ihres Teams (lesend), der Credit-Pate und die Geschäftsführung alle und entscheiden. */
export default async function CreditReviewPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canReview(actor))) notFound();
  const { rows, role } = await reviewList(actor);
  const ceo = hasRole(actor, "CEO");
  const sponsors = ceo ? await sponsorNames(actor) : null;
  const write = mocoWriteOn();
  const today = new Date().toISOString().slice(0, 10);
  const sorted = [...rows].sort((a, b) => ORDER.indexOf(a.pitch.status as PitchStatus) - ORDER.indexOf(b.pitch.status as PitchStatus));
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Pitches prüfen</h1>
        <Link href="/credits" className="btn btn-secondary btn-small ml-auto">Meine Credits</Link>
      </div>
      <p className="page-lead">{role === "LEAD" ? "Die eingereichten Pitches deiner Teammitglieder – zum Lesen. Freigeben, in Moco anlegen und abnehmen dürfen der Credit-Pate und die Geschäftsführung." : role === "SPONSOR" ? `Alle eingereichten Pitches. Als Credit-Pate gibst du bis ${SPONSOR_MAX_CREDITS} Credits je Teilnehmer frei, legst das Projekt in Moco an und nimmst ab – darüber entscheidet die Geschäftsführung. Über deinen eigenen Pitch entscheidest du nicht.` : "Alle eingereichten Pitches. Die Geschäftsführung gibt unbegrenzt frei."} Entwürfe erscheinen hier nicht.</p>
      <Feedback params={sp} />
      {sponsors && (
        <div className="callout" id="pate" data-tone={sponsors.length ? undefined : "warn"}><div>
          <strong>Credit-Pate:</strong> {sponsors.length ? sponsors.join(", ") : "noch niemand festgelegt – bis dahin entscheidest nur du."} Der Pate gibt neben dir Pitches bis {SPONSOR_MAX_CREDITS} Credits je Teilnehmer frei, legt in Moco an und nimmt ab. Du vergibst die Rolle „Credit-Pate“ unter <Link href="/verwaltung" className="link">Einrichtung › Verwaltung › Zugänge und Rollen</Link> an eine Teamleitung.
        </div></div>
      )}
      {sorted.length === 0 && <section className="card"><p className="empty">Keine eingereichten Pitches.</p></section>}
      {sorted.map(({ pitch: p, name, members, mayDecide, yearApproved, yearPitches, deciderName }) => {
        const st = p.status as PitchStatus;
        // e192: weitere Teilnehmer; nach der Freigabe zählt nur, wer Credits bekommen hat
        const decided = p.approvedCredits != null;
        const team = members.filter((m) => !decided || (m.approvedCredits ?? 0) > 0);
        const sumReq = p.effortDays + members.reduce((s, m) => s + m.credits, 0);
        const sumApp = (p.approvedCredits ?? 0) + team.reduce((s, m) => s + (m.approvedCredits ?? 0), 0);
        return (
          <section key={p.id} id={`p-${p.id}`} className="card space-y-3">
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 className="font-semibold">{p.title}</h2>
              <span className={`status ${["EINGEREICHT", "FERTIG"].includes(st) ? "status-warn" : ["FREIGEGEBEN", "ANGELEGT", "ABGENOMMEN"].includes(st) ? "status-ok" : "status-quiet"}`}>{pitchStatusLabel[st]}</span>
              <span className="muted text-sm">{name}{members.length ? ` und ${members.length} weitere` : ""} · {p.year} · beantragt {n1(sumReq)} {sumReq === 1 ? "Tag" : "Tage"}{members.length ? " insgesamt" : ""}{p.approvedCredits != null ? ` · freigegeben ${n1(sumApp)}` : ""}{p.acceptedCredits != null ? ` · zählen ${n1(p.acceptedCredits + team.reduce((s, m) => s + (m.acceptedCredits ?? 0), 0))}` : ""}{deciderName ? ` · entschieden von ${deciderName}` : ""}{p.lockedAt ? " · in Moco gesperrt" : ""}</span>
            </div>
            <dl className="text-sm space-y-2">
              <div><dt className="muted">Beschreibung</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.description}</dd></div>
              <div><dt className="muted">Wo entsteht der Mehrwert?</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.benefit}</dd></div>
              <div><dt className="muted">Woran ist messbar, dass es fertig ist?</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.doneCriteria}</dd></div>
              <div><dt className="muted">Geplant fertig bis</dt><dd>{day(p.plannedDone)}</dd></div>
              {p.decisionNote && <div><dt className="muted">Rückmeldung zur Entscheidung</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.decisionNote}</dd></div>}
              {p.doneNote && <div><dt className="muted">Ergebnis laut {name}</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.doneNote}</dd></div>}
              {p.acceptNote && <div><dt className="muted">Rückmeldung zur Abnahme</dt><dd style={{ whiteSpace: "pre-wrap" }}>{p.acceptNote}</dd></div>}
            </dl>
            {members.length > 0 && (
              <div className="table-wrap"><table className="list text-sm" data-noview>
                <thead><tr><th>Teilnehmer</th><th style={{ textAlign: "right" }}>beantragt</th><th style={{ textAlign: "right" }}>freigegeben</th><th style={{ textAlign: "right" }}>zählen</th><th>Moco</th></tr></thead>
                <tbody>
                  <tr><td><strong>{name}</strong> <span className="muted">· reicht ein</span></td><td style={{ textAlign: "right" }}>{n1(p.effortDays)}</td><td style={{ textAlign: "right" }}>{p.approvedCredits != null ? n1(p.approvedCredits) : "–"}</td><td style={{ textAlign: "right" }}>{p.acceptedCredits != null ? n1(p.acceptedCredits) : "–"}</td><td className="muted">{p.lockedAt ? "gesperrt" : p.mocoContractId ? "buchbar" : "–"}</td></tr>
                  {members.map((m) => <tr key={m.id}><td>{m.name}</td><td style={{ textAlign: "right" }}>{n1(m.credits)}</td><td style={{ textAlign: "right" }}>{m.approvedCredits != null ? (m.approvedCredits > 0 ? n1(m.approvedCredits) : "nimmt nicht teil") : "–"}</td><td style={{ textAlign: "right" }}>{m.acceptedCredits != null ? n1(m.acceptedCredits) : "–"}</td><td className="muted">{m.lockedAt ? "gesperrt" : m.mocoContractId ? "buchbar" : "–"}</td></tr>)}
                </tbody>
              </table></div>
            )}
            <p className="muted text-xs">Freigegeben in {p.year} bisher (eingereicht und als Teilnehmer): {[{ n: name, c: yearApproved, k: yearPitches }, ...members.map((m) => ({ n: m.name, c: m.yearApproved, k: m.yearPitches }))].map((x) => `${x.n} ${n1(x.c)} Credits in ${x.k} ${x.k === 1 ? "Projekt" : "Projekten"}`).join(" · ")}.</p>

            {role !== "LEAD" && st === "EINGEREICHT" && !mayDecide && <p className="muted text-sm">Beantragt sind mehr als {SPONSOR_MAX_CREDITS} Credits{members.length ? " für eine Person" : ""} – über diesen Pitch entscheidet die Geschäftsführung.</p>}
            {role !== "LEAD" && st === "EINGEREICHT" && mayDecide && (
              <>
                <p className="muted text-sm">Bitte stimmt einen Termin ab, in dem {name} das Projekt vorstellt. Der Accountmeister stellt keinen Termin in die Kalender – er erinnert nur.</p>
                <form action={creditPitchReviewAction} className="grid sm:grid-cols-4 gap-2 items-end">
                  <input type="hidden" name="id" value={p.id} /><input type="hidden" name="seen" value={p.updatedAt.toISOString()} />
                  <div><label className="label" htmlFor={`cr-${p.id}`}>Freigegebene Credits{members.length ? ` – ${name}` : ""}</label><input id={`cr-${p.id}`} name="credits" type="number" className="input" min={0.5} max={ceo ? 250 : SPONSOR_MAX_CREDITS} step={0.5} defaultValue={p.effortDays} /></div>
                  {members.map((m) => <div key={m.id}><label className="label" htmlFor={`cr-${m.id}`}>{m.name}</label><input id={`cr-${m.id}`} name={`mc_${m.userId}`} type="number" className="input" required min={0} max={ceo ? 250 : SPONSOR_MAX_CREDITS} step={0.5} defaultValue={m.credits} title="0 = nimmt nicht teil" /></div>)}
                  <div className={members.length ? "sm:col-span-4" : "sm:col-span-3"}><label className="label" htmlFor={`no-${p.id}`}>Begründung (bei Rückgabe und Ablehnung Pflicht)</label><input id={`no-${p.id}`} name="note" className="input" maxLength={2000} /></div>
                  <div className="sm:col-span-4 flex flex-wrap gap-2 items-center">
                    <PendingButton className="btn btn-small" name="what" value="approve" busy="…">Freigeben</PendingButton>
                    <button className="btn btn-secondary btn-small" type="submit" name="what" value="return">Zur Überarbeitung zurück</button>
                    <button className="btn btn-secondary btn-small" type="submit" name="what" value="reject">Ablehnen</button>
                  </div>
                </form>
              </>
            )}
            {role !== "LEAD" && st === "FREIGEGEBEN" && (mayDecide ? (
              <form action={creditPitchReviewAction} className="flex flex-wrap gap-2 items-center">
                <input type="hidden" name="id" value={p.id} /><input type="hidden" name="what" value="moco" />
                {write && <PendingButton className="btn btn-small" busy="Legt an …">Projekt in Moco anlegen</PendingButton>}
                <span className="muted text-xs">{write ? `„[Credit] ${p.title}“, Kunde eigene Firma, 12,50 € je Stunde, Budget ${team.length ? `${[{ n: name, c: p.approvedCredits ?? 0 }, ...team.map((m) => ({ n: m.name, c: m.approvedCredits ?? 0 }))].map((x) => `${x.n} ${n1(x.c * 100)} €`).join(", ")}` : `${n1((p.approvedCredits ?? 0) * 100)} € für ${name}`}, Ende 31.12.${p.year}.` : "Das Schreiben nach Moco ist nicht eingeschaltet – das Projekt kann erst danach angelegt werden."}</span>
              </form>
            ) : <p className="muted text-sm">Mehr als {SPONSOR_MAX_CREDITS} Credits{members.length ? " für eine Person" : ""} – in Moco legt die Geschäftsführung an.</p>)}
            {role !== "LEAD" && (st === "FERTIG" || st === "ANGELEGT") && (mayDecide ? (
              <form action={creditPitchReviewAction} className="grid sm:grid-cols-4 gap-2 items-end">
                <input type="hidden" name="id" value={p.id} /><input type="hidden" name="what" value="accept" />
                <div><label className="label" htmlFor={`ac-${p.id}`}>Credits, die zählen{team.length ? ` – ${name}` : ""}</label><input id={`ac-${p.id}`} name="credits" type="number" className="input" required min={0} max={p.approvedCredits ?? 0} step={0.5} defaultValue={st === "FERTIG" ? p.approvedCredits ?? 0 : ""} /></div>
                {team.map((m) => <div key={m.id}><label className="label" htmlFor={`ac-${m.id}`}>{m.name}</label><input id={`ac-${m.id}`} name={`mc_${m.userId}`} type="number" className="input" required min={0} max={m.approvedCredits ?? 0} step={0.5} defaultValue={st === "FERTIG" ? m.approvedCredits ?? 0 : ""} /></div>)}
                <div className={team.length ? "sm:col-span-4" : "sm:col-span-3"}><label className="label" htmlFor={`an-${p.id}`}>Rückmeldung (bei Teilabnahme Pflicht)</label><input id={`an-${p.id}`} name="note" className="input" maxLength={2000} /></div>
                <div className="sm:col-span-4 flex flex-wrap gap-2 items-center">
                  <PendingButton className="btn btn-small" busy="…">{st === "FERTIG" ? "Abnehmen und beenden" : "Stand abnehmen und beenden"}</PendingButton>
                  <span className="muted text-xs">{st === "ANGELEGT" ? "Noch nicht fertig gemeldet – hier nimmst du den erreichten Stand ab (z. B. zum Jahresende). " : ""}Gezählt wird je Person höchstens, was sie gebucht hat. Danach ist das Projekt in Moco gesperrt. Abnahme für {p.year} bis {day(acceptDeadline(p.year))}{today > acceptDeadline(p.year) ? " – vorbei" : ""}.</span>
                </div>
              </form>
            ) : <p className="muted text-sm">Mehr als {SPONSOR_MAX_CREDITS} Credits{members.length ? " für eine Person" : ""} – die Geschäftsführung nimmt ab.</p>)}
          </section>
        );
      })}

    </div>
  );
}

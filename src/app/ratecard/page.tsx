import Link from "next/link";
import { EmptyState } from "@/components/EmptyState";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { canSeeRateCard, levelRoster, listRateCard } from "@/modules/ratecard/service";
import { hasRole } from "@/modules/identity/actor";
import { importRateCardAction, setUserRateLevelAction } from "../actions";

export const metadata = { title: "Ratecard" };

const eur = (n: number | null, digits = 2) => (n == null ? "–" : `${n.toLocaleString("de-DE", { minimumFractionDigits: digits, maximumFractionDigits: digits })} €`);

/**
 * e114: Ratecard – sichtbar für Sales Operations, Backoffice, Geschäftsführung und Teamleitungen. „Satz/h“ und „max.
 * Zielgehalt“ nur GF und Teamleitungen. Pflege der Tabelle und der Level von Teamleitungen: Geschäftsführung.
 */
export default async function RateCardPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canSeeRateCard(actor))) notFound();
  const card = await listRateCard(actor);
  const ceo = hasRole(actor, "CEO");
  const roster = ceo ? await levelRoster(actor) : [];
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Ratecard</h1>
      <p className="muted text-sm">Ratecard-Level der internen Beraterinnen und Berater. Das Level einer Person pflegt die Teamleitung für ihr Team (unter <Link href="/mein-team" className="link">Mein Team</Link>), Level von Teamleitungen die Geschäftsführung. Das eigene Level sieht und pflegt niemand selbst – ausgenommen die Geschäftsführung. Der Provisionsrechner rechnet mit dieser Tabelle (Stufe und Ratecard / Tag).</p>
      <Feedback params={sp} />

      <section className="card">
        {card.levels.length === 0 ? <EmptyState title="Noch keine Ratecard hinterlegt" steps={card.editable ? ["Unten unter „Ratecard aus Excel übernehmen“ die Excel-Datei hochladen oder die Tabelle einfügen.", "Die übernommenen Level oben prüfen.", "Danach je Person das Level setzen – hier oder unter „Mein Team“."] : undefined}>Die Ratecard ordnet jeder Person ein Level mit Tagessatz zu; Teamleitungen sehen sie für ihr eigenes Team.{card.editable ? "" : " Die Geschäftsführung hinterlegt sie."}</EmptyState> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Level</th>{card.details && <th style={{ textAlign: "right" }}>Satz / h</th>}<th>Stufe</th><th style={{ textAlign: "right" }}>Ratecard / Tag</th><th style={{ textAlign: "right" }}>Ratecard / h</th>{card.details && <th style={{ textAlign: "right" }}>max. Zielgehalt</th>}</tr></thead>
            <tbody>{card.levels.map((l) => (
              <tr key={l.code}><td><strong>{l.code}</strong></td>{card.details && <td style={{ textAlign: "right" }}>{eur(l.baseHourly, 0)}</td>}<td>{l.title}</td><td style={{ textAlign: "right" }}>{eur(l.dayRate)}</td><td style={{ textAlign: "right" }}>{eur(l.hourlyRate)}</td>{card.details && <td style={{ textAlign: "right" }}>{eur(l.maxSalary)}</td>}</tr>
            ))}</tbody>
          </table></div>
        )}
        {!card.details && card.levels.length > 0 && <p className="muted text-xs mt-2">Satz/h und Zielgehalt sehen Geschäftsführung und Teamleitungen.</p>}
      </section>

      {ceo && (
        <section className="card">
          <h2 className="font-semibold mb-2">Level je Person</h2>
          <p className="muted text-xs mb-2">Teamleitungen stehen oben – ihr Level pflegt nur die Geschäftsführung.</p>
          {roster.length === 0 ? <p className="empty">Keine Personen.</p> : (
            <div className="table-wrap"><table className="list text-sm"><tbody>
              {roster.map((r) => (
                <tr key={r.userId}>
                  <td><strong>{r.name}</strong>{r.lead && <span className="chip" style={{ marginLeft: 6 }}>Teamleitung</span>}</td>
                  <td>{r.level ? <>{r.level.code} · {r.level.title}</> : <span className="muted">kein Level</span>}</td>
                  <td>
                    <form action={setUserRateLevelAction} className="flex items-center gap-1" data-inline>
                      <input type="hidden" name="userId" value={r.userId} /><input type="hidden" name="back" value="/ratecard" />
                      <select name="level" className="input" style={{ width: "auto", minWidth: "7.5rem", padding: "2px 22px 2px 6px" }} defaultValue={r.level?.code ?? ""} aria-label={`Ratecard-Level ${r.name}`}>
                        <option value="">– kein –</option>
                        {card.levels.map((l) => <option key={l.code} value={l.code}>{l.code} · {l.title}</option>)}
                      </select>
                      <PendingButton className="btn btn-secondary btn-small" busy="…">Setzen</PendingButton>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody></table></div>
          )}
        </section>
      )}

      {card.editable && (
        <details className="card" open={card.levels.length === 0}>
          <summary className="font-semibold cursor-pointer">Ratecard aus Excel übernehmen</summary>
          <form action={importRateCardAction} className="space-y-2 mt-2">
            <p className="muted text-xs">Tabelle mit Kopfzeile kopieren und einfügen. Spalten: Berater-Level · Satz/h · Stufe · Ratecard (Tag) · Ratecard/h · max. Zielgehalt. Ersetzt die bisherige Tabelle; Level, die Personen zugeordnet sind, müssen weiter vorkommen.</p>
            <div><label className="label">Excel- oder CSV-Datei</label><input type="file" name="file" accept=".xlsx,.csv,.txt" /></div>
            <div><label className="label">… oder die Tabelle einfügen</label><textarea name="table" className="input" rows={6} style={{ fontFamily: "monospace", fontSize: 12 }} /></div>
            <PendingButton className="btn" busy="Übernehme …">Übernehmen</PendingButton>
          </form>
        </details>
      )}
    </div>
  );
}

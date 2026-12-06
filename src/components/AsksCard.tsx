import Link from "next/link";
import type { Actor } from "@/modules/identity/actor";
import { ensureWeeklyAsks, myAsks } from "@/modules/asks/service";
import { answerAskAction } from "@/app/actions";

/**
 * e90: „Fragen an dich“ auf dem Start – höchstens drei je Woche, jede mit Grund, ein Klick oder ein Satz.
 * Die Karte sagt offen, wer die Antworten und die Teilnahme sieht.
 */
export async function AsksCard({ actor }: { actor: Actor }) {
  await ensureWeeklyAsks(actor.workspaceId).catch((e) => console.error("Wochenfragen", (e as Error).message));
  const d = await myAsks(actor).catch(() => null);
  if (!d || d.total === 0) return null;
  if (d.open.length === 0) return <section className="wins" id="fragen" aria-label="Wochenfragen"><strong>Wochenfragen {d.label} beantwortet</strong><span>Danke – {d.total === 1 ? "deine Antwort fließt" : `deine ${d.total} Antworten fließen`} in die Vorschläge zur Kundenentwicklung ein.</span></section>;
  return (
    <section className="card asks" id="fragen" aria-label="Fragen an dich">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">{d.open.length === 1 ? "Eine Frage an dich" : `${d.open.length} Fragen an dich`} <span className="muted text-sm font-normal">· {d.label}{d.done ? ` · ${d.done} von ${d.total} beantwortet` : " · zwei Minuten"}</span></h2>
        <span className="muted text-xs ml-auto">Deine Antworten verbessern die Vorschläge der KI. Antworten und Teilnahme sieht die Geschäftsführung.</span>
      </div>
      <ul className="asks-list">
        {d.open.map((a) => (
          <li key={a.id}>
            <form action={answerAskAction} data-inline>
              <input type="hidden" name="askId" value={a.id} />
              <p className="font-medium">{a.question}</p>
              <p className="muted text-xs">{a.why.replace(/endet in \d+ Tagen/, "endet bald")} {a.link && <Link href={a.link}>ansehen</Link>}</p>
              <div className="asks-answer">
                {a.choices.length > 0
                  ? a.choices.map((c) => <button key={c} type="submit" name="answer" value={c} className="btn btn-secondary btn-small">{c}</button>)
                  : <><input name="answer" className="input" maxLength={1000} placeholder="Antwort in einem Satz" aria-label="Antwort" /><button type="submit" className="btn btn-small">Antworten</button></>}
                <button type="submit" name="skip" value="1" className="btn btn-quiet btn-small" formNoValidate>Weiß ich nicht</button>
              </div>
            </form>
          </li>
        ))}
      </ul>
    </section>
  );
}

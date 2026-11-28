import { undoActionDoneAction } from "@/app/actions";

/**
 * Rückmeldung nach einer Aktion. e81: Erfolg als sichtbarer Moment (Haken, ruhiges Grün); nach „Erledigt“ einer Aufgabe
 * mit „Rückgängig“ (15 Minuten).
 */
export function Feedback({ params }: { params: { fehler?: string; ok?: string; erledigt?: string } }) {
  if (params.fehler) return <p className="error mb-4" role="alert">{params.fehler}</p>;
  if (params.ok)
    return (
      <div className="success success-moment mb-4" role="status">
        <span className="success-check" aria-hidden="true">✓</span>
        <span className="grow">{params.ok}</span>
        {params.erledigt && /^[0-9a-f-]{36}$/i.test(params.erledigt) && (
          <form action={undoActionDoneAction}>
            <input type="hidden" name="actionId" value={params.erledigt} />
            <button type="submit" className="success-undo">Rückgängig</button>
          </form>
        )}
      </div>
    );
  return null;
}
export type SearchParams = Promise<{ fehler?: string; ok?: string; erledigt?: string }>;

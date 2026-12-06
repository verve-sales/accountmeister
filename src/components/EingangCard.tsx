import Link from "next/link";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { Status } from "@/components/Status";
import { fmtDate, opportunityStatusLabel, orgTypeLabel } from "@/lib/labels";
import { acceptSuggestionAction, assignIntakeSetupAction, discardIntakeCardsAction, moveIntakeCardAction, reassignIntakeAction, suggestionFeedbackAction } from "@/app/actions";
import { editableSetupOptions, eingangTypeLabel, renewalDefaultsFor } from "@/modules/eingang/service";
import { getCurrentActor } from "@/modules/identity/session";
import { cache } from "react";
import { PendingButton } from "./PendingButton";

/** je Seitenaufruf einmal: bearbeitbare Projekte für „Anderer Kunde“ */
const setupOptions = cache(async () => {
  const actor = await getCurrentActor();
  return actor ? editableSetupOptions(actor) : [];
});
/** Erste offene Karte je Eingang trägt die Zuordnung (einmal je Mail, nicht je Karte). */
const firstOfJob = cache(async (aiJobId: string) => {
  const r = await db.query.suggestions.findFirst({ where: and(eq(schema.suggestions.aiJobId, aiJobId), inArray(schema.suggestions.status, ["NEU", "GEPRUEFT", "ZURUECKGESTELLT"])), orderBy: asc(schema.suggestions.createdAt), columns: { id: true } });
  return r?.id ?? null;
});
import type { IntakeItem } from "@/modules/ai/schemas";

type Suggestion = typeof schema.suggestions.$inferSelect;
type Resolved = { opportunityId?: string | null; engagementId?: string | null; actionId?: string | null; questionId?: string | null; personId?: string | null; dueDate?: string };

const AMBER = "#b7791f";
const decisionRoleText: Record<string, string> = { BEDARFSTRAEGER: "Bedarfsträger", FACHLICHE_BEWERTUNG: "Fachliche Bewertung", BUDGETVERANTWORTUNG: "Budget", EINKAUF_VERTRAGSWEG: "Einkauf/Vertragsweg", ZUSAETZLICHE_FREIGABE: "Zusätzliche Freigabe", UNTERSTUETZER_SPONSOR: "Sponsor" };

/** Karte der Eingangs-Auswertung (Etappe 36): was erkannt wurde, worauf es sich bezieht, ein Klick zum Übernehmen. */
export async function EingangCard({ s, canDecide, back, routeLine }: { s: Suggestion; canDecide: boolean; back: string; routeLine?: boolean }) {
  const payload = (s.payload ?? null) as { item: IntakeItem; resolved: Resolved; route?: { reason: string; confident: boolean; byKey: boolean; domains: string[] } } | null;
  if (!payload) return null;
  const { item, resolved } = payload;
  const open = s.status === "NEU" || s.status === "GEPRUEFT" || s.status === "ZURUECKGESTELLT";
  // Zuordnung einmal je Eingang: an der ersten angezeigten Karte (vom Aufrufer bestimmt), sonst an der ältesten offenen
  const showRoute = !!s.aiJobId && !!s.sourceIds[0] && (routeLine ?? (await firstOfJob(s.aiJobId)) === s.id);
  const [opp, action, question, person, account] = await Promise.all([
    resolved.opportunityId ? db.query.opportunities.findFirst({ where: eq(schema.opportunities.id, resolved.opportunityId) }) : null,
    resolved.actionId ? db.query.actions.findFirst({ where: eq(schema.actions.id, resolved.actionId) }) : null,
    resolved.questionId ? db.query.openQuestions.findFirst({ where: eq(schema.openQuestions.id, resolved.questionId) }) : null,
    resolved.personId ? db.query.persons.findFirst({ where: eq(schema.persons.id, resolved.personId) }) : null,
    s.accountId ? db.query.accounts.findFirst({ where: eq(schema.accounts.id, s.accountId) }) : null,
  ]);
  const initiative = s.initiativeId ? await db.query.accountInitiatives.findFirst({ where: eq(schema.accountInitiatives.id, s.initiativeId), columns: { id: true, title: true, accountId: true } }) : null;
  const renewal = item.type === "VERLAENGERUNG" ? await renewalDefaultsFor(resolved.engagementId ?? null, item.newEnd) : null;
  const engagement = item.type === "STIMMUNG" && resolved.engagementId ? await db.query.engagements.findFirst({ where: eq(schema.engagements.id, resolved.engagementId) }) : null;
  const needsCustomer = !s.setupId && !["KUNDE", "EINSORTIERUNG"].includes(item.type) && !(s.accountId && ["PERSON", "INITIATIVE", "BESCHAFFUNG", "RISIKO", "HEBEL", "SOS", "TEAM", "VERLAENGERUNG", "STIMMUNG", "CHANCE_STATUS", "ERLEDIGT", "FREELANCER"].includes(item.type));
  const label = eingangTypeLabel[item.type] ?? item.type;
  const accept: Record<string, string> = {
    KUNDE: "Kunde + Projekt anlegen", EINSORTIERUNG: "Zuordnen", SETUP: "Projekt anlegen", PERSON: resolved.personId ? "Person ergänzen" : "Person übernehmen", CHANCE: "Chance anlegen", CHANCE_STATUS: "Stand übernehmen",
    VERLAENGERUNG: item.type === "VERLAENGERUNG" && item.decision === "ENDET" ? "Ende festhalten" : "Verlängerung übernehmen", ERLEDIGT: "Abhaken", STIMMUNG: "Als Check-in festhalten", FREELANCER: resolved.opportunityId ? "Als Kandidat:in eintragen" : "In den Pool", BESETZUNG: "Position anlegen", AKTION: "Aufgabe anlegen", FRAGE: "Frage anlegen", KONTAKT: "Aufgabe anlegen", SIGNAL: "Beobachtung anlegen", EINSATZ: "Einsatz nachtragen",
  };

  return (
    <li className="border rounded-md p-3" style={{ borderColor: "var(--border)", borderLeft: `4px solid ${["VERLAENGERUNG", "CHANCE_STATUS", "CHANCE", "KUNDE"].includes(item.type) ? AMBER : "var(--border)"}` }}>
      <div className="flex flex-wrap gap-2 items-baseline">
        <Status label={label} />
        <strong>{s.title}</strong>
        <span className="muted text-xs ml-auto">{account ? account.name : "Kunde offen"} · {s.trigger}</span>
      </div>
      <div className="text-sm mt-1 space-y-1">
        {item.type === "PERSON" && (
          <p>
            <strong>{item.displayName}</strong>
            {item.functionTitle ? ` – ${item.functionTitle}` : ""}
            {item.orgUnitName ? ` · ${item.orgUnitName}` : ""}
            {item.email ? <span className="muted"> · {item.email}</span> : null}
            {item.phone ? <span className="muted"> · {item.phone}</span> : null}
            {item.decisionRole ? <span> · Buying Center: {decisionRoleText[item.decisionRole] ?? item.decisionRole} <span className="muted">(Hypothese)</span></span> : null}
            {person ? <span className="muted"> · ergänzt die bekannte Person {person.displayName}</span> : null}
          </p>
        )}
        {renewal && item.type === "VERLAENGERUNG" && (
          <p>
            Einsatz <Link href={`/einsaetze/${renewal.engagementId}#verlaengerung`}>{renewal.title}</Link> · Ende heute <strong>{renewal.currentEnd ? fmtDate(renewal.currentEnd) : "offen"}</strong>
            {renewal.openStatus ? <span style={{ color: AMBER }}> · Verlängerung {renewal.openStatus === "ZU_KLAEREN" ? "zu klären" : "in Abstimmung"}</span> : null}
            {item.decision === "ENDET" ? <span style={{ color: "var(--danger)" }}> · laut Text: keine Verlängerung</span> : null}
            {item.conditionsNote ? ` · ${item.conditionsNote}` : ""}
          </p>
        )}
        {item.type === "CHANCE_STATUS" && opp && <p>Chance <Link href={`/chancen/${opp.id}`}>{opp.title}</Link>: {opportunityStatusLabel[opp.status] ?? opp.status} → <strong>{opportunityStatusLabel[item.status] ?? item.status}</strong>{item.reason ? <span className="muted"> · {item.reason}</span> : null}</p>}
        {item.type === "ERLEDIGT" && (action || question) && <p>{action ? <>Aufgabe „{action.title}“</> : <>Frage „{question!.question.slice(0, 160)}“</>} wird abgehakt{item.result ? <span className="muted"> · {item.result}</span> : null}</p>}
        {item.type === "STIMMUNG" && engagement && <p>Einsatz <Link href={`/einsaetze/${engagement.id}`}>{engagement.title}</Link> · {item.side === "KUNDE" ? "Kunde" : "Freelancer"}: <strong>{item.mood.toLowerCase()}</strong></p>}
        {!["PERSON", "VERLAENGERUNG", "CHANCE_STATUS", "ERLEDIGT", "STIMMUNG"].includes(item.type) && s.observation && s.observation !== s.evidenceQuote && <p>{s.observation}</p>}
        {resolved.dueDate ? <p>Frist: <strong>{fmtDate(resolved.dueDate)}</strong></p> : item.type === "AKTION" && item.dueHint ? <p>Frist laut Text: {item.dueHint}</p> : null}
        {opp && item.type !== "CHANCE_STATUS" ? <p className="muted">Wofür: <Link href={`/chancen/${opp.id}`}>{opp.title}</Link></p> : null}
        {initiative ? <p><span className="status">Initiative</span> <Link href={`/kunden/${initiative.accountId}/initiativen/${initiative.id}`}>{initiative.title}</Link></p> : null}
        <p className="muted">Beleg: „{s.evidenceQuote.length > 260 ? `${s.evidenceQuote.slice(0, 260)} …` : s.evidenceQuote}“</p>
      </div>
      {open && canDecide && showRoute && account && !s.setupId && (await setupOptions()).some((o) => o.accountId === account.id) && (
        <form action={assignIntakeSetupAction} className="text-sm mt-2 flex flex-wrap items-center gap-2 p-2" style={{ background: "var(--surface-2)", borderRadius: 6, borderLeft: `3px solid ${AMBER}` }}>
          <input type="hidden" name="suggestionId" value={s.id} />
          <input type="hidden" name="back" value={back} />
          <strong>Zu welchem Projekt bei {account.name} gehört diese Mail?</strong>
          <select name="setupId" className="select" required defaultValue="" aria-label="Projekt wählen" style={{ width: "16rem" }}>
            <option value="" disabled>Projekt wählen …</option>
            {(await setupOptions()).filter((o) => o.accountId === account.id).map((o) => <option key={o.id} value={o.id}>{o.setupName}</option>)}
          </select>
          <PendingButton className="btn btn-small" busy="Ordne zu …">Zuordnen</PendingButton>
          <span className="muted text-xs">gilt für alle Karten dieser Mail</span>
        </form>
      )}
      {open && canDecide && showRoute && (
        <div className="text-xs mt-2 flex flex-wrap items-center gap-2" style={{ color: payload.route && !payload.route.confident ? AMBER : undefined }}>
          <span className={payload.route?.confident ? "muted" : undefined}>
            {account ? <>Zugeordnet zu <strong>{account.name}</strong></> : "Kein Kunde erkannt"}
            {payload.route?.reason ? ` – ${payload.route.byKey ? "eindeutig über " : "erkannt über "}${payload.route.reason.replace(/^Kennung: /, "Kennung ")}` : ""}
            {payload.route && !payload.route.confident && account ? " (unsicher – bitte prüfen)" : ""}
          </span>
          <details>
            <summary style={{ cursor: "pointer" }}>{account ? "Anderer Kunde?" : "Kunde wählen"}</summary>
            <form action={reassignIntakeAction} className="flex flex-wrap gap-2 items-end mt-1">
              <input type="hidden" name="suggestionId" value={s.id} />
              <input type="hidden" name="back" value={back} />
              <select name="setupId" className="select" required defaultValue="" aria-label="Richtiger Kunde · Projekt" style={{ width: "18rem" }}>
                <option value="" disabled>Richtiger Kunde · Projekt …</option>
                {(await setupOptions()).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
              {payload.route?.domains?.length ? <label className="flex items-center gap-1"><input type="checkbox" name="learn" value="true" defaultChecked /> Mails von {payload.route.domains.join(", ")} künftig diesem Kunden zuordnen</label> : null}
              <PendingButton className="btn btn-secondary btn-small" busy="Wird neu ausgewertet …">Zuordnen und neu auswerten</PendingButton>
            </form>
          </details>
        </div>
      )}
      {canDecide && open && (
        <div className="mt-2 flex flex-wrap gap-4 items-end">
          {needsCustomer ? (
            <p className="text-sm" style={{ color: AMBER }}>{account ? "Erst oben das Projekt wählen – dann gehört diese Karte automatisch dazu." : "Erst die Karte „Neuer Kunde“ bzw. „Kunde zuordnen“ übernehmen – dann gehört diese Karte automatisch dazu."}</p>
          ) : (
            <form action={acceptSuggestionAction} className="flex flex-wrap gap-2 items-end text-sm">
              <input type="hidden" name="suggestionId" value={s.id} />
              <input type="hidden" name="version" value={s.version} />
              <input type="hidden" name="back" value={back} />
              {item.type === "KUNDE" && (
                <div>
                  <label className="label" htmlFor={`ot-${s.id}`}>Organisationstyp <span style={{ color: "var(--danger)" }}>*</span></label>
                  <select id={`ot-${s.id}`} name="orgType" className="select" required defaultValue={item.orgType && item.orgType !== "SONSTIGE" ? item.orgType : ""}>
                    <option value="" disabled>Bitte wählen …</option>
                    {schema.orgTypeEnum.enumValues.map((v) => <option key={v} value={v}>{orgTypeLabel[v] ?? v}</option>)}
                  </select>
                </div>
              )}
              {renewal && item.type === "VERLAENGERUNG" && item.decision !== "ENDET" && (
                <>
                  <div><label className="label" htmlFor={`ne-${s.id}`}>Neues Ende{renewal.fromText ? "" : " (nicht im Text – bitte prüfen)"}</label><input id={`ne-${s.id}`} type="date" name="newEnd" className="input" required defaultValue={renewal.newEnd} /></div>
                  <div><label className="label" htmlFor={`cf-${s.id}`}>Vertragsfolge</label><select id={`cf-${s.id}`} name="contractFollowUp" className="select" defaultValue="Nachtrag"><option>Nachtrag</option><option>Neue Bestellung</option><option>Rahmenabruf</option><option>Verlängerungsschreiben</option></select></div>
                </>
              )}
              <button className="btn btn-small" type="submit" title={item.type === "VERLAENGERUNG" ? "BD/Principal: bestätigt direkt (Einsatzende, Moco, offene Klärung erledigt). Sonst Anstoß an den BD." : undefined}>{accept[item.type] ?? "Übernehmen"}</button>
            </form>
          )}
          <form action={suggestionFeedbackAction} className="flex flex-wrap gap-1 items-end">
            <input type="hidden" name="suggestionId" value={s.id} />
            <input type="hidden" name="version" value={s.version} />
            <input type="hidden" name="back" value={back} />
            <button className="btn btn-secondary btn-small" name="status" value="ZURUECKGESTELLT">Später</button>
          </form>
          <form action={discardIntakeCardsAction} className="flex flex-wrap gap-1 items-end">
            <input type="hidden" name="suggestionId" value={s.id} />
            <input type="hidden" name="back" value={back} />
            <select name="reason" className="select" defaultValue="" aria-label="Grund (freiwillig)" title="Freiwillig – die KI lernt daraus für diesen Kunden" style={{ width: "9rem", fontSize: 12 }}>
              <option value="">ohne Grund</option>
              <option value="UNPASSEND">unwichtig</option>
              <option value="FALSCHE_ANNAHME">falsch verstanden</option>
              <option value="BEREITS_ERLEDIGT">schon bekannt</option>
            </select>
            <button className="btn btn-secondary btn-small" type="submit" title="Ohne Rückfrage">Verwerfen</button>
            {s.aiJobId && <button className="btn btn-secondary btn-small" type="submit" name="all" value="1" title="Alle offenen Karten aus dieser Mail verwerfen">Ganze Mail verwerfen</button>}
          </form>
          <details className="text-xs">
            <summary className="muted" style={{ cursor: "pointer" }}>Anderes Projekt / anderer Kunde</summary>
            <form action={moveIntakeCardAction} className="flex flex-wrap gap-1 items-center mt-1">
              <input type="hidden" name="suggestionId" value={s.id} />
              <input type="hidden" name="back" value={back} />
              <select name="setupId" className="select" required defaultValue="" aria-label="Richtiger Kunde · Projekt" style={{ width: "18rem" }}>
                <option value="" disabled>Richtiger Kunde · Projekt …</option>
                {(await setupOptions()).filter((o) => o.id !== s.setupId).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
              <PendingButton className="btn btn-secondary btn-small" busy="Verschiebe …">Nur diese Karte verschieben</PendingButton>
            </form>
          </details>
        </div>
      )}
    </li>
  );
}

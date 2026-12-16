import { notFound, redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { getCurrentActor } from "@/modules/identity/session";
import { exchangeNames, exchangeStatus } from "@/modules/skills/academy";
import { canArea } from "@/modules/skills/policy";
import { skillsExchangeAction, skillsRetryClarifiedAction } from "../../actions";
import { SkillTabs } from "../Tabs";

export const metadata = { title: "Kompetenzen – Austausch Academy" };

const when = (d: Date | null) => (d ? d.toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Berlin" }) : "noch nie");

/** e129: Stand des Austauschs mit der Academy – Zahlen, keine Inhalte. Geschäftsführung und Verwaltung. e183: Namen hinter den Sendungen nur für die Geschäftsführung. */
export default async function SkillExchangePage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canArea(actor, "exchange.run"))) notFound();
  const s = await exchangeStatus(actor);
  const on = s.mode !== "off";
  const names = (await canArea(actor, "exchange.names")) ? await exchangeNames(actor) : null;
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Austausch mit der Academy</h1>
      <SkillTabs actor={actor} active="austausch" />
      <Feedback params={sp} />
      <p className="page-lead">Der Accountmeister ruft die Academy auf und bietet selbst keine Schnittstelle an. Übertragen werden die Entra-Kennung, Nummern, Stufen, Daten und der Satz zum Anlass{s.personSync ? " sowie Name, dienstliche Mail und Academy-Rolle der teilnehmenden Personen" : " – solange der Personenabgleich ausgeschaltet ist, keine Namen und keine E-Mail-Adressen"}. Nie übertragen werden Teams, wer bestätigt hat, Inhalte der CVs, Ratecard-Level oder Gehälter.</p>
      <section className="card">
        <table className="list text-sm"><tbody>
          <tr><td>Austausch</td><td><strong>{on ? (s.mode === "fixture" ? "Testdaten" : "eingeschaltet") : "ausgeschaltet"}</strong>{s.configError && <div style={{ color: "var(--danger)" }}>Einstellung fehlerhaft, deshalb ausgeschaltet: {s.configError}. Der übrige Accountmeister läuft normal.</div>}{!on && !s.configError && <><span className="muted"> – einschalten kann die Betriebsverwaltung</span><details className="techdetails text-xs muted"><summary>Technik</summary>Servereinstellungen ACADEMY_MODE, ACADEMY_BASE_URL und ACADEMY_API_KEY.</details></>}</td></tr>
          <tr><td>Katalog</td><td>{s.catalogVersion ? `Stand ${s.catalogVersion}, übernommen ${when(s.catalogSyncedAt)}` : "noch nicht übernommen"}</td></tr>
          <tr><td>Personenabgleich</td><td><strong>{s.personSync ? "eingeschaltet" : "ausgeschaltet"}</strong> · {s.participants} von {s.persons} Personen können gemeldet werden<span className="muted"> – sie nehmen teil und haben die Datenschutzinformation bestätigt. Die Academy legt fehlende Konten an und hält Name, Mail und Rolle aktuell (Schalter ACADEMY_PERSON_SYNC, dazu ACADEMY_EMAIL_DOMAINS)</span></td></tr>
          <tr><td>Datenschutzinformation</td><td>{s.withoutAck} von {s.persons} Personen haben sie noch nicht bestätigt<span className="muted"> – sie werden erst danach an die Academy gemeldet</span></td></tr>
          <tr><td>Selbsteinschätzung</td><td><strong>{s.selfSource === "accountmeister" ? "im Accountmeister" : "in der Academy"}</strong><span className="muted"> – {s.selfSource === "accountmeister" ? "der Abruf nimmt nur noch Kursbelege an; Selbsteinschätzungen gehen an die Academy" : "bis zum Stichtag; vor dem Umschalten (ACADEMY_SELF_SOURCE) den Vollabgleich ohne Abweichung abwarten"}</span></td></tr>
          {s.clarification > 0 && <tr><td>Braucht Klärung</td><td style={{ color: "var(--danger)" }}>{s.clarification} {s.clarification === 1 ? "Person hat" : "Personen haben"} die Academy abgelehnt – das wird nicht von selbst wiederholt. Nach der Klärung mit dem Academy-Team: „Geklärte Fälle erneut senden“.</td></tr>}
          <tr><td>Selbsteinschätzungen und Kursbelege</td><td>zuletzt abgeholt: {when(s.assessmentsSyncedAt)}</td></tr>
          <tr><td>Ausstehende Sendungen</td><td>{s.pending}{s.failed ? ` (davon ${s.failed} nach einem Fehler)` : ""}</td></tr>
          <tr><td>Skillprofile</td><td><strong>{s.profileSync ? "werden geliefert" : "werden nicht geliefert"}</strong><span className="muted"> – {s.profileSync ? `zuletzt angekommen: ${when(s.profilesSentAt)}. Freigegebene Profile mit Name, Beschreibung und verlangten Stufen; gesendet wird nur nach einer Änderung` : "die Academy kennt nur die Profilnummern. Einschalten, sobald die Academy die Profile annehmen kann (Schalter ACADEMY_PROFILE_SYNC)"}</span></td></tr>
          <tr><td>Noch nie angemeldet</td><td>{s.withoutId} von {s.persons}<span className="muted"> – für sie ist der Austausch erst nach der ersten Anmeldung im Accountmeister möglich</span></td></tr>
          {s.lastError && <tr><td>Letzter Fehler</td><td>{s.lastError} <span className="muted">({when(s.lastErrorAt)})</span></td></tr>}
        </tbody></table>
      </section>
      {names && (
        <section className="card" id="sendungen">
          <h2 className="font-semibold mb-1">Wer hinter den Sendungen steht</h2>
          <p className="muted text-xs mb-2">Nur für die Geschäftsführung. Name, Art der Sendung und Grund – keine Stufen und keine Inhalte.</p>
          {names.pending.length === 0 ? <p className="empty">Keine ausstehenden Sendungen.</p> : (
            <div className="table-wrap"><table className="list text-sm">
              <thead><tr><th>Person</th><th>Sendung</th><th>wartet seit</th><th>Grund</th></tr></thead>
              <tbody>{names.pending.map((p, i) => <tr key={i}><td>{p.name}</td><td>{p.kind}</td><td>{when(p.since)}</td><td>{p.reason}</td></tr>)}</tbody>
            </table></div>
          )}
          {names.lastSent.length > 0 && (
            <details className="mt-3">
              <summary className="text-sm">Zuletzt angekommen ({names.lastSent.length} {names.lastSent.length === 1 ? "Person" : "Personen"})</summary>
              <div className="table-wrap"><table className="list text-sm">
                <thead><tr><th>Person</th><th>letzte Sendung angekommen</th></tr></thead>
                <tbody>{names.lastSent.map((p, i) => <tr key={i}><td>{p.name}</td><td>{when(p.at)}</td></tr>)}</tbody>
              </table></div>
            </details>
          )}
        </section>
      )}
      {on && (
        <section className="card">
          <h2 className="font-semibold mb-2">Jetzt ausführen</h2>
          <p className="muted text-xs mb-2">Der Austausch läuft einmal täglich von selbst; Ziel-Skills und Bestätigungen gehen sofort bei jeder Änderung hinaus.</p>
          <div className="flex gap-2 flex-wrap">
            {[["catalog", "Katalog abholen"], ["assessments", "Angaben abholen"], ["push", "Ausstehendes senden"], ["reconcile", "Vollabgleich der Selbsteinschätzungen"]].map(([what, label]) => (
              <form key={what} action={skillsExchangeAction} data-inline><input type="hidden" name="what" value={what} /><PendingButton className="btn btn-secondary btn-small" busy="Läuft …">{label}</PendingButton></form>
            ))}
            {s.clarification > 0 && <form action={skillsRetryClarifiedAction} data-inline><PendingButton className="btn btn-secondary btn-small" busy="…">Geklärte Fälle erneut senden</PendingButton></form>}
          </div>
        </section>
      )}
    </div>
  );
}

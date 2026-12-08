import Link from "next/link";
import { redirect } from "next/navigation";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { getCurrentActor } from "@/modules/identity/session";
import { isReadOnlyFor } from "@/modules/identity/actor";
import { listEngagements } from "@/modules/engagements/service";
import { approachLabel, approachValues } from "@/modules/engagements/contacts";
import { listRenewalCards, renewalStatusLabel } from "@/modules/engagements/care";
import { RenewalCards } from "@/components/Renewal";
import { Feedback } from "@/components/Feedback";
import { Segmented } from "@/components/ViewSwitch";
import { EmptyState } from "@/components/EmptyState";
import { fmtDate } from "@/lib/labels";
import { engagementContactsAction } from "@/app/actions";
import { einsatzKennzahlen } from "@/modules/kennzahlen/einsaetze";
import { KENNZAHL_LABEL, regel } from "@/modules/kennzahlen/regeln";

export const metadata = { title: "Verlängerungen" };

const WINDOWS = [{ key: "8w", label: "Ende in 8 Wochen", days: 56 }, { key: "16w", label: "in 16 Wochen", days: 112 }, { key: "alle", label: "alle laufenden", days: 100000 }] as const;
const CHANNEL: Record<string, string> = { DIREKT: "direkt", VERMITTLER: "über Vermittler", RAHMENVERTRAG: "Rahmenvertrag" };

/** Dringlichkeit in Stufen nach Restlaufzeit – nur solange die Verlängerung nicht entschieden ist. */
function stage(days: number | null, decided: boolean): { tone?: string; label: string } {
  if (days === null) return { label: "Ende offen" };
  const rest = days < 0 ? `seit ${-days} Tagen überschritten` : days === 0 ? "heute" : `noch ${days} ${days === 1 ? "Tag" : "Tage"}`;
  if (decided) return { tone: "ok", label: rest };
  return { tone: days <= 14 ? "bad" : days <= 28 ? "warn" : undefined, label: rest };
}

/**
 * e146 Verlängerungstafel: je auslaufendem Einsatz eine Zeile mit den Fragen „mit wem, wer bei uns, welcher Weg, bis wann“.
 * Reine Zusammenschau vorhandener Angaben (Einsatz, Vorgabe des Projekts, Kunde); Ansprechpartner und „wer spricht an“
 * lassen sich in der Zeile setzen – dieselbe Aktion wie am Einsatz. Einsatzseite und Vertragsbüro bleiben unverändert.
 */
export default async function VerlaengerungenPage({ searchParams }: { searchParams: Promise<{ fehler?: string; ok?: string; erledigt?: string; z?: string }> }) {
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const sp = await searchParams;
  const win = WINDOWS.find((w) => w.key === sp.z) ?? WINDOWS[0];
  const [{ items }, cards] = await Promise.all([listEngagements(actor, "laufend"), listRenewalCards(actor).catch(() => [])]);
  const toStart = cards.filter((c) => c.mode === "ANSTOSSEN");
  const toDecide = cards.filter((c) => c.mode === "ENTSCHEIDEN");
  const rows = items.filter((e) => e.daysToEnd !== null && e.daysToEnd <= win.days).sort((a, b) => (a.daysToEnd ?? 99999) - (b.daysToEnd ?? 99999));
  const accIds = [...new Set(rows.map((e) => e.accountId))];
  const [accounts, persons] = await Promise.all([
    accIds.length ? db.query.accounts.findMany({ where: inArray(schema.accounts.id, accIds), columns: { id: true, procurementChannel: true, intermediaryName: true, procurementNote: true } }) : [],
    accIds.length ? db.query.persons.findMany({ where: and(eq(schema.persons.workspaceId, actor.workspaceId), inArray(schema.persons.accountId, accIds)), columns: { id: true, accountId: true, displayName: true } }) : [],
  ]);
  const acc = new Map(accounts.map((a) => [a.id, a]));
  const back = `/einsaetze/verlaengerungen?z=${win.key}`;
  const today = new Date().toISOString().slice(0, 10);
  const kz = await einsatzKennzahlen(actor);
  const open = rows.filter((e) => !regel.verlaengerungEntschieden(e));
  const noContact = open.filter((e) => regel.ohneVerlaengerungsAnsprechpartner(e)).length;
  const noWay = open.filter((e) => !acc.get(e.accountId)?.procurementChannel).length;
  const urgent = rows.filter((e) => regel.endetOhneEntscheidung(e, 28)).length;
  return (
    <div className="space-y-6">
      <nav className="crumbs" aria-label="Pfad"><Link href="/einsaetze">Einsätze</Link><span>Verlängerungen</span></nav>
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Verlängerungen</h1>
        <span className="muted text-sm">Mit wem beim Kunden, wer bei uns, über welchen Weg, bis wann.</span>
      </div>
      <Feedback params={sp} />
      <div className="kpi-row">
        <a href="#anstossen" className={`kpi${toStart.length ? " kpi-warn" : ""}`}><div className="kpi-value">{kz.n.verlaengerungAnzustossen}</div><div className="kpi-label">{KENNZAHL_LABEL.verlaengerungAnzustossen}{kz.n.verlaengerungZuEntscheiden ? ` · ${kz.n.verlaengerungZuEntscheiden} zu entscheiden` : ""}</div></a>
        <div className={`kpi${urgent ? " kpi-warn" : ""}`}><div className="kpi-value">{urgent}</div><div className="kpi-label">ohne Entscheidung, Ende in 4 Wochen</div></div>
        <div className="kpi"><div className="kpi-value">{open.length}</div><div className="kpi-label">{win.key === "8w" ? KENNZAHL_LABEL.endetOhneEntscheidung : "ohne Entscheidung im gewählten Zeitraum"}</div></div>
        <div className="kpi"><div className="kpi-value">{noContact}</div><div className="kpi-label">davon ohne Ansprechpartner beim Kunden</div></div>
        <div className="kpi"><div className="kpi-value">{noWay}</div><div className="kpi-label">davon ohne Beschaffungsweg am Kunden</div></div>
      </div>
      {(toStart.length > 0 || toDecide.length > 0) && (
        <section className="card space-y-2" id="anstossen">
          <h2 className="font-semibold">Jetzt dran <span className="muted text-sm font-normal">– {toStart.length} anzustoßen{toDecide.length ? `, ${toDecide.length} zu entscheiden` : ""}</span></h2>
          <RenewalCards cards={[...toDecide, ...toStart]} back={`${back}#anstossen`} />
        </section>
      )}
      <Segmented label="Zeitraum" items={WINDOWS.map((w) => ({ href: `/einsaetze/verlaengerungen?z=${w.key}`, label: w.label, active: w.key === win.key }))} />
      <section className="card">
        {rows.length === 0 ? <EmptyState tone="done" title="Kein Einsatz läuft in diesem Zeitraum aus" action={{ href: "/einsaetze/verlaengerungen?z=alle", label: "Alle laufenden zeigen" }}>Sobald ein Einsatz in das Fenster rückt, steht er hier mit Ansprechpartner, Weg und Frist.</EmptyState> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Person · Kunde</th><th>Ende</th><th>Phase</th><th>Mit wem beim Kunden</th><th>Wer spricht an</th><th>Beschaffungsweg</th><th>Frist · nächster Termin</th><th>Unterlagen</th></tr></thead>
            <tbody>
              {rows.map((e) => {
                const decided = regel.verlaengerungEntschieden(e);
                const st = stage(e.daysToEnd, decided);
                const a = acc.get(e.accountId);
                const mine = persons.filter((p) => p.accountId === e.accountId).sort((x, y) => x.displayName.localeCompare(y.displayName, "de"));
                const editable = !isReadOnlyFor(actor, e.accountId);
                const next = e.pingDate ?? e.triggerDate;
                // e153: Farbe nur, wo es drängt – Ende in 4 Wochen ohne Entscheidung
                const due = regel.endetOhneEntscheidung(e, 28);
                return (
                  <tr key={e.id}>
                    <td><Link href={`/einsaetze/${e.id}#verlaengerung`} className="font-medium">{e.personName}</Link><div className="muted text-xs"><Link href={`/kunden/${e.accountId}`}>{e.accountName}</Link> · {e.title}</div><div className="muted text-xs">BD: {e.bdName}</div></td>
                    <td style={{ whiteSpace: "nowrap" }}>{e.endDate ? fmtDate(e.endDate) : "–"}<div><span className="status" data-tone={st.tone}>{st.label}</span></div></td>
                    <td>{e.renewalStatus === "MOEGLICH" && kz.ids.verlaengerungAnzustossen.includes(e.id) ? "möglich – jetzt wieder anzustoßen" : e.renewalStatus ? renewalStatusLabel[e.renewalStatus] ?? e.renewalStatus : <span className="muted">noch nicht begonnen</span>}{e.renewalTo ? <div className="muted text-xs">neues Ende {fmtDate(e.renewalTo)}</div> : null}</td>
                    <td>
                      <div>{e.contacts.renewal ? <>{e.contacts.renewal.name}<span className="muted text-xs"> · fachlich</span>{e.contacts.renewal.email ? <div className="text-xs"><a href={`mailto:${e.contacts.renewal.email}`}>{e.contacts.renewal.email}</a></div> : null}</> : <span style={due ? { color: "#8a5a00", fontWeight: 600 } : { color: "var(--muted)" }}>fachlich: fehlt</span>}</div>
                      <div>{e.contacts.order ? <>{e.contacts.order.name}<span className="muted text-xs"> · Bestellung</span></> : <span className="muted text-xs">Bestellung: offen</span>}</div>
                      {e.contacts.source === "SETUP" && <div className="muted text-xs">Vorgabe des Projekts</div>}
                      {editable && (
                        <details className="mt-1">
                          <summary className="text-xs cursor-pointer">{e.contacts.renewal ? "ändern" : "eintragen"}</summary>
                          <form action={engagementContactsAction.bind(null, e.id)} className="space-y-2 mt-2" style={{ minWidth: "15rem" }}>
                            <input type="hidden" name="back" value={back} />
                            <label className="block"><span className="block muted text-xs">fachlich über</span>
                              <select name="renewalContactPersonId" className="input" defaultValue={e.renewalContactPersonId ?? ""}><option value="">– Vorgabe des Projekts –</option>{mine.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}</select>
                            </label>
                            <input name="newRenewalName" className="input" placeholder="oder neue Person (Name)" aria-label="Neue Person fachlich" />
                            <label className="block"><span className="block muted text-xs">Bestellung/Vertrag über</span>
                              <select name="orderContactPersonId" className="input" defaultValue={e.orderContactPersonId ?? ""}><option value="">– Vorgabe des Projekts –</option>{mine.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}</select>
                            </label>
                            <input name="newOrderName" className="input" placeholder="oder neue Person (Name)" aria-label="Neue Person Bestellung" />
                            <label className="block"><span className="block muted text-xs">wer spricht an</span>
                              <select name="renewalApproach" className="input" defaultValue={e.renewalApproach ?? ""}><option value="">– Vorgabe des Projekts –</option>{approachValues.map((v) => <option key={v} value={v}>{approachLabel[v]}</option>)}</select>
                            </label>
                            <label className="flex items-center gap-2 text-xs"><input type="checkbox" name="asSetupDefault" value="on" /> als Vorgabe für alle Einsätze dieses Projekts</label>
                            <button className="btn btn-small" type="submit">Speichern</button>
                          </form>
                        </details>
                      )}
                    </td>
                    <td>{e.contacts.approach ? approachLabel[e.contacts.approach] : <span className="muted">offen</span>}</td>
                    <td>{a?.procurementChannel ? <>{CHANNEL[a.procurementChannel] ?? a.procurementChannel}{a.intermediaryName ? <div className="muted text-xs">{a.intermediaryName}</div> : null}</> : <Link href={`/kunden/${e.accountId}`} style={due ? { color: "#8a5a00" } : undefined}>am Kunden hinterlegen</Link>}{a?.procurementNote ? <div className="muted text-xs" style={{ maxWidth: "14rem" }}>{a.procurementNote}</div> : null}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{e.renewalDeadline ? <>Entscheidung bis {fmtDate(e.renewalDeadline)}</> : <span className="muted">keine Frist hinterlegt</span>}<div className="muted text-xs">{next ? (next < today && !decided && (!e.renewalStatus || ["ZU_KLAEREN", "MOEGLICH"].includes(e.renewalStatus)) ? <span style={{ color: "var(--danger)" }}>Anstoß war fällig am {fmtDate(next)}</span> : `nächster Termin ${fmtDate(next)}`) : e.nextCheckin ? `Check-in ${fmtDate(e.nextCheckin)}` : "kein Termin"}</div></td>
                    <td className="text-xs">{e.procurement.complete === true ? "vollständig" : e.procurementException ? "Ausnahme" : e.procurement.complete === false ? <Link href={`/einsaetze/${e.id}#vertraege`}>{e.procurement.required.filter((r) => r.ok).length}/{e.procurement.required.length} – ergänzen</Link> : <span className="muted">–</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        )}
      </section>
      <p className="muted text-xs">Ansprechpartner und „wer spricht an“ gelten je Einsatz; mit dem Haken werden sie zur Vorgabe des Projekts und damit für neue Einsätze übernommen. Der Beschaffungsweg steht am Kunden. Dies ist die eine Liste für Verlängerungen: Start, Sales-Ops-Sicht und Einsatzliste zählen dieselben Fälle und verweisen hierher.</p>
    </div>
  );
}

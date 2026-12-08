import Link from "next/link";
import { todayIso } from "@/modules/work/calendar";
import { Segmented } from "@/components/ViewSwitch";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { Feedback } from "@/components/Feedback";
import { Icon } from "@/components/Icon";
import { canUseOrderIntake, caseChoices, caseStatusLabel, channelLabel, listCases, reconcile } from "@/modules/o2o/service";
import { isoDe } from "@/lib/labels";
import { hideOrderSyncItemAction, offerWithoutDocumentAction, runOrderSyncAction, uploadOrderCaseAction } from "../actions";
import { canRunSync, lastSync, syncKindLabel } from "@/modules/o2o/sync";
import { fmtDateTime } from "@/lib/labels";
import { SystemDots } from "./SystemDots";

/**
 * Auftragseingang (e67): Angebot oder Bestellung hochladen – daraus entstehen Chance, Angebot, Auftrag und Einsatz.
 * Darunter die offenen Vorgänge mit dem, was noch fehlt, und dem Stand je System.
 */
export default async function AuftragseingangPage({ searchParams }: { searchParams: Promise<{ fehler?: string; ok?: string; ansicht?: string; neu?: string; kunde?: string; rolle?: string; fl?: string; person?: string; start?: string; ende?: string; satz?: string }> }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canUseOrderIntake(actor))) notFound();
  const filter = sp.ansicht === "alle" ? "alle" : sp.ansicht === "angebote" ? "angebote" : "offen";
  const [listed, choices, rec] = await Promise.all([listCases(actor, filter === "offen" ? "offen" : "alle"), caseChoices(actor), reconcile(actor)]);
  // e149: Angebots-Sicht – alle versendeten Angebote, die ältesten zuerst; ab 14 Tagen ohne Antwort „nachfassen“
  const nowIso = todayIso();
  const ageDays = (d: Date) => Math.max(0, Math.round((Date.parse(`${nowIso}T00:00:00Z`) - Date.parse(`${d.toISOString().slice(0, 10)}T00:00:00Z`)) / 86400000));
  const cases = filter === "angebote" ? listed.filter((c) => c.status === "ANGEBOT_VERSENDET").sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()) : listed;
  const pre = sp.neu === "angebot" ? sp : null;
  const preAccount = pre?.kunde ? choices.accounts.find((a) => a.id === pre.kunde) ?? null : null;
  const { mocoWriteOn } = await import("@/modules/o2o/moco");
  const mocoOn = mocoWriteOn();
  const brokers = choices.accounts.filter((a) => a.broker);
  const sync = await lastSync(actor.workspaceId);
  const mayRun = canRunSync(actor);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Angebot &amp; Bestellung</h1>
        <p className="muted text-sm mt-1">Ein Upload für alles: Die App liest Nummer, Kunde, Person, Zeitraum und Satz vor; du bestätigst, dann stehen Chance, Einsatz und Unterlagen.</p>
      </div>
      <Feedback params={sp} />

      <section className="card upload-card">
        <form action={uploadOrderCaseAction} encType="multipart/form-data" className="upload-drop">
          <Icon name="file" size={26} />
          <div className="grow">
            <label htmlFor="o2o-file" className="font-semibold">Angebot oder Bestellung hochladen</label>
            <p className="muted text-sm">PDF, Word, Excel, Text oder Mail (.eml) – die Dokumentart wird erkannt.</p>
            <input id="o2o-file" name="file" type="file" required accept=".pdf,.docx,.xlsx,.txt,.md,.eml,.csv" className="input mt-2" />
          </div>
          <button className="btn" type="submit">Hochladen und auslesen</button>
        </form>
        <details className="mt-4" id="ohne-dokument" open={!!pre}>
          <summary className="font-medium">Angebot ohne Dokument erfassen <span className="muted text-sm font-normal">– mündlich oder per kurzer Mail, beim Kunden oder beim Vermittler</span></summary>
          {pre && <p className="callout mt-3" role="note">Vorbelegt aus {preAccount ? preAccount.name : "der Chance bzw. dem Einsatz"} – bitte prüfen und ergänzen.</p>}
          <form action={offerWithoutDocumentAction} className="grid sm:grid-cols-3 gap-3 mt-3">
            <div>
              <label className="label" htmlFor="ow-channel">Weg</label>
              <select id="ow-channel" name="channel" className="input" defaultValue={preAccount && !preAccount.broker ? "DIREKT" : "VERMITTLER"}><option value="VERMITTLER">über Vermittler</option><option value="DIREKT">direkt beim Kunden</option></select>
            </div>
            <div>
              <label className="label" htmlFor="ow-partner">Vertragspartner (Vermittler bzw. Kunde)</label>
              <select id="ow-partner" name="partnerAccountId" className="input" defaultValue={preAccount?.id ?? ""}>
                <option value="">– neu eintragen –</option>
                <optgroup label="Vermittler">{brokers.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</optgroup>
                <optgroup label="Kunden">{choices.accounts.filter((a) => !a.broker).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</optgroup>
              </select>
              <input name="partnerNewName" className="input mt-1" placeholder="oder neuer Name" aria-label="Neuer Vertragspartner" />
            </div>
            <div>
              <label className="label" htmlFor="ow-person">Person</label>
              <select id="ow-person" name="freelancerId" className="input" defaultValue={pre?.fl ?? ""}>
                <option value="">– neu eintragen –</option>
                {choices.freelancers.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
              <input type="hidden" name="personKind" value="FREELANCER" />
              <input name="personNewName" className="input mt-1" placeholder="oder Name" aria-label="Name der Person" defaultValue={pre && !pre.fl ? pre.person ?? "" : ""} />
            </div>
            <div><label className="label" htmlFor="ow-role">Rolle</label><input id="ow-role" name="role" className="input" required placeholder="z. B. Testmanager" defaultValue={pre?.rolle ?? ""} /></div>
            <div><label className="label" htmlFor="ow-rate">Tagessatz (€)</label><input id="ow-rate" name="dailyRate" className="input" inputMode="decimal" defaultValue={pre?.satz ?? ""} /></div>
            <div><label className="label" htmlFor="ow-start">Start</label><input id="ow-start" name="startDate" type="date" className="input" defaultValue={pre?.start ?? ""} /></div>
            <div><label className="label" htmlFor="ow-end">Ende</label><input id="ow-end" name="endDate" type="date" className="input" defaultValue={pre?.ende ?? ""} /></div>
            <div><label className="label" htmlFor="ow-ref">Referenz des Vermittlers</label><input id="ow-ref" name="brokerRef" className="input" placeholder="z. B. Projektnummer" /></div>
            <div><label className="label" htmlFor="ow-hint">Endkunde (falls bekannt)</label><input id="ow-hint" name="endCustomerHint" className="input" placeholder="auch „Versicherer, Köln“" /></div>
            <div><label className="label" htmlFor="ow-bd">Verantwortlicher BD</label><select id="ow-bd" name="bdUserId" className="input" defaultValue=""><option value="">– wie beim Vertragspartner –</option>{choices.bds.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
            <div className="flex items-end sm:col-span-2"><button className="btn" type="submit">Angebot erfassen</button></div>
          </form>
        </details>
      </section>

      <section className="card">
        <div className="flex flex-wrap items-baseline gap-3 mb-2">
          <h2 className="font-semibold">Vorgänge ({cases.length})</h2>
          <Segmented label="Ansicht" className="ml-auto" items={[{ href: "/angebot-bestellung", label: "offen", active: filter === "offen" }, { href: "/angebot-bestellung?ansicht=angebote", label: "Angebote ohne Antwort", active: filter === "angebote" }, { href: "/angebot-bestellung?ansicht=alle", label: "alle", active: filter === "alle" }]} />
        </div>
        {cases.length === 0 ? (
          <p className="empty">{filter === "offen" ? "Nichts offen – jedes Angebot und jede Bestellung ist vollständig verarbeitet." : "Noch keine Vorgänge. Lade oben das erste Angebot oder die erste Bestellung hoch."}</p>
        ) : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Vorgang</th><th>Stand</th><th>Vertragspartner · Endkunde</th><th>Person · Rolle</th><th>Zeitraum</th><th>Nummern</th><th>Fehlt</th><th>Systeme</th></tr></thead>
            <tbody>
              {cases.map((c) => (
                <tr key={c.id}>
                  <td><Link href={`/angebot-bestellung/${c.id}`}><strong>{c.number}</strong></Link><div className="muted text-xs">{channelLabel[c.channel]}{c.isRenewal ? " · Verlängerung" : ""}</div></td>
                  <td><span className="status" data-tone={c.status === "ENTWURF" ? "warn" : c.status === "BEAUFTRAGT" ? "ok" : undefined}>{caseStatusLabel[c.status] ?? c.status}</span>{c.status === "ANGEBOT_VERSENDET" && <div className="text-xs" style={ageDays(c.createdAt) >= 14 ? { color: "#8a5a00", fontWeight: 600 } : { color: "var(--muted)" }}>seit {ageDays(c.createdAt)} {ageDays(c.createdAt) === 1 ? "Tag" : "Tagen"}{ageDays(c.createdAt) >= 14 ? " – nachfassen" : ""}</div>}</td>
                  <td>{c.partnerName ?? "–"}{c.channel === "VERMITTLER" && <div className="muted text-xs">→ {c.endCustomerName ?? c.endCustomerHint ?? "Endkunde offen"}</div>}</td>
                  <td>{c.personName ?? "–"}<div className="muted text-xs">{c.role ?? ""}</div></td>
                  <td style={{ whiteSpace: "nowrap" }}>{c.startDate ? isoDe(c.startDate) : "?"} – {c.endDate ? isoDe(c.endDate) : "?"}</td>
                  <td className="text-xs">{[c.offerNumber && `Angebot ${c.offerNumber}`, c.brokerRef && `Ref. ${c.brokerRef}`, c.orderNumber && `Bestellung ${c.orderNumber}`].filter(Boolean).join(" · ") || "–"}</td>
                  <td>{c.open.length ? c.open.map((o) => <span key={o} className="chip" data-tone="warn" style={{ marginRight: 4 }}>{o}</span>) : <span className="muted">–</span>}</td>
                  <td><SystemDots c={c} /></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
      {(rec.followUp.length > 0 || rec.withoutCase.length > 0 || (mocoOn && rec.notInMoco.length > 0) || mayRun || (sync && sync.items.length > 0)) && (
        <section className="card" id="abgleich">
          <div className="flex flex-wrap items-baseline gap-3 mb-2">
            <h2 className="font-semibold">Abgleich</h2>
            <span className="muted text-xs">{sync ? (sync.moco || sync.sharepoint ? `${[sync.moco && "Moco", sync.sharepoint && "SharePoint"].filter(Boolean).join(" und ")} zuletzt geprüft ${fmtDateTime(new Date(sync.at))} · täglich ab 6 Uhr` : "Moco und SharePoint sind nicht eingeschaltet – es gibt nichts abzugleichen.") : "Moco und SharePoint werden täglich ab 6 Uhr geprüft."}</span>
            {mayRun && <form action={runOrderSyncAction} className="ml-auto"><button className="btn btn-secondary btn-small" type="submit">Jetzt abgleichen</button></form>}
          </div>
          {sync?.error && <p className="text-sm mb-2" style={{ color: "#8a5a00" }}>Nicht erreichbar: {sync.error}</p>}
          {sync && sync.items.length > 0 && (
            <div className="mb-4">
              <div className="font-medium text-sm mb-1">Nicht synchron ({sync.items.length}) <span className="muted font-normal">– der Accountmeister überschreibt Moco und SharePoint nie; bitte prüfen, wo es stimmt</span></div>
              <div className="table-wrap"><table className="list text-sm">
                <thead><tr><th>Was</th><th>Vorgang</th><th>Abweichung</th><th data-nosort></th></tr></thead>
                <tbody>
                  {sync.items.map((i) => (
                    <tr key={i.key}>
                      <td style={{ whiteSpace: "nowrap" }}>{syncKindLabel[i.kind]}</td>
                      <td>{i.caseId ? <Link href={i.href}>{i.number}</Link> : <span>{i.number ?? "–"}</span>}<div className="muted text-xs">{i.label}</div></td>
                      <td>{i.detail}{i.external && <> · <a href={i.external} target="_blank" rel="noreferrer">öffnen</a></>}</td>
                      <td>{mayRun && <form action={hideOrderSyncItemAction}><input type="hidden" name="key" value={i.key} /><button className="btn btn-secondary btn-small" type="submit" title="Hinweis dauerhaft ausblenden">ausblenden</button></form>}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            </div>
          )}
          {sync && (sync.moco || sync.sharepoint) && sync.items.length === 0 && !sync.error && <p className="muted text-sm mb-3">{[sync.moco && "Moco", sync.sharepoint && "SharePoint"].filter(Boolean).join(" und ")} {sync.moco && sync.sharepoint ? "stimmen" : "stimmt"} mit den Vorgängen überein.</p>}
          <div className="grid md:grid-cols-3 gap-4 text-sm">
            {rec.followUp.length > 0 && (
              <div>
                <div className="font-medium mb-1">Angebote ohne Antwort ({rec.followUp.length})</div>
                <ul className="space-y-1">{rec.followUp.slice(0, 8).map((c) => <li key={c.id}><Link href={`/angebot-bestellung/${c.id}`}>{c.number}</Link> {c.label} <span className={c.expired ? "tone-warn" : "muted"}>· {c.days} Tage{c.expired ? " – absagen oder nachfassen" : " – nachfassen"}</span></li>)}</ul>
              </div>
            )}
            {mocoOn && rec.notInMoco.length > 0 && (
              <div>
                <div className="font-medium mb-1">Beauftragt, noch nicht in Moco ({rec.notInMoco.length})</div>
                <ul className="space-y-1">{rec.notInMoco.slice(0, 8).map((c) => <li key={c.id}><Link href={`/angebot-bestellung/${c.id}#moco`}>{c.number}</Link> {c.label}</li>)}</ul>
              </div>
            )}
            {rec.withoutCase.length > 0 && (
              <details>
                <summary className="font-medium">Altbestand: laufende Einsätze ohne Vorgang ({rec.withoutCase.length})</summary>
                <p className="muted text-xs mt-1">Altbestand oder von Hand erfasst. Die nächste Bestellung oder Verlängerung per Upload holt sie in das Verfahren.</p>
                <ul className="space-y-1 mt-1">{rec.withoutCase.slice(0, 30).map((e) => <li key={e.id}><Link href={`/einsaetze/${e.id}`}>{e.title}</Link> <span className="muted">· {e.accountName}</span></li>)}</ul>
              </details>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

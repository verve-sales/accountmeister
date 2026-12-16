import Link from "next/link";
import { EmptyState } from "@/components/EmptyState";
import { pl } from "@/lib/labels";
import { PendingButton } from "@/components/PendingButton";
import { redirect } from "next/navigation";
import { db, schema } from "@/db/client";
import { and, eq } from "drizzle-orm";
import { getCurrentActor } from "@/modules/identity/session";
import { listMySetups, listSetupsWithOpenAssignment } from "@/modules/setups/service";
import { getMyConnection, listSelectable } from "@/modules/integrations/service";
import { ignoredMailboxKeys, listMyImports } from "@/modules/imports/service";
import { getProviderStatus } from "@/modules/suggestions/service";
import { Feedback } from "@/components/Feedback";
import { mailInboxAddress, myMailInbox, WATCH_FOLDER_NAME } from "@/modules/mailin/service";
import { Status } from "@/components/Status";
import { accessClassLabel, fmtDate, fmtDateTime, importKindLabel, importStatusLabel } from "@/lib/labels";
import { confirmImportAction, decideMergeAction, discardImportAction, ignoreMailboxItemAction, importMailboxItemAction, importProtocolAction, reassignImportAction, reevaluateSourceAction, unignoreMailboxItemAction } from "../actions";

export default async function EingangPage({ searchParams }: { searchParams: Promise<{ fehler?: string; ok?: string; art?: string; q?: string; zeigen?: string }> }) {
  const params = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const [open, mySetups, imports, conn, ignored] = await Promise.all([listSetupsWithOpenAssignment(actor), listMySetups(actor), listMyImports(actor), getMyConnection(actor), ignoredMailboxKeys(actor)]);
  const ai = getProviderStatus();
  const kind = params.art === "TERMIN" ? "TERMIN" : params.art === "CHAT" ? "CHAT" : "MAIL";
  let selectable: Awaited<ReturnType<typeof listSelectable>>["items"] = [];
  let selectableError: string | null = null;
  if (conn.state.connected) {
    try {
      selectable = (await listSelectable(actor, kind, params.q)).items;
    } catch (e) {
      selectableError = e instanceof Error ? e.message : "Abruf fehlgeschlagen";
    }
  }
  const editableSetups = mySetups;
  // e179: Ignoriertes ist ausgeblendet; „ignorierte anzeigen“ zeigt genau diese, um sie zurückzuholen
  const showIgnored = params.zeigen === "ignorierte";
  const isIgnored = (it: { kind: string; externalId: string }) => ignored.has(`${it.kind}:${it.externalId}`);
  const ignoredHere = selectable.filter(isIgnored).length;
  const shown = selectable.filter((it) => isIgnored(it) === showIgnored);
  const listHref = (zeigen: boolean) => `/eingang?${new URLSearchParams({ ...(kind !== "MAIL" ? { art: kind } : {}), ...(params.q ? { q: params.q } : {}), ...(zeigen ? { zeigen: "ignorierte" } : {}) })}#postfach`;
  const inboxAddress = mailInboxAddress();
  const forwarded = await myMailInbox(actor.userId);
  const folderOn = !!(await db.query.integrationConnections.findFirst({ where: and(eq(schema.integrationConnections.userId, actor.userId), eq(schema.integrationConnections.watchFolder, true)), columns: { id: true } }));
  const pending = imports.filter((j) => j.status !== "BESTAETIGT" && j.status !== "VERWORFEN");

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Importe <span className="muted text-base font-normal">– Mails, Notizen und Protokolle auswerten lassen</span></h1>
      <Feedback params={params} />

      {(inboxAddress || folderOn || forwarded.length > 0) && (
        <section className="card space-y-2" id="weiterleiten">
          <h2 className="font-semibold">Mails automatisch auswerten</h2>
          {folderOn && <p className="text-sm">Verschiebe oder kopiere eine Mail in Outlook in deinen Ordner <strong>„{WATCH_FOLDER_NAME}“</strong> – nach ein bis zwei Minuten liegen die Vorschläge auf deiner <Link href="/start">Startseite</Link> zur Bestätigung.</p>}
          {inboxAddress && <p className="text-sm">{folderOn ? "Oder leite" : "Leite"} eine Mail an <a href={`mailto:${inboxAddress}`}><strong>{inboxAddress}</strong></a> weiter – ein Satz von dir über der Weiterleitung (z. B. „gehört zu Kunde X“) wird mit ausgewertet.</p>}
          {!folderOn && <p className="text-sm muted">Ordner statt Weiterleitung: unter <Link href="/einstellungen#ordner">Einstellungen → Mein Postfach</Link> den Ordner „{WATCH_FOLDER_NAME}“ einschalten.</p>}
          <p className="muted text-xs">Anhänge werden nicht übernommen, Bewerbungen nicht ausgewertet. Postfächer werden nur gelesen.</p>
          {forwarded.length > 0 && (
            <ul className="text-sm space-y-1">
              {forwarded.map((f) => (
                <li key={f.id}><span className="muted">{fmtDate(f.receivedAt)}</span> · {f.subject ?? "–"} · {f.status === "AUSGEWERTET" ? (f.cardCount ? `${f.cardCount} Vorschlag/Vorschläge` : `nichts abzuleiten${f.reason ? ` (${f.reason})` : ""}`) : <span style={{ color: "#b7791f" }}>{f.status === "FEHLER" ? "Fehler" : "nicht ausgewertet"}{f.reason ? `: ${f.reason}` : ""}</span>}</li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="card">
        <h2 className="font-semibold mb-2">Projekte mit offener BD-Zuordnung ({open.length})</h2>
        {open.length === 0 ? <EmptyState tone="done" title="Alle Projekte haben einen BD">Neue Projekte ohne zuständigen BD – etwa aus einem Import – erscheinen hier, bis jemand sie übernimmt.</EmptyState> : (
          <div className="table-wrap"><table className="list">
            <thead><tr><th>Projekt</th><th>Kunde</th><th>Angelegt</th></tr></thead>
            <tbody>{open.map(({ setup, account }) => <tr key={setup.id}><td><Link href={`/setups/${setup.id}`}>{setup.name}</Link></td><td><Link href={`/kunden/${account.id}`}>{account.name}</Link></td><td>{fmtDate(setup.createdAt)}</td></tr>)}</tbody>
          </table></div>
        )}
      </section>

      {/* Zu prüfende Importe */}
      <section className="card">
        <h2 className="font-semibold mb-2">Zu prüfende Importe ({pending.length})</h2>
        {pending.length === 0 ? <p className="empty">Keine offenen Importe.</p> : (
          <ul className="space-y-3">
            {pending.map((j) => (
              <li key={j.id} className="border rounded-md p-3" style={{ borderColor: "var(--border)" }}>
                <div className="flex flex-wrap gap-2 items-baseline">
                  <strong>{j.title}</strong>
                  <Status label={importKindLabel[j.kind] ?? j.kind} />
                  <Status label={importStatusLabel[j.status] ?? j.status} />
                  <span className="muted text-sm">→ {j.setupId ? <Link href={`/setups/${j.setupId}`}>{j.setupName}</Link> : "kein Projekt"} · Empfängerkreis {accessClassLabel[j.accessClass]} · {j.scopeSummary}</span>
                </div>
                {j.warnings.length > 0 && <ul className="text-sm mt-1 list-disc ml-5" style={{ color: "var(--warn)" }}>{j.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
                {j.error && <p className="text-sm error mt-1">{j.error}</p>}
                <p className="text-sm mt-1">{j.sourceId && <Link href={`/quellen/${j.sourceId}`}>Quelle ansehen</Link>}{j.setupId && <> · <Link href={`/setups/${j.setupId}`}>Vorschläge im Projekt prüfen</Link></>}</p>
                {j.mergeItems.filter((m) => m.status === "OFFEN").length > 0 && (
                  <div className="mt-2 text-sm">
                    <h3 className="font-medium">Unklare Personenzuordnung – bitte entscheiden (gleicher Name ist kein Identitätsbeweis)</h3>
                    <ul className="space-y-2 mt-1">
                      {j.mergeItems.filter((m) => m.status === "OFFEN").map((m) => (
                        <li key={m.id}>
                          <form action={decideMergeAction} className="flex flex-wrap gap-1 items-end">
                            <input type="hidden" name="itemId" value={m.id} />
                            <span className="grow min-w-40">{m.mentionedName}{m.mentionedEmail && <span className="muted"> ({m.mentionedEmail})</span>} · {pl(m.candidates.length, "Kandidat", "Kandidaten")}</span>
                            {m.candidates.length > 0 && (
                              <select name="personId" className="select" style={{ width: "16rem" }} defaultValue={m.candidates.length === 1 ? m.candidates[0]!.id : ""} aria-label="Person">
                                <option value="">– Person wählen –</option>
                                {m.candidates.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
                              </select>
                            )}
                            {m.candidates.length > 0 && <button className="btn btn-small" name="decision" value="ZUSAMMENGEFUEHRT">Ist diese Person</button>}
                            <button className="btn btn-secondary btn-small" name="decision" value="NEUE_PERSON">Neue Person anlegen</button>
                            <button className="btn btn-secondary btn-small" name="decision" value="IGNORIERT">Ignorieren</button>
                          </form>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {j.setupId ? (
                  <form action={confirmImportAction} className="mt-2">
                    <input type="hidden" name="importJobId" value={j.id} />
                    <input type="hidden" name="version" value={j.version} />
                    <button className="btn btn-small" type="submit">Import bestätigen</button>
                    <span className="muted text-sm ml-2">Bestätigt Quellenbezug und Prüfung; offene Vorschläge bleiben zur Entscheidung im Projekt.</span>
                  </form>
                ) : <p className="muted text-sm mt-2">{editableSetups.length ? "Noch keinem Projekt zugeordnet – bitte das Projekt wählen, dann lässt sich der Import bestätigen." : "Noch keinem Projekt zugeordnet, und du bearbeitest kein Projekt, dem er sich zuordnen ließe. Du kannst ihn verwerfen."}</p>}
                {/* e179: falsch zugeordnet? umhängen oder ganz verwerfen */}
                <div className="flex flex-wrap gap-x-6 gap-y-2 items-start mt-2 text-sm" style={{ borderTop: "1px solid var(--border)", paddingTop: ".5rem" }}>
                  {editableSetups.some((s) => s.id !== j.setupId) && (
                    <form action={reassignImportAction} className="flex flex-wrap gap-2 items-center" data-inline>
                      <input type="hidden" name="importJobId" value={j.id} />
                      <span>{j.setupId ? "Falsches Projekt?" : "Projekt:"}</span>
                      <select name="setupId" className="select" style={{ width: "20rem" }} required defaultValue="" aria-label={`Richtiges Projekt für ${j.title}`}>
                        <option value="" disabled>Richtiges Projekt wählen …</option>
                        {editableSetups.filter((s) => s.id !== j.setupId).map((s) => <option key={s.id} value={s.id}>{s.accountName} – {s.name}</option>)}
                      </select>
                      <PendingButton className="btn btn-secondary btn-small" busy="Wird umgehängt …">Umhängen</PendingButton>
                    </form>
                  )}
                  <details data-inline>
                    <summary className="cursor-pointer" style={{ color: "var(--danger, #b42318)" }}>Import verwerfen …</summary>
                    <form action={discardImportAction} className="flex flex-wrap gap-2 items-center mt-1">
                      <input type="hidden" name="importJobId" value={j.id} />
                      <label className="flex items-center gap-1"><input type="checkbox" name="sure" required /> Quelle und Vorschläge dieses Imports endgültig löschen</label>
                      <PendingButton className="btn btn-secondary btn-small" busy="Wird gelöscht …">Verwerfen</PendingButton>
                    </form>
                    <p className="muted text-xs mt-1" style={{ maxWidth: "44rem" }}>Gelöscht werden der importierte Text mit allen Fassungen und alle Vorschläge daraus, die noch nicht übernommen sind. Das geht nur, solange noch nichts aus dem Import übernommen oder weiterverwendet wurde.{j.kind === "MAIL" || j.kind === "TERMIN" || j.kind === "CHAT" ? " Das Objekt wird danach in deiner Postfach-Auswahl ignoriert." : ""}</p>
                  </details>
                </div>
              </li>
            ))}
          </ul>
        )}
        {imports.length > pending.length && <p className="muted text-sm mt-2">{imports.length - pending.length} bestätigte Importe im Protokoll.</p>}
      </section>

      {/* Protokoll importieren */}
      <section className="card">
        <h2 className="font-semibold mb-2">Gesprächsprotokoll importieren</h2>
        {editableSetups.length === 0 ? <p className="empty">Du bearbeitest kein Projekt; Import ist nicht möglich.</p> : (
          <form action={importProtocolAction} className="grid sm:grid-cols-2 gap-3" encType="multipart/form-data">
            <div><label className="label" htmlFor="impTitle">Titel</label><input id="impTitle" name="title" className="input" required minLength={3} placeholder="z. B. Protokoll Kundentermin 18.09." /></div>
            <div>
              <label className="label" htmlFor="impSetup">Zielprojekt</label>
              <select id="impSetup" name="setupId" className="select" required defaultValue=""><option value="" disabled>Bitte wählen …</option>{editableSetups.map((s) => <option key={s.id} value={s.id}>{s.accountName} – {s.name}</option>)}</select>
            </div>
            <div className="sm:col-span-2"><label className="label" htmlFor="impText">Protokolltext (einfügen) – oder Datei wählen</label><textarea id="impText" name="text" className="textarea" style={{ minHeight: "8rem" }} placeholder="Nur Text. HTML wird entfernt, Links werden nicht abgerufen." /></div>
            <div><label className="label" htmlFor="impFile">Datei (.txt, .md; max. 2 MB)</label><input id="impFile" name="file" type="file" accept=".txt,.md,text/plain,text/markdown" className="input" /></div>
            <div>
              <label className="label" htmlFor="impAccess">Interner Empfängerkreis der Quelle</label>
              <select id="impAccess" name="accessClass" className="select" defaultValue="SETUP">{schema.accessClassEnum.enumValues.map((v) => <option key={v} value={v}>{accessClassLabel[v]}</option>)}</select>
            </div>
            <div><label className="label" htmlFor="impTime">Zeitpunkt des Gesprächs</label><input id="impTime" name="sourceTime" type="datetime-local" className="input" /></div>
            <div className="flex items-end"><label className="text-sm flex items-center gap-2"><input type="checkbox" name="structure" value="true" defaultChecked={ai.enabled} disabled={!ai.enabled} /> Nach Übernahme strukturieren (KI: {ai.enabled ? ai.model : "deaktiviert"})</label></div>
            <div className="sm:col-span-2"><PendingButton busy="Wird übernommen …">Quelle übernehmen</PendingButton></div>
          </form>
        )}
        <p className="muted text-sm mt-2">Importprozess: Quelle wählen → Zielprojekt → Umfang und Empfängerkreis → übernehmen → auswerten → Konflikte/Zuordnungen prüfen → bestätigen. Jeder Schritt wird protokolliert.</p>
      </section>

      {/* Postfach */}
      <section className="card" id="postfach">
        <h2 className="font-semibold mb-2">Aus dem eigenen Postfach importieren (Outlook und Teams-Chats)</h2>
        {!conn.state.connected ? (
          <p className="muted text-sm">Kein Postfach verbunden. <Link href="/einstellungen">Unter Einstellungen verbinden</Link>. Es wird nie ein ganzes Postfach eingelesen – du wählst einzelne Mails oder Termine.</p>
        ) : (
          <>
            <p className="text-sm muted mb-2">{conn.state.accountLabel} · Berechtigungen: {conn.state.grantedScopes.join(", ")}{conn.state.fixtureMode && " · Fixture-Modus: fiktive Testquellen"}</p>
            <form className="flex flex-wrap gap-2 items-end mb-3" method="get">
              <div><label className="label" htmlFor="art">Art</label><select id="art" name="art" className="select" defaultValue={kind}><option value="MAIL">E-Mails</option><option value="TERMIN">Termine</option><option value="CHAT">Teams-Chats</option></select></div>
              <div><label className="label" htmlFor="q">Suche (Betreff, Absender)</label><input id="q" name="q" className="input" defaultValue={params.q ?? ""} /></div>
              <button className="btn btn-secondary btn-small" type="submit">Anzeigen</button>
            </form>
            {kind === "CHAT" && !conn.state.fixtureMode && !conn.state.grantedScopes.some((x) => /Chat\.Read/i.test(x)) && (
              <p className="text-sm mb-2" style={{ color: "#b7791f" }}>Für Teams-Chats fehlt noch die Berechtigung „Chat.Read“: in Entra ergänzen (Administratorzustimmung), dann unter <Link href="/einstellungen">Einstellungen</Link> das Postfach einmal neu verbinden.</p>
            )}
            {kind === "CHAT" && <p className="muted text-sm mb-2">Übernommen wird der Verlauf (letzte bis zu 50 Nachrichten) des gewählten Chats. Kommen später neue Nachrichten dazu, wertet „Übernehmen“ den Chat erneut aus – Erledigtes und Doppeltes erkennt die KI.</p>}
            {!selectableError && (showIgnored || ignoredHere > 0) && (
              <p className="text-sm muted mb-2">{showIgnored ? <>Du siehst die ignorierten Objekte dieser Liste. <Link href={listHref(false)}>Zurück zur Auswahl</Link></> : <>{ignoredHere} {ignoredHere === 1 ? "Objekt dieser Liste ist" : "Objekte dieser Liste sind"} ignoriert. <Link href={listHref(true)}>Ignorierte anzeigen</Link></>}</p>
            )}
            {selectableError ? <p className="error">{selectableError}</p> : shown.length === 0 ? <p className="empty">{showIgnored ? "In dieser Liste ist nichts ignoriert." : selectable.length ? "Alle Objekte dieser Liste sind ignoriert." : "Keine passenden Objekte."}</p> : (
              <div className="table-wrap"><table className="list">
                <thead><tr><th>{kind === "CHAT" ? "Chat" : "Betreff"}</th><th>{kind === "CHAT" ? "Zuletzt von" : "Von"}</th><th>Zeitpunkt</th><th>Vorschau</th><th>Import</th></tr></thead>
                <tbody>
                  {shown.map((it) => {
                    const done = imports.find((j) => j.externalKey.endsWith(`:${it.kind}:${it.externalId}`));
                    return (
                      <tr key={it.externalId}>
                        <td>{it.subject}{it.hasAttachments && <div className="muted text-sm">Anhänge werden nicht übernommen</div>}</td>
                        <td className="text-sm">{it.from?.name ?? "–"}</td>
                        <td className="text-sm">{fmtDateTime(it.at)}</td>
                        <td className="text-sm muted">{it.preview}</td>
                        <td>
                          {showIgnored ? (
                            <form action={unignoreMailboxItemAction} data-inline>
                              <input type="hidden" name="kind" value={it.kind} /><input type="hidden" name="externalId" value={it.externalId} />
                              <input type="hidden" name="art" value={kind} /><input type="hidden" name="q" value={params.q ?? ""} /><input type="hidden" name="zeigen" value="ignorierte" />
                              <PendingButton className="btn btn-secondary btn-small" busy="…">Wieder anzeigen</PendingButton>
                            </form>
                          ) : done && it.kind !== "CHAT" ? (
                            <span className="text-sm flex flex-wrap items-center gap-2">bereits importiert {done.sourceId && <Link href={`/quellen/${done.sourceId}`}>(Quelle)</Link>}
                              {done.sourceId && ai.enabled && (
                                <form action={reevaluateSourceAction} className="inline">
                                  <input type="hidden" name="sourceId" value={done.sourceId} />
                                  <input type="hidden" name="back" value="/start#vorschlaege" />
                                  <PendingButton className="btn btn-small" busy="KI wertet aus …">Mit KI (neu) auswerten</PendingButton>
                                </form>
                              )}
                            </span>
                          ) : (
                            <form action={importMailboxItemAction} className="flex flex-wrap gap-1 items-end">
                              <input type="hidden" name="kind" value={it.kind} />
                              <input type="hidden" name="externalId" value={it.externalId} />
                              <select name="setupId" className="select" style={{ width: "15rem" }} required defaultValue="AUTO" aria-label="Zielprojekt"><option value="AUTO">Kunde automatisch erkennen</option>{editableSetups.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                              <select name="accessClass" className="select" style={{ width: "10rem" }} defaultValue="PERSOENLICH" aria-label="Empfängerkreis">{schema.accessClassEnum.enumValues.map((v) => <option key={v} value={v}>{accessClassLabel[v]}</option>)}</select>
                              {it.kind === "CHAT" ? <input type="hidden" name="structure" value="true" /> : <label className="text-sm flex items-center gap-1"><input type="checkbox" name="structure" value="true" defaultChecked={ai.enabled} disabled={!ai.enabled} /> auswerten</label>}
                              <PendingButton className="btn btn-small" busy="Wird übernommen …">{it.kind === "CHAT" && done ? "Neue Nachrichten auswerten" : "Übernehmen"}</PendingButton>
                              {it.kind === "CHAT" && done?.sourceId && <Link href={`/quellen/${done.sourceId}`} className="text-sm">(Quelle)</Link>}
                            </form>
                          )}
                          {!showIgnored && !done && (
                            <form action={ignoreMailboxItemAction} className="mt-1" data-inline>
                              <input type="hidden" name="kind" value={it.kind} /><input type="hidden" name="externalId" value={it.externalId} />
                              <input type="hidden" name="art" value={kind} /><input type="hidden" name="q" value={params.q ?? ""} />
                              <PendingButton className="btn btn-secondary btn-small" busy="…">Ignorieren</PendingButton>
                            </form>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table></div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

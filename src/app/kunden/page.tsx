import Link from "next/link";
import { Pills, Segmented } from "@/components/ViewSwitch";
import { redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { listVisibleAccounts, getUsersByIds } from "@/modules/accounts/service";
import { canCreateAccount } from "@/modules/identity/authz";
import { Feedback } from "@/components/Feedback";
import { Status } from "@/components/Status";
import { createAccountAction, startInterviewAction } from "../actions";
import { getProviderStatus } from "@/modules/suggestions/service";
import { listMyIntakes } from "@/modules/intake/service";
import { accountStatusLabel, orgTypeLabel } from "@/lib/labels";
import { db, schema } from "@/db/client";
import { eq } from "drizzle-orm";
import { DORMANT_AFTER_DAYS, listDormantAccounts } from "@/modules/playbooks/service";
import { fmtDate } from "@/lib/labels";
import { computeHealthFor } from "@/modules/health/service";
import { HealthBadge } from "@/components/HealthBadge";
import { canClean } from "@/modules/cleanup/service";
import { buildPortfolio, canBrowsePortfolio } from "@/modules/portfolio/service";
import { agoLabel } from "@/lib/labels";

export default async function KundenPage({ searchParams }: { searchParams: Promise<{ fehler?: string; ok?: string; bd?: string }> }) {
  const params = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const accounts = await listVisibleAccounts(actor);
  const bdNames = new Map((await getUsersByIds(accounts.map((a) => a.responsibleBdUserId).filter((x): x is string => !!x))).map((u) => [u.id, u.displayName]));
  const bdUsers = canCreateAccount(actor)
    ? await db.select({ id: schema.users.id, displayName: schema.users.displayName }).from(schema.users).innerJoin(schema.roleAssignments, eq(schema.roleAssignments.userId, schema.users.id)).where(eq(schema.roleAssignments.role, "BD"))
    : [];
  const uniqueBd = [...new Map(bdUsers.map((u) => [u.id, u])).values()];
  const ai = getProviderStatus();
  const drafts = canCreateAccount(actor) ? (await listMyIntakes(actor)).filter((p) => p.status === "ENTWURF") : [];
  const active = accounts.filter((a) => a.status !== "ARCHIVED");
  const archived = accounts.filter((a) => a.status === "ARCHIVED");
  const dormant = await listDormantAccounts(actor);
  // e66: gleichnamige Kunden direkt in der Liste kennzeichnen (Zusammenführen bleibt in der Bereinigung)
  const normName = (n: string) => n.toLocaleLowerCase("de").replace(/\(.*?\)/g, " ").replace(/\b(gmbh|ag|eg|se|kg|mbh|co|e\.?v\.?)\b/g, " ").replace(/[^a-z0-9äöüß]+/g, " ").trim();
  const nameCount = new Map<string, number>();
  for (const a of active) nameCount.set(normName(a.name), (nameCount.get(normName(a.name)) ?? 0) + 1);
  const mayClean = canClean(actor);
  // e68: „Meine BDs“ als Filter und Spalten der Kundenliste (Principal, GF, Coach); die Kurzfassung je Kunde bleibt
  // e84: der Link „Kurzfassung zum Durchgehen“ (Meine BDs) nur für Rollen, die die Seite öffnen dürfen
  const leaderView = canBrowsePortfolio(actor);
  // e83: der BD sieht für seine eigenen Kunden dieselben Spalten wie die Führung
  const portfolio = canBrowsePortfolio(actor) ? await buildPortfolio(actor).catch(() => null) : await buildPortfolio(actor, { own: true }).then((r) => (r.rows.length ? r : null)).catch(() => null);
  const pf = new Map((portfolio?.rows ?? []).map((r) => [r.accountId, r]));
  const bdChoices = [...new Map(active.filter((a) => a.responsibleBdUserId).map((a) => [a.responsibleBdUserId!, bdNames.get(a.responsibleBdUserId!) ?? "?"])).entries()].sort((x, y) => x[1].localeCompare(y[1], "de"));
  const shown = params.bd ? active.filter((a) => (params.bd === "offen" ? !a.responsibleBdUserId : a.responsibleBdUserId === params.bd)) : active;
  // e87: steht in jeder Zeile dasselbe (BD, Status), wird es einmal über der Tabelle genannt
  const oneBd = shown.length >= 3 && shown.every((a) => a.responsibleBdUserId && a.responsibleBdUserId === shown[0]!.responsibleBdUserId) ? bdNames.get(shown[0]!.responsibleBdUserId!) ?? null : null;
  const oneStatus = shown.length >= 3 && shown.every((a) => a.status === shown[0]!.status) ? accountStatusLabel[shown[0]!.status] ?? shown[0]!.status : null;
  const healthBy = new Map((await computeHealthFor(active.map((a) => ({ id: a.id, name: a.name })))).map((h) => [h.accountId, h]));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">Kunden</h1>
        {/* e139: Kundenliste und „Meine BDs“ sind zwei Ansichten derselben Kunden */}
        {leaderView && <Segmented label="Ansicht der Kunden" className="ml-auto" items={[{ href: "/kunden", label: "Alle Kunden", active: true }, { href: "/meine-bds", label: "Nach BD zum Durchgehen", active: false }]} />}
      </div>
      <Feedback params={params} />
      <section className="card">
        {active.length === 0 ? (<p className="empty">Keine Kunden in deinem Berechtigungsbereich.</p>
        ) : (
          <>
          {bdChoices.length > 1 && (
            <Pills label="Nach BD filtern" className="mb-3" items={[
              { href: "/kunden", label: "alle BDs", active: !params.bd, count: active.length },
              ...bdChoices.map(([id, name]) => ({ href: `/kunden?bd=${id}`, label: name, active: params.bd === id, count: active.filter((a) => a.responsibleBdUserId === id).length })),
              ...(active.some((a) => !a.responsibleBdUserId) ? [{ href: "/kunden?bd=offen", label: "ohne BD", active: params.bd === "offen", count: active.filter((a) => !a.responsibleBdUserId).length }] : []),
            ]} />
          )}
          {(oneBd || oneStatus) && <p className="text-xs muted mb-2">Für alle {shown.length} Kunden gleich: {[oneBd ? `BD ${oneBd}` : null, oneStatus ? `Status ${oneStatus}` : null].filter(Boolean).join(" · ")}</p>}
          <div className="table-wrap">
          <table className="list">
            <thead><tr><th>Kunde</th>{!oneBd && <th>Zuständiger BD</th>}{!oneStatus && <th title="Stand der Akte: aktiv, ruhend oder archiviert. Die Kundenart (Bestandskunde, Prospect, Ex-Kunde) steht in der Akte.">Akte</th>}<th>Health-Check</th>{portfolio && <><th style={{ textAlign: "right" }}>Einsätze</th><th>Nächstes Ende</th><th>Chancen</th><th>Letzter Kontakt</th></>}</tr></thead>
            <tbody>
              {shown.map((a) => (
                <tr key={a.id}>
                  <td><Link href={`/kunden/${a.id}`}>{a.name}</Link>{a.isDemo && <span className="muted text-sm"> · Demo</span>}{(nameCount.get(normName(a.name)) ?? 0) > 1 && (mayClean ? <Link href="/bereinigung" className="chip" data-tone="warn" style={{ marginLeft: 6 }} title="Gleichnamiger Kunde vorhanden – in der Bereinigung zusammenführen">möglicherweise doppelt</Link> : <span className="chip" data-tone="warn" style={{ marginLeft: 6 }} title="Gleichnamiger Kunde vorhanden">möglicherweise doppelt</span>)}<div className="muted text-xs">{orgTypeLabel[a.orgType] ?? a.orgType}</div></td>
                  {!oneBd && <td>{a.responsibleBdUserId ? bdNames.get(a.responsibleBdUserId) : <Status label="offen" />}</td>}
                  {!oneStatus && <td><Status label={accountStatusLabel[a.status] ?? a.status} /></td>}
                  <td>{healthBy.get(a.id) ? <Link href={`/kunden/${a.id}/health`}><HealthBadge score={healthBy.get(a.id)!.score} level={healthBy.get(a.id)!.level} coverage={healthBy.get(a.id)!.coverage} /></Link> : null}</td>
                  {portfolio && (() => {
                    const r = pf.get(a.id);
                    return (
                      <>
                        <td style={{ textAlign: "right" }}>{r?.runningEngagements ?? "–"}</td>
                        <td className="text-sm">{r?.nextEnd ? <>{fmtDate(r.nextEnd)}{r.nextEndPerson ? <div className="muted text-xs">{r.nextEndPerson}</div> : null}</> : "–"}</td>
                        <td className="text-sm">{r ? <>{r.chancesInWork} in Arbeit{r.chancesAnticipated ? <span className="muted"> · {r.chancesAnticipated} antizipiert</span> : null}</> : "–"}</td>
                        <td className="text-sm">{r ? (leaderView ? <Link href={`/meine-bds/${a.id}`} title="Kurzfassung zum Durchgehen">{agoLabel(r.daysSinceActivity)}</Link> : agoLabel(r.daysSinceActivity)) : "–"}</td>
                      </>
                    );
                  })()}
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          </>
        )}
      </section>
      {dormant.length > 0 && (
        <section className="card">
          <h2 className="font-semibold mb-1">Reaktivierung prüfen ({dormant.length} ruhend)</h2>
          <p className="muted text-sm mb-2">Als ruhend markiert oder seit mehr als {DORMANT_AFTER_DAYS} Tagen ohne Aktivität. Mit dem Vorgehen „Altkunden-Reaktivierung“ Schritt für Schritt wieder ins Gespräch kommen.</p>
          <ul className="text-sm space-y-1">
            {dormant.slice(0, 8).map((x) => (
              <li key={x.account.id}>
                <Link href={`/kunden/${x.account.id}#vorgehen`}>{x.account.name}</Link>
                <span className="muted"> · letzte Aktivität {fmtDate(x.lastActivity)}{x.hasActiveRun ? " · Reaktivierung läuft" : ""}</span>
              </li>
            ))}
          </ul>
          {dormant.length > 8 && <p className="text-sm mt-1"><Link href="/vorgehen">Alle {dormant.length} ansehen</Link></p>}
        </section>
      )}
      {archived.length > 0 && (
        <details className="card">
          <summary>Archivierte Kunden ({archived.length})</summary>
          <div className="table-wrap"><table className="list mt-2">
            <tbody>
              {archived.map((a) => (
                <tr key={a.id}>
                  <td><Link href={`/kunden/${a.id}`}>{a.name}</Link></td>
                  <td>{orgTypeLabel[a.orgType] ?? a.orgType}</td>
                  <td><Link href={`/kunden/${a.id}/loeschen`} className="text-sm">wiederherstellen oder löschen</Link></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </details>
      )}
      {canCreateAccount(actor) && (
        <section className="card">
          <h2 className="font-semibold mb-1">Kunde aus Dialog, Dokument oder Interview anlegen</h2>
          <p className="muted text-sm mb-2">Ein Gesprächsprotokoll, eine Ausschreibung oder ein Extrakt hochladen – {ai.enabled ? "die KI schlägt Organisation, Projekt, Ansprechpartner, Signale und mögliche Chancen vor, du prüfst und übernimmst." : "der Text wird als Quelle geführt und du füllst die Anlage von Hand aus (KI ist deaktiviert)."}</p>
          <div className="flex flex-wrap gap-3 items-center">
            <Link href="/kunden?assistent=interview" className="btn">Mit dem Assistenten erfassen (Dialog)</Link>
            <Link href="/kunden/anlage/neu" className="btn btn-secondary">Dokument hochladen und Vorschlag erzeugen</Link>
            <form action={startInterviewAction}>
              <input type="hidden" name="kind" value="KUNDE_NEU" />
              <button className="btn btn-secondary" type="submit">Interview führen (neuer Kunde)</button>
            </form>
            {drafts.length > 0 && <span className="text-sm">{drafts.length} offene(r) Anlagevorschlag/-vorschläge: {drafts.map((d, i) => <span key={d.id}>{i > 0 ? ", " : ""}<Link href={`/kunden/anlage/${d.id}`}>{(d.payload as { organization?: { name?: string } | null }).organization?.name ?? "ohne Organisation"}</Link></span>)}</span>}
          </div>
        </section>
      )}
      {canCreateAccount(actor) && (
        <details className="card">
          <summary>Kunde von Hand anlegen</summary>
          <form action={createAccountAction} className="mt-3 grid sm:grid-cols-2 gap-3">
            <div><label className="label" htmlFor="name">Name der Organisation</label><input id="name" name="name" className="input" required minLength={2} /></div>
            <div>
              <label className="label" htmlFor="orgType">Organisationstyp <span style={{ color: "var(--danger)" }}>*</span></label>
              <select id="orgType" name="orgType" className="select" defaultValue="" required>
                <option value="" disabled>Bitte wählen …</option>
                {schema.orgTypeEnum.enumValues.map((v) => <option key={v} value={v}>{orgTypeLabel[v] ?? v}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="responsibleBdUserId">Zuständiger BD (optional)</label>
              <select id="responsibleBdUserId" name="responsibleBdUserId" className="select" defaultValue="">
                <option value="">– noch offen –</option>
                {uniqueBd.map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}
              </select>
            </div>
            <div className="sm:col-span-2"><button className="btn" type="submit">Anlegen</button></div>
          </form>
        </details>
      )}
    </div>
  );
}

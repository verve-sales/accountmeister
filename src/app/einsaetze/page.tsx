import { titleWithoutPerson } from "@/lib/labels";
import Link from "next/link";
import { Pills } from "@/components/ViewSwitch";
import { EinsatzViews } from "@/components/EinsatzViews";
import { AsgTimeline } from "@/components/AsgTimeline";
import type { AsgEngagement, AsgOpportunity, AsgState } from "@/modules/assignments/service";
import { pl } from "@/lib/labels";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { getConfig } from "@/lib/config";
import { engagementFilterValues, engagementStatusLabel, listEngagements, type EngagementFilter, type MoodMark } from "@/modules/engagements/service";
import { renewalStatusLabel } from "@/modules/engagements/care";
import { Feedback } from "@/components/Feedback";
import { fmtDate } from "@/lib/labels";
import { isReadOnlyFor } from "@/modules/identity/actor";
import { approachLabel } from "@/modules/engagements/contacts";
import { canClean, findEngagementDuplicates } from "@/modules/cleanup/service";
import { BEAUFTRAGT } from "@/modules/kennzahlen/regeln";

const FILTERS: { key: EngagementFilter; label: string }[] = [
  { key: "laufend", label: "laufend und geplant" },
  { key: "betreuung", label: "meine Betreuung" },
  { key: "enden_8w", label: "enden in 8 Wochen" },
  { key: "checkin_ueberfaellig", label: "Einsätze mit überfälligem Check-in" },
  { key: "vertrag_offen", label: "Unterlagen offen" },
  { key: "ohne_ansprechpartner", label: "ohne Verlängerungs-Ansprechpartner" },
  { key: "ende_ueberschritten", label: "Ende überschritten" },
  { key: "abgeschlossen", label: "abgeschlossen" },
  { key: "alle", label: "alle" },
];
const RED = "var(--danger)";
const MOOD: Record<MoodMark["mood"], { label: string; color: string }> = { POSITIV: { label: "positiv", color: "#2f7d32" }, MITTEL: { label: "mittel", color: "#b7791f" }, NEGATIV: { label: "negativ", color: RED } };

function Mood({ m, side }: { m: MoodMark | null; side: string }) {
  if (!m) return <span className="muted">{side}: –</span>;
  const c = MOOD[m.mood];
  return <span title={m.note ?? undefined}>{side}: <span style={{ color: c.color, fontWeight: 600 }}>{c.label}</span> <span className="muted">({fmtDate(m.at)})</span></span>;
}

export default async function EinsaetzePage({ searchParams }: { searchParams: Promise<{ fehler?: string; ok?: string; f?: string; q?: string }> }) {
  if (getConfig().FEATURE_BESETZUNG !== "true") notFound();
  const sp = await searchParams;
  const actor = await getCurrentActor();
  const asg = actor ? await (await import("@/modules/assignments/service")).canUseAssignments(actor).catch(() => false) : false;
  if (!actor) redirect("/anmelden");
  const filter = (engagementFilterValues as readonly string[]).includes(sp.f ?? "") ? (sp.f as EngagementFilter) : "laufend";
  const q = (sp.q ?? "").trim();
  const { items, counts } = await listEngagements(actor, filter, q);
  const qs = q ? `&q=${encodeURIComponent(q)}` : "";
  const dups = await findEngagementDuplicates(actor, items);
  const dupIds = new Set(dups.flatMap((g) => [g.keep.id, ...g.drop.map((d) => d.id)]));
  const cleaner = canClean(actor);
  // e79: Zeitleiste auch für BD und Principal – dieselben Einsätze wie in der Liste, nur lesend, ohne Konditionen
  const asTimeline = !asg && (sp as { ansicht?: string }).ansicht === "zeitleiste";
  const todayStr = new Date().toISOString().slice(0, 10);
  // e96: offene Chancen der sichtbaren Kunden auf der Zeitleiste (wie in der Einsatzsteuerung, ohne Konditionen)
  const tlOpps: AsgOpportunity[] = asTimeline ? (await (await import("@/modules/assignments/service")).asgOpportunities(actor, [], { visibleOnly: true }).catch(() => ({ items: [] as AsgOpportunity[] }))).items : [];
  // e107: Abschnitte eines Strangs auf der Zeitleiste verbinden
  const strandKeys = asTimeline ? await (await import("@/modules/strands/state")).strandKeysFor(actor.workspaceId) : new Map<string, string>();
  const tlItems: AsgEngagement[] = asTimeline ? items.map((e) => {
    // e83: dieselbe Regel wie in der Zeitleiste der Geschäftsführung (assignments/service) – „möglich“ ist noch keine laufende Verlängerung
    const renewing = !!e.renewalStatus && ["IN_ABSTIMMUNG", "ANGEBOTEN"].includes(e.renewalStatus) && !!e.renewalTo;
    const state: AsgState = ["ABGESCHLOSSEN", "ABGEBROCHEN"].includes(e.status) ? "BEENDET" : ["VORBEREITUNG", "GEPLANT"].includes(e.status) ? "GEPLANT" : e.daysToEnd !== null && e.daysToEnd < 0 ? "UEBERSCHRITTEN" : renewing ? "VERLAENGERUNG" : e.daysToEnd !== null && e.daysToEnd <= 28 && e.status !== "ENDET" ? "DRINGEND" : e.daysToEnd !== null && e.daysToEnd <= 56 && e.status !== "ENDET" ? "ENDET_BALD" : "LAEUFT";
    return { strandKey: strandKeys.get(e.id), id: e.id, personId: e.freelancerId ? `fl:${e.freelancerId}` : `u:${e.internalUserId ?? e.id}`, person: e.personName, kind: e.internalUserId ? "INTERN" : "FREELANCER", accountId: e.accountId, accountName: e.accountName, title: e.title, status: e.status, start: e.actualStart ?? e.plannedStart, end: e.plannedEnd, daysToEnd: e.daysToEnd, state, renewalStatus: e.renewalStatus ?? null, renewalTo: e.renewalTo ?? null, offerNumber: null, orderReference: e.orderReference, mocoProjectId: null, ek: null, vk: null, rateUnit: "TAG", scope: null, contract: null, orderDoc: false, bdName: e.bdName, nextCheckin: null, checkinDots: [] };
  }) : [];
  // e77: betrifft eine Warnung fast alle Zeilen, steht sie einmal über der Tabelle statt orange in jeder Zeile
  const noContact = items.filter((e) => !e.contacts.renewal).length;
  const noContactShare = items.length >= 4 ? noContact / items.length : 0;
  // e81: dasselbe für „Verlängerung anstoßen“ – einmal als Sammelzeile, in der Zeile dann als ruhiger Link
  // e87: dieselbe Zählung wie Start und Meine Arbeit – „zu klären“ heißt: die Verlängerung ist dran (Entscheidung offen)
  // e144: eine Wahrheit – „anzustoßen“ ist genau die Menge der Verlängerungskarten (wie Start, Meine Arbeit, Vertragsbüro)
  const toStartIds = new Set((await (await import("@/modules/engagements/care")).listRenewalCards(actor).catch(() => [])).filter((c) => c.mode === "ANSTOSSEN").map((c) => c.engagementId));
  const toStart = items.filter((e) => toStartIds.has(e.id)).length;
  const toStartShare = items.length >= 4 ? toStart / items.length : 0;
  // e85: steht in jeder Zeile derselbe BD bzw. dieselbe Betreuung, wird das einmal über der Tabelle genannt
  const careOf = (e: (typeof items)[number]) => e.careNames.map((n) => n.replace(/ \((Kundenbetreuung|Freelancer-Betreuung)\)$/, "")).join(", ");
  const oneBd = items.length >= 3 && new Set(items.map((e) => e.bdName)).size === 1 ? items[0]!.bdName : null;
  const oneCare = items.length >= 3 && new Set(items.map(careOf)).size === 1 && careOf(items[0]!) ? careOf(items[0]!) : null;
  const { ownEngagements } = await import("@/modules/engagements/authz");
  const own = await ownEngagements(actor).catch(() => []);
  const ledFacts = !asg ? await (async () => { const tl = await import("@/modules/teamlead/service"); const teams = await tl.ledTeams(actor, { own: true }).catch(() => []); const facts = await Promise.all(teams.map((t) => tl.teamFacts(actor, t.id).catch(() => null))); return facts.reduce((n, f) => n + (f?.summary.inEngagement ?? 0), 0); })() : 0;
  const ledCount = ledFacts;
  // der Hinweis erscheint, wenn eigene Einsätze oder Team-Einsätze in der Liste fehlen können
  const scope = !asg && (own.some((e) => !items.some((i) => i.id === e.id)) || ledCount > 0);
  const mayIntake = await (await import("@/modules/o2o/service")).canUseOrderIntake(actor).catch(() => false);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">Einsätze</h1>
        <EinsatzViews active={!asg && asTimeline ? "zeitleiste" : "liste"} asg={!!asg} query={`?f=${filter}${qs}`} />
        <span className="flex gap-3 ml-auto text-sm">
          {/* e132: der Knopf führte ohne das Recht auf eine Seite „nicht gefunden“ */}
          {mayIntake && <Link href="/angebot-bestellung" className="btn btn-small">Bestellung hochladen</Link>}
        </span>
      </div>

      <Feedback params={sp} />
      {/* e134: sagt, was die Liste zählt – und wo die eigenen Einsätze und die des Teams stehen */}
      {scope && (
        <section className="card text-sm">
          <p><strong>Was diese Liste zeigt:</strong> Einsätze bei Kunden, die du betreust oder für die du zuständig bist.{ledCount > 0 && <> Deshalb können die Zahlen hier kleiner sein als unter „Mein Team“: Die Einsätze deines Teams ({ledCount} {ledCount === 1 ? "Person" : "Personen"} im Einsatz) stehen unter <Link href="/mein-team">Mein Team</Link>.</>}{own.length > 0 && " Dein eigener Einsatz steht hier darunter."}</p>
          {own.length > 0 && (
            <div style={{ marginTop: ".6rem" }}>
              <div className="eyebrow">Meine eigenen Einsätze</div>
              <ul className="space-y-1">{own.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center gap-2">
                  {e.openable ? <Link href={`/einsaetze/${e.id}`}><strong>{e.accountName}</strong></Link> : <strong>{e.accountName}</strong>}
                  <span className="muted">· {e.title}{e.start ? ` · ab ${e.start.split("-").reverse().join(".")}` : ""}{e.end ? ` bis ${e.end.split("-").reverse().join(".")}` : " · offenes Ende"}</span>
                  <Link href="/timesheets" className="muted text-xs">Timesheet</Link>
                </li>
              ))}</ul>
            </div>
          )}
        </section>
      )}
      {(toStartShare >= 0.4 || noContactShare >= 0.6) && (
        <p className="text-sm muted">Sammelhinweis: {[toStartShare >= 0.4 ? `bei ${toStart} ist die Verlängerung anzustoßen` : null, noContactShare >= 0.6 ? `bei ${noContact} fehlt der Verlängerungs-Ansprechpartner (AP offen)` : null].filter(Boolean).join(", ")} – eingrenzen über die Filter darunter oder gesammelt bearbeiten unter <Link href="/einsaetze/verlaengerungen">Verlängerungen</Link>.</p>
      )}

      <form method="get" action="/einsaetze" className="flex flex-wrap gap-2 items-center text-sm">
        <input type="hidden" name="f" value={filter} />
        <input name="q" className="input" defaultValue={q} placeholder="Kunde, Person oder Einsatz suchen …" aria-label="Suchen" style={{ width: 360 }} />
        <button className="btn btn-small" type="submit">Suchen</button>
        {q && <Link href={`/einsaetze?f=${filter}`} className="muted text-xs">zurücksetzen</Link>}
      </form>
      <Pills label="Filter" items={FILTERS.map((f) => ({ href: `/einsaetze?f=${f.key}${qs}`, label: f.label, active: filter === f.key, count: counts[f.key] }))} />
      {(counts.ende_ueberschritten > 0 || dups.length > 0) && (
        <p className="text-sm" style={{ color: "#8a5a00" }}>
          {counts.ende_ueberschritten > 0 && <><Link href={`/einsaetze?f=ende_ueberschritten${qs}`}>{pl(counts.ende_ueberschritten, "Einsatz", "Einsätze")} mit überschrittenem Ende</Link> stehen nicht mehr unter „laufend“. </>}
          {dups.length > 0 && <>{pl(dups.length, "mögliche Dublette", "mögliche Dubletten")} in dieser Liste (markiert). </>}
          {cleaner ? <Link href="/bereinigung">In der Bereinigung abschließen bzw. zusammenführen →</Link> : <span className="muted">Abschließen und Zusammenführen machen Sales Operations oder Geschäftsführung in der Bereinigung.</span>}
        </p>
      )}
      {asTimeline && (
        <section className="card" id="zeitleiste">
          <h2 className="font-semibold mb-2">Wer ist wo bis wann</h2>
          <AsgTimeline engagements={tlItems} opportunities={tlOpps} today={todayStr} />
          {tlOpps.length > 0 && <p className="muted text-xs mt-2">Hell: offene Chancen – in der Zeile der vorgesehenen Person, sonst unter „Noch ohne Person“.</p>}
        </section>
      )}
      <section className="card" hidden={asTimeline}>
        {items.length === 0 ? (<p className="empty">{q ? `Nichts gefunden für „${q}“.` : "Keine Einsätze in diesem Filter. Einsätze entstehen mit der bestätigten Auswahl an einer Position oder aus Moco."}</p>
        ) : (
          <div className="table-wrap">{(oneBd || oneCare) && <p className="text-xs muted mb-2">Für alle {items.length} Einsätze gleich: {[oneBd ? `BD ${oneBd}` : null, oneCare ? `Betreuung ${oneCare}` : null].filter(Boolean).join(" · ")}</p>}<table className="list text-sm">
            <thead>
              <tr><th>Person · Kunde</th><th>Einsatz</th><th>Ende</th><th>Stimmung</th><th>Verlängerung · über</th>{!oneCare && <th>Betreuung</th>}</tr>
            </thead>
            <tbody>
              {items.map((e) => {
                const endSoon = e.daysToEnd !== null && e.daysToEnd <= 30 && e.status === "AKTIV";
                const renewalOpen = toStartIds.has(e.id);
                return (
                  <tr key={e.id} style={{ borderLeft: `3px solid ${e.checkinOverdue || endSoon ? RED : e.status === "AKTIV" ? "#2f7d32" : "var(--border)"}` }}>
                    <td>
                      <Link href={`/einsaetze/${e.id}`}><strong>{e.personName}</strong></Link>{e.internalUserId ? <span className="muted text-xs"> (intern)</span> : null}{dupIds.has(e.id) ? <span className="status" style={{ marginLeft: 6, background: "#fdf2e0", color: "#8a5a00" }} title="gleiche Person beim gleichen Kunden mit überlappender Laufzeit">Dublette?</span> : null}{e.overdue ? <span className="status" style={{ marginLeft: 6, background: "#fdecea", color: RED }}>Ende überschritten</span> : null}
                      <div className="muted text-xs">{e.accountName}{oneBd ? "" : ` · BD ${e.bdName}`}</div>
                    </td>
                    <td>
                      <div>{titleWithoutPerson(e.title, e.personName)} <span className="status">{engagementStatusLabel[e.status] ?? e.status}</span></div>
                      <div className="muted text-xs">{e.mocoProjectId ? `Moco ${e.mocoProjectId}` : ""}{e.procurement.complete === false && !e.procurementException ? <span>{e.mocoProjectId ? " · " : ""}Unterlagen {e.procurement.required.filter((r) => r.ok).length}/{e.procurement.required.length}</span> : null}</div>
                    </td>
                    <td style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                      {e.plannedEnd ? <>{fmtDate(e.plannedEnd)}<div className={`text-xs ${endSoon ? "" : "muted"}`} style={endSoon ? { color: RED, fontWeight: 600 } : undefined}>{e.daysToEnd !== null ? `${e.daysToEnd} Tage` : ""}</div></> : <span className="muted">offen</span>}
                    </td>
                    <td className="text-xs">
                      <div style={{ whiteSpace: "nowrap" }}><Mood m={e.moodKunde} side="Kunde" />{e.freelancerId ? <> · <Mood m={e.moodFreelancer} side="Freelancer" /></> : null}</div>
                      {e.nextCheckin && <div style={e.checkinOverdue ? { color: RED, fontWeight: 600 } : undefined} className={e.checkinOverdue ? "" : "muted"}>nächster {fmtDate(e.nextCheckin)}{e.checkinOverdue ? " (überfällig)" : ""}</div>}
                    </td>
                    <td className="text-xs">
                      {e.renewalStatus ? <>{renewalStatusLabel[e.renewalStatus] ?? e.renewalStatus}{e.renewalTo && e.renewalStatus !== "ZU_KLAEREN" ? <> bis {fmtDate(e.renewalTo)}</> : null}</> : <span className="muted">–</span>}
                      {e.contacts.renewal ? <> · <span title={[e.contacts.renewal.role, e.contacts.renewal.email, e.contacts.renewal.phone].filter(Boolean).join(" · ") || undefined}>{e.contacts.renewal.name}</span></> : <span className={noContactShare >= 0.6 ? "muted" : undefined} style={noContactShare >= 0.6 ? undefined : { color: "#b7791f" }} title="Verlängerungs-Ansprechpartner noch nicht hinterlegt"> · {noContactShare >= 0.6 ? "AP offen" : "Ansprechpartner offen"}</span>}{e.contacts.approach ? <span className="muted"> · spricht an: {approachLabel[e.contacts.approach]}</span> : null}
                      {renewalOpen && !isReadOnlyFor(actor, e.accountId) && [...BEAUFTRAGT].includes(e.status) && (toStartShare >= 0.4 ? <> · <Link href={`/einsaetze/${e.id}#verlaengerung`}>anstoßen</Link></> : <div className="mt-1"><Link href={`/einsaetze/${e.id}#verlaengerung`} className="btn btn-small btn-quiet">Verlängerung anstoßen</Link></div>)}
                    </td>
                    {!oneCare && <td className="text-xs">{e.careNames.length ? careOf(e) : <span className="muted">offen</span>}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table></div>
        )}
      </section>
    </div>
  );
}

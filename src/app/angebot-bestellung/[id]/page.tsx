import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { getCurrentActor } from "@/modules/identity/session";
import { Feedback } from "@/components/Feedback";
import { Icon } from "@/components/Icon";
import { CaseChain } from "../CaseChain";
import { canUseOrderIntake, caseChoices, caseStatusLabel, channelLabel, deviations, getCase, type Suggestion } from "@/modules/o2o/service";
import type { PlanStep } from "@/modules/o2o/plan";
import { NotFoundError } from "@/lib/errors";
import { isoDe } from "@/lib/labels";
import { amendOfferCaseAction, renameCaseRoleAction, confirmCollectionAction, refileCaseAction, cancelOrderCaseAction, confirmOrderCaseAction, writeCaseToMocoAction, splitRenewalCaseAction, linkOfferToOrderAction, addOrderPositionAction, setCaseTravelBudgetAction, setEndCustomerAction, uploadOrderCaseAction } from "../../actions";
import { PendingButton } from "@/components/PendingButton";
import { systemStates } from "../SystemDots";

const Ev = ({ f }: { f: { evidence: string; by?: string } | null | undefined }) => (f ? <span className="field-ev" title={f.evidence}>{f.by === "KI" ? <span className="ev-by">KI</span> : null}„{f.evidence.length > 90 ? `${f.evidence.slice(0, 90)} …` : f.evidence}“</span> : <span className="field-ev field-ev-missing">nicht im Dokument gefunden</span>);

export default async function CasePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ fehler?: string; ok?: string; weg?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (!(await canUseOrderIntake(actor))) notFound();
  const c = await getCase(actor, id).catch((e) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const sug = (c.parsed ?? {}) as Partial<Suggestion> & { manual?: boolean };
  const p = sug.parsed;
  const draft = c.status === "ENTWURF";
  const choices = draft || c.channel === "VERMITTLER" || c.status === "ANGEBOT_VERSENDET" ? await caseChoices(actor) : null;
  const draftFile = draft && sug.sourceId ? await db.query.documents.findFirst({ where: eq(schema.documents.sourceId, sug.sourceId), columns: { id: true, fileName: true } }) : null;
  const base = draft && sug.matchCaseId ? await getCase(actor, sug.matchCaseId).catch(() => null) : null;
  const dev = base && p?.kind?.value === "BESTELLUNG" ? deviations(base, c) : [];
  const sys = (c.systems ?? {}) as { moco?: { steps: PlanStep[] }; sharepoint?: { state: string; note: string | null; link: string | null } };
  const [opp, eng] = await Promise.all([
    c.opportunityId ? db.query.opportunities.findFirst({ where: eq(schema.opportunities.id, c.opportunityId), columns: { id: true, title: true } }) : null,
    c.engagementId ? db.query.engagements.findFirst({ where: eq(schema.engagements.id, c.engagementId), columns: { id: true, title: true } }) : null,
  ]);
  const { canWriteMoco, mocoWriteOn } = await import("@/modules/o2o/moco");
  const mocoOn = mocoWriteOn();
  const mayWriteMoco = canWriteMoco(actor);
  const mocoState = (sys as { moco?: { mode?: string; results?: { key: string; title: string; state: string; detail: string }[]; projectUrl?: string | null } }).moco;
  const kind = p?.kind?.value ?? (c.orderNumber ? "BESTELLUNG" : "ANGEBOT");
  // e146: Formular in vier Blöcken – sichere Blöcke sind eingeklappt und zeigen ihre Werte, unsichere stehen offen
  const pv = (f: { value: unknown } | null | undefined): string | undefined => (f && f.value != null && String(f.value) !== "" ? String(f.value) : undefined);
  const unsureParties = !c.partnerAccountId || (c.channel === "VERMITTLER" && !c.endCustomerAccountId);
  const sumParties = [kind === "BESTELLUNG" ? "Bestellung" : "Angebot", channelLabel[c.channel], c.partnerName ?? pv(p?.sender) ?? "Vertragspartner offen", c.channel === "VERMITTLER" ? `Endkunde: ${c.endCustomerName ?? pv(p?.endCustomer) ?? "offen"}` : null].filter(Boolean).join(" · ");
  const unsurePerson = (!c.freelancerId && !c.internalUserId) || !(c.role ?? pv(p?.role));
  const sumPerson = [c.personName ?? pv(p?.person) ?? "Person offen", c.role ?? pv(p?.role) ?? "Rolle offen", !c.freelancerId && !c.internalUserId ? "noch keiner Person im System zugeordnet" : null].filter(Boolean).join(" · ");
  // bestehende Entwürfe: Bestellnummer aus dem Dokumenttext nachlesen, wenn sie beim Einlesen nicht übernommen wurde
  const single = sp.weg === "einzel";
  // e151: das Dokument neben dem Formular – gelesener Text mit markierten Fundstellen
  const docText = draft && sug.sourceId ? ((await db.query.sources.findFirst({ where: eq(schema.sources.id, sug.sourceId), columns: { body: true } }))?.body ?? "").slice(0, 20000) : "";
  const evidences = [...new Set(Object.values(p ?? {}).map((f) => (f && typeof f === "object" && "evidence" in f ? String((f as { evidence: string }).evidence).trim() : "")).filter((x) => x.length >= 4))];
  const docParts: { text: string; hit: boolean }[] = (() => {
    if (!docText) return [];
    const marks: [number, number][] = [];
    for (const ev of evidences) { const i = docText.indexOf(ev); if (i >= 0) marks.push([i, i + ev.length]); }
    marks.sort((a, b) => a[0] - b[0]);
    const out: { text: string; hit: boolean }[] = [];
    let pos = 0;
    for (const [a, b] of marks) { if (a < pos) continue; if (a > pos) out.push({ text: docText.slice(pos, a), hit: false }); out.push({ text: docText.slice(a, b), hit: true }); pos = b; }
    if (pos < docText.length) out.push({ text: docText.slice(pos), hit: false });
    return out;
  })();
  const orderGuess = draft && kind === "BESTELLUNG" && !c.orderNumber && !pv(p?.orderNumber) && sug.sourceId
    ? await (async () => { const src = await db.query.sources.findFirst({ where: eq(schema.sources.id, sug.sourceId!), columns: { body: true } }); return src?.body ? (await import("@/modules/o2o/parse")).detectOrderNumber(src.body) : null; })()
    : null;
  const orderNo = c.orderNumber ?? pv(p?.orderNumber) ?? pv(orderGuess);
  const unsureNumbers = (kind === "BESTELLUNG" && !orderNo) || !!sug.matchCaseId || !!sug.renewalEngagementId || dev.length > 0;
  const sumNumbers = [orderNo ? `Bestellung ${orderNo}` : kind === "BESTELLUNG" ? "Bestellnummer fehlt" : null, c.offerNumber ?? pv(p?.offerNumber) ? `Angebot ${c.offerNumber ?? pv(p?.offerNumber)}` : null, sug.matchCaseId ? "gehört zu einem Angebot" : null, sug.bestand ? "gehört zu bestehendem Einsatz" : sug.renewalEngagementId ? "folgt auf laufenden Einsatz" : null].filter(Boolean).join(" · ") || "keine Nummern gelesen";
  // e74: Sammelbestellung – offene Angebote zur Auswahl je Position
  const orderCandidates = c.status === "ANGEBOT_VERSENDET" ? await (await import("@/modules/o2o/service")).orderCandidatesForOffer(actor, c.id).catch(() => []) : [];
  // e128: bestätigte Bestellung mit noch nicht übernommenen Positionen
  const o2o = await import("@/modules/o2o/service");
  const restPositions = c.status === "BEAUFTRAGT" ? await o2o.remainingPositions(actor, c).catch(() => []) : [];
  const restEngagements = restPositions.length ? await o2o.engagementChoicesForCase(actor, c).catch(() => []) : [];
  const restOffers = restPositions.length ? (await db.query.orderCases.findMany({ where: eq(schema.orderCases.status, "ANGEBOT_VERSENDET") })).filter((o) => o.workspaceId === actor.workspaceId) : [];
  const engNoProject = c.isRenewal && c.engagementId ? !(await db.query.engagements.findFirst({ where: eq(schema.engagements.id, c.engagementId), columns: { mocoProjectId: true } }))?.mocoProjectId : false;
  const positions = draft ? await (await import("@/modules/o2o/service")).ensurePositions(actor, c) : [];
  const openOffers = positions.length >= 2 ? (await db.query.orderCases.findMany({ where: eq(schema.orderCases.status, "ANGEBOT_VERSENDET") })).filter((o) => o.workspaceId === actor.workspaceId) : [];
  const offerLabel = (o: (typeof openOffers)[number]) => `${o.number} · ${[o.role, o.personName].filter(Boolean).join(" – ")}${o.dailyRate ? ` · ${Number(o.dailyRate)} €` : ""}${o.startDate ? ` · ${isoDe(o.startDate)}–${o.endDate ? isoDe(o.endDate) : "?"}` : ""}${o.days ? ` · ${o.days} T.` : ""}${o.offerNumber ? ` · ${o.offerNumber}` : ""}`;
  // e74: Hinweise aus dem täglichen Abgleich zu diesem Vorgang
  const { lastSync, syncKindLabel } = await import("@/modules/o2o/sync");
  const syncItems = (await lastSync(actor.workspaceId))?.items.filter((i) => i.caseId === c.id) ?? [];

  const chainMoco = c.engagementId ? (await db.query.engagements.findFirst({ where: eq(schema.engagements.id, c.engagementId), columns: { mocoProjectId: true } }))?.mocoProjectId ?? null : null;
  return (
    <div className={`space-y-6 ${draft ? "max-w-7xl" : "max-w-5xl"}`}>
      <nav className="crumbs" aria-label="Pfad"><Link href="/einsaetze">Einsätze</Link><Link href="/angebot-bestellung">Angebot &amp; Bestellung</Link><span>{c.number}</span></nav>
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold">{draft ? "Prüfen und bestätigen" : `${c.role ?? "Vorgang"}${c.personName ? ` – ${c.personName}` : ""}`}</h1>
        <span className="status" data-tone={draft ? "warn" : c.status === "BEAUFTRAGT" ? "ok" : undefined}>{caseStatusLabel[c.status] ?? c.status}</span>
        <span className="muted text-sm">{c.number} · {channelLabel[c.channel]}{c.isRenewal ? " · Verlängerung" : ""} · angelegt von {c.creatorName}</span>
      </div>
      <Feedback params={sp} />
      {!draft && <CaseChain c={c} mocoProjectId={chainMoco} />}
      {!draft && !["ABGESAGT", "STORNIERT"].includes(c.status) && (
        <details className="text-sm" open={(c.role ?? "").length > 90}>
          <summary className="muted">Rolle ändern{(c.role ?? "").length > 90 ? " – der Name ist sehr lang (Moco erlaubt 100 Zeichen je Leistung)" : ""}</summary>
          <form action={renameCaseRoleAction} className="flex flex-wrap gap-2 items-end mt-2">
            <input type="hidden" name="caseId" value={c.id} />
            <div className="grow"><label className="label" htmlFor="case-role">Rolle (wird Name von Chance, Einsatz und Moco-Leistung)</label><input id="case-role" name="role" className="input" required minLength={2} maxLength={200} defaultValue={c.role ?? ""} /></div>
            <button className="btn btn-secondary" type="submit">Speichern</button>
          </form>
        </details>
      )}
      {syncItems.length > 0 && (
        <div className="callout" data-tone="warn" role="note">
          <div><strong>Nicht synchron:</strong>{syncItems.map((i) => <div key={i.key} className="text-sm">{syncKindLabel[i.kind]}: {i.detail}{i.external && <> · <a href={i.external} target="_blank" rel="noreferrer">öffnen</a></>}</div>)}</div>
        </div>
      )}
      {sys.sharepoint?.state === "FEHLER" && !draft && (
        <form action={refileCaseAction} className="callout" data-tone="warn">
          <div className="grow"><strong>SharePoint-Ablage fehlgeschlagen:</strong> {sys.sharepoint.note ?? "unbekannter Fehler"}. Der tägliche Abgleich versucht es erneut.</div>
          <input type="hidden" name="caseId" value={c.id} />
          <button className="btn btn-secondary btn-small" type="submit">Jetzt erneut ablegen</button>
        </form>
      )}

      {positions.length >= 2 && (
        <nav className="choice" aria-label="Weg der Bestätigung">
          <Link href={`/angebot-bestellung/${c.id}`} data-active={single ? undefined : "true"}><strong>Sammelbestellung</strong><span>{positions.length} Positionen – je Position ein Vorgang mit derselben Bestellnummer</span></Link>
          <Link href={`/angebot-bestellung/${c.id}?weg=einzel`} data-active={single ? "true" : undefined}><strong>Ein einzelner Vorgang</strong><span>die Bestellung als Ganzes bestätigen</span></Link>
        </nav>
      )}
      {positions.length >= 2 && !single && (
        <section className="card" id="sammelbestellung">
          <h2 className="font-semibold">Sammelbestellung: {positions.length} Positionen</h2>
          <p className="muted text-sm mb-3">Die Bestellung {c.orderNumber ? <strong>{c.orderNumber}</strong> : null} beauftragt mehrere Angebote auf einmal. Je Position wird ein eigener Vorgang mit derselben Bestellnummer bestätigt. Vorgeschlagen ist das offene Angebot mit gleichem Tagessatz, Zeitraum und gleichen Tagen – bitte prüfen.</p>
          <form action={confirmCollectionAction} className="space-y-3">
            <input type="hidden" name="caseId" value={c.id} />
            <div className="flex flex-wrap gap-3 items-end">
              <div><label className="label" htmlFor="col-po">Bestellnummer</label><input id="col-po" name="orderNumber" className="input" required defaultValue={orderNo ?? ""} style={{ width: 220 }} /></div>
            </div>
            <div className="table-wrap"><table className="list text-sm">
              <thead><tr><th>Pos.</th><th>Zeitraum</th><th style={{ textAlign: "right" }}>Tage</th><th style={{ textAlign: "right" }}>Tagessatz</th><th data-nosort>Angebot</th></tr></thead>
              <tbody>
                {positions.map((pp) => (
                  <tr key={pp.no}>
                    <td>{pp.no}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{pp.start ? isoDe(pp.start) : "?"} – {pp.end ? isoDe(pp.end) : "?"}</td>
                    <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{pp.days}</td>
                    <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{pp.rate.toLocaleString("de-DE", { minimumFractionDigits: 2 })} €</td>
                    <td>
                      <select name={`pos_${pp.no}`} className="input" defaultValue={pp.matchCaseId ?? ""} aria-label={`Angebot für Position ${pp.no}`} style={{ minWidth: 320 }}>
                        <option value="">– nicht übernehmen –</option>
                        {openOffers.map((o) => <option key={o.id} value={o.id}>{offerLabel(o)}</option>)}
                      </select>
                      <div className="muted text-xs mt-1">{pp.matchReason ? `vorgeschlagen: ${pp.matchReason}` : "kein eindeutiges Angebot gefunden – bitte wählen"}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
            <label className="flex gap-2 items-center text-sm"><input type="checkbox" name="deviationsOk" /> Abweichungen zwischen Position und Angebot bestätigt</label>
            <label className="flex gap-2 items-center text-sm"><input type="checkbox" name="parallelOk" value="on" /> weitere parallele Einsätze bestätigt (Personen laufen schon woanders)</label>
            <button className="btn" type="submit">Alle zugeordneten Positionen bestätigen</button>
          </form>
          <p className="muted text-xs mt-2">Position ohne Angebot? Erst unter „Angebot &amp; Bestellung“ das Angebot (auch ohne Dokument) erfassen, dann hier zuordnen. Unten lässt sich die Bestellung weiterhin als eine einzige bestätigen.</p>
        </section>
      )}

      {draft && positions.length >= 2 && !single ? (
        <section className="card">
          <form action={cancelOrderCaseAction}>
            <input type="hidden" name="caseId" value={c.id} />
            <span className="muted text-sm">Das Dokument gehört gar nicht hierher? </span><button className="btn btn-secondary btn-small" type="submit">Verwerfen</button>
          </form>
        </section>
      ) : draft ? (
        <div className={docText ? "review-split" : undefined}>
        <section className="card">
          <div className="flex flex-wrap gap-3 items-baseline mb-3">
            <h2 className="font-semibold">Gelesen aus {draftFile ? <a href={`/api/dokumente/${draftFile.id}`}>{draftFile.fileName}</a> : sug.manual ? "der Erfassung" : "der Datei"}</h2>
            {sug.extractStatus === "LEER" && <span className="chip" data-tone="warn">Scan ohne Text – Felder bitte von Hand füllen</span>}
            {sug.readNote && <span className="chip" data-tone={sug.readMode === "KI" ? undefined : "warn"} title={sug.readNote}>{sug.readMode === "KI" ? "von der KI gelesen" : "regelbasiert gelesen"}</span>}
            {sug.partnerReason && <span className="muted text-sm">Vertragspartner: {sug.partnerReason}</span>}
          </div>
          {base && (
            <div className="callout mb-3" role="note">
              <Icon name="link" size={18} />
              <div>Gehört vermutlich zu <Link href={`/angebot-bestellung/${base.id}`}>{base.number}</Link> ({sug.matchReason}).{dev.length > 0 && <> <strong>Abweichungen zum Angebot:</strong> {dev.join("; ")}.</>}</div>
            </div>
          )}
          {sug.parallelNote && (
            <div className="callout mb-3" data-tone="warn" role="note">
              <Icon name="alert" size={18} />
              <div>{sug.parallelNote}</div>
            </div>
          )}
          {sug.renewalEngagementId && (
            <div className="callout mb-3" role="note">
              <Icon name="refresh" size={18} />
              {sug.bestand
                ? <div>Passt zu einem bestehenden Einsatz: <strong>{sug.bestand.label}</strong> ({sug.bestand.reasons.join(", ")}). Die Bestellung wird diesem Einsatz zugeordnet – es entsteht kein neuer Einsatz. Passt es nicht, unter „4 · Nummern und Zuordnung“ einen anderen oder „neuer Einsatz“ wählen.</div>
                : <div>Dieselbe Person läuft bereits bei diesem Kunden und der neue Zeitraum schließt an – „Als Verlängerung übernehmen“ ist vorausgewählt. Ist es ein zusätzlicher Auftrag, dort „neuer Einsatz“ wählen.</div>}
            </div>
          )}
          <form action={confirmOrderCaseAction} className="space-y-3">
            <input type="hidden" name="caseId" value={c.id} />
            <details className="form-block" open={unsureParties}>
              <summary><span className="form-block-title">1 · Parteien</span><span className="form-block-sum">{sumParties}</span>{unsureParties ? <span className="status" data-tone="warn">bitte prüfen</span> : <span className="status" data-tone="ok">gelesen</span>}</summary>
              <div className="grid sm:grid-cols-3 gap-x-4 gap-y-3 mt-3">
            <div>
              <label className="label" htmlFor="f-kind">Dokumentart</label>
              <select id="f-kind" name="kind" className="input" defaultValue={kind}><option value="ANGEBOT">Angebot</option><option value="BESTELLUNG">Bestellung</option></select>
              <Ev f={p?.kind} />
            </div>
            <div>
              <label className="label" htmlFor="f-channel">Vertriebsweg</label>
              <select id="f-channel" name="channel" className="input" defaultValue={c.channel}><option value="DIREKT">direkt beim Kunden</option><option value="VERMITTLER">über Vermittler</option></select>
            </div>
            <div>
              <label className="label" htmlFor="f-partner">Vertragspartner (Kunde bzw. Vermittler)</label>
              <select id="f-partner" name="partnerAccountId" className="input" defaultValue={c.partnerAccountId ?? ""}>
                <option value="">– neu eintragen –</option>
                {choices!.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}{a.broker ? " (Vermittler)" : ""}</option>)}
              </select>
              <input name="partnerNewName" className="input mt-1" defaultValue={!c.partnerAccountId ? p?.sender?.value ?? "" : ""} placeholder="oder neuer Name" aria-label="Neuer Vertragspartner" />
              {!c.partnerAccountId && <Ev f={p?.sender} />}
            </div>
            <div>
              <label className="label" htmlFor="f-end">Endkunde (nur beim Vermittler)</label>
              <select id="f-end" name="endCustomerAccountId" className="input" defaultValue={c.endCustomerAccountId ?? ""}>
                <option value="">– offen –</option>
                {choices!.accounts.filter((a) => !a.broker).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              <input name="endCustomerNewName" className="input mt-1" defaultValue={!c.endCustomerAccountId ? p?.endCustomer?.value ?? "" : ""} placeholder="oder neuer Endkunde" aria-label="Neuer Endkunde" />
              <input name="endCustomerHint" className="input mt-1" defaultValue={c.endCustomerHint ?? ""} placeholder="Hinweis, z. B. „Versicherer, Köln“" aria-label="Hinweis zum Endkunden" />
              <Ev f={p?.endCustomer} />
            </div>
            </div></details>
            <details className="form-block" open={unsurePerson}>
              <summary><span className="form-block-title">2 · Person und Rolle</span><span className="form-block-sum">{sumPerson}</span>{unsurePerson ? <span className="status" data-tone="warn">bitte prüfen</span> : <span className="status" data-tone="ok">gelesen</span>}</summary>
              <div className="grid sm:grid-cols-3 gap-x-4 gap-y-3 mt-3">
            <div>
              <label className="label" htmlFor="f-pk">Person</label>
              <select id="f-pk" name="personKind" className="input" defaultValue={c.internalUserId ? "INTERN" : "FREELANCER"}><option value="FREELANCER">Freelancer</option><option value="INTERN">intern</option></select>
              <select name="freelancerId" className="input mt-1" defaultValue={c.freelancerId ?? ""} aria-label="Freelancer"><option value="">– Freelancer wählen –</option>{choices!.freelancers.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
              <select name="internalUserId" className="input mt-1" defaultValue={c.internalUserId ?? ""} aria-label="Interne Person"><option value="">– interne Person wählen –</option>{choices!.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
              <input name="personNewName" className="input mt-1" defaultValue={!c.freelancerId && !c.internalUserId ? c.personName ?? "" : ""} placeholder="oder Name (neuer Freelancer)" aria-label="Name der Person" />
              <Ev f={p?.person} />
            </div>
            <div>
              <label className="label" htmlFor="f-role">Rolle</label>
              <input id="f-role" name="role" className="input" defaultValue={c.role ?? p?.role?.value ?? ""} placeholder="z. B. Testmanager" />
              <Ev f={p?.role} />
            </div>
            </div></details>
            <details className="form-block" open>
              <summary><span className="form-block-title">3 · Zeitraum und Preis</span><span className="form-block-sum">Geldfelder und Zeitraum bitte immer einzeln prüfen</span></summary>
              <div className="grid sm:grid-cols-3 gap-x-4 gap-y-3 mt-3">
            <div>
              <label className="label" htmlFor="f-start">Start</label>
              <input id="f-start" name="startDate" type="date" className="input" defaultValue={c.startDate ?? pv(p?.start) ?? ""} />
              <Ev f={p?.start} />
            </div>
            <div>
              <label className="label" htmlFor="f-endd">Ende</label>
              <input id="f-endd" name="endDate" type="date" className="input" defaultValue={c.endDate ?? pv(p?.end) ?? ""} />
              <Ev f={p?.end} />
            </div>
            <div>
              <label className="label" htmlFor="f-rate">Tagessatz (€, Verkauf)</label>
              <input id="f-rate" name="dailyRate" className="input" inputMode="decimal" defaultValue={c.dailyRate ? String(Number(c.dailyRate)).replace(".", ",") : pv(p?.dailyRate)?.replace(".", ",") ?? ""} />
              <Ev f={p?.dailyRate} />
            </div>
            <div>
              <label className="label" htmlFor="f-days">Tage</label>
              <input id="f-days" name="days" className="input" inputMode="numeric" defaultValue={c.days ?? pv(p?.days) ?? ""} />
              <Ev f={p?.days} />
            </div>
            <div>
              <label className="label" htmlFor="f-travel" title="Pauschales Budget laut Bestellung, z. B. „Travel Expenses 1.000 × 1,00 €“. Wird in Moco eine eigene Leistung „Reisekosten“.">Reisekosten-Budget (€)</label>
              <input id="f-travel" name="travelBudget" className="input" inputMode="decimal" defaultValue={c.travelBudget != null ? String(c.travelBudget).replace(".", ",") : ""} />
              {p?.travelBudget ? <Ev f={p.travelBudget} /> : null}
            </div>
            </div></details>
            <details className="form-block" open={unsureNumbers}>
              <summary><span className="form-block-title">4 · Nummern und Zuordnung</span><span className="form-block-sum">{sumNumbers}</span>{unsureNumbers ? <span className="status" data-tone="warn">bitte prüfen</span> : <span className="status" data-tone="ok">gelesen</span>}</summary>
              <div className="grid sm:grid-cols-3 gap-x-4 gap-y-3 mt-3">
            <div>
              <label className="label" htmlFor="f-offer">Angebotsnummer (Moco)</label>
              <input id="f-offer" name="offerNumber" className="input" defaultValue={c.offerNumber ?? pv(p?.offerNumber) ?? ""} />
              <Ev f={p?.offerNumber} />
            </div>
            <div>
              <label className="label" htmlFor="f-ref">Referenz des Vermittlers</label>
              <input id="f-ref" name="brokerRef" className="input" defaultValue={c.brokerRef ?? pv(p?.brokerRef) ?? ""} />
              <Ev f={p?.brokerRef} />
            </div>
            <div>
              <label className="label" htmlFor="f-order">Bestellnummer</label>
              <input id="f-order" name="orderNumber" className="input" defaultValue={orderNo ?? ""} />
              <Ev f={p?.orderNumber ?? orderGuess} />
            </div>
            <div>
              <label className="label" htmlFor="f-match">Gehört zu Angebot</label>
              <select id="f-match" name="matchCaseId" className="input" defaultValue={sug.matchCaseId ?? ""}>
                <option value="">– kein Angebot (neu) –</option>
                {choices!.openOffers.filter((o) => o.id !== c.id).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="f-ren" title="Gleiche Bestellnummer: das Moco-Projekt wird verlängert. Neue Bestellnummer: eigener Folgeeinsatz mit neuem Moco-Projekt im selben Strang.">Gehört zu bestehendem Einsatz (nachgezogene Bestellung, Verlängerung oder Folgeabschnitt)</label>
              <select id="f-ren" name="renewalEngagementId" className="input" defaultValue={sug.renewalEngagementId ?? ""}>
                <option value="">– neuer Einsatz –</option>
                {sug.bestand && sug.renewalEngagementId && !choices!.running.some((e) => e.id === sug.renewalEngagementId) && <option value={sug.renewalEngagementId}>{sug.bestand.label}</option>}
                {choices!.running.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="f-bd">Verantwortlicher BD (nur wenn der Kunde noch keinen hat)</label>
              <select id="f-bd" name="bdUserId" className="input" defaultValue=""><option value="">– wie beim Kunden –</option>{choices!.bds.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="f-note">Notiz (optional)</label>
              <input id="f-note" name="note" className="input" />
            </div>
            </div></details>
            <div className="flex flex-wrap items-center gap-3">
              {dev.length > 0 && <label className="text-sm flex items-center gap-2"><input type="checkbox" name="deviationsOk" value="on" /> Abweichungen zum Angebot geprüft und bestätigt</label>}
              <label className="text-sm flex items-center gap-2" title="Nur, wenn die Person wirklich zwei Einsätze gleichzeitig hat – sonst „Als Verlängerung übernehmen“ wählen"><input type="checkbox" name="parallelOk" value="on" /> weiterer paralleler Einsatz (Person läuft schon woanders)</label>
              <button className="btn" type="submit">Bestätigen und anlegen</button>
              <span className="muted text-xs">Geldfelder und Zeitraum bitte einzeln prüfen. {mocoOn ? "Nach dem Bestätigen trägt der Accountmeister es in Moco ein." : "Nach Moco wird nicht geschrieben (ausgeschaltet) – der Plan zeigt, was von Hand zu tun ist."}</span>
            </div>
          </form>
          <form action={cancelOrderCaseAction} className="mt-3">
            <input type="hidden" name="caseId" value={c.id} />
            <button className="btn btn-secondary btn-small" type="submit">Verwerfen</button>
          </form>
        </section>
        {docText && (
          <aside className="card review-doc" aria-label="Text des Dokuments">
            <div className="flex flex-wrap items-baseline gap-2 mb-2">
              <h2 className="font-semibold">Dokument</h2>
              {draftFile && <a href={`/api/dokumente/${draftFile.id}`} className="text-sm">{draftFile.fileName} öffnen</a>}
              <span className="muted text-xs">gelesener Text; gelb = Fundstellen der Felder</span>
            </div>
            <pre className="review-doc-text">{docParts.map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}</pre>
          </aside>
        )}
        </div>
      ) : (
        <>
          <section className="card">
            <dl className="detail-facts">
              <div><dt className="muted text-xs">Vertragspartner</dt><dd>{c.partnerAccountId ? <Link href={`/kunden/${c.partnerAccountId}`}>{c.partnerName}</Link> : "–"}</dd></div>
              {c.channel === "VERMITTLER" && <div><dt className="muted text-xs">Endkunde</dt><dd>{c.endCustomerAccountId ? <Link href={`/kunden/${c.endCustomerAccountId}`}>{c.endCustomerName}</Link> : <span className="tone-warn">offen{c.endCustomerHint ? ` (${c.endCustomerHint})` : ""}</span>}</dd></div>}
              <div><dt className="muted text-xs">Zeitraum</dt><dd>{c.startDate ? isoDe(c.startDate) : "?"} – {c.endDate ? isoDe(c.endDate) : "?"}</dd></div>
              <div><dt className="muted text-xs">Tagessatz</dt><dd>{c.dailyRate ? `${Number(c.dailyRate).toLocaleString("de-DE")} €` : "–"}{c.days ? ` · ${c.days} Tage` : ""}</dd></div>
              <div><dt className="muted text-xs">Nummern</dt><dd className="text-sm">{[c.offerNumber && `Angebot ${c.offerNumber}`, c.brokerRef && `Ref. ${c.brokerRef}`, c.orderNumber && `Bestellung ${c.orderNumber}`].filter(Boolean).join(" · ") || "–"}</dd></div>
              <div><dt className="muted text-xs">Im Accountmeister</dt><dd className="text-sm">{opp ? <Link href={`/chancen/${opp.id}`}>Chance</Link> : "–"}{eng ? <> · <Link href={`/einsaetze/${eng.id}`}>Einsatz</Link></> : null}</dd></div>
            </dl>
            {c.open.length > 0 && <div className="callout mt-3" data-tone="warn" role="note"><Icon name="alert" size={18} /><div><strong>Fehlt noch:</strong> {c.open.join(", ")}.</div></div>}
            {/* e168: was fehlt, lässt sich hier auch eintragen – am Angebot direkt, nach der Beauftragung am Einsatz */}
            {c.status === "ANGEBOT_VERSENDET" && choices && (
              <details className="mt-3 text-sm" open={c.open.length > 0} id="angaben">
                <summary className="font-semibold cursor-pointer">{c.open.length > 0 ? "Fehlende Angaben eintragen" : "Angaben ändern (Person, Zeitraum, Satz)"}</summary>
                <form action={amendOfferCaseAction} className="grid sm:grid-cols-3 gap-x-4 gap-y-3 mt-3">
                  <input type="hidden" name="caseId" value={c.id} />
                  <div>
                    <label className="label" htmlFor="am-pk">Person</label>
                    <select id="am-pk" name="personKind" className="input" defaultValue={c.internalUserId ? "INTERN" : "FREELANCER"}><option value="FREELANCER">Freelancer</option><option value="INTERN">intern</option></select>
                    <select name="freelancerId" className="input mt-1" defaultValue={c.freelancerId ?? ""} aria-label="Freelancer"><option value="">– Freelancer wählen –</option>{choices.freelancers.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
                    <select name="internalUserId" className="input mt-1" defaultValue={c.internalUserId ?? ""} aria-label="Interne Person"><option value="">– interne Person wählen –</option>{choices.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
                    <input name="personNewName" className="input mt-1" defaultValue={!c.freelancerId && !c.internalUserId ? c.personName ?? "" : ""} placeholder="oder Name (noch nicht angelegt)" aria-label="Name der Person" />
                  </div>
                  <div>
                    <label className="label" htmlFor="am-start">Start</label><input id="am-start" type="date" name="startDate" className="input" defaultValue={c.startDate ?? ""} />
                    <label className="label mt-2" htmlFor="am-end">Ende</label><input id="am-end" type="date" name="endDate" className="input" defaultValue={c.endDate ?? ""} />
                  </div>
                  <div>
                    <label className="label" htmlFor="am-rate">Tagessatz (€, Verkauf)</label><input id="am-rate" name="dailyRate" className="input" inputMode="decimal" defaultValue={c.dailyRate != null ? String(c.dailyRate).replace(".", ",") : ""} />
                    <label className="label mt-2" htmlFor="am-days">Tage</label><input id="am-days" name="days" className="input" inputMode="numeric" defaultValue={c.days ?? ""} />
                    <label className="label mt-2" htmlFor="am-no">Angebotsnummer (Moco)</label><input id="am-no" name="offerNumber" className="input" maxLength={60} defaultValue={c.offerNumber ?? ""} />
                  </div>
                  <div className="sm:col-span-3"><button className="btn btn-secondary" type="submit">Speichern</button></div>
                </form>
              </details>
            )}
            {c.status === "BEAUFTRAGT" && c.open.length > 0 && c.engagementId && <p className="mt-2 text-sm"><Link href={`/einsaetze/${c.engagementId}?korrektur=1#korrektur`} className="link">Am Einsatz eintragen →</Link> <span className="muted">Nach der Beauftragung führt der Einsatz Person, Laufzeit, Satz und Bestellnummer.</span></p>}
            {c.statusReason && <p className="muted text-sm mt-2">Notiz: {c.statusReason}</p>}
          </section>

          <div className="grid lg:grid-cols-2 gap-6">
            <section className="card">
              <h2 className="font-semibold mb-2">Unterlagen ({c.documents.length})</h2>
              {c.documents.length === 0 ? <p className="empty">Ohne Dokument erfasst.</p> : (
                <ul className="text-sm space-y-1">
                  {c.documents.map((d) => <li key={d.id}><span className="chip" style={{ marginRight: 6 }}>{d.kind === "BESTELLUNG" ? "Bestellung" : "Angebot"}</span>{d.fileId ? <a href={`/api/dokumente/${d.fileId}`}>{d.fileName ?? d.title}</a> : d.title}{d.link && <> · <a href={d.link} target="_blank" rel="noreferrer">in SharePoint</a></>}</li>)}
                </ul>
              )}
              {c.status === "ANGEBOT_VERSENDET" && orderCandidates.length > 0 && (
                <form action={linkOfferToOrderAction} className="flex flex-wrap gap-2 items-end mt-3" style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}>
                  <input type="hidden" name="caseId" value={c.id} />
                  <div className="grow"><label className="label" htmlFor="lo-order">Schon bestellt? Dieses Angebot gehört zu einer erfassten Bestellung</label>
                    <select id="lo-order" name="orderCaseId" className="input" required defaultValue="">
                      <option value="" disabled>Bestellung wählen …</option>
                      {orderCandidates.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                    </select>
                  </div>
                  <PendingButton busy="Ordne zu …" className="btn btn-secondary btn-small">Zuordnen</PendingButton>
                </form>
              )}
              {c.status === "ANGEBOT_VERSENDET" && (
                <form action={uploadOrderCaseAction} encType="multipart/form-data" className="flex flex-wrap gap-2 items-end mt-3">
                  <input type="hidden" name="forCaseId" value={c.id} />
                  <div className="grow"><label className="label" htmlFor="up-next">Bestellung oder neue Angebotsfassung hochladen</label><input id="up-next" type="file" name="file" required className="input" /></div>
                  <button className="btn btn-small" type="submit">Hochladen</button>
                </form>
              )}
            </section>
            <section className="card">
              <h2 className="font-semibold mb-2">Stand je System</h2>
              <ul className="text-sm space-y-1 mb-3">
                {systemStates(c).map((x) => <li key={x.key}><span className="sys-dot" data-tone={x.tone}>{x.key === "am" ? "AM" : x.key === "sp" ? "SP" : "Moco"}</span> {x.label}: {x.text}{x.key === "sp" && sys.sharepoint?.note ? <span className="muted"> – {sys.sharepoint.note}</span> : null}</li>)}
              </ul>
              {sys.moco?.steps?.length && !mocoState?.results?.length ? (
                <details>
                  <summary className="font-medium text-sm">Moco-Plan ({sys.moco.steps.length} {sys.moco.steps.length === 1 ? "Schritt" : "Schritte"}{mocoOn ? "" : ", wird nicht geschrieben"})</summary>
                  <ol className="text-sm mt-2 space-y-1 list-decimal pl-5">
                    {sys.moco.steps.map((s, i) => <li key={i}><strong>{s.title}</strong>{s.state === "WARTET" && <span className="chip" data-tone="warn" style={{ marginLeft: 6 }}>wartet</span>}<div className="muted text-xs">{s.detail}</div></li>)}
                  </ol>
                  {!mocoOn && <p className="muted text-xs mt-2">Das Schreiben nach Moco ist noch nicht eingeschaltet; das Backoffice legt nach diesem Plan an.</p>}
                </details>
              ) : null}
              {mocoState?.results?.length ? (
                <ol className="text-sm mt-3 space-y-1" id="moco">
                  {mocoState.results.map((r) => <li key={r.key}><span className="sys-dot" data-tone={r.state === "ERLEDIGT" ? "ok" : r.state === "FEHLER" ? "bad" : "warn"}>{r.state === "ERLEDIGT" ? "✓" : r.state === "FEHLER" ? "!" : "…"}</span> <strong>{r.title}</strong> <span className="muted">– {r.detail}</span></li>)}
                  {mocoState.projectUrl && <li><a href={mocoState.projectUrl} target="_blank" rel="noreferrer">Projekt in Moco öffnen</a></li>}
                </ol>
              ) : null}
              {c.status === "BEAUFTRAGT" && mayWriteMoco && (
                <form action={setCaseTravelBudgetAction} className="mt-3 flex flex-wrap gap-2 items-end" style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}>
                  <input type="hidden" name="caseId" value={c.id} />
                  <div><label className="label" htmlFor="tb-amount">Reisekosten-Budget (€)</label><input id="tb-amount" name="travelBudget" className="input" inputMode="decimal" style={{ width: 140 }} defaultValue={c.travelBudget != null ? String(c.travelBudget).replace(".", ",") : ""} placeholder="keins" /></div>
                  <PendingButton busy="Speichere …" className="btn btn-secondary btn-small">{c.travelBudget != null ? "Ändern" : "Eintragen"}</PendingButton>
                  <span className="muted text-xs">Mit Moco-Projekt: legt dort die Leistung „Reisekosten“ an (eine vorhandene bleibt unverändert).</span>
                </form>
              )}
              {c.isRenewal && c.status === "BEAUFTRAGT" && c.engagementId && c.orderNumber && (
                <form action={splitRenewalCaseAction} className="mt-3 space-y-1" style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}>
                  <input type="hidden" name="caseId" value={c.id} />
                  <p className="text-sm">Diese Bestellung wurde als Verlängerung gebucht. Neue Bestellnummer = eigenes Projekt? Dann wird die Verlängerung zurückgenommen (Ende wieder wie vorher, auch in Moco) und die Bestellung als Folgeeinsatz mit eigenem Moco-Projekt angelegt.</p>
                  <PendingButton busy="Lege an …" className="btn btn-secondary btn-small">Als eigenen Abschnitt anlegen (neues Moco-Projekt)</PendingButton>
                </form>
              )}
              {mocoOn && mayWriteMoco && (!c.isRenewal || engNoProject) && ((c.status === "BEAUFTRAGT" && mocoState?.mode !== "GESCHRIEBEN") || (c.status === "ANGEBOT_VERSENDET" && mocoState?.mode !== "LEAD")) && (
                <form action={writeCaseToMocoAction} className="mt-3 space-y-2">
                  <input type="hidden" name="caseId" value={c.id} />
                  <label className="text-sm flex items-center gap-2"><input type="checkbox" name="createCustomer" /> Kunde in Moco neu anlegen, falls es ihn dort nicht gibt</label>
                  {c.channel === "VERMITTLER" && <label className="text-sm flex items-center gap-2"><input type="checkbox" name="createBroker" /> Vermittler in Moco neu anlegen, falls es ihn dort nicht gibt</label>}
                  <button className="btn" type="submit">{c.status === "ANGEBOT_VERSENDET" ? "Lead in Moco anlegen" : mocoState?.results?.length && mocoState.mode !== "LEAD" ? "Offene Schritte wiederholen" : "Projekt in Moco anlegen"}</button>
                </form>
              )}
            </section>
          </div>

          {restPositions.length > 0 && (
            <section className="card space-y-2" id="positionen">
              <h2 className="font-semibold">Weitere Positionen dieser Bestellung ({restPositions.length})</h2>
              <p className="muted text-sm">Diese Positionen der Bestellung {c.orderNumber} sind noch nicht übernommen. Je Position entweder das offene Angebot wählen oder – wenn es kein Angebot gab – den bestehenden Einsatz; Laufzeit und Tagessatz der Position gelten dann dort, die Bestellung wird am Einsatz abgelegt.</p>
              {restPositions.map((pp) => (
                <form key={pp.no} action={addOrderPositionAction} className="flex flex-wrap items-end gap-2 text-sm" style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}>
                  <input type="hidden" name="caseId" value={c.id} /><input type="hidden" name="pos" value={pp.no} />
                  <div style={{ minWidth: 220 }}><strong>Position {pp.no}</strong>{pp.label ? <span className="muted"> · {pp.label}</span> : null}<div className="muted text-xs">{pp.start ? `${isoDe(pp.start)}–${pp.end ? isoDe(pp.end) : "?"} · ` : ""}{pp.days} Tage · {pp.rate.toLocaleString("de-DE")} €</div></div>
                  <div><label className="label" htmlFor={`rp-o-${pp.no}`}>Angebot</label><select id={`rp-o-${pp.no}`} name="offerId" className="input" defaultValue=""><option value="">– keins –</option>{restOffers.map((o) => <option key={o.id} value={o.id}>{o.number} · {[o.role, o.personName].filter(Boolean).join(" – ").slice(0, 70)}</option>)}</select></div>
                  <div><label className="label" htmlFor={`rp-e-${pp.no}`}>oder bestehender Einsatz</label><select id={`rp-e-${pp.no}`} name="engagementId" className="input" defaultValue=""><option value="">– keiner –</option>{restEngagements.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}</select></div>
                  <PendingButton busy="Übernehme …" className="btn btn-small">Übernehmen</PendingButton>
                </form>
              ))}
            </section>
          )}

          {c.channel === "VERMITTLER" && !c.endCustomerAccountId && !c.isRenewal && ["ANGEBOT_VERSENDET", "BEAUFTRAGT"].includes(c.status) && choices && (
            <section className="card">
              <h2 className="font-semibold mb-2">Endkunde nachtragen</h2>
              <form action={setEndCustomerAction} className="flex flex-wrap gap-2 items-end">
                <input type="hidden" name="caseId" value={c.id} />
                <div><label className="label" htmlFor="ec-sel">Kunde</label><select id="ec-sel" name="endCustomerAccountId" className="input" defaultValue=""><option value="">– neu eintragen –</option>{choices.accounts.filter((a) => !a.broker).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></div>
                <div><label className="label" htmlFor="ec-new">oder neuer Endkunde</label><input id="ec-new" name="endCustomerNewName" className="input" /></div>
                <button className="btn" type="submit">Endkunde eintragen</button>
              </form>
              <p className="muted text-xs mt-2">Chance, Einsatz und Unterlagen ziehen zum Endkunden; der Vermittler bleibt Vertragspartner und Rechnungsempfänger.</p>
            </section>
          )}

          {c.status === "ANGEBOT_VERSENDET" && (
            <details className="card">
              <summary className="font-semibold">Absage oder Rückzug</summary>
              <form action={cancelOrderCaseAction} className="flex flex-wrap gap-2 items-end mt-3">
                <input type="hidden" name="caseId" value={c.id} />
                <div className="grow"><label className="label" htmlFor="cx-reason">Grund (optional)</label><input id="cx-reason" name="reason" className="input" /></div>
                <button className="btn btn-secondary" type="submit">Als abgesagt markieren</button>
              </form>
            </details>
          )}
        </>
      )}
    </div>
  );
}

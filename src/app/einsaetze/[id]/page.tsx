import { titleWithoutPerson } from "@/lib/labels";
import Link from "next/link";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { filesFor } from "@/modules/sharepoint/service";
import { offerBases } from "@/modules/sharepoint/offer";
import { PendingButton } from "@/components/PendingButton";
import { markSeen } from "@/modules/notifications/service";
import { DomainError } from "@/lib/errors";
import { getConfig } from "@/lib/config";
import { docSideLabel, docTypeLabel, docTypeValues, engagementStatusLabel, getEngagementDetail, signedStatusLabel, careRoleLabel, currentPeriod, canCorrectEngagement, canCorrectEk } from "@/modules/engagements/service";
import { checkinStatusLabel, listRenewalCards, renewalStatusLabel } from "@/modules/engagements/care";
import { RenewalDecisionCard, RenewalSignalForm, RenewalStartForm } from "@/components/Renewal";
import { canUseAssignments } from "@/modules/assignments/service";
import { scopeUnitLabel, rateUnitLabel } from "@/modules/staffing/service";
import { workTargets } from "@/modules/work/service";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { Comments } from "@/components/Work";
import { MocoHintList } from "@/components/MocoHints";
import { DeleteBlock } from "@/components/DeleteBlock";
import { DetailTabsBar, TabPanel } from "@/components/DetailTabs";
import { listHints } from "@/modules/moco/sync";
import { fmtDate, fmtDateTime } from "@/lib/labels";
import { approachLabel, approachValues, loadRenewalContacts } from "@/modules/engagements/contacts";
import { correctEngagementAction, addSharePointDocumentAction, addContractDocumentAction, uploadSignedVersionAction, setOrderReferenceAction, generateOfferAction, changeConditionsAction, removePeriodAction, revertRenewalAction, addPeriodAction, changeEngagementStatusAction, checkinAction, createCheckinAction, linkContractDocumentAction, renewalDecisionAction, requestCareHandoverAction, setCareDirectAction, setContractDocumentStatusAction, updateEngagementAction, engagementContactsAction, generateContractAction, signalRenewalAction, cleanupCloseOverdueAction } from "../../actions";
import { contractDefaults } from "@/modules/conversion/contractService";
import { CaseChain, caseSteps } from "@/app/angebot-bestellung/CaseChain";
import { plusDaysIso } from "@/modules/work/calendar";
import { IM_EINSATZ } from "@/modules/kennzahlen/regeln";

const eur = (v: string | null, unit: string) => (v ? `${Number(v).toLocaleString("de-DE", { maximumFractionDigits: 2 })} ${rateUnitLabel[unit] ?? unit}` : "offen");
const RED = "var(--danger)";

function Btn({ id, version, back, status, label, secondary, fields }: { id: string; version: number; back: string; status: string; label: string; secondary?: boolean; fields?: React.ReactNode }) {
  return (
    <form action={changeEngagementStatusAction} className="flex flex-wrap gap-2 items-end">
      <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="version" value={version} /><input type="hidden" name="back" value={back} /><input type="hidden" name="status" value={status} />
      {fields}
      <button className={`btn btn-small${secondary ? " btn-secondary" : ""}`} type="submit">{label}</button>
    </form>
  );
}

/** e85: Korrektur im Verlauf lesbar – „Korrektur: Status aktiv → endet · VK 96 → 960“ */
function correctionText(c: Record<string, unknown> | null): string {
  const label: Record<string, string> = { status: "Status", start: "Start", ende: "Ende", vk: "VK", einheit: "je" };
  const show = (k: string, v: unknown) => (v == null ? "–" : k === "status" ? engagementStatusLabel[String(v)] ?? String(v) : k === "start" || k === "ende" ? fmtDate(String(v)) : k === "einheit" ? (v === "STUNDE" ? "Stunde" : "Tag") : String(v).replace(".", ","));
  const parts = Object.entries(c ?? {}).flatMap(([k, v]) => (label[k] && v && typeof v === "object" ? [`${label[k]} ${show(k, (v as { vorher: unknown }).vorher)} → ${show(k, (v as { nachher: unknown }).nachher)}`] : k === "ek" ? ["EK geändert"] : []));
  return `Korrektur: ${parts.join(" · ")}${c?.notiz ? ` (${String(c.notiz)})` : ""}`;
}

export default async function EinsatzPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  if (getConfig().FEATURE_BESETZUNG !== "true") notFound();
  const { id } = await params;
  const sp = await searchParams;
  const reiter = (sp as Record<string, string | undefined>).reiter;
  const initialTab = ["ueberblick", "vertrag", "betreuung", "verlauf"].includes(reiter ?? "") ? reiter! : "ueberblick";
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  await markSeen(actor, `/einsaetze/${id}`);
  let d;
  try {
    d = await getEngagementDetail(actor, id);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }
  const { view: e, access: a } = d;
  const back = `/einsaetze/${id}`;
  const final = ["ABGESCHLOSSEN", "ABGEBROCHEN"].includes(e.status);
  const targets = await workTargets(actor);
  const openRenewal = d.renewals.find((r) => ["ZU_KLAEREN", "MOEGLICH", "IN_ABSTIMMUNG", "ANGEBOTEN"].includes(r.status));
  // e74: Einsatz ohne Vorgang aus „Angebot & Bestellung“ = Altbestand; die nächste Bestellung per Upload holt ihn ins Verfahren
  const { db: dbc, schema: sch } = await import("@/db/client");
  const { eq: eqq } = await import("drizzle-orm");
  const o2oMod = await import("@/modules/o2o/service");
  const chainIntake = await o2oMod.canUseOrderIntake(actor).catch(() => false);
  const chainCases = chainIntake ? await o2oMod.casesFor(actor, { engagementId: e.id }).catch(() => []) : [];
  const viaCase = await dbc.query.orderCases.findFirst({ where: eqq(sch.orderCases.engagementId, e.id), columns: { id: true, number: true } });
  const mocoHints = a.manage ? await listHints(actor, { subjectType: "ENGAGEMENT", subjectId: e.id, status: "OFFEN" }) : [];
  const renewalCard = (await listRenewalCards(actor)).find((c) => c.engagementId === e.id) ?? null;
  const decideCard = renewalCard && renewalCard.mode === "ENTSCHEIDEN" ? renewalCard : null;
  // e152: gibt es sonst nichts Offenes, nennt die Leiste den nächsten Schritt aus der Kette (Angebot → … → Moco)
  const chainNext = (() => { for (const c of chainCases) { const st = caseSteps(c, e.mocoProjectId ?? null)?.find((x) => x.state === "open"); if (st && st.team === "ops") return { step: st, caseId: c.id, number: c.number }; } return null; })();
  // e49c: maßgeblich ist die jüngste nicht abgelöste Periode (nicht mehr „die letzte bestätigte“ – die kann abgelöst sein)
  const lastPeriod = currentPeriod(d.periods);
  // e92: Timesheets der letzten Monate (Stand und Menge, ohne Sätze)
  const tsMod = await import("@/modules/timesheets/service");
  const [tsRows, tsBoard] = await Promise.all([tsMod.timesheetsOfEngagement(e.id), tsMod.canUseBoard(actor)]);
  const tsOwn = (e as { internalUserId?: string | null }).internalUserId === actor.userId;
  const [chSetup, chOpp, chPos] = await Promise.all([
    db.query.projectSetups.findFirst({ where: eq(schema.projectSetups.id, e.setupId), columns: { name: true } }),
    db.query.opportunities.findFirst({ where: eq(schema.opportunities.id, e.opportunityId), columns: { title: true } }),
    e.positionId ? db.query.staffingPositions.findFirst({ where: eq(schema.staffingPositions.id, e.positionId), columns: { title: true } }) : Promise.resolve(null),
  ]);
  const chain = { setup: chSetup?.name && chSetup.name !== "Allgemein" ? chSetup.name : null, opportunity: chOpp?.title ?? null, position: chPos?.title && chPos.title !== chOpp?.title ? chPos.title : null };
  // e85: Schnellkorrektur für Geschäftsführung, Sales Operations und den Principal am Kunden – auch an beendeten Einsätzen
  const mayCorrect = canCorrectEngagement(actor, a);
  const mayCorrectEk = canCorrectEk(actor, a);
  const personName = e.freelancerName.replace(/ \(intern\)$/, "");
  const today = new Date().toISOString().slice(0, 10);
  const firstMissing = e.procurement.required.find((r) => !r.ok) ?? null;
  // e105: ohne Beschaffungsprofil, aber mit Bestellung ist die Vertragslage klar genug – kein Warnhinweis
  const orderBacked = !!e.orderReference || !!(await db.query.orderCases.findFirst({ where: and(eq(schema.orderCases.engagementId, e.id), eq(schema.orderCases.status, "BEAUFTRAGT")), columns: { id: true } }));
  // e111: Reisekosten-Budget aus der (letzten) Bestellung zum Einsatz
  const travelCase = (await db.query.orderCases.findMany({ where: and(eq(schema.orderCases.engagementId, e.id), eq(schema.orderCases.status, "BEAUFTRAGT")), columns: { id: true, travelBudget: true, number: true, createdAt: true } })).filter((x) => x.travelBudget != null).sort((x, y) => +y.createdAt - +x.createdAt)[0] ?? null;
  const procOk = e.procurement.complete === true || (!e.procurement.profile && orderBacked);
  const vertrag = e.procurement.complete === true ? "vollständig" : e.procurementException ? `Ausnahme: ${e.procurementException}` : e.procurement.complete === false ? `unvollständig (${e.procurement.required.filter((r) => r.ok).length}/${e.procurement.required.length})` : orderBacked ? "Bestellung liegt vor" : "kein freigegebenes Beschaffungsprofil – Stand unbestimmt";
  // e105 (Etappe B): offene Punkte aus der einen Ableitung des Strangs
  const { pointsForEngagement } = await import("@/modules/strands/state");
  const derived = await pointsForEngagement(actor.workspaceId, e.id);
  // e152: die Entscheidungskarte der Verlängerung gehört zu „Als Nächstes“ (kommt nach renewalCard weiter unten)
  const { canClean } = await import("@/modules/cleanup/service");
  const mayClose = canClean(actor);
  // e107 (Etappe D): die Akte zeigt den ganzen Strang – alle Abschnitte dieser Person beim Kunden bzw. Konzern
  const strand = await (await import("@/modules/strands/state")).strandSections(actor.workspaceId, e.id);
  const sectionLabel: Record<string, string> = { VORGEMERKT: "vorgemerkt", VORGESTELLT: "vorgestellt", ANGEBOT: "Angebot", BESTELLUNG: "Bestellung", EINSATZ: "Einsatz" };
  const setupDefault = (await loadRenewalContacts([{ ...e, renewalContactPersonId: null, orderContactPersonId: null, renewalApproach: null }])).get(e.id)!;
  const canContacts = (a.manage || a.care) && !final;
  const cd = e.freelancerId && (a.manage || a.care) && !final ? await contractDefaults(actor, e.id).catch(() => null) : null;
  const spFiles = (a.manage || a.care) && !final ? await filesFor({ accountName: e.accountName, freelancerName: e.freelancerId ? e.freelancerName : null, personName: e.personName ?? null }) : null;
  // e48e: Angebote des Kunden für die Verlängerung – Dateien mit dem Nachnamen der Person zuerst, eindeutiger Treffer vorausgewählt
  const lastNameKey = (e.personName ?? "").replace(/\(.*?\)/g, "").trim().split(/\s+/).pop()?.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss") ?? "";
  const offerFiles = spFiles?.groups.find((g) => g.kind === "KUNDE_ANGEBOT")?.files ?? [];
  const nameHit = (n: string) => lastNameKey.length >= 3 && n.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss").includes(lastNameKey);
  const offers = spFiles ? [...offerFiles.filter((f) => nameHit(f.name)), ...offerFiles.filter((f) => !nameHit(f.name))].map((f) => ({ value: f.value, name: f.name })) : null;
  const asgUser = await canUseAssignments(actor);
  // e49d: die jüngste bestätigte Verlängerung lässt sich zurücknehmen
  const revertable = [...d.renewals].filter((r) => r.status === "BESTAETIGT" && r.proposedFrom && r.proposedTo).sort((x, y) => (y.proposedTo ?? "").localeCompare(x.proposedTo ?? ""))[0] ?? null;
  // e49b: Angebot erzeugen – Grundlage ist das letzte Angebot der Person oder eine Vorlage; Zeitraum und Satz aus der jüngsten Verlängerung
  const offerBase = (a.manage || a.care) && !final ? await offerBases({ accountName: e.accountName, personName: personName ?? "" }) : null;
  const lastRenewal = openRenewal ?? [...d.renewals].sort((x, y) => (y.createdAt?.getTime?.() ?? 0) - (x.createdAt?.getTime?.() ?? 0)).find((r) => r.status === "BESTAETIGT") ?? null;
  const addMonthsIso = (isoDate: string, m: number) => { const dt = new Date(`${isoDate}T00:00:00Z`); dt.setUTCMonth(dt.getUTCMonth() + m); return dt.toISOString().slice(0, 10); };
  const endBase = e.plannedEnd ?? new Date().toISOString().slice(0, 10);
  const offerFrom = lastRenewal?.proposedFrom ?? new Date(Date.parse(`${endBase}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const offerUntil = lastRenewal?.proposedTo ?? addMonthsIso(endBase, 6);
  const offerRate = lastPeriod?.vk ? (Number(lastPeriod.vk) * (lastPeriod.rateUnit === "STUNDE" ? 8 : 1)).toFixed(2).replace(".", ",") : "";
  const dueRaw: Array<[string | null, string]> = [[e.nextCheckin, "Check-in"], [openRenewal?.status === "MOEGLICH" ? openRenewal.followUpDate ?? null : openRenewal && !["IN_ABSTIMMUNG", "ANGEBOTEN"].includes(openRenewal.status) ? e.pingDate : null, openRenewal?.status === "MOEGLICH" ? "Wiedervorlage Verlängerung" : "Verlängerung anstoßen"], [e.status === "PAUSIERT" ? e.reviewDate : null, "Wiedervorlage Pause"]];
  const dueList = dueRaw.flatMap(([d, k]) => (d ? [[d, k] as [string, string]] : [])).sort((a, b) => a[0].localeCompare(b[0]));
  const nextDue = dueList[0]?.[0] ?? null;
  const nextDueKind = dueList[0]?.[1] ?? "";

  return (
    <div className="space-y-5">
      <div>
        {/* e138: ein Pfad mit der ganzen Herkunft, darunter die Eckdaten als Raster */}
        <nav className="crumbs" aria-label="Pfad">
          <Link href="/einsaetze">Einsätze</Link>
          <Link href={`/kunden/${e.accountId}`}>{e.accountName}</Link>
          {chain.setup && <Link href={`/setups/${e.setupId}`} title="Projekt">{chain.setup}</Link>}
          {chain.opportunity && <Link href={`/chancen/${e.opportunityId}`} title="Chance">{chain.opportunity}</Link>}
          {chain.position && (a.commercial ? <Link href={`/besetzung/${e.positionId}`} title="Position">{chain.position}</Link> : <span title="Position">{chain.position}</span>)}
          <span aria-current="page">Einsatz</span>
        </nav>
        <h1 className="text-2xl font-semibold mt-1">{personName} <span className="muted font-normal">bei</span> {e.accountName}</h1>
        <p className="text-sm muted">{titleWithoutPerson(e.title, personName)}</p>
        <dl className="facts">
          <div><dt>Status</dt><dd className="flex flex-wrap gap-1 items-center">
            <span className="status">{engagementStatusLabel[e.status] ?? e.status}</span>
            {nextDue && (nextDue < today ? (nextDueKind === "Verlängerung anstoßen"
              // e86: wie auf Start und im Wochenplan – die Verlängerung ist „jetzt dran“ (seit dem Auslöser), nicht „überfällig“; rot erst in den letzten 30 Tagen
              ? <span className="status" style={e.daysToEnd !== null && e.daysToEnd <= 30 ? { background: "#fdecea", color: RED, fontWeight: 600 } : { background: "#fdf2e0", color: "#8a5a00" }}>Verlängerung jetzt anstoßen</span>
              : <span className="status" style={{ background: "#fdecea", color: RED, fontWeight: 600 }}>{nextDueKind} überfällig seit {fmtDate(nextDue)}</span>) : <span className="muted text-xs">nächste Frist ({nextDueKind}) {fmtDate(nextDue)}</span>)}
          </dd></div>
          <div><dt>Laufzeit</dt><dd>{fmtDate(e.actualStart ?? e.plannedStart)} – {e.plannedEnd ? fmtDate(e.plannedEnd) : "offen"}{e.plannedEnd && e.daysToEnd !== null ? <div className="muted text-xs">{e.daysToEnd < 0 ? `seit ${-e.daysToEnd} Tagen vorbei` : `noch ${e.daysToEnd} Tage`}</div> : null}</dd></div>
          <div><dt>{e.freelancerId ? "Freelancer" : "Besetzt mit"}</dt><dd>{e.freelancerId ? <Link href={`/besetzung/freelancer/${e.freelancerId}`}>{e.freelancerName}</Link> : e.freelancerName}</dd></div>
          <div><dt>Betreuung</dt><dd>{e.careNames.length ? e.careNames.join(", ") : <span style={{ color: RED }}>offen</span>}</dd></div>
          <div><dt>Bestellnummer</dt><dd>{e.orderReference ? <strong>{e.orderReference}</strong> : <span className="status status-warn">fehlt</span>}
                {!final && (a.manage || a.care) && (
            <details className="inline-block" data-inline>
              <summary className="text-xs" style={{ cursor: "pointer" }}>{e.orderReference ? "ändern" : "nachtragen"}</summary>
              {!e.orderReference && <p className="muted text-xs mt-1">Liegt die Bestellung als Datei vor? <Link href="/angebot-bestellung">Unter „Angebot &amp; Bestellung“ hochladen</Link> – dann stehen Nummer, Periode, Moco und Ablage auf einmal.</p>}
              <form action={setOrderReferenceAction} className="inline-flex flex-wrap gap-1 items-center mt-1">
                <input type="hidden" name="engagementId" value={e.id} /><input type="hidden" name="back" value={back} />
                <input name="orderReference" className="input" required minLength={2} maxLength={200} defaultValue={e.orderReference ?? ""} placeholder="z. B. 4500123456" style={{ width: 160 }} />
                <PendingButton className="btn btn-small" busy="Speichere …">Speichern</PendingButton>
              </form>
            </details>
          )}
          </dd></div>
          <div><dt>Moco</dt><dd>{e.mocoProjectId ? <>Projekt {e.mocoProjectId}{e.externalRef ? <> · <a href={e.externalRef} target="_blank" rel="noreferrer">öffnen</a></> : null}<div className="muted text-xs">Laufzeit und Zuweisung führt Moco</div></> : <span style={{ color: RED }}>nicht verknüpft</span>}</dd></div>
          <div><dt>Herkunft</dt><dd>{viaCase ? <Link href={`/angebot-bestellung/${viaCase.id}`} title="Vorgang aus Angebot & Bestellung">Vorgang {viaCase.number}</Link> : <span className="muted" title="Vor „Angebot & Bestellung“ angelegt. Die nächste Bestellung oder Verlängerung per Upload unter „Angebot & Bestellung“ holt den Einsatz ins Verfahren.">Altbestand</span>}</dd></div>
          {travelCase && <div><dt>Reisekosten-Budget</dt><dd><Link href={`/angebot-bestellung/${travelCase.id}`}>{travelCase.travelBudget!.toLocaleString("de-DE", { maximumFractionDigits: 2 })} €</Link></dd></div>}
          <div><dt>Deine Sicht</dt><dd className="muted">{a.commercial ? "vertriebliche Verantwortung" : a.ops ? "Sales Operations" : a.readOnly ? "Coach (nur lesen)" : `Betreuung (${a.careRoles.map((r) => careRoleLabel[r]).join(", ")})`}</dd></div>
        </dl>
        <div className="head-actions">
        {!final && (a.manage || a.care) && (asgUser || !(openRenewal && openRenewal.proposedTo && openRenewal.status !== "MOEGLICH")) && (
          <details className="head-action">
            <summary className="btn btn-small" style={{ display: "inline-block", color: "#fff" }}>{!asgUser ? "Verlängerung: Signal geben" : a.manage ? "Verlängern" : "Verlängerung anstoßen"}</summary>
            <div className="card mt-2">{!asgUser ? <RenewalSignalForm engagementId={e.id} currentEnd={e.plannedEnd} back={`${back}#verlaengerung`} possible={openRenewal?.status === "MOEGLICH" ? { to: openRenewal.proposedTo, followUp: openRenewal.followUpDate } : null} /> : <>
              <RenewalStartForm engagementId={e.id} currentEnd={e.plannedEnd} defaultEnd={openRenewal?.proposedTo ?? null} back={`${back}#verlaengerung`} lastRates={lastPeriod ? { ek: lastPeriod.ek, vk: lastPeriod.vk, unit: lastPeriod.rateUnit } : null} canDecide={!!a.manage} offers={offers} canGenerateOffer={!!offerBase?.preselect} />
              {/* e103: „wird nicht verlängert“ auch hier, nicht nur beim BD-Signal */}
              {[...IM_EINSATZ].includes(e.status) && (
                <form action={signalRenewalAction} className="mt-2 flex items-center gap-2 text-sm">
                  <input type="hidden" name="engagementId" value={e.id} />
                  <input type="hidden" name="signal" value="ENDET" />
                  <input type="hidden" name="back" value={`${back}#verlaengerung`} />
                  <button className="btn btn-secondary btn-small" type="submit">Wird nicht verlängert</button>
                  <span className="muted text-xs">Einsatz endet zum {e.plannedEnd ? e.plannedEnd.split("-").reverse().join(".") : "Ende"} – keine Verlängerungsaufgabe mehr, Sales Operations und Backoffice werden informiert.</span>
                </form>
              )}
            </>}</div>
          </details>
        )}
        {mayCorrect && (
          <details className="head-action" id="korrektur" open={(sp as { korrektur?: string }).korrektur === "1"}>
            <summary title="Einsatz korrigieren (Status, Laufzeit, Satz)">Einsatz korrigieren<span className="sum-note"> (Status, Laufzeit, Satz)</span></summary>
            <form action={correctEngagementAction} className="grid sm:grid-cols-2 gap-2 mt-2 text-sm">
              <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="version" value={e.version} /><input type="hidden" name="back" value={back} />
              <p className="muted text-xs sm:col-span-2">Für falsch angelegte Einsätze: Die Werte werden direkt richtiggestellt – ohne neue Periode, ohne Übergabe ans Backoffice und ohne Änderung in Moco. Vorher und Nachher stehen im Verlauf.</p>
              <div className="sm:col-span-2"><label className="label" htmlFor="koStatus">Status</label><select id="koStatus" name="status" className="input" defaultValue={e.status} data-native>{Object.entries(engagementStatusLabel).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
              <div><label className="label" htmlFor="koStart">Start</label><input id="koStart" type="date" name="plannedStart" className="input" defaultValue={e.actualStart ?? e.plannedStart ?? ""} /></div>
              <div><label className="label" htmlFor="koEnd">Ende</label><input id="koEnd" type="date" name="plannedEnd" className="input" defaultValue={e.plannedEnd ?? ""} /></div>
              <div><label className="label" htmlFor="koVk">Verkaufssatz (VK)</label><input id="koVk" name="vk" className="input" inputMode="decimal" defaultValue={lastPeriod?.vk ? lastPeriod.vk.replace(".", ",") : ""} placeholder="z. B. 960" /></div>
              <div><label className="label" htmlFor="koUnit">je</label><select id="koUnit" name="rateUnit" className="input" defaultValue={lastPeriod?.rateUnit ?? "TAG"} data-native><option value="TAG">Tag</option><option value="STUNDE">Stunde</option></select></div>
              {mayCorrectEk && e.freelancerId && <div><label className="label" htmlFor="koEk">Einkaufssatz (EK)</label><input id="koEk" name="ek" className="input" inputMode="decimal" defaultValue={lastPeriod?.ek ? lastPeriod.ek.replace(".", ",") : ""} /></div>}
              <div className="sm:col-span-2"><label className="label" htmlFor="koNote">Notiz (optional)</label><input id="koNote" name="note" className="input" maxLength={500} placeholder="z. B. bei der Anlage Stunden- statt Tagessatz erfasst" /></div>
              <div className="sm:col-span-2"><PendingButton className="btn btn-small" busy="Speichere …">Korrektur speichern</PendingButton></div>
            </form>
          </details>
        )}
        <details className="head-action row-more">
          <summary>Weitere Aktionen</summary>
          <div className="row-more-menu head-menu">
            <a href="#stammdaten">Stammdaten bearbeiten</a>
            {a.manage && !final && <a href="#status">Status: pausieren, Ende bestätigen, abbrechen</a>}
            <a href="#betreuung">Betreuung übergeben oder umstellen</a>
            <a href="#vertraege">Verträge und Unterlagen</a>
            <a href="#konditionen">Konditionen ändern (neuer Satz ab …)</a>
            <a href="#checkins">Check-in anlegen</a>
            <a href="#verlaengerung">Verlängerung</a>
          </div>
        </details>
        </div>
        {openRenewal?.status === "MOEGLICH" && <p className="text-sm mt-2" style={{ color: "#6a4fa3" }}>Verlängerung möglich{openRenewal.proposedTo ? ` bis ${fmtDate(openRenewal.proposedTo)}` : ""} – noch kein Angebot{openRenewal.followUpDate ? `, Wiedervorlage ${fmtDate(openRenewal.followUpDate)}` : ""}. Mit „Jetzt umsetzen“ übernehmen Sales Operations und Backoffice.</p>}
        {openRenewal && openRenewal.proposedTo && openRenewal.status !== "MOEGLICH" && !(renewalCard && renewalCard.mode === "ENTSCHEIDEN") && <p className="text-sm mt-2" style={{ color: "#b7791f" }}>Verlängerung bis {fmtDate(openRenewal.proposedTo)} angestoßen – Sales Operations und Backoffice setzen um.</p>}
      </div>
      <Feedback params={sp} />

      {/* e105 (Etappe B): offene Punkte aus dem Strang – jeder mit seiner Schnellaktion.
          e152: als eine Leiste „Als Nächstes“ direkt unter dem Kopf; Kette und Strang stehen im Reiter Überblick */}
      {derived.points.length === 0 && !derived.successor && !decideCard && chainNext && (
        <section className="card" id="offen" style={{ borderLeft: "4px solid #b7791f" }}>
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="font-semibold">Als Nächstes</h2>
            <span className="text-sm"><strong>{chainNext.step.label}</strong> <span className="muted">– {chainNext.step.note} · {chainNext.step.team === "ops" ? "Sales Operations" : "Backoffice"}</span></span>
            <Link href={`/angebot-bestellung/${chainNext.caseId}`} className="btn btn-small">Zum Vorgang {chainNext.number}</Link>
          </div>
        </section>
      )}
      {(derived.points.length > 0 || derived.successor || decideCard) && (
        <section className="card" id="offen" style={{ borderLeft: derived.points.some((p) => p.overdue) ? "4px solid var(--danger)" : derived.points.length ? "4px solid #b7791f" : "4px solid #2e7d6b" }}>
          <div className="flex flex-wrap items-baseline gap-2 mb-1">
            <h2 className="font-semibold">{derived.points.length || decideCard ? "Als Nächstes" : "Alles geklärt"}</h2>
            {derived.points.length + (decideCard ? 1 : 0) > 1 && <span className="muted text-sm">{derived.points.length + (decideCard ? 1 : 0)} offene Punkte – der dringendste zuerst</span>}
          </div>
          {decideCard && <ul className="mb-2 list-none p-0"><RenewalDecisionCard c={decideCard} back={`${back}#offen`} /></ul>}
          {derived.successor && <p className="text-sm mb-1">Folgeabschnitt: <strong>{derived.successor.label}</strong> <span className="muted">{derived.successor.start ? fmtDate(derived.successor.start) : "?"} – {derived.successor.end ? fmtDate(derived.successor.end) : "offen"}</span></p>}
          <ul className="space-y-2 next-steps">
            {/* e191 Knopf-Rangfolge: nur der dringendste Punkt trägt einen gefüllten Knopf, und je Punkt höchstens einer */}
            {[...derived.points].sort((x, y) => Number(y.overdue) - Number(x.overdue)).map((p, pi) => { const main = pi === 0 ? "btn btn-small" : "btn btn-secondary btn-small"; return (
              <li key={p.key} className="flex flex-wrap items-center gap-2 text-sm">
                <span style={{ color: p.overdue ? "var(--danger)" : undefined, fontWeight: 600 }}>{p.title}</span>
                {p.detail && <span className="muted">· {p.detail}</span>}
                {(a.manage || a.care) && p.actions.includes("FOLGT") && <form action={signalRenewalAction} data-inline><input type="hidden" name="engagementId" value={e.id} /><input type="hidden" name="signal" value="VERLAENGERN" /><input type="hidden" name="back" value={`${back}#offen`} /><button className={main} type="submit">Kunde will verlängern</button></form>}
                {(a.manage || a.care) && p.actions.includes("MOEGLICH") && <form action={signalRenewalAction} data-inline><input type="hidden" name="engagementId" value={e.id} /><input type="hidden" name="signal" value="MOEGLICH" /><input type="hidden" name="back" value={`${back}#offen`} /><button className="btn btn-secondary btn-small" type="submit">Möglich – noch zu früh</button></form>}
                {(a.manage || a.care) && p.actions.includes("ENDET") && <form action={signalRenewalAction} data-inline><input type="hidden" name="engagementId" value={e.id} /><input type="hidden" name="signal" value="ENDET" /><input type="hidden" name="back" value={`${back}#offen`} /><button className="btn btn-secondary btn-small" type="submit">Wird nicht verlängert</button></form>}
                {p.kind === "NACHHALTEN" && <Link href="/angebot-bestellung" className={main}>Bestellung hochladen</Link>}
                {mayClose && p.actions.includes("ABSCHLIESSEN") && <form action={cleanupCloseOverdueAction} data-inline><input type="hidden" name="id" value={e.id} /><input type="hidden" name="back" value={`${back}#offen`} /><button className="btn btn-secondary btn-small" type="submit">Abschließen</button></form>}
                {p.actions.includes("MOCO") && p.caseId && <Link href={`/angebot-bestellung/${p.caseId}#moco`} className={main}>In Moco anlegen</Link>}
                {(a.manage || a.care) && p.actions.includes("BESTELLNUMMER") && <form action={setOrderReferenceAction} className="inline-flex gap-1 items-center"><input type="hidden" name="engagementId" value={e.id} /><input type="hidden" name="back" value={`${back}#offen`} /><input name="orderReference" className="input" placeholder="Bestellnummer" required style={{ width: "11rem" }} /><button className={p.actions.includes("MOCO") || p.actions.includes("FOLGT") || p.kind === "NACHHALTEN" ? "btn btn-secondary btn-small" : main} type="submit">Eintragen</button></form>}
              </li>
            ); })}
          </ul>
        </section>
      )}

      <DetailTabsBar initial={initialTab} tabs={[{ key: "ueberblick", label: "Überblick" }, { key: "vertrag", label: "Verträge & Konditionen", count: d.documents.length || null }, { key: "betreuung", label: "Check-ins & Verlängerung", count: d.checkins.filter((c) => c.status !== "ERLEDIGT").length || null }, { key: "verlauf", label: "Kommentare & Verlauf" }]} />
      <TabPanel tab="ueberblick" initial={initialTab}>
      {/* e149: Stand von Angebot und Bestellung über die Systeme – dieselbe Kette wie am Vorgang */}
      {chainCases.map((c) => <CaseChain key={c.id} c={c} mocoProjectId={e.mocoProjectId ?? null} linkToCase />)}
      {chainIntake && !final && (a.manage || a.care) && (
        <p className="text-sm muted">Folgeangebot oder Verlängerung: <Link href={`/angebot-bestellung?neu=angebot&kunde=${e.accountId}&rolle=${encodeURIComponent(e.title)}${e.freelancerId ? `&fl=${e.freelancerId}` : `&person=${encodeURIComponent(e.personName)}`}${e.endDate ? `&start=${plusDaysIso(e.endDate, 1)}` : ""}#ohne-dokument`}>Angebot erfassen</Link> · <a href="#vertraege">Angebot aus Vorlage erzeugen</a> · <Link href="/angebot-bestellung">Dokument hochladen</Link></p>
      )}

      {strand && strand.sections.length > 1 && (
        <section className="card" id="strang" aria-label="Strang">
          <div className="flex flex-wrap items-baseline gap-2 mb-2">
            <h2 className="font-semibold">Strang: {strand.person} bei {strand.groupName}</h2>
            <span className="muted text-xs">alle Abschnitte in zeitlicher Folge – ein Klick öffnet den Abschnitt; umrandet ist der, den du gerade siehst</span>
          </div>
          <ol className="flex flex-wrap items-stretch gap-2 list-none p-0 m-0">
            {strand.sections.map((x, i) => (
              <li key={x.id} className="flex items-center gap-2">
                {i > 0 && <span aria-hidden="true" className="muted">→</span>}
                <Link href={x.href} className="no-underline" aria-current={x.current ? "page" : undefined} style={{ display: "block", padding: ".35rem .6rem", borderRadius: 8, border: x.current ? "2px solid var(--accent, #2b59c3)" : "1px solid var(--border)", background: x.current ? "var(--surface-2)" : undefined, minWidth: "9rem" }}>
                  <span className="text-xs muted">{sectionLabel[x.kind]} · {x.status}{x.current ? " · diese Seite" : ""}</span>
                  <span className="block text-sm" style={{ fontWeight: x.current ? 600 : 400 }}>{x.label.length > 42 ? `${x.label.slice(0, 40)}…` : x.label}</span>
                  <span className="block text-xs muted">{x.start ? fmtDate(x.start) : "?"} – {x.end ? fmtDate(x.end) : "offen"}</span>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      )}

      {/* Überblick */}
      <section className="card" id="stammdaten">
        <dl className="text-sm grid sm:grid-cols-3 gap-x-6 gap-y-2">
          <div><dt className="muted">Verantwortlicher BD</dt><dd>{e.bdName}</dd></div>
          <div><dt className="muted">Vertragslage</dt><dd style={procOk ? undefined : { color: "#b7791f" }}>{vertrag}</dd></div>
          <div><dt className="muted">Verlängerung</dt><dd>{derived.successor && derived.successor.kind !== "ANGEBOT" ? `Folgeabschnitt ab ${derived.successor.start ? fmtDate(derived.successor.start) : "?"} – nichts zu klären` : openRenewal ? `${renewalStatusLabel[openRenewal.status]} (Auslöser ${fmtDate(openRenewal.triggerDate)})` : e.pingDate ? `Klärung ab ${fmtDate(e.pingDate)}` : "kein Ende hinterlegt"}{openRenewal?.offerNumber || openRenewal?.offerLink ? <> · Angebot {openRenewal.offerLink ? <a href={openRenewal.offerLink} target="_blank" rel="noreferrer">{openRenewal.offerNumber ?? "öffnen"}</a> : openRenewal.offerNumber}</> : null}</dd></div>
          <div><dt className="muted">Kündigungs-/Optionsfrist</dt><dd>{e.renewalDeadline ? `${fmtDate(e.renewalDeadline)}${e.noticeNote ? ` – ${e.noticeNote}` : ""}` : "unbekannt – bitte klären"}</dd></div>
          <div><dt className="muted">Auftrag/Bestellung (Chance)</dt><dd>{e.orderId ? (d.orders.find((o) => o.id === e.orderId)?.orderReference ?? "verknüpft") : "nicht verknüpft"}</dd></div>
          <div><dt className="muted">Externe Referenz (z. B. Moco)</dt><dd>{e.externalRef ? (/^https?:\/\//.test(e.externalRef) ? <a href={e.externalRef} target="_blank" rel="noreferrer">{e.externalRef}</a> : e.externalRef) : "keine – Stundenzettel laufen in Moco"}</dd></div>
          {e.statusReason && <div className="sm:col-span-3"><dt className="muted">Hinweis zum Status</dt><dd>{e.statusReason}{e.reviewDate ? ` · Prüftermin ${fmtDate(e.reviewDate)}` : ""}</dd></div>}
        </dl>
        {a.manage && !final && (
          <details className="mt-3">
            <summary>Stammdaten bearbeiten</summary>
            <form action={updateEngagementAction} className="grid sm:grid-cols-3 gap-2 mt-2">
              <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="version" value={e.version} /><input type="hidden" name="back" value={back} />
              <div className="sm:col-span-3"><label className="label">Titel</label><input name="title" className="input" defaultValue={e.title} required /></div>
              <div><label className="label">Geplanter Start</label><input type="date" name="plannedStart" className="input" defaultValue={e.plannedStart ?? ""} /></div>
              <div><label className="label">Geplantes Ende</label><input type="date" name="plannedEnd" className="input" defaultValue={e.plannedEnd ?? ""} /></div>
              <div><label className="label">Kündigungs-/Optionsfrist</label><input type="date" name="renewalDeadline" className="input" defaultValue={e.renewalDeadline ?? ""} /></div>
              <div><label className="label">Fristhinweis</label><input name="noticeNote" className="input" defaultValue={e.noticeNote ?? ""} placeholder="z. B. 4 Wochen zum Monatsende" /></div>
              <div><label className="label">Externe Referenz</label><input name="externalRef" className="input" defaultValue={e.externalRef ?? ""} /></div>
              <div>
                <label className="label">Auftrag/Bestellung der Chance</label>
                <select name="orderId" className="input" defaultValue={e.orderId ?? ""}><option value="">–</option>{d.orders.map((o) => <option key={o.id} value={o.id}>{o.orderReference ?? o.id.slice(0, 8)} · {o.status}</option>)}</select>
              </div>
              <div>
                <label className="label">Verantwortlicher BD</label>
                <select name="bdUserId" className="input" defaultValue={e.bdUserId}>{d.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
              </div>
              <div className="sm:col-span-3"><button className="btn btn-small" type="submit">Speichern</button></div>
            </form>
          </details>
        )}
      </section>

      <MocoHintList hints={mocoHints} back={back} />

      {/* Status */}
      {a.manage && !final && (
        <details className="card text-sm" id="status" open={e.status !== "AKTIV"}>
          <summary className="font-semibold" style={{ cursor: "pointer" }}>Status: {engagementStatusLabel[e.status] ?? e.status}{e.status === "AKTIV" ? <span className="muted font-normal"> · pausieren, Ende bestätigen, abbrechen</span> : null}</summary>
          <div className="space-y-3 mt-3">
          <div className="flex flex-wrap gap-4 items-end">
            {["VORBEREITUNG", "GEPLANT"].includes(e.status) && <Btn id={id} version={e.version} back={back} status="AKTIV" label={e.status === "VORBEREITUNG" ? "Start bestätigen → aktiv" : "Start bestätigen"} fields={<div><label className="label">Tatsächlicher Start (heute oder früher)</label><input type="date" name="actualDate" className="input" required defaultValue={e.actualStart ?? (e.plannedStart && e.plannedStart <= today ? e.plannedStart : today)} /></div>} />}
            {e.status === "VORBEREITUNG" && <Btn id={id} version={e.version} back={back} status="GEPLANT" label="Nur auf „geplant“ setzen (Start liegt in der Zukunft)" secondary />}
            {e.status === "GEPLANT" && <Btn id={id} version={e.version} back={back} status="VORBEREITUNG" label="Zurück in Vorbereitung" secondary />}
            {e.status === "PAUSIERT" && <Btn id={id} version={e.version} back={back} status="AKTIV" label="Fortsetzen" />}
            {(e.status === "AKTIV") && <Btn id={id} version={e.version} back={back} status="PAUSIERT" label="Pausieren" secondary fields={<><input name="reason" className="input" placeholder="Grund" /><div><label className="label">Prüftermin</label><input type="date" name="reviewDate" className="input" required /></div></>} />}
            {[...IM_EINSATZ].includes(e.status) && <Btn id={id} version={e.version} back={back} status="ENDET" label="Ende bestätigen" secondary fields={<div><label className="label">Bestätigtes Enddatum</label><input type="date" name="actualDate" className="input" required defaultValue={e.plannedEnd && e.plannedEnd <= today ? e.plannedEnd : today} /></div>} />}
            {e.status === "ENDET" && <Btn id={id} version={e.version} back={back} status="ABGESCHLOSSEN" label="Abschließen" fields={<input name="reason" className="input" placeholder="Abschlussnotiz (optional)" style={{ minWidth: 280 }} />} />}
            {e.status === "ENDET" && <Btn id={id} version={e.version} back={back} status="AKTIV" label="Doch weiter (aktiv)" secondary />}
            {!["ENDET"].includes(e.status) && <Btn id={id} version={e.version} back={back} status="ABGEBROCHEN" label="Abbrechen" secondary fields={<input name="reason" className="input" placeholder="Grund (optional)" />} />}
          </div>
          {!procOk && !e.procurementException && ["VORBEREITUNG", "GEPLANT"].includes(e.status) && (
            <p className="text-xs" style={{ color: "#b7791f" }}>
              Hinweis: Vertragslage {e.procurement.profile ? `unvollständig – es fehlt laut Beschaffungsprofil: ${e.procurement.required.filter((r) => !r.ok).map((r) => `${docSideLabel[r.side]} ${docTypeLabel[r.docType]}`).join(", ")}` : "unbestimmt (kein freigegebenes Beschaffungsprofil am Kunden)"}. Das blockiert den Status nicht – es bleibt als Hinweis sichtbar, bis die Unterlagen nachgetragen sind (Typ einer vorhandenen Unterlage unten korrigierbar).
            </p>
          )}
          </div>
        </details>
      )}

      {/* e92: Timesheets */}
      {(tsRows.length > 0 || tsOwn || tsBoard) && (
        <section className="card" id="timesheets">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="font-semibold">Timesheets</h2>
            {(tsOwn || tsBoard) && <Link href={tsBoard && !tsOwn ? "/abrechnung" : "/timesheets"} className="link text-sm ml-auto">{tsBoard && !tsOwn ? "Zur Monatstafel" : "Timesheet hochladen"}</Link>}
          </div>
          {tsRows.length === 0 ? <p className="empty text-sm">Noch kein Timesheet hochgeladen.</p> : (
            <ul className="text-sm mt-1 space-y-1">
              {tsRows.map((t) => (
                <li key={t.id}>{tsMod.monthLabel(t.month)}: <span className="status" data-tone={t.status === "BESTAETIGT" ? "ok" : "warn"}>{t.billedAt ? "abgerechnet" : tsMod.statusLabel[t.status] ?? t.status}</span> {t.confirmedHours ?? t.readHours ? <span className="muted">· {Number(t.confirmedHours ?? t.readHours).toLocaleString("de-DE")} h</span> : null}{t.spWebUrl ? <> · <a href={t.spWebUrl} className="link" target="_blank" rel="noreferrer">SharePoint</a></> : null}</li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Betreuung */}
      <section className="card" id="betreuung">
        <h2 className="font-semibold mb-2">Betreuung</h2>
        <ul className="text-sm space-y-1">
          {d.cares.map((c) => (
            <li key={c.id} className={c.toDate ? "muted" : ""}>{careRoleLabel[c.role] ?? c.role}: <strong>{c.name}</strong> seit {fmtDate(c.fromDate)}{c.toDate ? ` bis ${fmtDate(c.toDate)}${c.endedReason ? ` (${c.endedReason})` : ""}` : ""} · erteilt von {c.grantedName}{c.handoverWorkItemId ? <> · <Link href={`/aufgaben/${c.handoverWorkItemId}`}>Übergabe</Link></> : ""}</li>
          ))}
          {d.cares.length === 0 && <li className="muted">Noch keine Betreuung zugeordnet.</li>}
        </ul>
        {!final && (a.manage || a.care) && (
          <details className="mt-3">
            <summary title="Betreuung übergeben (Aufgabe mit Annahme)">Betreuung übergeben<span className="sum-note"> (Aufgabe mit Annahme)</span></summary>
            <form action={requestCareHandoverAction} className="grid sm:grid-cols-2 gap-2 mt-2">
              <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="back" value={`${back}#betreuung`} />
              <div><label className="label">Funktion</label><select name="role" className="input" defaultValue="CUSTOMER_CARE"><option value="CUSTOMER_CARE">Kundenbetreuung</option><option value="FREELANCER_CARE">Freelancer-Betreuung</option></select></div>
              <div>
                <label className="label">An</label>
                <select name="target" className="input" defaultValue="">
                  <option value="" disabled>bitte wählen</option>
                  {targets.teams.map((t) => <option key={t.id} value={`team:${t.id}`}>{t.name} (Team)</option>)}
                  {targets.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
              <div className="sm:col-span-2"><label className="label">Grund</label><input name="reason" className="input" /></div>
              <div><label className="label">Relevante Kontakte</label><input name="contacts" className="input" /></div>
              <div><label className="label">Erlaubte Gesprächshistorie</label><input name="history" className="input" /></div>
              <div><label className="label">Offene Zusagen / Risiken</label><input name="commitments" className="input" /></div>
              <div><label className="label">Nächste Aufgabe / Termin</label><input name="nextStep" className="input" /></div>
              <div><label className="label">Annahme bis</label><input type="date" name="dueDate" className="input" /></div>
              <div className="sm:col-span-2"><button className="btn btn-small" type="submit">Übergabe anfragen</button></div>
            </form>
          </details>
        )}
        {a.manage && !final && (
          <details className="mt-2">
            <summary title="Direkt umstellen (ohne Übergabe, z. B. Korrektur)">Direkt umstellen<span className="sum-note"> (ohne Übergabe, z. B. Korrektur)</span></summary>
            <form action={setCareDirectAction} className="flex flex-wrap gap-2 items-end mt-2">
              <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="back" value={`${back}#betreuung`} />
              <select name="role" className="input" defaultValue="CUSTOMER_CARE" aria-label="Funktion"><option value="CUSTOMER_CARE">Kundenbetreuung</option><option value="FREELANCER_CARE">Freelancer-Betreuung</option></select>
              <select name="userId" className="input" defaultValue="" aria-label="Person"><option value="">– beenden ohne Nachfolge –</option>{d.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
              <input name="reason" className="input" placeholder="Grund" />
              <button className="btn btn-secondary btn-small" type="submit">Umstellen</button>
            </form>
          </details>
        )}
      </section>

      </TabPanel>
      <TabPanel tab="vertrag" initial={initialTab}>
      {/* Verträge */}
      <section className="card" id="vertraege">
        <div className="flex flex-wrap items-baseline gap-2 mb-2">
          <h2 className="font-semibold">Verträge und Bestellungen</h2>
          <span className="muted text-xs">Zwei Vertragsseiten, getrennt von den Dokumenten. {e.procurement.profile ? `Pflicht laut Profil: ${e.procurement.required.map((r) => `${docSideLabel[r.side]} ${docTypeLabel[r.docType]}${r.ok ? " ✓" : ""}`).join(", ") || "keine"}.` : <>Kein freigegebenes Beschaffungsprofil – <Link href={`/kunden/${e.accountId}#beschaffungsprofil`}>am Kunden pflegen</Link>.</>}</span>
        </div>
        {offerBase && !final && (a.manage || a.care) && (
          <details className="mb-3" id="angebot-erzeugen" style={{ border: "1px solid var(--border)", borderRadius: 8, padding: ".5rem .75rem" }}>
            <summary className="text-sm cursor-pointer font-semibold">Angebot für {personName} erzeugen</summary>
            {offerBase.options.length === 0 ? <p className="muted text-sm mt-2">Noch keine Grundlage: Lege das letzte Angebot unter Kunden › {e.accountName} › Angebote oder eine Vorlage unter Vorlagen › Angebot Kunde ab (Excel).</p> : (
              <form action={generateOfferAction} className="grid sm:grid-cols-4 gap-2 mt-2 text-sm">
                <input type="hidden" name="engagementId" value={e.id} /><input type="hidden" name="back" value={`${back}#vertraege`} />
                <div className="sm:col-span-2"><label className="label" htmlFor="ofBase">Grundlage</label><select id="ofBase" name="basePick" className="select" required defaultValue={offerBase.preselect ?? ""}><option value="" disabled>Bitte wählen …</option>{offerBase.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></div>
                <div><label className="label" htmlFor="ofNo">Angebotsnummer (aus Moco)</label><input id="ofNo" name="offerNumber" className="input" required minLength={3} maxLength={100} placeholder="z. B. VCA-M26-11_0011" /></div>
                <div><label className="label" htmlFor="ofDate">Angebotsdatum</label><input id="ofDate" type="date" name="offerDate" className="input" defaultValue={new Date().toISOString().slice(0, 10)} /></div>
                <div><label className="label" htmlFor="ofFrom">Zeitraum von</label><input id="ofFrom" type="date" name="from" className="input" required defaultValue={offerFrom} /></div>
                <div><label className="label" htmlFor="ofTo">bis</label><input id="ofTo" type="date" name="until" className="input" required defaultValue={offerUntil} /></div>
                <div><label className="label" htmlFor="ofPd">Personentage</label><input id="ofPd" name="personDays" className="input" inputMode="numeric" placeholder="leer = wie Grundlage" /></div>
                <div><label className="label" htmlFor="ofRate">Tagessatz</label><input id="ofRate" name="dailyRate" className="input" inputMode="decimal" defaultValue={offerRate} placeholder="leer = wie Grundlage" /></div>
                <div className="sm:col-span-4 flex flex-wrap items-center gap-3"><PendingButton className="btn btn-small" busy="Erzeuge Angebot …">Angebot erzeugen und ablegen</PendingButton><span className="muted text-xs">Kopiert die Grundlage und ändert nur Nummer, Datum, Zeitraum, Personentage und Tagessatz. Ablage: Kunden › {e.accountName} › Angebote › Jahr. Bitte vor dem Versand in Excel prüfen.{offerBase.templates === 0 ? " Eine leere Vorlage erscheint hier, sobald sie als Excel-Datei (.xlsx) in SharePoint unter Vorlagen › Angebot Kunde liegt." : ""}{lastPeriod?.rateUnit === "STUNDE" && lastPeriod.vk ? ` Tagessatz vorbelegt mit 8 × ${lastPeriod.vk.replace(".", ",")} €/Stunde.` : ""}</span></div>
              </form>
            )}
          </details>
        )}
        {cd && (
          <details className="mb-3" id="vertrag-erzeugen" style={{ border: "1px solid var(--border)", borderRadius: 8, padding: ".5rem .75rem" }}>
            <summary className="text-sm cursor-pointer font-semibold">Projekteinzelvertrag mit {cd.freelancerName} erzeugen</summary>
            <p className="muted text-xs mt-1">Füllt die freigegebene Vorlage ({cd.variant === "GESELLSCHAFT" ? "Gesellschaft" : "Einzelperson"}) und legt das Dokument als Entwurf hier ab. Der Vertrag steht unter dem Vorbehalt, dass der Endkunde beauftragt. Herunterladen, prüfen, unterschreiben, versenden – die Vorlage enthält keine Unterschrift.</p>
            {cd.missingProfile.length > 0 && <p className="text-sm mt-1" style={{ color: "#b7791f" }}>Im <Link href={`/besetzung/freelancer/${cd.freelancerId}#profil`}>Freelancer-Profil</Link> fehlt noch: {cd.missingProfile.join(", ")}.</p>}
            <form action={generateContractAction.bind(null, e.id)} className="grid sm:grid-cols-3 gap-2 mt-2 text-sm">
              <div><label className="label">Rolle</label><input name="rolle" className="input" required defaultValue={cd.rolle} /></div>
              <div className="sm:col-span-2"><label className="label">Leistungsbereich („im Bereich …“)</label><input name="leistungsbereich" className="input" required defaultValue={cd.leistungsbereich} /></div>
              <div className="sm:col-span-3"><label className="label">Aufgaben (eine je Zeile)</label><textarea name="aufgaben" className="textarea" rows={5} required defaultValue={cd.aufgaben} /></div>
              <div className="sm:col-span-2"><label className="label">Endkunde</label><input name="endkunde" className="input" required defaultValue={cd.endkunde} /></div>
              <div><label className="label">Ort des Endkunden</label><input name="endkundeOrt" className="input" required defaultValue={cd.endkundeOrt} /></div>
              <div><label className="label">Beginn</label><input type="date" name="beginn" className="input" required defaultValue={cd.beginn} /></div>
              <div><label className="label">Ende</label><input type="date" name="ende" className="input" required defaultValue={cd.ende} /></div>
              <div><label className="label">Beauftragung des Endkunden bis</label><input type="date" name="bedingungFrist" className="input" required defaultValue={cd.bedingungFrist} /></div>
              <div><label className="label">Kontingent (Projekttage)</label><input name="kontingentTage" className="input" inputMode="numeric" required defaultValue={cd.kontingentTage} /></div>
              <div><label className="label">Stunden je Projekttag</label><input name="stundenJeProjekttag" className="input" inputMode="numeric" required defaultValue={cd.stundenJeProjekttag} /></div>
              <div><label className="label">Stundensatz (EUR)</label><input name="stundensatz" className="input" inputMode="decimal" required defaultValue={cd.stundensatz} /></div>
              <div><label className="label">Vor-Ort-Einsätze in</label><input name="einsatzort" className="input" required defaultValue={cd.einsatzort} /></div>
              <div><label className="label">Zahlungsziel (Tage)</label><input name="zahlungszielTage" className="input" inputMode="numeric" required defaultValue={cd.zahlungszielTage} /></div>
              <div><label className="label">Kündigungsfrist (Kalendertage)</label><input name="kuendigungsfristTage" className="input" inputMode="numeric" required defaultValue={cd.kuendigungsfristTage} /></div>
              <div><label className="label">Ort</label><input name="ort" className="input" required defaultValue={cd.ort} /></div>
              <div><label className="label">Datum</label><input type="date" name="datum" className="input" required defaultValue={cd.datum} /></div>
              <div className="sm:col-span-3"><button className="btn btn-small" type="submit">Vertrag erzeugen</button></div>
            </form>
          </details>
        )}
        {d.documents.length === 0 ? <p className="empty">Noch keine Unterlage verknüpft.</p> : (
          <ul className="text-sm space-y-2">
            {d.documents.map((doc) => (
              <li key={doc.id} className="flex flex-wrap items-baseline gap-2">
                <strong>{doc.title}</strong><span className="status">{signedStatusLabel[doc.signedStatus] ?? doc.signedStatus}</span>
                <span className="muted text-xs">{docSideLabel[doc.side]} · {docTypeLabel[doc.docType]}{doc.versionLabel ? ` · ${doc.versionLabel}` : ""}{doc.reference ? ` · Nr. ${doc.reference}` : ""}{doc.validFrom || doc.validTo ? ` · ${fmtDate(doc.validFrom)} – ${fmtDate(doc.validTo)}` : ""}</span>
                {doc.sourceId && <Link href={`/quellen/${doc.sourceId}`} className="text-xs">Dokument</Link>}
                {doc.link && <a href={doc.link} target="_blank" rel="noreferrer" className="text-xs">Ablage</a>}
                {!!doc.suggestion && (doc.suggestion as { docType?: string; extractStatus?: string }).extractStatus === "LEER" && <span className="text-xs" style={{ color: "#b7791f" }}>Scan – nicht ausgewertet</span>}
                {a.manage && !final && (
                  <form action={setContractDocumentStatusAction} className="inline-flex flex-wrap gap-1 items-center">
                    <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="documentId" value={doc.id} /><input type="hidden" name="version" value={doc.version} /><input type="hidden" name="back" value={`${back}#vertraege`} />
                    <select name="side" className="input" defaultValue={doc.side} aria-label="Seite"><option value="KUNDE">Kunde ↔ Verve</option>{e.freelancerId && <option value="FREELANCER">Verve ↔ Freelancer</option>}</select>
                    <select name="docType" className="input" defaultValue={doc.docType} aria-label="Typ">{docTypeValues.map((t) => <option key={t} value={t}>{docTypeLabel[t]}</option>)}</select>
                    <select name="signedStatus" className="input" defaultValue={doc.signedStatus} aria-label="Status"><option value="ENTWURF">Entwurf</option><option value="VERSENDET">versendet</option><option value="UNTERSCHRIEBEN">unterschrieben</option><option value="GEKUENDIGT">gekündigt</option></select>
                    {!doc.sourceId && !doc.link && <input name="link" className="input" placeholder="Link zum Beleg" />}
                    <button className="btn btn-secondary btn-small" type="submit">Korrigieren</button>
                  </form>
                )}
                {(a.manage || a.care) && !final && ["ENTWURF", "VERSENDET"].includes(doc.signedStatus) && ["EINZELBEAUFTRAGUNG", "NACHTRAG", "RAHMENVERTRAG", "NDA"].includes(doc.docType) && (
                  <form action={uploadSignedVersionAction} className="inline-flex flex-wrap gap-1 items-center">
                    <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="documentId" value={doc.id} /><input type="hidden" name="back" value={`${back}#vertraege`} />
                    <input type="file" name="file" required className="text-xs" aria-label="Unterschriebene Fassung" accept=".pdf,.docx,.doc,.png,.jpg" />
                    <PendingButton className="btn btn-small" busy="Lade hoch …">Unterschriebene Fassung hochladen</PendingButton>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
        {!final && (a.manage || a.care) && (
          <>
            <p className="text-sm mt-3 muted">Neue Bestellung oder Verlängerungsangebot? <Link href="/angebot-bestellung">Unter „Angebot &amp; Bestellung“ hochladen</Link> – das legt Periode, Moco und Ablage mit an. Die Wege darunter sind für sonstige Unterlagen und Korrekturen.</p>
            {spFiles && (
              <details className="mt-3" open={spFiles.groups.length > 0 && d.documents.length === 0}>
                <summary>Aus SharePoint übernehmen</summary>
                {spFiles.error ? <p className="text-sm mt-2" style={{ color: "#b7791f" }}>SharePoint nicht erreichbar: {spFiles.error}</p> : spFiles.groups.length === 0 ? <p className="muted text-sm mt-2">In den SharePoint-Ordnern von {e.accountName}{e.freelancerId ? ` und ${e.freelancerName}` : ""} liegen noch keine Dateien.</p> : (
                  <form action={addSharePointDocumentAction} className="flex flex-wrap gap-2 items-end mt-2 text-sm">
                    <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="back" value={`${back}#vertraege`} />
                    <div>
                      <label className="label" htmlFor="spPick">Datei</label>
                      <select id="spPick" name="pick" className="select" required defaultValue="" style={{ width: "26rem" }}>
                        <option value="" disabled>Bitte wählen …</option>
                        {spFiles.groups.map((g) => <optgroup key={g.kind} label={g.label}>{g.files.map((f) => <option key={f.value} value={f.value}>{f.name}</option>)}</optgroup>)}
                      </select>
                    </div>
                    <div><label className="label" htmlFor="spStatus">Status</label><select id="spStatus" name="signedStatus" className="select" defaultValue=""><option value="">wie Ordner</option><option value="ENTWURF">Entwurf</option><option value="VERSENDET">versendet</option><option value="UNTERSCHRIEBEN">unterschrieben</option></select></div>
                    <div><label className="label" htmlFor="spRef">Nummer (optional)</label><input id="spRef" name="reference" className="input" style={{ width: "11rem" }} /></div>
                    <div><label className="label" htmlFor="spEnd">Neues Ende (bei Angebot)</label><input id="spEnd" type="date" name="newEnd" className="input" defaultValue={openRenewal?.proposedTo ?? undefined} /></div>
                    <PendingButton className="btn btn-small" busy="Übernehme …">Übernehmen</PendingButton>
                    <p className="muted text-xs" style={{ flexBasis: "100%" }}>Seite und Typ folgen dem Ordner (Bestellungen → Bestellung, Rahmen und Einkauf → Rahmenvertrag, Freelancer › Verträge → Einzelbeauftragung); korrigierbar über „Korrigieren“. Ein Angebot mit neuem Ende setzt die Verlängerung auf „angeboten“ – Nummer aus dem Dateinamen, falls nicht eingetragen.</p>
                  </form>
                )}
              </details>
            )}
            <details className="mt-3">
              <summary title="Unterlage hinzufügen (Datei oder Link)">Unterlage hinzufügen<span className="sum-note"> (Datei oder Link)</span></summary>
              <form action={addContractDocumentAction} className="grid sm:grid-cols-3 gap-2 mt-2" encType="multipart/form-data">
                <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="back" value={`${back}#vertraege`} />
                <div><label className="label">Seite</label><select name="side" className="input" defaultValue={firstMissing?.side ?? "KUNDE"}><option value="KUNDE">Kunde ↔ Verve</option>{e.freelancerId && <option value="FREELANCER">Verve ↔ Freelancer</option>}</select></div>
                <div><label className="label">Typ {firstMissing ? "(vorbelegt: nächste fehlende Pflichtunterlage)" : ""}</label><select name="docType" className="input" defaultValue={firstMissing?.docType ?? "BESTELLUNG"}>{docTypeValues.map((t) => <option key={t} value={t}>{docTypeLabel[t]}</option>)}</select></div>
                <div><label className="label">Status</label><select name="signedStatus" className="input" defaultValue="ENTWURF"><option value="ENTWURF">Entwurf</option><option value="VERSENDET">versendet</option><option value="UNTERSCHRIEBEN">unterschrieben (Beleg nötig)</option></select></div>
                <div className="sm:col-span-2"><label className="label">Titel</label><input name="title" className="input" required /></div>
                <div><label className="label">Version / Stand</label><input name="versionLabel" className="input" /></div>
                <div><label className="label">Nummer</label><input name="reference" className="input" /></div>
                <div><label className="label">Gültig ab</label><input type="date" name="validFrom" className="input" /></div>
                <div><label className="label">Gültig bis</label><input type="date" name="validTo" className="input" /></div>
                <div className="sm:col-span-2"><label className="label">Datei (PDF, DOCX, TXT …)</label><input type="file" name="file" className="input" /></div>
                <div><label className="label">oder Link zum führenden Ablageort</label><input name="link" className="input" /></div>
                <div className="sm:col-span-3"><label className="label">Prüfnotiz</label><input name="reviewNote" className="input" /></div>
                <div className="sm:col-span-3"><button className="btn btn-small" type="submit">Speichern</button> <span className="muted text-xs">Aus dem Dateitext wird ein Typ vorgeschlagen; Scans werden erkannt, aber nicht ausgewertet.</span></div>
              </form>
            </details>
            {d.otherAccountDocuments.length > 0 && (
              <details className="mt-2">
                <summary>Bestehende Unterlage des Kunden verknüpfen ({d.otherAccountDocuments.length})</summary>
                <ul className="text-sm mt-2 space-y-1">
                  {d.otherAccountDocuments.map((doc) => (
                    <li key={doc.id} className="flex flex-wrap gap-2 items-center">
                      {doc.title} · {docSideLabel[doc.side]} · {docTypeLabel[doc.docType]} · {signedStatusLabel[doc.signedStatus]}
                      <form action={linkContractDocumentAction}><input type="hidden" name="engagementId" value={id} /><input type="hidden" name="documentId" value={doc.id} /><input type="hidden" name="back" value={`${back}#vertraege`} /><button className="btn btn-secondary btn-small" type="submit">Verknüpfen</button></form>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </section>

      {/* Konditionen */}
      <section className="card" id="konditionen">
        <h2 className="font-semibold mb-2">Konditionen und Perioden</h2>
        <div className="table-wrap"><table className="list text-sm">
          <thead><tr><th>Art</th><th>Gültig</th><th>EK</th><th>VK</th><th>Umfang</th><th>Quelle</th><th>Bestätigt</th></tr></thead>
          <tbody>
            {d.periods.map((p) => (
              <tr key={p.id} className={p.supersededById ? "muted" : ""}>
                <td>{p.kind === "BESTAETIGT" ? "bestätigt" : "Plan"}{p.supersededById ? " (abgelöst)" : ""}</td>
                <td>{fmtDate(p.validFrom)} – {p.validTo ? fmtDate(p.validTo) : "offen"}</td>
                <td>{eur(p.ek, p.rateUnit)}</td>
                <td>{eur(p.vk, p.rateUnit)}</td>
                <td>{p.scopeAmount ? `${p.scopeAmount} ${scopeUnitLabel[p.scopeUnit ?? ""] ?? ""}` : "–"}</td>
                <td>{p.source ?? "–"}{p.note ? ` · ${p.note}` : ""}</td>
                <td>{p.confirmedName ? `${p.confirmedName}, ${fmtDate(p.confirmedAt)}` : "–"}{lastPeriod?.id === p.id ? <span className="status" style={{ marginLeft: 6 }}>gilt</span> : null}
                  {a.manage && !final && p.kind === "PLAN" && d.periods.length > 1 && (
                    <form action={removePeriodAction} className="inline-block" style={{ marginLeft: 6 }}>
                      <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="periodId" value={p.id} /><input type="hidden" name="back" value={`${back}#konditionen`} />
                      <button className="btn btn-secondary btn-small" type="submit" title="Plan-Periode entfernen; was sie abgelöst hatte, gilt wieder">Entfernen</button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
        {a.manage && !final && (
          <>
          <details className="mt-3" open={false} id="konditionen-aendern" style={{ border: "1px solid var(--border)", borderRadius: 8, padding: ".5rem .75rem" }}>
            <summary className="text-sm cursor-pointer font-semibold">Konditionen ändern (neuer Satz ab …) <span className="muted font-normal">– Korrektur; neue Bestellungen über „Angebot &amp; Bestellung“</span></summary>
            <form action={changeConditionsAction} className="flex flex-wrap items-end gap-2 mt-2 text-sm">
              <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="back" value={`${back}#konditionen`} />
              <div><label className="label" htmlFor="ccFrom">Gilt ab</label><input id="ccFrom" type="date" name="validFrom" className="input" required defaultValue={lastPeriod && lastPeriod.validFrom > new Date().toISOString().slice(0, 10) ? lastPeriod.validFrom : undefined} /></div>
              <div><label className="label" htmlFor="ccVk">VK neu</label><input id="ccVk" name="vk" className="input" inputMode="decimal" style={{ width: "9rem" }} placeholder={lastPeriod?.vk ? `bisher ${lastPeriod.vk.replace(".", ",")}` : "z. B. 121,08"} /></div>
              {e.freelancerId && <div><label className="label" htmlFor="ccEk">EK neu</label><input id="ccEk" name="ek" className="input" inputMode="decimal" style={{ width: "9rem" }} placeholder={lastPeriod?.ek ? `bisher ${lastPeriod.ek.replace(".", ",")}` : "leer = unverändert"} /></div>}
              <div><label className="label" htmlFor="ccUnit">je</label><select id="ccUnit" name="rateUnit" className="input" defaultValue={lastPeriod?.rateUnit ?? "TAG"}><option value="STUNDE">Stunde</option><option value="TAG">Tag</option></select></div>
              <div><label className="label" htmlFor="ccScope">Kontingent/Umfang</label><input id="ccScope" type="number" name="scopeAmount" className="input" style={{ width: "7rem" }} placeholder="unverändert" /></div>
              <div><label className="label" htmlFor="ccScopeUnit">Einheit</label><select id="ccScopeUnit" name="scopeUnit" className="input" defaultValue={lastPeriod?.scopeUnit ?? "TAGE_GESAMT"}>{Object.entries(scopeUnitLabel).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
              <PendingButton className="btn btn-small" busy="Speichere …">Speichern</PendingButton>
              <span className="muted text-xs" style={{ flexBasis: "100%" }}>Gilt bis zum Ende des Einsatzes und ist sofort bestätigt. Leere Felder bleiben wie bisher. Backoffice und Sales Operations bekommen die Übergabe „Konditionen geändert“.</span>
            </form>
          </details>
          <details className="mt-2">
            <summary className="muted text-sm" title="Erweitert: Periode von Hand anlegen (Korrektur)">Erweitert: Periode von Hand anlegen<span className="sum-note"> (Korrektur)</span></summary>
            <form action={addPeriodAction} className="grid sm:grid-cols-4 gap-2 mt-2">
              <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="back" value={`${back}#konditionen`} />
              <div><label className="label">Art</label><select name="kind" className="input" defaultValue="BESTAETIGT"><option value="PLAN">Plan</option><option value="BESTAETIGT">bestätigt</option></select></div>
              <div><label className="label">Gültig ab</label><input type="date" name="validFrom" className="input" required /></div>
              <div><label className="label">Gültig bis</label><input type="date" name="validTo" className="input" /></div>
              <div><label className="label">je</label><select name="rateUnit" className="input" defaultValue={lastPeriod?.rateUnit ?? "TAG"}><option value="TAG">Tag</option><option value="STUNDE">Stunde</option></select></div>
              <div><label className="label">EK</label><input name="ek" className="input" inputMode="decimal" /></div>
              <div><label className="label">VK</label><input name="vk" className="input" inputMode="decimal" /></div>
              <div><label className="label">Umfang</label><input type="number" name="scopeAmount" className="input" /></div>
              <div><label className="label">Einheit</label><select name="scopeUnit" className="input" defaultValue={lastPeriod?.scopeUnit ?? "TAGE_GESAMT"}>{Object.entries(scopeUnitLabel).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
              <div><label className="label">Löst ab</label><select name="supersedesId" className="input" defaultValue=""><option value="">–</option>{d.periods.filter((p) => !p.supersededById).map((p) => <option key={p.id} value={p.id}>{fmtDate(p.validFrom)} – {p.validTo ? fmtDate(p.validTo) : "offen"} ({p.kind})</option>)}</select></div>
              <div className="sm:col-span-2"><label className="label">Quelle / Notiz</label><input name="source" className="input" placeholder="z. B. Nachtrag 1 vom …" /></div>
              <label className="text-sm flex items-center gap-2 self-end"><input type="checkbox" name="correction" value="on" /> Korrektur (Überlappung bewusst)</label>
              <div className="sm:col-span-4"><button className="btn btn-small" type="submit">Periode anlegen</button></div>
            </form>
          </details>
          </>
        )}
      </section>

      </TabPanel>
      <TabPanel tab="betreuung" initial={initialTab}>
      {/* Check-ins */}
      <section className="card" id="checkins">
        <h2 className="font-semibold mb-2">Check-ins</h2>
        {d.checkins.length === 0 && <p className="muted text-sm">Noch keine Check-ins.</p>}
        <ul className="space-y-3 text-sm">
          {d.checkins.map((c) => {
            const open = ["FAELLIG", "ANGEFRAGT", "GEPLANT"].includes(c.status);
            const may = a.manage || c.ownerUserId === actor.userId;
            return (
              <li key={c.id} className="border rounded-md p-2" style={{ borderColor: open && c.dueDate < new Date().toISOString().slice(0, 10) ? RED : "var(--border)" }}>
                <div className="flex flex-wrap gap-2 items-baseline">
                  <strong>{c.side === "KUNDE" ? "Kunde" : "Freelancer"}</strong><span className="status">{checkinStatusLabel[c.status] ?? c.status}</span>
                  <span className="muted text-xs">fällig {fmtDate(c.dueDate)} · {c.ownerName}{c.scheduledAt ? ` · geplant ${fmtDateTime(c.scheduledAt)}` : ""}{c.heldAt ? ` · geführt ${fmtDateTime(c.heldAt)}` : ""}{c.participants ? ` · ${c.participants}` : ""}</span>
                </div>
                {c.note && <div style={{ whiteSpace: "pre-wrap" }}>{c.note}</div>}
                {c.risks && <div><span className="muted">Risiken:</span> {c.risks}</div>}
                {c.openPoints && <div><span className="muted">Offene Punkte:</span> {c.openPoints}</div>}
                {c.nextStep && <div><span className="muted">Nächste Maßnahme:</span> {c.nextStep}</div>}
                {c.salesHint && <div><span className="muted">Sales-Hinweis:</span> {c.salesHint}{c.salesSignalId ? <> · <Link href={`/setups/${e.setupId}`}>als Signal zur Prüfung</Link></> : " (nicht als Signal angelegt – BD informiert)"}</div>}
                {open && may && !final && (
                  <details className="mt-1">
                    <summary>Bearbeiten</summary>
                    <form action={checkinAction} className="grid sm:grid-cols-3 gap-2 mt-2">
                      <input type="hidden" name="checkinId" value={c.id} /><input type="hidden" name="version" value={c.version} /><input type="hidden" name="back" value={`${back}#checkins`} />
                      <div><label className="label">Aktion</label><select name="action" className="input" defaultValue="ERLEDIGEN"><option value="ANFRAGEN">angefragt</option><option value="TERMINIEREN">terminieren</option><option value="ERLEDIGEN">erledigt (Gespräch geführt)</option><option value="VERSCHIEBEN">verschieben</option><option value="ABSAGEN">entfällt</option></select></div>
                      <div><label className="label">Geplanter Termin</label><input type="datetime-local" name="scheduledAt" className="input" /></div>
                      <div><label className="label">Tatsächlicher Termin</label><input type="datetime-local" name="heldAt" className="input" /></div>
                      <div><label className="label">Neues Datum (verschieben)</label><input type="date" name="newDueDate" className="input" /></div>
                      <div><label className="label">Teilnehmer</label><input name="participants" className="input" defaultValue={c.participants ?? ""} /></div>
                      <div><label className="label">Grund (verschieben/entfällt)</label><input name="reason" className="input" /></div>
                      <div className="sm:col-span-3"><label className="label">Ergebnis (sachlich)</label><textarea name="note" className="input" rows={2} /></div>
                      <div><label className="label">Risiken</label><input name="risks" className="input" /></div>
                      <div><label className="label">Offene Punkte</label><input name="openPoints" className="input" /></div>
                      <div><label className="label">Nächste Maßnahme</label><input name="nextStep" className="input" /></div>
                      <div className="sm:col-span-3"><label className="label">Sales-Hinweis (wird als Signal zur Prüfung an den BD gegeben)</label><input name="salesHint" className="input" placeholder="z. B. Bereich plant ab Q2 zwei weitere Rollen" /></div>
                      <div className="sm:col-span-3"><button className="btn btn-small" type="submit">Speichern</button></div>
                    </form>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
        {!final && (a.manage || a.care) && (
          <details className="mt-3">
          <summary className="muted text-sm" style={{ cursor: "pointer" }}>Check-in anlegen</summary>
          <form action={createCheckinAction} className="flex flex-wrap gap-2 items-end mt-2">
            <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="back" value={`${back}#checkins`} />
            <select name="side" className="input" defaultValue="KUNDE" aria-label="Seite"><option value="KUNDE">Kunde</option><option value="FREELANCER">Freelancer</option></select>
            <div><label className="label">Fällig</label><input type="date" name="dueDate" className="input" required /></div>
            <input name="note" className="input" placeholder="Anlass (optional)" />
            <button className="btn btn-secondary btn-small" type="submit">Check-in anlegen</button>
          </form>
          </details>
        )}
      </section>

      {/* Ansprechpartner für Verlängerung und Bestellung */}
      <section className="card space-y-2" id="ansprechpartner">
        <h2 className="font-semibold">Verlängerung läuft über</h2>
        <dl className="text-sm grid gap-x-4 gap-y-1" style={{ gridTemplateColumns: "max-content 1fr" }}>
          <dt className="muted">fachlich beim Kunden</dt>
          <dd>{e.contacts.renewal ? <>{e.contacts.renewal.name}{e.contacts.renewal.role ? <span className="muted"> · {e.contacts.renewal.role}</span> : null}{e.contacts.renewal.email ? <> · <a href={`mailto:${e.contacts.renewal.email}`}>{e.contacts.renewal.email}</a></> : null}{e.contacts.renewal.phone ? <> · {e.contacts.renewal.phone}</> : null}</> : <span style={{ color: "#b7791f" }}>offen</span>}</dd>
          <dt className="muted">Bestellung/Vertrag</dt>
          <dd>{e.contacts.order ? <>{e.contacts.order.name}{e.contacts.order.email ? <> · <a href={`mailto:${e.contacts.order.email}`}>{e.contacts.order.email}</a></> : null}</> : <span className="muted">wie fachlich bzw. offen</span>}</dd>
          <dt className="muted">bei Verve spricht an</dt>
          <dd>{e.contacts.approach ? approachLabel[e.contacts.approach] : <span className="muted">offen</span>}</dd>
        </dl>
        <p className="muted text-xs">{e.contacts.source === "EINSATZ" ? "Am Einsatz abweichend festgelegt; leere Felder folgen der Vorgabe des Projekts." : e.contacts.source === "SETUP" ? "Vorgabe des Projekts." : "Weder am Einsatz noch am Projekt hinterlegt."}{" "}<Link href={`/setups/${e.setupId}#verlaengerung`}>Vorgabe im Projekt</Link></p>
        {canContacts && (
          <details>
            <summary className="text-sm cursor-pointer">Ändern</summary>
            <form action={engagementContactsAction.bind(null, e.id)} className="flex flex-wrap gap-3 items-end text-sm mt-2">
              <label className="space-y-1"><span className="block muted text-xs">fachlich über</span>
                <select name="renewalContactPersonId" className="input" defaultValue={e.renewalContactPersonId ?? ""}>
                  <option value="">{setupDefault.renewal ? `Vorgabe: ${setupDefault.renewal.name}` : "– Vorgabe des Projekts (leer) –"}</option>
                  {d.persons.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
                </select>
              </label>
              <label className="space-y-1"><span className="block muted text-xs">Bestellung/Vertrag über</span>
                <select name="orderContactPersonId" className="input" defaultValue={e.orderContactPersonId ?? ""}>
                  <option value="">{setupDefault.order ? `Vorgabe: ${setupDefault.order.name}` : "– Vorgabe des Projekts (leer) –"}</option>
                  {d.persons.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
                </select>
              </label>
              <label className="space-y-1"><span className="block muted text-xs">wer spricht an</span>
                <select name="renewalApproach" className="input" defaultValue={e.renewalApproach ?? ""}>
                  <option value="">{setupDefault.approach ? `Vorgabe: ${approachLabel[setupDefault.approach]}` : "– Vorgabe des Projekts (leer) –"}</option>
                  {approachValues.map((v) => <option key={v} value={v}>{approachLabel[v]}</option>)}
                </select>
              </label>
              <fieldset className="flex flex-wrap gap-2 items-end" style={{ flexBasis: "100%", border: 0, padding: 0 }}>
                <legend className="muted text-xs">Noch nicht erfasst? Fachlichen Ansprechpartner direkt neu anlegen (hat Vorrang vor der Auswahl):</legend>
                <input name="newRenewalName" className="input" placeholder="Vor- und Nachname" aria-label="Neuer fachlicher Ansprechpartner: Name" />
                <input name="newRenewalFunction" className="input" placeholder="Funktion (optional)" aria-label="Funktion" />
                <input name="newRenewalEmail" className="input" type="email" placeholder="E-Mail (optional)" aria-label="E-Mail" />
              </fieldset>
              <fieldset className="flex flex-wrap gap-2 items-end" style={{ flexBasis: "100%", border: 0, padding: 0 }}>
                <legend className="muted text-xs">Neuer Ansprechpartner für Bestellung/Vertrag:</legend>
                <input name="newOrderName" className="input" placeholder="Vor- und Nachname" aria-label="Neuer Ansprechpartner Bestellung: Name" />
                <input name="newOrderFunction" className="input" placeholder="Funktion (optional)" aria-label="Funktion" />
                <input name="newOrderEmail" className="input" type="email" placeholder="E-Mail (optional)" aria-label="E-Mail" />
              </fieldset>
              {a.manage && <label className="flex gap-1 items-center"><input type="checkbox" name="asSetupDefault" value="1" /> als Vorgabe für alle Einsätze des Projekts</label>}
              <button className="btn btn-small" type="submit">Speichern</button>
            </form>
          </details>
        )}
      </section>

      {/* Verlängerung */}
      <section className="card" id="verlaengerung">
        <h2 className="font-semibold mb-2">Verlängerung</h2>
        {d.renewals.length === 0 ? <p className="empty">Noch keine Verlängerungsentscheidung. Sie entsteht automatisch {e.pingDate ? `ab ${fmtDate(e.pingDate)}` : "sobald ein Ende oder eine Frist hinterlegt ist"} (90 Tage vor Ende bzw. 30 Tage vor der Frist) – oder jetzt manuell.</p> : (
          <ul className="text-sm space-y-1">
            {d.renewals.map((r) => (
              <li key={r.id}><span className="status">{renewalStatusLabel[r.status] ?? r.status}</span> Auslöser {fmtDate(r.triggerDate)}{r.proposedFrom ? ` · Zeitraum ${fmtDate(r.proposedFrom)} – ${fmtDate(r.proposedTo)}` : ""}{r.conditionsNote ? ` · ${r.conditionsNote}` : ""}{r.availabilityNote ? ` · Verfügbarkeit: ${r.availabilityNote}` : ""}{r.contractFollowUp ? ` · Vertragsfolge: ${r.contractFollowUp}` : ""}{r.ownerName ? ` · kommerziell: ${r.ownerName}` : ""}{r.decidedAt ? ` · entschieden ${fmtDate(r.decidedAt)}` : ""}
                {a.manage && !final && r.id === revertable?.id && (
                  <details className="inline-block" style={{ marginLeft: 8 }}>
                    <summary className="text-xs" style={{ cursor: "pointer" }}>zurücknehmen</summary>
                    <form action={revertRenewalAction} className="inline-flex flex-wrap gap-2 items-center mt-1">
                      <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="renewalId" value={r.id} /><input type="hidden" name="back" value={`${back}#verlaengerung`} />
                      <span className="text-xs">Ende wieder {r.proposedFrom ? fmtDate(new Date(Date.parse(`${r.proposedFrom}T00:00:00Z`) - 86400000).toISOString().slice(0, 10)) : "?"}, Konditionen ab {fmtDate(r.proposedFrom)} entfallen{e.mocoProjectId ? ", Moco wird zurückgesetzt" : ""}.</span>
                      <PendingButton className="btn btn-secondary btn-small" busy="Nehme zurück …">Verlängerung zurücknehmen</PendingButton>
                    </form>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
        {!final && (a.manage || a.care) && (
          <details className="mt-2">
            <summary className="muted text-sm">Erweitert: Stand von Hand fortschreiben</summary>
            <form action={renewalDecisionAction} className="grid sm:grid-cols-3 gap-2 mt-2">
              <input type="hidden" name="engagementId" value={id} /><input type="hidden" name="back" value={`${back}#verlaengerung`} />
              {openRenewal && <input type="hidden" name="version" value={openRenewal.version} />}
              <div><label className="label">Stand</label><select name="status" className="input" defaultValue={openRenewal ? "IN_ABSTIMMUNG" : "ZU_KLAEREN"}><option value="ZU_KLAEREN">zu klären</option><option value="MOEGLICH">möglich (noch zu früh)</option><option value="IN_ABSTIMMUNG">in Abstimmung</option><option value="ANGEBOTEN">angeboten</option>{a.manage && <option value="BESTAETIGT">bestätigt (neue Periode)</option>}{a.manage && <option value="ABGELEHNT">abgelehnt</option>}<option value="ERLEDIGT">erledigt</option></select></div>
              <div><label className="label">Zeitraum von</label><input type="date" name="proposedFrom" className="input" defaultValue={openRenewal?.proposedFrom ?? ""} /></div>
              <div><label className="label">bis</label><input type="date" name="proposedTo" className="input" defaultValue={openRenewal?.proposedTo ?? ""} /></div>
              <div><label className="label">EK (bei Bestätigung)</label><input name="ek" className="input" inputMode="decimal" /></div>
              <div><label className="label">VK (bei Bestätigung)</label><input name="vk" className="input" inputMode="decimal" /></div>
              <div><label className="label">je</label><select name="rateUnit" className="input" defaultValue={lastPeriod?.rateUnit ?? "TAG"}><option value="TAG">Tag</option><option value="STUNDE">Stunde</option></select></div>
              <div><label className="label">Konditionsstand (Notiz)</label><input name="conditionsNote" className="input" defaultValue={openRenewal?.conditionsNote ?? ""} /></div>
              <div><label className="label">Verfügbarkeit Freelancer</label><input name="availabilityNote" className="input" defaultValue={openRenewal?.availabilityNote ?? ""} /></div>
              <div><label className="label">Vertragsfolge</label><input name="contractFollowUp" className="input" defaultValue={openRenewal?.contractFollowUp ?? ""} placeholder="z. B. Nachtrag, neue Bestellung" /></div>
              <div><label className="label">Kommerziell zuständig</label><select name="commercialOwnerUserId" className="input" defaultValue={openRenewal?.commercialOwnerUserId ?? e.bdUserId}>{d.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
              <div className="sm:col-span-3"><button className="btn btn-small" type="submit">Speichern</button> <span className="muted text-xs">Bestätigen und ablehnen können BD, Principal, Geschäftsführung, Sales Operations und Backoffice; die Betreuung bereitet vor.</span></div>
            </form>
          </details>
        )}
      </section>

      </TabPanel>
      <TabPanel tab="verlauf" initial={initialTab}>
      <Comments actor={actor} subjectType="CHANCE" subjectId={e.opportunityId} back={back} />

      <section className="card">
        <details>
          <summary className="font-semibold">Verlauf ({d.history.length})</summary>
          <ul className="text-sm mt-2 space-y-1">
            {d.history.map((h, i) => (
              <li key={i}><span className="muted">{fmtDateTime(h.at)}</span> · {h.who}: {h.action === "engagement.corrected" ? correctionText(h.changes as Record<string, unknown> | null) : h.action.replace(/^(engagement|care|checkin|renewal|contract_document)\./, "")}{h.changes && "nach" in h.changes ? ` → ${engagementStatusLabel[String(h.changes.nach)] ?? String(h.changes.nach)}` : ""}</li>
            ))}
          </ul>
        </details>
      </section>
      {a.manage && <DeleteBlock kind="EINSATZ" id={e.id} label={e.title} scope="samt Check-ins, Perioden, Betreuung, Unterlagen-Verknüpfungen, Kandidatur, Position (wenn leer) und Auftrag (wenn kein anderer Einsatz daran hängt); die Chance bleibt" back={back} />}
      </TabPanel>
    </div>
  );
}

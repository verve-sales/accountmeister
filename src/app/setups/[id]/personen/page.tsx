import Link from "next/link";
import { TechRef } from "@/components/TechDetails";
import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { DomainError } from "@/lib/errors";
import { getCurrentActor } from "@/modules/identity/session";
import { requireSetupContext } from "@/modules/setups/service";
import { canEditSetup, canViewSource } from "@/modules/identity/authz";
import { duplicateGroups, listOrgUnits, listPeopleForAccount } from "@/modules/people/service";
import { listAccessPlansForSetup } from "@/modules/accesspaths/service";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { Status } from "@/components/Status";
import { SetupTabs } from "@/components/SetupTabs";
import { accessClassLabel, accessPlanStatusLabel, fmtDate, readinessLabel, relationshipStateLabel, stepKindLabel } from "@/lib/labels";
import { addAccessPlanStepAction, changeAccessPlanStatusAction, createAccessPlanAction, createPersonAction, deletePersonAction, mergePersonsAction, saveAssessmentAction, setPersonFunctionAction, setPersonLinkedInAction, setRelationshipAction } from "../../../actions";
import { getBuyingCenter } from "@/modules/people/assessments";
import { decisionRoleLabel, epistemicLabel, influenceLabel, stanceLabel } from "@/lib/labels";

export default async function PersonenPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id } = await params;
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  let ctx;
  try {
    ctx = await requireSetupContext(actor, id);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }
  const canEdit = canEditSetup(actor, ctx);
  const back = `/setups/${id}/personen`;
  const [people, plans, units, users, allSources] = await Promise.all([
    listPeopleForAccount(actor, ctx.account.id, id),
    listAccessPlansForSetup(actor, id),
    listOrgUnits(ctx.account.id),
    db.query.users.findMany({ where: eq(schema.users.status, "ACTIVE"), orderBy: (u, { asc }) => [asc(u.displayName)] }),
    db.query.sources.findMany({ where: eq(schema.sources.setupId, id) }),
  ]);
  const sources = allSources.filter((s) => canViewSource(actor, s, ctx));
  const bc = await getBuyingCenter(actor, id);
  const personName = new Map(people.map((p) => [p.person.id, p.person.displayName]));
  const allRelationships = people.flatMap((p) => p.relationships.map((r) => ({ ...r, personName: p.person.displayName })));
  const openPlans = plans.filter((p) => p.status !== "BEENDET");
  // Doppelt angelegte Personen: die mit den meisten Angaben bleibt (Beziehungen, Kontaktdaten), sonst die älteste
  const dupes = duplicateGroups(people.map((p) => p.person)).map((g) => {
    const info = (pid: string) => {
      const e = people.find((x) => x.person.id === pid)!;
      return e.relationships.length * 4 + (e.person.email ? 2 : 0) + (e.person.phone ? 1 : 0) + (e.person.linkedinUrl ? 1 : 0) + (e.currentFunction?.knownResponsibility?.length ?? 0) / 1000;
    };
    const keep = [...g].sort((a, b) => info(b.id) - info(a.id) || a.createdAt.getTime() - b.createdAt.getTime())[0]!;
    return { keep, drops: g.filter((p) => p.id !== keep.id) };
  });

  return (
    <div className="space-y-6">
      <nav className="crumbs" aria-label="Pfad">
        <Link href="/kunden">Kunden</Link><Link href={`/kunden/${ctx.account.id}`}>{ctx.account.name}</Link><Link href={`/setups/${id}`}>{ctx.setup.name}</Link><span>Personen & Zugang</span>
      </nav>
      <h1 className="text-2xl font-semibold">Personen & Zugang: {ctx.setup.name}</h1>
      <SetupTabs setupId={id} active="personen" />
      <Feedback params={sp} />
      <p className="muted text-sm">
        Nur berufliche Angaben. Ein Beziehungsstand braucht Kontext und ab „Vorgestellt“ einen Beleg. Eine bekannte Person ist nicht automatisch Sponsor. Kontaktwege trennen belegte, geplante und hypothetische Verbindungen. <TechRef>Briefing 8</TechRef>
      </p>

      {/* Personen */}
      <section className="card">
        <h2 className="font-semibold mb-2">Personen beim Kunden ({people.length})</h2>
        {canEdit && dupes.length > 0 && (
          <div className="mb-3 space-y-2">
            {dupes.map((d) => (
              <form key={d.keep.id} action={mergePersonsAction} className="flex flex-wrap items-center gap-3 text-sm p-2" style={{ borderLeft: "4px solid #b7791f", background: "var(--surface-2)", borderRadius: 6 }}>
                <input type="hidden" name="keepId" value={d.keep.id} />
                <input type="hidden" name="dropIds" value={d.drops.map((x) => x.id).join(",")} />
                <input type="hidden" name="back" value={back} />
                <span><strong>{d.keep.displayName}</strong> ist {d.drops.length + 1}× angelegt. Zusammenführen behält einen Eintrag mit allen Funktionen, Beziehungen und Einschätzungen.</span>
                <button className="btn btn-small" type="submit">Zusammenführen</button>
              </form>
            ))}
          </div>
        )}
        {people.length === 0 ? <p className="empty">Noch keine Personen erfasst.</p> : (
          <div className="table-wrap"><table className="list">
            <thead><tr><th>Person</th><th>Funktion / Bereich</th><th>Bekannte Zuständigkeit</th><th>Beziehungen in diesem Projekt</th><th>Zugriff</th>{canEdit && <th></th>}</tr></thead>
            <tbody>
              {people.map(({ person, currentFunction, relationships }) => (
                <tr key={person.id}>
                  <td>
                    {person.displayName}
                    {person.email && <div className="muted text-sm">{person.email}</div>}
                    {person.linkedinUrl && <div className="text-sm"><a href={person.linkedinUrl} target="_blank" rel="noopener noreferrer">LinkedIn-Profil öffnen</a></div>}
                  </td>
                  <td>{currentFunction ? <>{currentFunction.functionTitle}{currentFunction.orgUnitName && <div className="muted text-sm">{currentFunction.orgUnitName}</div>}</> : <span className="muted">unbekannt</span>}</td>
                  <td className="text-sm">{currentFunction?.knownResponsibility ?? <span className="muted">–</span>}</td>
                  <td className="text-sm">
                    {relationships.length === 0 ? <span className="muted">keine dokumentiert</span> : relationships.map((r) => (
                      <div key={r.id} className="mb-1">
                        <Status label={relationshipStateLabel[r.state] ?? r.state} /> {r.holderName}
                        {r.contextNote && <div className="muted">{r.contextNote}</div>}
                        <div className="muted">{r.evidenceSourceId ? (sources.some((s) => s.id === r.evidenceSourceId) ? <Link href={`/quellen/${r.evidenceSourceId}`}>Beleg ansehen</Link> : "Beleg vorhanden (nicht in deinem Berechtigungsbereich)") : "kein Beleg"} · Stand {fmtDate(r.updatedAt)}</div>
                      </div>
                    ))}
                  </td>
                  <td className="text-sm">{accessClassLabel[person.accessClass]}</td>
                  {canEdit && (
                    <td>
                      <details className="text-sm">
                        <summary className="muted" style={{ cursor: "pointer" }}>Entfernen</summary>
                        <form action={deletePersonAction} className="mt-1">
                          <input type="hidden" name="personId" value={person.id} />
                          <input type="hidden" name="back" value={back} />
                          <p className="muted text-xs mb-1" style={{ maxWidth: 220 }}>Für falsch angelegte Personen. Funktionen, Beziehungen und Einschätzungen gehen mit. Bei Dubletten besser „Zusammenführen“.</p>
                          <button className="btn btn-small btn-danger" type="submit">Endgültig entfernen</button>
                        </form>
                      </details>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
        {canEdit && (
          <div className="mt-4 grid lg:grid-cols-2 gap-6">
            <details>
              <summary>Person anlegen</summary>
              <form action={createPersonAction} className="mt-2 grid sm:grid-cols-2 gap-3">
                <input type="hidden" name="accountId" value={ctx.account.id} />
                <input type="hidden" name="setupId" value={id} />
                <input type="hidden" name="back" value={back} />
                <div><label className="label" htmlFor="pName">Name</label><input id="pName" name="displayName" className="input" required minLength={2} /></div>
                <div><label className="label" htmlFor="pFn">Funktion (falls bekannt)</label><input id="pFn" name="functionTitle" className="input" /></div>
                <div>
                  <label className="label" htmlFor="pUnit">Bereich</label>
                  <select id="pUnit" name="orgUnitId" className="select" defaultValue=""><option value="">– unbekannt –</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
                  <input name="orgUnitName" className="input mt-1" placeholder="… oder neuen Bereich eintippen (z. B. „ELBE Build & Deliver“)" aria-label="Neuer Bereich" maxLength={200} />
                </div>
                <div><label className="label" htmlFor="pResp">Bekannte Zuständigkeit</label><input id="pResp" name="knownResponsibility" className="input" /></div>
                <div><label className="label" htmlFor="pMail">Berufliche E-Mail (optional)</label><input id="pMail" name="email" type="email" className="input" /></div>
                <div><label className="label" htmlFor="pLinkedin">LinkedIn-Profillink (optional)</label><input id="pLinkedin" name="linkedinUrl" type="url" className="input" placeholder="https://www.linkedin.com/in/…" /></div>
                <div>
                  <label className="label" htmlFor="pAccess">Wer darf die Person sehen?</label>
                  <select id="pAccess" name="accessClass" className="select" defaultValue="ACCOUNT_TEAM">{schema.accessClassEnum.enumValues.filter((v) => v !== "PERSOENLICH").map((v) => <option key={v} value={v}>{accessClassLabel[v]}</option>)}</select>
                </div>
                <div className="sm:col-span-2"><button className="btn" type="submit">Person anlegen</button></div>
              </form>
            </details>
            <details>
              <summary>Beziehungsstand setzen</summary>
              <form action={setRelationshipAction} className="mt-2 grid sm:grid-cols-2 gap-3">
                <input type="hidden" name="setupId" value={id} />
                <input type="hidden" name="back" value={back} />
                <div>
                  <label className="label" htmlFor="rPerson">Person</label>
                  <select id="rPerson" name="personId" className="select" required defaultValue=""><option value="" disabled>Bitte wählen …</option>{people.map((p) => <option key={p.person.id} value={p.person.id}>{p.person.displayName}</option>)}</select>
                </div>
                <div>
                  <label className="label" htmlFor="rHolder">Beziehungshalter (Verve)</label>
                  <select id="rHolder" name="holderUserId" className="select" defaultValue={actor.userId}>{users.map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}</select>
                </div>
                <div>
                  <label className="label" htmlFor="rState">Stand</label>
                  <select id="rState" name="state" className="select" defaultValue="NAME_FUNKTION_BEKANNT">{schema.relationshipStateEnum.enumValues.map((v) => <option key={v} value={v}>{relationshipStateLabel[v]}</option>)}</select>
                </div>
                <div>
                  <label className="label" htmlFor="rSource">Beleg: vorhandene Quelle</label>
                  <select id="rSource" name="evidenceSourceId" className="select" defaultValue=""><option value="">– keine –</option>{sources.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select>
                </div>
                <div className="sm:col-span-2"><label className="label" htmlFor="rCtx">Kontext (Pflicht)</label><input id="rCtx" name="contextNote" className="input" required minLength={5} placeholder="Woher kennt man sich, worum ging es?" /></div>
                <div className="sm:col-span-2"><label className="label" htmlFor="rEv">Oder Belegnotiz (wird als Quelle gespeichert)</label><input id="rEv" name="evidenceNote" className="input" placeholder="z. B. Mail vom 20.09.: „Ich verbinde Sie gern …“" /></div>
                <div className="sm:col-span-2"><button className="btn" type="submit">Beziehungsstand speichern</button></div>
              </form>
            </details>
            <details>
              <summary>Funktion einer Person ändern</summary>
              <form action={setPersonFunctionAction} className="mt-2 grid sm:grid-cols-2 gap-3">
                <input type="hidden" name="back" value={back} />
                <div>
                  <label className="label" htmlFor="fPerson">Person</label>
                  <select id="fPerson" name="personId" className="select" required defaultValue=""><option value="" disabled>Bitte wählen …</option>{people.map((p) => <option key={p.person.id} value={p.person.id}>{p.person.displayName}</option>)}</select>
                </div>
                <div><label className="label" htmlFor="fTitle">Neue Funktion</label><input id="fTitle" name="functionTitle" className="input" required minLength={2} /></div>
                <div>
                  <label className="label" htmlFor="fUnit">Bereich</label>
                  <select id="fUnit" name="orgUnitId" className="select" defaultValue=""><option value="">– unbekannt –</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
                  <input name="orgUnitName" className="input mt-1" placeholder="… oder neuen Bereich eintippen" aria-label="Neuer Bereich" maxLength={200} />
                </div>
                <div><label className="label" htmlFor="fResp">Bekannte Zuständigkeit</label><input id="fResp" name="knownResponsibility" className="input" /></div>
                <div className="sm:col-span-2"><button className="btn btn-secondary" type="submit">Funktion setzen</button></div>
              </form>
            </details>
            <details>
              <summary>LinkedIn-Profil hinterlegen oder ändern</summary>
              <form action={setPersonLinkedInAction} className="mt-2 grid sm:grid-cols-2 gap-3">
                <input type="hidden" name="back" value={back} />
                <div>
                  <label className="label" htmlFor="lPerson">Person</label>
                  <select id="lPerson" name="personId" className="select" required defaultValue=""><option value="" disabled>Bitte wählen …</option>{people.map((p) => <option key={p.person.id} value={p.person.id}>{p.person.displayName}</option>)}</select>
                </div>
                <div><label className="label" htmlFor="lUrl">Profillink (leer lassen zum Entfernen)</label><input id="lUrl" name="linkedinUrl" type="url" className="input" placeholder="https://www.linkedin.com/in/…" /></div>
                <div className="sm:col-span-2"><button className="btn btn-secondary" type="submit">Speichern</button></div>
              </form>
            </details>
          </div>
        )}
      </section>

      {/* Kontaktwege */}
      <section className="card">
        <h2 className="font-semibold mb-2">Kontaktwege ({openPlans.length} offen)</h2>
        {plans.length === 0 ? <p className="empty">Noch kein Kontaktweg. Ein Kontaktweg beschreibt, über welche belegten Beziehungen ein Gespräch mit einer Zielperson legitim zustande kommen kann.</p> : (
          <div className="space-y-4">
            {plans.map((p) => (
              <div key={p.id} className="border rounded-md p-3" style={{ borderColor: "var(--border)" }}>
                <div className="flex flex-wrap gap-2 items-baseline">
                  <strong>Ziel: {p.targetName}</strong>
                  <Status label={accessPlanStatusLabel[p.status] ?? p.status} />
                  <span className="muted text-sm">Verantwortlich: {p.ownerName}</span>
                </div>
                <dl className="text-sm mt-2 grid sm:grid-cols-2 gap-x-6 gap-y-1">
                  <div><dt className="muted">Anlass</dt><dd>{p.occasion}</dd></div>
                  <div><dt className="muted">Angestrebtes Ergebnis</dt><dd>{p.desiredOutcome ?? "–"}</dd></div>
                  <div><dt className="muted">Erlaubter Inhalt der Vorstellung</dt><dd>{p.allowedIntroContent ?? "–"}</dd></div>
                  <div><dt className="muted">Alternative</dt><dd>{p.alternative ?? "–"}</dd></div>
                  <div><dt className="muted">Nächster Schritt</dt><dd>{p.nextStep ?? "–"}</dd></div>
                </dl>
                <div className="table-wrap"><table className="list mt-3">
                  <thead><tr><th>#</th><th>Von</th><th>Zu</th><th>Verbindung</th><th>Vermittlungsbereitschaft</th><th>Beleg / Notiz</th></tr></thead>
                  <tbody>
                    {p.steps.length === 0 && <tr><td colSpan={6} className="muted text-sm">Noch keine Schritte.</td></tr>}
                    {p.steps.map((s) => (
                      <tr key={s.id}>
                        <td>{s.position}</td>
                        <td>{s.fromName}</td>
                        <td>{s.toName}</td>
                        <td><Status label={stepKindLabel[s.kind] ?? s.kind} /></td>
                        <td className="text-sm">{readinessLabel[s.mediationReadiness]}</td>
                        <td className="text-sm">
                          {s.kind === "BELEGT" ? (s.evidenceSourceId && sources.some((x) => x.id === s.evidenceSourceId) ? <Link href={`/quellen/${s.evidenceSourceId}`}>Quelle</Link> : "dokumentierte Beziehung") : <span className="muted">{s.kind === "HYPOTHETISCH" ? "angenommen, nicht belegt" : "noch nicht erfolgt"}</span>}
                          {s.note && <div className="muted">{s.note}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
                {canEdit && p.status !== "BEENDET" && (
                  <div className="mt-3 flex flex-wrap gap-6">
                    <details>
                      <summary className="text-sm">Schritt ergänzen</summary>
                      <form action={addAccessPlanStepAction} className="mt-2 grid sm:grid-cols-3 gap-2 max-w-4xl">
                        <input type="hidden" name="accessPlanId" value={p.id} />
                        <input type="hidden" name="back" value={back} />
                        <div>
                          <label className="label" htmlFor={`fu-${p.id}`}>Von (Verve)</label>
                          <select id={`fu-${p.id}`} name="fromUserId" className="select" defaultValue=""><option value="">–</option>{users.map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}</select>
                        </div>
                        <div>
                          <label className="label" htmlFor={`fp-${p.id}`}>oder von (Person beim Kunden)</label>
                          <select id={`fp-${p.id}`} name="fromPersonId" className="select" defaultValue=""><option value="">–</option>{people.map((x) => <option key={x.person.id} value={x.person.id}>{x.person.displayName}</option>)}</select>
                        </div>
                        <div>
                          <label className="label" htmlFor={`tp-${p.id}`}>Zu</label>
                          <select id={`tp-${p.id}`} name="toPersonId" className="select" required defaultValue={p.targetPersonId ?? ""}><option value="" disabled>Bitte wählen …</option>{people.map((x) => <option key={x.person.id} value={x.person.id}>{x.person.displayName}</option>)}</select>
                        </div>
                        <div>
                          <label className="label" htmlFor={`k-${p.id}`}>Verbindung</label>
                          <select id={`k-${p.id}`} name="kind" className="select" defaultValue="HYPOTHETISCH">{schema.accessStepKindEnum.enumValues.map((v) => <option key={v} value={v}>{stepKindLabel[v]}</option>)}</select>
                        </div>
                        <div>
                          <label className="label" htmlFor={`rel-${p.id}`}>Beleg: dokumentierte Beziehung</label>
                          <select id={`rel-${p.id}`} name="relationshipId" className="select" defaultValue=""><option value="">–</option>{allRelationships.map((r) => <option key={r.id} value={r.id}>{r.personName} ↔ {r.holderName} ({relationshipStateLabel[r.state]})</option>)}</select>
                        </div>
                        <div>
                          <label className="label" htmlFor={`mr-${p.id}`}>Vermittlungsbereitschaft</label>
                          <select id={`mr-${p.id}`} name="mediationReadiness" className="select" defaultValue="UNBEKANNT">{schema.mediationReadinessEnum.enumValues.map((v) => <option key={v} value={v}>{readinessLabel[v]}</option>)}</select>
                        </div>
                        <div className="sm:col-span-2"><label className="label" htmlFor={`n-${p.id}`}>Notiz</label><input id={`n-${p.id}`} name="note" className="input" /></div>
                        <div className="flex items-end"><button className="btn btn-small" type="submit">Schritt speichern</button></div>
                      </form>
                    </details>
                    <form action={changeAccessPlanStatusAction} className="flex flex-wrap gap-1 items-end">
                      <input type="hidden" name="accessPlanId" value={p.id} />
                      <input type="hidden" name="version" value={p.version} />
                      <input type="hidden" name="back" value={back} />
                      <div>
                        <label className="label" htmlFor={`st-${p.id}`}>Status ändern</label>
                        <select id={`st-${p.id}`} name="status" className="select" defaultValue={p.status}>{schema.accessPlanStatusEnum.enumValues.map((v) => <option key={v} value={v}>{accessPlanStatusLabel[v]}</option>)}</select>
                      </div>
                      <div>
                        <label className="label" htmlFor={`ev-${p.id}`}>Beleg (bei „Vorgestellt“)</label>
                        <select id={`ev-${p.id}`} name="evidenceSourceId" className="select" defaultValue=""><option value="">–</option>{sources.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select>
                      </div>
                      <input name="nextStep" className="input" style={{ width: "14rem" }} placeholder="Nächster Schritt" aria-label="Nächster Schritt" />
                      <button className="btn btn-small" type="submit">Speichern</button>
                    </form>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {canEdit && (
          <details className="mt-4">
            <summary>Kontaktweg anlegen</summary>
            <form action={createAccessPlanAction} className="mt-2 grid sm:grid-cols-2 gap-3">
              <input type="hidden" name="setupId" value={id} />
              <input type="hidden" name="back" value={back} />
              <div>
                <label className="label" htmlFor="apTarget">Zielperson</label>
                <select id="apTarget" name="targetPersonId" className="select" defaultValue=""><option value="">– Person unbekannt, nur Funktion –</option>{people.map((x) => <option key={x.person.id} value={x.person.id}>{x.person.displayName}</option>)}</select>
              </div>
              <div><label className="label" htmlFor="apFn">Gesuchte Funktion (falls Person unbekannt)</label><input id="apFn" name="targetFunction" className="input" placeholder="z. B. wer die Kapazitätsplanung koordiniert" /></div>
              <div className="sm:col-span-2"><label className="label" htmlFor="apOcc">Fachlicher Anlass (Pflicht)</label><input id="apOcc" name="occasion" className="input" required minLength={5} /></div>
              <div><label className="label" htmlFor="apOut">Angestrebtes Gesprächsergebnis</label><input id="apOut" name="desiredOutcome" className="input" /></div>
              <div><label className="label" htmlFor="apAllowed">Erlaubter Inhalt der Vorstellung</label><input id="apAllowed" name="allowedIntroContent" className="input" placeholder="Was darf genannt werden, was bleibt intern?" /></div>
              <div><label className="label" htmlFor="apAlt">Alternative, falls nicht möglich</label><input id="apAlt" name="alternative" className="input" /></div>
              <div>
                <label className="label" htmlFor="apOwner">Verantwortlich</label>
                <select id="apOwner" name="ownerUserId" className="select" defaultValue={actor.userId}>{users.map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}</select>
              </div>
              <div className="sm:col-span-2"><button className="btn" type="submit">Kontaktweg anlegen</button></div>
            </form>
          </details>
        )}
      </section>
      {/* Buying Center (Etappe 7B) */}
      <section className="card">
        <h2 className="font-semibold mb-2">Buying Center – Einschätzung je Person</h2>
        <p className="muted text-sm mb-2">Rolle in der Entscheidung, Haltung zu Verve und Einfluss – jede Einschätzung ist eine Hypothese, bis sie mit Quelle bestätigt wird. Sichtbar für BD, Principal und den Beziehungshalter der Person.</p>
        {bc.gaps.length > 0 && (
          <div className="mb-3 text-sm">
            <strong>Lücken:</strong>
            <ul className="list-disc ml-5">{bc.gaps.map((g, i) => <li key={i}>{g}</li>)}</ul>
          </div>
        )}
        {bc.rows.length === 0 ? <p className="empty">Noch keine Personen.</p> : (
          <div className="table-wrap"><table className="list">
            <thead><tr><th>Person</th><th>Entscheidungsrolle</th><th>Haltung</th><th>Einfluss</th><th>Status</th><th>Beziehung</th>{bc.canEdit && <th></th>}</tr></thead>
            <tbody>
              {bc.rows.map((r) => (
                <tr key={r.person.id}>
                  <td>{r.person.displayName}<div className="muted text-sm">{r.functionTitle ?? "–"}</div></td>
                  {r.assessmentHidden ? <td colSpan={4} className="muted">Einschätzung für deine Rolle nicht sichtbar</td> : (
                    <>
                      <td>{r.assessment?.decisionRole ? decisionRoleLabel[r.assessment.decisionRole] ?? r.assessment.decisionRole : <span className="muted">–</span>}</td>
                      <td>{r.assessment ? stanceLabel[r.assessment.stance] : <span className="muted">–</span>}</td>
                      <td>{r.assessment ? influenceLabel[r.assessment.influence] : <span className="muted">–</span>}</td>
                      <td>{r.assessment ? <Status label={epistemicLabel[r.assessment.epistemicStatus] ?? r.assessment.epistemicStatus} /> : <span className="muted">nicht bewertet</span>}{r.assessment?.note && <div className="muted text-sm">{r.assessment.note}</div>}</td>
                    </>
                  )}
                  <td>{r.relationshipState ? relationshipStateLabel[r.relationshipState] ?? r.relationshipState : <span className="muted">kein Kontakt</span>}</td>
                  {bc.canEdit && (
                    <td>
                      <details>
                        <summary className="text-sm">Bewerten</summary>
                        <form action={saveAssessmentAction} className="mt-2 grid gap-2" style={{ minWidth: "18rem" }}>
                          <input type="hidden" name="personId" value={r.person.id} />
                          <input type="hidden" name="setupId" value={id} />
                          <input type="hidden" name="back" value={back} />
                          {r.assessment && <input type="hidden" name="version" value={r.assessment.version} />}
                          <select name="decisionRole" className="select" defaultValue={r.assessment?.decisionRole ?? ""} aria-label="Entscheidungsrolle">
                            <option value="">Rolle unbekannt</option>
                            {schema.decisionRoleEnum.enumValues.map((v) => <option key={v} value={v}>{decisionRoleLabel[v] ?? v}</option>)}
                          </select>
                          <div className="flex gap-2">
                            <select name="stance" className="select" defaultValue={r.assessment?.stance ?? "UNBEKANNT"} aria-label="Haltung">{schema.stanceEnum.enumValues.map((v) => <option key={v} value={v}>Haltung: {stanceLabel[v]}</option>)}</select>
                            <select name="influence" className="select" defaultValue={r.assessment?.influence ?? "UNBEKANNT"} aria-label="Einfluss">{schema.influenceEnum.enumValues.map((v) => <option key={v} value={v}>Einfluss: {influenceLabel[v]}</option>)}</select>
                          </div>
                          <input name="note" className="input" placeholder="Woran machst du das fest?" defaultValue={r.assessment?.note ?? ""} maxLength={500} aria-label="Begründung" />
                          <select name="sourceId" className="select" defaultValue={r.assessment?.sourceId ?? ""} aria-label="Quelle">
                            <option value="">– Quelle (für Bestätigung nötig) –</option>
                            {sources.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
                          </select>
                          <label className="text-sm flex items-center gap-2"><input type="checkbox" name="confirm" /> mit dieser Quelle bestätigen (sonst Hypothese)</label>
                          <button className="btn btn-small" type="submit">Speichern</button>
                        </form>
                      </details>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>
      <p className="muted text-sm">Die grafische Beziehungskarte folgt; die Tabelle ist die gleichwertige Darstellung <TechRef>Briefing 8.4</TechRef>. {personName.size === 1 ? "1 Person" : `${personName.size} Personen`} bekannt.</p>
    </div>
  );
}

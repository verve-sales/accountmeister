import { and, eq, gte, inArray, isNull, notInArray, or } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { roleLabel } from "@/lib/labels";
import type { Actor } from "@/modules/identity/actor";
import { listVisibleAccounts } from "@/modules/accounts/service";
import { todayIso } from "@/modules/work/calendar";

/**
 * e96: Bestandswissen für den Assistenten. Der Assistent soll nicht nach Dingen fragen, die in der Anwendung stehen:
 * Wer intern ist, in welchem Team, mit welcher Rolle, bei welchem Kunden im Einsatz und bis wann; welche Kunden es gibt,
 * wer BD ist, wie viele Einsätze und Chancen laufen. Für im Gespräch genannte Personen (Verve, Freelancer,
 * Kundenpersonen) und Kunden kommt die Detailsicht dazu.
 *
 * Grenzen: nur was die Person ohnehin sieht (Einsätze und Kundenpersonen nur an sichtbaren Kunden bzw. eigene),
 * keine Einkaufs- oder Verkaufssätze, keine Bewertungen von Personen.
 */

const RUNNING = ["VORBEREITUNG", "GEPLANT", "AKTIV", "PAUSIERT", "ENDET"];
const OPEN_CANDIDACY = ["IDENTIFIZIERT", "KONTAKT", "QUALIFIZIERT", "VORGESCHLAGEN", "FREIGEGEBEN", "VORGESTELLT", "INTERVIEW", "AUSGEWAEHLT"];
const statusText: Record<string, string> = { VORBEREITUNG: "in Vorbereitung", GEPLANT: "geplant", AKTIV: "aktiv", PAUSIERT: "pausiert", ENDET: "endet", ABGESCHLOSSEN: "abgeschlossen" };

const norm = (s: string) => ` ${s.toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z0-9äöüß]+/g, " ").replace(/\s+/g, " ").trim()} `;
const clean = (n: string) => n.replace(/\s*\(.*?\)\s*/g, " ").trim();
const STOP = new Set(["gmbh", "group", "gruppe", "deutschland", "bank", "versicherung", "services", "service", "consulting", "holding", "informationstechnologie", "europe", "germany", "international", "mbh", "partner"]);

/** Trefferprüfung für Personennamen: voller Name, Nachname (ab 4 Zeichen) oder eindeutiger Vorname (ab 4 Zeichen). */
function personHits<T extends { name: string }>(rows: T[], text: string, opts: { firstName: boolean; minLast: number }): T[] {
  const parts = rows.map((r) => ({ r, w: norm(clean(r.name)).trim().split(" ").filter(Boolean) }));
  const firstCount = new Map<string, number>();
  for (const p of parts) if (p.w[0]) firstCount.set(p.w[0], (firstCount.get(p.w[0]) ?? 0) + 1);
  const lastCount = new Map<string, number>();
  for (const p of parts) if (p.w.length > 1) lastCount.set(p.w.at(-1)!, (lastCount.get(p.w.at(-1)!) ?? 0) + 1);
  return parts.filter(({ w }) => {
    if (!w.length) return false;
    if (w.length > 1 && text.includes(` ${w.join(" ")} `)) return true;
    const last = w.at(-1)!;
    if (w.length > 1 && last.length >= opts.minLast && lastCount.get(last) === 1 && text.includes(` ${last} `)) return true;
    return opts.firstName && w[0]!.length >= 4 && firstCount.get(w[0]!) === 1 && text.includes(` ${w[0]} `);
  }).map((p) => p.r);
}

export async function assistantKnowledge(actor: Actor, opts: { text: string; global: boolean; today?: string }): Promise<string> {
  const today = opts.today ?? todayIso();
  const text = norm(opts.text);
  const visibleAccounts = (await listVisibleAccounts(actor)).filter((a) => a.status !== "ARCHIVED");
  const visible = new Set(visibleAccounts.map((a) => a.id));
  const accName = new Map(visibleAccounts.map((a) => [a.id, a.name]));
  const [users, roles, members, teams, engs] = await Promise.all([
    db.query.users.findMany({ where: and(eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true, displayName: true, mocoUserId: true } }),
    db.query.roleAssignments.findMany({ where: and(eq(schema.roleAssignments.workspaceId, actor.workspaceId), or(isNull(schema.roleAssignments.validTo), gte(schema.roleAssignments.validTo, today))) }),
    db.query.teamMembers.findMany(),
    db.query.teams.findMany({ where: and(eq(schema.teams.workspaceId, actor.workspaceId), eq(schema.teams.isActive, true)), columns: { id: true, name: true } }),
    db.query.engagements.findMany({ where: and(eq(schema.engagements.workspaceId, actor.workspaceId), notInArray(schema.engagements.status, ["ABGEBROCHEN"])), columns: { id: true, title: true, status: true, freelancerId: true, internalUserId: true, bdUserId: true, accountId: true, setupId: true, plannedStart: true, actualStart: true, plannedEnd: true, actualEnd: true } }),
  ]);
  const un = new Map(users.map((u) => [u.id, clean(u.displayName)]));
  const tn = new Map(teams.map((t) => [t.id, t.name]));
  const canSee = (e: (typeof engs)[number]) => visible.has(e.accountId) || e.internalUserId === actor.userId || e.bdUserId === actor.userId;
  const seen = engs.filter(canSee);
  const setups = seen.length ? await db.query.projectSetups.findMany({ where: inArray(schema.projectSetups.id, [...new Set(seen.map((e) => e.setupId))]), columns: { id: true, name: true } }) : [];
  const sn = new Map(setups.map((s) => [s.id, s.name]));
  const accOf = async (ids: string[]) => {
    const miss = ids.filter((id) => !accName.has(id));
    if (miss.length) for (const a of await db.query.accounts.findMany({ where: inArray(schema.accounts.id, miss), columns: { id: true, name: true } })) accName.set(a.id, a.name);
  };
  await accOf([...new Set(seen.map((e) => e.accountId))]);
  const endOf = (e: (typeof engs)[number]) => e.actualEnd ?? e.plannedEnd;
  const startOf = (e: (typeof engs)[number]) => e.actualStart ?? e.plannedStart;
  const engLine = (e: (typeof engs)[number]) => `${accName.get(e.accountId) ?? "?"} – Projekt „${sn.get(e.setupId) ?? "?"}“ (${statusText[e.status] ?? e.status}${startOf(e) ? `, ab ${startOf(e)}` : ""}${endOf(e) ? `, bis ${endOf(e)}` : ", Ende offen"}; BD ${un.get(e.bdUserId) ?? "?"})`;
  const lines: string[] = [];

  // 1) Alle Verve-Personen – intern angestellt; Rollen, Teams, laufender Einsatz
  lines.push(`=== VERVE-PERSONEN (alle intern bei Verve angestellt, keine Freelancer; Stand ${today}) ===`);
  for (const u of [...users].sort((a, b) => a.displayName.localeCompare(b.displayName, "de"))) {
    const ws = [...new Set(roles.filter((r) => r.userId === u.id && r.scope === "WORKSPACE").map((r) => roleLabel[r.role] ?? r.role))];
    const t = members.filter((m) => m.userId === u.id && tn.has(m.teamId)).map((m) => `${tn.get(m.teamId)}${m.role === "LEITUNG" ? " (Leitung)" : ""}`);
    const run = engs.filter((e) => e.internalUserId === u.id && RUNNING.includes(e.status));
    const runSeen = run.filter(canSee);
    const runText = run.length ? `im Einsatz: ${runSeen.map((e) => `${accName.get(e.accountId) ?? "?"}${endOf(e) ? ` bis ${endOf(e)}` : " (Ende offen)"}`).join(", ")}${run.length > runSeen.length ? `${runSeen.length ? ", " : ""}${run.length - runSeen.length} weitere(r) Einsatz bei einem für dich nicht sichtbaren Kunden` : ""}` : "kein laufender Einsatz";
    lines.push(`- ${clean(u.displayName)}${ws.length ? ` | Rollen: ${ws.join(", ")}` : ""}${t.length ? ` | Team: ${t.join(", ")}` : ""} | ${runText}`);
  }

  // 2) Kundenübersicht (nur „allgemein“ – im Kundenkontext steht das Kundenbild)
  if (opts.global && visibleAccounts.length) {
    const opps = await db.query.opportunities.findMany({ where: and(eq(schema.opportunities.workspaceId, actor.workspaceId), notInArray(schema.opportunities.status, ["BEENDET", "BEAUFTRAGT"])), columns: { accountId: true } });
    const oc = new Map<string, number>();
    for (const o of opps) oc.set(o.accountId, (oc.get(o.accountId) ?? 0) + 1);
    const ec = new Map<string, number>();
    for (const e of seen) if (RUNNING.includes(e.status)) ec.set(e.accountId, (ec.get(e.accountId) ?? 0) + 1);
    lines.push("=== KUNDEN (sichtbar für dich) ===");
    for (const a of visibleAccounts) lines.push(`- ${a.name} | BD ${a.responsibleBdUserId ? (un.get(a.responsibleBdUserId) ?? "?") : "offen"} | ${ec.get(a.id) ?? 0} laufende Einsätze | ${oc.get(a.id) ?? 0} offene Chancen${a.sideBusiness ? " | Nebengeschäft" : ""}${a.onRadar ? " | auf dem Radar" : ""}`);
  }

  // 3) Details zu genannten Personen
  const detail: string[] = [];
  const hitUsers = personHits(users.map((u) => ({ ...u, name: u.displayName })), text, { firstName: true, minLast: 4 }).slice(0, 4);
  if (hitUsers.length) {
    const cands = await db.query.candidacies.findMany({ where: and(eq(schema.candidacies.workspaceId, actor.workspaceId), inArray(schema.candidacies.internalUserId, hitUsers.map((u) => u.id)), inArray(schema.candidacies.status, OPEN_CANDIDACY)), columns: { internalUserId: true, positionId: true, status: true, availableFrom: true } });
    const pos = cands.length ? await db.query.staffingPositions.findMany({ where: inArray(schema.staffingPositions.id, cands.map((c) => c.positionId)), columns: { id: true, title: true, accountId: true } }) : [];
    await accOf(pos.map((p) => p.accountId));
    for (const u of hitUsers) {
      const name = clean(u.displayName);
      const accRoles = roles.filter((r) => r.userId === u.id && r.scope === "ACCOUNT" && r.accountId && visible.has(r.accountId)).map((r) => `${roleLabel[r.role] ?? r.role} bei ${accName.get(r.accountId!) ?? "?"}`);
      const bdFor = visibleAccounts.filter((a) => a.responsibleBdUserId === u.id).map((a) => a.name);
      const mine = seen.filter((e) => e.internalUserId === u.id && (RUNNING.includes(e.status) || (endOf(e) ?? "9999") >= isoMonthsAgo(today, 24))).sort((a, b) => (startOf(b) ?? "").localeCompare(startOf(a) ?? ""));
      const asBd = seen.filter((e) => e.bdUserId === u.id && RUNNING.includes(e.status)).length;
      const open = cands.filter((c) => c.internalUserId === u.id && pos.some((p) => p.id === c.positionId && visible.has(p.accountId)));
      detail.push(`${name} (intern, Verve):`);
      if (accRoles.length) detail.push(`  Rollen an Kunden: ${accRoles.join("; ")}`);
      if (bdFor.length) detail.push(`  zuständiger BD für: ${bdFor.join(", ")}`);
      if (asBd) detail.push(`  BD von ${asBd} laufenden Einsätzen`);
      detail.push(mine.length ? `  Einsätze (eigene Beratung): ${mine.map(engLine).join("; ")}` : "  Einsätze (eigene Beratung): keine sichtbaren in den letzten 24 Monaten");
      if (open.length) detail.push(`  vorgesehen/vorgeschlagen für: ${open.map((c) => { const p = pos.find((x) => x.id === c.positionId)!; return `${p.title} bei ${accName.get(p.accountId) ?? "?"} (${c.status.toLowerCase()}${c.availableFrom ? `, verfügbar ab ${c.availableFrom}` : ""})`; }).join("; ")}`);
      detail.push(`  Moco: ${u.mocoUserId ? "verknüpft" : "nicht verknüpft"}`);
    }
  }
  const flIds = [...new Set(engs.map((e) => e.freelancerId).filter((x): x is string => !!x))];
  const freelancers = await db.query.freelancers.findMany({ where: eq(schema.freelancers.workspaceId, actor.workspaceId), columns: { id: true, displayName: true } });
  const userNames = new Set(users.map((u) => norm(clean(u.displayName))));
  const hitFl = personHits(freelancers.filter((f) => !userNames.has(norm(clean(f.displayName)))).map((f) => ({ ...f, name: f.displayName })), text, { firstName: false, minLast: 5 }).slice(0, 3);
  for (const f of hitFl) {
    const mine = seen.filter((e) => e.freelancerId === f.id && (RUNNING.includes(e.status) || (endOf(e) ?? "9999") >= isoMonthsAgo(today, 24)));
    detail.push(`${clean(f.displayName)} (Freelancer, extern):`);
    detail.push(mine.length ? `  Einsätze: ${mine.map(engLine).join("; ")}` : flIds.includes(f.id) ? "  Einsätze: keine sichtbaren in den letzten 24 Monaten" : "  bisher kein Einsatz über Verve");
  }
  const persons = visible.size ? await db.query.persons.findMany({ where: and(eq(schema.persons.workspaceId, actor.workspaceId), inArray(schema.persons.accountId, [...visible])), columns: { id: true, displayName: true, accountId: true, email: true, phone: true } }) : [];
  const hitP = personHits(persons.map((p) => ({ ...p, name: p.displayName })), text, { firstName: false, minLast: 5 }).slice(0, 5);
  if (hitP.length) {
    const fns = await db.query.personFunctions.findMany({ where: and(inArray(schema.personFunctions.personId, hitP.map((p) => p.id)), isNull(schema.personFunctions.validTo)), columns: { personId: true, functionTitle: true } });
    for (const p of hitP) {
      const fn = fns.find((x) => x.personId === p.id)?.functionTitle;
      detail.push(`${clean(p.displayName)} (Kundenperson bei ${accName.get(p.accountId ?? "") ?? "?"})${fn ? `: ${fn}` : ""}${p.email ? `, ${p.email}` : ""}${p.phone ? `, ${p.phone}` : ""}`);
    }
  }
  if (detail.length) lines.push("=== GENANNT IM GESPRÄCH (Details aus der Anwendung) ===", ...detail);
  return lines.join("\n");
}

/** Kunden, die im Text genannt sind (markante Namensteile ab 4 Zeichen oder Kürzel). */
export function mentionedAccounts<T extends { name: string; aliases?: string[] | null }>(accounts: T[], raw: string, max = 3): T[] {
  const t = norm(raw);
  return accounts.filter((a) => {
    const words = norm(a.name).trim().split(" ").filter((w) => w.length >= 4 && !STOP.has(w));
    if (words.some((w) => t.includes(` ${w} `))) return true;
    return (a.aliases ?? []).some((al) => al.length >= 3 && t.includes(norm(al)));
  }).slice(0, max);
}

function isoMonthsAgo(today: string, months: number): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

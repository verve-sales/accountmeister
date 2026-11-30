import { and, desc, eq, inArray, notInArray } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { recordAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/identity/actor";
import { canEditSetup, loadSetupContext } from "@/modules/identity/authz";
import type { Route } from "@/modules/eingang/service";

/**
 * e98: Vorstellungs-Mails. Schiebt jemand eine eigene Mail, in der Verve-Kolleg:innen mit Profil (PDF) einem Kunden oder
 * Vermittler vorgestellt werden, in den Ordner „Accountmeister“, legt die Anwendung ohne Rückfrage an:
 * je vorgestellter Person eine Chance (Stand „Profil/Angebot vorgestellt“) mit Position und Kandidatur „vorgestellt“ –
 * kein Einsatz. Die Chance wird Lead in Moco (bei verknüpfter Firma). Der Absender bekommt eine Meldung; Löschen geht
 * mit einem Klick in der Kurzansicht (samt Lead).
 *
 * Erkannt wird nur, was eindeutig ist: Absender aus dem eigenen Haus, ein PDF im Anhang, ein Vorstellungs-Stichwort und
 * eine aktive Verve-Person mit vollem Namen in Betreff, Text oder Dateiname (bzw. Nachname im Dateinamen). Profile
 * selbst werden nicht gespeichert.
 */

const KEYWORDS = /\b(profil(e|en)?|beraterprofil|vorstell\w*|stelle\w* (ihnen|dir|euch) .{0,40}vor|lebenslauf|cv|kandidat\w*|skill\s?profil|anbei)\b/i;
const norm = (s: string) => ` ${s.toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z0-9äöüß]+/g, " ").replace(/\s+/g, " ").trim()} `;
const clean = (n: string) => n.replace(/\s*\(.*?\)\s*/g, " ").trim();

/** Vorprüfung ohne Anhänge: lohnt es, die Anhänge zu holen? */
export function mayBePresentation(subject: string, text: string): boolean {
  return KEYWORDS.test(`${subject}\n${text.slice(0, 4000)}`);
}

export type PresentedPerson = { userId: string; name: string };

/** Vorstellungs-Mail erkennen – liefert die vorgestellten Verve-Personen oder null. */
export async function detectPresentation(workspaceId: string, m: { subject: string; text: string; fromEmail: string | null; attachmentNames: string[] }): Promise<PresentedPerson[] | null> {
  if (!m.attachmentNames.some((n) => /\.pdf$/i.test(n))) return null;
  const head = `${m.subject}\n${m.text.slice(0, 4000)}`;
  if (!KEYWORDS.test(head) && !m.attachmentNames.some((n) => KEYWORDS.test(n.replace(/[_.-]+/g, " ")))) return null;
  const users = await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true, displayName: true, email: true } });
  const ownDomains = new Set(users.map((u) => u.email.split("@")[1]?.toLowerCase()).filter(Boolean));
  if (!m.fromEmail || !ownDomains.has(m.fromEmail.split("@")[1]?.toLowerCase() ?? "")) return null;
  const textN = norm(head);
  const fileN = norm(m.attachmentNames.filter((n) => /\.pdf$/i.test(n)).join(" ").replace(/[_.-]+/g, " "));
  const lastCount = new Map<string, number>();
  for (const u of users) { const w = norm(clean(u.displayName)).trim().split(" "); if (w.length > 1) lastCount.set(w.at(-1)!, (lastCount.get(w.at(-1)!) ?? 0) + 1); }
  const hits = users.filter((u) => {
    const w = norm(clean(u.displayName)).trim().split(" ").filter(Boolean);
    if (w.length < 2) return false;
    const full = ` ${w.join(" ")} `;
    const last = w.at(-1)!;
    // Signatur des Absenders zählt nicht als Vorstellung – außer sein Name steht im Dateinamen
    const isSender = u.email.toLowerCase() === m.fromEmail!.toLowerCase();
    if (fileN.includes(full) || (last.length >= 4 && lastCount.get(last) === 1 && fileN.includes(` ${last} `))) return true;
    return !isSender && textN.includes(full);
  });
  return hits.length ? hits.slice(0, 5).map((u) => ({ userId: u.id, name: clean(u.displayName) })) : null;
}

/** Rolle aus dem Betreff: ohne Präfixe, Namen und Füllwörter. */
export function roleFromSubject(subject: string, names: string[]): string {
  let s = subject.replace(/^((aw|wg|re|fw|fwd|antw)\s*:\s*)+/i, " ");
  for (const n of names) for (const part of [n, ...n.split(" ")].filter((x) => x.length >= 3)) s = s.replace(new RegExp(part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), " ");
  s = s.replace(/\b(profil(e|en)?|beraterprofil|vorstellung|vorstellen|lebenslauf|cv|kandidat(in|en)?|anbei|unser(e|en)?|für|fuer|als|von|und|mit|herr|frau)\b/gi, " ");
  s = s.replace(/[|:–—\-_/,()]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length >= 3 ? s.slice(0, 120) : "Vorstellung";
}

export type PresentationResult = { created: { opportunityId: string; title: string; person: string; lead: string | null }[]; skipped: { person: string; reason: string }[] };

/** Je Person eine Chance (vorgestellt) mit Position und Kandidatur; bestehende passende Chance wird genutzt. */
export async function createFromPresentation(actor: Actor, route: Route, m: { subject: string; receivedAt: string; recipients: string; persons: PresentedPerson[] }): Promise<PresentationResult> {
  const out: PresentationResult = { created: [], skipped: [] };
  const account = route.account!;
  // Projekt: das erkannte, sonst das zuletzt geänderte laufende, in dem die Person schreiben darf, sonst „Vorstellungen“ neu
  let setupId: string | null = route.ctx && canEditSetup(actor, route.ctx) ? route.ctx.setup.id : null;
  if (!setupId) {
    const setups = await db.query.projectSetups.findMany({ where: and(eq(schema.projectSetups.accountId, account.id), inArray(schema.projectSetups.status, ["ENTWURF", "AKTIV"])), orderBy: desc(schema.projectSetups.updatedAt) });
    for (const s of setups) {
      const c = await loadSetupContext(actor, s.id);
      if (c && canEditSetup(actor, c)) { setupId = s.id; break; }
    }
  }
  if (!setupId) {
    const { createSetup } = await import("@/modules/setups/service");
    const s = await createSetup(actor, { accountId: account.id, name: "Vorstellungen", contextNote: `Vorstellungen von Verve-Kolleg:innen bei ${account.name} (aus Mails).`, bdUserId: account.responsibleBdUserId ?? null, creatorContribution: "ANKER_KONTEXT" });
    setupId = s.id;
  }
  const role = roleFromSubject(m.subject, m.persons.map((p) => p.name));
  const { createOpportunity } = await import("@/modules/opportunities/service");
  const { earmarkPerson } = await import("@/modules/staffing/service");
  const { autoLead } = await import("@/modules/moco/leads");
  const open = await db.query.opportunities.findMany({ where: and(eq(schema.opportunities.accountId, account.id), notInArray(schema.opportunities.status, ["BEENDET", "BEAUFTRAGT"])), columns: { id: true, title: true, status: true } });
  const openPos = open.length ? await db.query.staffingPositions.findMany({ where: inArray(schema.staffingPositions.opportunityId, open.map((o) => o.id)), columns: { id: true, opportunityId: true } }) : [];
  const openCands = openPos.length ? await db.query.candidacies.findMany({ where: and(inArray(schema.candidacies.positionId, openPos.map((p) => p.id)), eq(schema.candidacies.isActive, true)), columns: { positionId: true, internalUserId: true, freelancerId: true } }) : [];
  const oppOfPos = new Map(openPos.map((p) => [p.id, p.opportunityId]));
  for (const p of m.persons) {
    try {
      // schon vorgestellt? → nichts doppelt anlegen
      const already = openCands.find((c) => c.internalUserId === p.userId);
      if (already) {
        out.skipped.push({ person: p.name, reason: `ist bei ${account.name} schon an der Chance „${open.find((o) => o.id === oppOfPos.get(already.positionId))?.title ?? "?"}“ vorgesehen` });
        continue;
      }
      // passende offene Chance ohne Person (Titel steckt im Betreff) → nutzen statt neu
      const subj = norm(m.subject);
      const taken = new Set(openCands.map((c) => oppOfPos.get(c.positionId)));
      const fit = open.filter((o) => !taken.has(o.id) && norm(o.title).trim().length >= 4 && subj.includes(norm(o.title)));
      let opp = fit.length === 1 ? fit[0]! : null;
      if (!opp) {
        const created = await createOpportunity(actor, { setupId, title: `${role} – ${p.name}`.slice(0, 200), needDescription: `${p.name} per Mail vorgestellt: „${m.subject}“ am ${new Date(m.receivedAt).toLocaleDateString("de-DE")}${m.recipients ? ` an ${m.recipients}` : ""}.`.slice(0, 4000), trigger: "Vorstellungs-Mail", kind: "VERVE_EXPERTE", roleName: role === "Vorstellung" ? "" : role, headcount: 1 }, { noLead: true });
        opp = { id: created.id, title: created.title, status: created.status };
      }
      if (!["PROFIL_ANGEBOT_VORGESTELLT", "AUSWAHL_BESTELLUNG"].includes(opp.status)) {
        await db.update(schema.opportunities).set({ status: "PROFIL_ANGEBOT_VORGESTELLT", statusReason: "Profil per Mail vorgestellt", updatedAt: new Date() }).where(eq(schema.opportunities.id, opp.id));
        await recordAudit(db, actor, "opportunity.status_changed", "OPPORTUNITY", opp.id, { von: opp.status, nach: "PROFIL_ANGEBOT_VORGESTELLT", quelle: "Vorstellungs-Mail" });
      }
      const r = await earmarkPerson(actor, opp.id, { resourceKind: "INTERN", internalUserId: p.userId, title: role === "Vorstellung" ? opp.title.replace(/\s+–\s+[^–]+$/, "") || "Vorstellung" : role, reason: `Vorgestellt per Mail „${m.subject.slice(0, 200)}“` });
      await db.update(schema.candidacies).set({ status: "VORGESTELLT", statusReason: "Profil per Mail vorgestellt", updatedAt: new Date() }).where(eq(schema.candidacies.id, r.candidacy.id));
      await db.insert(schema.candidacyEvents).values({ workspaceId: actor.workspaceId, candidacyId: r.candidacy.id, kind: "STATUS", fromStatus: "IDENTIFIZIERT", toStatus: "VORGESTELLT", reason: "Profil per Mail vorgestellt", createdBy: actor.userId });
      let lead: string | null = null;
      try {
        const l = await autoLead(actor, opp.id);
        lead = l.dealId ? (l.created ? "Lead in Moco angelegt" : "mit Lead in Moco verknüpft") : l.note;
      } catch (e) {
        lead = `Lead in Moco: ${(e as Error).message.slice(0, 120)}`;
      }
      out.created.push({ opportunityId: opp.id, title: opp.title, person: p.name, lead });
    } catch (e) {
      out.skipped.push({ person: p.name, reason: (e as Error).message.slice(0, 200) });
    }
  }
  return out;
}

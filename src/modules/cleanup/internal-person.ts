import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { normName } from "@/modules/moco/import";

/**
 * e116: Eine Person, ein Datensatz. Interne Mitarbeitende haben einen Zugang (mit Moco-ID und E-Mail). Entsteht für
 * dieselbe Person zusätzlich ein Freelancer-Datensatz (z. B. weil in „Angebot & Bestellung“ der Name neu eingetippt
 * wurde), führt die Anwendung sie doppelt. Dieses Modul
 *  - erkennt solche Datensätze (gleiche Moco-ID, gleiche E-Mail oder – bei einem „nackten“ Datensatz ohne E-Mail und
 *    ohne Moco-ID – exakt gleicher Name wie genau ein aktiver Zugang),
 *  - überführt sie: Einsätze, Kandidaturen, Vorgänge und Aufträge hängen danach an der internen Person; der
 *    Freelancer-Datensatz wird stillgelegt (nicht gelöscht), und
 *  - verhindert Neuanlagen (siehe createFreelancer und Auftragseingang).
 */

export type InternalTwin = { freelancerId: string; userId: string; name: string; reason: "MOCO_ID" | "EMAIL" | "NAME"; auto: boolean };

type UserLite = { id: string; displayName: string; email: string; mocoUserId: number | null };

/** Aktiver Zugang, der dieselbe Person ist – über E-Mail oder exakt gleichen Namen (nur wenn eindeutig). */
export async function internalUserFor(workspaceId: string, p: { name?: string | null; email?: string | null; mocoUserId?: number | null }): Promise<UserLite | null> {
  const users = await db.query.users.findMany({ where: and(eq(schema.users.workspaceId, workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true, displayName: true, email: true, mocoUserId: true } });
  if (p.mocoUserId) {
    const m = users.find((u) => u.mocoUserId === p.mocoUserId);
    if (m) return m;
  }
  const mail = p.email?.trim().toLowerCase();
  if (mail) {
    const m = users.find((u) => u.email.toLowerCase() === mail);
    if (m) return m;
  }
  const n = p.name ? normName(p.name) : "";
  if (n.split(" ").length >= 2) {
    const hits = users.filter((u) => normName(u.displayName) === n);
    if (hits.length === 1) return hits[0]!;
  }
  return null;
}

export async function findInternalTwins(workspaceId: string): Promise<InternalTwin[]> {
  const [fls, users] = await Promise.all([
    db.query.freelancers.findMany({ where: and(eq(schema.freelancers.workspaceId, workspaceId), isNull(schema.freelancers.mergedIntoId)), columns: { id: true, displayName: true, email: true, mocoUserId: true } }),
    db.query.users.findMany({ where: and(eq(schema.users.workspaceId, workspaceId), eq(schema.users.status, "ACTIVE")), columns: { id: true, displayName: true, email: true, mocoUserId: true } }),
  ]);
  const out: InternalTwin[] = [];
  for (const f of fls) {
    const byMoco = f.mocoUserId ? users.find((u) => u.mocoUserId === f.mocoUserId) : undefined;
    const mail = f.email?.trim().toLowerCase();
    const byMail = !byMoco && mail ? users.find((u) => u.email.toLowerCase() === mail) : undefined;
    const n = normName(f.displayName);
    const byName = !byMoco && !byMail && n.split(" ").length >= 2 ? users.filter((u) => normName(u.displayName) === n) : [];
    const sameNameFls = fls.filter((x) => normName(x.displayName) === n).length;
    if (byMoco) out.push({ freelancerId: f.id, userId: byMoco.id, name: f.displayName, reason: "MOCO_ID", auto: true });
    else if (byMail) out.push({ freelancerId: f.id, userId: byMail.id, name: f.displayName, reason: "EMAIL", auto: true });
    // „nackter“ Datensatz (keine E-Mail, keine Moco-ID) mit exakt dem Namen genau eines Zugangs: nichts spricht für eine andere Person
    else if (byName.length === 1) out.push({ freelancerId: f.id, userId: byName[0]!.id, name: f.displayName, reason: "NAME", auto: !f.email && !f.mocoUserId && sameNameFls === 1 });
  }
  return out;
}

/** Freelancer-Datensatz ist eine interne Person: alles umhängen, Datensatz stilllegen. */
export async function convertFreelancerToInternal(workspaceId: string, freelancerId: string, userId: string, actorUserId: string | null, reason: string): Promise<{ engagements: number; cases: number }> {
  const [f, u] = await Promise.all([
    db.query.freelancers.findFirst({ where: and(eq(schema.freelancers.id, freelancerId), eq(schema.freelancers.workspaceId, workspaceId), isNull(schema.freelancers.mergedIntoId)) }),
    db.query.users.findFirst({ where: and(eq(schema.users.id, userId), eq(schema.users.workspaceId, workspaceId), eq(schema.users.status, "ACTIVE")) }),
  ]);
  if (!f || !u) return { engagements: 0, cases: 0 };
  let nE = 0;
  let nC = 0;
  await db.transaction(async (tx) => {
    const engs = await tx.query.engagements.findMany({ where: eq(schema.engagements.freelancerId, f.id) });
    for (const e of engs) {
      await tx.update(schema.engagements).set({ internalUserId: u.id, freelancerId: null, strandId: null, updatedAt: new Date() }).where(eq(schema.engagements.id, e.id));
      await tx.update(schema.staffingPositions).set({ resourceKind: "INTERN", updatedAt: new Date() }).where(eq(schema.staffingPositions.id, e.positionId));
      await tx.update(schema.opportunities).set({ kind: "VERVE_EXPERTE", updatedAt: new Date() }).where(eq(schema.opportunities.id, e.opportunityId));
      if (e.orderId) await tx.update(schema.orders).set({ consultantUserId: u.id, consultantName: u.displayName, updatedAt: new Date() }).where(eq(schema.orders.id, e.orderId));
      await tx.insert(schema.auditEvents).values({ workspaceId, actorUserId, action: "engagement.person_corrected", objectType: "ENGAGEMENT", objectId: e.id, changes: { von: `freelancer:${f.id}`, nach: `intern:${u.id}`, grund: reason } });
      nE++;
    }
    const cands = await tx.query.candidacies.findMany({ where: eq(schema.candidacies.freelancerId, f.id), columns: { id: true, positionId: true, isActive: true } });
    for (const c of cands) {
      // dieselbe Position hat schon eine aktive Kandidatur der internen Person → die doppelte ruhen lassen
      const clash = c.isActive ? await tx.query.candidacies.findFirst({ where: and(eq(schema.candidacies.positionId, c.positionId), eq(schema.candidacies.internalUserId, u.id), eq(schema.candidacies.isActive, true)), columns: { id: true } }) : null;
      await tx.update(schema.candidacies).set({ internalUserId: u.id, freelancerId: null, strandId: null, ...(clash ? { isActive: false } : {}), updatedAt: new Date() }).where(eq(schema.candidacies.id, c.id));
    }
    const cases = await tx.update(schema.orderCases).set({ internalUserId: u.id, freelancerId: null, personName: u.displayName, strandId: null, updatedAt: new Date() }).where(eq(schema.orderCases.freelancerId, f.id)).returning({ id: schema.orderCases.id });
    nC = cases.length;
    await tx.update(schema.contractDocuments).set({ freelancerId: null }).where(eq(schema.contractDocuments.freelancerId, f.id));
    await tx.delete(schema.strands).where(eq(schema.strands.freelancerId, f.id));
    // stilllegen: wie eine zusammengeführte Dublette ausgeblendet (zeigt auf sich selbst), Moco-ID frei
    await tx.update(schema.freelancers).set({ mergedIntoId: f.id, mocoUserId: null, availabilityNote: `Interne Person (${u.displayName}) – Datensatz stillgelegt`, updatedAt: new Date() }).where(eq(schema.freelancers.id, f.id));
    await tx.insert(schema.auditEvents).values({ workspaceId, actorUserId, action: "freelancer.converted_to_internal", objectType: "FREELANCER", objectId: f.id, changes: { name: f.displayName, zugang: u.id, grund: reason, einsaetze: nE, vorgaenge: nC } });
  });
  const { touchStrands } = await import("@/modules/strands/service");
  await touchStrands(workspaceId).catch((e) => console.error("Stränge nach Personen-Korrektur", (e as Error).message));
  return { engagements: nE, cases: nC };
}

const REASON: Record<InternalTwin["reason"], string> = { MOCO_ID: "gleiche Moco-ID", EMAIL: "gleiche E-Mail", NAME: "gleicher Name, Datensatz ohne E-Mail und Moco-ID" };

/** Täglich und nach Eingängen: eindeutige Fälle sofort überführen. Gibt zurück, was überführt wurde und was offen bleibt. */
export async function fixInternalTwins(workspaceId: string, actorUserId: string | null = null, opts: { includeNameOnly?: string[] } = {}): Promise<{ converted: { name: string; engagements: number }[]; open: InternalTwin[] }> {
  const twins = await findInternalTwins(workspaceId);
  const converted: { name: string; engagements: number }[] = [];
  const open: InternalTwin[] = [];
  for (const t of twins) {
    if (t.auto || opts.includeNameOnly?.includes(t.freelancerId)) {
      const r = await convertFreelancerToInternal(workspaceId, t.freelancerId, t.userId, actorUserId, REASON[t.reason]);
      converted.push({ name: t.name, engagements: r.engagements });
    } else open.push(t);
  }
  return { converted, open };
}

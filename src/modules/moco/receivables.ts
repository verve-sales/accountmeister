import { eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { plusDaysIso, todayIso } from "@/modules/work/calendar";
import { getMocoClient, mocoEnabled, type MocoTimeClient } from "./client";

/**
 * e181: Offene Rechnungen aus Moco lesen und als letzten Stand ablegen (Kennzahl „Ausstehende Forderungen“). Nur gelesen –
 * Moco führt Rechnungen und Zahlungen. Offen heißt in Moco: versendet, teilweise bezahlt oder überfällig. Bei teilweise
 * bezahlten Rechnungen wird der Zahlungseingang abgezogen. Scheitert der Abruf, bleibt der letzte gute Stand stehen und
 * der Grund wird vermerkt. Der Abruf liest das ganze Moco-Konto – bei mehreren Arbeitsräumen an einem Moco-Konto sähe
 * jeder dieselben Rechnungen (heute gibt es einen).
 */
export const OPEN_INVOICE_STATUS = ["sent", "partially_paid", "overdue"];
const LOOKBACK_DAYS = 3 * 365;

export async function syncReceivables(workspaceId: string, deps: { client?: Pick<MocoTimeClient, "invoices" | "invoicePayments"> } = {}, today = todayIso()): Promise<{ ok: boolean; note: string | null; invoices: number }> {
  if (!deps.client && !mocoEnabled()) return { ok: false, note: "Moco ist nicht angebunden.", invoices: 0 };
  const client = deps.client ?? getMocoClient();
  const fail = async (note: string) => {
    // der letzte gute Stand bleibt; nur der Hinweis und der Zeitpunkt des Versuchs werden festgehalten
    await db.insert(schema.receivablesSnapshots).values({ workspaceId, fetchedAt: new Date(0), ok: false, note, invoices: [] }).onConflictDoUpdate({ target: schema.receivablesSnapshots.workspaceId, set: { ok: false, note } });
    return { ok: false, note, invoices: 0 };
  };
  if (!client.invoices) return fail("Der Moco-Zugang kann keine Rechnungen lesen.");
  const from = plusDaysIso(today, -LOOKBACK_DAYS);
  try {
    const open = (await client.invoices({ from, to: today, status: OPEN_INVOICE_STATUS })).filter((i) => OPEN_INVOICE_STATUS.includes(i.status.toLowerCase()));
    const paid = new Map<number, number>();
    let note: string | null = null;
    if (open.some((i) => i.status.toLowerCase() === "partially_paid")) {
      if (client.invoicePayments) {
        const ids = new Set(open.map((i) => i.id));
        for (const p of await client.invoicePayments({ from, to: today })) if (ids.has(p.invoiceId)) paid.set(p.invoiceId, (paid.get(p.invoiceId) ?? 0) + p.paidTotal);
      } else note = "Zahlungseingänge sind nicht lesbar – teilweise bezahlte Rechnungen stehen mit dem vollen Betrag.";
    }
    const rows = open.map((i) => ({ id: i.id, identifier: i.identifier, title: i.title, date: i.date, dueDate: i.dueDate ?? null, status: i.status.toLowerCase(), gross: i.grossTotal ?? i.netTotal ?? 0, paid: Math.round((paid.get(i.id) ?? 0) * 100) / 100, customerId: i.customerId ?? null, projectId: i.projectId, currency: i.currency ?? null }));
    await db.insert(schema.receivablesSnapshots).values({ workspaceId, fetchedAt: new Date(), ok: true, note, invoices: rows }).onConflictDoUpdate({ target: schema.receivablesSnapshots.workspaceId, set: { fetchedAt: new Date(), ok: true, note, invoices: rows } });
    return { ok: true, note, invoices: rows.length };
  } catch (e) {
    const msg = (e as Error).message;
    return fail(/HTTP 40[13]/.test(msg) ? "Der Moco-Schlüssel darf keine Rechnungen lesen." : `Rechnungen nicht lesbar (${msg.slice(0, 120)})`);
  }
}

export async function loadReceivables(workspaceId: string) {
  return (await db.query.receivablesSnapshots.findFirst({ where: eq(schema.receivablesSnapshots.workspaceId, workspaceId) })) ?? null;
}

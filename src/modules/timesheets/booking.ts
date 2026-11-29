import type { schema } from "@/db/client";

type Settings = { moco: { mode: string; pilot: string[] } };

/**
 * e93: Gilt die Moco-Buchung für dieses Timesheet? Bei „Pilot“: der Berater des Einsatzes steht auf der Pilotliste bzw.
 * bei Freelancern die Person, die hochgeladen oder bestätigt hat (Backoffice).
 */
export function bookingFor(settings: Settings, e: Pick<typeof schema.engagements.$inferSelect, "internalUserId" | "freelancerId">, ts: Pick<typeof schema.timesheets.$inferSelect, "confirmedBy" | "uploadedBy"> | null): boolean {
  if (settings.moco.mode === "ALLE") return true;
  if (settings.moco.mode !== "PILOT") return false;
  const pilot = new Set(settings.moco.pilot);
  if (e.internalUserId) return pilot.has(e.internalUserId);
  return !!ts && (pilot.has(ts.confirmedBy ?? "") || pilot.has(ts.uploadedBy));
}


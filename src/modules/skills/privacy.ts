import { and, eq } from "drizzle-orm";
import { db, schema } from "@/db/client";
import { ConflictError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/identity/actor";
import { requirePerson } from "./policy";

/**
 * e173 Datenschutzinformation zu Kompetenzen und Academy. Jede Person bestätigt sie einmal, bevor sie den Bereich
 * nutzt – erst danach kann sie sich selbst einschätzen, und erst danach meldet der Accountmeister sie an die Academy.
 * Es ist eine Kenntnisnahme, keine Einwilligung: Sie lässt sich nicht zurückziehen. Ändert sich der Text, steigt die
 * Version, und alle bestätigen neu.
 */
export const PRIVACY_VERSION = "2026-12.2";

/** Der Text, wie er angezeigt wird. Inhaltlich beschreibt er nur, was das Programm tatsächlich tut. */
export const PRIVACY_SECTIONS: { title: string; text: string }[] = [
  { title: "Worum es geht", text: "Im Bereich „Kompetenzen“ hält Verve fest, welche Fähigkeiten du hast und welche du entwickeln willst: deine Selbsteinschätzung, die Praxisbestätigungen deiner Teamleitung, Kursbelege aus der Verve Academy und die Zielstufen deines Profils. Es gibt keinen Gesamtwert und keine Rangliste." },
  { title: "Dein CV", text: "Deine Teamleitung oder die Geschäftsführung kann deinen CV einmal einlesen, um deinen Katalog vorzubefüllen. Gespeichert werden nur einzelne Begriffe (zum Beispiel „Python“) mit der Zahl der Projekte, der Dauer und dem letzten Jahr – nicht die Datei, kein Profiltext, keine Kunden, keine Projektbeschreibungen. Daraus entstehen Vorschläge, höchstens auf Stufe 2. Zur Einschätzung werden sie erst, wenn du sie selbst übernimmst. Du siehst, wer wann eine Datei über dich hochgeladen hat. Beim Einlesen hilft ein KI-Dienst (Langdock, Verarbeitung in der EU): Er bekommt deinen CV ohne Kontaktdaten, Anschrift, Geburtsdatum, Bild und Vergütung und leitet aus deiner Erfahrung passende Katalogeinträge ab – jeweils mit einer wörtlichen Textstelle aus deinem CV und höchstens auf Stufe 2. Projekt- und Kundenangaben im CV sieht der KI-Dienst dabei; gespeichert wird davon im Accountmeister nichts, auch kein Text des KI-Dienstes. Du siehst am Upload, dass der KI-Dienst mitgelesen hat. An die Academy geht dein CV nie." },
  { title: "Wer deine Daten sieht", text: "Du selbst, deine Teamleitung und die Geschäftsführung. Niemand sonst – auch nicht andere Teamleitungen, Sales Operations, Backoffice oder die Verwaltung. Öffnet deine Teamleitung oder die Geschäftsführung deinen Bereich, wird das protokolliert; das Protokoll kannst du einsehen." },
  { title: "Was an die Verve Academy geht", text: "Damit du in der Academy lernen kannst, übermittelt der Accountmeister dorthin deinen Namen, deine dienstliche Mailadresse, deine Rolle in der Academy sowie deine Zielstufen, Praxisbestätigungen und Selbsteinschätzungen. Nicht übermittelt werden dein Team, wer dich bestätigt hat, Inhalte deines CV, dein Ratecard-Level oder dein Gehalt. Die Übermittlung beginnt erst, nachdem du diese Information bestätigt hast." },
  { title: "Löschung", text: "Scheidest du aus, wird dein Konto in der Academy sofort gesperrt und sechs Wochen später mit deinem Lernstand gelöscht." },
  { title: "Fragen", text: "Wende dich an die Geschäftsführung oder den Datenschutzbeauftragten." },
];

export type PrivacyStatus = { acked: boolean; at: Date | null; version: string };

async function rowOf(workspaceId: string, userId: string) {
  return db.query.skillPrivacyAcks.findFirst({ where: and(eq(schema.skillPrivacyAcks.userId, userId), eq(schema.skillPrivacyAcks.workspaceId, workspaceId)) });
}

/** Hat die Person den aktuellen Stand der Information bestätigt? */
export async function privacyStatus(actor: Actor): Promise<PrivacyStatus> {
  await requirePerson(actor, "person.view", actor.userId);
  const r = await rowOf(actor.workspaceId, actor.userId);
  const ok = r?.version === PRIVACY_VERSION;
  return { acked: ok, at: ok ? r!.ackAt : null, version: PRIVACY_VERSION };
}

/** Bestätigen – nur für sich selbst; wiederholtes Bestätigen ändert nichts. */
export async function ackPrivacy(actor: Actor): Promise<void> {
  await requirePerson(actor, "person.view", actor.userId);
  const r = await rowOf(actor.workspaceId, actor.userId);
  if (r?.version === PRIVACY_VERSION) return;
  await db.transaction(async (tx) => {
    await tx
      .insert(schema.skillPrivacyAcks)
      .values({ userId: actor.userId, workspaceId: actor.workspaceId, version: PRIVACY_VERSION })
      .onConflictDoUpdate({ target: schema.skillPrivacyAcks.userId, set: { version: PRIVACY_VERSION, ackAt: new Date() } });
    await recordAudit(tx, actor, "skills.privacy_ack", "USER", actor.userId, { version: PRIVACY_VERSION, vorher: r?.version ?? null });
  });
}

/** Wirft, solange die Person die Information nicht bestätigt hat. */
export async function requireAck(actor: Actor): Promise<void> {
  await requirePerson(actor, "person.view", actor.userId);
  const r = await rowOf(actor.workspaceId, actor.userId);
  if (r?.version !== PRIVACY_VERSION) throw new ConflictError("Bitte bestätige zuerst die Datenschutzinformation zu Kompetenzen und Academy.");
}

/** Für Teamleitung und Geschäftsführung: Wann hat die Person bestätigt? (null = noch nicht) */
export async function privacyAckOf(actor: Actor, userId: string): Promise<Date | null> {
  await requirePerson(actor, "person.view", userId);
  const r = await rowOf(actor.workspaceId, userId);
  return r?.version === PRIVACY_VERSION ? r.ackAt : null;
}

/**
 * Für den Austausch mit der Academy: Personen eines Arbeitsraums, die die Information bestätigt haben – gleich in
 * welcher Fassung. Eine neue Fassung verlangt die erneute Bestätigung vor der Nutzung, hält aber eine laufende
 * Übermittlung nicht an: Sonst würde eine Textänderung alle Konten in der Academy als ausgetreten melden und sperren.
 */
export async function ackedUserIds(workspaceId: string): Promise<Set<string>> {
  const rows = await db.query.skillPrivacyAcks.findMany({ where: eq(schema.skillPrivacyAcks.workspaceId, workspaceId), columns: { userId: true } });
  return new Set(rows.map((r) => r.userId));
}

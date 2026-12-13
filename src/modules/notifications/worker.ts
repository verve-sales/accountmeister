import { getConfig } from "@/lib/config";
import { generateOverdueNotifications } from "@/modules/work/service";
import { dispatchDigests, dispatchPendingEmails } from "./mailer";
import { db, schema } from "@/db/client";
import { eq } from "drizzle-orm";

/**
 * Hintergrundtakt im App-Prozess (Etappe 27), gestartet über src/instrumentation.ts:
 * jede Minute Sofort-Mails, stündlich Überfällig-Hinweise, einmal täglich zur MAIL_DIGEST_HOUR den Digest.
 * Läuft nur einmal je Prozess; Fehler werden protokolliert und brechen den Takt nicht ab.
 */
const g = globalThis as unknown as { __amWorker?: boolean };

function berlinHourAndDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

/** Lauf protokollieren (Heartbeat, Ergebnis, Fehler) – sichtbar unter Verwaltung. Fehler brechen den Takt nicht ab. */
export async function runJob(name: string, fn: () => Promise<Record<string, number>>): Promise<void> {
  await (await import("@/modules/settings/deadlines")).loadDeadlines(true).catch(() => null);
  const [row] = await db.insert(schema.jobRuns).values({ name }).returning({ id: schema.jobRuns.id });
  try {
    const counts = await fn();
    await db.update(schema.jobRuns).set({ finishedAt: new Date(), ok: true, counts }).where(eq(schema.jobRuns.id, row!.id));
  } catch (e) {
    await db.update(schema.jobRuns).set({ finishedAt: new Date(), ok: false, error: (e as Error).message.slice(0, 500) }).where(eq(schema.jobRuns.id, row!.id));
    console.error(`Hintergrundlauf ${name}`, (e as Error).message);
  }
}

/** Lief der Job heute (Berliner Datum) schon erfolgreich? */
export async function ranToday(name: string, date: string): Promise<boolean> {
  const { and, desc } = await import("drizzle-orm");
  const last = await db.query.jobRuns.findFirst({ where: and(eq(schema.jobRuns.name, name), eq(schema.jobRuns.ok, true)), orderBy: desc(schema.jobRuns.startedAt) });
  return !!last && berlinHourAndDate(last.startedAt).date === date;
}

export function startNotificationWorker(): void {
  if (g.__amWorker) return;
  g.__amWorker = true;
  let lastOverdueHour = "";
  let lastDigestDate = "";
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const cfg = getConfig();
      const { date, hour } = berlinHourAndDate();
      const hourKey = `${date}T${hour}`;
      if (hourKey !== lastOverdueHour && hour >= 6) {
        lastOverdueHour = hourKey;
        await runJob("ueberfaellig", async () => ({ hinweise: await generateOverdueNotifications() }));
        // Einsatzregeln (Etappe 29): Catch-ups, fällige Check-ins, Verlängerung – idempotent über Schlüssel
        await runJob("einsatz-regeln", async () => {
          const { ensureCatchups, notifyDueCheckins, ensureRenewalDecisions, remindPossibleRenewals } = await import("@/modules/engagements/care");
          const { ensureOrdersEnded } = await import("@/modules/health/service");
          const { db } = await import("@/db/client");
          let beendet = 0;
          for (const ws of await db.query.workspaces.findMany({ columns: { id: true } })) beendet += await ensureOrdersEnded(ws.id);
          return { catchups: await ensureCatchups(), checkinHinweise: await notifyDueCheckins(), verlaengerungen: await ensureRenewalDecisions(), verlaengerungenErledigt: await (await import("@/modules/engagements/care")).settleRenewalsBySuccessor(), wiedervorlagen: await remindPossibleRenewals(), auftraegeBeendet: beendet };
        });
        // e104: Stränge – erst nach der ersten Überführung (von Hand freigegeben) täglich Neues zuordnen
        await runJob("straenge", async () => {
          const { db, schema } = await import("@/db/client");
          const { applyStrands } = await import("@/modules/strands/service");
          let n = 0;
          for (const ws of await db.query.workspaces.findMany({ columns: { id: true } })) {
            const any = await db.query.strands.findFirst({ where: (t, { eq }) => eq(t.workspaceId, ws.id), columns: { id: true } });
            void schema;
            if (any) { const c = await applyStrands(ws.id, null); n += c.einsaetze + c.vorgaenge + c.kandidaturen; }
          }
          return { zugeordnet: n };
        });
        // Vermittler-Anfragen (e57): ohne verschicktes Profil nach 14 Tagen beenden
        await runJob("vermittler-ablauf", async () => {
          const { expireIntermediaryRequests } = await import("@/modules/assignments/service");
          return { beendet: await expireIntermediaryRequests() };
        });
        // e75: Tagesstand der Kennzahlen für Trends
        await runJob("kennzahlen-stand", async () => ({ staende: await (await import("@/modules/overview/trend")).snapshotAll() }));
        // e74: täglicher Abgleich Auftragseingang ↔ Moco und SharePoint (einmal am Tag ab 6 Uhr; schreibt nie zurück)
        await runJob("auftragseingang-abgleich", async () => {
          const { dailyCheckAll } = await import("@/modules/o2o/sync");
          return dailyCheckAll();
        });
        // e93: Moco-Tagesabgleich einmal am Tag (ab 6 Uhr; vorher stündlich) – Personen, Teams, Projekte, eindeutige
        // Übernahmen, Stunden je Einsatz. Ein Neustart des Servers löst keinen zweiten Lauf am selben Tag aus.
        // e129: Austausch mit der Academy (Katalog, Angaben, ausstehende Sendungen) – einmal am Tag
        const { runAcademyDaily } = await import("@/modules/skills/academy");
        // e172: läuft auch bei ausgeschaltetem Austausch – dann räumt er nur nicht übernommene CV-Entwürfe ab
        if (!(await ranToday("academy-austausch", date))) {
          await runJob("academy-austausch", async () => {
            const { neueVorschlaege, ...zahlen } = await runAcademyDaily();
            // benachrichtigt wird erst, wenn die Person hier auch entscheiden kann (ab dem Stichtag)
            const { selfInAccountmeister } = await import("@/modules/skills/policy");
            const { SUGGESTION_NOTICE } = await import("@/modules/skills/cvimport");
            for (const n of selfInAccountmeister() ? neueVorschlaege ?? [] : []) {
              const { notify } = await import("./service");
              await notify(db, { workspaceId: n.workspaceId, userIds: n.userIds, kind: "ZUGEWIESEN", title: SUGGESTION_NOTICE, link: "/kompetenzen/einschaetzung", dedupeKey: `skills-vorschlaege:${date}` }).catch(() => null);
            }
            return zahlen;
          });
        }
        const { mocoEnabled } = await import("@/modules/moco/client");
        if (mocoEnabled() && !(await ranToday("moco-sync", date))) {
          await runJob("moco-sync", async () => {
            const { runDailyMocoSync } = await import("@/modules/moco/sync");
            return runDailyMocoSync();
          });
        }
        // e136: „Nicht im Gleichlauf“ – nach beiden Abgleichen: Übergaben schließen, bei denen Moco stimmt, Liste
        // abgleichen und alarmieren (nach zwei Arbeitstagen Sales Operations, nach fünf die Geschäftsführung)
        if (!(await ranToday("gleichlauf", date))) await runJob("gleichlauf", async () => (await import("@/modules/gleichlauf/service")).runDriftDaily());
      }
      // Mail-Eingang (Etappe 49): Weiterleitungen an das Accountmeister-Postfach, alle zwei Minuten
      if (cfg.MAIL_INBOX_MODE === "graph" && cfg.MAIL_INBOX && new Date().getMinutes() % 2 === 0) {
        const { runMailInbox } = await import("@/modules/mailin/service");
        let seen = 0;
        let counts: Record<string, number> = {};
        try {
          counts = (await runMailInbox()) as unknown as Record<string, number>;
          seen = counts.gesehen ?? 0;
          if (seen > 0) await runJob("mail-eingang", async () => counts);
        } catch (e) {
          await runJob("mail-eingang", async () => { throw e; });
        }
      }
      // Ordner „Accountmeister“ in den verbundenen Postfächern (Etappe 50), alle zwei Minuten
      if (new Date().getMinutes() % 2 === 1) {
        const { runFolderInbox } = await import("@/modules/mailin/service");
        try {
          const counts = (await runFolderInbox()) as unknown as Record<string, number>;
          if ((counts.gesehen ?? 0) > 0 || (counts.fehler ?? 0) > 0) await runJob("mail-ordner", async () => counts);
        } catch (e) {
          await runJob("mail-ordner", async () => { throw e; });
        }
      }
      await dispatchPendingEmails(cfg);
      if (hour >= cfg.MAIL_DIGEST_HOUR && lastDigestDate !== date) {
        lastDigestDate = date;
        await dispatchDigests(cfg);
      }
    } catch (e) {
      console.error("Benachrichtigungstakt", (e as Error).message);
    } finally {
      busy = false;
    }
  };
  setTimeout(tick, 15_000);
  setInterval(tick, 60_000).unref?.();
}

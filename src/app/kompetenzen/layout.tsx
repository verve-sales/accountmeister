import { redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { privacyStatus } from "@/modules/skills/privacy";
import { PrivacyNotice } from "./PrivacyNotice";

/**
 * e173: Vor der ersten Nutzung des Bereichs bestätigt jede Person die Datenschutzinformation. Bis dahin zeigt der
 * ganze Bereich nur diese Information. Die Dienste prüfen die Bestätigung dort, wo es darauf ankommt, selbst noch
 * einmal (Selbsteinschätzung, Meldung an die Academy) – diese Sperre ist nur der Weg dorthin.
 */
export default async function KompetenzenLayout({ children }: { children: React.ReactNode }) {
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  // bewusst ohne Auffangen: Lässt sich der Stand nicht lesen, zeigt der Bereich einen Fehler – nie die Inhalte ohne Bestätigung
  const status = await privacyStatus(actor);
  if (status.acked) return <>{children}</>;
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Kompetenzen</h1>
      <p className="page-lead">Bevor du den Bereich nutzt, lies bitte einmal, was hier mit deinen Daten geschieht, und bestätige es. Danach geht es direkt weiter.</p>
      <PrivacyNotice status={status} />
    </div>
  );
}

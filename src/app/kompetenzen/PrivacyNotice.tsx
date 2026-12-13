import { PendingButton } from "@/components/PendingButton";
import { PRIVACY_SECTIONS, PRIVACY_VERSION, type PrivacyStatus } from "@/modules/skills/privacy";
import { skillsPrivacyAckAction } from "../actions";

const when = (d: Date) => d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Berlin" });

/** e173: Datenschutzinformation zu Kompetenzen und Academy – mit Bestätigung, solange sie fehlt. */
export function PrivacyNotice({ status, back = "/kompetenzen" }: { status: PrivacyStatus; back?: string }) {
  return (
    <section className="card space-y-3" id="datenschutz">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-semibold">Datenschutzinformation: Kompetenzen und Academy</h2>
        <span className="muted text-xs">Stand {PRIVACY_VERSION}</span>
      </div>
      {PRIVACY_SECTIONS.map((s) => (
        <div key={s.title} className="text-sm" style={{ maxWidth: "52rem" }}><strong>{s.title}.</strong> {s.text}</div>
      ))}
      {status.acked ? (
        <p className="text-sm"><span className="status status-ok">bestätigt am {when(status.at!)}</span></p>
      ) : (
        <form action={skillsPrivacyAckAction} className="space-y-3" style={{ borderTop: "1px solid var(--border)", paddingTop: ".8rem" }}>
          <input type="hidden" name="back" value={back} />
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="gelesen" required /> <span>Ich habe die Information gelesen.</span></label>
          <PendingButton className="btn" busy="Speichere …">Bestätigen und weiter</PendingButton>
        </form>
      )}
    </section>
  );
}

import { LEVEL_NAME } from "@/modules/skills/levels";

/** Stufe als vier Segmente mit Zahl und Namen; Sprachniveaus (A1–C2) als Text. Nur Darstellung. */
export function Level({ level, tone, sub }: { level: string | null | undefined; tone?: "target" | "ok"; sub?: React.ReactNode }) {
  if (!level) return <span className="muted" aria-label="keine Angabe">–</span>;
  const name = LEVEL_NAME[level];
  return (
    <span>
      {name ? (
        <span className={`meter${tone ? ` meter-${tone}` : ""}`} data-level={level} title={`Stufe ${level} von 4: ${name}`}>
          <span className="meter-bar" aria-hidden="true"><i /><i /><i /><i /></span>
          <span><span className="meter-num">{level}</span> <span className="meter-name">{name}</span></span>
        </span>
      ) : (
        <span className="meter" title={`Sprachniveau ${level}`}><span className="meter-num">{level}</span></span>
      )}
      {sub ? <span className="meter-sub">{sub}</span> : null}
    </span>
  );
}

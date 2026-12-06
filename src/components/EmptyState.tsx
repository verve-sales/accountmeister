import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "./Icon";

/**
 * e139: geführte Einrichtung statt leerer Seiten – was hier erscheint, wozu es dient, die nächsten Schritte und ein Knopf.
 * Ist alles erledigt (tone "done"), zeigt der Baustein das als Erfolg.
 */
export function EmptyState({ title, children, steps, action, secondary, tone = "setup" }: { title: string; children?: ReactNode; steps?: ReactNode[]; action?: { href: string; label: string } | null; secondary?: { href: string; label: string } | null; tone?: "setup" | "done" }) {
  return (
    <div className="empty-guide" data-tone={tone}>
      <span className="empty-guide-icon" aria-hidden="true"><Icon name={tone === "done" ? "check" : "sparkles"} size={20} /></span>
      <div style={{ minWidth: 0 }}>
        <div className="font-semibold">{title}</div>
        {children && <div className="muted text-sm mt-1">{children}</div>}
        {steps && steps.length > 0 && <ol className="empty-guide-steps text-sm">{steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
        {(action || secondary) && (
          <div className="flex flex-wrap gap-2 mt-3">
            {action && <Link href={action.href} className="btn btn-small">{action.label}</Link>}
            {secondary && <Link href={secondary.href} className="btn btn-secondary btn-small">{secondary.label}</Link>}
          </div>
        )}
      </div>
    </div>
  );
}

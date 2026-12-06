import Link from "next/link";

export type KundenTab = "grundlagen" | "strategie" | "operativ" | "health" | "bild" | "entwicklung";

/**
 * e140: Der Kunde als ein Arbeitsraum – Grundlagen, Strategie, Operativ, Health-Check, Kundenbild und Entwicklung sind
 * Reiter derselben Kundenseite. Die Adressen bleiben; jede Unterseite zeigt dieselbe Reiterleiste.
 */
export function KundenTabs({ accountId, active, hints = {}, development = false }: { accountId: string; active: KundenTab; hints?: Partial<Record<KundenTab, string>>; development?: boolean }) {
  const tabs: { key: KundenTab; label: string; href: string }[] = [
    { key: "grundlagen", label: "Grundlagen", href: `/kunden/${accountId}?b=grundlagen` },
    { key: "strategie", label: "Strategie", href: `/kunden/${accountId}?b=strategie` },
    { key: "operativ", label: "Operativ", href: `/kunden/${accountId}?b=operativ` },
    { key: "health", label: "Health-Check", href: `/kunden/${accountId}/health` },
    { key: "bild", label: "Kundenbild", href: `/kunden/${accountId}/bild` },
    ...(development ? [{ key: "entwicklung" as const, label: "Entwicklung", href: `/kunden/${accountId}/entwicklung` }] : []),
  ];
  return (
    <nav aria-label="Bereiche des Kunden" className="tabs kunden-tabs">
      {tabs.map((t) => (
        <Link key={t.key} href={t.href} aria-current={active === t.key ? "page" : undefined} className="tab">
          {t.label}
          {hints[t.key] && <span className="muted text-xs block" style={{ fontWeight: 400 }}>{hints[t.key]}</span>}
        </Link>
      ))}
    </nav>
  );
}

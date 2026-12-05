import Link from "next/link";
import type { Actor } from "@/modules/identity/actor";
import { canArea } from "@/modules/skills/policy";

/** Reiter des Bereichs „Kompetenzen“ – gezeigt wird nur, was die Person öffnen darf (die Seiten prüfen selbst noch einmal). */
export async function SkillTabs({ actor, active }: { actor: Actor; active: "ich" | "team" | "katalog" | "profile" | "austausch" }) {
  const [team, exchange] = await Promise.all([canArea(actor, "roster.view"), canArea(actor, "exchange.run")]);
  const tabs = [
    { key: "ich", href: "/kompetenzen", label: "Mein Bereich" },
    ...(team ? [{ key: "team", href: "/kompetenzen/team", label: "Personen" }] : []),
    { key: "profile", href: "/kompetenzen/profile", label: "Skillprofile" },
    { key: "katalog", href: "/kompetenzen/katalog", label: "Katalog" },
    ...(exchange ? [{ key: "austausch", href: "/kompetenzen/austausch", label: "Austausch Academy" }] : []),
  ];
  return (
    <nav className="flex gap-2 flex-wrap" aria-label="Kompetenzen">
      {tabs.map((t) => (
        <Link key={t.key} href={t.href} className={t.key === active ? "btn btn-small" : "btn btn-secondary btn-small"} aria-current={t.key === active ? "page" : undefined}>{t.label}</Link>
      ))}
    </nav>
  );
}

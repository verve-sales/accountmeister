import Link from "next/link";
import type { Actor } from "@/modules/identity/actor";
import { canArea } from "@/modules/skills/policy";
import { getConfig } from "@/lib/config";

/** Reiter des Bereichs „Kompetenzen“ – gezeigt wird nur, was die Person öffnen darf (die Seiten prüfen selbst noch einmal). */
export async function SkillTabs({ actor, active }: { actor: Actor; active: "ich" | "einschaetzung" | "team" | "katalog" | "profile" | "begriffe" | "austausch" | "datenschutz" }) {
  const [team, exchange, terms] = await Promise.all([canArea(actor, "roster.view"), canArea(actor, "exchange.run"), canArea(actor, "terms.manage")]);
  const tabs = [
    { key: "ich", href: "/kompetenzen", label: "Mein Bereich" },
    { key: "einschaetzung", href: "/kompetenzen/einschaetzung", label: "Meine Einschätzung" },
    ...(team ? [{ key: "team", href: "/kompetenzen/team", label: "Personen" }] : []),
    { key: "profile", href: "/kompetenzen/profile", label: "Skillprofile" },
    { key: "katalog", href: "/kompetenzen/katalog", label: "Katalog" },
    ...(terms ? [{ key: "begriffe", href: "/kompetenzen/begriffe", label: "CV-Begriffe" }] : []),
    ...(exchange ? [{ key: "austausch", href: "/kompetenzen/austausch", label: "Austausch Academy" }] : []),
    { key: "datenschutz", href: "/kompetenzen/datenschutz", label: "Datenschutz" },
  ];
  // e166: Absprung in die Academy – nur, wenn ihre Adresse hinterlegt ist
  const raw = getConfig().ACADEMY_BASE_URL ?? "";
  const academyUrl = /^https?:\/\/[^\s]+$/.test(raw) ? raw : null;
  return (
    <nav className="tabs" aria-label="Kompetenzen">
      {tabs.map((t) => (
        <Link key={t.key} href={t.href} className="tab" aria-current={t.key === active ? "page" : undefined}>{t.label}</Link>
      ))}
      {academyUrl && <a href={academyUrl} target="_blank" rel="noreferrer" className="tab" style={{ marginLeft: "auto" }}>Zur Academy ↗</a>}
    </nav>
  );
}

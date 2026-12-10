import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Feedback } from "@/components/Feedback";
import { getCurrentActor } from "@/modules/identity/session";
import { canPerson } from "@/modules/skills/policy";
import { roster } from "@/modules/skills/persons";
import { PersonArea, asSkillFilter } from "../../PersonArea";
import { SkillTabs } from "../../Tabs";

export const metadata = { title: "Kompetenzen – Person" };

/** e129: Bereich einer anderen Person – nur für ihre Teamleitung und die Geschäftsführung, sonst „nicht gefunden“. */
export default async function PersonSkillsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ fehler?: string; ok?: string; erledigt?: string; stand?: string; bestaetigen?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (id === actor.userId) redirect("/kompetenzen");
  if (!(await canPerson(actor, "person.view", id))) notFound();
  // Name für Überschrift und Pfad – aus der Liste, die der Akteur ohnehin sehen darf
  const name = (await roster(actor).catch(() => [])).find((r) => r.userId === id)?.name ?? "Person";
  return (
    <div className="space-y-5">
      <nav className="crumbs" aria-label="Pfad"><Link href="/kompetenzen/team">Personen</Link><span>{name}</span></nav>
      <h1 className="text-2xl font-semibold">{name}</h1>
      <SkillTabs actor={actor} active="team" />
      <Feedback params={sp} />
      <PersonArea actor={actor} userId={id} filter={asSkillFilter(sp.stand)} base={`/kompetenzen/person/${id}`} confirmProfileId={sp.bestaetigen ?? null} />
    </div>
  );
}

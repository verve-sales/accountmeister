import { notFound, redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { getCurrentActor } from "@/modules/identity/session";
import { canPerson } from "@/modules/skills/policy";
import { PersonArea } from "../../PersonArea";
import { SkillTabs } from "../../Tabs";

export const metadata = { title: "Kompetenzen – Person" };

/** e129: Bereich einer anderen Person – nur für ihre Teamleitung und die Geschäftsführung, sonst „nicht gefunden“. */
export default async function PersonSkillsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  if (id === actor.userId) redirect("/kompetenzen");
  if (!(await canPerson(actor, "person.view", id))) notFound();
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Kompetenzen</h1>
      <SkillTabs actor={actor} active="team" />
      <Feedback params={sp} />
      <PersonArea actor={actor} userId={id} />
    </div>
  );
}

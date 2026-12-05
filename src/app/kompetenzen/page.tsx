import { redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { getCurrentActor } from "@/modules/identity/session";
import { PersonArea } from "./PersonArea";
import { SkillTabs } from "./Tabs";

export const metadata = { title: "Kompetenzen" };

/** e129: Mein Bereich – Stammdaten, Skillprofile, Kompetenzen und Entwicklungsziele der angemeldeten Person. */
export default async function MySkillsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Mein Kompetenzbereich</h1>
      <SkillTabs actor={actor} active="ich" />
      <Feedback params={sp} />
      <PersonArea actor={actor} userId={actor.userId} />
    </div>
  );
}

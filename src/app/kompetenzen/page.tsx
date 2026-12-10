import { redirect } from "next/navigation";
import { Feedback } from "@/components/Feedback";
import { getCurrentActor } from "@/modules/identity/session";
import { PersonArea, asSkillFilter } from "./PersonArea";
import { SkillTabs } from "./Tabs";

export const metadata = { title: "Kompetenzen" };

/** e129: Mein Bereich – Stammdaten, Skillprofile, Kompetenzen und Entwicklungsziele der angemeldeten Person. */
export default async function MySkillsPage({ searchParams }: { searchParams: Promise<{ fehler?: string; ok?: string; erledigt?: string; stand?: string; bestaetigen?: string }> }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Mein Kompetenzbereich</h1>
      <SkillTabs actor={actor} active="ich" />
      <Feedback params={sp} />
      <PersonArea actor={actor} userId={actor.userId} filter={asSkillFilter(sp.stand)} base="/kompetenzen" confirmProfileId={sp.bestaetigen ?? null} />
    </div>
  );
}

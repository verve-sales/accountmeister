import { redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { getCurrentActor } from "@/modules/identity/session";
import { privacyStatus } from "@/modules/skills/privacy";
import { PrivacyNotice } from "../PrivacyNotice";
import { SkillTabs } from "../Tabs";

export const metadata = { title: "Kompetenzen – Datenschutz" };

/** e173: die Datenschutzinformation zum Nachlesen, mit dem Datum der eigenen Bestätigung. */
export default async function SkillPrivacyPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Datenschutz</h1>
      <SkillTabs actor={actor} active="datenschutz" />
      <Feedback params={sp} />
      <PrivacyNotice status={await privacyStatus(actor)} back="/kompetenzen/datenschutz" />
    </div>
  );
}

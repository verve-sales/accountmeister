import Link from "next/link";
import { EmptyState } from "@/components/EmptyState";
import { redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { getCurrentActor } from "@/modules/identity/session";
import { listCatalog } from "@/modules/skills/catalog";
import { PROFILE_STATUS_LABEL } from "@/modules/skills/levels";
import { listProfiles } from "@/modules/skills/profiles";
import { PendingButton } from "@/components/PendingButton";
import { skillsReleaseDraftsAction, skillsSeedStandardProfilesAction } from "../../actions";
import { ProfileForm } from "../ProfileForm";
import { SkillTabs } from "../Tabs";

export const metadata = { title: "Kompetenzen – Skillprofile" };

/** e129: Skillprofile – Bibliothek für Teamleitung und Geschäftsführung, für Mitarbeitende nur die eigenen Profile. */
export default async function SkillProfilesPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const lib = await listProfiles(actor);
  const catalog = lib.canManage ? await listCatalog(actor) : null;
  // e133: Junior und Senior einer Rolle stehen zusammen – dieselben Profile, nur gruppiert
  const byRole = new Map<string, ((typeof lib.rows)[number] & { grade: string })[]>();
  for (const p of lib.rows) {
    const cut = p.name.lastIndexOf(" – ");
    const [role, grade] = cut > 0 ? [p.name.slice(0, cut), p.name.slice(cut + 3)] : [p.name, ""];
    byRole.set(role, [...(byRole.get(role) ?? []), { ...p, grade }]);
  }
  const roles = [...byRole.entries()].sort((a, b) => a[0].localeCompare(b[0], "de"));
  const anyOther = lib.rows.some((p) => !/ – (Junior|Senior)$/.test(p.name));
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Skillprofile</h1>
      <SkillTabs actor={actor} active="profile" />
      <Feedback params={sp} />
      <p className="page-lead">{lib.all ? "Ein Skillprofil nennt je Katalogeintrag die Zielstufe. Die Geschäftsführung pflegt die Profile und gibt sie frei; zuordnen lässt sich nur ein freigegebenes Profil." : "Hier stehen die Profile, die dir zugeordnet sind."}</p>
      <section className="card">
        {lib.rows.length === 0 ? (lib.all ? <EmptyState title="Noch kein Skillprofil angelegt" steps={["Katalog übernehmen (Reiter „Katalog“).", "Unten „Vorschläge anlegen“ – je Standardrolle ein Junior- und ein Senior-Profil als Entwurf.", "Entwürfe prüfen und freigeben, dann Personen zuordnen."]}>Ein Skillprofil beschreibt, welche Stufe eine Rolle in welchen Katalogeinträgen braucht. Daran misst der Bereich Kompetenzen den Stand jeder Person.</EmptyState> : <EmptyState title="Dir ist noch kein Profil zugeordnet">Deine Teamleitung oder die Geschäftsführung ordnet dir ein Skillprofil zu. Danach siehst du hier, welche Stufen deine Rolle verlangt.</EmptyState>) : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Rolle</th><th>Junior</th><th>Senior</th>{anyOther && <th>Ohne Ausprägung</th>}</tr></thead>
            <tbody>{roles.map(([role, ps]) => (
              <tr key={role}>
                <td><strong>{role}</strong></td>
                {(anyOther ? ["Junior", "Senior", ""] : ["Junior", "Senior"]).map((g) => (
                  <td key={g || "x"}>{ps.filter((p) => (g ? p.grade === g : p.grade !== "Junior" && p.grade !== "Senior")).map((p) => (
                    <div key={p.id} className="flex items-center gap-2 flex-wrap">
                      <Link href={`/kompetenzen/profile/${p.id}`} className="link" style={{ fontVariantNumeric: "tabular-nums" }}>{p.code}</Link>
                      <span className={p.status === "VALID" ? "status status-ok" : p.status === "DRAFT" ? "status status-warn" : "status"}>{PROFILE_STATUS_LABEL[p.status]}</span>
                      <span className="muted text-xs">Version {p.version} · {p.requirements} Anforderungen{lib.all ? ` · ${p.persons} ${p.persons === 1 ? "Person" : "Personen"}` : ""}</span>
                    </div>
                  ))}</td>
                ))}
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>
      {lib.canManage && catalog && catalog.entries.length > 0 && (
        <section className="card">
          <h2 className="font-semibold mb-1">Vorschläge für die Standardrollen</h2>
          <p className="muted text-xs mb-2">Legt für die 23 Standardrollen je ein Profil „Junior“ und „Senior“ als Entwurf an (46 Profile). Vorhandene Profile mit gleichem Namen bleiben unberührt. Entwürfe lassen sich bearbeiten; zuordnen lässt sich ein Profil erst nach der Freigabe.</p>
          <div className="flex gap-2 flex-wrap">
            <form action={skillsSeedStandardProfilesAction} data-inline><PendingButton className="btn btn-secondary btn-small" busy="Lege an …">Vorschläge anlegen</PendingButton></form>
            {lib.rows.some((r) => r.status === "DRAFT") && <form action={skillsReleaseDraftsAction} data-inline><PendingButton className="btn btn-secondary btn-small" busy="Gebe frei …" title="Gibt alle Entwürfe mit mindestens einer Anforderung frei">Alle Entwürfe freigeben</PendingButton></form>}
          </div>
        </section>
      )}
      {lib.canManage && catalog && (
        <details className="card">
          <summary className="font-semibold cursor-pointer">Neues Profil anlegen</summary>
          <div className="mt-2">{catalog.entries.length === 0 ? <p className="empty">Zuerst den Katalog übernehmen (Reiter „Katalog“).</p> : <ProfileForm profile={null} entries={catalog.entries} />}</div>
        </details>
      )}
    </div>
  );
}

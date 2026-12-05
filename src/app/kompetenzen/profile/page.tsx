import Link from "next/link";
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
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Skillprofile</h1>
      <SkillTabs actor={actor} active="profile" />
      <Feedback params={sp} />
      <p className="page-lead">{lib.all ? "Ein Skillprofil nennt je Katalogeintrag die Zielstufe. Die Geschäftsführung pflegt die Profile und gibt sie frei; zuordnen lässt sich nur ein freigegebenes Profil." : "Hier stehen die Profile, die dir zugeordnet sind."}</p>
      <section className="card">
        {lib.rows.length === 0 ? <p className="empty">{lib.all ? "Noch kein Profil angelegt." : "Dir ist noch kein Profil zugeordnet."}</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Nr.</th><th>Profil</th><th>Stand</th><th style={{ textAlign: "right" }}>Anforderungen</th>{lib.all && <th style={{ textAlign: "right" }}>Personen</th>}</tr></thead>
            <tbody>{lib.rows.map((p) => {
              const [role, grade] = p.name.includes(" – ") ? [p.name.slice(0, p.name.lastIndexOf(" – ")), p.name.slice(p.name.lastIndexOf(" – ") + 3)] : [p.name, ""];
              return (
                <tr key={p.id}>
                  <td><span className="muted" style={{ fontVariantNumeric: "tabular-nums" }}>{p.code}</span></td>
                  <td><Link href={`/kompetenzen/profile/${p.id}`} className="link"><strong>{role}</strong></Link>{grade && <span className={grade === "Senior" ? "status status-info" : "status"} style={{ marginLeft: 8 }}>{grade}</span>}</td>
                  <td><span className={p.status === "VALID" ? "status status-ok" : p.status === "DRAFT" ? "status status-warn" : "status"}>{PROFILE_STATUS_LABEL[p.status]}</span> <span className="muted text-xs">Version {p.version}</span></td>
                  <td style={{ textAlign: "right" }}>{p.requirements}</td>
                  {lib.all && <td style={{ textAlign: "right" }}>{p.persons || <span className="muted">–</span>}</td>}
                </tr>
              );
            })}</tbody>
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

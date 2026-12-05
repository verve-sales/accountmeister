import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Feedback, type SearchParams } from "@/components/Feedback";
import { PendingButton } from "@/components/PendingButton";
import { DomainError } from "@/lib/errors";
import { getCurrentActor } from "@/modules/identity/session";
import { listCatalog } from "@/modules/skills/catalog";
import { AREAS, AREA_LABEL, PROFILE_STATUS_LABEL, type Area } from "@/modules/skills/levels";
import { canArea } from "@/modules/skills/policy";
import { getProfile } from "@/modules/skills/profiles";
import { skillsProfileStatusAction } from "../../../actions";
import { Level } from "../../Level";
import { ProfileForm } from "../../ProfileForm";
import { SkillTabs } from "../../Tabs";

export const metadata = { title: "Kompetenzen – Skillprofil" };

/** e129: ein Skillprofil. Sichtbar für Teamleitung und Geschäftsführung sowie für Personen, denen es zugeordnet ist. */
export default async function SkillProfilePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  const p = await getProfile(actor, id).catch((e) => { if (e instanceof DomainError) return null; throw e; });
  if (!p) notFound();
  const manage = await canArea(actor, "profiles.manage");
  const catalog = manage && p.status !== "RETIRED" ? await listCatalog(actor) : null;
  return (
    <div className="space-y-5">
      <nav className="crumbs" aria-label="Pfad"><Link href="/kompetenzen/profile">Skillprofile</Link><span>{p.code}</span></nav>
      <h1 className="text-2xl font-semibold">{p.name}</h1>
      <SkillTabs actor={actor} active="profile" />
      <Feedback params={sp} />
      <section className="card">
        <p className="text-sm flex items-center gap-2 flex-wrap"><span className={p.status === "VALID" ? "status status-ok" : p.status === "DRAFT" ? "status status-warn" : "status"}>{PROFILE_STATUS_LABEL[p.status]}</span><span className="muted">{p.code} · Version {p.version} · {p.requirements.length} Anforderungen</span></p>
        {p.description && <p className="text-sm mt-2" style={{ whiteSpace: "pre-wrap" }}>{p.description}</p>}
        {manage && p.status !== "RETIRED" && (
          <div className="flex gap-2 flex-wrap mt-3">
            {p.status === "DRAFT" && <form action={skillsProfileStatusAction} data-inline><input type="hidden" name="id" value={p.id} /><input type="hidden" name="status" value="VALID" /><PendingButton className="btn btn-small" busy="…">Freigeben</PendingButton></form>}
            <form action={skillsProfileStatusAction} data-inline><input type="hidden" name="id" value={p.id} /><input type="hidden" name="status" value="RETIRED" /><PendingButton className="btn btn-secondary btn-small" busy="…" title="Die Nummer wird nicht wieder verwendet">Stilllegen</PendingButton></form>
          </div>
        )}
      </section>
      <section className="card">
        <h2 className="font-semibold mb-2">Anforderungen</h2>
        {p.requirements.length === 0 ? <p className="empty">Noch keine Anforderungen.</p> : (AREAS as readonly Area[]).filter((a) => p.requirements.some((r) => r.area === a)).map((a) => (
          <div key={a} className="mb-3">
            <h3 className="font-semibold text-sm mb-1">{AREA_LABEL[a]}</h3>
            <div className="table-wrap"><table className="list text-sm"><tbody>
              {p.requirements.filter((r) => r.area === a).map((r) => (
                <tr key={r.entryId}><td><span className="muted" style={{ fontVariantNumeric: "tabular-nums", marginRight: ".45rem", fontSize: ".8rem", fontWeight: 650 }}>{r.code}</span>{r.name}{r.entryStatus === "RETIRED" && <span className="status" style={{ marginLeft: 6 }}>stillgelegt</span>}</td><td style={{ width: 210 }}><Level level={r.level} tone="target" /></td></tr>
              ))}
            </tbody></table></div>
          </div>
        ))}
      </section>
      {catalog && (
        <details className="card">
          <summary className="font-semibold cursor-pointer">Profil ändern</summary>
          <div className="mt-2"><ProfileForm profile={p} entries={catalog.entries} /></div>
        </details>
      )}
    </div>
  );
}

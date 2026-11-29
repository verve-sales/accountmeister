import Link from "next/link";
import { Segmented } from "@/components/ViewSwitch";
import { redirect } from "next/navigation";
import { getCurrentActor } from "@/modules/identity/session";
import { drilldown, type DrillParams } from "@/modules/opportunities/drilldown";
import { fmtDate } from "@/lib/labels";
import { BOARD_STAGES, boardData } from "@/modules/opportunities/board";
import { PipelineBoard } from "./PipelineBoard";
import { NEXT_CHANCE_STEP } from "@/lib/chanceStages";

/** Drill-down hinter den Kennzahlen (Etappe 46): die Chancen bzw. Kunden, aus denen eine Zahl gezählt ist. */
export default async function ChancenPage({ searchParams }: { searchParams: Promise<DrillParams & { ansicht?: string }> }) {
  const sp = await searchParams;
  const actor = await getCurrentActor();
  if (!actor) redirect("/anmelden");
  // e69 (E4): ohne Filter zeigt die Seite das Board; Kennzahlen-Links (mit Filter) führen weiter auf die Liste
  const filtered = Object.keys(sp).some((k) => k !== "ansicht" && (sp as Record<string, string | undefined>)[k]);
  const board = sp.ansicht === "board" || (!filtered && sp.ansicht !== "liste");
  const switcher = (
    <Segmented label="Ansicht" items={[{ href: "/chancen?ansicht=board", label: "Board", active: board }, { href: "/chancen?ansicht=liste", label: "Liste", active: !board }]} />
  );
  if (board) {
    const cards = await boardData(actor);
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="text-2xl font-semibold">Chancen</h1>
          <span className="muted text-sm">{cards.filter((c) => c.status !== "BEAUFTRAGT").length} offen</span>
          <span className="ml-auto">{switcher}</span>
        </div>
        <PipelineBoard cards={cards} stages={BOARD_STAGES} />
      </div>
    );
  }
  const r = await drilldown(actor, sp, new Date(), { boardSet: !filtered });
  // e83: dieselben Kennwerte wie auf den Board-Karten auch in der Liste (Köpfe, Satz, Alter, nächster Schritt)
  const cardById = new Map((r.mode === "chancen" ? await boardData(actor).catch(() => []) : []).map((c) => [c.id, c]));
  const eurDay = (n: number) => `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 }).format(n)} €`;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline gap-3"><h1 className="text-2xl font-semibold">{r.title}</h1><span className="ml-auto">{switcher}</span></div>
      <section className="card">
        {r.mode === "kunden" ? (
          r.accounts.length === 0 ? <p className="empty">Keine Kunden.</p> : (
            <div className="table-wrap"><table className="list text-sm">
              <thead><tr><th>Kunde</th><th>BD</th><th style={{ textAlign: "right" }}>offene Chancen</th></tr></thead>
              <tbody>{r.accounts.map((a) => <tr key={a.id}><td><Link href={`/kunden/${a.id}?b=strategie`}>{a.name}</Link></td><td>{a.bdName}</td><td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{a.openChances}</td></tr>)}</tbody>
            </table></div>
          )
        ) : r.chances.length === 0 ? <p className="empty">Keine Chancen.</p> : (
          <div className="table-wrap"><table className="list text-sm">
            <thead><tr><th>Chance</th><th>Kunde · Projekt</th><th>Art</th><th>Stand</th><th>BD</th><th style={{ textAlign: "right" }}>Köpfe</th><th style={{ textAlign: "right" }}>VK/Tag</th><th style={{ textAlign: "right" }}>in Stufe seit</th><th>Nächster Schritt</th><th>angelegt</th>{sp.vorgestellt ? <th style={{ textAlign: "right" }}>vorgestellt</th> : null}</tr></thead>
            <tbody>
              {r.chances.map((c) => (
                <tr key={c.id}>
                  <td><Link href={`/bedarfe/${c.id}`}>{c.title}</Link></td>
                  <td><Link href={`/kunden/${c.accountId}?b=strategie`}>{c.accountName}</Link>{c.setupName ? <span className="muted"> · {c.setupName}</span> : null}</td>
                  <td>{c.kind}</td>
                  <td>{c.status}{c.stageLag && <span className="chip" data-tone="warn" title="Einsatz läuft bereits – Stufe auf der Chance nachziehen" style={{ marginLeft: 6 }}>Einsatz läuft</span>}</td>
                  <td>{c.bdName}</td>
                  {(() => {
                    const b = cardById.get(c.id);
                    const next = b ? NEXT_CHANCE_STEP[b.status]?.label ?? null : null;
                    return (
                      <>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{b ? b.heads : "–"}</td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{b?.vkPerDay ? eurDay(b.vkPerDay) : "–"}</td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: b && b.status !== "BEAUFTRAGT" && b.daysInStage >= 30 ? "var(--danger)" : b && b.status !== "BEAUFTRAGT" && b.daysInStage >= 14 ? "#8a5a00" : undefined }}>{b ? `${b.daysInStage} ${b.daysInStage === 1 ? "Tag" : "Tagen"}` : "–"}</td>
                        <td className="muted">{b?.stageLag ? "Beauftragung erfassen" : next ?? "–"}</td>
                      </>
                    );
                  })()}
                  <td>{fmtDate(c.createdAt)}</td>
                  {sp.vorgestellt ? <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{c.offers}</td> : null}
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
        <p className="muted text-xs mt-2">{r.mode === "kunden" ? `${r.accounts.length} Kunden` : (!filtered ? `${r.chances.filter((c) => c.status !== "Beauftragt" && c.status !== "Beauftragt").length} offen · ${r.chances.filter((c) => c.status === "Beauftragt" || c.status === "Beauftragt").length} in den letzten 60 Tagen beauftragt (wie im Board)` : `${r.chances.length} Chancen`)} · dieselben Regeln wie die Zählung, nur Kunden, die du sehen darfst.</p>
      </section>
    </div>
  );
}

"use client";

import Link from "next/link";
import { sinceLabel } from "@/lib/since";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { moveOpportunityStageAction } from "../actions";
import type { BoardCard, BoardStage } from "@/modules/opportunities/board";

const LABEL: Record<BoardStage, string> = { ANTIZIPIERT: "Antizipiert", IN_KLAERUNG: "In Klärung", BESTAETIGT: "Bestätigt", PROFIL_ANGEBOT_VORGESTELLT: "Profil/Angebot vorgestellt", AUSWAHL_BESTELLUNG: "Auswahl / Bestellung", BEAUFTRAGT: "Beauftragt (60 Tage)" };
const eur = (n: number) => `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 }).format(n)} €`;

/** Pipeline-Board (e69): Spalten je Stufe; Karte ziehen ändert die Stufe, wo das ohne weitere Angaben geht. */
/** e78: Alter in der Stufe – ab 14 Tagen Hinweis, ab 30 Tagen Warnung. */
const age = (days: number): "warn" | "bad" | undefined => (days >= 30 ? "bad" : days >= 14 ? "warn" : undefined);

export function PipelineBoard({ cards, stages }: { cards: BoardCard[]; stages: readonly BoardStage[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [over, setOver] = useState<BoardStage | null>(null);
  const [local, setLocal] = useState(cards);
  const drop = (stage: BoardStage, id: string) => {
    const c = local.find((x) => x.id === id);
    setOver(null);
    if (!c || c.status === stage) return;
    const before = local;
    setLocal(local.map((x) => (x.id === id ? { ...x, status: stage } : x)));
    start(async () => {
      const r = await moveOpportunityStageAction(c.id, c.version, stage);
      setMsg({ ok: r.ok, text: r.ok ? `„${c.title}“: ${LABEL[stage]}` : r.message });
      if (!r.ok) setLocal(before);
      router.refresh();
    });
  };
  const lagging = local.filter((c) => c.stageLag).length;
  // e85: steht auf jeder Karte derselbe Name, wird er einmal über dem Board genannt
  const oneOwner = local.length >= 3 && new Set(local.map((c) => c.ownerName)).size === 1 ? local[0]!.ownerName : null;
  return (
    <div>
      <p className="muted text-xs mb-2" aria-live="polite">{pending ? "Speichere …" : msg ? <span style={{ color: msg.ok ? "var(--ok, #1f6b3a)" : "var(--danger)" }}>{msg.text}</span> : <>Karte in eine andere Spalte ziehen oder über „Stufe“ an der Karte umstellen. „Vorgestellt“ und „beauftragt“ entstehen über Angebot und Bestellung.{oneOwner ? ` Alle Chancen: ${oneOwner}.` : ""}</>}</p>
      {lagging >= 3 && <p className="text-sm muted mb-2">Bei {lagging} Chancen läuft der Einsatz schon – dort fehlt nur die Beauftragung an der Chance (Zeichen ↻ an der Karte).</p>}
      {/* e73: alle Stufen nebeneinander – leere Spalten schmal, damit bei normaler Breite nichts waagerecht scrollt */}
      <div className="board" role="list" style={{ ["--board-cols" as string]: stages.map((t) => (local.some((c) => c.status === t) ? "minmax(0, 1fr)" : "minmax(7.5rem, .55fr)")).join(" ") }}>
        {stages.map((s) => {
          const col = local.filter((c) => c.status === s);
          const sum = col.reduce((n, c) => n + (c.vkPerDay ?? 0) * c.heads, 0);
          return (
            <section key={s} className="board-col" data-empty={col.length === 0 ? "" : undefined} data-over={over === s ? "true" : undefined} aria-label={LABEL[s]} onDragOver={(e) => { e.preventDefault(); setOver(s); }} onDragLeave={() => setOver((o) => (o === s ? null : o))} onDrop={(e) => { e.preventDefault(); drop(s, e.dataTransfer.getData("text/plain")); }}>
              <header className="board-head">
                <span className="font-semibold text-sm">{LABEL[s]}</span>
                <span className="muted text-xs">{col.length} {col.length === 1 ? "Chance" : "Chancen"}{col.length ? ` · ${sum ? `${eur(sum * 20)}/Monat` : "noch ohne Satz"}` : ""}</span>
              </header>
              <div className="board-cards">
                {col.length === 0 && <p className="muted text-xs board-empty">–</p>}
                {col.map((c) => (
                  <article key={c.id} className="board-card" data-age={s !== "BEAUFTRAGT" ? age(c.daysInStage) : undefined} draggable onDragStart={(e) => e.dataTransfer.setData("text/plain", c.id)} role="listitem">
                    <Link href={`/chancen/${c.id}`} className="board-title">{c.title}</Link>
                    <div className="muted text-xs board-sub" title={`${c.accountName}${c.projectName && c.projectName !== "Allgemein" ? ` · ${c.projectName}` : ""}`}>{c.accountName}{c.projectName && c.projectName !== "Allgemein" ? ` · ${c.projectName}` : ""}</div>
                    <div className="board-meta text-xs">
                      <span>{c.heads} {c.heads === 1 ? "Kopf" : "Köpfe"}</span>
                      {c.vkPerDay ? <span>{eur(c.vkPerDay)}/Tag</span> : null}
                      <span className="muted board-age" data-age={s !== "BEAUFTRAGT" ? age(c.daysInStage) : undefined} title="So lange steht die Chance schon in dieser Stufe – ab 14 Tagen gelb, ab 30 Tagen rot">{sinceLabel(c.daysInStage)}</span>
                      {!oneOwner && <span className="muted">{c.ownerName}</span>}
                      {c.stageLag && <Link href={`/chancen/${c.id}?reiter=besetzung#auftrag`} className={lagging >= 3 ? "board-lag" : "chip"} data-tone={lagging >= 3 ? undefined : "warn"} title="Der Einsatz läuft bereits – die Beauftragung an der Chance erfassen, dann rückt sie in „Beauftragt“" aria-label="Einsatz läuft – Stufe nachziehen">{lagging >= 3 ? "↻" : "Einsatz läuft – Stufe nachziehen"}</Link>}
                      <select className="board-move" data-native aria-label={`Stufe von „${c.title}“ ändern`} title="Stufe ändern" value="" disabled={pending} onChange={(e) => { if (e.target.value) drop(e.target.value as BoardStage, c.id); }}>
                        <option value="">Stufe ▾</option>
                        {stages.filter((t) => t !== s).map((t) => <option key={t} value={t}>{LABEL[t]}</option>)}
                      </select>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

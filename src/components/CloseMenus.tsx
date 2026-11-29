"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";

/** Schließt die aufgeklappten Kopfmenüs („Mehr“, Hut) bei Klick daneben, Escape und nach einem Seitenwechsel (e47). */
export function CloseMenus() {
  const path = usePathname();
  useEffect(() => {
    const open = () => Array.from(document.querySelectorAll<HTMLDetailsElement>("details.nav-more[open], details.row-more[open]"));
    const onDown = (e: Event) => {
      for (const d of open()) if (!(e.target instanceof Node) || !d.contains(e.target)) d.open = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") for (const d of open()) d.open = false;
    };
    // e85: ein Link im Menü (z. B. „Weitere Aktionen“ mit Sprungmarken) schließt es nach dem Klick
    const onPick = (e: Event) => { const a = e.target instanceof Element ? e.target.closest("details.row-more a") : null; if (a) setTimeout(() => { for (const d of open()) d.open = false; }, 0); };
    document.addEventListener("click", onPick);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onPick);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  useEffect(() => {
    for (const d of Array.from(document.querySelectorAll<HTMLDetailsElement>("details.nav-more[open], details.row-more[open]"))) d.open = false;
  }, [path]);
  // e80: Bearbeiten im Seitenblatt – ein vom Nutzer geöffneter Aufklapper mit Formular erscheint rechts als Blatt statt
  // die Seite aufzuschieben. Nur per Klick geöffnete (nicht serverseitig offene oder per Sprungmarke geöffnete) Aufklapper;
  // dieselben Formulare, dieselben Aktionen. Schließen: Titelzeile, Escape oder Klick daneben.
  useEffect(() => {
    const SHEET = "details[data-sheet]";
    const eligible = (d: HTMLDetailsElement) =>
      !!d.closest("main.page") && !d.matches(".row-more, .nav-more, .view-menu, .card, .bell-menu, [data-inline]") && !d.parentElement?.closest("details") && d.querySelectorAll("form").length === 1 && !d.querySelector("table") && window.matchMedia("(min-width: 900px)").matches;
    const closeAll = () => { for (const d of Array.from(document.querySelectorAll<HTMLDetailsElement>(SHEET))) { d.open = false; d.removeAttribute("data-sheet"); } };
    const onClick = (e: MouseEvent) => {
      const sum = (e.target as HTMLElement | null)?.closest?.("summary");
      const d = sum?.parentElement;
      if (sum && d instanceof HTMLDetailsElement && sum === d.querySelector(":scope > summary")) {
        if (d.hasAttribute("data-sheet")) { d.removeAttribute("data-sheet"); return; }
        if (!d.open && eligible(d)) {
          closeAll();
          d.setAttribute("data-sheet", "");
          setTimeout(() => d.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea")?.focus({ preventScroll: true }), 60);
        }
        return;
      }
      const open = document.querySelector<HTMLDetailsElement>(SHEET);
      if (open && e.target instanceof Node && !open.contains(e.target) && !(e.target as HTMLElement).closest?.(".fc-pop")) closeAll();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector(".fc-pop")) closeAll(); };
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("click", onClick, true); document.removeEventListener("keydown", onKey); };
  }, []);
  useEffect(() => { for (const d of Array.from(document.querySelectorAll("details[data-sheet]"))) d.removeAttribute("data-sheet"); }, [path]);
  // e64: Sprungziel in einem eingeklappten Abschnitt (z. B. Hilfe-Kapitel) aufklappen
  useEffect(() => {
    const openTarget = () => {
      const id = decodeURIComponent(location.hash.slice(1));
      const el = id ? document.getElementById(id) : null;
      const det = el?.closest("details");
      if (det && !det.open) det.open = true;
    };
    openTarget();
    window.addEventListener("hashchange", openTarget);
    return () => window.removeEventListener("hashchange", openTarget);
  }, [path]);
  return null;
}

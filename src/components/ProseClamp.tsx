"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * e138: Erklärtexte nehmen nicht mehr den Platz vor dem Inhalt – lange Hinweistexte unter Überschriften stehen auf
 * zwei Zeilen gekürzt, „mehr“ zeigt den ganzen Text. Nichts wird entfernt; ohne JavaScript steht der volle Text da.
 */
const SELECTOR = [
  "main.page > div > p.muted", "main.page > p.muted", "main.page p.page-lead",
  "main.page > div > div > p.muted",
  "main.page .card > p.muted", "main.page .card > div > p.muted", "main.page .card > span.muted",
].join(",");
const MIN_CHARS = 170;

function clamp(el: HTMLElement) {
  if (el.dataset.clamp) return;
  el.dataset.clamp = "1";
  if ((el.textContent ?? "").trim().length < MIN_CHARS) return;
  el.classList.add("prose-clamp");
  if (el.scrollHeight <= el.clientHeight + 2) { el.classList.remove("prose-clamp"); return; }
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "prose-more";
  btn.textContent = "mehr";
  btn.setAttribute("aria-expanded", "false");
  btn.addEventListener("click", () => {
    const open = el.classList.toggle("prose-clamp");
    btn.textContent = open ? "mehr" : "weniger";
    btn.setAttribute("aria-expanded", open ? "false" : "true");
  });
  el.after(btn);
}

export function ProseClamp() {
  const path = usePathname();
  useEffect(() => {
    const run = () => document.querySelectorAll<HTMLElement>(SELECTOR).forEach(clamp);
    run();
    const mo = new MutationObserver(run);
    const main = document.querySelector("main.page");
    if (main) mo.observe(main, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [path]);
  return null;
}

"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * e138: Dateifelder einheitlich auf Deutsch – „Datei wählen“ und der gewählte Name statt der Browserbeschriftung.
 * Das Feld selbst bleibt das normale Formularfeld (Pflicht, Typen, Absenden unverändert); es wird nur optisch ersetzt.
 */
function enhance(input: HTMLInputElement) {
  if (input.dataset.enh) return;
  input.dataset.enh = "1";
  input.classList.add("file-native");
  const wrap = document.createElement("span");
  wrap.className = "file-pick";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn btn-secondary btn-small";
  btn.textContent = input.multiple ? "Dateien wählen" : "Datei wählen";
  const name = document.createElement("span");
  name.className = "file-pick-name";
  const show = () => {
    const files = Array.from(input.files ?? []);
    name.textContent = files.length ? files.map((f) => f.name).join(", ") : "keine Datei gewählt";
    name.dataset.empty = files.length ? "" : "1";
  };
  show();
  btn.addEventListener("click", () => input.click());
  input.addEventListener("change", show);
  input.form?.addEventListener("reset", () => setTimeout(show, 0));
  const label = input.getAttribute("aria-label");
  if (label) btn.setAttribute("aria-label", `${btn.textContent}: ${label}`);
  wrap.append(btn, name);
  input.after(wrap);
}

export function FileInputs() {
  const path = usePathname();
  useEffect(() => {
    const run = () => document.querySelectorAll<HTMLInputElement>('main.page input[type="file"]:not([data-enh])').forEach(enhance);
    run();
    const mo = new MutationObserver(run);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [path]);
  return null;
}

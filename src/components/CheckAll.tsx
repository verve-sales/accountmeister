"use client";

/** e138: „alle ankreuzen“ für eine Gruppe von Kästchen (data-check="<gruppe>"), z. B. für Sammelbearbeitung. */
export function CheckAll({ group, label = "Alle ankreuzen" }: { group: string; label?: string }) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      title={label}
      onChange={(e) => {
        for (const c of Array.from(document.querySelectorAll<HTMLInputElement>(`input[type="checkbox"][data-check="${group}"]`))) c.checked = e.target.checked;
      }}
    />
  );
}

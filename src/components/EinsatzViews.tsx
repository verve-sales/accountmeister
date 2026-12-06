import { Segmented } from "./ViewSwitch";

/** e138: dieselbe Reiterfolge für alle Rollen – Liste, Zeitleiste, dann die Ansichten der Einsatzverwaltung. */
export function EinsatzViews({ active, asg, query = "" }: { active: "zeitleiste" | "liste" | "konditionen" | "checkins"; asg: boolean; query?: string }) {
  return (
    <Segmented
      label="Ansicht der Einsätze"
      items={[
        { href: `/einsaetze${query}`, label: "Liste", active: active === "liste" },
        { href: asg ? "/assignments" : `/einsaetze${query ? `${query}&` : "?"}ansicht=zeitleiste`, label: "Zeitleiste", active: active === "zeitleiste" },
        ...(asg
          ? [
              { href: "/assignments/konditionen", label: "Laufzeiten & Konditionen", active: active === "konditionen" },
              { href: "/assignments/checkins", label: "Check-ins", active: active === "checkins" },
            ]
          : []),
      ]}
    />
  );
}

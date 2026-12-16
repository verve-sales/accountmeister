/**
 * e186: Eigene, schlichte Illustrationen (reines SVG, keine fremden Bilder). Farben kommen aus den Variablen der
 * Oberfläche; rein schmückend, deshalb für Vorleseprogramme ausgeblendet.
 */
export type IllustrationName = "hero" | "fragen" | "timesheet" | "credits" | "pitch" | "geschafft";

const A = "var(--accent)";
const G = "var(--brand-green)";
const S = "var(--accent-soft)";
const L = "var(--illu-line)";

export function Illustration({ name, size = 72 }: { name: IllustrationName; size?: number }) {
  const common = { width: name === "hero" ? size * 1.9 : size, height: size, "aria-hidden": true, focusable: false, className: "illu" } as const;
  if (name === "hero") {
    return (
      <svg viewBox="0 0 228 120" {...common}>
        <ellipse cx="118" cy="104" rx="96" ry="9" fill={S} />
        <rect x="52" y="30" width="112" height="62" rx="8" fill="var(--surface)" stroke={L} strokeWidth="2" />
        <rect x="52" y="30" width="112" height="13" rx="8" fill={S} />
        <circle cx="61" cy="36.5" r="2" fill={A} /><circle cx="68" cy="36.5" r="2" fill={G} />
        <rect x="62" y="52" width="38" height="6" rx="3" fill={A} opacity=".85" />
        <rect x="62" y="63" width="58" height="5" rx="2.5" fill={L} />
        <rect x="62" y="72" width="46" height="5" rx="2.5" fill={L} />
        <path d="M128 78l8-10 7 6 11-15" fill="none" stroke={G} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="96" y="92" width="24" height="8" fill={L} /><rect x="82" y="99" width="52" height="4" rx="2" fill={L} />
        <circle cx="186" cy="44" r="15" fill="var(--surface)" stroke={G} strokeWidth="2" />
        <path d="M179 44l5 5 9-10" fill="none" stroke={G} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="14" y="52" width="30" height="34" rx="5" fill="var(--surface)" stroke={A} strokeWidth="2" />
        <path d="M14 62h30" stroke={A} strokeWidth="2" /><circle cx="23" cy="72" r="2" fill={A} /><circle cx="31" cy="72" r="2" fill={L} /><circle cx="23" cy="79" r="2" fill={L} /><circle cx="31" cy="79" r="2" fill={G} />
        <path d="M200 78l3 6 6 3-6 3-3 6-3-6-6-3 6-3z" fill={A} opacity=".5" /><circle cx="30" cy="32" r="4" fill={G} opacity=".45" />
      </svg>
    );
  }
  if (name === "fragen") {
    return (
      <svg viewBox="0 0 72 72" {...common}>
        <circle cx="36" cy="36" r="34" fill={S} />
        <path d="M17 22h28a6 6 0 016 6v12a6 6 0 01-6 6H31l-9 8v-8h-5a6 6 0 01-6-6V28a6 6 0 016-6z" fill="var(--surface)" stroke={A} strokeWidth="2.2" strokeLinejoin="round" />
        <path d="M27 30.5a4.5 4.5 0 118 2.8c-1.4 1.3-2.6 2-2.6 3.9" fill="none" stroke={A} strokeWidth="2.4" strokeLinecap="round" /><circle cx="32.4" cy="41" r="1.6" fill={A} />
        <circle cx="53" cy="47" r="10" fill={G} /><path d="M48.5 47l3.2 3.2 6-6.4" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (name === "timesheet") {
    return (
      <svg viewBox="0 0 72 72" {...common}>
        <circle cx="36" cy="36" r="34" fill={S} />
        <path d="M22 14h20l10 10v30a4 4 0 01-4 4H22a4 4 0 01-4-4V18a4 4 0 014-4z" fill="var(--surface)" stroke={A} strokeWidth="2.2" strokeLinejoin="round" />
        <path d="M42 14v10h10" fill="none" stroke={A} strokeWidth="2.2" strokeLinejoin="round" />
        <rect x="24" y="30" width="16" height="3.5" rx="1.75" fill={L} /><rect x="24" y="37" width="22" height="3.5" rx="1.75" fill={L} /><rect x="24" y="44" width="12" height="3.5" rx="1.75" fill={L} />
        <circle cx="50" cy="50" r="11" fill="var(--surface)" stroke={G} strokeWidth="2.2" /><path d="M50 43.5V50l4.2 2.8" fill="none" stroke={G} strokeWidth="2.4" strokeLinecap="round" />
      </svg>
    );
  }
  if (name === "credits") {
    return (
      <svg viewBox="0 0 72 72" {...common}>
        <circle cx="36" cy="36" r="34" fill={S} />
        <circle cx="36" cy="36" r="20" fill="none" stroke={L} strokeWidth="6" />
        <path d="M36 16a20 20 0 0117.3 30" fill="none" stroke={A} strokeWidth="6" strokeLinecap="round" />
        <path d="M53.3 46A20 20 0 0144 54.3" fill="none" stroke={G} strokeWidth="6" strokeLinecap="round" />
        <path d="M29 36l5 5 9-10" fill="none" stroke={A} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (name === "pitch") {
    return (
      <svg viewBox="0 0 72 72" {...common}>
        <circle cx="36" cy="36" r="34" fill={S} />
        <path d="M36 15a13 13 0 00-7.5 23.6c1.5 1.1 2.5 2.8 2.5 4.6V45h10v-1.8c0-1.8 1-3.5 2.5-4.6A13 13 0 0036 15z" fill="var(--surface)" stroke={A} strokeWidth="2.2" strokeLinejoin="round" />
        <path d="M31.5 50h9M33 55h6" stroke={A} strokeWidth="2.4" strokeLinecap="round" />
        <path d="M32 31l4 4 4-4M36 35v10" fill="none" stroke={G} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M17 20l2.5-5M55 20l-2.5-5M13 33h-4M63 33h-4" stroke={G} strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 72 72" {...common}>
      <circle cx="36" cy="36" r="34" fill="var(--ok-soft)" />
      <circle cx="36" cy="36" r="19" fill="var(--surface)" stroke={G} strokeWidth="2.4" />
      <path d="M27 36.5l6.2 6.2L46 29.5" fill="none" stroke={G} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M14 22l2 4 4 2-4 2-2 4-2-4-4-2 4-2zM58 46l1.6 3.2 3.2 1.6-3.2 1.6L58 55.6l-1.6-3.2-3.2-1.6 3.2-1.6z" fill={G} opacity=".55" />
    </svg>
  );
}

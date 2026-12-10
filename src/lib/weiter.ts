/**
 * e166: Nach einer neuen Anmeldung zurück auf die zuletzt geöffnete Seite. `src/proxy.ts` merkt sie sich in einem Cookie;
 * die Anmeldung liest ihn hier – und nimmt nur Ziele innerhalb der Anwendung an.
 */
export const WEITER_COOKIE = "am_weiter";

export function safeReturn(value: string | null | undefined): string | null {
  if (!value || value.length > 600) return null;
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\r\n]/.test(value)) return null;
  if (/^\/(anmelden|api|_next)(\/|\?|$)/.test(value)) return null;
  return value;
}

/** Aus einer Seitenadresse das Rücksprungziel: ohne technische Zusätze und ohne die Meldung der letzten Aktion. */
export function returnTarget(pathname: string, search: string): string | null {
  const sp = new URLSearchParams(search);
  for (const k of ["_rsc", "ok", "fehler", "erledigt"]) sp.delete(k);
  const q = sp.toString();
  return safeReturn(pathname + (q ? `?${q}` : ""));
}

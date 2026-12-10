import { NextResponse, type NextRequest } from "next/server";
import { WEITER_COOKIE, returnTarget } from "@/lib/weiter";

/**
 * e166: merkt sich die zuletzt geöffnete Seite. Läuft die Sitzung ab, führt die neue Anmeldung dorthin zurück statt auf
 * die Startseite. Gezählt werden nur echte Seitenaufrufe – nicht das Vorausladen von Links, keine Dateien, keine API.
 */
export function proxy(req: NextRequest) {
  const res = NextResponse.next();
  if (req.method !== "GET") return res;
  const h = req.headers;
  if (h.get("next-router-prefetch") || h.get("next-router-segment-prefetch") || h.get("purpose") === "prefetch" || (h.get("sec-purpose") ?? "").includes("prefetch")) return res;
  if (!(h.get("accept") ?? "").includes("text/html") && h.get("rsc") !== "1") return res;
  const target = returnTarget(req.nextUrl.pathname, req.nextUrl.search);
  if (target && target !== "/") res.cookies.set(WEITER_COOKIE, target, { path: "/", httpOnly: true, sameSite: "lax", maxAge: 60 * 60 * 24 * 14, secure: process.env.NODE_ENV === "production" });
  return res;
}

export const config = { matcher: ["/((?!api|_next|anmelden|favicon|.*\\..*).*)"] };

import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { WEITER_COOKIE, returnTarget, safeReturn } from "@/lib/weiter";
import { proxy } from "@/proxy";

describe("e166 zurück auf die letzte Seite nach neuer Anmeldung", () => {
  it("W01: nur Ziele innerhalb der Anwendung, ohne Anmeldung, API und fremde Adressen", () => {
    expect(safeReturn("/kunden/abc?tab=bild")).toBe("/kunden/abc?tab=bild");
    for (const bad of [null, "", "https://boese.example", "//boese.example", "/anmelden", "/anmelden?fehler=x", "/api/auth/login", "/_next/x", "/a\\b", "/x\ny", `/${"a".repeat(700)}`]) expect(safeReturn(bad)).toBeNull();
    expect(returnTarget("/einsaetze", "?f=vertrag_offen&ok=Gespeichert&_rsc=abc")).toBe("/einsaetze?f=vertrag_offen");
  });
  it("W02: der Proxy merkt sich echte Seitenaufrufe – nicht das Vorausladen, keine Schreibzugriffe", () => {
    const req = (url: string, init: { method?: string; headers?: Record<string, string> } = {}) => new NextRequest(`http://am.example${url}`, { method: init.method ?? "GET", headers: { accept: "text/html", ...(init.headers ?? {}) } });
    expect(proxy(req("/kunden/abc?ok=x")).cookies.get(WEITER_COOKIE)?.value).toBe("/kunden/abc");
    expect(proxy(req("/einsaetze", { headers: { accept: "*/*", rsc: "1" } })).cookies.get(WEITER_COOKIE)?.value).toBe("/einsaetze");
    expect(proxy(req("/einsaetze", { headers: { "next-router-prefetch": "1", rsc: "1" } })).cookies.get(WEITER_COOKIE)).toBeUndefined();
    expect(proxy(req("/einsaetze", { method: "POST" })).cookies.get(WEITER_COOKIE)).toBeUndefined();
    expect(proxy(req("/einsaetze", { headers: { accept: "image/png" } })).cookies.get(WEITER_COOKIE)).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { HttpMocoClient } from "@/modules/moco/client";

describe("e162 Moco-Abruf ist vollständig", () => {
  it("V01: mehr als 5.000 Zeiteinträge kommen alle an – auch die zuletzt angelegten", async () => {
    const total = 6010;
    const fetchImpl = (async (url: URL | string) => {
      const page = Number(new URL(String(url)).searchParams.get("page"));
      const n = Math.max(0, Math.min(100, total - (page - 1) * 100));
      const rows = Array.from({ length: n }, (_, i) => ({ id: (page - 1) * 100 + i + 1, date: "2026-03-10", hours: 1, user: { id: 7 }, project: { id: 1, name: "[CREDIT] Probe" }, customer: { id: 2, name: "Eigene Firma" } }));
      return new Response(JSON.stringify(rows), { status: 200, headers: { "X-Total": String(total) } });
    }) as typeof fetch;
    const acts = await new HttpMocoClient("probe", "k", fetchImpl).activities({ from: "2026-03-01", to: "2026-03-31" });
    expect(acts.length).toBe(total);
    expect(acts.at(-1)!.id).toBe(total);
  });
});

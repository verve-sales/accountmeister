import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// e142: jede Einstellung, die der Server braucht, muss in docker-compose.yml an die App durchgereicht werden –
// sonst steht sie in .env.production und kommt trotzdem nie an (so geschehen mit ACADEMY_*)
const DEV_ONLY = new Set(["MAIL_FILE_DIR", "MOCO_FIXTURE_DIR"]);

describe("Compose reicht alle Einstellungen durch", () => {
  it("D01: jede Einstellung aus config.ts steht im App-Abschnitt von docker-compose.yml", () => {
    const cfg = readFileSync("src/lib/config.ts", "utf8");
    const keys = [...cfg.matchAll(/^ {2}([A-Z][A-Z0-9_]+):/gm)].map((m) => m[1]!);
    const compose = readFileSync("docker-compose.yml", "utf8");
    const missing = keys.filter((k) => !DEV_ONLY.has(k) && !new RegExp(`^ {6}${k}:`, "m").test(compose));
    expect(missing).toEqual([]);
  });
});

describe("e142: fehlerhafte Academy-Einstellung legt den Accountmeister nicht lahm", () => {
  it("D02: unlesbare Adresse oder fehlender Schlüssel – Austausch aus, Fehler benannt, Rest startet", async () => {
    const { getConfig, academyConfigError, resetConfigCacheForTests } = await import("@/lib/config");
    const keep = { mode: process.env.ACADEMY_MODE, url: process.env.ACADEMY_BASE_URL, key: process.env.ACADEMY_API_KEY };
    try {
      process.env.ACADEMY_MODE = "http";
      process.env.ACADEMY_BASE_URL = "[Verve Academy](https://academy.example)";
      process.env.ACADEMY_API_KEY = "x".repeat(40);
      resetConfigCacheForTests();
      expect(getConfig().ACADEMY_MODE).toBe("off");
      expect(academyConfigError()).toMatch(/ACADEMY_BASE_URL/);
      process.env.ACADEMY_BASE_URL = "https://academy.example";
      delete process.env.ACADEMY_API_KEY;
      resetConfigCacheForTests();
      expect(getConfig().ACADEMY_MODE).toBe("off");
      expect(academyConfigError()).toMatch(/ACADEMY_API_KEY/);
      process.env.ACADEMY_API_KEY = "x".repeat(40);
      resetConfigCacheForTests();
      expect(getConfig().ACADEMY_MODE).toBe("http");
      expect(academyConfigError()).toBeNull();
    } finally {
      for (const [k, v] of [["ACADEMY_MODE", keep.mode], ["ACADEMY_BASE_URL", keep.url], ["ACADEMY_API_KEY", keep.key]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      resetConfigCacheForTests();
    }
  });
});

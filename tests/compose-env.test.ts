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

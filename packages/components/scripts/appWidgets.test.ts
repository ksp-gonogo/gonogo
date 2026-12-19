import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { listAppWidgets } from "./appWidgets";

const SRC = resolve(__dirname, "../src");

describe("listAppWidgets", () => {
  it("lists the Commcast widget", async () => {
    const ids = (await listAppWidgets()).map((c) => c.widgetId);
    expect(ids).toContain("commcast");
  });

  it("points every config at a fixtures directory that holds fixtures", async () => {
    for (const config of await listAppWidgets()) {
      const dir = resolve(SRC, config.fixturesPath);
      expect(existsSync(dir)).toBe(true);
      expect(readdirSync(dir).some((f) => f.endsWith(".json"))).toBe(true);
    }
  });
});

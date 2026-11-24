// @vitest-environment node
import { resolve } from "node:path";
import { createServer } from "vite";
import { describe, expect, it } from "vitest";

/*
 * Under the dev server every module the prediction worker imports is
 * transformed on request. React's refresh wrapper reads `window`, which a Worker
 * does not have, so one wrapped module anywhere in the worker's graph stops every
 * prediction before it starts. This walks the graph the dev server serves for the
 * worker and checks none of it is wrapped.
 */
describe("the prediction worker under the dev server", () => {
  it("imports nothing the refresh wrapper has been added to", async () => {
    const server = await createServer({
      configFile: resolve(import.meta.dirname, "../../vite.config.ts"),
      server: { middlewareMode: true, watch: null, hmr: { port: 24679 } },
      appType: "custom",
      logLevel: "silent",
    });
    try {
      const seen = new Set<string>();
      const wrapped: string[] = [];
      const visit = async (url: string): Promise<void> => {
        if (seen.has(url) || seen.size > 1_500) return;
        seen.add(url);
        const result = await server.transformRequest(url).catch(() => null);
        if (!result) return;
        if (
          result.code.includes("$RefreshReg$") ||
          result.code.includes("/@react-refresh")
        )
          wrapped.push(url);
        for (const m of result.code.matchAll(
          /(?:from|import)\s*["'](\/[^"']+)["']/g,
        ))
          await visit((m[1] as string).replace(/\?import$/, ""));
      };
      await visit("/src/telemetry/predictionWorker.ts");
      expect(seen.size).toBeGreaterThan(50);
      expect(wrapped).toEqual([]);
    } finally {
      await server.close();
    }
  }, 120_000);
});

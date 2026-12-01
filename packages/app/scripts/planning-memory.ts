#!/usr/bin/env tsx
/**
 * Measures the browser renderer's memory while Planning predicts: the
 * planning speed bench's crewed rocket flown through a pool of the app's built
 * prediction workers in Chromium, read as the renderer's resident size.
 *
 * Usage, after `pnpm --filter @ksp-gonogo/app build`:
 *   pnpm --filter @ksp-gonogo/app planning-memory [--workers 4] [--batches 12] [--times 3] [--biome-map]
 * `--biome-map` adds a 2048 by 2048 biome map of two bytes a pixel, the size of
 * the one a stock save's Kerbin carries.
 */
import { execSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { makeTempDir } from "../../../scripts/temp-dir.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ASSETS = join(HERE, "../dist/assets");

const arg = (name: string, fallback: number): number => {
  const at = process.argv.indexOf(name);
  return at === -1 ? fallback : Number(process.argv[at + 1]);
};
const workers = arg("--workers", 4);
const batches = arg("--batches", 12);
const times = arg("--times", 3);

const workerFile = readdirSync(ASSETS).find((f) =>
  /^predictionWorker-.*\.js$/.test(f),
);
if (!workerFile)
  throw new Error("no built prediction worker: run the app's build first");

/* The input is built by the prediction package's own fixture, which reads its files from disk, so it is asked of that package rather than imported across it. */
const CREWED_ROCKET = join(HERE, "../../prediction/src/test/crewedRocket.ts");
const inputJson = execSync(
  `tsx -e 'import(${JSON.stringify(CREWED_ROCKET)}).then((m) => process.stdout.write(m.crewedRocketJson()))'`,
  { maxBuffer: 64 * 1024 * 1024 },
).toString();
const BIOME_MAP = process.argv.includes("--biome-map");

const dir = realpathSync(makeTempDir("planning-memory-"));
const bundle = join(dir, "probe.js");
await build({
  entryPoints: [join(HERE, "probe/planning-memory-probe-entry.ts")],
  bundle: true,
  format: "esm",
  outfile: bundle,
  logLevel: "error",
  define: { "process.env.NODE_ENV": '"production"' },
});
const files: Record<string, [string, string | Buffer]> = {
  "/": [
    "text/html",
    "<!doctype html><script type=module src=/probe.js></script>",
  ],
  "/probe.js": ["text/javascript", readFileSync(bundle)],
  "/worker.js": ["text/javascript", readFileSync(join(ASSETS, workerFile))],
  "/input.json": ["application/json", inputJson],
};
const server = createServer((request, response) => {
  const [type, body] = files[request.url ?? "/"] ?? files["/"];
  response.setHeader("content-type", type);
  response.end(body);
});
await new Promise<void>((listening) =>
  server.listen(0, "127.0.0.1", listening),
);

/* The profile folder is this run's own, so the renderer is told from every other Chromium on the machine by its command line, which full Chromium prints and the headless shell does not. */
const profile = join(dir, "profile");
const context = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: true,
});
const rendererMB = () =>
  Math.round(
    execSync("ps -axo rss=,command=")
      .toString()
      .split("\n")
      .filter((l) => l.includes(profile) && l.includes("--type=renderer"))
      .reduce((sum, l) => sum + Number(l.trim().split(/\s+/)[0]), 0) / 1024,
  );
const page = context.pages()[0] ?? (await context.newPage());
page.on("pageerror", (e) => console.error("page error:", e.message));
await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
await page.waitForFunction(() => "__fly" in window);

const seen: number[] = [];
const sampling = setInterval(() => seen.push(rendererMB()), 300);
const flown = await page.evaluate(
  ([w, b, t, m]) =>
    (
      window as unknown as {
        __fly: (
          w: number,
          b: number,
          t: number,
          m: boolean,
        ) => Promise<unknown>;
      }
    ).__fly(w, b, t, m),
  [workers, batches, times, BIOME_MAP] as const,
);
clearInterval(sampling);
await context.close();
server.close();
rmSync(dir, { recursive: true, force: true });
console.log(
  JSON.stringify({
    workers,
    batches,
    times,
    biomeMap: BIOME_MAP,
    flown,
    rendererMB: { first: seen[0], peak: Math.max(...seen), last: seen.at(-1) },
  }),
);

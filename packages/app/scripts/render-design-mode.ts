#!/usr/bin/env tsx
import { createReadStream, existsSync, mkdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { makeTempDir } from "../../../scripts/temp-dir.mjs";

/*
 * Renders design mode over a recorded craft's editor Topics, with the real
 * prediction: the whole screen and each tile on its own, into RENDER_OUT
 * under .renders.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ENTRY = join(HERE, "probe", "design-mode-probe-entry.tsx");
const HTML = join(HERE, "probe", "design-mode-probe.html");
const TOKENS = resolve(HERE, "../../theme/src/tokens.css");
const OUT = resolve(
  HERE,
  "../../../.renders",
  process.env.RENDER_OUT ?? "design-mode",
);

async function page(): Promise<string> {
  const result = await build({
    entryPoints: [ENTRY],
    bundle: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    jsx: "automatic",
    write: false,
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": '"production"',
    },
    loader: { ".css": "text", ".svg": "dataurl", ".png": "dataurl" },
    // Everything under review is built from source, so a render never shows a stale dist.
    alias: {
      "@ksp-gonogo/components": resolve(HERE, "../../components/src/index.ts"),
      "@ksp-gonogo/core": resolve(HERE, "../../core/src/index.ts"),
      "@ksp-gonogo/prediction": resolve(HERE, "../../prediction/src/index.ts"),
      "@ksp-gonogo/ui": resolve(HERE, "../../ui/src/index.ts"),
    },
  });
  const js = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
  const tokens = await readFile(TOKENS, "utf8");
  const html = (await readFile(HTML, "utf8"))
    .replace(
      '<style id="probe-theme">/* injected by the render driver from packages/theme/src/tokens.css */</style>',
      () => `<style id="probe-theme">${tokens}</style>`,
    )
    .replace(
      '<script type="module" src="./design-mode-probe-entry.bundle.js"></script>',
      () => `<script type="module">${js}</script>`,
    );
  const file = join(
    makeTempDir("gonogo-probe-"),
    `design-mode-probe-${process.pid}.html`,
  );
  await writeFile(file, html, "utf8");
  return file;
}

const screen = { w: 1560, h: 1120 };
const tiles = [
  { id: "ground-track", w: 520, h: 400 },
  { id: "flight-plan", w: 380, h: 400 },
  { id: "twr", w: 220, h: 400 },
  { id: "orbital-ascent", w: 370, h: 280 },
  { id: "atmosphere-profile", w: 370, h: 280 },
  { id: "graph", w: 370, h: 280 },
  { id: "vessel-schematic", w: 1130, h: 330 },
];

const base = {
  wired: true,
  physics: true,
  cursor: 0,
  plan: "to-orbit",
  screen,
  tiles,
};

/* The second recorded flight's real ground track, a point every two seconds, for the comparison picture. */
const flown: { samples: { t: number; latitude: number; longitude: number }[] } =
  JSON.parse(
    await readFile(
      resolve(HERE, "../../prediction/src/__fixtures__/two-stage.flight.json"),
      "utf8",
    ),
  );
const realTrack = flown.samples
  .filter((_, i) => i % 2 === 0)
  .map((s) => ({ lat: s.latitude, lon: s.longitude }));

const SCENES: Record<string, Record<string, unknown>> = {
  "before-nothing-predicts": { ...base, wired: false },
  "after-pad": base,
  "after-t30-before-mach-1": { ...base, cursor: 30 },
  "after-t60-upper-stage-burning": { ...base, cursor: 60 },
  "after-t110-near-apex": { ...base, cursor: 110 },
  "after-end-of-flight": { ...base, cursor: 10_000 },
  "after-plan-launch-only": { ...base, plan: "to-10km", cursor: 40 },
  "after-no-plan": { ...base, plan: "none" },
  "after-craft-only-no-figures": { ...base, physics: false },
  "after-modded-aerodynamics": { ...base, aerodynamics: "far", cursor: 30 },
  "after-graph-plots-altitude": {
    ...base,
    cursor: 10_000,
    tiles: tiles.map((t) =>
      t.id === "graph"
        ? {
            ...t,
            config: {
              series: [{ id: "altitude", key: "vessel.flight.altitudeAsl" }],
            },
          }
        : t,
    ),
  },
  "landing-pad": { ...base, plan: "to-10km", otherRuns: true },
  "landing-t40-climbing": {
    ...base,
    plan: "to-10km",
    otherRuns: true,
    cursor: 40,
  },
  "landing-end-of-flight": {
    ...base,
    plan: "to-10km",
    otherRuns: true,
    cursor: 10_000,
  },
  "comparison-real-flight-overlaid": {
    ...base,
    plan: "to-10km",
    cursor: 10_000,
    realTrack,
  },
};

const only = process.argv.slice(2);
mkdirSync(OUT, { recursive: true });
const file = await page();

/*
 * The page and the body maps are served from one origin, as the app serves
 * them, so the Ground Track can read a map's pixels to draw its base.
 */
const BODIES = resolve(HERE, "../public/bodies");
const server = createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? "/").split("?")[0]);
  const target = path.startsWith("/bodies/")
    ? join(BODIES, path.slice("/bodies/".length).replace(/\.\./g, ""))
    : file;
  if (!existsSync(target)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    "content-type": target.endsWith(".png") ? "image/png" : "text/html",
  });
  createReadStream(target).pipe(res);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const address = server.address();
const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
const browser = await chromium.launch();
try {
  for (const [name, scene] of Object.entries(SCENES)) {
    if (only.length > 0 && !only.some((o) => name.includes(o))) continue;
    const tab = await browser.newPage({
      viewport: { width: screen.w + 32, height: screen.h + 32 },
      deviceScaleFactor: 2,
    });
    const errors: string[] = [];
    tab.on("pageerror", (e) => errors.push(String(e)));
    tab.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await tab.goto(`${origin}/`);
    await tab.waitForFunction(() => "__renderDesign" in window);
    await tab.evaluate(
      (s) =>
        (
          window as unknown as { __renderDesign: (s: unknown) => Promise<void> }
        ).__renderDesign(s),
      { ...scene, bodies: `${origin}/bodies` },
    );
    await tab.locator("[data-screen]").screenshot({
      path: join(OUT, `${name}--screen.png`),
    });
    for (const tile of tiles) {
      await tab.locator(`[data-tile="${tile.id}"]`).screenshot({
        path: join(OUT, `${name}--${tile.id}.png`),
      });
    }
    console.log(
      name,
      errors.length ? `ERRORS: ${errors.slice(0, 3).join(" | ")}` : "ok",
    );
    await tab.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`wrote ${OUT}`);

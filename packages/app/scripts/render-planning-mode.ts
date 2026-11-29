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
 * Renders planning mode over a recorded craft's editor Topics, with the real
 * prediction: the whole screen and each tile on its own, into RENDER_OUT
 * under .renders.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ENTRY = join(HERE, "probe", "planning-mode-probe-entry.tsx");
const HTML = join(HERE, "probe", "planning-mode-probe.html");
const TOKENS = resolve(HERE, "../../theme/src/tokens.css");
const OUT = resolve(
  HERE,
  "../../../.renders",
  process.env.RENDER_OUT ?? "planning-mode",
);

const extraModules = (process.env.RENDER_EXTRA_MODULES ?? "")
  .split(",")
  .filter(Boolean)
  .map((module) => resolve(module));

/**
 * RENDER_UPLINK_TILES: comma-separated widget ids from RENDER_EXTRA_MODULES,
 * each optionally `id:width`, drawn by the gate scenes. The first is the one
 * whose blocked control the tooltip scenes hover.
 */
const uplinkTiles = (process.env.RENDER_UPLINK_TILES ?? "")
  .split(",")
  .filter(Boolean)
  .map((entry) => {
    const [id, width] = entry.split(":");
    return { id, w: Number(width) || 380, h: 300 };
  });

async function page(): Promise<string> {
  const result = await build({
    stdin: {
      contents: [
        ...(extraModules.length > 0
          ? [join(HERE, "probe", "install-host.ts"), ...extraModules]
          : []),
        ENTRY,
      ]
        .map((module) => `import ${JSON.stringify(module)};`)
        .join("\n"),
      resolveDir: HERE,
      loader: "ts",
    },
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
    /*
     * RENDER_EXTRA_MODULES: comma-separated modules loaded before the probe,
     * such as an Uplink's client, so its widgets can be rendered as tiles.
     * Whatever they import of react, styled-components and the two published
     * packages is resolved from the app, so the render has one copy of each.
     */
    plugins: [
      {
        name: "one-copy",
        setup(b) {
          b.onResolve(
            {
              filter:
                /^(react|react-dom|styled-components|@ksp-gonogo\/(sitrep-sdk|ui-kit))(\/|$)/,
            },
            (args) =>
              args.pluginData === "one-copy"
                ? undefined
                : b.resolve(args.path, {
                    resolveDir: HERE,
                    kind: args.kind,
                    pluginData: "one-copy",
                  }),
          );
        },
      },
    ],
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
      '<script type="module" src="./planning-mode-probe-entry.bundle.js"></script>',
      () => `<script type="module">${js}</script>`,
    );
  const file = join(
    makeTempDir("gonogo-probe-"),
    `planning-mode-probe-${process.pid}.html`,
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

/* A craft already flying: where its orbit goes, where it passes over, and its node. */
const flightTiles = [
  { id: "orbit-view", w: 600, h: 480 },
  { id: "ground-track", w: 520, h: 400 },
  { id: "maneuver-planner", w: 380, h: 480 },
];
const phone = { w: 390, h: 1400 };
const phoneTiles = [
  { id: "orbit-view", w: 374, h: 360 },
  { id: "ground-track", w: 374, h: 260 },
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
  "landing-pad": { ...base, plan: "to-10km" },
  "landing-t40-climbing": {
    ...base,
    plan: "to-10km",
    cursor: 40,
  },
  "landing-end-of-flight": {
    ...base,
    plan: "to-10km",
    cursor: 10_000,
  },
  ...Object.fromEntries(
    (
      [
        ["orbit", "to-orbit"],
        ["mun", "to-mun"],
      ] as const
    ).flatMap(([name, plan]) =>
      (
        [
          ["t60-climbing", 60],
          ["t200-coasting-to-apoapsis", 200],
          ["end-in-orbit", 10_000],
        ] as const
      ).map(([moment, cursor]) => [
        `${name}-${moment}`,
        {
          ...base,
          plan,
          cursor,
          /* The two-stage craft does not reach orbit as the game sent it: this is it with three times the upper tank's propellant and twice the lower's. */
          propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
          tiles: [
            { id: "ground-track", w: 520, h: 400 },
            { id: "flight-plan", w: 380, h: 400 },
            { id: "orbit-view", w: 600, h: 400 },
            { id: "orbital-ascent", w: 370, h: 280 },
            { id: "twr", w: 220, h: 280 },
            { id: "vessel-schematic", w: 900, h: 280 },
          ],
        },
      ]),
    ),
  ),
  ...Object.fromEntries(
    (
      [
        ["t40-climbing", 40],
        ["t100-falling", 100],
        ["t135-near-the-sea", 135],
      ] as const
    ).map(([moment, cursor]) => [
      `landing-status-${moment}`,
      {
        ...base,
        plan: "to-10km",
        cursor,
        tiles: [
          { id: "ground-track", w: 520, h: 400 },
          { id: "landing-status", w: 760, h: 900 },
        ],
      },
    ]),
  ),
  ...Object.fromEntries(
    (
      [
        ["splash", { plan: "to-10km" }],
        ["chute", { plan: "to-10km", chute: true }],
        ["empty", { plan: "to-10km", wired: false }],
      ] as const
    ).flatMap(([name, extra]) =>
      (
        [
          ["default", { w: 554, h: 772 }],
          ["smallest", { w: 144, h: 178 }],
        ] as const
      ).map(([size, px]) => [
        `landing-planning-${name}-${size}`,
        {
          ...base,
          ...extra,
          cursor: name === "empty" ? 0 : 10_000,
          tiles: [{ id: "landing-status", ...px }],
        },
      ]),
    ),
  ),
  ...Object.fromEntries(
    (
      [
        ["t1700-parking-orbit", 1_700],
        ["t1760-transfer-burn", 1_760],
        ["t8000-coasting-out", 8_000],
        ["t15600-entering-mun-soi", 15_600],
        ["end-mun-periapsis", 100_000],
      ] as const
    ).map(([moment, cursor]) => [
      `transfer-${moment}`,
      {
        ...base,
        plan: "to-mun",
        cursor,
        /* The two-stage craft made able to reach the Mun: six times the upper tank's propellant, three times the lower's, and twice the lower engine's thrust. */
        propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
        thrust: { "liquidEngine2.v2": 2 },
        tiles: [
          { id: "ground-track", w: 520, h: 400 },
          { id: "orbit-view", w: 600, h: 400 },
          { id: "flight-plan", w: 380, h: 400 },
        ],
      },
    ]),
  ),
  ...Object.fromEntries(
    (
      [
        ["no-model", undefined],
        ["ground-only", "ground-only"],
        ["ullage", "ullage"],
      ] as const
    ).map(([name, engineModel]) => [
      `seam-${name}-end`,
      {
        ...base,
        plan: "to-orbit",
        cursor: 10_000,
        propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
        ...(engineModel ? { engineModel } : {}),
        tiles: [
          { id: "ground-track", w: 520, h: 400 },
          { id: "flight-plan", w: 380, h: 400 },
          { id: "orbit-view", w: 600, h: 400 },
        ],
      },
    ]),
  ),
  ...Object.fromEntries(
    (
      [
        /* The probe's editor Topics stand at UT 0, where the parking orbit is in sunlight at T+1800 s and in Kerbin's shadow from about T+2550 s to T+3200 s. */
        ["panels-in-shadow", "panels", 2_600],
        ["panels-in-sun", "panels", 1_800],
        ["runs-out-before", "drain", 2_000],
        ["runs-out-at-the-end", "drain", 10_000],
      ] as const
    ).map(([name, power, cursor]) => [
      `power-${name}`,
      {
        ...base,
        plan: "to-orbit",
        cursor,
        power,
        propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
        tiles: [
          { id: "power-systems", w: 560, h: 420 },
          { id: "fuel-status", w: 380, h: 420 },
          {
            id: "graph",
            w: 560,
            h: 300,
            config: {
              series: [
                {
                  id: "charge",
                  key: "vessel.resources.resources.ElectricCharge.current",
                },
              ],
            },
          },
          { id: "orbital-ascent", w: 380, h: 300 },
        ],
      },
    ]),
  ),
  ...Object.fromEntries(
    (
      [
        ["capture-burn", { mark: "Capture burn at Mun", cursor: 5 }],
        ["deorbit-burn", { mark: "Deorbit burn at Mun", cursor: 5 }],
        ["landing-burn", { mark: "Landing burn at Mun", cursor: 5 }],
        ["touchdown", { cursor: 1_000_000 }],
      ] as const
    ).map(([moment, at]) => [
      `mun-landing-${moment}`,
      {
        ...base,
        ...at,
        plan: "to-mun-landing",
        /* The craft of the transfer scenes: six times the upper tank's propellant, three times the lower's, and twice the lower engine's thrust. */
        propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
        thrust: { "liquidEngine2.v2": 2 },
        tiles: [
          { id: "ground-track", w: 520, h: 400 },
          { id: "orbit-view", w: 600, h: 400 },
          { id: "flight-plan", w: 380, h: 400 },
          { id: "landing-status", w: 554, h: 772 },
          { id: "vessel-schematic", w: 900, h: 280 },
        ],
      },
    ]),
  ),
  ...Object.fromEntries(
    (
      [
        ["wide", screen, flightTiles],
        ["phone", phone, phoneTiles],
      ] as const
    ).flatMap(([width, at, shown]) => [
      [
        `flight-${width}-planning-off`,
        {
          ...base,
          screen: at,
          tiles: shown,
          flight: { planning: false, node: true },
        },
      ],
      [
        `flight-${width}-planning-on-now`,
        {
          ...base,
          screen: at,
          tiles: shown,
          flight: { planning: true, node: true },
        },
      ],
      [
        `flight-${width}-planning-on-after-the-burn`,
        {
          ...base,
          screen: at,
          tiles: shown,
          flight: { planning: true, node: true },
          cursorFromNode: 3 * 3_600,
        },
      ],
    ]),
  ),
  "flight-wide-planning-on-no-node": {
    ...base,
    tiles: flightTiles,
    flight: { planning: true, node: false },
  },
  ...Object.fromEntries(
    (
      [
        ["nbody", ["nbody"]],
        ["failures", ["failures"]],
        ["nbody-and-failures", ["nbody", "failures"]],
        ["nbody-gravity", ["nbody-gravity"]],
        ["nbody-gravity-and-failures", ["nbody-gravity", "failures"]],
      ] as const
    ).map(([name, gapModels]) => [
      `gaps-${name}`,
      {
        ...base,
        plan: "to-orbit",
        cursor: 10_000,
        gapModels,
        tiles: [{ id: "flight-plan", w: 380, h: 400 }],
      },
    ]),
  ),
  "gate-uplink-controls": {
    ...base,
    cursor: 10_000,
    tiles: uplinkTiles,
  },
  ...Object.fromEntries(
    (["planning", "replay"] as const).map((mode) => [
      `tooltip-${mode}`,
      {
        ...base,
        cursor: 10_000,
        ...(mode === "replay" ? { overlayMode: "replay" } : {}),
        hover: `[data-tile="${uplinkTiles[0]?.id}"] button[data-gate="blocked"]`,
        tiles: uplinkTiles.slice(0, 1),
      },
    ]),
  ),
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
      /* The page is as wide as the scene's screen, so a phone-sized one lays out as a phone does. */
      viewport: {
        width: (scene.screen as typeof screen).w + 32,
        height: (scene.screen as typeof screen).h + 32,
      },
      deviceScaleFactor: 2,
    });
    const errors: string[] = [];
    tab.on("pageerror", (e) => errors.push(String(e)));
    tab.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await tab.goto(`${origin}/`);
    await tab
      .waitForFunction(() => "__renderPlanning" in window)
      .catch((e) => {
        throw new Error(`the probe page did not start: ${errors.join(" | ")}`, {
          cause: e,
        });
      });
    await tab.evaluate(
      (s) =>
        (
          window as unknown as {
            __renderPlanning: (s: unknown) => Promise<void>;
          }
        ).__renderPlanning(s),
      { ...scene, bodies: `${origin}/bodies` },
    );
    if (typeof scene.hover === "string") {
      await tab.locator(scene.hover).first().hover();
      await tab.waitForTimeout(1200);
    }
    await tab.locator("[data-screen]").screenshot({
      path: join(OUT, `${name}--screen.png`),
    });
    for (const tile of (scene.tiles as typeof tiles | undefined) ?? tiles) {
      await tab.locator(`[data-tile="${tile.id}"]`).screenshot({
        path: join(OUT, `${name}--${tile.id}.png`),
      });
    }
    if (process.env.RENDER_DUMP) {
      console.log(
        await tab.evaluate(
          (selector) =>
            [...document.querySelectorAll(selector)].map((el) =>
              [...el.attributes].map((a) => `${a.name}=${a.value}`).join(" "),
            ),
          process.env.RENDER_DUMP,
        ),
      );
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

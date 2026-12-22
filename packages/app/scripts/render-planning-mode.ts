#!/usr/bin/env tsx
import { createReadStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { makeTempDir } from "../../../scripts/temp-dir.mjs";
import rigS from "../../core/src/planning/__fixtures__/editor-rig-rf-s.json" with {
  type: "json",
};
import { sceneFromCapture } from "./probe/capture";

/** The Domains of the Uplink Topics the recorded craft came with, which a scene makes available. */
const RIG_S_DOMAINS = Object.keys(rigS.uplinkTopics).map((topic) =>
  topic.slice(0, topic.indexOf(".")),
);

/*
 * Renders planning mode over a recorded craft's editor Topics, with the real
 * prediction: the whole screen and each tile on its own, into RENDER_OUT
 * under .renders.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
/* The folder the packages under review are built from. Another name renders a copy of them kept beside `src`, for a before picture. */
const SRC = process.env.RENDER_SRC ?? "src";
const ENTRY = join(HERE, "probe", "planning-mode-probe-entry.tsx");
const HTML = join(HERE, "probe", "planning-mode-probe.html");
const TOKENS = resolve(HERE, "../../theme/src/tokens.css");
/* The stylesheets the app's own entry imports, in its order. */
const APP_STYLES = resolve(HERE, "../src/styles");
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
/**
 * RENDER_AVAILABLE: comma-separated domain ids whose `.available` Topic reads
 * true in the gap scenes, so a prediction model an extra module registers for
 * its domain is built.
 */
const available = (process.env.RENDER_AVAILABLE ?? "")
  .split(",")
  .filter(Boolean);
/**
 * RENDER_MODULE_STEP: a JSON step, `{"kind", "name", "inputs"}`, of a kind a
 * module in RENDER_EXTRA_MODULES contributes. The to-orbit-and-a-module-step
 * plan ends with it, and the edit scene opens it by its name.
 */
const moduleStep = process.env.RENDER_MODULE_STEP
  ? (JSON.parse(process.env.RENDER_MODULE_STEP) as {
      kind: string;
      name: string;
      inputs: Record<string, number | string>;
    })
  : undefined;

/**
 * RENDER_INTEGRATED_PLANNER: a JSON `{"planner", "idPrefix", "ignitionLead"}`
 * that the maneuver scenes in flight publish the craft's node as, the way a
 * planner that integrates finite burns does.
 */
const integratedPlanner = process.env.RENDER_INTEGRATED_PLANNER
  ? JSON.parse(process.env.RENDER_INTEGRATED_PLANNER)
  : undefined;
const uplinkTiles = (process.env.RENDER_UPLINK_TILES ?? "")
  .split(",")
  .filter(Boolean)
  .map((entry) => {
    const [id, width] = entry.split(":");
    return { id, w: Number(width) || 380, h: 300 };
  });

/** The mod's generated delay lists, with `held` added to those held at the home command and `now` to those read with no delay. */
async function declaredDelayRoles(
  held: readonly string[],
  now: readonly string[],
) {
  const generated = (await import(
    /* @vite-ignore */ pathToFileURL(
      resolve(HERE, "../../../mod/sitrep-sdk/src/__generated__/delay-roles.ts"),
    ).href
  )) as {
    GENERATED_TRUENOW_TOPICS: readonly string[];
    GENERATED_HELD_AT_HOME_TOPICS: readonly string[];
    GENERATED_ADDRESSED_TOPICS: readonly string[];
  };
  return {
    trueNow: [...generated.GENERATED_TRUENOW_TOPICS, ...now],
    heldAtHome: [...generated.GENERATED_HELD_AT_HOME_TOPICS, ...held],
    addressed: [...generated.GENERATED_ADDRESSED_TOPICS],
  };
}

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
      "process.env.NODE_ENV": process.env.RENDER_DEV_REACT
        ? '"development"'
        : '"production"',
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": '"production"',
      /* A measured page adds its style rules as the built app does, through the browser's rule list. */
      ...(process.env.RENDER_HOLDS && !process.env.RENDER_DEV_REACT
        ? { SC_DISABLE_SPEEDY: "false" }
        : {}),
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
      "@ksp-gonogo/components": resolve(
        HERE,
        `../../components/${SRC}/index.ts`,
      ),
      "@ksp-gonogo/core/test": resolve(
        HERE,
        `../../core/${SRC}/test/helpers.ts`,
      ),
      "@ksp-gonogo/core/planning-frames": resolve(
        HERE,
        `../../core/${SRC}/planning/predictedFrames.ts`,
      ),
      "@ksp-gonogo/core": resolve(HERE, `../../core/${SRC}/index.ts`),
      "@ksp-gonogo/prediction/testing": resolve(
        HERE,
        `../../prediction/${SRC}/testing/keplerPaths.ts`,
      ),
      "@ksp-gonogo/prediction": resolve(
        HERE,
        `../../prediction/${SRC}/index.ts`,
      ),
      "@ksp-gonogo/ui": resolve(HERE, "../../ui/src/index.ts"),
    },
  });
  const js = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
  const styles = await appStyles();
  const html = (await readFile(HTML, "utf8"))
    .replace(
      '<style id="app-styles">/* injected by the render driver from packages/app/src/styles */</style>',
      () => `<style id="app-styles">${styles}</style>`,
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

/** The app's document styles and fonts, bundled from the app's own files with each font inlined. */
async function appStyles(): Promise<string> {
  const result = await build({
    stdin: {
      contents: '@import "./fonts.css";\n@import "./global.css";',
      resolveDir: APP_STYLES,
      loader: "css",
    },
    bundle: true,
    write: false,
    loader: { ".woff": "dataurl", ".woff2": "dataurl" },
    alias: { "@ksp-gonogo/theme/tokens.css": TOKENS },
  });
  return result.outputFiles[0].text;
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

/* Fuel for the key's scene, enough that some runs reach orbit and some come down. */
const KEY_FUEL = JSON.parse(
  process.env.KEY_FUEL ?? '{"fuelTankSmallFlat":2.5,"fuelTank.long":1.8}',
) as Record<string, number>;
const planeTiles = [
  { id: "flight-plan", w: 380, h: 400 },
  { id: "graph", w: 520, h: 300 },
];
const takeoff = {
  ...base,
  plan: "take-off",
  plane: "plain",
  tiles: planeTiles,
};

const balanceTiles = [
  { id: "vessel-schematic", w: 760, h: 360, config: { turn: 2 } },
  { id: "flight-plan", w: 380, h: 360 },
];

/** A scroller's lower edge glow, the last of its layers after the inner scroll element. */
const GLOW = "[data-scroll-area-inner] ~ div:last-child";

/* A helicopter launches to 200 m, holds two minutes and lands. A rover has no drive step to plan, so it waits ten minutes with its arm's servos at rest. */
const heliSteps = [
  {
    id: "h1",
    kind: "launch",
    inputs: {
      heading: { magnitude: 90, unit: "°" },
      clearAltitude: { magnitude: 200, unit: "m" },
    },
    intents: [],
  },
  {
    id: "h2",
    kind: "wait",
    inputs: { duration: { magnitude: 120, unit: "s" } },
    intents: [],
  },
  { id: "h3", kind: "land", inputs: { on: "Kerbin" }, intents: [] },
];
const roverSteps = [
  {
    id: "r1",
    kind: "wait",
    inputs: { duration: { magnitude: 600, unit: "s" } },
    intents: [],
  },
];

/* The recorded electric helicopter with its rotor engaged, held on the pad for five minutes: a plan the model can predict, with no launch to fly. */
const rotorWaitSteps = [
  {
    id: "w1",
    kind: "wait",
    inputs: { duration: { magnitude: 300, unit: "s" } },
    intents: [],
  },
];

const readmeSteps = [
  {
    id: "a",
    kind: "launch",
    inputs: {
      heading: { magnitude: 90, unit: "°" },
      clearAltitude: { magnitude: 26_000, unit: "m" },
    },
  },
  {
    id: "b",
    kind: "wait",
    inputs: { duration: { magnitude: 15, unit: "s" } },
  },
  {
    id: "c",
    kind: "action-group",
    inputs: {
      group: 1,
      label: "Drop the fairing",
      when: "after",
      delay: { magnitude: 0, unit: "s" },
    },
  },
  {
    id: "d",
    kind: "wait",
    inputs: { duration: { magnitude: 40, unit: "s" } },
  },
  {
    id: "e",
    kind: "action-group",
    inputs: {
      group: 2,
      label: "Open the chute",
      when: "after",
      delay: { magnitude: 0, unit: "s" },
    },
  },
];

const SCENES: Record<string, Record<string, unknown>> = {
  /* The pane's top against the first tile row's top, at the sizes the screen is checked at. */
  "pane-top-1440": {
    ...base,
    plan: "none",
    steps: readmeSteps,
    timelineWait: 30,
    title: "Pad Trial",
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    screenOnly: true,
    screen: { w: 1440, h: 900 },
    tiles: [
      { id: "ground-track", w: 600, h: 360 },
      { id: "atmosphere-profile", w: 320, h: 296 },
    ],
  },
  "pane-top-1280": {
    ...base,
    plan: "none",
    steps: readmeSteps,
    timelineWait: 30,
    title: "Pad Trial",
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    screenOnly: true,
    screen: { w: 1280, h: 560 },
    tiles: [
      { id: "ground-track", w: 500, h: 300 },
      { id: "atmosphere-profile", w: 320, h: 296 },
    ],
  },
  /* The README's picture: five ordinary steps, the Timeline near the end of the flight. The Flight Plan tile is kept but hidden, because the prediction runs from it. */
  "readme-planning": {
    ...base,
    plan: "none",
    steps: readmeSteps,
    cursor: 200,
    title: "Pad Trial",
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    timelineWait: 30,
    screenOnly: true,
    screen: { w: 1400, h: 760 },
    css: '[data-tile="flight-plan"]{position:absolute!important;visibility:hidden!important}[role="tablist"],[role="tabpanel"]{display:none!important}',
    tiles: [
      { id: "ground-track", w: 984, h: 360 },
      { id: "flight-plan", w: 10, h: 10 },
      {
        id: "atmosphere-profile",
        w: 320,
        h: 296,
        units: { w: 6, h: 7 },
      },
      {
        id: "vessel-schematic",
        w: 240,
        h: 296,
        units: { w: 6, h: 8 },
      },
      {
        id: "graph",
        w: 408,
        h: 296,
        units: { w: 8, h: 8 },
        config: {
          series: [{ id: "altitude", key: "vessel.flight.altitudeAsl" }],
        },
      },
    ],
  },
  "balance-good-plane": { ...takeoff, tiles: balanceTiles },
  "balance-aft-gear-plane": {
    ...takeoff,
    plane: "aft-gear",
    tiles: balanceTiles,
  },
  "takeoff-pad": takeoff,
  "takeoff-t8-lift-off": { ...takeoff, cursor: 8 },
  "takeoff-late-gear-lifts-off-late": {
    ...takeoff,
    plane: "late-gear",
    cursor: 26,
  },
  "takeoff-aft-gear-runs-out-of-runway": {
    ...takeoff,
    plane: "aft-gear",
    cursor: 20,
  },
  "before-nothing-predicts": { ...base, wired: false },
  "after-pad": base,
  "after-t30-before-mach-1": { ...base, cursor: 30 },
  "after-t60-upper-stage-burning": { ...base, cursor: 60 },
  "after-t110-near-apex": { ...base, cursor: 110 },
  "after-end-of-flight": { ...base, cursor: 10_000 },
  "after-plan-launch-only": { ...base, plan: "to-10km", cursor: 40 },
  "after-no-plan": { ...base, plan: "none" },
  "after-craft-only-no-figures": { ...base, physics: false },
  "far-rocket-waiting": {
    ...base,
    aerodynamics: "far",
    aeroModel: "waiting",
  },
  "far-rocket-no-model": { ...base, aerodynamics: "far" },
  "far-landing-waiting": {
    ...base,
    plan: "to-10km",
    aerodynamics: "far",
    aeroModel: "waiting",
    tiles: [{ id: "landing-status", w: 380, h: 300 }],
  },
  "far-landing-no-model": {
    ...base,
    plan: "to-10km",
    aerodynamics: "far",
    tiles: [{ id: "landing-status", w: 380, h: 300 }],
  },
  "far-plane-waiting": {
    ...takeoff,
    aerodynamics: "far",
    aeroModel: "waiting",
    cursor: 0,
  },
  "far-plane-no-model": { ...takeoff, aerodynamics: "far", cursor: 0 },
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
  "graph-planned-altitude": {
    ...base,
    cursor: 10_000,
    tiles: [
      {
        id: "graph",
        w: 640,
        h: 360,
        config: {
          series: [{ id: "altitude", key: "vessel.flight.altitudeAsl" }],
        },
      },
    ],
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
  /* The Terrier stage lights on separation, as the booster falls away still in air, which unsettles its propellant. */
  "seam-ullage-unsettled-end": {
    ...base,
    plan: "to-orbit",
    cursor: 10_000,
    propellant: { fuelTankSmallFlat: 4, "fuelTank.long": 2 },
    thrust: { "liquidEngine2.v2": 1.7 },
    engineModel: "ullage",
    rcs: "vernor",
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
  "seam-ullage-rcs-settled-end": {
    ...base,
    plan: "to-orbit-settled",
    cursor: 10_000,
    propellant: { fuelTankSmallFlat: 4, "fuelTank.long": 2 },
    thrust: { "liquidEngine2.v2": 1.7 },
    engineModel: "ullage",
    rcs: "vernor",
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
  "seam-ullage-rcs-weak-end": {
    ...base,
    plan: "to-orbit-settled",
    cursor: 10_000,
    propellant: { fuelTankSmallFlat: 4, "fuelTank.long": 2 },
    thrust: { "liquidEngine2.v2": 1.7 },
    engineModel: "ullage",
    rcs: "blocks",
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
  "seam-ullage-motor-settled-end": {
    ...base,
    plan: "to-orbit-settled-motor",
    cursor: 10_000,
    propellant: { fuelTankSmallFlat: 4, "fuelTank.long": 2 },
    thrust: { "liquidEngine2.v2": 1.7 },
    engineModel: "ullage",
    motor: true,
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
  /* The craft recorded on the Deck as rig-rf-S, which reaches orbit as built; the Uplink its Topics come from is loaded from RENDER_EXTRA_MODULES. */
  ...Object.fromEntries(
    (
      [
        ["rig-s-unsettled", "rig-s-unsettled"],
        ["rig-s-settled-once", "rig-s-settled-once"],
        ["rig-s-settled-twice", "rig-s-settled-twice"],
        ["rig-s-settled-odd", "rig-s-settled-odd"],
      ] as const
    ).map(([name, plan]) => [
      `${name}-end`,
      {
        ...base,
        plan,
        cursor: 10_000,
        rigS: true,
        available: RIG_S_DOMAINS,
        tiles: [
          { id: "flight-plan", w: 380, h: 400 },
          { id: "orbit-view", w: 600, h: 400 },
        ],
      },
    ]),
  ),
  "rig-s-settle-edit": {
    ...base,
    plan: "rig-s-settled-twice",
    cursor: 10_000,
    rigS: true,
    available: RIG_S_DOMAINS,
    click: "Settle propellant",
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
  "settle-step-edit": {
    ...base,
    plan: "to-orbit-settled",
    cursor: 10_000,
    propellant: { fuelTankSmallFlat: 4, "fuelTank.long": 2 },
    thrust: { "liquidEngine2.v2": 1.7 },
    engineModel: "ullage",
    rcs: "vernor",
    motor: true,
    click: "Settle propellant",
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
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
        ["entering-mun-soi", { mark: "Enter Mun SOI", cursor: 60 }],
        ["leaving-mun-soi", { mark: "Leave Mun SOI", cursor: 60 }],
        ["touchdown", { cursor: 1_000_000 }],
      ] as const
    ).map(([moment, at]) => [
      `mun-flyby-${moment}`,
      {
        ...base,
        ...at,
        plan: "mun-flyby-and-back",
        /* The two-stage craft with parachutes on its upper stage, made able to pass the Mun: eight times its lower tank's propellant and three times its lower engine's thrust. */
        upperStageChute: true,
        propellant: { "fuelTank.long": 8 },
        thrust: { "liquidEngine2.v2": 3 },
        timelineWait: 60,
        tiles: [
          { id: "ground-track", w: 520, h: 400 },
          { id: "tracking-station", w: 600, h: 480 },
          { id: "orbit-view", w: 600, h: 400 },
          { id: "flight-plan", w: 380, h: 520 },
          { id: "landing-status", w: 554, h: 772 },
        ],
      },
    ]),
  ),
  /* The flyby's Ground Track wide enough to carry its Follow switch, which is pressed, so the map is the one an operator following the craft sees. */
  ...Object.fromEntries(
    (
      [
        ["entering-mun-soi", { mark: "Enter Mun SOI", cursor: 60 }],
        ["leaving-mun-soi", { mark: "Leave Mun SOI", cursor: 60 }],
        ["touchdown", { cursor: 1_000_000 }],
      ] as const
    ).map(([moment, at]) => [
      `mun-flyby-follow-${moment}`,
      {
        ...base,
        ...at,
        plan: "mun-flyby-and-back",
        upperStageChute: true,
        propellant: { "fuelTank.long": 8 },
        thrust: { "liquidEngine2.v2": 3 },
        timelineWait: 60,
        follow: true,
        tiles: [{ id: "ground-track", w: 1000, h: 400 }],
      },
    ]),
  ),
  /* The same flyby with the two maps alone, large, for a clip of the whole run under RENDER_SWEEP. */
  "mun-flyby-journey": {
    ...base,
    cursor: 1,
    plan: "mun-flyby-and-back",
    upperStageChute: true,
    propellant: { "fuelTank.long": 8 },
    thrust: { "liquidEngine2.v2": 3 },
    timelineWait: 60,
    sweepSteps: ["Launch", "Reach orbit", "Transfer Mun", "Land Kerbin"],
    tiles: [
      { id: "ground-track", w: 1100, h: 500 },
      { id: "tracking-station", w: 640, h: 480 },
      { id: "flight-plan", w: 380, h: 300 },
    ],
  },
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
        `flight-${width}-live-another-screen-planning`,
        {
          ...base,
          screen: at,
          tiles: shown,
          flight: { planning: false, node: true },
          others: ["Flight Director"],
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
    ]),
  ),
  ...Object.fromEntries(
    (["before", "after"] as const).map((as) => [
      `station-plans-${as}`,
      {
        ...base,
        tiles: flightTiles,
        flight: { planning: true, node: true },
        station: as,
      },
    ]),
  ),
  "flight-wide-warp-no-run": {
    ...base,
    tiles: flightTiles,
    flight: { planning: true, node: true },
    warp: { rate: 10 },
  },
  "flight-wide-warp-run-on-show": {
    ...base,
    tiles: flightTiles,
    flight: { planning: true, node: true },
    warp: { rate: 10, after: true },
  },
  "flight-wide-warp-outside-planning": {
    ...base,
    tiles: [{ id: "flight-plan", w: 380, h: 400 }, ...flightTiles],
    flight: { planning: false, node: true },
    warp: { rate: 10 },
  },
  "flight-wide-simulating": {
    ...base,
    tiles: flightTiles,
    flight: { planning: true, node: true },
    unfinished: true,
  },
  "flight-wide-planning-on-after-the-burn": {
    ...base,
    tiles: flightTiles,
    flight: { planning: true, node: true },
    cursorFromNode: 3 * 3_600,
  },
  "flight-wide-live-plan-applied": {
    ...base,
    tiles: flightTiles,
    flight: { planning: false, node: false },
    waitPlan: true,
  },
  "flight-wide-wait-then-transfer": {
    ...base,
    tiles: flightTiles,
    flight: { planning: true, node: false },
    waitPlan: true,
  },
  ...Object.fromEntries(
    (
      [
        ["nbody", ["nbody"]],
        ["failures", ["failures"]],
        ["nbody-and-failures", ["nbody", "failures"]],
        ["nbody-integrated", ["nbody-integrated"]],
        ["nbody-integrated-and-failures", ["nbody-integrated", "failures"]],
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
  "steps-from-modules": {
    ...base,
    plan: "to-orbit-and-a-module-step",
    moduleStep,
    cursor: 10_000,
    available,
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
  "steps-from-modules-edit": {
    ...base,
    plan: "to-orbit-and-a-module-step",
    moduleStep,
    cursor: 10_000,
    available,
    click: moduleStep?.name,
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
  "maneuver-add-step": {
    ...base,
    plan: "to-orbit",
    cursor: 10_000,
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
  "maneuver-edit": {
    ...base,
    plan: "to-orbit-and-a-maneuver",
    cursor: 10_000,
    click: "Maneuver",
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
  "maneuver-flight-new": {
    ...base,
    plan: "to-orbit-and-a-maneuver",
    placedManeuver: true,
    flight: { planning: true, node: true },
    click: "+ Maneuver",
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
  "maneuver-flight-placed": {
    ...base,
    plan: "to-orbit-and-a-maneuver",
    placedManeuver: true,
    integratedPlanner,
    flight: { planning: true, node: true },
    tiles: [
      { id: "flight-plan", w: 380, h: 400 },
      { id: "maneuver-planner", w: 760, h: 560 },
    ],
  },
  "maneuver-flight-placed-edit": {
    ...base,
    plan: "to-orbit-and-a-maneuver",
    placedManeuver: true,
    integratedPlanner,
    flight: { planning: true, node: true },
    click: "Maneuver",
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
  "gaps-from-modules": {
    ...base,
    plan: "to-orbit",
    cursor: 10_000,
    available,
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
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
  ...Object.fromEntries(
    (
      [
        ["terrain", "terrain"],
        ["sea-level", "sea"],
        ["unanswered", "unanswered"],
      ] as const
    ).map(([name, terrain]) => [
      `ground-${name}`,
      {
        ...base,
        plan: "to-10km",
        highland: true,
        terrain,
        cursor: 10_000,
        tiles: [
          { id: "flight-plan", w: 380, h: 400 },
          { id: "landing-status", w: 554, h: 772 },
          { id: "ground-track", w: 520, h: 400 },
        ],
      },
    ]),
  ),
  /* Ground Track's key on its own, at a desktop's and a phone's width. */
  ...Object.fromEntries(
    (
      [
        ["wide", screen, 520],
        ["phone", phone, 374],
      ] as const
    ).map(([at, size, w]) => [
      `legend-${at}`,
      {
        ...base,
        screen: size,
        plan: "to-10km",
        highland: true,
        terrain: "terrain",
        cursor: 10_000,
        tiles: [
          {
            id: "ground-track",
            w,
            h: 400,
            ...(at === "phone" ? { units: { w: 8, h: 10 } } : {}),
          },
        ],
      },
    ]),
  ),
  "flight-wide-plan-from-two-hours-on": {
    ...base,
    tiles: flightTiles,
    flight: { planning: true, node: false },
    waitPlan: true,
    planFrom: 2 * 3_600,
  },
  /* The planning pane: the Flight Plan alone, and with two Uplink sections and an Uplink's step kinds beside it. */
  ...Object.fromEntries(
    (
      [
        ["wide", screen],
        ["phone", phone],
      ] as const
    ).flatMap(([width, at]) =>
      (
        [
          ["plan-alone", {}],
          ["with-sections", { sections: true, uplinkSteps: true }],
        ] as const
      ).map(([name, extra]) => [
        `pane-${width}-${name}`,
        {
          ...base,
          ...extra,
          screen: at,
          detent: "full",
          cursor: 10_000,
          tiles: [
            { id: "ground-track", w: width === "wide" ? 520 : 374, h: 300 },
          ],
        },
      ]),
    ),
  ),
  /* The step cards at the two narrowest widths the pane is drawn at, with the Δv row on each step that spends Δv. */
  ...Object.fromEntries(
    ([320, 400] as const).map((w) => [
      `dvrow-${w}`,
      {
        ...base,
        plan: "orbit-then-raise",
        propellant: { fuelTankSmallFlat: 4, "fuelTank.long": 2 },
        screen: { w, h: 1400 },
        detent: "full",
        cursor: 10_000,
        tiles: [{ id: "ground-track", w: w - 16, h: 220 }],
      },
    ]),
  ),
  /*
   * The run-count phrase as it reads now and with each candidate term, in the
   * same places: the Flight Plan's step counts and loss-of-control line, on the
   * craft as the game sent it, which tumbles; and the Ground Track key, on the
   * craft fuelled to make orbit, where some runs stay up.
   */
  ...Object.fromEntries(
    (
      ["now", "simulations", "trial-flights", "predicted-flights"] as const
    ).flatMap((term) => [
      [
        `term-${term}-loss`,
        {
          ...base,
          plan: "to-10km",
          highland: true,
          terrain: "terrain",
          cursor: 10_000,
          term,
          tiles: [{ id: "flight-plan", w: 380, h: 420 }],
        },
      ],
      [
        `term-${term}-key`,
        {
          ...base,
          plan: "to-orbit",
          cursor: 10_000,
          term,
          propellant: KEY_FUEL,
          tiles: [{ id: "ground-track", w: 620, h: 420 }],
        },
      ],
    ]),
  ),
  /* System View beside Ground Track over the same prediction: a launch to orbit, then a transfer to the Mun. */
  "system-view-launch-to-orbit": {
    ...base,
    plan: "to-orbit",
    cursor: 10_000,
    timelineWait: 60,
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    tiles: [
      { id: "tracking-station", w: 600, h: 440 },
      { id: "ground-track", w: 520, h: 400 },
      { id: "flight-plan", w: 380, h: 400 },
    ],
  },
  "system-view-transfer-to-mun": {
    ...base,
    plan: "to-mun",
    cursor: 100_000,
    timelineWait: 60,
    propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
    thrust: { "liquidEngine2.v2": 2 },
    tiles: [
      { id: "tracking-station", w: 600, h: 440 },
      { id: "ground-track", w: 520, h: 400 },
      { id: "flight-plan", w: 380, h: 400 },
    ],
  },
  "system-view-mun-coast": {
    ...base,
    plan: "to-mun",
    cursor: 15_600,
    timelineWait: 60,
    propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
    thrust: { "liquidEngine2.v2": 2 },
    tiles: [{ id: "tracking-station", w: 600, h: 440 }],
  },
  /* A mock of "Wait until a place on the orbit", not yet built: in Add step, and in a plan before its transfer. */
  "mock-wait-place": {
    ...base,
    plan: "to-mun",
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    mockPlaceStep: true,
    cursor: 0,
    tiles: [{ id: "ground-track", w: 520, h: 300 }],
  },
  "mock-wait-place-editing": {
    ...base,
    plan: "to-mun",
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    mockPlaceStep: true,
    cursor: 0,
    clickButton: "Wait until a place on the orbit",
    tiles: [{ id: "ground-track", w: 520, h: 300 }],
  },
  /*
   * The pane on a short screen, so its first section scrolls and its edge glow
   * shows beside the Timeline: as it is, and three ways the pane's foot could
   * meet the Timeline, each drawn by a style laid over the page.
   */
  ...Object.fromEntries(
    (
      [
        ["now", undefined],
        [
          "curved-ends",
          /* The glow's lower corners turn on the rule's own bend radius. */
          `${GLOW} { border-bottom-left-radius: 10px; border-bottom-right-radius: 10px; }`,
        ],
        [
          "faded-ends",
          /* The glow fades out over its last 32 px at each end, so no edge of it is drawn. */
          `${GLOW} { -webkit-mask-image: linear-gradient(to right, transparent, #000 32px, #000 calc(100% - 32px), transparent); mask-image: linear-gradient(to right, transparent, #000 32px, #000 calc(100% - 32px), transparent); }`,
        ],
        [
          "shared-edge",
          /* The pane stops at the Timeline's top rule, and the Timeline and its rule run the screen's full width under it, with no bend. */
          `aside { bottom: 64px !important; }
          [data-timeline="true"] { bottom: 61px !important; }
          [data-timeline] ~ button + div, [data-timeline] ~ button + div + div { display: none !important; }
          div:has(+ [aria-label="Timeline"]) { left: 0 !important; }
          [aria-label="Timeline"] { left: 0 !important; }`,
        ],
      ] as const
    ).map(([name, css]) => [
      `glow-${name}`,
      {
        ...base,
        sections: true,
        longSection: true,
        screen: { w: 1560, h: 720 },
        cursor: 10_000,
        css,
        tiles: [{ id: "ground-track", w: 520, h: 300 }],
      },
    ]),
  ),
  /* Landing Status in a short tile, so its readouts scroll and its edge glow shows: with the glow's taper, and with it turned off as the glow was drawn before. */
  ...Object.fromEntries(
    (
      [
        ["tapered", undefined],
        [
          "straight",
          `${GLOW}::before { mask-image: none !important; -webkit-mask-image: none !important; }`,
        ],
      ] as const
    ).map(([name, css]) => [
      `glow-landing-${name}`,
      {
        ...base,
        plan: "to-10km",
        highland: true,
        terrain: "terrain",
        cursor: 10_000,
        css,
        tiles: [{ id: "landing-status", w: 380, h: 170 }],
      },
    ]),
  ),
  "pane-wide-add-step-list": {
    ...base,
    sections: true,
    uplinkSteps: true,
    cursor: 10_000,
    showList: "Add step",
    tiles: [{ id: "ground-track", w: 520, h: 300 }],
  },
  /* The vehicle editor with and without this screen entering Planning, and the layouts window that sets it. */
  /* A step opened to its figures, and the whole-plan tabs, from the real pane. */
  ...Object.fromEntries(
    (
      [
        ["launch", "to-orbit", "Open step 1 figures"],
        ["transfer", "to-mun", "Open step 3 figures"],
      ] as const
    ).map(([name, plan, open]) => [
      `figures-${name}-open`,
      {
        ...base,
        plan,
        cursor: 10_000,
        figures: true,
        uplinkSteps: true,
        propellant:
          plan === "to-mun"
            ? { fuelTankSmallFlat: 6, "fuelTank.long": 3 }
            : { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
        thrust: plan === "to-mun" ? { "liquidEngine2.v2": 2 } : undefined,
        clickButtons: [open],
        tiles: [{ id: "ground-track", w: 520, h: 300 }],
      },
    ]),
  ),
  "figures-uplink-step-open": {
    ...base,
    cursor: 10_000,
    figures: true,
    uplinkSteps: true,
    uplinkStepInPlan: true,
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    clickButtons: ["Open step 3 figures"],
    tiles: [{ id: "ground-track", w: 520, h: 300 }],
  },
  "figures-plan-tabs-resources": {
    ...base,
    cursor: 10_000,
    figures: true,
    power: "drain",
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    clickTabs: ["Resources"],
    tiles: [{ id: "ground-track", w: 520, h: 300 }],
  },
  "bg-rotor-draw": {
    ...base,
    cursor: 10_000,
    figures: true,
    craft: "heli-electric",
    steps: rotorWaitSteps,
    clickTabs: ["Resources"],
    tiles: [{ id: "ground-track", w: 520, h: 300 }],
  },
  "bg-rotor-electric": {
    ...base,
    cursor: 0,
    figures: true,
    craft: "heli-electric",
    steps: heliSteps,
    clickTabs: ["Resources"],
    tiles: [{ id: "ground-track", w: 520, h: 300 }],
  },
  "bg-rotor-engine": {
    ...base,
    cursor: 0,
    figures: true,
    craft: "heli-engine",
    steps: heliSteps,
    clickTabs: ["Resources"],
    tiles: [{ id: "ground-track", w: 520, h: 300 }],
  },
  "bg-servo-arm": {
    ...base,
    cursor: 10_000,
    figures: true,
    craft: "arm-rover",
    steps: roverSteps,
    clickTabs: ["Resources"],
    tiles: [{ id: "ground-track", w: 520, h: 300 }],
  },
  "figures-plan-tabs": {
    ...base,
    cursor: 10_000,
    figures: true,
    power: "drain",
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    tiles: [{ id: "ground-track", w: 520, h: 300 }],
  },
  "figures-phone-launch-open": {
    ...base,
    cursor: 10_000,
    figures: true,
    screen: phone,
    detent: "full",
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    clickButtons: ["Open step 1 figures"],
    tiles: phoneTiles,
  },
  "vab-planning": { ...base, cursor: 0 },
  "vab-live": { ...base, cursor: 0, editorLive: true },
  "layouts-window-enter-planning": {
    ...base,
    wired: false,
    plan: "none",
    editorLive: true,
    layoutsWindow: true,
    tiles: [{ id: "layouts", w: 720, h: 640 }],
  },
  /* The same window while a second, stand-in mode offers itself to layouts: one choice of mode in place of the switch. */
  "layouts-window-enter-mode-choice": {
    ...base,
    wired: false,
    plan: "none",
    editorLive: true,
    layoutsWindow: true,
    standInMode: true,
    tiles: [{ id: "layouts", w: 720, h: 640 }],
  },
  /* The whole layouts window at a desktop's and a phone's width, in both shapes of the mode setting. */
  ...Object.fromEntries(
    (
      [
        ["wide", screen, 720],
        ["phone", phone, 374],
      ] as const
    ).flatMap(([at, size, w]) =>
      [false, true].map((two) => [
        `layouts-${at}-${two ? "two-modes" : "one-mode"}`,
        {
          ...base,
          screen: size,
          wired: false,
          plan: "none",
          editorLive: true,
          layoutsWindow: true,
          standInMode: two,
          tiles: [{ id: "layouts", w, h: 0 }],
        },
      ]),
    ),
  ),
  ...Object.fromEntries(
    (
      [
        ["ksc", "ksc"],
        ["no-antenna", "no-antenna"],
        ["no-station", "no-station"],
        ["two-stations", "two-stations"],
        ["two-stations-tall", "two-stations"],
      ] as const
    ).map(([name, comms]) => [
      `comms-${name}`,
      {
        ...base,
        plan: "to-mun",
        cursor: 100_000,
        /* The craft made able to reach the Mun, so its parking orbit passes behind Kerbin. */
        propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
        thrust: { "liquidEngine2.v2": 2 },
        comms,
        ...(name.endsWith("tall") ? { screen: { w: 1560, h: 1800 } } : {}),
        tiles: [
          { id: "ground-track", w: 520, h: 400 },
          { id: "flight-plan", w: 380, h: 400 },
        ],
      },
    ]),
  ),
  "comms-2254-before": {
    ...base,
    noSweeper: true,
    plan: "to-mun",
    cursor: 100_000,
    propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
    thrust: { "liquidEngine2.v2": 2 },
    comms: "two-stations",
    screen: { w: 1560, h: 1800 },
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
  "comms-2254-not-heard": {
    ...base,
    failBodies: true,
    plan: "to-mun",
    cursor: 100_000,
    propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
    thrust: { "liquidEngine2.v2": 2 },
    comms: "two-stations",
    screen: { w: 1560, h: 1800 },
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
  "comms-2254-ready": {
    ...base,
    stockModel: "ranges",
    plan: "to-mun",
    cursor: 100_000,
    propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
    thrust: { "liquidEngine2.v2": 2 },
    comms: "two-stations",
    screen: { w: 1560, h: 1800 },
    tiles: [{ id: "flight-plan", w: 380, h: 400 }],
  },
  "comms-not-known": {
    ...base,
    plan: "to-mun",
    cursor: 100_000,
    propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
    thrust: { "liquidEngine2.v2": 2 },
    comms: "two-stations",
    noOrientation: true,
    screen: { w: 1560, h: 1800 },
    tiles: [
      { id: "ground-track", w: 520, h: 400 },
      { id: "flight-plan", w: 380, h: 400 },
    ],
  },
  "comms-model-ranges": {
    ...base,
    plan: "to-mun",
    cursor: 100_000,
    propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
    thrust: { "liquidEngine2.v2": 2 },
    comms: "two-stations",
    stockModel: "ranges",
    screen: { w: 1560, h: 1800 },
    tiles: [
      { id: "ground-track", w: 520, h: 400 },
      { id: "flight-plan", w: 380, h: 400 },
    ],
  },
  "comms-model-short": {
    ...base,
    plan: "to-mun",
    cursor: 100_000,
    propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
    thrust: { "liquidEngine2.v2": 2 },
    comms: "two-stations",
    stockModel: "short",
    screen: { w: 1560, h: 1800 },
    tiles: [
      { id: "ground-track", w: 520, h: 400 },
      { id: "flight-plan", w: 380, h: 400 },
    ],
  },
  "comms-model-unlisted": {
    ...base,
    plan: "to-mun",
    cursor: 100_000,
    propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
    thrust: { "liquidEngine2.v2": 2 },
    comms: "two-stations",
    stockModel: "unlisted",
    screen: { w: 1560, h: 1800 },
    tiles: [
      { id: "ground-track", w: 520, h: 400 },
      { id: "flight-plan", w: 380, h: 400 },
    ],
  },
  "comms-model-mixed": {
    ...base,
    plan: "to-mun",
    cursor: 100_000,
    propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
    thrust: { "liquidEngine2.v2": 2 },
    comms: "two-stations",
    stockModel: "mixed",
    screen: { w: 1560, h: 1800 },
    tiles: [
      { id: "ground-track", w: 520, h: 400 },
      { id: "flight-plan", w: 380, h: 400 },
    ],
  },
  "comms-model-silent": {
    ...base,
    plan: "to-mun",
    cursor: 100_000,
    propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
    thrust: { "liquidEngine2.v2": 2 },
    comms: "two-stations",
    silentModel: true,
    screen: { w: 1560, h: 1800 },
    tiles: [
      { id: "ground-track", w: 520, h: 400 },
      { id: "flight-plan", w: 380, h: 400 },
    ],
  },
  "comms-partly-known": {
    ...base,
    plan: "to-mun",
    cursor: 100_000,
    propellant: { fuelTankSmallFlat: 6, "fuelTank.long": 3 },
    thrust: { "liquidEngine2.v2": 2 },
    comms: "two-stations",
    orientationEndsAfter: 7_200,
    screen: { w: 1560, h: 1800 },
    tiles: [
      { id: "ground-track", w: 520, h: 400 },
      { id: "flight-plan", w: 380, h: 400 },
    ],
  },
  "ag-scet": {
    ...base,
    plan: "ag-scet",
    cursor: 0,
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    tiles: [{ id: "flight-plan", w: 380, h: 440 }],
  },
  "ag-received-delay": {
    ...base,
    plan: "ag-received",
    cursor: 0,
    comms: "two-stations",
    signalSpeed: 2_000,
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    tiles: [{ id: "flight-plan", w: 380, h: 440 }],
  },
  "ag-received-no-model": {
    ...base,
    plan: "ag-received",
    cursor: 0,
    comms: "no-station",
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    tiles: [{ id: "flight-plan", w: 380, h: 440 }],
  },
  "kos-wait-no-target": {
    ...base,
    plan: "script-after-orbit",
    cursor: 60,
    kosWait: true,
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    tiles: [{ id: "flight-plan", w: 380, h: 440 }],
  },
  "script-stops-mid-flight": {
    ...base,
    plan: "script-stops-mid-flight",
    cursor: 170,
    scriptStops: true,
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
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
  "script-stops-mid-flight-plan": {
    ...base,
    plan: "script-stops-mid-flight",
    cursor: 170,
    scriptStops: true,
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    tiles: [{ id: "flight-plan", w: 380, h: 440 }],
  },
  "kos-wait-target-picked": {
    ...base,
    plan: "script-after-target",
    cursor: 60,
    kosWait: true,
    propellant: { fuelTankSmallFlat: 3, "fuelTank.long": 2 },
    tiles: [{ id: "flight-plan", w: 380, h: 440 }],
  },
  "comparison-real-flight-overlaid": {
    ...base,
    plan: "to-10km",
    cursor: 10_000,
    realTrack,
  },
};

/**
 * Rewrites the run-count phrase on the page in a candidate term, for a
 * picture of how each would read. Nothing in the app changes.
 */
async function swapTerm(
  tab: import("playwright").Page,
  term: string,
): Promise<void> {
  /* A string, so the page runs it as written rather than as the build tool rewrote it. */
  await tab.evaluate(`(() => {
    const t = ${JSON.stringify(term)};
    const say = (a, b) =>
      t === "simulations"
        ? a + " of " + b + " simulations"
        : t === "trial-flights"
          ? (a === b ? "all of " + b : a + " of " + b) + " trial flights"
          : a + " of " + b + " predicted flights";
    /* An element holding only text, which React may have split into several nodes, is rewritten whole. */
    for (const el of document.body.querySelectorAll("*")) {
      if (el.children.length > 0) continue;
      const text = el.textContent || "";
      const next = text.replace(/\\b(\\d+) of (\\d+)( runs)?\\b/g, (_, a, b) => say(a, b));
      if (next !== text) el.textContent = next;
    }
  })()`);
}

/** Rewrites each element whose whole text is a key in `words` to its value, for a picture of a wording. Nothing in the app changes. */
async function relabel(
  tab: import("playwright").Page,
  words: Record<string, string>,
): Promise<void> {
  /* A string, so the page runs it as written rather than as the build tool rewrote it. */
  await tab.evaluate(`(() => {
    const words = ${JSON.stringify(words)};
    for (const el of document.body.querySelectorAll("*")) {
      if (el.children.length > 0) continue;
      const next = words[(el.textContent || "").trim()];
      if (next !== undefined) el.textContent = next;
    }
  })()`);
}

/* RENDER_SCENES_FILE: a JSON file of scenes, by name, drawn beside the ones above, such as a scene for an Uplink's own step kind. */
if (process.env.RENDER_SCENES_FILE) {
  const extra = JSON.parse(
    await readFile(resolve(process.env.RENDER_SCENES_FILE), "utf8"),
  ) as Record<string, Record<string, unknown>>;
  for (const [name, scene] of Object.entries(extra)) {
    SCENES[name] = { ...base, ...scene };
  }
}

/* Records each frame of 50 ms or more with the scripts that ran in it, as the app's stall log reads them. */
const HOLD_OBSERVER = `
  globalThis.__holds = [];
  new PerformanceObserver((list) => {
    for (const frame of list.getEntries()) {
      globalThis.__holds.push({
        at: frame.startTime,
        ms: frame.duration,
        blockingMs: frame.blockingDuration,
        scripts: frame.scripts.map((s) => ({
          at: s.startTime,
          ms: s.duration,
          from: s.sourceFunctionName || s.invoker,
          layoutMs: s.forcedStyleAndLayoutDuration,
        })),
      });
    }
  }).observe({ type: "long-animation-frame", buffered: true });
  globalThis.__rules = [];
  const insertRule = CSSStyleSheet.prototype.insertRule;
  CSSStyleSheet.prototype.insertRule = function (rule, index) {
    globalThis.__rules.push({ at: performance.now(), rule });
    return insertRule.call(this, rule, index);
  };
`;

const only = process.argv.slice(2);
mkdirSync(OUT, { recursive: true });
const file = await page();

/*
 * RENDER_REAL_WORKER: the prediction flies in a real Worker, which has no
 * `window`, bundled the way the app's build bundles it, instead of in the page's
 * own thread, where `window` exists and a fault that only a Worker shows is
 * hidden. The probe's wait-end rules and pilot modules load in that Worker by
 * their blob URLs, as the app's do.
 */
const workerFile = process.env.RENDER_REAL_WORKER
  ? join(dirname(file), "prediction-worker.js")
  : undefined;
if (workerFile) {
  const out = await build({
    stdin: {
      contents: 'import "../src/telemetry/predictionWorker";',
      resolveDir: HERE,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    write: false,
    logLevel: "silent",
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": '"production"',
    },
  });
  await writeFile(workerFile, out.outputFiles[0]?.text ?? "");
}

/*
 * The page and the body maps are served from one origin, so the probe can
 * hand the Ground Track each body's map as the mod would.
 *
 * RENDER_BODY_MAPS: a directory of the game's own body maps, named
 * `<Body>_Color.png` (4096 by 2048, as the mod reads them). The game's maps
 * are not in the repository. Without them the Ground Track draws no ground and
 * the probe asks for none.
 */
const BODIES = process.env.RENDER_BODY_MAPS
  ? resolve(process.env.RENDER_BODY_MAPS)
  : undefined;
const MAPS =
  BODIES !== undefined && existsSync(join(BODIES, "Kerbin_Color.png"));
if (!MAPS)
  console.log(
    "No body maps: Ground Track draws no ground. Set RENDER_BODY_MAPS to a folder of the game's <Body>_Color.png maps.",
  );
const server = createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? "/").split("?")[0]);
  const target =
    path === "/prediction-worker.js" && workerFile
      ? workerFile
      : path.startsWith("/bodies/") && BODIES
        ? join(BODIES, path.slice("/bodies/".length).replace(/\.\./g, ""))
        : file;
  if (!existsSync(target)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    "content-type": target.endsWith(".png")
      ? "image/png"
      : target.endsWith(".js")
        ? "text/javascript"
        : "text/html",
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
      deviceScaleFactor: Number(process.env.RENDER_SCALE ?? 2),
    });
    const errors: string[] = [];
    tab.on("pageerror", (e) =>
      errors.push(
        process.env.RENDER_STACKS ? (e.stack ?? String(e)) : String(e),
      ),
    );
    tab.on("console", (m) => {
      if (process.env.RENDER_CONSOLE && m.type() !== "debug")
        console.log("PAGE", m.type(), m.text().slice(0, 400));
      if (m.type() === "error") errors.push(m.text());
    });
    /* RENDER_PILOT_SOURCES: JSON `{id: entry.ts}`, each bundled to the self-contained source `uplink-tools bundle` writes for a pilot or wait end the Uplink declares under `gonogo.pilots`. */
    if (process.env.RENDER_PILOT_SOURCES) {
      const entries = JSON.parse(process.env.RENDER_PILOT_SOURCES) as Record<
        string,
        string
      >;
      const sources: Record<string, string> = {};
      for (const [id, entry] of Object.entries(entries)) {
        const out = await build({
          entryPoints: [resolve(entry)],
          bundle: true,
          write: false,
          format: "esm",
          platform: "browser",
          logLevel: "silent",
        });
        sources[id] = out.outputFiles[0].text;
      }
      await tab.addInitScript(
        `globalThis.__GONOGO_PILOT_SOURCES__ = ${JSON.stringify(sources)};`,
      );
    }
    if (workerFile)
      await tab.addInitScript("globalThis.__realPredictionWorker = true;");
    /* RENDER_HOLDS: the scene's long frames, with the scripts that held each, and a processor profile of the page thread are written beside the pictures as `<scene>.holds.json` and `<scene>.cpuprofile`. */
    const profiler = process.env.RENDER_HOLDS
      ? await tab.context().newCDPSession(tab)
      : undefined;
    if (profiler) {
      await tab.addInitScript(HOLD_OBSERVER);
      await profiler.send("Profiler.enable");
      await profiler.send("Profiler.setSamplingInterval", { interval: 200 });
      await profiler.send("Profiler.start");
    }
    await tab.goto(`${origin}/`);
    /* Loaded up front, so text drawn into a canvas has its face too. */
    await tab.evaluate(async () => {
      await Promise.all([...document.fonts].map((face) => face.load()));
    });
    await tab
      .waitForFunction(() => "__renderPlanning" in window)
      .catch((e) => {
        throw new Error(`the probe page did not start: ${errors.join(" | ")}`, {
          cause: e,
        });
      });
    /* A scene that names Topics held at the home command or read with no delay gets the mod's own delay lists with them added. */
    const held = scene.heldAtHome as string[] | undefined;
    const now = (scene.trueNow as string[] | undefined) ?? [];
    const roles =
      held?.length || now.length
        ? await declaredDelayRoles(held ?? [], now)
        : undefined;
    await tab
      .evaluate(
        (s) =>
          (
            window as unknown as {
              __renderPlanning: (s: unknown) => Promise<void>;
            }
          ).__renderPlanning(s),
        {
          ...scene,
          ...(roles ? { delayRoles: roles } : {}),
          /* A scene with a `captureFile` flies the craft and the world a recording of a game's wire holds. */
          ...(typeof scene.captureFile === "string"
            ? {
                capture: sceneFromCapture(
                  readFileSync(resolve(scene.captureFile), "utf8"),
                ),
              }
            : {}),
          bodies: `${origin}/bodies`,
          maps: MAPS,
        },
      )
      .catch((e: unknown) => {
        throw new Error(
          `${name} did not draw: ${errors.slice(0, 3).join(" | ")}`,
          {
            cause: e,
          },
        );
      });
    if (typeof scene.hover === "string") {
      await tab
        .locator(scene.hover)
        .first()
        .hover(
          scene.hoverAt
            ? { position: scene.hoverAt as { x: number; y: number } }
            : undefined,
        );
      await tab.waitForTimeout(1200);
    }
    if (scene.term && scene.term !== "now")
      await swapTerm(tab, String(scene.term));
    if (typeof scene.css === "string") {
      await tab.addStyleTag({ content: scene.css });
      await tab.waitForTimeout(300);
    }
    if (scene.relabel)
      await relabel(tab, scene.relabel as Record<string, string>);
    /* Opens a step's editor by its name on the card, as a press does. */
    /* RENDER_BOXES: `label=selector` pairs, separated by "|", whose first match has its box printed in pixels before the tabs are pressed and after each one, with the window's size, for checking that a press moves nothing outside the tab body. */
    const boxes = async (when: string) => {
      if (!process.env.RENDER_BOXES) return;
      const found = await tab.evaluate((spec) => {
        const out: Record<string, string> = {
          window: `${innerWidth}x${innerHeight}`,
        };
        for (const pair of spec.split("|")) {
          const at = pair.indexOf("=");
          const label = pair.slice(0, at);
          const selector = pair.slice(at + 1);
          const r = document.querySelector(selector)?.getBoundingClientRect();
          out[label] = r
            ? `left=${r.left.toFixed(1)} top=${r.top.toFixed(1)} right=${r.right.toFixed(1)} bottom=${r.bottom.toFixed(1)}`
            : "absent";
        }
        return out;
      }, process.env.RENDER_BOXES);
      console.log(name, when, JSON.stringify(found));
    };
    await boxes("start");
    let frame = 0;
    for (const tabName of (scene.clickTabs as string[] | undefined) ?? []) {
      await tab.getByRole("tab", { name: tabName }).first().click();
      await tab.waitForTimeout(300);
      await boxes(`after ${tabName}`);
      /* RENDER_FRAMES: a picture of the screen after each press, numbered, for a clip of the tabs being switched. */
      if (process.env.RENDER_FRAMES)
        await tab
          .locator("[data-screen]")
          .screenshot({ path: join(OUT, `${name}--frame-${frame++}.png`) });
    }
    for (const name of (scene.clickButtons as string[] | undefined) ?? []) {
      await tab.getByRole("button", { name }).first().click();
      await tab.waitForTimeout(300);
    }
    if (scene.follow) {
      const follow = tab.getByLabel("Follow").first();
      if (await follow.count()) {
        await follow.evaluate((el) => (el as HTMLElement).click());
        await tab.waitForTimeout(1500);
      }
    }
    if (typeof scene.clickButton === "string") {
      await tab
        .getByRole("button", { name: scene.clickButton })
        .first()
        .click();
      await tab.waitForTimeout(300);
    }
    /*
     * RENDER_SWEEP: how many pictures of the screen to take while the Timeline
     * is dragged from its start to its end, numbered, for a clip of the whole
     * run. The run's marks split it into stretches and each stretch gets the
     * same share of the pictures, so minutes of ascent and a day of coasting
     * are both seen. Each picture carries the time and the step the cursor is in.
     */
    if (process.env.RENDER_SWEEP) {
      /* The Timeline has its whole range once the last step is marked on it. */
      await tab
        .waitForFunction(
          (last) =>
            [
              ...document.querySelectorAll(
                '[role="region"][aria-label="Timeline"] button',
              ),
            ].some((b) => b.textContent?.trim() === last),
          `Step ${((scene.sweepSteps as string[] | undefined) ?? []).length}`,
          { timeout: 180_000 },
        )
        .catch(() => undefined);
      const follow = tab.getByLabel("Follow").first();
      console.log(name, "Ground Track Follow switch:", await follow.count());
      if (await follow.count()) {
        await follow.evaluate((el) => (el as HTMLElement).click());
        await tab.waitForTimeout(300);
        console.log(
          name,
          "Follow on:",
          await follow.evaluate((el) => (el as HTMLInputElement).checked),
        );
      }
      const focus = tab.getByRole("button", { name: "Focus vessel" }).first();
      if (await focus.count()) await focus.click();
      await tab.waitForTimeout(400);
      const span = await tab.evaluate(`(() => {
        const slider = document.querySelector('input[aria-label="Timeline"]');
        const min = Number(slider ? slider.min : 0);
        const max = Number(slider ? slider.max : 0);
        const marks = [];
        for (const b of document.querySelectorAll('[role="region"][aria-label="Timeline"] button[aria-label]')) {
          const share = /calc\\(([\\d.]+)%/.exec(b.style.left);
          if (share) marks.push({ label: b.getAttribute("aria-label") || "", ut: min + ((max - min) * Number(share[1])) / 100 });
        }
        return { min, max, marks };
      })()`);
      /* Each mark is a button named for its moment and placed at its share of the run. */
      const { min, max, marks } = span as {
        min: number;
        max: number;
        marks: { label: string; ut: number }[];
      };
      const stops = [
        min,
        ...marks
          .map((m) => m.ut)
          .filter((ut) => ut > min && ut < max)
          .sort((a, b) => a - b),
        max,
      ].filter((ut, i, all) => i === 0 || ut - all[i - 1] > 1);
      const pictures = Number(process.env.RENDER_SWEEP);
      const each = Math.max(2, Math.floor(pictures / (stops.length - 1)));
      const stepNames = (scene.sweepSteps as string[] | undefined) ?? [];
      const pad = (n: number) => String(n).padStart(2, "0");
      const moments = stops.flatMap((from, i) =>
        i + 1 < stops.length
          ? Array.from(
              { length: each },
              (_, k) => from + ((stops[i + 1] - from) * k) / each,
            )
          : [from],
      );
      let picture = 0;
      for (const ut of moments) {
        const done = marks
          .filter((m) => /^Step \d+$/.test(m.label) && m.ut <= ut)
          .map((m) => Number(m.label.slice(5)));
        const step = Math.min(
          stepNames.length,
          done.length ? Math.max(...done) + 1 : 1,
        );
        const last = marks
          .filter((m) => !/^Step \d+$/.test(m.label) && m.ut <= ut)
          .sort((a, b) => b.ut - a.ut)[0];
        const t = Math.round(ut - min);
        const clock = `T+${pad(Math.floor(t / 3_600))}:${pad(Math.floor((t % 3_600) / 60))}:${pad(t % 60)}`;
        const caption = `${clock}   Step ${step}: ${stepNames[step - 1] ?? ""}${last ? `   (after ${last.label})` : ""}`;
        await tab.evaluate(`(() => {
          const slider = document.querySelector('input[aria-label="Timeline"]');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(slider, ${JSON.stringify(String(ut))});
          slider.dispatchEvent(new Event("input", { bubbles: true }));
          let caption = document.getElementById("sweep-caption");
          if (!caption) {
            caption = document.createElement("div");
            caption.id = "sweep-caption";
            caption.style.cssText = "position:fixed;left:50%;top:4px;transform:translateX(-50%);z-index:99999;padding:5px 14px;font:600 20px monospace;color:#fff;background:rgba(0,0,0,.85);border:1px solid #555;border-radius:4px;white-space:nowrap";
            document.body.append(caption);
          }
          caption.textContent = ${JSON.stringify(caption)};
        })()`);
        /* The last picture waits longer: the tiles take a moment to take in the end of the run, and the clip rests on it. */
        await tab.waitForTimeout(
          Number(process.env.RENDER_SWEEP_SETTLE ?? 250) *
            (ut === moments[moments.length - 1] ? 12 : 1),
        );
        await tab.screenshot({
          path: join(
            OUT,
            `${name}--sweep-${String(picture++).padStart(4, "0")}.png`,
          ),
        });
      }
      console.log(name, "sweep", picture, "pictures");
    }
    /* A native list opens outside the page, so a picture of it shows the list laid out inline in its place. */
    if (typeof scene.showList === "string") {
      await tab.evaluate(
        `(() => { const s = document.querySelector('select[aria-label="${scene.showList}"]'); if (s) s.size = s.options.length; })()`,
      );
      await tab.waitForTimeout(100);
    }
    /* RENDER_RECTS: selectors, separated by "|", whose matches have their left and right edges printed in pixels, for checking that figures line up. */
    if (process.env.RENDER_RECTS) {
      for (const selector of process.env.RENDER_RECTS.split("|")) {
        console.log(
          name,
          selector,
          await tab.evaluate(
            (sel) =>
              JSON.stringify(
                [...document.querySelectorAll(sel)].map((el) => {
                  const box = el.getBoundingClientRect();
                  return {
                    left: Number(box.left.toFixed(2)),
                    right: Number(box.right.toFixed(2)),
                    top: Number(box.top.toFixed(2)),
                    width: Number(box.width.toFixed(2)),
                  };
                }),
              ),
            selector,
          ),
        );
      }
    }
    /* RENDER_MEASURE: a selector whose matches have the vertical centre of each text-bearing child printed in pixels, for lining a row up. */
    if (process.env.RENDER_MEASURE) {
      console.log(
        name,
        await tab.evaluate((selector) => {
          const out: string[] = [];
          for (const el of document.querySelectorAll(selector)) {
            const row =
              el.closest("[data-step-row]") ?? el.parentElement?.parentElement;
            for (const child of row?.querySelectorAll("button, span") ?? []) {
              if (child.children.length > 1) continue;
              const text = (child.textContent ?? "").trim();
              if (!text && child.tagName !== "BUTTON") continue;
              const box = child.getBoundingClientRect();
              out.push(
                `${child.tagName} "${text.slice(0, 14)}" left=${box.left.toFixed(1)} top=${box.top.toFixed(1)} centre=${(box.top + box.height / 2).toFixed(1)}`,
              );
            }
          }
          const button = document.querySelector(selector);
          let card = button?.parentElement ?? null;
          while (
            card &&
            Number.parseFloat(getComputedStyle(card).borderLeftWidth) === 0
          )
            card = card.parentElement;
          const gap =
            button && card
              ? button.getBoundingClientRect().left -
                card.getBoundingClientRect().left
              : 0;
          return `${out.join(" | ")} | button-from-card-edge=${gap.toFixed(1)}`;
        }, process.env.RENDER_MEASURE),
      );
    }
    if (errors.length > 0 && !(await tab.locator("[data-screen]").count()))
      console.log(name, "page errors:", errors.slice(0, 3).join(" | "));
    /* A scene that opens a dialog is taken whole, since the dialog sits outside the screen. */
    if (typeof scene.click === "string") {
      await tab.getByRole("button", { name: scene.click }).first().click();
      await tab.waitForTimeout(800);
      await tab.screenshot({ path: join(OUT, `${name}--page.png`) });
    } else {
      await tab
        .locator("[data-screen]")
        .screenshot({ path: join(OUT, `${name}--screen.png`) })
        .catch((e) => {
          throw new Error(`${name} drew no screen: ${errors.join(" | ")}`, {
            cause: e,
          });
        });
    }
    /* RENDER_RESOURCES_JSON: the planning resources the screen drew from, exactly, beside the picture. */
    if (process.env.RENDER_RESOURCES_JSON) {
      const held = await tab.evaluate(() =>
        JSON.stringify(
          (
            globalThis as typeof globalThis & {
              __GONOGO_PLANNING_RESOURCES__?: { value?: unknown };
            }
          ).__GONOGO_PLANNING_RESOURCES__?.value ?? null,
        ),
      );
      await writeFile(join(OUT, `${name}--resources.json`), held);
      /* A picture whose charge reaches nothing with no mark where it does is the app saying the charge ran out without saying when, which is not sent on. */
      const series = JSON.parse(held) as {
        samples?: {
          amounts: Record<
            string,
            { current: number; low?: number } | undefined
          >;
        }[];
        marks?: { condition?: string }[];
      } | null;
      const empties = series?.samples?.some((x) => {
        const charge = x.amounts.ElectricCharge;
        return (
          charge !== undefined &&
          Math.min(charge.current, charge.low ?? charge.current) <= 0
        );
      });
      if (
        empties &&
        !series?.marks?.some(
          (m) =>
            m.condition === "out-of-power" ||
            m.condition === "unknown.ElectricCharge",
        )
      )
        errors.push(
          "charge reaches nothing and the Timeline says neither when nor that it is not known",
        );
    }
    const button = tab.locator("[data-plan-button]");
    if ((await button.count()) > 0)
      await button.screenshot({ path: join(OUT, `${name}--plan-button.png`) });
    for (const tile of typeof scene.click === "string" || scene.screenOnly
      ? []
      : ((scene.tiles as typeof tiles | undefined) ?? tiles)) {
      await tab.locator(`[data-tile="${tile.id}"]`).screenshot({
        path: join(OUT, `${name}--${tile.id}.png`),
      });
    }
    if (process.env.RENDER_PLOTS) {
      /* The edges of every plot the screen draws, in CSS pixels from the screen's left, so stacked charts can be checked to line up. */
      console.log(
        await tab.evaluate(() => {
          const screenBox = document
            .querySelector("[data-screen]")
            ?.getBoundingClientRect();
          return [...document.querySelectorAll("[data-plot-area]")].map(
            (el) => {
              const box = el.getBoundingClientRect();
              return `plot left ${Math.round(box.left - (screenBox?.left ?? 0))} right ${Math.round(box.right - (screenBox?.left ?? 0))} top ${Math.round(box.top - (screenBox?.top ?? 0))}`;
            },
          );
        }),
      );
    }
    /* RENDER_CANVAS: a selector for canvases whose drawn pixels are counted once they have had up to six seconds to fill, with the figure the canvas carries as `data-predicted-coverage` for a heat layer. `lit` is the drawn pixels that are not black, which is what a layer filled with an opaque black ground shows of its own marks. */
    if (process.env.RENDER_CANVAS) {
      const count = () =>
        tab.evaluate((selector) => {
          const out: {
            coverage: string | null;
            drawn: number;
            lit: number;
            w: number;
            h: number;
          }[] = [];
          for (const el of document.querySelectorAll(selector)) {
            const canvas = el as HTMLCanvasElement;
            const g = canvas.getContext("2d");
            let drawn = 0;
            let lit = 0;
            if (g && canvas.width > 0 && canvas.height > 0) {
              const data = g.getImageData(
                0,
                0,
                canvas.width,
                canvas.height,
              ).data;
              for (let i = 3; i < data.length; i += 4) {
                if (data[i] === 0) continue;
                drawn++;
                if (data[i - 3] || data[i - 2] || data[i - 1]) lit++;
              }
            }
            out.push({
              coverage: canvas.getAttribute("data-predicted-coverage"),
              drawn,
              lit,
              w: canvas.width,
              h: canvas.height,
            });
          }
          return out;
        }, process.env.RENDER_CANVAS as string);
      let found = await count();
      for (let i = 0; i < 30 && !found.some((c) => c.lit > 0); i++) {
        await tab.waitForTimeout(200);
        found = await count();
      }
      console.log(name, "canvas", JSON.stringify(found));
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
    if (profiler) {
      /* The runs still flying when the scene has drawn are given the time to arrive. */
      await tab.waitForTimeout(Number(process.env.RENDER_HOLDS_WAIT ?? 4000));
      const { profile } = await profiler.send("Profiler.stop");
      await writeFile(join(OUT, `${name}.cpuprofile`), JSON.stringify(profile));
      const holds = await tab.evaluate(
        () => (window as unknown as { __holds: unknown[] }).__holds,
      );
      await writeFile(join(OUT, `${name}.holds.json`), JSON.stringify(holds));
      const rules = await tab.evaluate(
        () => (window as unknown as { __rules: unknown[] }).__rules,
      );
      await writeFile(join(OUT, `${name}.rules.json`), JSON.stringify(rules));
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

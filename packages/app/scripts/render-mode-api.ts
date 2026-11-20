#!/usr/bin/env tsx
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { chromium, type Page } from "playwright";
import { makeTempDir } from "../../../scripts/temp-dir.mjs";

/* Renders the mode pane, the Timeline and Burn Preview on a main screen and a station, into .renders/mode-api. */

const HERE = dirname(fileURLToPath(import.meta.url));
const ENTRY = join(HERE, "probe", "mode-api-probe-entry.tsx");
const HTML = join(HERE, "probe", "mode-api-probe.html");
const TOKENS = resolve(HERE, "../../theme/src/tokens.css");
const OUT = resolve(
  HERE,
  "../../../.renders",
  process.env.RENDER_OUT ?? "mode-api",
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
    // The widgets and the pane under review are built from source, so a render never shows a stale dist.
    alias: {
      "@ksp-gonogo/components": resolve(HERE, "../../components/src/index.ts"),
      "@ksp-gonogo/core": resolve(HERE, "../../core/src/index.ts"),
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
      '<script type="module" src="./mode-api-probe-entry.bundle.js"></script>',
      () => `<script type="module">${js}</script>`,
    );
  const file = join(
    makeTempDir("gonogo-probe-"),
    `mode-api-probe-${process.pid}.html`,
  );
  await writeFile(file, html, "utf8");
  return file;
}

const desktop = { w: 1280, h: 720 };
const phone = { w: 390, h: 780 };

interface Shot {
  caption: string;
  scene: Record<string, unknown>;
  /** What the operator does after the scene stands, before the picture. */
  operate?: (p: Page) => Promise<void>;
}

const preview = (
  screen: "main" | "station",
  plan: string,
  after: number,
  size = desktop,
) => ({ screen, size, plan, mode: "burn-preview", after });

const SHOTS: Record<string, Shot> = {
  "01-main-live-one-node": {
    caption:
      "Before entering: the main screen in Live with one node planned. No pane, and Maneuver Planner offers the preview.",
    scene: { screen: "main", size: desktop, plan: "one-node", mode: "live" },
  },
  "02-main-preview-one-node": {
    caption:
      "Burn Preview with one node, 10 minutes after the burn. The orbit tiles show the orbit after the burn; the pane lists the node and the Timeline marks it.",
    scene: preview("main", "one-node", 600),
  },
  "03-main-preview-mun-encounter": {
    caption:
      "Burn Preview with the recorded Mun encounter, inside the Mun's sphere of influence. The Timeline marks the node and each change of body.",
    scene: preview("main", "mun", 20_000),
  },
  "04-main-preview-before-node": {
    caption:
      "The same preview before the node: the craft's own orbit, supplied by the preview until the burn.",
    scene: preview("main", "mun", -300),
  },
  "05-main-preview-minimised": {
    caption:
      "The pane minimised on the main screen: the tiles take its width and the Timeline keeps the control that shows it again.",
    scene: preview("main", "mun", 20_000),
    operate: async (p) => {
      await p.getByRole("button", { name: /^Minimise/ }).click();
    },
  },
  "06-main-preview-no-nodes": {
    caption:
      "Burn Preview entered with no node planned: the Timeline says why there is nothing to show and offers the way out.",
    scene: {
      screen: "main",
      size: desktop,
      plan: "none",
      mode: "burn-preview",
    },
  },
  "07-station-live": {
    caption: "Before: a station in Live. No pane.",
    scene: { screen: "station", size: desktop, plan: "mun", mode: "live" },
  },
  "08-station-preview-synced": {
    caption:
      "A station in Burn Preview, synced: the same moment as the main screen in picture 03, from the layer the main screen sent. Its Timeline carries the Sync timeline switch.",
    scene: preview("station", "mun", 20_000),
  },
  "09-station-preview-unsynced": {
    caption:
      "The same station with Sync timeline off, moved to the node on its own. The shared timeline is still where picture 08 shows it.",
    scene: preview("station", "mun", 20_000),
    operate: async (p) => {
      await p.getByText("Sync timeline").click();
      await p.getByRole("button", { name: "Node 1", exact: true }).click();
    },
  },
  "11-main-preview-mun-reckoning-on": {
    caption:
      "Picture 03 again with the preview answering the orbit with reckoning on, against the ruling, for comparison: Orbit View draws.",
    scene: { ...preview("main", "mun", 20_000), reckon: true },
  },
  "12-main-preview-one-node-reckoning-on": {
    caption:
      "Picture 02 again with reckoning on for the orbit, for comparison.",
    scene: { ...preview("main", "one-node", 600), reckon: true },
  },
  "10-phone-preview": {
    caption:
      "Burn Preview on a phone: the pane is a sheet minimised to its title, with the Timeline at its foot.",
    scene: preview("main", "mun", 20_000, phone),
  },
};

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const file = await page();
  const browser = await chromium.launch();
  const report: Record<string, { caption: string; text: string }> = {};
  for (const [name, shot] of Object.entries(SHOTS)) {
    const size = shot.scene.size as { w: number; h: number };
    const p = await browser.newPage({
      viewport: { width: size.w + 32, height: size.h + 32 },
      deviceScaleFactor: 2,
    });
    p.on("pageerror", (e) => console.error(`${name} page error:`, e.message));
    p.on("console", (m) => {
      if (m.type() === "error") console.error(`${name} console:`, m.text());
    });
    await p.goto(pathToFileURL(file).href);
    await p.waitForFunction(() => "__renderModeApi" in window);
    await p.evaluate(async (s) => {
      await (
        window as unknown as { __renderModeApi: (x: unknown) => Promise<void> }
      ).__renderModeApi(s);
    }, shot.scene);
    if (shot.operate) {
      await shot.operate(p);
      await p.mouse.move(0, 0);
      await p.waitForTimeout(400);
    }
    await p.screenshot({ path: join(OUT, `${name}.png`), fullPage: false });
    report[name] = {
      caption: shot.caption,
      text: (await p.evaluate(() => document.body.innerText))
        .split("\n")
        .map((x) => x.trim())
        .filter(Boolean)
        .join(" · "),
    };
    await p.close();
  }
  writeFileSync(join(OUT, "renders.json"), JSON.stringify(report, null, 2));
  await browser.close();
  console.log(`wrote ${Object.keys(SHOTS).length} renders to ${OUT}`);
}

await main();

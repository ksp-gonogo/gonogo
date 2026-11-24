#!/usr/bin/env tsx
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
/**
 * Render the faces a command input draws (toggle, icon toggle, button) at rest
 * and in each phase, to one PNG. `--out <dir>` picks the folder. Model copied
 * from `render-send-status.ts`.
 */
import { makeTempDir } from "../../../scripts/temp-dir.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBE_DIR = resolve(HERE, "objectives-probe");
const THEME_TOKENS_CSS = resolve(HERE, "../../theme/src/tokens.css");

const outFlag = process.argv.indexOf("--out");
const OUT_DIR = resolve(
  outFlag === -1
    ? resolve(HERE, "../../../.renders/objectives")
    : process.argv[outFlag + 1],
);

const WIDTH = 560;

async function main(theme: string): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true });
  const bundle = await build({
    entryPoints: [join(PROBE_DIR, "objectives-probe-entry.tsx")],
    bundle: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    jsx: "automatic",
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".css": "text" },
    alias: { "@axiomhq/js": join(PROBE_DIR, "axiom-stub.ts") },
  });
  const html = (
    await readFile(join(PROBE_DIR, "objectives-probe.html"), "utf8")
  )
    .replace(
      '<style id="probe-theme">/* injected by render-objectives driver from packages/theme/src/tokens.css */</style>',
      () => `<style id="probe-theme">${theme}</style>`,
    )
    .replace(
      '<script type="module" src="./objectives-probe-entry.bundle.js"></script>',
      () =>
        `<script type="module">${bundle.outputFiles[0].text.replace(/<\/script/gi, "<\\/script")}</script>`,
    );
  const file = join(
    makeTempDir("gonogo-probe-"),
    `gonogo-objectives-${process.pid}.html`,
  );
  await writeFile(file, html, "utf8");
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: WIDTH + 40, height: 520 },
      deviceScaleFactor: 2,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    page.on("pageerror", (err) => console.error("  [page error]", err.stack));
    await page.goto(pathToFileURL(file).toString(), {
      waitUntil: "domcontentloaded",
    });
    await page.waitForFunction(
      () =>
        typeof (window as unknown as { __renderObjectives?: unknown })
          .__renderObjectives === "function",
    );
    await page.evaluate(
      (p) =>
        (
          window as unknown as {
            __renderObjectives: (p: unknown) => Promise<void>;
          }
        ).__renderObjectives(p),
      { pxW: WIDTH, pxH: 520 },
    );
    await page.waitForTimeout(500);
    for (const slug of [
      "add-step-capped",
      "compare-widget",
      "obj-step-pending",
      "obj-step-reached-by-game",
      "obj-step-failed-by-game",
      "obj-step-mission-ended",
      "plain-manual-before",
      "plain-manual-after",
      "row-met",
      "row-misses",
      "value-altitude-miss",
      "value-speed-miss",
    ]) {
      for (const side of ["before", "after"]) {
        const el = page.locator(
          `[data-scenario="${slug}"] [data-side="${side}"]`,
        );
        // The caption is part of the frame: the scenario's own caption sits above both sides.
        const frame = page.locator(`[data-scenario="${slug}"]`);
        await frame.evaluate((node, s) => {
          for (const other of node.querySelectorAll<HTMLElement>("[data-side]"))
            other.style.display = other.dataset.side === s ? "" : "none";
        }, side);
        if (slug === "add-step-expanded") {
          const more = frame.getByRole("button", { name: /^Show \d+ more$/ });
          while ((await more.count()) > 0) await more.first().click();
        }
        /* A list scrolls inside its card; the render shows every row, except the one that shows the scrolled list. */
        await frame.evaluate((node, scrolled) => {
          for (const el of node.querySelectorAll<HTMLElement>("*")) {
            if (getComputedStyle(el).overflowY === "visible") continue;
            if (scrolled) {
              el.scrollTop = el.scrollHeight;
            } else {
              el.style.maxHeight = "none";
              el.style.overflowY = "visible";
              el.style.height = "auto";
            }
          }
        }, slug === "add-step-scrolled");
        await frame.screenshot({ path: join(OUT_DIR, `${slug}-${side}.png`) });
        console.log(`  ${slug}-${side}.png`);
        void el;
      }
    }
  } finally {
    await browser.close();
  }
}

readFile(THEME_TOKENS_CSS, "utf8")
  .then(main)
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

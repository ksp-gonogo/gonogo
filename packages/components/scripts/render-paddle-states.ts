#!/usr/bin/env tsx
/**
 * Draws the Action Group's toggle button and its paddle in every state at 2x as
 * lossless PNGs, measures each control's outer box from the pixels (the bounding
 * box of everything that is not the background), and checks that no state
 * changes a control's size and that no picture is blank. `--out <dir>` picks the
 * folder; the table is written there as `sizes.md`. Exits 1 on any size change
 * or blank picture.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { makeTempDir } from "../../../scripts/temp-dir.mjs";
import { STATES } from "./paddle-states-probe/states";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBE_DIR = resolve(HERE, "paddle-states-probe");
const THEME_TOKENS_CSS = resolve(HERE, "../../theme/src/tokens.css");
const outFlag = process.argv.indexOf("--out");
const OUT_DIR = resolve(
  outFlag === -1
    ? resolve(HERE, "../../../.renders/2139")
    : process.argv[outFlag + 1],
);
const SCALE = 2;
/** A pixel counts as part of the control when any channel differs from the background by more than this. */
const TOLERANCE = 6;

interface Box {
  w: number;
  h: number;
  left: number;
  top: number;
}

/** The bounding box of every pixel that differs from the picture's corner colour, in CSS px. */
function measure(png: PNG): { box: Box; white: number; range: number } {
  const { width, height, data } = png;
  const bg = [data[0], data[1], data[2]];
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let white = 0;
  let lo = 255;
  let hi = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      if (r === 255 && g === 255 && b === 255) white++;
      const lum = Math.round((r + g + b) / 3);
      lo = Math.min(lo, lum);
      hi = Math.max(hi, lum);
      if (
        Math.abs(r - bg[0]) > TOLERANCE ||
        Math.abs(g - bg[1]) > TOLERANCE ||
        Math.abs(b - bg[2]) > TOLERANCE
      ) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }
  return {
    box: {
      w: (maxX - minX + 1) / SCALE,
      h: (maxY - minY + 1) / SCALE,
      left: minX / SCALE,
      top: minY / SCALE,
    },
    white: white / (width * height),
    range: hi - lo,
  };
}

async function main(theme: string): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true });
  const bundle = await build({
    entryPoints: [join(PROBE_DIR, "paddle-states-probe-entry.tsx")],
    bundle: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    jsx: "automatic",
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".css": "text" },
  });
  const html = (
    await readFile(join(PROBE_DIR, "paddle-states-probe.html"), "utf8")
  )
    .replace(
      '<style id="probe-theme">/* injected by render-paddle-states driver from packages/theme/src/tokens.css */</style>',
      () => `<style id="probe-theme">${theme}</style>`,
    )
    .replace(
      '<script type="module" src="./paddle-states-probe-entry.bundle.js"></script>',
      () =>
        `<script type="module">${bundle.outputFiles[0].text.replace(/<\/script/gi, "<\\/script")}</script>`,
    );
  const file = join(
    makeTempDir("gonogo-probe-"),
    `gonogo-paddle-states-${process.pid}.html`,
  );
  await writeFile(file, html, "utf8");
  const browser = await chromium.launch();
  const rows: string[] = [];
  let failed = false;
  try {
    const context = await browser.newContext({
      viewport: { width: 300, height: 160 },
      deviceScaleFactor: SCALE,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    page.on("pageerror", (err) => console.error("  [page error]", err.message));
    await page.goto(pathToFileURL(file).toString(), {
      waitUntil: "domcontentloaded",
    });
    await page.waitForFunction(
      () =>
        typeof (window as unknown as { __renderCell?: unknown })
          .__renderCell === "function",
    );
    const sizes: Record<string, { w: number; h: number }[]> = {
      button: [],
      paddle: [],
    };
    for (const state of STATES) {
      const line: string[] = [];
      for (const control of ["button", "paddle"] as const) {
        await page.evaluate(
          (p) =>
            (
              window as unknown as {
                __renderCell: (p: unknown) => Promise<void>;
              }
            ).__renderCell(p),
          { control, state },
        );
        const needsPress = ["sent", "refused", "lost"].includes(state);
        if (needsPress) {
          // The paddle's press is its ON side; the button's is the button.
          await page.locator("#root button").first().click();
          await page.waitForTimeout(700);
        }
        // The tip a focused control shows is not part of its box.
        await page.evaluate(() =>
          (document.activeElement as HTMLElement | null)?.blur(),
        );
        await page.mouse.move(0, 0);
        await page.waitForTimeout(400);
        const dom = await page.locator("#root").evaluate((root) => {
          const el = (root.querySelector('[role="group"]') ??
            root.querySelector("button")) as HTMLElement;
          const r = el.getBoundingClientRect();
          return { w: r.width, h: r.height };
        });
        const buf = await page.locator("#root").screenshot({ type: "png" });
        const name = `${control}-${state}.png`;
        await writeFile(join(OUT_DIR, name), buf);
        const m = measure(PNG.sync.read(buf));
        const blank = m.white >= 0.5 || m.range <= 50;
        if (blank) failed = true;
        sizes[control].push({ w: m.box.w, h: m.box.h });
        line.push(
          `${m.box.w} x ${m.box.h} (dom ${dom.w.toFixed(1)} x ${dom.h.toFixed(1)}); white ${(m.white * 100).toFixed(1)}%, range ${m.range}${blank ? " BLANK" : ""}`,
        );
      }
      rows.push(`| ${state} | ${line.join(" | ")} |`);
      console.log(`  ${state}: ${line.join("  /  ")}`);
    }
    const table = [
      "| state | button: outer box, px (dom), blank check | paddle: outer box, px (dom), blank check |",
      "| --- | --- | --- |",
      ...rows,
    ];
    for (const control of ["button", "paddle"] as const) {
      const [first, ...rest] = sizes[control];
      const same = rest.every((s) => s.w === first.w && s.h === first.h);
      const widest = Math.max(...sizes[control].map((s) => s.w));
      const narrowest = Math.min(...sizes[control].map((s) => s.w));
      const tallest = Math.max(...sizes[control].map((s) => s.h));
      const shortest = Math.min(...sizes[control].map((s) => s.h));
      const verdict = `${control}: width ${narrowest} to ${widest}, height ${shortest} to ${tallest}: ${same ? "no state changes the box" : "SIZE CHANGES"}`;
      table.push("", verdict);
      console.log(`  ${verdict}`);
      if (!same) failed = true;
    }
    await writeFile(join(OUT_DIR, "sizes.md"), `${table.join("\n")}\n`);
  } finally {
    await browser.close();
  }
  if (failed) process.exit(1);
}

readFile(THEME_TOKENS_CSS, "utf8")
  .then(main)
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

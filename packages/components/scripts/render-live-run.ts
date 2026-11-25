#!/usr/bin/env tsx
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
/**
 * Render the live-run sheets through a real Chromium page: the altitude of a
 * descending craft as the store reads it with the per-branch model and with the
 * live run, and the ways the live run says a figure is not known.
 *
 * Run: `pnpm --filter @ksp-gonogo/components render-live-run -- --out <dir> --tag <tag>`
 * Output: `<dir>/<NN>-<tag>-<sheet id>.png`.
 *
 * Deliberately not registered in `widgets.ts`: that file is the visual gate's
 * input and a scene added to it with no committed baseline fails the gate.
 */
import { makeTempDir } from "../../../scripts/temp-dir.mjs";

const SHEETS = [
  { id: "altitude-before" },
  { id: "altitude-after" },
  { id: "not-known" },
  { id: "could-not-be-flown" },
  { id: "ends-here" },
  { id: "target" },
  { id: "dock-and-lab" },
  { id: "delay" },
];

const HERE = dirname(fileURLToPath(import.meta.url));
const ENTRY = join(HERE, "render-live-run.entry.tsx");
const THEME_TOKENS_CSS = resolve(HERE, "../../theme/src/tokens.css");

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : (process.argv[i + 1] ?? fallback);
}

/** The theme sheet whole, checked to be the tokens file. */
function themeCss(css: string): string {
  if (!/:root\s*\{/.test(css)) {
    throw new Error(`${THEME_TOKENS_CSS}: no :root block`);
  }
  return css;
}

async function main(): Promise<void> {
  const outDir = resolve(
    arg("out", resolve(HERE, "../../../local_docs/renders/live-run")),
  );
  const tag = arg("tag", "after");

  const bundle = await build({
    entryPoints: [ENTRY],
    bundle: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    jsx: "automatic",
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const js = bundle.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
  const tokens = themeCss(await readFile(THEME_TOKENS_CSS, "utf8"));
  const html = `<!doctype html><html><head><meta charset="utf-8">
<style>${tokens}
html, body { margin: 0; background: #000; }
</style></head><body><div id="root"></div>
<script type="module">${js}</script></body></html>`;
  const page = join(
    makeTempDir("gonogo-probe-"),
    `gonogo-live-run-${process.pid}.html`,
  );
  await writeFile(page, html, "utf8");
  await mkdir(outDir, { recursive: true });

  const browser = await chromium.launch();
  let failures = 0;
  try {
    const context = await browser.newContext({
      viewport: { width: 560, height: 700 },
      deviceScaleFactor: 2,
    });
    const tab = await context.newPage();
    tab.on("pageerror", (err) => {
      failures++;
      console.error("  [page error]", err.message);
    });
    for (const [i, sheet] of SHEETS.entries()) {
      const url = `${pathToFileURL(page).toString()}?sheet=${sheet.id}`;
      await tab.goto(url, { waitUntil: "domcontentloaded" });
      await tab.waitForSelector("[data-sheet-ready]", { timeout: 10_000 });
      const root = await tab.$("[data-sheet]");
      if (!root) throw new Error("sheet element missing");
      const n = String(i + 1).padStart(2, "0");
      const out = join(outDir, `${n}-${tag}-${sheet.id}.png`);
      await root.screenshot({ path: out });
      console.log(`  ✓ ${sheet.id} → ${out}`);
    }
  } finally {
    await browser.close();
  }
  if (failures > 0) throw new Error(`${failures} page error(s); see above`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

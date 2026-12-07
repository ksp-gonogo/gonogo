#!/usr/bin/env tsx
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { chromium, type Page } from "playwright";
/**
 * Measures every form of `Meter` in a real Chromium page with current figures
 * and again with held ones, and fails if any part of a meter is in a different
 * place or of a different size between the two.
 *
 * Run: `pnpm --filter @ksp-gonogo/ui-kit check:meter-held-layout [-- --out <dir> --tag <before|after>]`
 * With `--out` it also writes `<tag>-current.png` and `<tag>-held.png`.
 */
import { makeTempDir } from "../../../scripts/temp-dir.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENTRY = join(HERE, "meter-held-layout.entry.tsx");
const THEME_TOKENS_CSS = resolve(HERE, "../../theme/src/tokens.css");

/** Smallest change of position or size, in pixels, that counts as a move. */
const MOVE_TOLERANCE_PX = 0.5;

interface Box {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

/**
 * The box of each case, and of every element down to the figure's own box:
 * the meter, its label, its bar, its track and its figure. The mark and the
 * words spoken for it exist only on the held page, so they are left out.
 */
async function boxes(page: Page): Promise<Box[]> {
  return page.evaluate(() => {
    const SKIP = "[data-held-mark], [data-unit-currency], [role='tooltip']";
    const out: { key: string; x: number; y: number; w: number; h: number }[] =
      [];
    const walk = (el: Element, key: string, depth: number) => {
      const r = el.getBoundingClientRect();
      out.push({ key, x: r.x, y: r.y, w: r.width, h: r.height });
      if (depth === 0) return;
      Array.from(el.children)
        .filter((child) => !child.matches(SKIP))
        .forEach((child, i) => {
          walk(
            child,
            `${key} > ${child.tagName.toLowerCase()}[${i}]`,
            depth - 1,
          );
        });
    };
    for (const c of Array.from(document.querySelectorAll("[data-case]"))) {
      walk(c, c.getAttribute("data-case") ?? "?", 4);
    }
    return out;
  });
}

async function main(): Promise<void> {
  const out = arg("out");
  const tag = arg("tag") ?? "after";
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
  const tokens = await readFile(THEME_TOKENS_CSS, "utf8");
  if (!/:root\s*\{/.test(tokens)) {
    throw new Error(`${THEME_TOKENS_CSS}: no :root block`);
  }
  const html = `<!doctype html><html><head><meta charset="utf-8">
<style>${tokens}
html, body { margin: 0; background: #000; }
</style></head><body><div id="root"></div>
<script type="module">${js}</script></body></html>`;
  const file = join(
    makeTempDir("gonogo-probe-"),
    `gonogo-meter-held-${process.pid}.html`,
  );
  await writeFile(file, html, "utf8");
  if (out) await mkdir(resolve(out), { recursive: true });

  const browser = await chromium.launch();
  const measured: Record<string, Box[]> = {};
  try {
    const context = await browser.newContext({
      viewport: { width: 520, height: 900 },
      deviceScaleFactor: 2,
    });
    const tab = await context.newPage();
    const errors: string[] = [];
    tab.on("pageerror", (err) => errors.push(err.message));
    for (const state of ["current", "held"]) {
      await tab.goto(`${pathToFileURL(file).toString()}?state=${state}`, {
        waitUntil: "domcontentloaded",
      });
      await tab.waitForSelector("[data-sheet-ready]", { timeout: 10_000 });
      measured[state] = await boxes(tab);
      if (out) {
        const sheet = await tab.$("[data-sheet]");
        if (!sheet) throw new Error("sheet element missing");
        await sheet.screenshot({
          path: join(resolve(out), `${tag}-${state}.png`),
        });
      }
    }
    if (errors.length > 0) throw new Error(`page errors: ${errors.join("; ")}`);
  } finally {
    await browser.close();
  }

  const held = new Map(measured.held.map((b) => [b.key, b]));
  const moves: string[] = [];
  for (const now of measured.current) {
    const then = held.get(now.key);
    if (!then) {
      moves.push(`${now.key}: not drawn on the held page`);
      continue;
    }
    const d = {
      x: then.x - now.x,
      y: then.y - now.y,
      w: then.w - now.w,
      h: then.h - now.h,
    };
    if (Object.values(d).some((v) => Math.abs(v) > MOVE_TOLERANCE_PX)) {
      moves.push(
        `${now.key}: moved ${d.x.toFixed(1)}, ${d.y.toFixed(1)}px and resized ${d.w.toFixed(1)}, ${d.h.toFixed(1)}px`,
      );
    }
  }
  if (moves.length > 0) {
    console.error(`A held meter is laid out differently from a current one:`);
    for (const m of moves) console.error(`  ${m}`);
    process.exit(1);
  }
  console.log(
    `${measured.current.length} boxes measured: a held meter takes the same boxes as a current one`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

#!/usr/bin/env tsx
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { chromium, type Page } from "playwright";
/**
 * Render the plan mismatch warning and the rename question through a real
 * Chromium page, with the app's own components, and measure each for clipped
 * text and overlapping controls.
 *
 * Run: `pnpm --filter @ksp-gonogo/app render-plan-identity`
 * Output: .renders/planidentity/ (PLAN_IDENTITY_RENDER_OUT overrides)
 */
import { makeTempDir } from "../../../scripts/temp-dir.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBE_DIR = resolve(HERE, "probe");
const PROBE_ENTRY = join(PROBE_DIR, "plan-identity-probe-entry.tsx");
const PROBE_HTML = join(PROBE_DIR, "plan-identity-probe.html");
const THEME_TOKENS_CSS = resolve(HERE, "../../theme/src/tokens.css");
const OUT_DIR =
  process.env.PLAN_IDENTITY_RENDER_OUT ??
  resolve(HERE, "../../../.renders/planidentity");

interface Measure {
  clipped: string[];
  overlapping: string[];
  outside: string[];
  controls: number;
  /** Smallest distance, in px, from any text to the container edge. */
  edgeGap: number;
  /** The top of the subject sits inside the container, so the operator sees where it starts. */
  topVisible: boolean;
  /** Every button sits wholly inside the container, so none needs a scroll to reach. */
  buttonsInside: boolean;
}

async function prepareProbePage(): Promise<string> {
  const result = await build({
    entryPoints: [PROBE_ENTRY],
    bundle: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    jsx: "automatic",
    write: false,
    sourcemap: "inline",
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": '"production"',
    },
    loader: { ".css": "text", ".svg": "dataurl", ".png": "dataurl" },
  });
  const bundleJs = result.outputFiles[0].text;
  const html = await readFile(PROBE_HTML, "utf8");
  const theme = await readFile(THEME_TOKENS_CSS, "utf8");
  const escaped = bundleJs.replace(/<\/script/gi, "<\\/script");
  const out = html
    .replace(
      '<style id="probe-theme">/* injected by the render driver from packages/theme/src/tokens.css */</style>',
      () => `<style id="probe-theme">${theme}</style>`,
    )
    .replace(
      '<script type="module" src="./plan-identity-probe-entry.bundle.js"></script>',
      () => `<script type="module">${escaped}</script>`,
    );
  const file = join(
    makeTempDir("gonogo-probe-"),
    `plan-identity-probe-${process.pid}.html`,
  );
  await writeFile(file, out, "utf8");
  return file;
}

/** Reads the pixels of what `selector` holds: text cut off by its box, controls drawn over one another, anything past the container, and the closest any text comes to the container's edges. */
async function measure(
  page: Page,
  selector: string,
  containerSelector: string,
  scrolls: boolean,
): Promise<Measure> {
  return page.evaluate(
    ([sel, boxSel, scrolls]) => {
      const root = document.querySelector(sel);
      const box = document.querySelector(boxSel);
      if (!root || !box) throw new Error(`nothing matches ${sel} or ${boxSel}`);
      const boxRect = box.getBoundingClientRect();
      const label = (el: Element) =>
        `${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 40)}"`;
      const all = [root, ...Array.from(root.querySelectorAll("*"))];
      const clipped = all
        .filter((el) => {
          if (!(el instanceof HTMLElement)) return false;
          const hides = ["hidden", "clip"].includes(
            getComputedStyle(el).overflowY,
          );
          return (
            el.scrollWidth > el.clientWidth + 1 ||
            (hides && el.scrollHeight > el.clientHeight + 1)
          );
        })
        .map(label);
      const controls = Array.from(root.querySelectorAll("button"));
      const overlapping: string[] = [];
      for (let i = 0; i < controls.length; i++) {
        for (let j = i + 1; j < controls.length; j++) {
          const a = controls[i].getBoundingClientRect();
          const b = controls[j].getBoundingClientRect();
          const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (w > 1 && h > 1) {
            overlapping.push(
              `${label(controls[i])} over ${label(controls[j])}`,
            );
          }
        }
      }
      const outside = all
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return (
            r.width > 0 &&
            (r.left < boxRect.left - 1 ||
              r.right > boxRect.right + 1 ||
              (!scrolls &&
                (r.top < boxRect.top - 1 || r.bottom > boxRect.bottom + 1)))
          );
        })
        .map(label);
      const rootRect = root.getBoundingClientRect();
      const topVisible =
        rootRect.top >= boxRect.top && rootRect.top < boxRect.bottom - 24;
      const buttonsInside = controls.every((c) => {
        const r = c.getBoundingClientRect();
        return r.top >= boxRect.top && r.bottom <= boxRect.bottom;
      });
      let edgeGap = Infinity;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!(n.textContent ?? "").trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const r of Array.from(range.getClientRects())) {
          if (r.width === 0) continue;
          edgeGap = Math.min(
            edgeGap,
            r.left - boxRect.left,
            boxRect.right - r.right,
          );
        }
      }
      return {
        clipped,
        overlapping,
        outside,
        controls: controls.length,
        edgeGap: Math.round(edgeGap * 10) / 10,
        topVisible,
        buttonsInside,
      };
    },
    [selector, containerSelector, scrolls] as const,
  );
}

async function cleanRenders(dir: string): Promise<void> {
  let entries: string[] = [];
  try {
    entries = await readdir(dir);
  } catch {
    return;
  }
  for (const e of entries) if (e.endsWith(".png")) await rm(join(dir, e));
}

const call = (page: Page, fn: string, arg?: unknown) =>
  page.evaluate(
    ([name, a]) =>
      (window as unknown as Record<string, (x?: unknown) => Promise<void>>)[
        name as string
      ](a),
    [fn, arg] as const,
  );

async function main(): Promise<void> {
  const probeHtml = await prepareProbePage();
  await mkdir(OUT_DIR, { recursive: true });
  await cleanRenders(OUT_DIR);
  const browser = await chromium.launch();
  const report: string[] = [];
  let failures = 0;
  try {
    const cases = [
      { name: "default", tile: { w: 7, h: 10 } },
      { name: "min", tile: { w: 4, h: 6 } },
    ];
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    page.on("pageerror", (err) => {
      failures++;
      console.error("  [page error]", err.message);
    });
    /* tsx names every arrow it compiles, and a function sent to the page has no such helper there. */
    await page.addInitScript("window.__name = (f) => f;");
    await page.goto(pathToFileURL(probeHtml).toString(), {
      waitUntil: "domcontentloaded",
    });
    await page.waitForFunction(
      () =>
        typeof (window as unknown as { __renderPlanIdentity?: unknown })
          .__renderPlanIdentity === "function",
      undefined,
      { timeout: 15_000 },
    );

    for (const c of cases) {
      await call(page, "__renderPlanIdentity", {
        kind: "mismatch",
        width: 1280,
        tile: c.tile,
      });
      await page
        .getByText(/Mun Hopper/)
        .first()
        .click();
      await call(page, "__planIdentityAgain");
      await page.getByRole("button", { name: /^Launch Mun Hopper/ }).click();
      await page.getByText(/The plan open in the editor/).waitFor();
      await page.locator("[data-tile]").screenshot({
        path: join(OUT_DIR, `mismatch-warning-${c.name}.png`),
      });
      const mm = await measure(
        page,
        "[data-plan-mismatch]",
        "[data-tile]",
        true,
      );
      report.push(`mismatch-warning-${c.name}: ${JSON.stringify(mm)}`);
    }

    await call(page, "__renderPlanIdentity", { kind: "rename", width: 1280 });
    await page.getByText(/was saved as/).waitFor({ timeout: 10_000 });
    await page.screenshot({ path: join(OUT_DIR, "rename-question-main.png") });
    const rm_ = await measure(
      page,
      '[role="dialog"]',
      '[role="dialog"]',
      false,
    );
    report.push(`rename-question-main: ${JSON.stringify(rm_)}`);
    await context.close();
  } finally {
    await browser.close();
  }
  console.log(report.join("\n"));
  const bad = report.filter(
    (l) =>
      !/"clipped":\[\],"overlapping":\[\],"outside":\[\]/.test(l) ||
      !l.includes('"topVisible":true') ||
      !l.includes('"buttonsInside":true') ||
      Number(/"edgeGap":(-?[\d.]+)/.exec(l)?.[1]) < 8,
  );
  if (failures > 0 || bad.length > 0) {
    throw new Error(`failures:${failures}\n${bad.join("\n")}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

#!/usr/bin/env tsx
/**
 * Renders a Ground Track with a map source's biome base layer three ways: in
 * the live game, in a mode that answers for the craft when the mod does not
 * say the map is kept at home, and in the same mode when it does. `--out <dir>`
 * picks the folder and `--label` names the files.
 */
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";
import type { PlanningScene } from "./probe/ground-track-planning-entry";
import { tilePixels } from "./probe/payload";
import {
  installFixedClock,
  PROBE_PAGES,
  prepareProbePage,
  viewportFor,
} from "./widgetRenderHarness";

declare global {
  interface Window {
    __planningScene: PlanningScene;
  }
}

const HERE = dirname(fileURLToPath(import.meta.url));
function flag(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
}
const OUT_DIR = resolve(
  flag("--out") ?? resolve(HERE, "../../../.renders/scanhome"),
);

const CASES = [
  { name: "live", inMode: false, keptAtHome: true },
  {
    name: "planning-roster-without-kept-at-home",
    inMode: true,
    keptAtHome: false,
  },
  { name: "planning-roster-with-kept-at-home", inMode: true, keptAtHome: true },
];

async function main(): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true });
  const html = await prepareProbePage({
    entry: join(HERE, "probe", "ground-track-planning-entry.tsx"),
    htmlTemplate: PROBE_PAGES.widget.htmlTemplate,
    scriptSrcPlaceholder: PROBE_PAGES.widget.scriptSrcPlaceholder,
    slug: "ground-track-planning",
  });
  const browser = await chromium.launch();
  try {
    for (const c of CASES) {
      const px = tilePixels(12, 18);
      const page = await browser.newPage({ viewport: viewportFor(px.pxW) });
      await installFixedClock(page);
      page.on("pageerror", (err) => console.error(`[page] ${err.message}`));
      await page.goto(pathToFileURL(html).toString());
      await page.waitForFunction(() => Boolean(window.__planningScene));
      await page.evaluate((o) => window.__planningScene.mount(o), {
        w: 12,
        h: 18,
        inMode: c.inMode,
        keptAtHome: c.keptAtHome,
      });
      const file = join(OUT_DIR, `${c.name}.png`);
      await page.locator("#root").screenshot({ path: file });
      console.log(file);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

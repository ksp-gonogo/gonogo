#!/usr/bin/env node
/**
 * Open the app against a `replay.mjs` server for a fixed time and write down
 * every time the page's own thread was held for 50 ms or longer, with the
 * scripts the browser blames for each. With `--profile` it also records a CPU
 * profile, which costs enough to move the counts, so counts that are compared
 * come from runs without it.
 *
 *   node scripts/rig/replay-measure.mjs --url <app> --seconds <n> --out <dir> [--storage <file.json>] [--click <button>] [--profile] [--counts <n>] [--add <widget> [--adds <n>]] [--headed]
 *
 * `--storage` is a JSON object of localStorage entries written before the app
 * loads, which is how a run chooses its layout, and `--click` presses one button
 * by its name once the app is up ("Add default layouts"). `--counts <n>` counts
 * every call of every function over the last `n` seconds, which is how many
 * times each component rendered. `--add <widgets>` then adds those widgets
 * (names separated by commas, taken in turn) to the layout through the Add
 * widget picker, `--adds` times in all (5 unless given), and prints how long
 * each press took to reach the next frame. Writes `held.json`, `end.png` and, with
 * `--profile`, `page.cpuprofile`, and with `--counts`, `calls.json` into `--out`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const flags = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith("--")) continue;
  const next = argv[i + 1];
  if (next === undefined || next.startsWith("--"))
    flags[argv[i].slice(2)] = true;
  else flags[argv[i].slice(2)] = argv[++i];
}
if (!flags.url || !flags.seconds || !flags.out) {
  console.error(
    "usage: replay-measure.mjs --url <app> --seconds <n> --out <dir> [--storage <file.json>] [--profile] [--headed]",
  );
  process.exit(2);
}
mkdirSync(flags.out, { recursive: true });
const storage = {
  "gonogo.uplinkHubWizard.firstRunSeen": "1",
  ...(flags.storage ? JSON.parse(readFileSync(flags.storage, "utf8")) : {}),
};

const browser = await chromium.launch({
  channel: flags.channel ?? "chromium",
  headless: !flags.headed,
});
const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
});
await context.addInitScript((entries) => {
  for (const [key, value] of Object.entries(entries)) {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  }
  const held = [];
  window.__held = held;
  const types = PerformanceObserver.supportedEntryTypes;
  if (types.includes("long-animation-frame")) {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        held.push({
          kind: "frame",
          at: Math.round(entry.startTime),
          ms: Math.round(entry.duration),
          blockingMs: Math.round(entry.blockingDuration),
          renderMs: entry.renderStart
            ? Math.round(entry.startTime + entry.duration - entry.renderStart)
            : 0,
          layoutMs: entry.styleAndLayoutStart
            ? Math.round(
                entry.startTime + entry.duration - entry.styleAndLayoutStart,
              )
            : 0,
          scripts: entry.scripts.map((script) => ({
            ms: Math.round(script.duration),
            from: script.sourceFunctionName || script.invoker,
            invoker: script.invoker,
            file: script.sourceURL.split("/").pop(),
            at: script.sourceCharPosition,
            forcedLayoutMs: Math.round(script.forcedStyleAndLayoutDuration),
          })),
        });
      }
    }).observe({ type: "long-animation-frame", buffered: true });
  }
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      held.push({
        kind: "task",
        at: Math.round(entry.startTime),
        ms: Math.round(entry.duration),
      });
    }
  }).observe({ type: "longtask", buffered: true });
}, storage);

const page = await context.newPage();
const consoleErrors = [];
page.on("console", (message) => {
  if (message.type() === "error")
    consoleErrors.push(message.text().slice(0, 300));
});
page.on("pageerror", (error) =>
  consoleErrors.push(String(error).slice(0, 300)),
);
const cdp = await context.newCDPSession(page);
if (flags.profile) {
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", {
    interval: Number(flags.interval ?? 1000),
  });
  await cdp.send("Profiler.start");
}
await page.goto(flags.url);
if (flags.click) {
  await page.getByRole("button", { name: flags.click }).click();
}
if (flags["all-widgets"]) {
  await page.waitForFunction(
    () => globalThis.__GONOGO_COMPONENT_REGISTRY__?.components.size > 20,
  );
  const placed = await page.evaluate(() => {
    const COLUMNS = 36;
    const items = [];
    const layout = [];
    let x = 0;
    let y = 0;
    let rowHeight = 0;
    for (const [componentId, def] of globalThis.__GONOGO_COMPONENT_REGISTRY__
      .components) {
      const w = Math.min(def.defaultSize?.w ?? 6, COLUMNS);
      const h = def.defaultSize?.h ?? 8;
      if (x + w > COLUMNS) {
        x = 0;
        y += rowHeight;
        rowHeight = 0;
      }
      const i = `all-${componentId}`;
      items.push({ i, componentId, config: def.defaultConfig ?? {} });
      layout.push({ i, x, y, w, h, moved: false, static: false });
      x += w;
      rowHeight = Math.max(rowHeight, h);
    }
    localStorage.setItem(
      "gonogo.missionProfiles.main",
      JSON.stringify([
        {
          id: "all",
          name: "All widgets",
          screen: "main",
          items,
          layout,
          updatedAt: 1,
        },
      ]),
    );
    localStorage.setItem("gonogo.missionProfiles.current.main", '"all"');
    return items.length;
  });
  console.log(`all widgets: ${placed}`);
  await page.reload();
}
const countedSeconds = Number(flags.counts ?? 0);
await page.waitForTimeout((Number(flags.seconds) - countedSeconds) * 1000);
if (countedSeconds > 0) {
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.startPreciseCoverage", {
    callCount: true,
    detailed: false,
  });
  await page.waitForTimeout(countedSeconds * 1000);
  const { result } = await cdp.send("Profiler.takePreciseCoverage");
  await cdp.send("Profiler.stopPreciseCoverage");
  const calls = [];
  for (const script of result) {
    for (const fn of script.functions) {
      const count = fn.ranges[0]?.count ?? 0;
      if (count < countedSeconds) continue;
      calls.push({
        count,
        name: fn.functionName,
        file: script.url.split("/").pop(),
        offset: fn.ranges[0].startOffset,
      });
    }
  }
  calls.sort((a, b) => b.count - a.count);
  writeFileSync(
    join(flags.out, "calls.json"),
    JSON.stringify({ seconds: countedSeconds, calls }),
  );
}

/**
 * One entry per `--add`: when it was pressed, in the page's own milliseconds,
 * which widget it added, and how long the page took from that press to the
 * next frame it drew, which is the pause the person adding it sees.
 */
const adds = [];
if (flags.add) {
  await page.evaluate(() => {
    window.__presses = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.name !== "click") continue;
        window.__presses.push({ at: entry.startTime, ms: entry.duration });
      }
    }).observe({ type: "event", durationThreshold: 16 });
  });
  const names = String(flags.add).split(",");
  for (let n = 0; n < Number(flags.adds ?? 5); n++) {
    const name = names[n % names.length];
    await page.keyboard.press("Control+K");
    await page.getByRole("combobox", { name: "Search widgets" }).fill(name);
    const option = page
      .getByRole("dialog", { name: "Add a widget" })
      .getByRole("option")
      .first();
    await option.waitFor();
    await page.waitForTimeout(1000);
    const at = await page.evaluate(() => performance.now());
    await option.click();
    await page.waitForTimeout(2000);
    const press = await page.evaluate(
      (since) => window.__presses.find((entry) => entry.at >= since),
      at,
    );
    adds.push({ at, name, ms: press?.ms ?? 0 });
  }
}

const held = await page.evaluate(() => window.__held);
if (flags.dump) {
  writeFileSync(
    join(flags.out, "storage.json"),
    await page.evaluate(() => JSON.stringify({ ...localStorage })),
  );
}
if (flags.profile) {
  const { profile } = await cdp.send("Profiler.stop");
  writeFileSync(join(flags.out, "page.cpuprofile"), JSON.stringify(profile));
}
writeFileSync(
  join(flags.out, "held.json"),
  JSON.stringify({ seconds: Number(flags.seconds), consoleErrors, adds, held }),
);
await page.screenshot({ path: join(flags.out, "end.png") });
await browser.close();

const tasks = held.filter((entry) => entry.kind === "task");
const frames = held.filter((entry) => entry.kind === "frame");
const over = (list, ms) => list.filter((entry) => entry.ms >= ms).length;
console.log(
  `tasks >=50: ${tasks.length}, >=100: ${over(tasks, 100)}, longest ${Math.max(0, ...tasks.map((t) => t.ms))} ms; ` +
    `frames >=50: ${frames.length}, >=100: ${over(frames, 100)}, longest ${Math.max(0, ...frames.map((f) => f.ms))} ms; ` +
    `console errors: ${consoleErrors.length}`,
);
for (const add of adds) {
  const after = frames.filter((f) => f.at >= add.at && f.at < add.at + 2000);
  console.log(
    `add ${add.name}: ${add.ms} ms from the press to the next frame; ${after.length} frames >=50 in the next 2 s, longest ${Math.max(0, ...after.map((f) => f.ms))} ms`,
  );
}
if (adds.length > 0) {
  const sorted = adds.map((add) => add.ms).sort((a, b) => a - b);
  console.log(
    `adds: ${adds.length}, median ${sorted[sorted.length >> 1]} ms, longest ${sorted.at(-1)} ms`,
  );
}

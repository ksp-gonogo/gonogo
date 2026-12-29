#!/usr/bin/env node
/**
 * Open the app against a `replay.mjs` server for a fixed time and write down
 * every time the page's own thread was held for 50 ms or longer, with the
 * scripts the browser blames for each. With `--profile` it also records a CPU
 * profile, which costs enough to move the counts, so counts that are compared
 * come from runs without it.
 *
 *   node scripts/rig/replay-measure.mjs --url <app> --seconds <n> --out <dir> [--storage <file.json>] [--click <button>] [--profile] [--counts <n>] [--add <widget> [--adds <n>]] [--renders] [--headed]
 *
 * `--storage` is a JSON object of localStorage entries written before the app
 * loads, which is how a run chooses its layout, and `--click` presses one button
 * by its name once the app is up ("Add default layouts"). `--counts <n>` counts
 * every call of every function over the last `n` seconds, which is how many
 * times each component rendered. `--add <widgets>` then adds those widgets
 * (names separated by commas, taken in turn) to the layout through the Add
 * widget picker, `--adds` times in all (5 unless given), and prints how long
 * each press took to reach the next frame. `--renders` counts the components
 * React draws again in each commit and the widget each belongs to, and its
 * timings are not comparable with a run without it. A capture that lists
 * Uplinks opens the first-load dialog, which the run answers by skipping every
 * Uplink. Writes `held.json`, `end.png` and, with `--profile`,
 * `page.cpuprofile`, with `--counts`, `calls.json`, and with `--renders`,
 * `renders.json` into `--out`.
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
  "gonogo.tour.dashboard.seen.main": "1",
  "gonogo.tour.planning.seen.main": "1",
  ...(flags.storage ? JSON.parse(readFileSync(flags.storage, "utf8")) : {}),
};

const browser = await chromium.launch({
  channel: flags.channel ?? "chromium",
  headless: !flags.headed,
});
const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
});
if (flags.renders) {
  /*
   * React reports every commit to this hook in a production build too. A
   * component that ran in the commit carries the PerformedWork flag, and a
   * subtree React skipped keeps the child pointer of the tree before it, so
   * the walk visits only what was drawn again. Walking costs time of its own:
   * a run with this on counts components and its timings mean nothing.
   */
  await context.addInitScript(() => {
    const widgets = new Map();
    const names = new Map();
    const commits = [];
    window.__renders = { widgets, commits, names };
    const nameOf = (type) =>
      type?.displayName ??
      type?.name ??
      type?.render?.name ??
      type?.type?.name ??
      type?.type?.render?.name ??
      "(unnamed)";
    const COMPONENT_TAGS = new Set([0, 1, 11, 14, 15]);
    const PERFORMED_WORK = 1;
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers: new Map(),
      inject(renderer) {
        this.renderers.set(1, renderer);
        return 1;
      },
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      onScheduleFiberRoot() {},
      onCommitFiberRoot(_id, root) {
        const inCommit = new Map();
        let drawn = 0;
        const stack = [[root.current, "(outside a widget)"]];
        while (stack.length > 0) {
          const [fiber, above] = stack.pop();
          const named =
            fiber.memoizedProps?.item?.componentId ??
            fiber.memoizedProps?.componentId;
          const widget = typeof named === "string" ? named : above;
          const before = fiber.alternate;
          const ran =
            COMPONENT_TAGS.has(fiber.tag) &&
            (before === null || (fiber.flags & PERFORMED_WORK) !== 0);
          if (ran) {
            drawn += 1;
            inCommit.set(widget, (inCommit.get(widget) ?? 0) + 1);
            const name = nameOf(fiber.type);
            names.set(name, (names.get(name) ?? 0) + 1);
          }
          if (fiber.sibling) stack.push([fiber.sibling, above]);
          const skipped = before !== null && before.child === fiber.child;
          if (fiber.child && !skipped) stack.push([fiber.child, widget]);
        }
        for (const [widget, count] of inCommit) {
          const total = widgets.get(widget) ?? { commits: 0, components: 0 };
          total.commits += 1;
          total.components += count;
          widgets.set(widget, total);
        }
        commits.push({
          at: Math.round(performance.now()),
          components: drawn,
          widgets: [...inCommit],
        });
      },
    };
  });
}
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
/**
 * Answers the first-load choices when the capture announces Uplinks: every one
 * is skipped, because their client bundles are served by the game and a replay
 * has none to give.
 */
async function skipUplinks() {
  const choices = page.getByRole("dialog", { name: "Before you start" });
  const shown = await choices
    .waitFor({ timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  if (!shown) return;
  const skips = choices.getByRole("button", { name: "Skip" });
  const count = await skips.count();
  for (let index = 0; index < count; index += 1) {
    await skips.nth(index).click();
  }
  await choices.getByRole("button", { name: "Continue" }).click();
  console.log(`uplinks skipped: ${count}`);
}

await page.goto(flags.url);
await skipUplinks();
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
  await skipUplinks();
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
if (flags.renders) {
  const renders = await page.evaluate((sinceMs) => {
    const commits = window.__renders.commits.filter(
      (commit) => commit.at >= sinceMs,
    );
    const widgets = new Map();
    for (const commit of commits) {
      for (const [widget, count] of commit.widgets) {
        const total = widgets.get(widget) ?? { commits: 0, components: 0 };
        total.commits += 1;
        total.components += count;
        widgets.set(widget, total);
      }
    }
    const names = [...window.__renders.names]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 60);
    return { commits, widgets: [...widgets], names };
  }, 20_000);
  writeFileSync(join(flags.out, "renders.json"), JSON.stringify(renders));
  const drawn = renders.commits.reduce((sum, c) => sum + c.components, 0);
  console.log(
    `commits after 20 s: ${renders.commits.length}, components drawn again: ${drawn}`,
  );
  for (const [name, count] of renders.names.slice(0, 30)) {
    console.log(`${String(count).padStart(8)}  ${name}`);
  }
  for (const [widget, total] of renders.widgets
    .sort((a, b) => b[1].components - a[1].components)
    .slice(0, 25)) {
    console.log(
      `${String(total.components).padStart(8)} components in ${String(total.commits).padStart(5)} commits  ${widget}`,
    );
  }
}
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

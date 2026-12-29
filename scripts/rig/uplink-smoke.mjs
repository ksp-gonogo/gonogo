#!/usr/bin/env node
/**
 * Smoke test for one Uplink: puts each widget the Uplink registers on a fresh
 * screen and says whether it loaded, had no data, or errored.
 *
 *   node scripts/rig/uplink-smoke.mjs <uplink-id> <host> [--app <url>] [--out <dir>] [--widgets <id,id>] [--settle <s>]
 *   node scripts/rig/uplink-smoke.mjs <uplink-id> --replay <fixture.jsonl> [--app <url>] [--out <dir>]
 *
 * `<host>` is the game's Sitrep stream: `192.0.2.20`, `192.0.2.20:8090` or
 * `ws://192.0.2.20:8090`. `--app` is a production build of the app (`vite
 * preview`, default http://localhost:5273/); the Uplink loader exists only in a
 * build, never under `vite dev`.
 *
 * `--replay` serves a wire recording from tests/fixtures/wire in place of a
 * game (the replay server of tests/playwright, started and stopped here), so a
 * run needs no game. An Uplink then shows data only if the recording carries its
 * Topics, so a widget on an empty recording reads "no data".
 *
 * The widget list is read from the app's own registry after the Uplink has
 * loaded: every widget whose owner is the Uplink. Each widget gets a fresh
 * browser context with a one-widget dashboard in every scene (SpaceCenter,
 * Editor, Flight, TrackingStation), so the run needs no particular game scene.
 * The loader is asked for the Uplink by id and its consent is seeded.
 *
 * One line per widget on stdout, a screenshot per widget and `summary.json` in
 * `<out>/<uplink-id>/`. Exit status is 0 when every widget loaded, 1 otherwise.
 *
 *   loaded    the widget rendered figures
 *   no data   it rendered, but only a placeholder (no host, awaiting a signal, a lock, dashes)
 *   error     it crashed, never mounted, or threw to the console
 */
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import WebSocket from "ws";

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const VIEWPORT = { width: 1600, height: 1000 };
const SCENES = ["SpaceCenter", "Editor", "Flight", "TrackingStation"];

/** Console noise of the test harness itself, never of the widget under test. */
const IGNORED_CONSOLE =
  /favicon|peerjs|\bICE\b|ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|axiom|analytics|\/ice-config|\/bootstrap-config|\/analytics-config|\/relay/i;

/** What a tile says when it has nothing to draw. */
const PLACEHOLDER =
  /no telemetry host|awaiting|waiting for|no data|no signal|not available|unavailable|not installed|no link|requires|\byet\b|not reported|nothing to show/i;

function parseCli(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) flags[argv[i].slice(2)] = argv[++i];
    else positional.push(argv[i]);
  }
  return { positional, flags };
}

/** `host`, `host:port` or `ws(s)://host:port` as the host and port the app's Sitrep setting takes. */
export function parseHost(text) {
  const bare = text.replace(/^(wss?|https?):\/\//, "").replace(/\/.*$/, "");
  const [host, port] = bare.split(":");
  return { host, port: Number(port ?? 8090) };
}

async function startReplay(fixture, port) {
  /* The server imports a .mts command table, so it runs with the app's tsx loader, in one process so that stopping it stops the server. */
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      join(REPO_ROOT, "tests/playwright/wire-replay-server.mjs"),
    ],
    {
      cwd: join(REPO_ROOT, "packages/app"),
      env: { ...process.env, WIRE_REPLAY_PORT: String(port) },
      stdio: "ignore",
    },
  );
  const base = `http://localhost:${port}`;
  if (
    await fetch(`${base}/health`).then(
      (r) => r.ok,
      () => false,
    )
  ) {
    child.kill();
    throw new Error(
      `something already answers on replay port ${port}; pass --replay-port`,
    );
  }
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) break;
    } catch {
      /* not listening yet */
    }
    if (i > 100) {
      child.kill();
      throw new Error("the replay server did not start");
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const post = async (path, body) =>
    (
      await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    ).json();
  const loaded = await post("/replay/load", { fixture });
  if (loaded.error) throw new Error(`replay load: ${loaded.error}`);
  await post("/replay/advance", { toMs: loaded.durationMs });
  return { stop: () => child.kill() };
}

/** The host's roster (`system.uplinks`) as one standing subscription reads it. */
function readRoster(url, timeoutMs) {
  return new Promise((resolveRoster, reject) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error(`no system.uplinks frame from ${url}`));
    }, timeoutMs);
    socket.once("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`${url}: ${e.message}`));
    });
    socket.once("open", () =>
      socket.send(
        JSON.stringify({ type: "subscribe", topic: "system.uplinks" }),
      ),
    );
    socket.on("message", (data) => {
      let frame;
      try {
        frame = JSON.parse(String(data));
      } catch {
        return;
      }
      if (frame.type === "stream-data" && frame.topic === "system.uplinks") {
        clearTimeout(timer);
        socket.close();
        resolveRoster(frame.payload?.uplinks ?? []);
      }
    });
  });
}

/** Every id@version the app's own registry index lists, for an Uplink that ships inside the app. */
async function bundledConsent(appUrl) {
  try {
    const res = await fetch(new URL("/uplinks/registry.local.json", appUrl));
    if (!res.ok) return [];
    const index = await res.json();
    return index.uplinks.flatMap((u) =>
      u.versions.map((v) => `${u.id}@${v.version}`),
    );
  } catch {
    return [];
  }
}

function dashboardOf(componentId, size) {
  const i = `smoke-${componentId}`;
  return JSON.stringify({
    items: [{ i, componentId }],
    layout: [{ i, x: 0, y: 0, ...size, moved: false, static: false }],
  });
}

async function newScreen(browser, { host, port, consent, dashboard }) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  await context.addInitScript(
    ({ sitrep, consent, dashboard, scenes }) => {
      try {
        localStorage.setItem("gonogo.datasource.sitrep", sitrep);
        localStorage.setItem("gonogo.uplinkHubWizard.firstRunSeen", "1");
        localStorage.setItem("gonogo.tour.dashboard.seen.main", "1");
        localStorage.setItem("gonogo.tour.planning.seen.main", "1");
        localStorage.setItem("gonogo.analytics.consent", "disabled");
        localStorage.setItem("gonogo.uplinkConsent", JSON.stringify(consent));
        if (dashboard) {
          localStorage.setItem("gonogo:dashboard:main", dashboard);
          for (const s of scenes)
            localStorage.setItem(`gonogo:dashboard:main:${s}`, dashboard);
        }
      } catch {
        /* storage refused: the seed does not apply and the run reports it */
      }
    },
    {
      sitrep: JSON.stringify({ host, port }),
      consent,
      dashboard,
      scenes: SCENES,
    },
  );
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(`uncaught: ${e.message}`));
  page.on("console", (msg) => {
    if (process.env.SMOKE_VERBOSE)
      console.error(`[${msg.type()}] ${msg.text()}`);
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (!IGNORED_CONSOLE.test(text)) problems.push(text);
  });
  return { context, page, problems };
}

/**
 * Answers the first-run "Before you start" dialog with Load on every Uplink and
 * Continue. Consent is remembered per Uplink version as the manifest names it,
 * which the roster does not always carry, so the seeded grant can miss and the
 * dialog stands over the screen.
 */
async function answerConsentDialog(page) {
  const dialog = page.getByRole("dialog", { name: /before you start/i });
  try {
    await dialog.waitFor({ state: "visible", timeout: 4_000 });
  } catch {
    return;
  }
  const loads = dialog.getByRole("button", { name: "Load", exact: true });
  for (let n = await loads.count(); n > 0; n--) {
    await loads.first().click();
  }
  await dialog.getByRole("button", { name: "Continue" }).click();
}

/**
 * The widgets `uplinkId` registered, read from the app's registry once the
 * loader is done: those it owns, those whose id it prefixes, and any id absent
 * from `baseline`, the registry of a boot that loaded no Uplink.
 */
async function listWidgets(page, uplinkId, baseline, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await page.evaluate(
      async ({ id, baseline }) => {
        const { getComponents } = await import("@ksp-gonogo/core");
        return getComponents()
          .filter(
            (c) =>
              c.owner?.id === id ||
              c.id.startsWith(`${id}-`) ||
              !baseline.includes(c.id),
          )
          .map((c) => ({
            id: c.id,
            name: c.name,
            size: c.defaultSize ?? { w: 6, h: 5 },
          }));
      },
      { id: uplinkId, baseline },
    );
    if (found.length > 0) return found;
    await page.waitForTimeout(500);
  }
  return [];
}

/** Which Uplinks own a registered widget, for the message when the one asked for has none. */
async function ownersRegistered(page) {
  return await page.evaluate(async () => {
    const { getComponents } = await import("@ksp-gonogo/core");
    return [...new Set(getComponents().map((c) => c.owner?.id ?? "(none)"))];
  });
}

async function readTile(page, i) {
  const tile = page.locator(`[data-i="${i}"]`);
  if ((await tile.count()) === 0) return null;
  return {
    locator: tile,
    crashed: await tile
      .locator('[role="alert"]')
      .filter({ hasText: /crashed/i })
      .allInnerTexts(),
    text: (await tile.innerText()).replace(/\s+/g, " ").trim(),
  };
}

/** The verdict for one widget's tile: the first of crash, harness problem, placeholder, then loaded. */
function judge(tile, problems, widget) {
  if (tile === null) {
    return {
      verdict: "error",
      detail: problems[0] ?? "the widget never mounted on the screen",
    };
  }
  if (tile.crashed.length > 0) {
    return { verdict: "error", detail: tile.crashed[0] };
  }
  if (problems.length > 0) {
    return { verdict: "error", detail: problems[0] };
  }
  const detail = tile.text.slice(0, 120);
  if (!hasFigures(tile.text, widget.name))
    return { verdict: "no data", detail };
  return { verdict: "loaded", detail };
}

/** Whether a tile's text carries a figure rather than only its title and a placeholder. */
export function hasFigures(text, title) {
  const body = text.replace(title, "").trim();
  if (PLACEHOLDER.test(body)) return false;
  return /\d/.test(body) || /[A-Za-z]{3,}/.test(body);
}

async function smokeWidget(browser, widget, ctx) {
  const { context, page, problems } = await newScreen(browser, {
    ...ctx,
    dashboard: dashboardOf(widget.id, widget.size),
  });
  const i = `smoke-${widget.id}`;
  const shot = join(ctx.outDir, `${widget.id}.png`);
  let tile = null;
  const deadline = Date.now() + ctx.settleMs;
  try {
    await page.goto(`${ctx.appUrl}?uplinkLoaderIds=${ctx.uplinkId}`, {
      waitUntil: "load",
    });
    await answerConsentDialog(page);
    while (Date.now() < deadline) {
      tile = await readTile(page, i);
      if (tile && tile.crashed.length > 0) break;
      if (tile && hasFigures(tile.text, widget.name)) break;
      await page.waitForTimeout(500);
    }
    await page.screenshot({ path: shot });
    if (tile) {
      tile = await readTile(page, i);
      await tile.locator.screenshot({
        path: join(ctx.outDir, `${widget.id}.tile.png`),
      });
    }
  } catch (e) {
    problems.push(`harness: ${e.message}`);
  }

  const { verdict, detail } = judge(tile, problems, widget);
  await context.close();
  return {
    widget: widget.id,
    name: widget.name,
    verdict,
    detail,
    consoleErrors: problems,
    screenshot: shot,
  };
}

async function main() {
  const { positional, flags } = parseCli(process.argv.slice(2));
  const [uplinkId, hostArg] = positional;
  if (!uplinkId || (!hostArg && !flags.replay)) {
    console.error(
      "usage: uplink-smoke.mjs <uplink-id> <host> [--app url] [--out dir] [--widgets a,b] [--settle s]\n" +
        "       uplink-smoke.mjs <uplink-id> --replay <fixture.jsonl> [--app url] [--out dir]",
    );
    process.exit(2);
  }
  const appUrl = flags.app ?? "http://localhost:5273/";
  const outDir = resolve(flags.out ?? ".renders/smoke/runs", uplinkId);
  await mkdir(outDir, { recursive: true });

  let replay = null;
  let target;
  if (flags.replay) {
    const port = Number(flags["replay-port"] ?? 18098);
    replay = await startReplay(flags.replay, port);
    target = { host: "localhost", port };
  } else {
    target = parseHost(hostArg);
  }

  let browser = null;
  const results = [];
  let fatal = null;
  try {
    const roster = await readRoster(
      `ws://${target.host}:${target.port}`,
      15_000,
    );
    const entry = roster.find((u) => u.id === uplinkId);
    if (!entry) {
      throw new Error(
        `${uplinkId} is not in the host's roster (installed: ${roster.map((u) => u.id).join(", ")})`,
      );
    }
    const consent = [
      ...new Set([
        `${entry.id}@${entry.version}`,
        ...(await bundledConsent(appUrl)),
      ]),
    ];
    const ctx = {
      ...target,
      consent,
      appUrl,
      outDir,
      uplinkId,
      settleMs: Number(flags.settle ?? 10) * 1000,
    };
    console.log(
      `${uplinkId} ${entry.version}: roster available=${entry.available}${entry.reason ? ` (${entry.reason})` : ""}`,
    );

    browser = await chromium.launch();
    const bare = await newScreen(browser, { ...ctx, dashboard: null });
    await bare.page.goto(`${appUrl}?uplinkLoaderIds=`, { waitUntil: "load" });
    const baseline = await bare.page.evaluate(async () => {
      const { getComponents } = await import("@ksp-gonogo/core");
      return getComponents().map((c) => c.id);
    });
    await bare.context.close();
    const probe = await newScreen(browser, { ...ctx, dashboard: null });
    await probe.page.goto(`${appUrl}?uplinkLoaderIds=${uplinkId}`, {
      waitUntil: "load",
    });
    await answerConsentDialog(probe.page);
    let widgets = await listWidgets(probe.page, uplinkId, baseline, 45_000);
    const owners = await ownersRegistered(probe.page);
    await probe.page.screenshot({ path: join(outDir, "_boot.png") });
    const bootProblems = probe.problems;
    await probe.context.close();
    if (flags.widgets) {
      const wanted = new Set(flags.widgets.split(","));
      widgets = widgets.filter((w) => wanted.has(w.id));
    }
    if (widgets.length === 0) {
      throw new Error(
        `${uplinkId} registered no widgets within 45 s of boot (owners with widgets: ${owners.join(", ")})${bootProblems.length ? `; ${bootProblems[0]}` : ""}`,
      );
    }
    for (const widget of widgets) {
      const result = await smokeWidget(browser, widget, ctx);
      results.push(result);
      console.log(
        `${result.verdict.padEnd(8)} ${result.widget} (${result.name})${result.detail ? `: ${result.detail}` : ""}`,
      );
    }
  } catch (e) {
    fatal = e.message;
    console.log(`error    ${uplinkId}: ${fatal}`);
  } finally {
    await browser?.close();
    replay?.stop();
  }

  const counts = { loaded: 0, "no data": 0, error: 0 };
  for (const r of results) counts[r.verdict] += 1;
  const summary = { uplink: uplinkId, appUrl, fatal, counts, results };
  await writeFile(
    join(outDir, "summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  console.log(
    `${uplinkId}: ${counts.loaded} loaded, ${counts["no data"]} no data, ${counts.error} error${fatal ? " (run failed)" : ""}; ${join(outDir, "summary.json")}`,
  );
  process.exit(fatal || counts.error > 0 || counts["no data"] > 0 ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();

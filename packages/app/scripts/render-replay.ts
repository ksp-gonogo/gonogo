#!/usr/bin/env tsx
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, type Plugin } from "esbuild";
import { chromium, type Frame, type Page } from "playwright";
import { makeTempDir } from "../../../scripts/temp-dir.mjs";

/* Renders Replay as a mode on a hosting screen and a station, into .renders/replay-mode: stills, or with RENDER_SET=video a recording of one replay started, played and scrubbed. */

const HERE = dirname(fileURLToPath(import.meta.url));
const ENTRY = join(HERE, "probe", "replay-probe-entry.tsx");
const HTML = join(HERE, "probe", "replay-probe.html");
const TOKENS = resolve(HERE, "../../theme/src/tokens.css");
const OUT = resolve(
  HERE,
  "../../../.renders",
  process.env.RENDER_OUT ?? "replay-mode",
);

/*
 * For the three-mode pictures only: Ground Track's zoom limit raised from 20
 * to 200 times in the built page, which is the limit the design-mode work
 * uses. At 20 a flight a few kilometres long is a few pixels. The source file
 * is not changed.
 */
const deepZoom: Plugin = {
  name: "ground-track-deep-zoom",
  setup(b) {
    b.onLoad({ filter: /GroundTrack\/camera\.ts$/ }, async (args) => {
      const source = await readFile(args.path, "utf8");
      const raised = source.replace(
        "const ZOOM_MAX_FACTOR = 20;",
        "const ZOOM_MAX_FACTOR = 200;",
      );
      if (raised === source) throw new Error("zoom limit not found");
      return { contents: raised, loader: "ts" };
    });
  },
};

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
    plugins: process.env.RENDER_SET?.startsWith("modes") ? [deepZoom] : [],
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
      '<script type="module" src="./replay-probe-entry.bundle.js"></script>',
      () => `<script type="module">${js}</script>`,
    );
  const file = join(
    makeTempDir("gonogo-probe-"),
    `replay-probe-${process.pid}.html`,
  );
  await writeFile(file, html, "utf8");
  return file;
}

const desktop = { w: 1440, h: 780 };

interface Shot {
  caption: string;
  scene: Record<string, unknown>;
  /** What the operator does after the scene stands, before the picture. */
  operate?: (p: Page) => Promise<void>;
}

/** Opens the Flight history window with the launcher's own button, as an operator does. */
const openFlights = async (p: Page | Frame) => {
  await p.getByRole("button", { name: "Flight history" }).click();
  await p.getByRole("button", { name: /^Replay / }).waitFor();
};

const SHOTS: Record<string, Shot> = {
  "01-main-live-flights": {
    caption:
      "Before a replay: the hosting screen in Live, showing the live craft about Kerbin, with the Flight history window open over the dashboard on the one recording it keeps. Replay is pressed there.",
    scene: { screen: "main", size: desktop, flights: true },
    operate: openFlights,
  },
  "02-main-replay-start": {
    caption:
      "Replay entered on the hosting screen, five seconds into the recording: the Timeline runs the recording's own length and every tile shows the recorded craft, which begins on the ground at Kerbin.",
    scene: { screen: "main", size: desktop, replay: true, at: 5 },
  },
  "03-main-replay-later": {
    caption:
      "The same replay two minutes in: the recorded craft in its low pass over the Mun.",
    scene: { screen: "main", size: desktop, replay: true, at: 120 },
  },
  "04-station-replay": {
    caption:
      "A station in the same replay at the same moment as picture 03. Its Timeline carries the Sync timeline switch.",
    scene: { screen: "station", size: desktop, replay: true, at: 120 },
  },
  "05-station-replay-unsynced": {
    caption:
      "The same station with Sync timeline off, dragged back to the start on its own.",
    scene: { screen: "station", size: desktop, replay: true, at: 120 },
    operate: async (p) => {
      await p.getByText("Sync timeline").click();
      await scrub(p, 3050);
    },
  },
  "06-station-flights": {
    caption:
      "A station's Flight history window in Live: Replay is offered there as on the hosting screen.",
    scene: { screen: "station", size: desktop, flights: true },
    operate: openFlights,
  },
  "07-main-replay-descent": {
    caption:
      "A replay of a different recording, a fall to a crash on the Mun, late in the descent: this recording holds a landing prediction, and Landing draws its plots from it.",
    scene: {
      screen: "main",
      size: desktop,
      replay: true,
      recording: "crashfall",
      at: 250,
    },
  },
};

/** Drags the Timeline to `ut`, as an operator's hand on the slider does. */
const scrub = (target: Page | Frame, ut: number) =>
  target.getByRole("slider", { name: "Timeline" }).evaluate((el, value) => {
    const input = el as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    set?.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, ut);

/** Turns on Ground Track's Follow, which keeps the craft centred and close, so a short pass fills the map. */
const zoomOnCraft = async (p: Page | Frame) => {
  await p.evaluate(() =>
    (window as unknown as { __press: (w: string, a: string) => void }).__press(
      "ground-track",
      "toggle-follow",
    ),
  );
  await p.waitForTimeout(600);
};

const HEADER_SHOTS: Record<string, Shot> = {
  "h1-station-header-before": {
    caption:
      "Before: a station in a replay with its header outside the mode's values, as the station screen had it at 3476efb96d. The tiles show the recorded craft over the Mun; the header still names the live craft about Kerbin.",
    scene: {
      screen: "station",
      size: desktop,
      replay: true,
      at: 120,
      header: "out",
    },
  },
  "h2-station-header-after": {
    caption:
      "After: the same moment with the header inside the mode's values, as the station screen now has it. The header names the recorded craft.",
    scene: {
      screen: "station",
      size: desktop,
      replay: true,
      at: 120,
      header: "in",
    },
  },
};

const hoverReplay = async (p: Page | Frame) => {
  await openFlights(p);
  await p.getByRole("button", { name: /^Replay / }).hover();
};

/** The same two moments on a main screen and a station, once with Replay in the mode's green and once in its old purple. */
const COLOUR_SHOTS: Record<string, Shot> = Object.fromEntries(
  (
    [
      ["A", "green", false],
      ["B", "purple", true],
    ] as const
  ).flatMap(([option, colour, purple]) =>
    (["main", "station"] as const).flatMap((screen) => [
      [
        `${option}1-${screen}-start-${colour}`,
        {
          caption: `Option ${option}, ${colour}: the ${screen === "main" ? "main screen" : "station"} about to start a replay, with the pointer on the Replay control in the Flight history window.`,
          scene: { screen, size: desktop, flights: true, purple },
          operate: hoverReplay,
        },
      ],
      [
        `${option}2-${screen}-mid-replay-${colour}`,
        {
          caption: `Option ${option}, ${colour}: the ${screen === "main" ? "main screen" : "station"} two minutes into the replay. The rule along the Timeline, the slider and its thumb take the colour.`,
          scene: { screen, size: desktop, replay: true, at: 120, purple },
        },
      ],
    ]),
  ),
);

/*
 * One flight in three modes: a scripted craft flown due south from the pad,
 * up and down into the sea. The predicted flight of the same craft is made
 * outside this branch and read from PREDICTED, a file of recorded frames with
 * the launch time it was made for; without it the set has no prediction.
 */
const PREDICTED = process.env.PREDICTED;
const predicted = PREDICTED
  ? (JSON.parse(readFileSync(PREDICTED, "utf8")) as {
      frames: string[];
      baseUt: number;
    })
  : undefined;
const SPLASH = resolve(
  HERE,
  "../../components/src/FlightPlan/__fixtures__/rig/design-splash-flight.replay.json",
);
/*
 * A predicted flight holds the craft's Topics only. A mode answers for the
 * whole dashboard, so the bodies the flight is over are added from the
 * recording, stamped at the prediction's first moment.
 */
if (predicted) {
  const world = (
    JSON.parse(readFileSync(SPLASH, "utf8")) as { frames: string[] }
  ).frames
    .map(
      (raw) =>
        JSON.parse(raw) as {
          type: string;
          topic: string;
          meta: { validAt: number; deliveredAt?: number };
        },
    )
    .filter(
      (m) => m.type === "stream-data" && m.topic === "trackingStation.bodies",
    )
    .pop();
  if (world) {
    world.meta = {
      ...world.meta,
      validAt: predicted.baseUt,
      deliveredAt: predicted.baseUt,
    };
    predicted.frames = [JSON.stringify(world), ...predicted.frames];
  }
}

/** Seconds from the recording's first frame to the launch. */
function launchOffset(): number {
  const frames = (
    JSON.parse(readFileSync(SPLASH, "utf8")) as { frames: string[] }
  ).frames.map(
    (raw) => (JSON.parse(raw) as { meta?: { validAt?: number } }).meta?.validAt,
  );
  const first = Math.min(...frames.filter((ut) => typeof ut === "number"));
  return (predicted?.baseUt ?? first) - first;
}
const MODES_AT = Number(process.env.MODES_AT ?? 100);
const tile = { w: 860, h: 700 };
const modeScene = (mode: "live" | "replay" | "predicted", at: number) => {
  const base = {
    bodies: pathToFileURL(resolve(HERE, "../public/bodies")).href,
    screen: "main",
    size: tile,
    track: true,
    trackOnly: true,
    recording: "splash",
  };
  if (mode === "live") return { ...base, liveFed: launchOffset() + at };
  if (mode === "replay")
    return { ...base, replay: true, at: launchOffset() + at };
  return {
    ...base,
    at,
    predicted: predicted && {
      frames: predicted.frames,
      launchUt: predicted.baseUt,
    },
  };
};
/*
 * Ground Track goes back to the whole-world view whenever its map changes
 * size, and the row of tags above the map is half a pixel taller with three
 * tags than with one. So a camera set by hand is lost as the craft lifts off.
 * The row is held at one height here so the recording keeps its camera.
 */
const holdTagRow = async (p: Page | Frame) => {
  await p.evaluate(`(() => {
    const body = [...document.querySelectorAll("div, span")].find(
      (e) => e.childElementCount === 0 && e.textContent === "Kerbin",
    );
    let row = body;
    while (row && row.getBoundingClientRect().width < 700) row = row.parentElement;
    if (row) { row.style.height = "22px"; row.style.overflow = "hidden"; }
  })()`);
  await p.waitForTimeout(300);
};

/** Centres the map on the craft with Follow, then zooms in on it. */
const closeOnCraft = async (p: Page | Frame) => {
  await zoomOnCraft(p);
  for (let i = 0; i < Number(process.env.MODES_ZOOM ?? 11); i++) {
    await p.evaluate(() =>
      (
        window as unknown as { __press: (w: string, a: string) => void }
      ).__press("ground-track", "zoom-in"),
    );
    await p.waitForTimeout(80);
  }
  await p.waitForTimeout(500);
};

const MODE_SHOTS: Record<string, Shot> = {
  "m1-live": {
    caption: `Live: the recorded flight fed to the screen as the live game, ${MODES_AT} seconds after launch.`,
    scene: modeScene("live", MODES_AT),
    operate: closeOnCraft,
  },
  "m2-replay": {
    caption: `Replay: the same recording in the replay mode, at the same moment.`,
    scene: modeScene("replay", MODES_AT),
    operate: closeOnCraft,
  },
  ...(predicted
    ? {
        "m3-prediction": {
          caption: `Prediction: the predicted flight of the same craft, answered through a mode, at the same moment.`,
          scene: modeScene("predicted", MODES_AT),
          operate: closeOnCraft,
        },
      }
    : {}),
};

/** The Timeline in a mode that declares a colour and in one that declares none. */
const TONE_SHOTS: Record<string, Shot> = {
  "k1-replay": {
    caption:
      "A station in Replay: the rule, the Timeline's slider and the pane's arrow in the colour Replay declares.",
    scene: { screen: "station", size: desktop, replay: true, at: 120 },
  },
  ...(predicted
    ? {
        "k2-no-colour": {
          caption:
            "A station in a mode that declares no colour: the same pieces in the default.",
          scene: {
            ...modeScene("predicted", 60),
            screen: "station",
            size: desktop,
            trackOnly: false,
          },
        },
      }
    : {}),
};

const BUTTON_SHOTS: Record<string, Shot> = {
  "b1-replay-button": {
    caption:
      "The Replay control in the Flight history window with the pointer on it: it takes replay's green, the colour of the mode's rule and Timeline.",
    scene: { screen: "main", size: desktop, flights: true },
    operate: async (p) => {
      await openFlights(p);
      await (p as Page).getByRole("button", { name: /^Replay / }).hover();
    },
  },
};

const TRACK_SHOTS: Record<string, Shot> = {
  "t1-live": {
    caption:
      "Ground Track in Live, for comparison: the live craft about Kerbin, with its reckoned orbit ahead as a dashed line. The probe's live craft has only just been heard, so it has no trail behind it yet.",
    scene: { screen: "main", size: desktop, track: true },
  },
  "t2-replay-early-in-pass": {
    caption:
      "Ground Track in a replay, early in the low pass over the Mun. The recording's whole path over the Mun comes from one range read: the part flown by this moment at full strength, the part still ahead as the same line, dimmer and thinner. The dashed line is the orbit reckoned from this moment, as in Live.",
    scene: {
      screen: "main",
      size: desktop,
      replay: true,
      at: 105,
      track: true,
    },
    operate: zoomOnCraft,
  },
  "t3-replay-late-in-pass": {
    caption:
      "The same replay 40 seconds on: more of the path is at full strength and less is ahead.",
    scene: {
      screen: "main",
      size: desktop,
      replay: true,
      at: 145,
      track: true,
    },
    operate: zoomOnCraft,
  },
};

const start = (target: Page | Frame, scene: object) =>
  target.evaluate(async (s) => {
    await (
      window as unknown as { __renderReplay: (x: unknown) => Promise<void> }
    ).__renderReplay(s);
  }, scene);

/** Records the hosting screen above a station through one replay: started, played, scrubbed from the station, and left. */
async function video(file: string): Promise<void> {
  const dir = join(OUT, "video");
  mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch();
  const size = { width: 1312, height: 1512 };
  const context = await browser.newContext({
    viewport: size,
    recordVideo: { dir, size },
  });
  const p = await context.newPage();
  p.on("pageerror", (e) => console.error("page error:", e.message));
  await p.goto(pathToFileURL(file).href);
  await p.waitForFunction(() => "__renderReplay" in window);
  const began = Date.now();
  const stamps: string[] = [];
  const say = async (text: string, hold: number) => {
    const t = Math.round((Date.now() - began) / 1000);
    stamps.push(
      `${String(Math.floor(t / 60))}:${String(t % 60).padStart(2, "0")} ${text}`,
    );
    await p.evaluate((words) => {
      const el = document.getElementById("caption");
      if (el) el.textContent = words;
    }, text);
    await p.waitForTimeout(hold);
  };
  await start(p, { screen: "both", size: { w: 1280, h: 710 } });
  const frameOf = (kind: string) => {
    const f = p.frames().find((x) => x.url().endsWith(`#${kind}`));
    if (!f) throw new Error(`no ${kind} frame`);
    return f;
  };
  const host = frameOf("main");
  const station = frameOf("station");
  for (const f of [host, station]) {
    await f.waitForFunction(() => "__renderReplay" in window);
  }
  const scene = { size: { w: 1280, h: 710 }, link: true };
  await start(station, { ...scene, screen: "station" });
  await start(host, { ...scene, screen: "main", flights: true });

  await say(
    "Live on both screens: a craft about Kerbin. The main screen keeps one recorded flight",
    4500,
  );
  await openFlights(host);
  await host.getByRole("button", { name: /^Replay / }).hover();
  await say(
    "Main screen: the Flight history window, and Replay on the flight",
    3000,
  );
  await host.getByRole("button", { name: /^Replay / }).click();
  await p.keyboard.press("Escape");
  await say(
    "Replay is a mode the mod holds: both screens show the recording from its start",
    4500,
  );
  await scrub(host, 3150);
  await say(
    "Main screen: scrub to the low pass over the Mun. The station follows",
    5000,
  );
  await host.getByLabel("Playback rate").selectOption("5");
  await host.getByRole("button", { name: /^Play / }).click();
  await say("Main screen: play at 5x. Both screens move together", 7000);
  await station.getByRole("button", { name: /^Pause / }).click();
  await say("Station: pause. It pauses for everyone", 3500);
  await scrub(station, 3140);
  await say("Station: scrub back. The main screen follows", 4500);
  await station.getByText("Sync timeline").click();
  await scrub(station, 3060);
  await say(
    "Station: Sync timeline off, then scrub to the start. Only the station moves",
    5500,
  );
  await station.getByText("Sync timeline").click();
  await say("Station: Sync timeline on again. Back to the shared moment", 4000);
  await station.getByRole("button", { name: /^Exit replay/ }).click();
  await say("Station: leave the replay. Both screens are back in Live", 4500);
  await context.close();
  await browser.close();
  writeFileSync(join(dir, "timestamps.txt"), `${stamps.join("\n")}\n`);
  console.log(`recorded to ${dir}`);
}

/** Records Ground Track through the Mun pass of a replay: the range it draws, and the split moving along it as the Timeline plays and is dragged. */
/**
 * Records the flight in each of the three modes, one page each, from just
 * after launch to the sea at five times real time. Each page carries its own
 * label, and the moment its flight starts moving is written beside the
 * recordings so they can be lined up.
 */
async function modesVideo(file: string): Promise<void> {
  const dir = join(OUT, "video");
  mkdirSync(dir, { recursive: true });
  const size = { width: tile.w, height: tile.h };
  const starts: Record<string, number> = {};
  const labels = {
    live: "Live: the flight as it happened, fed as the live game",
    replay: "Replay: the recording of that flight",
    predicted: "Prediction: the model's flight of the same craft",
  } as const;
  for (const mode of ["live", "replay", "predicted"] as const) {
    if (mode === "predicted" && !predicted) continue;
    const browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: size,
      recordVideo: { dir: join(dir, mode), size },
    });
    const opened = Date.now();
    const p = await context.newPage();
    p.on("pageerror", (e) => console.error(`${mode} page error:`, e.message));
    await p.goto(pathToFileURL(file).href);
    await p.waitForFunction(() => "__renderReplay" in window);
    const scene = modeScene(mode, 2);
    await start(p, mode === "live" ? { ...scene, liveRate: 5 } : scene);
    await holdTagRow(p);
    await closeOnCraft(p);
    // A drag takes the map out of Follow and leaves it where it is put: the pad near the top, so the flight south of it stays in view on a camera that does not move.
    await p.mouse.move(430, 400);
    await p.mouse.down();
    await p.mouse.move(430, 300, { steps: 6 });
    await p.mouse.move(430, 215, { steps: 6 });
    await p.mouse.up();
    await p.mouse.move(5, 5);
    await p.evaluate((words) => {
      const el = document.createElement("div");
      el.style.cssText =
        "position:fixed;left:24px;top:590px;z-index:9999;padding:8px 12px;font:17px/1.3 var(--font-family-mono);color:var(--color-text-primary);background:var(--color-surface-raised);border:1px solid var(--color-border-strong);border-radius:6px";
      el.textContent = words;
      document.body.appendChild(el);
    }, labels[mode]);
    await p.waitForTimeout(2500);
    if (mode === "live") {
      await p.evaluate(() =>
        (window as unknown as { __feedOn: () => void }).__feedOn(),
      );
    } else {
      await p.getByLabel("Playback rate").selectOption("5");
      await p.getByRole("button", { name: /^Play / }).click();
    }
    starts[mode] = (Date.now() - opened) / 1000;
    await p.waitForTimeout(32000);
    await context.close();
    await browser.close();
  }
  writeFileSync(join(dir, "starts.json"), JSON.stringify(starts, null, 2));
  console.log(`recorded to ${dir}`);
}

async function trackVideo(file: string): Promise<void> {
  const dir = join(OUT, "video");
  mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch();
  const size = { width: desktop.w, height: desktop.h };
  const context = await browser.newContext({
    viewport: size,
    recordVideo: { dir, size },
  });
  const p = await context.newPage();
  p.on("pageerror", (e) => console.error("page error:", e.message));
  await p.goto(pathToFileURL(file).href);
  await p.waitForFunction(() => "__renderReplay" in window);
  const say = async (text: string, hold: number) => {
    await p.evaluate((words) => {
      let el = document.getElementById("probe-caption");
      if (!el) {
        el = document.createElement("div");
        el.id = "probe-caption";
        el.style.cssText =
          "position:fixed;left:32px;bottom:110px;z-index:9999;max-width:900px;padding:12px 16px;font:20px/1.3 var(--font-family-mono);color:var(--color-text-primary);background:var(--color-surface-raised);border:1px solid var(--color-border-strong);border-radius:6px";
        document.body.appendChild(el);
      }
      el.textContent = words;
    }, text);
    await p.waitForTimeout(hold);
  };
  await start(p, {
    screen: "main",
    size: desktop,
    replay: true,
    at: 98,
    track: true,
  });
  await zoomOnCraft(p);
  await say(
    "A replay, at the start of the low pass over the Mun. Ground Track reads the whole recorded path in one range read",
    5000,
  );
  await say(
    "Flown by this moment: the line at full strength. Still ahead: the same line, thinner and dimmer. Dashed amber: the orbit reckoned from this moment",
    6000,
  );
  await p.getByLabel("Playback rate").selectOption("5");
  await p.getByRole("button", { name: /^Play / }).click();
  await say(
    "Playing at 5x: the split moves along the path with the craft",
    9000,
  );
  await scrub(p, 3160);
  await say(
    "Dragged back: the part ahead grows again. Nothing is redrawn from samples as they pass",
    5000,
  );
  await scrub(p, 3195);
  await say("Dragged to the end: the whole pass is at full strength", 4500);
  await context.close();
  await browser.close();
  console.log(`recorded to ${dir}`);
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const file = await page();
  if (process.env.RENDER_SET === "modes-video") {
    await modesVideo(file);
    return;
  }
  if (process.env.RENDER_SET === "track-video") {
    await trackVideo(file);
    return;
  }
  if (process.env.RENDER_SET === "video") {
    await video(file);
    return;
  }
  const browser = await chromium.launch();
  const report: Record<string, { caption: string; text: string }> = {};
  const shots =
    process.env.RENDER_SET === "track"
      ? TRACK_SHOTS
      : process.env.RENDER_SET === "modes"
        ? MODE_SHOTS
        : process.env.RENDER_SET === "tone"
          ? TONE_SHOTS
          : process.env.RENDER_SET === "colour"
            ? COLOUR_SHOTS
            : process.env.RENDER_SET === "button"
              ? BUTTON_SHOTS
              : process.env.RENDER_SET === "header"
                ? HEADER_SHOTS
                : SHOTS;
  for (const [name, shot] of Object.entries(shots)) {
    const size = shot.scene.size as { w: number; h: number };
    const p = await browser.newPage({
      viewport: { width: size.w, height: size.h },
      deviceScaleFactor: 2,
    });
    p.on("pageerror", (e) => console.error(`${name} page error:`, e.message));
    p.on("console", (m) => {
      if (m.type() === "error") console.error(`${name} console:`, m.text());
    });
    await p.goto(pathToFileURL(file).href);
    await p.waitForFunction(() => "__renderReplay" in window);
    await start(p, shot.scene);
    if (shot.operate) {
      await shot.operate(p);
      if (!["button", "colour"].includes(process.env.RENDER_SET ?? "")) {
        await p.mouse.move(0, 0);
      }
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

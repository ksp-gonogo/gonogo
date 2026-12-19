#!/usr/bin/env tsx
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { makeTempDir } from "../../../scripts/temp-dir.mjs";

/* Renders the built Flight Plan widget and mode pane for the round's review. */

const HERE = dirname(fileURLToPath(import.meta.url));
const ENTRY = join(HERE, "probe", "flight-plan-probe-entry.tsx");
const HTML = join(HERE, "probe", "flight-plan-probe.html");
const TOKENS = resolve(HERE, "../../theme/src/tokens.css");
/* RENDER_SET picks the scenes: the Flight Plan round's (default) or the Timeline round's, into RENDER_OUT under .renders. */
const SET = process.env.RENDER_SET ?? "flight-plan";
const OUT = resolve(
  HERE,
  "../../../.renders",
  process.env.RENDER_OUT ?? "dpbuild2",
);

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
    // The widget under review is built from source, so a render never shows a stale dist.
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
      '<script type="module" src="./flight-plan-probe-entry.bundle.js"></script>',
      () => `<script type="module">${js}</script>`,
    );
  const file = join(
    makeTempDir("gonogo-probe-"),
    `flight-plan-probe-${process.pid}.html`,
  );
  await writeFile(file, html, "utf8");
  return file;
}

const tablet = { w: 1024, h: 740 };
const phone = { w: 390, h: 780 };
const base = {
  t: 112,
  altitude: 41_600,
  ag2: false,
  padDv: 5_620,
  ap: 62_000,
  pe: -410_000,
};

const RUN = [
  { t: 0, altitude: 70, dv: 5_620, ap: 0, pe: -600_000, ag2: false },
  { t: 30, altitude: 4_000, dv: 5_100, ap: 6_000, pe: -590_000, ag2: false },
  { t: 58, altitude: 10_000, dv: 4_700, ap: 18_000, pe: -560_000, ag2: false },
  { t: 112, altitude: 41_600, dv: 3_920, ap: 62_000, pe: -410_000, ag2: false },
  { t: 132, altitude: 55_000, dv: 3_700, ap: 70_000, pe: -300_000, ag2: true },
  { t: 232, altitude: 79_000, dv: 2_230, ap: 81_000, pe: 79_000, ag2: true },
  { t: 270, altitude: 80_000, dv: 2_220, ap: 81_000, pe: 79_000, ag2: true },
];

const planningScene = (t: number) => ({
  ...base,
  t,
  game: "editor",
  dv: 5_620,
  pane: true,
  predicted: true,
  series: RUN,
  end: 400,
  widget: { w: 390, h: 560, rows: 12 },
  screen: tablet,
  title: "Mun Hopper rev 15",
});

const transferScene = (dv: number, left?: number, inOrbit = false) => ({
  ...base,
  t: 2_700,
  altitude: 80_000,
  ap: 81_000,
  pe: 79_000,
  game: "flight",
  dv,
  pane: false,
  transferNode: { ...(left === undefined ? {} : { left }), inOrbit },
  widget: { w: 390, h: 360, rows: 8 },
  screen: { w: 410, h: 380 },
});

const NODE_SCENES: Record<string, Record<string, unknown>> = {
  "transfer-node-placed": transferScene(1_900, 848.9),
  "transfer-node-mid-burn": transferScene(1_480, 431.2),
  "transfer-node-burned": transferScene(1_058, 7.7),
  "transfer-node-deleted": transferScene(1_058),
  "transfer-node-deleted-in-orbit": transferScene(1_058, undefined, true),
};

const SCENES: Record<string, Record<string, unknown>> = {
  "enter-before-space-centre": {
    ...base,
    t: 0,
    game: "editor",
    dv: 5_620,
    pane: false,
    grid: true,
    screen: tablet,
  },
  "enter-after-planning-mode": {
    ...planningScene(112),
    widget: undefined,
    grid: true,
  },
  "phone-sheet-over-tiles": {
    ...base,
    t: 0,
    altitude: 70,
    game: "editor",
    dv: 5_030,
    pane: true,
    grid: true,
    screen: phone,
    detent: "half",
  },
  "planning-cursor-t112": planningScene(112),
  "planning-cursor-t270": planningScene(270),
  "widget-flight-on-plan": {
    ...base,
    game: "flight",
    dv: 3_920,
    pane: false,
    widget: { w: 390, h: 520, rows: 12 },
    screen: { w: 410, h: 540 },
  },
  "widget-flight-off-plan": {
    ...base,
    ap: 71_000,
    pe: -260_000,
    t: 151,
    altitude: 58_300,
    game: "flight",
    dv: 3_700,
    pane: false,
    widget: { w: 390, h: 520, rows: 12 },
    screen: { w: 410, h: 540 },
  },
  "widget-flight-suborbital": {
    ...base,
    t: 305,
    altitude: 60_000,
    ap: 94_000,
    pe: -425_000,
    game: "flight",
    dv: 1_067,
    padDv: 4_620,
    onPlan: true,
    firstSteps: 2,
    timeToAp: 680,
    timeToPe: 200,
    hop: [
      { t: 0, altitude: 70, stage: 1, dv: 4_620, landed: true },
      { t: 48, altitude: 10_500, stage: 1, dv: 4_000 },
      { t: 305, altitude: 60_000, stage: 0, dv: 1_067 },
    ],
    pane: false,
    widget: { w: 390, h: 520, rows: 12 },
    screen: { w: 410, h: 540 },
  },
  "widget-flight-short": {
    ...base,
    game: "flight",
    dv: 2_000,
    pane: false,
    widget: { w: 390, h: 520, rows: 12 },
    screen: { w: 410, h: 540 },
  },
  "widget-small": {
    ...base,
    game: "flight",
    dv: 3_920,
    pane: false,
    widget: { w: 200, h: 170, rows: 5 },
    screen: { w: 220, h: 190 },
  },
  "pane-vab-tablet": {
    ...base,
    t: 0,
    altitude: 70,
    game: "editor",
    dv: 5_030,
    pane: true,
    screen: tablet,
  },
  "pane-flight-tablet": {
    ...base,
    game: "flight",
    dv: 2_000,
    pane: true,
    widget: { w: 390, h: 520, rows: 12 },
    screen: tablet,
  },
  "sheet-phone-minimised": {
    ...base,
    t: 0,
    altitude: 70,
    game: "editor",
    dv: 5_030,
    pane: true,
    screen: phone,
    detent: "peek",
  },
  "sheet-phone-half": {
    ...base,
    t: 0,
    altitude: 70,
    game: "editor",
    dv: 5_030,
    pane: true,
    screen: phone,
    detent: "half",
  },
  "sheet-phone-full": {
    ...base,
    t: 0,
    altitude: 70,
    game: "editor",
    dv: 5_030,
    pane: true,
    screen: phone,
    detent: "full",
  },
};

const desktop = { w: 1440, h: 900 };
/* The approved editor state: Mun Hopper Mk2 rev 3 with 5,030 m/s against the plan's 5,150, so the margin is -120 m/s and Land is short. */
const timelinePlanning = (
  screen: { w: number; h: number },
  detent: "peek" | "half" | "full" = "half",
) => ({
  ...planningScene(112),
  widget: undefined,
  grid: true,
  dv: 5_030,
  padDv: 5_030,
  title: "Mun Hopper Mk2 rev 3",
  screen,
  ...(screen === phone ? { detent } : {}),
});
const timelineReplay = (screen: { w: number; h: number }) => ({
  ...base,
  game: "flight",
  dv: 3_920,
  pane: true,
  grid: true,
  replay: 0.4,
  screen,
  title: "Muna 1",
  ...(screen === phone ? { detent: "peek" } : {}),
});
/* The default mode in flight, with one section an Uplink adds: the pane comes with it. */
const defaultSection = (screen: { w: number; h: number }) => ({
  ...base,
  game: "flight",
  dv: 3_920,
  pane: true,
  grid: true,
  defaultSection: true,
  screen,
  title: "Muna 1",
  ...(screen === phone ? { detent: "half" } : {}),
});
const TIMELINE: Record<string, Record<string, unknown>> = {
  "default-section-desktop": defaultSection(desktop),
  "default-section-phone": defaultSection(phone),
  "planning-desktop": timelinePlanning(desktop),
  "planning-tablet": timelinePlanning(tablet),
  "planning-phone": timelinePlanning(phone),
  "planning-phone-minimised": timelinePlanning(phone, "peek"),
  "planning-phone-full": timelinePlanning(phone, "full"),
  "recorded-desktop": timelineReplay(desktop),
  "recorded-tablet": timelineReplay(tablet),
  "recorded-phone": timelineReplay(phone),
  "add-step-contributed": {
    ...base,
    t: 0,
    altitude: 70,
    game: "editor",
    dv: 5_030,
    pane: true,
    contributed: true,
    screen: tablet,
  },
};

const flying = {
  ...base,
  t: 300,
  altitude: 80_000,
  ap: 81_000,
  pe: 79_000,
  ag2: true,
  game: "flight",
  dv: 2_220,
  pane: false,
  widget: { w: 390, h: 520, rows: 12 },
  screen: { w: 410, h: 540 },
};
const vab = {
  ...base,
  t: 0,
  altitude: 70,
  game: "editor",
  dv: 5_030,
  pane: true,
  screen: tablet,
  manual: 600,
};
/* The Done round's scenes: a station showing the main screen's Done times, and the Plans dialog in planning mode. */
const DONE: Record<string, Record<string, unknown>> = {
  "station-done-times": {
    ...flying,
    peer: "told",
    hostDone: { s1: 58, s2: 232 },
  },
  "widget-edited-after-done": { ...flying, editPeriapsis: 100_000 },
  "apply-sheet-planning-in-flight": {
    ...base,
    t: 270,
    series: RUN,
    end: 400,
    game: "flight",
    dv: 3_920,
    pane: true,
    planningPane: true,
    predicted: true,
    screen: tablet,
    click: ["Plans"],
  },
};

/* The manual step round's scenes: the step in the editor, in a prediction's Timeline, and in flight. */
const MANUAL: Record<string, Record<string, unknown>> = {
  "vab-plan-card": vab,
  "vab-step-dialog": { ...vab, click: ["Manual"] },
  "vab-ag-dialog-threshold": { ...vab, click: ["Action group@0"] },
  "vab-ag-dialog-time": { ...vab, click: ["Action group@1"] },
  "vab-ag-dialog-received": { ...vab, click: ["Action group@3"] },
  "vab-ag-dialog-none": { ...vab, click: ["Action group@2"] },
  "station-planning-before": { ...vab, peer: "station" },
  "station-planning-after": { ...vab, peer: "station", applyHere: true },
  "peer-no-plan": { ...flying, peer: "waiting" },
  "peer-main-plan": { ...flying, peer: "told" },
  "vab-step-remove": { ...vab, hover: ["Remove step 3"] },
  "slider-old": { ...base, sliderMock: "old", screen: { w: 400, h: 160 } },
  "slider-kit": { ...base, sliderMock: "kit", screen: { w: 400, h: 160 } },
  "ag-dialog-none": { ...base, agMock: "none", screen: { w: 500, h: 380 } },
  "ag-dialog-time": { ...base, agMock: "time", screen: { w: 500, h: 460 } },
  "ag-dialog-threshold": {
    ...base,
    agMock: "threshold",
    screen: { w: 500, h: 800 },
  },
  "timeline-mark": {
    ...planningScene(270),
    manual: 600,
    marks: [
      { t: 58, label: "Step 1" },
      { t: 232, label: "Step 2" },
      { t: 270, label: "Check antenna deployed" },
    ],
  },
  "flight-done-button": { ...flying, manual: 600 },
  "flight-late": { ...flying, manual: 250 },
  "flight-no-target": { ...flying, manual: null },
};

/* The step editor's action group picker with a backend of more than ten groups: the groups it lists, a few of them above ten. */
const AGX: Record<string, Record<string, unknown>> = {
  "intent-group-picker": {
    ...base,
    t: 0,
    altitude: 70,
    game: "editor",
    dv: 5_030,
    pane: true,
    addIntent: true,
    screen: tablet,
    editorGroups: [
      { index: 1, name: "Landing gear" },
      { index: 2, name: "Fairing" },
      { index: 3, name: "AG3" },
      { index: 11, name: "Solar panels" },
      { index: 12, name: "Antennas" },
      { index: 37, name: "Science bay" },
      { index: 250, name: "Abort stack" },
    ],
  },
};

/* A Duna approach: a Received step whose condition has been heard with its group's change still to come, at the tile's default and smallest sizes, and the same step in the editor. */
const dunaScene = (over: Record<string, unknown>) => ({
  ...base,
  t: 3_000_400,
  altitude: 640_000,
  ap: 2_000_000,
  pe: 60_000,
  ag2: false,
  game: "flight",
  dv: 1_160,
  pane: false,
  duna: { stage: "pending" },
  widget: { w: 420, h: 560, rows: 10 },
  screen: { w: 440, h: 580 },
  ...over,
});
const heard = { duna: { stage: "transit", heardAgo: 40 } };
const RECEIVED: Record<string, Record<string, unknown>> = {
  "received-default": dunaScene(heard),
  "received-smallest": dunaScene({
    ...heard,
    widget: { w: 260, h: 170, rows: 4 },
    screen: { w: 280, h: 190 },
  }),
  "next-small": dunaScene({
    widget: { w: 260, h: 200, rows: 5 },
    screen: { w: 280, h: 220 },
  }),
  "next-smallest": dunaScene({
    widget: { w: 260, h: 170, rows: 4 },
    screen: { w: 280, h: 190 },
  }),
  "received-editor": {
    ...base,
    t: 0,
    altitude: 70,
    game: "editor",
    dv: 5_030,
    pane: true,
    screen: tablet,
  },
};

/* New plan and the plan controls on a screen joined to a host, one scene per reason a change cannot be made. */
const NEWPLAN: Record<string, Record<string, unknown>> = {
  "1-not-connected": {
    ...vab,
    peer: "station",
    blocked: "Not connected to the host",
    hover: ["New plan"],
  },
  "2-not-approved": {
    ...vab,
    peer: "station",
    blocked: "Waiting for the host to approve this screen",
    hover: ["New plan"],
  },
  "3-waiting-for-plans": {
    ...vab,
    peer: "station",
    noRemote: true,
    hover: ["New plan"],
  },
  "4-no-craft": {
    ...flying,
    pane: true,
    widget: undefined,
    screen: tablet,
    peer: "station",
    noCraft: true,
    hover: ["New plan"],
  },
  "5-shows-plans-only-new-plan": {
    ...vab,
    peer: "waiting",
    toldEmpty: true,
    hover: ["New plan"],
  },
  "6-pilot-read-only-list": {
    ...vab,
    peer: "told",
    click: ["Plans"],
  },
  "0-before-link-down": {
    ...vab,
    peer: "station",
    blocked: "Not connected to the host",
    hover: ["New plan"],
  },
};

/* The plan header and the Plans dialog: editor and flight, a plan with and without differences from the craft's copy. */
const PLANS: Record<string, Record<string, unknown>> = {
  "editor-pane": { ...vab },
  "editor-widget": {
    ...vab,
    pane: false,
    widget: { w: 390, h: 520, rows: 12 },
    screen: { w: 410, h: 540 },
  },
  "editor-plans-dialog": { ...vab, click: ["Plans"] },
  "editor-title-editing": { ...vab, click: ["Mun landing, east"] },
  "flight-widget-on-craft": { ...flying, sent: true },
  "flight-widget-differs": { ...flying, sent: true, editPeriapsis: 100_000 },
  "flight-pane-on-craft": {
    ...flying,
    sent: true,
    pane: true,
    widget: undefined,
    screen: tablet,
  },
  "flight-pane-differs": {
    ...flying,
    sent: true,
    editPeriapsis: 100_000,
    pane: true,
    widget: undefined,
    screen: tablet,
  },
};

/* The menu open and two banners while the Timeline is on screen. */
const CHROME: Record<string, Record<string, unknown>> = {
  "planning-desktop": { ...timelinePlanning(desktop), chrome: true },
  "planning-tablet": { ...timelinePlanning(tablet), chrome: true },
  "planning-phone": { ...timelinePlanning(phone, "peek"), chrome: true },
  "recorded-desktop": { ...timelineReplay(desktop), chrome: true },
  "recorded-tablet": { ...timelineReplay(tablet), chrome: true },
  "recorded-phone": { ...timelineReplay(phone), chrome: true },
};

/* A launch, a Stage step and a landing back, flown up to each step in turn. */
const hopScene = (moments: number) => ({
  ...base,
  game: "flight",
  padDv: 898,
  dv: 0,
  ap: undefined,
  pe: undefined,
  pane: false,
  hop: [
    { t: 38, altitude: 5_200, stage: 1, dv: 0 },
    { t: 70, altitude: 4_100, stage: 0, dv: 0 },
    { t: 234, altitude: 70, stage: 0, dv: 0, landed: true },
  ].slice(0, moments),
  widget: { w: 390, h: 360, rows: 8 },
  screen: { w: 410, h: 380 },
});

const STAGE: Record<string, Record<string, unknown>> = {
  "flight-launch-done": hopScene(1),
  "flight-stage-fired": hopScene(2),
  "flight-landed": hopScene(3),
};

/* The Flight Plan widget's head and the Planning pane's, each with a plan of several steps and the widget with none. */
const WIDGET_TITLE: Record<string, Record<string, unknown>> = {
  "widget-in-flight": { ...flying, sent: true },
  "widget-in-editor": PLANS["editor-widget"],
  "widget-in-editor-chooser": {
    ...PLANS["editor-widget"],
    otherPlans: true,
    click: ["Plans"],
  },
  "widget-in-editor-chooser-filtered": {
    ...PLANS["editor-widget"],
    otherPlans: true,
    click: ["Plans"],
    filterPlans: "mun",
  },
  "widget-no-plan": { ...PLANS["editor-widget"], noPlan: true },
  "pane-in-editor": PLANS["editor-pane"],
  "pane-in-flight": {
    ...flying,
    sent: true,
    pane: true,
    planningPane: true,
    predicted: true,
    widget: undefined,
    screen: tablet,
  },
};

async function main(): Promise<void> {
  const scenes =
    SET === "widget-title"
      ? WIDGET_TITLE
      : SET === "transfer-node"
        ? NODE_SCENES
        : SET === "stage-step"
          ? STAGE
          : SET === "plans"
            ? PLANS
            : SET === "newplan"
              ? NEWPLAN
              : SET === "timeline"
                ? TIMELINE
                : SET === "chrome"
                  ? CHROME
                  : SET === "manual-step"
                    ? MANUAL
                    : SET === "done"
                      ? DONE
                      : SET === "agx"
                        ? AGX
                        : SET === "armed"
                          ? {
                              "widget-flight-on-plan":
                                SCENES["widget-flight-on-plan"],
                              "planning-pane": RECEIVED["received-editor"],
                              "dialog-new-step": {
                                ...RECEIVED["received-editor"],
                                addStep: "Action group",
                                openStep: "Action group@last",
                                toggle: ["Armed", "Advisory", "Armed"],
                              },
                              "dialog-telemetry": {
                                ...RECEIVED["received-editor"],
                                openStep: "Action group@0",
                                hoverLabel: "When this is watched",
                              },
                            }
                          : SET === "received"
                            ? RECEIVED
                            : SET === "short-step"
                              ? {
                                  "widget-flight-short-now": {
                                    ...SCENES["widget-flight-short"],
                                    dv: 300,
                                    padDv: 3_000,
                                  },
                                  "planning-pane-short-now": {
                                    ...DONE["apply-sheet-planning-in-flight"],
                                    t: 112,
                                    dv: 300,
                                    padDv: 3_000,
                                    series: undefined,
                                    predicted: false,
                                    click: [],
                                  },
                                }
                              : SCENES;
  mkdirSync(OUT, { recursive: true });
  const file = await page();
  const browser = await chromium.launch();
  const strings: Record<string, string> = {};
  for (const [name, scene] of Object.entries(scenes)) {
    const screen = scene.screen as { w: number; h: number };
    const viewport = { width: screen.w + 32, height: screen.h + 32 };
    /* RENDER_VIDEO records each scene that names radios to toggle, pressing them in turn after its still is taken. */
    const video = process.env.RENDER_VIDEO && scene.toggle;
    const p = await browser.newPage({
      viewport,
      deviceScaleFactor: 2,
      ...(video
        ? { recordVideo: { dir: join(OUT, "video"), size: viewport } }
        : {}),
    });
    if (scene.detent) {
      await p.addInitScript(
        (d) => localStorage.setItem("gonogo.modePane.detent", d as string),
        scene.detent,
      );
    }
    p.on("pageerror", (e) => console.error("page error:", e.message));
    await p.goto(pathToFileURL(file).href);
    await p.waitForFunction(() => "__renderFlightPlan" in window);
    await p.evaluate(async (s) => {
      await (
        window as unknown as {
          __renderFlightPlan: (x: unknown) => Promise<void>;
        }
      ).__renderFlightPlan(s);
    }, scene);
    for (const name of (scene.hover as string[] | undefined) ?? []) {
      await p.getByRole("button", { name, exact: true }).first().hover();
      await p.waitForTimeout(1100);
    }
    for (const entry of (scene.click as string[] | undefined) ?? []) {
      const [name, nth] = entry.split("@");
      await p
        .getByRole("button", { name, exact: true })
        .nth(Number(nth ?? 0))
        .click();
      await p.waitForTimeout(300);
    }
    if (scene.filterPlans) {
      await p
        .getByPlaceholder("Filter plans...")
        .pressSequentially(scene.filterPlans as string);
      await p.waitForTimeout(300);
    }
    if (scene.detent) {
      await p.evaluate(
        (d) => localStorage.setItem("gonogo.modePane.detent", d as string),
        scene.detent,
      );
    }
    if (scene.addIntent) {
      await p.getByRole("button", { name: "Reach orbit" }).first().click();
      await p.getByRole("button", { name: "+ Intent" }).click();
      const dialog = p.getByRole("dialog", { name: "Add intent" });
      await dialog.waitFor();
      /* A native list does not drop down in a capture, so the picker is drawn open to show every choice. */
      await dialog
        .getByLabel("Action group")
        .evaluate((el) => ((el as HTMLSelectElement).size = 14), undefined)
        .catch(async () => {
          /* The old text field has no choices to open. */
        });
      await p.waitForTimeout(200);
    }
    if (scene.addStep) {
      await p.getByPlaceholder("Filter steps...").fill(scene.addStep as string);
      await p
        .getByRole("button", {
          name: `+ ${scene.addStep as string}`,
          exact: true,
        })
        .first()
        .click();
      await p.waitForTimeout(300);
    }
    if (scene.openStep) {
      const [name, nth] = (scene.openStep as string).split("@");
      const steps = p.getByRole("button", { name, exact: true });
      await (nth === "last" ? steps.last() : steps.nth(Number(nth))).click();
      await p.getByRole("dialog").waitFor();
      await p.waitForTimeout(300);
    }
    if (scene.hoverLabel) {
      const mark = p.getByRole("img", { name: scene.hoverLabel as string });
      if ((await mark.count()) > 0) {
        await mark.first().hover();
        await p.waitForTimeout(1100);
      }
    }
    if (scene.chrome) {
      await p.getByRole("button", { name: "Menu", exact: true }).click();
      await p.mouse.move(0, 0);
      await p.waitForTimeout(400);
    }
    await p.screenshot({ path: join(OUT, `${name}.png`), fullPage: false });
    strings[name] = (await p.evaluate(() => document.body.innerText))
      .split("\n")
      .map((x) => x.trim())
      .filter(Boolean)
      .join(" · ");
    if (video) {
      await p.mouse.move(0, 0);
      await p.waitForTimeout(800);
      for (const radio of scene.toggle as string[]) {
        await p.getByRole("radio", { name: radio, exact: true }).click();
        await p.mouse.move(0, 0);
        await p.waitForTimeout(1200);
      }
    }
    await p.close();
    if (video) await p.video()?.saveAs(join(OUT, "video", `${name}.webm`));
  }
  writeFileSync(join(OUT, "strings.json"), JSON.stringify(strings, null, 2));
  await browser.close();
  console.log(`wrote ${Object.keys(scenes).length} renders to ${OUT}`);
}

await main();

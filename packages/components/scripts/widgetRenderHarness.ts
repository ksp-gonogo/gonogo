/**
 * Shared playwright + esbuild widget-screenshot harness. Every widget
 * driver delegates to `renderWidgets(configs)`; per-widget driver files
 * shrink to a config export. Adding a widget = new config, no new driver
 * script, no new package.json entry.
 *
 * The harness bundles `scripts/probe/probe-page.tsx` once per invocation
 * and reuses the same Chromium page across every widget when running
 * `--all`, so 10 widgets render in one launch instead of 10.
 */

import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, type Plugin } from "esbuild";
import {
  type CDPSession,
  chromium,
  firefox,
  type Page,
  webkit,
} from "playwright";
import { makeTempDir } from "../../../scripts/temp-dir.mjs";
import type { MinFitFinding } from "../../uplink-tools/src/render/minFit";
import { fixtureProfiles, getInstallProfile } from "../src/test/installProfile";
import {
  findCoveredEssentials,
  proveCoverDetectorWorks,
} from "./coveredEssentials";
import { findFaceShifts, proveFaceCheckWorks } from "./faceShiftChecks";
import { FACE_DEBT, seedFaceDebt, settleFaceDebt } from "./faceShiftDebt";
import { assertMapImagery } from "./homepageMap";
import { jetbrainsMonoFontFace } from "./jetbrainsMonoFontFace";
import { type ProbePayload, probePayload } from "./probe/payload";
import {
  PLANTED_TINY_MISFIT_FUNDS,
  PLANTED_TINY_MISFIT_ID,
} from "./probe/plantedTinyMisfit";
import type { ScreenProbePayload } from "./probe/screen-entry";
import {
  findActionShifts,
  findDeadTextTargets,
  findSvgHtmlTextOverlaps,
  proveActionShiftCheckWorks,
  proveHitTargetCheckWorks,
  proveSvgHtmlOverlapWorks,
} from "./renderGateChecks";
import { settleDebt } from "./renderGateDebt";
import { stressScenes } from "./renderGateStress";
import { findContentUnderStickyBar } from "./stickyBarBacking";

const require = createRequire(import.meta.url);

type Engine = "chromium" | "firefox" | "webkit";
const ENGINES = { chromium, firefox, webkit };
// Every suffix `renderWidgets` can produce (chromium's default is empty).
// Used to scope stale-artifact cleanup to one engine's own files so a
// firefox/webkit render doesn't delete a sibling engine's PNGs that share
// the same output directory.
const ENGINE_SUFFIXES = [
  "",
  ...Object.keys(ENGINES).map((e) => `--${e}`),
] as const;

/** True if `name` was produced by a render using exactly `suffix` (not a
 *  different, more specific engine suffix that happens to end the same way
 *  once `.png` is appended). */
function artifactMatchesSuffix(name: string, suffix: string): boolean {
  if (!name.endsWith(`${suffix}.png`)) return false;
  if (suffix !== "") return true;
  return !ENGINE_SUFFIXES.some(
    (other) => other !== "" && name.endsWith(`${other}.png`),
  );
}

// Pin the page clock so time-based widgets render byte-deterministically.
// The graph derives its X-axis domain (and tick labels) from Date.now(), so
// without this two runs seconds apart differ, enough to trip the visual
// gate's tight threshold on every run. A fixed epoch makes every render of a
// given fixture reproducible across runs and machines. Chosen arbitrarily
// (2023-11-14T22:13:20Z); only its stability matters.
const FIXED_EPOCH_MS = 1_700_000_000_000;

/** Freeze `Date.now()` in the page before any script runs, so `Date.now()`-
 *  derived layout (the graph's time axis) renders reproducibly. Added via
 *  addInitScript so it lands before the probe module and the widgets it
 *  mounts read the clock. Note: only `Date.now()` is pinned, a future widget
 *  deriving layout from `new Date()` / `performance.now()` would reintroduce
 *  nondeterminism and need handling here. */
export async function installFixedClock(page: Page): Promise<void> {
  await page.addInitScript((fixed) => {
    Date.now = () => fixed;
  }, FIXED_EPOCH_MS);
}

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBE_DIR = resolve(HERE, "probe");
const PROBE_ENTRY = join(PROBE_DIR, "probe-page.tsx");
const PROBE_HTML_TEMPLATE = join(PROBE_DIR, "probe.html");
const SCREEN_ENTRY = join(PROBE_DIR, "screen-entry.tsx");
const SCREEN_HTML_TEMPLATE = join(PROBE_DIR, "screen-probe.html");
/**
 * The probe pages this harness builds, and the `window` global each one's
 * bundle installs at module load.
 *
 * Declared here, and consumed by both `renderWidgets`/`renderScreens` below
 * and by `probe-render-smoke.ts`, so the smoke check can never be exercising a
 * different entry, template or esbuild config from the one the real renders
 * use. A copy of the pairing in the smoke script would be free to drift green
 * while the harness broke, which is the failure mode it exists to close.
 */
export const PROBE_PAGES = {
  widget: {
    entry: PROBE_ENTRY,
    htmlTemplate: PROBE_HTML_TEMPLATE,
    scriptSrcPlaceholder:
      '<script type="module" src="./probe-entry.bundle.js"></script>',
    installs: "__renderProbe",
  },
  screen: {
    entry: SCREEN_ENTRY,
    htmlTemplate: SCREEN_HTML_TEMPLATE,
    scriptSrcPlaceholder:
      '<script type="module" src="./screen-entry.bundle.js"></script>',
    installs: "__renderScreen",
  },
} as const;

const COMPONENTS_SRC = resolve(HERE, "../src");
const LOCAL_DOCS = resolve(HERE, "../../../local_docs");

/** The page viewport's side in CSS px, which every tile up to that width renders in. */
const VIEWPORT_PX = 800;

/** The room either side of a tile wider than the viewport, so the shot keeps its margin. */
const WIDE_TILE_MARGIN_PX = 32;

/**
 * The viewport a tile `pxW` wide renders in: the usual square, widened for a
 * tile that would not fit across it, since the page centres `#root` and a
 * wider one would be cut at the viewport's edges.
 */
export function viewportFor(pxW: number): { width: number; height: number } {
  return {
    width: Math.max(VIEWPORT_PX, pxW + 2 * WIDE_TILE_MARGIN_PX),
    height: VIEWPORT_PX,
  };
}
// The design tokens themselves. `packages/app/src/styles/global.css` only
// `@import`s `@ksp-gonogo/theme/tokens.css` (see that file's header comment),
// so reading it here would find no token declarations at all and every probe
// render would silently lose its colours. Read the theme package's *source*
// tokens.css directly:
// no bundler resolution needed, and no dependency on `pnpm --filter
// @ksp-gonogo/theme build` having run first (its `dist/tokens.css` is a
// gitignored build artifact; this script only ever reads plain text).
const THEME_TOKENS_CSS = resolve(HERE, "../../theme/src/tokens.css");
/**
 * The app's own stylesheet, read for the document defaults its `body` rule
 * sets. A template that set none rendered inherited text at the browser's 16px
 * while the app draws it at `--font-size-compact`.
 */
const APP_GLOBAL_CSS = resolve(HERE, "../../app/src/styles/global.css");
/** What the app serves at its base URL: the body textures GroundTrack asks for. */
const PUBLIC_ASSETS = resolve(HERE, "../../app/public");
const ARTIFACT_EXTS = new Set([".png"]);

export interface SizeMode {
  /** Slug used in the output filename. */
  name: string;
  w: number;
  h: number;
  /** The dashboard grid's width in px: see `ProbeSize.gridWidth`. */
  gridWidth?: number;
  /** Per-mode config overlay merged onto the widget's defaultConfig. */
  config?: Record<string, unknown>;
  /**
   * Optional synthetic clicks dispatched after mount + emit + settle.
   * Captures interactive states (arm-then-confirm, dropdown open,
   * modal). Runs in order; selectors target the live DOM via
   * `document.querySelector`. Missing selectors throw so brittle
   * fixtures get caught instead of producing misleading screenshots.
   */
  clicks?: ReadonlyArray<{ selector: string; awaitMs?: number }>;
  /** Optional synthetic typing into a text field, dispatched before the clicks: see `ProbePayload.fills`. */
  fills?: ProbePayload["fills"];
  /**
   * Optional synthetic pointer entries, dispatched after the clicks. Captures
   * a surface that only exists under the pointer, chiefly a hover tooltip, and
   * a click cannot stand in for one: on a ship diagram a click selects a part
   * where a hover opens the readout beside it.
   */
  hovers?: ReadonlyArray<{ selector: string; awaitMs?: number }>;
  /** Optional synthetic pinch-zoom steps, dispatched after the hovers: see `ProbePayload.zooms`. */
  zooms?: ProbePayload["zooms"];
  /**
   * Optional synthetic keyboard focus moves, dispatched after the hovers.
   * Captures a state only focus reaches: the tiny tile's hover-revealed
   * title, and its own inset focus ring. See `ProbePayload.focuses`.
   */
  focuses?: ReadonlyArray<{ selector: string; awaitMs?: number }>;
  /**
   * Scroll the panel's body (`[data-panel-body]`) down by this many px after
   * mount + settle, before the screenshot. Captures scroll-position-only UI
   * that the at-rest probe never sees, chiefly the Panel title ghost, which
   * only fades in once the real scrolling header is out of view. A big value
   * pins the scroller to the bottom, past any header height. No-op when the
   * body does not overflow (nothing to scroll), so it is safe on any widget.
   */
  scroll?: number;
  /** Mount the widget as the dashboard does, so badges contributed into its `<id>.badges` slot reach the panel header. See `ProbePayload.asDashboard`. */
  asDashboard?: boolean;
  /**
   * Restrict the mode to a subset of fixtures. Useful for click-driven
   * modes that only make sense against specific scenarios (e.g. the
   * arm-recover click only applies to fixtures that actually have a
   * recoverable vessel). When omitted, the mode runs for every fixture.
   */
  forFixtures?: readonly string[];
}

export interface WidgetRenderConfig {
  /** Registered widget id passed to the probe (matches `registerComponent({ id: ... })`). */
  widgetId: string;
  /** CLI lookup key for `render-widget <id>`; defaults to widgetId. Lets two
   * configs share one widgetId (e.g. a widget rendered against two fixture
   * sets) while staying individually addressable. */
  label?: string;
  /** Filename slug used for the tmpdir probe HTML; defaults to widgetId. */
  slug?: string;
  /** Fixtures directory: absolute, or relative to `packages/components/src/`. */
  fixturesPath: string;
  /** The picture this render becomes, which must show map imagery: a map that draws none fails the run with a sentence naming it. */
  requireMapImagery?: string;
  /**
   * Also fail a chart caption that a line, polyline or small mark of its own
   * drawing runs through. Off by default: charts with gridlines or discs
   * behind their labels draw them there on purpose.
   */
  captionsClearOfShapes?: boolean;
  /** Output directory path relative to `local_docs/`. */
  outPath: string;
  /** Grid-size variants to render every fixture at. */
  modes: SizeMode[];
  /** Force full-content capture for this config even when the caller (e.g. the
   * visual gate) renders fixed-tile by default, grows `#root` to the whole
   * widget so nothing is cropped below the fold. For composed instruments whose
   * content scrolls in a real cell (LandingStatus) but must be reviewed whole. */
  fullContent?: boolean;
  /**
   * Fail the render when any element matching `selector` is cut off by the
   * panel's own bottom edge.
   *
   * For a widget whose content is a comparison, a row that renders below the
   * fold is not merely cropped: it is missing from the thing the widget exists
   * to show, while every DOM assertion still passes on it. jsdom computes no
   * boxes, so a unit test is structurally incapable of expressing this and
   * putting it there would be a second blind instrument.
   *
   * `mayScroll` names the modes where the property is deliberately given up: at
   * a tile too small to hold the content, scrolling is the accepted
   * degradation. Everything not listed is checked, so a mode added later is
   * covered by default and an exemption has to be written down as one.
   */
  mustBeVisible?: { selector: string; mayScroll?: readonly string[] };
  /**
   * Lines of text the dead-text-target audit already reports for this widget,
   * each as `"text" beside "control"`. A listed line is not an error; any other
   * is, and a listed line the widget no longer produces is an error too, so the
   * list only ever shrinks.
   */
  knownDeadTextTargets?: readonly string[];
  /** Fail the render when anything in the tile that scrolls or clips holds content wider than itself. */
  mustNotScrollSideways?: boolean;
  /** Fail the render when any element matching this selector hangs off the tile's left or right edge. */
  mustFitWidth?: string;
  /**
   * Require the panel's sticky bar (title, rail and filter control) to hide
   * the rows scrolled under it, in every mode that sets `scroll`. Judged on
   * pixels in the real engine, since a transparent box still takes the pointer.
   */
  stickyBarMustBackRows?: boolean;
  /**
   * Fail the render when a bordered or filled box in the widget has content
   * running past its right edge, in every mode. For a widget of stat cells
   * whose figures must stay inside them. Off by default: other widgets draw
   * boxes with overhanging content that nobody has checked.
   */
  mustFitBoxes?: boolean;
  /**
   * Render the generated stress scenes of this config's fixtures instead of the
   * fixtures themselves; see `renderGateStress.ts`.
   */
  stress?: boolean;
  /**
   * Fire each declared action once the render is measured, and report controls
   * that move. It leaves the widget in the state the actions made, so it is for
   * a gate that discards the picture.
   */
  checkActions?: boolean;
  /**
   * Press every control of each scene, at the config's largest mode, through
   * every face it can show, and report anything else in the widget that moves
   * or resizes. It is the only check made of such a config, and it leaves the
   * widget in the state the presses made, so it is for a gate that discards the
   * picture.
   */
  checkFaces?: boolean;
}

/** A viewport size the screen harness renders a screen at. Unlike a widget
 *  `SizeMode` (grid units → `#root` pixels), a screen breakpoint sizes the
 *  whole page viewport so the screen's own `@media` rules engage. */
export interface ScreenBreakpoint {
  /** Slug used in the output filename. */
  name: string;
  /** Page viewport width in CSS px. */
  width: number;
  /** Page viewport height in CSS px. */
  height: number;
  /** Emulate a touch / coarse-pointer device so `@media (pointer: coarse)`
   *  matches. Defaults to true for sub-tablet widths. */
  touch?: boolean;
}

/** One visual state of a screen: selects the prop set passed to the screen
 *  view (idle / error / reconnecting). */
export interface ScreenState {
  /** Slug used in the output filename. */
  name: string;
  /** Prop set forwarded to the screen probe, typed by what the screen view takes. */
  props: ScreenProbePayload["props"];
}

export interface ScreenRenderConfig {
  /** Marks this as a screen entry (vs. a widget) for the unified registry. */
  isScreen: true;
  /** Screen id the screen-entry probe dispatches on. */
  screenId: string;
  /** Output directory path relative to `local_docs/`. */
  outPath: string;
  /** Viewport breakpoints to render every state at. */
  breakpoints: ScreenBreakpoint[];
  /** Visual states (prop sets) to render at every breakpoint. */
  states: ScreenState[];
}

/*
 * The two entry points the probe page installs on `window`, declared so the
 * `page.evaluate` bodies below reach them by name. They are compiled here and
 * run in the browser, where the probe bundle has already put them there.
 */
declare global {
  var __probeWithoutEmptyMap: boolean | undefined;
  var __renderProbe: ((payload: ProbePayload) => Promise<void>) | undefined;
  var __auditTinyFit: (() => MinFitFinding[] | null) | undefined;
  var __probeActions:
    | ((
        widgetId: string,
      ) => { id: string; label: string; kind: "button" | "analog" }[])
    | undefined;
  var __dispatchProbeAction:
    | ((id: string, kind: "button" | "analog") => void)
    | undefined;
  var __renderScreen:
    | ((payload: ScreenProbePayload) => Promise<void>)
    | undefined;
}

/** Render every (fixture × mode) for one widget, convenience wrapper for
 *  the common single-widget invocation. */
export async function renderWidget(config: WidgetRenderConfig): Promise<void> {
  await renderWidgets([config]);
}

/** Render every fixture/mode across multiple widgets in a single Chromium
 *  session. Bundle is built once, page is reused. */
export async function renderWidgets(
  configs: WidgetRenderConfig[],
  opts: {
    engine?: Engine;
    outSuffix?: string;
    outBase?: string;
    /**
     * Capture each widget's full rendered content rather than the fixed
     * grid-tile crop. The mount still uses the mode's `w`/`h` (so the widget
     * lays out at the real tile size and its responsive breakpoints engage),
     * but before the screenshot the harness grows `#root` to swallow any
     * content clipped by the Panel's `overflow:hidden` or trapped inside a
     * ScrollArea: so nothing below the fold is lost. The review path
     * (`render-widget`) turns this on harness-wide so every widget renders
     * uncropped; the visual gate leaves it off so its per-tile baselines are
     * unaffected.
     */
    fullContent?: boolean;
    /**
     * Mount each widget inside the dashboard's own cell rather than straight
     * into `#root`: the drag header above it and the clipping wrapper the
     * widget actually lives in, sized to the tile. Only a fixed-tile render
     * takes it, since a grown root has no cell edge to be clipped by.
     *
     * Without it a widget gets the whole tile and no header, so anything it
     * draws in the rows the header would have taken, or below its own panel,
     * reaches the PNG and never reaches the operator.
     */
    gridCell?: boolean;
    /**
     * Name the debt entries that reported nothing and fail on them. Only the
     * render-gate itself sets it: it renders every scene of every widget, while
     * any other caller draws a few and says nothing about the rest.
     */
    judgeDebt?: boolean;
    /** Proves the face check on its planted widgets when each page opens; see `checkFaces` on the config. */
    checkFaces?: boolean;
    /**
     * Render only this declared install rather than every one a scene names.
     * An iteration convenience: looking at one install's shots while working
     * on it, instead of waiting for all of them. See
     * {@link renderProfilesFor}.
     */
    profile?: string;
    /**
     * Render only the scene with this fixture name, and clear only its own
     * previous shots. For looking at one scene without re-rendering, or
     * deleting, the rest of its widget's.
     */
    fixture?: string;
    /**
     * Write the PNG for each render. Off for the gates, which judge the laid
     * out DOM and discard the pictures: a retina screenshot of every
     * (fixture x mode) is the largest single cost of a pass that reads none of
     * them. Every detector runs before the shot, so nothing it measures moves.
     */
    capture?: boolean;
    /**
     * Pages rendering at once in the one browser. A render spends most of its
     * time in fixed settle waits and frame polls, so several pages overlap that
     * idle time almost for free. Each page is set up and proven on its own, and
     * each config is rendered whole by exactly one of them. Findings are sorted
     * before they are reported so the order does not depend on who finished
     * first.
     */
    concurrency?: number;
  } = {},
): Promise<void> {
  if (configs.length === 0) {
    console.error("renderWidgets: no widget configs provided");
    process.exit(1);
  }

  const engine = opts.engine ?? "chromium";
  const outSuffix = opts.outSuffix ?? "";
  const outBase = opts.outBase ?? LOCAL_DOCS;
  const fullContent = opts.fullContent ?? false;

  const slug =
    configs.length === 1 ? (configs[0].slug ?? configs[0].widgetId) : "all";
  const probeHtmlOut = await prepareProbePage({
    ...PROBE_PAGES.widget,
    slug,
  });

  const probeServer = await serveProbePage(probeHtmlOut);
  console.log(`Launching ${engine}...`);
  const browser = await ENGINES[engine].launch();
  try {
    const context = await browser.newContext({
      viewport: { width: VIEWPORT_PX, height: VIEWPORT_PX },
      deviceScaleFactor: 2,
      // Several widgets pulse with `animation: ... infinite` guarded by
      // `@media (prefers-reduced-motion: no-preference)`. Emulate reduce so
      // those guards suppress the animation: otherwise a pulsing state is
      // captured at an arbitrary opacity phase and the visual gate flakes.
      reducedMotion: "reduce",
    });
    const pageErrors: string[] = [];
    const findings = noFindings();

    const openPage = async () => {
      const page = await context.newPage();
      page.on("pageerror", (err) => {
        console.error("  [page error]", err.message);
        pageErrors.push(err.message);
      });
      page.on("console", (msg) => {
        if (msg.type() === "error") {
          console.error("  [console error]", msg.text());
          if (msg.text().startsWith("[resize-observer-loop]")) {
            pageErrors.push(msg.text());
          }
        }
      });

      await installFixedClock(page);
      if (configs.some((config) => config.requireMapImagery)) {
        await page.addInitScript(() => {
          window.__probeWithoutEmptyMap = true;
        });
      }
      // The browser reports a ResizeObserver loop to `window.onerror` only, which Playwright does not surface as a page error.
      await page.addInitScript(() => {
        window.addEventListener("error", (e) => {
          if (e.message.startsWith("ResizeObserver loop")) {
            console.error(`[resize-observer-loop] ${e.message}`);
          }
        });
      });
      await page.goto(probeServer.url, {
        waitUntil: "domcontentloaded",
      });
      await page.waitForFunction(
        () => typeof window.__renderProbe === "function",
        undefined,
        { timeout: 10_000 },
      );

      await proveOverlapDetectorWorks(page);
      await proveSvgHtmlOverlapWorks(page);
      await proveHitTargetCheckWorks(page);
      await proveActionShiftCheckWorks(page);
      await proveOverrunDetectorWorks(page);
      await proveSidewaysDetectorWorks(page);
      await proveClipDetectorWorks(page);
      await proveGrowWaitsForLayout(page);
      await proveTinyFitAuditWorks(page);
      await proveA11yDetectorWorks(page);

      /*
       * CSS.getPlatformFontsForNode is a DevTools Protocol call, so the
       * font-fallback check runs under chromium only, and the covered-figure
       * check with it, since its pixel comparison is proven on that engine
       * and the layout it guards is the same in all three. firefox/webkit
       * renders (cross-browser review shots) still get every other check.
       */
      const cdp =
        engine === "chromium" ? await context.newCDPSession(page) : undefined;
      if (cdp) {
        await cdp.send("DOM.enable");
        await cdp.send("CSS.enable");
        await proveFontDetectorWorks(page, cdp);
        await proveCoverDetectorWorks(page);
      }
      // Last: it mounts widgets of its own, which the proofs above must not find in the page.
      if (opts.checkFaces) await proveFaceCheckWorks(page);
      return { page, cdp };
    };

    const queue = [...configs];
    const workers = Math.max(
      1,
      Math.min(opts.concurrency ?? 1, configs.length),
    );
    await Promise.all(
      Array.from({ length: workers }, async () => {
        const { page, cdp } = await openPage();
        for (let config = queue.shift(); config; config = queue.shift()) {
          // A config can force full-content capture for itself (e.g. LandingStatus,
          // whose composed instrument scrolls in a real cell) even when the caller
          // renders fixed-tile by default (the visual gate).
          await renderOneWidget(
            page,
            config,
            outSuffix,
            outBase,
            config.fullContent ?? fullContent,
            findings,
            opts.profile,
            opts.fixture,
            opts.gridCell ?? false,
            cdp,
            opts.capture ?? true,
          );
        }
      }),
    );
    if (workers > 1) {
      for (const list of Object.values(findings)) list.sort();
      pageErrors.sort();
    }

    const debt = settleDebt(
      Object.entries(findings),
      new Set(configs.map((c) => c.widgetId)),
    );
    if (debt.covered > 0) {
      console.warn(
        `\n[warn] ${debt.covered} finding(s) are known debt in renderGateDebt.ts and were not reported.`,
      );
    }
    if (opts.judgeDebt && debt.stale.length > 0) {
      throw new Error(
        `${debt.stale.length} entr(ies) in RENDER_GATE_DEBT reported nothing:\n  ` +
          debt.stale.join("\n  ") +
          "\n(Delete them so the next finding cannot slip in under one.)",
      );
    }

    // Before the gates, because a gate's verdict only covers what rendered: a clean overlap report over 16 of 42 widgets is not a clean tree.
    if (findings.mounts.length > 0) {
      throw new Error(
        `${findings.mounts.length} render(s) never happened, so nothing was ` +
          "gated or captured for them:\n  " +
          findings.mounts.join("\n  ") +
          "\n(A missing click selector is the usual cause: an interaction mode " +
          "whose control has been renamed, moved behind a condition the fixture " +
          "no longer meets, or dropped.)",
      );
    }

    if (findings.stickyBar.length > 0) {
      throw new Error(
        `${findings.stickyBar.length} scrolled panel(s) let rows show through the sticky bar:\n  ` +
          findings.stickyBar.join("\n  ") +
          "\n(The bar, filter control included, needs an opaque backing in the panel surface colour.)",
      );
    }

    if (findings.fontFallbacks.length > 0) {
      throw new Error(
        `${findings.fontFallbacks.length} text node(s) drawn in a font other than ` +
          "JetBrains Mono:\n  " +
          findings.fontFallbacks.join("\n  ") +
          "\n(The glyph is outside every face packages/app/src/styles/fonts.css " +
          "bundles, so Chromium silently drew it in a system font instead. " +
          "Bundle a face that covers it there, or draw the text in a glyph " +
          "the bundled faces carry.)",
      );
    }

    if (findings.a11y.length > 0) {
      throw new Error(
        `${findings.a11y.length} accessibility violation(s) axe found in a laid-out widget:\n  ` +
          findings.a11y.join("\n  ") +
          "\n(Measured in the real engine at the tile's own size, so an aside " +
          "collapse, fitToSize and the split axis are covered, which jsdom " +
          "cannot lay out. Fix the markup; the jsdom smoke assertion in the " +
          "widget's own test is the cheaper place to reproduce it.)",
      );
    }

    if (findings.tinyMisfits.length > 0) {
      const message =
        `${findings.tinyMisfits.length} thing(s) an operator cannot read in a ` +
        "tiny form drawn with its fixture's real figures:\n  " +
        findings.tinyMisfits.join("\n  ");
      if (process.env.PROBE_ALLOW_TINY_MISFIT === "1") {
        console.warn(`\n[warn] ${message}`);
      } else {
        throw new Error(
          `${message}\n(Set PROBE_ALLOW_TINY_MISFIT=1 to render anyway. The ` +
            "kit draws the tiny form at the smallest sizes, so a figure that " +
            "does not fit there has no other size to be read at. Shorten the " +
            "tiny title or the essential's label, drop an essential, or raise " +
            "the widget's minSize to a tile the figures fit.)",
        );
      }
    }

    if (findings.coveredEssentials.length > 0) {
      throw new Error(
        `${findings.coveredEssentials.length} tiny form figure(s) painted ` +
          "over by another element in the tile:\n  " +
          findings.coveredEssentials.join("\n  ") +
          "\n(The tiny form centres its figures in the whole tile, under " +
          "the panel's title unit, so anything that unit paints, a backing " +
          "or a glow, lands on the figure.)",
      );
    }

    if (findings.overlaps.length > 0) {
      const message =
        `${findings.overlaps.length} pair(s) of stacked siblings or chart captions painting into the same ` +
        "pixels, so two sections or two labels of the widget are on top of each other:\n  " +
        findings.overlaps.join("\n  ");
      if (process.env.PROBE_ALLOW_OVERLAP === "1") {
        console.warn(`\n[warn] ${message}`);
      } else {
        throw new Error(
          `${message}\n(Set PROBE_ALLOW_OVERLAP=1 to render anyway. A stacked ` +
            "sibling overlap is usually a flex item with min-height:0 that was " +
            "shrunk below its content: it keeps painting at its natural size and " +
            "the content lands on whatever follows it. Two chart captions are a legend chip " +
            "and a threshold label given the same corner of the plot.)",
        );
      }
    }

    if (findings.svgHtmlOverlaps.length > 0) {
      const message =
        `${findings.svgHtmlOverlaps.length} chart caption(s) painted under or over a line of HTML text:\n  ` +
        findings.svgHtmlOverlaps.join("\n  ");
      if (process.env.PROBE_ALLOW_OVERLAP === "1") {
        console.warn(`\n[warn] ${message}`);
      } else {
        throw new Error(
          `${message}\n(Set PROBE_ALLOW_OVERLAP=1 to render anyway. An axis title, tick or threshold label is drawn in the chart and a legend, notice or tooltip is drawn in the page, so each was laid out without knowing about the other.)`,
        );
      }
    }

    const knownDead = new Set(
      configs.flatMap((c) =>
        (c.knownDeadTextTargets ?? []).map((k) => `${c.widgetId}|${k}`),
      ),
    );
    const seenDead = new Set<string>();
    const newDead = findings.hitTargets.filter((line) => {
      const widget = line.slice(0, line.indexOf(" @ "));
      const dead = line
        .slice(line.indexOf("): ") + 3)
        .replace(/ lands on <[^>]*>$/, "");
      const key = `${widget}|${dead}`;
      if (!knownDead.has(key)) return true;
      seenDead.add(key);
      return false;
    });
    const goneDead = [...knownDead].filter((k) => !seenDead.has(k));
    if (goneDead.length > 0) {
      throw new Error(
        `${goneDead.length} knownDeadTextTargets entr(ies) the widget no longer produces:\n  ` +
          goneDead.join("\n  ") +
          "\n(Remove them from the config: the list only shrinks.)",
      );
    }
    findings.hitTargets = newDead;

    if (findings.hitTargets.length > 0) {
      throw new Error(
        `${findings.hitTargets.length} line(s) of text beside a control that a press on the text does not reach a control through:\n  ` +
          findings.hitTargets.join("\n  ") +
          "\n(Text laid out as part of a control's row reads as part of the control. Make the text part of the control, or label it for the control, or take it out of the row.)",
      );
    }

    if (findings.actionShifts.length > 0) {
      throw new Error(
        `${findings.actionShifts.length} control(s) moved when another control's action was fired:\n  ` +
          findings.actionShifts.join("\n  ") +
          "\n(A control that moves under the operator's pointer gets pressed in its new place. Give the control that appears or disappears a slot of its own, or reserve the room.)",
      );
    }

    const faceDebt = settleFaceDebt(
      findings.faceShifts,
      new Set(configs.filter((c) => c.checkFaces).map((c) => c.widgetId)),
      FACE_DEBT,
    );
    if (faceDebt.covered > 0) {
      console.warn(
        `\n[warn] ${faceDebt.covered} face finding(s) are known debt in faceShiftDebt.ts and were not reported.`,
      );
    }
    if (opts.checkFaces && faceDebt.stale.length > 0) {
      throw new Error(
        `${faceDebt.stale.length} entr(ies) in FACE_DEBT reported nothing:\n  ` +
          faceDebt.stale.join("\n  ") +
          "\n(Delete them so the next finding cannot slip in under one.)",
      );
    }
    if (process.env.FACE_GATE_SEED === "1") {
      console.log(
        `\nFACE_DEBT seed (${findings.faceShifts.length} finding(s)):\n` +
          seedFaceDebt(findings.faceShifts).join("\n"),
      );
      return;
    }
    if (faceDebt.reported.length > 0) {
      throw new Error(
        `${faceDebt.reported.length} element(s) moved or resized when a control changed face:\n  ` +
          faceDebt.reported.join("\n  ") +
          "\n(Nothing outside the pressed control may move. Reserve the room the widest face needs, " +
          "give an appearing line a slot of its own, or name a panel the control opens below itself " +
          "in the fixture's _meta.opensBelow.)",
      );
    }

    if (findings.overruns.length > 0) {
      const message =
        `${findings.overruns.length} box(es) with content running past their right edge:\n  ` +
        findings.overruns.join("\n  ");
      if (process.env.PROBE_ALLOW_OVERRUN === "1") {
        console.warn(`\n[warn] ${message}`);
      } else {
        throw new Error(
          `${message}\n(Set PROBE_ALLOW_OVERRUN=1 to render anyway. A figure ` +
            "that does not fit its cell should shrink or wrap inside it, never " +
            "hang over the border.)",
        );
      }
    }

    const newlyClipped = findings.clipped.filter(
      (f) => !CLIPPED_CONTENT_DEBT.has(f.slice(0, f.indexOf(" @ "))),
    );
    const clippedInDebt = findings.clipped.length - newlyClipped.length;
    if (clippedInDebt > 0) {
      const inDebt = [
        ...new Set(
          findings.clipped
            .map((f) => f.slice(0, f.indexOf(" @ ")))
            .filter((id) => CLIPPED_CONTENT_DEBT.has(id)),
        ),
      ];
      console.warn(
        `\n[warn] ${clippedInDebt} element(s) out of every scroll position's ` +
          `reach in ${inDebt.join(", ")}, which are known and allowed to ` +
          "fail. Set PROBE_ALLOW_CLIPPED=1 for the full list.",
      );
    }
    for (const id of CLIPPED_CONTENT_DEBT) {
      if (!configs.some((c) => c.widgetId === id)) continue;
      if (findings.clipped.some((f) => f.startsWith(`${id} @ `))) continue;
      console.warn(
        `\n[warn] ${id} is in CLIPPED_CONTENT_DEBT and reported nothing. ` +
          "Drop the entry so the next one cannot slip in under it.",
      );
    }
    if (newlyClipped.length > 0 || process.env.PROBE_ALLOW_CLIPPED === "1") {
      const listed =
        process.env.PROBE_ALLOW_CLIPPED === "1"
          ? findings.clipped
          : newlyClipped;
      const message =
        `${listed.length} element(s) drawn where no scroll position shows ` +
        "them, so the operator cannot see them at all:\n  " +
        listed.join("\n  ");
      if (process.env.PROBE_ALLOW_CLIPPED === "1") {
        console.warn(`\n[warn] ${message}`);
      } else {
        throw new Error(
          `${message}\n(Set PROBE_ALLOW_CLIPPED=1 to render anyway. For a ` +
            "declared mark the usual cause is a box that shrink-wraps its " +
            "content AND clips it, next to a child positioned outside it on " +
            "purpose: reserve the child's size on the clipping box. For content " +
            "the usual cause is a box that hides rather than scrolls holding " +
            "more than it can show, or a flexing section squeezed to nothing: " +
            "let the Panel body scroll it, or give the section a floor.)",
        );
      }
    }

    if (findings.clipSurvey.length > 0) {
      console.warn(
        `\n[clipping] ${findings.clipSurvey.length} box(es) holding more than they show. ` +
          "SCROLLS is reachable, and Panel.Glow says there is more. HIDES counts " +
          "a box's overflow, which a positioned or visually-hidden descendant can " +
          "raise with nothing out of reach; the clip gate is what says whether " +
          "anything is:\n  " +
          findings.clipSurvey.join("\n  "),
      );
    }

    if (findings.crushedGraphics.length > 0) {
      const message =
        `${findings.crushedGraphics.length} graphic(s) laid out at zero width or height, ` +
        "so they are in the DOM and paint nothing:\n  " +
        findings.crushedGraphics.join("\n  ");
      if (process.env.PROBE_ALLOW_CRUSHED_GRAPHICS === "1") {
        console.warn(`\n[warn] ${message}`);
      } else {
        throw new Error(
          `${message}\n(Set PROBE_ALLOW_CRUSHED_GRAPHICS=1 to render anyway. ` +
            "A crushed graphic is usually a flex row too narrow for an icon plus " +
            "its label: the icon's automatic minimum size is zero, so it is what " +
            "gives way.)",
        );
      }
    }

    // An uncaught exception during a render means the widget did not render.
    // Fail loudly rather than only logging: a crashed widget still writes a
    // PNG, just an empty one, and on a mostly-dark widget an empty frame
    // reads as a couple of percent of pixel drift. That is how a completely
    // blank kOS terminal once scored 1.90% and looked like a font-hinting
    // nudge. A render error must never be something you catch by eye.
    if (pageErrors.length > 0) {
      const unique = [...new Set(pageErrors)];
      throw new Error(
        `Widget render raised ${pageErrors.length} uncaught error(s); the renders are not trustworthy:\n  ${unique.join("\n  ")}`,
      );
    }
  } finally {
    await browser.close();
    await probeServer.close();
  }
}

/**
 * Render every (state × breakpoint) for one or more screen-level views in a
 * single Chromium session. The screen-entry bundle is built once and reused.
 *
 * The defining difference from `renderWidgets`: a screen owns the whole
 * viewport, so this resizes the page viewport per breakpoint (and toggles
 * touch emulation) rather than sizing `#root`. That is what makes a screen's
 * `@media (max-width: ...)` / `(pointer: coarse)` rules actually engage,
 * those match against the viewport + device, not an element's box. A fresh
 * browser context is created per breakpoint because `hasTouch` is a
 * context-level option (it can't be flipped on a live page).
 */
export async function renderScreens(
  configs: ScreenRenderConfig[],
): Promise<void> {
  if (configs.length === 0) {
    console.error("renderScreens: no screen configs provided");
    process.exit(1);
  }

  const probeHtmlOut = await prepareProbePage({
    ...PROBE_PAGES.screen,
    slug: configs.length === 1 ? configs[0].screenId : "screens",
  });
  const probeServer = await serveProbePage(probeHtmlOut);

  console.log("Launching Chromium...");
  const browser = await chromium.launch();
  try {
    for (const config of configs) {
      await renderOneScreen(browser, probeServer.url, config);
    }
  } finally {
    await browser.close();
    await probeServer.close();
  }
}

async function renderOneScreen(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  probeUrl: string,
  config: ScreenRenderConfig,
): Promise<void> {
  const outDir = resolve(LOCAL_DOCS, config.outPath);
  await mkdir(outDir, { recursive: true });
  await cleanArtifacts(outDir, ARTIFACT_EXTS);

  console.log(`\n── screen: ${config.screenId} ──`);
  let count = 0;
  for (const bp of config.breakpoints) {
    // hasTouch is a context-level option, a new context per breakpoint is
    // the only way to flip coarse-pointer emulation. deviceScaleFactor=2
    // mirrors the widget harness for crisp retina-density PNGs.
    const touch = bp.touch ?? bp.width <= 768;
    const context = await browser.newContext({
      viewport: { width: bp.width, height: bp.height },
      deviceScaleFactor: 2,
      hasTouch: touch,
      isMobile: touch,
      // Suppress prefers-reduced-motion-guarded pulses for deterministic shots.
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    page.on("pageerror", (err) => {
      console.error("  [page error]", err.message);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        console.error("  [console error]", msg.text());
      }
    });

    await installFixedClock(page);
    await page.goto(probeUrl, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => typeof window.__renderScreen === "function",
      undefined,
      { timeout: 10_000 },
    );

    for (const state of config.states) {
      await page.evaluate((p) => window.__renderScreen?.(p), {
        screenId: config.screenId,
        props: state.props,
      });
      const outName = `${state.name}--${bp.name}.png`;
      // Full-page screenshot (not `#root`) so the captured frame is exactly the breakpoint viewport: the whole point of a screen render.
      await page.screenshot({
        path: join(outDir, outName),
        animations: "disabled",
      });
      count++;
    }
    await context.close();
  }
  console.log(`Rendered ${count} screen shots → ${outDir}`);
}

/** Fraction the rendered aspect may drift from the authored one before it counts. */
const ASPECT_TOLERANCE = 0.02;

/**
 * Every `<svg>` under `#root` whose rendered box has lost the aspect ratio its
 * own width/height attributes asked for, reported as
 * `<id> asked W×H (aspect A), got W×H (aspect B) inside <parent> "text"`.
 *
 * This is the failure a screenshot cannot describe and a jsdom snapshot cannot
 * see. An `<svg>` carries the UA's `overflow: hidden`, which by CSS makes its
 * automatic minimum size zero, so as a flex item it is the first thing a
 * too-narrow row gives up: it shrinks towards `width: 0` while the sibling text
 * keeps every pixel it asked for. The element stays in the DOM, `visibility:
 * visible`, opacity 1, and paints a sliver or nothing. Both instruments this
 * project approves work with call that a pass, one because it has no layout
 * engine, one because a missing glyph on a dark panel is a handful of pixels.
 *
 * Aspect is the signal rather than absolute size, because a stylesheet is
 * entitled to override an icon's attributes (`width: 1em`) and does so in both
 * axes: the box changes, the ratio does not. Flex shrink acts on one axis only,
 * so distortion is specific to it. A graphic measuring 0×0 is genuinely hidden,
 * which is a legitimate render, not a defect.
 *
 * Only absolute width/height attributes carry a claim about shape. A diagram
 * sized `width="100%" height="100%"` fills whatever box it is given and its
 * attributes say nothing about the ratio, so it is skipped: parsing those as
 * `100`×`100` reported every responsive diagram in the tree as distorted.
 */
async function findCrushedGraphics(page: Page): Promise<string[]> {
  return page.evaluate((tolerance) => {
    const host = document.getElementById("root");
    if (!host) return [] as string[];
    // A regex literal rather than a named arrow helper: tsx's keepNames wraps
    // a named function in a `__name(...)` call that exists only in module scope,
    // and this body is serialized into the page without it.
    const ABSOLUTE = /^\s*\d+(\.\d+)?(px)?\s*$/;
    const out: string[] = [];
    for (const el of Array.from(host.querySelectorAll("svg[width][height]"))) {
      const rawW = el.getAttribute("width") ?? "";
      const rawH = el.getAttribute("height") ?? "";
      const asked = {
        w: ABSOLUTE.test(rawW) ? Number.parseFloat(rawW) : Number.NaN,
        h: ABSOLUTE.test(rawH) ? Number.parseFloat(rawH) : Number.NaN,
      };
      if (!(asked.w > 0) || !(asked.h > 0)) continue;
      const box = el.getBoundingClientRect();
      if (box.width === 0 && box.height === 0) continue;
      const wanted = asked.w / asked.h;
      const got =
        box.height === 0 ? Number.POSITIVE_INFINITY : box.width / box.height;
      if (Math.abs(got - wanted) <= wanted * tolerance) continue;
      const id =
        el.getAttribute("data-marker") ??
        el.getAttribute("data-icon") ??
        el.getAttribute("aria-label") ??
        "svg";
      const parent = el.parentElement;
      const near = (parent?.textContent ?? "").trim().slice(0, 24);
      out.push(
        `${id} asked ${asked.w}×${asked.h} (aspect ${wanted.toFixed(2)}), ` +
          `got ${box.width.toFixed(2)}×${box.height.toFixed(2)} (aspect ${got.toFixed(2)}) ` +
          `inside <${parent?.tagName.toLowerCase() ?? "?"}> "${near}"`,
      );
    }
    return out;
  }, ASPECT_TOLERANCE);
}

/**
 * Pixels two stacked siblings may share before it counts as a collision, big
 * enough to absorb sub-pixel layout rounding and a 1px border sitting on a
 * neighbour's edge, small enough that a line of text landing on a button is
 * always over it.
 */
const OVERLAP_TOLERANCE_PX = 2;

/**
 * Every pair of stacked siblings under `#root` that paint into the same pixels,
 * reported as `<a> "text" ⨯ <b> "text" overlap WxH inside <container>`.
 *
 * Normal flow is a stack: a block container's children, and a column flex
 * container's items, occupy disjoint bands down the page. Two of them sharing
 * pixels means one has painted outside its own box, and the widget is showing
 * an operator two sections at once. That is not a thing a screenshot diff
 * notices on a dark panel, and a jsdom snapshot cannot see it at all, because
 * both sections are present and correct in the markup: only the boxes collide.
 *
 * A container is measured by its painted extent, not its own border box, since
 * the whole failure mode is content escaping a box that was sized too small for
 * it. The walk unions in every descendant's rect and stops descending at any
 * element whose `overflow` clips (`hidden`/`clip`/`auto`/`scroll`), because a
 * clipping ancestor is exactly the promise that its content stays inside.
 *
 * Three kinds of overlap are deliberate and are left out rather than allowed
 * back in one by one:
 *
 * - Out-of-flow children: anything `absolute`/`fixed`/`sticky`, or `relative`
 *   with a real offset, has been told to leave the stack. A badge hung over a
 *   corner and a marker over a dial are both this.
 * - Out-of-flow descendants, for the same reason: a marker drawn over its own
 *   dial must not make the dial overlap the section below it.
 * - Grid and row-flex containers, which are entitled to place two children in
 *   one cell or one column.
 *
 * SVG is skipped outright, container and child alike. Its children are placed
 * by coordinate and layered by document order, so overlap is the medium rather
 * than a defect: the navball's bezel sits over its own horizon ribbon and every
 * marker glyph stacks a dozen shapes. Chromium reports `display: block` for
 * those elements, which is what made them look like a stack.
 */
const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
async function findOverlappingSections(page: Page): Promise<string[]> {
  return page.evaluate(
    ([tolerance, htmlNs]) => {
      const host = document.getElementById("root");
      if (!host) return [] as string[];
      const out: string[] = [];
      const containers: Element[] = [
        host,
        ...Array.from(host.querySelectorAll("*")),
      ];

      for (const container of containers) {
        if (container.namespaceURI !== htmlNs) continue;
        const cs = getComputedStyle(container);
        const stacks =
          cs.display === "block" ||
          cs.display === "flow-root" ||
          cs.display === "list-item" ||
          ((cs.display === "flex" || cs.display === "inline-flex") &&
            cs.flexDirection.startsWith("column"));
        if (!stacks) continue;

        type Box = { x0: number; y0: number; x1: number; y1: number };
        const kids: (Box & { el: Element; boxes: Box[] })[] = [];
        for (const child of Array.from(container.children)) {
          if (child.namespaceURI !== htmlNs) continue;
          const s = getComputedStyle(child);
          if (s.display === "none" || s.visibility === "hidden") continue;
          if (s.float !== "none") continue;
          if (s.position !== "static" && s.position !== "relative") continue;
          if (
            s.position === "relative" &&
            [s.top, s.right, s.bottom, s.left].some(
              (v) => v !== "auto" && v !== "0px",
            )
          ) {
            continue;
          }

          // Painted extent: this element unioned with every in-flow descendant
          // that is not sealed behind a clipping ancestor. An explicit stack
          // rather than recursion, and no named helpers: tsx's keepNames wraps a
          // named function in a `__name(...)` call that exists only in module
          // scope, and this body is serialized into the page without it.
          let x0 = Number.POSITIVE_INFINITY;
          let y0 = Number.POSITIVE_INFINITY;
          let x1 = Number.NEGATIVE_INFINITY;
          let y1 = Number.NEGATIVE_INFINITY;
          const stack: Element[] = [child];
          while (stack.length > 0) {
            const node = stack.pop();
            if (!node) continue;
            const ns = getComputedStyle(node);
            if (ns.display === "none" || ns.visibility === "hidden") continue;
            if (ns.opacity === "0") continue;
            if (
              node !== child &&
              (ns.position === "absolute" ||
                ns.position === "fixed" ||
                ns.position === "sticky")
            ) {
              continue;
            }
            const b = node.getBoundingClientRect();
            if (b.width > 0 && b.height > 0) {
              if (b.left < x0) x0 = b.left;
              if (b.top < y0) y0 = b.top;
              if (b.right > x1) x1 = b.right;
              if (b.bottom > y1) y1 = b.bottom;
            }
            if (
              /hidden|clip|auto|scroll/.test(`${ns.overflowX} ${ns.overflowY}`)
            ) {
              continue;
            }
            for (const grandchild of Array.from(node.children)) {
              stack.push(grandchild);
            }
          }
          if (x1 <= x0 || y1 <= y0) continue;
          // An inline box that has WRAPPED occupies one fragment per line, and
          // `getBoundingClientRect` returns their union: a rectangle covering
          // every line it touches, full container width, describing no area it
          // actually paints. Two such phrases sitting side by side on one line
          // then read as a collision. Where the child is fragmented, compare its
          // fragments instead of that union. Everything else (the overwhelming
          // majority) keeps the one box and the cheap single comparison.
          const fragments = child.getClientRects();
          const boxes =
            fragments.length > 1
              ? Array.from(fragments).map((r) => ({
                  x0: r.left,
                  y0: r.top,
                  x1: r.right,
                  y1: r.bottom,
                }))
              : [{ x0, y0, x1, y1 }];
          kids.push({ el: child, x0, y0, x1, y1, boxes });
        }

        for (let i = 0; i < kids.length; i++) {
          for (let j = i + 1; j < kids.length; j++) {
            const a = kids[i];
            const b = kids[j];
            // Cheap union pre-filter: unions can only over-report, so a miss here is a real miss and the per-fragment pass below never runs.
            if (
              Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) <= tolerance ||
              Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) <= tolerance
            ) {
              continue;
            }
            let ox = 0;
            let oy = 0;
            for (const ab of a.boxes) {
              for (const bb of b.boxes) {
                const fx = Math.min(ab.x1, bb.x1) - Math.max(ab.x0, bb.x0);
                const fy = Math.min(ab.y1, bb.y1) - Math.max(ab.y0, bb.y0);
                if (fx <= tolerance || fy <= tolerance) continue;
                if (fx * fy > ox * oy) {
                  ox = fx;
                  oy = fy;
                }
              }
            }
            if (ox === 0) continue;
            const label = [a, b].map((k) => {
              const tag = k.el.tagName.toLowerCase();
              const text = (k.el.textContent ?? "").replace(/\s+/g, " ").trim();
              // The id when there is one: a pair of unlabelled wrapper divs, or
              // two SVG groups, reports as `<div> "" x <div> ""` and names
              // nothing an author could go and look at.
              const id = k.el.id ? `#${k.el.id}` : "";
              return `<${tag}${id}> "${text.slice(0, 32)}"`;
            });
            out.push(
              `${label[0]} ⨯ ${label[1]} overlap ` +
                `${ox.toFixed(1)}×${oy.toFixed(1)}px inside ` +
                `<${container.tagName.toLowerCase()}>`,
            );
          }
        }
      }
      return out;
    },
    [OVERLAP_TOLERANCE_PX, HTML_NS] as const,
  );
}

/**
 * Every pair of SVG `<text>` elements under `#root` whose drawn glyphs share
 * pixels, reported as `"a" ⨯ "b" overlap WxHpx`.
 *
 * {@link findOverlappingSections} skips SVG outright, because shapes layered by
 * document order overlap by design. Text is the exception: two captions drawn
 * on top of each other are unreadable, whichever is on top, and no chart
 * layers its labels deliberately. A chart's legend chip, its threshold
 * captions and its tick labels are all `<text>`, so this is the walk that sees
 * one chart caption land on another.
 *
 * Each text is its own box carried through its transform, so rotated text is
 * the slanted rectangle it is drawn as, and an overlap must exceed the same
 * tolerance, so lines set tight against each other do not report.
 */
async function findOverlappingSvgText(
  page: Page,
  shapes = false,
): Promise<string[]> {
  // The transpiler wraps a named helper in `__name`, which the page does not have.
  await page.evaluate("window.__name = window.__name || ((f) => f)");
  return page.evaluate(
    ([tolerance, withShapes]) => {
      const host = document.getElementById("root");
      if (!host) return [] as string[];
      type Item = {
        text: string;
        id: string;
        quad: number[][];
        svg: Element | null;
      };
      const items: Item[] = [];
      for (const el of Array.from(host.querySelectorAll("svg text"))) {
        const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
        if (text === "") continue;
        let hidden = false;
        for (let n: Element | null = el; n && n !== host; n = n.parentElement) {
          const s = getComputedStyle(n);
          if (
            s.display === "none" ||
            s.visibility === "hidden" ||
            s.opacity === "0"
          ) {
            hidden = true;
            break;
          }
        }
        if (hidden) continue;
        const box = (el as SVGGraphicsElement).getBBox();
        const toScreen = (el as SVGGraphicsElement).getScreenCTM();
        if (box.width <= 0 || box.height <= 0 || !toScreen) continue;
        // The text's own box carried through its transform, so rotated text is the slanted rectangle it is drawn as and not the larger upright box around it.
        const quad: number[][] = [];
        for (const [cx, cy] of [
          [box.x, box.y],
          [box.x + box.width, box.y],
          [box.x + box.width, box.y + box.height],
          [box.x, box.y + box.height],
        ]) {
          quad.push([
            toScreen.a * cx + toScreen.c * cy + toScreen.e,
            toScreen.b * cx + toScreen.d * cy + toScreen.f,
          ]);
        }
        items.push({
          text,
          id: el.id ? `#${el.id}` : "",
          quad,
          svg: el.closest("svg"),
        });
      }
      const out: string[] = [];
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i];
          const b = items[j];
          // Separating axis test over each rectangle's two edge directions; the least overlap along any of them is how far one box sits into the other.
          let depth = Number.POSITIVE_INFINITY;
          for (const quad of [a.quad, b.quad]) {
            for (let k = 0; k < 2; k++) {
              const ex = quad[k + 1][0] - quad[k][0];
              const ey = quad[k + 1][1] - quad[k][1];
              const len = Math.hypot(ex, ey) || 1;
              const nx = -ey / len;
              const ny = ex / len;
              let aMin = Number.POSITIVE_INFINITY;
              let aMax = Number.NEGATIVE_INFINITY;
              let bMin = Number.POSITIVE_INFINITY;
              let bMax = Number.NEGATIVE_INFINITY;
              for (const pt of a.quad) {
                const d = pt[0] * nx + pt[1] * ny;
                aMin = Math.min(aMin, d);
                aMax = Math.max(aMax, d);
              }
              for (const pt of b.quad) {
                const d = pt[0] * nx + pt[1] * ny;
                bMin = Math.min(bMin, d);
                bMax = Math.max(bMax, d);
              }
              depth = Math.min(
                depth,
                Math.min(aMax, bMax) - Math.max(aMin, bMin),
              );
            }
          }
          if (depth <= tolerance) continue;
          out.push(
            `<text${a.id}> "${a.text.slice(0, 32)}" ⨯ <text${b.id}> "${b.text.slice(0, 32)}" overlap ` +
              `${depth.toFixed(1)}px`,
          );
        }
      }
      // A caption against the chart's own lines and marks: sample each line, polyline and circle of the same drawing and report one that runs through the caption's box.
      const inside = (item: Item, x: number, y: number): boolean => {
        const [q0, q1, , q3] = item.quad;
        const e1x = q1[0] - q0[0];
        const e1y = q1[1] - q0[1];
        const e2x = q3[0] - q0[0];
        const e2y = q3[1] - q0[1];
        const w = Math.hypot(e1x, e1y);
        const h = Math.hypot(e2x, e2y);
        if (w === 0 || h === 0) return false;
        const u = ((x - q0[0]) * e1x + (y - q0[1]) * e1y) / w;
        const v = ((x - q0[0]) * e2x + (y - q0[1]) * e2y) / h;
        return (
          u > tolerance &&
          u < w - tolerance &&
          v > tolerance &&
          v < h - tolerance
        );
      };
      const shapePoints = (shape: Element): number[][] => {
        const toScreen = (shape as SVGGraphicsElement).getScreenCTM();
        if (!toScreen) return [];
        const map = (x: number, y: number): number[] => [
          toScreen.a * x + toScreen.c * y + toScreen.e,
          toScreen.b * x + toScreen.d * y + toScreen.f,
        ];
        const along = (a: number[], b: number[]): number[][] => {
          const pts: number[][] = [];
          const n = Math.max(
            2,
            Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 1.5),
          );
          for (let i = 0; i <= n; i++) {
            pts.push([
              a[0] + ((b[0] - a[0]) * i) / n,
              a[1] + ((b[1] - a[1]) * i) / n,
            ]);
          }
          return pts;
        };
        const tag = shape.tagName.toLowerCase();
        if (tag === "line") {
          const num = (k: string) => Number(shape.getAttribute(k) ?? 0);
          return along(map(num("x1"), num("y1")), map(num("x2"), num("y2")));
        }
        if (tag === "polyline") {
          const raw = (shape.getAttribute("points") ?? "")
            .trim()
            .split(/[\s,]+/)
            .map(Number);
          const pts: number[][] = [];
          for (let i = 0; i + 3 < raw.length; i += 2) {
            pts.push(
              ...along(map(raw[i], raw[i + 1]), map(raw[i + 2], raw[i + 3])),
            );
          }
          return pts;
        }
        if (tag === "circle") {
          const cx = Number(shape.getAttribute("cx") ?? 0);
          const cy = Number(shape.getAttribute("cy") ?? 0);
          const r = Number(shape.getAttribute("r") ?? 0);
          const pts: number[][] = [];
          for (let i = 0; i < 48; i++) {
            const t = (i / 48) * Math.PI * 2;
            pts.push(map(cx + r * Math.cos(t), cy + r * Math.sin(t)));
          }
          pts.push(map(cx, cy));
          return pts;
        }
        return [];
      };
      for (const item of items) {
        if (!withShapes || !item.svg) continue;
        for (const shape of Array.from(
          item.svg.querySelectorAll("line, polyline, circle"),
        )) {
          if (shape.closest("text") || shape.closest("[aria-hidden='true']"))
            continue;
          const stroke = shape.getAttribute("stroke");
          const fill = shape.getAttribute("fill");
          if (
            (stroke === null || stroke === "none") &&
            (fill === null || fill === "none")
          )
            continue;
          if (shapePoints(shape).some(([x, y]) => inside(item, x, y))) {
            out.push(
              `<text${item.id}> "${item.text.slice(0, 32)}" ⨯ <${shape.tagName.toLowerCase()}${shape.id ? `#${shape.id}` : ""}> drawn through the caption`,
            );
          }
        }
      }
      return out;
    },
    [OVERLAP_TOLERANCE_PX, shapes] as const,
  );
}

/**
 * A box short enough to swallow a descender rather than a line of text. Clipping
 * that matters costs a whole reading; a pixel or two is antialiasing and the
 * rounding a fractional line height leaves behind.
 */
const CLIP_TOLERANCE_PX = 4;

/**
 * Does any widget hide its own content inside a box the operator cannot scroll?
 *
 * The sibling question to {@link findOverlappingSections}, and not the same one:
 * that asks whether two sections paint into one place, which says nothing about
 * a reading that fell off the bottom of a tile. A widget that clips renders,
 * asserts and diffs green, so nothing else in the tree fails on it.
 *
 * Reported only where the content is unreachable. An `auto` or `scroll` box is
 * somebody's scroller and its content is one gesture away; a single line cut
 * short under `text-overflow: ellipsis` is the documented last resort several
 * kit primitives take at narrow widths, and both are design rather than defect.
 * What is left is a box told to hide, holding more than it shows, with no way
 * to reach the rest.
 *
 * Meaningful at the fixed tile size only. The full-content capture path grows
 * the box until nothing is clipped, which is the same reason the overlap gate
 * renders tiles.
 *
 * Its caller refuses rather than relying on this paragraph. The sentence above
 * was here first and I still ran the detector through the review path and read
 * its zero as a clean widget: when you are running something you are not
 * reading it, so adjacency in a file is not a delivery mechanism.
 */
export async function surveyClippedContent(page: Page): Promise<string[]> {
  return page.evaluate(
    ([tolerance, htmlNs]) => {
      const host = document.getElementById("root");
      if (!host) return [] as string[];
      const out: string[] = [];

      for (const el of [host, ...Array.from(host.querySelectorAll("*"))]) {
        if (el.namespaceURI !== htmlNs) continue;
        const cs = getComputedStyle(el);

        const hidesY = cs.overflowY === "hidden" || cs.overflowY === "clip";
        const hidesX = cs.overflowX === "hidden" || cs.overflowX === "clip";
        const scrollsY = cs.overflowY === "auto" || cs.overflowY === "scroll";
        const scrollsX = cs.overflowX === "auto" || cs.overflowX === "scroll";
        const clipsY = hidesY || scrollsY;
        const clipsX = hidesX || scrollsX;
        if (!clipsY && !clipsX) continue;

        // One line cut short with an ellipsis is a truncation the author asked for and the reader can see happening.
        if (cs.textOverflow === "ellipsis" && cs.whiteSpace === "nowrap") {
          continue;
        }

        /*
         * A visually-hidden label: the screen-reader-only pattern is a box
         * collapsed to about a pixel with its overflow hidden, so it clips its
         * own text on purpose and every single one of them would report. This
         * is not a size threshold on the finding, it is how that pattern is
         * recognised, since a box this small shows nothing to a sighted reader
         * either way.
         */
        if (el.clientWidth <= 2 || el.clientHeight <= 2) continue;

        const overY = clipsY ? el.scrollHeight - el.clientHeight : 0;
        const overX = clipsX ? el.scrollWidth - el.clientWidth : 0;
        if (overY <= tolerance && overX <= tolerance) continue;

        const tag = el.tagName.toLowerCase();
        const id = el.id ? `#${el.id}` : "";
        const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
        const axis = [
          overY > tolerance ? `${overY}px below` : "",
          overX > tolerance ? `${overX}px beyond the right edge` : "",
        ]
          .filter(Boolean)
          .join(" and ");
        /*
         * Two verdicts, because they are different questions and only a person
         * can weigh the second. HIDES is a box told to hide that holds more
         * than it shows. SCROLLS is reachable and has an affordance (the panel
         * body's scrollbar is suppressed, and Panel.Glow shows there is more),
         * so it is worth reporting because a reading below the fold is easy to
         * miss, not because it is a defect.
         */
        const verb =
          (overY > tolerance && hidesY) || (overX > tolerance && hidesX)
            ? "hides"
            : "scrolls";
        out.push(`<${tag}${id}> ${verb} ${axis}: "${text.slice(0, 48)}"`);
      }
      return out;
    },
    [CLIP_TOLERANCE_PX, HTML_NS] as const,
  );
}

/**
 * What overflows a tile sideways: with `scrollers`, every box under `#root`
 * that scrolls or clips and holds content wider than itself, and with
 * `selector`, every match hanging off either edge of the tile. The left edge is
 * the one no scroll reaches.
 */
async function findSidewaysOverflow(
  page: Page,
  asked: { scrollers: boolean; selector: string | undefined },
): Promise<string[]> {
  return page.evaluate(({ scrollers, selector }) => {
    const host = document.getElementById("root");
    if (!host) return [] as string[];
    const out: string[] = [];
    const tile = host.getBoundingClientRect();
    if (scrollers) {
      for (const el of [host, ...Array.from(host.querySelectorAll("*"))]) {
        const style = getComputedStyle(el);
        // A select or a field scrolls its own words, and an ellipsis is a cut the reader can see.
        if (el.matches("select, input, textarea")) continue;
        if (style.textOverflow === "ellipsis") continue;
        if (style.overflowX === "visible" || el.clientWidth <= 2) continue;
        const over = el.scrollWidth - el.clientWidth;
        if (over <= 1) continue;
        out.push(
          `<${el.tagName.toLowerCase()}> is ${over}px wider than its ${el.clientWidth}px: "${(el.textContent ?? "").slice(0, 40)}"`,
        );
      }
    }
    if (selector !== undefined) {
      const matches = Array.from(host.querySelectorAll(selector));
      if (matches.length === 0) out.push(`nothing matches "${selector}"`);
      for (const el of matches) {
        const box = el.getBoundingClientRect();
        const past = Math.max(tile.left - box.left, box.right - tile.right);
        if (past <= 0.5) continue;
        out.push(
          `"${(el.textContent ?? "").slice(0, 30)}" hangs ${past.toFixed(0)}px off the tile`,
        );
      }
    }
    return out;
  }, asked);
}

/** Plants a tile with each kind of sideways overflow and refuses to start unless both are reported. */
async function proveSidewaysDetectorWorks(page: Page): Promise<void> {
  await page.evaluate(() => {
    const host = document.getElementById("root");
    if (!host)
      throw new Error("Probe: #root missing before the sideways check");
    host.style.width = "60px";
    host.innerHTML = `
      <div style="width:60px;overflow:auto"><div style="width:90px">scrolls</div></div>
      <span id="sideways-selfcheck" style="display:inline-block;margin-left:-10px">hangs</span>`;
  });
  const found = await findSidewaysOverflow(page, {
    scrollers: true,
    selector: "#sideways-selfcheck",
  });
  await page.evaluate(() => {
    const host = document.getElementById("root");
    host?.replaceChildren();
    if (host) host.style.width = "";
  });
  if (
    !found.some((f) => f.includes("wider than")) ||
    !found.some((f) => f.includes("off the tile"))
  ) {
    throw new Error(
      "The sideways detector is BLIND: a planted overflow was not reported, so a clean run proves nothing about the tiles.",
    );
  }
}

/**
 * Every drawn box (a border or a fill) under `#root` whose content runs past
 * its own right edge while the box lets it show, so a figure hangs out of the
 * cell that is meant to hold it, or a mark sits on the border.
 *
 * Separate from {@link findOverlappingSections}, which compares siblings and
 * so cannot see a single child wider than its parent. A box that hides or
 * scrolls its overflow is somebody's decision and is skipped; so is SVG.
 */
async function findOverrunningBoxes(page: Page): Promise<string[]> {
  return page.evaluate(
    ([tolerance, htmlNs]) => {
      const host = document.getElementById("root");
      if (!host) return [] as string[];
      const out: string[] = [];
      for (const el of Array.from(host.querySelectorAll("*"))) {
        if (el.namespaceURI !== htmlNs) continue;
        const cs = getComputedStyle(el);
        if (cs.overflowX !== "visible") continue;
        const drawn =
          parseFloat(cs.borderRightWidth) > 0 ||
          (cs.backgroundColor !== "rgba(0, 0, 0, 0)" &&
            cs.backgroundColor !== "transparent");
        if (!drawn || el.clientWidth <= 2) continue;
        const over = el.scrollWidth - el.clientWidth;
        if (over <= tolerance) continue;
        const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
        if (text === "") continue;
        out.push(
          `<${el.tagName.toLowerCase()}> "${text.slice(0, 40)}" runs ${over}px past the right edge of its box`,
        );
      }
      return out;
    },
    [1, HTML_NS] as const,
  );
}

/**
 * Plants a box a figure runs out of, a box that hides its overflow and a box
 * the figure fits, and refuses to start unless only the first is reported.
 */
async function proveOverrunDetectorWorks(page: Page): Promise<void> {
  await page.evaluate(() => {
    const host = document.getElementById("root");
    if (!host) throw new Error("Probe: #root missing before the overrun check");
    const box = document.createElement("div");
    box.id = "overrun-detector-selfcheck";
    const base = "width:60px;border:1px solid #888;white-space:nowrap;";
    box.innerHTML = `
      <div id="fires-overrun" style="${base}">-5.08 EC/s and more</div>
      <div id="quiet-hidden" style="${base}overflow:hidden">-5.08 EC/s hidden</div>
      <div id="quiet-fits" style="${base}">-5.08</div>`;
    host.appendChild(box);
  });
  const found = await findOverrunningBoxes(page);
  await page.evaluate(() =>
    document.getElementById("overrun-detector-selfcheck")?.remove(),
  );
  // The report names the box by its text, so the three are told apart by what they hold.
  const fired = found.some((f) => f.includes("and more"));
  if (!fired) {
    throw new Error(
      "The box-overrun detector is BLIND: a figure wider than its bordered box was not reported, so a clean run proves nothing about the widgets.\n" +
        `What it did report: ${found.length === 0 ? "nothing" : found.join("; ")}`,
    );
  }
  if (found.length !== 1) {
    throw new Error(
      "The box-overrun detector reported a box that hides its overflow or fits its content:\n  " +
        found.join("\n  "),
    );
  }
}

/**
 * Plants known layouts in the probe page and checks the overlap detector's
 * verdict on each one, before a single widget is rendered.
 *
 * A detector that cannot see its own failure reports zero and zero reads as a
 * pass, which is the shape of every instrument this project has been burned by.
 * So the run refuses to start unless the detector both fires on a deliberately
 * broken stack and stays quiet on each kind of overlap that is somebody's
 * design: an absolutely-positioned badge hung over the section below it, a
 * relatively-offset element shifted onto its neighbour, a grid stacking two
 * children in one cell, and layered SVG shapes.
 *
 * Every case sits in its own absolutely-positioned wrapper. Out-of-flow siblings
 * are never compared to each other, so the case that is supposed to overflow
 * cannot leak a finding onto the case below it, while the children inside each
 * wrapper are still scanned normally.
 */
async function proveOverlapDetectorWorks(page: Page): Promise<void> {
  await page.evaluate(() => {
    const host = document.getElementById("root");
    if (!host) throw new Error("Probe: #root missing before the overlap check");
    const box = document.createElement("div");
    box.id = "overlap-detector-selfcheck";
    // Every planted element carries an id, and the id is what the detector's
    // report names. Text alone was not enough: SVG groups have none, so the
    // `quiet-svg` arm silently matched nothing and passed while the detector was
    // reporting 402 SVG overlaps across navball's renders alone.
    //
    // The layered-SVG case sits in a FLEX container, matching every real one: a
    // flex item is blockified, so an svg's default inline display becomes block
    // and the element looks like a stack. In a plain block parent it stays
    // inline, is skipped for THAT reason, and the namespace guard goes untested.
    box.innerHTML = `
      <div style="position:absolute;top:0;left:0;width:200px">
        <div id="fires-overflow" style="height:20px"><div style="height:60px">block</div></div>
        <div id="fires-victim" style="height:40px">below</div>
      </div>
      <div style="position:absolute;top:200px;left:0;width:200px">
        <div id="quiet-badge-host" style="height:20px;position:relative">
          <div style="position:absolute;top:0;height:60px">badge</div>
        </div>
        <div id="quiet-badge-neighbour" style="height:40px">below</div>
      </div>
      <div style="position:absolute;top:400px;left:0;width:200px">
        <div id="quiet-offset" style="height:20px;position:relative;top:40px">shifted</div>
        <div id="quiet-offset-neighbour" style="height:40px">below</div>
      </div>
      <div style="position:absolute;top:600px;left:0;width:200px;display:grid">
        <div id="quiet-grid-a" style="grid-area:1/1;height:40px">a</div>
        <div id="quiet-grid-b" style="grid-area:1/1;height:40px">b</div>
      </div>
      <div style="position:absolute;top:800px;left:0;display:flex">
        <svg width="40" height="40" viewBox="0 0 40 40" aria-label="layered">
          <g id="quiet-svg-under"><rect width="40" height="40" fill="#111"></rect></g>
          <g id="quiet-svg-over"><circle cx="20" cy="20" r="18" fill="#222"></circle></g>
        </svg>
      </div>
      <div style="position:absolute;top:900px;left:0;display:flex">
        <svg width="240" height="64" aria-label="captions">
          <line id="fires-line" x1="0" y1="10" x2="240" y2="10" stroke="#888" stroke-width="1"></line>
          <text id="fires-text-a" x="4" y="14" font-size="10">Pressure (Duna)</text>
          <text id="fires-text-b" x="40" y="14" font-size="10">At 1 km: 4.66 kPa</text>
          <text id="quiet-text-a" x="4" y="40" font-size="10">Pressure (Duna)</text>
          <text id="quiet-text-b" x="4" y="54" font-size="10">At 1 km: 4.66 kPa</text>
          <text id="quiet-rot-a" transform="translate(120 58) rotate(-45)" font-size="10">AAAAAAAAAA</text>
          <text id="quiet-rot-b" transform="translate(150 58) rotate(-45)" font-size="10">AAAAAAAAAA</text>
        </svg>
      </div>`;
    host.appendChild(box);
  });
  const found = await findOverlappingSections(page);
  const foundText = await findOverlappingSvgText(page, true);
  await page.evaluate(() =>
    document.getElementById("overlap-detector-selfcheck")?.remove(),
  );

  const fired = found.some(
    (f) => f.includes("fires-overflow") && f.includes("fires-victim"),
  );
  const misfired = [...found, ...foundText].filter((f) => f.includes("quiet-"));
  if (
    !foundText.some(
      (f) => f.includes("fires-text-a") && f.includes("fires-text-b"),
    )
  ) {
    throw new Error(
      "The SVG text-overlap detector is BLIND: two captions drawn over each " +
        "other were not reported, so a clean run proves nothing about the charts.\n" +
        `What it did report: ${foundText.length === 0 ? "nothing" : foundText.join("; ")}`,
    );
  }
  if (
    !foundText.some(
      (f) => f.includes("fires-text-a") && f.includes("fires-line"),
    )
  ) {
    throw new Error(
      "The caption-against-line detector is BLIND: a line drawn through a caption was not reported, so a clean run proves nothing about the charts.\n" +
        `What it did report: ${foundText.length === 0 ? "nothing" : foundText.join("; ")}`,
    );
  }
  if (!fired) {
    throw new Error(
      "The stacked-overlap detector is BLIND: a deliberately broken stack " +
        "(a 60px block inside a 20px box, painting onto the section below it) " +
        "was not reported, so a clean run proves nothing about the widgets.\n" +
        `What it did report: ${found.length === 0 ? "nothing" : found.join("; ")}`,
    );
  }
  if (misfired.length > 0) {
    throw new Error(
      "The stacked-overlap detector reported overlap that is somebody's " +
        "design, so its verdict on a widget cannot be trusted either:\n  " +
        misfired.join("\n  "),
    );
  }
}

/**
 * Every element under `#root` that an operator reads, or that its author
 * declared must be seen, and that no scroll position can show, because a box
 * that hides its overflow leaves none of it visible.
 *
 * The inverse of {@link findOverlappingSections}, and a separate walk rather
 * than a widening of it, because the two rules that make that one correct are
 * exactly what blind it here:
 *
 * - it stops descending at a clipping ancestor, on the sound reasoning that
 *   such an ancestor is a promise its content stays inside. That is the promise
 *   being broken, so this walk descends through them and looks at what is
 *   inside
 * - it skips out-of-flow children, because a badge over a corner is design.
 *   Absolute positioning is how an element is put deliberately outside its
 *   parent's box, which is precisely the arrangement a clipping grandparent
 *   destroys, so this walk includes them
 *
 * The specimen: a `Meter`'s held dot, absolutely positioned at
 * `left: 100%` of the quantity so it costs the column no width, inside a
 * `Meter__Value` that is `flex: 0 0 auto` (so it shrink-wraps, leaving no
 * slack) and `overflow: hidden` (for text truncation). Measured through this
 * harness's own render path: the dot sat at x=342..346 against a clipper ending
 * at 340, six pixels wholly outside. DOM correct, component correct, suite
 * green, nothing on screen.
 *
 * ## Why entirely hidden, and not "any pixel lost"
 *
 * `overflow: hidden` plus `text-overflow: ellipsis` is how this codebase
 * truncates on purpose, and a truncated phrase loses pixels by design while
 * staying readable and signalled. Firing on partial loss would report every one
 * of those, and a gate that reports design is a gate that gets switched off.
 *
 * An element with no visible pixels is a different statement: whatever it was
 * for, the operator cannot act on it, and there is no reading under which that
 * was intended. If it were meant to be absent it would not be rendered.
 *
 * `auto` and `scroll` do not hide on their own. A scroller brings whatever it
 * holds into its viewport, so the walk widens the region an element could be
 * seen in by however far the scroller can move it, narrows that to the
 * scroller's viewport, and carries on climbing. A scroller whose viewport is
 * itself clipped by an outer box that hides (a Panel body squeezed taller than
 * its root) scrolls some of its content only into pixels nobody sees, and a
 * scroller squeezed to no height shows nothing at any position; both are
 * reported.
 *
 * ## Scope: content and declared marks, and the one thing left to a declaration
 *
 * content is an element holding text of its own, an image, a canvas, a form
 * control, or the outermost element of a drawing. Asked of all of it, the walk
 * finds content that overflowed a box that hides: a fit-to-size body whose
 * content outgrew the tile, a squeezed section, a label crushed to no width.
 * None of that is marked and none of it can be brought back.
 *
 * Content that has been positioned or transformed inside the box that hides it
 * is left alone. A tape's far heading labels and a pannable graph's far nodes
 * are absolutely positioned, wholly outside a clipping ancestor, and correct,
 * because a tape and a pannable graph are windows onto something larger. They
 * are geometrically identical to a defect, so the intent has to come from the
 * component: an element carrying `data-held-mark` is asked about wherever
 * it is drawn, which is how a `Meter` dot was found.
 *
 * Stated so the gate's green is read as "nothing an operator reads is out of
 * every scroll position's reach, bar what sits in a positioned window" and not
 * as "nothing is clipped": text cut short by an ellipsis still shows the
 * ellipsis, and a phrase half past an edge still shows its other half.
 */
/**
 * Widgets that already draw content, or a declared mark, where no scroll
 * position shows it. Shrink-only: a widget not named here fails the render.
 *
 * The key is the widget id and not a count, because a count moves with the
 * number of scenes and tile sizes the widget is rendered at, and neither of
 * those says anything about whether the defect is still there.
 *
 * An entry is a layout change inside a widget this harness does not own, so it
 * is the widget's author who removes it. An entry naming a widget that no
 * longer exists protects nothing and the gate stays strict for every real id,
 * which is the safe direction to be wrong in.
 */
const CLIPPED_CONTENT_DEBT = new Set<string>([]);

async function findClippedContent(page: Page): Promise<string[]> {
  return page.evaluate(
    ([htmlNs, svgNs]) => {
      const host = document.getElementById("root");
      if (!host) return [] as string[];
      const out: string[] = [];

      for (const el of Array.from(host.querySelectorAll("*"))) {
        /*
         * Two kinds of element are asked about. A DECLARED mark is one whose
         * author says it must be seen where it is drawn. CONTENT is anything an
         * operator reads: an element holding text of its own, an image, a
         * canvas, a form control, or the outermost element of a drawing.
         */
        const declared =
          el.namespaceURI === htmlNs && el.hasAttribute("data-held-mark");
        const content =
          !declared &&
          (el.namespaceURI === svgNs
            ? el.localName === "svg" &&
              el.parentElement?.namespaceURI === htmlNs
            : el.namespaceURI === htmlNs &&
              (/^(img|canvas|input|select|textarea)$/.test(el.localName) ||
                Array.from(el.childNodes).some(
                  (n) =>
                    n.nodeType === Node.TEXT_NODE &&
                    (n.textContent ?? "").trim() !== "",
                )));
        if (!declared && !content) continue;

        const s = getComputedStyle(el);
        /* Not rendered at all is a legitimate way to say "nothing here". This
           gate is about things that ARE drawn and cannot be seen. */
        if (s.display === "none" || s.visibility === "hidden") continue;
        if (s.opacity === "0") continue;
        /* Viewport-relative, so an ancestor's box says nothing about it. */
        if (s.position === "fixed") continue;
        /*
         * The visually-hidden idiom: `position: absolute`, 1x1, `clip:
         * rect(0,0,0,0)`, parked outside the visible area ON PURPOSE so
         * assistive tech reads it and the eye does not. ui-kit's
         * `VisuallyHidden` is exactly this, and every spoken unit expansion in
         * the kit ("metres per second", "funds per day") is one.
         */
        if (s.clip !== "auto" && s.clip !== "") continue;
        const box = el.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) continue;

        /*
         * The region the element COULD be seen in, narrowed at every box that
         * clips it. A scroll container first widens it by however far the
         * content can travel inside it, both ways from where it sits now, and
         * then narrows it to its own viewport, so content anywhere in a scroller
         * counts as reachable exactly when some scroll position shows it. The
         * walk does NOT stop at the scroller: a scroller taller than a box that
         * hides its own overflow has a viewport the operator never sees, and
         * whatever scrolls only into that part is out of reach.
         */
        let left = box.left;
        let right = box.right;
        let top = box.top;
        let bottom = box.bottom;
        /* Set once the element or an ancestor has been moved out of flow or
           transformed below the box being asked about. */
        let moved = s.position === "absolute" || s.transform !== "none";
        for (let anc = el.parentElement; anc; anc = anc.parentElement) {
          const as = getComputedStyle(anc);
          if (as.opacity === "0") break;
          /* The same subtree rule as the element's own `clip` above: a
             visually-hidden block's descendants are not drawn either. */
          if (as.clip === "rect(0px, 0px, 0px, 0px)") break;
          const hidesX = /^(hidden|clip)$/.test(as.overflowX);
          const hidesY = /^(hidden|clip)$/.test(as.overflowY);
          const scrollsX = /^(auto|scroll)$/.test(as.overflowX);
          const scrollsY = /^(auto|scroll)$/.test(as.overflowY);
          if (hidesX || hidesY || scrollsX || scrollsY) {
            /*
             * Undeclared content that has been positioned or transformed inside
             * a box that hides is a window onto something larger: a tape's
             * heading labels, a pannable graph's far nodes. Geometrically those
             * are identical to a defect, and only a declaration can tell them
             * apart, so they are left to it.
             */
            if (!declared && moved && (hidesX || hidesY)) break;
            const rect = anc.getBoundingClientRect();
            /*
             * An SVG element has no CSS box, so Firefox reports its client
             * size, and its border, as zero where Chromium reports the drawn
             * size. A `<foreignObject>` clips what it holds, which makes it one
             * of these, so its drawn rectangle stands in for the client box.
             */
            const svgBox = anc instanceof SVGElement;
            const clientW = svgBox ? rect.width : anc.clientWidth;
            const clientH = svgBox ? rect.height : anc.clientHeight;
            const clipLeft = rect.left + (svgBox ? 0 : anc.clientLeft);
            const clipTop = rect.top + (svgBox ? 0 : anc.clientTop);
            if (scrollsX) {
              left -= anc.scrollWidth - anc.clientWidth - anc.scrollLeft;
              right += anc.scrollLeft;
            }
            if (scrollsY) {
              top -= anc.scrollHeight - anc.clientHeight - anc.scrollTop;
              bottom += anc.scrollTop;
            }
            if (hidesX || scrollsX) {
              left = Math.max(left, clipLeft);
              right = Math.min(right, clipLeft + clientW);
            }
            if (hidesY || scrollsY) {
              top = Math.max(top, clipTop);
              bottom = Math.min(bottom, clipTop + clientH);
            }
            const goneX = right - left <= 0.5;
            const goneY = bottom - top <= 0.5;
            if (goneX || goneY) {
              /*
               * A phrase cut short by an ellipsis on a box with room to draw
               * the ellipsis: whatever the cut removed, the reader can see that
               * something was, which is the truncation this codebase asks for
               * on purpose. A box too narrow for the glyph says nothing, so it
               * still counts.
               */
              if (
                goneX &&
                !goneY &&
                hidesX &&
                as.textOverflow === "ellipsis" &&
                clientW >= 0.6 * Number.parseFloat(as.fontSize)
              ) {
                break;
              }
              const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
              out.push(
                /* Both descriptions inlined: a named arrow inside a
                   page.evaluate is wrapped by tsx keepNames with a __name()
                   helper that does not exist in the page, and throws. */
                `<${el.localName}${el.id ? `#${el.id}` : ""}>` +
                  `${text ? ` "${text.slice(0, 32)}"` : ""}` +
                  `${declared ? " (declared mark)" : ""}` +
                  ` is out of reach ${goneX ? "horizontally" : "vertically"} ` +
                  `inside <${anc.localName}${anc.id ? `#${anc.id}` : ""}` +
                  `${Array.from(anc.attributes)
                    .filter((a) => a.name.startsWith("data-"))
                    .map((a) => ` ${a.name}`)
                    .join("")}> ` +
                  `(element ${Math.round(box.left)}..${Math.round(box.right)} x ` +
                  `${Math.round(box.top)}..${Math.round(box.bottom)}, ` +
                  `${anc.localName} shows ` +
                  `${Math.round(clipLeft)}..${Math.round(clipLeft + clientW)} x ` +
                  `${Math.round(clipTop)}..${Math.round(clipTop + clientH)}` +
                  `${scrollsX || scrollsY ? " and scrolls" : ""})`,
              );
              break;
            }
          }
          if (
            as.position === "absolute" ||
            as.position === "fixed" ||
            as.transform !== "none"
          ) {
            moved = true;
          }
          if (anc === host) break;
        }
      }
      return out;
    },
    [HTML_NS, SVG_NS] as const,
  );
}

/**
 * The clipping detector is shown a clip before its silence is believed.
 *
 * Same contract as {@link proveOverlapDetectorWorks} and for the same reason: a
 * geometric walk that has stopped matching reports an empty list, and an empty
 * list is what a clean tree looks like. This one needs it more, not less,
 * because the defect it hunts was invisible to every other instrument for as
 * long as it existed.
 *
 * Four firing cases, because each is a different way for content to leave the
 * operator's reach and a gate that caught one would look finished:
 *
 * - `fires-absolute`: the `Meter` shape. An absolutely-positioned mark at
 *   `left: 100%` of a shrink-wrapped, `overflow: hidden` parent, so it lands
 *   wholly outside with no slack to land in
 * - `fires-below`: a mark displaced entirely below a fixed-height clipping
 *   box, which is the same failure by translation rather than by positioning
 * - `fires-below-fold`: undeclared, in-flow text below the fold of a box that
 *   hides rather than scrolls. Nothing marks it and nothing brings it back
 * - `fires-overhang`: text at the end of a scroller that is taller than the
 *   box hiding it. Scrolling brings it only into the part of the scroller's
 *   viewport the operator never sees
 *
 * Nine quiet cases, each a thing this codebase does on purpose:
 *
 * - `quiet-scroll`: content past the end of an `overflow: auto` container. The
 *   operator can scroll to it, so it is not out of reach
 * - `quiet-scroll-mark` and `quiet-scroll-text`: a declared mark and plain
 *   text past the end of a scroller that an outer `overflow: hidden` box clips,
 *   which is a Panel's own shape (a clipping root around a scrolling body)
 * - `quiet-ellipsis` and `quiet-ellipsis-child`: a phrase truncated by
 *   `overflow: hidden` + `text-overflow: ellipsis`, the second with the cut
 *   text in a child element wholly past the edge. The ellipsis says there is
 *   more, which is the design
 * - `quiet-partial`: a child hanging half outside a clipping box. Still visible,
 *   still actionable, and firing on it would report every badge in the kit
 * - `quiet-window`: an absolutely positioned label outside a clipping box, the
 *   shape of a tape's far headings. Only a declaration tells that from a
 *   defect, so undeclared it is left alone
 * - `quiet-sr-only`: the visually-hidden idiom, parked out of sight on purpose
 * - `quiet-sr-only-subtree`: text nested inside a visually-hidden block, the
 *   shape of rows kept for a screen reader, which is hidden along with its
 *   ancestor
 * - `quiet-reserved`: the held mark's own shape, the `fires-absolute` box with
 *   the host reserving the dot's room at its end and the dot hung inside it, so
 *   a shrink-wrapped clipper has the room and the dot is drawn
 */
async function proveClipDetectorWorks(page: Page): Promise<void> {
  await page.evaluate(() => {
    const host = document.getElementById("root");
    if (!host) throw new Error("Probe: #root missing before the clip check");
    const box = document.createElement("div");
    box.id = "clip-detector-selfcheck";
    box.innerHTML = `
      <div style="position:absolute;top:0;left:0;width:200px">
        <!-- The clipper SHRINK-WRAPS its content (inline-block, no width) and
             clips, exactly as Meter__Value does with flex: 0 0 auto. That is
             what leaves the mark no slack to land in: a fixed-width clipper
             with narrower text has room to spare and does not reproduce it. -->
        <span style="display:inline-block;overflow:hidden">
          <span style="position:relative;display:inline-block">value<span
            id="fires-absolute" data-held-mark=""
            style="position:absolute;left:100%;top:0;width:6px;height:6px;background:#fa0"></span></span>
        </span>
      </div>
      <div style="position:absolute;top:100px;left:0;width:120px;height:20px;overflow:hidden">
        <span style="position:relative;display:inline-block;height:30px">v<span
          id="fires-below" data-held-mark=""
          style="position:absolute;top:100%;left:0;width:6px;height:6px;background:#fa0"></span></span>
      </div>
      <div style="position:absolute;top:500px;left:0;width:120px;height:20px;overflow:hidden">
        <div style="height:40px"></div>
        <div id="fires-below-fold" style="height:20px">below the fold</div>
      </div>
      <div style="position:absolute;top:700px;left:0;width:120px;height:40px;overflow:hidden">
        <div style="height:100px;overflow:auto">
          <div style="height:120px"></div>
          <div id="fires-overhang" style="height:20px">overhang</div>
        </div>
      </div>
      <div style="position:absolute;top:200px;left:0;width:120px;height:20px;overflow:auto">
        <div style="height:40px"></div>
        <div id="quiet-scroll" style="height:20px">reachable</div>
      </div>
      <div style="position:absolute;top:600px;left:0;width:120px;height:40px;overflow:hidden">
        <div style="height:40px;overflow:auto">
          <div style="height:80px"></div>
          <span style="position:relative;display:inline-block">v<span
            id="quiet-scroll-mark" data-held-mark=""
            style="position:absolute;left:100%;top:0;width:6px;height:6px;background:#fa0"></span></span>
          <div id="quiet-scroll-text" style="height:20px">scrolled to</div>
        </div>
      </div>
      <div style="position:absolute;top:300px;left:0;width:60px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
        <span id="quiet-ellipsis">a phrase far too long for sixty pixels</span>
      </div>
      <div style="position:absolute;top:340px;left:0;width:60px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
        <span style="display:inline-block;width:60px"></span><span id="quiet-ellipsis-child">cut</span>
      </div>
      <div style="position:absolute;top:400px;left:0;width:60px;height:20px;overflow:hidden">
        <div id="quiet-partial" style="width:120px;height:20px">half out</div>
      </div>
      <div style="position:absolute;top:800px;left:0;width:60px;height:20px;overflow:hidden">
        <span id="quiet-window" style="position:absolute;left:0;top:40px">far</span>
      </div>
      <style>#quiet-reserved-host::after{content:"";display:inline-block;width:10px}</style>
      <div style="position:absolute;top:900px;left:0;width:200px">
        <span style="display:inline-block;overflow:hidden">
          <span id="quiet-reserved-host" style="position:relative;display:inline-block">value<span
            id="quiet-reserved" data-held-mark=""
            style="position:absolute;right:0;top:0;width:6px;height:6px;background:#fa0"></span></span>
        </span>
      </div>
      <div style="position:absolute;top:880px;left:0;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap"><span
        id="quiet-sr-only-subtree" style="display:inline-block;margin-left:200px">spoken row</span></div>
      <div style="position:absolute;top:960px;left:0;width:40px;height:20px;overflow:hidden;clip:rect(0,40px,20px,0);white-space:nowrap"><span
        id="fires-real-clip" style="display:inline-block;margin-left:200px">drawn row</span></div>
      <div style="position:absolute;top:840px;left:0;width:60px;height:20px;overflow:hidden">
        <span id="quiet-sr-only" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap">spoken</span>
      </div>`;
    host.appendChild(box);
  });
  const found = await findClippedContent(page);
  await page.evaluate(() =>
    document.getElementById("clip-detector-selfcheck")?.remove(),
  );

  const missed = [
    "fires-absolute",
    "fires-below",
    "fires-below-fold",
    "fires-overhang",
    "fires-real-clip",
  ].filter((id) => !found.some((f) => f.includes(`#${id}>`)));
  const misfired = found.filter((f) => f.includes("#quiet-"));
  if (missed.length > 0) {
    throw new Error(
      "The clipping detector is BLIND to " +
        `${missed.join(", ")}, so a clean run proves nothing about the ` +
        "widgets. These are the four shapes it exists to catch: a mark past " +
        "the horizontal edge of a shrink-wrapped clipping parent, a mark past " +
        "the vertical edge of a fixed-height one, text below the fold of a box " +
        "that hides rather than scrolls, and text at the end of a scroller " +
        "taller than the box that hides it.\n" +
        `What it did report: ${found.length === 0 ? "nothing" : found.join("; ")}`,
    );
  }
  if (misfired.length > 0) {
    throw new Error(
      "The clipping detector reported clipping that is deliberate, so its " +
        "verdict on a widget cannot be trusted either. A scroll container, an " +
        "ellipsis truncation, a half-visible child, a positioned window and " +
        "a visually-hidden label are all designs this codebase uses:\n  " +
        misfired.join("\n  "),
    );
  }
}

const EXPECTED_FONT_FAMILY = "JetBrains Mono";

/**
 * True when Chromium resolved a text run to a self-hosted JetBrains Mono
 * face, of whatever weight.
 *
 * `CSS.getPlatformFontsForNode`'s `familyName` is the font file's own
 * NAME-table family (id 1), not the typographic family (id 16). Legacy
 * OpenType naming carries only regular/bold/italic/bold-italic under one
 * family, so the 600 face names itself "JetBrains Mono SemiBold". A prefix
 * match accepts every weight this font ships and still catches a genuine
 * fallback (Menlo, DejaVu Sans Mono, Liberation Mono), none of which start
 * with this string.
 */
function isJetBrainsMonoFace(familyName: string): boolean {
  return familyName.startsWith(EXPECTED_FONT_FAMILY);
}

/** The CDP DOM tree shape `findFontFallbacks` walks, named off `describeNode`'s
 *  own return so it never has to duplicate the DevTools Protocol's DOM.Node type. */
async function describeSubtree(cdp: CDPSession, nodeId: number) {
  const { node } = await cdp.send("DOM.describeNode", {
    nodeId,
    depth: -1,
    pierce: true,
  });
  return node;
}
type CdpDomNode = Awaited<ReturnType<typeof describeSubtree>>;

/**
 * Every text node under `#root` that Chromium actually drew in a font other
 * than JetBrains Mono, reported as `<tag#id.class> "text" drawn in <family>`.
 *
 * `getComputedStyle().fontFamily` only reports what the page asked for: a
 * stack ending `, monospace` reads identically whether every glyph landed in
 * JetBrains Mono or the engine walked off the end of it for one character and
 * drew that one in a system font. `CSS.getPlatformFontsForNode` is the one
 * instrument that reports back the resolved platform font per text run,
 * which is why this is a DevTools Protocol call rather than a
 * `page.evaluate`, and why the gate is chromium-only.
 *
 * A node returned by `DOM.describeNode` carries a `backendNodeId` even when
 * it has never been "pushed" to the frontend, but its `nodeId` (what
 * `CSS.getPlatformFontsForNode` needs) is 0 until it has. So the walk
 * collects every non-blank text node's backend id first, then pushes them
 * all to the frontend in one batch and asks about each real nodeId that
 * comes back, rather than pushing one node at a time.
 *
 * `CSS.getPlatformFontsForNode` answers from the node's layout, not its DOM
 * state, so a node queried in the same tick as the mutation that created it
 * comes back with an empty `fonts` array: the text is there, but nothing has
 * shaped it yet. A double `requestAnimationFrame` first (the idiom
 * `renderOneWidget` uses to settle a `fullContent` grow) lets a mutation that
 * just landed reach layout.
 */
async function findFontFallbacks(
  page: Page,
  cdp: CDPSession,
): Promise<string[]> {
  await page.evaluate(
    () =>
      new Promise<void>((res) => {
        requestAnimationFrame(() => requestAnimationFrame(() => res()));
      }),
  );
  const { root: docRoot } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeId: rootNodeId } = await cdp.send("DOM.querySelector", {
    nodeId: docRoot.nodeId,
    selector: "#root",
  });
  if (!rootNodeId) return [];
  const root = await describeSubtree(cdp, rootNodeId);

  const leaves: { backendNodeId: number; text: string; label: string }[] = [];
  const walk = (node: CdpDomNode, ancestorLabel: string): void => {
    if (node.nodeType === 3) {
      const text = (node.nodeValue ?? "").trim();
      if (text.length > 0 && node.backendNodeId !== undefined) {
        leaves.push({
          backendNodeId: node.backendNodeId,
          text,
          label: ancestorLabel,
        });
      }
      return;
    }
    const label =
      node.nodeType === 1 ? describeCdpElement(node) : ancestorLabel;
    for (const child of node.children ?? []) walk(child, label);
  };
  walk(root, "#root");
  if (leaves.length === 0) return [];

  const { nodeIds } = await cdp.send("DOM.pushNodesByBackendIdsToFrontend", {
    backendNodeIds: leaves.map((l) => l.backendNodeId),
  });

  const out: string[] = [];
  for (let i = 0; i < leaves.length; i++) {
    const nodeId = nodeIds[i];
    if (!nodeId) continue;
    let fonts: { familyName: string }[];
    try {
      ({ fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId }));
    } catch {
      continue; // detached between the walk and the batch push
    }
    const bad = fonts.filter((f) => !isJetBrainsMonoFace(f.familyName));
    if (bad.length > 0) {
      const families = [...new Set(bad.map((f) => f.familyName))].join(", ");
      out.push(
        `${leaves[i].label} "${leaves[i].text.slice(0, 40)}" drawn in ${families}`,
      );
    }
  }
  return out;
}

function describeCdpElement(node: CdpDomNode): string {
  const attrs = node.attributes ?? [];
  const attr = (name: string) => {
    const i = attrs.indexOf(name);
    return i >= 0 ? attrs[i + 1] : undefined;
  };
  const id = attr("id");
  const cls = attr("class")?.trim().split(/\s+/)[0];
  return `<${node.nodeName.toLowerCase()}${id ? `#${id}` : ""}${cls ? `.${cls}` : ""}>`;
}

/**
 * The font-fallback detector is shown a wrong font before its silence is
 * believed, same contract and same reason as {@link proveOverlapDetectorWorks}
 * and {@link proveClipDetectorWorks}: a clean run and a blind instrument look
 * identical from the outside.
 *
 * `font-family: "Courier New"` rather than a made-up name: Chromium needs a
 * face it will actually try to resolve, and whatever it resolves to on the
 * host (Courier New on macOS, Liberation Mono on most Linux CI images) is
 * never JetBrains Mono either way, so the fired case is portable across CI
 * engines without hardcoding a platform's fallback name.
 */
async function proveFontDetectorWorks(
  page: Page,
  cdp: CDPSession,
): Promise<void> {
  await page.evaluate(() => {
    const host = document.getElementById("root");
    if (!host) throw new Error("Probe: #root missing before the font check");
    const box = document.createElement("div");
    box.id = "font-detector-selfcheck";
    box.innerHTML = `
      <div id="fires-wrong-font" style="font-family:'Courier New',monospace">wrong font</div>
      <div id="quiet-right-font" style="font-family:'JetBrains Mono',monospace">right font</div>`;
    host.appendChild(box);
  });
  const found = await findFontFallbacks(page, cdp);
  await page.evaluate(() =>
    document.getElementById("font-detector-selfcheck")?.remove(),
  );

  const fired = found.some((f) => f.includes("fires-wrong-font"));
  const misfired = found.filter((f) => f.includes("quiet-right-font"));
  if (!fired) {
    throw new Error(
      "The font-fallback detector is BLIND: a deliberately wrong " +
        "font-family ('Courier New' on a div the page never gave a JetBrains " +
        "Mono face) was not reported, so a clean run proves nothing about the " +
        "widgets.\n" +
        `What it did report: ${found.length === 0 ? "nothing" : found.join("; ")}`,
    );
  }
  if (misfired.length > 0) {
    throw new Error(
      "The font-fallback detector reported a face this codebase self-hosts " +
        "and asked for by name, so its verdict on a widget cannot be trusted " +
        "either:\n  " +
        misfired.join("\n  "),
    );
  }
}

/**
 * axe-core as jest-axe resolved it, so the real-engine run and the jsdom smoke
 * assertion apply one version of the rules rather than two.
 */
const AXE_SOURCE_PATH = createRequire(require.resolve("jest-axe")).resolve(
  "axe-core/axe.min.js",
);

/**
 * `color-contrast` is left out: it needs the painted background of every text
 * run, which the probe harness's fixed backdrop and decorative layers answer
 * differently from the app, and contrast has its own gate. Everything else
 * axe runs by default is on.
 */
const AXE_DISABLED_RULES = ["color-contrast"];

/** The slice of axe-core's browser global the run below calls. */
interface AxeApi {
  run(ctx: Element, opts: unknown): Promise<{ violations: AxeViolation[] }>;
}

interface AxeViolation {
  id: string;
  help: string;
  nodes: { target: unknown[]; html: string }[];
}

/**
 * Run axe over the mounted widget in the real engine. Unlike jest-axe, the
 * page has real geometry here, so rules that depend on layout (a control
 * clipped out of reach, a target size) see what an operator sees.
 */
async function findA11yViolations(page: Page): Promise<string[]> {
  if (!(await page.evaluate(() => "axe" in window))) {
    await page.addScriptTag({ path: AXE_SOURCE_PATH });
  }
  /*
   * A double `requestAnimationFrame` first, as the font check does: a scroller
   * takes its tab stop from a ResizeObserver callback, and an audit that lands
   * in the same frame as the layout it follows reads the page before that state
   * has been applied.
   */
  await page.evaluate(
    () =>
      new Promise<void>((res) => {
        requestAnimationFrame(() => requestAnimationFrame(() => res()));
      }),
  );
  return page.evaluate(async (disabled) => {
    const axe = (window as Window & { axe?: AxeApi }).axe;
    if (!axe) throw new Error("Probe: axe did not install");
    const host = document.getElementById("root");
    if (!host) throw new Error("Probe: #root missing before the axe run");
    const rules = Object.fromEntries(
      disabled.map((id) => [id, { enabled: false }]),
    );
    const lines: string[] = [];
    for (const v of (await axe.run(host, { rules })).violations) {
      for (const n of v.nodes) {
        // Class names are generated, so name the nearest ancestors by tag and data attributes.
        let el = document.querySelector(String(n.target[0]));
        const chain: string[] = [];
        for (let i = 0; el && i < 4; i++, el = el.parentElement) {
          const attrs = [...el.attributes]
            .filter((a) => a.name.startsWith("data-"))
            .map((a) => `[${a.name}]`);
          chain.push(el.tagName.toLowerCase() + attrs.join(""));
        }
        lines.push(
          `${v.id} (${v.help}): ${n.target.join(" ")} ${n.html.slice(0, 140)} in ${chain.join(" < ")}`,
        );
      }
    }
    return lines;
  }, AXE_DISABLED_RULES);
}

/**
 * Mount an unlabelled image and button beside a labelled control and require
 * axe to report the first two and stay quiet on the third.
 *
 * The quiet half is what makes the fired half mean something: a detector that
 * reported every node would pass the plant too.
 */
async function proveA11yDetectorWorks(page: Page): Promise<void> {
  await page.evaluate(() => {
    const host = document.getElementById("root");
    if (!host) throw new Error("Probe: #root missing before the axe check");
    const box = document.createElement("div");
    box.id = "a11y-detector-selfcheck";
    box.innerHTML = `
      <img id="fires-no-alt" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">
      <button id="fires-no-name" type="button"></button>
      <button id="quiet-named" type="button">Named</button>`;
    host.appendChild(box);
  });
  const found = await findA11yViolations(page);
  await page.evaluate(() =>
    document.getElementById("a11y-detector-selfcheck")?.remove(),
  );

  for (const id of ["fires-no-alt", "fires-no-name"]) {
    if (!found.some((f) => f.includes(`#${id}`))) {
      throw new Error(
        `The axe detector is BLIND: a planted violation (#${id}) was not ` +
          "reported, so a clean run proves nothing about the widgets.\n" +
          `What it did report: ${found.length === 0 ? "nothing" : found.join("; ")}`,
      );
    }
  }
  const misfired = found.filter((f) => f.includes("#quiet-named"));
  if (misfired.length > 0) {
    throw new Error(
      "The axe detector reported a control with an accessible name, so its " +
        "verdict on a widget cannot be trusted either:\n  " +
        misfired.join("\n  "),
    );
  }
}

/**
 * The min-fit audit over the render just mounted, when the kit's tiny form is
 * what it shows; nothing when it shows the widget's own body.
 *
 * The minsize gate audits every tiny form empty, which is the least a body
 * carries and the least a tiny form carries too, but a tiny form is a few
 * figures drawn as large as the tile allows, and a figure's width is its
 * value's. A balance that reads as one dash unfed reads as twelve digits in a
 * career. The fixtures here carry the real ones.
 */
async function auditTinyFit(page: Page): Promise<MinFitFinding[]> {
  return (await page.evaluate(() => window.__auditTinyFit?.() ?? null)) ?? [];
}

function describeMisfit(f: MinFitFinding): string {
  return `${f.kind} ${f.px}px [${f.axis}] "${f.text}"`;
}

/**
 * Mount a tiny form that fits its tile empty and cannot hold its real figure,
 * both ways, and require the audit to pass the first and fail the second.
 *
 * The empty half is what makes the fed half mean something: an audit that
 * called every tiny form cut would pass the plant too.
 */
async function proveTinyFitAuditWorks(page: Page): Promise<void> {
  const mountPlant = async (fixture: Record<string, unknown>) => {
    await page.evaluate(
      (p) => window.__renderProbe?.(p),
      probePayload({
        widgetId: PLANTED_TINY_MISFIT_ID,
        fixture,
        size: { w: 3, h: 3 },
      }),
    );
    return page.evaluate(() => window.__auditTinyFit?.() ?? null);
  };
  const unfed = await mountPlant({});
  const fed = await mountPlant({
    _stream: {
      pinnedUt: 10,
      emits: [
        {
          channel: "career.status",
          value: {
            balances: { funds: PLANTED_TINY_MISFIT_FUNDS },
            contracts: null,
            strategies: null,
            tech: null,
          },
        },
      ],
    },
  });
  if (unfed === null || fed === null) {
    throw new Error(
      "The tiny fit audit is BLIND: the planted tiny widget did not draw the " +
        "kit's tiny form at 3x3, so no render in this run can be recognised as " +
        "one and every tiny form goes unaudited.",
    );
  }
  if (unfed.length > 0) {
    throw new Error(
      "The tiny fit audit reported the planted tiny widget with no data, where " +
        "it draws one dash in a tile with room for it, so its verdict on a real " +
        "tiny form cannot be trusted either:\n  " +
        unfed.map(describeMisfit).join("\n  "),
    );
  }
  if (!fed.some((f) => f.axis.includes("x"))) {
    throw new Error(
      "The tiny fit audit is BLIND: the planted tiny widget was fed a " +
        "balance too wide even compacted in a 2x3 tile and the audit did not report it " +
        "running out of width, so a clean run proves nothing about the " +
        `widgets. What it did report: ${fed.map(describeMisfit).join("; ") || "nothing"}`,
    );
  }
}

/**
 * Everything a run collects across every widget and reports once at the end.
 *
 * Collected rather than thrown on the spot, and `mounts` is why that matters
 * beyond tidiness: one stale interaction selector used to abort the whole
 * session, so `astronaut-complex` failing its Fire click meant 17 of 45 widget
 * configs rendered and the other 28 were never gated or compared to a baseline. In the `visual` job, which is red on purpose, that is invisible. A
 * run now surveys the whole set and fails at the end holding all of it.
 */
type RenderFindings = {
  /** Graphics laid out at zero width or height (the paint gate). */
  crushedGraphics: string[];
  /** Stacked siblings painting into the same pixels. */
  overlaps: string[];
  /** Chart captions and HTML text painting into the same pixels. */
  svgHtmlOverlaps: string[];
  /** Text beside a control that no press on it reaches a control through. */
  hitTargets: string[];
  /** Controls that moved when a declared action was fired. */
  actionShifts: string[];
  /** Elements that moved or resized when a control changed face. */
  faceShifts: string[];
  /** Drawn boxes whose content runs past their own right edge. */
  overruns: string[];
  /** Elements a clipping ancestor hides entirely (the inverse of `overlaps`). */
  clipped: string[];
  /** Renders that never happened: a throw out of `__renderProbe`. */
  mounts: string[];
  /**
   * Content hidden inside a box nobody can scroll, across every element rather
   * than the declared marks alone. Collected only under
   * `PROBE_REPORT_CLIPPING=1` and never fatal: the survey is an instrument
   * while the shape of its noise is still being learned, and a gate whose
   * allowances were guessed before anyone ran it is the same mistake a
   * vocabulary invented before measuring would be.
   */
  clipSurvey: string[];
  /** Text Chromium actually drew in a font other than JetBrains Mono. */
  fontFallbacks: string[];
  /** What cannot be read in the kit's tiny form, measured fed rather than empty. */
  tinyMisfits: string[];
  /** Figures of the kit's tiny form that another element in the tile paints over. */
  coveredEssentials: string[];
  /** Accessibility violations axe finds in the laid-out page. */
  a11y: string[];
  /** Scrolled rows that show through the panel's sticky bar. */
  stickyBar: string[];
};

/**
 * Resolves once the page has gone a run of frames with no DOM change and no resize of `#root`.
 *
 * Layout that settles through chained ResizeObserver callbacks (a control row that yields and then comes back) takes a different number of frames per engine and per machine load, so a fixed wait can land in the middle of it. Counting quiet frames rather than milliseconds keeps it independent of the pinned clock.
 */
async function awaitQuietLayout(page: Page): Promise<void> {
  /* A scene that asks the propagation provider draws each answer on a canvas, which the watch below cannot see. */
  await page.waitForFunction(
    "!window.__probePathsQuiet || window.__probePathsQuiet()",
    undefined,
    { timeout: 30_000 },
  );
  /*
   * A string, not a function: tsx wraps named functions in a `__name` helper that does not exist in the page.
   */
  const settled = await page.evaluate<boolean>(`new Promise((res) => {
    const QUIET_FRAMES = 12;
    const MAX_FRAMES = 600;
    const host = document.getElementById("root");
    if (!host) {
      res(true);
      return;
    }
    let changed = true;
    const mark = () => {
      changed = true;
    };
    const mutations = new MutationObserver(mark);
    mutations.observe(host, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    const sizes = new ResizeObserver(mark);
    sizes.observe(host);
    let quiet = 0;
    let frames = 0;
    const tick = () => {
      frames++;
      if (changed) {
        quiet = 0;
        changed = false;
      } else {
        quiet++;
      }
      if (quiet >= QUIET_FRAMES || frames >= MAX_FRAMES) {
        mutations.disconnect();
        sizes.disconnect();
        res(quiet >= QUIET_FRAMES);
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  })`);
  if (!settled) {
    throw new Error(
      "Probe: the layout was still changing after 600 frames, so the capture would depend on when it was taken",
    );
  }
}

/**
 * Makes `#root` tall enough that nothing in it is clipped, for a picture of the whole widget.
 *
 * A widget that sizes a graphic to its box takes its new size from the height chosen here, so the overflow is read only once the layout is quiet. A height read mid-settle depends on timing, and so would the size of the graphic.
 */
async function growToContent(page: Page): Promise<void> {
  /*
   * Content can hide in three places: behind the Panel's `overflow:hidden` (the Panel is `#root`'s first child), inside a ScrollArea's `overflow:auto` (its inner carries `data-scroll-area-inner`), and inside the Panel's own body (`data-panel-body`), which is the scroller for a widget that nests no ScrollArea. The body clips its own overflow, so nothing above it reports any.
   *
   * The list is the whole contract: a new kind of scroller is silently unmeasured until it is added. A config that sets `fullContent` is grown under the visual gate too, so its baselines depend on the height chosen here.
   *
   * Growing repeats until nothing overflows. The widget mounted at the real tile width, so width breakpoints stay as on screen and only the vertical crop is lifted.
   */
  await awaitQuietLayout(page);
  // NB: no named `const fn = () => ...` helpers inside this evaluate,
  // tsx's keepNames wraps them with a `__name(...)` helper that is only
  // defined in the module scope, not the serialized page context, so a
  // named arrow here throws "__name is not defined". Keep it inline.
  await page.evaluate(() => {
    const el = document.getElementById("root");
    if (!el) return;
    el.style.overflow = "visible";
    for (let i = 0; i < 8; i++) {
      const nodes = [
        el,
        el.firstElementChild,
        ...document.querySelectorAll("[data-scroll-area-inner]"),
        ...document.querySelectorAll("[data-panel-body]"),
      ];
      let need = 0;
      for (const n of nodes) {
        if (n) need = Math.max(need, n.scrollHeight - n.clientHeight);
      }
      if (need <= 1) break;
      el.style.height = `${el.clientHeight + need}px`;
      // Force a synchronous reflow so the next iteration sees new sizes.
      void el.offsetHeight;
    }
  });
  // Let ResizeObserver-driven bits (ScrollArea glow, Gauge/Tape sizing) settle at the final height before the shot.
  await page.evaluate(
    () =>
      new Promise<void>((res) => {
        requestAnimationFrame(() => requestAnimationFrame(() => res()));
      }),
  );
  await page.waitForTimeout(150);
}

/** Plants content that is still shrinking when the grow is asked for, as a graphic fitting itself to its box is. */
async function proveGrowWaitsForLayout(page: Page): Promise<void> {
  /* A string, for the reason `awaitQuietLayout` gives. */
  await page.evaluate(`{
    const host = document.getElementById("root");
    host.style.width = host.style.height = "200px";
    const body = document.createElement("div");
    body.setAttribute("data-panel-body", "");
    body.style.cssText = "height:100%;overflow:hidden";
    const child = document.createElement("div");
    body.appendChild(child);
    host.replaceChildren(body);
    let height = 900;
    const shrink = () => {
      child.style.height = height + "px";
      if (height > 300) {
        height -= 100;
        requestAnimationFrame(shrink);
      }
    };
    shrink();
  }`);
  await growToContent(page);
  const grown = await page.evaluate(() => {
    const host = document.getElementById("root");
    const height = host?.clientHeight;
    host?.replaceChildren();
    host?.removeAttribute("style");
    return height;
  });
  if (grown !== 300) {
    throw new Error(
      `The grow to full content read the layout before it settled: ${grown}px tall around content that comes to rest at 300px.`,
    );
  }
}

function noFindings(): RenderFindings {
  return {
    crushedGraphics: [],
    overlaps: [],
    svgHtmlOverlaps: [],
    hitTargets: [],
    actionShifts: [],
    faceShifts: [],
    overruns: [],
    clipped: [],
    clipSurvey: [],
    fontFallbacks: [],
    mounts: [],
    tinyMisfits: [],
    coveredEssentials: [],
    a11y: [],
    stickyBar: [],
  };
}

/**
 * The installs one fixture is rendered under: every profile the scene declares
 * in its own `_stream.profiles`, or a single unprofiled render (`undefined`)
 * when it declares none.
 *
 * Read off the fixture rather than off a list in `widgets.ts` because the
 * matrix must not become every widget times every install: a scene about the
 * reliability election says so itself, and a scene that is about nothing of the
 * sort keeps exactly the one render it has always had, under the same filename.
 *
 * A declared id is resolved here, in node, so an id that names no profile fails
 * with the list of the ones that exist instead of throwing inside the page,
 * where it would surface as a mount finding with no clue in it.
 */
function renderProfilesFor(
  fixtureName: string,
  fixture: Record<string, unknown>,
  only: string | undefined,
): Array<string | undefined> {
  const declared = fixtureProfiles(fixture);
  if (declared.length === 0) return [undefined];
  for (const id of declared) getInstallProfile(id);
  if (only === undefined) return declared;
  if (declared.includes(only)) return [only];
  console.warn(
    `  ! ${fixtureName}: skipped, it declares ${declared.join(", ")} and not "${only}".`,
  );
  return [];
}

async function renderOneWidget(
  page: Page,
  config: WidgetRenderConfig,
  outSuffix = "",
  outBase: string = LOCAL_DOCS,
  fullContent = false,
  findings: RenderFindings = noFindings(),
  /** Render only this declared install; see {@link renderProfilesFor}. */
  onlyProfile?: string,
  /** Render only this scene; see `renderWidgets`' `fixture`. */
  onlyFixture?: string,
  /** Mount inside the dashboard cell; see `renderWidgets`' `gridCell`. */
  gridCell = false,
  /** Chromium-only CDP session for the font-fallback gate; see `renderWidgets`. */
  cdp?: CDPSession,
  /** Write each render's PNG; see `renderWidgets`' `capture`. */
  capture = true,
): Promise<void> {
  const fixturesDir = resolve(COMPONENTS_SRC, config.fixturesPath);
  const outDir = resolve(outBase, config.outPath);

  if (capture) {
    await mkdir(outDir, { recursive: true });
    await cleanArtifacts(
      outDir,
      ARTIFACT_EXTS,
      (name) =>
        artifactMatchesSuffix(name, outSuffix) &&
        (onlyFixture === undefined || name.startsWith(`${onlyFixture}--`)),
    );
  }

  const fixtures = (await sceneFixtures(config)).filter(
    (f) => onlyFixture === undefined || f.name === onlyFixture,
  );
  if (fixtures.length === 0) {
    console.error(`[${config.widgetId}] No fixtures found in ${fixturesDir}`);
    return;
  }

  console.log(`\n── ${config.widgetId} ──`);
  let count = 0;
  for (const fixture of fixtures) {
    // One render per (install × mode). A scene that declares no install
    // contributes a single `undefined` profile, so its matrix, and its output
    // filenames, are exactly what they were before installs existed.
    const renders = renderProfilesFor(
      fixture.name,
      fixture.data,
      onlyProfile,
    ).flatMap((profile) => config.modes.map((mode) => ({ profile, mode })));
    for (const { profile, mode } of renders) {
      if (mode.forFixtures && !mode.forFixtures.includes(fixture.name)) {
        continue;
      }
      if (config.checkFaces && mode !== largestMode(config.modes)) continue;
      /*
       * Every finding below names the install as well as the scene: two renders
       * of one fixture can disagree for no reason but the install, and a report
       * that cannot say which of them it saw is not actionable.
       */
      const sceneLabel = profile
        ? `${fixture.name} @ ${profile}`
        : fixture.name;
      const payload = probePayload({
        widgetId: config.widgetId,
        fixture: fixture.data,
        size: fixture.modeConfig
          ? { ...mode, config: { ...mode.config, ...fixture.modeConfig } }
          : mode,
        profile,
        gridCell: gridCell && !fullContent,
        asDashboard: mode.asDashboard,
      });
      await page.setViewportSize(viewportFor(payload.pxW));
      try {
        await page.evaluate((p) => window.__renderProbe?.(p), payload);
      } catch (err) {
        // Record and move to the next mode. A mount that threw produced no
        // widget, so every step below it (the gates, the screenshot) would be
        // measuring the previous render's DOM and reporting it under this
        // mode's name.
        findings.mounts.push(
          `${config.widgetId} @ ${mode.name} (${sceneLabel}): ` +
            (err instanceof Error ? err.message.split("\n")[0] : String(err)),
        );
        continue;
      }
      // The face check is the only question asked of a config that sets `checkFaces`, in the one mode with room to show every control.
      if (config.checkFaces) {
        const opensBelow = fixtureOpensBelow(fixture.data);
        const shifts = await findFaceShifts(
          page,
          () => page.evaluate((p) => window.__renderProbe?.(p), payload),
          opensBelow,
        );
        for (const shift of shifts) {
          findings.faceShifts.push(
            `${config.widgetId} @ ${mode.name} (${sceneLabel}): ${shift}`,
          );
        }
        count++;
        continue;
      }
      // Before any full-content growth, which measures a tile nobody runs.
      for (const f of await auditTinyFit(page)) {
        findings.tinyMisfits.push(
          `${config.widgetId} @ ${mode.name} (${sceneLabel}): ${describeMisfit(f)}`,
        );
      }
      for (const f of cdp ? ((await findCoveredEssentials(page)) ?? []) : []) {
        findings.coveredEssentials.push(
          `${config.widgetId} @ ${mode.name} (${sceneLabel}): ${f}`,
        );
      }
      // Full-content capture: grow `#root` until nothing is clipped, so the PNG shows the WHOLE widget, not a tile-height crop.
      if (fullContent) await growToContent(page);
      // Scroll the body past its header so the title ghost fades in. Applied
      // after any fullContent grow (where it becomes a no-op, nothing
      // overflows) and before the shot. Dispatches a scroll event so the
      // ghost's scroll observer fires, then settles a frame. reducedMotion is
      // emulated at the context, so the ghost's JS-gated fade collapses to an
      // instant show and the capture is deterministic.
      if (mode.scroll !== undefined) {
        await page.evaluate((top) => {
          const el = document.querySelector(
            "[data-panel-body]",
          ) as HTMLElement | null;
          if (!el) return;
          el.scrollTop = top;
          el.dispatchEvent(new Event("scroll"));
        }, mode.scroll);
        await page.evaluate(
          () =>
            new Promise<void>((res) => {
              requestAnimationFrame(() => requestAnimationFrame(() => res()));
            }),
        );
      }
      if (config.stickyBarMustBackRows && mode.scroll !== undefined) {
        for (const problem of await findContentUnderStickyBar(page)) {
          findings.stickyBar.push(
            `${config.widgetId} @ ${mode.name} (${sceneLabel}): ${problem}`,
          );
        }
      }
      if (
        config.mustBeVisible &&
        !fullContent &&
        !(config.mustBeVisible.mayScroll ?? []).includes(mode.name)
      ) {
        // Measured in the page, after layout, because that is the only place this property exists at all.
        const clipped = await page.evaluate((selector) => {
          const host = document.getElementById("root");
          if (!host) return [] as string[];
          const limit = host.getBoundingClientRect().bottom;
          const out: string[] = [];
          for (const el of Array.from(document.querySelectorAll(selector))) {
            const box = el.getBoundingClientRect();
            /* No box at all is the same failure as a box below the edge: the
               author declared this element must be seen, and a readout folded
               away inside a collapsed aside is in the DOM and drawn nowhere. */
            if (box.height === 0 || box.bottom > limit + 0.5) {
              out.push((el.textContent ?? "").trim().slice(0, 60));
            }
          }
          return out;
        }, config.mustBeVisible.selector);
        if (clipped.length > 0) {
          throw new Error(
            `${config.widgetId} @ ${mode.name} (${sceneLabel}): ` +
              `${clipped.length} element(s) matching "${config.mustBeVisible.selector}" ` +
              "are cut off by the panel edge or drawn with no box, so they are in the DOM but cannot be read:\n  " +
              clipped.join("\n  ") +
              "\n(This widget declares mustBeVisible because a DOM assertion " +
              "cannot see the fold. If this mode is genuinely too small to hold " +
              "the content, add it to mustBeVisible.mayScroll.)",
          );
        }
      }
      if (config.mustNotScrollSideways || config.mustFitWidth) {
        const sideways = await findSidewaysOverflow(page, {
          scrollers: config.mustNotScrollSideways === true,
          selector: config.mustFitWidth,
        });
        if (sideways.length > 0) {
          throw new Error(
            `${config.widgetId} @ ${mode.name} (${sceneLabel}): does not fit the tile's width:\n  ` +
              sideways.join("\n  "),
          );
        }
      }
      for (const crushed of await findCrushedGraphics(page)) {
        findings.crushedGraphics.push(
          `${config.widgetId} @ ${mode.name} (${sceneLabel}): ${crushed}`,
        );
      }
      for (const overlap of [
        ...(await findOverlappingSections(page)),
        ...(await findOverlappingSvgText(
          page,
          config.captionsClearOfShapes === true,
        )),
      ]) {
        findings.overlaps.push(
          `${config.widgetId} @ ${mode.name} (${sceneLabel}): ${overlap}`,
        );
      }
      for (const overlap of await findSvgHtmlTextOverlaps(page)) {
        findings.svgHtmlOverlaps.push(
          `${config.widgetId} @ ${mode.name} (${sceneLabel}): ${overlap}`,
        );
      }
      for (const dead of await findDeadTextTargets(page)) {
        findings.hitTargets.push(
          `${config.widgetId} @ ${mode.name} (${sceneLabel}): ${dead}`,
        );
      }
      if (config.mustFitBoxes) {
        for (const overrun of await findOverrunningBoxes(page)) {
          findings.overruns.push(
            `${config.widgetId} @ ${mode.name} (${sceneLabel}): ${overrun}`,
          );
        }
      }
      for (const hidden of await findClippedContent(page)) {
        findings.clipped.push(
          `${config.widgetId} @ ${mode.name} (${sceneLabel}): ${hidden}`,
        );
      }
      for (const violation of await findA11yViolations(page)) {
        findings.a11y.push(
          `${config.widgetId} @ ${mode.name} (${sceneLabel}): ${violation}`,
        );
      }
      if (cdp) {
        for (const fallback of await findFontFallbacks(page, cdp)) {
          findings.fontFallbacks.push(
            `${config.widgetId} @ ${mode.name} (${sceneLabel}): ${fallback}`,
          );
        }
      }
      // Last, because firing the actions leaves the widget in the state they made.
      if (
        config.checkActions &&
        !capture &&
        fixture === fixtures[0] &&
        mode === largestMode(config.modes)
      ) {
        for (const shift of await findActionShifts(page, config.widgetId)) {
          findings.actionShifts.push(
            `${config.widgetId} @ ${mode.name} (${sceneLabel}): ${shift}`,
          );
        }
      }
      if (process.env.PROBE_REPORT_CLIPPING === "1") {
        if (fullContent) {
          throw new Error(
            "PROBE_REPORT_CLIPPING=1 with fullContent: the review path grows " +
              "#root until nothing is clipped, so the survey can only ever " +
              "report zero here, and a zero from an instrument that cannot " +
              "detect anything reads as a clean widget. Run it through the " +
              "visual gate, which renders fixed-tile.",
          );
        }
        for (const clip of await surveyClippedContent(page)) {
          findings.clipSurvey.push(
            `${config.widgetId} @ ${mode.name} (${sceneLabel}): ${clip}`,
          );
        }
      }
      const root = await page.$("#root");
      if (!root) throw new Error("Probe: #root missing after render");
      /*
       * The install sits between the scene and the mode so a directory listing
       * groups a scene's installs together, which is the comparison the shots
       * exist for: same fleet, same failing part, one thing changed.
       */
      const outName = `${fixture.name}${profile ? `--${profile}` : ""}--${mode.name}${outSuffix}.png`;
      const outPath = join(outDir, outName);
      /*
       * `PROBE_DUMP_DOM=<css selector>` writes each match's outerHTML, and the
       * computed value of every property named in `PROBE_DUMP_STYLE`, beside
       * the PNG.
       *
       * A screenshot cannot tell DOM that is absent from DOM that is painted
       * invisibly, and those two have unrelated causes. The dump is the
       * instrument that separates them.
       */
      const dumpSelector = process.env.PROBE_DUMP_DOM;
      if (dumpSelector) {
        const dumped = await page.evaluate(
          ([selector, styleProps]) => {
            const props = styleProps ? styleProps.split(",") : [];
            return Array.from(document.querySelectorAll(selector)).map((el) => {
              const computed = getComputedStyle(el);
              const box = el.getBoundingClientRect();
              return {
                html: el.outerHTML,
                box: `${box.width}x${box.height} @ ${box.left},${box.top} scroll=${el.scrollWidth}x${el.scrollHeight} client=${el.clientWidth}x${el.clientHeight}`,
                style: props
                  .map(
                    (p) => `${p.trim()}=${computed.getPropertyValue(p.trim())}`,
                  )
                  .join(" "),
              };
            });
          },
          [dumpSelector, process.env.PROBE_DUMP_STYLE ?? ""] as const,
        );
        const dumpPath = outPath.replace(/\.png$/, ".dom.txt");
        await writeFile(
          dumpPath,
          `selector: ${dumpSelector}\nmatches: ${dumped.length}\n\n` +
            dumped
              .map(
                (d, i) =>
                  `── match ${i} ──\nbox: ${d.box}\nstyle: ${d.style}\n${d.html}\n`,
              )
              .join("\n"),
          "utf8",
        );
        console.log(`  dom dump → ${dumpPath} (${dumped.length} matches)`);
      }
      await awaitQuietLayout(page);
      // animations:"disabled" cancels any still-running CSS animation to its
      // initial state and fast-forwards finite transitions, so the capture is
      // deterministic even for anything not covered by reducedMotion.
      if (config.requireMapImagery) {
        await assertMapImagery(
          page,
          `${config.requireMapImagery} (${mode.name}, ${sceneLabel})`,
        );
      }
      if (capture) {
        await root.screenshot({ path: outPath, animations: "disabled" });
      }
      count++;
    }
  }
  console.log(
    capture
      ? `Rendered ${count} widget shots → ${outDir}`
      : `Rendered ${count} widget states`,
  );
}

export interface PreparePageOpts {
  /** esbuild entry point (probe-entry.tsx or screen-entry.tsx). */
  entry: string;
  /** HTML template path with the `probe-theme` style + script placeholder. */
  htmlTemplate: string;
  /** The exact `<script ...></script>` string in the template to replace with
   *  the inlined bundle. */
  scriptSrcPlaceholder: string;
  /** Filename slug for the tmpdir HTML. */
  slug: string;
  /** Package specifiers bundled from another path, so a page that reaches a package by name and by source loads one copy. */
  alias?: Record<string, string>;
}

/**
 * A widget's own bare `import "some.css"` (e.g. `@xterm/xterm/css/xterm.css`
 * in the kOS terminal) needs to actually land in the page as a `<style>` tag,
 * `loader: "text"` alone just turns the file into an inert string module
 * that nothing reads, which esbuild's tree-shaking then elides outright
 * whenever the imported package declares `sideEffects: false` (as
 * `@xterm/xterm` does), producing an "ignored bare import" warning and a
 * fully unstyled render. This plugin rewrites every `.css` import into a JS
 * module whose own top-level code appends a `<style>` tag with the file's
 * contents, and marks the resolved import `sideEffects: true` so esbuild
 * never drops it regardless of the source package's own declaration.
 */
const cssSideEffectPlugin: Plugin = {
  name: "css-side-effect",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /\.css$/ }, (args) => {
      // Resolve via NODE's own resolver (the same `require.resolve` approach
      // `jetbrainsMonoFontFace` uses for its @fontsource CSS) rather than
      // `pluginBuild.resolve()`. The latter re-enters esbuild's onResolve
      // pipeline: including THIS callback, which matches the same `.css`
      // filter: and esbuild does not dedupe that self-recursion; it hung /
      // crashed the esbuild service (goroutine explosion) the first time
      // this plugin ran against a real `.css` import.
      const resolvedPath = require.resolve(args.path, {
        paths: [args.resolveDir],
      });
      return { path: resolvedPath, sideEffects: true };
    });
    pluginBuild.onLoad({ filter: /\.css$/ }, async (args) => {
      const css = await readFile(args.path, "utf8");
      return {
        loader: "js",
        contents: `const __style = document.createElement("style");
__style.textContent = ${JSON.stringify(css)};
document.head.appendChild(__style);`,
      };
    });
  },
};

/** Ports the gate must never bind: those of the app, the relay and the other local services. */
const RESERVED_PORTS = new Set([
  5390, 5391, 5392, 5393, 8080, 8088, 8090, 3002, 47100,
]);

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

export interface ProbeServer {
  /** The probe page's http URL. */
  url: string;
  close(): Promise<void>;
}

/**
 * Serves a generated probe page, and the app's `public/` folder beside it, from
 * a loopback server on a port the OS picks, so the page and every image it
 * draws share one origin. A page opened from file:// has an opaque origin, which
 * taints any canvas that draws an image and makes `getImageData` throw.
 */
export async function serveProbePage(htmlPath: string): Promise<ProbeServer> {
  const html = (await readFile(htmlPath, "utf8")).replace(
    /<base href="[^"]*" \/>/,
    '<base href="/" />',
  );
  const root = normalize(PUBLIC_ASSETS + sep);
  const server: Server = createServer((req, res) => {
    void (async () => {
      const path = decodeURIComponent((req.url ?? "/").split("?")[0]);
      if (path === "/" || path === "/__probe.html") {
        res.writeHead(200, { "content-type": CONTENT_TYPES[".html"] });
        res.end(html);
        return;
      }
      const file = normalize(join(PUBLIC_ASSETS, path));
      if (!file.startsWith(root)) {
        res.writeHead(403).end();
        return;
      }
      try {
        const body = await readFile(file);
        res.writeHead(200, {
          "content-type":
            CONTENT_TYPES[extname(file).toLowerCase()] ??
            "application/octet-stream",
        });
        res.end(body);
      } catch {
        res.writeHead(404).end();
      }
    })();
  });
  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise<void>((ok, fail) => {
      server.once("error", fail);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", fail);
        ok();
      });
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    if (!RESERVED_PORTS.has(port)) {
      return {
        url: `http://127.0.0.1:${port}/__probe.html`,
        close: () =>
          new Promise<void>((ok) => {
            server.closeAllConnections();
            server.close(() => ok());
          }),
      };
    }
    await new Promise<void>((ok) => server.close(() => ok()));
  }
  throw new Error("serveProbePage: no free port outside the reserved set");
}

/** Build a probe bundle, inline it + the theme CSS into the HTML template,
 *  write to tmpdir. Shared by the widget and screen render paths, they
 *  differ only in entry point + HTML template. Returns the generated HTML
 *  path. */
export async function prepareProbePage(opts: PreparePageOpts): Promise<string> {
  console.log(`Bundling ${opts.entry} with esbuild...`);
  const bundleResult = await build({
    entryPoints: [opts.entry],
    bundle: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    jsx: "automatic",
    write: false,
    sourcemap: "inline",
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env": "{}",
    },
    alias: opts.alias,
    plugins: [cssSideEffectPlugin],
  });
  const bundleJs = bundleResult.outputFiles[0].text;

  const htmlTemplate = await readFile(opts.htmlTemplate, "utf8");
  const themeCss = themeTokens(await readFile(THEME_TOKENS_CSS, "utf8"));
  const fontFace = await jetbrainsMonoFontFace();
  const documentCss = documentDefaults(await readFile(APP_GLOBAL_CSS, "utf8"));

  // Inline-script payload may contain `</script>` (rare but possible in
  // bundled React code embedded as strings); escape so the host page
  // doesn't terminate the script tag early. Use a function-form `.replace`
  // so the replacement string is treated literally, String.replace's
  // string form interprets `$&`, `$1`, etc. as backreferences, which would
  // corrupt the bundle (React's sanitisation helpers use `$&` extensively).
  const escapedBundle = bundleJs.replace(/<\/script/gi, "<\\/script");
  /*
   * Resolve relative asset URLs against the app's public/ directory. The page
   * is written to the system tmpdir, where a relative URL would otherwise point.
   */
  const assetBase = `<base href="${pathToFileURL(join(PUBLIC_ASSETS, "/")).toString()}" />`;
  const htmlWithBundle = htmlTemplate
    .replace("<head>", () => `<head>\n    ${assetBase}`)
    .replace(
      /<style id="probe-theme">[\s\S]*?<\/style>/,
      () =>
        `<style id="probe-theme">${fontFace}${themeCss}${documentCss}</style>`,
    )
    .replace(
      opts.scriptSrcPlaceholder,
      () => `<script type="module">${escapedBundle}</script>`,
    );

  const probeHtmlOut = join(
    makeTempDir("gonogo-probe-"),
    `gonogo-probe-${opts.slug}-${process.pid}.html`,
  );
  await writeFile(probeHtmlOut, htmlWithBundle, "utf8");
  return probeHtmlOut;
}

/**
 * tokens.css verbatim, checked to actually declare tokens.
 *
 * The whole file rather than its first `:root` block, because the file's
 * `@media (pointer: coarse)` overrides live outside that block and
 * `renderScreens` emulates touch per breakpoint precisely so coarse-pointer
 * rules engage: injecting one block silently rendered every touch breakpoint at
 * desktop font sizes, which is the one thing the emulation exists to exercise.
 */
function themeTokens(css: string): string {
  if (!/--[a-z0-9-]+\s*:/.test(css)) {
    throw new Error("tokens.css: no custom properties found");
  }
  return css;
}

/**
 * The font declarations of the app's `body` rule, so a probe page sets the
 * same document defaults from the same source rather than a copied number.
 * Throws when the rule no longer sets a size, since a probe that quietly
 * falls back to 16px is the page this exists to remove.
 */
export function documentDefaults(globalCss: string): string {
  const withoutComments = globalCss.replace(/\/\*[\s\S]*?\*\//g, "");
  const body = /(?:^|\})\s*body\s*\{([^}]*)\}/.exec(withoutComments);
  const kept = (body?.[1] ?? "")
    .split(";")
    .map((declaration) => declaration.trim())
    .filter((declaration) => /^font-(?:family|size)\s*:/.test(declaration));
  if (!kept.some((declaration) => declaration.startsWith("font-size"))) {
    throw new Error("global.css: the body rule sets no font-size");
  }
  return `\nbody { ${kept.join("; ")}; }\n`;
}

/** Wipe stale artifacts from the output dir before regenerating. Only
 *  touches top-level files whose extension is in the allowlist so a stray
 *  sibling directory is never recursively destroyed. */
async function cleanArtifacts(
  dir: string,
  allow: ReadonlySet<string>,
  matches: (name: string) => boolean = () => true,
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const dot = entry.name.lastIndexOf(".");
    if (dot < 0) continue;
    const ext = entry.name.slice(dot).toLowerCase();
    if (!allow.has(ext)) continue;
    if (!matches(entry.name)) continue;
    await rm(join(dir, entry.name));
    removed++;
  }
  if (removed > 0) {
    console.log(`Cleaned ${removed} stale artifact(s) from ${dir}`);
  }
}

/** The controls a scene lets open a panel below themselves, by accessible name. */
function fixtureOpensBelow(fixture: Record<string, unknown>): string[] {
  const meta = fixture._meta;
  if (typeof meta !== "object" || meta === null) return [];
  const names: unknown = Reflect.get(meta, "opensBelow");
  return Array.isArray(names)
    ? names.filter((n): n is string => typeof n === "string")
    : [];
}

/** The mode with the most tile area, where a widget has room to show every control. */
function largestMode(modes: readonly SizeMode[]): SizeMode | undefined {
  return [...modes].sort((a, b) => b.w * b.h - a.w * a.h)[0];
}

/** One scene a render config renders: a fixture file and what it holds. */
export interface SceneFixture {
  name: string;
  file: string;
  data: Record<string, unknown>;
  /** Overlaid on every mode's config for this scene, so a generated scene can set what the modes would otherwise override. */
  modeConfig?: Record<string, unknown>;
  /** A scene the gate generated, whose findings are measured against its own debt list. */
  stress?: boolean;
}

/** The scenes `config` renders: every top-level `.json` in its fixtures directory. */
export async function sceneFixtures(
  config: WidgetRenderConfig,
): Promise<SceneFixture[]> {
  const authored = await authoredScenes(config);
  return config.stress ? stressScenes(config.widgetId, authored) : authored;
}

async function authoredScenes(
  config: WidgetRenderConfig,
): Promise<SceneFixture[]> {
  const fixturesDir = resolve(COMPONENTS_SRC, config.fixturesPath);
  const files = (await readdir(fixturesDir)).filter((e) => e.endsWith(".json"));
  const fixtures: SceneFixture[] = [];
  for (const entry of files.sort()) {
    const file = join(fixturesDir, entry);
    fixtures.push({
      name: entry.replace(/\.json$/, ""),
      file,
      data: fixtureObject(file, await readFile(file, "utf8")),
    });
  }
  return fixtures;
}

/** A fixture file's top-level object, or a failure naming the file. */
function fixtureObject(path: string, raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} does not hold a JSON object.`);
  }
  return wireEmitsAsChannels(parsed as Record<string, unknown>);
}

/**
 * An Uplink's own fixtures name each `_stream` emit by wire `topic` and `payload`; the probe replays `channel` and `value`.
 */
function wireEmitsAsChannels(
  fixture: Record<string, unknown>,
): Record<string, unknown> {
  const stream = fixture._stream;
  if (typeof stream !== "object" || stream === null || !("emits" in stream)) {
    return fixture;
  }
  const { emits } = stream;
  if (!Array.isArray(emits)) return fixture;
  const channelled = emits.map((emit) => {
    if (typeof emit !== "object" || emit === null || !("topic" in emit)) {
      return emit;
    }
    const { topic, payload, ...rest } = emit;
    return { ...rest, channel: topic, value: payload };
  });
  return { ...fixture, _stream: { ...stream, emits: channelled } };
}

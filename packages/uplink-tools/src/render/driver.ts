import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Locator, Page } from "playwright";
import type {
  RenderProbeApi,
  ScenePayload,
  SceneReport,
  SceneStep,
  SceneTarget,
  UnreadTopics,
  UplinkInventory,
} from "../render-probe";
import type { UplinkPackage } from "./context";
import { encodeGif } from "./gif";
import { growRootToContent, restScrollersAtTop } from "./grow";
import {
  type HeldStage,
  type HeldVerdict,
  judgeHeld,
  mountForHeld,
} from "./held";
import { buildProbePage, type ProbePage } from "./page";
import { pngSize } from "./png";
import {
  OTHER_SCREEN_ATTR,
  PROBE_CHROME_ATTR,
  RENDER_PROBE_GLOBAL,
} from "./probe-global";
import { recordRenders, removeRecordedRenders } from "./rendered-files";
import { payloadFor } from "./sceneModel";
import {
  assertEveryWidgetCovered,
  buildScenes,
  type Scene,
  type SceneAct,
} from "./scenes";
import {
  ADMISSIBLE_PROPERTIES,
  type AssetShape,
  foldShape,
  RECORDED_ATTRIBUTES,
  readShapeText,
  type ShapeCapture,
  settleAnimations,
} from "./shape";
import { typedBy } from "./typing";

/*
 * The Playwright half: one browser, one page, every scene.
 * One init script pins `Date.now`, `new Date()`, `performance.now`, `Math.random` and `crypto.randomUUID` before any module runs; when callbacks run belongs to a motion scene's own clock (`./sceneClock`).
 */

/**
 * The browser engine a render runs in. Useful for drawing pictures in the
 * engine the committed pictures were generated with. Taken by
 * {@link RenderOptions}.
 *
 * @category Rendering scenes
 */
export type Engine = "chromium" | "firefox" | "webkit";

/**
 * The Playwright browser type for `name`, imported only when an engine is
 * launched. Playwright is an optional peer, so a missing install fails with a
 * message naming it. Useful for letting an author run the other `uplink-tools`
 * commands without installing a browser. Used by the render driver before it
 * launches a browser.
 */
export async function engine(name: Engine) {
  let playwright: typeof import("playwright");
  try {
    playwright = await import("playwright");
  } catch (err) {
    if (
      err instanceof Error &&
      /Cannot find (module|package)|ERR_MODULE_NOT_FOUND/.test(err.message)
    ) {
      throw new Error(
        "rendering needs playwright, which is not installed. It is your " +
          "dependency rather than ui-kit's, so an author who pins a version " +
          "gets the one they pinned:\n" +
          "  npm i -D playwright && npx playwright install chromium\n" +
          "Both halves are needed: the package drives a browser and the second " +
          "command downloads one.",
      );
    }
    throw err;
  }
  return playwright[name];
}

/** Arbitrary, stable: 2023-11-14T22:13:20Z. Only its fixedness matters. */
const FIXED_EPOCH_MS = 1_700_000_000_000;

async function pinTheClock(page: Page): Promise<void> {
  await page.addInitScript((fixed) => {
    const RealDate = Date;
    // A widget deriving layout from `new Date()` rather than `Date.now()` is
    // the gap this closes. Only the NO-ARGUMENT form is the nondeterministic
    // one, so every other overload is forwarded untouched.
    //
    // A function DECLARATION rather than an arrow function: an arrow has no
    // [[Construct]], so `new Date(x)` throws "Date is not a constructor" and
    // takes the whole page down before a single module runs. Nothing in the
    // page constructs a date until a first-party widget is mounted in it, so
    // the stand-in-host renders never reach the line. A declaration also
    // keeps its own name without the `__name` helper an anonymous function
    // assigned to a const picks up, which does not exist in the serialised
    // page context.
    function PinnedDate(this: unknown, ...args: unknown[]) {
      if (!new.target) return RealDate();
      return Reflect.construct(
        RealDate,
        args.length === 0 ? [fixed] : args,
        new.target,
      );
    }
    PinnedDate.prototype = RealDate.prototype;
    PinnedDate.now = () => fixed;
    PinnedDate.parse = RealDate.parse;
    PinnedDate.UTC = RealDate.UTC;
    Object.defineProperty(globalThis, "Date", { value: PinnedDate });
    performance.now = () => 0;
    let seed = 0x2545f491;
    Math.random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    let uuidCounter = 0;
    Object.defineProperty(globalThis.crypto, "randomUUID", {
      configurable: true,
      value: () => {
        uuidCounter++;
        const tail = uuidCounter.toString(16).padStart(12, "0");
        return `00000000-0000-4000-8000-${tail}`;
      },
    });
  }, FIXED_EPOCH_MS);
}

/**
 * Options for {@link renderUplink}: the engine, the output directory, which
 * scenes to draw and whether to keep a motion scene's frames. Useful for
 * drawing one scene or one Uplink. Set from the flags of the `render` and
 * `docs` commands.
 *
 * @category Rendering scenes
 */
export interface RenderOptions {
  /** The browser engine to draw in. */
  engine: Engine;
  /** Where the pictures are written. */
  outDir: string;
  /** Only scenes whose name matches. */
  scene?: string;
  /** Keep the numbered PNG frames of a motion scene beside its GIF. */
  frames: boolean;
  /** Which Uplink to draw, when the client registers more than one. */
  uplinkId?: string;
  /** Extra modules bundled into the page on top of the package's own
   *  `gonogo.renderWith`, so a one-off run can name a host the package does not
   *  declare. See `ScenePayload.host`. */
  withModules?: readonly string[];
  /**
   * Write each asset's raw shape text beside it as `<asset>.shape.txt`.
   *
   * A shape is a hash, so a mismatch can otherwise only ever say "different",
   * and a gate that reports a change without a way to see the change is one
   * people mute. This is what `uplink-shape-engines.mjs` diffs when two engines
   * disagree, and what an author dumps when `docs --check` names an asset they
   * did not expect.
   */
  dumpShapes?: boolean;
}

/**
 * One image or animation {@link renderUplink} wrote: its scene, size mode, file
 * and shape. Useful for telling the author which pictures a render produced and
 * whether they changed. Returned in {@link RenderResult} and read by the
 * `docs` command's check.
 *
 * @category Rendering scenes
 */
export interface RenderedAsset {
  /** The scene the picture is of. */
  scene: Scene;
  /** The size mode it was drawn at. */
  mode: string;
  /** Path relative to `outDir`. */
  file: string;
  /** A still picture or a motion one. */
  kind: "still" | "motion";
  /** What this render is, comparable across machines. See `./shape`. */
  shape: AssetShape;
}

/**
 * What {@link renderUplink} returns: what the Uplink registered, its scenes, and
 * every picture written. Useful for writing the generated page from the
 * pictures just drawn. Used by the `docs` command.
 *
 * @category Rendering scenes
 */
export interface RenderResult extends UplinkScenes {
  /** The pictures drawn. */
  assets: RenderedAsset[];
}

/**
 * What a probe page knows before any scene is mounted: what the Uplink
 * registered, its scenes, the registrations that have no scene and the font
 * mode. Useful for building the page's text without drawing anything. Returned
 * by {@link readUplinkScenes} and extended by {@link RenderResult}.
 */
export interface UplinkScenes {
  inventory: UplinkInventory;
  scenes: Scene[];
  /** `augment:<id>` / `contribution:<id>` with no scene. Named on the page. */
  unpreviewed: string[];
  fontMode: "locked" | "fallback";
  fontAdvice?: string;
}

type ProbeOptions = Pick<RenderOptions, "engine" | "uplinkId" | "withModules">;

/*
 * The probe's handle, declared on `globalThis` so the `tab.evaluate` bodies
 * below reach it by name. They are compiled here and run in the page, where
 * `installRenderProbe` has already put it there.
 */
declare global {
  var __gonogoRenderProbe: RenderProbeApi;
}

/**
 * The longest any one browser call in a render may take, in milliseconds. A
 * scene that never mounts leaves `evaluate` waiting forever with the browser
 * alive and idle, so every call into the page is raced against this and fails
 * the run instead of hanging it.
 */
export const RENDER_STEP_TIMEOUT_MS = 60_000;

/** A browser call that outlived {@link RENDER_STEP_TIMEOUT_MS}. */
export class RenderStepTimeout extends Error {
  constructor(readonly step: string) {
    super(
      `${step} did not finish within ${RENDER_STEP_TIMEOUT_MS / 1000} seconds`,
    );
    this.name = "RenderStepTimeout";
  }
}

/** Fail with {@link RenderStepTimeout} when `work` is still pending at the limit. */
export function within<Result>(
  step: string,
  work: Promise<Result>,
): Promise<Result> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new RenderStepTimeout(step)),
      RENDER_STEP_TIMEOUT_MS,
    );
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/**
 * Load the Uplink into a probe page, read what it registers, and hand the open
 * tab to `body`. Every scene is built and coverage asserted before `body` runs.
 */
async function withProbe<Result>(
  pkg: UplinkPackage,
  opts: ProbeOptions,
  body: (
    tab: Page,
    read: UplinkScenes,
    pageErrors: string[],
  ) => Promise<Result>,
): Promise<Result> {
  const browser = await (await engine(opts.engine)).launch();
  const pageErrors: string[] = [];
  let page: ProbePage | undefined;
  try {
    page = await buildProbePage(pkg, [
      ...pkg.renderWith,
      ...(opts.withModules ?? []),
    ]);
    const context = await browser.newContext({
      viewport: { width: 900, height: 900 },
      deviceScaleFactor: 2,
      // Context level, so `prefers-reduced-motion`-guarded infinite pulses
      // collapse. `animations: "disabled"` covers the rest of the PICTURE and
      // only the picture. The shape read is a capture too, and settling that
      // one is `captureShape`'s job.
      reducedMotion: "reduce",
    });
    const tab = await context.newPage();
    tab.setDefaultTimeout(RENDER_STEP_TIMEOUT_MS);
    tab.on("pageerror", (err) => {
      if (isUnmountPlayAbort(err.message)) return;
      console.error(`  [page error] ${err.message}`);
      pageErrors.push(err.message);
    });
    tab.on("console", (msg) => {
      if (msg.type() === "error") console.error(`  [console] ${msg.text()}`);
    });
    await pinTheClock(tab);
    await tab.goto(pathToFileURL(page.file).toString(), {
      waitUntil: "domcontentloaded",
    });
    await tab.waitForFunction(
      (key) =>
        typeof (globalThis as Record<string, unknown>)[key as string] ===
        "object",
      RENDER_PROBE_GLOBAL,
      { timeout: Math.min(20_000, RENDER_STEP_TIMEOUT_MS) },
    );

    const inventory = await within(
      "reading the Uplink's registrations",
      tab.evaluate(
        ([key, uplinkId]) =>
          globalThis[key as typeof RENDER_PROBE_GLOBAL].readInventory(
            uplinkId as string | undefined,
          ),
        [RENDER_PROBE_GLOBAL, opts.uplinkId] as const,
      ),
    );

    const scenes = buildScenes(pkg, inventory);
    const { unpreviewed } = assertEveryWidgetCovered(scenes, inventory);
    return await body(
      tab,
      {
        inventory,
        scenes,
        unpreviewed,
        fontMode: page.font.mode,
        fontAdvice: page.font.advice,
      },
      pageErrors,
    );
  } finally {
    await browser.close();
    await page?.dispose();
  }
}

/**
 * Everything the page's text is built from, with no scene mounted and no file
 * written. It still opens a browser, because the registrations only exist once
 * the client has run, but it draws nothing. Useful for finding out whether the
 * generated page is current without drawing pictures. Used by the `docs`
 * command's check.
 */
export async function readUplinkScenes(
  pkg: UplinkPackage,
  opts: ProbeOptions,
): Promise<UplinkScenes> {
  return withProbe(pkg, opts, async (_tab, read) => read);
}

/**
 * Renders every scene of an Uplink in a real browser and writes a PNG for each
 * still scene and a GIF for each animated one. Useful for showing an operator
 * how each widget looks at each size it supports. Used by the `render` and
 * `docs` commands.
 *
 * @category Rendering scenes
 */
export async function renderUplink(
  pkg: UplinkPackage,
  opts: RenderOptions,
): Promise<RenderResult> {
  return withProbe(pkg, opts, async (tab, read, pageErrors) => {
    const all = read.scenes;
    const scenes = opts.scene ? all.filter((s) => s.name === opts.scene) : all;
    if (scenes.length === 0) {
      throw new Error(
        `uplink-tools: no scene named "${opts.scene}". Known scenes: ` +
          `${all.map((s) => s.name).join(", ")}`,
      );
    }

    await mkdir(opts.outDir, { recursive: true });
    const kept = await removeRecordedRenders(opts.outDir, opts.scene);

    const assets: RenderedAsset[] = [];
    const ledger = guestLedger(read.inventory);
    for (const scene of scenes) {
      await renderOneScene(tab, scene, opts, assets, ledger, read.inventory.id);
    }
    recordRenders(opts.outDir, [...kept, ...assets.map((a) => a.file)]);
    reportUnjudgedGuests(ledger, opts.scene !== undefined);

    if (pageErrors.length > 0) {
      // A crashed widget still writes a PNG, and on a dark widget a blank frame
      // reads as font hinting. A render error must never be something a reviewer
      // catches by eye.
      const unique = [...new Set(pageErrors)];
      throw new Error(
        `${pageErrors.length} uncaught page error(s); no render from this run ` +
          `is trustworthy:\n  ${unique.join("\n  ")}`,
      );
    }
    return { ...read, assets };
  });
}

/**
 * Name the guests no scene drew, which the held check therefore never
 * judged. Said rather than failed: a guest can legitimately draw nothing in
 * every scene this Uplink has, and the fix is a scene, which is the author's
 * call. Silent on a one-scene run, where most guests are simply not in view.
 */
function reportUnjudgedGuests(ledger: GuestLedger, oneScene: boolean): void {
  if (oneScene) return;
  const unjudged = ledger.guests.filter((g) => !ledger.judged.has(g.id));
  if (unjudged.length === 0) return;
  console.log(
    `\n  ! held: ${unjudged.length} guest(s) no scene draws, so nothing ` +
      "has checked what they show when the link drops: " +
      unjudged.map((g) => `${g.kind} ${g.id}`).join(", "),
  );
}

/**
 * The one page error a render is allowed to survive.
 *
 * A `<video>` element unmounted while a `play()` promise is still pending
 * rejects, and every scene after the first unmounts one. It says nothing about
 * the render: the frame that was captured was captured before the unmount, and
 * the element being torn down is the harness moving on. Nothing else is
 * forgiven, because a page error is otherwise a widget that threw and a PNG
 * that looks like a widget that did not.
 *
 * Matched on both halves of the sentence rather than on "play", so a genuine
 * playback failure still fails the run.
 */
function isUnmountPlayAbort(message: string): boolean {
  return (
    message.includes("play() request was interrupted") &&
    message.includes("new load request")
  );
}

/**
 * Draw one scene, and turn a browser call that outlived
 * {@link RENDER_STEP_TIMEOUT_MS} into an error naming the Uplink, the widget,
 * the scene and the engine.
 */
export async function renderOneScene(
  tab: Page,
  scene: Scene,
  opts: RenderOptions,
  assets: RenderedAsset[],
  ledger: GuestLedger,
  uplink: string,
): Promise<void> {
  try {
    await drawScene(tab, scene, opts, assets, ledger);
  } catch (err) {
    if (!(err instanceof RenderStepTimeout)) throw err;
    throw new Error(
      `uplink-tools: ${err.message}.\n  Uplink ${uplink}, ` +
        `${scene.target.kind} ${scene.target.id}, scene ${scene.name}, ` +
        `engine ${opts.engine}.\n  The scene is stuck rather than slow: the ` +
        "browser is open and idle. Run `uplink-tools render --scene " +
        `${scene.name}\` to reproduce it on its own.`,
      { cause: err },
    );
  }
}

async function drawScene(
  tab: Page,
  scene: Scene,
  opts: RenderOptions,
  assets: RenderedAsset[],
  ledger: GuestLedger,
): Promise<void> {
  console.log(`\n── ${scene.target.kind} ${scene.target.id} / ${scene.name}`);
  const first = scene.modes[0];

  // The starved run, once per scene rather than once per mode: the question is about the FIXTURE, and a tile size cannot answer it.
  const starved = await mount(tab, payloadFor(scene, first, true));
  const heldPair = await heldRenders(tab, scene, first);
  if (heldPair) {
    await assertHeldShows(tab, scene, first, heldPair, ledger);
  }
  for (const [index, mode] of scene.modes.entries()) {
    const fed = await mount(tab, payloadFor(scene, mode, false));
    if (index === 0) assertFedRenderMeansSomething(scene, fed, starved);
    const control = index === 0 ? heldPair?.control : undefined;

    if (scene.steps && scene.steps.length > 0 && index === 0) {
      await captureMotion(tab, scene, mode, opts, assets, control);
      assertEveryEmitLanded(scene, await refeed(tab));
      continue;
    }
    const file = `${scene.name}--${mode.name}.png`;
    await reportFit(tab, scene, mode.name);
    await performActs(tab, scene);
    // After the presses, never before them. A tab's content is not mounted
    // until its tab is selected, so a topic only that content reads had no
    // subscriber while the fixture was emitting; production replays the last
    // value on subscribe and this is where the harness does the same. What is
    // still unread once the presses have run is the real finding.
    assertEveryEmitLanded(scene, await refeed(tab));
    if (control) assertRendersRepeat(scene, control, await readScene(tab));
    // Read BEFORE the grow, which writes a measured height into `#root`'s inline
    // style and lets every ResizeObserver in the tree settle against it. The
    // shape is meant to be the same on any machine, and the state after that
    // step is the one place in the run where it would not be.
    const capture = await captureShape(tab);
    if (opts.dumpShapes) {
      await writeFile(join(opts.outDir, `${file}.shape.txt`), capture.text);
    }
    const shape = foldShape([capture]);
    await growToFullContent(tab);
    await assertEveryPaintVisible(tab, scene, mode.name);
    const png = await shoot(tab, join(opts.outDir, file));
    if (scene.hero && index === 0) warnOnExtremeAspectRatio(scene, file, png);
    assets.push({ scene, mode: mode.name, file, kind: "still", shape });
    // The visible text is printed because a picture is the one output a
    // terminal cannot show you, and this is the cheapest way for an author to
    // see that the render carries the words they expected.
    console.log(`   ${file}  ${fed.visibleText.slice(0, 110)}`);
  }
}

/**
 * One reading of the mounted widget, taken once it has stopped moving.
 *
 * The whitelists travel as an argument so the page function closes over
 * nothing. `settleAnimations` is why this is not a single `evaluate`: see its
 * doc comment for the defect, which is that a transition still running at read
 * time puts a stopwatch inside the hash.
 *
 * Then it reads twice and requires the two to agree, which is the part that
 * makes this checkable rather than hopeful. Settling covers the cause we found;
 * a second reading covers the ones we have not, because anything still moving
 * for any other reason (an animation with no end that touches an admissible
 * property, a pending `ResizeObserver`, a live clock that escaped pinning)
 * shows up as two readings that differ. A shape gate whose own reading drifts
 * is a random number generator, and this repo has now spent a day proving that
 * from the outside. It fails here instead, at the moment the render is taken,
 * naming the line.
 */
async function captureShape(tab: Page): Promise<ShapeCapture> {
  const read = (): Promise<ShapeCapture> =>
    within(
      "reading the widget's shape",
      tab.evaluate(readShapeText, {
        properties: ADMISSIBLE_PROPERTIES as readonly string[],
        attributes: RECORDED_ATTRIBUTES,
      }),
    );

  let previous: ShapeCapture | undefined;
  let capture: ShapeCapture | undefined;
  let endless: string[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    endless = (
      await within("settling animations", tab.evaluate(settleAnimations))
    ).endless;
    previous = capture;
    capture = await read();
    if (previous !== undefined && previous.text === capture.text) {
      return capture;
    }
    await settle(tab);
  }

  // The two readings that actually disagreed, rather than a fresh pair: a fourth read could agree by luck and print a message with no difference in it.
  const before = (previous as ShapeCapture).text.split("\n");
  const after = (capture as ShapeCapture).text.split("\n");
  const differs = before.findIndex((row, i) => row !== after[i]);
  const line = differs === -1 ? before.length : differs;
  throw new Error(
    "render shape: the widget is still changing after three settles, so its " +
      "shape is a reading off a clock rather than a fact about the code.\n" +
      `  line ${line + 1}\n` +
      `    ${before[line] ?? "(end)"}\n` +
      `    ${after[line] ?? "(end)"}\n` +
      (endless.length > 0
        ? `  animations with no end, running during the read: ${[...new Set(endless)].join(", ")}`
        : "  no endless animation was running, so something outside CSS is moving."),
  );
}

/**
 * Say, under each render, what the operator cannot read at that size.
 *
 * Printed rather than thrown, and that is the only thing about it worth
 * arguing over. It is an author's own render run, not a gate: failing it would
 * stop the pictures being produced, which is the one thing the author came here
 * for, and a check that blocks the tool it rides in is a check people stop
 * running. The repo's own gate over every widget at once fails; this tells the
 * author, at the moment they are looking at the widget, which of their own
 * sizes is unreadable.
 *
 * Taken before `growToFullContent`, which lifts the vertical crop so the
 * picture shows the whole widget: an audit after that has measured a tile
 * nobody runs.
 */
async function reportFit(tab: Page, scene: Scene, mode: string): Promise<void> {
  const findings = await within(
    "auditing what is readable at this size",
    tab.evaluate(
      (key) => globalThis[key as typeof RENDER_PROBE_GLOBAL].auditMinFit(),
      RENDER_PROBE_GLOBAL,
    ),
  );
  if (findings.length === 0) return;
  console.log(
    `   ! ${scene.name} @ ${mode}: ${findings.length} thing(s) an operator ` +
      `cannot read at this size`,
  );
  for (const f of findings.slice(0, 4)) {
    console.log(`     ${f.kind} ${f.px}px [${f.axis}]  "${f.text}"`);
  }
  if (findings.length > 4) {
    console.log(`     ... and ${findings.length - 4} more`);
  }
  console.log(
    "     A heading that will not fit wants <Panel compactTitle>; content " +
      "that overflows wants a scroller. If neither is honest, raise the " +
      "widget's minSize.",
  );
}

async function mount(tab: Page, payload: ScenePayload): Promise<SceneReport> {
  return within(
    "mounting the scene",
    tab.evaluate(
      ([key, scene]) =>
        globalThis[key as typeof RENDER_PROBE_GLOBAL].renderScene(
          scene as ScenePayload,
        ),
      [RENDER_PROBE_GLOBAL, payload] as const,
    ),
  );
}

/** Feed whatever `_scene.before` has just mounted, and read back what is still
 *  unread. See the probe's `refeedScene`. */
function refeed(tab: Page): Promise<UnreadTopics> {
  return within(
    "feeding the mounted scene",
    tab.evaluate(
      (key) => globalThis[key as typeof RENDER_PROBE_GLOBAL].refeedScene(),
      RENDER_PROBE_GLOBAL,
    ),
  );
}

function readScene(tab: Page): Promise<SceneReport> {
  return within(
    "reading the mounted scene",
    tab.evaluate(
      (key) => globalThis[key as typeof RENDER_PROBE_GLOBAL].readScene(),
      RENDER_PROBE_GLOBAL,
    ),
  );
}

/**
 * Every string `_scene.paints` names is on screen and readable.
 *
 * Measured through the real layout, which is the whole point: a jsdom suite
 * computes none, so text squeezed to zero width by a neighbour that wrapped
 * satisfies every `toBeInTheDocument` while being unreadable in a browser.
 *
 * Two ways a label loses. Zero width is the one that motivated the check: a
 * launch complex's own name rendered at nothing beside a detail sentence that
 * took the whole row. Clipping is the other, and it is the one a bounding box
 * alone cannot see, because `text-overflow: ellipsis` leaves a box of perfectly
 * respectable size showing "V...". Both are the same failure to a reader, so both
 * fail here.
 *
 * Collected across the whole list before throwing, so an author fixing a scene
 * sees all of it rather than one label per run. Grown to full content first, so
 * a label below the tile's fold is a visible label and not a failure.
 */
async function assertEveryPaintVisible(
  tab: Page,
  scene: Scene,
  mode: string,
): Promise<void> {
  const failures: string[] = [];
  for (const text of scene.paints) {
    const matches = tab.locator("#root").getByText(text, { exact: false });
    const found = await matches.count().catch(() => 0);
    // Harness chrome does not count. A stand-in host's title is inside `#root`
    // like everything else, and `paints: ["FUEL"]` was passing against
    // "FUEL STATUS (stand-in host)" on a scene whose augment drew nothing.
    const subject: Locator[] = [];
    for (let i = 0; i < found; i++) {
      const one = matches.nth(i);
      const chrome = await one
        .evaluate(
          (el, attr) => el.closest(`[${attr}]`) !== null,
          PROBE_CHROME_ATTR,
        )
        .catch(() => false);
      if (!chrome) subject.push(one);
    }
    const count = subject.length;
    if (count === 0) {
      failures.push(
        found === 0
          ? `"${text}" is not on the page at all`
          : `"${text}" is on the page ONLY in the harness's stand-in host ` +
              `title, never in the ${scene.target.kind} itself`,
      );
      continue;
    }
    // ANY readable instance passes, rather than the first. A hosted scene mounts
    // every augment registered on the host's slot, so a common label like
    // "Funds" legitimately appears several times, and asking only the first
    // whether it survived is asking about an arbitrary one of them.
    const verdicts: string[] = [];
    for (const one of subject) {
      const verdict = await readable(one);
      if (verdict === null) {
        verdicts.length = 0;
        break;
      }
      verdicts.push(verdict);
    }
    if (verdicts.length > 0) {
      failures.push(
        `"${text}" appears ${count === 1 ? "once" : `${count} times`} and is ` +
          `readable nowhere: ${[...new Set(verdicts)].join("; ")}`,
      );
    }
  }
  if (failures.length === 0) return;
  throw new Error(
    `${scene.name} (${scene.target.kind} ${scene.target.id}) at ${mode}: ` +
      `${failures.length} of ${scene.paints.length} "_scene.paints" ` +
      `entries did not survive the layout:\n  ${failures.join("\n  ")}\n` +
      "Either the render is wrong, or this shape genuinely cannot carry the " +
      'text, in which case narrow the scene with "_scene": { "modes": [...] }.',
  );
}

/**
 * `_scene.before`, through real input events.
 *
 * A press goes through the accessible name rather than a selector, because that
 * is the handle an operator has and a class name is not: a control renamed out
 * from under a scene should fail here rather than quietly photograph the state
 * before the press.
 */
async function performActs(
  tab: Page,
  scene: Scene,
  missing: "throw" | "skip" = "throw",
): Promise<void> {
  for (const act of scene.before) {
    await performAct(tab, scene, act, missing, "_scene.before");
    if (act.type !== undefined) await typeAs(tab, scene, act, act.type);
    await settle(tab);
  }
}

/** The scene time one slice of a waiting act passes, so an answer to one timer can start the next. */
const WAIT_SLICE_MS = 50;

/** One act, except the typing of a `type`, which its caller spreads over frames or not. */
async function performAct(
  tab: Page,
  scene: Scene,
  act: SceneAct,
  missing: "throw" | "skip",
  field: string,
): Promise<void> {
  if (act.waitMs !== undefined) {
    for (let left = act.waitMs; left > 0; left -= WAIT_SLICE_MS) {
      await step(tab, { waitMs: Math.min(left, WAIT_SLICE_MS) }, 0);
    }
    return;
  }
  if (act.press !== undefined) {
    const control = await pressable(tab, scene, act.press, act.as);
    if (control === null && missing === "skip") return;
    if (control === null) {
      throw new Error(
        `${scene.name}: "${field}" presses "${act.press}"${on(scene, act)}, ` +
          "which is not a button, a tab or a tree item on screen at that " +
          "point. Presses run in order, so a control that only appears after " +
          "an earlier press has to come after it.",
      );
    }
    if (isDrawn(scene, act.as)) await control.click();
    // Another screen lies under the drawn one, where no pointer can reach it.
    else await control.evaluate((el) => (el as HTMLElement).click());
    return;
  }
  if (act.keys !== undefined || act.type !== undefined) {
    if (act.into !== undefined) {
      const box = await firstOn(tab, scene, act.as, (at) =>
        at.getByRole("textbox", { name: act.into }),
      );
      if (box === null && missing === "skip") return;
      if (box === null) {
        throw new Error(
          `${scene.name}: "${field}" types into "${act.into}"` +
            `${on(scene, act)}, which is not a text box on screen at that point.`,
        );
      }
      await withFocusOn(tab, scene, act, () => box.focus());
    }
    await withFocusOn(tab, scene, act, async () => {
      for (const key of act.keys ?? []) await tab.keyboard.press(key);
    });
    return;
  }
  if (act.hover !== undefined) {
    const target = tab.locator(act.hover).first();
    await target.scrollIntoViewIfNeeded().catch(() => {});
    const box = await target.boundingBox().catch(() => null);
    if (box === null && missing === "skip") return;
    if (box === null) {
      throw new Error(
        `${scene.name}: "${field}" hovers "${act.hover}", which matched ` +
          "nothing that is laid out.",
      );
    }
    // A plain pointer move, not `locator.hover()`. That one refuses when
    // something is painted over the target, which is the normal case for a
    // hover-gated overlay: the chrome sits on top of the video it is gating.
    // What a hover-gate reads is where the pointer IS, so that is what this
    // sets.
    await tab.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    return;
  }
  await restPointer(tab);
}

/** Type `text` where the act's screen has its focus. */
function typeAs(
  tab: Page,
  scene: Scene,
  act: SceneAct,
  text: string,
): Promise<void> {
  return withFocusOn(tab, scene, act, () => tab.keyboard.type(text));
}

/**
 * Run `work` with the act's screen holding the page's focus, then give the drawn
 * screen its own back. A page has one focus where the app has one for each
 * screen, so each screen's is kept while another is typed on.
 */
async function withFocusOn(
  tab: Page,
  scene: Scene,
  act: SceneAct,
  work: () => Promise<void>,
): Promise<void> {
  const away = !isDrawn(scene, act.as);
  if (away) await switchFocus(tab, act.as);
  await work();
  if (away) await switchFocus(tab, undefined);
}

function switchFocus(tab: Page, to: string | undefined): Promise<void> {
  return within(
    "moving the focus between screens",
    tab.evaluate(
      ([attr, name]) => {
        const page = globalThis as {
          __gonogoScreenFocus?: Map<string, Element>;
        };
        page.__gonogoScreenFocus ??= new Map();
        const held = page.__gonogoScreenFocus;
        const from = document.activeElement;
        if (from && from !== document.body) {
          const screen = from.closest(`[${attr}]`)?.getAttribute(attr) ?? "";
          held.set(screen, from);
          (from as HTMLElement).blur();
        }
        const next = held.get(name);
        if (next?.isConnected) {
          (next as HTMLElement).focus({ preventScroll: true });
        }
      },
      [OTHER_SCREEN_ATTR, to ?? ""] as const,
    ),
  );
}

/** Whether an act's screen is the one in the picture. */
function isDrawn(scene: Scene, as: string | undefined): boolean {
  return as === undefined || as === scene.screens?.[0];
}

function on(scene: Scene, act: SceneAct): string {
  return isDrawn(scene, act.as) ? "" : ` on screen "${act.as}"`;
}

/** The first match on one screen of the scene, or null when it has none. */
async function firstOn(
  tab: Page,
  scene: Scene,
  as: string | undefined,
  find: (at: Page | Locator) => Locator,
): Promise<Locator | null> {
  if (!isDrawn(scene, as)) {
    const found = find(tab.locator(`[${OTHER_SCREEN_ATTR}="${as}"]`)).first();
    return (await found.count()) > 0 ? found : null;
  }
  const found = find(tab);
  // The page rather than `#root`, which a popover or a dialog is drawn outside of.
  for (let i = 0; i < (await found.count()); i++) {
    const elsewhere = await found
      .nth(i)
      .evaluate(
        (el, attr) => el.closest(`[${attr}]`) !== null,
        OTHER_SCREEN_ATTR,
      );
    if (!elsewhere) return found.nth(i);
  }
  return null;
}

/**
 * The control an accessible name reaches, or null when nothing does.
 *
 * A tab is tried after a button because a tab is a press an operator makes
 * and `role="tab"` is not `role="button"`. Without it every augment hosted
 * inside a tabbed widget was unreachable: the host renders its first tab, the
 * scene can never open the one the augment is in, and the only fixture that
 * could be written was one photographing a panel the augment is not on. Three
 * of the app's own hosts tab their content. A tree item is how a file list is
 * pressed.
 */
async function pressable(
  tab: Page,
  scene: Scene,
  name: string,
  as: string | undefined,
): Promise<Locator | null> {
  for (const role of ["button", "tab", "treeitem"] as const) {
    const found = await firstOn(tab, scene, as, (at) =>
      at.getByRole(role, { name }),
    );
    if (found) return found;
  }
  return null;
}

/**
 * Put the pointer somewhere the widget is not.
 *
 * Past the tile's own bottom-right corner rather than at negative coordinates:
 * the browser clamps those back into the viewport, whose origin is inside the
 * tile, so a hover-gated control asked to rest was hovered instead and both
 * halves of a resting/hovered pair came out identical.
 */
async function restPointer(tab: Page): Promise<void> {
  const viewport = tab.viewportSize() ?? { width: 900, height: 900 };
  const rect = await tab.evaluate(() => {
    const el = document.getElementById("root");
    if (!el) return null;
    const box = el.getBoundingClientRect();
    return { right: box.right, bottom: box.bottom };
  });
  await tab.mouse.move(
    Math.min(viewport.width - 1, (rect?.right ?? 0) + 20),
    Math.min(viewport.height - 1, (rect?.bottom ?? 0) + 20),
  );
}

/**
 * Two frames, which is what a React state change plus its layout costs, and
 * then whatever the change set the widget drawing. A step that does nothing is
 * exactly that.
 */
function settle(tab: Page): Promise<void> {
  return step(tab, {}, 0);
}

function step(tab: Page, what: SceneStep, deltaUt: number): Promise<void> {
  return within(
    "stepping the scene",
    tab.evaluate(
      ([key, s, d]) =>
        globalThis[key as typeof RENDER_PROBE_GLOBAL].stepScene(
          s as SceneStep,
          d as number,
        ),
      [RENDER_PROBE_GLOBAL, what, deltaUt] as const,
    ),
  );
}

/** `null` when this element carries the text readably, otherwise why it does not. */
async function readable(at: Locator): Promise<string | null> {
  const box = await at.boundingBox().catch(() => null);
  if (box === null) return "not laid out at all";
  if (box.width <= 0 || box.height <= 0) {
    return `painted at ${box.width}x${box.height}`;
  }
  // Its own overflow, not an ancestor's: `text-overflow: ellipsis` needs the
  // clip on the element carrying the text, so this is where the idiom lives. An
  // element overflowing VISIBLY is still readable and is not a failure.
  return at
    .evaluate((el) => {
      if (getComputedStyle(el).overflowX === "visible") return null;
      const over = el.scrollWidth - el.clientWidth;
      return over > 1
        ? `clipped, ${over}px of it outside the ${el.clientWidth}px it is given`
        : null;
    })
    .catch(() => null);
}

async function shoot(tab: Page, path: string): Promise<Buffer> {
  await fitViewportToRoot(tab);
  const root = await tab.$("#root");
  if (!root) throw new Error("render: #root vanished after mount");
  return within(
    "taking the screenshot",
    root.screenshot({ path, animations: "disabled" }),
  );
}

/**
 * Make the viewport tall enough to hold the whole widget in one go.
 *
 * An element screenshot taller than the viewport is captured by scrolling and
 * stitching, and scrolling the page also scrolls anything under it that still
 * has an overflow of its own. A `Panel` whose body did not quite grow to fit
 * therefore scrolled between two captures and the stitched image showed the
 * same rows twice, which reads as a widget that renders its contents twice.
 * Fitting the viewport first means nothing ever scrolls.
 */
async function fitViewportToRoot(tab: Page): Promise<void> {
  const height = await within(
    "measuring the widget",
    tab.evaluate(
      () =>
        document.getElementById("root")?.getBoundingClientRect().height ?? 0,
    ),
  );
  const wanted = Math.ceil(height) + VIEWPORT_MARGIN_PX;
  const current = tab.viewportSize();
  if (!current || wanted <= current.height) return;
  await tab.setViewportSize({ width: current.width, height: wanted });
  await settle(tab);
}

/** Room for the tile's own outer inset, so nothing sits on the viewport edge. */
const VIEWPORT_MARGIN_PX = 64;

/**
 * Grow `#root` so the image shows the whole widget, then let it settle.
 *
 * The mount already laid out at the real tile width, so responsive breakpoints
 * stay honest; only the vertical crop is lifted. See `growRootToContent` for
 * which overflow counts.
 *
 * On by default here, unlike the first-party visual gate: a per-tile baseline
 * wants the crop, and a reader of a docs page wants the widget.
 */
async function growToFullContent(tab: Page): Promise<void> {
  await within("growing the widget", tab.evaluate(growRootToContent));
  await within("resting the scrollers", tab.evaluate(restScrollersAtTop));
  // ResizeObserver-driven bits (gauges, tapes, scroll glow) settle at the final height before the shot.
  await settle(tab);
}

/**
 * The check the operator asked for, and it is exact rather than textual.
 *
 * An empty widget renders the same whether it works or not, so a render of an
 * unfed scene is a picture that looks like a working widget with no data. Two
 * widgets in this repo once carried 96 committed baselines between them that were
 * renders of nothing, and a textual detector found one and missed the other,
 * because one empty state is a sentence and the other is punctuation.
 *
 * So the comparison is between the same scene fed and starved. If they match, the
 * render does not depend on the fixture, whatever the scenario is called. The only
 * escape is `_scene.expectsEmpty`, which takes a written reason, and which still
 * has to render something.
 */
function assertFedRenderMeansSomething(
  scene: Scene,
  fed: SceneReport,
  starved: SceneReport,
): void {
  if (fed.boxCount === 0) {
    throw new Error(
      `${scene.name} (${scene.target.kind} ${scene.target.id}): the render is ` +
        "BLANK, not one painted element. Nothing mounted, or the mount threw " +
        "before painting.",
    );
  }
  if (scene.expectsEmpty) {
    if (fed.visibleText.length === 0) {
      throw new Error(
        `${scene.name}: "_scene.expectsEmpty" says this scene is an empty ` +
          `state ("${scene.expectsEmpty}"), but the render carries no visible ` +
          "text of its own. An empty state a reader can see is a render; a " +
          "blank frame is not, and expectsEmpty is not a way to wave one " +
          "through. A stand-in host's title does not count towards this: it is " +
          "the harness talking, and it reads the same whether the scene " +
          "rendered anything or not.",
      );
    }
    return;
  }
  if (fed.signature === starved.signature) {
    throw new Error(
      `${scene.name} (${scene.target.kind} ${scene.target.id}): this scene ` +
        "renders IDENTICALLY with its fixture suppressed, so the picture " +
        "contains none of the data the fixture feeds.\n" +
        `  what a reader sees: ${JSON.stringify(fed.visibleText.slice(0, 160))}\n` +
        `  topics the fixture emits: ${scene.emits.map((e) => e.topic).join(", ") || "(none)"}\n` +
        `  legacy keys: ${Object.values(scene.dataSources).flatMap(Object.keys).join(", ") || "(none)"}\n` +
        "Either the fixture feeds something this target does not read, or the " +
        "scene genuinely is an empty state, in which case say so with " +
        '"_scene": { "expectsEmpty": "<why>" }.',
    );
  }
}

/**
 * Whether a scene can be asked what it does when the link drops: it feeds the
 * stream, and it is not an empty state, which draws no figure to hold.
 */
function heldApplies(scene: Scene): boolean {
  return scene.emits.length > 0 && !scene.expectsEmpty;
}

/** The scene's whole render in both states, at the first mode. */
interface HeldPair {
  live: SceneReport;
  held: SceneReport;
}

/** An augment or contribution, and the slot it fills. */
type Guest = SceneTarget & { slot: string };

/**
 * This Uplink's augments and contributions, which the held check judges
 * wherever a scene draws them, the ids it has judged at least once in this
 * run, and every widget's declared slots, for a guest filling a global one.
 */
interface GuestLedger {
  guests: Guest[];
  judged: Set<string>;
  hostSlots: Map<string, Set<string>>;
}

function guestLedger(inventory: UplinkInventory): GuestLedger {
  return {
    hostSlots: new Map(
      [...inventory.widgets, ...inventory.hosts].map((w) => [
        w.id,
        new Set([...w.augmentSlots, ...w.contributionSlots]),
      ]),
    ),
    guests: [
      ...inventory.augments.map((a) => ({
        kind: "augment" as const,
        id: a.id,
        slot: a.augments,
      })),
      ...inventory.contributions.map((c) => ({
        kind: "contribution" as const,
        id: c.id,
        slot: c.contributes,
      })),
    ],
    judged: new Set(),
  };
}

/**
 * Everything the held gate reads for one scene, mounted before the fed
 * render because that has to be the last mount: everything after it reads the
 * page as it was left.
 *
 * The fed state is mounted once more as a control. Two renders of one state
 * that differ would make every comparison read as a change, so the check
 * proves it can see "the same" before it trusts "different".
 */
async function heldRenders(
  tab: Page,
  scene: Scene,
  mode: Scene["modes"][number],
): Promise<(HeldPair & { control: SceneReport }) | undefined> {
  if (!heldApplies(scene)) return undefined;
  const staged = scene.stopsArriving === true;
  const control = await mountAs(tab, scene, mode, staged);
  const twin = await mountAs(tab, scene, mode, !staged);
  return staged
    ? { live: twin, held: control, control }
    : { live: control, held: twin, control };
}

function mountAs(
  tab: Page,
  scene: Scene,
  mode: Scene["modes"][number],
  stopsArriving: boolean,
  withhold?: SceneTarget,
): Promise<SceneReport> {
  return mountForHeld(heldStage(tab), scene, {
    ...payloadFor(scene, mode, false),
    stopsArriving,
    withhold,
  });
}

function heldStage(tab: Page): HeldStage {
  return {
    mount: (payload) => mount(tab, payload),
    act: (scene, missing) => performActs(tab, scene, missing),
    refeed: async () => {
      await refeed(tab);
    },
    finish: () =>
      within(
        "finishing the scene",
        tab.evaluate(
          (key) => globalThis[key as typeof RENDER_PROBE_GLOBAL].finishScene(),
          RENDER_PROBE_GLOBAL,
        ),
      ),
    read: () => readScene(tab),
  };
}

/** The widget a scene's guests are drawn inside, if the scene has a real one. */
function hostOf(scene: Scene): string | undefined {
  return (
    scene.host ?? (scene.target.kind === "widget" ? scene.target.id : undefined)
  );
}

/**
 * The held gate for one scene. Fails a subject that draws the same thing
 * whether its figures are arriving or not, and one that marks a figure held
 * without saying so. Every stream-fed scene is checked, so nothing escapes it
 * for want of a held fixture.
 *
 * A widget is judged on its whole render. A guest (an augment or a
 * contribution) is judged on what is left once the render without it is taken
 * away, in both states: the host around it may mark its own held readings, and
 * a render that changed only because the host did is exactly a correctly marked
 * panel carrying a figure nobody marked. The scene's own subject is judged,
 * and so is every other guest of this Uplink the scene's host draws: a guest
 * with no scene of its own is still on screen wherever its host is.
 */
async function assertHeldShows(
  tab: Page,
  scene: Scene,
  mode: Scene["modes"][number],
  pair: HeldPair & { control: SceneReport },
  ledger: GuestLedger,
): Promise<void> {
  const staged = scene.stopsArriving === true;
  const host = hostOf(scene);
  const withoutGuest = async (guest: SceneTarget) => ({
    live: (await mountAs(tab, scene, mode, false, guest)).elements,
    held: (await mountAs(tab, scene, mode, true, guest)).elements,
  });

  const subjectIsGuest = scene.target.kind !== "widget" && scene.host;
  const verdict = judgeHeld({
    live: pair.live.elements,
    held: pair.held.elements,
    hostOnly: subjectIsGuest ? await withoutGuest(scene.target) : undefined,
  });
  ledger.judged.add(scene.target.id);
  reportHeld(scene, scene.target, verdict, {
    staged,
    excuse: scene.unchangedWhenHeld,
    hosted: Boolean(subjectIsGuest),
  });

  if (!host) return;
  for (const guest of ledger.guests) {
    if (guest.id === scene.target.id) continue;
    const fills =
      guest.slot.startsWith(`${host}.`) ||
      ledger.hostSlots.get(host)?.has(guest.slot) === true;
    if (!fills) continue;
    const guestVerdict = judgeHeld({
      live: pair.live.elements,
      held: pair.held.elements,
      hostOnly: await withoutGuest(guest),
    });
    // Not drawn in this scene at all.
    if (guestVerdict.drawn.live === 0 && guestVerdict.drawn.held === 0)
      continue;
    ledger.judged.add(guest.id);
    reportHeld(scene, guest, guestVerdict, {
      staged,
      excuse: undefined,
      hosted: true,
    });
  }
}

function reportHeld(
  scene: Scene,
  subject: SceneTarget,
  verdict: HeldVerdict,
  how: { staged: boolean; excuse: string | undefined; hosted: boolean },
): void {
  const who = `${scene.name}: ${subject.kind} ${subject.id}`;
  if (how.excuse !== undefined && !verdict.unchanged) {
    throw new Error(
      `${who}: "_scene.unchangedWhenHeld" says this scene draws the same ` +
        `with the link dropped ("${how.excuse}"), and it no longer does: ` +
        `${verdict.changed} element(s) differ. Remove the field.`,
    );
  }
  if (verdict.unchanged && how.excuse === undefined) {
    throw new Error(
      `${who} draws exactly the same whether its figures are arriving or ` +
        `not${how.hosted ? ", once what its host draws for itself is taken out" : ""}` +
        `${how.staged ? "" : ' (compared against this scene rendered again with "_stream": { "stopsArriving": true })'}. ` +
        `It draws ${verdict.drawn.live} element(s) live and ${verdict.drawn.held} with the link dropped, and they match. ` +
        "An operator has no way to tell a held figure from a current one.\n" +
        "Mark what is held the way the kit does: read the value as a Reading " +
        "and draw it through `Unit` (or a `Meter`/readout fed the reading), so " +
        "it carries the held dot and says when it was read, or say it " +
        'in words ("held", "at last contact"). A guest in a host that marks ' +
        "itself is not covered by the host's mark: it reads its own data, so " +
        "it owns saying that data is held.\n" +
        "If the subject draws no figure an operator could take for current (a " +
        "vocabulary, a control, a label), say so on its scene with " +
        '"_scene": { "unchangedWhenHeld": "<why>" }.',
    );
  }
  if (verdict.unannounced.length > 0) {
    throw new Error(
      `${who}: with the link dropped it draws ${verdict.unannounced.length} ` +
        "held mark(s) with no caption saying so, so the dot is on screen and a " +
        "screen reader is told nothing:\n  " +
        `${verdict.unannounced.slice(0, 6).join("\n  ")}\n` +
        "Draw the figure through `Unit` or hand the kit instrument the reading, " +
        "each of which says its mark, rather than setting `data-held` by hand.",
    );
  }
  if (verdict.unchanged) {
    console.log(
      `   held ${subject.id}: unchanged with the link dropped, excused: ${how.excuse}`,
    );
    return;
  }
  console.log(
    `   held ${subject.id}: ${verdict.changed} of ` +
      `${verdict.drawn.live}/${verdict.drawn.held} element(s) differ with the link dropped` +
      `${how.staged ? "" : " (derived twin)"}`,
  );
  for (const line of verdict.differences.slice(0, 2)) {
    console.log(
      `     ${line.length > 150 ? `${line.slice(0, 147)}...` : line}`,
    );
  }
}

/** Fails when two renders of one state differ, naming the first element that does. */
function assertRendersRepeat(
  scene: Scene,
  control: SceneReport,
  fed: SceneReport,
): void {
  const a = control.elements;
  const b = fed.elements;
  const at = a.findIndex((line, i) => line !== b[i]);
  if (at === -1 && a.length === b.length) return;
  const i = at === -1 ? Math.min(a.length, b.length) : at;
  throw new Error(
    `${scene.name} (${scene.target.kind} ${scene.target.id}): two renders of ` +
      "the same state differ, so whether it changes when the link drops " +
      "cannot be read off a comparison.\n" +
      `  element ${i + 1}: ${a[i] ?? "(none)"}  vs  ${b[i] ?? "(none)"}\n` +
      "Something in the render is not pinned: a counter, a random id, a " +
      "clock the scene clock does not own.",
  );
}

/**
 * A `StubTransport` is subscription-gated exactly as production is, so an emit
 * to a topic nothing subscribed to is dropped in silence and the render is of no
 * data. This turns that whole class of bug into a named error.
 */
function assertEveryEmitLanded(scene: Scene, report: UnreadTopics): void {
  if (report.unsubscribedTopics.length === 0) return;
  throw new Error(
    `${scene.name} (${scene.target.kind} ${scene.target.id}): nothing in the ` +
      "mounted tree subscribed to " +
      `${report.unsubscribedTopics.length} emitted topic(s), so they were ` +
      "dropped:\n  " +
      `${report.unsubscribedTopics.join("\n  ")}\n` +
      `Topics the registration declares: ${scene.declaredTopics.join(", ") || "(none)"}\n` +
      (report.undeclaredTopics.length > 0
        ? `Not declared at all: ${report.undeclaredTopics.join(", ")}. ` +
          "Add the topic to the target's `channels` / `optionalChannels` / " +
          "`channelFamilies` / `dataRequirements`, or drop it from the fixture.\n"
        : "Declared, and nothing read it: either the target does not consume " +
          "the topic, or whatever gates the read never opened.\n"),
  );
}

/**
 * A motion scene, frame by frame off the pinned clock.
 *
 * That is the whole difference between this and a screen recording: the clock is
 * an input, so the same fixture produces the same frames on any machine. A still
 * already answers "what does this look like"; motion earns its place only where
 * the thing the widget exists to show is a change.
 */
async function captureMotion(
  tab: Page,
  scene: Scene,
  mode: { name: string; w: number; h: number; pxW: number; pxH: number },
  opts: RenderOptions,
  assets: RenderedAsset[],
  control?: SceneReport,
): Promise<void> {
  const frames: Buffer[] = [];
  const framesDir = join(opts.outDir, `${scene.name}.frames`);
  if (opts.frames) await mkdir(framesDir, { recursive: true });
  await performActs(tab, scene);
  if (control) assertRendersRepeat(scene, control, await readScene(tab));
  // Before the first frame, and once: a step that drives a control has to be
  // able to REACH it, and `page.mouse` works in viewport coordinates. A control
  // below the fold of a scrolling tile is at a y nothing is under, so the press
  // landed on the page and the film came out thirty-four identical frames.
  // Doing it here rather than per frame also keeps the framing fixed, which a
  // scroll between two frames would not.
  await growToFullContent(tab);
  await fitViewportToRoot(tab);
  // The state before the first step is a frame in its own right: the reader has to see what changed FROM.
  frames.push(await shootFrame(tab, opts, framesDir, frames.length));
  // One shape per frame, so the film's shape is the SEQUENCE and a step that
  // stopped firing changes it. A GIF is the asset that most needs this: its
  // bytes differ between two encodes of an unchanged tree, so bytes cannot say
  // whether the film moved and the shape can.
  const captures: ShapeCapture[] = [await captureShape(tab)];
  let holding = false;
  for (const { acts = [], ...told } of scene.steps ?? []) {
    const count = Math.max(1, told.frames ?? 1);
    const delta = (told.advanceUt ?? 0) / count;
    const wait = (told.waitMs ?? 0) / count;
    for (let i = 0; i < count; i++) {
      // The emit, the click and the pointer belong to the step's FIRST frame
      // only; repeating them would re-emit once per frame and mean something
      // else. `waitMs` is the exception, being an amount rather than an event.
      if (i === 0 && told.hold) {
        await holdPointer(tab, scene, told.hold);
        holding = true;
      }
      if (i === 0 && told.release) {
        await tab.mouse.up();
        holding = false;
      }
      // `waitMs` is divided, not repeated: the probe moves the scene clock that much per frame, the way `advanceUt` is divided.
      const perFrame: SceneStep =
        i === 0
          ? { ...told, frames: 1, waitMs: wait }
          : { frames: 1, waitMs: wait };
      for (const act of acts) {
        if (i === 0) await performAct(tab, scene, act, "throw", "acts");
        if (act.type === undefined) continue;
        const from = typedBy(act.type, i / count);
        const to = typedBy(act.type, (i + 1) / count);
        if (to > from) await typeAs(tab, scene, act, act.type.slice(from, to));
      }
      await step(tab, perFrame, delta);
      frames.push(await shootFrame(tab, opts, framesDir, frames.length));
      captures.push(await captureShape(tab));
    }
  }
  // A pointer left down outlives the scene and lands on whatever mounts next.
  if (holding) await tab.mouse.up();
  assertMotionMoved(scene, frames);
  const gif = encodeGif(frames, scene.motion);
  const file = `${scene.name}--${mode.name}.gif`;
  if (scene.hero) warnOnExtremeAspectRatio(scene, file, frames[0]);
  await writeFile(join(opts.outDir, file), gif);
  assets.push({
    scene,
    mode: mode.name,
    file,
    kind: "motion",
    shape: foldShape(captures),
  });
  console.log(`   ${file} (${frames.length} frames @ ${scene.motion.fps}fps)`);
}

/**
 * A motion scene whose frames are all the same byte-for-byte is a film of
 * nothing.
 *
 * The still path has the fed-versus-starved comparison and a motion scene had
 * no equivalent, so a GIF announcing thirty-four frames was indistinguishable
 * from one where every step missed. That is not hypothetical: it is how a
 * `hold` step reaching a control the page had scrolled past was found, having
 * produced a perfectly well-formed film of a widget sitting still.
 */
function assertMotionMoved(scene: Scene, frames: readonly Buffer[]): void {
  const first = frames[0];
  if (!first || frames.every((frame) => frame.equals(first))) {
    throw new Error(
      `${scene.name} (${scene.target.kind} ${scene.target.id}): all ` +
        `${frames.length} frames of this motion scene are IDENTICAL, so the ` +
        "film shows nothing happening. Either the steps did not reach what " +
        "they name, or this scene has no motion in it and wants to be a still.",
    );
  }
}

/**
 * A picture stretched past 4:1 either way is impractical in a README: too
 * wide to read without a horizontal scroll, or too tall to see in one
 * screenful. A warning rather than a failure, since a genuinely thin strip (an
 * action-group row) or a genuinely tall one (a terminal) is still a real,
 * honest shape for that widget, just one worth a human glancing at before it
 * ships.
 *
 * Callers gate this on `scene.hero` (and, for a still, on it being the first
 * mode): those are the only renders `docs.ts` ever puts in the page, so a
 * warning about every other render would be about a picture nobody will see.
 */
const MAX_ASPECT_RATIO = 4;

function warnOnExtremeAspectRatio(
  scene: Scene,
  file: string,
  png: Buffer,
): void {
  const { width, height } = pngSize(png);
  const ratio = Math.max(width, height) / Math.min(width, height);
  if (ratio <= MAX_ASPECT_RATIO) return;
  const shape = width > height ? "wide" : "tall";
  console.warn(
    `\n  warning: ${file} is ${width}×${height}px, ${ratio.toFixed(1)}:1 and ` +
      `very ${shape}. That is impractical to read inline in a README; worth a ` +
      `look before it ships as ${scene.target.kind} ${scene.target.id}'s picture.`,
  );
}

/** Presses the pointer on a named control and drags it, without letting go. */
async function holdPointer(
  tab: Page,
  scene: Scene,
  hold: NonNullable<SceneStep["hold"]>,
): Promise<void> {
  const control = tab
    .getByRole((hold.role ?? "slider") as Parameters<Page["getByRole"]>[0], {
      name: hold.name,
    })
    .first();
  await control.scrollIntoViewIfNeeded().catch(() => {});
  const box = await control.boundingBox().catch(() => null);
  if (box === null) {
    throw new Error(
      `${scene.name}: a "hold" step names "${hold.name}", which is not laid ` +
        "out. A control that is not on screen cannot be dragged, and the frames " +
        "after this step would be a film of nothing happening.",
    );
  }
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await tab.mouse.move(x, y);
  await tab.mouse.down();
  // Stepped rather than jumped: a drag handler reading movement per event sees one enormous delta from a teleport and nothing resembling a drag.
  await tab.mouse.move(x + (hold.dx ?? 0), y + (hold.dy ?? 0), { steps: 8 });
}

async function shootFrame(
  tab: Page,
  opts: RenderOptions,
  framesDir: string,
  index: number,
): Promise<Buffer> {
  const path = opts.frames
    ? join(framesDir, `${String(index).padStart(3, "0")}.png`)
    : undefined;
  const root = await tab.$("#root");
  if (!root) throw new Error("render: #root vanished mid-motion");
  return within(
    "taking the frame",
    root.screenshot({ path, animations: "disabled" }),
  );
}

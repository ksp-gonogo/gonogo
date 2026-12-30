import { gridToPixels } from "@ksp-gonogo/ui-kit/grid";
import type {
  InventoryMode,
  SceneEmit,
  ScenePayload,
  SceneStep,
  SceneTarget,
  UplinkInventory,
} from "../render-probe";
import {
  FRAMEWORK_SLOT_SEGMENTS,
  HOST_DRAWN_CONTRIBUTION_SEGMENTS,
} from "./probe-global";

/*
 * What one fixture's `_scene` block describes, resolved against the Uplink's
 * inventory. Browser-safe: the fixture arrives already parsed, so a page can
 * build the same scene the render driver builds from the same file.
 */

/** The file's name without its directory or `.json`, as a scene is named. */
function sceneName(file: string): string {
  const base = file.slice(file.lastIndexOf("/") + 1);
  return base.endsWith(".json") ? base.slice(0, -".json".length) : base;
}

/**
 * A fixture file, as an author writes it: one JSON file under a registration's
 * `__fixtures__/` folder, describing one scene the harness mounts and draws.
 * Useful for staging the readings a widget, augment or contribution shows in the
 * pictures of an Uplink's generated page. Read by `uplink-tools docs` and `page`
 * through {@link sceneFromFixture}.
 *
 * The harness feeds a scene nothing by default, so everything its target reads
 * has to be sent in `_stream`.
 *
 * @example
 * ```json
 * {
 *   "_scene": { "widget": "example-heartbeat", "hero": true, "caption": "42 ticks since load" },
 *   "_stream": {
 *     "pinnedUt": 1000000,
 *     "emits": [{ "topic": "example.heartbeat", "payload": { "ut": 1000000, "ticks": 42 } }]
 *   }
 * }
 * ```
 *
 * @category Rendering scenes
 */
export interface FixtureFile {
  /** Notes for whoever reads the file next. Nothing reads it. */
  _meta?: { notes?: string };
  /** What to mount and how to picture it. */
  _scene: FixtureScene;
  /** What arrives on the stream while it is mounted. */
  _stream?: FixtureStream;
}

/**
 * The `_scene` block of a {@link FixtureFile}: what the scene mounts, at which
 * sizes, and what its picture is held to. Exactly one of `widget`, `augment`
 * and `contribution` names the target. Useful for choosing which registration a
 * fixture pictures and what the renderer checks about the picture. Read by
 * {@link sceneFromFixture}.
 *
 * @category Rendering scenes
 */
export interface FixtureScene {
  /** The id of the registered widget to mount. */
  widget?: string;
  /** The id of the registered augment to mount, in a stand-in panel unless `hostWidget` names a real one. */
  augment?: string;
  /** The id of the registered contribution to mount. */
  contribution?: string;
  /**
   * A registered widget to mount this augment inside, rather than the stand-in
   * `Panel`. An overlay augment draws in its host's projection, so it needs a
   * host to draw against. The scene is then sized and fed as the host, since
   * that is what is on screen.
   */
  hostWidget?: string;
  /**
   * Outline what this augment draws inside its host, so a picture of the whole
   * host shows which part the Uplink supplied. Only for an augment hosted by a
   * real widget. Drawn as an outline, which moves no layout.
   */
  highlight?: true;
  /** What the picture shows, in a sentence. It is the image's alt text on the generated page. */
  caption?: string;
  /** The widget's saved settings for this scene, as its config form would save them. */
  config?: Record<string, unknown>;
  /** The props the host passes an augment's slot, for a scene with no real host to pass them. */
  slotProps?: Record<string, unknown>;
  /** Which of the target's sizes to draw, by name, such as `"default"` and `"min"`. Absent, every size it declares. */
  modes?: string[];
  /**
   * The tile to render in, overriding what would be derived.
   *
   * For a stand-in augment or contribution scene it is the size, since a slot
   * has no size of its own. For a hosted one it overrides the host's size.
   */
  size?: { w: number; h: number };
  /** The data source id the fixture's bare top-level keys feed, for a widget still reading a `DataSource`. Absent, `data`. */
  dataSourceId?: string;
  /**
   * This scene's subject is an empty state, with the reason.
   *
   * This exempts the scene from the starved-render comparison. It takes a
   * sentence and not a boolean, so the claim that the widget has nothing to draw
   * can be checked later. A scene with this set must still render some visible
   * text.
   */
  expectsEmpty?: string;
  /**
   * This scene is one of the README's picture(s) of its target.
   *
   * Any number of a target's scenes may carry it, and every one that does is
   * shown. `uplink-tools docs` refuses a target with scenes and none marked.
   */
  hero?: true;
  /**
   * Why this scene draws exactly the same once the stream stops arriving.
   *
   * This exempts the scene from the held comparison, and takes a sentence for
   * the same reason `expectsEmpty` does. It is for a subject that draws no
   * figure an operator could take for current: a vocabulary, a control, a label.
   * A subject that draws a reading does not qualify, however small the reading.
   *
   * A scene carrying it whose held render does change fails, so the exemption
   * has to come off once it is no longer needed.
   */
  unchangedWhenHeld?: string;
  /**
   * Text this scene must actually paint, each in a box wider and taller than
   * nothing.
   *
   * The fed-versus-starved check covers the whole picture; this covers one named
   * element. A label squeezed to zero width by a neighbour that wrapped passes
   * the starve check because the rest of the picture still moved, yet is
   * invisible on screen.
   *
   * Checked at every mode the scene renders. A widget that legitimately drops a
   * label at one size narrows `_scene.modes`.
   */
  paints?: string[];
  /**
   * The names of the screens the widget is open on, for one several operators
   * use at once. The picture is of the first. Each of the others mounts the same
   * widget out of sight, under its own name, on the same stream and inside the
   * same providers, so what one does reaches the rest as it would in the app. An
   * act's `as` says which screen it is done on. Absent, there is one screen and
   * it has no name.
   */
  screens?: string[];
  /** Things done to the mounted target before it is photographed. */
  before?: SceneAct[];
  /** The steps of a motion scene, which is drawn as a GIF at its first size. */
  steps?: SceneStep[];
  /** How a motion scene is played back: frames per second, and whether it runs forwards then backwards. */
  motion?: { fps?: number; pingPong?: boolean };
}

/**
 * One thing an operator does to the mounted widget: a press, some typing, a key,
 * a hover, a rest or a wait. Useful for picturing a surface that has nothing to
 * show until it is used, such as a plan composer with no plan in it, and for a
 * motion scene of someone using a widget. Performed through real input events,
 * so a hover reaches CSS and typing reaches the editor. Each act does exactly
 * one of these things. Used by {@link FixtureScene}'s `before` and by the `acts`
 * of a motion scene's step.
 */
export interface SceneAct {
  /** The screen it is done on, one of `_scene.screens`. Absent, the first. */
  as?: string;
  /** Click the button, tab or tree item with this accessible name. */
  press?: string;
  /**
   * Type this text, a newline being Enter. In a step it is spread over the
   * step's frames; before the picture it is typed at once.
   */
  type?: string;
  /**
   * Press these keys in order, by their Playwright names, such as `"ArrowUp"`
   * and `"Control+End"`.
   */
  keys?: string[];
  /**
   * The accessible name of the text box `type` and `keys` go to. Absent, they go
   * where that screen's focus already is.
   */
  into?: string;
  /** Move the pointer over the first element matching this CSS selector. */
  hover?: string;
  /** Move the pointer off everything, for the resting half of a hover pair. */
  rest?: true;
  /**
   * Let this many milliseconds of the widget's own timers pass. Only in
   * `before`: a step has its own `waitMs`.
   */
  waitMs?: number;
}

/**
 * The `_stream` block of a {@link FixtureFile}: the Topic samples the scene is
 * fed, the instant it is drawn at and the delay between the vessel and the
 * command centre. Useful for staging a widget's readings, live or held. Read by
 * {@link sceneFromFixture}.
 *
 * @category Rendering scenes
 */
export interface FixtureStream {
  /**
   * The operator's view time, which the scene is drawn at when it has no
   * `delaySeconds`. Absent, `1000000`.
   */
  pinnedUt?: number;
  /**
   * The one-way signal delay between the vessel and the command centre, in seconds. Each
   * emit is delivered that long after its `validAt`, the view time is the
   * newest `validAt` delivered, and every reading is reckoned to the vessel's
   * present as it is in the app, so a scene can show a modelled figure beside
   * the observed one. Absent or `0`, nothing is carried across.
   */
  delaySeconds?: number;
  /**
   * What is sent, replayed once the scene has subscribed: in the order
   * written, or in the order sent under `delaySeconds`. An entry with no
   * `validAt` was sent at `pinnedUt`. A `payload` of `null` is the game
   * confirming there is no value.
   */
  emits?: SceneEmit[];
  /**
   * Drop the transport once every emit has landed, so the picture shows figures
   * that are held. Absent, the scene is live.
   */
  stopsArriving?: boolean;
}

/**
 * One scene of an Uplink, built from a fixture: what to mount, the Topic samples
 * to feed it, the sizes to draw it at and the steps to run. Useful for listing
 * the pictures an Uplink's page shows. Returned by {@link sceneFromFixture} and
 * used by {@link payloadFor}, the page generator and the renderer.
 *
 * @category Rendering scenes
 * @categoryDescription Rendering scenes
 * Rendering an Uplink's widgets in a real browser: the scenes to draw, the
 * engine and fonts they are drawn with, the pictures and GIFs written, and the
 * widgets found too small for what they hold.
 */
export interface Scene {
  /** The fixture file the scene was built from. */
  file: string;
  /** The file's name without its directory or `.json`, which names the picture it writes. */
  name: string;
  /** The widget, augment or contribution mounted. */
  target: SceneTarget;
  /** The widget an augment or contribution is mounted inside, from `_scene.hostWidget`. */
  host?: string;
  /** What the picture shows, from `_scene.caption`. */
  caption?: string;
  /** Why an empty state is this scene's subject, from `_scene.expectsEmpty`. */
  expectsEmpty?: string;
  /** Why the scene draws the same once the stream stops arriving, from `_scene.unchangedWhenHeld`. */
  unchangedWhenHeld?: string;
  /** Whether the README shows this scene, from `_scene.hero`. */
  hero: boolean;
  /** Whether the augment is outlined inside its host, from `_scene.highlight`. */
  highlight?: true;
  /** Text the render must paint at every mode, from `_scene.paints`. */
  paints: string[];
  /** The names of the screens the widget is open on, from `_scene.screens`. The first is the one drawn. */
  screens?: string[];
  /** Acts performed on the mounted target before it is photographed, from `_scene.before`. */
  before: SceneAct[];
  /** The instant the scene is drawn at, from `_stream.pinnedUt`. */
  pinnedUt: number;
  /** The one-way signal delay staged between the vessel and the command centre, from `_stream.delaySeconds`. */
  delaySeconds?: number;
  /** What is sent on the stream, each with its `validAt` filled in. */
  emits: SceneEmit[];
  /** Whether the transport is dropped once every emit has landed, from `_stream.stopsArriving`. */
  stopsArriving?: boolean;
  /** The target's saved settings, from `_scene.config`. Empty when the fixture sets none. */
  config: Record<string, unknown>;
  /** The props handed to an augment's slot, from `_scene.slotProps`. Empty when the fixture sets none. */
  slotProps: Record<string, unknown>;
  /** The fixture's bare top-level keys, grouped under the data source id they feed. */
  dataSources: Record<string, Record<string, unknown>>;
  /** Every Topic the target's registration declares, which an emit is checked against. */
  declaredTopics: string[];
  /** The sizes the scene is drawn at, narrowed by `_scene.modes`. */
  modes: InventoryMode[];
  /** The steps of a motion scene, from `_scene.steps`. Absent, the scene is a still. */
  steps?: SceneStep[];
  /** How a motion scene plays back, from `_scene.motion`, with the defaults filled in. */
  motion: { fps: number; pingPong: boolean };
}

/** The pinned instant used when a fixture names none. Only its stability matters. */
const DEFAULT_PINNED_UT = 1_000_000;

/** The tile an augment or contribution scene is drawn in, absent `_scene.size`.
 *  There is no `defaultSize` to derive one from: a slot's size belongs to its
 *  host, which lives in a package the author cannot import. */
const STANDIN_SIZE = { w: 13, h: 12 } as const;

const DEFAULT_FPS = 12;

/**
 * The {@link Scene} one fixture describes, or a failure naming the file when its
 * `_scene` block is missing or names no target the inventory holds. Useful for
 * turning a fixture file into something the renderer can mount. Used by
 * `buildScenes`.
 *
 * @category Scenes
 */
export function sceneFromFixture(
  where: string,
  file: string,
  raw: Record<string, unknown>,
  inventory: UplinkInventory,
): Scene {
  const sceneBlock = raw._scene;
  if (typeof sceneBlock !== "object" || sceneBlock === null) {
    throw new Error(
      `${where}: no "_scene" block, so nothing says what this fixture is a ` +
        "fixture OF. Add one naming its target:\n" +
        `  "_scene": { "widget": "${inventory.widgets[0]?.id ?? "<widget-id>"}" }\n` +
        'or "augment" / "contribution" with the registered id.',
    );
  }
  return oneScene(where, file, raw, sceneBlock as FixtureScene, inventory);
}

function oneScene(
  where: string,
  file: string,
  raw: Record<string, unknown>,
  scene: FixtureScene,
  inventory: UplinkInventory,
): Scene {
  if ("host" in scene) {
    throw new Error(
      `${where}: "_scene.host" is not read any more; the key was renamed to ` +
        '"_scene.hostWidget". Rename the key in this fixture.',
    );
  }

  const named = (["widget", "augment", "contribution"] as const).filter(
    (k) => scene[k] !== undefined,
  );
  if (named.length !== 1) {
    throw new Error(
      `${where}: "_scene" must name exactly one of widget / augment / ` +
        `contribution; it names ${named.length === 0 ? "none" : named.join(" and ")}.`,
    );
  }
  const kind = named[0];
  const id = scene[kind] as string;
  const target: SceneTarget = { kind, id };

  const streamBlock = raw._stream;
  const stream: FixtureStream =
    typeof streamBlock === "object" && streamBlock !== null
      ? (streamBlock as FixtureStream)
      : {};
  const pinnedUt = stream.pinnedUt ?? DEFAULT_PINNED_UT;
  const emits = (stream.emits ?? []).map((e) => ({
    ...e,
    validAt: e.validAt ?? pinnedUt,
  }));

  const legacy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key.startsWith("_")) continue;
    legacy[key] = value;
  }
  const dataSources: Record<string, Record<string, unknown>> = {};
  if (Object.keys(legacy).length > 0) {
    dataSources[scene.dataSourceId ?? "data"] = legacy;
  }

  if (scene.highlight !== undefined) {
    if (scene.highlight !== true) {
      throw new Error(
        `${where}: "_scene.highlight" is either true or absent, got ` +
          `${JSON.stringify(scene.highlight)}.`,
      );
    }
    if (kind !== "augment" || scene.hostWidget === undefined) {
      throw new Error(
        `${where}: "_scene.highlight" outlines an augment inside the real ` +
          "widget that hosts it, so it needs an augment target and a " +
          '"_scene.hostWidget". A widget scene has nothing to tell apart, a ' +
          "stand-in host holds nothing but the augment, and a contribution is " +
          "drawn by its host's own markup, which the harness cannot find.",
      );
    }
  }

  if (scene.hostWidget !== undefined && kind === "widget") {
    throw new Error(
      `${where}: "_scene.hostWidget" is only meaningful for an augment or a ` +
        "contribution scene, which are drawn INSIDE another widget. This one " +
        "names a widget, so there is nothing for it to be drawn inside.",
    );
  }
  // A contribution is DATA somebody else draws, so a scene that names no host
  // widget has to show that SOMETHING will draw it. The framework draws one
  // segment for every widget, `<id>.badges`, so the probe's stand-in renders a
  // badge exactly as the real widget would; every other slot is drawn by a
  // widget's own body, and a stand-in has none.
  if (scene.hostWidget === undefined && kind === "contribution") {
    const slot = contributionSlot(where, id, inventory);
    if (!isHostDrawnSlot(slot)) {
      throw new Error(
        `${where}: this contribution goes on "${slot}", which its host ` +
          'widget draws itself, so "_scene.hostWidget" must name a widget ' +
          "that declares it. Without one there is nothing to draw the " +
          "contribution and the render is a blank frame that reports " +
          `success. The one exception is a ` +
          `"${HOST_DRAWN_CONTRIBUTION_SEGMENTS.join('" / "')}" segment, ` +
          "which the framework renders for every widget.",
      );
    }
  }

  // A named host has to declare the slot too: mounting a widget that never
  // reads it draws nothing and reports success. The framework-universal
  // segments are the exception: every widget receives them undeclared.
  if (scene.hostWidget !== undefined && kind === "contribution") {
    const slot = contributionSlot(where, id, inventory);
    const host = hostWidget(where, scene.hostWidget, inventory);
    if (!isFrameworkSlot(slot) && !host.contributionSlots.includes(slot)) {
      throw new Error(
        `${where}: "_scene.hostWidget" names "${scene.hostWidget}", which ` +
          `does not declare the "${slot}" contribution slot, so it would ` +
          "mount and never draw this contribution. Widgets that declare it: " +
          `${
            [...inventory.hosts, ...inventory.widgets]
              .filter((w) => w.contributionSlots.includes(slot))
              .map((w) => w.id)
              .sort()
              .join(", ") || "(none in this bundle)"
          }.`,
      );
    }
  }

  return {
    file,
    name: sceneName(file),
    target,
    host: scene.hostWidget,
    caption: scene.caption,
    expectsEmpty: scene.expectsEmpty,
    unchangedWhenHeld: unchangedWhenHeldFor(where, scene, stream),
    hero: scene.hero === true,
    ...(scene.highlight === true ? { highlight: true as const } : {}),
    paints: paintsFor(where, scene),
    before: beforeFor(where, scene),
    pinnedUt,
    ...delayFor(where, stream, scene),
    emits,
    stopsArriving: stream.stopsArriving,
    config: scene.config ?? {},
    slotProps: scene.slotProps ?? {},
    dataSources,
    declaredTopics: declaredTopicsFor(
      where,
      target,
      inventory,
      scene.hostWidget,
    ),
    modes: modesFor(where, scene, target, inventory),
    ...(scene.screens === undefined ? {} : { screens: scene.screens }),
    steps: stepsFor(where, scene),
    motion: {
      fps: scene.motion?.fps ?? DEFAULT_FPS,
      pingPong: scene.motion?.pingPong ?? false,
    },
  };
}

/**
 * `_stream.delaySeconds`, refused where it could not stage a signal delay.
 *
 * Zero is left out rather than carried, so a scene with no signal delay renders
 * down exactly the path a scene without the key does. Under a delay the view
 * clock only moves forward, as the received edge does, so an `advanceUt` step
 * that runs it back is refused rather than silently ignored.
 */
function delayFor(
  where: string,
  stream: FixtureStream,
  scene: FixtureScene,
): { delaySeconds?: number } {
  const delay = stream.delaySeconds;
  if (delay === undefined) return {};
  if (typeof delay !== "number" || !Number.isFinite(delay) || delay < 0) {
    throw new Error(
      `${where}: "_stream.delaySeconds" must be a one-way light time in ` +
        `seconds, zero or more; got ${JSON.stringify(delay)}.`,
    );
  }
  if (delay === 0) return {};
  if ((scene.steps ?? []).some((step) => (step.advanceUt ?? 0) < 0)) {
    throw new Error(
      `${where}: a step with a negative "advanceUt" cannot run under ` +
        '"_stream.delaySeconds": a delayed clock follows what has been ' +
        "received, and nothing is received from the past. Drop the delay " +
        "or make every advance forward.",
    );
  }
  return { delaySeconds: delay };
}

/**
 * `_scene.unchangedWhenHeld`, refused where it could not be read: it has to be
 * a reason, and a scene with no stream or an empty state is never compared.
 */
function unchangedWhenHeldFor(
  where: string,
  scene: FixtureScene,
  stream: FixtureStream,
): string | undefined {
  const why = scene.unchangedWhenHeld;
  if (why === undefined) return undefined;
  if (typeof why !== "string" || why.trim() === "") {
    throw new Error(
      `${where}: "_scene.unchangedWhenHeld" must say why this scene draws ` +
        "the same with the link dropped; a blank reason is not one.",
    );
  }
  if ((stream.emits ?? []).length === 0 || scene.expectsEmpty !== undefined) {
    throw new Error(
      `${where}: "_scene.unchangedWhenHeld" is set on a scene the held ` +
        "check never compares (it emits nothing on the stream, or it is an " +
        "empty state), so it excuses nothing. Remove it.",
    );
  }
  return why;
}

/**
 * `_scene.paints`, validated at parse time rather than at render time.
 *
 * An empty string matches every element, so a stray one in the list would pass
 * silently and read as a check nobody wrote. Refusing it here means the author
 * finds out before Chromium starts.
 */
function paintsFor(where: string, scene: FixtureScene): string[] {
  const paints = scene.paints ?? [];
  if (!Array.isArray(paints)) {
    throw new Error(
      `${where}: "_scene.paints" must be an array of strings, got ` +
        `${typeof paints}.`,
    );
  }
  for (const text of paints) {
    if (typeof text !== "string" || text.trim() === "") {
      throw new Error(
        `${where}: every "_scene.paints" entry must be non-blank text the ` +
          `render has to show; got ${JSON.stringify(text)}. An empty string ` +
          "matches every element on the page, so it would assert nothing.",
      );
    }
  }
  // A motion scene has no one moment for "is this on screen" to be about: what
  // it exists to show is text arriving and leaving. Refused rather than checked
  // at an arbitrary frame, which would fail scenes that are working.
  if (paints.length > 0 && scene.steps && scene.steps.length > 0) {
    throw new Error(
      `${where}: "_scene.paints" and "_scene.steps" cannot both be set. A ` +
        "motion scene's content changes frame to frame, so there is no single " +
        "moment the text has to be on screen in. Assert the paint on a still " +
        "scene of the same state.",
    );
  }
  return [...paints];
}

const ACT_VERBS = ["press", "type", "keys", "hover", "rest", "waitMs"] as const;

/** One act, refused where it would be a silent no-op. */
function checkAct(
  where: string,
  scene: FixtureScene,
  act: SceneAct,
  field: string,
): void {
  const refuse = (why: string) => {
    throw new Error(`${where}: ${why}; got ${JSON.stringify(act)}.`);
  };
  const named = ACT_VERBS.filter((k) => act?.[k] !== undefined);
  if (named.length !== 1) {
    refuse(`every "${field}" act does exactly one of ${ACT_VERBS.join(" / ")}`);
  }
  const verb = named[0];
  if (act.as !== undefined && !scene.screens?.includes(act.as)) {
    refuse(
      `"as" names a screen of "_scene.screens", which lists ` +
        `${scene.screens?.join(", ") || "none"}`,
    );
  }
  if (act.into !== undefined && verb !== "type" && verb !== "keys") {
    refuse('"into" says where typing goes, so it needs "type" or "keys"');
  }
  if (verb === "type" && (typeof act.type !== "string" || act.type === "")) {
    refuse('"type" is the text to type');
  }
  if (verb === "keys" && (!Array.isArray(act.keys) || act.keys.length === 0)) {
    refuse('"keys" is a list of key names');
  }
  if (verb === "waitMs" && !((act.waitMs as number) > 0)) {
    refuse('"waitMs" is a number of milliseconds above zero');
  }
  // Only one screen is drawn, and the pointer is on it.
  const drawn = act.as === undefined || act.as === scene.screens?.[0];
  if ((verb === "hover" || verb === "rest") && !drawn) {
    refuse(`"${verb}" moves the pointer, which only the drawn screen has`);
  }
}

/** `_scene.before`, validated at parse time so a typo is not a silent no-op. */
function beforeFor(where: string, scene: FixtureScene): SceneAct[] {
  checkScreens(where, scene);
  const acts = scene.before ?? [];
  if (!Array.isArray(acts)) {
    throw new Error(
      `${where}: "_scene.before" must be an array of acts, got ${typeof acts}.`,
    );
  }
  for (const act of acts) checkAct(where, scene, act, "_scene.before");
  return [...acts];
}

function checkScreens(where: string, scene: FixtureScene): void {
  const screens: unknown = scene.screens;
  if (screens === undefined) return;
  const named =
    Array.isArray(screens) &&
    screens.length > 0 &&
    screens.every((name) => typeof name === "string" && name.trim() !== "");
  if (!named || new Set(screens).size !== screens.length) {
    throw new Error(
      `${where}: "_scene.screens" is a list of different screen names, the ` +
        `drawn one first; got ${JSON.stringify(screens)}.`,
    );
  }
}

/**
 * `_scene.steps`, with the acts validated and the length of a step that has
 * them filled in: a frame per character of its longest typing, and the scene
 * time those frames play for.
 */
function stepsFor(where: string, scene: FixtureScene): SceneStep[] | undefined {
  const fps = scene.motion?.fps ?? DEFAULT_FPS;
  return scene.steps?.map((step) => {
    if (step.acts === undefined) return step;
    const typists = new Set<string | undefined>();
    for (const act of step.acts) {
      checkAct(where, scene, act, "acts");
      if (act.waitMs !== undefined) {
        throw new Error(
          `${where}: an act of a step cannot carry "waitMs", because the ` +
            'whole step passes together. Put "waitMs" on the step.',
        );
      }
      if (act.type === undefined) continue;
      const who = act.as ?? scene.screens?.[0];
      if (typists.has(who)) {
        throw new Error(
          `${where}: one step has two "type" acts on ` +
            `${who === undefined ? "one screen" : `"${who}"`}, which would mix ` +
            "their letters. Join the text, or give the second a step of its own.",
        );
      }
      typists.add(who);
    }
    const longest = Math.max(1, ...step.acts.map((a) => a.type?.length ?? 0));
    const frames = step.frames ?? longest;
    return {
      ...step,
      frames,
      waitMs: step.waitMs ?? (frames * 1000) / fps,
    };
  });
}

/**
 * Every topic the target's registration declares, which is what an emit is
 * checked against when nothing read it. A Topic family is carried as its
 * pattern, such as `trackingStation.vessel.<vessel>.link`.
 *
 * Every domain any registered augment or contribution gates on is added too,
 * whatever the target is: `<AugmentSlot>`'s `requires` gate reads a store fed
 * from `<domain>.available`.
 */
function declaredTopicsFor(
  where: string,
  target: SceneTarget,
  inventory: UplinkInventory,
  host?: string,
): string[] {
  const declared = new Set<string>();
  // A hosted augment scene pictures its host, so the host's own topics count too.
  if (host) {
    const def = hostWidget(where, host, inventory);
    for (const topic of [
      ...def.channels,
      ...def.optionalChannels,
      ...def.channelFamilies,
      ...def.optionalChannelFamilies,
      ...def.dataRequirements,
    ]) {
      declared.add(topic);
    }
  }
  const addAvailability = () => {
    for (const augment of inventory.augments) {
      if (augment.requires) declared.add(`${augment.requires}.available`);
    }
    for (const contribution of inventory.contributions) {
      if (contribution.requires) {
        declared.add(`${contribution.requires}.available`);
      }
    }
  };
  addAvailability();

  const addTargetTopics = () => {
    if (target.kind === "widget") {
      const def = inventory.widgets.find((w) => w.id === target.id);
      if (!def) throw unknownTarget(where, target, inventory);
      for (const topic of [
        ...def.channels,
        ...def.optionalChannels,
        ...def.channelFamilies,
        ...def.optionalChannelFamilies,
        ...def.dataRequirements,
      ]) {
        declared.add(topic);
      }
      return;
    }
    if (target.kind === "augment") {
      const def = inventory.augments.find((a) => a.id === target.id);
      if (!def) throw unknownTarget(where, target, inventory);
      for (const topic of def.channels) declared.add(topic);
      return;
    }
    const def = inventory.contributions.find((c) => c.id === target.id);
    if (!def) throw unknownTarget(where, target, inventory);
    for (const dep of def.deps) {
      // A Processor dep names no topic of its own, so its OWN topic deps are what the contribution reads.
      if (dep.startsWith("processor:")) {
        const id = dep.slice("processor:".length);
        for (const topic of inventory.processorTopicDeps[id] ?? []) {
          declared.add(topic);
        }
      } else {
        declared.add(dep);
      }
    }
  };
  addTargetTopics();
  return [...declared].sort();
}

/**
 * The registration of a widget this Uplink does not own, named as a scene's
 * host. Absent means it is not in the bundle at all, which for a first-party
 * host means the run did not supply it with `--with`.
 */
function hostWidget(
  where: string,
  host: string,
  inventory: UplinkInventory,
): (typeof inventory.hosts)[number] {
  const found =
    inventory.hosts.find((w) => w.id === host) ??
    inventory.widgets.find((w) => w.id === host);
  if (!found) {
    throw new Error(
      `${where}: "_scene.hostWidget" names "${host}", which no widget in ` +
        "this bundle registers. A widget that ships with the app has to be " +
        'supplied to the run: declare "@ksp-gonogo/uplink-tools/widgets" in ' +
        `package.json's "gonogo.renderWith", or pass ` +
        "--with <module that registers it> for a one-off. " +
        "Widgets in the bundle: " +
        `${
          [...inventory.hosts, ...inventory.widgets]
            .map((w) => w.id)
            .sort()
            .join(", ") || "(none)"
        }.`,
    );
  }
  return found;
}

/**
 * Whether a stand-in host would actually draw this slot.
 *
 * The same test `render-probe.tsx` makes, from the same constant, and the two
 * have to agree: a rule stricter here makes a scene the probe would have served
 * unbuildable, and a rule looser here builds a scene the probe photographs
 * blank.
 */
function isHostDrawnSlot(slot: string): boolean {
  const segment = slot.slice(slot.indexOf(".") + 1);
  return (
    slot.includes(".") &&
    (HOST_DRAWN_CONTRIBUTION_SEGMENTS as readonly string[]).includes(segment)
  );
}

function isFrameworkSlot(slot: string): boolean {
  const segment = slot.slice(slot.indexOf(".") + 1);
  return (
    slot.includes(".") &&
    (FRAMEWORK_SLOT_SEGMENTS as readonly string[]).includes(segment)
  );
}

function contributionSlot(
  where: string,
  id: string,
  inventory: UplinkInventory,
): string {
  const found = inventory.contributions.find((c) => c.id === id);
  if (!found)
    throw unknownTarget(where, { kind: "contribution", id }, inventory);
  return found.contributes;
}

function unknownTarget(
  where: string,
  target: SceneTarget,
  inventory: UplinkInventory,
): Error {
  const known =
    target.kind === "widget"
      ? inventory.widgets.map((w) => w.id)
      : target.kind === "augment"
        ? inventory.augments.map((a) => a.id)
        : inventory.contributions.map((c) => c.id);
  // "Registered <kind> ids" rather than pluralising the interpolation: `${x}s` reads to the hand-typed-unit guard as a seconds symbol next to a value.
  return new Error(
    `${where}: "${target.id}" is not a registered ${target.kind} of Uplink ` +
      `"${inventory.id}". Registered ${target.kind} ids: ` +
      `${known.sort().join(", ") || "(none)"}.`,
  );
}

function resolveAllModes(
  where: string,
  scene: FixtureScene,
  target: SceneTarget,
  inventory: UplinkInventory,
): InventoryMode[] {
  if (target.kind === "widget") {
    const def = inventory.widgets.find((w) => w.id === target.id);
    if (!def) throw unknownTarget(where, target, inventory);
    return def.modes;
  }
  if (scene.hostWidget) {
    const host = hostWidget(where, scene.hostWidget, inventory);
    // The host's own sizes, because the host is what is on screen. A stand-in
    // tile would render the real widget at a shape nobody ever sees it in.
    //
    // Unless the scene names a size, which is not the stand-in escape returning
    // by the back door. A host's `defaultSize` is chosen for the host ALONE,
    // and an operator who has added three sections to it has resized it: the
    // first section rendered this way came out at the host's 6-column default
    // with its facility names ellipsised to "V...", a picture of a tile nobody
    // running that Uplink is using. The host still mounts and still supplies
    // the layout; only the tile it is given is the scene's.
    return scene.size
      ? [
          {
            ...host.modes[0],
            ...scene.size,
            ...gridToPixels(scene.size.w, scene.size.h),
          },
        ]
      : host.modes;
  }
  const size = scene.size ?? STANDIN_SIZE;
  return [{ name: "default", ...size, ...gridToPixels(size.w, size.h) }];
}

function modesFor(
  where: string,
  scene: FixtureScene,
  target: SceneTarget,
  inventory: UplinkInventory,
): InventoryMode[] {
  const all = resolveAllModes(where, scene, target, inventory);
  if (!scene.modes) return all;
  const chosen: InventoryMode[] = [];
  for (const name of scene.modes) {
    const found = all.find((m) => m.name === name);
    if (!found && name === "min" && target.kind === "widget") {
      throw new Error(
        `${where}: "_scene.modes" names "min", and this widget has no separate ` +
          "smallest size to draw: its minSize is absent or equal to its " +
          'defaultSize, so "default" already is the smallest. Remove "min" from ' +
          `"_scene.modes" in ${where}, or give the widget a minSize smaller ` +
          "than its defaultSize.",
      );
    }
    if (!found) {
      throw new Error(
        `${where}: "_scene.modes" names "${name}", which is not a mode this ` +
          `target has. Available: ${all.map((m) => m.name).join(", ")}. ` +
          "Modes are derived from the registration's defaultSize / minSize, so " +
          "a fixture may narrow the set and cannot add to it.",
      );
    }
    chosen.push(found);
  }
  return chosen;
}

/**
 * The {@link ScenePayload} the page mounts for one scene at one mode, with
 * `starve` set for the render that is fed nothing. Useful for handing a scene to
 * the render probe. Used by the renderer, which draws each scene fed and starved.
 *
 * @category Scenes
 */
export function payloadFor(
  scene: Scene,
  mode: { name: string; w: number; h: number; pxW: number; pxH: number },
  starve: boolean,
): ScenePayload {
  return {
    target: scene.target,
    fixture: scene.name,
    pinnedUt: scene.pinnedUt,
    ...(scene.delaySeconds === undefined
      ? {}
      : { delaySeconds: scene.delaySeconds }),
    declaredTopics: scene.declaredTopics,
    emits: scene.emits,
    stopsArriving: scene.stopsArriving,
    config: scene.config,
    slotProps: scene.slotProps,
    host: scene.host,
    ...(scene.highlight === true ? { highlight: true as const } : {}),
    dataSources: scene.dataSources,
    w: mode.w,
    h: mode.h,
    pxW: mode.pxW,
    pxH: mode.pxH,
    starve,
    ...(scene.screens === undefined ? {} : { screens: scene.screens }),
    ...(scene.before.some((act) => act.waitMs !== undefined)
      ? { sceneClock: true as const }
      : {}),
    steps: scene.steps,
  };
}

import type {
  AugmentSettingField,
  ChannelFamily,
  ComponentDefinition,
  ComponentProps,
  TinyMode,
} from "@ksp-gonogo/sitrep-sdk";
import {
  CONTRACT_MAJOR,
  CONTRACT_MINOR,
  DYNAMIC_WHOLE_TOPIC_PREFIXES,
  EXTENSION_API_VERSION,
  getComponent,
  getDataSource,
  registerDataSource,
  registeredErrorCodes,
  registerStockBodies,
  topicMatchesFamily,
  unregisterDataSource,
} from "@ksp-gonogo/sitrep-sdk";
import { getComponents } from "@ksp-gonogo/sitrep-sdk/registry";
import {
  clearContributions,
  getAllProcessors,
  getContributions,
  getPublishedTopics,
  getReckonedTopics,
  getReckonerExemptions,
  getUplinkClients,
  registerContribution,
  ScreenNameProvider,
} from "@ksp-gonogo/sitrep-sdk/spine";
import type { StreamFixture } from "@ksp-gonogo/sitrep-sdk/testing";
import {
  harnessThemeFull,
  installRealTestHost,
  MockDataSource,
  setupStreamFixture,
} from "@ksp-gonogo/sitrep-sdk/testing";
import type { AnyAugment, DomainAvailabilityStore } from "@ksp-gonogo/ui-kit";
import {
  AugmentSlot,
  clearAugments,
  DomainAvailabilityProvider,
  FRAMEWORK_AUGMENT_SEGMENTS,
  getAugments,
  getAugmentsForSlot,
  gridToPixels,
  Panel,
  registerAugment,
  Section,
  setQuantityLocale,
  showsTiny,
  TinyEssentials,
  useDomainAvailabilityStore,
} from "@ksp-gonogo/ui-kit";
import { WidgetHost, WidgetHostFor } from "@ksp-gonogo/ui-kit/testing";
import {
  type ComponentType,
  createElement,
  Fragment,
  type ReactElement,
  type ReactNode,
  useEffect,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "styled-components";
import { auditMinFit, type MinFitFinding } from "./render/minFit";
import {
  describeElements,
  HOST_DRAWN_CONTRIBUTION_SEGMENTS,
  OTHER_SCREEN_ATTR,
  PROBE_CHROME_ATTR,
  RENDER_PROBE_GLOBAL,
  SUPPLIED_ATTR,
} from "./render/probe-global";
import {
  advanceSceneClock,
  closeSceneClock,
  openSceneClock,
  sceneClockIsSealed,
  sealSceneClock,
} from "./render/sceneClock";
import type { SceneAct } from "./render/sceneModel";
import { whenDrawn } from "./render/stillDrawing";

/*
 * The browser half of the Uplink render harness: everything that has to run
 * inside the page. The Node half is `@ksp-gonogo/uplink-tools`, and the two
 * ship together because the generated entry, the page it is injected into and
 * the `window` global it installs are one contract.
 *
 * It lives here rather than in `@ksp-gonogo/sitrep-sdk` because a scene's mount
 * is this package's providers (`WidgetHost`, `Panel`, `AugmentSlot`,
 * `DomainAvailabilityProvider`, `harnessThemeFull`), ui-kit imports the sdk, and
 * the sdk cannot import them back.
 *
 * It reaches the kit through its own package name rather than relative paths.
 * Relative imports would put `renderWidget` into a code-split chunk shared with
 * `./testing`, and a chunk reachable only through `dist/testing.js` does not
 * evaluate under a consumer's vitest: the namespace carries the export names
 * with every value `undefined`. Reaching the kit as a consumer also keeps
 * exactly one copy of the augment registry at probe-bundle time, so
 * `registerAugment` and `<AugmentSlot>` share one Map.
 */

export { RENDER_PROBE_GLOBAL } from "./render/probe-global";
export {
  payloadFor,
  type Scene,
  sceneFromFixture,
} from "./render/sceneModel";

import type { WidgetRecord } from "./render/widgetRecord";
import { widgetRecordOf } from "./render/widgetRecordOf";

export type { MinFitFinding, WidgetRecord };
export { auditMinFit };

// The wire between the two halves

/**
 * The kind of registration a scene mounts: exactly one of `"widget"`,
 * `"augment"` or `"contribution"`. Useful for telling the renderer which
 * registry to look an id up in. Used by {@link SceneTarget}.
 *
 * @category Scenes
 */
export type SceneTargetKind = "widget" | "augment" | "contribution";

/**
 * What a scene mounts: a widget, an augment or a contribution, by its registered
 * id. Useful for pointing a fixture at the registration it pictures. Used by
 * {@link ScenePayload} and by the renderer when it mounts a scene.
 *
 * @category Scenes
 */
export interface SceneTarget {
  /** Which registry the id is looked up in. */
  kind: SceneTargetKind;
  /** Registered widget id, augment id, or contribution id. */
  id: string;
}

/**
 * One sample a fixture sends on a Topic of the scene's stream. Useful for
 * staging the readings a widget draws. Used by {@link ScenePayload} and
 * {@link SceneStep}, and replayed by the renderer once the scene has subscribed.
 *
 * @category Scenes
 */
export interface SceneEmit {
  /** The Topic the sample is sent on, such as `vessel.flight`. */
  topic: string;
  /**
   * The Topic's value as the wire carries it. `null` is the game confirming
   * there is no value, which is different from sending nothing.
   */
  payload: unknown;
  /** The sample's own instant. Defaults to the scene's pinned UT: the
   *  transport defaults it to zero, so omitting it is not "now". */
  validAt?: number;
}

/**
 * One step of a motion scene: something an operator does, an emission, a clock
 * advance, a click, a held pointer or a wait, with the number of frames it spans. Useful for showing a
 * widget changing over time in a rendered animation. Used by
 * {@link ScenePayload}'s `steps` and by the renderer when it plays a motion scene.
 *
 * @category Scenes
 * @categoryDescription Scenes
 * What a scene is made of: the widget, augment or contribution it mounts, the
 * payloads it feeds and the steps of a motion scene, built from a fixture, and
 * the report of Topics a scene left unread.
 */
export interface SceneStep {
  /**
   * What operators do in this step, the same acts a scene's `before` takes. A
   * press or a key lands on the step's first frame and `type` is spread over all
   * of them, so acts naming different screens show several people typing at
   * once. Performed by the Node driver.
   */
  acts?: SceneAct[];
  /** Emit onto the stream at the current clock. */
  emit?: SceneEmit;
  /** Advance the pinned clock by this many seconds, spread over `frames`. */
  advanceUt?: number;
  /** Click the first element matching this selector. Missing throws. */
  click?: string;
  /**
   * Press the pointer on the control with this accessible name and drag it.
   *
   * Handled by the Node driver, so it never reaches this module. A control
   * whose displacement sets a rate rather than a value does nothing until a
   * pointer is held on it, which a synthetic `click()` cannot do. Released by a
   * later `release` step, or when the scene ends.
   */
  hold?: { name: string; role?: string; dx?: number; dy?: number };
  /** Let go of whatever `hold` took. Driver-side. */
  release?: true;
  /**
   * Milliseconds of the widget's own timers, spread over `frames`. Handled by
   * the Node driver.
   *
   * Used alongside `advanceUt`, which steps the pinned clock and keeps a
   * countdown reproducible. This one is for a control ticking on its own
   * `setInterval`, or a state the widget leaves behind on a `setTimeout`, which
   * the pinned clock does not reach. The timers are fired by that amount rather
   * than waited out, so every machine sees the same number of ticks. See
   * `./render/sceneClock`. Absent on a step with `acts`, it is the time its
   * frames play for.
   */
  waitMs?: number;
  /**
   * How many frames this step spans. Defaults to 1, or on a step that types to
   * one for each character of the longest text.
   */
  frames?: number;
}

/**
 * One scene as the render probe receives it: the target, the fixture's emissions
 * and steps, and the clock to run it on. Useful for describing a picture of a
 * widget, augment or contribution fully enough to render it again identically.
 * Built by `payloadFor` from a fixture and passed to {@link RenderProbeApi}'s
 * `renderScene` by the renderer behind `uplink-tools docs`.
 *
 * @category Scenes
 */
export interface ScenePayload {
  /** The widget or slot the scene mounts. */
  target: SceneTarget;
  /** Fixture name, for error messages. */
  fixture: string;
  /**
   * The instant an emit naming no `validAt` was sent, and without a delay the
   * instant the view clock is pinned at.
   */
  pinnedUt: number;
  /**
   * The one-way signal delay, in seconds, between the vessel and the command centre.
   *
   * Each reading is sent at its `validAt` and delivered `delaySeconds`
   * later, and the view clock is left live rather than pinned, so it sits at
   * the received edge while the vessel's present runs one signal delay ahead of
   * it. The store reckons every reading to that present exactly as it does in
   * the app, which is the only way a render can show a modelled figure beside
   * the observed one.
   *
   * Absent, or zero, the clock is pinned at `pinnedUt` and the two instants
   * are one. A pinned clock wins outright over the delay, so a scene has one
   * or the other, never both.
   */
  delaySeconds?: number;
  /** Every topic the target's registration declares, never written in a fixture. */
  declaredTopics: string[];
  /** Everything the fixture sends, replayed once the scene has subscribed. */
  emits: SceneEmit[];
  /**
   * Stage the scene as held: once every emit has landed and the setup has run,
   * the transport is dropped and a frame is minted, so the shot shows a widget
   * whose figures have stopped arriving. It shows the mark on the figure, the
   * held value and the caption naming which half is dated, none of which a live
   * render draws.
   *
   * The drop is `store.setTransportConnected(false)`, the same one the widgets'
   * own held tests use. The same field is read by the component library's probe
   * entry and its DOM snapshot helper.
   */
  stopsArriving?: boolean;
  /** The target's saved settings for this scene, as its config form would save them. */
  config: Record<string, unknown>;
  /** Props handed to `<AugmentSlot>` for an augment scene. */
  slotProps: Record<string, unknown>;
  /**
   * A registered widget id to mount an augment scene inside, instead of the
   * stand-in `Panel`.
   *
   * An overlay augment draws in its host widget's projection: a map's camera,
   * an SVG transform, a plot's axes. Mounted in a stand-in it has nothing to
   * draw against and produces a blank frame, which is why overlay augments have
   * never had a render at all. Naming the real widget closes that: it mounts,
   * computes its own geometry, passes it through the real slot, and the picture
   * is of the augment where it actually lives.
   *
   * That widget has to be in the bundle, which for a first-party one means the
   * run supplied it with `--with`. That is an in-repo affordance and not an
   * author surface: a third-party author cannot import a private package, so a
   * scene of theirs naming a first-party widget has nothing to mount.
   */
  host?: string;
  /**
   * Outline what the target augment draws inside its host. The augment renders
   * inside a wrapper with no box of its own, so layout, the measured signature
   * and every other scene are unchanged; see {@link RenderProbeApi.markSupplied}.
   */
  highlight?: true;
  /** The flat keys fed to a registered `DataSource`, by source id. */
  dataSources: Record<string, Record<string, unknown>>;
  /** The tile's width in grid columns. */
  w: number;
  /** The tile's height in grid rows. */
  h: number;
  /** The tile's width in pixels, as the grid lays it out. */
  pxW: number;
  /** The tile's height in pixels, as the grid lays it out. */
  pxH: number;
  /**
   * Feed the scene nothing: mount it, then suppress every emission and every
   * flat data-source key. The driver renders each scene twice, fed and starved,
   * and compares them: a render that is identical starved draws no data
   * whatever the fixture is called.
   */
  starve: boolean;
  /**
   * An augment or contribution to take out of its registry for this mount, so
   * the render is of everything else. The held check reads a guest's response
   * to the transport dropping as the difference between the render with it and
   * the render without it, because the host around it may mark its own held
   * readings whatever the guest does.
   */
  withhold?: SceneTarget;
  /**
   * Leave the transport drop and the clock seal to
   * {@link RenderProbeApi.finishScene}, so the driver can press through
   * `_scene.before` while the transport is still up.
   */
  holdDrop?: boolean;
  /**
   * The names of the screens the widget is open on, the drawn one first. The
   * others mount beside `#root`, out of sight.
   */
  screens?: string[];
  /** Run the widget's timers on the scene clock although no step waits, because an act does. */
  sceneClock?: true;
  /** The steps of a motion scene. Absent, the scene is a still. */
  steps?: SceneStep[];
}

/**
 * The Topics a scene sent that nothing read, and which of those the target never
 * declared. Useful for finding a fixture emission that a widget does not draw.
 * Returned by {@link RenderProbeApi}'s `refeedScene` and carried in
 * {@link SceneReport}.
 *
 * @category Scenes
 */
export interface UnreadTopics {
  /** Topics the scene sent that nothing subscribed to. */
  unsubscribedTopics: string[];
  /** Topics the scene sent that the target never declared. */
  undeclaredTopics: string[];
}

/**
 * What the driver reads back after a mount: the visible text, the element count,
 * a signature of the layout and the Topics left unread. Useful for deciding
 * whether a rendered picture drew anything. Returned by {@link RenderProbeApi}'s
 * `renderScene` and used by the renderer to decide whether to keep the PNG.
 *
 * @category Scenes
 */
export interface SceneReport {
  /** What a sighted reader sees, screen-reader-only words removed. */
  visibleText: string;
  /** Elements with a non-zero box inside the mounted subtree. */
  boxCount: number;
  /** `visibleText` plus a per-element size outline, hashed. */
  signature: string;
  /**
   * One line per element the subject drew: its tag, every attribute and its
   * own text, with React ids folded. See {@link RenderProbeApi.describeElements}.
   */
  elements: string[];
  /** Emitted topics the target's registration never declared. Informational. */
  undeclaredTopics: string[];
  /** Emitted topics nothing in the mounted tree subscribed to. A failure. */
  unsubscribedTopics: string[];
}

// The inventory: one read of the registries, shared by the renderer and the docs

/**
 * A size the harness renders a widget at, in grid units and pixels. Useful for
 * showing how a widget looks at its default, minimum and responsive tile sizes.
 * Used by {@link InventoryWidget} and by the generated page's size table.
 *
 * @category Inventory
 */
export interface InventoryMode {
  /** The mode's name. */
  name: string;
  /** Its width, in grid columns. */
  w: number;
  /** Its height, in grid rows. */
  h: number;
  /** Its width, in pixels. */
  pxW: number;
  /** Its height, in pixels. */
  pxH: number;
}

/**
 * One widget the Uplink registered, as the render probe reads it: its
 * {@link WidgetRecord} plus the sizes the harness renders it at. Useful for
 * listing an Uplink's widgets on its generated page. Used by
 * {@link UplinkInventory}.
 *
 * @category Inventory
 */
export interface InventoryWidget extends WidgetRecord {
  /** The sizes the harness renders the widget at, the default size first. */
  modes: InventoryMode[];
}

/**
 * One augment the Uplink registered, as the render probe reads it. Useful for
 * listing the slots an Uplink adds to on its generated page. Used by
 * {@link UplinkInventory}.
 *
 * @category Inventory
 */
export interface InventoryAugment {
  /** The augment's id. */
  id: string;
  /** The slot it fills. */
  augments: string;
  /** The Topics it reads. */
  channels: string[];
  /** The Domain that must be present for it to mount. */
  requires?: string;
  /** Its order among the augments of the slot. */
  priority?: number;
  /** Whether it replaces the stock map texture. */
  suppressesVanillaBase: boolean;
  /** The settings an operator can change on it. */
  settings: AugmentSettingField[];
}

/**
 * One contribution the Uplink registered, as the render probe reads it. Useful
 * for listing the slots an Uplink contributes to on its generated page. Used by
 * {@link UplinkInventory}.
 *
 * @category Inventory
 */
export interface InventoryContribution {
  /** The contribution's id. */
  id: string;
  /** The slot it contributes to. */
  contributes: string;
  /** The Topics, processors and settings it reads. */
  deps: string[];
  /** The Domain that must be present for it to run. */
  requires?: string;
  /** Its priority band in the slot. */
  priority?: number;
  /** The settings an operator can change on it. */
  settings: AugmentSettingField[];
}

/**
 * One forward model of this Uplink's that opted out of an input rule, with the
 * reason given. Useful for showing a reader the exceptions to the default reach
 * and band rules. Used by {@link UplinkInventory}.
 *
 * @category Inventory
 */
export interface InventoryReckonerExemption {
  /** The Topic the model is for. */
  topic: string;
  /** The input rule it opted out of. */
  rule: string;
  /** Why it opted out. */
  reason: string;
}

// Read in the page from the bundle itself, so the manifest states what the bundle was built against rather than what this tool resolved.
/**
 * The extension API version and wire contract version the Uplink's bundle was
 * built against. Useful for telling a reader which Gonogo releases the Uplink
 * works with. Used by {@link UplinkInventory} and the generated manifest.
 *
 * @category Inventory
 */
export interface UplinkCompat {
  /** The extension API version the client was built against. */
  apiVersion: string;
  /** The wire contract's major version the client was built against. */
  contractMajor: number;
  /** The wire contract's minor version the client was built against. */
  contractMinor: number;
}

/**
 * One refusal code an Uplink declares, with the sentence an operator reads for
 * it and what it means. Useful for documenting why a command was refused. Used
 * by {@link UplinkInventory} and the generated page.
 *
 * @category Error codes
 * @categoryDescription Error codes
 * The refusal codes an Uplink declares, as its page lists them.
 */
export interface InventoryErrorCode {
  /** The code's id. */
  id: string;
  /** The code it refines, or `null` for a root or a fault. */
  refines: string | null;
  /** What an operator reads for it. */
  sentence: string;
  /** What it means, from its declaration. */
  meaning: string;
}

/**
 * Everything one Uplink registered, as `readInventory` returns it: its widgets,
 * augments, contributions, processors, forward models, published Topics and
 * refusal codes. Useful for generating the Uplink's page from what its client
 * registers. Used by the renderer and by the page generator.
 *
 * @category Inventory
 */
export interface UplinkInventory {
  /** The Uplink's id. */
  id: string;
  /** The name an operator sees. */
  name: string;
  /** The Uplink's version. */
  version: string;
  /**
   * What the Uplink does, from `defineUplinkClient`. The page's opening line.
   *
   * Optional because the SDK's field is; `buildReadme` refuses a page without
   * one.
   */
  description?: string;
  /** The versions it was built against. */
  compat: UplinkCompat;
  /** The widgets it registers. */
  widgets: InventoryWidget[];
  /** The augments it registers. */
  augments: InventoryAugment[];
  /** The contributions it registers. */
  contributions: InventoryContribution[];
  /** The ids of the processors it registers. */
  processors: string[];
  /**
   * Every registered Processor's own topic deps, keyed by processor id.
   *
   * A contribution may depend on a Processor rather than on Topics, and then
   * the Topics it needs are named nowhere in its own registration. Scenes use
   * this map to declare them. Every processor is listed, not only this client's,
   * because a contribution may depend on one the app declares.
   */
  processorTopicDeps: Record<string, string[]>;
  /** The Topics it registers a forward model for. */
  reckonedTopics: string[];
  /**
   * This client's models that opted out of an input rule, and why. Listed on the
   * page so a reader can see the exceptions to the default reach and band rules.
   */
  reckonerExemptions: InventoryReckonerExemption[];
  /** The Topics its processors are published under. */
  publishedTopics: string[];
  /**
   * The refusal refinements this Uplink declares, from the generated table its
   * client registers, so the page says what each one reads as.
   */
  errorCodes?: InventoryErrorCode[];
  /** Every declared client id in the bundle, `core` included. Diagnostic. */
  declaredClients: string[];
  /**
   * Registered widgets this client does not own, the ones a scene may name as
   * its `_scene.hostWidget`. Never part of the generated page: it describes what the
   * run happened to have in the bundle, not what the Uplink is.
   */
  hosts: InventoryWidget[];
}

/*
 * The three responsive shapes every first-party widget is already rendered at,
 * appended to whatever the registration declares. Names match the existing
 * per-engine baselines.
 */
const RESPONSIVE_MODES: ReadonlyArray<{ name: string; w: number; h: number }> =
  [
    { name: "mobile-9x8", w: 9, h: 8 },
    { name: "portrait-5x18", w: 5, h: 18 },
    { name: "landscape-18x5", w: 18, h: 5 },
  ];

/** A tile for a widget declaring no `defaultSize`. Arbitrary, but stable. */
const FALLBACK_SIZE = { w: 8, h: 8 } as const;

function modesFor(def: ComponentDefinition): InventoryMode[] {
  const out: { name: string; w: number; h: number }[] = [];
  const base = def.defaultSize ?? FALLBACK_SIZE;
  out.push({ name: "default", w: base.w, h: base.h });
  if (def.minSize && (def.minSize.w !== base.w || def.minSize.h !== base.h)) {
    out.push({ name: "min", w: def.minSize.w, h: def.minSize.h });
  }
  out.push(...RESPONSIVE_MODES);
  return out.map((m) => ({ ...m, ...gridToPixels(m.w, m.h) }));
}

function depTopic(dep: unknown): string {
  if (typeof dep === "string") return dep;
  if (dep && typeof dep === "object") {
    const rec = dep as {
      reading?: string;
      id?: string;
      modSetting?: { uplink?: string };
    };
    if (typeof rec.reading === "string") return rec.reading;
    if (typeof rec.modSetting?.uplink === "string") {
      return `settings.${rec.modSetting.uplink}`;
    }
    if (typeof rec.id === "string") return `processor:${rec.id}`;
  }
  return String(dep);
}

/**
 * Everything one Uplink client registered, read off the live registries, as an
 * {@link UplinkInventory}. Throws when no client is declared, or when several
 * are and `uplinkId` names none. Useful for listing which scenes exist and what
 * size to draw them at, and for generating the page from the same object, so the
 * page describes the Uplink that was rendered. Used by the renderer, by
 * `checkUplinkPage` and by {@link RenderProbeApi}.
 *
 * @category Inventory
 */
export function readInventory(uplinkId?: string): UplinkInventory {
  const clients = getUplinkClients();
  const declared = clients.map((c) => c.id);
  const candidates = clients.filter((c) => c.id !== "core");
  const client = uplinkId
    ? candidates.find((c) => c.id === uplinkId)
    : candidates[0];
  if (!client) {
    throw new Error(
      `readInventory: no Uplink client is declared${uplinkId ? ` under id "${uplinkId}"` : ""}. ` +
        `Declared clients: ${declared.join(", ") || "(none)"}. ` +
        "A client declares itself with defineUplinkClient() at module load, so " +
        "the usual cause is that the resolved entry did not import the module " +
        "that calls it.",
    );
  }
  if (!uplinkId && candidates.length > 1) {
    throw new Error(
      `readInventory: ${candidates.length} Uplink clients are declared ` +
        `(${candidates.map((c) => c.id).join(", ")}); name one with --uplink <id>.`,
    );
  }
  const owned = (owner: { id: string } | undefined) => owner?.id === client.id;
  const widgetInventory = (def: ComponentDefinition): InventoryWidget => ({
    ...widgetRecordOf(def),
    modes: modesFor(def),
  });
  return {
    id: client.id,
    name: client.name,
    version: client.version,
    description: client.description,
    compat: {
      apiVersion: EXTENSION_API_VERSION,
      contractMajor: CONTRACT_MAJOR,
      contractMinor: CONTRACT_MINOR,
    },
    declaredClients: declared,
    errorCodes: registeredErrorCodes()
      .filter((code) => code.id.startsWith(`${client.id}.`))
      .map(({ id, refines, sentence, meaning }) => ({
        id,
        refines,
        sentence,
        meaning,
      })),
    widgets: getComponents()
      .filter((def) => owned(def.owner))
      .map(widgetInventory),
    hosts: getComponents()
      .filter((def) => !owned(def.owner))
      .map(widgetInventory),
    augments: getAugments()
      .filter((def) => owned(def.owner))
      .map((def) => ({
        id: def.id,
        augments: def.augments,
        channels: [...(def.channels ?? [])],
        requires: def.requires,
        priority: def.priority,
        suppressesVanillaBase: def.suppressesVanillaBase === true,
        settings: [...(def.settings ?? [])],
      })),
    contributions: getContributions()
      .filter((def) => owned(def.owner))
      .map((def) => ({
        id: def.id,
        contributes: def.contributes,
        deps: (def.deps ?? []).map(depTopic),
        requires: def.requires,
        priority: def.priority,
        settings: [...(def.settings ?? [])],
      })),
    processors: getAllProcessors()
      .filter((p) => (p as { owner?: string }).owner === client.id)
      .map((p) => (p as { id: string }).id),
    processorTopicDeps: Object.fromEntries(
      getAllProcessors().map((p) => [
        (p as { id: string }).id,
        ((p as { deps?: readonly unknown[] }).deps ?? [])
          .map(depTopic)
          .filter((topic) => !topic.startsWith("processor:")),
      ]),
    ),
    reckonedTopics: getReckonedTopics()
      .filter((r) => r.owners.includes(client.id))
      .map((r) => r.topic),
    reckonerExemptions: getReckonerExemptions()
      .filter((e) => e.owner === client.id)
      .map((e) => ({ topic: e.topic, rule: e.rule, reason: e.reason })),
    publishedTopics: getPublishedTopics()
      .filter((r) => r.owners.includes(client.id))
      .map((r) => r.topic),
  };
}

// The author's optional browser-side glue

/**
 * The browser-side hooks `client/gonogo-render.setup.ts` may supply, for an
 * Uplink that needs a fake only it can write, such as a data source with its
 * own status surface or a live video session. Useful for rendering such an
 * Uplink's widgets in the docs harness. Registered with {@link defineRenderSetup}
 * and called by the renderer around each mount.
 *
 * `beforeScene` is told whether the scene is starved, and a setup that feeds
 * data must honour it: the driver renders every scene twice and fails when the
 * fed and starved renders match.
 *
 * @category Probe setup
 */
export interface RenderSetup {
  /** Run before each mount. Register data sources, seed fakes. */
  beforeScene?: (ctx: {
    scene: ScenePayload;
    starve: boolean;
  }) => void | Promise<void>;
  /**
   * Run once the tree is mounted and fed, before the shot is taken.
   *
   * For anything that has to reach the mounted DOM, such as placing a canvas
   * behind a `<video>` that headless Chromium does not paint. `beforeScene` is
   * too early for that, and `afterScene` too late.
   */
  afterMount?: (ctx: {
    scene: ScenePayload;
    starve: boolean;
  }) => void | Promise<void>;
  /**
   * Unwind what `beforeScene` set up, once per mount.
   *
   * It runs at the start of the next mount, so the last mount of a run gets no
   * `afterScene`; the page closes there. The ctx names the scene being unwound,
   * which is the previous one, not the one about to render.
   */
  afterScene?: (ctx: { scene: ScenePayload }) => void | Promise<void>;
  /**
   * Wrap the scene's tree in extra providers, inside the theme and stream. With
   * `_scene.screens` the tree holds every screen, so what it provides is shared
   * between them.
   */
  wrap?: (children: ReactNode, ctx: { scene: ScenePayload }) => ReactNode;
}

let activeSetup: RenderSetup = {};

/**
 * Registers the Uplink's own {@link RenderSetup}, returning it. Call once, at
 * module scope. Useful for supplying fakes and providers the docs harness needs
 * to mount an Uplink's widgets. Read by the renderer around each scene mount.
 *
 * @category Probe setup
 * @categoryDescription Probe setup
 * The browser-side setup an Uplink registers so the renderer can mount its
 * widgets, and the size audit the renderer runs on each one.
 */
export function defineRenderSetup(setup: RenderSetup): RenderSetup {
  activeSetup = setup;
  return setup;
}

// Availability feeding

/**
 * Mirrors the app's `AugmentAvailabilityFeeder`: `<AugmentSlot>`'s `requires`
 * gate reads ui-kit's domain-availability store, and with nothing feeding it
 * `useDomainAvailable` answers `false` forever, so a gated augment never renders
 * however much the fixture emits. Watches every domain any registered augment or
 * contribution declares rather than only the mounted one, matching the app's own
 * global-truth behaviour.
 */
function AvailabilityFeeder({
  fixture,
}: {
  fixture: StreamFixture;
}): ReactElement | null {
  const store = useDomainAvailabilityStore();
  const [domains] = useState(() => {
    const set = new Set<string>();
    for (const augment of getAugments()) {
      if (augment.requires) set.add(augment.requires);
    }
    for (const contribution of getContributions()) {
      if (contribution.requires) set.add(contribution.requires);
    }
    return [...set];
  });
  if (!store) return null;
  return createElement(
    Fragment,
    null,
    domains.map((domain) =>
      createElement(DomainWatch, { key: domain, domain, store, fixture }),
    ),
  );
}

/**
 * One domain's presence, mirrored into the store. Live once any value has
 * arrived, not by its payload, matching the app's own watcher.
 *
 * Subscribes through the fixture's client directly rather than the typed hook:
 * `${domain}.available` is a runtime string, so it cannot be a member of the
 * generated topic union any typed read is keyed on.
 */
function DomainWatch({
  domain,
  store,
  fixture,
}: {
  domain: string;
  store: DomainAvailabilityStore;
  fixture: StreamFixture;
}): null {
  const [value, setValue] = useState<unknown>(undefined);
  useEffect(() => {
    let live = true;
    fixture.client.subscribe(`${domain}.available`, (payload) => {
      if (live) setValue(payload);
    });
    return () => {
      live = false;
    };
  }, [fixture, domain]);
  useEffect(() => {
    store.setAvailable(domain, value !== undefined);
    return () => store.setAvailable(domain, false);
  }, [domain, value, store]);
  return null;
}

// Mounting

/** One mounted scene and everything its mount set up, so it is fed, read and torn down on its own. */
interface Mounted {
  el: HTMLElement;
  /** The elements the scene's other screens are mounted in. */
  otherScreens: HTMLElement[];
  scene: ScenePayload;
  /** Whether this mount owns the page's scene clock: the driver's mount does, a mount of its own never does. */
  clocked: boolean;
  root: Root | null;
  fixture: StreamFixture | null;
  sources: MockDataSource[];
  /** What the mount found unread, for the report {@link RenderProbeApi.finishScene} returns. */
  unread: UnreadTopics;
  /**
   * The emits that had no subscriber when the mount stopped growing.
   *
   * Held rather than discarded because a press can open one: content behind a tab
   * is not mounted until the tab is selected, and `_scene.before` runs after the
   * feed. See {@link RenderProbeApi.refeedScene}.
   */
  pending: SceneEmit[];
  /** The topics the target's registration declares, for {@link RenderProbeApi.refeedScene}. */
  declared: string[];
  /** Puts back what {@link ScenePayload.withhold} took out for this mount. */
  restoreWithheld: () => void;
  /** The scene's current pinned instant, moved only by an `advanceUt` step. */
  ut: number;
}

function mountedFor(
  el: HTMLElement,
  scene: ScenePayload,
  clocked: boolean,
): Mounted {
  return {
    el,
    otherScreens: [],
    scene,
    clocked,
    root: null,
    fixture: null,
    sources: [],
    unread: { undeclaredTopics: [], unsubscribedTopics: [] },
    pending: [],
    declared: [],
    restoreWithheld: () => {},
    ut: scene.pinnedUt,
  };
}

/** The scene the driver mounted into the page's `#root`, which every argument-free call acts on. */
let current: Mounted | null = null;

function pageRoot(): HTMLElement {
  const el = document.getElementById("root");
  if (!el) throw new Error("render probe: no #root in the page");
  return el;
}

function currentMount(call: string): Mounted {
  if (!current) {
    throw new Error(`render probe: ${call} called before renderScene`);
  }
  return current;
}

/** How many live mounts took each augment or contribution id out of its registry. */
const withheldIds = new Map<string, number>();

/** Each registry as it stood before its first withheld id, refilled from while any id is out. */
const unwithheld: {
  augment?: ReturnType<typeof getAugments>;
  contribution?: ReturnType<typeof getContributions>;
} = {};

/**
 * Take one augment or contribution out of its registry, keeping every other
 * entry in its original order, and return what puts it back.
 *
 * Neither registry can drop a single id, so it is emptied and refilled. The
 * refill reuses the very definitions it read, which both registries accept as
 * a fresh registration after a clear. A registry is page-wide, so a withheld id
 * is out of every mounted scene until the last mount that took it puts it back.
 */
function withhold(target: SceneTarget): () => void {
  if (target.kind === "widget") return () => {};
  const kind = target.kind;
  if (kind === "augment") unwithheld.augment ??= getAugments();
  if (kind === "contribution") unwithheld.contribution ??= getContributions();
  withheldIds.set(target.id, (withheldIds.get(target.id) ?? 0) + 1);
  refillWithheld(kind);
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    const left = (withheldIds.get(target.id) ?? 1) - 1;
    if (left === 0) withheldIds.delete(target.id);
    if (left > 0) withheldIds.set(target.id, left);
    refillWithheld(kind);
  };
}

/** How many live mounts draw each augment id inside the outlined wrapper. */
const markedIds = new Map<string, number>();

/** Draws the outline around whatever sits directly inside a wrapper. Outline, not border, so no layout moves. */
const SUPPLIED_STYLE = `[${SUPPLIED_ATTR}] > * { outline: 2px solid orange; outline-offset: -2px; }`;

function installSuppliedStyle(): void {
  if (document.querySelector(`style[${PROBE_CHROME_ATTR}="supplied"]`)) return;
  const style = document.createElement("style");
  style.setAttribute(PROBE_CHROME_ATTR, "supplied");
  style.textContent = SUPPLIED_STYLE;
  document.head.append(style);
}

const markedComponents = new WeakMap<
  AnyAugment["component"],
  AnyAugment["component"]
>();

/**
 * The augment with its component drawn inside a `display: contents` wrapper, so
 * the wrapper has no box and the stylesheet can outline its children.
 */
function markSupplied<Augment extends AnyAugment>(def: Augment): Augment {
  let Marked = markedComponents.get(def.component);
  if (!Marked) {
    const Inner = def.component as ComponentType<never>;
    Marked = (props) =>
      createElement(
        "div",
        { [SUPPLIED_ATTR]: "", style: { display: "contents" } },
        createElement(Inner, props as never),
      );
    markedComponents.set(def.component, Marked);
  }
  return { ...def, component: Marked };
}

/**
 * Draw one augment inside the outlined wrapper for the life of a mount, by the
 * same empty-and-refill of the registry that {@link ScenePayload.withhold} uses.
 */
function highlight(target: SceneTarget): () => void {
  if (target.kind !== "augment") return () => {};
  installSuppliedStyle();
  unwithheld.augment ??= getAugments();
  markedIds.set(target.id, (markedIds.get(target.id) ?? 0) + 1);
  refillWithheld("augment");
  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    const left = (markedIds.get(target.id) ?? 1) - 1;
    if (left === 0) markedIds.delete(target.id);
    else markedIds.set(target.id, left);
    refillWithheld("augment");
  };
}

function refillWithheld(kind: "augment" | "contribution"): void {
  if (kind === "augment") {
    const all = unwithheld.augment;
    if (!all) return;
    clearAugments();
    for (const def of all) {
      if (withheldIds.has(def.id)) continue;
      registerAugment(
        (markedIds.has(def.id) ? markSupplied(def) : def) as never,
      );
    }
    if (!all.some((def) => withheldIds.has(def.id) || markedIds.has(def.id)))
      unwithheld.augment = undefined;
    return;
  }
  const all = unwithheld.contribution;
  if (!all) return;
  clearContributions();
  for (const def of all) {
    if (!withheldIds.has(def.id)) registerContribution(def as never);
  }
  if (!all.some((def) => withheldIds.has(def.id))) {
    unwithheld.contribution = undefined;
  }
}

function teardown(mounted: Mounted): void {
  // Media first. A `<video>` removed from the document while a `play()` is
  // still pending rejects with "the play() request was interrupted by a new
  // load request", which arrives as an uncaught page error and fails every
  // render in the run, including the ones already taken.
  for (const video of mounted.el.querySelectorAll("video")) {
    video.pause();
  }
  mounted.root?.unmount();
  mounted.root = null;
  for (const screen of mounted.otherScreens) screen.remove();
  mounted.otherScreens = [];
  for (const source of mounted.sources) {
    // A source another mount has since registered under the same id stays.
    if (getDataSource(source.id) === source) unregisterDataSource(source.id);
  }
  mounted.sources = [];
  mounted.fixture = null;
  mounted.restoreWithheld();
  mounted.restoreWithheld = () => {};
}

/** A synthetic host-widget definition for an augment or contribution scene.
 *  See `WidgetHostFor` for why the stack is reused rather than rebuilt. */
function standInHostWidget(
  hostWidgetId: string,
  slot: string,
  kind: SceneTargetKind,
): ComponentDefinition {
  return {
    id: hostWidgetId,
    name: hostWidgetId,
    description: "Stand-in host widget for a render scene.",
    tags: [],
    component: () => null,
    augmentSlots: kind === "augment" ? [slot] : [],
    contributionSlots: kind === "contribution" ? [slot] : [],
  } as ComponentDefinition;
}

function frame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

/**
 * The host widget name a stand-in `Panel` announces.
 *
 * Derived from the slot id's own first segment rather than hand-typed, because a
 * hand-typed `hostTitle: "MANEUVER PLANNER"` is a literal in a harness that
 * drifts from the widget it names and no check can see it. It is a slug rather
 * than the host's registered display name, and the render says so: the real name
 * needs a map of every host's slots, which is the `--in-app` tier's job.
 */
function hostLabelFor(slot: string): string {
  return slot.split(".")[0].replace(/[-_]/g, " ").toUpperCase();
}

/**
 * Mount `scene` and feed it until it stops growing.
 *
 * Without `own`, the scene goes into the page's `#root` in place of the driver's
 * previous one, on the scene clock. With it, the scene mounts into that record's
 * element on the page's own timers and leaves every other mount standing.
 */
async function renderScene(
  scene: ScenePayload,
  own?: Mounted,
): Promise<SceneReport> {
  let mounted = own;
  if (!mounted) {
    /*
     * The author's half of `teardown`, for the mount that just finished.
     *
     * Paired with `beforeScene` by construction rather than by a caller
     * remembering: both run in this function, so every setup that was run is
     * unwound exactly once before the next one runs, across the starved mount and
     * each mode's fed mount alike. The driver has no end-of-scene call to hang it
     * on, and giving it one would put the pairing in the caller, which is where a
     * motion scene's early `continue` would drop it. Kept inline here rather than
     * in a helper for the same reason the gate on this file reads this function's
     * body: a hook called from somewhere nothing reaches is the defect.
     *
     * It runs before `teardown` and before `closeSceneClock`, so a setup unwinding
     * its own work still sees the page it built it on: its data source is still
     * registered, its DOM is still mounted, and a timer it took out on the scene
     * clock is still the scene clock's.
     *
     * The one mount that gets no `afterScene` is the last of a run, which is the
     * same mount `teardown` never reaches, and the page is closed immediately
     * after. A throw is not swallowed: a teardown that failed silently would leave
     * its stubs standing for whatever renders next, which is the defect this call
     * closes rather than one to reopen.
     */
    const finished = current;
    current = mountedFor(pageRoot(), scene, true);
    if (finished) {
      try {
        await activeSetup.afterScene?.({ scene: finished.scene });
      } catch (cause) {
        throw new Error(
          `render probe: the setup's afterScene threw after scene "${finished.scene.fixture}". ` +
            "It runs at the start of the NEXT mount, so the scene named here is the " +
            "one it was unwinding, not the one that was about to render.",
          { cause },
        );
      }
      teardown(finished);
    }
    // Before the mount, because a scene whose steps wait needs its widget's own timers to register on the scene clock rather than on the page's.
    closeSceneClock();
    if (sceneWants(scene)) openSceneClock();
    mounted = current;
  }
  const el = mounted.el;
  el.style.width = `${scene.pxW}px`;
  el.style.height = `${scene.pxH}px`;

  // The dynamic namespaces count as declared: their members are keyed at runtime, so no registration can list one.
  const declared = [
    ...new Set([
      ...scene.declaredTopics,
      ...configTopicsOf(scene),
      ...DYNAMIC_WHOLE_TOPIC_PREFIXES,
    ]),
  ];
  mounted.declared = declared;
  const fixture = setupStreamFixture(
    scene.delaySeconds === undefined
      ? { pinnedUt: scene.pinnedUt }
      : { delaySeconds: scene.delaySeconds },
  );
  mounted.fixture = fixture;

  if (!scene.starve) {
    for (const [sourceId, keys] of Object.entries(scene.dataSources)) {
      const source = new MockDataSource({
        id: sourceId,
        keys: Object.keys(keys).map((key) => ({ key })),
      });
      // A mount of its own leaves a source another mount holds under this id in place.
      if (mounted.clocked || !getDataSource(sourceId)) {
        registerDataSource(source);
      }
      mounted.sources.push(source);
      await source.connect();
      for (const [key, value] of Object.entries(keys)) {
        source.emit(key, value);
      }
    }
  }

  await activeSetup.beforeScene?.({ scene, starve: scene.starve });

  const tree = buildScreens(mounted);
  // After the tree is built, which looks the subject up to find its slot.
  const restores: Array<() => void> = [];
  if (scene.withhold) restores.push(withhold(scene.withhold));
  if (scene.highlight) restores.push(highlight(scene.target));
  mounted.restoreWithheld = () => {
    for (const restore of restores) restore();
  };
  const wrapped = activeSetup.wrap?.(tree, { scene }) ?? tree;
  mounted.root = createRoot(el);
  mounted.root.render(
    createElement(
      ThemeProvider,
      { theme: harnessThemeFull },
      createElement(
        fixture.Provider,
        null,
        createElement(
          DomainAvailabilityProvider,
          null,
          createElement(AvailabilityFeeder, { key: "feeder", fixture }),
          wrapped,
        ),
      ),
    ),
  );

  // Two frames before feeding: a StubTransport delivers nothing to a topic
  // nothing has subscribed to, and the subscribe happens on mount. Emitting
  // first is how a fixture silently feeds nothing.
  await frame();
  await frame();

  const unsubscribed = await feedInRounds(mounted);
  const undeclared = unsubscribed.filter((t) => !isDeclared(t, declared));

  await activeSetup.afterMount?.({ scene, starve: scene.starve });
  await frame();

  mounted.unread = {
    undeclaredTopics: undeclared,
    unsubscribedTopics: unsubscribed,
  };
  await drawn(mounted);
  if (scene.holdDrop) {
    // The setup is done, so an act that waits moves the scene clock here as it does in the film.
    if (mounted.clocked) sealSceneClock();
    return readScene(mounted);
  }
  return finishScene(mounted);
}

/**
 * Wait until the scene has finished drawing. Work the widget slices up with
 * zero-length timers is let through a scene clock that has stopped, since those
 * timers are due at the instant it stopped at.
 */
function drawn(mounted: Mounted): Promise<void> {
  const { target, fixture, host } = mounted.scene;
  const subject =
    `${fixture}: ${target.kind} ${target.id}` +
    (host ? ` in widget ${host}` : "");
  return whenDrawn([mounted.el, ...mounted.otherScreens], subject, {
    turn: async () => {
      for (let i = 0; i < 40 && sceneClockIsSealed(); i++) {
        advanceSceneClock(0);
        await nextTask();
      }
    },
  });
}

/** One turn of the page's event loop, on no timer. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

/** See {@link RenderProbeApi.unmountScene}. */
async function unmountScene(): Promise<void> {
  const finished = current;
  current = null;
  if (finished) await activeSetup.afterScene?.({ scene: finished.scene });
  if (finished) teardown(finished);
  closeSceneClock();
}

/**
 * Drop the link if the mounted scene stops arriving, seal the scene clock when
 * the mount owns it, and read the render. {@link RenderProbeApi.renderScene} runs it itself
 * unless the payload holds the drop.
 */
async function finishScene(mounted: Mounted): Promise<SceneReport> {
  const fixture = mounted.fixture;
  if (!fixture) {
    throw new Error("render probe: finishScene called before renderScene");
  }
  /* The drop goes after the setup, because that is the order an operator meets
     it: the panel is up and populated, and then the link goes. It also goes
     BEFORE the clock is sealed, because a scene that has stopped arriving has
     stopped arriving for the whole of its film rather than partway through it.
     `beginFrame` mints the frame that publishes the new status rather than
     waiting on the provider's own loop, so the shot does not depend on which of
     the two lands first. */
  if (mounted.scene.stopsArriving) {
    fixture.store.setTransportConnected(false);
    fixture.store.beginFrame();
    await frame();
    await frame();
  }

  await drawn(mounted);

  // The setup is done and the film starts here, so from this point the scene
  // clock owns every timer, and whatever the setup left pending is rebased onto
  // the first frame. See `sealSceneClock`.
  if (mounted.clocked) sealSceneClock();

  return readScene(mounted);
}

function readScene(mounted: Mounted): SceneReport {
  return {
    ...measure(mounted.el),
    elements: describeElements(mounted.el),
    ...mounted.unread,
  };
}

/**
 * Feed the scene until it stops growing, then report what never landed.
 *
 * One pass is not enough, and the reason is a property of the widget rather
 * than a timing accident: a widget subscribes to a per-body or per-vessel topic
 * only after learning which body, so a per-body coverage channel has no
 * subscriber until `trackingStation.bodies` and `vessel.identity` have both arrived and
 * the rows keyed on them have mounted. Production behaves the same way (a mod only
 * produces a channel while something is subscribed to it), so rounds are the
 * faithful shape, not a workaround.
 *
 * What survives to the end is the finding: a `StubTransport` is
 * subscription-gated exactly as production is, so a topic still unsubscribed
 * once the tree has stopped growing is a payload that would be dropped in
 * silence, and the render is of no data.
 */
async function feedInRounds(mounted: Mounted): Promise<string[]> {
  const { scene } = mounted;
  // A link delivers in the order it sent, and a delayed clock re-anchors on each delivery.
  mounted.pending =
    scene.delaySeconds === undefined
      ? [...scene.emits]
      : [...scene.emits].sort(
          (a, b) =>
            (a.validAt ?? scene.pinnedUt) - (b.validAt ?? scene.pinnedUt),
        );
  return feedPending(mounted);
}

/**
 * Feed what a press has just opened, and report what is still unread.
 *
 * A tab's content is not mounted until the tab is selected, and
 * `_scene.before` runs after the feed, so a topic only the tab's content reads
 * had no subscriber when the fixture emitted it and was dropped in silence.
 * Every training picture in one Uplink was rendered in the stand-in host
 * for exactly that reason, which meant the one thing an operator actually meets,
 * the tab with its sections in the order they appear, had never been photographed
 * at all.
 *
 * This is production's own shape rather than a harness indulgence: the stream
 * replays the last value on subscribe, so in a running app a tab fills the
 * moment it is opened. What the harness must not do is pretend a topic nothing
 * ever subscribed to landed, and it still does not: whatever is unread after
 * this is the finding, and `assertEveryEmitLanded` is checked against it rather
 * than against the pre-press list.
 */
async function refeedScene(): Promise<UnreadTopics> {
  const mounted = currentMount("refeedScene");
  const unsubscribed = await feedPending(mounted);
  await drawn(mounted);
  return {
    unsubscribedTopics: unsubscribed,
    undeclaredTopics: unsubscribed.filter(
      (t) => !isDeclared(t, mounted.declared),
    ),
  };
}

async function feedPending(mounted: Mounted): Promise<string[]> {
  const { fixture, scene, pending } = mounted;
  if (!fixture) return pending.map((e) => e.topic);
  /*
   * Six is a budget, not a tuned number: each round is one more layer of
   * subscribe-on-what-just-arrived, and a widget nesting deeper than this is
   * better served by a clear failure than by a longer wait.
   *
   * A round in which nothing has subscribed yet still spends its frames rather
   * than ending the feed. React commits on its own scheduler, so on a loaded
   * machine the mount's first subscriber can arrive after the frames the caller
   * waited, and stopping there would drop every emit with the widget left
   * pending.
   */
  for (let round = 0; round < 6 && pending.length > 0; round++) {
    const landed: SceneEmit[] = [];
    for (const emit of pending) {
      if (!fixture.transport.isSubscribed(emit.topic)) continue;
      landed.push(emit);
      if (!scene.starve) {
        emitOnto(fixture, scene, emit, scene.pinnedUt);
      }
    }
    for (const emit of landed) pending.splice(pending.indexOf(emit), 1);
    await frame();
    await frame();
  }
  return pending.map((e) => e.topic);
}

/**
 * One emit onto the scene's stream, sent at its own `validAt` or at `sentUt`,
 * and delivered one signal delay later when the scene has one.
 */
function emitOnto(
  fixture: StreamFixture,
  scene: ScenePayload,
  emit: SceneEmit,
  sentUt: number,
): void {
  const validAt = emit.validAt ?? sentUt;
  fixture.emit(
    emit.topic,
    emit.payload,
    scene.delaySeconds === undefined
      ? { validAt }
      : { validAt, deliveredAt: validAt + scene.delaySeconds },
  );
}

/* The widget's tiny form below its minSize, its own component otherwise. */
function TileContent({
  def,
  ...props
}: ComponentProps & { def: ComponentDefinition }) {
  if (def.tiny !== undefined && showsTiny(def, props.w, props.h)) {
    return <TinyForm tiny={def.tiny} props={props} />;
  }
  const Widget = def.component;
  return <Widget {...props} />;
}

function TinyForm({ tiny, props }: { tiny: TinyMode; props: ComponentProps }) {
  return (
    <TinyEssentials
      title={tiny.title}
      essentials={tiny.useEssentials(props)}
      equalRows={tiny.equalRows}
    />
  );
}

/** The scene's tree once for each screen it names, or once with no screen name. */
function buildScreens(mounted: Mounted): ReactNode {
  const { scene } = mounted;
  const [drawnScreen, ...others] = scene.screens ?? [];
  if (drawnScreen === undefined) return buildTree(scene, PROBE_INSTANCE);
  mounted.otherScreens = others.map((name) => otherScreen(name, scene));
  return (
    <>
      <ScreenNameProvider value={drawnScreen}>
        {buildTree(scene, PROBE_INSTANCE)}
      </ScreenNameProvider>
      {others.map((name, i) =>
        createPortal(
          <ScreenNameProvider value={name}>
            {buildTree(scene, `${PROBE_INSTANCE}-${i + 2}`)}
          </ScreenNameProvider>,
          mounted.otherScreens[i],
          name,
        ),
      )}
    </>
  );
}

/**
 * The element another screen mounts in, the size of the drawn tile. It lies in
 * the viewport and is drawn fully transparent, because an editor or a list that
 * finds itself off screen stops laying out its content.
 */
function otherScreen(name: string, scene: ScenePayload): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute(OTHER_SCREEN_ATTR, name);
  Object.assign(el.style, {
    position: "fixed",
    left: "0",
    top: "0",
    width: `${scene.pxW}px`,
    height: `${scene.pxH}px`,
    opacity: "0",
    pointerEvents: "none",
    // Clips the whole screen out of the picture and out of hit testing, while its layout stays as drawn.
    clipPath: "inset(100%)",
  });
  document.body.append(el);
  return el;
}

const PROBE_INSTANCE = "probe";

function mountWidget(
  id: string,
  scene: ScenePayload,
  instanceId: string,
): ReactNode {
  const def = getComponent(id);
  if (!def) {
    throw new Error(
      `render probe: no widget registered under "${id}". ` +
        `Registered: ${getComponents()
          .map((c) => c.id)
          .sort()
          .join(", ")}`,
    );
  }
  return (
    <WidgetHost widgetId={def.id} instanceId={instanceId}>
      <TileContent
        def={def}
        id={instanceId}
        config={{ ...(def.defaultConfig ?? {}), ...scene.config }}
        w={scene.w}
        h={scene.h}
        onConfigChange={() => {}}
      />
    </WidgetHost>
  );
}

/**
 * Whether `Panel` already mounts this slot for every widget it wraps.
 *
 * The two universal segments are `Panel`'s own, so a stand-in host binding one
 * again renders every augment on it twice.
 */
function mountedByPanel(slot: string): boolean {
  const segment = slot.slice(slot.indexOf(".") + 1);
  return (FRAMEWORK_AUGMENT_SEGMENTS as readonly string[]).includes(segment);
}

/** A dotted slot id names its owning widget; an undotted one is global. */
function isWidgetOwnedSlot(slot: string): boolean {
  return slot.includes(".");
}

/** Whether the stand-in below will actually draw this contribution slot.
 *  See `HOST_DRAWN_CONTRIBUTION_SEGMENTS`; `scenes.ts` reads the same list. */
function isHostDrawnSlot(slot: string): boolean {
  const segment = slot.slice(slot.indexOf(".") + 1);
  return (
    isWidgetOwnedSlot(slot) &&
    (HOST_DRAWN_CONTRIBUTION_SEGMENTS as readonly string[]).includes(segment)
  );
}

function buildTree(scene: ScenePayload, instanceId: string): ReactNode {
  if (scene.target.kind === "widget")
    return mountWidget(scene.target.id, scene, instanceId);

  const slot = slotForTarget(scene.target);
  // The real host, when the scene names one: the augment reaches its slot the
  // same way it does in the dashboard, so nothing here has to know the slot's
  // props or hand them over.
  if (scene.host) {
    if (!getComponent(scene.host)) {
      throw new Error(
        `render probe: "_scene.hostWidget" names "${scene.host}", which is not ` +
          "a registered widget in this bundle. A widget that ships with the " +
          "app has to be supplied to the run with --with <module that " +
          "registers it>, or declared once in package.json's gonogo.renderWith; " +
          `registered widgets are: ${getComponents()
            .map((c) => c.id)
            .sort()
            .join(", ")}`,
      );
    }
    // A GLOBAL slot (no dot, e.g. `plots`) belongs to no widget: any widget
    // that declares it hosts it, and which one a scene picks is the author's
    // choice rather than something derivable from the id. Only a widget-owned
    // slot has an owner to check the host against.
    if (isWidgetOwnedSlot(slot) && !slot.startsWith(`${scene.host}.`)) {
      throw new Error(
        `render probe: "_scene.hostWidget" names "${scene.host}" but this ` +
          `target's slot is "${slot}", which belongs to ` +
          `"${slot.split(".")[0]}". A widget that does not own the slot would ` +
          "mount and never render the augment, which is a blank picture with " +
          "no error.",
      );
    }
    return mountWidget(scene.host, scene, instanceId);
  }

  // A global slot has no widget in its id to stand a host in for, and no
  // stand-in would render it anyway: whatever draws the slot lives inside a
  // real widget. Saying so is the difference between a scene that fails here
  // and a scene that renders an empty panel nobody reads as broken.
  if (!isWidgetOwnedSlot(slot)) {
    throw new Error(
      `render probe: this target's slot is "${slot}", which belongs to no ` +
        "widget, so `_scene.hostWidget` must name one that declares it (and the " +
        "run must supply that widget with --with <module that registers it>).",
    );
  }
  // Widget-owned is not enough for a CONTRIBUTION, and that is the difference
  // between a slot the framework draws and one a host's own body draws. The
  // stand-in below has no body. `scenes.ts` refuses this before a browser ever
  // starts; the check is here too because the probe is the thing that would
  // photograph the blank frame.
  if (scene.target.kind === "contribution" && !isHostDrawnSlot(slot)) {
    throw new Error(
      `render probe: this contribution goes on "${slot}", which its host ` +
        "draws itself, so `_scene.hostWidget` must name a widget that declares it. " +
        "A stand-in host renders no body of its own, so the picture would be " +
        "an empty panel.",
    );
  }

  const hostWidgetId = slot.split(".")[0];
  const Slot = AugmentSlot as unknown as (props: {
    name: string;
    props: Record<string, unknown>;
  }) => ReactElement;
  return (
    <WidgetHostFor
      def={standInHostWidget(hostWidgetId, slot, scene.target.kind)}
      instanceId={instanceId}
    >
      {/* No `PanelBody` of our own: `Panel` wraps its children in one, so a
          second was a second content inset.

          And nothing bound here for the two segments `Panel` mounts on every
          widget's behalf. Binding `sections` HERE as well fired both mounts and
          every augment on one rendered TWICE, once per body at its own inset,
          which reads as a widget that draws its contents twice rather than as a
          harness fault. The panel's own mount is the one to keep, being where
          the augment lands in a real host. */}
      <Panel
        /* Marked, because this title is the HARNESS talking and every check
           that reads the page would otherwise read it as the subject's own
           work. See `PROBE_CHROME_ATTR`. */
        panelTitle={
          <span {...{ [PROBE_CHROME_ATTR]: "" }}>
            {`${hostLabelFor(slot)} (stand-in host)`}
          </span>
        }
        /* As a SECTION, which is where a host widget's own body puts its slots
           and where Panel mounts the universal one. Passing it as children put
           the augment somewhere no real host renders it.

           The real slot, not the augment's component reached for directly: a
           misspelled slot id renders nothing HERE rather than in someone's
           dashboard, and the `requires` gate is exercised on the way. */
        sections={
          scene.target.kind === "augment" && !mountedByPanel(slot) ? (
            <Section full>
              <Slot name={slot} props={scene.slotProps} />
            </Section>
          ) : null
        }
      />
    </WidgetHostFor>
  );
}

function slotForTarget(target: SceneTarget): string {
  if (target.kind === "augment") {
    const found = getAugments().find((a) => a.id === target.id);
    if (!found) {
      throw new Error(
        `render probe: no augment registered under "${target.id}". ` +
          `Registered: ${getAugments()
            .map((a) => a.id)
            .sort()
            .join(", ")}`,
      );
    }
    return found.augments;
  }
  const found = getContributions().find((c) => c.id === target.id);
  if (!found) {
    throw new Error(
      `render probe: no contribution registered under "${target.id}". ` +
        `Registered: ${getContributions()
          .map((c) => c.id)
          .sort()
          .join(", ")}`,
    );
  }
  return found.contributes;
}

/** Exact match, or a dotted child of a declared parent, which is how the
 *  timeline store samples a `<parent>.<field>` pair. */
/** The Topics a widget scene's tile settings name, for a widget whose reads follow them. */
function configTopicsOf(scene: ScenePayload): readonly string[] {
  if (scene.target.kind !== "widget") return [];
  const def = getComponents().find((d) => d.id === scene.target.id);
  return def?.channelsFromConfig?.(scene.config) ?? [];
}

function isDeclared(topic: string, declared: readonly string[]): boolean {
  for (const entry of declared) {
    if (entry === topic) return true;
    if (
      entry.includes("<") &&
      topicMatchesFamily(topic, entry as ChannelFamily)
    ) {
      return true;
    }
    if (entry.endsWith(".") && topic.startsWith(entry)) return true;
    if (topic.startsWith(`${entry}.`)) return true;
    if (entry.startsWith(`${topic}.`)) return true;
  }
  return false;
}

// Measurement: what the driver decides on

/**
 * A scene's render, reduced to something two runs can be compared on.
 *
 * Text alone is not enough: a coverage bar changing length and a gauge needle
 * moving are both silent in `textContent`, and both are the whole point of the
 * widget. So the signature carries every element's tag and rounded box
 * alongside the visible text. It is deliberately not a pixel hash: the driver
 * compares a fed render against a starved one, and two renders of the same
 * pixels differ by anti-aliasing on some engines while meaning the same thing.
 */
function measure(host: HTMLElement): {
  visibleText: string;
  boxCount: number;
  signature: string;
} {
  const clone = host.cloneNode(true) as HTMLElement;
  // Screen-reader-only words, and anything a reader cannot read: xterm injects
  // its own stylesheet INTO the widget, so `textContent` otherwise opens with a
  // page of CSS selectors and the signature is mostly stylesheet.
  //
  // Harness chrome goes with them, and it is the same rule rather than a new
  // one: this report is what the SUBJECT rendered, and a stand-in host's title
  // is what the harness rendered. `expectsEmpty` asks whether a reader can see
  // an empty state, and the stand-in's own title was answering yes for scenes
  // that drew nothing at all.
  for (const hidden of clone.querySelectorAll(
    `[data-unit-word], [data-unit-currency], style, script, [${PROBE_CHROME_ATTR}]`,
  )) {
    hidden.remove();
  }
  const visibleText = (clone.textContent ?? "")
    .replace(/ /g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const parts: string[] = [visibleText];
  let boxCount = 0;
  for (const el of Array.from(host.querySelectorAll("*"))) {
    // Same exclusion as the text above, and `boxCount` is why it has to reach
    // the boxes too: a scene where nothing mounted is meant to fail as BLANK,
    // and the stand-in's title box alone made `boxCount` nonzero.
    if (el.closest(`[${PROBE_CHROME_ATTR}]`)) continue;
    const box = el.getBoundingClientRect();
    if (box.width < 0.5 || box.height < 0.5) continue;
    boxCount++;
    parts.push(
      `${el.tagName}:${Math.round(box.width)}x${Math.round(box.height)}`,
    );
  }
  return { visibleText, boxCount, signature: hash(parts.join("|")) };
}

/** FNV-1a, hex. A signature only has to be stable and short; nothing here is
 *  adversarial, and `crypto.subtle` is async and needs a secure origin. */
function hash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

// Motion

/**
 * Whether this scene runs on its own clock. See `./render/sceneClock`.
 *
 * Only a scene with something that waits, a step or an act: any other still, and a film whose steps only emit or
 * click, has nothing to gain from it and renders under the page's own timers
 * throughout. Opened before the mount, so the widget's own timers register on
 * the scene clock rather than on the page's; sealed once the setup hooks have
 * returned, so those hooks can still await real work.
 */
function sceneWants(scene: ScenePayload): boolean {
  return (
    scene.sceneClock === true ||
    (scene.steps ?? []).some((step) => (step.waitMs ?? 0) > 0)
  );
}

/** Advance one motion step and settle. The driver screenshots between calls,
 *  so a step's frames are produced by repeated calls rather than in a loop. */
async function stepScene(step: SceneStep, deltaUt: number): Promise<void> {
  const mounted = currentMount("stepScene");
  const fixture = mounted.fixture;
  if (!fixture) {
    throw new Error("render probe: stepScene called before renderScene");
  }
  if (step.emit) emitOnto(fixture, mounted.scene, step.emit, mounted.ut);
  if (step.click) {
    const el = document.querySelector(step.click);
    if (!el) {
      throw new Error(
        `render probe: click selector "${step.click}" matched nothing in scene ` +
          `"${mounted.scene.fixture}"`,
      );
    }
    (el as HTMLElement).click();
  }
  if (step.waitMs !== undefined && step.waitMs > 0) {
    advanceSceneClock(step.waitMs);
  }
  if (deltaUt !== 0) {
    // The clock is an INPUT, which is what separates this from a screen recording: the same fixture produces the same frames on any machine.
    if (mounted.scene.delaySeconds === undefined) {
      fixture.store.clock.scrubTo(mounted.ut + deltaUt);
    } else {
      // Time passing moves the craft's present; the received edge moves only when something new is delivered.
      fixture.wall.advanceBy(deltaUt);
    }
    mounted.ut += deltaUt;
    fixture.store.beginFrame();
  }
  await frame();
  await frame();
  await drawn(mounted);
}

/**
 * The handle for one scene mounted into an element of its own, standing beside
 * any number of others on the page: a promise for its report, a way to emit
 * onto its stream, and a way to unmount it. Returned by {@link
 * RenderProbeApi}'s `mountScene`. Useful for showing an Uplink author several
 * scenes of their widgets side by side on one page. Used by the storybook's
 * Uplink scene.
 *
 * @category Probe setup
 */
export interface SceneMount {
  /** Resolves with the scene's report once it is fed and settled; rejects with the mount's failure. */
  ready: Promise<SceneReport>;
  /** Emits one sample onto this scene's own stream, stamped at its pinned instant unless `validAt` says otherwise. */
  emit: (emit: SceneEmit) => void;
  /** Unmounts this scene alone, after the setup's `afterScene` for it; safe before `ready` settles. */
  unmount: () => Promise<void>;
}

/**
 * Mount `scene` into `el`, leaving every other mount on the page standing.
 *
 * It runs on the page's own timers: the scene clock is page-wide and belongs to
 * the driver's single mount, so a motion scene's steps are not replayed here.
 * A scene's data source id is page-wide too, held by the first live mount that
 * registers it.
 */
function mountScene(el: HTMLElement, scene: ScenePayload): SceneMount {
  const mounted = mountedFor(el, scene, false);
  const ready = renderScene(scene, mounted);
  let unmounted: Promise<void> | undefined;
  return {
    ready,
    emit: (emit) => {
      if (!mounted.fixture) {
        throw new Error(
          `render probe: scene "${scene.fixture}" is not mounted, so it has no stream to emit on`,
        );
      }
      emitOnto(mounted.fixture, scene, emit, mounted.ut);
    },
    unmount: () => {
      unmounted ??= ready
        .catch(() => undefined)
        .then(async () => {
          try {
            await activeSetup.afterScene?.({ scene });
          } finally {
            teardown(mounted);
          }
        });
      return unmounted;
    },
  };
}

// Installation

/**
 * The functions `installRenderProbe` puts on the page under
 * {@link RENDER_PROBE_GLOBAL}: reading the inventory, mounting a scene, stepping
 * it and auditing its fit. Useful for a Node-side driver that renders an
 * Uplink's scenes. Called by the renderer behind `uplink-tools docs`.
 *
 * @category Probe setup
 */
export interface RenderProbeApi {
  /** Reads what the client registered, for one Uplink or the only one. */
  readInventory: (uplinkId?: string) => UplinkInventory;
  /** Mounts a scene and reports what it drew. */
  renderScene: (scene: ScenePayload) => Promise<SceneReport>;
  /** Feeds whatever a `_scene.before` press has just mounted, and reports the Topics still unread. */
  refeedScene: () => Promise<UnreadTopics>;
  /** Completes a mount whose payload set `holdDrop`, and reports what it drew. */
  finishScene: () => Promise<SceneReport>;
  /** Reports the mounted render as it stands, with nothing done to it. */
  readScene: () => SceneReport;
  /** Advances a mounted scene by `deltaUt` through one of its steps. */
  stepScene: (step: SceneStep, deltaUt: number) => Promise<void>;
  /**
   * Unmounts the scene last mounted and puts back anything it took out, running
   * the setup's `afterScene` for it. Useful for a page that mounts scenes one at
   * a time and leaves nothing behind between them.
   */
  unmountScene: () => Promise<void>;
  /** Mounts a scene into an element of its own, beside the driver's and any other. */
  mountScene: (el: HTMLElement, scene: ScenePayload) => SceneMount;
  /**
   * Reports whether the render just mounted fits its tile. See {@link auditMinFit}.
   * Called before the driver grows the mount box for its screenshot, so the
   * audit is of the tile the widget runs in.
   */
  auditMinFit: () => MinFitFinding[];
}

/**
 * Installs the host the render probe needs and publishes its
 * {@link RenderProbeApi} under {@link RENDER_PROBE_GLOBAL}. Useful for booting a
 * page that renders an Uplink's scenes. Used by the entry the renderer generates.
 *
 * Await it before the client bundle loads, and import the client dynamically
 * after it: a widget's `registerComponent` at module load throws "the gonogo
 * host has not been installed" until this has run, and a static import would be
 * hoisted above it.
 *
 * @category Probe setup
 */
export async function installRenderProbe(): Promise<RenderProbeApi> {
  installRealTestHost({
    AugmentSlot: AugmentSlot as never,
    clearAugments,
    getAugmentsForSlot: getAugmentsForSlot as (slot: string) => AnyAugment[],
    registerAugment: registerAugment as never,
  });
  // Quantities default to the reader's locale, which is right for an operator and wrong for an image that has to look the same on every machine.
  setQuantityLocale("en-GB");
  registerStockBodies();
  const api: RenderProbeApi = {
    readInventory,
    renderScene: (scene) => renderScene(scene),
    refeedScene,
    finishScene: () => finishScene(currentMount("finishScene")),
    readScene: () => readScene(currentMount("readScene")),
    stepScene,
    unmountScene,
    mountScene,
    auditMinFit: () => auditMinFit(pageRoot()),
  };
  (globalThis as Record<string, unknown>)[RENDER_PROBE_GLOBAL] = api;
  return api;
}

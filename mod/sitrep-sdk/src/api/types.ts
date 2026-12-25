// ---------------------------------------------------------------------------
// Author-facing type surface.
// before the first external Uplink is published. The published surface lock
// (`extension-api.ledger.json`) records what is exported from here, so any
// change is a declared one.
//
// Why these types live HERE and are not re-exported from `@ksp-gonogo/core`:
// sitrep-sdk is the dependency-graph LEAF (core → sitrep-client → sitrep-sdk).
// Importing core (even `import type` via a package dependency) would form a
// turbo `^build` cycle, so the leaf cannot name a workspace package. The
// author-facing shapes are therefore mirrored here, self-contained, and kept
// honest by a conformance gate that lives in `core` (which already devDepends
// on this package): `packages/core/src/sdk-facade.conformance.test-d.ts` fails
// typecheck if core's real types drift out of structural compatibility with
// these. When the loader work inverts the type source into this leaf, the
// mirror is replaced by the real declarations and the conformance gate retires.
// ---------------------------------------------------------------------------

import type { ComponentType } from "react";
import type { SettingKind } from "../__generated__/contract";
import type {
  DelayMode,
  InFlightCommand,
  PredictedPhase,
} from "../command-delay";
import type {
  AnyCommandReply,
  CommandArgs,
  CommandId,
  CommandReply,
} from "../commands";
import type { WidgetDataRates } from "../data-rate";
import type { RailTags } from "../rail-tags";
import type { HeldGrade, Reading, TopicCurrency } from "../reading";
import type { UplinkClientHandle } from "../spine/uplink-clients";
import type {
  ChannelFamily,
  TopicId,
  TopicPayload,
  WidgetChannelId,
  WidgetFieldPath,
} from "../topics";
import type { Value } from "../value";
import type { UiKitTheme } from "./theme";
import type { Tone } from "./tone";

/**
 * A data key a widget lists in {@link ComponentDefinition.dataRequirements}:
 * the dotted path of one value, a Topic id followed by a field of its payload,
 * such as `"vessel.orbit.sma"`, rather than a bare Topic id. Useful for telling
 * the dashboard which readings a widget needs. A widget that lists whole Topics
 * uses `channels` instead, which is what an Uplink widget does.
 *
 * @category Registering
 */
export type DataRequirement = string;

/**
 * A game state a widget once declared it needs. `"flight"` is a vessel in
 * flight; `"career"` is a career save or a science-mode save. Kept so a widget
 * built against an earlier release still type-checks; the dashboard no longer
 * reads it and gates a widget on the Topics it reads. Listed in the `requires`
 * of a {@link ComponentDefinition}.
 *
 * The app ignores it. It is accepted so that an Uplink built for 1.0 still compiles.
 * @category Registering
 */
export type ComponentRequirement = "flight" | "career";

/**
 * A reason a widget stays on screen although the Topics it reads say there is no active vessel.
 * `"crash-ending"` keeps it open while the crash that ended the last flight is
 * on record. Useful for letting the operator still read how a flight ended
 * after the game leaves the flight scene.
 *
 * @category Registering
 */
export type ComponentHeldOpen = "crash-ending";

/**
 * The kind of input that can drive an action: a button, or an analog axis.
 * Useful for saying whether a key press or a stick movement can trigger a widget
 * action. Listed in the `accepts` of an {@link ActionDefinition}.
 *
 * @category Actions
 */
export type ActionInputKind = "button" | "analog";

/**
 * What an action handler receives from a bound input: the kind of input, its
 * value and the device's own raw value. Useful for reacting to the operator's
 * key, button or axis. Passed to the handlers of {@link useActionInput}.
 *
 * @category Actions
 */
export interface ActionInputPayload {
  /** Which kind of input fired: a `"button"` press or release, or an `"analog"` axis movement. */
  kind: ActionInputKind;
  /** For a button, `true` when pressed and `false` when released; for an axis, from -1 to 1. */
  value: boolean | number;
  /** The device's own value, before it was turned into the pressed flag or the -1 to 1 of `value`, if the handler wants it. */
  raw?: unknown;
}

/**
 * One action a widget declares in {@link ComponentDefinition.actions}, which
 * an operator can bind to a key, button or axis.
 * Useful for naming what an operator's input does in the list they bind
 * from. Used by the Inputs tab of a widget's settings, the page of its settings
 * dialog where the operator picks which device input drives each action.
 *
 * @category Actions
 * @categoryDescription Actions
 * The things a widget can be told to do from outside its own controls: the
 * actions it declares, the handlers that carry them out, and the payload an
 * operator's key, button or analog input arrives with. Read here to make a
 * widget drivable from a keyboard or a physical panel.
 *
 * @concept Action and binding
 * An action is something a widget can be told to do by an input the operator
 * holds, such as a key, a controller button or an analog axis. The widget
 * declares its actions in {@link ComponentDefinition.actions}, each an
 * {@link ActionDefinition} saying which kinds of input
 * ({@link ActionInputKind}) may drive it, and handles them with
 * {@link useActionInput}.
 *
 * A binding connects one input of one device to one action of one placed
 * widget. The operator makes it on the widget's Inputs tab, the page of the
 * widget's settings dialog (opened from the tile's gear icon) where each action
 * is given a device input, and it is saved with that widget. A device belongs to the screen it is plugged into, and its
 * inputs never reach another screen. The keyboard is always present, so any
 * action can be bound to a key.
 *
 * - an action is not a command: an action runs the widget's own handler on this
 *   screen. Whatever that handler sends to the game goes through
 *   {@link useCommand} and its delay like any other command
 * - an action is not a binding: the widget owns the action and its id, and the
 *   operator owns the binding. Keep an action's id stable, because saved
 *   bindings refer to it
 *
 * A handler receives an {@link ActionInputPayload}, and what it returns is sent
 * back to the device that fired it, for a control panel with a display of its
 * own.
 */
export interface ActionDefinition {
  /** The action's id, unique within the widget. Saved input bindings refer to it, so keep it stable. Ids are kebab-case, such as `toggle-follow`. */
  id: string;
  /** The action's name, shown where the operator binds inputs. */
  label: string;
  /** Which input kinds may drive this action. */
  accepts: readonly ActionInputKind[];
  /** A longer description, shown where the operator binds inputs. */
  description?: string;
}

/**
 * Typed handler map for {@link useActionInput}, keyed by each action's `id`.
 * A handler receives the {@link ActionInputPayload}. What it returns is typed
 * `unknown` because it is written back to the device that fired it, and the
 * device decides what it can show: for the built-in text display, a flat object
 * of keys to values such as `{ ALT: "12.4 km" }`. Return nothing for a device
 * with no display.
 * Useful for carrying out what an operator's input asks a widget to do. Used by
 * {@link useActionInput}.
 *
 * @category Actions
 */
export type ActionHandlers<Actions extends readonly ActionDefinition[]> = {
  [ActionId in Actions[number]["id"]]: (payload: ActionInputPayload) => unknown;
};

/**
 * Props passed to every registered dashboard component: its saved settings,
 * its id and its size on the screen. Useful for a widget that draws itself
 * differently at the size the operator gave it. Taken by the `component` of a
 * {@link ComponentDefinition}.
 *
 * @category Registering
 */
export interface ComponentProps<Config = Record<string, unknown>> {
  /** This instance's saved settings. */
  config?: Config;
  /** This instance's id on the dashboard, unique among its tiles. */
  id: string;
  /** The tile's width, in grid columns. */
  w?: number;
  /** The tile's height, in grid rows. */
  h?: number;
  /** Saves new settings for this instance, as its settings dialog does. */
  onConfigChange?: (config: Config) => void;
}

/**
 * Props passed to a widget's settings form, which the app draws inside its
 * settings dialog. Useful for letting the operator change a widget's options.
 * Taken by the `configComponent` of a {@link ComponentDefinition}.
 *
 * @category Registering
 */
export interface ConfigComponentProps<Config = Record<string, unknown>> {
  /** The instance's current settings. */
  config: Config;
  /** Saves the settings and closes the dialog. */
  onSave: (config: Config) => void;
}

/**
 * The small mark drawn beside a {@link TinyEssential}'s figure to say what the
 * figure is, for a figure whose `Reading` cannot say it: held, modelled, or of
 * something other than its label. Useful for telling the operator how far to
 * trust a figure at the tiny size. The `mark` of a {@link TinyEssential}.
 *
 * @category Registering
 */
export interface TinyEssentialMark {
  /** How current the figure is: `held`, the last value received, or `modelled`, an estimate carried forward from it. A current reading when omitted. */
  kind?: "held" | "modelled";
  /** The figure is of something other than what its label names. */
  elsewhere?: boolean;
  /** What the mark means, spoken after the figure and shown on hover. */
  caption: string;
}

/**
 * One value a widget cannot do without, as its tiny mode draws it. Useful for
 * showing the operator the figures that matter when a tile is too small for the
 * full widget. Returned by the `useEssentials` of a {@link TinyMode}.
 *
 * @category Registering
 */
export interface TinyEssential {
  /** A few letters naming the figure, drawn with it: `ΔV`, `ALT`, `CREW`. */
  label: string;
  /**
   * The figure, drawn as ui-kit's `Unit` draws one. A whole Reading also draws whether it
   * is current; null or absent draws the null token.
   */
  value?: Value | Reading<Value> | null;
  /**
   * A short state word drawn in the figure's place and in its tone: `LOS`,
   * `ACTIVE`. The kit announces it politely whenever it changes, unless it is
   * `urgent`, and never announces a figure. A level glyph is still drawn beside it.
   */
  word?: string;
  /**
   * Whether the word is urgent now, so the kit interrupts to say it rather than
   * announcing it politely, once each time it becomes urgent or changes while
   * urgent. For a state that must interrupt, as `ABORT` does, and nothing softer.
   * Set it on every render, `false` while the word is ordinary: a screen
   * reader interrupts reliably only when the place it speaks from was already
   * on the page before the urgent word arrived.
   */
  urgent?: boolean;
  /** Decimal places, where the unit's own default says more than the figure means. */
  decimals?: number;
  /** Draws an explicit `+` before a figure that is zero or above, so an angle or a rate reads as signed and not as a magnitude. A negative figure carries its own minus. */
  signed?: boolean;
  /**
   * What the figure is where the Reading in `value` cannot say it, drawn with
   * the marks a full readout uses. `kind` is how current it is: `held` or
   * `modelled`, and a current reading when omitted. `elsewhere` says the figure
   * is of something other than the label names (a strength measured on
   * another route), which draws the mark hollow. A `value` that is itself a
   * held or modelled Reading keeps that kind, and `elsewhere` still applies.
   * `caption` says it in words: it is spoken after the figure and shown on
   * hover. Ignored beside a `word`.
   */
  mark?: TinyEssentialMark;
  /** How alarming the figure is. Defaults to `neutral`. */
  tone?: TinyEssentialTone;
  /**
   * A stepped level glyph drawn beside the figure, `lit` of `of` bars filled:
   * a signal strength. Null `lit` draws the glyph with nothing to judge by.
   */
  level?: { lit: number | null; of: number };
  /**
   * A gauge drawn with the hero figure, as a thin bar under it or as an arc
   * dial around it (`style`): where `value` sits on the scale from `min` to
   * `max`, over the scale's bands. A value past either
   * end pins to it, a held value dims its fill, and no value draws the bands
   * alone. Only the hero draws one; on a row it is ignored.
   */
  gauge?: TinyGauge;
  /**
   * Recent values of the figure, oldest to newest, drawn as a sparkline along
   * the bottom edge of the tile so the operator sees which way it has been
   * moving. Only the hero draws one; on a row it is ignored. Fewer than two
   * finite values draw nothing.
   */
  trend?: readonly number[];
  /**
   * A button drawn in the figure's place, for the one command the tile exists
   * to give. The widget builds it with the same hooks its body uses
   * (`useCommand`, `useActionInput`), so it and the serial binding behave at
   * every size. `value`, `word` and `level` are not drawn alongside it.
   */
  control?: TinyControl;
}

/**
 * The button a tiny essential carries, drawn by the kit as a toggle button, or
 * as a plain command button when `command` is not a toggle.
 * Useful for giving the operator the one command a small tile exists for. The
 * `control` of a {@link TinyEssential}.
 *
 * @category Registering
 */
export interface TinyControl {
  /** What the button says: `ON`, `OFF`. */
  label: string;
  /** Whether the thing it switches is on. Sets `aria-pressed` and the filled look. */
  active: boolean;
  /** Whether a press does nothing right now. */
  disabled?: boolean;
  /** The button's accessible name. */
  title: string;
  /** A tooltip saying more than the name, such as why the button is disabled. Defaults to `title`. */
  hint?: string;
  /**
   * Set when the state the button shows is the last reading received and not a
   * current one: the words that say so, spoken after the label and shown as
   * the button's tip, with the kit's held mark drawn on the button. The button
   * stays pressable and keeps its size.
   */
  held?: string;
  /** Called on a press. Give this or `command`. */
  onPress?: () => void;
  /**
   * The command a press sends. Give a command made with `toArgs` on a
   * `useCommand` handle, given `true` to switch on and `false` to switch off,
   * and the button is a toggle that shows the state in `active`. Give any other
   * command, made with `with` on a handle, and the button sends that one
   * command on every press, with `active` only filling it. Either way the
   * button shows what became of the press, as every control that sends a
   * command does. Give this or `onPress`.
   */
  // biome-ignore lint/suspicious/noExplicitAny: a command of any argument and reply types
  command?: ValueCommand<boolean, any, any> | AnyBoundCommand;
  /**
   * The command that sets the state on and the one that sets it off. Given,
   * the kit draws an "ON" and "OFF" paddle in place of the button, with the
   * side in `paddle.state` lit, and each side sends its own command. For a
   * state with a setting for each side; a one-shot command keeps `command` or
   * `onPress`. `active`, `command` and `onPress` are not used alongside it.
   */
  paddle?: TinyPaddle;
}

/**
 * The two commands of an on and off switch in a tiny tile, and the state it
 * shows. Useful for letting the operator set a state such as an action group
 * on or off from the smallest tile, seeing both settings. The `paddle` of a
 * {@link TinyControl}.
 *
 * Where one command serves several controls, the paddle reads only the presses
 * sent under the `label` of either of its commands, so no other control's
 * command may carry that label.
 *
 * @category Registering
 */
export interface TinyPaddle {
  /** The command the "ON" side sends, made with `with` on a `useCommand` handle. */
  on: AnyBoundCommand;
  /** The command the "OFF" side sends, made with `with` on the same handle. */
  off: AnyBoundCommand;
  /** The state as the vessel last reported it; null until it is read, which lights neither side and lets neither be pressed unless `pressableUnlit` is set. */
  state: boolean | null;
  /** Keeps both sides pressable while neither is lit, for a switch whose "OFF" side must always be reachable. Defaults to false. */
  pressableUnlit?: boolean;
}

/**
 * The scale a tiny essential's gauge draws its value on, as a thin bar or a
 * half-circle arc. Useful for showing the operator where a figure sits between
 * its limits. The `gauge` of a {@link TinyEssential}.
 *
 * @category Registering
 */
export interface TinyGauge {
  /**
   * How the scale is drawn: `bar`, a thin bar under the figure, or `arc`, a
   * half-circle dial with the figure under its hub, which takes the whole tile
   * and so suits a widget whose figure is the gauge. Defaults to `bar`.
   */
  style?: "bar" | "arc";
  /** The value at the empty end of the gauge. */
  min: Value;
  /** The value at the full end of the gauge, in the same unit as `min`. */
  max: Value;
  /** Stretches of the scale drawn in a tone of their own, in order, such as a band the value must stay out of. */
  bands?: readonly { from: Value; to: Value; tone: TinyEssentialTone }[];
}

/**
 * The severity words a tiny essential is coloured by: {@link Tone} without
 * `caution` and `offline`. Useful for colouring a figure at the tiny size. The
 * `tone` of a {@link TinyEssential}.
 *
 * @category Registering
 */
export type TinyEssentialTone = "neutral" | "go" | "warn" | "nogo" | "info";

/**
 * What a widget shows at the tiny size: a short heading over its essential
 * values, drawn by the kit in one standard form instead of the widget's body.
 * Useful for keeping a widget readable for the operator on a small tile. The
 * `tiny` of a {@link ComponentDefinition}.
 *
 * The widget's own component is not mounted while it is tiny, so a widget that
 * handles actions must bind them inside `useEssentials`, which runs in its
 * place: a {@link TinyEssential} `control` carries the button, and the hook
 * calls `useActionInput` itself so the serial binding survives the size.
 *
 * @category Registering
 */
export interface TinyMode<Config = Record<string, unknown>> {
  /** The heading at the tiny size, short enough for a two-column tile. */
  title: string;
  /**
   * A hook returning the essential values, most important first: the first is
   * drawn largest, and a tile too short for them all drops the rest from the
   * end. Called in place of the widget's component, with its props.
   */
  useEssentials: (props: ComponentProps<Config>) => readonly TinyEssential[];
  /**
   * Set by a widget that declares actions and calls `useActionInput` inside
   * `useEssentials`, so the handlers keep running at the tiny size. Registration
   * refuses a widget with actions and a tiny mode without it.
   */
  bindsActions?: boolean;
  /**
   * Keeps the widget's own component mounted at the tiny size, so the hook
   * state it holds (commands still in flight, for one) survives a resize in
   * either direction. The component then draws the tiny form itself, with
   * `TinyEssentials` from `@ksp-gonogo/ui-kit`, whenever `showsTiny` says so,
   * and `useEssentials` is not called.
   */
  staysMounted?: boolean;
  /**
   * Draws every essential as a row of equal weight, its label on the left and
   * its figure right-aligned in a column shared by every row, with no large
   * first figure. For a widget whose figures are peers, such as an attitude's
   * heading, pitch and roll. A tile too short for every row still drops the
   * rows from the end. Absent, the first essential is drawn largest.
   */
  equalRows?: boolean;
}

/**
 * What {@link registerComponent} takes: a widget and everything the dashboard
 * needs to know to place it.
 * Useful for making a widget available for the operator to place. Used by every
 * widget, built in or from an Uplink.
 *
 * @category Registering
 */
export interface ComponentDefinition<Config = Record<string, unknown>> {
  /** Unique across every package, and used exactly as written, so prefix it with your Uplink's name yourself (`foo-status`). */
  id: string;
  /** The widget's name in the widget picker and its panel heading. */
  name: string;
  /** What the widget shows, in a sentence or two, for the widget picker. */
  description: string;
  /** Free-form tags the widget picker filters by, such as `"telemetry"` or `"control"`. Any string is accepted, and widgets that share a tag are listed together. */
  tags: string[];
  /** The widget itself. */
  component: ComponentType<ComponentProps<Config>>;
  /** The widget's settings form, drawn in a dialog opened from the tile's gear icon. */
  configComponent?: ComponentType<ConfigComponentProps<Config>>;
  /** Opens the settings form as soon as the widget is added to the dashboard. */
  openConfigOnAdd?: boolean;
  /** The tile size, in grid units, when the widget is added. */
  defaultSize?: { w: number; h: number };
  /**
   * The smallest tile, in grid units, the widget's own body fits. A widget with
   * no tiny mode cannot be resized below it. One with a tiny mode shows the
   * tiny form in any tile narrower or shorter than it, and can be resized down
   * to the kit-wide `TINY_SIZE`, so it must be at least `TINY_SIZE` on both axes
   * and larger on one. Absent, the body fits from 1x1, or from 5x4 when a tiny mode is
   * declared.
   */
  minSize?: { w: number; h: number };
  /**
   * The largest tile, in grid units, the widget's body still makes use of. The
   * dashboard stops a resize at it and shrinks a saved tile that is larger.
   * Useful for a widget whose layout only stretches past a point, so the
   * operator cannot pull it into a thin strip. Absent, nothing limits how large
   * a tile may grow. It may not be smaller than `minSize` on either axis.
   */
  maxSize?: { w: number; h: number };
  /** What the widget draws at the tiny size. Absent, it draws its own body at every size. */
  tiny?: TinyMode<Config>;
  /** On a phone, whether the widget takes the whole width or half of it. Defaults to `"half"`. */
  mobileWidth?: "full" | "half";
  /** On a phone, the widget's height in pixels. Defaults to the height of its `defaultSize`. */
  mobileHeight?: number;
  /** The values the widget depends on, one dotted path per value, such as `"vessel.orbit.sma"`. An Uplink widget lists the Topics it reads in `channels` instead. */
  dataRequirements?: DataRequirement[];
  /**
   * Topics the widget needs. List every Topic the widget cannot work without: when
   * the Uplink that serves a listed Topic reports itself degraded or unavailable,
   * the dashboard draws that Uplink's reason in place of the widget. A Topic left
   * out is still read, so the widget works, but it keeps drawing through the
   * Uplink's fault with no notice. Listing one does not subscribe to it:
   * {@link useTelemetry} subscribes whether a Topic is listed or not.
   */
  channels?: readonly WidgetChannelId[];
  /**
   * Topics the widget reads but can do without. They are read exactly as
   * `channels` are; an unhealthy Uplink serving one never replaces the widget.
   */
  optionalChannels?: readonly WidgetChannelId[];
  /**
   * Families of Topics the widget needs whose ids are built at runtime, such as
   * `"trackingStation.vessel.<guid>.link"`. They are treated like `channels`: the
   * dashboard draws the serving Uplink's reason in place of the widget while
   * that Uplink is degraded or unavailable. The Uplink is found by the literal
   * prefix before the first placeholder, so a family that starts with a
   * placeholder is never matched to one. A family with no members yet is not a
   * failure. They do not count toward the widget's signal-loss badge, because
   * signal loss is a property of one craft and a family spans several.
   */
  channelFamilies?: readonly ChannelFamily[];
  /**
   * Families of Topics the widget reads but can do without, such as
   * `"vessel.partActions.<flightId>"`. They are read as `optionalChannels` are
   * and never replace the widget.
   */
  optionalChannelFamilies?: readonly ChannelFamily[];
  /**
   * Topics the widget reads that depend on how the tile is set up, such as the
   * series a graph plots, as concrete Topic ids. They count as optional
   * channels: a Topic the save has not unlocked replaces the widget with a lock
   * notice (see ui-kit's `LockScope`), the dashboard counts them when it decides
   * whether the widget has anything to show while no game is connected, they are
   * shown on the widget's signal-loss badge, and alarms can match them. An
   * unhealthy Uplink serving one never replaces the widget.
   */
  channelsFromConfig?: (config: Config) => readonly string[];
  /**
   * The Values or Topics the widget wants sent faster than one sample a second,
   * by rate tier, while it is open on any screen. A tier names how much the widget
   * needs the Value, never a rate: the mod sets what each tier is and sends a
   * Topic at the fastest tier any open widget asks for.
   */
  dataRates?: WidgetDataRates;
  /**
   * The same as {@link ComponentDefinition.dataRates} for Values that depend on
   * how the tile is set up, such as the series a graph plots. Combined with
   * `dataRates` when both are given.
   */
  dataRatesFromConfig?: (config: Config) => WidgetDataRates;
  /**
   * The commands the widget's controls can send. A command is a request that
   * changes the game or the dashboard, sent through {@link useCommand} (staging
   * a maneuver node, setting a warp rate, accepting a contract). List every one
   * a control of the widget can send, not only the ones a default tile shows.
   *
   * It is documentation: the widget's generated page lists these as what its
   * controls do. Nothing checks it at run time, so leaving a command out does
   * not stop the widget sending it, and listing one does not lock or replace
   * the widget the way a required channel does.
   */
  commands?: readonly CommandId[];
  /**
   * The fields the widget draws, when that is fewer than the Topics it lists
   * carry. Absent means it draws everything they carry. The app reads it to
   * tell which widget shows a figure; it changes nothing about what the widget
   * can read.
   */
  fields?: readonly WidgetFieldPath[];
  /** The settings a new instance starts with. */
  defaultConfig?: Partial<Config>;
  /** Actions an operator can bind to a key, button or axis. Handle them with {@link useActionInput}. */
  actions?: readonly ActionDefinition[];
  /** Lets a station send this widget to the main screen. */
  pushable?: boolean;
  /**
   * Whether the widget's tile on the desktop grid has an Expand button, which opens the widget in a dialog that fills the window. On unless set to `false`. The widget is the same instance in the tile and in the dialog, so its typed text, scroll position and selection carry over, and it is given the dialog's size as its `w` and `h`. Useful for giving an operator more room than a tile does; set `false` on a widget that shows one figure or is a single control, where more room adds nothing. Not shown on the phone and touch list dashboard.
   */
  expandable?: boolean;
  /**
   * Game states a widget declared it needs. The dashboard ignores it and gates
   * the widget on the Topics it reads.
   *
   * The app ignores it. It is accepted so that an Uplink built for 1.0 still compiles.
   */
  requires?: readonly ComponentRequirement[];
  /**
   * Reasons the widget stays open while the Topics it reads say there is no
   * active vessel. Absent, the dashboard then draws "No active vessel" in its
   * place.
   */
  heldOpenBy?: readonly ComponentHeldOpen[];
  /**
   * Set when the widget has nothing to draw until the vessel's link report
   * reaches this command centre. Until then the dashboard draws the awaiting
   * notice in its place. A widget that keeps drawing without the link leaves it
   * unset and shows the notice where its missing part goes. Pass `heading` when
   * the widget's own panel heading differs from its name, so the notice keeps it.
   */
  awaitsFirstSignal?: boolean | { heading: string };
  /**
   * Which seats the widget may be placed at. Absent, the dashboard works it out
   * from the widget's `channels`: a widget is available everywhere unless it
   * lists a Topic about something on the ground (`spaceCenter.*`, `career.*`,
   * `recovery.*`, and `commandCentre.*` other than `commandCentre.roster` and
   * `commandCentre.separation`, which a crew needs to address the ground), which
   * keeps it at the `"mission-control"` seat. A Topic in
   * any other Domain, including one an Uplink adds, is available aboard, at the
   * `"pilot"` seat. A Topic's Domain is the first segment of its id (`vessel`
   * in `vessel.orbit`); see [Domain and seat](/reference/concepts/domain-and-seat)
   * and {@link Seat}.
   *
   * Set it only to change that: `["mission-control"]` for a widget that should
   * stay off the pilot seat, `["pilot"]` for one that only makes sense aboard,
   * or both.
   */
  seats?: readonly Seat[];
  /**
   * The augment slots this widget draws, by full slot id, each declared in
   * {@link SlotRegistry}. A slot id nothing declares does not compile.
   */
  augmentSlots?: readonly SlotId[];
  /**
   * The contribution slots this widget draws, by full slot id. A slot id is
   * either an augment slot or a contribution slot, never both.
   */
  contributionSlots?: readonly ContributionSlotId[];
  /**
   * The id of a widget this one replaces. The dashboard shows this one in its
   * place. When two widgets replace the same one, the original stays until the
   * operator picks between them.
   */
  replaces?: string;
  /** The handle {@link defineUplinkClient} returned, naming the Uplink that registered this widget. */
  owner?: UplinkClientHandle;
}

/**
 * What {@link registerTheme} takes: a theme an app can mount with
 * `UiKitThemeProvider`, which writes its colours and type onto the kit's CSS
 * variables, so every widget under that provider follows it. Useful for
 * restyling every widget an app draws at once.
 *
 * A registered theme takes effect where an app mounts it. Registering one adds
 * no picker and selects nothing: the app decides which registered theme its
 * provider is given.
 *
 * @category Registering
 */
export interface ThemeDefinition {
  /** Unique across every package. */
  id: string;
  /** The theme's display name, for an app that lists the registered themes. */
  name: string;
  /** The theme's tokens: the colours and type the kit draws with. */
  theme: UiKitTheme;
}

/**
 * Every augment slot, keyed by slot id, mapped to the props the slot passes its
 * augments. An augment is a React component an Uplink binds to a slot with
 * `registerAugment`; the widget renders it in place.
 *
 * A widget that owns a slot declares it here by declaration merging, so an
 * augment of a misspelled slot does not typecheck. The two standard segments
 * every widget's panel carries, `<widget-id>.sections` and
 * `<widget-id>.actions`, are typed by ui-kit's `AugmentSegmentRegistry` for any
 * widget that does not list them here. Several widgets list them here as well
 * to give the slot props of its own, and those rows take precedence.
 *
 * @category Extensions
 */
// biome-ignore lint/suspicious/noEmptyInterface: declaration-merging seam
export interface SlotRegistry {}

/**
 * The id of an augment slot some widget declares. Useful for checking that a
 * widget's `augmentSlots` names a real slot. The values the `augments` field
 * of an {@link AugmentDefinition} may take.
 *
 * @category Extensions
 */
export type SlotId = keyof SlotRegistry;

/**
 * An open record when the id has been erased to `string`, which is what a
 * registry read holds: it fished the value out by a string key and knows
 * nothing about what was declared. `never` for an id that is named and that
 * nothing declares, so a typo describes no shape at all.
 */
type ErasedOrNever<Slot extends string> = string extends Slot
  ? Record<string, unknown>
  : never;

/**
 * The props a slot passes to each of its augments. `never` for a slot id no
 * widget declares, so an augment of a misspelled slot does not typecheck.
 * Useful for typing an augment's component. Taken by the `component` of an
 * {@link AugmentDefinition}.
 *
 * @category Extensions
 */
export type SlotProps<Slot extends string> = Slot extends keyof SlotRegistry
  ? SlotRegistry[Slot]
  : never;

/**
 * What each widget is focused on, keyed by widget id: the resource a picker
 * has selected, the body a map is showing. An augment of that widget reads it
 * with `useWidgetScope` from `@ksp-gonogo/ui-kit`, which is how an augment in
 * a slot that passes no props, such as the `<widget-id>.sections` slot every
 * widget's panel carries (see {@link SlotRegistry}), follows the widget.
 *
 * A widget publishes its scope with `WidgetScopeProvider` from
 * `@ksp-gonogo/ui-kit`, and declares its shape here by declaration merging,
 * in the widget's own package:
 *
 * ```ts
 * declare module "@ksp-gonogo/sitrep-sdk" {
 *   interface WidgetScopeRegistry {
 *     "my-widget": { selectedResource: string | undefined };
 *   }
 * }
 * ```
 *
 * @category Registering
 */
// biome-ignore lint/suspicious/noEmptyInterface: declaration-merging seam
export interface WidgetScopeRegistry {}

/**
 * The scope the widget `Widget` publishes, from {@link WidgetScopeRegistry}.
 * `never` for a widget id that publishes none, and an open record
 * (`Record<string, unknown>`) when `Widget` is a plain `string`. Useful for typing what an
 * augment reads from the widget it is drawn in.
 *
 * @category Registering
 */
export type WidgetScope<Widget extends string> =
  Widget extends keyof WidgetScopeRegistry
    ? WidgetScopeRegistry[Widget]
    : ErasedOrNever<Widget>;

/**
 * Every contribution slot, keyed by slot id, mapped to the entry its
 * contributions produce. A contribution is data an Uplink computes from Topics
 * with `registerContribution`; the widget owns how it is drawn.
 *
 * A contribution reads the Topics it names in its own `deps`, and any Topic
 * may be named there.
 *
 * An entry is drawn again when anything it carries changes. A `Reading` on an
 * entry counts as changed when its value, its state, its grade or its modelled
 * figure does; a newer sample with the same figures does not. A field named
 * `held` is the exception: it only marks the entry, so its value is never
 * compared, and a figure to draw belongs in a field of its own. An entry that
 * draws the instant a reading was taken carries that instant in a field of its
 * own too.
 *
 * @category Extensions
 */
// biome-ignore lint/suspicious/noEmptyInterface: declaration-merging seam
export interface ContributionRegistry {}

/**
 * The id of a contribution slot some widget declares. Useful for checking that
 * a widget's `contributionSlots` names a real slot.
 *
 * @category Extensions
 */
export type ContributionSlotId = keyof ContributionRegistry;

/**
 * One badge on a widget's panel header: the entry of the `badges` segment of
 * {@link ComponentSlotRegistry}, which is the slot `<widget id>.badges`. Useful
 * for showing the operator a short status beside a widget's title.
 *
 * @category Extensions
 */
export interface BadgeEntry {
  /**
   * Stable id, unique within the contributing Uplink, or among the widget's
   * own badges for one the widget passes itself. A contributed badge with the
   * id of one of the widget's own is dropped.
   */
  id: string;
  /** The badge's text. */
  label: string;
  /** How the badge reads. `neutral`, or no tone, is a decorative chip that takes no part in the panel's summary. */
  tone?: Tone;
  /**
   * The reading this badge's `label` and `tone` were derived from, or just its
   * grade. A grade only shows up here once the reading itself is `"held"`
   * (`Reading.grade` is unset on every other state), so a producer can pass its
   * whole reading unconditionally and only a held one changes anything.
   *
   * When the reading is held, the panel draws the grade's own word and tone in place of `label`
   * and `tone`, as it draws every held figure, so a verdict read from a Topic
   * that stopped arriving is never shown as though it were current.
   *
   * It only marks the entry: a figure to draw belongs in a field of its own.
   */
  held?: HeldGrade | Reading<unknown>;
}

/**
 * One labelled bar in a widget's meter list: the entry of the `meters`
 * segment of {@link ComponentSlotRegistry}, which is the slot
 * `<widget id>.meters`. The widget draws it with ui-kit's `Meter`. Useful for
 * showing the operator a level, such as a resource, under a widget's own rows.
 *
 * @category Extensions
 */
export interface MeterEntry {
  /** Stable id, unique within the contributing Uplink. */
  id: string;
  /** Short label above the bar; also the meter's accessible name. */
  label: string;
  /** The fill, as a `ratio` quantity or the whole {@link Reading} of one. */
  value: Value<"ratio"> | Reading<Value<"ratio">>;
  /** What state the fill shows. */
  tone?: Tone;
  /** Text on the right of the header; a percentage when absent. */
  valueLabel?: string;
  /**
   * Which row of the host widget this meter belongs beside, when the host
   * renders a list: a kerbal's name, a part id. Leave it out for a meter
   * about the whole widget, in a slot that draws those. A slot that draws
   * meters only beside rows, as `crew-status.meters` does, draws nothing for
   * an entry with no `row`.
   */
  row?: string;
}

/**
 * One cell of a widget's stat strip: a label, a figure, and at most one line
 * qualifying it. It is the entry of a slot a widget declares for itself, such
 * as `astronaut-complex.readouts`, rather than of a segment every widget has.
 * Useful for showing the operator an extra figure in a widget's header strip.
 *
 * @category Extensions
 */
export interface StatEntry {
  /** Stable id, unique within the contributing Uplink. */
  id: string;
  /** The heading over the figure; also the cell's accessible label. */
  label: string;
  /**
   * The figure, as a value carrying its own unit. The widget draws it through
   * `Unit`, scaled and labelled the same way as every other figure on the
   * screen, so a contributor never formats one.
   *
   * `null` draws the null token. Leave it out to draw {@link text} instead.
   * A whole `Reading` is drawn marked when it is held.
   */
  value?: Value | Reading<Value> | null;
  /**
   * The figure when it is not a quantity: an occupancy ("3 / 13"), a name, a
   * bare count of things that carry no unit. Ignored when {@link value} is
   * given, which is the one that gets unit rendering.
   */
  text?: string;
  /**
   * The reading {@link text} was drawn from, or just its grade. Only a held
   * reading changes anything, so it can be passed unconditionally; while it is
   * held the text is drawn with the held mark. A `value` carries its own
   * reading instead.
   *
   * It only marks the entry: a figure to draw belongs in a field of its own.
   */
  held?: HeldGrade | Reading<unknown>;
  /** One line under the figure, qualifying it: a rate, a horizon, a count it is drawn from. */
  detail?: string;
  /** What state the figure shows. */
  tone?: Tone;
}

/**
 * The contribution segments a reusable component draws, keyed by segment and
 * mapped to the entry type its contributions produce. The full slot id is
 * `${componentId}.${segment}`, for the widget the component is mounted in.
 * Useful for contributing a badge, meter or filter to any widget's panel. Read
 * by {@link ContributionEntry}.
 *
 * Of these contribution segments, only `badges` is on every widget. `filters`
 * and `meters` exist on a widget only where it renders the component that
 * draws them. A widget drawn in ui-kit's `Panel` also carries two augment
 * slots, `sections` and `actions`, which are not contribution segments and so
 * are not listed here.
 *
 * @category Extensions
 */
export interface ComponentSlotRegistry {
  /**
   * A pre-filled search term, drawn as a toggle by a widget that shows a
   * `FilterList`.
   */
  filters: string;
  /** A badge on the widget's panel header. Every widget carries the slot, and a contribution to it returns as many badges as it has to show. */
  badges: BadgeEntry;
  /**
   * One labelled bar, drawn by the widget as a `Meter`, optionally beside one
   * row of its list.
   */
  meters: MeterEntry;
}

/**
 * The name of a standard contribution segment, a key of
 * {@link ComponentSlotRegistry}. Useful for naming which standard part of a
 * widget's panel a contribution feeds. Read by {@link ContributionEntry}.
 *
 * @category Extensions
 */
export type ComponentSlotSegment = keyof ComponentSlotRegistry;

/** The trailing segment of a completed slot id: `"resource-ops.filters"` -> `"filters"`. */
type SegmentOf<Slot extends string> = Slot extends `${string}.${infer Rest}`
  ? Rest extends `${string}.${string}`
    ? SegmentOf<Rest>
    : Rest
  : never;

/**
 * The entry a contribution to a slot returns from `compute`: the entry the
 * widget declares for that slot, or for a slot every widget carries, such as
 * `badges`, that slot's entry. Useful for checking that a contribution returns
 * what the widget it feeds draws. Returned by the `compute` of a
 * {@link ContributionDefinition}.
 *
 * Read the type as three cases in turn. A slot id a widget declares in
 * `ContributionRegistry` gives the entry it declares there. Otherwise, a slot
 * id ending in a segment every widget carries (`<widget-id>.badges`) gives
 * that segment's entry from `ComponentSlotRegistry`. Any other named slot id
 * has no entry type, so a contribution to it does not compile; a slot typed as
 * a plain `string` gives an open record.
 *
 * @category Extensions
 */
export type ContributionEntry<Slot extends string> =
  Slot extends keyof ContributionRegistry
    ? ContributionRegistry[Slot] extends { entry: infer Entry }
      ? Entry
      : never
    : [SegmentOf<Slot>] extends [ComponentSlotSegment]
      ? [SegmentOf<Slot>] extends [never]
        ? ErasedOrNever<Slot>
        : ComponentSlotRegistry[SegmentOf<Slot>]
      : ErasedOrNever<Slot>;

/**
 * The Uplink client that contributed an entry, as {@link Contributed} carries
 * it. Every {@link UplinkClientHandle} is one. Useful for showing the operator
 * which Uplink an entry came from.
 *
 * @category Registering
 */
export interface UplinkClientIdentity {
  /** The Uplink's id, the one its plugin declares. */
  id: string;
  /** The Uplink's version. */
  version: string;
  /** The Uplink's name, as the app shows it. */
  name: string;
}

/**
 * One contributed entry as the widget drawing it receives it: the entry, with
 * the contribution and the Uplink it came from. Useful for keying and
 * crediting the entries a widget draws from several Uplinks.
 *
 * @category Extensions
 */
export type Contributed<Entry> = Entry & {
  /** The id of the contribution that returned the entry, prefixed with its Uplink's id. A stable key. */
  readonly contributionId: string;
  /** The Uplink that registered the contribution. */
  readonly owner?: UplinkClientIdentity;
};

/**
 * One entry of a contribution's `deps`: a Topic id, a setting of the game mod
 * an Uplink wraps from {@link modSettingDep}, or the handle
 * {@link UplinkClientHandle.registerProcessor} returned for a processor whose
 * result is a `Reading`. {@link DepTopics} says what `compute` receives for
 * each. Useful for stating which Topics, mod settings and processors an entry
 * is computed from. Listed in the `deps` of a {@link ContributionDefinition}.
 *
 * A processor is a calculation an Uplink registers once that turns Topics into
 * one derived value. A processor handle is accepted only when its result says
 * how current it is, which it does when one of its own deps is a
 * `{ reading: topicId }`: a bare result computed from Topics would reach the
 * contribution with nothing saying whether those Topics were held.
 *
 * @category Extensions
 */
export type ContributionDep =
  | TopicId
  | AnyModSettingDep
  | {
      /** The processor's id. */
      readonly id: string;
      readonly __resultType?: unknown;
      readonly __carriesCurrency?: true;
    };

/**
 * The settings of the game mod an Uplink wraps, keyed by Uplink id: the type a
 * contribution's {@link ModSettingDep} is checked against. The interface is
 * empty here on purpose; an Uplink adds its own entry by declaration merging,
 * naming each setting with the type its value parses to. Useful for reading a setting the operator changed in the
 * game's own settings:
 *
 * ```ts
 * declare module "@ksp-gonogo/sitrep-sdk" {
 *   interface ModSettingsRegistry {
 *     "myuplink": { readonly difficulty: number };
 *   }
 * }
 * ```
 *
 * A dep can then name only an Uplink and a setting listed here. An Uplink id
 * or a setting key nobody declared is a type error.
 *
 * @category Extensions
 */
// biome-ignore lint/suspicious/noEmptyInterface: declaration-merging seam
export interface ModSettingsRegistry {}

/**
 * A contribution's dependency on one setting of the game mod an Uplink wraps, built
 * with `modSettingDep`. `compute` receives it under `settings.<uplink>.<key>`,
 * as the type `ModSettingsRegistry` declares, or `undefined` until the mod has
 * listed the setting with a readable value. Useful for computing an entry from
 * a setting the operator chose in the game. Listed in the `deps` of a
 * {@link ContributionDefinition}.
 *
 * @category Extensions
 */
export interface ModSettingDep<
  Uplink extends keyof ModSettingsRegistry & string,
  Key extends keyof ModSettingsRegistry[Uplink] & string,
> {
  /** The Uplink, by its id, and the key of the wrapped mod's setting to read, as `ModSettingsRegistry` declares them. */
  readonly modSetting: { readonly uplink: Uplink; readonly key: Key };
}

/**
 * Every `ModSettingDep` the registry allows: one member per declared Uplink and
 * setting pair, so an undeclared name matches none of them. `never` while no
 * Uplink has declared a setting.
 */
export type AnyModSettingDep = {
  [Uplink in keyof ModSettingsRegistry & string]: {
    [Key in keyof ModSettingsRegistry[Uplink] & string]: ModSettingDep<
      Uplink,
      Key
    >;
  }[keyof ModSettingsRegistry[Uplink] & string];
}[keyof ModSettingsRegistry & string];

/**
 * The key the aggregation writes one dep's value under: a Topic id under
 * itself, a Processor under its owner-stamped id.
 */
type DepKey<Dependency> = Dependency extends string
  ? Dependency
  : Dependency extends {
        readonly modSetting: {
          readonly uplink: infer Uplink extends string;
          readonly key: infer Key extends string;
        };
      }
    ? `settings.${Uplink}.${Key}`
    : Dependency extends { readonly id: infer ProcessorId extends string }
      ? /*
         * A processor whose id is still the unnarrowed `string` contributes NO
         * key. It would otherwise contribute a string index signature, which
         * reopens every key on the record: one loosely-typed dep would make an
         * undeclared topic readable again for that whole contribution. A handle
         * from `defineProcessor`/`registerProcessor` always carries its stamped
         * id; one from `defineProcessorContract` only does when the caller
         * names it.
         */
        string extends ProcessorId
        ? never
        : ProcessorId
      : never;

/**
 * The value that arrives under that key.
 *
 * A Topic arrives as its reading, so a contribution can tell a current
 * value from a held one and draw each as what it is. `"pending"` is no point
 * yet, `"absent"` is the mod saying there is nothing to describe, and only
 * `"observed"` and `"held"` carry a value, reached through `value` once the
 * state says there is one. The reading carries no forward model (`reckoning`
 * is always `{ status: "none" }`) and no per-field readings; a contribution
 * that wants a modelled figure depends on a processor with a `{ reading }`
 * dep, which is handed the whole reading.
 *
 * A processor dep tracks the evaluator exactly: a processor whose own
 * deps include a reading returns a `Reading`, dated by those inputs, and that
 * is the value a contribution is handed.
 */
type DepValue<Dependency> = Dependency extends string
  ? TopicCurrency<
      TopicPayload<Dependency & TopicId>,
      { readonly status: "none" }
    >
  : Dependency extends ModSettingDep<infer Uplink, infer Key>
    ? ModSettingsRegistry[Uplink][Key] | undefined
    : Dependency extends {
          readonly id: string;
          readonly __resultType?: infer Result;
        }
      ? Reading<Result> | undefined
      : never;

/**
 * The argument a contribution's `compute` receives: the reading of each Topic
 * named in its `deps`, keyed by the Topic's id and typed by its payload. A
 * Topic not named in `deps` cannot be read.
 *
 * A reading is `"pending"` until the Topic's first sample arrives, and
 * `"absent"` while the mod reports that it has nothing to describe. When
 * samples stop it turns `"held"`, keeping the last value with the instant it
 * was observed, so a value drawn from it can be marked as held. Useful for
 * telling the operator when an entry is drawn from stale data. Passed to the
 * `compute` of a {@link ContributionDefinition}.
 *
 * @category Extensions
 */
export type DepTopics<Deps extends readonly ContributionDep[]> = {
  readonly [Dependency in Deps[number] as DepKey<Dependency>]: DepValue<Dependency>;
};

/**
 * What an Uplink client handle's `registerContribution` takes: a function
 * that turns Topics into entries for another widget's slot. The widget draws
 * the entries itself. Useful for adding your Uplink's figures to a widget the
 * operator already uses. Passed to the `registerContribution` of the handle
 * {@link defineUplinkClient} returns.
 *
 * `Slot` is inferred from `contributes` and `Deps` from `deps`, so `compute` is
 * checked against both.
 *
 * @remarks
 * - `compute` receives one object holding the reading of every Topic named in
 *   `deps` by any contribution to the slot, all read at the same instant: the
 *   instant the dashboard is showing, so under signal delay they lag as every
 *   widget does. The same object is passed to every contribution to the slot.
 * - A reading is `"pending"` until its Topic's first sample arrives, and
 *   `"absent"` while the mod reports that it has nothing to describe. When
 *   samples stop or the connection drops it turns `"held"`: the last value, with when
 *   it was observed and why it stopped. An entry drawn from a held value must
 *   say so, through the entry's own reading or `held` field, so the widget
 *   draws it as held rather than as current.
 * - The Topics are read at most once per animation frame. A reading stays the
 *   same object until a new sample of it is shown or its state changes, and a
 *   Topic the mod publishes gives a new reading for every sample, even one
 *   identical to the last. When several samples arrive within one frame, `compute` sees only
 *   the latest.
 * - `compute` runs when the widget mounts, and again whenever a value in the
 *   object changes, including a Topic that only another contribution to the
 *   slot named, whenever the slot's contributions change, and whenever a
 *   `requires` Domain comes or goes. Nothing is memoised: it can run again
 *   with the same values, and it runs separately for each widget on the
 *   dashboard that carries the slot.
 * - `compute` runs synchronously, in a React effect after the render that read
 *   the new values, and the widget draws the entries on its next render. A
 *   promise returned in place of the entries is reported as an error.
 * - A `compute` that throws is logged and skipped for that run. The slot's
 *   other contributions still draw.
 * - The widget redraws only when the slot's entries change. Each entry is
 *   compared field by field with the one before it, so returning equal entries
 *   causes no redraw, while a field holding a new object, such as a fresh
 *   `value(...)`, counts as a change.
 * - Only the highest `priority` band registered to the slot runs. A
 *   contribution whose `requires` Domain is not present draws nothing, but
 *   still holds its band, so lower bands stay hidden.
 *
 * @category Extensions
 */
export interface ContributionDefinition<
  Slot extends string = string,
  Deps extends readonly ContributionDep[] = readonly ContributionDep[],
> {
  /** Stable id, unique within the Uplink. The handle prefixes it with the Uplink's own id. */
  id: string;
  /** The slot to fill, such as `"crew-status.meters"`. */
  contributes: Slot;
  /**
   * The Topics this contribution reads. Naming a Topic here is what subscribes
   * to it, and `compute` receives each one's reading, typed by its payload; a
   * Topic left out cannot be read.
   */
  deps?: Deps;
  /**
   * Returns this contribution's entries for the slot, or `null` for none. It
   * must return them directly, not through a promise, and it runs again
   * whenever a Topic the slot reads changes.
   *
   * A reading that is not `"observed"` or `"held"` has no value to draw, so
   * return no entries for it rather than a zero, an empty count or a nominal
   * state. A held value is drawn as held, never as current.
   */
  compute: (
    topics: DepTopics<Deps>,
  ) => readonly ContributionEntry<Slot>[] | null | undefined;
  /**
   * A Domain id. `compute` runs only while that Domain is present; while it is
   * not, the contribution draws nothing. A Domain is present from the first
   * value its `<domain>.available` Topic delivers, so naming `"example"` here
   * needs a plugin that declares and publishes `example.available`. Leave it
   * out when `deps` already says everything: with no value for a dep, `compute`
   * is handed none and can return nothing.
   */
  requires?: string;
  /**
   * Which band this contribution belongs to. Only the highest band present in
   * a slot renders, and every contribution in it renders, in registration
   * order. A widget filling its own slot sits at 0, so a contribution at the
   * default replaces the widget's own entries rather than appearing beside
   * them. Set `0` to add to what the widget draws rather than replace it.
   *
   * @defaultValue `1`
   */
  priority?: number;
  /**
   * Room this contribution asks of its host widget. Counted only while it
   * renders: in the highest `priority` band of a slot the widget declares or
   * carries, with its `requires` Domain present.
   */
  sizeDelta?: SizeDelta;
  /** Per-instance settings this contribution adds to the host widget's settings panel, stored under its `id`. */
  settings?: readonly AugmentSettingField[];
  /** Stamped by `defineUplinkClient(...).registerContribution`, never set by hand. */
  owner?: UplinkClientHandle;
}

/**
 * Any contribution, whatever slot it fills, as {@link getContributionsForSlot}
 * returns it. Useful for checking in a test what an Uplink contributed. Its
 * `compute` takes an open record, since the slot and `deps` it was written
 * against are not known here. Write a contribution as a
 * {@link ContributionDefinition}.
 *
 * @category Extensions
 */
export type AnyContribution = Omit<
  ContributionDefinition<string, readonly ContributionDep[]>,
  "compute"
> & {
  /** The contribution's compute function, with its Topics erased to a plain record. */
  compute: (
    topics: Record<string, unknown>,
  ) => readonly Record<string, unknown>[] | null | undefined;
};

/**
 * One setting an augment or contribution adds to its host widget's settings.
 * Useful for letting the operator switch an Uplink's addition to a widget on or
 * off, or tune it. Listed in the `settings` of an {@link AugmentDefinition} or a
 * {@link ContributionDefinition}.
 *
 * @category Extensions
 */
export interface AugmentSettingField {
  /** The setting's key, unique within the augment or contribution. */
  key: string;
  /** {@link SettingKind.Bool} draws a toggle, {@link SettingKind.Text} a text field and {@link SettingKind.Number} a number field. */
  type: SettingKind;
  /** What the operator reads beside the control. Defaults to the setting's key. */
  label?: string;
  /** The value before the operator sets one, and again after they clear a number field. */
  default?: boolean | string | number;
}

/**
 * One augment's or contribution's settings, as the host widget's settings
 * panel lists them. Each value is stored under `<namespace>.<key>` in the
 * widget instance's settings, so two contributors' settings with the same key
 * never collide. An Uplink that is not installed adds none. Useful for showing
 * the operator every setting that Uplinks add to one widget. Returned by
 * {@link getCoverageSourceSettings} for the map.
 *
 * @category Extensions
 */
export interface NamespacedAugmentSettings {
  /** The id of the augment or contribution the settings belong to. */
  augmentId: string;
  /** The key its values are stored under: its id. */
  namespace: string;
  /** The settings, in the order the panel draws them. */
  fields: readonly AugmentSettingField[];
}

/**
 * Room an extension asks of the widget that hosts it, in grid units: how many
 * more columns and rows the host needs, over its own, for the extension's
 * content to fit. Useful for keeping a widget large enough to show what an
 * Uplink adds to it. The `sizeDelta` of an {@link AugmentDefinition} or a
 * {@link ContributionDefinition}.
 *
 * Whole numbers of zero or more. An extension asks for room and never gives it
 * back, so there is no negative form, and nothing here is a maximum: no widget
 * has an upper size. The requests of every extension that actually renders in
 * a widget are summed, and the total is added to the widget's `defaultSize`
 * and `minSize`. When a widget has a tiny mode (the compact form it draws at
 * {@link TINY_SIZE}, showing only its essentials), its tiny size does not
 * move, but the tile size at which it stops showing the tiny form does. A tile already on
 * the dashboard never shrinks by itself when an extension leaves.
 *
 * @category Extensions
 */
export interface SizeDelta {
  /** Extra columns. */
  w?: number;
  /** Extra rows. */
  h?: number;
}

/**
 * One alternative flight of the craft in a plan, with the share of the
 * likelihood it stands for. Part of {@link SlotPlan}.
 *
 * @category Extensions
 */
export interface PlanFlightRun {
  /** The share of the likelihood the run stands for, where the runs of a plan add up to 1. */
  weight: number;
  /** Each switchable device of the craft as this run has it. Absent where no model declares a device. */
  devices?: readonly PlanDevice[];
  /** The stretch of the plan each of its steps covers in this run, in step order. A run that never reaches a step has no stretch for it, and one that ends inside a step has a stretch to its end. An empty list is a run that meets none. Absent where the run's steps are not known, which is not the same. */
  steps?: readonly PlanStepSpan[];
  /** Where the craft is along the run, in time order: the moment in UT seconds, latitude and longitude in degrees, and height above the body's datum in metres. */
  samples: readonly {
    ut: number;
    latitude: number;
    longitude: number;
    altitude: number;
  }[];
}

/**
 * One stretch a device is on in a predicted flight. Part of {@link PlanDevice}.
 *
 * @category Extensions
 */
export interface PlanDeviceOn {
  /** The game time the device switches on, in seconds. */
  fromUt: number;
  /** The game time the device switches off, or the run ends, in seconds. */
  toUt: number;
}

/**
 * A device of the craft as a predicted flight has it. Useful for claiming
 * what a device does only over the stretches it is on, such as a scanner's
 * coverage. A run's `devices` list each device with a model, whichever Uplink
 * declares it.
 *
 * @category Extensions
 */
export interface PlanDevice {
  /** The device's shared id, such as `"device:<partId>:<Module>:0"`. */
  id: string;
  /** The device's name as the part names it. */
  label: string;
  /** The stretches it is on, in order. Empty for a device that is never on, and none after `unknownFromUt`. */
  on: readonly PlanDeviceOn[];
  /** The game time from which the device's state is not known, in seconds. Absent while it is known to the end of the run. A device not known is neither on nor off. */
  unknownFromUt?: number;
}

/**
 * Where a body's star is straight overhead at a moment, in degrees. Part of
 * {@link SlotPlan}.
 *
 * @category Extensions
 */
export interface PlanSubsolarPoint {
  /** The latitude of the point, in degrees north of the equator. */
  latitude: number;
  /** The longitude of the point, in degrees east of the body's prime meridian. */
  longitude: number;
}

/**
 * The stretch of a plan one of its steps covers: from the moment the step
 * before it was met (the plan's start for the first) to the moment it was met,
 * or to the end of the plan for a step the plan's flight was still in. Part of
 * {@link SlotPlan}.
 *
 * @category Extensions
 */
export interface PlanStepSpan {
  /** The step's id in the plan. */
  id: string;
  /** The step's kind, such as `"<uplink>.scan-altimetry-low"`. */
  kind: string;
  /** The game time the step begins, in seconds. */
  fromUt: number;
  /** The game time the step ends, in seconds. */
  toUt: number;
  /** True where the flight could not state when the step was met, so its stretch is a best reading and not a fact. Absent where it is stated. */
  unknown?: boolean;
}

/**
 * What a plan predicts, handed to an augment's `planning` component.
 * Useful for drawing the flight the plan predicts: where each run of it
 * goes, and where the sun stands over the body along it.
 *
 * @category Extensions
 */
export interface SlotPlan {
  /** The plan's alternative flights of the craft, each with its weight. Empty while the plan has none. */
  runs: readonly PlanFlightRun[];
  /** Where the star is straight overhead on the body the craft is about at a moment in the plan, or `undefined` for a moment the plan does not cover or when it states none. */
  subsolarAt: (ut: number) => PlanSubsolarPoint | undefined;
  /** The stretch of the plan each of its steps covers, in step order. Empty where the plan states none. */
  steps?: readonly PlanStepSpan[];
}

/**
 * The props of an augment's `planning` component: the slot's usual
 * {@link SlotProps} and the plan.
 *
 * @category Extensions
 */
export type PlanningSlotProps<Slot extends string> = SlotProps<Slot> & {
  /** The plan the slot's widget draws, with what the prediction shows of its flights. */
  plan: SlotPlan;
};

/**
 * An Uplink's component, the slot id it draws in, the Domain it needs and the
 * Topics it reads, registered so a widget renders the component inside one of
 * its slots. Useful for showing the operator information from your Uplink
 * inside a widget you do not own. Passed to {@link registerAugment}.
 *
 * `Slot` is inferred from `augments`, so `component` is checked against the props
 * that slot passes.
 *
 * @remarks
 * - The widget renders the component as an ordinary child wherever it places
 *   the slot: once for a slot on the whole widget, once per row for a slot on
 *   each row.
 * - The component receives the slot's props and nothing else. A slot with no
 *   props passes none, and no telemetry is passed in: the component reads the
 *   Topics it needs with `useTelemetry`, exactly as a widget does.
 * - It renders every time the widget renders that part of itself, whether or
 *   not its props changed, because the widget does not memoise it. The props
 *   object is new on every render, and the values in it are the widget's own.
 * - Its state lasts as long as the widget keeps the slot mounted and the
 *   augment stays registered and present. Registering a different component
 *   under the same `id` replaces it, and the new one starts with fresh state.
 * - While its `requires` [Domain](/guide/concepts#domains-and-seats) is not present it is not mounted at all, so
 *   its state is lost, and it mounts afresh when the Domain returns. A Domain
 *   is present from the first value its `<domain>.available` Topic delivers,
 *   and stays present while that value is held.
 * - If it throws while rendering, the whole widget shows its error message
 *   with a retry, as it does for an error of its own.
 *
 * @category Extensions
 *
 * @concept Augment, contribution and slot
 * A slot is a named place a widget opens to other Uplinks,
 * `<componentId>.<segment>`, such as `"crew-status.badges"`. A widget lists the
 * slots it draws in {@link ComponentDefinition.augmentSlots} and
 * {@link ComponentDefinition.contributionSlots}, and every widget drawn in a
 * Panel carries a sections, an actions and a badges slot without declaring
 * them. An Uplink fills a slot in one of two ways, and the two are not
 * interchangeable:
 *
 * - an augment draws: it is a component, registered with
 *   {@link registerAugment} as an {@link AugmentDefinition}, that the widget
 *   renders as a child where it places the slot. It receives the slot's props
 *   ({@link SlotProps}) and reads any Topic it needs with {@link useTelemetry},
 *   as a widget does
 * - a contribution hands over data and never draws: it is a
 *   {@link ContributionDefinition} whose `compute` receives the readings of the
 *   Topics it names in `deps` and returns entries, which the widget draws in
 *   its own style. An entry drawn from a held reading carries that reading, so
 *   the widget draws it as held. Only the highest priority band registered to a
 *   slot runs
 *
 * Both may name a Domain in `requires` and then appear only while that Domain
 * is present. {@link SlotRegistry} and {@link ContributionSlotId} type the slot
 * ids, so a misspelled slot does not compile.
 */
export interface AugmentDefinition<Slot extends string = string> {
  /** Stable id, unique across every Uplink. Registering the same id again replaces the earlier augment. */
  id: string;
  /** The slot to render in, such as `"crew-status.avatar"`. */
  augments: Slot;
  /**
   * The component the widget renders in the slot. It receives the slot's
   * props, {@link SlotProps}, and reads any Topic it needs itself.
   */
  component: ComponentType<SlotProps<Slot>>;
  /**
   * The component the widget renders in the slot in place of `component` while
   * the screen is in planning mode, given the slot's usual props and the plan
   * as {@link PlanningSlotProps}. Useful for an augment that has something to
   * show about the flight the plan predicts, such as the ground a scanner
   * would cover, and draws its live content with it so both sit under one
   * layer. Absent, `component` is rendered in planning mode as in any other.
   *
   * `component` and `planning` are different components, so the host unmounts
   * one and mounts the other when the screen enters or leaves planning mode.
   * State held in either, such as React state or a ref, is lost at the swap and
   * starts again in the other, so keep what must carry across in a store or in
   * a Topic read.
   */
  planning?: ComponentType<PlanningSlotProps<Slot>>;
  /** The Topics the component reads, listed on the Uplink's generated page. */
  channels?: readonly TopicId[];
  /**
   * A caption for this augment, for a host that shows one beside the slot
   * rather than around it, such as a tab strip built from whatever is bound.
   * Unused by a slot whose host draws its own fixed chrome around the
   * component; read the slot's own doc comment on `SlotRegistry` to see
   * whether it does.
   */
  label?: string;
  /**
   * A Domain id. The augment renders only while the host reports that Domain
   * present, so it stays hidden while its mod is not running. A Domain is
   * present from the first value its `<domain>.available` Topic delivers, so
   * naming `"example"` here needs a plugin that declares and publishes
   * `example.available`. An augment whose Uplink publishes no such Topic
   * leaves this out and returns nothing until its own Topic has a value.
   */
  requires?: string;
  /**
   * Order among the augments in one slot, lowest first; ties render in
   * registration order. Every augment in a slot renders: unlike a
   * contribution's `priority`, this only orders them.
   *
   * @defaultValue `0`
   */
  priority?: number;
  /**
   * Room this augment asks of its host widget. Counted only while it renders:
   * bound to a slot the widget declares, with its `requires` Domain present.
   */
  sizeDelta?: SizeDelta;
  /** Per-instance settings this augment adds to the host widget's settings panel, stored under its `id`. */
  settings?: readonly AugmentSettingField[];
  /**
   * While this augment is registered, the widget draws none of its own
   * content for the slot, so the augment replaces it rather than adding to it.
   */
  suppressesVanillaBase?: boolean;
  /** The handle `defineUplinkClient` returned, naming the Uplink that registered this augment. */
  owner?: UplinkClientHandle;
}

export type {
  UplinkClientConfig,
  UplinkClientHandle,
} from "../spine/uplink-clients";

/**
 * What {@link registerCoverageSource} takes: one layer of map coverage, such as
 * a scanner's. The source writes its coverage into the
 * {@link CoverageMaskCache} under its own `id` as the layer id, and the map
 * reveals each cell as far as the most revealing source allows.
 * Useful for revealing the map as a scanner covers it.
 *
 * @category Maps and coverage
 */
export interface CoverageSourceDefinition {
  /** Unique across every source. Also the layer id the source's masks are stored under. */
  id: string;
  /** A readable name for the source, for your own code: the map does not draw it. */
  label?: string;
  /** How fully a covered cell is revealed, from 0 to 255. Defaults to 255, fully. */
  weight?: number;
  /** Settings the source adds to the map's settings panel. A boolean `show` set to `false` hides the source's coverage. */
  settings?: readonly AugmentSettingField[];
}

/**
 * One button on a {@link MapPoi}'s card. Useful for giving the operator a
 * command to run from a point on the map. Listed in the `actions` of a
 * {@link MapPoi}.
 *
 * @category Maps and coverage
 */
export interface MapPoiAction {
  /** Unique within the point. */
  id: string;
  /** The button's text. */
  label: string;
  /**
   * The command the button sends, made with `with` on a `useCommand` handle.
   * The button shows what became of it, as every control that sends a command does.
   */
  command: AnyBoundCommand;
  /** Why the button cannot be pressed now, shown as its tip while it is dimmed. */
  unavailable?: string;
}

/**
 * One point of interest a {@link MapPoiProviderDefinition} puts on the map.
 * Useful for showing the operator where something is on a body, such as a
 * landing site.
 *
 * @category Maps and coverage
 */
export interface MapPoi {
  /** Unique among the provider's points. */
  id: string;
  /** The body the point is on. A body's id is its name, such as `"Kerbin"`, here and everywhere a body id appears. */
  bodyId: string;
  /** Latitude, in degrees. */
  lat: number;
  /** Longitude, in degrees. */
  lon: number;
  /** What the point is. The map has its own marker for `"ksc"`, `"launchSite"`, `"anomaly"` and `"contractTarget"`; any other kind gets a plain one. */
  kind: string;
  /** The point's name, on its marker and card. */
  label: string;
  /** One more line on the point's card. */
  detail?: string;
  /**
   * For a `"contractTarget"`, whether the contract is `"active"` (accepted) or
   * `"available"` (offered, not yet accepted). `"info"` marks a target of a
   * contract that is neither, such as one the map lists only so the operator
   * can see where it is; it is drawn the same as `"available"`. Ignored for
   * every other kind.
   */
  status?: "active" | "available" | "info";
  /** Extra details, each shown on the point's card as a row of key and value. */
  meta?: Record<string, unknown>;
  /** Buttons on the point's card. */
  actions?: readonly MapPoiAction[];
}

/**
 * What a point-of-interest provider is told about the map asking for points.
 * Useful for choosing which points to return for the body the operator is
 * viewing. Passed to a {@link UseMapPois} hook.
 *
 * @category Maps and coverage
 */
export interface MapPoiProviderContext {
  /** The id (its name, such as `"Kerbin"`) of the body the map is showing, or `undefined` before one is chosen. */
  bodyId: string | undefined;
}

/**
 * A point-of-interest provider's hook, called on every render of the map. It
 * may use other hooks. Useful for putting an Uplink's markers on the map the
 * operator is viewing. The `usePois` of a {@link MapPoiProviderDefinition}.
 *
 * @category Maps and coverage
 */
export type UseMapPois = (
  ctx: MapPoiProviderContext,
) => readonly MapPoi[] | null | undefined;

/**
 * What {@link registerMapPoiProvider} takes: a source of points of interest for
 * the body the map shows. The map draws, labels and offers the actions of
 * every provider's points the same way. Useful for adding markers to the
 * operator's map from an Uplink.
 *
 * @category Maps and coverage
 */
export interface MapPoiProviderDefinition {
  /** `<uplinkId>:<name>`, such as `"example-uplink:anomalies"`. */
  id: string;
  /** A Domain id. The provider's points show only while that Domain is present. */
  requires?: string;
  /** The hook that returns the points. */
  usePois: UseMapPois;
}

/**
 * How a body's surface texture maps latitude and longitude to pixels. It is
 * the `map` field of a {@link BodyDefinition}. Useful for placing a latitude
 * and longitude on the body's map picture.
 *
 * @category Maps and coverage
 */
export interface BodyMapConfig {
  /** The projection: always equirectangular, longitude across and latitude down. */
  type: "equirectangular";
  /** Pixel width of the source texture image. */
  width: number;
  /** Pixel height of the source texture image. */
  height: number;
}

/**
 * An atmosphere as pressure falling exponentially with height, from a surface
 * pressure and a scale height. KSP's real atmospheres are not quite
 * exponential, so use it to draw a pressure curve or compare atmospheres, not
 * to compute flight. Useful for showing the operator a pressure curve. The
 * `atmosphere` of a {@link BodyDefinition}.
 *
 * @category Solar system and fleet
 */
export interface AtmosphereModel {
  /** Surface pressure in pascals. */
  surfacePressure: number;
  /** Scale height (e-folding altitude) in metres. */
  scaleHeight: number;
}

/**
 * A celestial body for maps and diagrams: its size, look and imaging limits.
 * Register one with {@link registerBody}; a planet pack registers its own to
 * replace stock ones. Useful for showing the operator a body on a map or
 * diagram. Returned by {@link getBody}.
 *
 * @category Solar system and fleet
 */
export interface BodyDefinition {
  /** Unique identifier, matching the body name the telemetry stream reports. */
  id: string;
  /** Human-readable display name. */
  name: string;
  /** Mean radius in metres. */
  radius: number;
  /** Standard gravitational parameter (GM) in m³/s². */
  gm?: number;
  /** Ignored: the mod supplies each body's surface map. Accepted so that an Uplink built for 1.0 still compiles. */
  texture?: string;
  /** Display colour (CSS colour string) a body is drawn in where the mod supplies no surface map for it. */
  color?: string;
  /** Longitude correction in degrees added to a reported longitude before mapping. */
  longitudeOffset?: number;
  /** Latitude correction in degrees added to a reported latitude before mapping. */
  latitudeOffset?: number;
  /** ID of the parent body (e.g. "Kerbin" for "Mun"). Absent for the star. */
  parent?: string;
  /** Radius of the sphere of influence in metres (KSP `a·(m/M)^0.4`). */
  soi?: number;
  /** Texture map metadata, required for accurate lat/lon → pixel mapping. */
  map?: BodyMapConfig;
  /** Whether the body has an atmosphere. */
  hasAtmosphere: boolean;
  /** How high the atmosphere reaches, metres above sea level. */
  maxAtmosphere: number;
  /** Optional atmosphere model. Only meaningful when `hasAtmosphere` is true. */
  atmosphere?: AtmosphereModel;
  /**
   * Representative sky/haze colour, for tinting an atmospheric readout. Only
   * meaningful when `hasAtmosphere` is true; leave unset for airless bodies so
   * consumers fall back to a neutral default.
   */
  atmosphereColor?: string;
  /**
   * The colour of the body's open liquid, its seas, for a body that has them:
   * a CSS colour string. A plot of a sea shades it in this colour, at its
   * theme's own brightness. Leave unset for a body with no seas, or to have
   * them drawn in the theme's water colour.
   */
  liquidColor?: string;
  /** Sidereal rotation period in seconds. */
  rotationPeriod?: number;
  /** Minimum altitude (metres ASL) at which satellite imaging produces usable data. */
  imagingMinAlt?: number;
  /** Ideal imaging altitude (metres ASL). Quality reaches 1 here. */
  imagingIdealAlt?: number;
  /** Maximum imaging altitude (metres ASL). Above this, quality is zero. */
  imagingMaxAlt?: number;
  /** Camera half-angle (degrees): the cone half-angle used when projecting the imaging footprint. */
  cameraFovDeg?: number;
  /** Optional circular region revealed from the start. */
  initialReveal?: {
    lat: number;
    lon: number;
    /** Disc radius in metres (surface-measured, not angular). */
    radiusMetres: number;
  };
}

//
// Same leaf constraint again: `BodyMask` was owned by `@ksp-gonogo/data`, which
// the sdk cannot depend on either (data itself depends on core, which depends on
// the sdk, naming data here would form the same turbo `^build` cycle). Mirrored
// here for that reason, and the cache itself has since moved to
// `./coverage/CoverageMaskCache.ts` beside it.

/**
 * One body's coverage mask for one layer: a grid of alpha bytes over the body's
 * map. Useful for showing the operator which ground a scanner has covered.
 * Returned by the `acquire` and `get` methods of the coverage mask cache handle.
 *
 * @category Maps and coverage
 */
export interface BodyMask {
  /** The body the mask covers. */
  readonly bodyId: string;
  /** The coverage layer, a coverage source's id. */
  readonly layerId: string;
  /** Cells across, spanning 360 degrees of longitude. */
  readonly width: number;
  /** Cells down, spanning 180 degrees of latitude. */
  readonly height: number;
  /** One byte per cell, row by row: 0 is hidden and 255 fully revealed. Write into it, then call `markDirty`. */
  data: Uint8Array;
}

/**
 * The methods of the {@link CoverageMaskCache} an author calls, as
 * {@link useCoverageMaskCache} returns it. Useful for writing a scanner's
 * coverage of a body so the map can reveal it.
 *
 * @category Maps and coverage
 */
export interface CoverageMaskCacheHandle {
  /** The mask for a body and layer, created with every cell hidden on first use. */
  acquire(bodyId: string, layerId: string): BodyMask;
  /** The mask for a body and layer, or `undefined` if it has not been created. */
  get(bodyId: string, layerId: string): BodyMask | undefined;
  /** Tells the mask's listeners its bytes changed. Call it after writing into `data`. */
  markDirty(bodyId: string, layerId: string): void;
  /** Calls `listener` whenever the mask changes. Returns the function that stops it. */
  onChange(
    bodyId: string,
    layerId: string,
    listener: (mask: BodyMask) => void,
  ): () => void;
  /** Hides every cell of the mask and tells its listeners. */
  clear(bodyId: string, layerId: string): void;
}

//
// core owns `DataSource`/`DataSourceStatus`/`ConfigField`/`DataKey`
// (packages/core/src/types.ts) but the sdk cannot name it as a workspace
// dependency, so the shape is mirrored here and kept honest by
// `packages/core/src/sdk-facade.conformance.test-d.ts`.
//
// `GonogoHost` deliberately carries NO `registerDataSource`/`getDataSource`
// author SPI. An Uplink needing either reaches for its own non-SPI substitute
// instead: a singleton-handle registration, or a lifecycle-managed telemetry
// subscribe. The type mirror itself stays: an Uplink that carries its
// own connection-status field can still type it against
// `DataSourceStatus` without registering through the facade at all.

/**
 * The connection state of a `DataSource`: `connected` (data is flowing),
 * `disconnected` (not connected), `reconnecting` (the connection dropped and
 * the source is trying again) or `error` (the connection failed). Useful for telling the operator whether a
 * connection is up. The `status` of a {@link DataSource}.
 *
 * @category Registering
 */
export type DataSourceStatus =
  | "connected"
  | "disconnected"
  | "reconnecting"
  | "error";

/**
 * One registered `DataSource` as {@link useDataSources} lists it. Useful for
 * showing the operator each connection and its state.
 *
 * @category Registering
 */
export interface DataSourceState {
  /** The `id` the source was registered with. */
  id: string;
  /** The `name` the source was registered with, as the Data Sources list shows it. */
  name: string;
  /** Its connection state now. */
  status: DataSourceStatus;
}

/**
 * One key a `DataSource` offers, as `DataSource.schema` lists it. Useful for
 * showing the operator what a connection provides.
 *
 * @category Registering
 */
export interface DataKey {
  /** The key, as passed to `subscribe`. */
  key: string;
  /** What the key carries. */
  description?: string;
}

/**
 * One field of a `DataSource`'s settings form, as `DataSource.configSchema`
 * lists it. Useful for letting the operator enter a connection's address or
 * port.
 *
 * @category Registering
 */
export interface ConfigField {
  /** The key the value is stored under in the config passed to `configure`. */
  key: string;
  /** What the operator reads beside the field. */
  label: string;
  /** Whether the field takes text or a number. */
  type: "text" | "number";
  /** Shown in the empty field. */
  placeholder?: string;
}

/**
 * A connection to something outside the game's telemetry stream, which the
 * app lists under Settings, Data Sources, with its status and a settings form
 * built from {@link DataSource.configSchema}. Useful for letting the operator
 * configure and watch a connection. Register one with
 * {@link registerDataSource}.
 *
 * @category Registering
 */
export interface DataSource<
  Config extends Record<string, unknown> = Record<string, unknown>,
> {
  /** Unique across every registered source. */
  id: string;
  /** The source's name in the Data Sources list. */
  name: string;
  /** Opens the connection and resolves once it is open. The app calls it for every registered source when the main screen starts, and again when the operator retries a failed connection. */
  connect(): Promise<void>;
  /** Closes the connection. The app calls it for every registered source when the main screen closes. */
  disconnect(): void;
  /** The connection's state now. */
  status: DataSourceStatus;
  /** The keys the source offers. */
  schema(): DataKey[];
  /** Calls `cb` with each new value of the key. Returns the function that stops it. */
  subscribe(key: string, cb: (value: unknown) => void): () => void;
  /** Calls `cb` whenever `status` changes. Returns the function that stops it. */
  onStatusChange(cb: (status: DataSourceStatus) => void): () => void;
  /** The fields of the source's settings form. */
  configSchema(): ConfigField[];
  /** Applies settings from the form, keyed as {@link ConfigField} names them. */
  configure(config: Record<string, unknown>): void;
  /** The settings the source is using now. */
  getConfig(): Config;
  /** Text telling the operator how to set the source up, or `null` for none. */
  setupInstructions?(): string | null;
  /**
   * When true, the app drops this source's values while the vessel has no
   * connection to the command centre. Leave it unset for a source that runs on its own and handles
   * signal loss itself.
   */
  affectedBySignalLoss?: boolean;
}

//
// Mirrors `../spine/screen.tsx`, which owns the declarations and the hooks that
// answer in them: same leaf constraint as the rest of this file. The hooks are
// on the root barrel, so an author reaching a type here and a hook there lands
// on one vocabulary.

/**
 * Which screen a component is on. `"main"` connects to the game and hosts the
 * stations; `"station"` is fed by the main screen; `"pilot"` connects to the
 * game from aboard the craft and hosts nothing. A widget can draw differently
 * on each, as the GO/NO-GO poll does.
 * Useful for showing the operator what suits the screen they are on.
 *
 * @category Host and runtime
 *
 * @concept Station and main screen
 * Every page of the app is one of three screens ({@link Screen}), and which one
 * is a matter of how it is wired, not what the operator does there:
 *
 * - the main screen (`"main"`) is the one connection to the game. It reads the
 *   stream from the mod and passes it on to every station
 * - a station (`"station"`) is fed by the main screen over a peer connection
 *   and never talks to the game itself. Its layout lives in the browser it runs
 *   in
 * - the pilot screen (`"pilot"`) connects to the game from aboard the craft and
 *   passes nothing on
 *
 * A widget asks with {@link useScreen} and may draw differently on each, as a
 * GO/NO-GO poll does. The screen is not the seat: main and station screens both
 * put the operator at mission control, and only the pilot screen puts them
 * aboard ({@link Seat}, {@link seatOf}). Rules about signal delay follow the
 * seat.
 */
export type Screen = "main" | "station" | "pilot";

/**
 * Where the operator is sitting: at mission control, or aboard as the pilot.
 * Worked out from the {@link Screen}; a widget's availability and a message's
 * signal delay both depend on the seat.
 * Useful for deciding which widgets the operator may place where they sit.
 * Returned by {@link seatOf}.
 *
 * @category Host and runtime
 *
 * @concept Domain and seat
 * A Domain is a family of Topics named by the first segment of their ids, such
 * as `vessel`, `career` or an Uplink's own prefix. A Domain an Uplink adds can
 * come and go with its mod, and it counts as present from the first value its
 * `<domain>.available` Topic delivers. An augment, a contribution or a map
 * point provider that names a Domain in `requires` appears only while that
 * Domain is present.
 *
 * A seat is where the operator sits: at mission control, or aboard the craft as
 * the pilot ({@link Seat}). It is worked out from the screen ({@link seatOf}),
 * and every rule that cares about signal delay is a rule about the seat, never
 * about the screen.
 *
 * The two meet in {@link ComponentDefinition.seats}, which says at which seats
 * a widget may be placed. When a widget leaves it out, the dashboard works it
 * out from the Domains of the Topics the widget lists: a widget reading a Topic
 * about the ground (the space centre, the career, recovery, and command centres
 * other than the roster and their separation) stays at mission control, and
 * every other widget, including one reading an Uplink's own Domain, is
 * available aboard as well.
 *
 * - a seat is not a screen: a pilot on a peer-fed page is on a different screen
 *   and in the same seat
 * - a Domain is not a Topic: a widget lists Topics, and its seats and an
 *   extension's presence follow from their Domains
 */
export type Seat = "mission-control" | "pilot";

/**
 * What {@link registerSettingsTab} takes: a whole tab of the app's Settings,
 * drawn by the Uplink itself. Useful for giving the operator a settings page
 * that rows cannot describe. Passed to {@link registerSettingsTab}.
 *
 * @category Settings
 */
export interface SettingsTabDefinition {
  /** Stable id: React key and tab id. */
  id: string;
  /** Tab label shown in the Settings modal's tab strip. */
  label: string;
  /** The tab's content, rendered with no props. */
  component: ComponentType;
  /** Which screens this tab appears on. Omit for every screen. */
  screens?: readonly Screen[];
  /**
   * The Uplink this tab belongs to, by its id. The tab is then drawn as a
   * section of that Uplink's page under the Uplinks tab, titled `label`,
   * rather than as a tab of its own.
   */
  uplink?: string;
}

/**
 * `registerSetting` is the preferred way an Uplink surfaces a setting: a
 * declarative row the app renders and (for client-pref) persists, without a
 * bespoke tab. Reach for `registerSettingsTab` only when a setting's UI
 * genuinely can't be a row.
 *
 * Re-exported, never restated. The registry is `../spine/settings-registry`,
 * inside this package, so this leaf can name its declarations directly. A
 * hand-copied mirror gives two unions meaning the same thing, and they drift:
 * `readOnly`, `"number"` and `group` all had to be unpicked from one.
 */
export type {
  ClientPrefSetting,
  ClientPrefSettingOf,
  SettingDefinition,
  SettingDefinitionBase,
  SettingDefinitionOf,
  SettingValue,
  SettingValueByType,
  StreamBackedSetting,
  StreamBackedSettingOf,
} from "../spine/settings-registry";

//
// Same leaf constraint as `StreamStatusValue` below: `TelemetryClient` is
// owned by `@ksp-gonogo/sitrep-client`, which the sdk cannot depend on
// either. Mirrors only the surface an Uplink author drives directly
// (subscribe/dispatch/getValue/dispose): NOT the full class
// (`onRawMessage`'s raw-frame tap, `attachStore`/`subscribeStore`'s
// `TimelineStore` plumbing, `getCommand`'s `CommandStatus`), which stay
// opaque for the same "large, evolving class" reasoning that keeps
// `useTelemetryStoreOptional` returning `unknown` rather than a mirrored
// `TimelineStore`.

/**
 * The connection to the telemetry stream, for code outside a React component:
 * subscribe to a Topic, read its latest value, and send a command. Get one
 * with {@link getActiveTelemetryClient} or {@link useTelemetryClientOptional}.
 *
 * Values here are the latest received, with no state and no delay applied. A
 * widget reads with {@link useTelemetry} and sends with {@link useCommand}
 * instead. Useful for code that feeds the operator's screen from outside a
 * component, such as a long-lived media connection.
 *
 * @category Reading telemetry
 */
export interface TelemetryClient {
  /** Calls `cb` with each new value of `topic`, and returns a function that unsubscribes. */
  subscribe(topic: string, cb: (value: unknown) => void): () => void;
  /** The latest value received on `topic`, or `undefined` before the first one. */
  getValue(topic: string): unknown;
  /**
   * Sends `command` with `args`. `label` is the name an operator sees for it in
   * the pending list, and `topic` the Topic it concerns. `requestId` identifies
   * this send, and `result` settles with the host's answer.
   */
  dispatch(
    command: string,
    args?: unknown,
    label?: string,
    topic?: string,
  ): { requestId: string; result: Promise<unknown> };
  /**
   * The stream between the command centre and the game as a connected or not
   * flag: `cb` is called at once with the present state and again on every
   * change, and the returned function stops the calls. A drop and the reconnect
   * after it arrive as `false` then `true`, and a reconnect is a new connection
   * to the game, which has no memory of what was asked of it before. Useful for
   * ending a wait on an answer the game can no longer send. Used by a script
   * terminal and by the prediction of a flight that runs a script. Absent on
   * a client that cannot tell.
   */
  onConnectionChange?(cb: (connected: boolean) => void): () => void;
  /** Closes the connection and drops every subscription. */
  dispose(): void;
}

//
// Same leaf constraint as `TelemetryClient` above: `DelayClockLike` is owned
// by `@ksp-gonogo/sitrep-client` (packages/sitrep-client/src/media/
// delayed-playout-buffer.ts), which the sdk cannot depend on either. Mirrors
// the minimal two-method structural contract a camera Uplink's delayed-media
// pipeline needs off the one delay authority (`ViewClock` satisfies this
// structurally): kept honest by
// `packages/core/src/sdk-facade.conformance.test-d.ts`.

/**
 * The two clock methods a delayed media player needs: the latest instant that
 * may be shown, and a per-frame callback. The view clock from
 * {@link useViewClock} satisfies it. Useful for releasing video frames to the
 * operator only once their signal delay has passed.
 *
 * @category Delay and vantage
 */
export interface DelayClockLike {
  /**
   * The latest UT, in seconds, that may be shown: a frame stamped at or before
   * it can be released. The signal delay is already applied, so do not
   * subtract it again.
   */
  confirmedEdgeUt(): number;
  /**
   * Calls `cb` with the view UT on each frame, and returns a function that
   * unsubscribes. Optional to use: a caller may instead release media on its
   * own schedule by reading `confirmedEdgeUt`.
   */
  onFrame(cb: (viewUt: number) => void): () => void;
}

/**
 * The view clock every widget on the screen renders against: what a delayed
 * media player needs of it, and the game's present. Useful for counting the
 * operator down to an instant in game time, which stands still while the game
 * is paused and runs at the warp rate under time warp. Returned by
 * {@link useViewClock} and {@link useViewClockOptional}.
 *
 * @category Delay and vantage
 */
export interface ViewClockLike extends DelayClockLike {
  /**
   * The game's present in UT seconds, with no signal delay taken off: the
   * last instant heard from the game, carried forward at the rate game time
   * was last seen to pass. It keeps advancing through a loss of signal, where
   * `confirmedEdgeUt` stops at the last sample received.
   */
  utNowEstimate(): number;
}

/**
 * Whether a Topic's own samples are arriving: `"unknown"` before the first one,
 * `"live"` while they keep coming, and `"silent"` once the game has run on for
 * five seconds of UT without a new one. Counted in game time, so a paused game
 * is never silent. Returned in {@link TopicClock}.
 *
 * @category Delay and vantage
 */
export type TopicClockLink = "unknown" | "live" | "silent";

/**
 * A clock that follows one Topic's own arrivals, with whether they are
 * arriving. Returned by {@link useTopicClock}.
 *
 * @category Delay and vantage
 */
export interface TopicClock {
  /**
   * The clock to release this Topic's media against, or `undefined` with no
   * telemetry stream mounted. It stands at `-Infinity` until the first sample
   * arrives, so media released against it is held, never shown early.
   */
  readonly clock: ViewClockLike | undefined;
  /** Whether the Topic's samples are arriving. */
  readonly link: TopicClockLink;
  /**
   * The one-way delay in seconds the Topic's newest live sample was held for,
   * or `undefined` before one has arrived. It is the last delay seen, so it is
   * still present while `link` is `"silent"`.
   */
  readonly delaySeconds: number | undefined;
}

// The real one, from this package's own `perf/PerfBudget.ts`. It was mirrored
// here, like every other type in this file, because the class lived in
// `@ksp-gonogo/core` and the leaf could not name it. The class is now in this
// package, so there is nothing left to mirror and a second declaration would just
// be one more thing to drift.
export type { PerfBudgetOptions } from "../perf/PerfBudget";

/**
 * A performance budget, as {@link createPerfBudget} returns it. Useful for
 * counting how often an Uplink sends or draws, so a test can fail when that is
 * more often than the operator's machine can keep up with.
 *
 * @category Logging and performance
 */
export interface PerfBudgetHandle {
  /**
   * Counts one event against the budget, or `amount` of them. Call it wherever
   * the thing being budgeted happens, such as each sample a source emits.
   * `now` is the time in milliseconds to count it at, for a test; absent, the
   * clock's own.
   */
  record(amount?: number, now?: number): void;
}

// The real one, from this package's own `spine/lifecycle.ts`, for the same
// reason `PerfBudgetOptions` above stopped being mirrored: `CommandStatus` used
// to live in `@ksp-gonogo/sitrep-client`, which the sdk could not name as a
// workspace dependency, so it was copied here verbatim. The spine moved into
// this package and the copy immediately became what a copy always becomes: the
// `refused` arm gained the fields that let a refusal be SAID and this one did
// not, so the two disagreed about what a refusal carries.
import type { CommandGateStatus } from "../spine/command-gate";
import type {
  CommandFailure,
  CommandFound,
  CommandLoss,
  CommandRefusal,
  CommandStatus,
  CommandUndelivered,
  CommandWarning,
} from "../spine/lifecycle";
import type { SendStatus } from "../spine/send-status";

export type { CommandGateStatus } from "../spine/command-gate";
export type {
  CommandFailure,
  CommandFound,
  CommandFoundOutcome,
  CommandLoss,
  CommandRefusal,
  CommandRefusalDetail,
  CommandStatus,
  CommandUndelivered,
  CommandWarning,
} from "../spine/lifecycle";
export type {
  Arrival,
  ContactStatus,
  SendStatus,
} from "../spine/send-status";
export type { DelayMode, InFlightCommand, PredictedPhase };

/**
 * Options for {@link useCommand}: the command centre it is sent from and
 * whether it joins the panel's delay rail. Useful for sending a command from
 * another command centre than the screen's. Taken by {@link useCommand}.
 *
 * @category Commands
 */
export interface UseCommandOptions<Args = unknown> {
  /**
   * The command centre this command is sent from, which sets its signal delay.
   * Omit it to send from the screen's selected centre. A command about the space
   * program rather than a craft (research, strategies, contracts) is declared so by
   * the mod and arrives at once from any centre, whatever this says.
   */
  vantage?: string;
  /**
   * `false` keeps this command off the delay rail, the row {@link CommandDelay}
   * draws of commands on their way to the craft, for a widget that shows the
   * command's progress itself. Otherwise the handle joins the nearest rail the
   * dashboard or a test render helper mounts, and a development build throws
   * when it sends with no rail mounted.
   */
  rail?: false;
  /**
   * Addresses every dispatch from this handle to this topic, unless a dispatch
   * names its own, and lists the commands of other screens and other handles
   * only when they were sent with this topic. Useful for a control that acts on
   * one window or one part, so the delay rail shows what was sent to it and
   * not what another screen sent to another. Omit it and the handle lists every
   * screen's commands of this command, as for any other widget. A caller that
   * sets it must send every command it wants listed with the same topic.
   */
  topic?: string;
  /**
   * Whether the craft's telemetry shows what one dispatch set, given that
   * dispatch's args: a light that was switched on reading on. Useful for
   * showing the operator a command as sent until the craft's own readings
   * show it took effect, rather than only until its reply is expected. With
   * it, a dispatch the craft ran stays in `inFlight` until this returns true,
   * reading `due` once its reply is expected and `overdue` when its telemetry
   * still does not show it a minute of game time after that. A refused
   * dispatch leaves `inFlight` when its reply is due, as it does without this.
   * Called on every render, so it reads the caller's current telemetry.
   */
  confirmedBy?(args: Args): boolean;
}

/**
 * The things a press can do around its command, passed to
 * {@link UseCommandResult.with} and {@link UseCommandResult.toArgs}. Useful for
 * naming what one control sends and what happens around the press. Held by a
 * {@link BoundCommand} or {@link ValueCommand}.
 *
 * @category Commands
 */
export interface BoundCommandOptions<Args = unknown, Reply = AnyCommandReply> {
  /** The operator-facing description of this dispatch, which a refusal or loss sentence is named after. */
  label?: string;
  /** Addresses the command to one part or route on the craft, such as one robotic joint, so a value the control shows can be matched to the commands sent to that part alone. */
  topic?: string;
  /** Runs at the real dispatch, after an arm and never for a press the game has already said it will refuse. */
  before?(args: Args | undefined): void;
  /** Runs with the reply once the command has run. */
  onConfirmed?(reply: Reply): void;
  /** Runs with the sentence the control shows when the game refuses the command. */
  onRefused?(sentence: string): void;
  /** Runs when the dispatch ends without a reply: refused, lost or failed. */
  onRejected?(error: unknown): void;
}

/**
 * One command with its arguments set, for a kit input to send when the
 * operator presses it. Useful for naming what a control sends, and for holding
 * the command's handle beside it so the input can draw its state. Returned by
 * {@link UseCommandResult.with} and {@link commandSet}.
 *
 * `args` may be a function, called at the press, for arguments that change
 * while the control waits. A set made by {@link commandSet} lists its
 * `members` and its `set` options, and its `handle` stands for them all.
 *
 * @category Commands
 */
export interface BoundCommand<
  Args = unknown,
  Reply = AnyCommandReply,
  Handle = UseCommandResult<Args, Reply>,
> {
  /** Marks a command with arguments, as opposed to a {@link ValueCommand}. */
  readonly kind: "bound";
  /** The handle the press dispatches on, and that the input reads its state from. */
  readonly handle: Handle;
  /** The arguments, or a function returning them at the press. */
  readonly args: Args | (() => Args) | undefined;
  /** What happens around the press. */
  readonly options: BoundCommandOptions<Args, Reply>;
  /** The commands of a {@link commandSet}, in the order given. */
  readonly members?: readonly AnyBoundCommand[];
  /** How a {@link commandSet} sends its members. */
  readonly set?: CommandSetOptions;
}

/**
 * A {@link BoundCommand} of any argument and reply type, for a
 * {@link commandSet} whose members send different commands. Useful for typing
 * a list of commands that are sent by one press.
 *
 * @category Commands
 */
// biome-ignore lint/suspicious/noExplicitAny: members of a set carry different argument and reply types
export type AnyBoundCommand = BoundCommand<any, any, any>;

/**
 * One command and the way to turn an input's value into its arguments, for an
 * input that sets a value. Useful for a toggle, a stepper or a field. Returned
 * by {@link UseCommandResult.toArgs}.
 *
 * @category Commands
 */
export interface ValueCommand<
  Value = unknown,
  Args = unknown,
  Reply = AnyCommandReply,
  Handle = UseCommandResult<Args, Reply>,
> {
  /** Marks a command that takes the input's value, as opposed to a {@link BoundCommand}. */
  readonly kind: "value";
  /** The handle the press dispatches on, and that the input reads its state from. */
  readonly handle: Handle;
  /** Turns the input's value into the arguments to send, or `undefined` where there is nothing to send. */
  toArgs(value: Value): Args | undefined;
  /** What happens around the press. */
  readonly options: BoundCommandOptions<Args, Reply>;
}

/**
 * How a {@link commandSet} sends its commands and what it does when they have
 * all been answered. Useful for an action such as clearing every node.
 *
 * @category Commands
 */
export interface CommandSetOptions {
  /** `"at-once"` sends them together. `"one-at-a-time"` waits for each answer and carries on past a refusal unless `stopAtFirstFailure` is set. Default `"at-once"`. */
  order?: "at-once" | "one-at-a-time";
  /** With `"one-at-a-time"`, stops at the first command that is refused, lost or fails. */
  stopAtFirstFailure?: boolean;
  /** Runs once every member sent has been answered, with how many were confirmed and failed, and the first error. */
  onSettled?(result: CommandSetResult): void;
}

/**
 * What a {@link commandSet} reports to its `onSettled`: how many commands it
 * sent, how many were confirmed and how many failed, and the first error.
 *
 * @category Commands
 */
export interface CommandSetResult {
  /** The commands in the set. */
  total: number;
  /** The commands answered with a reply. */
  confirmed: number;
  /** The commands refused, lost or failed. */
  failed: number;
  /** The first rejection, when any failed. */
  firstError?: unknown;
}

/**
 * The handle {@link useCommand} returns: `dangerouslySendWithoutInput` to dispatch the command, and
 * what is known about it while it travels and after it ends.
 *
 * `Args` and `Reply` are the command's own argument and reply types when the
 * hook was given a {@link CommandId}. Otherwise `Args` is `unknown` and `Reply`
 * is {@link AnyCommandReply}. Pass the whole handle to {@link CommandDelay} to
 * show its delay and outcomes.
 *
 * The lists `refusals`, `losses`, `founds`, `undelivered` and `failures` each hold a
 * dispatch until it is dismissed with `dismiss`, and a dispatch is in at most
 * one of them at a time.
 * Useful for showing the operator a command's delay and outcome.
 *
 * @category Commands
 */
// `dangerouslySendWithoutInput` is a method, not a function-valued property, so a typed handle stays assignable to the bare UseCommandResult under strictFunctionTypes.
export interface UseCommandResult<Args = unknown, Reply = AnyCommandReply> {
  /**
   * Sends this command with no kit input drawing it, so nothing on screen shows
   * the operator that it was sent except the panel's delay rail. Useful for a
   * send that no kit input starts, such as a price query, a background sync or
   * typed text in a script terminal. Used by a script terminal and by the
   * maneuver planner when it removes a completed node.
   *
   * A control the operator presses takes the command through its `command` prop
   * instead: pass {@link with} or {@link toArgs} to a {@link Button}, a
   * {@link Slider} or another kit input, which then draws sent, refused and the
   * rest. A key or serial binding presses a {@link useCommandControl}.
   *
   * Resolves with the reply once the command has run. Rejects when the game
   * refuses it, and when no reply arrives by the expected time. A refusal or loss
   * from a call whose promise nobody awaits is still recorded in `refusals` or
   * `losses`.
   *
   * `opts.label` is a description of this dispatch to show the operator.
   * `opts.topic` addresses the command to one part or route on the craft, such
   * as one script terminal.
   */
  dangerouslySendWithoutInput(
    args?: Args,
    opts?: { label?: string; topic?: string },
  ): Promise<Reply>;
  /**
   * This command with its arguments set, for a kit input to send when the
   * operator presses it. Useful for naming what one control sends and what
   * happens around the press. Taken by the `command` prop of a kit input such
   * as a button. `args` may be a function, called at the press, for arguments
   * that change while the control waits.
   */
  with(
    args?: Args | (() => Args),
    options?: BoundCommandOptions<Args, Reply>,
  ): BoundCommand<Args, Reply>;
  /**
   * This command with a way to turn an input's value into its arguments, for
   * an input that sets a value. Useful for a toggle, a stepper or a field.
   * Taken by the `command` prop of a kit input that sets a value. Return
   * `undefined` where there is nothing to send.
   */
  toArgs<Value>(
    toArgs: (value: Value) => Args | undefined,
    options?: BoundCommandOptions<Args, Reply>,
  ): ValueCommand<Value, Args, Reply>;
  /** The state of the latest dispatch. See {@link CommandStatus}. */
  status: CommandStatus;
  /**
   * Every dispatch of this command still travelling or awaiting its reply,
   * from this handle and from any other screen or widget at the same command
   * centre. An entry that is overdue or lost stays until dismissed.
   */
  inFlight: InFlightCommand[];
  /**
   * What the mod said of each dispatch of this command that it accepted with a
   * warning, such as a continuous input it will drop where it would have to
   * wait: from this handle while it is in flight, and from any other screen or
   * widget at the same command centre while it is on the centre's queue.
   */
  warnings: CommandWarning[];
  /**
   * How the command travels, as its Uplink declared it. {@link CommandDelay}
   * chooses how to draw the command from these.
   */
  tags: RailTags;
  /**
   * The one-way signal delay this command will take, in seconds. `0` for a
   * command that arrives at once: one about the game clock, such as time warp,
   * or one sent with the `"meta"` vantage. `null` when no delay can be measured, such as when
   * there is no path to the craft or no `comms.delay` reading yet: never `0`
   * for those. {@link UseCommandResult.delayMode} says which.
   *
   * The handle is handed back again when this figure moves by a millisecond,
   * so between two renders it can be up to a millisecond old. A command reads
   * the exact delay when it is sent.
   */
  effectiveDelaySeconds: number | null;
  /**
   * The same one-way delay as a reading, so a figure drawn from it shows as
   * held when `comms.delay` stops updating. `null` for a command that arrives
   * at once, and wherever `effectiveDelaySeconds` is `null`.
   */
  delayReading: Reading<Value<"s">> | null;
  /**
   * What the connection from the command centre to the vessel is doing, from
   * `comms.delay`. `null` until a
   * `comms.delay` reading arrives, which is not the same as `"no-path"`. It
   * does not stop `send`: a command sent with no path is reported in `losses`.
   */
  delayMode: DelayMode | null;
  /**
   * What an order sent now would do, from the sending centre's `comms.route`
   * prediction: it goes at once, is held for a predicted contact and arrives at
   * a stated time, or has no route. Never blocks `send`. `undefined` for a
   * command that arrives at once, and while no route is known for the sending
   * centre. {@link Button} writes it in its tooltip on every control.
   *
   * The handle is handed back again when the status changes what it says: its
   * contact state, a countdown by a whole second, its signal delay by a
   * millisecond, or the times of a held order. For an order that goes at once,
   * `arrivesUt` is the arrival of an order sent when the status last changed.
   */
  sendStatus: SendStatus | undefined;
  /**
   * Removes the dispatch with this id from `inFlight`, `refusals`, `losses`,
   * `founds`, `undelivered` or `failures`. Dismissing it anywhere, such as from the
   * panel's delay rail, removes it here too.
   */
  dismiss: (id: string) => void;
  /**
   * Whether this handle is registered with the panel's command rail, which then
   * speaks and draws its outcomes. `false` for a handle made with `rail: false`
   * or with no rail above it. A control that would otherwise stay quiet beside
   * a rail reads it, so an outcome is never left with nobody to say it.
   */
  railed: boolean;
  /**
   * Whether a blocked gate stops the press. True for a command the mod declares
   * instant, and for a delayed command whose verdict is held for under five
   * seconds, since a verdict that fresh is as good as the game's answer. At five
   * seconds or more, or when the delay is not known, a blocked gate is advice: the command
   * is sent and the game decides on arrival.
   */
  gateStopsPress?: boolean;
  /** Dispatches the game refused, newest last, each with its reason. */
  refusals: CommandRefusal[];
  /**
   * Dispatches that got no reply, newest last. The command may still have
   * run, so sending it again may run it twice.
   */
  losses: CommandLoss[];
  /**
   * Dispatches that were listed in `losses` and then got a reply after all,
   * newest last, with what the reply said.
   */
  founds: CommandFound[];
  /**
   * Dispatches that never left this machine because the connection did not
   * come back, newest last. None of them ran, so each is safe to send again.
   */
  undelivered: CommandUndelivered[];
  /**
   * The stream to the mod is down, so a press sends nothing. A control reads it
   * to draw its stream-down state: dimmed, with a dotted edge.
   */
  streamDown: boolean;
  /**
   * Dispatches the mod answered with a fault rather than a reply, newest last:
   * expired or cancelled on the way, dropped where a continuous input would
   * have waited, or undone by a game load. None of them ran.
   */
  failures: CommandFailure[];
  /**
   * Whether the command can be sent right now, as the mod reports it before
   * anything is pressed, with the reason when it cannot. `undefined` when nothing is
   * known in advance.
   *
   * Blocked on a command whose verdict is held more than a few seconds, the gate
   * is advice that the game is likely to refuse it: the command is still sent
   * when pressed, and the game decides when it arrives. Blocked on an instant
   * command, or one held only a few seconds, `send` refuses at once with that
   * reason.
   */
  gate?: CommandGateStatus;
  /**
   * The same as `gate`, for a call with these arguments: where the mod
   * reports per item (one building, one tech node), the report for the item
   * `args` names.
   */
  gateFor(args: Args): CommandGateStatus | undefined;
}

/**
 * The handle {@link useCommand} returns for a named command, with its argument
 * and reply types. Useful for typing a prop or a parameter that passes a handle
 * on, so the handle keeps its types.
 *
 * It accepts a union of ids, for commands that take the same arguments, and
 * works for an Uplink's own commands once its client has added them to
 * {@link CommandArgsMap} with a `declare module` block.
 *
 * @example
 * ```tsx
 * function SasOn({ handle }: { handle: UseCommandResultFor<"vessel.control.setSas"> }) {
 *   return <Button onClick={() => void handle.dangerouslySendWithoutInput({ enabled: true })}>SAS on</Button>;
 * }
 * ```
 *
 * @category Commands
 */
export type UseCommandResultFor<Command extends CommandId> = UseCommandResult<
  CommandArgs<Command>,
  CommandReply<Command>
>;

/**
 * One call to an Uplink's own method, as {@link useUplinkRelay} returns it.
 * Useful for letting a widget on a station ask the main screen for something
 * only it holds, such as a media stream.
 * `method` and `args` mean whatever the Uplink's registered object says they
 * mean; nothing between the caller and that object reads either.
 *
 * Rejects with an `Error` when there is no route (no object registered, or a
 * station with no connection to the main screen) and when the object throws. Extra
 * properties of a thrown `Error` survive the trip, so a client can read back
 * what its own code set on it.
 *
 * @category Host and runtime
 */
export type UplinkRelay = (method: string, args?: unknown) => Promise<unknown>;

/**
 * Who made a call to an Uplink's handle on the main screen, passed as the third
 * argument to the handle's `relay(method, args, caller)` when the call came
 * from a station, and absent for a call made on the main screen itself.
 * Useful for an Uplink whose station widgets open a media connection, such as
 * a camera feed, to a server only the main screen's network can reach.
 *
 * @category Host and runtime
 */
export interface RelayCaller {
  /** The station's peer id, the same for every call from one connection of that station. */
  station: string;
  /**
   * Present when the station joined through the relay's endpoint, which can
   * carry the station's media connection on to the server. Pass the WebRTC
   * offer the station made, and an `upstream` function that sends an offer to
   * the server and resolves with the server's answer: the endpoint makes its
   * own offer in the same shape, keeping each section's mid, and resolves with
   * the answer to send the station. Without it, the station is on the main
   * screen's own network and can reach the server directly.
   */
  bridgeMedia?(
    offer: string,
    upstream: (offer: string) => Promise<string>,
  ): Promise<string>;
}

/**
 * What a station hands an Uplink's non-React code, for reaching the main
 * screen. Passed to the function given to {@link registerStationBroker}.
 * `relay` reaches the Uplink's registered handle on the main screen, which is
 * the only thing a station talks to, the same route `useUplinkRelay` gives a
 * widget, bound to that Uplink.
 * Useful for letting an Uplink's station-side code reach the main screen.
 *
 * @category Host and runtime
 */
export interface StationBroker {
  /** Calls a method of the Uplink's registered handle on the main screen and resolves with what it returns. */
  relay: UplinkRelay;
  /**
   * Always empty: the main screen hands out no ICE servers, and a station's
   * media connection is negotiated through `relay` instead, with
   * {@link RelayCaller.bridgeMedia} on the main screen. Present so an Uplink
   * that still reads it builds and runs.
   */
  iceServers: HostIceServers;
  /**
   * Calls `cb` each time this station's link to the main screen comes back
   * after it was lost, and never on its first connect. Returns an
   * unsubscribe. Useful for rebuilding a media connection as soon as the
   * station reconnects: a media connection bridged for the station ends with
   * the link it was bridged on, so the operator's feed stays down until it is
   * rebuilt. Used by a camera feed Uplink to rebuild its feed's connection.
   * It may be absent, so call it as `onLinkReset?.(cb)`.
   */
  onLinkReset?(cb: () => void): () => void;
}

/**
 * The ICE servers a {@link StationBroker} offers, which are always none.
 * Present so an Uplink that still reads them builds and runs.
 *
 * @category Host and runtime
 */
export interface HostIceServers {
  /** What to use right now: always empty. */
  current(): RTCIceServer[];
  /** Never called back. Returns an unsubscribe. */
  onChange(cb: (servers: RTCIceServer[]) => void): () => void;
}

/**
 * Called on a station for the Uplink that passed it to
 * {@link registerStationBroker}, once per station screen that comes up. Useful
 * for connecting an Uplink's own object to the main screen from a station.
 *
 * @category Host and runtime
 */
export type StationBrokerAttach = (broker: StationBroker) => void;

/**
 * What {@link useRouteCommands} returns: every command travelling to a Topic and
 * how they travel. Useful for showing the operator the commands in flight to
 * one part of a vessel.
 *
 * @category Commands
 */
export interface UseRouteCommandsResult {
  /** Every command travelling to the topic, from any command centre. */
  items: InFlightCommand[];
  /** What the connection the commands travel on is doing. */
  mode: DelayMode;
}

//
// Same leaf constraint again: `StreamStatusValue` is owned by
// `@ksp-gonogo/sitrep-client` (packages/sitrep-client/src/stream-status.ts),
// which the sdk cannot name as a workspace dependency either (sitrep-client
// itself depends on the sdk for the wire contract, naming it back would form
// the same turbo `^build` cycle). Mirrored here; kept honest by the same
// conformance file in core, which already carries a real dependency on
// sitrep-client.

/**
 * How current a Topic is, as one word: `"live"`, one of the reasons it is
 * held (as in {@link HeldGrade}), `"absent"`, or `"resyncing"` after a rewind.
 * Useful for telling the operator in one word whether a figure is current.
 *
 * @category Stream messages
 */
export type StreamStatusValue =
  | "live"
  | "held"
  | "disconnected"
  | "last-before-blackout"
  | "recorded"
  | "loading"
  | "no-game"
  | "absent"
  | "resyncing";

//
// Same leaf constraint as `TelemetryClient` above: `LateTelemetrySubscribe` is
// owned by `@ksp-gonogo/sitrep-client` (use-late-telemetry-subscribe.ts),
// which the sdk cannot depend on either. It builds on `TopicId`/
// `TopicPayload`, which ARE sdk-native, so the mirror is structurally
// identical, not a narrowed subset, kept honest by
// `packages/core/src/sdk-facade.conformance.test-d.ts`.
//
// The client's own `Unsubscribe = () => void` alias is NOT re-exported here
// under that name: the generated wire contract already exports an
// `Unsubscribe` interface (the `{ type: "unsubscribe"; topic: string }`
// client message), and this leaf's root barrel re-exports both the
// generated contract and this curated api barrel with `export *`, so a
// second top-level `Unsubscribe` would collide. `LateTelemetrySubscribe`'s
// return position is written out as `() => void` directly instead.

/**
 * The subscribe function {@link useLateTelemetrySubscribe} returns. Call it
 * with a Topic and a callback; it returns a function that unsubscribes and is
 * safe to call more than once.
 *
 * A {@link TopicId} gives the callback that Topic's payload type. For a Topic
 * id built at runtime, pass the payload type yourself:
 * `subscribe<MyPayload>(topic, onValue)`.
 * Useful for reading a Topic's values from a callback instead of a render.
 *
 * @category Reading telemetry
 */
export interface LateTelemetrySubscribe {
  <Topic extends TopicId>(
    topic: Topic,
    onValue: (value: TopicPayload<Topic>) => void,
  ): () => void;
  <Payload = unknown>(
    topic: string,
    onValue: (value: Payload) => void,
  ): () => void;
}

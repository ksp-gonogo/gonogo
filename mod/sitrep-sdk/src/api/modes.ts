import { type ReactNode, useMemo, useSyncExternalStore } from "react";
import type {
  CareerContractParameter,
  MissionObjectiveTest,
  Quality,
} from "../__generated__/contract";
import type { TopicFieldHandle } from "../flight/types";
import type { Value } from "../value";
import type { Tone } from "./tone";
import type { PlanDevice, Seat } from "./types";

/*
 * The mode registry lives here, not in core, because an Uplink may declare a
 * mode of its own, and its state sits in one global slot so an Uplink that
 * bundles this package still registers into the app's copy. Same reasoning as
 * `./map-poi.ts`.
 */

/**
 * Every mode the dashboard can be in, by id. A mode is what the dashboard
 * shows: `live` is the game as it is now, and the mode the dashboard is in
 * when no other is on; `planning` is the craft in the vehicle editor; `replay` is a recorded
 * flight played back. Useful for naming the mode a section belongs to and the
 * mode a source answers.
 *
 * An Uplink declares its own mode by declaration merging, lists it in its
 * mod's manifest, and answers it with {@link registerModeSource}:
 *
 * ```ts
 * declare module "@ksp-gonogo/sitrep-sdk" {
 *   interface ModeRegistry {
 *     "my-uplink.sim": true;
 *   }
 * }
 * ```
 *
 * @category Modes
 */
export interface ModeRegistry {
  /** The game as it is now. On whenever no other mode is. */
  live: true;
  /** The craft in the vehicle editor and its predicted flight. */
  planning: true;
  /** A recorded flight, played back. */
  replay: true;
}

/**
 * The id of a mode in {@link ModeRegistry}, such as `"replay"`. Taken
 * by {@link registerModeSource} and {@link registerMode}.
 *
 * @category Modes
 */
export type ModeId = keyof ModeRegistry & string;

/**
 * A recording's playback, for a timeline that plays one back: whether it is
 * playing, at what rate, and the controls. Part of a {@link ModeTimeline}.
 *
 * @category Modes
 */
export interface ModePlayback {
  /** True while the recording plays. */
  playing: boolean;
  /** Recorded seconds per real second. */
  rate: number;
  /** The rates the operator can pick from. */
  rates: readonly number[];
  /** Plays the recording from where it is. */
  play: () => void;
  /** Holds the recording where it is. */
  pause: () => void;
  /** Sets the recorded seconds played per real second, one of `rates`. */
  setRate: (rate: number) => void;
  /** Leaves the recording and returns to live data. */
  exit: () => void;
}

/**
 * The stretch of time a mode covers, which the operator moves every tile in
 * the mode through with the Timeline. Times are UT in seconds. Returned by a
 * mode's `useTimeline`.
 *
 * @category Modes
 */
export interface ModeTimeline {
  /** The first moment the timeline covers. */
  start: number;
  /** The last moment the timeline covers. */
  end: number;
  /** The moment every tile in the mode shows now. */
  at: number;
  /** Moves every tile in the mode to `ut`. */
  seek: (ut: number) => void;
  /**
   * Moments the operator can jump to, such as each plan step reached. When
   * the labels cannot all be printed, a mark with a higher `priority` is
   * placed first; one with none counts as 0. A mark with a `tone` is drawn in
   * that state's colour: `"caution"` for a condition the plan runs into and
   * `"no-go"` for a failure, which a Timeline never merges with another mark.
   */
  marks?: readonly {
    ut: number;
    label: string;
    priority?: number;
    tone?: "caution" | "no-go";
    /** The latest the moment can arrive, where `ut` is the earliest and the moment is a range. Absent for a moment that is one figure. */
    latestUt?: number;
    /** True for a moment that may never come, such as a condition only some predicted flights reach. The Timeline draws it at `ut` like any other mark, and shades no range for it. */
    possible?: boolean;
  }[];
  /** The first moment counts as T+0 when set, so times read as mission time; otherwise they read from `start`. */
  launchUt?: number;
  /** Present for a recording, which plays back; absent for a timeline only moved by hand. */
  playback?: ModePlayback;
}

/**
 * One mode: its name, when it is on, its order, and where its timeline comes
 * from. Passed to {@link registerMode}.
 *
 * While the mode is on, the operator has the sections Uplinks bind to its
 * `mode-sections.<id>` slot, and the Timeline while it has a timeline. How and
 * where they show is the app's to decide. A mode with no sections and no
 * timeline leaves the dashboard as it is.
 *
 * @category Modes
 */
export interface ModeDefinition {
  /** The mode's id, declared in {@link ModeRegistry}. */
  id: ModeId;
  /** The mode's name, such as "Planning". */
  name: string;
  /**
   * A hook that answers whether the mode is on now. When several are on, the
   * one with the lowest `order` is the dashboard's mode.
   */
  useActive: () => boolean;
  /**
   * A hook that answers the mode's timeline, or `undefined` while it has
   * none. A recorded flight and a predicted run each have one.
   */
  useTimeline?: () => ModeTimeline | undefined;
  /**
   * Why the mode has no timeline while `useTimeline` answers none, such as
   * "No predicted run". With it, the operator keeps the Timeline for as long
   * as the mode is on and reads this there; without it, the operator has the
   * Timeline only while there is a timeline.
   */
  noTimeline?: string;
  /** Lower wins when several modes are on. Core's planning is 10, replay 20 and live 1000; an Uplink's default to 50. */
  order?: number;
  /**
   * How one screen enters the mode by itself, while every other screen stays
   * as it is: with a button, a layout or a shortcut. Absent for a mode that
   * only the mod puts every screen in.
   */
  screenEntry?: ModeScreenEntry;
  /**
   * The colour the app draws the mode in, as a tone the theme gives a colour
   * to: the line round the mode's pane, the Timeline and the controls that
   * start the mode. Absent draws the mode in `info`. Core's live and replay
   * are `go` and its planning is `info`.
   */
  tone?: Tone;
  /**
   * The clock the screen's header time and signal-loss timer read while the
   * mode is on: `"timeline"` follows the mode's timeline, which suits a
   * recording, and `"game"` keeps the live game's time, which suits a mode
   * whose timeline is moved by hand. Absent reads `"timeline"`. Core's replay
   * follows its timeline and its planning keeps the game's time.
   */
  clock?: "timeline" | "game";
}

/**
 * How one screen enters a mode by itself, in a {@link ModeDefinition}: what
 * the mode answers for, the scenes it can be entered in, and whether a dashboard layout and a keyboard
 * shortcut can enter it. Useful for a mode
 * the operator turns on at one screen, such as planning.
 *
 * @category Modes
 */
export interface ModeScreenEntry {
  /** `"craft"` when the mode answers for the whole craft, `"nothing"` otherwise. */
  answers: "craft" | "nothing";
  /** True when the mode's values are worked out by a model. */
  modelled: boolean;
  /** The game scenes the mode can be entered in, as `spaceCenter.scene` names them, such as `"Flight"`. */
  scenes: readonly string[];
  /** Offers entering the mode as a setting of a dashboard layout, entered whenever that layout is in use in one of `scenes`. */
  layout?: boolean;
  /** The letter that, with Cmd on a Mac and Ctrl elsewhere, enters and leaves the mode, such as `"p"`. */
  shortcutKey?: string;
  /**
   * The seats the mode is not offered on, such as `["pilot"]` for a mode that
   * only makes sense at mission control. Left out, the mode is offered on
   * every connection: the main screen, stations and the pilot seat. Useful for
   * a mode that has no meaning at a seat that flies the craft as it is. Used by
   * the Plan button, the mode's keyboard shortcut and its dashboard layout
   * entry, which all hide it on a listed seat.
   */
  notOnSeats?: readonly Seat[];
}

/**
 * A section's state in a few words, such as "Fails at step 3", with an
 * optional figure such as "margin -120 m/s". Passed to
 * {@link ModeSectionProps.reportStatus}.
 *
 * @category Modes
 */
export interface SectionStatus {
  /** The state in words, such as "Fails at step 3", or an empty string for a section with no state to show beside its figure. */
  label: string;
  /** How good or bad the state is. */
  tone: Tone;
  /** A figure that goes with the state, such as "margin -120 m/s". */
  detail?: string;
  /**
   * Work under way beside the state, such as "Simulating 34 %", shown as a
   * badge ahead of the state's badge. An empty string or absent while there
   * is none.
   */
  progress?: string;
}

/**
 * The props every augment bound to a mode's sections slot is given. Useful
 * for typing a section's component.
 *
 * @category Modes
 */
export interface ModeSectionProps {
  /**
   * Sets the section's state, or clears it with `undefined`. The app keeps
   * the first of a mode's section states in view even while the sections are
   * not. Call it from an effect.
   */
  reportStatus: (status: SectionStatus | undefined) => void;
}

/**
 * What a Flight Plan step input holds: a {@link Value} with its unit for a
 * quantity such as a periapsis or a burn's Δv, a name for a choice such as a
 * body, or a plain number for a count such as a manoeuvre node's number. Used
 * by {@link PlanStepInput} and in a {@link PlanStepKind}'s `needsDv`.
 *
 * @category Flight plan
 */
export type PlanStepValue = Value | number | string;

/**
 * One input a Flight Plan step kind takes, such as an orbit's periapsis. An
 * input that is a quantity has a {@link Value} as its default, and the unit of
 * that default is the unit the operator reads and types it in. Used in a
 * {@link PlanStepKind}'s `inputs`.
 *
 * @category Flight plan
 */
export interface PlanStepInput {
  /** The input's name in the step's editor, such as "Periapsis". */
  label: string;
  /** The value a new step starts with. Its unit, for a quantity, is the unit the input is edited in. A string input takes a name, such as a body, and a plain number a count. */
  default: PlanStepValue;
  /**
   * True for an input the operator may leave empty. A new step starts with it
   * empty, `default` only says what kind of value and unit it takes, and a step
   * with it empty has no value for it in its `inputs`.
   */
  optional?: boolean;
  /** The names a string input is picked from, such as the moments of an orbit. Absent takes any name. */
  options?: readonly string[];
  /** Names the craft adds to `options`: `"engines"` adds the title of each engine part on the craft in the editor. */
  optionsFrom?: "engines";
  /** True to add the name of each switchable device the prediction models declare for the craft to `options`, such as a scanner. */
  optionsFromDevices?: boolean;
  /**
   * Names the Uplink reads itself and adds to `options`, such as the name tags
   * of the craft's CPUs or the files in an Archive. While the source has names,
   * the input is picked from the list and a step whose value is not among them
   * cannot be saved; while it has none, the input takes any name.
   */
  optionsSource?: PlanStepOptionSource;
  /**
   * Called when the operator picks a name for a string input picked from a
   * list, with the name, the step's inputs as the editor holds them with the
   * new name in place, and what the Uplink may do in reply, such as ask
   * whether to copy a file to a CPU. Not called when the input is emptied.
   */
  onPick?: (
    value: string,
    inputs: Readonly<Record<string, PlanStepValue>>,
    actions: PlanStepPickActions,
  ) => void;
  /**
   * What is wrong with the value of an input picked from a list, given the
   * rest of the step, shown beside the input, such as a file the chosen CPU
   * does not carry. Returns
   * `undefined` for nothing wrong, and also when it is not known. A fault does
   * not stop the step being saved. Read again each time the editor is drawn:
   * when an input changes, when one of the step's option sources calls its
   * `onChange`, and when a dialog opened from {@link PlanStepInput.onPick}
   * closes.
   */
  faultFor?: (
    inputs: Readonly<Record<string, PlanStepValue>>,
  ) => string | undefined;
}

/**
 * What a Flight Plan step input's `onPick` may do in reply to the operator's
 * pick. Useful for asking the operator something about the name just picked
 * without leaving the step's editor. Passed to {@link PlanStepInput}'s `onPick`.
 *
 * @category Flight plan
 */
export interface PlanStepPickActions {
  /**
   * Opens a dialog over the step's editor with the title given, showing what
   * `content` draws. `content` is handed the function that closes the dialog.
   * The dialog is drawn outside the stream's provider, so content that reads
   * the stream takes the client from {@link getActiveTelemetryClient}.
   */
  openDialog: (
    content: (close: () => void) => ReactNode,
    options: { title: string },
  ) => void;
}

/**
 * Where a Flight Plan step input's names come from when the Uplink reads them
 * itself, such as the name tags of the craft's CPUs. It is read outside any
 * React tree, so it reads the stream through
 * {@link getActiveTelemetryClient} rather than a hook. Useful for offering the
 * operator only names that exist on the craft or in the game. Used in a
 * {@link PlanStepInput}'s `optionsSource`.
 *
 * @category Flight plan
 */
export interface PlanStepOptionSource {
  /**
   * The names offered now, or `undefined` while they are not known, such as
   * with no game connected. Returns the same array until the names change.
   */
  read: () => readonly string[] | undefined;
  /** Calls `onChange` whenever the names change, until the returned function is called. */
  subscribe: (onChange: () => void) => () => void;
}

/**
 * What a Flight Plan step is a plan of: a concept a widget handles, named by
 * the concept's id and the widget's registered id, or no owning widget at all
 * with the reason why. Useful for keeping a step and the widget that handles
 * the same thing on one implementation. Used by {@link PlanStepKind}.
 *
 * @category Flight plan
 */
export type PlanStepConcept =
  | {
      /** The concept's id, such as `"transfer"`. */
      concept: string;
      /** The id the owning widget is registered under. */
      widget: string;
    }
  | {
      /** No widget owns what this step does. */
      widget: null;
      /** Why no widget owns it. */
      reason: string;
    };

/**
 * A kind of step the Flight Plan offers under Add step: its inputs and how
 * its Δv need follows from them. The entry of the Flight Plan's step kinds
 * contribution slot. Useful for planning a flight around what an Uplink's mod
 * flies, such as an ascent guidance program.
 *
 * @category Flight plan
 */
export interface PlanStepKind {
  /** The kind a plan records, such as `"reach-orbit"` or `"guidance.ascent"`. Unique across every Uplink. */
  id: string;
  /** The step's name on its card and in Add step. */
  name: string;
  /** The Add step heading the kind is listed under. Core's kinds have none. */
  group?: string;
  /** The step's inputs by key, in the order the step's editor lists them. */
  inputs: Readonly<Record<string, PlanStepInput>>;
  /** The step's Δv need from its inputs, or `undefined` when there is no rule for them. */
  needsDv?: (
    inputs: Readonly<Record<string, PlanStepValue>>,
  ) => Value<"m/s"> | undefined;
  /**
   * Core step kinds this kind does the work of, such as `["reach-orbit"]`.
   * Recorded with the plan. A kind that covers `"burn"` is flown as a
   * constant-thrust burn from its inputs `at` (seconds of mission time),
   * `prograde`, `normal` and `radial` (m/s), held inertially fixed unless its
   * `inertiallyFixed` is `"No"`, when it turns with the orbit. A kind that
   * covers `"wait"` holds the craft on its path with no commands, as core's
   * waits do, until the end rule registered for it with
   * {@link registerWaitEnd} says the step is done.
   */
  covers?: readonly string[];
  /**
   * The reading that tells the craft this step has ended, judged aboard on its
   * own clock once the step is the active one, or `undefined` for inputs that
   * give none. The Topic must be a delayed channel, as an Uplink's own readings
   * of its craft are; a step with no such reading cannot be followed aboard,
   * and no armed step after it can fire. Used by the Flight Plan to send a
   * plan to the craft.
   */
  aboardEnd?: (
    inputs: Readonly<Record<string, PlanStepValue>>,
  ) => PlanStepAboardEnd | undefined;
  /**
   * True for a kind that switches the device its `device` input names, by the
   * name the prediction models give it, to the state its `state` input says,
   * `"On"` or `"Off"`. The prediction flies it as the operator's own switch of
   * that device, which ends a stop the device made itself, and the craft is
   * sent nothing: it only reminds the operator to send the command.
   */
  setsDevice?: boolean;
  /** The step's target, drawn beside its name on its card, from its inputs. Absent draws none. */
  target?: (
    inputs: Readonly<Record<string, PlanStepValue>>,
  ) => string | undefined;
  /**
   * True for a kind placed only by the Flight Plan's pinned steps
   * contribution, such as one that follows the craft's own set-up. Add step
   * does not list it.
   */
  pinned?: boolean;
  /** The concept this step is a plan of and the widget that owns it, or that no widget does. */
  represents?: PlanStepConcept;
}

/**
 * A reading that ends a Flight Plan step aboard the craft: a field of a Topic
 * compared with a value. Useful for letting the craft tell for itself that a
 * step of an Uplink's kind is done, such as a scan reaching its coverage.
 * Returned by {@link PlanStepKind}'s `aboardEnd`.
 *
 * @category Flight plan
 */
export interface PlanStepAboardEnd {
  /** The Topic the reading is on, such as `"example.coverage.Kerbin"`. */
  topic: string;
  /** The dotted path to the reading in the Topic's payload, or `""` for a Topic that publishes one number. */
  field: string;
  /** How the reading is compared with `value`. A flag is compared only with `"=="` or `"!="`. */
  op: ">=" | "<=" | "==" | "!=";
  /** The value, in the unit the field is published in; a flag is `1` for true and `0` for false. */
  value: number;
  /** How long, in seconds, the comparison must hold. Absent holds for none. */
  sustain?: Value<"s">;
}

/**
 * A step placed at the head of the craft's Flight Plan by a source other
 * than the operator, which the plan cannot move or remove: it is there for
 * as long as the source places it. The entry of the Flight Plan's pinned
 * steps contribution slot. Useful for a plan step that follows how the
 * craft is set up in the editor, such as a script the craft runs from
 * launch.
 *
 * @category Flight plan
 */
export interface PinnedPlanStep {
  /** Stable id, unique across every Uplink. */
  id: string;
  /** The step's kind, one contributed to the Flight Plan's step kinds with {@link PlanStepKind.pinned} set. */
  kind: string;
  /** The step's inputs by key, as its kind names them. */
  inputs: Readonly<Record<string, PlanStepValue>>;
  /** Where the operator removes the step instead, shown on the plan's disabled Remove step. */
  reason: string;
  /**
   * Whether what the step stands for, such as a script, is still running on
   * the craft. While true the step is shown as being flown rather than done,
   * and the steps after it are judged all the same. `null` while that cannot
   * be told, which reads as not known. Absent or false, the step is done as
   * soon as the flight is judged.
   */
  running?: boolean | null;
  /**
   * Whether what the step stands for ended in failure, such as a script that
   * stopped on an error. While true the step is shown as failed, even with
   * `running` true, and the steps after it are judged all the same. A failed
   * step whose source then gives `running` true without it is flown again.
   */
  failed?: boolean;
}

/**
 * One line of a Flight Plan figure: a field of a Topic plotted over the
 * plan's time, or a figure worked out from fields of one Topic. Useful for
 * showing the operator how a reading changes through a step or through the
 * whole plan. Listed in the `series` of a {@link PlanFigureEntry}.
 *
 * @category Flight plan
 */
export interface PlanFigureSeries {
  /** Unique within its chart, which merges every entry of one subject. */
  id: string;
  /** Names the line in the legend. */
  label: string;
  /** The field plotted. For a derived line, the first of its inputs. */
  source: TopicFieldHandle;
  /** The y axis the line is read against. The primary axis when omitted. */
  axis?: "primary" | "secondary";
  /** Draws the line dashed, for a reference or a limit. */
  dashed?: boolean;
  /** CSS colour of the line. A palette colour when omitted. */
  color?: string;
  /**
   * Works the plotted figure out from two fields of the same Topic: `ratio`
   * is the first over the second, `difference` the first less the second,
   * each multiplied by `scale`. For example thrust-to-weight is `ratio` of
   * available thrust over mass, scaled by one over standard gravity.
   */
  derive?: {
    op: "ratio" | "difference";
    inputs: readonly [TopicFieldHandle, TopicFieldHandle];
    scale?: number;
  };
}

/**
 * One chart's lines for the Flight Plan. Useful for adding a reading to the
 * chart another source draws, since entries naming the same `subject` draw
 * one chart. The common part of {@link StepFigureEntry} and
 * {@link PlanFigureEntry}.
 *
 * @category Flight plan
 */
export interface FigureEntry {
  /** What the chart is of, which also identifies it. Entries with the same subject draw one chart: their lines share its axes. */
  subject: string;
  /** The lines. */
  series: readonly PlanFigureSeries[];
  /** Unit token for the primary axis, such as `"m"`. Read from the first entry of the subject that gives one. */
  unit?: string;
  /** Unit token for the secondary axis. Read from the first entry of the subject that gives one. */
  secondaryUnit?: string;
  /** The mod's name, shown over the figures it adds that core does not draw. Leave it out for a figure that needs no heading. */
  source?: string;
  /**
   * Also shows the chart's first line as a compact readout and trend at the
   * end of the step's row, collapsed or not. Used by a step entry. Whole-plan
   * entries ignore it.
   */
  row?: {
    /** What the readout is, in a word or two, such as `"TWR"`. */
    label: string;
    /** Which figure of the step the readout writes: the first above zero, the last, the least or the greatest. */
    readout: "first" | "last" | "min" | "max";
    /** Decimal places of the readout. One when omitted. */
    decimals?: number;
    /** Draws the figure only in the row and leaves it out of the opened step, for one a chart would add nothing to. */
    only?: boolean;
  };
}

/**
 * A chart in one step's detail view, drawn over the step's own time. Useful
 * for letting a mod show what it knows about a step, such as supplies over an
 * ascent. Returned by a contribution to the Flight Plan's step figures slot.
 *
 * @category Flight plan
 */
export interface StepFigureEntry extends FigureEntry {
  /** The step kind id the chart belongs to, a list of ids, or `"*"` for every step. Ids are those of {@link PlanStepKind}, an Uplink's included. */
  step: string | readonly string[];
}

/**
 * A chart over the whole plan, in the tab of its category. Useful for
 * showing figures that cover the flight rather than one step, such as signal
 * to the command centre. Returned by a contribution to the Flight Plan's
 * plan figures slot.
 *
 * @category Flight plan
 */
export interface PlanFigureEntry extends FigureEntry {
  /** The tab the chart is drawn in, such as `"Comms"`. Entries naming the same category share a tab. */
  category: string;
}

/**
 * What a condition on a predicted flight holds when it is also held for a time.
 * Useful for an objective that must stay true for a stretch, such as staying in
 * orbit for a period.
 *
 * @category Flight plan
 */
export interface PlanConditionHold {
  /** How long the condition has to stay true without a break before it counts as met. Met the moment it first holds when omitted. */
  hold?: Value<"s">;
}

/**
 * A comparison of a height above the body's datum with a value, as a
 * {@link PlanCondition}: true while the craft's height satisfies it.
 *
 * @category Flight plan
 */
export interface PlanHeightCondition extends PlanConditionHold {
  /** Names this as a comparison of a height. */
  kind: "value";
  /** The height compared: the craft's altitude, its apoapsis or its periapsis. */
  quantity: "altitude" | "apoapsis" | "periapsis";
  /** Whether the height has to be at least, or at most, `value`. */
  op: ">=" | "<=";
  /** The height compared against. */
  value: Value<"m">;
  /** Narrows the comparison to the time the craft is about this body. Any body when omitted. */
  body?: string;
  /** For an altitude: counts only the moments the craft crosses `value` this way. Any moment it holds when omitted. */
  direction?: "rising" | "falling";
}

/**
 * A comparison of the craft's speed with a value, as a {@link PlanCondition}.
 *
 * @category Flight plan
 */
export interface PlanSpeedCondition extends PlanConditionHold {
  /** Names this as a comparison of a speed. */
  kind: "value";
  /**
   * The speed compared: through the air at the craft's place (`surface speed`),
   * relative to the body's centre (`orbital speed`), or the one a speed
   * objective of the game reads, which is the surface speed while the craft is
   * in the air or on the ground and the orbital speed once it is above the air
   * (`vessel speed`).
   */
  quantity: "surface speed" | "orbital speed" | "vessel speed";
  /** Whether the speed has to be at least, or at most, `value`. */
  op: ">=" | "<=";
  /** The speed compared against. */
  value: Value<"m/s">;
  /** Narrows the comparison to the time the craft is about this body. Any body when omitted. */
  body?: string;
}

/**
 * Holds while the craft is about a body with its periapsis above a height, as
 * a {@link PlanCondition}: an orbit that clears the body's air.
 *
 * @category Flight plan
 */
export interface PlanOrbitCondition extends PlanConditionHold {
  /** Names this as an orbit about a body. */
  kind: "orbit";
  /** The body the orbit is about. */
  body: string;
  /** The height the periapsis has to reach, above the body's datum. */
  above: Value<"m">;
}

/**
 * Holds while the craft is about a body, as a {@link PlanCondition}: it has
 * entered the body's sphere of influence.
 *
 * @category Flight plan
 */
export interface PlanBodyCondition extends PlanConditionHold {
  /** Names this as the craft being about a body. */
  kind: "body";
  /** The body the craft is about. */
  body: string;
}

/**
 * Met when the flight ends on the ground, as a
 * {@link PlanCondition}.
 *
 * @category Flight plan
 */
export interface PlanLandedCondition {
  /** Names this as a landing. */
  kind: "landed";
  /** The body landed on. Any body when omitted. */
  body?: string;
}

/**
 * Holds while every condition in `of` does, as a {@link PlanCondition}.
 *
 * @category Flight plan
 */
export interface PlanAllCondition extends PlanConditionHold {
  /** Names this as a set of conditions that hold together. */
  kind: "all";
  /** The conditions that have to hold together. */
  of: readonly PlanCondition[];
}

/**
 * A condition on one predicted flight that is true or false at each moment, or
 * once over the whole flight. Useful for saying when a flight meets a contract
 * objective: the prediction reports the first time the condition has held, or
 * that it never does. Returned in an {@link ObjectiveMapping} by a contribution
 * to the Flight Plan's objectives slot.
 *
 * @category Flight plan
 */
export type PlanCondition =
  | PlanHeightCondition
  | PlanSpeedCondition
  | PlanOrbitCondition
  | PlanBodyCondition
  | PlanLandedCondition
  | PlanAllCondition;

/**
 * A condition a predicted flight meets, at a time since the flight began.
 *
 * @category Flight plan
 */
export interface PlanConditionMet {
  /** Names this as a condition that was met. */
  kind: "met";
  /** When the condition was met, or finished being held. */
  at: Value<"s">;
}

/**
 * A condition the predicted flight never meets, or that the prediction cannot
 * judge.
 *
 * @category Flight plan
 */
export interface PlanConditionNotMet {
  /** `missed` when the flight runs its course without meeting the condition, `unknown` when the prediction did not record what the condition reads or stopped on an error. */
  kind: "missed" | "unknown";
}

/**
 * The result of checking a {@link PlanCondition} over one predicted flight: the
 * time it is met, that the flight never meets it, or that the prediction cannot
 * say. Useful for showing the operator whether a plan reaches a contract
 * objective. Used by the Flight Plan's step cards and its header count.
 *
 * @category Flight plan
 */
export type PlanConditionResult = PlanConditionMet | PlanConditionNotMet;

/**
 * What a plan does about one contract objective: the condition that says when a
 * flight meets it and, where one exists, the plan step that does the work of
 * it. The result of an {@link ObjectiveMapper}.
 *
 * @category Flight plan
 */
export interface ObjectiveMapping {
  /** The condition a predicted flight meets when it reaches the objective. */
  condition: PlanCondition;
  /** The step Add step offers for the objective, a kind of {@link PlanStepKind} with its inputs filled in. Absent when no step kind does the work. */
  step?: {
    kind: string;
    inputs: Readonly<Record<string, PlanStepValue>>;
  };
}

/**
 * Turns one objective into an {@link ObjectiveMapping}, or `undefined` for an
 * objective the Flight Plan cannot predict. A contract objective is mapped by
 * `map` and a mission objective by `mapTest`. Useful for an Uplink that teaches
 * the plan the objective types of its own mod. The entry of the Flight Plan's
 * objectives contribution slot.
 *
 * @category Flight plan
 */
export interface ObjectiveMapper {
  /** The game's class names of the contract objectives the mapper answers for, as `ParameterType` on the objective. Empty for a mapper that answers only for mission tests. */
  types: readonly string[];
  /** The mapping for a contract objective whose type is one of `types`, or `undefined` when this objective cannot be predicted. */
  map(objective: CareerContractParameter): ObjectiveMapping | undefined;
  /** The game's class names of the mission objective tests the mapper answers for, as `kind` on {@link MissionObjectiveTest}. Absent for a mapper that answers only for contract objectives. */
  testKinds?: readonly string[];
  /** The mapping for a mission objective whose test is one of `testKinds`, or `undefined` when this test cannot be predicted and the objective is left to a step the operator marks done. */
  mapTest?(test: MissionObjectiveTest): ObjectiveMapping | undefined;
}

/**
 * One labelled reading in a step's detail view. Useful for a figure that is
 * a state rather than a curve, such as how long a step is out of contact.
 * Returned by a contribution to the Flight Plan's step meters slot.
 *
 * @category Flight plan
 */
export interface StepMeterEntry {
  /** The step kind id the reading belongs to, a list of ids, or `"*"` for every step. */
  step: string | readonly string[];
  /** What the reading is, in a word or two. */
  label: string;
  /** The reading as written for the operator, unit included. */
  value: string;
  /**
   * Writes the reading for the step it is shown on, from the stretch of game
   * time the prediction spends on that step, in place of `value`. Returns
   * `undefined` for a step with nothing to say, which then shows no reading.
   * Called each time the step's detail is drawn, so it may read what has
   * changed since the entry was registered.
   */
  valueFor?: (stretch: { from: number; to: number }) => string | undefined;
  /**
   * Writes the reading from the step it is shown on as well as its stretch,
   * for a reading that depends on what the step's inputs hold, such as the
   * body a scan step is for. Takes the place of `valueFor` when both are given.
   * Returns `undefined` for a step with nothing to say. The stretch's `devices`
   * are the craft's switchable devices as the run the screen reads has them, in
   * game seconds, absent where no model declares a device.
   */
  valueForStep?: (
    step: {
      id: string;
      kind: string;
      inputs: Readonly<Record<string, PlanStepValue>>;
    },
    stretch: { from: number; to: number; devices?: readonly PlanDevice[] },
  ) => string | undefined;
  /**
   * Words for the pointer's tip on the reading, which a screen reader also reads
   * after it, such as a duration spelled whole. Called
   * for the step the reading is shown on, as `valueForStep` is. Returns
   * `undefined` for a reading with nothing more to say.
   */
  hintForStep?: (
    step: {
      id: string;
      kind: string;
      inputs: Readonly<Record<string, PlanStepValue>>;
    },
    stretch: { from: number; to: number; devices?: readonly PlanDevice[] },
  ) => string | undefined;
  /** How alarming the reading is. Neutral when omitted. */
  tone?: Tone;
  /** The mod's name, as for {@link FigureEntry.source}. */
  source?: string;
}

declare module "./types" {
  interface SlotRegistry {
    /**
     * Content for the operator in live mode, which is on whenever no other
     * mode is. The augment's `label` names the section. Passes
     * {@link ModeSectionProps}.
     */
    "mode-sections.live": ModeSectionProps;
    /**
     * Content for the operator in planning mode, while a craft is in the
     * vehicle editor. The augment's `label` names the section. Passes
     * {@link ModeSectionProps}.
     */
    "mode-sections.planning": ModeSectionProps;
    /**
     * Content for the operator in replay mode, while a recorded flight plays
     * back. The augment's `label` names the section. Passes
     * {@link ModeSectionProps}.
     */
    "mode-sections.replay": ModeSectionProps;
  }
  interface ContributionRegistry {
    /** Step kinds for the Flight Plan's Add step list, each a {@link PlanStepKind}. Name no `deps`: a kind does not change with the flight. */
    "flight-plan.steps": { entry: PlanStepKind };
    /** Charts in a step's detail view, each a {@link StepFigureEntry}. Core draws the chart over the step and shades the spread across a prediction's runs. Name no `deps`: an entry names its Topics, which core reads. */
    "flight-plan.step-figures": { entry: StepFigureEntry };
    /** Labelled readings in a step's detail view, each a {@link StepMeterEntry}. */
    "flight-plan.step-meters": { entry: StepMeterEntry };
    /** Charts over the whole plan, in a tab each category, each a {@link PlanFigureEntry}. */
    "flight-plan.plan-figures": { entry: PlanFigureEntry };
    /**
     * Steps placed at the head of the Flight Plan, each a
     * {@link PinnedPlanStep}, in the order contributed. Name the Topics the
     * steps follow in `deps`.
     */
    "flight-plan.pinned-steps": { entry: PinnedPlanStep };
    /**
     * Mappers from an objective to the condition that says when a
     * flight meets it, each an {@link ObjectiveMapper}. Core answers for the
     * stock and FinePrint objective types, and the Making History Uplink for
     * its mission tests. Name no `deps`: a mapper reads the
     * objective it is given.
     */
    "flight-plan.objectives": { entry: ObjectiveMapper };
  }
}

interface ModeState {
  modes: Map<string, ModeDefinition>;
  listeners: Set<() => void>;
  version: number;
}

const MODES_KEY = "__GONOGO_MODES__" as const;

function state(): ModeState {
  const g = globalThis as typeof globalThis & {
    [MODES_KEY]?: ModeState;
  };
  g[MODES_KEY] ??= { modes: new Map(), listeners: new Set(), version: 0 };
  return g[MODES_KEY];
}

/**
 * Declares a mode, with its name, when it is on and its timeline. Useful for
 * an Uplink whose mod shows the dashboard something other than the live game,
 * such as a simulation. Call it once, when the module loads. Registering an
 * id again replaces the earlier mode. Core registers `live`, `planning` and `replay`.
 *
 * @category Modes
 */
export function registerMode(def: ModeDefinition): void {
  const s = state();
  s.modes.set(def.id, def);
  s.version += 1;
  for (const l of s.listeners) l();
}

/**
 * Every registered mode, lowest `order` first. Useful for testing that an
 * Uplink's mode registered.
 *
 * @category Modes
 */
export function getModes(): ModeDefinition[] {
  return [...state().modes.values()].sort(
    (a, b) => (a.order ?? 50) - (b.order ?? 50),
  );
}

/**
 * Every registered mode, lowest `order` first, read again when one registers.
 * Used by the app to find the mode that is on.
 *
 * @category Modes
 */
export function useModes(): ModeDefinition[] {
  const s = state();
  const version = useSyncExternalStore(
    (cb) => {
      s.listeners.add(cb);
      return () => s.listeners.delete(cb);
    },
    () => s.version,
    () => s.version,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` moves when a mode registers, which is when the list must be read again
  return useMemo(() => getModes(), [version]);
}

/**
 * One sample a mode's source supplies: a Topic's whole payload and the moment
 * it is true at. Part of a {@link ModeSourceOutput}.
 *
 * @category Modes
 */
export interface ModeSample {
  /** The Topic id. Any Topic about the game; never one of the dashboard's own (`mode.`, `system.`, `host.`, `settings.`). */
  topic: string;
  /** The moment the payload is true at, in UT seconds. */
  validAt: number;
  /** The Topic's payload, with every field the contract gives it. */
  payload: unknown;
  /**
   * Whether the craft the payload describes is coasting on rails or under
   * physics at that moment, as the game states it for a live sample. A
   * reckoner carries a sample forward only when it is on rails. Leave it out
   * for a Topic that describes no craft.
   */
  quality?: Quality;
  /**
   * How far each figure of the payload may be from what is given, for a
   * source whose values are a model's: the low and high ends, in the unit the
   * figure itself has, keyed by dotted path from the payload root (such as
   * `latitude`). A prediction flown several times over gives the least and the
   * greatest of its runs. Each end is a hard bound. A reading of the sample
   * carries them in `from.bands`.
   */
  bands?: Readonly<Record<string, { lo: number; hi: number }>>;
}

/**
 * The runs of a result a mode's source is still working out, each with its path
 * so far. Useful for showing the operator a prediction as it forms. Used by a
 * map, which draws each path as it grows. Passed in
 * {@link ModeSourceOutput.forming}.
 *
 * A path here counts in no figure. Its run leaves `paths` when it ends and is
 * then one of {@link ModeSourceOutput.runs}.
 *
 * @category Modes
 */
export interface ModeForming {
  /** True while the rest of the output is still the result before the one being worked out. */
  superseded: boolean;
  /** The runs not yet finished that have somewhere to show, on the body the craft starts about. */
  paths: readonly {
    /** True for the run every tile will read. */
    main?: boolean;
    /** Where the craft has been so far in the run, in time order, in degrees. */
    places: readonly { latitude: number; longitude: number }[];
  }[];
}

/**
 * One alternative run of the craft, for a source that holds several, as a
 * prediction flown many times with its inputs varied does. Passed in
 * {@link ModeSourceOutput.runs}.
 *
 * @category Modes
 */
export interface ModeRun {
  /**
   * The share of the likelihood the run stands for, where the whole of what
   * the source will send adds up to 1: a source sending a hundred equally
   * likely runs gives each 0.01. A widget that draws the runs counts each by
   * its weight, and takes the total it has been given so far as how complete
   * the picture is. Absent counts as 1.
   */
  weight?: number;
  /** True where the run ends with the craft down on a body, at the place of its last sample. A widget that draws where the runs come down counts only these. Absent is not known, and is not counted. */
  landed?: boolean;
  /** Each switchable device of the craft as the run has it, by game time. A screen that hands the plan to an Uplink's planning component passes these on as the run's `devices`. */
  devices?: readonly PlanDevice[];
  /** The stretch each step of the plan covers in this run, as `ModeSourceOutput.steps` states it for the run the screen reads. A screen that hands the plan to an Uplink's planning component passes these on as the run's `steps`. Absent is not known, and is not the same as a run that meets no step. */
  steps?: readonly {
    id: string;
    kind: string;
    fromUt: number;
    toUt: number;
    unknown?: boolean;
    unmet?: boolean;
  }[];
  /** The run's samples, in any order, of any Topic about the craft. A run need not have every Topic or every field: one that gives only the craft's place is drawn as a path. */
  samples: readonly Pick<ModeSample, "topic" | "validAt" | "payload">[];
}

/**
 * A stretch of a mode's timeline the Timeline shades, such as the time a craft
 * cannot be reached. Part of a {@link ModeSourceOutput}.
 *
 * @category Modes
 */
export interface ModeBand {
  /** The first moment of the stretch, in UT seconds. */
  startUt: number;
  /** The last moment of the stretch. */
  endUt: number;
  /** What the stretch is, shown on hover and read by a screen reader, such as "No contact". With {@link ModeBand.endLabel} it names how the stretch begins, such as "Loss of signal". */
  label: string;
  /** How the stretch ends, such as "Acquisition of signal". Where given, the Timeline writes `label` with the time of `startUt`, then this with the time of `endUt`. Absent, the Timeline writes `label` alone, with no times. */
  endLabel?: string;
  /** True where the stretch has not ended by the last moment the source covers. The Timeline draws it open to the end of its track and writes no time after `endLabel`, which then says that there is no end. Absent or false for a stretch that ends at `endUt`. */
  open?: boolean;
  /** How the stretch is coloured: `no-go` for a stretch the operator cannot work in, `caution` for one that needs care. The Timeline shades its track line in this colour over the stretch. Not drawn where `routine` or `notKnown` is true. */
  tone: "no-go" | "caution";
  /** True for a stretch that is an ordinary part of the flight, such as time out of contact behind a body: the Timeline shades its track line darker, behind every other stretch. */
  routine?: boolean;
  /** True for a stretch the source can say nothing of, such as one whose contact cannot be predicted: the Timeline hatches its track line, in front of a routine stretch and behind one drawn in a tone. */
  notKnown?: boolean;
}

/**
 * Everything a mode's source supplies for the stretch of time it covers: the
 * samples, and the timeline they lie on. Passed to
 * {@link ModeSourceContext.publish}.
 *
 * @category Modes
 */
export interface ModeSourceOutput {
  /** The first moment covered, in UT seconds. */
  startUt: number;
  /** The last moment covered. At or before `startUt` when there is nothing to show, with `noTimeline` saying why. */
  endUt: number;
  /** The samples, in any order. Each Topic is read as its newest sample at or before the moment on screen. */
  samples: readonly ModeSample[];
  /**
   * Alternative runs of the craft beside the one in `samples`, which is the
   * run every tile reads. A tile that draws the runs themselves is given
   * them; a tile that reads a figure is given the least and greatest of them
   * as that figure's band, unless a sample states its own. A source may
   * publish again with more runs as they are worked out: where `samples` and
   * `frames` are the same arrays as before, only the runs are replaced, and
   * what is on screen stays as it is.
   */
  runs?: readonly ModeRun[];
  /**
   * The runs still being worked out, while the result is not finished. Absent
   * once it is, and from a source that publishes finished results alone.
   */
  forming?: ModeForming;
  /**
   * Frames recorded off the stream, each the exact text the mod sent, in any
   * order. Useful for a recording, which is played back as it was received,
   * events included. They are shown beside `samples`. A frame of one of the
   * dashboard's own Topics is left out.
   */
  frames?: readonly string[];
  /** The speeds the Timeline can play at, as multiples of real time. Absent offers the mod's own. */
  rates?: readonly number[];
  /**
   * Moments the operator can jump to, such as each stage of a recorded flight.
   * When the labels cannot all be printed, a mark with a higher `priority` is
   * placed first; one with none counts as 0. A mark with a `tone` is drawn in
   * that state's colour: `"caution"` for a condition and `"no-go"` for a
   * failure, which a Timeline never merges with another mark.
   */
  marks?: readonly {
    ut: number;
    label: string;
    priority?: number;
    tone?: "caution" | "no-go";
    /** The latest the moment can arrive, where `ut` is the earliest and the moment is a range. Absent for a moment that is one figure. */
    latestUt?: number;
    /** True for a moment that may never come, such as a condition only some predicted flights reach. The Timeline draws it at `ut` like any other mark, and shades no range for it. */
    possible?: boolean;
  }[];
  /** Stretches of the timeline the Timeline shades, such as the time the craft is out of contact. */
  bands?: readonly ModeBand[];
  /**
   * Where the star is straight overhead on the body the craft is about, in
   * degrees, at moments along the timeline, in time order. A widget that
   * needs the sun's place at a moment between two of them reads it by
   * interpolating. Absent where the source does not work the sun out.
   */
  subsolar?: readonly { ut: number; latitude: number; longitude: number }[];
  /**
   * The stretch of the timeline each step of the plan covers, in step order,
   * each from the moment the step before it was met (the start for the first)
   * to the moment it was met, or to the end of the timeline for a step the
   * run was still in. `unmet` is true on the stretch of a step the run was
   * still in, whose `toUt` is no moment the step was met, and absent on a step
   * that was met. A step the run never reached is left out. Absent where the
   * source does not work them out.
   */
  steps?: readonly {
    id: string;
    kind: string;
    fromUt: number;
    toUt: number;
    unknown?: boolean;
    unmet?: boolean;
  }[];
  /** The moment that counts as T+0, so times read as mission time. */
  launchUt?: number;
  /** Why there is nothing to show, such as "No recording chosen". */
  noTimeline?: string;
}

/**
 * What a mode's source is given while its mode is on. Passed to
 * {@link ModeSource.start}.
 *
 * @category Modes
 */
export interface ModeSourceContext {
  /** The mode's inputs when the source started, by key. The source is started again when one changes. */
  inputs: Readonly<Record<string, string>>;
  /**
   * Calls `onValue` with the newest live payload of `topic` now and each time
   * it changes, and with the moment that payload is true at, in UT seconds,
   * where it is known. Returns its own release. The value is the live game's
   * even while the mode answers for the craft.
   *
   * `current` is false when the value is not the craft's present state: the
   * last one known from before contact with the craft was lost, or one its
   * recorder sent later. Nothing is called at all while the Topic has never
   * arrived. A source must not read either case as "there is nothing": it
   * leaves what it last published standing until a current value says so.
   */
  watch: (
    topic: string,
    onValue: (
      payload: unknown,
      validAt: number | undefined,
      current: boolean,
    ) => void,
  ) => () => void;
  /** Replaces everything the mode shows with `output`. Refused, with the reason returned, when a sample lacks a field its Topic's contract gives it. */
  publish: (output: ModeSourceOutput) => string | undefined;
}

/**
 * The code that answers for the craft while its mode is on. It runs on the hosting screen only,
 * while its mode is on, and what it publishes reaches every station from
 * there. Passed to {@link registerModeSource}.
 *
 * @category Modes
 */
export interface ModeSource {
  /** Starts the source. Returns its own stop, which releases everything it watched. */
  start: (context: ModeSourceContext) => () => void;
}

const SOURCES_KEY = "__GONOGO_MODE_SOURCES__" as const;

function sources(): Map<string, ModeSource> {
  const g = globalThis as typeof globalThis & {
    [SOURCES_KEY]?: Map<string, ModeSource>;
  };
  g[SOURCES_KEY] ??= new Map();
  return g[SOURCES_KEY];
}

/**
 * Registers the source that answers for the craft while a mode is on, such
 * as a recorded flight. Useful for an Uplink whose mode shows the dashboard
 * values other than the live game's. Call it once, when the module loads.
 * Registering a mode again replaces the earlier source. Used by replay.
 *
 * @category Modes
 */
export function registerModeSource(mode: ModeId, source: ModeSource): void {
  sources().set(mode, source);
}

/**
 * The source registered for a mode, or `undefined` when none is. Useful for
 * testing that an Uplink's source registered.
 *
 * @category Modes
 */
export function getModeSource(mode: string): ModeSource | undefined {
  return sources().get(mode);
}

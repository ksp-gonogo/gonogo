import type { AlarmRequestedBy } from "@ksp-gonogo/components";

export type { AlarmRequestedBy };

export type AlarmState =
  /** Trigger condition not yet met. */
  | "pending"
  /** Time-based: UT is within the lead window, host has stepped warp down.
   *  Threshold-based: never used (no lead phase). */
  | "arming"
  /** Trigger condition just met: banner shows "FIRED", fade-out in a few seconds. */
  | "firing"
  /** Already-fired, kept briefly for visibility then removed. */
  | "fired";

export type ThresholdOp = ">" | ">=" | "<" | "<=" | "==" | "!=";

/**
 * Where a threshold is judged. The simulation judges every alarm; this picks
 * which readings it judges against.
 *
 * - `"command"`: what the command centre this screen commands from has been
 *   told, so the alarm fires when that place learns the condition holds, one
 *   signal delay after the craft passed it
 * - `"scet"`: the craft's own state, so the alarm fires when the craft reaches
 *   the condition
 *
 * Absent means `"command"`.
 */
export type AlarmVantage = "command" | "scet";

export interface TimeTrigger {
  kind: "time";
  /** KSP Universal Time at which the alarm fires, seconds. */
  ut: number;
  /**
   * Seconds before UT to step warp down. Default 10. Longer values give
   * the operator more time to pre-align; shorter ones minimise real-time
   * waste when timing isn't critical.
   */
  leadSeconds: number;
  /**
   * The maneuver node this alarm counts down to, and how many seconds before
   * the node's burn it fires. While it is set, `ut` follows the node's burn
   * time less `beforeSeconds` whenever the node is edited, and the alarm is
   * removed when the node is.
   *
   * `vesselId` names the craft the node belongs to, so the binding is only
   * followed while that craft is the active one. It is learned from the active
   * craft when the alarm is made, or on the first tick that can read it.
   */
  node?: { id: string; beforeSeconds: number; vesselId?: string };
}

/**
 * Whether this trigger is read at its own subject's vantage: the craft's own
 * clock and the craft's own state, upstream of the reveal gate.
 */
export function isAtSubjectVantage(trigger: AlarmTrigger): boolean {
  // A time alarm names no craft and no place. A universal time is the same
  // instant wherever it is watched from, so it is always read at its own
  // subject, the game, and there is no vantage to carry.
  if (trigger.kind === "time" || trigger.kind === "instant") return true;
  return trigger.kind === "threshold" && trigger.vantage === "scet";
}

export interface ThresholdTrigger {
  kind: "threshold";
  /** The value key the operator picked, as the picker and the row name it. */
  dataKey: string;
  /** Comparison operator. */
  op: ThresholdOp;
  /** Threshold value (numeric only in v1). */
  value: number;
  /**
   * Minimum seconds the condition must be sustained before firing. Lets
   * users gate noisy signals (e.g. altitude bobbing across a threshold).
   * 0 fires immediately on first match.
   */
  sustainSeconds: number;
  /** Where the comparison is judged. See {@link AlarmVantage}. */
  vantage?: AlarmVantage;
  /**
   * The Topic whose payload carries the value, as the wire spells a Topic
   * (`"vessel.flight"`). Required: the simulation judges every threshold, and
   * it addresses a reading as a Topic and a path into its payload.
   *
   * The flat {@link dataKey} cannot stand in for it. It is `topic + "." +
   * fieldPath` with nothing marking the join, and a Topic can have two segments
   * or three (`vessel.orbit.truth`), so splitting one back apart is a guess.
   */
  topic: string;
  /** The dotted path into {@link topic}'s payload (`"altitudeAsl"`). */
  fieldPath: string;
}

/**
 * Whether this alarm's `onFire` actions are meant to run aboard: held by the
 * mod and run in the frame the alarm fires, with no delay. Otherwise this
 * screen sends them when it learns of the fire, and they reach the craft one
 * signal delay later.
 *
 * Aboard only where the craft itself could have judged the condition in that
 * frame: a time, which a sequencer aboard keeps, or a SCET threshold on a
 * reading of the craft. A threshold judged against what the command centre
 * has been told fires a signal delay after the craft passed it, and one on the
 * game's own state (a career's funds) is not aboard any craft, so acting on
 * the craft in the same frame as either would carry the decision there
 * faster than light.
 */
export function actionsRunAboard(trigger: AlarmTrigger): boolean {
  if (trigger.kind === "time") return true;
  if (trigger.kind === "contract-parameter") return false;
  if (trigger.kind === "threshold" && !isAtSubjectVantage(trigger)) {
    return false;
  }
  return trigger.topic.startsWith("vessel.");
}

export type ContractParameterTargetState = "Complete" | "Failed";

/**
 * Fires when a specific parameter on a specific contract reaches the
 * target state. The simulation judges it against `career.status.contracts`:
 * the active contracts, then the recently completed and recently failed
 * ones, since the objective that finishes a contract moves it out of the
 * active list in the same step. The parameter is identified by its title
 * (string-equal) within the contract whose `id` matches.
 *
 * The trigger ignores the underlying numeric value and works on a
 * discrete state transition: "Incomplete → Complete" is the canonical
 * use case ("ping me when this objective is met"). A contract that
 * finished with the objective in another state, or left the career any
 * other way, makes the alarm unreachable.
 */
export interface ContractParameterTrigger {
  kind: "contract-parameter";
  contractId: string;
  /** Parameter title as emitted on `contracts.active[].parameters[].title`. */
  parameterTitle: string;
  /** State the parameter must reach. Default "Complete". */
  targetState: ContractParameterTargetState;
  /** Sustain seconds: typically 0 since the state is already discrete. */
  sustainSeconds: number;
}

/**
 * Follows a Topic's own universal time: the warp stops `leadSeconds` before the
 * instant the Topic publishes now, and the alarm fires when the game's clock
 * reaches it. The simulation reads the instant on every tick, so the alarm
 * re-aims when the Topic's instant moves.
 *
 * Always judged on the subject's own clock, so it carries no vantage.
 */
export interface InstantTrigger {
  kind: "instant";
  /** The Topic that carries the instant, as the wire spells a Topic. */
  topic: string;
  /** The dotted path to the universal time inside {@link topic}'s payload. */
  fieldPath: string;
  /** Seconds before the instant to stop the warp. */
  leadSeconds: number;
}

export type AlarmTrigger =
  | TimeTrigger
  | ThresholdTrigger
  | ContractParameterTrigger
  | InstantTrigger;

/**
 * Side-effect to dispatch when the alarm fires. Currently action-group only:
 * the operator picks a group and the host resolves it to that group's own
 * command at fire time. Lives alongside the visual fire event so the central
 * alarm pipeline (warp dewarp ramp, cross-screen acknowledge) covers the
 * action-group dispatch automatically.
 *
 * Discriminated union from the start so future trigger-style side
 * effects (kOS run, log-and-move-on, emit-peer-message etc.) can be
 * added without churning consumers.
 */
export type AlarmFireAction = {
  kind: "action-group";
  /**
   * Which group to fire, as `actionGroupIdOf` spells it: a stock singleton's
   * name (`"SAS"`, `"Stage"`) or `AG<index>` for a custom.
   *
   * The index rather than the name on the custom half, for the reason that
   * function's own doc gives: two AGX groups can share a display name, and a
   * player naming one "Stage" would otherwise resolve to the stock Stage and
   * drop a stage off the vessel.
   */
  action: string;
};

/** The plan step an alarm belongs to, on the craft the plan was applied to. */
export interface AlarmOwner {
  /** The game save the craft is in, by its folder name: copied saves share vessel ids. */
  save: string;
  plan: string;
  step: string;
  vessel: string;
  /** The craft's launch time, so a craft launched again from the same plan is a new flight with its own alarms. Absent while it is not known, as before lift-off. */
  flight?: number;
  /** Which apply of the plan to the craft, so applying it again arms its alarms again. Absent reads as the first. */
  apply?: number;
}

/** One step of the plan the craft holds: the step it belongs to, the group an armed step fires, and how the craft tells it has ended. */
export interface PlanAlarmWant {
  step: string;
  name: string;
  /** The group an armed Action group step fires. Absent for a step that only moves the plan on. */
  group?: number;
  trigger: AlarmTrigger;
  /** The step as the upload sends it, less the alarm id and its end, which the host fills in. */
  aboard: Omit<
    import("@ksp-gonogo/sitrep-sdk").PlanUploadStep,
    "id" | "endedAtUt"
  >;
}

/** Where a plan's alarms belong: the plan, the craft it is applied to, and that craft's flight. */
export type PlanAlarmScope = Omit<AlarmOwner, "step">;

export interface Alarm {
  id: string;
  name: string;
  /** How many of the player's edits to this alarm's copy in the game's alarm clock this list has taken. */
  gameEditsSeen?: number;
  /**
   * The save the alarm was armed in, as the game names its folder, read off the
   * roster row the first time the simulation holds it. Absent until then. An
   * alarm is only ever armed in the save it names.
   */
  save?: string;
  notes?: string;
  trigger: AlarmTrigger;
  state: AlarmState;
  /** Source of the alarm: "main" or a peer id. */
  createdBy: string;
  /**
   * The Uplink that asked for this alarm, when one did.
   *
   * Orthogonal to {@link createdBy}, which answers "which screen made it" and
   * is a peer id for anything a station added. An Uplink widget on a station
   * produces both: the station's peer id here, and the Uplink there.
   */
  requestedBy?: AlarmRequestedBy;
  /** The event this alarm was set for, when a warp-to choice set it: asking for the same event again moves this row. */
  eventKey?: string;
  /**
   * The plan step that armed this alarm, when one did: an Action group step of
   * the plan applied to a craft, which asks the craft to fire its group when
   * the step's condition holds. Such an alarm is held and armed like any other
   * but is not listed, announced or given a warp lead, and goes with the plan.
   */
  owner?: AlarmOwner;
  /** Wall-clock `Date.now()` when created. */
  createdAt: number;
  /**
   * The view-clock UT at which this screen learned the simulation fired the
   * alarm, which opens the banner's firing window. Null until then.
   */
  matchSinceUT?: number | null;
  /**
   * The UT the simulation fired the alarm at, as distinct from
   * {@link matchSinceUT}, the UT this screen learned of it. Under signal delay
   * the two are far apart, and "when did it happen" is the number the operator
   * wants. Undefined until the alarm fires.
   */
  eventUT?: number;
  /** The timeline the mod stated when the alarm fired, which only another one takes it back from. */
  firedTimeline?: number;
  /** The run of the game the mod stated when the alarm fired. Timelines count from the start of each run, so a fire is only comparable with a timeline of the same run. */
  firedBoot?: string;
  /**
   * For a trigger that follows a Topic's instant: the instant the simulation
   * last read, which is what the alarm is waiting for now. Undefined for every
   * other kind and until the simulation has read one.
   */
  followedUT?: number;
  /**
   * Optional side effects fired in order when the alarm transitions to
   * `firing`. Errors are swallowed at the host boundary so one failed
   * action doesn't block the alarm itself or the rest of the list.
   */
  onFire?: AlarmFireAction[];
  /**
   * Set when this alarm fired without its `onFire` actions being dispatched,
   * because the fire was discovered rather than watched: a notice replayed to
   * a screen that was not running when the alarm fired. A command sent now for
   * a condition met arbitrarily long ago is not a late action but the wrong
   * one.
   */
  actionsWithheld?: true;
  /** Set when warp was brought down for this fire, so the notice can say so. */
  stoppedWarp?: boolean;
}

export interface AlarmWarpState {
  /** KSP warp-rate index. 0 = realtime. */
  index: number;
  /** Numeric multiplier corresponding to the index. */
  rate: number;
  /** "HIGH" | "LOW": matches the wire's warp mode when known. */
  mode: "HIGH" | "LOW" | "UNKNOWN";
}

export interface AlarmSnapshot {
  alarms: Alarm[];
  /**
   * Latest KSP universal time we've observed on the wire, seconds.
   * Stations use this to render the T-minus countdown against an
   * authoritative source without subscribing to t.universalTime themselves.
   */
  ut: number | null;
  warp: AlarmWarpState;
  /**
   * Non-null when warp is elevated and no alarm or recent user-initiated
   * warp-change explains it. `detectedAtUT` is the UT at detection, so the
   * banner can age it out. Cleared when warp returns to 0 or the user
   * explicitly acks.
   */
  unscheduledWarp: { index: number; detectedAtUT: number } | null;
  /**
   * Active "warp to next alarm" session. The host steps the warp ladder
   * up/down each tick so that game-time-remaining never falls below
   * `warpSafetyMarginSeconds` of real-time, guaranteeing the alarm's
   * arming window is reachable. Null when no session is active.
   *
   * `targetRate` is what that rung runs at on this install, or null while
   * nothing has said. It rides the snapshot so a station never looks a rung up
   * in a ladder of its own: the rung numbers are shared, the rates behind them
   * belong to whichever game the host is connected to.
   */
  warpTo: {
    alarmId: string;
    targetIndex: number;
    targetRate: number | null;
  } | null;
  /**
   * Set while the game's newly active craft has sent nothing yet and its first
   * signal is expected: the craft's name and the one-way delay its signal takes
   * to arrive. The delay is the real figure once the craft's own is known, else
   * an estimate (`estimated`), else null. Absent when no craft was switched to,
   * when the first signal has arrived, and when there is no route to the craft
   * or the delay is too short to be worth a wait.
   */
  firstSignal?: {
    vesselName: string;
    owltSeconds: number | null;
    estimated: boolean;
  } | null;
  /**
   * Real-time buffer (seconds) the warp-to controller leaves between the
   * current rate and the alarm's lead window. Higher = more pessimistic /
   * earlier step-down. Configurable from the banner.
   *
   * The floor, not the whole margin: on a delayed craft the controller uses
   * `max(this, owlt)`, because the operator's view is one signal delay behind
   * and a warp window cannot be aborted from inside. See
   * `WarpControl.computeWarpToIndex`.
   */
  warpSafetyMarginSeconds: number;
  /**
   * One-way signal delay to the craft, seconds, when the controller is holding
   * open more room than the setting above asks for. Absent on a LAN session,
   * and absent from a snapshot minted by a host that predates it.
   *
   * Reported so the banner can say why the ladder is running slower than the
   * number in the operator's own box: a control that is silently overridden
   * reads as a broken control.
   */
  owltSeconds?: number;
  /**
   * Why the simulation would not arm a SCET alarm, keyed by alarm id, in the
   * mod's own words. Absent when nothing has been refused, and null on a
   * station, whose peer link carries an absent field as null.
   *
   * The refusal is the only way a client learns a Topic cannot be read
   * pre-reveal: what a SCET threshold may be armed against is a table inside
   * the mod and nothing publishes it, so the picker can offer a Topic the
   * simulation turns down. Carried on the snapshot so the row can say so,
   * rather than sitting armed-looking and never firing, which an operator
   * cannot tell apart from a condition that simply has not come due.
   */
  scetArmRefusals?: Record<string, string> | null;
  /**
   * Why an alarm's `onFire` list did not all reach the wire the last time it
   * fired, keyed by alarm id. Absent when nothing has been refused.
   *
   * An action group is toggled by sending its inverse as an absolute set, so a
   * fire whose `vessel.control` reading is held has nothing current to invert
   * and sends nothing. Without this the alarm reads `fired` while the gear sits
   * exactly where it was, and the row gives the operator no way to connect the
   * two.
   */
  onFireRefusals?: Record<string, string>;
  /**
   * The ids of alarms the simulation holds as unreachable: the craft the
   * condition watches no longer exists, so they can never come due. Absent when
   * there are none.
   *
   * Only the simulation knows a craft is gone. Without this the row reads
   * `pending` for ever, like an alarm whose condition has not come due yet.
   */
  scetUnreachable?: string[];
  /**
   * The ids in the game's own alarm clock of the copies the mod holds of this
   * list's alarms, which the list already shows once. Absent when there are
   * none.
   */
  scetGameCopyIds?: number[];
  /**
   * Alarms the simulation holds that this list does not: armed by another
   * screen, or by an Uplink for itself. Absent when there are none.
   */
  scetForeign?: ForeignScetAlarm[];
  /**
   * Foreign alarms that have fired and not been acknowledged here, by id. The
   * name, vantage and condition come off the matching `scetForeign` row, so the
   * redaction rule applies to an announcement exactly as it does to the row.
   * Absent when there are none.
   */
  scetForeignFired?: ForeignScetFire[];
  /**
   * How many of this list's alarms the simulation cancelled because the player
   * switched to another craft, counted until the operator acknowledges it.
   * Absent when there is nothing to tell. A cancelled alarm leaves the list
   * with no row, so this is the only place the operator learns of it.
   */
  alarmsCancelled?: { count: number };
}

/**
 * An alarm on the simulation's roster that this list does not hold, as the
 * roster states it. Removing one disarms it; nothing else here can change it.
 */
export interface ForeignScetAlarm {
  id: string;
  name: string;
  /** The vantage it was armed from, in the `"ground:<name>"` / `"vessel:<guid>"` vocabulary. */
  armedBy: string;
  state: "armed" | "fired" | "unreachable";
  /** The UT it fired at, as the roster holds it for a fired alarm; null otherwise. */
  firedAtUt?: number | null;
  /** What it watches, or null when the row carried a condition this side cannot read or was withheld. */
  condition: ForeignScetCondition | null;
  /**
   * Whether the simulation kept this alarm's name and condition from this
   * screen, because it was armed at another vantage. See `ScetAlarm.withheld`.
   */
  withheld: boolean;
}

/** A foreign alarm's fire, awaiting acknowledgement on this screen. */
export interface ForeignScetFire {
  id: string;
  /** The UT it fired at, on the clock of the vantage that armed it. */
  firedAtUt: number;
}

export type ForeignScetCondition =
  | { kind: "time"; ut: number }
  | {
      kind: "threshold";
      topic: string;
      fieldPath: string;
      op: ThresholdOp;
      value: number;
    }
  | { kind: "contract-parameter"; parameterTitle: string }
  | { kind: "instant"; topic: string; fieldPath: string; ut: number };

export const DEFAULT_LEAD_SECONDS = 10;
export const DEFAULT_SUSTAIN_SECONDS = 0;
export const DEFAULT_WARP_SAFETY_MARGIN_SECONDS = 10;
export const MIN_WARP_SAFETY_MARGIN_SECONDS = 1;
export const MAX_WARP_SAFETY_MARGIN_SECONDS = 120;

const ALARM_STATES: readonly AlarmState[] = [
  "pending",
  "arming",
  "firing",
  "fired",
];

const THRESHOLD_OPS: readonly ThresholdOp[] = [
  ">",
  ">=",
  "<",
  "<=",
  "==",
  "!=",
];

/**
 * A saved alarm in today's shape, or null for anything else, which is dropped
 * rather than converted.
 */
export function parseAlarm(raw: unknown): Alarm | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.name !== "string") return null;
  if (typeof r.createdBy !== "string" || typeof r.createdAt !== "number") {
    return null;
  }
  const state = ALARM_STATES.find((known) => known === r.state);
  const trigger = parseTrigger(r.trigger);
  if (state === undefined || trigger === null) return null;
  return {
    id: r.id,
    name: r.name,
    notes: typeof r.notes === "string" ? r.notes : undefined,
    trigger,
    state,
    createdBy: r.createdBy,
    requestedBy: parseRequestedBy(r.requestedBy),
    eventKey: typeof r.eventKey === "string" ? r.eventKey : undefined,
    ...(parseOwner(r.owner) ? { owner: parseOwner(r.owner) } : {}),
    createdAt: r.createdAt,
    save: typeof r.save === "string" && r.save !== "" ? r.save : undefined,
    gameEditsSeen:
      typeof r.gameEditsSeen === "number" ? r.gameEditsSeen : undefined,
    matchSinceUT: typeof r.matchSinceUT === "number" ? r.matchSinceUT : null,
    eventUT: typeof r.eventUT === "number" ? r.eventUT : undefined,
    ...(typeof r.firedTimeline === "number"
      ? { firedTimeline: r.firedTimeline }
      : {}),
    ...(typeof r.firedBoot === "string" && r.firedBoot !== ""
      ? { firedBoot: r.firedBoot }
      : {}),
    onFire: parseOnFire(r.onFire),
    ...(r.actionsWithheld === true ? { actionsWithheld: true } : {}),
    ...(r.stoppedWarp === true ? { stoppedWarp: true } : {}),
  };
}

function parseNodeBinding(raw: unknown): TimeTrigger["node"] | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const n = raw as Record<string, unknown>;
  if (typeof n.id !== "string" || n.id === "") return undefined;
  if (typeof n.beforeSeconds !== "number") return undefined;
  return {
    id: n.id,
    beforeSeconds: n.beforeSeconds,
    ...(typeof n.vesselId === "string" && n.vesselId !== ""
      ? { vesselId: n.vesselId }
      : {}),
  };
}

/**
 * A trigger the simulation can be asked to watch, or null for one it cannot:
 * an unknown kind, a missing field, or a threshold with no Topic address.
 *
 * Also the check on a trigger arriving from a station, which this code did not
 * construct.
 */
export function parseTrigger(raw: unknown): AlarmTrigger | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  if (t.kind === "time") {
    if (typeof t.ut !== "number" || typeof t.leadSeconds !== "number") {
      return null;
    }
    const node = parseNodeBinding(t.node);
    return {
      kind: "time",
      ut: t.ut,
      leadSeconds: t.leadSeconds,
      ...(node ? { node } : {}),
    };
  }
  if (t.kind === "threshold") {
    const op = THRESHOLD_OPS.find((known) => known === t.op);
    if (
      op === undefined ||
      typeof t.dataKey !== "string" ||
      typeof t.value !== "number" ||
      typeof t.sustainSeconds !== "number" ||
      typeof t.topic !== "string" ||
      t.topic === "" ||
      typeof t.fieldPath !== "string" ||
      t.fieldPath === ""
    ) {
      return null;
    }
    return {
      kind: "threshold",
      dataKey: t.dataKey,
      op,
      value: t.value,
      sustainSeconds: t.sustainSeconds,
      vantage: t.vantage === "scet" ? "scet" : "command",
      topic: t.topic,
      fieldPath: t.fieldPath,
    };
  }
  if (t.kind === "instant") {
    if (
      typeof t.topic !== "string" ||
      t.topic === "" ||
      typeof t.fieldPath !== "string" ||
      t.fieldPath === "" ||
      typeof t.leadSeconds !== "number"
    ) {
      return null;
    }
    return {
      kind: "instant",
      topic: t.topic,
      fieldPath: t.fieldPath,
      leadSeconds: t.leadSeconds,
    };
  }
  if (t.kind === "contract-parameter") {
    if (
      typeof t.contractId !== "string" ||
      typeof t.parameterTitle !== "string" ||
      (t.targetState !== "Complete" && t.targetState !== "Failed") ||
      typeof t.sustainSeconds !== "number"
    ) {
      return null;
    }
    return {
      kind: "contract-parameter",
      contractId: t.contractId,
      parameterTitle: t.parameterTitle,
      targetState: t.targetState,
      sustainSeconds: t.sustainSeconds,
    };
  }
  return null;
}

/**
 * The Uplink provenance off a persisted or wire record, or undefined for an
 * alarm nobody asked for on the operator's behalf.
 *
 * Checked field by field rather than asserted, the same posture `readFiredNotice`
 * takes in `ScetAlarmBridge`: what arrives here is localStorage or a peer
 * message, neither of which this code wrote. A record missing any of the three
 * is dropped whole rather than half-kept, because a row that says "requested by"
 * and cannot say by whom is worse than one that says nothing.
 */
function parseOwner(raw: unknown): AlarmOwner | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.plan !== "string" ||
    typeof r.step !== "string" ||
    typeof r.vessel !== "string"
  )
    return undefined;
  return {
    save: typeof r.save === "string" ? r.save : "",
    plan: r.plan,
    step: r.step,
    vessel: r.vessel,
    /* A stored launch time of 0 stands for one that was not known. */
    ...(typeof r.flight === "number" && r.flight !== 0
      ? { flight: r.flight }
      : {}),
    ...(typeof r.apply === "number" ? { apply: r.apply } : {}),
  };
}

function parseRequestedBy(raw: unknown): AlarmRequestedBy | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.uplinkId !== "string" || r.uplinkId === "") return undefined;
  if (typeof r.uplinkName !== "string" || r.uplinkName === "") return undefined;
  if (typeof r.key !== "string" || r.key === "") return undefined;
  return { uplinkId: r.uplinkId, uplinkName: r.uplinkName, key: r.key };
}

function parseOnFire(raw: unknown): AlarmFireAction[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items: unknown[] = raw;
  const out: AlarmFireAction[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    if (Reflect.get(item, "kind") !== "action-group") continue;
    const action: unknown = Reflect.get(item, "action");
    if (typeof action === "string") out.push({ kind: "action-group", action });
  }
  return out.length > 0 ? out : undefined;
}

import { logger } from "@ksp-gonogo/logger";
import {
  ACTION_GROUP_KIND,
  type AeroRef,
  type Arrival,
  actionGroupOf,
  type Balance,
  balanceOf,
  type CoastAnswer,
  carryStart,
  type FlightSourceRef,
  type FramedRun,
  feasibilityOf,
  flightSpan,
  flownDrawnRuns,
  judgedRuns,
  loadEphemeris,
  loadOrientations,
  type ModelGap,
  NO_PROVIDER,
  type PathSource,
  type PilotEvent,
  type PlanStep,
  type Prediction,
  type PredictionClient,
  type PredictionInput,
  type ProviderModule,
  predictedOnce,
  type RunDevice,
  type RunOutcome,
  refusedBeforeLastStep,
  SolarSystem,
  type StepFeasibility,
  type StepOrbit,
  settlesPropellant,
  type TrackPoint,
  type WaitEndRef,
  type WithdrawablePathSource,
} from "@ksp-gonogo/prediction";
import {
  type LayerSummary,
  PACKED_POINT_BYTES,
  stampedModeFrames,
} from "@ksp-gonogo/sitrep-client";
import {
  type CommsConfiguration,
  type CommsEditorLinks,
  type CommsGroundStations,
  type CommsOcclusion,
  type EditorCraft,
  type EditorLaunch,
  type EditorParts,
  type EditorPhysics,
  getPathSource,
  KspEditorFacility,
  type ModeForming,
  type ModeRun,
  type ModeSample,
  type ModeSourceContext,
  type ModeSourceOutput,
  type PlanDevice,
  type PlanningPilotEvent,
  type PlanningResourceMark,
  type PlanningResources,
  type PredictionControlRule,
  type PredictionGap,
  type PredictionModel,
  registerModeSource,
  Situation,
  type SystemBodies,
  setPathSource as setPagePathSource,
  subscribePathSource,
  type TrackingStationCatalog,
  unlessLocked,
  type VesselAttitude,
  type VesselControl,
  type VesselFlightModel,
  type VesselIdentity,
  type VesselManeuver,
  type VesselOrbit,
  type VesselParts,
  type VesselStructure,
  value,
  WarpMode,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import {
  getAeroModels,
  getFlightSources,
  getPilots,
  getPredictionModels,
  getWaitEnds,
  onAeroModelsChange,
  onFlightSourcesChange,
  onPilotsChange,
  onPredictionModelsChange,
  onWaitEndsChange,
  setPlanningPilotEvents as setPagePilotEvents,
  setPlanningResources as setPageResources,
} from "@ksp-gonogo/sitrep-sdk/registry";
import { writeQuantity } from "@ksp-gonogo/ui-kit";
import { useMemo, useRef, useSyncExternalStore } from "react";
import { heldBodyPlaces, systemPlacesKey } from "../liveRun/bodyPlaces";
import { type CommsModelSource, followCommsModel } from "../liveRun/commsModel";
import { atRest, standingSituation } from "../standingSituation";
import { STOCK_CUSTOM_GROUP_COUNT } from "../stockActionGroups";
import {
  bodiesOfPlan,
  knownKey,
  mapsKey,
  modelsNameBiomes,
  watchBiomeKnowledge,
  watchBiomes,
} from "./biomeMaps";
import {
  type ContactRelay,
  type ContactSpan,
  type ContactWorld,
  contactBands,
  contactInstants,
  contactsFor,
  contactWorld,
  hasAntenna,
  orientationGridSeconds,
  type PlanningContacts,
  uncertainSpans,
} from "./commsContacts";
import type {
  ContactSweeper,
  ContactSweepRound,
  ContactWorldInputs,
} from "./contactSweeps";
import { controlBands, runStoppedBy } from "./controlBands";
import {
  massDisagreement,
  type NoPrediction,
  num,
  padDvInSpace,
  predictionInput,
  relayCraftOf,
  systemOf,
  targetVesselsOf,
} from "./editorAdapter";
import {
  burnId,
  type FlightReadings,
  flightPredictionInput,
  type NoFlightPrediction,
  startAttitude,
} from "./flightAdapter";
import { askedOnce, heightsOnce } from "./gameAsks";
import { heldSize } from "./heldSize";
import { passLine, passTimer } from "./passTimes";
import {
  type LandingGround,
  type PlanningLanding,
  parachuteCount,
  summariseLanding,
} from "./planningLanding";
import { type PlanningShare, planningFromWire } from "./planningShare";
import { type PlanningTakeoff, summariseTakeoff } from "./planningTakeoff";
import {
  type ManeuverNodeWire,
  type PlanningFrameAsk,
  planningFrames,
} from "./predictedFrames";
import {
  closePrediction,
  rememberPrediction,
  thin,
} from "./predictionSnapshot";
import { relayGround } from "./relayGround";
import { roundedTo } from "./roundedTo";
import { stockCommsBuiltin, stockEditorBuiltin } from "./stockComms";
import { stockPowerModel } from "./stockPower";

/**
 * Where planning mode's prediction stands:
 *
 * - `"none"`: there is no craft, no plan, or no flight-model figures for the craft yet
 * - `"unsupported"`: the model cannot fly this craft, and `why` says which way
 * - `"running"`: a prediction for the craft and plan as they are now is being flown
 * - `"ready"`: `prediction` is for the craft and plan as they are now. It has its main run from the start and gains its drawn runs a batch at a time, until it holds as many as its `planned`
 * - `"refused"`: a propagation provider refused to place the bodies before the flight, and `refusal` says why in its words
 * - `"failed"`: the prediction stopped on an error
 */
export type PlanningRun =
  | { status: "none" }
  | { status: "unsupported"; why: NoPrediction | NoFlightPrediction }
  | { status: "running" }
  | { status: "ready"; prediction: Prediction<FramedRun> }
  | { status: "refused"; refusal: string }
  | { status: "failed"; message: string };

/* One line per prediction, tagged for Axiom, giving the wall time and path asks of each pass. */
const predictionLog = logger.tag("planning:passes");
/** Logs a prediction that failed, with the pass that was flying. One given up has no answer and is not a failure. */
function logFailedPass(pass: "first" | "ground" | "link", e: unknown): void {
  predictionLog.warn("A prediction failed", {
    pass,
    error: e instanceof Error ? e.message : String(e),
  });
}
/* What became of the asks the contacts wait on, so waiting is told from giving up. */
const commsLog = logger.tag("planning:comms");

/** How many times the provider is asked how a body turns at one instant, and a contact sweep is made, before the contacts say they were not heard. */
const ORIENTATION_TRIES = 3;
const SWEEP_TRIES = 3;
/** How long the provider has to answer one batch of orientations, so a lost answer across a reconnect cannot hold the contacts for ever. */
const ORIENTATION_TIMEOUT_MS = 20_000;
let orientationTimeoutMs = ORIENTATION_TIMEOUT_MS;

/** Sets how long the provider has to answer one batch of orientations, for a test. `undefined` puts back the usual. */
export function setOrientationTimeoutMs(ms: number | undefined): void {
  orientationTimeoutMs = ms ?? ORIENTATION_TIMEOUT_MS;
}
/** Seconds between the delay samples of a drawn run. */
const DRAWN_DELAY_SECONDS = 30;

/** Seconds between the instants each body of `system` has its orientation asked at. */
const gridOf =
  (system: SolarSystem) =>
  (body: string): number =>
    orientationGridSeconds(system.body(body)?.rotationPeriod);

const NO_GAPS: readonly ModelGap[] = [];
/** What planning says in place of a run, and beside one on show, while it holds its predictions for on-rails time warp. */
export const WARP_HELD = "Paused in time warp";
/** What the id of a gap starts with when it holds a propagation provider's refusal, in the provider's words. */
export const PATH_REFUSED = "path-refused-";
/* Matched by name, so a refusal thrown by another copy of the prediction package is still known for one. */
const PATH_REFUSED_ERROR = "PathRefused";

/* With no provider mounted every ask is unanswered, so a flight ends at its first coast or burn and says why. */
const NO_PATHS: PathSource = {
  paths: (asks) =>
    Promise.resolve(
      asks.map(() => ({
        kind: "refused" as const,
        refusal: NO_PROVIDER,
        stillWorking: false,
      })),
    ),
  bodies: () =>
    Promise.resolve({ kind: "refused" as const, refusal: NO_PROVIDER }),
};

interface State {
  run: PlanningRun;
  /** Whether a prediction client is set, so a plan with nothing predicted yet has a prediction to come. */
  predicts: boolean;
  steps: readonly PlanStep[] | undefined;
  /** The number of the first of `steps` in the plan they come from, which is past 1 in flight once the craft has done the steps before it. */
  firstStep?: number;
  gaps: readonly ModelGap[];
  /** The number of the prediction's run the tiles read. */
  centre: number;
  /** Where the run the tiles read comes down. Absent without a ready prediction. */
  landing: PlanningLanding | undefined;
  /** What a propagation provider said when it refused a coast, in its own words. */
  coastGaps: readonly PredictionGap[];
  /** The game time a plan in flight starts from, or `undefined` for now. */
  from: number | undefined;
  /** The game time the prediction's first second is at, which its samples are stamped from. */
  startUt: number;
  /** When the craft can and cannot be reached along the run the tiles read. Absent without a ready prediction or in a scene with no comms prediction. */
  contacts: PlanningContacts | undefined;
  /** Where the editor craft's mass, thrust and lift act. Absent without the craft's flight-model figures. */
  balance: Balance | undefined;
  /** The names a "Pick target" step can be given, as the planning source last heard them. */
  targetNames: PlanningTargetNames;
  /** The names of the craft's switchable devices the prediction models declare, each once. */
  devices: readonly string[];
  /** The titles of the engine parts on the editor craft, each once. */
  engines: readonly string[];
  /** Whether a prediction model in force settles propellant, so a plan's relights can fail unsettled. */
  settles: boolean;
  /** Set while a prediction is being flown. */
  simulating: PlanningSimulating | undefined;
  /** The ids of the plan steps the ready prediction was flown for, which a prediction kept on show while another is flown may lack. */
  flownFor: readonly string[] | undefined;
  /** True while the ready prediction on show was flown for a craft or plan that has changed since, until a prediction for them replaces it. */
  outOfDate: boolean;
  /** True while the game is in on-rails time warp and planning holds its predictions until warp ends. */
  warpHeld: boolean;
}

/**
 * How far a prediction being flown has got: how many of its runs have flown,
 * of how many it will have. A run still flying counts as the part of the main
 * run's length it has flown, so `runs` is seldom whole. Both are absent until
 * the main run is back, and until then `seconds` is how long that run has flown,
 * since its length is not known before it ends.
 */
export interface PlanningSimulating {
  seconds?: number;
  runs?: number;
  of?: number;
}

/** The most a run still flying counts as, of one run: a drawn run can fly longer than the main run and has not finished until it says so. */
const MOST_OF_A_RUN_FLYING = 0.95;

/** The least time between two reports of how long the main run has flown, in milliseconds, since it reports many times a second. */
const MAIN_RUN_SAID_EVERY = 250;

/** The bodies and the craft the tracking station lists, by name, for a "Pick target" step. */
export interface PlanningTargetNames {
  bodies: readonly string[];
  craft: readonly string[];
}

const NO_TARGET_NAMES: PlanningTargetNames = { bodies: [], craft: [] };

/**
 * Degrees the run's axes lie east of the game's reference direction when it
 * starts at `ut` about `body`: the body's turn at that moment, which the run's
 * axes follow. 0 for a body that does not turn or is not listed.
 */
function axesTurnAbout(
  bodies: SystemBodies | undefined,
  body: string | null | undefined,
  ut: number,
): number {
  const home = bodies?.bodies.find((b) => b.name === body);
  const period = num(home?.rotationPeriod);
  if (!home || !period) return 0;
  return (
    ((((num(home.initialRotation) ?? 0) + (360 * ut) / period) % 360) + 360) %
    360
  );
}

/** A body a predicted flight can reach, as the frames name it: a body with no atmosphere has one 0 m deep, and one whose depth is not read has none given. */
function reachableBody(b: SystemBodies["bodies"][number]) {
  if (!b.name) return [];
  const atmosphereDepth = b.atmosphere === null ? 0 : num(b.atmosphere?.depth);
  return [
    {
      name: b.name,
      index: b.index,
      ...(atmosphereDepth === undefined ? {} : { atmosphereDepth }),
    },
  ];
}

/* The names of what the source has heard, set only when they change so the pane does not draw again for nothing. */
function noteTargetNames(
  bodies: SystemBodies | undefined,
  catalog: TrackingStationCatalog | undefined,
): void {
  const next: PlanningTargetNames = {
    bodies: (bodies?.bodies ?? []).flatMap((b) => (b.name ? [b.name] : [])),
    craft: (catalog?.entries ?? []).flatMap((c) => (c.name ? [c.name] : [])),
  };
  if (JSON.stringify(next) === JSON.stringify(state.targetNames)) return;
  set({ targetNames: next });
}

/* Set only when it changes, so the pane does not draw again for nothing. */
function noteSettles(models: Parameters<typeof settlesPropellant>[0]): void {
  const settles = settlesPropellant(models);
  if (settles !== state.settles) set({ settles });
}

const START: State = {
  run: { status: "none" },
  predicts: false,
  steps: undefined,
  gaps: NO_GAPS,
  centre: 0,
  landing: undefined,
  coastGaps: [],
  from: undefined,
  startUt: 0,
  contacts: undefined,
  balance: undefined,
  targetNames: NO_TARGET_NAMES,
  devices: [],
  engines: [],
  settles: false,
  simulating: undefined,
  flownFor: undefined,
  outOfDate: false,
  warpHeld: false,
};
let state: State = START;

/** A finished prediction of the flying craft, held while nothing flies planning. */
interface Parked {
  /** The craft, its launch and the plan it was flown for. */
  of: string;
  baseUt: number;
  state: Partial<State>;
  output: ModeSourceOutput;
  resources: PlanningResources | undefined;
  pilotEvents: readonly PlanningPilotEvent[] | undefined;
}
let parked: Parked | undefined;

/**
 * The most a held prediction comes to, as characters of JSON. A finished
 * prediction past it is let go when planning stops flying, and the craft is
 * predicted afresh the next time planning opens.
 */
export const PARKED_WRITTEN_MOST = 128_000_000;
let parkedMost = PARKED_WRITTEN_MOST;

/** Sets the most a held prediction comes to, for a test. `undefined` puts back {@link PARKED_WRITTEN_MOST}. */
export function setParkedMost(most: number | undefined): void {
  parkedMost = most ?? PARKED_WRITTEN_MOST;
}

const parkedFor = (identity: FlightHeard["identity"]) =>
  JSON.stringify([
    identity?.vesselId,
    num(identity?.launchUt),
    state.steps,
    state.firstStep,
  ]);

/** How long the craft and plan must stand unchanged, in milliseconds, before a new prediction is flown for them while another is on show or flying. */
export const PLANNING_SETTLE_MS = 500;
let settleMs = PLANNING_SETTLE_MS;

/** Sets how long planning mode waits for the craft and plan to stand unchanged, for a test. `undefined` puts back {@link PLANNING_SETTLE_MS}. */
export function setPlanningSettleForTests(ms: number | undefined): void {
  settleMs = ms ?? PLANNING_SETTLE_MS;
}

/**
 * When a source starts a new round of predictions, and whether the prediction
 * on show is out of date. A round starts at once while nothing is on show or
 * flying. Otherwise it waits until the craft and plan have stood unchanged
 * for the settle, while the round in flight goes on and the prediction on
 * show stays, marked out of date. A change back to what the round in hand
 * was started for starts nothing.
 */
class Settle {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private waiting: string | undefined;
  private due = false;
  /* The craft and plan as last looked at, and as the round on show was started for, each as the source's key. */
  private wanted: string | undefined;
  private shownFor: string | undefined;

  constructor(private readonly look: () => void) {}

  /** Whether a round for `next` starts now, given the key of the round in hand and whether one is on show or flying. */
  starts(next: string, inHand: string | undefined, busy: boolean): boolean {
    this.wanted = next;
    if (next === inHand || this.due || !busy || settleMs <= 0) {
      this.stop();
      this.note();
      return next !== inHand;
    }
    if (next !== this.waiting) {
      this.stop();
      this.waiting = next;
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.waiting = undefined;
        this.due = true;
        try {
          this.look();
        } finally {
          this.due = false;
        }
      }, settleMs);
    }
    this.note();
    return false;
  }

  /** Told each time a round says where its prediction stands, with the key it was started for. */
  shown(key: string): void {
    this.shownFor = key;
    this.note();
  }

  stop(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.waiting = undefined;
  }

  private note(): void {
    const outOfDate =
      state.run.status === "ready" &&
      this.shownFor !== undefined &&
      this.shownFor !== this.wanted;
    if (outOfDate !== state.outOfDate) set({ outOfDate });
  }
}
let client: PredictionClient | undefined;
/* Counts each client given, so a prediction is flown again on a new one. */
let clientCount = 0;
let warn:
  | ((message: string, context: Record<string, unknown>) => void)
  | undefined;
/**
 * Something that knows the height of the ground at a place on a body. Given
 * to planning mode with {@link setTerrainSource}.
 */
export interface TerrainSource {
  /** What the heights are from, in the words shown beside one, such as "terrain". */
  label: string;
  /**
   * The height of the ground at each point, in metres above sea level and in
   * the order asked, with `undefined` for a point it has no height for.
   * Answers `undefined`, or rejects, when it cannot answer at all.
   */
  heights(
    body: string,
    points: readonly { latitude: number; longitude: number }[],
  ): Promise<readonly (number | undefined)[] | undefined>;
}

let terrain: TerrainSource | undefined;
/* The ground's height under each relay resting on a body, asked of the terrain source in force. */
let groundUnder = relayGround(undefined);
/* What sweeps the predicted flights for contact, away from this thread. */
let contactSweeper: ContactSweeper | undefined;
let pathSource: PathSource | undefined;
/* Told how many asks each request to the game carries, by the prediction flying, and given back what counts the bytes of their answers. */
let askCounter: ((count: number) => (bytes: number) => void) | undefined;

/** The bytes the points of `answers` take on the wire. */
const answerBytes = (
  answers: readonly (CoastAnswer | undefined)[] | undefined,
): number =>
  (answers ?? []).reduce(
    (sum, answer) =>
      sum +
      (answer && answer.kind !== "refused"
        ? answer.states.length * PACKED_POINT_BYTES
        : 0),
    0,
  );
/* The bodies' places, kept for the predictions that follow while each flight starts and ends inside what was asked, so an edit that lengthens the plan a little does not ask for every body again. */
let bodyPlaces = heldBodyPlaces();
const listeners = new Set<() => void>();
/* Set while the planning source runs: has it look again at what it was given. */
let refresh: (() => void) | undefined;
/* Set while a prediction is ready: moves the tiles onto another of its runs. */
let choose: ((run: number) => void) | undefined;
/* Set while a prediction is ready: says its figures again, for a change the prediction is not flown again for. */
let resay: (() => void) | undefined;

function set(next: Partial<State>): void {
  state = { ...state, ...next };
  for (const l of listeners) l();
  noteShared();
}
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

/**
 * A change one screen asks of the prediction another screen flies: the plan's
 * steps, the game time the plan starts from, or the run the tiles read. Sent by
 * a screen following another's planning, and given to
 * {@link applyPlanningInput} on the screen that flies it.
 */
/** Everything this page shows of planning mode, for another screen to show the same; see {@link getPlanningShared}. */
export type PlanningShared = PlanningShare<State>;

export type PlanningInput =
  | {
      kind: "steps";
      steps: readonly PlanStep[] | null;
      firstStep: number;
    }
  | { kind: "from"; ut: number | null }
  | { kind: "centre"; run: number };

/*
 * Who flies this page's prediction. Alone, the planning source flies its own
 * while it runs. Hosting, the page flies it with startPlanningRunner for every
 * screen, its own included, and the source only shows it. Following, the
 * page flies none: the source shows what another page sends, and a change
 * asked here is sent to that page.
 */
type Role =
  | { kind: "alone" }
  | { kind: "host" }
  | { kind: "follow"; send: (input: PlanningInput) => void };
let role: Role = { kind: "alone" };
const roleListeners = new Set<() => void>();

function setRole(next: Role): void {
  role = next;
  for (const l of roleListeners) l();
}

let resources: PlanningResources | undefined;
let pilotEvents: readonly PlanningPilotEvent[] | undefined;
/* What the prediction's flier last published, which every source on this page shows. */
let shownOutput: ModeSourceOutput | undefined;
let shared: PlanningShared | undefined;
const sharedListeners = new Set<() => void>();
const outputListeners = new Set<() => void>();

function setPlanningResources(next: PlanningResources | undefined): void {
  resources = next;
  setPageResources(next);
  noteShared();
}

function setPlanningPilotEvents(
  next: readonly PlanningPilotEvent[] | undefined,
): void {
  pilotEvents = next;
  setPagePilotEvents(next);
  noteShared();
}

function showOutput(next: ModeSourceOutput | undefined): void {
  shownOutput = next;
  for (const l of outputListeners) l();
  noteShared();
}

function noteShared(): void {
  shared = undefined;
  for (const l of sharedListeners) l();
}

/**
 * Everything this page shows of planning mode, for another screen to show the
 * same. A new object each time any of it changes, with every part that did not
 * change kept as it was.
 */
export function getPlanningShared(): PlanningShared {
  shared ??= {
    state,
    output: shownOutput,
    resources,
    pilotEvents,
  };
  return shared;
}

/** Calls `cb` each time what {@link getPlanningShared} gives changes, until the returned function is called. */
export function subscribePlanningShared(cb: () => void): () => void {
  sharedListeners.add(cb);
  return () => sharedListeners.delete(cb);
}

/**
 * Makes this page the one that flies planning's prediction for every screen,
 * its own included, with {@link startPlanningRunner}. Its planning source then
 * only shows what the runner publishes. The returned function puts the page
 * back to flying its own while its source runs.
 */
export function hostPlanning(): () => void {
  const mine: Role = { kind: "host" };
  setRole(mine);
  return () => {
    if (role === mine) setRole({ kind: "alone" });
  };
}

/* The latest change of each kind this page asked, so a page that follows another again asks them again. */
const asked = new Map<PlanningInput["kind"], PlanningInput>();
/* The latest change of each kind sent to the screen this page follows. */
const sentLast = new Map<PlanningInput["kind"], string>();
/* The state the page held when it last asked a change of each kind. */
const askedWith = new Map<PlanningInput["kind"], State>();

/**
 * Makes this page show the prediction another screen flies, which it is given
 * with {@link takePlanningShared}, and sends that screen with `send` each
 * change asked here of the plan's steps, its start or the run the tiles read.
 * The latest change of each kind is sent at once, so calling it again on a
 * new link to that screen asks them again. Until the returned function is
 * called, the page flies no prediction of its own.
 */
export function followPlanning(
  send: (input: PlanningInput) => void,
): () => void {
  const mine: Role = { kind: "follow", send };
  setRole(mine);
  sentLast.clear();
  for (const input of asked.values()) {
    sentLast.set(input.kind, JSON.stringify(input));
    send(input);
  }
  return () => {
    if (role !== mine) return;
    setRole({ kind: "alone" });
    takePlanningShared(undefined);
  };
}

function ask(input: PlanningInput): boolean {
  if (role.kind !== "follow") return false;
  const said = JSON.stringify(input);
  const same = JSON.stringify(asked.get(input.kind)) === said;
  /*
   * A start or a run is a press, so it is asked again once something has come
   * back. Steps are restated on every draw, so they are asked only when this
   * screen's own change: two screens whose steps differ would otherwise take
   * turns for as long as the prediction is drawn.
   */
  const again =
    same && (input.kind === "steps" || askedWith.get(input.kind) === state);
  asked.set(input.kind, input);
  askedWith.set(input.kind, state);
  if (again) return true;
  /*
   * What the flier has now is held here, so a change it already has is not
   * asked again. One sent since for something else may still be on its way to
   * it, or its answer on the way back, and then what is held here is out of date.
   */
  const last = sentLast.get(input.kind);
  const superseding = last !== undefined && last !== said;
  const held =
    input.kind === "steps"
      ? JSON.stringify(input.steps ?? undefined) ===
          JSON.stringify(state.steps) &&
        input.firstStep === (state.firstStep ?? 1)
      : input.kind === "from"
        ? (input.ut ?? undefined) === state.from
        : input.run === state.centre;
  if (held && !superseding) return true;
  sentLast.set(input.kind, said);
  role.send(input);
  return true;
}

/**
 * Shows what the screen flying the prediction has, on a page following it, or
 * nothing with `undefined`, which a page with no prediction to come shows.
 */
export function takePlanningShared(next: PlanningShared | undefined): void {
  state = next ? { ...START, ...next.state } : START;
  resources = next?.resources;
  pilotEvents = next?.pilotEvents;
  setPageResources(resources);
  setPagePilotEvents(pilotEvents);
  for (const l of listeners) l();
  showOutput(next?.output);
}

/* How many of this page's Flight Plans are giving the prediction their own steps. */
let ownSteps = 0;

/**
 * Says this page's Flight Plan is giving the prediction its steps, until the
 * returned function is called. Meanwhile the steps another screen sends are
 * left aside: every screen derives them from the one shared plan, and taking
 * each in turn would fly the plan again and again.
 */
export function claimPlanningSteps(): () => void {
  ownSteps += 1;
  return () => {
    ownSteps -= 1;
  };
}

/** Makes a change another screen asked of the prediction this page flies. */
export function applyPlanningInput(input: PlanningInput): void {
  if (role.kind === "follow") return;
  switch (input.kind) {
    case "steps":
      if (ownSteps > 0) return;
      setPlanningSteps(input.steps ?? undefined, input.firstStep);
      return;
    case "from":
      setPlanningFrom(input.ut ?? undefined);
      return;
    case "centre":
      setPlanningCentre(input.run);
  }
}

/** The {@link PlanningInput} a screen was sent, from what JSON gave back of it, or `undefined` when it is not one. */
export function planningInputFromWire(
  value: unknown,
): PlanningInput | undefined {
  const input = planningFromWire(value);
  if (typeof input !== "object" || input === null || !("kind" in input))
    return undefined;
  if (
    input.kind === "steps" &&
    "steps" in input &&
    (input.steps === null || Array.isArray(input.steps)) &&
    "firstStep" in input &&
    typeof input.firstStep === "number"
  )
    return { kind: "steps", steps: input.steps, firstStep: input.firstStep };
  if (
    input.kind === "from" &&
    "ut" in input &&
    (input.ut === null || typeof input.ut === "number")
  )
    return { kind: "from", ut: input.ut };
  if (
    input.kind === "centre" &&
    "run" in input &&
    typeof input.run === "number"
  )
    return { kind: "centre", run: input.run };
  return undefined;
}
/**
 * The named fields of the planning state, read together. Re-renders only when
 * one of those fields is replaced, so a reader of the contacts does not redraw
 * for each batch of the prediction.
 */
function usePlanningFields<K extends keyof State>(
  ...keys: readonly K[]
): Pick<State, K> {
  const last = useRef<Pick<State, K> | undefined>(undefined);
  const pick = (): Pick<State, K> => {
    const held = last.current;
    if (held && keys.every((k) => held[k] === state[k])) return held;
    const next = {} as Pick<State, K>;
    for (const k of keys) next[k] = state[k];
    last.current = next;
    return next;
  };
  return useSyncExternalStore(subscribe, pick, pick);
}

/**
 * The bodies and craft a "Pick target" step can name, from the live game. The
 * catalog is read here rather than from the pane, since in planning mode a
 * reading of it is the predicted craft's, which has none.
 */
export function usePlanningTargetNames(): PlanningTargetNames {
  return usePlanningFields("targetNames").targetNames;
}

/**
 * Gives planning mode the worker its predictions run in, and somewhere to say
 * that the editor craft's parts do not add up to the game's own figures.
 * Without a worker, planning mode shows the craft and predicts nothing.
 */
export function setPredictionClient(
  next: PredictionClient | undefined,
  onWarning?: (message: string, context: Record<string, unknown>) => void,
): void {
  /* An edit undone asks for a prediction already flown, which is answered from what was kept. */
  client = next && predictedOnce(next);
  clientCount += 1;
  warn = onWarning;
  set({ predicts: client !== undefined });
  refresh?.();
}

/**
 * Gives planning mode what sweeps its predicted flights for contact. The
 * sweeps are made away from the page's own thread, and without a sweeper a
 * prediction says nothing of contact where a comms model would have to be
 * asked.
 */
export function setContactSweeper(next: ContactSweeper | undefined): void {
  contactSweeper = next;
  clientCount += 1;
  refresh?.();
}

/**
 * Gives planning mode the heights of the ground its runs come down on. With
 * one, each run is flown again down to the ground at its own landing place,
 * and its parachutes open by their height above that ground. Without one,
 * every run comes down at sea level and the landing says the ground is
 * assumed.
 */
export function setTerrainSource(next: TerrainSource | undefined): void {
  terrain = next;
  groundUnder = relayGround(next && heightsOnce(next));
  clientCount += 1;
  refresh?.();
}

/**
 * Gives planning mode, and every widget that draws where a craft goes, the
 * paths and body places of the propagation provider elected on the install.
 * Without one, a planned flight is refused and a widget draws no path.
 */
export function setPathSource(next: WithdrawablePathSource | undefined): void {
  pathSource = next && {
    ...next,
    paths: (list, withdrawn?: AbortSignal) => {
      const counted = askCounter?.(list.length);
      const answered = next.paths(list, withdrawn);
      if (counted)
        answered.then(
          (answers) => counted(answerBytes(answers)),
          () => {},
        );
      return answered;
    },
  };
  setPagePathSource(next);
  clientCount += 1;
  refresh?.();
}

export { getPathSource, subscribePathSource };

/**
 * Sets the Flight Plan steps planning mode predicts the craft through, or
 * `undefined` for no plan. `firstStep` is the number of the first of them in
 * the plan, so a mark names each step by its number there.
 */
export function setPlanningSteps(
  steps: readonly PlanStep[] | undefined,
  firstStep = 1,
): void {
  if (ask({ kind: "steps", steps: steps ?? null, firstStep })) return;
  if (
    JSON.stringify(steps) === JSON.stringify(state.steps) &&
    firstStep === (state.firstStep ?? 1)
  )
    return;
  set({ steps, firstStep });
  refresh?.();
}

/**
 * Sets the game time a plan in flight starts from: the craft coasts on its
 * path until then and the Flight Plan is flown from there, while its
 * maneuver nodes keep their own times. `undefined` plans from now.
 */
export function setPlanningFrom(ut: number | undefined): void {
  if (ask({ kind: "from", ut: ut ?? null })) return;
  if (ut === state.from) return;
  set({ from: ut });
  refresh?.();
}

/** The game time a plan in flight starts from, or `undefined` for now. */
export function usePlanningFrom(): number | undefined {
  return usePlanningFields("from").from;
}

/**
 * Sets which run of the prediction the planning tiles read, by the run's own
 * number: 0 is the main run, which they read until told otherwise. A drawn
 * run is flown again for its full samples first, and the tiles change over
 * when it arrives. Asking for the run they already read does nothing. A new
 * prediction starts on its main run again. Without a ready prediction this
 * does nothing.
 */
export function setPlanningCentre(run: number): void {
  if (ask({ kind: "centre", run })) return;
  choose?.(run);
}

/** The number of the prediction's run the planning tiles read. 0 is the main run. */
export function usePlanningCentre(): number {
  return usePlanningFields("centre").centre;
}

/**
 * The game time at which the prediction's first second falls, which every
 * time it carries counts from. Useful for placing a step's seconds on the
 * Timeline's own clock. Used by the Flight Plan to cut a step's figures to the
 * step.
 */
export function usePlanningStartUt(): number {
  return usePlanningFields("startUt").startUt;
}

/** Each switchable device of the craft as the run the planning tiles read has it, on the game's clock. `undefined` without a prediction, or where no model declares a device. */
export function usePlanningDevices(): readonly PlanDevice[] | undefined {
  const { run, centre, startUt } = usePlanningFields(
    "run",
    "centre",
    "startUt",
  );
  return useMemo(() => {
    if (run.status !== "ready") return undefined;
    const reading =
      run.prediction.runs.find((r) => r.run === centre) ??
      run.prediction.runs[0];
    return reading?.devices ? deviceSpans(reading.devices, startUt) : undefined;
  }, [run, centre, startUt]);
}

/** Where planning mode's prediction stands. */
export function usePlanningRun(): PlanningRun {
  return usePlanningFields("run").run;
}

/**
 * How far the prediction being flown has got, or `undefined` while none is.
 * The last ready prediction stays on show meanwhile, until the new one's first
 * batch replaces it.
 */
export function usePlanningSimulating(): PlanningSimulating | undefined {
  return usePlanningFields("simulating").simulating;
}

/**
 * True while the prediction on show was flown for the craft or plan as they
 * were before the last change, and a prediction for them as they are now has
 * not yet replaced it.
 */
export function usePlanningOutOfDate(): boolean {
  return usePlanningFields("outOfDate").outOfDate;
}

/** The ids of the plan steps the ready prediction was flown for. `undefined` without a ready prediction. */
export function usePlanningFlownFor(): readonly string[] | undefined {
  const { run, flownFor } = usePlanningFields("run", "flownFor");
  return run.status === "ready" ? flownFor : undefined;
}

/** How many of the prediction's runs met each plan step the model can fly, by step id. `undefined` without a prediction. */
export function usePlanningFeasibility():
  | ReadonlyMap<string, StepFeasibility>
  | undefined {
  const { run } = usePlanningFields("run");
  return useMemo(
    () =>
      run.status === "ready"
        ? new Map(run.prediction.feasibility.map((f) => [f.stepId, f]))
        : undefined,
    [run],
  );
}

/** How many of a prediction's runs lose control, and the earliest any of them does. */
export interface ControlLoss {
  /** Seconds after lift-off at which the first run to lose control loses it. */
  at: number;
  /** How many runs lose control, of how many were judged. */
  runs: number;
  of: number;
}

/**
 * The runs of the prediction in which the craft goes off its path through thick
 * air against the attitude asked of it, or `undefined` when none does. The
 * drawn runs are counted once any has flown, and the main run alone until then.
 */
export function controlLoss(prediction: {
  runs: readonly {
    weight: number;
    departedAt?: number | undefined;
    stages: readonly { t: number }[];
  }[];
}): ControlLoss | undefined {
  const judged = judgedRuns(prediction.runs);
  const lost = judged.flatMap((r) =>
    r.departedAt === undefined ? [] : [r.departedAt - (r.stages[0]?.t ?? 0)],
  );
  if (lost.length === 0) return undefined;
  return { at: Math.min(...lost), runs: lost.length, of: judged.length };
}

/** How many of the prediction's runs lose control and when the first does. `undefined` without a prediction, and when no run loses control. */
export function usePlanningControlLoss(): ControlLoss | undefined {
  const { run } = usePlanningFields("run");
  return useMemo(
    () => (run.status === "ready" ? controlLoss(run.prediction) : undefined),
    [run],
  );
}

/**
 * A stretch of a predicted flight in which a pilot flying beside the plan's
 * own holds controls while one of the plan's own steps is being flown:
 * `source` flies the step with them, as a script does in the game.
 */
export interface PilotFlies {
  /** The plan step flown with the controls. */
  stepId: string;
  /** What holds them, such as a script's file. */
  source: string;
  /** Every control held in the stretch. */
  controls: readonly ("throttle" | "attitude")[];
  /** Seconds from the run's start. */
  from: number;
  to: number;
  /** Seconds from the run's start at which the script let go of every control, when that is before the step was reached. */
  releasedAt?: number;
  /** True when the script held the steering through a step that has a heading of its own, so the step's heading is not flown. */
  overrides?: true;
}

/** What a script waits for, on the step of the plan that gives it. */
export interface PilotGives {
  stepId: string;
  source: string;
  /** What the step gives, as the pilot words it, such as "target". */
  what: string;
}

/** What a script waits for, on the step of the plan that started it. */
export interface PilotWaits {
  stepId: string;
  source: string;
  /** The wait as the pilot words it after the script's name, such as "waits for action group 1". */
  text: string;
}

/** The scripts a step of the plan started, taken together. */
export interface PilotProgram {
  stepId: string;
  /** Seconds since the run began when the last of them ended. Absent while one still runs when the run ends. */
  endsAt?: number;
}

/** A step of the plan a pilot can never finish, such as a wait for a script that waits for what no step before it gives. */
export interface PilotStall {
  stepId: string;
  /** The script the step stalls on. */
  source?: string;
  /** What that script waits for. Absent for one that waits for nothing the plan could give. */
  on?: string;
  /** True where that script stopped on an error. */
  failed?: true;
}

/** A script that stopped on an error, on the step of the plan it kept from running, or else the one being flown as it stopped, where it held a control during it. */
export interface PilotError {
  stepId: string;
  source: string;
  /** The line it stopped at, when known. */
  line?: number;
}

/** The plan steps that are manoeuvre nodes: a flight's own, and a step that makes one. */
const NODE_STEPS: ReadonlySet<string> = new Set(["burn", "maneuver"]);

/**
 * Where the plan's steps and a pilot flying alongside them touch, from the
 * events of `run`: the stretches in which a source holds controls while one of
 * the plan's own steps is flown (`flies`), what a source waits for on the step
 * that gives it (`gives`), when the scripts a step started had all ended
 * (`programs`), the steps the pilot stalls on (`stalls`) and the
 * step each script's error is on (`errors`), which is the step the pilot names
 * for it, or else the step in flight when a script stopped that held a control
 * while that step was flown. A
 * source holds a control from the event that says so until its next one that
 * says, or the run's end. A step is in flight from the moment the step before
 * it is reached, or the run's start, until it is reached itself, or the run's
 * end. Steps of the kinds in `flownBy`, which a registered pilot flies, take
 * no `flies` entry.
 */

export function pilotFacts(
  run: Pick<FramedRun, "events" | "steps" | "outcome">,
  steps: readonly PlanStep[],
  flownBy: ReadonlySet<string>,
): {
  flies: PilotFlies[];
  gives: PilotGives[];
  waits: PilotWaits[];
  programs: PilotProgram[];
  stalls: PilotStall[];
  errors: PilotError[];
} {
  const end = run.outcome.t;
  /* A value the prediction does not carry stops a script with nothing wrong in it. */
  const failures = run.events.filter(
    (e) => e.kind === "error" && e.source !== undefined && !e.unknown,
  );
  const failed = new Set(failures.map((e) => e.source));
  const gives = new Map<string, PilotGives>();
  const waits = new Map<string, PilotWaits>();
  const stalls = new Map<string, PilotStall>();
  /* When the script each runner was last heard on ended, by the step that started it, or undefined while it runs. */
  const programs = new Map<string, Map<string, number | undefined>>();
  for (const e of run.events) {
    if (e.startedBy !== undefined && e.runner !== undefined) {
      const runners = programs.get(e.startedBy) ?? new Map();
      runners.set(e.runner, e.ends && e.waits === undefined ? e.t : undefined);
      programs.set(e.startedBy, runners);
    }
    if (e.startedBy !== undefined && e.waits !== undefined && e.source) {
      const lead = `${e.source} `;
      waits.set(`${e.startedBy}\n${e.source}\n${e.waits}`, {
        stepId: e.startedBy,
        source: e.source,
        text: e.text.startsWith(lead)
          ? e.text.slice(lead.length)
          : `waits for ${e.waits}`,
      });
    }
    if (e.givenBy !== undefined && e.waits !== undefined && e.source)
      gives.set(`${e.givenBy}\n${e.source}\n${e.waits}`, {
        stepId: e.givenBy,
        source: e.source,
        what: e.waits,
      });
    if (e.stalls && e.step !== undefined)
      stalls.set(e.step, {
        stepId: e.step,
        ...(e.source !== undefined ? { source: e.source } : {}),
        ...(e.waits !== undefined ? { on: e.waits } : {}),
        ...(failed.has(e.source) ? { failed: true as const } : {}),
      });
  }
  type Stretch = {
    source: string;
    from: number;
    to: number;
    holds: readonly ("throttle" | "attitude")[];
  };
  const stretches: Stretch[] = [];
  const open = new Map<string, Stretch>();
  for (const e of [...run.events].sort((a, b) => a.t - b.t)) {
    if (e.holds === undefined || e.source === undefined) continue;
    const current = open.get(e.source);
    if (current) {
      current.to = e.t;
      stretches.push(current);
      open.delete(e.source);
    }
    if (!e.ends)
      open.set(e.source, {
        source: e.source,
        from: e.t,
        to: end,
        holds: e.holds,
      });
  }
  stretches.push(...open.values());
  const reached = new Map(run.steps.map((s) => [s.stepId, s.reachedAt]));
  const awaited = awaitedSteps(steps);
  const flies: PilotFlies[] = [];
  for (const [i, step] of awaited.entries()) {
    if (flownBy.has(step.kind)) continue;
    const start = i === 0 ? 0 : reached.get(awaited[i - 1].id);
    if (start === undefined) continue;
    const stop = reached.get(step.id) ?? end;
    /* A step reached the moment it began, such as picking a target, is not flown, so no script flies it. */
    if (stop <= start) continue;
    const during = stretches.filter((s) => s.from < stop && s.to > start);
    for (const source of new Set(during.map((s) => s.source))) {
      const holding = during.filter(
        (s) => s.source === source && s.holds.length > 0,
      );
      if (holding.length === 0) continue;
      /* The plan leaves a node to a pilot that takes the throttle during it, however it points first, so that pilot flying the node is the step as planned. */
      if (
        NODE_STEPS.has(step.kind) &&
        holding.some((s) => s.holds.includes("throttle"))
      )
        continue;
      const to = Math.max(...holding.map((s) => s.to));
      const controls = [...new Set(holding.flatMap((s) => s.holds))];
      flies.push({
        stepId: step.id,
        source,
        controls,
        from: Math.min(...holding.map((s) => s.from)),
        to,
        ...(controls.includes("attitude") && step.inputs.heading !== undefined
          ? { overrides: true as const }
          : {}),
        ...(to < stop ? { releasedAt: to } : {}),
      });
    }
  }
  /* One file on two CPUs can stop at one line on both, which a step says once. */
  const errors = new Map<string, PilotError>();
  for (const e of failures) {
    /* A pilot names the step whose own file the error kept from running. */
    let during = awaited.find((s) => s.id === e.step);
    if (!during) {
      const at = awaited.findIndex((s) => {
        const done = reached.get(s.id);
        return done === undefined || done > e.t;
      });
      const start = at > 0 ? (reached.get(awaited[at - 1].id) ?? 0) : 0;
      /* Any other is on the step in flight, where the script held a control while that step was flown: one that held none took no part in it. */
      const flew = stretches.some(
        (s) =>
          s.source === e.source &&
          s.holds.length > 0 &&
          (s.to > start || s.from >= start) &&
          s.from <= e.t,
      );
      if (flew) during = awaited[at];
    }
    if (!during || e.source === undefined) continue;
    errors.set(`${during.id}\n${e.source}\n${e.line}`, {
      stepId: during.id,
      source: e.source,
      ...(e.line !== undefined ? { line: e.line } : {}),
    });
  }
  return {
    flies,
    gives: [...gives.values()],
    waits: [...waits.values()],
    programs: [...programs].map(([stepId, runners]) => {
      const ends = [...runners.values()];
      return ends.includes(undefined)
        ? { stepId }
        : { stepId, endsAt: Math.max(...(ends as number[])) };
    }),
    stalls: [...stalls.values()],
    errors: [...errors.values()],
  };
}

/** An engine that did not light at a step of the plan, with the words the Timeline marks it with. */
export interface EngineRefusal {
  /** The plan step in flight when the engine did not light. */
  stepId: string;
  text: string;
  /** Seconds from the run's start. */
  t: number;
}

/**
 * The engines that did not light in `run`, each with the plan step in flight at
 * the time: a step is in flight from the moment the step before it is reached,
 * or the run's start, until it is reached itself, or the run's end.
 */
export function engineRefusals(
  run: Pick<FramedRun, "events" | "steps" | "outcome">,
  steps: readonly PlanStep[],
): EngineRefusal[] {
  const reached = new Map(run.steps.map((s) => [s.stepId, s.reachedAt]));
  const awaited = awaitedSteps(steps);
  return run.events
    .filter((e) => e.kind === "ignition")
    .flatMap((e) => {
      const at = awaited.findIndex((step, i) => {
        const start = i === 0 ? 0 : reached.get(awaited[i - 1].id);
        const stop = reached.get(step.id) ?? run.outcome.t;
        return start !== undefined && e.t >= start && e.t <= stop;
      });
      return at < 0 ? [] : [{ stepId: awaited[at].id, text: e.text, t: e.t }];
    });
}

/** The seconds each settling step burns for in the run, by step id, which is the time its source burns and not always the time the step was given. */
export function settleBurns(
  run: Pick<FramedRun, "events">,
): ReadonlyMap<string, number> {
  return new Map(
    run.events.flatMap((e) =>
      e.kind === "action" && e.step !== undefined && e.seconds !== undefined
        ? [[e.step, e.seconds] as const]
        : [],
    ),
  );
}

/** {@link settleBurns} of the run the planning tiles read. Empty without a ready prediction. */
export function usePlanningSettleBurns(): ReadonlyMap<string, number> {
  const { run, centre } = usePlanningFields("run", "centre");
  return useMemo(() => {
    if (run.status !== "ready") return NO_BURNS;
    const reading =
      run.prediction.runs.find((r) => r.run === centre) ??
      run.prediction.runs[0];
    return reading ? settleBurns(reading) : NO_BURNS;
  }, [run, centre]);
}

const NO_BURNS: ReadonlyMap<string, number> = new Map();

/** True for a pilot's event that says why a plan step could not be carried out: a note or an error made for the step. A stall is marked on the step itself. */
const isStepReason = (e: PilotEvent): boolean =>
  (e.kind === "note" || e.kind === "error") &&
  e.step !== undefined &&
  !e.stalls;

/**
 * The reason a step the run could not carry out was left, by step id: the
 * words of the note or error the pilot made for it, such as a wait rule's own
 * reason for not ending or the fault a script stopped on. A step with more
 * than one has the first.
 */
export function stepReasons(
  run: Pick<FramedRun, "events">,
): ReadonlyMap<string, string> {
  const reasons = new Map<string, string>();
  for (const e of run.events)
    if (isStepReason(e) && e.step !== undefined && !reasons.has(e.step))
      reasons.set(e.step, e.text);
  return reasons;
}

/** {@link stepReasons} of the run the planning tiles read. Empty without a ready prediction. */
export function usePlanningStepReasons(): ReadonlyMap<string, string> {
  const { run, centre } = usePlanningFields("run", "centre");
  return useMemo(() => {
    if (run.status !== "ready") return NO_REASONS;
    const reading =
      run.prediction.runs.find((r) => r.run === centre) ??
      run.prediction.runs[0];
    return reading ? stepReasons(reading) : NO_REASONS;
  }, [run, centre]);
}

const NO_REASONS: ReadonlyMap<string, string> = new Map();

/** Why a run did not reach a plan step: the pilot's words for the step or for why it stopped, or else how the run ended. */
export type StepMiss = { reason: string } | { outcome: RunOutcome };

/**
 * Why `run` did not reach each plan step it flew and did not reach, by step
 * id: the pilot's reason for the step ({@link stepReasons}), else the fault
 * the pilot stopped on, else what it read that the prediction does not carry,
 * else how the run ended.
 */
export function stepMisses(
  run: Pick<FramedRun, "events" | "steps" | "outcome" | "error"> &
    Partial<Pick<FramedRun, "notPredicted">>,
): ReadonlyMap<string, StepMiss> {
  const reasons = stepReasons(run);
  const misses = new Map<string, StepMiss>();
  for (const s of run.steps) {
    if (!s.covered || s.reachedAt !== undefined) continue;
    const reason = reasons.get(s.stepId) ?? run.error ?? run.notPredicted?.text;
    misses.set(
      s.stepId,
      reason !== undefined ? { reason } : { outcome: run.outcome },
    );
  }
  return misses;
}

/** {@link stepMisses} of the run the planning tiles read. Empty without a ready prediction. */
export function usePlanningStepMisses(): ReadonlyMap<string, StepMiss> {
  const { run, centre } = usePlanningFields("run", "centre");
  return useMemo(() => {
    if (run.status !== "ready") return NO_MISSES;
    const reading =
      run.prediction.runs.find((r) => r.run === centre) ??
      run.prediction.runs[0];
    return reading ? stepMisses(reading) : NO_MISSES;
  }, [run, centre]);
}

const NO_MISSES: ReadonlyMap<string, StepMiss> = new Map();

/** The highest point, in metres above sea level, of the prediction's main run, the one flown with no variation. `undefined` without a ready prediction. */
export function usePlanningApexAltitude(): number | undefined {
  const { run } = usePlanningFields("run");
  if (run.status !== "ready") return undefined;
  return run.prediction.runs.find((r) => r.run === 0)?.apex.altitude;
}

/** The orbit a plan step began on, with `ut` its time on the game's clock. */
export type PlanningStepOrbit = Pick<StepOrbit, "body" | "orbit"> & {
  ut: number;
};

/**
 * The orbit `run` was on as a plan step began, where the run, which began at
 * game time `startUt`, came to it.
 */
export function stepOrbitIn(
  run: Pick<FramedRun, "steps">,
  startUt: number,
  stepId: string,
): PlanningStepOrbit | undefined {
  const before = run.steps.find((s) => s.stepId === stepId)?.orbitBefore;
  return (
    before && {
      ut: startUt + before.t,
      body: before.body,
      orbit: before.orbit,
    }
  );
}

/** {@link stepOrbitIn} of the run the planning tiles read. `undefined` without a ready prediction. */
export function usePlanningStepOrbit(
  stepId: string,
): PlanningStepOrbit | undefined {
  const { run, centre, startUt } = usePlanningFields(
    "run",
    "centre",
    "startUt",
  );
  return useMemo(() => {
    if (run.status !== "ready") return undefined;
    const reading =
      run.prediction.runs.find((r) => r.run === centre) ??
      run.prediction.runs[0];
    return reading && stepOrbitIn(reading, startUt, stepId);
  }, [run, centre, startUt, stepId]);
}

/** The arrival at the body the plan transfers to, in the run the planning tiles read. `undefined` without a ready prediction, and for a run that has not entered that body's sphere of influence. */
export function usePlanningArrival(): Arrival | undefined {
  const { run, centre } = usePlanningFields("run", "centre");
  if (run.status !== "ready") return undefined;
  const reading =
    run.prediction.runs.find((r) => r.run === centre) ?? run.prediction.runs[0];
  return reading?.arrival;
}

/** The burn a run planned for a Transfer step, with `ut` the time it is centred on, on the game's clock. */
export interface PlanningTransferBurn {
  ut: number;
  /** Δv along the craft's path at the burn, in m/s. */
  prograde: number;
  /** Δv along the craft's orbit normal at the burn, in m/s. */
  normal: number;
  /** Δv away from the body at the burn, in m/s. */
  radial: number;
}

/** The burn `run`, which began at game time `startUt`, planned for the Transfer step `stepId`. */
function transferBurnIn(
  run: Pick<FramedRun, "transferBurn">,
  startUt: number,
  stepId: string,
): PlanningTransferBurn | undefined {
  const burn = run.transferBurn;
  if (burn?.step !== stepId) return undefined;
  return {
    ut: startUt + burn.t,
    prograde: burn.prograde,
    normal: burn.normal,
    radial: burn.radial,
  };
}

/** {@link transferBurnIn} of the run the planning tiles read. `undefined` without a ready prediction, and for a run that planned no burn for the step. */
export function usePlanningTransferBurn(
  stepId: string,
): PlanningTransferBurn | undefined {
  const { run, centre, startUt } = usePlanningFields(
    "run",
    "centre",
    "startUt",
  );
  return useMemo(() => {
    if (run.status !== "ready") return undefined;
    const reading =
      run.prediction.runs.find((r) => r.run === centre) ??
      run.prediction.runs[0];
    return reading && transferBurnIn(reading, startUt, stepId);
  }, [run, centre, startUt, stepId]);
}

/** {@link engineRefusals} of the run the planning tiles read. Empty without a ready prediction. */
export function usePlanningEngineRefusals(): readonly EngineRefusal[] {
  const { run, centre, steps } = usePlanningFields("run", "centre", "steps");
  return useMemo(() => {
    if (run.status !== "ready" || !steps) return NO_REFUSALS;
    const reading =
      run.prediction.runs.find((r) => r.run === centre) ??
      run.prediction.runs[0];
    return reading ? engineRefusals(reading, steps) : NO_REFUSALS;
  }, [run, centre, steps]);
}

const NO_REFUSALS: readonly EngineRefusal[] = [];

/** The name of each switchable device the models declare, each once and in the order the models give them. */
export function deviceNamesOf(
  models: readonly Pick<PredictionModel, "switches">[],
): readonly string[] {
  return [
    ...new Set(models.flatMap((m) => (m.switches ?? []).map((d) => d.label))),
  ];
}

/** The names of the craft's switchable devices the prediction models declare, each once, for a step that names a device. */
export function usePlanningDeviceNames(): readonly string[] {
  return usePlanningFields("devices").devices;
}

/** The titles of the engine parts on the editor craft, each once, for a step that names an engine. */
export function usePlanningEngineTitles(): readonly string[] {
  return usePlanningFields("engines").engines;
}

/** Whether a prediction model in force settles propellant, which only then makes a step that settles it worth adding. False until the planning source has built its models. */
export function usePlanningSettles(): boolean {
  return usePlanningFields("settles").settles;
}

/** The {@link pilotFacts} of the run the planning tiles read, for the steps planning mode predicts through. Empty without a ready prediction. */
export function usePlanningPilotFacts(): {
  flies: readonly PilotFlies[];
  gives: readonly PilotGives[];
  waits: readonly PilotWaits[];
  programs: readonly PilotProgram[];
  stalls: readonly PilotStall[];
  errors: readonly PilotError[];
} {
  const { run, centre, steps } = usePlanningFields("run", "centre", "steps");
  return useMemo(() => {
    if (run.status !== "ready" || !steps) return NO_FACTS;
    const reading =
      run.prediction.runs.find((r) => r.run === centre) ??
      run.prediction.runs[0];
    if (!reading) return NO_FACTS;
    const flownBy = new Set(getPilots().flatMap((p) => p.steps));
    return pilotFacts(reading, steps, flownBy);
  }, [run, centre, steps]);
}

const NO_FACTS = {
  flies: [],
  gives: [],
  waits: [],
  programs: [],
  stalls: [],
  errors: [],
} as const;

/** Where, when and how fast the run the planning tiles read comes down, with the spread across the drawn runs. `undefined` without a ready prediction. */
export function usePlanningLanding(): PlanningLanding | undefined {
  return usePlanningFields("landing").landing;
}

/** How the craft's take-off from a runway went in the main run and across the drawn runs. `undefined` without a prediction, and for a craft that does not start on a runway. */
export function usePlanningTakeoff(): PlanningTakeoff | undefined {
  const { run } = usePlanningFields("run");
  return useMemo(
    () =>
      run.status === "ready" ? summariseTakeoff(run.prediction) : undefined,
    [run],
  );
}

/** Where the editor craft's mass, thrust and lift act, and what they say of its balance. `undefined` while the craft's flight-model figures have not arrived. */
export function usePlanningBalance(): Balance | undefined {
  return usePlanningFields("balance").balance;
}

/** What the models in a prediction leave out, such as random failures, each with the words to show. Empty without a prediction. */
export function usePlanningModelGaps(): readonly PredictionGap[] {
  const { run, coastGaps } = usePlanningFields("run", "coastGaps");
  return useMemo(() => {
    if (run.status === "refused") return coastGaps;
    if (run.status !== "ready") return NO_MODEL_GAPS;
    const models = rangeGapsKept(run.prediction);
    const ends = coastEndGap(run.prediction.runs[run.prediction.centre]?.coast);
    const all = ends ? [...models, ends] : models;
    return coastGaps.length === 0 ? all : [...all, ...coastGaps];
  }, [run, coastGaps]);
}

/** What the id of a model's gap starts with when it explains a figure drawn as a range: it is said only while some figure of the prediction is one. */
export const RANGE_GAP = "range.";

/** True when the prediction's main run draws a moment or an amount as a range, its two ends flown apart. */
export function drawnAsRange(
  prediction: Pick<Prediction<FramedRun>, "runs" | "centre">,
): boolean {
  const run = prediction.runs[prediction.centre];
  if (!run) return false;
  if (run.events.some((e) => e.latestT !== undefined && e.latestT > e.t))
    return true;
  return (run.resources ?? []).some((sample) =>
    Object.values(sample.amounts).some(
      (a) => a.low !== undefined && a.high !== undefined && a.low !== a.high,
    ),
  );
}

/** The gaps of the models, without a range notice where no figure is drawn as a range. */
export function rangeGapsKept(
  prediction: Pick<Prediction<FramedRun>, "runs" | "centre" | "modelGaps">,
): readonly PredictionGap[] {
  const gaps = prediction.modelGaps ?? NO_MODEL_GAPS;
  if (!gaps.some((g) => g.id.startsWith(RANGE_GAP))) return gaps;
  const drawn = drawnAsRange(prediction);
  return gaps.filter((g) => drawn || !g.id.startsWith(RANGE_GAP));
}

/** The id of the notice that says where the models stop being stated. */
export const COAST_ENDS = "coast-ends";

/**
 * The one notice for where the models stop being stated past the end of the
 * flight, as seconds after the flight starts: where the coast could not go on
 * (`"horizon"`, `"events"`) or where the flight ended with no place to carry
 * the craft on from (`"none"`). A coast that ended at a failure or with
 * nothing left to change says nothing, since everything it holds is stated.
 */
export function coastEndGap(
  coast: FramedRun["coast"],
): PredictionGap | undefined {
  if (!coast) return undefined;
  if (coast.end === "none")
    return { id: COAST_ENDS, label: "Not known past the end of the plan" };
  if (coast.end === "horizon" || coast.end === "events")
    return {
      id: COAST_ENDS,
      label: `Not known past ${writeQuantity(value("s", coast.to), { decimals: 0 })}`,
    };
  return undefined;
}

const NO_MODEL_GAPS: readonly PredictionGap[] = [];
/* A flight refused before it started reached none of its steps. */
const NO_STEPS_REACHED: ReadonlySet<string> = new Set();

/**
 * Whether a run was cut at its time limit with a step it could fly not met and
 * no reason given for it, so what the plan would have done there is not known.
 */
export function runCut(run: FramedRun): boolean {
  if (run.outcome.kind !== "flying" || !run.outcome.timeCapped) return false;
  if (run.error !== undefined) return false;
  const reasons = stepReasons(run);
  return run.steps.some(
    (s) =>
      s.covered &&
      s.reachedAt === undefined &&
      !s.unknown &&
      !reasons.has(s.stepId),
  );
}

/**
 * Whether a run ends still flying with a step it could fly not met and no fault
 * of the run's own, which is a plan that can never end. A run cut at its time
 * limit ({@link runCut}) is not one: its plan may yet have ended.
 */
export function neverEnds(run: FramedRun): boolean {
  return (
    run.outcome.kind === "flying" &&
    run.error === undefined &&
    !runCut(run) &&
    run.steps.some((s) => s.covered && s.reachedAt === undefined && !s.unknown)
  );
}

/** The resources not known that one step's own result rests on, in the main run, each from when. Empty without a prediction, for a step the run does not hold, or where the step rests on none. */
export function usePlanningStepUnknown(stepId: string): readonly {
  resource: string;
  name?: string;
  from: number;
}[] {
  const { run } = usePlanningFields("run");
  return useMemo(() => {
    if (run.status !== "ready") return NO_UNKNOWN;
    const main = run.prediction.runs[run.prediction.centre];
    const restsOn = main?.steps.find((s) => s.stepId === stepId)?.restsOn;
    if (!main?.unknown || !restsOn) return NO_UNKNOWN;
    return main.unknown.filter((u) => restsOn.includes(u.resource));
  }, [run, stepId]);
}

const NO_UNKNOWN: readonly {
  resource: string;
  name?: string;
  from: number;
}[] = [];

/**
 * The steps a run ended without ever flying, with nothing before them gone
 * wrong: the run was not stopped by an error, no control was lost, and each
 * comes after the last step the run flew and was never covered or reached. A
 * step in the middle that the run does not fly, such as one done by hand, is
 * not one of them.
 */
export function neverFlown(
  run: FramedRun,
  steps: readonly PlanStep[],
): readonly string[] {
  if (run.error !== undefined || run.departedAt !== undefined) return [];
  let lastFlown = -1;
  run.steps.forEach((s, i) => {
    if (s.covered || s.reachedAt !== undefined) lastFlown = i;
  });
  const byId = new Map(steps.map((s) => [s.id, s]));
  return run.steps
    .filter(
      (s, i) =>
        i > lastFlown &&
        s.covered === false &&
        s.reachedAt === undefined &&
        !notFlownByAnyPilot(byId.get(s.stepId)),
    )
    .map((s) => s.stepId);
}

/** Whether a run has a step it {@link neverFlown}. The plan has no verdict then, since it is not known whether that step would be met. */
export function endedBeforeAStep(
  run: FramedRun,
  steps: readonly PlanStep[],
): boolean {
  return neverFlown(run, steps).length > 0;
}

/** The step kinds the prediction does not fly, which a run never covers: one done by hand, and one that settles the propellant. */
const NOT_FLOWN_BY_THE_PILOT: ReadonlySet<string> = new Set([
  "manual",
  "settle-propellant",
]);

/** Whether a step is one no run covers: of a kind no pilot flies. */
const notFlownByAnyPilot = (step: PlanStep | undefined): boolean =>
  step !== undefined && NOT_FLOWN_BY_THE_PILOT.has(step.kind);

/** The steps a flight waits for. An Action group step carries on, so the step after it starts when the one before it ends. */
const awaitedSteps = (steps: readonly PlanStep[]): readonly PlanStep[] =>
  steps.filter((s) => s.kind !== ACTION_GROUP_KIND);

/** The steps the prediction's main run {@link neverFlown}, by id. Empty without a prediction. */
export function usePlanningUnflown(): readonly string[] {
  const { run, steps } = usePlanningFields("run", "steps");
  return useMemo(() => {
    if (run.status !== "ready" || !steps) return NONE_UNFLOWN;
    const main = run.prediction.runs[run.prediction.centre];
    return main === undefined ? NONE_UNFLOWN : neverFlown(main, steps);
  }, [run, steps]);
}

const NONE_UNFLOWN: readonly string[] = [];

/** Where a run stopped being predicted, and the steps of the plan it had not reached by then. */
export interface NotPredicted {
  /** The run second the pilot read what the prediction does not carry. */
  t: number;
  /** What it read, in the pilot's words. */
  text: string;
  /** The ids of the steps the run had not reached, each not known, whichever pilot flies them. */
  steps: ReadonlySet<string>;
}

/** Where the prediction's main run stopped being predicted, or `undefined` for a run predicted to its end and without a prediction. */
export function usePlanningNotPredicted(): NotPredicted | undefined {
  const { run } = usePlanningFields("run");
  return useMemo(() => {
    if (run.status !== "ready") return undefined;
    const main = run.prediction.runs[run.prediction.centre];
    if (main?.notPredicted === undefined) return undefined;
    return {
      ...main.notPredicted,
      steps: new Set(
        main.steps
          .filter((s) => s.reachedAt === undefined)
          .map((s) => s.stepId),
      ),
    };
  }, [run]);
}

/**
 * True while the game is in on-rails time warp and planning holds its
 * predictions: the prediction on show, if any, stays, and no new one starts
 * until warp returns to real time or to physics warp. Used by the planning
 * pane's heading and by the Flight Plan tile.
 */
export function usePlanningWarpHeld(): boolean {
  return usePlanningFields("warpHeld").warpHeld;
}

/** Whether planning has a prediction client, so a plan not yet predicted is to be. */
export function usePlanningPredicts(): boolean {
  return usePlanningFields("predicts").predicts;
}

/** Whether the prediction's main run is a plan that can never end. `false` without a prediction. */
export function usePlanningNeverEnds(): boolean {
  const { run } = usePlanningFields("run");
  return useMemo(() => {
    if (run.status !== "ready") return false;
    const main = run.prediction.runs[run.prediction.centre];
    return main !== undefined && neverEnds(main);
  }, [run]);
}

/** Whether the prediction's main run was cut at its time limit before a step of the plan. `false` without a prediction. */
export function usePlanningRunCut(): boolean {
  const { run } = usePlanningFields("run");
  return useMemo(() => {
    if (run.status !== "ready") return false;
    const main = run.prediction.runs[run.prediction.centre];
    return main !== undefined && runCut(main);
  }, [run]);
}

/** The ids of the steps the prediction's main run reached before a propagation provider refused it, or `undefined` unless it was refused before its last step. */
export function usePlanningRefusedMainRun(): ReadonlySet<string> | undefined {
  const { run } = usePlanningFields("run");
  return useMemo(() => {
    if (run.status === "refused") return NO_STEPS_REACHED;
    if (run.status !== "ready") return undefined;
    const main = run.prediction.runs[run.prediction.centre];
    if (!main || !refusedBeforeLastStep(main)) return undefined;
    return new Set(
      main.steps.filter((s) => s.reachedAt !== undefined).map((s) => s.stepId),
    );
  }, [run]);
}

/** When the craft can and cannot be reached along the predicted flight, or `undefined` while there is no prediction to sweep. */
export function usePlanningContacts(): PlanningContacts | undefined {
  return usePlanningFields("contacts").contacts;
}

/** The Flight Plan steps the prediction is flying, as they stand now, for a reading drawn on demand rather than subscribed to. */
export function planningStepsNow(): readonly PlanStep[] | undefined {
  return state.steps;
}

/** When the craft can and cannot be reached, as it stands now, for a reading drawn on demand rather than subscribed to. */
export function planningContactsNow(): PlanningContacts | undefined {
  return state.contacts;
}

/** What the prediction leaves out for this craft and plan. Empty without a prediction. */
export function usePlanningGaps(): readonly ModelGap[] {
  return usePlanningFields("gaps").gaps;
}

/**
 * The prediction's gaps, less the action groups when the craft binds nothing
 * to any group the plan fires: a group with nothing on it changes nothing, so
 * leaving it out of the flight leaves nothing out.
 *
 * Groups up to the stock ten are read from the parts' bindings. A group above
 * them is bound only where the backend lists it, because the stock bitmask
 * cannot name one.
 */
export function gapsFor(
  prediction: Pick<Prediction<FramedRun>, "gaps">,
  craft: Pick<EditorCraft, "actionGroups" | "customGroups">,
  steps: readonly PlanStep[] | undefined,
): readonly ModelGap[] {
  const bound = new Set([
    ...craft.actionGroups.flatMap((g) => {
      const custom = /^Custom(\d+)$/.exec(g.group);
      return custom ? [Number(custom[1])] : [];
    }),
    ...(craft.customGroups ?? []).flatMap((g) =>
      g.index > STOCK_CUSTOM_GROUP_COUNT ? [g.index] : [],
    ),
  ]);
  const fired = (steps ?? []).flatMap((s) => {
    const spec = actionGroupOf(s);
    return spec ? [spec.group] : [];
  });
  return fired.some((group) => bound.has(group))
    ? prediction.gaps
    : prediction.gaps.filter((g) => g !== "action-groups");
}

/**
 * The craft in flight as {@link gapsFor} reads it: the groups its parts'
 * action bindings name, and the groups `vessel.control` lists, which is where
 * a group above the stock ten is known.
 */
export function flightBoundGroups(
  parts: Pick<VesselParts, "parts">,
  control: Pick<VesselControl, "actionGroups"> | undefined,
): Pick<EditorCraft, "actionGroups" | "customGroups"> {
  const named = new Set(
    parts.parts.flatMap((p) => p.actionBindings.flatMap((b) => b.groups)),
  );
  return {
    actionGroups: [...named].map((group) => ({
      group,
      mask: 0,
      actions: [],
    })),
    customGroups: control?.actionGroups ?? null,
  };
}

/** The digits a mark keeps after its figure, by unit: whole numbers, except an acceleration, whose figures are small. */
const MARK_DECIMALS: Readonly<Record<string, number>> = { "m/s²": 3 };

/**
 * A pilot's event in plain words for the Timeline, or `undefined` for one
 * that is marked another way or says nothing an operator jumps to. A script's
 * own steering line is read for the pitch it asks.
 */
export function markLabel(event: PilotEvent): string | undefined {
  /* Each stage is marked from the run's own stage list, by number. */
  if (event.kind === "stage") return undefined;
  /* A note is a mark only when it is for a plan step, such as the reason a step could not be carried out, when it stops the plan, or when a source stops there waiting for something no step gives it. */
  if (event.stalls) return undefined;
  if (event.kind === "note")
    return event.step !== undefined ||
      event.critical ||
      (event.ends && event.waits !== undefined)
      ? event.text
      : undefined;
  if (event.kind === "error") return event.text || "Pilot stopped";
  if (event.height !== undefined)
    return `${event.text} ${writeQuantity(value("m", event.height), { decimals: 1 })}`;
  if (event.quantity !== undefined)
    return `${event.text} ${writeQuantity(event.quantity, { decimals: MARK_DECIMALS[event.quantity.unit] ?? 0 })}`;
  if (event.kind !== "steer") return event.text;
  const heading = /^heading\(\s*[\d.]+\s*,\s*(-?[\d.]+)\s*\)$/i.exec(
    event.text,
  );
  if (heading) {
    return `Pitch to ${writeQuantity(value("°", Number(heading[1])), { decimals: 0 })}`;
  }
  if (/^srfprograde$/i.test(event.text)) return "Hold surface prograde";
  if (/^prograde$/i.test(event.text)) return "Hold prograde";
  return event.text;
}

/** A mark as a run gives it, before the Timeline's own are picked from among them. */
type RunMark = PlanningResourceMark & {
  /** True for something under way, which the Timeline does not mark. */
  passing?: true;
};

/** The moments of a run an operator can jump to: each stage, each plan step reached and each thing the pilot did. */
export function marksOf(
  run: Pick<FramedRun, "stages" | "steps" | "events">,
  baseUt: number,
  steps: readonly PlanStep[] | undefined,
  firstStep = 1,
): RunMark[] {
  /* A manual step is marked by the label the operator gave it. */
  const stepName = new Map(
    (steps ?? []).map((s, i) => {
      const label = s.kind === "manual" ? s.inputs.label : undefined;
      return [
        s.id,
        typeof label === "string" && label.trim() !== ""
          ? label.trim()
          : `Step ${i + firstStep}`,
      ];
    }),
  );
  /* An Action group step is marked by the pilot's event for the group it fired, so its step mark is left out. */
  const grouped = new Set(
    (steps ?? []).filter((s) => actionGroupOf(s)).map((s) => s.id),
  );
  return [
    ...run.stages.map((m) => ({ t: m.t, label: `Stage ${m.stage}` })),
    /* A step the plan's own list does not name, such as a maneuver node's burn, is marked by the pilot's events instead. */
    ...run.steps.flatMap((s) => {
      const label = stepName.get(s.stepId);
      return s.reachedAt === undefined ||
        label === undefined ||
        grouped.has(s.stepId)
        ? []
        : [{ t: s.reachedAt, label, priority: 1 }];
    }),
    ...run.events.flatMap((e) => {
      const label = markLabel(e);
      if (label === undefined) return [];
      const mark = {
        t: e.t,
        label,
        ...(e.condition !== undefined ? { condition: e.condition } : {}),
        ...(e.consequence ? { consequence: true } : {}),
        ...(e.projected ? { projected: true } : {}),
        ...(e.latestT !== undefined ? { latestUt: baseUt + e.latestT } : {}),
        ...(e.possible ? { possible: true } : {}),
        /* A script taking or letting go of a control is under way too, whichever pilot reports it. */
        ...(e.passing ||
        (e.holds && (e.kind === "throttle" || e.kind === "steer"))
          ? { passing: true as const }
          : {}),
        ...(e.critical ? { priority: 2, tone: "no-go" as const } : {}),
        /* A wait for what a step of the plan gives is part of the plan; one for what none gives is where it stalls. */
        ...(e.waits !== undefined
          ? {
              priority: 2,
              ...(e.givenBy === undefined ? { tone: "no-go" as const } : {}),
            }
          : {}),
        /* The reason a plan step could not be carried out is a failure unless it says otherwise, and it is never left unlabelled for a crowd. */
        ...(isStepReason(e)
          ? { priority: 2, tone: e.tone ?? ("no-go" as const) }
          : {}),
        /* A script stopped by a fault of its own is a failure. */
        ...(e.kind === "error" && e.source !== undefined && !e.unknown
          ? { priority: 2, tone: "no-go" as const }
          : {}),
        /* Where a script read what the prediction does not carry is labelled, as an ordinary mark: nothing went wrong in the flight there. */
        ...(e.kind === "error" && e.unknown ? { priority: 2 } : {}),
        /* A condition the plan runs into is a caution; what follows from one, such as crew lost, is a failure. */
        ...(e.kind === "condition"
          ? {
              tone:
                e.tone ??
                (e.consequence ? ("no-go" as const) : ("caution" as const)),
            }
          : {}),
        /* How far a scan has got is marked ahead of the marks that name nothing in particular. */
        ...(e.kind === "action" && e.quantity !== undefined
          ? { priority: 1 }
          : {}),
      };
      return [mark];
    }),
  ]
    .sort((a, b) => a.t - b.t)
    .map(({ t, ...mark }) => ({ ut: baseUt + t, ...mark }));
}

/** The seconds within which two marks are of one moment. */
const ONE_MOMENT_SECONDS = 1;

/** A consequence's mark that names who it is about, as `"<who>: <what>"`. */
const ABOUT_ONE = /^[^:]+: (.+)$/;

/**
 * One mark for each thing that happens to several at one moment, with the
 * count after it: the same loss for three crew reads as the words without who
 * they are about, and two parts of one kind that overheat together as the one
 * label they share.
 */
function counted(marks: readonly RunMark[]): PlanningResourceMark[] {
  const groups: {
    what: string;
    mark: RunMark;
    count: number;
  }[] = [];
  const out: (RunMark | (typeof groups)[number])[] = [];
  for (const mark of marks) {
    const what =
      (mark.consequence ? ABOUT_ONE.exec(mark.label)?.[1] : undefined) ??
      mark.label;
    const group = groups.find(
      (g) =>
        g.what === what &&
        g.mark.tone === mark.tone &&
        Math.abs(g.mark.ut - mark.ut) <= ONE_MOMENT_SECONDS,
    );
    if (group) group.count += 1;
    else {
      const first = { what, mark, count: 1 };
      groups.push(first);
      out.push(first);
    }
  }
  return out.map((entry) => {
    if (!("count" in entry)) return entry;
    const { what, mark, count } = entry;
    return count === 1
      ? mark
      : {
          ...mark,
          label: `${what.charAt(0).toUpperCase()}${what.slice(1)} (${count})`,
        };
  });
}

/**
 * The marks the Timeline draws: the plan's steps and the states the flight is
 * really in. Left out are what is only under way, and the moments a figure
 * stops being known, which the sections of the pane say beside the figure.
 */
export const drawnMarks = (marks: readonly RunMark[]) =>
  counted(
    marks.filter((m) => !m.passing && !m.condition?.startsWith("unknown.")),
  );

/** Mass or centre-of-mass disagreement with the game above which the craft's figures are reported as not adding up. */
const MASS_TOLERANCE = 0.01;
const CENTRE_TOLERANCE = 0.1;

/* The prediction's samples go as frames, so this stays empty, and the same array, for the host to tell that only the runs changed. */
const NO_SAMPLES: readonly never[] = [];

/** The Topics the source watches for itself, whose readings a prediction model is handed from the same watch. */
const OWN_TOPICS: readonly string[] = [
  "editor.craft",
  "editor.parts",
  "editor.physics",
  "editor.launch",
  "trackingStation.bodies",
  "trackingStation.catalog",
];

/** What the source has heard of the editor, as it arrived. */
interface Heard {
  craft?: EditorCraft;
  /** The game time the craft was read at. */
  craftAt?: number;
  parts?: EditorParts;
  physics?: EditorPhysics;
  launch?: EditorLaunch;
  bodies?: SystemBodies;
  occlusion?: CommsOcclusion;
  stations?: CommsGroundStations;
  links?: CommsEditorLinks;
  /** The other craft, for a plan that picks one as its target. */
  catalog?: TrackingStationCatalog;
}

/** The mode Planning is shown in, which its frames are stamped with. */
const PLANNING_MODE = "planning";

/** What planning mode last published, which the next round marks as superseded while it flies. */
let onShow: ModeSourceOutput | undefined;

/** The least time, in milliseconds, between two publishes of drawn runs' contact sweeps while more are awaited. */
const SWEPT_SAY_SPACING_MS = 100;
let sweptSaySpacingMs = SWEPT_SAY_SPACING_MS;

/** Sets the least time between two publishes of drawn runs' contact sweeps while more are awaited, for a test. `undefined` puts back the usual one. */
export function setPlanningSweptSpacingForTests(ms: number | undefined): void {
  sweptSaySpacingMs = ms ?? SWEPT_SAY_SPACING_MS;
}

/** The least time, in milliseconds, between two publishes of a result still forming. */
const PLANNING_PUBLISH_SPACING_MS = 1000;
let publishSpacingMs = PLANNING_PUBLISH_SPACING_MS;

/** Sets the least time between two publishes of a result still forming, for a test. `undefined` puts back the usual one. */
export function setPlanningPublishSpacingForTests(
  ms: number | undefined,
): void {
  publishSpacingMs = ms ?? PLANNING_PUBLISH_SPACING_MS;
}

type FormingPlaces = NonNullable<
  ModeForming | undefined
>["paths"][number]["places"];

const DEGREE_PLACES = 1e4;
const formedPlaces = new WeakMap<readonly TrackPoint[], FormingPlaces>();

/* A path still forming is only drawn, so it carries places alone, to about ten metres, which is what a station is sent each time it grows. */
function placesOf(track: readonly TrackPoint[]): FormingPlaces {
  const had = formedPlaces.get(track);
  if (had) return had;
  const round = (degrees: number) =>
    Math.round(degrees * DEGREE_PLACES) / DEGREE_PLACES;
  const places = track.flatMap((p) =>
    p.body !== undefined
      ? []
      : [{ latitude: round(p.latitude), longitude: round(p.longitude) }],
  );
  formedPlaces.set(track, places);
  return places;
}

/** How one round of predictions for a craft and plan is published. */
interface RoundOf {
  /** The game time the run's start stands for. */
  baseUt: number;
  publish: ModeSourceContext["publish"];
  /** What the frames a run is shown from are built from, by the worker for each run and here for the craft alone. */
  frameAsk: PlanningFrameAsk;
  gapsOf: (prediction: Prediction<FramedRun>) => readonly ModelGap[];
  /** The game time the Timeline counts T+0 from, for the run the tiles read. */
  launchUtOf: (reading: FramedRun | undefined) => number | undefined;
  marksOf: (reading: FramedRun) => PlanningResourceMark[];
  /** The control rules of the models in force, for the bands a run's stretches without control are shown as. */
  controlRulesOf?: () => readonly PredictionControlRule[];
  /** True for a craft that starts on the pad or runway before launch, which the landing summary says of a run held at rest. */
  onPad?: boolean;
  /** Set for a craft in the vehicle editor: each ready prediction is kept for the recorder, under this craft name. */
  keepFor?: string;
  /** The comms world the craft's contact is swept in, as it stands now. Absent where contact is not predicted. */
  commsOf?: () => {
    body: string;
    world: Parameters<typeof contactsFor>[0];
    /** What the world was built from, as a sweeper builds the same world from it. */
    inputs: ContactWorldInputs;
  };
  /** Told each time the round says where its prediction stands. */
  shown?: () => void;
}

/**
 * `commsOf` for a source: the comms world from what it has heard, built again
 * only when something it was built from is a new reading, so the same world is
 * handed back while nothing changed and what is cached against it holds.
 */
function commsMemo(
  heard: () => {
    body: string;
    parts: Parameters<typeof hasAntenna>[0];
    occlusion: CommsOcclusion | undefined;
    stations: CommsGroundStations | undefined;
    links: CommsEditorLinks | undefined;
    link?: CommsConfiguration | undefined;
    relays?: readonly ContactRelay[] | undefined;
    /** Where `link` was set up from. */
    model?: CommsModelSource | undefined;
    /** The id the comms model names the craft by, absent for the craft in the vehicle editor. */
    craftId?: string | undefined;
  },
): NonNullable<RoundOf["commsOf"]> {
  let last:
    | {
        args: ReturnType<typeof heard>;
        out: ReturnType<NonNullable<RoundOf["commsOf"]>>;
      }
    | undefined;
  return () => {
    const args = heard();
    if (
      last &&
      last.args.body === args.body &&
      last.args.parts === args.parts &&
      last.args.occlusion === args.occlusion &&
      last.args.stations === args.stations &&
      last.args.links === args.links &&
      last.args.link === args.link &&
      last.args.craftId === args.craftId &&
      JSON.stringify(last.args.relays ?? []) ===
        JSON.stringify(args.relays ?? [])
    )
      return last.out;
    const antenna = hasAntenna(args.parts);
    const out = {
      body: args.body,
      world: contactWorld({
        bodyName: args.body,
        occlusion: args.occlusion,
        stations: args.stations,
        links: args.links,
        link: args.link,
        relays: args.relays,
        antenna,
        craftId: args.craftId,
      }),
      inputs: {
        bodyName: args.body,
        ...(args.occlusion ? { occlusion: args.occlusion } : {}),
        ...(args.stations ? { stations: args.stations } : {}),
        ...(args.links ? { links: args.links } : {}),
        ...(args.relays ? { relays: args.relays } : {}),
        antenna,
        ...(args.link && args.model ? { model: args.model } : {}),
        ...(args.craftId === undefined ? {} : { craftId: args.craftId }),
      },
    };
    last = { args, out };
    return out;
  };
}

/**
 * One round of predictions: what is said and published as its runs arrive,
 * and the flight of its input. `fly` answers how to end the round.
 */
/** Where the star is overhead on a body at a moment, which a plan hands a widget that draws what the sun lights. */
interface SubsolarPoint {
  ut: number;
  latitude: number;
  longitude: number;
}

/** The seconds between the stated places of the sun, which a widget reads between by interpolating. */
const SUBSOLAR_EVERY_S = 60;
/** The most places of the sun stated for a run, however long its span: a coast of years is stated as coarsely as it takes. */
const SUBSOLAR_MOST = 2_000;

/**
 * The places the star is overhead on `body`, from `baseUt` for `span` seconds,
 * and at the end: every {@link SUBSOLAR_EVERY_S} seconds, or further apart where
 * that would be more than {@link SUBSOLAR_MOST} places. They stop where the
 * provider was not asked where the bodies are, as nothing is stated past it.
 */
export function subsolarPoints(
  system: SolarSystem,
  body: string,
  baseUt: number,
  span: number,
): SubsolarPoint[] {
  const points: SubsolarPoint[] = [];
  const every = Math.max(SUBSOLAR_EVERY_S, span / SUBSOLAR_MOST);
  for (let t = 0; t <= span + every; t += every) {
    const at = Math.min(t, span);
    try {
      const sun = system.subsolar(body, at);
      if (sun) points.push({ ut: baseUt + at, ...sun });
    } catch (e) {
      if (e instanceof Error && e.name === PATH_REFUSED_ERROR) break;
      throw e;
    }
    if (at === span) break;
  }
  return points;
}

/** A run's devices on the game's clock: the run seconds they were on, and from when their state was not known. */
export function deviceSpans(
  devices: readonly RunDevice[],
  baseUt: number,
): PlanDevice[] {
  return devices.map((d) => ({
    id: d.id,
    label: d.label,
    on: d.on.map((s) => ({ fromUt: baseUt + s.from, toUt: baseUt + s.to })),
    ...(d.unknownFrom === undefined
      ? {}
      : { unknownFromUt: baseUt + d.unknownFrom }),
  }));
}

/** The stretch of the plan each of its steps covers in a run that ends when its own outcome or last resource sample does. */
export function runStepSpans(
  steps: readonly { id: string; kind: string }[],
  run: Pick<FramedRun, "steps" | "outcome" | "resources">,
  baseUt: number,
):
  | {
      id: string;
      kind: string;
      fromUt: number;
      toUt: number;
      unknown?: boolean;
      unmet?: boolean;
    }[]
  | undefined {
  if (steps.length > 0 && run.steps.length === 0) return undefined;
  const ends = Math.max(run.outcome.t, run.resources?.at(-1)?.t ?? 0);
  return stepSpans(steps, run, baseUt, baseUt + ends);
}

/** The stretch of the plan each of its steps covers in a run, as `ModeSourceOutput.steps` states them. */
export function stepSpans(
  steps: readonly { id: string; kind: string }[],
  run: Pick<FramedRun, "steps">,
  baseUt: number,
  endUt: number,
): {
  id: string;
  kind: string;
  fromUt: number;
  toUt: number;
  unknown?: boolean;
  unmet?: boolean;
}[] {
  const reached = new Map(run.steps.map((r) => [r.stepId, r] as const));
  const spans: {
    id: string;
    kind: string;
    fromUt: number;
    toUt: number;
    unknown?: boolean;
    unmet?: boolean;
  }[] = [];
  let from = baseUt;
  for (const step of steps) {
    const flown = reached.get(step.id);
    if (flown && !flown.covered) continue;
    /* An Action group step carries on, so the step after it starts where this one does, met or not. */
    const alongside = step.kind === ACTION_GROUP_KIND;
    if (flown?.reachedAt === undefined) {
      /* The run ended inside the first step it did not meet, and never reached those after it. */
      if (flown && endUt > from)
        spans.push({
          id: step.id,
          kind: step.kind,
          fromUt: from,
          toUt: endUt,
          unmet: true,
          ...(flown.unknown ? { unknown: true } : {}),
        });
      if (alongside) continue;
      break;
    }
    const to = baseUt + flown.reachedAt;
    spans.push({
      id: step.id,
      kind: step.kind,
      fromUt: from,
      toUt: to,
      ...(flown.unknown ? { unknown: true } : {}),
    });
    if (!alongside) from = to;
  }
  return spans;
}

function newRound(of: RoundOf) {
  /*
   * Set while this round's first flight is not finished: whether what is on
   * show is still the result before it, the track of each run heard from, and
   * the runs that have ended.
   */
  let forming:
    | {
        superseded: boolean;
        tracks: Map<number, readonly TrackPoint[]>;
        ended: Set<number>;
      }
    | undefined;
  const formingOutput = (): ModeForming | undefined =>
    forming && {
      superseded: forming.superseded,
      paths: [...forming.tracks].flatMap(([run, track]) => {
        const places = placesOf(track);
        return forming?.ended.has(run) || places.length === 0
          ? []
          : [{ ...(run === 0 ? { main: true } : {}), places }];
      }),
    };
  /* The drawn runs in the order they were first published, which is kept so that a station is sent each of them once. */
  const publishOrder = new Set<FramedRun>();
  const inPublishOrder = (drawn: readonly FramedRun[]) => {
    const now = new Set(drawn);
    for (const run of publishOrder) if (!now.has(run)) publishOrder.delete(run);
    for (const run of drawn) publishOrder.add(run);
    return [...publishOrder];
  };
  /* The craft alone is built here once; a run's frames come built from the worker. */
  let alone: { frames: readonly string[]; summary?: LayerSummary } | undefined;
  const framesOf = (run: FramedRun | undefined) => {
    if (run?.frames) return { frames: run.frames, summary: run.frameSummary };
    alone ??= planningFrames(of.frameAsk);
    return alone;
  };
  const tracks = new WeakMap<FramedRun, ModeRun["samples"]>();
  /* To the centimetre and the millisecond: a batch of runs goes to every station as text, and a path drawn on a map shows nothing finer. */
  const trackOf = (run: FramedRun) => {
    const had = tracks.get(run);
    if (had) return had;
    /* A run's path is drawn over the body it starts about alone: the stretch about another body is on another map. */
    const samples = run.track.flatMap((p) =>
      p.body !== undefined
        ? []
        : [
            {
              topic: "vessel.flight",
              validAt: roundedTo(of.baseUt + p.t, 3),
              payload: {
                latitude: roundedTo(p.latitude, 7),
                longitude: roundedTo(p.longitude, 7),
                altitudeAsl: roundedTo(p.altitude, 2),
              },
            },
          ],
    );
    tracks.set(run, samples);
    return samples;
  };
  /*
   * What the sweeps of one run found, for the comms world as it was heard, so
   * the same contacts, spans and samples are handed back while nothing they
   * came from changed. A run is swept only once the provider has turned the
   * launch body for its own track, so what the provider says later for
   * another run's track changes nothing in it. Until a sweep is back nothing
   * is said of the run's contact.
   */
  interface RunSweeps {
    heard: ContactWorld;
    contacts?: PlanningContacts;
    spans?: readonly ContactSpan[];
    /* The run's path with its delay. */
    samples?: ModeRun["samples"];
    /* The sweeps asked for, answered or not, by whether they were for the run the tiles read. */
    asked: Set<boolean>;
    /* Those not yet answered, each with what says it is no longer wanted. */
    waiting: Map<boolean, () => void>;
    /* How many times the sweep for the run the tiles read has been made and answered nothing. */
    failures: number;
    /* Set once those answered nothing {@link SWEEP_TRIES} times, so the contacts say so in place of waiting. */
    failed?: boolean;
  }
  /* The runs with a sweep asked for and not yet answered. */
  const awaited = new Set<FramedRun>();
  const runSweeps = new WeakMap<FramedRun, RunSweeps>();
  let sweepRound: ContactSweepRound | undefined;
  let sweepsEnded = false;
  const worlds = new WeakMap<ContactWorld, number>();
  /**
   * What the sweeps of `run` in the world `heard` have found so far. A sweep
   * not yet made is asked for, as the run the tiles read when `reading`, and
   * the contacts are said again when it is back.
   */
  const sweepsOf = (
    run: FramedRun,
    heard: ContactWorld,
    inputs: ContactWorldInputs,
    reading: boolean,
  ): RunSweeps => {
    let kept = runSweeps.get(run);
    if (!kept || kept.heard !== heard) {
      kept = { heard, asked: new Set(), waiting: new Map(), failures: 0 };
      runSweeps.set(run, kept);
    }
    const found = kept;
    const have = reading ? found.contacts : (found.spans ?? found.contacts);
    if (have || found.asked.has(reading) || sweepsEnded || !contactSweeper)
      return found;
    sweepRound ??= contactSweeper.round();
    let world = worlds.get(heard);
    if (world === undefined) {
      world = sweepRound.world(inputs);
      worlds.set(heard, world);
    }
    const asked = sweepRound.sweep(world, {
      track: run.track,
      baseUt: of.baseUt,
      delayEvery: DRAWN_DELAY_SECONDS,
      reading,
    });
    found.asked.add(reading);
    found.waiting.set(reading, asked.drop);
    awaited.add(run);
    void asked.answer.then((answer) => {
      const wanted = found.waiting.get(reading) === asked.drop;
      if (wanted) {
        found.waiting.delete(reading);
        if (found.waiting.size === 0) awaited.delete(run);
      }
      if (sweepsEnded) return;
      /* A sweep still wanted that answered nothing is asked for again, up to {@link SWEEP_TRIES} times, and then the contacts say it was not heard. A dropped sweep answers nothing too, and is not asked for. */
      if (!answer) {
        if (!wanted || !reading) return;
        found.failures += 1;
        if (found.failures < SWEEP_TRIES) {
          found.asked.delete(reading);
          commsLog.info(
            `contact sweep answered nothing, asking again (try ${found.failures + 1} of ${SWEEP_TRIES})`,
          );
        } else {
          found.failed = true;
          commsLog.info(
            `contact sweep not heard after ${SWEEP_TRIES} tries; the contacts stop waiting`,
          );
        }
        resay?.();
        return;
      }
      if (answer.contacts) found.contacts = answer.contacts;
      if (answer.spans) found.spans = answer.spans;
      found.samples =
        answer.delay.length === 0
          ? trackOf(run)
          : [
              ...trackOf(run),
              ...answer.delay.map((d) => ({
                topic: "comms.delay",
                validAt: d.ut,
                payload: { oneWaySeconds: d.seconds },
              })),
            ];
      sweptSay(reading);
    });
    return found;
  };
  /*
   * Each sweep is answered in its own turn of the page, and saying the result
   * again publishes all of it. The run the tiles read is said at once. The
   * drawn runs' sweeps are said together: when the last one awaited is back,
   * and meanwhile no more often than {@link SWEPT_SAY_SPACING_MS}.
   */
  let sweptDue: ReturnType<typeof setTimeout> | undefined;
  const sweptSay = (reading: boolean) => {
    if (!reading && awaited.size > 0) {
      sweptDue ??= setTimeout(() => {
        sweptDue = undefined;
        if (!sweepsEnded) resay?.();
      }, sweptSaySpacingMs);
      return;
    }
    clearTimeout(sweptDue);
    sweptDue = undefined;
    resay?.();
  };
  /* The contacts of a world that names why it has none, which asks no comms model and is made here. */
  const unswept = new WeakMap<
    FramedRun,
    {
      why: "no-model" | "no-stations" | "not-heard";
      contacts: PlanningContacts;
    }
  >();
  const unsweptOf = (
    why: "no-model" | "no-stations" | "not-heard",
    body: string,
    reading: FramedRun,
  ) => {
    const had = unswept.get(reading);
    if (had && had.why === why) return had.contacts;
    const contacts = contactsFor(why, body, reading.track, of.baseUt);
    unswept.set(reading, { why, contacts });
    return contacts;
  };
  /* The predicted delay of a sweep as the samples of the Topic, one array a sweep. */
  const delaySamples = new WeakMap<PlanningContacts, ModeSample[]>();
  const delayOf = (contacts: PlanningContacts): ModeSample[] | undefined => {
    if (contacts.delay.length === 0) return undefined;
    const had = delaySamples.get(contacts);
    if (had) return had;
    const made = contacts.delay.map((d) => ({
      topic: "comms.delay",
      validAt: d.ut,
      payload: {
        oneWaySeconds: d.seconds,
        source: d.seconds === null ? 0 : 1,
        meta: { source: "planning" },
      },
    }));
    delaySamples.set(contacts, made);
    return made;
  };
  let chuteCount: number | undefined;
  /* The ground under each run by its number, once asked for: `"assumed"` when nothing answered, and absent while the answer is awaited. */
  let ground:
    | { label: string; heights: readonly (number | undefined)[] }
    | "assumed"
    | undefined;
  const groundOf = (run: FramedRun): LandingGround | undefined => {
    if (!ground) return undefined;
    const height = ground === "assumed" ? undefined : ground.heights[run.run];
    if (ground === "assumed" || height === undefined)
      return { altitude: 0, basis: "assumed" };
    return height > 0
      ? { altitude: height, basis: "terrain", source: ground.label }
      : { altitude: 0, basis: "sea-level", source: ground.label };
  };
  /* The solar system the flying prediction places its bodies with, which contact is swept in. */
  let system: SolarSystem | undefined;
  /* What the provider is asked how a body turns with, and the instants already asked for, so a refusal is not asked again. */
  let orientationAsk:
    | {
        placed: NonNullable<PredictionInput["system"]>;
        paths: PathSource;
        asked: Set<string>;
        /* How many times each instant has been asked for. */
        tries: Map<string, number>;
        /* Whether the provider has ever turned any body, so a body it will not turn is told from a provider that answers nothing. */
        received: boolean;
        /* Set once an instant has been asked for {@link ORIENTATION_TRIES} times with no answer from the provider at all. */
        failed: boolean;
        pending: boolean;
        /* Aborted once the prediction it asks for is replaced or stopped, so a lost answer is not asked for after. */
        stop: AbortController;
      }
    | undefined;
  /**
   * The game times, by body, the contact sweep of `tracks` reads and the
   * provider has neither given an orientation for nor been asked about, or
   * `undefined` when there are none.
   */
  const orientationsLacking = (
    tracks: readonly (readonly TrackPoint[])[],
  ): Record<string, number[]> | undefined => {
    const asking = orientationAsk;
    const from = system;
    if (!asking || !from || !launchBody) return undefined;
    const wanted = contactInstants(
      launchBody,
      tracks,
      of.baseUt,
      DRAWN_DELAY_SECONDS,
      gridOf(from),
    );
    const missing: Record<string, number[]> = {};
    for (const [body, uts] of Object.entries(wanted)) {
      const fresh = uts.filter(
        (ut) =>
          !from.hasOrientationAt(body, ut) &&
          !asking.asked.has(`${body}@${ut}`),
      );
      if (fresh.length > 0) missing[body] = fresh;
    }
    return Object.keys(missing).length > 0 ? missing : undefined;
  };
  /**
   * Whether the provider's orientation is held for every instant the contact
   * sweep of `tracks` reads. The instants not held are asked for in one batch
   * for each body, and the contacts are said again when the answer arrives. An
   * instant the answer lacks is asked for again, up to {@link ORIENTATION_TRIES}
   * times, and an ask not answered within {@link ORIENTATION_TIMEOUT_MS} counts
   * as unanswered. One ask is out at a time, so instants found lacking meanwhile are asked
   * for when its answer has come.
   */
  const orientationHeld = (tracks: readonly (readonly TrackPoint[])[]) => {
    const asking = orientationAsk;
    const missing = orientationsLacking(tracks);
    if (!asking || !missing) return true;
    if (asking.pending) return false;
    asking.pending = true;
    for (const [body, uts] of Object.entries(missing))
      for (const ut of uts) {
        const key = `${body}@${ut}`;
        asking.asked.add(key);
        asking.tries.set(key, (asking.tries.get(key) ?? 0) + 1);
      }
    const sentAt = Date.now();
    const tryOf = Math.max(
      ...Object.entries(missing).flatMap(([body, uts]) =>
        uts.map((ut) => asking.tries.get(`${body}@${ut}`) ?? 0),
      ),
    );
    const instants = Object.entries(missing)
      .map(([body, uts]) => `${body} ${uts.length} instants`)
      .join(", ");
    /* The provider's turns are taken in, whenever they come, while the prediction they were asked for is the one on screen. */
    const take = (answer: Awaited<ReturnType<typeof loadOrientations>>) => {
      if (orientationAsk !== asking || !system) return false;
      if (Object.keys(answer).length === 0) return false;
      asking.received = true;
      asking.failed = false;
      system = system.withOrientations(answer);
      sweepRound?.orientations(answer);
      return true;
    };
    const settle = (
      answer: Awaited<ReturnType<typeof loadOrientations>>,
      why: string,
    ) => {
      asking.pending = false;
      if (orientationAsk !== asking || !system) return;
      if (take(answer))
        commsLog.info(
          `orientation answered after ${((Date.now() - sentAt) / 1000).toFixed(1)} seconds (try ${tryOf})`,
        );
      /* An instant still lacking is asked for again, until it has been asked for as many times as allowed. */
      let again = false;
      let gaveUp = false;
      for (const [body, uts] of Object.entries(missing))
        for (const ut of uts) {
          if (system.hasOrientationAt(body, ut)) continue;
          const key = `${body}@${ut}`;
          if ((asking.tries.get(key) ?? 0) < ORIENTATION_TRIES) {
            asking.asked.delete(key);
            again = true;
            continue;
          }
          if (asking.received || asking.failed) continue;
          asking.failed = true;
          gaveUp = true;
        }
      if (again)
        commsLog.info(
          `orientation ask ${why}, asking again (try ${tryOf + 1} of ${ORIENTATION_TRIES}): ${instants}`,
        );
      if (gaveUp)
        commsLog.info(
          `orientation not heard after ${ORIENTATION_TRIES} tries; the contacts stop waiting`,
        );
      resay?.();
    };
    let answered = false;
    const timer = setTimeout(() => {
      if (answered) return;
      answered = true;
      settle(
        {},
        `unanswered after ${Math.round(orientationTimeoutMs / 1000)} seconds`,
      );
    }, orientationTimeoutMs);
    /* A timed-out ask is not withdrawn: its answer is still taken when it comes, so the contacts need not wait on the ask sent after it. */
    loadOrientations(
      asking.placed,
      asking.paths,
      missing,
      asking.stop.signal,
    ).then(
      (answer) => {
        if (answered) {
          if (take(answer)) {
            commsLog.info(
              `orientation answered late, after ${((Date.now() - sentAt) / 1000).toFixed(1)} seconds (try ${tryOf})`,
            );
            resay?.();
          }
          return;
        }
        answered = true;
        clearTimeout(timer);
        settle(answer, "answered nothing");
      },
      () => {
        if (answered) return;
        answered = true;
        clearTimeout(timer);
        settle({}, "answered nothing");
      },
    );
    return false;
  };
  /**
   * Whether the provider has answered for the moments the contact sweep of
   * `track` reads, for a track it has been asked about every moment of. While
   * an ask is out, the moments it asked about are not yet held.
   */
  const answeredFor = (track: readonly TrackPoint[]) => {
    const from = system;
    if (!orientationAsk?.pending || !from || !launchBody) return true;
    return Object.entries(
      contactInstants(
        launchBody,
        [track],
        of.baseUt,
        DRAWN_DELAY_SECONDS,
        gridOf(from),
      ),
    ).every(([body, uts]) =>
      uts.every((ut) => from.hasOrientationAt(body, ut)),
    );
  };
  /* The body the flying prediction launches from, whose sun the plan states. */
  let launchBody: string | undefined;
  /* The plan's steps the flying prediction was asked to fly, whose spans the plan states. */
  let planSteps: readonly { id: string; kind: string }[] = [];
  /* The sun's places for the last span asked, so a batch of drawn runs does not work them out again. */
  let sun:
    | { system: SolarSystem; span: number; points: readonly SubsolarPoint[] }
    | undefined;
  /* The run whose resources are published, so a batch of drawn runs does not map the series again. */
  let published: FramedRun | undefined;
  /* The run whose pilot events are published, kept the same way. */
  let publishedEvents: FramedRun | undefined;
  /* Told each sweep of the run the tiles read, so the flight in hand can be flown again with the link's rate. */
  let onSwept:
    | ((reading: FramedRun, contacts: PlanningContacts) => void)
    | undefined;
  const say = (run: PlanningRun, reading?: FramedRun) => {
    const prediction = run.status === "ready" ? run.prediction : undefined;
    const drawn = flownDrawnRuns(prediction?.runs ?? []);
    /* The same prediction said again, as each sweep or comms change does, keeps the run every figure is worked out from, so none is worked out again. */
    const same =
      prediction !== undefined &&
      state.run.status === "ready" &&
      state.run.prediction === prediction;
    const flownFor = planSteps.map((s) => s.id);
    set({
      run: same ? state.run : run,
      ...(prediction
        ? {
            flownFor:
              same &&
              state.flownFor !== undefined &&
              state.flownFor.join("\n") === flownFor.join("\n")
                ? state.flownFor
                : flownFor,
          }
        : { flownFor: undefined, simulating: undefined }),
      startUt: of.baseUt,
      centre: reading?.run ?? 0,
      gaps: prediction ? of.gapsOf(prediction) : NO_GAPS,
      landing:
        prediction && reading && chuteCount !== undefined
          ? summariseLanding(
              reading,
              drawn,
              chuteCount,
              groundOf(reading),
              of.onPad,
            )
          : undefined,
    });
    of.shown?.();
    /* A run the prediction no longer draws is not swept: a plan flown again leaves the sweeps of its first flight waiting ahead of its second. */
    for (const r of awaited) {
      if (r === reading || drawn.includes(r)) continue;
      const found = runSweeps.get(r);
      /* A sweep dropped is asked for again if the run is drawn again. */
      for (const [kind, drop] of found?.waiting ?? []) {
        drop();
        found?.asked.delete(kind);
      }
      found?.waiting.clear();
      awaited.delete(r);
    }
    const comms = of.commsOf?.();
    const asHeard =
      comms && typeof comms.world !== "string" ? comms.world : undefined;
    /*
     * The run the tiles read is swept once the provider has turned the launch
     * body for its own track. A drawn run joins the uncertain stretches once
     * it has for that run's track and its sweep is back, so runs still being
     * asked about or swept take nothing away from what is already said.
     */
    /* A run whose sweep in this world was asked for had the launch body turned for its track then, and what the provider has said is not taken back. */
    const askedFor = (r: FramedRun) => {
      const found = runSweeps.get(r);
      return (
        found !== undefined &&
        found.heard === asHeard &&
        (found.asked.size > 0 ||
          found.spans !== undefined ||
          found.contacts !== undefined)
      );
    };
    const heard =
      !reading ||
      !asHeard ||
      askedFor(reading) ||
      (orientationHeld([reading.track]) && answeredFor(reading.track));
    const sweptOf = (r: FramedRun, c: NonNullable<typeof comms>) => {
      if (typeof c.world === "string") return unsweptOf(c.world, c.body, r);
      if (orientationAsk?.failed) return unsweptOf("not-heard", c.body, r);
      if (!heard) return undefined;
      const found = sweepsOf(r, c.world, c.inputs, true);
      return (
        found.contacts ??
        (found.failed ? unsweptOf("not-heard", c.body, r) : undefined)
      );
    };
    const swept = !reading || !comms ? undefined : sweptOf(reading, comms);
    if (swept && reading) onSwept?.(reading, swept);
    const others = drawn.filter((r) => r !== reading);
    const lacking =
      heard && asHeard
        ? others.filter(
            (r) => !askedFor(r) && orientationsLacking([r.track]) !== undefined,
          )
        : [];
    /* The drawn runs' turns are asked for in one ask once every run is flown, so a prediction asks twice however many batches it flies. */
    const allFlown =
      prediction !== undefined && prediction.runs.length >= prediction.planned;
    if (lacking.length > 0 && allFlown)
      orientationHeld(lacking.map((r) => r.track));
    const agreeing =
      heard && asHeard
        ? others.filter(
            (r) =>
              askedFor(r) || (!lacking.includes(r) && answeredFor(r.track)),
          )
        : [];
    const back =
      comms && asHeard
        ? agreeing.flatMap((r) => {
            const found = sweepsOf(r, asHeard, comms.inputs, false);
            const spans = found.spans ?? found.contacts?.spans;
            return spans ? [spans] : [];
          })
        : [];
    const contacts =
      swept && asHeard && swept.state === "ready"
        ? { ...swept, uncertain: uncertainSpans([swept.spans, ...back]) }
        : swept;
    if (state.contacts !== contacts) set({ contacts });
    const shown =
      reading && of.controlRulesOf
        ? controlBands(reading, of.baseUt, of.controlRulesOf())
        : [];
    const bands = [...(contacts ? contactBands(contacts) : []), ...shown].sort(
      (a, b) => a.startUt - b.startUt,
    );
    if (prediction && reading?.resources) {
      if (published !== reading) {
        published = reading;
        const launch = of.launchUtOf(reading);
        const lastStep = planSteps.at(-1)?.id;
        const planEnd = reading.steps.find(
          (s) => s.stepId === lastStep,
        )?.reachedAt;
        setPlanningResources({
          samples: reading.resources.map((r) => ({
            ut: of.baseUt + r.t,
            amounts: r.amounts,
          })),
          marks: of.marksOf(reading),
          ...(launch !== undefined ? { launchUt: launch } : {}),
          ...(planEnd !== undefined ? { planEndUt: of.baseUt + planEnd } : {}),
        });
      }
    } else {
      published = undefined;
      setPlanningResources(undefined);
    }
    const flown = prediction ? reading : undefined;
    /* With nothing predicted they are cleared whoever published them, which for a craft or plan since changed is an earlier round. */
    if (!flown || publishedEvents !== flown) {
      publishedEvents = flown;
      setPlanningPilotEvents(
        flown?.events.map((e) => ({ ...e, ut: of.baseUt + e.t })),
      );
    }
    const share = prediction ? 1 / Math.max(1, prediction.planned - 1) : 1;
    const launchUt = of.launchUtOf(reading);
    if (of.keepFor !== undefined && reading && drawn.length > 0) {
      const liftoff = launchUt ?? of.baseUt;
      rememberPrediction({
        craftName: of.keepFor,
        takenAt: Date.now(),
        runs: drawn.map((r) => ({
          weight: r.weight * share,
          landed: r.outcome.kind === "impact" && r.outcome.body === undefined,
          track: thin(
            r.track.flatMap((p) =>
              p.body !== undefined
                ? []
                : [
                    {
                      t: p.t - (liftoff - of.baseUt),
                      latitude: p.latitude,
                      longitude: p.longitude,
                      altitude: p.altitude,
                    },
                  ],
            ),
          ),
        })),
        marks: drawnMarks(of.marksOf(reading)).map((m) => ({
          t: m.ut - liftoff,
          label: m.label,
        })),
      });
    }
    /* A run that ended on a control band still open has nothing to draw past its start, so the Timeline says what stopped it, in the band's own words. */
    const stoppedBy = reading
      ? runStoppedBy(reading, of.baseUt, shown)
      : undefined;
    const endUt = stoppedBy
      ? of.baseUt
      : of.baseUt +
        Math.max(reading?.outcome.t ?? 0, reading?.resources?.at(-1)?.t ?? 0);
    const span = endUt - of.baseUt;
    if (system && launchBody && reading && span > 0) {
      if (sun?.system !== system || sun.span !== span) {
        sun = {
          system,
          span,
          points: subsolarPoints(system, launchBody, of.baseUt, span),
        };
      }
    } else sun = undefined;
    const stepsOf = (r: FramedRun) => {
      const steps = runStepSpans(planSteps, r, of.baseUt);
      return steps ? { steps } : {};
    };
    /* A run's delay is stated once its sweep in the world as heard is back. */
    const samplesOf = (r: FramedRun) => {
      const found = runSweeps.get(r);
      return (found?.heard === asHeard && found?.samples) || trackOf(r);
    };
    const layerFrames = framesOf(reading);
    of.publish({
      startUt: of.baseUt,
      endUt,
      samples: (swept && delayOf(swept)) ?? NO_SAMPLES,
      ...(sun ? { subsolar: sun.points } : {}),
      ...(reading && planSteps.length > 0
        ? { steps: stepSpans(planSteps, reading, of.baseUt, endUt) }
        : {}),
      frames: stampedModeFrames(
        PLANNING_MODE,
        layerFrames.frames,
        layerFrames.summary,
      ),
      ...(forming ? { forming: formingOutput() } : {}),
      ...(drawn.length > 0
        ? {
            runs: inPublishOrder(drawn).map((r) => ({
              weight: r.weight * share,
              ...(r.devices && r.devices.length > 0
                ? { devices: deviceSpans(r.devices, of.baseUt) }
                : {}),
              ...stepsOf(r),
              landed:
                r.outcome.kind === "impact" && r.outcome.body === undefined,
              samples: samplesOf(r),
            })),
          }
        : {}),
      ...(reading
        ? {
            marks: drawnMarks(of.marksOf(reading)),
            ...(bands.length > 0 ? { bands } : {}),
            ...(launchUt !== undefined ? { launchUt } : {}),
            /* A run with no length has no Timeline to draw, and without words in its place the bar goes, with the control that leaves Planning. */
            ...(span > 0
              ? {}
              : { noTimeline: stoppedBy?.label ?? "No simulated run" }),
          }
        : {
            noTimeline:
              (run.status === "unsupported" && AERO_WORDS[run.why]) ||
              "No simulated run",
          }),
    });
  };

  const fly = (
    input: PredictionInput,
    pilot?: ChosenPilot,
  ): (() => void) | undefined => {
    const flying = client;
    if (!flying) return undefined;
    chuteCount = parachuteCount(input.craft.parts);
    /* No body is placed until the provider has said where, so the sun and the contacts wait for its table. */
    system = undefined;
    orientationAsk?.stop.abort();
    orientationAsk = undefined;
    const asks = new AbortController();
    launchBody = input.body.name;
    planSteps = input.plan.steps;
    forming = {
      superseded: true,
      tracks: new Map(),
      ended: new Set(),
    };
    /* The last ready prediction stays on show until the main run of this one replaces it. */
    if (state.run.status !== "ready") say({ status: "running" });
    set({ simulating: {} });
    let stale = false;
    let latest: Prediction<FramedRun> | undefined;
    /* The run the tiles read, and the number last asked for. */
    let reading: FramedRun | undefined;
    let wanted = 0;
    const paths = askedOnce(pathSource ?? NO_PATHS);
    const passes = passTimer(() => performance.now());
    /* Said as the passes end, so the line stands in the log at the moment the prediction it measures is whole. */
    const sayPasses = () => {
      const timed = passes.take();
      if (timed) predictionLog.info(passLine(timed));
    };
    const countAsks = (count: number) => passes.asked(count);
    askCounter = countAsks;
    /* A flight a provider refused ended there, and the Flight Plan says why in the provider's words. */
    const noteRefusals = (prediction: Prediction<FramedRun>) => {
      const added = [
        ...new Set(prediction.runs.flatMap((r) => r.refused ?? [])),
      ].filter((label) => !state.coastGaps.some((g) => g.label === label));
      if (added.length > 0)
        set({
          coastGaps: [
            ...state.coastGaps,
            ...added.map((label, i) => ({
              id: `${PATH_REFUSED}${state.coastGaps.length + i}`,
              label,
            })),
          ],
        });
    };
    /* The last prediction's refusals stay on show with it until this one has a batch to show in its place. */
    let shown = false;
    /*
     * A result still forming is published at most once in each spacing, the
     * first change at once and the ones that follow together when the spacing
     * is up. A change of runs is said whole; a change of paths alone publishes
     * what is on show again with the new paths.
     */
    let spacing: ReturnType<typeof setTimeout> | undefined;
    let runsDue = false;
    let changed = false;
    const stopSpacing = () => {
      clearTimeout(spacing);
      spacing = undefined;
    };
    const publishForming = () => {
      if (stale || !forming) return;
      if (runsDue && latest) {
        runsDue = false;
        say({ status: "ready", prediction: latest }, reading);
        return;
      }
      if (onShow) of.publish({ ...onShow, forming: formingOutput() });
    };
    const formed = () => {
      if (spacing !== undefined) {
        changed = true;
        return;
      }
      changed = false;
      publishForming();
      if (publishSpacingMs <= 0) return;
      spacing = setTimeout(() => {
        spacing = undefined;
        if (changed) formed();
      }, publishSpacingMs);
    };
    const finished = () => {
      stopSpacing();
      forming = undefined;
    };
    const tracked = (run: number, track: readonly TrackPoint[]) => {
      if (stale || !forming) return;
      forming.tracks.set(run, track);
      formed();
    };
    const take = (prediction: Prediction<FramedRun> | undefined) => {
      if (stale || !prediction || prediction === latest) return;
      if (!shown) {
        shown = true;
        set({ coastGaps: [] });
        if (passes.running() === "first") {
          passes.flew(1);
          passes.begin("spread");
        }
      }
      if (passes.running() === "spread")
        passes.flew(
          prediction.runs.filter((r) => r.run !== prediction.centre).length,
        );
      reading ??= prediction.runs[prediction.centre];
      latest = prediction;
      noteRefusals(prediction);
      if (!forming || prediction.runs.length >= prediction.planned) {
        finished();
        say({ status: "ready", prediction }, reading);
      } else {
        for (const r of prediction.runs) forming.ended.add(r.run);
        /* The main run replaces what was on show as soon as it is back. */
        if (forming.superseded) stopSpacing();
        forming.superseded = false;
        runsDue = true;
        formed();
      }
      planned = prediction.planned;
      flownRuns = Math.max(flownRuns, prediction.runs.length);
      progressed();
    };
    /* How far each run still flying has flown, in seconds, and the runs that have ended. */
    const flownSeconds = new Map<number, number>();
    const ended = new Set<number>();
    /* The main run's length, which every other run is measured against, since they fly the same plan. */
    let mainSeconds: number | undefined;
    let planned: number | undefined;
    let flownRuns = 0;
    let saidPercent: number | undefined;
    let mainSaidAt = Number.NEGATIVE_INFINITY;
    /* Said only when the whole percentage moves, since the runs report many times a second. */
    const progressed = () => {
      if (planned === undefined) return;
      const percent = Math.round((100 * flownRuns) / planned);
      if (percent === saidPercent) return;
      saidPercent = percent;
      set({ simulating: { runs: flownRuns, of: planned } });
    };
    const flown = (run: number, seconds: number, done: boolean) => {
      if (stale) return;
      if (run === 0 && !done && planned === undefined) {
        const now = performance.now();
        if (now - mainSaidAt >= MAIN_RUN_SAID_EVERY) {
          mainSaidAt = now;
          set({ simulating: { seconds } });
        }
      }
      if (done) {
        ended.add(run);
        flownSeconds.delete(run);
        if (run === 0) mainSeconds = seconds;
      }
      if (!done && !ended.has(run)) flownSeconds.set(run, seconds);
      let runs = ended.size;
      if (mainSeconds)
        for (const s of flownSeconds.values())
          runs += Math.min(s / mainSeconds, MOST_OF_A_RUN_FLYING);
      /* A run that goes back over a stretch never takes the share back. */
      flownRuns = Math.max(flownRuns, runs);
      progressed();
    };
    /* Set while the runs are being flown again down to their ground, with the run asked for meanwhile. */
    let regrounding = false;
    let asked: number | undefined;
    const pick = (number: number) => {
      if (stale) return;
      if (regrounding) {
        asked = number;
        return;
      }
      if (number === wanted) return;
      wanted = number;
      const flown =
        number === (latest?.centre ?? 0)
          ? Promise.resolve(latest?.runs[number])
          : flying.full(number);
      const settle = (full: FramedRun | undefined) => {
        if (stale || wanted !== number || !latest) return;
        /* A run that could not be flown leaves the tiles where they are, and free to be asked again. */
        if (!full) {
          wanted = reading?.run ?? 0;
          return;
        }
        if (full === reading) return;
        reading = full;
        say({ status: "ready", prediction: latest }, full);
      };
      flown.then(settle, () => settle(undefined));
    };
    choose = pick;
    resay = () => {
      if (!stale && latest)
        say({ status: "ready", prediction: latest }, reading);
    };
    const source = terrain && heightsOnce(terrain);
    ground = source ? undefined : "assumed";
    /*
     * Where a run comes down is not known until it has flown, so the ground
     * is asked for once every run has, and the runs are then flown again,
     * each down to the ground at the place it came down the first time. The
     * first flight stays on the tiles until the second is whole.
     */
    const reground = async (first: Prediction<FramedRun>) => {
      if (!source) return;
      const places = first.runs.map((r) =>
        r.outcome.kind === "impact" && r.outcome.body === undefined
          ? { latitude: r.outcome.latitude, longitude: r.outcome.longitude }
          : undefined,
      );
      const points = places.flatMap((p) => (p ? [p] : []));
      const answer =
        points.length > 0
          ? await source.heights(input.body.name, points).catch(() => undefined)
          : [];
      if (stale) return;
      const settled = (next: typeof ground) => {
        ground = next;
        if (latest) say({ status: "ready", prediction: latest }, reading);
      };
      if (!answer) return settled("assumed");
      let i = 0;
      const heights = places.map((p) => {
        const height = p ? answer[i++] : undefined;
        return height === undefined ? undefined : Math.max(0, height);
      });
      const found = { label: source.label, heights };
      if (!heights.some((h) => (h ?? 0) > 0)) return settled(found);
      /*
       * A run with no height above zero to come down on flies as it did, so
       * only the runs that do are flown again, and the rest keep their first
       * flight.
       */
      const higher = heights.flatMap((h, run) => ((h ?? 0) > 0 ? [run] : []));
      regrounding = true;
      passes.begin("ground");
      passes.flew(higher.length);
      const redone = await flying
        .predict({
          input: { ...placed, ground: heights },
          runs: higher,
          ...pilot,
          paths,
          frames: of.frameAsk,
        })
        .catch((e: unknown) => {
          logFailedPass("ground", e);
          return undefined;
        });
      passes.end();
      if (stale) return;
      regrounding = false;
      if (!redone) return settled("assumed");
      const flownAgain = new Map(redone.runs.map((r) => [r.run, r]));
      const runs = first.runs.map((r) => flownAgain.get(r.run) ?? r);
      const second: Prediction<FramedRun> = {
        ...first,
        runs,
        feasibility: feasibilityOf(placed, runs),
      };
      ground = found;
      groundHeights = found.heights;
      latest = second;
      reading = second.runs[second.centre];
      wanted = reading.run;
      say({ status: "ready", prediction: second }, reading);
      if (asked !== undefined) pick(asked);
    };
    /*
     * A model with a variant for the link's rate is flown as that variant once
     * the rate is known along the flight: the contact sweep of the first
     * flight gives it, and the runs are flown again with it, once for each
     * flight swept. The first flight stays on the tiles until the second is
     * whole. Where the sweep gives no rate for any of the flight, as under a
     * comms model that states none, the first flight stands.
     */
    let settled = false;
    let groundHeights: readonly (number | undefined)[] | undefined;
    const relinked = new WeakSet<Prediction<FramedRun>>();
    /* The last sweep told of, kept for when the first flight has settled on its ground. */
    let lastSwept: [FramedRun, PlanningContacts] | undefined;
    const relink: NonNullable<typeof onSwept> = (swept, contacts) => {
      lastSwept = [swept, contacts];
      const from = latest;
      if (stale || !settled || regrounding || !from || relinked.has(from))
        return;
      if (swept !== from.runs[from.centre]) return;
      if (!(placed.models ?? []).some((m) => m.linked !== undefined)) return;
      const linkRate = contacts.linkRate;
      /* A stretch the sweep gives no rate for is flown as the models say for a rate not known, so only that stretch is a range. A sweep with no rate anywhere has nothing to fly again with. */
      if (
        contacts.state !== "ready" ||
        linkRate.length < 2 ||
        linkRate.every((r) => r.megabytesPerSecond === null)
      )
        return;
      relinked.add(from);
      regrounding = true;
      passes.begin("link");
      passes.flew(from.runs.length);
      flying
        .predict({
          input: {
            ...placed,
            ...(groundHeights ? { ground: groundHeights } : {}),
            linkRate,
          },
          ...pilot,
          paths,
          frames: of.frameAsk,
        })
        .catch((e: unknown) => {
          logFailedPass("link", e);
          return undefined;
        })
        .then((second) => {
          if (stale) return;
          regrounding = false;
          sayPasses();
          if (second) {
            relinked.add(second);
            latest = second;
            reading = second.runs[second.centre];
            wanted = reading.run;
            say({ status: "ready", prediction: second }, reading);
          }
          if (asked !== undefined) pick(asked);
        });
    };
    onSwept = relink;
    /* The provider carries a flying craft to the run's start and places the bodies before the flight starts, and the flight reads them from what it said. */
    let placed = input;
    carryStart(input, paths)
      .then((carried) => {
        placed = carried;
        if (stale) return undefined;
        const span = flightSpan(carried);
        return loadEphemeris(carried, paths, span, (system) =>
          bodyPlaces(systemPlacesKey(system), system, paths, span),
        );
      })
      .then((ephemeris) => {
        if (stale) return undefined;
        if (ephemeris && placed.system)
          placed = { ...placed, system: { ...placed.system, ephemeris } };
        /* The contact sweep reads the bodies from the same answers as the flight. */
        system = SolarSystem.of(placed);
        sweepRound ??= contactSweeper?.round();
        sweepRound?.placed({ body: placed.body, system: placed.system });
        orientationAsk = placed.system
          ? {
              placed: placed.system,
              paths,
              asked: new Set(),
              tries: new Map(),
              received: false,
              failed: false,
              pending: false,
              stop: asks,
            }
          : undefined;
        formed();
        passes.begin("first");
        return flying.predict({
          input: placed,
          onPartial: take,
          asRunsEnd: true,
          onTrack: tracked,
          onFlown: flown,
          ...pilot,
          paths,
          frames: of.frameAsk,
        });
      })
      .then(
        (prediction) => {
          if (prediction && passes.running() === "spread")
            passes.flew(prediction.runs.length - 1);
          passes.end();
          take(prediction);
          if (stale) return;
          if (forming) {
            finished();
            if (latest) say({ status: "ready", prediction: latest }, reading);
          }
          set({ simulating: undefined });
          if (!prediction) return;
          void reground(latest ?? prediction).then(() => {
            if (stale) return;
            settled = true;
            sayPasses();
            if (lastSwept) relink(...lastSwept);
          });
        },
        (e: unknown) => {
          if (stale) return;
          finished();
          /* A provider that will not place the bodies refuses the whole flight, in its own words, as a refusal in flight does. */
          if (e instanceof Error && e.name === PATH_REFUSED_ERROR) {
            set({
              coastGaps: [{ id: `${PATH_REFUSED}0`, label: e.message }],
            });
            say({ status: "refused", refusal: e.message });
            return;
          }
          logFailedPass("first", e);
          say({
            status: "failed",
            message: e instanceof Error ? e.message : String(e),
          });
        },
      );
    return () => {
      stale = true;
      if (askCounter === countAsks) askCounter = undefined;
      sayPasses();
      asks.abort();
      stopSpacing();
      if (onSwept === relink) onSwept = undefined;
      sweepsEnded = true;
      clearTimeout(sweptDue);
      sweepRound?.end();
      flying.cancel();
    };
  };
  return { say, fly };
}

/**
 * The key a registration with a relay gives for what the relay will answer,
 * `null` when it gives none or its hook fails.
 */
function relayKeyOf(
  def: {
    relayKey?: (topics: never) => string | null;
    deps: readonly string[];
  },
  topics: ReadonlyMap<string, unknown>,
): string | null {
  if (!def.relayKey) return null;
  try {
    return def.relayKey(
      Object.fromEntries(def.deps.map((t) => [t, topics.get(t)])) as never,
    );
  } catch {
    return null;
  }
}

/** The pilot a prediction flies its Flight Plan with, and what it begins its runs from. */
interface ChosenPilot {
  pilot?: ProviderModule;
  pilotSettings?: unknown;
  /** What `relay` answers, summed up from the keys of every registration with a relay. Absent when one of them gives none. */
  relayKey?: string;
  /** Answers what the pilot's runs and the wait-end rules' runs send, each by the registration it is for. */
  relay?: (message: unknown) => Promise<unknown>;
  /** The end rules of the plan's wait steps, which core's own pilot asks. */
  waitEnds?: WaitEndRef[];
  /** The flight sources Uplinks add, which every run asks at each step. */
  flightSources?: FlightSourceRef[];
  /** The aero model that flies a craft the game flies with a mod's aerodynamics, and the data it flies this craft by. */
  aero?: AeroRef;
}

/** What a surface says while the prediction cannot fly a craft for want of an aero model. */
export const AERO_WORDS: Readonly<Partial<Record<string, string>>> = {
  "aero-waiting": "Waiting for aero data",
  "aero-no-model": "No aero model for this craft",
};

/** Which aero model flies a craft, as {@link watchModels} answers it. */
type AeroChoice =
  | { kind: "stock" }
  | { kind: "none" }
  | { kind: "waiting" }
  | { kind: "ready"; aero: AeroRef };

/**
 * Watches the Topics each registered prediction model builds from, beside the
 * `own` Topics a source already watches and hands over with `heard`, and
 * builds the models from what they last said. `onChange` is called when a
 * Topic says something new or the registered models change. Nothing is watched
 * until `start`, since a Topic can answer as soon as it is watched and
 * `onChange` then runs at once.
 */
export function watchModels(
  watch: ModeSourceContext["watch"],
  own: readonly string[],
  onChange: () => void,
  /** Called with each current reading of a watched Topic, beside the change it makes. */
  onReading?: (
    topic: string,
    payload: unknown,
    validAt: number | undefined,
  ) => void,
) {
  const topics = new Map<string, unknown>();
  /** The game time of the last reading heard of each Topic. */
  const times = new Map<string, number>();
  const watches = new Map<string, () => void>();
  const watchTopics = () => {
    for (const def of [
      ...getPredictionModels(),
      ...getPilots(),
      ...getWaitEnds(),
      ...getFlightSources(),
      ...getAeroModels(),
    ]) {
      const wanted = [
        ...def.deps,
        ...(def.requires ? [`${def.requires}.available`] : []),
      ];
      for (const topic of wanted) {
        if (watches.has(topic) || own.includes(topic)) continue;
        watches.set(
          topic,
          watch(topic, (payload, validAt, current) => {
            if (!current) return;
            topics.set(
              topic,
              payload == null
                ? undefined
                : wrapTopicPayload(topic as never, payload as never),
            );
            if (validAt !== undefined) times.set(topic, validAt);
            onReading?.(topic, topics.get(topic), validAt);
            onChange();
          }),
        );
      }
    }
  };
  /* A model that throws is left out and said once. */
  const failed = new Set<string>();
  /** The registered model each built model came from, by the built model's own id, which need not be the one it is registered under. */
  const builtFrom = new Map<string, string>();
  const build = (): PredictionModel[] =>
    getPredictionModels().flatMap((def) => {
      if (def.requires && topics.get(`${def.requires}.available`) !== true)
        return [];
      try {
        const model = def.build(
          Object.fromEntries(
            def.deps.map((topic) => [topic, topics.get(topic)]),
          ) as never,
        );
        if (model) {
          builtFrom.set(model.id, def.id);
          return [model];
        }
        /* A model whose Domain is here but none of whose Topics are published in this scene would be left out silently; it is named instead. Only an Uplink's model has a Domain to be here, and core's own models are left out without a word. */
        return def.requires !== undefined &&
          def.deps.length > 0 &&
          def.deps.every((topic) => topics.get(topic) === undefined)
          ? [
              {
                id: def.id,
                gaps: [
                  {
                    id: `nothing-to-read.${def.id}`,
                    label: `${def.owner?.name ?? def.requires} has nothing to read here, so its prediction is left out`,
                  },
                ],
              },
            ]
          : [];
      } catch (e) {
        if (!failed.has(def.id))
          warn?.("A prediction model could not be built", {
            model: def.id,
            error: e instanceof Error ? e.message : String(e),
          });
        failed.add(def.id);
        return [];
      }
    });
  /* A pilot whose settings cannot be read is left out and said once. */
  const pilotFailed = new Set<string>();
  const lead = (
    steps: readonly PlanStep[] | undefined,
  ): (ChosenPilot & { ownKey?: string | null }) | undefined => {
    for (const def of getPilots()) {
      if (!steps?.some((s) => def.steps.includes(s.kind))) continue;
      if (def.requires && topics.get(`${def.requires}.available`) !== true)
        continue;
      try {
        const settings = def.settings(
          Object.fromEntries(
            def.deps.map((topic) => [topic, topics.get(topic)]),
          ) as never,
        );
        if (settings !== null)
          return {
            pilot: def.module,
            pilotSettings: settings,
            ...(def.relay ? { relay: def.relay } : {}),
            ...(def.relay ? { ownKey: relayKeyOf(def, topics) } : {}),
          };
      } catch (e) {
        if (!pilotFailed.has(def.id))
          warn?.("A pilot could not be set up", {
            pilot: def.id,
            error: e instanceof Error ? e.message : String(e),
          });
        pilotFailed.add(def.id);
      }
    }
    return undefined;
  };
  /* A wait-end rule whose settings cannot be read is left out and said once. */
  const ruled = (
    steps: readonly PlanStep[] | undefined,
  ): {
    refs: WaitEndRef[];
    relays: Map<string, (m: unknown) => Promise<unknown>>;
    keys: (string | null)[];
  } => {
    const refs: WaitEndRef[] = [];
    const relays = new Map<string, (m: unknown) => Promise<unknown>>();
    const keys: (string | null)[] = [];
    for (const def of getWaitEnds()) {
      const kinds = def.steps.filter((k) => steps?.some((s) => s.kind === k));
      if (kinds.length === 0) continue;
      if (def.requires && topics.get(`${def.requires}.available`) !== true)
        continue;
      try {
        const settings = def.settings(
          Object.fromEntries(
            def.deps.map((topic) => [topic, topics.get(topic)]),
          ) as never,
        );
        if (settings === null) continue;
        refs.push({
          id: def.id,
          steps: kinds,
          module: def.module,
          settings,
          ...(def.relay ? { relayed: true } : {}),
        });
        if (def.relay) {
          relays.set(def.id, def.relay);
          keys.push(relayKeyOf(def, topics));
        }
      } catch (e) {
        if (!pilotFailed.has(def.id))
          warn?.("A wait end could not be set up", {
            waitEnd: def.id,
            ...(def.owner ? { uplink: def.owner.name } : {}),
            error: e instanceof Error ? e.message : String(e),
          });
        pilotFailed.add(def.id);
      }
    }
    return { refs, relays, keys };
  };
  /* A flight source whose settings cannot be read is left out and said once. */
  const sourced = (): {
    refs: FlightSourceRef[];
    relays: Map<string, (m: unknown) => Promise<unknown>>;
    keys: (string | null)[];
  } => {
    const refs: FlightSourceRef[] = [];
    const relays = new Map<string, (m: unknown) => Promise<unknown>>();
    const keys: (string | null)[] = [];
    for (const def of getFlightSources()) {
      if (def.requires && topics.get(`${def.requires}.available`) !== true)
        continue;
      try {
        const settings = def.settings(
          Object.fromEntries(
            def.deps.map((topic) => [topic, topics.get(topic)]),
          ) as never,
        );
        if (settings === null) continue;
        refs.push({
          id: def.id,
          module: def.module,
          settings,
          ...(def.relay ? { relayed: true } : {}),
        });
        if (def.relay) {
          relays.set(def.id, def.relay);
          keys.push(relayKeyOf(def, topics));
        }
      } catch (e) {
        if (!pilotFailed.has(def.id))
          warn?.("A flight source could not be set up", {
            flightSource: def.id,
            ...(def.owner ? { uplink: def.owner.name } : {}),
            error: e instanceof Error ? e.message : String(e),
          });
        pilotFailed.add(def.id);
      }
    }
    return { refs, relays, keys };
  };
  const pilot = (
    steps: readonly PlanStep[] | undefined,
  ): ChosenPilot | undefined => {
    const first = lead(steps);
    const { refs, relays, keys: ruleKeys } = ruled(steps);
    const sources = sourced();
    if (!first && refs.length === 0 && sources.refs.length === 0)
      return undefined;
    const own = first?.relay;
    const relay =
      own || relays.size > 0 || sources.relays.size > 0
        ? (message: unknown): Promise<unknown> => {
            if (
              typeof message === "object" &&
              message !== null &&
              "flightSource" in message &&
              typeof message.flightSource === "string"
            ) {
              const answer = sources.relays.get(message.flightSource);
              return answer
                ? answer("message" in message ? message.message : undefined)
                : Promise.reject(new Error("the flight source has no relay"));
            }
            if (
              typeof message === "object" &&
              message !== null &&
              "waitEnd" in message &&
              typeof message.waitEnd === "string"
            ) {
              const answer = relays.get(message.waitEnd);
              return answer
                ? answer("message" in message ? message.message : undefined)
                : Promise.reject(new Error("the wait end has no relay"));
            }
            return own
              ? own(message)
              : Promise.reject(new Error("the pilot has no relay"));
          }
        : undefined;
    const keys = [
      ...(own ? [first?.ownKey ?? null] : []),
      ...ruleKeys,
      ...sources.keys,
    ];
    return {
      ...(first
        ? { pilot: first.pilot, pilotSettings: first.pilotSettings }
        : {}),
      ...(relay ? { relay } : {}),
      ...(relay && keys.every((k) => k !== null)
        ? { relayKey: JSON.stringify(keys) }
        : {}),
      ...(refs.length > 0 ? { waitEnds: refs } : {}),
      ...(sources.refs.length > 0 ? { flightSources: sources.refs } : {}),
    };
  };
  /* A model whose data cannot be built is left out and said once. */
  const aeroFailed = new Set<string>();
  const aero = (
    aerodynamics: string,
    revision: number | undefined,
  ): AeroChoice => {
    if (aerodynamics === "stock") return { kind: "stock" };
    const def = getAeroModels().find((m) => m.id === aerodynamics);
    if (!def) return { kind: "none" };
    if (def.requires && topics.get(`${def.requires}.available`) !== true)
      return { kind: "none" };
    try {
      const input = def.data(
        Object.fromEntries(
          def.deps.map((topic) => [topic, topics.get(topic)]),
        ) as never,
      );
      if (!input) return { kind: "waiting" };
      if (input.forRevision !== undefined && input.forRevision !== revision)
        return { kind: "waiting" };
      return {
        kind: "ready",
        aero: {
          module: { url: def.module.url, export: def.module.export },
          data: input.value,
        },
      };
    } catch (e) {
      if (!aeroFailed.has(def.id))
        warn?.("An aero model could not be set up", {
          model: def.id,
          error: e instanceof Error ? e.message : String(e),
        });
      aeroFailed.add(def.id);
      return { kind: "none" };
    }
  };
  const onRegistry = () => {
    watchTopics();
    onChange();
  };
  let stopRegistry: (() => void) | undefined;
  return {
    build,
    pilot,
    aero,
    heard: (topic: string, value: unknown, validAt?: number) => {
      topics.set(topic, value);
      if (validAt !== undefined) times.set(topic, validAt);
    },
    /** The game time of the newest reading the figures of a built model are built from, by the built model's id, where any Topic of the registered model it came from has been heard with one. */
    readAt: (id: string) => {
      const from = builtFrom.get(id) ?? id;
      const def = getPredictionModels().find((d) => d.id === from);
      const heardAt = (def?.deps ?? []).flatMap((topic) => {
        const at = times.get(topic);
        return at === undefined ? [] : [at];
      });
      return heardAt.length > 0 ? Math.max(...heardAt) : undefined;
    },
    start: () => {
      const stopModels = onPredictionModelsChange(onRegistry);
      const stopPilots = onPilotsChange(onRegistry);
      const stopWaitEnds = onWaitEndsChange(onRegistry);
      const stopSources = onFlightSourcesChange(onRegistry);
      const stopAero = onAeroModelsChange(onRegistry);
      stopRegistry = () => {
        stopModels();
        stopPilots();
        stopWaitEnds();
        stopSources();
        stopAero();
      };
      watchTopics();
    },
    stop: () => {
      stopRegistry?.();
      for (const release of watches.values()) release();
    },
  };
}

/**
 * The planning mode's source: it watches the craft in the vehicle editor, its
 * parts, its flight-model figures, the launch site and the bodies, predicts
 * the craft's flight through the Flight Plan whenever the craft's revision or
 * the plan changes, and publishes the craft and its predicted flight.
 */
function startEditor({ watch, publish }: ModeSourceContext): () => void {
  const heard: Heard = {};
  /*
   * The contact sweeps are kept against the reading they were made from, so a
   * message that says what the last one said leaves that reading in place and
   * nothing is swept again. The stream sends every Topic again when it
   * reconnects.
   */
  const commsSaid = new Map<string, string>();
  let stopped = false;
  let key: string | undefined;
  const models = watchModels(watch, OWN_TOPICS, () => look());
  const biomes = watchBiomes(watch, () => look());
  const biomeKnowledge = watchBiomeKnowledge(watch, () => look());
  /* The comms model in force, the stock one unless a mod's is registered, which says where the craft is in contact. */
  /* The other craft the comms model last listed to pass the signal through, which are placed along the flight: the craft is looked at again only when they change. */
  let relaysListed = "";
  let commsNow: (() => CommsConfiguration | undefined) | undefined;
  const comms = followCommsModel(
    watch,
    () => {
      const listed = (commsNow?.()?.relayIds ?? []).join("|");
      if (listed !== relaysListed) {
        relaysListed = listed;
        look();
      }
      resay?.();
    },
    undefined,
    [stockEditorBuiltin],
  );
  commsNow = comms.current;
  /* Ends whatever the craft and plan as they were had in flight. */
  let endRound: (() => void) | undefined;
  const settle = new Settle(() => look());

  const look = () => {
    if (stopped) return;
    const { craft, parts, physics, launch, craftAt } = heard;
    const steps = state.steps;
    if (
      !craft ||
      !parts ||
      craftAt === undefined ||
      num(craft.revision) !== num(parts.revision)
    )
      return;
    const found = heard.bodies?.bodies.find((b) => b.name === launch?.bodyName);
    const body =
      launch && found?.index != null
        ? {
            name: launch.bodyName,
            index: found.index,
            atmosphereDepth: num(launch.atmosphere?.depth) ?? 0,
            padAltitude: num(launch.altitude) ?? 0,
          }
        : undefined;
    const figures = {
      radius: num(found?.radius),
      mu: num(found?.gravParameter),
      rotationPeriod: num(found?.rotationPeriod),
      hasOxygen: found?.atmosphere?.hasOxygen ?? undefined,
    };
    const stock = physics
      ? stockPowerModel(parts, physics, heard.bodies !== undefined)
      : undefined;
    const flown = [...(stock ? [stock] : []), ...models.build()];
    noteSettles(flown);
    const aeroChoice = physics
      ? models.aero(physics.aerodynamics, num(craft.revision))
      : ({ kind: "stock" } as const);
    const pilotChosen = models.pilot(state.steps);
    const chosen: ChosenPilot | undefined =
      aeroChoice.kind === "ready"
        ? { ...pilotChosen, aero: aeroChoice.aero }
        : pilotChosen;
    /* The other craft the comms model can pass the signal through are placed along the flight with the plan's targets. */
    const relayCraft = relayCraftOf(
      heard.catalog,
      heard.bodies,
      comms.current()?.relayIds,
    );
    /* A relay on the ground is placed once the terrain says how high the ground is under it, and the contacts are said again then. */
    void groundUnder.ask(relayCraft.relays).then((found) => {
      if (found && !stopped) resay?.();
    });
    const vessels = [
      ...targetVesselsOf(heard.catalog, heard.bodies, steps),
      ...relayCraft.vessels,
    ];
    const wanted = modelsNameBiomes(flown)
      ? bodiesOfPlan(
          steps,
          launch?.bodyName,
          (heard.bodies?.bodies ?? []).flatMap((b) => (b.name ? [b.name] : [])),
        )
      : [];
    biomes.want(wanted);
    biomeKnowledge.want(wanted);
    const biomeMaps = biomes.maps(wanted);
    const biomeKnown = biomeKnowledge.known(wanted);
    const next = JSON.stringify([
      flown,
      mapsKey(biomeMaps),
      knownKey(biomeKnown),
      num(craft.revision),
      num(physics?.revision),
      craft.dvReady,
      /* The game works its stage figures out after the craft is edited, so they can change with the revision standing still. */
      craft.stages,
      craft.deltaV ?? null,
      steps ?? null,
      launch?.siteName,
      num(launch?.heading),
      launch?.bodyName,
      body?.index,
      figures,
      chosen ?? null,
      vessels,
      clientCount,
    ]);
    if (!settle.starts(next, key, endRound !== undefined)) return;
    key = next;
    endRound?.();
    endRound = undefined;
    choose = undefined;

    const baseUt = craftAt;
    const others = (heard.bodies?.bodies ?? []).flatMap(reachableBody);
    /* The frames a run is shown from are built once, so the same run is published as the same array every time. */
    const resourceNames: Record<string, string> = {};
    for (const p of physics?.parts ?? [])
      for (const r of p.resources)
        if (typeof r.displayName === "string" && r.displayName !== "")
          resourceNames[r.name] = r.displayName;
    const frameAsk: PlanningFrameAsk = {
      mode: PLANNING_MODE,
      baseUt,
      craft,
      parts,
      body,
      axesTurn: axesTurnAbout(heard.bodies, body?.name, baseUt),
      bodies: others,
      steps,
      resourceNames,
      padDvInSpace: physics && padDvInSpace(parts, physics),
    };
    const round = newRound({
      baseUt,
      publish,
      frameAsk,
      gapsOf: (prediction) => gapsFor(prediction, craft, steps),
      launchUtOf: (reading) => baseUt + (reading?.stages[0]?.t ?? 0),
      marksOf: (reading) => marksOf(reading, baseUt, steps),
      controlRulesOf: () => models.build().flatMap((m) => m.controlRules ?? []),
      keepFor: craft.name,
      onPad: true,
      shown: () => settle.shown(next),
      ...(launch
        ? {
            commsOf: commsMemo(() => ({
              body: launch.bodyName,
              parts: parts.parts,
              occlusion: heard.occlusion,
              stations: heard.stations,
              links: heard.links,
              link: comms.current(),
              relays: groundUnder.placed(relayCraft.relays),
              model: comms.source(),
            })),
          }
        : {}),
    });
    const say = round.say;

    const planned = steps && steps.length > 0 ? steps : undefined;
    /* A craft that is not predicted draws no balance, so the last craft's marks are not left on the schematic. It is cleared without telling the readers, since what is said next tells them. */
    if (!physics || !launch || !planned || !client) {
      state = { ...state, balance: undefined };
      say({ status: "none" });
      return;
    }
    if (
      figures.radius === undefined ||
      figures.mu === undefined ||
      figures.rotationPeriod === undefined
    ) {
      state = { ...state, balance: undefined };
      say({ status: "none" });
      return;
    }
    const made = predictionInput(
      craft,
      parts,
      physics,
      launch,
      {
        radius: figures.radius,
        mu: figures.mu,
        rotationPeriod: figures.rotationPeriod,
        ...(figures.hasOxygen !== undefined
          ? { hasOxygen: figures.hasOxygen }
          : {}),
      },
      planned,
    );
    /* The other bodies are given for the run to fly among, as they stand at the moment the craft was read. */
    const input =
      typeof made === "string"
        ? made
        : {
            ...made,
            ...(heard.bodies ? { system: systemOf(heard.bodies, baseUt) } : {}),
            ...(vessels.length > 0 ? { vessels } : {}),
            ...(flown.length > 0 ? { models: flown } : {}),
            ...(Object.keys(biomeMaps).length > 0 ? { biomeMaps } : {}),
            ...(biomeKnown ? { biomeKnown } : {}),
          };
    if (typeof input === "string") {
      /* The next sample of the editor brings the three back to one revision. */
      if (input === "revisions-differ") {
        key = undefined;
        return;
      }
      state = { ...state, balance: undefined };
      say({ status: "unsupported", why: input });
      return;
    }
    if (aeroChoice.kind === "none" || aeroChoice.kind === "waiting") {
      set({ balance: undefined });
      say({
        status: "unsupported",
        why: aeroChoice.kind === "none" ? "aero-no-model" : "aero-waiting",
      });
      return;
    }
    const off = massDisagreement(craft, input);
    if (
      off.mass > MASS_TOLERANCE ||
      off.dryMass > MASS_TOLERANCE ||
      (off.centre ?? 0) > CENTRE_TOLERANCE
    ) {
      warn?.("The editor craft's parts do not add up to the game's figures", {
        revision: num(craft.revision),
        ...off,
      });
    }

    const hangar = craft.facility === KspEditorFacility.SPH;
    set({
      devices: [
        ...new Set(
          flown.flatMap((m) => (m.switches ?? []).map((d) => d.label)),
        ),
      ],
      engines: [
        ...new Set(
          input.craft.parts.filter((p) => p.engine).map((p) => p.title),
        ),
      ],
    });
    if (aeroChoice.kind === "ready") {
      /* The model loads only in the worker, so the balance is asked of it and set when it answers, if the craft has not changed again. */
      set({ balance: undefined });
      const asked = key;
      void client
        ?.balance({
          craft: input.craft,
          hangar,
          aero: aeroChoice.aero,
        })
        .then(
          (balance) => {
            if (!stopped && key === asked) set({ balance });
          },
          (e: unknown) => {
            warn?.("The craft's balance could not be worked out", {
              error: e instanceof Error ? e.message : String(e),
            });
          },
        );
    } else {
      set({ balance: balanceOf(input.craft, undefined, hangar) });
    }
    endRound = round.fly(input, chosen);
  };

  /*
   * A value that is not the editor's present state changes nothing: what was
   * last published stands until a current one arrives.
   */
  const hear =
    <K extends keyof Heard>(topic: string, field: K) =>
    (payload: unknown, validAt: number | undefined, current: boolean) => {
      if (!current) return;
      heard[field] =
        payload == null
          ? undefined
          : (wrapTopicPayload(topic as never, payload as never) as Heard[K]);
      models.heard(topic, heard[field]);
      if (field === "bodies" || field === "catalog")
        noteTargetNames(heard.bodies, heard.catalog);
      if (field === "craft") heard.craftAt = validAt;
      if (field === "craft" && payload == null) {
        key = undefined;
        settle.stop();
        endRound?.();
        endRound = undefined;
        choose = undefined;
        setPlanningPilotEvents(undefined);
        set({
          run: { status: "none" },
          gaps: NO_GAPS,
          centre: 0,
          landing: undefined,
          balance: undefined,
          outOfDate: false,
        });
        publish({
          startUt: 0,
          endUt: 0,
          samples: NO_SAMPLES,
          noTimeline: "No simulated run",
        });
        return;
      }
      look();
    };
  const hearComms =
    <K extends "occlusion" | "links" | "stations">(topic: string, field: K) =>
    (payload: unknown, _validAt: number | undefined, current: boolean) => {
      if (!current) return;
      const said = JSON.stringify(payload ?? null);
      if (commsSaid.get(topic) === said) return;
      commsSaid.set(topic, said);
      heard[field] =
        payload == null
          ? undefined
          : (wrapTopicPayload(topic as never, payload as never) as Heard[K]);
      resay?.();
    };
  models.start();
  const releases = [
    watch("editor.craft", hear("editor.craft", "craft")),
    watch("editor.parts", hear("editor.parts", "parts")),
    watch("editor.physics", hear("editor.physics", "physics")),
    watch("editor.launch", hear("editor.launch", "launch")),
    watch("trackingStation.bodies", hear("trackingStation.bodies", "bodies")),
    watch("comms.occlusion", hearComms("comms.occlusion", "occlusion")),
    watch("comms.editorLinks", hearComms("comms.editorLinks", "links")),
    watch(
      "comms.groundStations",
      hearComms("comms.groundStations", "stations"),
    ),
    watch(
      "trackingStation.catalog",
      hear("trackingStation.catalog", "catalog"),
    ),
  ];
  refresh = look;

  return () => {
    stopped = true;
    settle.stop();
    models.stop();
    biomes.stop();
    biomeKnowledge.stop();
    comms.stop();
    if (refresh === look) refresh = undefined;
    choose = undefined;
    endRound?.();
    for (const release of releases) release();
    closePrediction();
    set({
      run: { status: "none" },
      gaps: NO_GAPS,
      centre: 0,
      landing: undefined,
      balance: undefined,
      simulating: undefined,
      outOfDate: false,
    });
  };
}

/** Which comms model a source names, without what it was set up with. */
function modelOf(source: CommsModelSource | undefined): string | undefined {
  if (!source) return undefined;
  return "builtin" in source
    ? source.builtin
    : `${source.module.url}#${source.module.export}`;
}

/** The id of the wait a plan in flight starts with when it starts later than now. */
const PLAN_FROM = "plan-from";

/** The Topics the flight source watches for itself. */
const FLIGHT_TOPICS: readonly string[] = [
  "vessel.orbit",
  "vessel.parts",
  "vessel.flightModel",
  "vessel.maneuver",
  "vessel.structure",
  "vessel.identity",
  "vessel.control",
  "vessel.attitude",
  "trackingStation.bodies",
  "trackingStation.catalog",
];

/** What the flight source has heard of the craft, as it arrived. */
interface FlightHeard {
  orbit?: VesselOrbit;
  /** The game time the orbit was read at, which a prediction starts from. */
  orbitAt?: number;
  parts?: VesselParts;
  model?: VesselFlightModel;
  maneuver?: VesselManeuver;
  /** `vessel.maneuver` as the wire carried it, for the predicted frames to carry on. */
  maneuverWire?: {
    nodes?: readonly ManeuverNodeWire[];
    planner?: string | null;
  };
  structure?: VesselStructure;
  identity?: VesselIdentity;
  control?: VesselControl;
  attitude?: VesselAttitude;
  bodies?: SystemBodies;
  /** The other craft, for a plan that picks one as its target. */
  catalog?: TrackingStationCatalog;
  occlusion?: CommsOcclusion;
  stations?: CommsGroundStations;
}

/**
 * The planning mode's source in flight: it starts each prediction from the
 * craft as it flies, at the moment its orbit was last read, and flies its
 * maneuver nodes and then the Flight Plan. It predicts again when the nodes,
 * the plan, the craft's parts or the body it is about change, and not as the
 * craft moves along its orbit, so the prediction stands still while the
 * operator reads it. It only reads: nothing here sends a command.
 */
function startFlight({ watch, publish }: ModeSourceContext): () => void {
  const heard: FlightHeard = {};
  let stopped = false;
  let key: string | undefined;
  let endRound: (() => void) | undefined;
  const settle = new Settle(() => look());
  let warpHeld = false;
  const models = watchModels(watch, FLIGHT_TOPICS, () => look());
  const biomes = watchBiomes(watch, () => look());
  const biomeKnowledge = watchBiomeKnowledge(watch, () => look());
  const commsSaid = new Map<string, string>();
  /* The other craft the comms model last listed to pass the signal through, which are placed along the flight: the craft is looked at again only when they change. */
  let relaysListed = "";
  let commsNow: (() => CommsConfiguration | undefined) | undefined;
  /* The craft is a node of the game's own network in flight, so the network's model already holds its antennas and its links. */
  const comms = followCommsModel(
    watch,
    () => {
      const listed = (commsNow?.()?.relayIds ?? []).join("|");
      if (listed !== relaysListed) {
        relaysListed = listed;
        look();
      }
      resay?.();
    },
    undefined,
    [stockCommsBuiltin],
  );
  commsNow = comms.current;

  /*
   * The prediction held from the last time planning flew this craft stands
   * until the new one replaces it. A game time before the one it started at
   * means a game was loaded, and it is let go.
   */
  const unpark = (identity: FlightHeard["identity"], orbitAt: number) => {
    const held = parked;
    parked = undefined;
    if (!held || held.of !== parkedFor(identity) || orbitAt < held.baseUt)
      return;
    set(held.state);
    setPlanningResources(held.resources);
    setPlanningPilotEvents(held.pilotEvents);
    publish(held.output);
  };

  /*
   * A round asks the game for readings it answers late while on-rails warp
   * backs its socket up, so none is flown meanwhile. A round in flight is let
   * go, the key is forgotten so the next look flies a fresh one, and the run on
   * show stays.
   */
  const hold = () => {
    settle.stop();
    endRound?.();
    endRound = undefined;
    choose = undefined;
    key = undefined;
    if (!state.warpHeld) set({ warpHeld: true });
    if (state.simulating) set({ simulating: undefined });
    if (state.run.status === "running") set({ run: { status: "none" } });
    if (state.run.status === "none")
      publish({
        startUt: 0,
        endUt: 0,
        samples: NO_SAMPLES,
        noTimeline: WARP_HELD,
      });
  };

  const look = () => {
    if (stopped) return;
    if (warpHeld) {
      hold();
      return;
    }
    if (state.warpHeld) {
      set({ warpHeld: false });
      /* A run on show was left alone, and the words that stood in place of an empty timeline are taken down. */
      if (state.run.status === "none")
        publish({
          startUt: 0,
          endUt: 0,
          samples: NO_SAMPLES,
          noTimeline: "No simulated run",
        });
    }
    const { orbit, orbitAt, parts, model, structure, bodies, identity } = heard;
    const from =
      state.from !== undefined && state.from > (orbitAt ?? 0)
        ? state.from
        : undefined;
    /* A start later than now is a wait the Flight Plan is flown after. */
    const steps: readonly PlanStep[] = [
      ...(from !== undefined
        ? [
            {
              id: PLAN_FROM,
              kind: "wait",
              inputs: { until: "game time", ut: value("ut", from) },
            },
          ]
        : []),
      ...(state.steps ?? []),
    ];
    if (!orbit || orbitAt === undefined || !parts || !model || !structure)
      return;
    /* The craft's identity names it in the predicted frames, and a plan applied to it is found by that name. */
    if (!bodies || !identity) return;
    if (parked) unpark(identity, orbitAt);
    const craftId = `vessel:${identity.vesselId}`;
    const relayCraft = relayCraftOf(
      heard.catalog,
      bodies,
      comms.current()?.relayIds?.filter((id) => id !== craftId),
    );
    /* A relay on the ground is placed once the terrain says how high the ground is under it, and the contacts are said again then. */
    void groundUnder.ask(relayCraft.relays).then((found) => {
      if (found && !stopped) resay?.();
    });
    const vessels = [
      ...targetVesselsOf(heard.catalog, bodies, steps),
      ...relayCraft.vessels,
    ];
    noteSettles(models.build());
    const named = modelsNameBiomes(models.build())
      ? bodiesOfPlan(
          steps,
          model.bodyName,
          bodies.bodies.flatMap((b) => (b.name ? [b.name] : [])),
        )
      : [];
    biomes.want(named);
    biomeKnowledge.want(named);
    const biomeMaps = biomes.maps(named);
    const biomeKnown = biomeKnowledge.known(named);
    const resting = atRest(identity);
    const aeroChoice = models.aero(model.aerodynamics, undefined);
    const next = JSON.stringify([
      /* Whether an aero model can fly the craft yet and the data it flies it by, so data that arrives or is rebuilt flies it again. */
      aeroChoice,
      mapsKey(biomeMaps),
      knownKey(biomeKnown),
      identity.vesselId,
      /* A craft at rest is held where it stands, so leaving the ground or coming to rest is a different flight. */
      resting,
      [...parts.parts.map((p) => p.id)].sort(),
      model.parts.map((p) => p.id).sort(),
      model.bodyName,
      orbit.referenceBodyIndex,
      structure.currentStage,
      /* Each node in any basis by what the run reads of it, none of which moves as the craft does. */
      nodesRead(heard.maneuver),
      steps,
      /* Whether the craft's pointing is read, which starts the run pointed so. Its value is not in the key, as the orbit's motion is not, so the prediction stands still as the craft turns. */
      startAttitude(heard.attitude) !== undefined,
      /* The craft the frames name, and the launch a plan's burns are timed from. */
      identity?.vesselId,
      num(identity?.launchUt),
      /* The groups the craft binds, which decide whether the action-groups gap is kept. */
      JSON.stringify(flightBoundGroups(parts, heard.control)),
      /* The throttle a model's hold would keep, which only such a model makes part of the flight. */
      models.build().some((m) => m.controlRules?.some((r) => r.throttleHeld))
        ? (num(heard.control?.throttle) ?? null)
        : undefined,
      getPredictionModels().map((d) => d.id),
      vessels,
      clientCount,
    ]);
    if (!settle.starts(next, key, endRound !== undefined)) return;
    key = next;
    endRound?.();
    endRound = undefined;
    choose = undefined;

    const baseUt = orbitAt;
    const readings: FlightReadings = {
      orbit,
      parts,
      model,
      stage: structure.currentStage,
      bodies,
      maneuver: heard.maneuver,
      launchUt: num(identity?.launchUt),
      throttle: num(heard.control?.throttle),
      attitude: heard.attitude,
      resting,
    };
    const made = flightPredictionInput(readings, baseUt, steps);
    /* The next reading of the parts brings the two Topics back to one list. */
    if (made === "part-missing") {
      key = undefined;
      return;
    }
    const others = bodies.bodies.flatMap(reachableBody);
    const about = bodies.bodies.find(
      (b) => b.index === orbit.referenceBodyIndex,
    );
    const flownParts = typeof made === "string" ? [] : made.input.craft.parts;
    const dryMass = flownParts.reduce((sum, p) => sum + p.dryMass, 0);
    const mass = flownParts.reduce(
      (sum, p) =>
        sum + p.resources.reduce((m, r) => m + r.amount * r.density, 0),
      dryMass,
    );
    const wireNodes = Array.isArray(heard.maneuverWire?.nodes)
      ? heard.maneuverWire.nodes
      : [];
    const frameAsk: PlanningFrameAsk = {
      mode: PLANNING_MODE,
      baseUt,
      craft: {
        name: identity?.name ?? "",
        mass: value("t", mass),
        dryMass: value("t", dryMass),
        dvReady: false,
        stages: [],
      },
      parts,
      body: about?.name
        ? {
            name: about.name,
            index: about.index,
            atmosphereDepth: num(model.atmosphere?.depth) ?? 0,
          }
        : undefined,
      axesTurn: axesTurnAbout(bodies, about?.name, baseUt),
      bodies: others,
      steps,
      flying: {
        vesselId: identity?.vesselId ?? "",
        launchUt: num(identity?.launchUt) ?? null,
        situation: standingSituation(identity) ?? Situation.Orbiting,
        nodes: wireNodes.map((wire, i) => ({
          burn: ownerOf(steps, wireNodeId(wire)) ?? burnId(wireNodeId(wire), i),
          wire,
        })),
        planner: heard.maneuverWire?.planner ?? null,
      },
    };
    const launchUt = num(identity?.launchUt);
    const aboutName = about?.name;
    /*
     * The game republishes its network each time a link forms or closes, which
     * in flight is every few seconds as stations rise and set. The prediction
     * starts from the network as it stood when the model was first heard, as it
     * starts from the orbit as read, so the contacts are swept again only when
     * another model takes over, never for the network moving on.
     */
    let held:
      | { link: CommsConfiguration; model: CommsModelSource | undefined }
      | undefined;
    const linkHeld = () => {
      const link = comms.current();
      const model = comms.source();
      if (!link) return { link: held?.link, model: held?.model };
      if (!held || modelOf(held.model) !== modelOf(model))
        held = { link, model };
      return held;
    };
    const round = newRound({
      baseUt,
      publish,
      frameAsk,
      gapsOf: (prediction) =>
        gapsFor(prediction, flightBoundGroups(parts, heard.control), steps),
      launchUtOf: () => launchUt,
      onPad: Number(identity.situation) === Situation.PreLaunch,
      shown: () => settle.shown(next),
      controlRulesOf: () => models.build().flatMap((m) => m.controlRules ?? []),
      marksOf: (reading) =>
        [
          ...marksOf(reading, baseUt, state.steps, state.firstStep),
          ...(from !== undefined ? [{ ut: from, label: "Plan from" }] : []),
        ].sort((a, b) => a.ut - b.ut),
      ...(aboutName
        ? {
            commsOf: commsMemo(() => ({
              body: aboutName,
              parts: parts.parts,
              occlusion: heard.occlusion,
              stations: heard.stations,
              links: undefined,
              ...linkHeld(),
              relays: groundUnder.placed(relayCraft.relays),
              craftId,
            })),
          }
        : {}),
    });
    if (typeof made === "string") {
      round.say({ status: "unsupported", why: made });
      return;
    }
    if (!client) {
      round.say({ status: "none" });
      return;
    }
    if (aeroChoice.kind === "none" || aeroChoice.kind === "waiting") {
      round.say({
        status: "unsupported",
        why: aeroChoice.kind === "none" ? "aero-no-model" : "aero-waiting",
      });
      return;
    }
    const pilotChosen = models.pilot(state.steps);
    const chosen: ChosenPilot | undefined =
      aeroChoice.kind === "ready"
        ? { ...pilotChosen, aero: aeroChoice.aero }
        : pilotChosen;
    const stock = stockPowerModel(
      { parts: parts.parts },
      { parts: model.parts },
      true,
    );
    const flown = [...(stock ? [stock] : []), ...models.build()];
    endRound = round.fly(
      {
        ...made.input,
        craft: { ...made.input.craft, name: identity?.name ?? "" },
        ...(vessels.length > 0 ? { vessels } : {}),
        ...(flown.length > 0 ? { models: flown } : {}),
        ...(Object.keys(biomeMaps).length > 0 ? { biomeMaps } : {}),
        ...(biomeKnown ? { biomeKnown } : {}),
      },
      chosen,
    );
  };

  const hear =
    <K extends keyof FlightHeard>(topic: string, field: K) =>
    (payload: unknown, validAt: number | undefined, current: boolean) => {
      if (!current) return;
      heard[field] =
        payload == null
          ? undefined
          : (wrapTopicPayload(
              topic as never,
              payload as never,
            ) as FlightHeard[K]);
      models.heard(topic, heard[field]);
      if (field === "bodies" || field === "catalog")
        noteTargetNames(heard.bodies, heard.catalog);
      if (field === "orbit") heard.orbitAt = validAt;
      if (field === "maneuver")
        heard.maneuverWire = (payload ??
          undefined) as FlightHeard["maneuverWire"];
      look();
    };
  const hearComms =
    <K extends "occlusion" | "stations">(topic: string, field: K) =>
    (payload: unknown, _validAt: number | undefined, current: boolean) => {
      if (!current) return;
      const said = JSON.stringify(payload ?? null);
      if (commsSaid.get(topic) === said) return;
      commsSaid.set(topic, said);
      heard[field] =
        payload == null
          ? undefined
          : (wrapTopicPayload(
              topic as never,
              payload as never,
            ) as FlightHeard[K]);
      resay?.();
    };
  const hearWarp = (
    payload: unknown,
    _validAt: number | undefined,
    current: boolean,
  ) => {
    if (!current) return;
    const warp =
      payload == null
        ? undefined
        : (wrapTopicPayload("time.warp" as never, payload as never) as {
            warpRate?: unknown;
            warpMode?: unknown;
          });
    const rate = num(warp?.warpRate);
    const next =
      warp?.warpMode === WarpMode.High && rate !== undefined && rate > 1;
    if (next === warpHeld) return;
    warpHeld = next;
    look();
  };
  models.start();
  const releases = [
    watch("time.warp", hearWarp),
    watch("vessel.orbit", hear("vessel.orbit", "orbit")),
    watch("vessel.parts", hear("vessel.parts", "parts")),
    watch("vessel.flightModel", hear("vessel.flightModel", "model")),
    watch("vessel.maneuver", hear("vessel.maneuver", "maneuver")),
    watch("vessel.structure", hear("vessel.structure", "structure")),
    watch("vessel.identity", hear("vessel.identity", "identity")),
    watch("vessel.control", hear("vessel.control", "control")),
    watch("vessel.attitude", hear("vessel.attitude", "attitude")),
    watch("trackingStation.bodies", hear("trackingStation.bodies", "bodies")),
    watch(
      "trackingStation.catalog",
      hear("trackingStation.catalog", "catalog"),
    ),
    watch("comms.occlusion", hearComms("comms.occlusion", "occlusion")),
    watch(
      "comms.groundStations",
      hearComms("comms.groundStations", "stations"),
    ),
  ];
  refresh = look;

  return () => {
    stopped = true;
    settle.stop();
    models.stop();
    biomes.stop();
    biomeKnowledge.stop();
    comms.stop();
    if (refresh === look) refresh = undefined;
    choose = undefined;
    resay = undefined;
    endRound?.();
    for (const release of releases) release();
    if (state.run.status === "ready" && onShow && !onShow.forming) {
      const finished: Parked = {
        of: parkedFor(heard.identity),
        baseUt: state.startUt,
        state: {
          run: state.run,
          gaps: state.gaps,
          coastGaps: state.coastGaps,
          centre: state.centre,
          landing: state.landing,
          startUt: state.startUt,
          contacts: state.contacts,
          flownFor: state.flownFor,
        },
        output: onShow,
        resources,
        pilotEvents,
      };
      if (heldSize(finished, parkedMost) <= parkedMost) parked = finished;
      else {
        setPlanningResources(undefined);
        setPlanningPilotEvents(undefined);
      }
    }
    set({
      run: { status: "none" },
      gaps: NO_GAPS,
      centre: 0,
      landing: undefined,
      from: undefined,
      contacts: undefined,
      balance: undefined,
      simulating: undefined,
      outOfDate: false,
      warpHeld: false,
    });
  };
}

/** The id a maneuver node carries on the wire, or the empty string when it carries none. */
function wireNodeId(wire: unknown): string {
  return wire && typeof wire === "object" && "id" in wire && wire.id != null
    ? String(wire.id)
    : "";
}

/**
 * Flies planning's prediction for the craft: the editor's craft on the pad
 * while the vehicle editor is open, and the craft already flying in flight,
 * reading the game through `watch`. What it publishes is what every planning
 * source on the page shows. A page that {@link hostPlanning hosts} planning
 * runs it for as long as any screen plans; the returned function stops it.
 */
export function startPlanningRunner({
  watch,
  inputs = {},
}: Pick<ModeSourceContext, "watch"> &
  Partial<Pick<ModeSourceContext, "inputs">>): () => void {
  let scene: "editor" | "flight" | undefined;
  let stop: (() => void) | undefined;
  onShow = undefined;
  const shown: ModeSourceContext = {
    inputs,
    watch,
    publish: (output) => {
      onShow = output;
      showOutput(output);
      return undefined;
    },
  };
  const release = watch("spaceCenter.scene", (payload, _validAt, current) => {
    if (!current) return;
    const named =
      payload && typeof payload === "object" && "scene" in payload
        ? payload.scene
        : undefined;
    const next =
      named === "Flight" ? "flight" : named === "Editor" ? "editor" : undefined;
    if (next === scene) return;
    scene = next;
    stop?.();
    stop = undefined;
    if (next) stop = (next === "flight" ? startFlight : startEditor)(shown);
  });
  return () => {
    release();
    stop?.();
    onShow = undefined;
    showOutput(undefined);
  };
}

/**
 * The planning mode's source. It shows what the page's prediction flier
 * publishes, and on a page that neither hosts nor follows another's planning
 * it flies that prediction itself while it runs.
 */
function start(context: ModeSourceContext): () => void {
  let showing = false;
  const show = () => {
    const was = showing;
    showing = shownOutput !== undefined;
    if (shownOutput) {
      context.publish(shownOutput);
      return;
    }
    if (!was) return;
    context.publish({
      startUt: 0,
      endUt: 0,
      samples: NO_SAMPLES,
      noTimeline: "No simulated run",
    });
  };
  let stop: (() => void) | undefined;
  /* Flies its own only while the page neither hosts nor follows, which can change while it runs. */
  const fly = () => {
    if (role.kind === "alone") stop ??= startPlanningRunner(context);
    else {
      stop?.();
      stop = undefined;
    }
  };
  outputListeners.add(show);
  roleListeners.add(fly);
  fly();
  show();
  return () => {
    outputListeners.delete(show);
    roleListeners.delete(fly);
    stop?.();
  };
}

registerModeSource(PLANNING_MODE, { start });

/** Puts planning mode back as it starts, for a test. */
export function resetPlanningRun(): void {
  parked = undefined;
  parkedMost = PARKED_WRITTEN_MOST;
  client = undefined;
  terrain = undefined;
  groundUnder = relayGround(undefined);
  pathSource = undefined;
  bodyPlaces = heldBodyPlaces();
  setPagePathSource(undefined);
  warn = undefined;
  setPlanningResources(undefined);
  setPlanningPilotEvents(undefined);
  onShow = undefined;
  setRole({ kind: "alone" });
  ownSteps = 0;
  asked.clear();
  sentLast.clear();
  askedWith.clear();
  showOutput(undefined);
  set(START);
}

/** The plan step that flies the game's node with this id, by the step's id: a node a plan placed is done when its step is. */
function ownerOf(
  steps: readonly PlanStep[] | undefined,
  nodeId: string,
): string | undefined {
  if (!nodeId) return undefined;
  return steps?.find((s) => s.kind === "burn" && s.inputs.node === nodeId)?.id;
}

/** Every node by what the run reads of it, for telling when one moved or arrived. */
function nodesRead(maneuver: VesselManeuver | undefined): unknown[] {
  const nodes = maneuver ? (unlessLocked(maneuver.nodes) ?? []) : [];
  return nodes.map((n) => [
    n.id,
    num(n.ut),
    n.patches.length === 0 ? num(n.ignitionUt) : undefined,
    n.frame,
    n.patches.length,
    num(n.dvRadial),
    num(n.dvNormal),
    num(n.dvPrograde),
  ]);
}

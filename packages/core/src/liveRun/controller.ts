import { logger } from "@ksp-gonogo/logger";
import {
  type FlightOrbit,
  levelStoreOf,
  loadOrientations,
  loadVesselPaths,
  type PathSource,
  type PredictionClient,
  type PredictionInput,
  type PredictionRun,
  SolarSystem,
  stateAtEpoch,
} from "@ksp-gonogo/prediction";
import {
  type CommsContacts,
  type CommsGroundStations,
  type CommsOcclusion,
  dynamicValue,
  type PendingEntry,
  type PredictionModel,
  SasMode,
  Situation,
  type StageDeltaVEntry,
  type SystemBodies,
  type TopicPayload,
  type TrackingStationCatalog,
  type VesselAttitude,
  type VesselControl,
  type VesselFlight,
  type VesselFlightModel,
  type VesselIdentity,
  type VesselOrbit,
  type VesselParts,
  type VesselStructure,
  type VesselTarget,
  WarpMode,
  wrapTopicPayload,
  wrapTypePayload,
} from "@ksp-gonogo/sitrep-sdk";
import { getPredictionModels } from "@ksp-gonogo/sitrep-sdk/registry";
import {
  figureField,
  type LiveRunState,
  onLiveRunAskedPast,
  onLiveRunRead,
  publishedFigure,
  setLiveRun,
  setSpanFlyer,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { writeQuantity } from "@ksp-gonogo/ui-kit";
import type { ContactSweeper } from "../planning/contactSweeps";
import { num } from "../planning/editorAdapter";
import { parachuteStates, parachutesRerigged } from "../planning/flightAdapter";
import { type TerrainSource, watchModels } from "../planning/planningRun";
import { stockCommsBuiltin } from "../planning/stockComms";
import { stockPowerModel } from "../planning/stockPower";
import { heldBodyPlaces, SPAN_PLACES_AT_LEAST } from "./bodyPlaces";
import { followCommsModel, type ModuleLoader } from "./commsModel";
import {
  type DelayColumns,
  type DelayWorldHeard,
  delayColumnsOf,
  delayTimes,
  delayWorldWith,
  orientationAsk,
  relayAsks,
} from "./delay";
import {
  FIGURE_UNITS,
  type Figure,
  type Outside,
  ResidualEnvelope,
  type Residuals,
  regimeFor,
  type Steps,
  spreadOf,
} from "./envelope";
import { changedSince } from "./flownAgainst";
import { flyFrom } from "./flyFrom";
import { labData } from "./labModel";
import { excusedAtMost, MISTIMED_AT_MOST, PHYSICS_STEP } from "./mistimed";
import { delayWords, noteDelayReason } from "./reasons";
import {
  type LiveRunFlown,
  liveRunOf,
  noRun,
  type Place,
  placeOn,
  placesApart,
  type RunMade,
  withRest,
} from "./runOf";
import { spanFlyerOf } from "./spanFlyer";
import { type StoreEnds, storeAtColumns } from "./stores";
import { oneAtATime } from "./turns";

/** What the live run needs of the page: the stream, a worker to fly in and the propagation provider. */
export interface LiveRunContext {
  /**
   * Calls `onValue` with each payload of `topic` as it arrives, until the
   * returned function is called. `arrivedAt` is the game time it arrived here,
   * which is later than `validAt` by the signal delay for a reading of the
   * craft. Absent, a reading is taken to arrive as it is taken.
   */
  watch: (
    topic: string,
    onValue: (
      payload: unknown,
      validAt: number | undefined,
      current: boolean,
      arrivedAt?: number,
    ) => void,
  ) => () => void;
  client: Pick<PredictionClient, "predict">;
  /**
   * A second worker, which flies the spans between recorded samples. A worker
   * answers the prediction in flight with nothing when a newer one is sent, so
   * a span sent to the live run's own worker would leave the live run with no
   * run. Absent, spans go to `client`, which is right only for one that
   * answers every prediction.
   */
  spanClient?: Pick<PredictionClient, "predict">;
  /** The elected propagation provider's paths and body places, or `undefined` before the app has them. */
  paths: () => PathSource | undefined;
  /** Called with each run the controller gives the store, and again when what has been measured of how far runs miss changes, for a screen that sends the run on. */
  onRun?: (run: LiveRunFlown | undefined) => void;
  /** The game's height of the ground at a place, or `undefined` where the mod gives none. */
  terrain?: () => TerrainSource | undefined;
  /** Loads the module a registered comms model names. Absent, the page imports its URL. */
  loadModule?: ModuleLoader;
  /** Works out the delay along the route home away from the page's own thread. Absent, the controller works it out itself. */
  delays?: Pick<ContactSweeper, "delay">;
  /** Whether the run is read somewhere other than this page's own readings, such as on a station it is sent on to. Absent, it is read nowhere else. */
  readElsewhere?: () => boolean;
  /** Calls `onChange` when a reader somewhere else arrives, until the returned function is called. */
  watchReadElsewhere?: (onChange: () => void) => () => void;
  /** Calls `listener` when the game starts another timeline, as a load or a revert does, until the returned function is called. */
  onNewTimeline?: (listener: () => void) => () => void;
}

const flightLog = logger.tag("liveRun");

/** A run as it was made, with what its delay is worked out from. */
interface Flown {
  made: RunMade;
  input: PredictionInput;
  paths: PathSource;
  seconds: number;
}

/** What the controller has heard of the craft, as it arrived. */
interface Heard {
  orbit?: VesselOrbit;
  /** The game time the orbit was read at, which a run starts from. */
  orbitAt?: number;
  flight?: VesselFlight;
  parts?: VesselParts;
  model?: VesselFlightModel;
  structure?: VesselStructure;
  identity?: VesselIdentity;
  control?: VesselControl;
  attitude?: VesselAttitude;
  bodies?: SystemBodies;
  pending?: { pending?: readonly PendingEntry[] };
  stages?: readonly StageDeltaVEntry[];
  target?: VesselTarget;
  labs?: TopicPayload<"science.lab">;
  /** The game time the target was read at. */
  targetAt?: number;
  contacts?: CommsContacts;
  stations?: CommsGroundStations;
  occlusion?: CommsOcclusion;
  catalog?: TrackingStationCatalog;
  warp?: TopicPayload<"time.warp">;
}

/** The Topic whose controls the run holds, named once so the reading of its speed mode is plain. */
const CONTROL_TOPIC = "vessel.control";

/** The Topic of the craft the run flies against, named once so the reading of its scene axes is plain. */
const TARGET_TOPIC = "vessel.target";

/** The Topic of the craft's science labs, whose data the run drains. */
const LAB_TOPIC = "science.lab";
/** The Topic of the home command centre's contact plan, named once so the reading of its links is plain. */
const CONTACTS_TOPIC = "comms.contacts";

/** The Topic of the signal speed and the occlusion model, named once so the reading of its speed is plain. */
const OCCLUSION_TOPIC = "comms.occlusion";

const TOPICS = [
  ["vessel.orbit", "orbit"],
  ["vessel.flight", "flight"],
  ["vessel.parts", "parts"],
  ["vessel.flightModel", "model"],
  ["vessel.structure", "structure"],
  ["vessel.identity", "identity"],
  [CONTROL_TOPIC, "control"],
  ["vessel.attitude", "attitude"],
  ["trackingStation.bodies", "bodies"],
  ["system.uplink.pending", "pending"],
  ["dv.stages", "stages"],
  [TARGET_TOPIC, "target"],
  [LAB_TOPIC, "labs"],
  [CONTACTS_TOPIC, "contacts"],
  ["comms.groundStations", "stations"],
  [OCCLUSION_TOPIC, "occlusion"],
  ["trackingStation.catalog", "catalog"],
  ["time.warp", "warp"],
] as const satisfies readonly (readonly [string, keyof Heard])[];

/** The fields of `Heard` that only the delay reads, so a change to one works the delay again and does not fly the run again. */
const COMMS_FIELDS = new Set<string>([
  "contacts",
  "stations",
  "occlusion",
  "catalog",
]);

/** The fields of `Heard` the ground knows of itself, which go on being heard while no reading of the craft arrives. */
const GROUND_FIELDS = new Set<string>([
  ...COMMS_FIELDS,
  "bodies",
  "pending",
  "warp",
]);

const AT_REST = new Set<number>([
  Situation.Landed,
  Situation.Splashed,
  Situation.PreLaunch,
]);

/**
 * The least miss of each figure that flies the run again, in the figure's own
 * unit. A run flown again from a reading that misses by less shows the same
 * figures to the precision they are read at, so the provider is not asked for
 * it, however the miss compares with the misses before it.
 */
const LEAST_MISS: Residuals = {
  altitudeAsl: 1,
  orbitalSpeed: 0.01,
  orbitRelativePosition: 1,
  orbitRelativeVelocity: 0.01,
  labData: 0.01,
};

/**
 * The share of a resource's capacity a reading of the craft's stored amount
 * may lie outside what the run gives for the store before the run is flown
 * again from the reading. What the run gives is the range between the least
 * and the most of the paths it was flown along, where a model stated the two
 * ends of a figure, and the one amount otherwise. The share is fixed and not
 * the spread measured before: a model that drains a store at the wrong rate
 * misses by more the longer the run stands, and a spread that grew with each
 * miss would leave the run's time for the store running out further behind
 * the readings at every flight.
 */
const STORE_WITHIN = 0.005;

/** How many readings of a store are kept to tell its rate from. */
/* A bound on what is kept for each store, and no figure of the physics: the list is thinned by half when full and keeps its first and last reading, so it always spans everything read and this number sets only how finely the readings between are kept. */
const RATE_READINGS = 32;

/** An amount of a store as read at a game time, and what turning the craft had drawn from it by then beyond what the runs flew. */
interface StoreReading {
  at: number;
  amount: number;
  turning: number;
}

/** What a list of readings keeps once it is full: every other one and the last, so it reaches back twice as far each time and never loses its ends. */
const thinnedReadings = <T>(kept: T[]): T[] =>
  kept.length > RATE_READINGS
    ? kept.filter((_, i) => i % 2 === 0 || i === kept.length - 1)
    : kept;

/**
 * What the readings showed the game to move a store by beyond what the run
 * gave: for the run's own path, and for both ends of its range. Per second,
 * or per second for each unit held of the store named in `by`, where the
 * models move the store in proportion to that one.
 */
interface MeasuredRate {
  middle: number;
  ends: number;
  by?: string;
}

/** How hard a craft is being turned: the sum of its turning controls about its three axes, each from 0 to 1, which its reaction wheels draw in proportion to. */
const effortOf = (
  control: Readonly<{ pitch?: unknown; yaw?: unknown; roll?: unknown }>,
) =>
  [control.pitch, control.yaw, control.roll].reduce<number>(
    (sum, axis) => sum + Math.abs(num(axis) ?? 0),
    0,
  );

/** Efforts closer than this are counted as one, which bounds what is kept of them: it is far finer than any difference in effort that moves a store by a reading's width. */
const EFFORT_STEP = 0.01;

/**
 * The seconds a craft goes without being turned before it is taken as still.
 * SAS works the wheels in pulses, and the longest a craft it held was recorded
 * to go between two of them is 9.4 seconds, so a craft in the middle of being
 * held or swung is never taken as still.
 */
const STILL_AFTER = 10;

/** How hard a craft has been turned, before any of it is read. */
const noTurning = () => ({
  at: undefined as number | undefined,
  sum: 0,
  lately: [] as { until: number; effort: number }[],
  spent: new Map<number, { seconds: number; sum: number }>(),
});

/** The mean of two amounts that a store draining in proportion to itself holds on average between them, and the plain mean where either is nothing. */
const meanHeld = (a: number, b: number) =>
  a > 0 && b > 0 && a !== b ? (b - a) / Math.log(b / a) : (a + b) / 2;

/** The id of the model that carries what the readings showed the game to move each store by beyond the registered models. */
const MEASURED_MODEL = "gonogo.measured";

/**
 * Each parachute of the craft as a run resumed at `stage` flies it, by part
 * id: its reported state, else armed once its stage has fired. A canopy that
 * drags by its own area is flown by its stage alone.
 */
function flownChutes(
  parts: VesselParts,
  model: VesselFlightModel,
  stage: number,
): Record<string, string> {
  const stated = parachuteStates(parts.parts);
  const byStage = new Map(
    model.parts
      .filter((p) => p.parachute || p.canopies?.length)
      .map((p) => [p.id, !!p.canopies?.length]),
  );
  return Object.fromEntries(
    parts.parts.flatMap((p) => {
      const canopies = byStage.get(p.id);
      if (canopies === undefined) return [];
      const fired = (num(p.inverseStage) ?? -1) >= stage;
      const state =
        (canopies ? undefined : stated[p.id]) ?? (fired ? "armed" : "stowed");
      return [[p.id, state]];
    }),
  );
}

/** The amount and capacity of each resource the craft carries, summed over its parts. A resource with a part whose amount was not read is left out. */
function carriedBy(parts: VesselParts): Map<string, StoreHeld> {
  const held = new Map<string, StoreHeld>();
  const unread = new Set<string>();
  for (const part of parts.parts)
    for (const [name, row] of Object.entries(part.resources ?? {})) {
      const amount = num(row?.amount);
      const capacity = num(row?.maxAmount);
      if (amount === undefined || capacity === undefined) {
        unread.add(name);
        continue;
      }
      const seen = held.get(name) ?? { amount: 0, capacity: 0 };
      held.set(name, {
        amount: seen.amount + amount,
        capacity: seen.capacity + capacity,
      });
    }
  for (const name of unread) held.delete(name);
  return held;
}

interface StoreHeld {
  amount: number;
  capacity: number;
}

/**
 * How far, in degrees, a craft burning under Stability Assist may turn from
 * where the run burns along before the run is flown again. A burn a degree
 * off puts under a fiftieth of what it adds across the path the run has.
 */
const POINTING_WITHIN = 1;

/** The name a store of the craft's own is measured under, beside the figures of its flight. */
const storeFigure = (name: string) => `stores.${name}`;

/**
 * The least miss of the craft's place on its orbit that flies the run again,
 * in metres along the orbit, for a craft the ground holds. A craft in flight
 * is placed no more finely than it travels in one step of the game's physics,
 * where that is more: the game moves its clock a step at a time, and stamps
 * the orbit it works out from the craft's own motion one step before the
 * place it took the orbit from.
 */
/* A metre is chosen as the grain a place on the ground is read at: the game's own readings of a craft at rest move by less from one to the next. */
const LEAST_PLACE_MISS = 1;

/** The fields of what a run is flown against that hold what an Uplink, an aero model or the craft's own charge model measured. A figure there that is not a whole number is a reading, and the run is flown again for it only once a reading leaves what the run foretold. */
const MEASURED = ["models", "stock", "aero"];

/** The fields of what a run is flown against that, changed, leave the run that stands describing another flight. */
const ANOTHER_FLIGHT = /^(craft|parts|body|aerodynamics|referenceBody)(\.|$)/;

/** Those of them that leave the run that stands describing no flight of this craft about this body, so it is taken away at once. A craft that lost or gained parts keeps its run until the one flown for the change is in. */
const ANOTHER_CRAFT = /^(craft|body|aerodynamics|referenceBody)(\.|$)/;

/** The most orbit readings a flight waits, after the craft changes, for the orbit, parts and flight model of the new craft to be heard. */
/* Chosen as twice the readings of the orbit that come between two of the parts list, the slowest of the three, so a craft whose readings all arrive is never flown early and one that is missing a reading waits about two seconds. */
const CRAFT_WAIT_MOST = 8;

/** The most orbit readings an empty run waits before it is flown again. */
/* Chosen, as the price of noticing a reason that goes away with no change in what the run is flown against, such as a provider that starts to answer: at about one orbit reading a second the run is flown again within about a minute, for no more than one flight in 64 readings. */
const EMPTY_RETRY_MOST = 64;

/**
 * The wait between retries, in orbit readings, past which a craft is taken to
 * be held up by something the runs do not fly. It has by then been read in
 * flight after two predicted landings running, where a craft really coming
 * down is caught by the first or second: each run starts nearer the ground.
 */
const HELD_UP_PAST = 2;

/** The most changed fields one flight's log entry names. */
const CHANGES_LOGGED = 8;

/**
 * A model less what moves with every reading of a craft that is doing nothing
 * new: the amounts its stores start with, and how far each consequence has
 * built. The run holds each level in a store, and its own amount of that
 * store says whether a later level is the one it foretold.
 */
const flownAgainst = (model: PredictionModel): PredictionModel => ({
  ...model,
  ...(model.stores
    ? { stores: model.stores.map(({ amount: _amount, ...rest }) => rest) }
    : {}),
  ...(model.conditions
    ? {
        conditions: model.conditions.map((c) =>
          c.followedBy?.startsAt === undefined
            ? c
            : {
                ...c,
                followedBy: {
                  ...c.followedBy,
                  startsAt: undefined,
                },
              },
        ),
      }
    : {}),
  ...(model.bounds
    ? {
        bounds: {
          least: flownAgainst(model.bounds.least),
          most: flownAgainst(model.bounds.most),
        },
      }
    : {}),
  ...(model.linked ? { linked: flownAgainst(model.linked) } : {}),
});

/** The reading that lay outside the spread: the seconds the run had flown when it was taken, and each figure that was outside. */
interface Missed {
  lead: number;
  figures: readonly Outside[];
}

/**
 * Flies the craft forward from its latest readings with its controls held and
 * the commands already sent applied when they arrive, and gives each run to
 * the store as `vessel.flight` and `vessel.orbit`'s modelled values, for as
 * long as it is mounted.
 *
 * It flies again only when something changes: the craft, its parts, the body
 * it is about, its stage, its controls, the commands on their way to it, or
 * what a model is built from, where a figure a model measured is no change
 * however far it moved; when a reading lies outside the spread of what the
 * run was measured to miss by; when the craft's stored amount of a resource
 * the run keeps, or a field a model publishes of a store, lies outside the
 * least and the most the run gives for it by more than a small share of its
 * capacity; or when a reading wants a value past a run that ended for want of
 * time. Never once per reading.
 *
 * It flies only while the run is read: by a reading on this page that takes a
 * modelled value from it, or somewhere the page says it is read. A flight that
 * comes due with no reader is not flown, and the run that stands is taken
 * away, so the first reader to arrive is shown nothing modelled until a run
 * flown from the readings of that moment is in.
 */
export function startLiveRun(context: LiveRunContext): () => void {
  const heard: Heard = {};
  const spans = oneAtATime(context.spanClient ?? context.client);
  const envelope = new ResidualEnvelope();
  const models = watchModels(
    context.watch,
    TOPICS.map(([topic]) => topic),
    () => look(),
    (topic, payload, validAt) => measurePublished(topic, payload, validAt),
  );
  /** What the last run flown for a change was flown against. */
  let key: ReturnType<typeof keyOf>;
  let current: LiveRunFlown | undefined;
  /** The orbit reading time the last run started from. */
  let lastBase: number | undefined;
  /**
   * The resources whose store in the run that stands began at the amount the
   * craft carried, and the run they are of. Only these are compared with later
   * readings: a store a model starts at another amount is not the craft's own,
   * and flying again would never bring the two together.
   */
  let carried:
    | {
        run: LiveRunFlown;
        names: readonly string[];
        /** What the models stated they move each store by when the run was flown, per second. */
        flows: ReadonlyMap<string, number>;
        /** What the readings had shown each store to move by beyond the models when the run was flown, per second. */
        rates: ReadonlyMap<string, MeasuredRate>;
        /** What the run was flown with for the turning the craft usually does beyond it, per second for each store. */
        turning: ReadonlyMap<string, number>;
        /** The least and the most of the run's stores along the paths it was flown, where it was flown along more than one. */
        ends?: StoreEnds;
        /** The room of each store a model publishes a field of, for those the run began at the amount the field read. */
        published: ReadonlyMap<string, number>;
        /** The stores a consequence writes its level to, for those the run began at the level read. */
        levels: ReadonlySet<string>;
      }
    | undefined;
  /** A run is wanted but the orbit it would start from is the one the last run did. */
  let waiting = false;
  /** The latest game time any reading has been of. */
  let newest = Number.NEGATIVE_INFINITY;
  /** The latest game time any reading of the craft has been of. */
  let craftNewest = Number.NEGATIVE_INFINITY;
  /** The latest game time anything arrived here at, which is the game's own present as far as this screen has been told. */
  let present = Number.NEGATIVE_INFINITY;
  /** The game time the last orbit reading arrived here at. */
  let orbitArrivedAt: number | undefined;
  /** The game time between the last two readings of the orbit. */
  let orbitEvery: number | undefined;
  /** The reading that was outside the spread when the wait began, for the log. */
  let waitingFor: Missed | undefined;
  let flights = 0;
  let stopped = false;

  /** What the delay pass needs of the run that stands, so the delay can be worked again when the comms Topics change without flying again. */
  let standing: Flown | undefined;
  let refreshing = false;
  let refreshAgain = false;
  /** The provider's answers for the last delay pass, kept while the same ones are asked again. */
  let delayAsked:
    | { key: string; relays: Awaited<ReturnType<typeof loadVesselPaths>> }
    | undefined;
  let orientationAsked:
    | {
        key: string;
        answer: Awaited<ReturnType<typeof loadOrientations>>;
      }
    | undefined;

  /** The comms model registered for the craft, whose answer for a link carries its strength. */
  let comms: ReturnType<typeof followCommsModel> | undefined;

  const bodyPlaces = heldBodyPlaces();

  let generation = 0;
  let relayedSteps = "";
  const none = (base: number, why: string) => noRun(base, why, ++generation);

  /**
   * The craft at rest from where the run that stands brings it down. Readings
   * are only ever compared with the run that stands and never with this: the
   * craft has been read nowhere near the ground yet, and its next reading is
   * of a time before it lands.
   */
  let resting: (Flown & { run: LiveRunFlown }) | undefined;
  /** The run the flight at rest was last asked for, so one that gives nothing is not asked for again. */
  let restAsked: PredictionRun | undefined;

  /** The run that stands with the craft at rest after it, as readers are given it. */
  const runGiven = () =>
    current && resting ? withRest(current, resting.run) : current;

  const publish = (
    run: LiveRunFlown | undefined,
    keep = false,
    rest?: typeof resting,
  ) => {
    if (run === undefined || !keep) standing = undefined;
    current = run;
    resting = run && rest;
    relayedSteps = JSON.stringify(envelope.export());
    const given = runGiven();
    setLiveRun(given);
    context.onRun?.(given);
  };

  const pendingList = () => heard.pending?.pending ?? [];

  /**
   * The readings `run`, made from the prediction `flown`, leaves of a craft it brought down: at rest at the place
   * and time it came down, without the parts its stages dropped on the way,
   * each part as warm and each tank as full as the run's last sample has it.
   * Nothing where the craft came down faster than the game says it survives.
   * A store only a model keeps is not among them, and starts as last read.
   */
  const restedAfter = (
    run: LiveRunFlown,
    flown: PredictionRun,
  ): Heard | undefined => {
    const { orbit, parts, identity, flight } = heard;
    const down = run.outcome;
    const state = run.stateAt(run.endUt);
    if (!orbit || !parts || !identity || !state) return undefined;
    if (down?.kind !== "impact") return undefined;
    if (down.touchdownLimit !== undefined && down.speed > down.touchdownLimit)
      return undefined;
    const last = flown.samples
      .filter((sample) => run.startUt + sample.t <= run.endUt + 1e-6)
      .at(-1);
    if (!last) return undefined;
    const gone = new Set(flown.stages.flatMap((mark) => mark.dropped));
    return {
      ...heard,
      orbitAt: run.endUt,
      orbit: wrapTopicPayload("vessel.orbit", {
        ...orbit,
        referenceBodyIndex: state.referenceBodyIndex,
        sma: state.sma,
        ecc: state.ecc,
        inc: state.inc,
        lan: state.lan,
        argPe: state.argPe,
        meanAnomalyAtEpoch: state.meanAnomalyAtEpoch,
        epoch: run.endUt,
        mu: state.mu,
      } as never),
      /* The ground under a craft at rest is at the craft's own height. */
      flight: wrapTopicPayload("vessel.flight", {
        ...flight,
        altitudeAsl: state.altitudeAsl,
        altitudeAslCentreOfMass: state.altitudeAsl,
        altitudeTerrain: 0,
        orbitalSpeed: state.orbitalSpeed,
      } as never),
      identity: { ...identity, situation: Situation.Landed },
      parts: {
        ...parts,
        parts: parts.parts
          .filter((part) => !gone.has(part.id))
          .map((part) => {
            const heat = last.thermal?.parts[part.id];
            const held = last.tanks[part.id];
            return wrapTypePayload("VesselPart", {
              ...part,
              ...(heat
                ? {
                    currentTemp: heat.temperature,
                    skinTemp: heat.skinTemperature,
                  }
                : {}),
              resources: Object.fromEntries(
                Object.entries(part.resources ?? {}).map(([name, kept]) => [
                  name,
                  held?.[name] === undefined
                    ? kept
                    : { ...kept, amount: held[name] },
                ]),
              ),
            } as never);
          }),
      },
    };
  };

  /**
   * What the run is flown against, apart from the readings it starts from, as
   * plain data under one name each.
   */
  const keyOf = ():
    | (Record<string, unknown> & { chutes: Record<string, string> })
    | undefined => {
    const { parts, model, orbit, structure, identity, control, flight } = heard;
    if (!parts || !model || !orbit || !structure || !identity || !control)
      return undefined;
    /* The craft's own charge model, as a run is flown with it: its switches say which devices the player has on. What a servo is set to draw is the player's setting of it and is held exactly, apart from the model's other figures. */
    const stock = stockPowerModel(
      { parts: parts.parts },
      { parts: model.parts },
      true,
    );
    /* The control axes are left out: with SAS on, its own corrections move them every sample, and the run holds only throttle, SAS and the attitude. */
    return JSON.parse(
      JSON.stringify({
        craft: identity.vesselId,
        situation: identity.situation,
        parts: [...parts.parts.map((p) => p.id)].sort(),
        body: model.bodyName,
        aerodynamics: model.aerodynamics,
        referenceBody: orbit.referenceBodyIndex,
        stage: structure.currentStage,
        chutes: flownChutes(parts, model, structure.currentStage),
        throttle: num(control.throttle),
        sas: control.sas,
        sasMode: num(control.sasMode),
        flyByWire: control.flyByWire,
        speedMode: num(control.speedMode),
        pending: pendingList().map((p) => ({
          id: p.id,
          command: p.command,
          craft: p.craft,
          commandedValue: num(p.commandedValue),
          predictedArrivalUt: num(p.predictedArrivalUt),
          dispatchedAt: num(p.dispatchedAt),
          oneWaySeconds: num(p.oneWaySeconds),
        })),
        target: {
          kind: heard.target?.kind,
          vesselId: heard.target?.vesselId,
          bodyIndex: heard.target?.bodyIndex,
        },
        flightHeard: flight !== undefined,
        models: models.build().map(flownAgainst),
        stock: stock ? flownAgainst(stock) : undefined,
        pointing: pointingFlown(),
        servos: model.parts.flatMap((p) =>
          (p.power ?? [])
            .filter((flow) => flow.kind === "servo")
            .map((flow) => ({
              part: p.id,
              module: flow.module,
              rate: num(flow.rate),
            })),
        ),
        aero: aeroOf(model.aerodynamics),
      }),
    );
  };

  /** The aero model a craft the game flies with `aerodynamics` is flown by, chosen as Planning chooses it. A flight has no editor revision for the model's data to match. */
  const aeroOf = (aerodynamics: string) => models.aero(aerodynamics, undefined);

  /** The game time of the last orbit reading the provider was asked to carry. */
  let carriedTo = Number.NEGATIVE_INFINITY;

  /**
   * Where the provider has a craft read on `orbit` at the game time `ut`, or
   * `undefined` where it gives no path that far, or a later reading was asked
   * about before it answered.
   */
  const placeRead = async (
    orbit: FlightOrbit,
    bodyIndex: number,
    ut: number,
  ): Promise<Place | undefined> => {
    carriedTo = ut;
    const seed = stateAtEpoch(orbit);
    try {
      const [answer] =
        (await context.paths()?.paths([
          {
            bodyIndex,
            mu: orbit.mu,
            ut: orbit.epoch,
            toUt: ut,
            pos: seed.pos,
            vel: seed.vel,
            maxPoints: 16,
          },
        ])) ?? [];
      if (!answer || answer.kind === "refused" || carriedTo !== ut)
        return undefined;
      const last = answer.states.at(-1);
      return last && Math.abs(last.ut - ut) < 1e-3 ? last.pos : undefined;
    } catch {
      return undefined;
    }
  };

  /** The seconds of game time between two steps of the game's physics now, which physics warp lengthens by its rate. */
  const physicsStep = () => {
    const rate = num(heard.warp?.warpRate);
    return heard.warp?.warpMode === WarpMode.Low &&
      rate !== undefined &&
      rate > 1
      ? PHYSICS_STEP * rate
      : PHYSICS_STEP;
  };

  /** The seconds of game time the game's clock moves by in one step now, which either kind of warp lengthens by its rate. */
  const clockStep = () =>
    PHYSICS_STEP * Math.max(1, num(heard.warp?.warpRate) ?? 1);

  /** The kind of flight the craft was in when what the run is flown against last changed, which the measured rates of its stores belong to. */
  let measuredIn: ReturnType<typeof regimeFor> | undefined;

  /** The longest step the game's clock has taken since the figures the run is compared against were read. A time the game set in that while is placed no more finely. */
  let clockStepMost = PHYSICS_STEP;

  const regimeOf = (altitude: number, throttle: number, rest: boolean) =>
    regimeFor(altitude, {
      depth: num(heard.model?.atmosphere?.depth) ?? 0,
      throttle,
      resting: rest,
    });

  /** The comms Topics as the delay pass reads them. */
  const delayWorld = (
    bodies: SystemBodies,
    vesselId: string,
  ): DelayWorldHeard => {
    const speed = heard.occlusion?.signalSpeedMetersPerSecond;
    return {
      ownId: `vessel:${vesselId}`,
      contacts: heard.contacts,
      stations: heard.stations,
      catalog: heard.catalog,
      bodies,
      signalSpeed:
        heard.occlusion === undefined || speed === undefined
          ? undefined
          : speed === null
            ? null
            : num(speed),
    };
  };

  /** The delay reasons already written to the log for each run. The delay of a run that stands is worked again at every change of the comms Topics, with the same reason each time. */
  const delayNoted = new WeakMap<object, Set<string>>();
  const noteOnce = (run: object) => (reason: string) => {
    const noted = delayNoted.get(run) ?? new Set();
    if (noted.has(reason)) return;
    delayNoted.set(run, noted.add(reason));
    noteDelayReason(reason);
  };

  /**
   * The delay along the route home at each sample of `r`, or why it is not
   * stated. Asks the provider where the relays the contact plan names and the
   * stations' body are over the run.
   */
  const delayOf = async (
    r: Pick<PredictionRun, "samples">,
    made: Pick<RunMade, "baseUt">,
    input: PredictionInput,
    paths: PathSource,
    seconds: number,
    bodies: SystemBodies,
    vesselId: string,
  ): Promise<DelayColumns | { notKnown: string } | undefined> => {
    if (!input.system) return undefined;
    const note = noteOnce(r);
    const heardWorld = delayWorld(bodies, vesselId);
    const world = delayWorldWith(heardWorld, comms?.current());
    const times = delayTimes(r.samples, r.samples.at(-1)?.t ?? 0);
    const asks = relayAsks(world);
    const relayKey = JSON.stringify([asks.vessels, seconds, made.baseUt]);
    let relays = delayAsked?.key === relayKey ? delayAsked.relays : undefined;
    let placedAsks = asks;
    if (!relays) {
      try {
        relays =
          asks.vessels.length === 0
            ? {}
            : await loadVesselPaths(input.system, paths, asks.vessels, seconds);
        delayAsked = { key: relayKey, relays };
      } catch {
        relays = undefined;
        placedAsks = { vessels: [] };
      }
    }
    const wanted = orientationAsk(world, made.baseUt, input.body.name, times);
    const turnKey = JSON.stringify(wanted);
    let turns =
      orientationAsked?.key === turnKey ? orientationAsked.answer : undefined;
    if (!turns) {
      try {
        turns = await loadOrientations(input.system, paths, wanted);
        orientationAsked = { key: turnKey, answer: turns };
      } catch {
        turns = {};
      }
    }
    const withTables: PredictionInput = {
      ...input,
      system: {
        ...input.system,
        ephemeris: {
          bodies: {},
          analyticBodies: {},
          ...input.system.ephemeris,
          vessels: {
            ...input.system.ephemeris?.vessels,
            ...(relays ?? {}),
          },
        },
      },
    };
    /* The pass asks the comms model of every link at every sample, so it is made away from the page's own thread where the page gave somewhere to make it. */
    if (context.delays) {
      const worked = await context.delays.delay({
        world: heardWorld,
        ...(comms?.current() && comms.source()
          ? { model: comms.source() }
          : {}),
        samples: r.samples.map((s) => ({
          t: s.t,
          body: s.body,
          state: s.state,
          propulsion: { currentThrust: s.propulsion.currentThrust },
        })),
        times,
        placed: { body: withTables.body, system: withTables.system },
        turns,
        baseUt: made.baseUt,
        relays: placedAsks,
      });
      for (const reason of worked.unworded) note(reason);
      return worked.delay;
    }
    const system = SolarSystem.of(withTables)?.withOrientations(turns);
    if (!system) return undefined;
    try {
      return delayColumnsOf(
        world,
        r.samples,
        times,
        system,
        made.baseUt,
        placedAsks,
        note,
      );
    } catch (e) {
      return {
        notKnown: delayWords(e instanceof Error ? e.message : String(e), note),
      };
    }
  };

  /** Works the delay of the run that stands again from the comms Topics as they now are, and gives the store the run with it. */
  const refreshDelay = async () => {
    if (refreshing) {
      refreshAgain = true;
      return;
    }
    const held = standing;
    const rest = resting;
    const id = heard.identity?.vesselId;
    const bodies = heard.bodies;
    if (!held || !current || id === undefined || !bodies) return;
    refreshing = true;
    const delayed = async (flown: Flown): Promise<Flown> => {
      const { made, input, paths, seconds } = flown;
      const delay = await delayOf(
        made.run,
        made,
        input,
        paths,
        seconds,
        bodies,
        id,
      );
      return { ...flown, made: { ...made, ...(delay ? { delay } : {}) } };
    };
    const rebuilt = (flown: Flown): Flown => ({
      ...flown,
      made: { ...flown.made, generation: ++generation },
    });
    try {
      const downAgain = await delayed(held);
      const restAgain = rest && (await delayed(rest));
      if (stopped || standing !== held || current === undefined) return;
      standing = rebuilt(downAgain);
      const again = liveRunOf(standing.made);
      if (carried?.run === current) carried = { ...carried, run: again };
      /* A flight at rest that landed meanwhile keeps the delay it was flown with. */
      if (resting !== rest || !restAgain) {
        publish(again, true, resting);
        return;
      }
      const after = rebuilt(restAgain);
      publish(again, true, { ...after, run: liveRunOf(after.made) });
    } finally {
      refreshing = false;
      if (refreshAgain) {
        refreshAgain = false;
        void refreshDelay();
      }
    }
  };

  /** The game time that passed here while the last flight was in the air. */
  let tookToLand = 0;

  /** Flights started and not yet ended, the ones a later flight took over from among them. */
  let inAir = 0;

  /** The craft the readings were last of. */
  let craftHeard: string | undefined;
  /** The readings of a craft just changed to that are still to be heard, and the orbit readings heard since. Until they are in, what is held of them is the craft before's, and nothing is flown. */
  let awaited: { fields: Set<string>; orbits: number } | undefined;

  /** Holds the flight for a craft just changed to until its own readings have been heard, or enough orbit readings have passed that one of them is not coming. */
  const awaitCraft = (field: string) => {
    if (field === "identity") {
      const id = heard.identity?.vesselId ?? undefined;
      const changed =
        craftHeard !== undefined && id !== undefined && id !== craftHeard;
      craftHeard = id ?? craftHeard;
      if (!changed) return;
      awaited = { fields: new Set(["orbit", "parts", "model"]), orbits: 0 };
      /* A flight in the air is of the craft before, and lands nowhere. */
      flights++;
      waiting = false;
      if (current !== undefined) publish(undefined);
      return;
    }
    if (!awaited) return;
    awaited.fields.delete(field);
    if (field === "orbit") awaited.orbits += 1;
    if (awaited.fields.size === 0 || awaited.orbits >= CRAFT_WAIT_MOST)
      awaited = undefined;
  };

  /** A reading on this page has read the run, or found none, since the last flight began. */
  let read = false;
  /** Why a flight is due that was not flown for want of a reader. */
  let owed: { because: string; outside?: Missed } | undefined;
  const isRead = () => read || context.readElsewhere?.() === true;

  /**
   * Flies a run from the latest readings. `because` is what asked for it,
   * written to the log under the `liveRun` tag with the game time it starts
   * at and, for a reading outside the spread, each figure that was, with its
   * miss, the spread and what the run was unsure by, and the seconds the run
   * had flown when the reading was taken. `changed` names what it is flown
   * for, as the path to each field or the name of each store, and is written
   * to the log with it.
   */
  const fly = async (
    because: string,
    outside?: Missed,
    changed?: readonly string[],
    ended?: string,
  ) => {
    if (awaited) return;
    if (!isRead()) {
      owed = { because, ...(outside ? { outside } : {}) };
      if (current !== undefined) publish(undefined);
      return;
    }
    owed = undefined;
    read = false;
    /* Every flight is flown with the measured figures of the moment, so those become the ones the next comparison starts from. */
    const flownWith = keyOf();
    takeUpRates();
    if (
      key !== undefined &&
      flownWith !== undefined &&
      changedSince(key, flownWith, MEASURED, clockStepMost).length === 0
    ) {
      key = flownWith;
      clockStepMost = clockStep();
    }
    flightLog.debug("flight started", {
      because,
      baseUt: heard.orbitAt,
      inAir,
      ...(changed ? { changed: changed.slice(0, CHANGES_LOGGED) } : {}),
      ...(ended === undefined ? {} : { ended }),
      ...(outside
        ? {
            leadSeconds: outside.lead,
            outside: outside.figures.map((o) => {
              const unit =
                FIGURE_UNITS[o.figure as keyof typeof FIGURE_UNITS] ?? "1";
              return {
                figure: o.figure,
                miss: writeQuantity(dynamicValue(unit, o.miss)),
                spread: writeQuantity(dynamicValue(unit, o.spread)),
                unsure: writeQuantity(dynamicValue(unit, o.unsure)),
              };
            }),
          }
        : {}),
    });
    /* The flight is flown with each amount a model states as read now, so those readings have a run flown for them. */
    for (const { store, stated, readAt } of levelsOf(models.build()))
      if (stated && readAt !== undefined) levelJudged.set(store, readAt);
    await untilDown(flight());
  };

  /** Counts a flight as in the air until it is down, and then looks at what was heard meanwhile. */
  const untilDown = async (flying: Promise<void>) => {
    inAir++;
    try {
      await flying;
    } finally {
      inAir--;
    }
    if (passedOver && inAir === 0 && !stopped) look();
  };

  /**
   * How long before the craft is down its flight at rest is asked for, in game
   * seconds: two readings of the orbit and the time the last flight took.
   */
  const restLead = () => 2 * (orbitEvery ?? 0) + tookToLand;

  /**
   * The readings a flight at rest starts from, where `run` has the craft down
   * by `at` or within a flight's time of it. Nothing where a reading of the
   * craft is later than that landing, which says for itself where the craft is.
   */
  const restDue = (run: LiveRunFlown, flown: PredictionRun, at: number) =>
    run.outcome?.kind === "impact" &&
    !(emptyWhy !== undefined && emptyWait > HELD_UP_PAST) &&
    craftNewest <= run.endUt &&
    at + restLead() > run.endUt
      ? restedAfter(run, flown)
      : undefined;

  /** Flies the craft at rest from `from`, with the readings and models of now. */
  const flyRest = async (
    from: Heard,
    stale: () => boolean,
  ): Promise<typeof resting> => {
    const flown = await flownOf(from, turningRates(), stale);
    if (!flown || "notKnown" in flown) return undefined;
    return { ...flown, run: liveRunOf(flown.made) };
  };

  /**
   * Keeps the craft predicted past the landing of the run that stands. News of
   * a landing takes the signal delay to arrive, so for that long the craft is
   * down as far as anything here can tell, and only the prediction says so.
   */
  const keepPastLanding = (at = present) => {
    const run = current;
    const flown = standing?.made.run;
    if (!run || !flown || resting || restAsked === flown) return;
    if (inAir > 0 || awaited || stopped || !isRead()) return;
    const from = restDue(run, flown, at);
    if (!from) return;
    restAsked = flown;
    flightLog.debug("flight started", {
      because: "the craft comes down before its news arrives",
      baseUt: from.orbitAt,
      inAir,
    });
    const seq = flights;
    const stale = () => seq !== flights || stopped;
    void untilDown(
      flyRest(from, stale).then((rest) => {
        if (!rest || stale() || standing?.made.run !== flown || !current)
          return;
        publish(current, true, rest);
      }),
    );
  };

  /** A run flown from `from` with its delay worked out, why none could be, or nothing where it is no longer wanted. */
  const flownOf = async (
    from: Heard,
    turning: ReturnType<typeof turningRates>,
    stale: () => boolean,
  ): Promise<Flown | { notKnown: string } | undefined> => {
    const { orbit, orbitAt, parts, model, structure, identity, bodies } = from;
    if (
      !orbit ||
      orbitAt === undefined ||
      !parts ||
      !model ||
      !structure ||
      !identity ||
      !bodies
    )
      return undefined;
    const answer = await flyFrom(
      {
        orbit,
        orbitAt,
        parts,
        model,
        structure,
        identity,
        bodies,
        pending: pendingList(),
        ...(from.flight ? { flight: from.flight } : {}),
        ...(from.control ? { control: from.control } : {}),
        ...(from.attitude ? { attitude: from.attitude } : {}),
        ...(from.stages ? { stages: from.stages } : {}),
        ...(from.target ? { target: from.target } : {}),
        ...(from.targetAt !== undefined ? { targetAt: from.targetAt } : {}),
      },
      /* Readings further apart than a run's own span, as under time warp, are met by a run that reaches past the next two: the next reading is the first the run can be compared at, and a run flown from it lands before the one after. */
      orbitEvery === undefined ? {} : { reaching: orbitAt + 2 * orbitEvery },
      {
        client: context.client,
        paths: context.paths(),
        terrain: context.terrain?.(),
        models: [...models.build(), ...measuredModels(parts, turning)],
        aeroOf,
        bodyPlaces,
        stale,
      },
    );
    if (answer === undefined || "notKnown" in answer) return answer;
    const { input, paths, seconds } = answer;
    const partial = { ...answer.made, envelope };
    const delay = await delayOf(
      partial.run,
      partial,
      input,
      paths,
      seconds,
      bodies,
      identity.vesselId,
    );
    if (stale()) return undefined;
    return {
      made: {
        ...partial,
        generation: ++generation,
        ...(delay ? { delay } : {}),
      },
      input,
      paths,
      seconds,
    };
  };

  const flight = async () => {
    const { orbit, orbitAt, parts, model, structure, identity, bodies } = heard;
    if (
      !orbit ||
      orbitAt === undefined ||
      !parts ||
      !model ||
      !structure ||
      !identity ||
      !bodies
    )
      return;
    const startedAt = present;
    const seq = ++flights;
    const base = orbitAt;
    held = pointingHeld();
    lastBase = base;
    waiting = false;
    const stale = () => seq !== flights || stopped;
    /* What the models are built from for this flight, which a later reading replaces while it is in the air. */
    const read = [...publishedHeard].flatMap(([topic, payload]) =>
      placesOf(topic, payload),
    );
    const levels = levelsOf(models.build());
    const flows = flowsStated();
    const rates = new Map(measured);
    const turning = turningRates();

    const answer = await flownOf({ ...heard }, turning, stale);
    /* A flight that could not be flown from the readings as they stood, as with a part listed before its flight model is heard, is flown from the next reading: nothing that changes later may be among what a run is flown against. */
    if (answer === undefined && !stale()) lastBase = undefined;
    if (answer === undefined || stale()) return;
    if ("notKnown" in answer) return publish(none(base, answer.notKnown));

    const { made } = answer;
    const given = liveRunOf(made);
    tookToLand = Math.max(0, present - startedAt);
    /* The run before stands until this one covers the present, which past the landing takes the flight at rest too. */
    const from = restDue(given, made.run, present);
    restAsked = from && made.run;
    const rest = from && (await flyRest(from, stale));
    if (stale()) return;
    publish(given, false, rest);
    landed += 1;
    landsIn = Math.max(0, newest - base);
    standing = answer;

    carried = {
      run: given,
      flows,
      rates,
      turning,
      names: [...carriedBy(parts)].flatMap(([name, held]) => {
        const begun = given.storeAt?.(base, name);
        return begun !== undefined &&
          Math.abs(begun - held.amount) <= held.capacity * STORE_WITHIN
          ? [name]
          : [];
      }),
      ...(made.storeEnds ? { ends: made.storeEnds } : {}),
      published: new Map(
        read.flatMap(({ store, read: amount }) => {
          const begun = given.storeAt?.(base, store);
          const room = made.run.resources?.[0]?.amounts[store]?.max;
          return begun !== undefined &&
            room !== undefined &&
            Math.abs(begun - amount) <= room * STORE_WITHIN
            ? [[store, room]]
            : [];
        }),
      ),
      /* A run that begins a level elsewhere, as one with no recovery loses it at the first step the condition is not held through, would be flown again at every reading and never meet it. */
      levels: new Set(
        levels.flatMap(({ store, amount, room }) => {
          const begun = given.storeAt?.(base, store);
          return begun !== undefined &&
            Math.abs(begun - amount) <= room * STORE_WITHIN
            ? [store]
            : [];
        }),
      ),
    };
  };

  /**
   * Whether a reading of a store lies outside what the run that stands gives
   * for it at the reading's time: further than {@link STORE_WITHIN} of the
   * store's room below the least or above the most of the paths the run was
   * flown along. A run flown along one path gives one amount, which is both.
   */
  const offRun = (
    name: string,
    amount: number,
    room: number,
    validAt: number,
  ) => (outsideRun(name, amount, validAt) ?? 0) > room * STORE_WITHIN;

  /**
   * How far an amount of a store lies below the least or above the most of
   * the paths the run that stands was flown along, at a game time: nothing
   * for an amount between them, and none where the run gives the store no
   * amount then.
   */
  const outsideRun = (name: string, amount: number, at: number) => {
    const run = current;
    const modelled = run?.storeAt?.(at, name);
    if (!run || carried?.run !== run || modelled === undefined)
      return undefined;
    const into = at - run.startUt;
    const { ends } = carried;
    const least = ends && storeAtColumns(ends.least, into, name);
    const most = ends && storeAtColumns(ends.most, into, name);
    return Math.max(
      0,
      Math.min(modelled, least ?? modelled) - amount,
      amount - Math.max(modelled, most ?? modelled),
    );
  };

  /** What had been measured when the run that stands began, which its readings are judged against, with the misses that lay outside it during the run before, and the game time the run that stands began at. */
  let known:
    | { landed: number; startUt: number; steps: Steps; missed: Steps }
    | undefined;
  /** How many flights have given the store a run. */
  let landed = 0;
  /** The misses of the run that stands that lay outside what was known. */
  const outsideNow = new ResidualEnvelope();
  /** For each figure of the run that stands, whether its last reading lay outside what was known, and the game time it was taken at. */
  const lastRead = new Map<string, { outside: boolean; at: number }>();

  /**
   * How far a run is known to lie from the readings `lead` seconds after it
   * began, from the misses measured before the run that stands began: along
   * the line between the two leads measured either side of it. Past the
   * longest lead measured it goes on growing as the measured misses grew
   * over the later half of the leads measured: in proportion to the lead
   * where a run misses by a steady rate, and up to its square where the rate
   * itself grows. It never grows slower than in proportion: a run misses by
   * nothing where it begins, so a miss at any lead is one it came to at some
   * rate, and the short leads that would show a slower growth are the ones
   * where a reading's own scatter is most of the miss. A figure never
   * measured is known to miss by nothing. With `held`, the miss past the
   * longest lead measured stays what it was there: a stored amount a run
   * flown again would move at the rate now read is known to miss only as far
   * as it was seen to.
   */
  const knownMiss = (figure: string, lead: number, held = false) => {
    const kept = known?.steps[figure];
    const last = kept?.[kept.length - 1];
    if (!kept || !last) return 0;
    if (held && lead > last.lead) return last.residual;
    if (lead <= last.lead || last.lead <= 0) {
      /* Between two leads measured, the miss lies on the line that joins them, and before the first on the line from a run's start, where it misses by nothing. */
      const after = kept.findIndex((step) => step.lead >= lead);
      const to = kept[after] ?? last;
      const from = kept[after - 1] ?? { lead: 0, residual: 0 };
      return to.lead <= from.lead
        ? to.residual
        : from.residual +
            ((to.residual - from.residual) * (lead - from.lead)) /
              (to.lead - from.lead);
    }
    /* The step nearest half the longest lead gives the growth over the later half of what was measured. One step alone is taken as a run that misses by a steady rate from its start. */
    const half = kept.reduce((a, b) =>
      Math.abs(b.lead - last.lead / 2) < Math.abs(a.lead - last.lead / 2)
        ? b
        : a,
    );
    const grew =
      half !== last && half.lead > 0 && half.residual > 0
        ? Math.log(last.residual / half.residual) /
          Math.log(last.lead / half.lead)
        : 1;
    /* The square is the most a miss grows by under a force the run leaves out that holds steady, which moves the craft by half the force's acceleration times the square of the time. A measured growth above it is scatter between two steps. */
    return last.residual * (lead / last.lead) ** Math.min(2, Math.max(1, grew));
  };

  /**
   * Compares a reading with the run at its instant and names each figure the
   * run has missed by `least` more than a run was known to miss at that lead
   * when this one began: for two readings running, or for one that no mistake
   * in the moment the reading was taken at explains. `residualsOf` gives how
   * far the reading lies from the run's state at a game time.
   *
   * A miss is noted as how far a run lies from the game at that lead in two
   * cases. One is a reading with every figure inside what was known, while no
   * figure of the run's other readings last lay outside it. The other is a
   * miss outside what was known that the run before this one, begun from an
   * earlier reading of the craft, had by that lead too: flying the run again
   * did not remove it, so it is the run's own. Neither notes more than
   * {@link excusedAtMost} allows, and a miss the game departed from one run
   * by is never noted, so it cannot widen what the next run is judged
   * against.
   */
  const measure = (
    validAt: number | undefined,
    residualsOf: (s: LiveRunState, at: number) => Residuals,
    regime: string,
    least: Residuals = LEAST_MISS,
    held = false,
    movedBetween?: (at: number, then: number) => Residuals,
  ) => {
    const run = current;
    if (!run || run.notKnown !== undefined || validAt === undefined)
      return undefined;
    const state = run.stateAt(validAt);
    const lead = validAt - run.startUt;
    if (!state || lead <= 0) return undefined;
    /*
     * A run is judged against what was known before it, so what it adds to
     * the spread as it ages never hides how far it has itself gone.
     */
    if (known?.landed !== landed) {
      /*
       * A run flown again from the same reading as the one before it, for a
       * change in what it is flown against, starts where that one did, so a
       * miss it shares with that one says nothing of whose miss it is: the
       * two count as one run, but for which readings were the last.
       */
      if (known?.startUt === run.startUt) known = { ...known, landed };
      else {
        known = {
          landed,
          startUt: run.startUt,
          steps: envelope.export(),
          missed: outsideNow.export(),
        };
        outsideNow.clear();
      }
      lastRead.clear();
    }
    const residuals = residualsOf(state, validAt);
    /*
     * How far the reading lies from the run at moments up to `gap` seconds
     * either side of its own. A reading taken at another moment than it says
     * lies nearer the run at one of them by as much as it lies outside at its
     * own, and one the game has departed by lies as far from them all.
     */
    const around = new Map<number, Residuals[]>();
    const aroundBy = (gap: number) => {
      const kept = around.get(gap);
      if (kept) return kept;
      const found: Residuals[] = [];
      for (const share of [-1, -0.5, 0.5, 1]) {
        const at = validAt + share * gap;
        const then = at > run.startUt ? run.stateAt(at) : undefined;
        if (then) found.push(residualsOf(then, at));
      }
      around.set(gap, found);
      return found;
    };
    const unsure: Residuals = run.unsureAt?.(validAt) ?? {};
    /* A figure that is not of the craft's own flight is excused as the craft's are: no further than the run's own figure moves in the time a run may mistime the craft by, before the reading or after it. */
    const moved: Partial<Record<Figure, number>> = {};
    for (const then of [
      validAt - MISTIMED_AT_MOST,
      validAt + MISTIMED_AT_MOST,
    ]) {
      if (!movedBetween || then < run.startUt || then > run.endUt) continue;
      const by = movedBetween(validAt, then);
      for (const figure of Object.keys(by) as Figure[]) {
        const far = by[figure];
        if (far === undefined || !Number.isFinite(far)) continue;
        moved[figure] = Math.max(moved[figure] ?? 0, far);
      }
    }
    const most = {
      ...moved,
      ...excusedAtMost(run, validAt, regime, physicsStep()),
    };
    const before = spreadOf(known.missed, regime, lead) ?? {};
    const figures: Outside[] = [];
    const inside: Partial<Record<Figure, number>> = {};
    const again: Partial<Record<Figure, number>> = {};
    for (const figure of Object.keys(residuals) as Figure[]) {
      const residual = residuals[figure];
      if (residual === undefined || !Number.isFinite(residual)) continue;
      const name = `${regime}\0${figure}`;
      const floor = least[figure] ?? 0;
      const allowed = unsure[figure] ?? 0;
      const excused = most[figure] ?? Number.POSITIVE_INFINITY;
      const spread = Math.min(knownMiss(name, lead, held), excused);
      const beyond = residual > spread + allowed + floor;
      const repeated =
        beyond &&
        residual <= (before[figure] ?? Number.NEGATIVE_INFINITY) + floor &&
        residual <= excused + allowed + floor;
      const outside = beyond && !repeated;
      /*
       * One reading outside can be the reading's own fault, which the next
       * reading shows. The two need not share a regime: a craft at the edge
       * of one changes regime between readings for as long as it stays
       * there. The fault a reading can have
       * is the moment it says it was taken at, by less than the time since
       * the reading before it, so the run is not left standing for a second
       * reading where the first lies further outside than the run's own
       * figure moves in that time.
       */
      const last = lastRead.get(figure);
      const second = last?.outside === true;
      const gap = last === undefined ? 0 : validAt - last.at;
      const reach =
        outside && !second && gap > 0
          ? aroundBy(gap).reduce<number | undefined>((furthest, near) => {
              const there = near[figure];
              return there === undefined || !Number.isFinite(there)
                ? furthest
                : Math.max(furthest ?? 0, Math.abs(there - residual));
            }, undefined)
          : undefined;
      /* A reading is trusted to the least miss that counts and to what a second's mistiming of it could show, so a first reading outside by less than the two together is at the edge and waits for the next. */
      const departed =
        reach !== undefined &&
        residual - (spread + allowed + floor) >
          reach + floor + (most[figure] ?? 0);
      if (outside && (second || departed))
        figures.push({ figure, miss: residual, spread, unsure: allowed });
      /* A repeated miss is never outside, so one of the three holds. */
      if (repeated) again[figure] = residual;
      if (outside) outsideNow.record(regime, lead, { [figure]: residual });
      if (!repeated && !outside) inside[figure] = residual;
      lastRead.set(figure, { outside, at: validAt });
    }
    envelope.record(
      regime,
      lead,
      [...lastRead.values()].some((read) => read.outside)
        ? again
        : { ...inside, ...again },
    );
    const steps = JSON.stringify(envelope.export());
    if (steps !== relayedSteps) {
      relayedSteps = steps;
      context.onRun?.(runGiven());
    }
    return figures.length > 0 ? { lead, figures } : undefined;
  };

  /**
   * Each store whose amount the models of `built` read from the game, with
   * its capacity and the amount read now: a store a model states with an
   * amount, and the store the run holds the level of a consequence in.
   */
  const levelsOf = (built: readonly PredictionModel[]) =>
    built.flatMap((model) => [
      ...(model.stores ?? []).flatMap((s) =>
        s.amount === undefined || !(s.capacity > 0)
          ? []
          : [
              {
                store: s.resource,
                amount: s.amount,
                room: s.capacity,
                stated: true,
                readAt: models.readAt(model.id),
              },
            ],
      ),
      ...(model.conditions ?? []).flatMap((c) => {
        const { store, startsAt } = c.followedBy ?? {};
        if (startsAt === undefined) return [];
        const room =
          store === undefined
            ? 1
            : model.stores?.find((s) => s.resource === store)?.capacity;
        return room
          ? [
              {
                store: store ?? levelStoreOf(c.id),
                amount: startsAt * room,
                room,
                stated: false,
                readAt: undefined,
              },
            ]
          : [];
      }),
    ]);

  /**
   * The size a store a model states is judged by: the larger of the amount
   * read and the amount the run gives, and never more than its capacity. No
   * part holds such a store, and a model that cannot read how much it may
   * hold states a capacity far beyond anything it ever will, which a share of
   * says nothing about the amount.
   */
  const statedRoom = (
    store: string,
    amount: number,
    capacity: number,
    at: number,
  ) => Math.min(capacity, Math.max(amount, current?.storeAt?.(at, store) ?? 0));

  /** The reading of each store a model states that has been compared with a run, by the game time it was taken at. */
  const levelJudged = new Map<string, number>();

  /**
   * The stores whose amount, as the models read it now, lies outside what the
   * run that stands gives for this moment. An amount a model states is
   * compared once after an orbit reading later than it has arrived: a run
   * flown for it then would start at the later reading with the earlier
   * amount, lie off the next reading of the store by what the store moved in
   * between, and be flown again at every reading. The store's next reading is
   * compared when it arrives.
   */
  const levelsMissed = () => {
    const orbitAt = heard.orbitAt;
    if (orbitAt === undefined) return [];
    return levelsOf(models.build()).filter(
      ({ store, amount, room, stated, readAt }) => {
        if (stated && readAt !== undefined) {
          const again = levelJudged.get(store) === readAt;
          levelJudged.set(store, readAt);
          if (again && readAt < orbitAt) return false;
        }
        /* An amount a model states is of the moment its readings were taken, which the orbit's reading can be some way from. */
        const at = stated ? (readAt ?? orbitAt) : orbitAt;
        return (
          carried?.levels.has(store) &&
          offRun(
            store,
            amount,
            stated ? statedRoom(store, amount, room, at) : room,
            at,
          )
        );
      },
    );
  };

  /** Whether a model states an amount, as read now, that has been compared with no run. */
  const levelsUnjudged = () =>
    levelsOf(models.build()).some(
      ({ store, stated, readAt }) =>
        stated && readAt !== undefined && levelJudged.get(store) !== readAt,
    );

  /** The readings of each store the game gives an amount of, oldest first, kept to tell the rate the game moves the store at. */
  const storeReadings = new Map<string, StoreReading[]>();
  /**
   * How hard the craft has been turned beyond how hard the runs had it turn,
   * summed over game time up to `at`, with the seconds spent at each effort. A
   * coast is flown with the wheels idle. Kept through a burn and after, so that
   * what is usual is told from more than the turn that follows one. The seconds
   * are kept by effort and not by when, so still time and turning are never
   * averaged into an effort the craft was not turned with.
   */
  let effortRead = noTurning();
  /** How hard the craft was turned at the last reading of its controls, and how hard the run then had it turn. */
  let effortNow = 0;
  /** The capacity of each store with readings kept, and whether a part of the craft holds it. */
  const storeRooms = new Map<string, { capacity: number; held: boolean }>();
  /** What the readings showed the game to move each store by beyond what the run gave. */
  const measured = new Map<string, MeasuredRate>();

  /** What turning the craft draws from a store a second for each control fully worked, as the craft's own charge model states it. */
  const turningDraw = (name: string) => {
    const { parts, model } = heard;
    if (!parts || !model) return 0;
    const stock = stockPowerModel(
      { parts: parts.parts },
      { parts: model.parts },
      true,
    );
    return (stock?.resources ?? [])
      .filter(
        (flow) => flow.resource === name && flow.when?.kind === "steering",
      )
      .reduce((sum, flow) => sum - flow.perSecond, 0);
  };

  /** Adds the time up to `at` to {@link effortRead}, at the effort last read. */
  const noteEffort = (at: number) => {
    if (effortRead.at !== undefined && at <= effortRead.at) return;
    const seconds = effortRead.at === undefined ? 0 : at - effortRead.at;
    const step = Math.round(effortNow / EFFORT_STEP);
    const spent = effortRead.spent.get(step) ?? { seconds: 0, sum: 0 };
    effortRead.spent.set(step, {
      seconds: spent.seconds + seconds,
      sum: spent.sum + effortNow * seconds,
    });
    effortRead.sum += effortNow * seconds;
    effortRead.at = at;
    effortRead.lately = [
      ...effortRead.lately.filter((x) => x.until > at - STILL_AFTER),
      { until: at, effort: Math.abs(effortNow) },
    ];
  };

  /** Takes up how hard the craft is read to be turned at `at`, less how hard the run that stands has it turn then. */
  const noteTurning = (control: VesselControl, at: number) => {
    noteEffort(at);
    const run = standing?.made;
    const past = run?.run.samples.filter((x) => run.baseUt + x.t <= at) ?? [];
    const flown = past[past.length - 1];
    effortNow = effortOf(control) - (flown ? effortOf(flown.control) : 0);
  };

  /**
   * The effort the craft is usually turned with beyond the runs: the one that
   * half the time kept was at or under. A turn is over in a small share of
   * that time and does not move it. An effort that is held, as against a
   * steady torque, is all of it. It is never harder than the craft has been
   * turned at any moment of the last {@link STILL_AFTER} seconds, so a craft
   * that has come to rest is flown at rest however long it was turned before.
   */
  const effortUsual = () => {
    const hardest = Math.max(0, ...effortRead.lately.map((x) => x.effort));
    const spent = [...effortRead.spent.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, each]) => each)
      .filter((each) => each.seconds > 0);
    const half = spent.reduce((sum, x) => sum + x.seconds, 0) / 2;
    let seconds = 0;
    for (const each of spent) {
      seconds += each.seconds;
      if (seconds >= half) {
        const usual = each.sum / each.seconds;
        return Math.sign(usual) * Math.min(Math.abs(usual), hardest);
      }
    }
    return 0;
  };

  /** What the turning the craft usually does beyond the runs moves each store by, per second. */
  const turningRates = () => {
    const usual = effortUsual();
    return new Map(
      usual === 0
        ? []
        : [...storeRooms.keys()].flatMap((name): [string, number][] => {
            const draw = turningDraw(name);
            return draw === 0 ? [] : [[name, -usual * draw]];
          }),
    );
  };

  /**
   * Whether the run that stands has the craft turned at least twice as hard as
   * it is usually turned now, and that moves a store by more than a reading may
   * lie off the run before the run ends. Asked by halves, since a craft coming
   * to rest is turned less at every reading and a run is not flown for each.
   */
  const turnsLess = (at: number) => {
    const run = current;
    if (!run || carried?.run !== run) return false;
    const now = turningRates();
    return [...carried.turning].some(([name, flown]) => {
      const less = Math.abs(flown) - Math.abs(now.get(name) ?? 0);
      const { capacity } = storeRooms.get(name) ?? { capacity: 0 };
      return (
        less >= Math.abs(flown) / 2 &&
        less * (run.endUt - at) > capacity * STORE_WITHIN
      );
    });
  };

  /** Keeps a reading of a store, a later one than the last kept. */
  const noteStore = (
    name: string,
    at: number,
    amount: number,
    capacity: number,
    held: boolean,
  ) => {
    storeRooms.set(name, { capacity, held });
    const kept = storeReadings.get(name) ?? [];
    const last = kept[kept.length - 1];
    if (last && at <= last.at) return;
    kept.push({
      at,
      amount,
      turning: effortRead.sum * turningDraw(name),
    });
    storeReadings.set(name, thinnedReadings(kept));
  };

  /** Keeps a reading of the stores the craft's parts hold. */
  const noteStores = (parts: VesselParts, validAt: number) => {
    noteEffort(validAt);
    for (const [name, { amount, capacity }] of carriedBy(parts))
      noteStore(name, validAt, amount, capacity, true);
  };

  /** Keeps a reading of each store a model states with an amount, at the time the model's figures were read. */
  const noteStated = () => {
    for (const { store, amount, room, stated, readAt } of levelsOf(
      models.build(),
    )) {
      const at = readAt ?? heard.orbitAt;
      if (stated && at !== undefined && !storeRooms.get(store)?.held)
        noteStore(store, at, amount, room, false);
    }
  };

  /** What the registered models state they move each store by on the run's own path, per second, summed over the craft. */
  const flowsStated = () => {
    const flows = new Map<string, number>();
    for (const model of models.build())
      for (const flow of model.resources ?? [])
        flows.set(
          flow.resource,
          (flows.get(flow.resource) ?? 0) + flow.perSecond,
        );
    return flows;
  };

  /**
   * The store the models move `name` in proportion to, with the part that
   * does it, for a store no part of the craft holds. A part's resource is
   * moved by everything on the craft that uses it, and what is measured of it
   * is a plain rate.
   */
  const scalingOf = (name: string) => {
    if (storeRooms.get(name)?.held !== false) return undefined;
    for (const model of models.build())
      for (const p of model.processes ?? [])
        if (p.scaledBy !== undefined && (name in p.inputs || name in p.outputs))
          return { by: p.scaledBy, partId: p.partId };
    return undefined;
  };

  /** The amount the kept readings of a store give for a moment between two of them. */
  const readingAt = (name: string, ut: number) => {
    const kept = storeReadings.get(name);
    if (!kept) return undefined;
    const next = kept.findIndex((r) => r.at >= ut);
    if (next < 0) return undefined;
    const after = kept[next];
    if (after.at === ut) return after.amount;
    const before = kept[next - 1];
    if (!before) return undefined;
    const share = (ut - before.at) / (after.at - before.at);
    return before.amount > 0 && after.amount > 0
      ? before.amount * (after.amount / before.amount) ** share
      : before.amount + (after.amount - before.amount) * share;
  };

  /**
   * The moment from which a run holds a store full or empty, between two
   * moments, or the later of the two where it does not by then. A run that
   * fills a store holds it full from there whatever rate it filled it at, so
   * only its amounts up to that moment say what rate the run moves the
   * store at.
   */
  const restsFrom = (
    from: number,
    to: number,
    amountAt: (ut: number) => number | undefined,
    capacity: number,
  ) => {
    const rests = (ut: number) => {
      const amount = amountAt(ut);
      /* The run's amounts are sums over parts, so full and empty are met to within rounding. */
      const rounding = capacity * 1e-9;
      return (
        amount !== undefined &&
        (amount <= rounding || amount >= capacity - rounding)
      );
    };
    if (!rests(to) || rests(from)) return to;
    let moving = from;
    let resting = to;
    /* Halved until the two moments are a thousandth of a second apart, which is well inside a reading's spacing. */
    while (resting - moving > 1e-3) {
      const half = (moving + resting) / 2;
      if (rests(half)) resting = half;
      else moving = half;
    }
    return moving;
  };

  /**
   * What a rate is counted against between two moments: the seconds between
   * them, or for a store moved in proportion to another, that other store's
   * amount summed over those seconds, taken at the moments in `nodes` that
   * lie between the two. There is none where the amount is not known at one
   * of them.
   */
  const weightOver = (
    from: number,
    to: number,
    nodes: readonly number[],
    amountAt: ((ut: number) => number | undefined) | undefined,
  ) => {
    if (!amountAt) return to - from;
    const times = [from, ...nodes.filter((ut) => ut > from && ut < to), to];
    let sum = 0;
    let before = amountAt(from);
    for (let i = 1; i < times.length; i++) {
      const after = amountAt(times[i]);
      if (before === undefined || after === undefined) return undefined;
      sum += meanHeld(before, after) * (times[i] - times[i - 1]);
      before = after;
    }
    return sum;
  };

  /**
   * How much faster the readings move a store than the run that stands does,
   * for the run's own path and for the nearer end of its range, where the
   * latest readings show one steady rate: per second, or with `by`, per
   * second for each unit held of that store. There is none while the store is
   * full or empty, which holds an amount still whatever moves it, unless the
   * run has it leave that end faster than it is read to. Nor is there one from
   * fewer than three readings, nor where the difference has not yet moved the
   * store by `within`, the distance a reading may lie off the run.
   * What turning the craft drew is taken out of the readings, and what the run
   * was given for it out of the run, so neither is counted in the difference.
   */
  const rateOff = (
    name: string,
    capacity: number,
    within: number,
    by?: string,
  ): MeasuredRate | undefined => {
    const run = current;
    if (!run?.storeAt) return undefined;
    const flownBy =
      by === undefined ? undefined : (ut: number) => run.storeAt?.(ut, by);
    /* The store a rate is in proportion to is taken as read where it has readings, and as the run had it where it has none. */
    const readBy =
      by === undefined
        ? undefined
        : (ut: number) => readingAt(by, ut) ?? flownBy?.(ut);
    const movedBetween = (a: StoreReading, b: StoreReading) =>
      b.amount - a.amount + (by === undefined ? b.turning - a.turning : 0);
    const steady = () => {
      /* Where the rate changed in the time kept, the earlier half says nothing of the rate now, and it goes until what is left ran at one rate. */
      for (;;) {
        const all = storeReadings.get(name);
        if (!all) return undefined;
        /* A store resting full or empty is held still whatever moves it, so a reading taken there, and every one before it, says nothing of the rate the store moves at once it has left. */
        let rested = -1;
        all.forEach((r, i) => {
          if (r.amount <= within || r.amount >= capacity - within) rested = i;
        });
        const kept = rested < 0 ? all : all.slice(rested + 1);
        /* The stretch at an end the store is still at is left for what it does say. */
        if (kept.length === 0) return undefined;
        if (rested >= 0) storeReadings.set(name, kept);
        if (kept.length < 3) return undefined;
        const first = kept[0];
        const last = kept[kept.length - 1];
        const half = (first.at + last.at) / 2;
        const mid = kept.reduce((a, b) =>
          Math.abs(b.at - half) < Math.abs(a.at - half) ? b : a,
        );
        if (mid === first || mid === last) return undefined;
        const nodes = kept.map((r) => r.at);
        const before = weightOver(first.at, mid.at, nodes, readBy);
        const after = weightOver(mid.at, last.at, nodes, readBy);
        if (!before || !after) return undefined;
        const early = movedBetween(first, mid) / before;
        const late = movedBetween(mid, last) / after;
        if (Math.abs(late - early) * (before + after) <= within)
          return { first, mid, last, nodes, span: before + after };
        storeReadings.set(name, kept.slice(kept.indexOf(mid)));
      }
    };
    /*
     * A store at one end can be held there by it, so its readings do not say
     * how fast it would fill past full or drain past empty. They do say it is
     * not leaving that end any faster than they show, which a run that has it
     * leave faster is wrong about.
     */
    const atAnEnd = () => {
      const all = storeReadings.get(name) ?? [];
      const last = all[all.length - 1];
      if (!last) return undefined;
      const full = last.amount >= capacity - within;
      if (!full && last.amount > within) return undefined;
      let left = -1;
      all.forEach((r, i) => {
        if (full ? r.amount < capacity - within : r.amount > within) left = i;
      });
      const stretch = all.slice(left + 1);
      if (stretch.length < 3) return undefined;
      const nodes = stretch.map((r) => r.at);
      const span = weightOver(stretch[0].at, last.at, nodes, readBy);
      return span
        ? { first: stretch[0], last, nodes, span, end: full ? 1 : -1 }
        : undefined;
    };
    const kept = steady() ?? atAnEnd();
    if (!kept) return undefined;
    const { first, last, nodes, span } = kept;
    const from = Math.max(first.at, run.startUt);
    if (last.at - from <= 0) return undefined;
    const end = "end" in kept ? kept.end : 0;
    const shown = movedBetween(first, last) / span;
    const read = end * shown > 0 ? 0 : shown;
    const turned =
      by === undefined && carried?.run === run
        ? (carried.turning.get(name) ?? 0)
        : 0;
    const rateOf = (at: (ut: number, store: string) => number | undefined) => {
      const until = restsFrom(from, last.at, (ut) => at(ut, name), capacity);
      const overOf = (a: number, b: number) =>
        weightOver(
          a,
          b,
          nodes,
          by === undefined ? undefined : (ut) => at(ut, by),
        );
      const between = (a: number, b: number) => {
        const began = at(a, name);
        const ended = at(b, name);
        const over = overOf(a, b);
        return began === undefined || ended === undefined || !over
          ? undefined
          : (ended - began) / over;
      };
      /* Where the run changes the rate it moves the store at, as where its panels pass into shadow, the stretch before says nothing of the rate it moves it at now, and it goes by halves until what is left ran at one rate. */
      let since = from;
      while (until - since > 1e-3) {
        const half = (since + until) / 2;
        const early = between(since, half);
        const late = between(half, until);
        const over = overOf(since, until);
        if (early === undefined || late === undefined || !over) break;
        if (Math.abs(late - early) * over <= within) break;
        since = half;
      }
      const moved = between(since, until);
      return moved === undefined ? undefined : moved - turned;
    };
    const flown = rateOf((ut, store) => run.storeAt?.(ut, store));
    if (flown === undefined || Math.abs(read - flown) * span < within)
      return undefined;
    if (end * (read - flown) < 0) return undefined;
    /* What the models state has moved since the run was flown is in the next run already, and is not taken up a second time. */
    const restated =
      carried?.run === run && by === undefined
        ? (flowsStated().get(name) ?? 0) - (carried.flows.get(name) ?? 0)
        : 0;
    const ends = carried?.run === run ? carried.ends : undefined;
    const least =
      ends &&
      rateOf((ut, store) =>
        storeAtColumns(ends.least, ut - run.startUt, store),
      );
    const most =
      ends &&
      rateOf((ut, store) => storeAtColumns(ends.most, ut - run.startUt, store));
    const low = Math.min(flown, least ?? flown, most ?? flown);
    const high = Math.max(flown, least ?? flown, most ?? flown);
    const beyond = read - restated;
    let outside = 0;
    if (beyond < low) outside = beyond - low;
    if (beyond > high) outside = beyond - high;
    return {
      middle: beyond - flown,
      ends: outside,
      ...(by === undefined ? {} : { by }),
    };
  };

  /** The part a measured rate of `resource` is flown on: the part whose process the models move it by in proportion to another store, a part that holds it, or a part a model moves it on. None where nothing places the store, and a run is flown with no rate for it. */
  const rateHome = (parts: VesselParts, resource: string) => {
    const built = models.build();
    return (
      scalingOf(resource)?.partId ??
      parts.parts.find(
        (p) => (num(p.resources?.[resource]?.maxAmount) ?? 0) > 0,
      )?.id ??
      built
        .flatMap((m) => m.resources ?? [])
        .find((flow) => flow.resource === resource)?.partId ??
      built
        .flatMap((m) => m.processes ?? [])
        .find((p) => resource in p.inputs || resource in p.outputs)?.partId
    );
  };

  /** Sets what each store is measured to move by to what the run that stands was flown with and whatever the store's readings show beyond that run. */
  const takeUpRates = () => {
    if (!heard.parts) return;
    noteStated();
    /* A flight that gave the store no run leaves the same run standing, and what the readings show beyond it is not added a second time. */
    const flownWith =
      carried !== undefined && carried.run === current
        ? carried.rates
        : measured;
    for (const [name, { capacity, held }] of storeRooms) {
      const kept = storeReadings.get(name);
      const last = kept?.[kept.length - 1];
      if (!last) continue;
      /* A rate no run can be flown with is not taken up, or each flight would add what the readings still show to it. */
      if (rateHome(heard.parts, name) === undefined) continue;
      const by = scalingOf(name)?.by;
      const room = held
        ? capacity
        : statedRoom(name, last.amount, capacity, last.at);
      const off = rateOff(name, capacity, room * STORE_WITHIN, by);
      if (!off) continue;
      /* A rate measured in proportion to another store, or to none, says nothing of one in proportion to this. */
      const had = flownWith.get(name);
      const same = had !== undefined && had.by === by;
      measured.set(name, {
        middle: (same ? had.middle : 0) + off.middle,
        ends: (same ? had.ends : 0) + off.ends,
        ...(by === undefined ? {} : { by }),
      });
    }
  };

  /**
   * The measured rates as a model the run is flown with: the run's own path
   * moves each store as the readings showed, and the ends of a range move
   * only by what the readings lay outside it. A plain rate is a flow on a
   * part that holds the store, or that a model moves it on, and a rate in
   * proportion to another store is a process on the part whose process the
   * models move it by. The turning the craft usually does is one more plain
   * rate, on every path alike.
   */
  const measuredModels = (
    parts: VesselParts,
    turning: ReadonlyMap<string, number>,
  ): PredictionModel[] => {
    const built = models.build();
    const rates = [...measured].flatMap(([resource, rate]) => {
      const scaling = scalingOf(resource);
      /* A rate taken in proportion to a store the models no longer move this one by is in units that mean nothing now. */
      if (scaling?.by !== rate.by) return [];
      const partId = rateHome(parts, resource);
      return partId === undefined ? [] : [{ partId, resource, rate }];
    });
    for (const [resource, perSecond] of turning) {
      const partId = rateHome(parts, resource);
      if (partId === undefined) continue;
      const rate: MeasuredRate = { middle: perSecond, ends: perSecond };
      rates.push({ partId, resource, rate });
    }
    if (rates.length === 0) return [];
    const moving = (pick: (rate: MeasuredRate) => number) => ({
      id: MEASURED_MODEL,
      resources: rates.flatMap(({ partId, resource, rate }) =>
        rate.by === undefined
          ? [{ partId, resource, perSecond: pick(rate) }]
          : [],
      ),
      processes: rates.flatMap(({ partId, resource, rate }) => {
        const each = pick(rate);
        if (rate.by === undefined || each === 0) return [];
        return [
          {
            partId,
            inputs: each < 0 ? { [resource]: -each } : {},
            outputs: each > 0 ? { [resource]: each } : {},
            scaledBy: rate.by,
          },
        ];
      }),
    });
    const ranged = built.some((m) => m.bounds !== undefined);
    return [
      {
        ...moving((rate) => rate.middle),
        ...(ranged
          ? {
              bounds: {
                least: moving((rate) => rate.ends),
                most: moving((rate) => rate.ends),
              },
            }
          : {}),
      },
    ];
  };

  /** Where the craft pointed when the run that stands was flown, for a run whose burn holds that pointing. */
  let held: { heading: number; pitch: number } | undefined;
  /** Where the attitude reading before the last had the craft pointing. */
  let pointedBefore: { heading: number; pitch: number } | undefined;

  /** The pointing the craft's readings give now, where a burn under way holds it: Stability Assist keeps the craft where the player left it, so the run burns along the pointing it was flown from. */
  const pointingHeld = () => {
    const { control, attitude } = heard;
    const heading = num(attitude?.heading);
    const pitch = num(attitude?.pitch);
    return control?.sas === true &&
      control.sasMode === SasMode.StabilityAssist &&
      (num(control.throttle) ?? 0) > 0 &&
      heading !== undefined &&
      pitch !== undefined
      ? { heading, pitch }
      : undefined;
  };

  /** The angle between two pointings, in degrees. */
  const turned = (
    a: { heading: number; pitch: number },
    b: { heading: number; pitch: number },
  ) => {
    const rad = Math.PI / 180;
    const along =
      Math.sin(a.pitch * rad) * Math.sin(b.pitch * rad) +
      Math.cos(a.pitch * rad) *
        Math.cos(b.pitch * rad) *
        Math.cos((a.heading - b.heading) * rad);
    return Math.acos(Math.min(1, Math.max(-1, along))) / rad;
  };

  /**
   * The pointing a burn under way holds, as what the run is flown against:
   * the pointing the last run was flown from, until the craft has been
   * turned more than {@link POINTING_WITHIN} degrees from it and has come to
   * rest there. A run flown from a craft still turning would hold a pointing
   * the craft has left by the next reading.
   */
  const pointingFlown = () => {
    const now = pointingHeld();
    if (!now || !held) return now;
    const settled =
      pointedBefore !== undefined &&
      turned(now, pointedBefore) <= POINTING_WITHIN;
    return turned(now, held) > POINTING_WITHIN && settled
      ? now
      : { heading: held.heading, pitch: held.pitch };
  };

  /**
   * The stores a reading of the craft's parts has off the run that stands,
   * outside every path it gives the store, by name. A store is judged as the
   * craft's other figures are: its reading is outside where it lies further
   * from the run than a run was known to lie at that lead, by more than
   * {@link STORE_WITHIN} of its capacity, and a miss the run before had by
   * that lead too is the run's own and is noted. A store the run gives a
   * range, a least and a most that lie apart, is one the models say may lie
   * anywhere between them, so its distance from the run's own path there is
   * no miss.
   */
  const storesMissed = (parts: VesselParts, validAt: number | undefined) => {
    const run = current;
    if (!run || carried?.run !== run || validAt === undefined) return [];
    if (validAt <= run.startUt) return [];
    const held = carriedBy(parts);
    const read = carried.names.flatMap((name) => {
      const store = held.get(name);
      return store === undefined ? [] : [{ name, ...store }];
    });
    if (read.length === 0) return [];
    /*
     * A store is given no most its miss may be excused by, as the craft's
     * other figures are. A store the game moves at another rate than the run
     * is flown at the rate read by the next run, which removes the miss, so a
     * miss the next run has again by the same lead is of a rate that itself
     * varies, as a draw that swings about the model's own does: the store
     * comes back, and the miss is how far the run is known to lie from it.
     */
    const missed = measure(
      validAt,
      (_, at) => {
        const out: Record<string, number> = {};
        for (const { name, amount } of read) {
          const outside = outsideRun(name, amount, at);
          if (outside !== undefined) out[storeFigure(name)] = outside;
        }
        return out as Residuals;
      },
      regimeOf(
        num(heard.flight?.altitudeAsl) ?? 0,
        num(heard.control?.throttle) ?? 0,
        AT_REST.has(Number(heard.identity?.situation)),
      ),
      Object.fromEntries(
        read.map(({ name, capacity }) => [
          storeFigure(name),
          capacity * STORE_WITHIN,
        ]),
      ) as Residuals,
      true,
    );
    const outside = new Set<string>(missed?.figures.map((o) => o.figure));
    return read.flatMap(({ name }) =>
      outside.has(storeFigure(name)) ? [name] : [],
    );
  };

  /** The last payload heard of each Topic a model publishes a field of. */
  const publishedHeard = new Map<string, unknown>();

  /** Each field a prediction model publishes of `topic` as `payload` reads it, with the store of the run that answers it, for every entry of a list payload. */
  const placesOf = (topic: string, payload: unknown) => {
    const rows = getPredictionModels().flatMap((model) =>
      (model.publishes ?? []).filter((row) => row.topic === topic),
    );
    const found: { figure: string; store: string; read: number }[] = [];
    if (rows.length === 0 || payload == null) return found;
    const entries = Array.isArray(payload) ? payload : [payload];
    for (const row of rows) {
      for (const entry of entries as Record<string, unknown>[]) {
        const name = row.entryKey === undefined ? "" : entry?.[row.entryKey];
        if (typeof name !== "string") continue;
        const places: { value: unknown; store: string }[] = [];
        if (row.within === undefined) {
          places.push({
            value: entry?.[row.field],
            store:
              typeof row.store === "function" ? row.store(name, "") : row.store,
          });
        } else {
          const items = entry?.[row.within.list];
          for (const item of Array.isArray(items) ? items : []) {
            const itemName = item?.[row.within.key];
            if (typeof itemName !== "string") continue;
            places.push({
              value: item[row.field],
              store:
                typeof row.store === "function"
                  ? row.store(name, itemName)
                  : row.store,
            });
          }
        }
        for (const { value: field, store } of places) {
          const read = num(
            typeof field === "object" &&
              field !== null &&
              "in" in field &&
              typeof field.in === "function"
              ? field.in(row.unit)
              : field,
          );
          if (read === undefined) continue;
          found.push({
            figure: publishedFigure(topic, figureField(row)),
            store,
            read,
          });
        }
      }
    }
    return found;
  };

  /**
   * Compares each field a prediction model publishes of `topic` with the run's
   * store for it. It notes how far the two have been apart, for every entry of
   * a list payload together, and flies the run again from the readings when a
   * field lies outside what the run gives for its store, as for a store of
   * the craft's own.
   */
  const measurePublished = (
    topic: string,
    payload: unknown,
    validAt: number | undefined,
  ) => {
    publishedHeard.set(topic, payload);
    const places = placesOf(topic, payload);
    if (places.length === 0 || validAt === undefined) return;
    const regime = regimeOf(
      num(heard.flight?.altitudeAsl) ?? 0,
      num(heard.control?.throttle) ?? 0,
      AT_REST.has(Number(heard.identity?.situation)),
    );
    measure(
      validAt,
      (_, at) => {
        const out: Record<string, number> = {};
        for (const { figure, store, read } of places) {
          const modelled = current?.storeAt?.(at, store);
          if (modelled === undefined) continue;
          out[figure] = Math.max(out[figure] ?? 0, Math.abs(read - modelled));
        }
        return out as Residuals;
      },
      regime,
      LEAST_MISS,
      false,
      (at, then) => {
        const out: Record<string, number> = {};
        for (const { figure, store } of places) {
          const here = current?.storeAt?.(at, store);
          const there = current?.storeAt?.(then, store);
          if (here === undefined || there === undefined) continue;
          out[figure] = Math.max(out[figure] ?? 0, Math.abs(here - there));
        }
        return out as Residuals;
      },
    );
    const run = current;
    if (!run || carried?.run !== run || validAt <= run.startUt) return;
    const off = places.filter(({ store, read }) => {
      const room = carried?.published.get(store);
      return room !== undefined && offRun(store, read, room, validAt);
    });
    if (off.length > 0)
      want(
        "a published figure off the run",
        undefined,
        off.map(({ store }) => `stores.${store}`),
      );
  };

  /**
   * The run a retry was started for. A reading later than the time the run
   * that stands ends at has no figures of the run to be compared with, so
   * nothing else would fly the run again until what it is flown against
   * changed. A run that ended for want of time is flown again from the first
   * orbit reading after its end, one retry at a time.
   *
   * A run that something of the flight ended, or that could not be flown, is
   * one a run from the next reading may end the same way: a craft held up by
   * something the run does not fly is flown into the ground a second ahead
   * at every reading, and a control mode the run does not model stays
   * unmodelled. Such a run that comes back so for the same reason as the one
   * before waits twice as many orbit readings past its end as the last retry
   * did, and the wait starts over with a run that ends for another reason or
   * for want of time.
   */
  /** The game time that passed between the reading the last run was flown from and its landing. */
  let landsIn = 0;
  /**
   * Flies the next run once the craft is as near the end of `run` as a flight
   * may take to land. That time is real time, so warp makes more game time of
   * it, and the last flight's says little of the next: at 100 times warp one
   * flight lands 254 game seconds after its reading and the next 392. So a
   * run is flown again no later than half way along, which leaves a flight
   * the other half to land in.
   */
  const nearsEnd = (run: LiveRunFlown, at: number) => {
    const lead = 2 * (orbitEvery ?? 0) + landsIn;
    const span = run.endUt - run.startUt;
    const onRun = ![...lastRead.values()].some((read) => read.outside);
    if (onRun && span > lead && at + Math.max(lead, span / 2) > run.endUt)
      void fly("the run nears its end");
  };
  /**
   * Keeps a run ahead of a craft that has stopped being read, as on the far
   * side of the body it orbits, at each game time the ground goes on hearing.
   * The flight starts from the last readings of the craft, which all stopped
   * together, and one run is flown from them: a second would be the same run.
   * Readings of the craft that go on past the orbit's are the game coming
   * back from elsewhere, and the orbit's reading is waited for. A reading is
   * late by when it should have arrived here, whatever age it arrives at. A
   * craft the run brings down is kept by {@link keepPastLanding}.
   */
  const heardWithoutCraft = (at: number) => {
    const orbitAt = heard.orbitAt;
    if (inAir > 0 || !current || current.terminal) return;
    if (orbitAt === undefined || orbitEvery === undefined) return;
    if (at - (orbitArrivedAt ?? orbitAt) <= 2 * orbitEvery) return;
    if (craftNewest - orbitAt > orbitEvery) return;
    if (lastBase !== undefined && orbitAt <= lastBase) return;
    if (at > current.endUt) void fly("no reading before the run's end");
    else nearsEnd(current, at);
  };
  let emptyWhy: string | undefined;
  let emptyWait = 1;
  let emptyHeard = 0;
  const retryEnded = (at: number | undefined) => {
    if (inAir > 0) return;
    const ended = current?.terminal === true;
    const why = current?.notKnown ?? current?.endReason;
    /* The wait is for a run that keeps ending one way. One that ends another way, or for want of time, says the craft is no longer held up by what it was. */
    if (!ended || why !== emptyWhy) emptyWhy = undefined;
    if (!current || at === undefined) return;
    if (!ended && at <= current.endUt) {
      /*
       * A run that ends for want of time while the craft is still on it is
       * flown again while it still reaches the readings, so no reading is
       * left with no run ahead of it. The next reading comes one spacing on,
       * and a flight from this one lands as long after as the last one did.
       * That time is counted in the readings heard by then, so it is up to
       * one spacing longer than counted, and a run that ends sooner than
       * two spacings and the counted time together might have ended before
       * a flight from the next reading landed. The second spacing also
       * reaches a reading that comes up to twice as late as the last one,
       * as while time warp speeds up. A run no longer than that is left to
       * end, since flying it from here would only be asked again at the
       * next reading. A craft last read outside the run is not on it, and
       * what its next reading shows is what flies it.
       */
      nearsEnd(current, at);
      return;
    }
    if (at <= current.endUt) return;
    if (!ended) {
      void fly("a reading after the run's end");
      return;
    }
    if (emptyWhy === undefined) {
      emptyWhy = why;
      emptyWait = 1;
      emptyHeard = 0;
    }
    emptyHeard += 1;
    if (emptyHeard < emptyWait) {
      /* The craft has been read past its predicted landing and no flight is due, so the run at rest is no longer what is known of it. */
      if (resting) publish(current, true);
      return;
    }
    emptyHeard = 0;
    emptyWait = Math.min(emptyWait * 2, EMPTY_RETRY_MOST);
    void fly(
      current.startUt === current.endUt
        ? "empty run"
        : "a reading after the run's end",
      undefined,
      undefined,
      why,
    );
  };

  /**
   * Flies again from newer readings of the same craft. While a flight is in
   * the air this does nothing: that flight starts later than the run that
   * stands and is flown against the same things, and a flight taken over
   * gives the store no run, so taking over at every reading would leave the
   * run that stands in place however old it grew.
   */
  const want = (
    because: string,
    outside?: Missed,
    changed?: readonly string[],
  ) => {
    if (inAir > 0) return;
    /*
     * A run starts at the orbit's reading with everything else as last
     * read, so an orbit reading the others have left behind by more than
     * the time between two of its own would start the run in the past with
     * the stores of now. The readings come back in no set order after the
     * game has been away, and the orbit's is waited for.
     */
    const leftBehind =
      heard.orbitAt !== undefined &&
      orbitEvery !== undefined &&
      newest - heard.orbitAt > orbitEvery;
    if (
      leftBehind ||
      (lastBase !== undefined &&
        heard.orbitAt !== undefined &&
        heard.orbitAt <= lastBase)
    ) {
      waiting = true;
      waitingFor = outside;
      return;
    }
    void fly(because, outside, changed);
  };

  /**
   * Whether an orbit reading is of a game time before the readings the last
   * run was flown from, which is the game taken back to an earlier moment, as
   * loading a save does.
   */
  const wentBack = (orbitAt: number | undefined) =>
    orbitAt !== undefined && lastBase !== undefined && orbitAt < lastBase;

  /* What the stores were read at after the time the game went back to never came to pass, so no rate is told from it. */
  const forgetStores = () => {
    measured.clear();
    storeReadings.clear();
    storeRooms.clear();
    effortRead = noTurning();
    levelJudged.clear();
  };

  /*
   * A run flown from readings later than the game time now starts after every
   * reading to come, so none of them can be measured against it and none
   * would ask for another. It is taken away, a flight still in the air from
   * those readings is left to land nowhere, and the next look flies from the
   * readings as they now are.
   */
  const forgetRun = (orbitAt: number | undefined) => {
    flightLog.debug("game time went back", {
      fromUt: lastBase,
      toUt: orbitAt,
    });
    flights++;
    lastBase = undefined;
    newest = orbitAt ?? Number.NEGATIVE_INFINITY;
    craftNewest = newest;
    present = orbitArrivedAt ?? newest;
    restAsked = undefined;
    waiting = false;
    waitingFor = undefined;
    /* What the run taken away had missed by says nothing of the run flown from the earlier moment. */
    known = undefined;
    outsideNow.clear();
    lastRead.clear();
    forgetStores();
    publish(undefined);
  };

  /** The game time each reading of the craft was last heard at. */
  const heardAt = new Map<string, number>();
  /** Whether a reading of the craft other than its orbit has gone back in game time since the orbit last went forward. */
  let othersBack = false;
  /** Whether the last orbit reading was left out as one that arrived late. */
  let orbitLeftOut = false;

  /**
   * Whether an orbit reading is one that arrived out of order, behind a newer
   * one, and is left out. The game taken back to an earlier time sends every
   * reading of the craft from that time and goes on from there, so an orbit
   * reading that goes back is taken as that where another reading of the
   * craft has gone back too, or the orbit reading before it did. One that
   * goes back alone says nothing the newer reading did not.
   */
  const arrivedLate = (field: string, validAt: number | undefined) => {
    if (validAt === undefined || GROUND_FIELDS.has(field)) return false;
    const before = heardAt.get(field);
    const back = before !== undefined && validAt < before;
    if (field !== "orbit") {
      heardAt.set(field, validAt);
      if (back) othersBack = true;
      return false;
    }
    if (back && !othersBack && !orbitLeftOut) {
      orbitLeftOut = true;
      return true;
    }
    heardAt.set(field, validAt);
    orbitLeftOut = false;
    othersBack = false;
    return false;
  };

  /** Whether readings heard while a flight was in the air are still to be looked at: a change to what the run is flown against, or the amounts of the stores. */
  let passedOver = false;
  /** Whether the flight in the air took over from one flown for other parts of the same craft. */
  let tookOver = false;

  const look = () => {
    if (awaited) return;
    const next = keyOf();
    if (next === undefined) return;
    const changed =
      key === undefined
        ? undefined
        : changedSince(key, next, MEASURED, clockStepMost);
    /* A reading the key does not hold, such as the bodies, can arrive after the rest, and nothing else would fly the run it was missing for. */
    if (changed?.length === 0) {
      passedOver = false;
      if (lastBase === undefined) {
        void fly("first readings");
        return;
      }
      noteStated();
      /* Nothing is flown while a flight is in the air, and a stated amount compared now would count as compared with nothing flown for it. One not yet compared is compared once that flight is down. */
      if (inAir > 0) {
        passedOver = levelsUnjudged();
        return;
      }
      const off = levelsMissed();
      if (off.length > 0)
        want(
          "a level off the run",
          undefined,
          off.map(({ store }) => `stores.${store}`),
        );
      return;
    }
    /* A different craft, or the same craft with other parts or about another body, has no run worth keeping. */
    const another =
      changed === undefined ||
      changed.some((path) => ANOTHER_FLIGHT.test(path));
    /*
     * The flight in the air starts later than the run that stands, and a
     * flight taken over gives the store no run. Taking over at each change
     * would leave the run that stands in place however old it grew whenever
     * changes come faster than a flight lands, so the change is flown once
     * that flight is down.
     */
    const gone =
      changed === undefined || changed.some((path) => ANOTHER_CRAFT.test(path));
    /*
     * A change of parts takes over from a flight for the parts before it,
     * since that flight would land a run of a craft that is no more. One that
     * follows before its own flight is down waits for it instead: parts shed
     * one after another faster than a flight lands would otherwise leave no
     * flight to land until the last of them.
     */
    /* A change that makes the run that stands, and one in the air, a run of another descent */
    const rigged = !!key && parachutesRerigged(key.chutes, next.chutes);
    if (!rigged && (!another || (!gone && tookOver)) && inAir > 0) {
      passedOver = true;
      return;
    }
    tookOver = !gone && inAir > 0;
    passedOver = false;
    if (key === undefined || key.craft !== next.craft) envelope.clear();
    /* What the readings showed each store to move by holds across a change that leaves the craft as it was: where the change moves a store, the models state the move and the readings after it show the rest. */
    if (another) {
      measured.clear();
      storeReadings.clear();
      storeRooms.clear();
      effortRead = noTurning();
    }
    /*
     * A rate the readings showed beyond the models is one of the craft as it
     * was flying then: an engine burning charges and draws what a coast does
     * not. Carried into another kind of flight it would move every store of
     * the runs after by something that has stopped, so the rates and the
     * readings they came from go where the kind of flight changes.
     */
    const regime = regimeOf(
      num(heard.flight?.altitudeAsl) ?? 0,
      num(heard.control?.throttle) ?? 0,
      AT_REST.has(Number(heard.identity?.situation)),
    );
    if (!another && measuredIn !== undefined && regime !== measuredIn) {
      measured.clear();
      storeReadings.clear();
    }
    measuredIn = regime;
    key = next;
    clockStepMost = clockStep();
    /* A touchdown speed flown with a parachute stowed is wrong by many times once it is armed, and one flown with it armed once it is cut, so no run stands until the next lands. An armed one opening keeps the run, which flew that itself, until the next lands. */
    if (gone || rigged) publish(undefined);
    void fly("what the run is flown against changed", undefined, changed);
  };

  /** Takes in one reading of a Topic, and flies again where it asks for that. */
  const hear = (
    topic: string,
    field: string,
    payload: unknown,
    validAt: number | undefined,
  ) => {
    if (field === "attitude") {
      const heading = num(heard.attitude?.heading);
      const pitch = num(heard.attitude?.pitch);
      pointedBefore =
        heading !== undefined && pitch !== undefined
          ? { heading, pitch }
          : undefined;
    }
    (heard as Record<string, unknown>)[field] =
      payload == null
        ? undefined
        : wrapTopicPayload(topic as never, payload as never);
    models.heard(topic, (heard as Record<string, unknown>)[field], validAt);
    if (field === "control" && heard.control && validAt !== undefined)
      noteTurning(heard.control, validAt);
    awaitCraft(field);
    const later = validAt !== undefined && validAt > newest;
    if (validAt !== undefined && later) newest = validAt;
    if (
      validAt !== undefined &&
      !GROUND_FIELDS.has(field) &&
      validAt > craftNewest
    )
      craftNewest = validAt;
    if (later && GROUND_FIELDS.has(field)) heardWithoutCraft(newest);
    if (field === "orbit") {
      if (
        validAt !== undefined &&
        heard.orbitAt !== undefined &&
        validAt > heard.orbitAt
      )
        orbitEvery = validAt - heard.orbitAt;
      /* A run that began before the time gone back to still stands, and the readings after that time do not. */
      if (
        validAt !== undefined &&
        heard.orbitAt !== undefined &&
        validAt < heard.orbitAt
      )
        forgetStores();
      heard.orbitAt = validAt;
      if (wentBack(validAt)) forgetRun(validAt);
    }
    if (field === "target") heard.targetAt = validAt;
    if (COMMS_FIELDS.has(field)) {
      void refreshDelay();
      return;
    }
    /* The warp rate changes how readings are judged and nothing a run is flown against. */
    if (field === "warp") {
      const step = clockStep();
      if (step >= clockStepMost) {
        clockStepMost = step;
        return;
      }
      /*
       * The clock steps more finely than it has since the figures were
       * read. Where they still read as they did, to the coarsest step
       * taken, they are read again from now, so a time the game moves from
       * here on is placed as finely as the clock now steps. Where they do
       * not, the next reading flies the run for it.
       */
      const next = keyOf();
      if (
        key !== undefined &&
        next !== undefined &&
        changedSince(key, next, MEASURED, clockStepMost).length === 0
      ) {
        key = next;
        clockStepMost = step;
      }
      return;
    }

    if (field === "flight" && heard.flight) {
      const flight = heard.flight;
      const asl = num(flight.altitudeAsl);
      /* The run flies the craft's centre of mass, so its altitude is compared with that point's and never with the root part's, which lies up to the craft's own length away. */
      const centre = num(flight.altitudeAslCentreOfMass);
      const speed = num(flight.orbitalSpeed);
      const regime = regimeOf(
        asl ?? 0,
        num(heard.control?.throttle) ?? 0,
        AT_REST.has(Number(heard.identity?.situation)),
      );
      {
        const missed = measure(
          validAt,
          (s) => ({
            ...(centre === undefined
              ? {}
              : { altitudeAsl: Math.abs(centre - s.altitudeAsl) }),
            ...(speed === undefined
              ? {}
              : { orbitalSpeed: Math.abs(speed - s.orbitalSpeed) }),
          }),
          regime,
        );
        if (missed) want("flight reading outside the spread", missed);
      }
    }
    if (field === "parts" && heard.parts) {
      if (validAt !== undefined) noteStores(heard.parts, validAt);
      const off = storesMissed(heard.parts, validAt);
      if (off.length > 0)
        want(
          "a stored amount off the run",
          undefined,
          off.map((name) => `stores.${name}`),
        );
    }
    if (field === "target" && heard.target) {
      const target = heard.target;
      const vector = (
        v: { x?: unknown; y?: unknown; z?: unknown } | null | undefined,
      ) =>
        v && [num(v.x), num(v.y), num(v.z)].every((n) => n !== undefined)
          ? ([num(v.x), num(v.y), num(v.z)] as [number, number, number])
          : undefined;
      const position = vector(target.orbitRelativePosition);
      const velocity = vector(target.orbitRelativeVelocity);
      const id = target.vesselId ?? String(target.bodyIndex);
      const regime = regimeOf(
        num(heard.flight?.altitudeAsl) ?? 0,
        num(heard.control?.throttle) ?? 0,
        AT_REST.has(Number(heard.identity?.situation)),
      );
      const miss = (a: readonly number[], b: readonly number[]) =>
        Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      {
        const missed = measure(
          validAt,
          (_, at) => {
            const modelled = current?.targetAt?.(at);
            if (!modelled || modelled.id !== id) return {};
            return {
              ...(position
                ? {
                    orbitRelativePosition: miss(
                      position,
                      modelled.orbitRelativePosition,
                    ),
                  }
                : {}),
              ...(velocity
                ? {
                    orbitRelativeVelocity: miss(
                      velocity,
                      modelled.orbitRelativeVelocity,
                    ),
                  }
                : {}),
            };
          },
          regime,
          LEAST_MISS,
          false,
          (at, then) => {
            const here = current?.targetAt?.(at);
            const there = current?.targetAt?.(then);
            if (!here || !there || here.id !== id || there.id !== id) return {};
            return {
              orbitRelativePosition: miss(
                here.orbitRelativePosition,
                there.orbitRelativePosition,
              ),
              orbitRelativeVelocity: miss(
                here.orbitRelativeVelocity,
                there.orbitRelativeVelocity,
              ),
            };
          },
        );
        if (missed) want("target reading outside the spread", missed);
      }
    }
    if (field === "labs" && heard.labs) {
      const labs = heard.labs;
      const regime = regimeOf(
        num(heard.flight?.altitudeAsl) ?? 0,
        num(heard.control?.throttle) ?? 0,
        AT_REST.has(Number(heard.identity?.situation)),
      );
      {
        const missed = measure(
          validAt,
          (_, at) => {
            /* Of the labs the run drains, the one the reading lies furthest from. */
            let furthest: number | undefined;
            for (const lab of labs) {
              if (lab.partId == null) continue;
              const held = num(lab.dataStored?.in("Mit"));
              const modelled = current?.storeAt?.(at, labData(lab.partId));
              if (held === undefined || modelled === undefined) continue;
              furthest = Math.max(furthest ?? 0, Math.abs(held - modelled));
            }
            return furthest === undefined ? {} : { labData: furthest };
          },
          regime,
          LEAST_MISS,
          false,
          (at, then) => {
            /* Of the labs the run drains, the one whose data moves furthest. */
            let furthest: number | undefined;
            for (const lab of labs) {
              if (lab.partId == null) continue;
              const here = current?.storeAt?.(at, labData(lab.partId));
              const there = current?.storeAt?.(then, labData(lab.partId));
              if (here === undefined || there === undefined) continue;
              furthest = Math.max(furthest ?? 0, Math.abs(here - there));
            }
            return furthest === undefined ? {} : { labData: furthest };
          },
        );
        if (missed) want("lab reading outside the spread", missed);
      }
    }
    /* A Topic heard here is not heard through the models' own watch, so a field a model publishes of it is compared here. */
    measurePublished(topic, (heard as Record<string, unknown>)[field], validAt);
    if (field === "orbit" && validAt !== undefined) {
      noteEffort(validAt);
      if (turnsLess(validAt)) want("the craft is turned less than the run");
    }
    if (field === "orbit" && heard.orbit) {
      const orbit = heard.orbit;
      const m = num(orbit.meanAnomalyAtEpoch);
      const epoch = num(orbit.epoch);
      const sma = num(orbit.sma);
      const mu = num(orbit.mu);
      const regime = regimeOf(
        num(heard.flight?.altitudeAsl) ?? 0,
        num(heard.control?.throttle) ?? 0,
        AT_REST.has(Number(heard.identity?.situation)),
      );
      const lan = num(orbit.lan);
      const argPe = num(orbit.argPe);
      const inc = num(orbit.inc);
      const ecc = num(orbit.ecc);
      if (
        m !== undefined &&
        epoch !== undefined &&
        sma !== undefined &&
        mu !== undefined &&
        ecc !== undefined &&
        lan !== undefined &&
        argPe !== undefined &&
        inc !== undefined &&
        validAt !== undefined
      ) {
        const elements = {
          sma,
          ecc,
          inc,
          lan,
          argPe,
          meanAnomalyAtEpoch: m,
          mu,
        };
        const step = physicsStep();
        /** Judges the run by the craft's place `lag` seconds before a reading says it was taken. */
        const judge = (readAt: Place | undefined, lag: number) => {
          /* The places are compared as the angle between them at the body's centre, which a distance along the path is over the craft's distance from that centre. */
          const out = readAt ? Math.hypot(...readAt) : Math.abs(sma);
          const missed = measure(
            validAt,
            (s, at) => {
              const then = lag === 0 ? s : current?.stateAt(at - lag);
              /* Each place is the one its own elements give at that instant, so two orbits that count the craft's anomaly from different low points, or give the same low point a different eccentricity, are apart only by how far apart they put the craft. */
              const apart =
                then && placesApart(readAt, placeOn(then, at - lag));
              return (
                apart === undefined ? {} : { meanAnomalyAtEpoch: apart }
              ) satisfies Partial<Record<Figure, number>>;
            },
            regime,
            {
              ...LEAST_MISS,
              meanAnomalyAtEpoch:
                Math.max(
                  LEAST_PLACE_MISS,
                  regime === "rest"
                    ? 0
                    : Math.sqrt(Math.max(0, mu * (2 / out - 1 / sma))) * step,
                ) / out,
            },
          );
          if (missed) want("orbit reading outside the spread", missed);
        };
        const age = validAt - epoch;
        /* A craft in physics is read with its orbit a step old, and the run is judged by where it had the craft then. An older orbit is carried to the reading by the provider. */
        const justRead = age <= step * 1.5;
        if (justRead) judge(placeOn(elements, epoch), age);
        if (!justRead && current)
          void placeRead(
            { ...elements, epoch },
            orbit.referenceBodyIndex,
            validAt,
          ).then((place) => {
            if (place && !stopped) judge(place, 0);
          });
      }
      if (waiting && inAir === 0) void fly("a newer orbit reading", waitingFor);
      retryEnded(validAt);
    }
    look();
  };

  const releases = TOPICS.map(([topic, field]) =>
    context.watch(topic, (payload, validAt, isCurrent, arrivedAt) => {
      if (stopped || !isCurrent) return;
      if (arrivedLate(field, validAt)) return;
      const arrived = arrivedAt ?? validAt;
      if (arrived !== undefined && arrived > present) present = arrived;
      if (field === "orbit") orbitArrivedAt = arrived;
      hear(topic, field, payload, validAt);
      keepPastLanding();
    }),
  );

  models.start();
  /* A span between two recorded samples is flown by the same engine, from the readings that stood when it opened. */
  const unflySpans = setSpanFlyer(
    spanFlyerOf({
      client: spans,
      paths: context.paths,
      ...(context.terrain ? { terrain: context.terrain } : {}),
      /* A span drains each store at the rate the run does, with what the readings showed beyond the models. */
      models: (parts) => [
        ...models.build(),
        ...(parts ? measuredModels(parts, turningRates()) : []),
      ],
      aeroOf,
      bodyPlaces: heldBodyPlaces(SPAN_PLACES_AT_LEAST),
      stopped: () => stopped,
    }),
  );
  comms = followCommsModel(
    context.watch,
    () => void refreshDelay(),
    context.loadModule,
    [stockCommsBuiltin],
  );

  /* A flight that came due with no reader is flown as soon as one arrives. */
  const flyOwed = () => {
    if (stopped || !owed) return;
    void fly(owed.because, owed.outside);
  };
  const unlistenRead = onLiveRunRead(() => {
    read = true;
    flyOwed();
  });
  const unwatchElsewhere = context.watchReadElsewhere?.(flyOwed);

  const unlistenPast = onLiveRunAskedPast((ut) => {
    keepPastLanding(Math.max(present, ut));
    if (current && !current.terminal && current.notKnown === undefined)
      want("a reading past the run's end");
  });

  /* Nothing heard of the craft's orbit before a load is of the game being shown, so its run goes at once and the next is flown from an orbit of the loaded game */
  const unlistenTimeline = context.onNewTimeline?.(() => {
    heard.orbit = undefined;
    heard.orbitAt = undefined;
    orbitArrivedAt = undefined;
    forgetRun(undefined);
  });

  return () => {
    stopped = true;
    flights++;
    for (const release of releases) release();
    models.stop();
    unflySpans();
    comms?.stop();
    unlistenPast();
    unlistenRead();
    unwatchElsewhere?.();
    unlistenTimeline?.();
    setLiveRun(undefined);
    context.onRun?.(undefined);
  };
}

import { logger } from "@ksp-gonogo/logger";
import {
  loadOrientations,
  loadVesselPaths,
  type PathSource,
  type PredictionClient,
  type PredictionInput,
  type PredictionRun,
  SolarSystem,
} from "@ksp-gonogo/prediction";
import type { PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import {
  type CommsContacts,
  type CommsGroundStations,
  type CommsOcclusion,
  dynamicValue,
  type PendingEntry,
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
  wrapTopicPayload,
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
} from "./envelope";
import { changedSince } from "./flownAgainst";
import { flyFrom } from "./flyFrom";
import { labData } from "./labModel";
import { delayWords, noteDelayReason } from "./reasons";
import {
  type LiveRunFlown,
  liveRunOf,
  noRun,
  placeOn,
  placesApart,
  type RunMade,
} from "./runOf";
import { spanFlyerOf } from "./spanFlyer";
import { type StoreEnds, storeAtColumns } from "./stores";
import { oneAtATime } from "./turns";

/** What the live run needs of the page: the stream, a worker to fly in and the propagation provider. */
export interface LiveRunContext {
  /** Calls `onValue` with each payload of `topic` as it arrives, until the returned function is called. */
  watch: (
    topic: string,
    onValue: (
      payload: unknown,
      validAt: number | undefined,
      current: boolean,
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
}

const flightLog = logger.tag("liveRun");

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
] as const satisfies readonly (readonly [string, keyof Heard])[];

/** The fields of `Heard` that only the delay reads, so a change to one works the delay again and does not fly the run again. */
const COMMS_FIELDS = new Set<string>([
  "contacts",
  "stations",
  "occlusion",
  "catalog",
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

/** The least miss of the craft's place on its orbit that flies the run again, in metres along the orbit. */
const LEAST_PLACE_MISS = 1;

/** The fields of what a run is flown against that hold what an Uplink, an aero model or the craft's own charge model measured. A figure there that is not a whole number is a reading, and the run is flown again for it only once a reading leaves what the run foretold. */
const MEASURED = ["models", "stock", "aero"];

/** The fields of what a run is flown against that, changed, leave the run that stands describing another flight. */
const ANOTHER_FLIGHT = /^(craft|parts|body|aerodynamics|referenceBody)(\.|$)/;

/** The most orbit readings an empty run waits before it is flown again. */
const EMPTY_RETRY_MOST = 64;

/** The most changed fields one flight's log entry names. */
const CHANGES_LOGGED = 8;

/** The steps of a consequence's level, as a share of its arrival, that fly the run again. */
const LEVEL_STEPS = 100;

/**
 * A model less what moves with every reading of a craft that is doing nothing
 * new: the amounts its stores start with, and how far each consequence has
 * built. A level the consequence writes to a store is left out, since the
 * run's own amount of that store says whether a later level is the one it
 * foretold. A level kept to the consequence alone has nothing to be compared
 * with, so it is held to whole steps, where a level a step further on is
 * another thing to fly against.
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
                  startsAt:
                    c.followedBy.store === undefined
                      ? Math.round(c.followedBy.startsAt * LEVEL_STEPS)
                      : undefined,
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
  let key: Record<string, unknown> | undefined;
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
  /** The reading that was outside the spread when the wait began, for the log. */
  let waitingFor: Missed | undefined;
  let flights = 0;
  let stopped = false;

  /** What the delay pass needs of the run that stands, so the delay can be worked again when the comms Topics change without flying again. */
  let standing:
    | {
        made: RunMade;
        input: PredictionInput;
        paths: PathSource;
        seconds: number;
      }
    | undefined;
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

  const publish = (run: LiveRunFlown | undefined, keep = false) => {
    if (run === undefined || !keep) standing = undefined;
    current = run;
    relayedSteps = JSON.stringify(envelope.export());
    setLiveRun(run);
    context.onRun?.(run);
  };

  const pendingList = () => heard.pending?.pending ?? [];

  /**
   * What the run is flown against, apart from the readings it starts from, as
   * plain data under one name each.
   */
  const keyOf = (): Record<string, unknown> | undefined => {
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
      for (const reason of worked.unworded) noteDelayReason(reason);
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
        noteDelayReason,
      );
    } catch (e) {
      return {
        notKnown: delayWords(e instanceof Error ? e.message : String(e)),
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
    const id = heard.identity?.vesselId;
    const bodies = heard.bodies;
    if (!held || !current || id === undefined || !bodies) return;
    refreshing = true;
    try {
      const delay = await delayOf(
        held.made.run,
        held.made,
        held.input,
        held.paths,
        held.seconds,
        bodies,
        id,
      );
      if (stopped || standing !== held || current === undefined) return;
      const made: RunMade = {
        ...held.made,
        generation: ++generation,
        ...(delay ? { delay } : {}),
      };
      standing = { ...held, made };
      const again = liveRunOf(made);
      if (carried?.run === current) carried = { ...carried, run: again };
      publish(again, true);
    } finally {
      refreshing = false;
      if (refreshAgain) {
        refreshAgain = false;
        void refreshDelay();
      }
    }
  };

  /** Flights started and not yet ended, the ones a later flight took over from among them. */
  let inAir = 0;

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
  ) => {
    if (!isRead()) {
      owed = { because, ...(outside ? { outside } : {}) };
      if (current !== undefined) publish(undefined);
      return;
    }
    owed = undefined;
    read = false;
    /* Every flight is flown with the measured figures of the moment, so those become the ones the next comparison starts from. */
    const flownWith = keyOf();
    if (
      key !== undefined &&
      flownWith !== undefined &&
      changedSince(key, flownWith, MEASURED).length === 0
    )
      key = flownWith;
    flightLog.debug("flight started", {
      because,
      baseUt: heard.orbitAt,
      inAir,
      ...(changed ? { changed: changed.slice(0, CHANGES_LOGGED) } : {}),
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
    inAir++;
    try {
      await flight();
    } finally {
      inAir--;
    }
    if (passedOver && inAir === 0 && !stopped) look();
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
    const seq = ++flights;
    const base = orbitAt;
    lastBase = base;
    waiting = false;
    const stale = () => seq !== flights || stopped;
    /* What the models are built from for this flight, which a later reading replaces while it is in the air. */
    const read = [...publishedHeard].flatMap(([topic, payload]) =>
      placesOf(topic, payload),
    );
    const levels = levelsOf(models.build());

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
        ...(heard.flight ? { flight: heard.flight } : {}),
        ...(heard.control ? { control: heard.control } : {}),
        ...(heard.attitude ? { attitude: heard.attitude } : {}),
        ...(heard.stages ? { stages: heard.stages } : {}),
        ...(heard.target ? { target: heard.target } : {}),
        ...(heard.targetAt !== undefined ? { targetAt: heard.targetAt } : {}),
      },
      {},
      {
        client: context.client,
        paths: context.paths(),
        terrain: context.terrain?.(),
        models: models.build(),
        aeroOf,
        bodyPlaces,
        stale,
      },
    );
    if (answer === undefined || stale()) return;
    if ("notKnown" in answer) return publish(none(base, answer.notKnown));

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
    if (stale()) return;
    const made: RunMade = {
      ...partial,
      generation: ++generation,
      ...(delay ? { delay } : {}),
    };
    const given = liveRunOf(made);
    publish(given);
    standing = { made, input, paths, seconds };
    carried = {
      run: given,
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
  ) => {
    const run = current;
    const modelled = run?.storeAt?.(validAt, name);
    if (!run || carried?.run !== run || modelled === undefined) return false;
    const into = validAt - run.startUt;
    const { ends } = carried;
    const least = ends && storeAtColumns(ends.least, into, name);
    const most = ends && storeAtColumns(ends.most, into, name);
    const within = room * STORE_WITHIN;
    return (
      amount < Math.min(modelled, least ?? modelled) - within ||
      amount > Math.max(modelled, most ?? modelled) + within
    );
  };

  /** Compares a reading with the run at its instant, notes the difference, and says whether the run has missed by more than it has before and by more than `least`. */
  const measure = (
    validAt: number | undefined,
    residualsOf: (s: LiveRunState) => Residuals,
    regime: string,
    least: Residuals = LEAST_MISS,
  ) => {
    const run = current;
    if (!run || run.notKnown !== undefined || validAt === undefined)
      return undefined;
    const state = run.stateAt(validAt);
    const lead = validAt - run.startUt;
    if (!state || lead <= 0) return undefined;
    const residuals = residualsOf(state);
    const figures = envelope
      .outsideBy(regime, lead, residuals, run.unsureAt?.(validAt))
      .filter((o) => o.miss > (least[o.figure] ?? 0));
    envelope.record(regime, lead, residuals);
    const steps = JSON.stringify(envelope.export());
    if (steps !== relayedSteps) {
      relayedSteps = steps;
      context.onRun?.(run);
    }
    return figures.length > 0 ? { lead, figures } : undefined;
  };

  /** The stores a reading of the craft's parts has outside the run that stands, by name. */
  /** Each store a consequence of `built` writes its level to and is sized by a store of the same model, with the amount the level read now puts in it. */
  const levelsOf = (built: readonly PredictionModel[]) =>
    built.flatMap((model) =>
      (model.conditions ?? []).flatMap((c) => {
        const { store, startsAt } = c.followedBy ?? {};
        const room = model.stores?.find((s) => s.resource === store)?.capacity;
        return store !== undefined && startsAt !== undefined && room
          ? [{ store, amount: startsAt * room, room }]
          : [];
      }),
    );

  /** The stores whose level, as the models read it now, lies outside what the run that stands gives for this moment. */
  const levelsMissed = () => {
    const at = heard.orbitAt;
    if (at === undefined) return [];
    return levelsOf(models.build()).filter(
      ({ store, amount, room }) =>
        carried?.levels.has(store) && offRun(store, amount, room, at),
    );
  };

  const storesMissed = (parts: VesselParts, validAt: number | undefined) => {
    const run = current;
    if (!run || carried?.run !== run || validAt === undefined) return [];
    if (validAt <= run.startUt) return [];
    const held = carriedBy(parts);
    return carried.names.filter((name) => {
      const read = held.get(name);
      return (
        read !== undefined && offRun(name, read.amount, read.capacity, validAt)
      );
    });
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
      () => {
        const out: Record<string, number> = {};
        for (const { figure, store, read } of places) {
          const modelled = current?.storeAt?.(validAt, store);
          if (modelled === undefined) continue;
          out[figure] = Math.max(out[figure] ?? 0, Math.abs(read - modelled));
        }
        return out as Residuals;
      },
      regime,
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
   * The run a retry was started for. A run that ends at its own start, because
   * the provider refused the first ask after a game loaded or an input was not
   * yet whole, has no figures to compare a reading with, so nothing else would
   * fly it again until what it is flown against changed. Flown again from the
   * next orbit reading, one retry at a time. A run that comes back empty for
   * the same reason as the one before waits twice as many orbit readings as
   * the last retry did, since a reason that lasts, such as a control mode the
   * run does not model, would otherwise be flown at every reading.
   */
  let emptyWhy: string | undefined;
  let emptyWait = 1;
  let emptyHeard = 0;
  const retryEmpty = () => {
    if (inAir > 0) return;
    if (!current || current.startUt !== current.endUt) {
      emptyWhy = undefined;
      return;
    }
    const why = current.notKnown ?? current.endReason;
    if (why !== emptyWhy) {
      emptyWhy = why;
      emptyWait = 1;
      emptyHeard = 0;
    }
    emptyHeard += 1;
    if (emptyHeard < emptyWait) return;
    emptyHeard = 0;
    emptyWait = Math.min(emptyWait * 2, EMPTY_RETRY_MOST);
    void fly("empty run");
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
    if (
      lastBase !== undefined &&
      heard.orbitAt !== undefined &&
      heard.orbitAt <= lastBase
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
    waiting = false;
    waitingFor = undefined;
    publish(undefined);
  };

  /** Whether a change to what the run is flown against was heard while a flight was in the air, and is still to be flown. */
  let passedOver = false;

  const look = () => {
    const next = keyOf();
    if (next === undefined) return;
    const changed =
      key === undefined ? undefined : changedSince(key, next, MEASURED);
    /* A reading the key does not hold, such as the bodies, can arrive after the rest, and nothing else would fly the run it was missing for. */
    if (changed?.length === 0) {
      passedOver = false;
      if (lastBase === undefined) {
        void fly("first readings");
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
    if (!another && inAir > 0) {
      passedOver = true;
      return;
    }
    passedOver = false;
    if (key === undefined || key.craft !== next.craft) envelope.clear();
    key = next;
    if (another) publish(undefined);
    void fly("what the run is flown against changed", undefined, changed);
  };

  const releases = TOPICS.map(([topic, field]) =>
    context.watch(topic, (payload, validAt, isCurrent) => {
      if (stopped || !isCurrent) return;
      (heard as Record<string, unknown>)[field] =
        payload == null
          ? undefined
          : wrapTopicPayload(topic as never, payload as never);
      models.heard(topic, (heard as Record<string, unknown>)[field]);
      if (field === "orbit") {
        heard.orbitAt = validAt;
        if (wentBack(validAt)) forgetRun(validAt);
      }
      if (field === "target") heard.targetAt = validAt;
      if (COMMS_FIELDS.has(field)) {
        void refreshDelay();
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
            () => {
              const modelled =
                validAt === undefined
                  ? undefined
                  : current?.targetAt?.(validAt);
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
            () => {
              /* Of the labs the run drains, the one the reading lies furthest from. */
              let furthest: number | undefined;
              for (const lab of labs) {
                if (lab.partId == null || validAt === undefined) continue;
                const held = num(lab.dataStored?.in("Mit"));
                const modelled = current?.storeAt?.(
                  validAt,
                  labData(lab.partId),
                );
                if (held === undefined || modelled === undefined) continue;
                furthest = Math.max(furthest ?? 0, Math.abs(held - modelled));
              }
              return furthest === undefined ? {} : { labData: furthest };
            },
            regime,
          );
          if (missed) want("lab reading outside the spread", missed);
        }
      }
      /* A Topic heard here is not heard through the models' own watch, so a field a model publishes of it is compared here. */
      measurePublished(
        topic,
        (heard as Record<string, unknown>)[field],
        validAt,
      );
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
          const missed = measure(
            validAt,
            (s) => {
              const rate = Math.sqrt(mu / Math.abs(sma) ** 3);
              /* Each place is the one its own elements give at that instant, so two orbits that count the craft's anomaly from different low points, or give the same low point a different eccentricity, are apart only by how far apart they put the craft. */
              const apart = placesApart(
                placeOn(
                  {
                    sma,
                    ecc,
                    inc,
                    lan,
                    argPe,
                    meanAnomalyAtEpoch: m + rate * (validAt - epoch),
                    mu,
                  },
                  validAt,
                ),
                placeOn(s, validAt),
              );
              return (
                apart === undefined ? {} : { meanAnomalyAtEpoch: apart }
              ) satisfies Partial<Record<Figure, number>>;
            },
            regime,
            {
              ...LEAST_MISS,
              meanAnomalyAtEpoch: LEAST_PLACE_MISS / Math.abs(sma),
            },
          );
          if (missed) want("orbit reading outside the spread", missed);
        }
        if (waiting && inAir === 0)
          void fly("a newer orbit reading", waitingFor);
        retryEmpty();
      }
      look();
    }),
  );

  models.start();
  /* A span between two recorded samples is flown by the same engine, from the readings that stood when it opened. */
  const unflySpans = setSpanFlyer(
    spanFlyerOf({
      client: spans,
      paths: context.paths,
      ...(context.terrain ? { terrain: context.terrain } : {}),
      models: () => models.build(),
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

  const unlistenPast = onLiveRunAskedPast(() => {
    if (current && !current.terminal && current.notKnown === undefined)
      want("a reading past the run's end");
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
    setLiveRun(undefined);
    context.onRun?.(undefined);
  };
}

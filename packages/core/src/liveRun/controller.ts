import { logger } from "@ksp-gonogo/logger";
import {
  carryStart,
  loadEphemeris,
  loadOrientations,
  loadVesselPaths,
  type PathSource,
  type PredictionClient,
  type PredictionInput,
  type PredictionRun,
  SolarSystem,
  type Vec3,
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
} from "@ksp-gonogo/sitrep-sdk/spine";
import { writeQuantity } from "@ksp-gonogo/ui-kit";
import type { ContactSweeper } from "../planning/contactSweeps";
import { num } from "../planning/editorAdapter";
import { flightPredictionInput } from "../planning/flightAdapter";
import { type TerrainSource, watchModels } from "../planning/planningRun";
import { stockCommsBuiltin } from "../planning/stockComms";
import { stockPowerModel } from "../planning/stockPower";
import { bodyPlacesKey, heldBodyPlaces } from "./bodyPlaces";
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
import { liveHoldOf } from "./hold";
import { labData } from "./labModel";
import { delayWords, noteDelayReason, reasons } from "./reasons";
import {
  type LiveRunFlown,
  liveRunOf,
  noRun,
  placeOn,
  placesApart,
  type RunMade,
} from "./runOf";
import { spanOf } from "./span";
import { storesOf } from "./stores";
import { targetAsked, targetColumnsOf } from "./target";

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
 * may lie from the run before the run is flown again from the reading. It is a
 * fixed share and not the spread measured before: a model that drains a store
 * at the wrong rate misses by more the longer the run stands, and a spread
 * that grew with each miss would leave the run's time for the store running
 * out further behind the readings at every flight.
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

/** The steps of a consequence's level, as a share of its arrival, that fly the run again. */
const LEVEL_STEPS = 100;

/**
 * A model less what moves with every reading of a craft that is doing nothing
 * new: the amounts its stores start with, and how far each consequence has
 * built, held to whole steps so that a jump still counts.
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
                  startsAt: Math.round(c.followedBy.startsAt * LEVEL_STEPS),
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
 * it is about, its stage, its controls, or the commands on their way to it;
 * when a reading lies outside the spread of what the run was measured to miss
 * by; when the craft's stored amount of a resource the run keeps lies off the
 * run by more than a small share of its capacity; or when a reading wants a
 * value past a run that ended for want of time. Never once per reading.
 *
 * It flies only while the run is read: by a reading on this page that takes a
 * modelled value from it, or somewhere the page says it is read. A flight that
 * comes due with no reader is not flown, and the run that stands is taken
 * away, so the first reader to arrive is shown nothing modelled until a run
 * flown from the readings of that moment is in.
 */
export function startLiveRun(context: LiveRunContext): () => void {
  const heard: Heard = {};
  const envelope = new ResidualEnvelope();
  const models = watchModels(
    context.watch,
    TOPICS.map(([topic]) => topic),
    () => look(),
    (topic, payload, validAt) => measurePublished(topic, payload, validAt),
  );
  let key: string | undefined;
  let craft: string | undefined;
  let current: LiveRunFlown | undefined;
  /** The orbit reading time the last run started from. */
  let lastBase: number | undefined;
  /**
   * The resources whose store in the run that stands began at the amount the
   * craft carried, and the run they are of. Only these are compared with later
   * readings: a store a model starts at another amount is not the craft's own,
   * and flying again would never bring the two together.
   */
  let carried: { run: LiveRunFlown; names: readonly string[] } | undefined;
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

  /** What the run is flown against, apart from the readings it starts from. */
  const keyOf = (): string | undefined => {
    const { parts, model, orbit, structure, identity, control, flight } = heard;
    if (!parts || !model || !orbit || !structure || !identity || !control)
      return undefined;
    const axis = (v: unknown) => (num(v) ?? 0) !== 0;
    return JSON.stringify([
      identity.vesselId,
      identity.situation,
      [...parts.parts.map((p) => p.id)].sort(),
      model.bodyName,
      model.aerodynamics,
      orbit.referenceBodyIndex,
      structure.currentStage,
      num(control.throttle),
      control.sas,
      num(control.sasMode),
      control.flyByWire,
      num(control.speedMode),
      axis(control.pitch),
      axis(control.yaw),
      axis(control.roll),
      pendingList().map((p) => [
        p.id,
        p.command,
        p.craft,
        num(p.commandedValue),
        num(p.predictedArrivalUt),
        num(p.dispatchedAt),
        num(p.oneWaySeconds),
      ]),
      heard.target?.kind,
      heard.target?.vesselId,
      heard.target?.bodyIndex,
      flight === undefined,
      modelsKey(),
      aeroOf(model.aerodynamics),
    ]);
  };

  /** The models the run flies with, as far as a change to them flies the run again. */
  const modelsKey = () => JSON.stringify(models.build().map(flownAgainst));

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
   * had flown when the reading was taken.
   */
  const fly = async (because: string, outside?: Missed) => {
    if (!isRead()) {
      owed = { because, ...(outside ? { outside } : {}) };
      if (current !== undefined) publish(undefined);
      return;
    }
    owed = undefined;
    read = false;
    flightLog.debug("flight started", {
      because,
      baseUt: heard.orbitAt,
      inAir,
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
  };

  const flight = async () => {
    const { orbit, orbitAt, parts, model, structure, identity, bodies } = heard;
    const { control, attitude, flight } = heard;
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

    const hold = liveHoldOf({
      control,
      attitude,
      pending: pendingList(),
      baseUt: base,
      craft: `vessel:${identity.vesselId}`,
    });
    if ("notKnown" in hold) return publish(none(base, hold.notKnown));

    const resting = AT_REST.has(Number(identity.situation));
    const made = flightPredictionInput(
      {
        orbit,
        parts,
        model,
        stage: structure.currentStage,
        bodies,
        launchUt: num(identity.launchUt),
        throttle: hold.throttle,
      },
      base,
      [],
    );
    if (made === "part-missing") return;
    if (typeof made === "string")
      return publish(
        none(
          base,
          made === "no-body" ? reasons.bodyUnlisted : reasons.partsUnlisted,
        ),
      );
    const aero = aeroOf(made.input.craft.aerodynamics);
    if (aero.kind === "none" || aero.kind === "waiting")
      return publish(none(base, reasons.aeroUnset));

    const about = bodies.bodies.find(
      (b) => b.index === orbit.referenceBodyIndex,
    );
    const span = spanOf({
      orbit,
      baseUt: base,
      throttle: hold.throttle,
      stages: heard.stages ?? [],
      resting,
      rotationPeriod: num(about?.rotationPeriod),
      ...(hold.cap ? { capAt: hold.cap } : {}),
    });
    if ("notKnown" in span) return publish(none(base, span.notKnown));

    const paths = context.paths();
    if (!paths) return publish(none(base, reasons.noProvider));

    const asl = num(flight?.altitudeAsl);
    const terrain = num(flight?.altitudeTerrain);
    /* The height of the ground under the craft now, which the game states and the run never carries ahead. */
    const below =
      asl !== undefined && terrain !== undefined
        ? Math.max(0, asl - terrain)
        : undefined;
    const highest = num(about?.highestTerrain);
    if (resting && below === undefined)
      return publish(none(base, reasons.groundUnread));
    if (!resting && highest === undefined)
      return publish(
        none(base, reasons.terrainUnstated(about?.name ?? "the body")),
      );

    let input: PredictionInput = {
      ...made.input,
      craft: { ...made.input.craft, name: identity.name ?? "" },
      start: {
        // biome-ignore lint/style/noNonNullAssertion: a prediction input from a flying craft always has a start
        ...made.input.start!,
        hold: hold.hold,
        attitude: {
          heading: num(attitude?.heading) ?? 0,
          pitch: num(attitude?.pitch) ?? 0,
          /* The wire's roll is positive to the left and the run's to the right. */
          roll: 0 - (num(attitude?.roll) ?? 0),
        },
        ...(resting ? { resting: true } : {}),
      },
    };
    /* The craft's own charge is flown with whatever models are registered, as Planning flies it. */
    const stock = stockPowerModel(
      { parts: parts.parts },
      { parts: model.parts },
      true,
    );
    const flying = [...(stock ? [stock] : []), ...models.build()];
    if (flying.length > 0) input = { ...input, models: flying };
    /* The target is asked of the provider with the bodies, and a target the provider refuses costs the run its target figures and nothing else. */
    const asked = targetAsked(heard.target, bodies);
    const placesKey = bodyPlacesKey(bodies);
    let targetNote: string | undefined =
      "notKnown" in asked ? asked.notKnown : undefined;
    const withTarget = "vessel" in asked && asked.vessel ? [asked.vessel] : [];
    const placed = async (vessels: PredictionInput["vessels"]) => {
      const asking = { ...input, ...(vessels ? { vessels } : {}) };
      const ephemeris = await loadEphemeris(
        asking,
        paths,
        span.seconds,
        (system) => bodyPlaces(placesKey, system, paths, span.seconds),
      );
      return asking.system
        ? { ...asking, system: { ...asking.system, ephemeris } }
        : asking;
    };
    /* A craft in physics is read with its orbit's epoch a step before the reading, and the provider carries it from there to the run's start. */
    try {
      input = await carryStart(input, paths);
    } catch (e) {
      return seq === flights
        ? publish(none(base, e instanceof Error ? e.message : String(e)))
        : undefined;
    }
    if (seq !== flights || stopped) return;
    try {
      input = await placed(withTarget.length > 0 ? withTarget : undefined);
    } catch (e) {
      if (withTarget.length === 0) {
        return seq === flights
          ? publish(none(base, e instanceof Error ? e.message : String(e)))
          : undefined;
      }
      targetNote = e instanceof Error ? e.message : String(e);
      try {
        input = await placed(undefined);
      } catch (again) {
        return seq === flights
          ? publish(
              none(
                base,
                again instanceof Error ? again.message : String(again),
              ),
            )
          : undefined;
      }
    }
    if (seq !== flights || stopped) return;

    const indexOf = (name: string) =>
      bodies.bodies.find((b) => b.name === name)?.index;
    const throttleHeld = hold.throttle;
    const aboutName = about?.name ?? input.body.name;
    /* What the models that flew the run leave out, one sentence each. Every run of one flight is flown by the same models, so the last answer speaks for all of them. */
    let leftOut: readonly string[] = [];
    /** The main run of the craft flown over `ground`, or why none could be. */
    const flown = async (ground: number | undefined) => {
      const answer = await context.client.predict({
        input: {
          ...input,
          ...(ground === undefined ? {} : { ground: [ground] }),
        },
        ...(aero.kind === "ready" ? { aero: aero.aero } : {}),
        paths,
        batches: 0,
        maxTime: span.seconds,
      });
      if (answer)
        leftOut = [...(answer.modelGaps ?? []), ...(answer.aeroGaps ?? [])].map(
          (gap) => gap.label,
        );
      return answer?.runs[answer.centre];
    };
    type Flown = NonNullable<Awaited<ReturnType<typeof flown>>>;
    /** The target's place at each sample of a run, or why none is stated. */
    const targetOf = (r: Flown) => {
      if (targetNote !== undefined) return { target: { notKnown: targetNote } };
      if (!("id" in asked) || !input.system) return {};
      try {
        const system = SolarSystem.of(input);
        if (!system) return {};
        const turn = num(heard.target?.sceneTurn);
        const turnsBelow = num(heard.target?.sceneTurnsBelow);
        const period = num(about?.rotationPeriod);
        const radius = num(about?.radius);
        const scene =
          turn !== undefined &&
          turnsBelow !== undefined &&
          heard.targetAt !== undefined &&
          period !== undefined &&
          period !== 0 &&
          radius !== undefined
            ? {
                toGame: (v: { pos: Vec3; vel: Vec3 }) => system.toGame(v),
                turn,
                at: heard.targetAt,
                turnsBelow,
                bodyRate: (2 * Math.PI) / period,
                radius,
                base,
              }
            : undefined;
        const columns = targetColumnsOf(asked, system, r.samples, scene);
        return columns.t.length > 0
          ? { target: columns }
          : { target: { notKnown: reasons.targetNotPlaced } };
      } catch (e) {
        return {
          target: { notKnown: e instanceof Error ? e.message : String(e) },
        };
      }
    };
    /** The turn of the run's axes into the game's, where the bodies are placed. */
    const gameAxes = () => {
      const system = input.system ? SolarSystem.of(input) : undefined;
      return system
        ? { toGame: (v: { pos: Vec3; vel: Vec3 }) => system.toGame(v) }
        : {};
    };
    /** The amounts of the stores the models gave the run, at each of its resource samples. */
    const storesFor = (r: Flown) => {
      const kept = storesOf(r.resources, [
        ...new Set(
          flying.flatMap((m) => [
            ...(m.stores?.map((x) => x.resource) ?? []),
            ...(m.conditions?.map((c) => c.resource) ?? []),
          ]),
        ),
      ]);
      return kept ? { stores: kept } : {};
    };
    const give = async (run: Flown, cut?: { t: number; reason: string }) => {
      const partial = {
        run,
        baseUt: base,
        spanReason: span.reason,
        spanBound: run.outcome.kind === "flying",
        gaps: leftOut,
        indexOfBody: indexOf,
        envelope,
        regime: {
          depth: num(heard.model?.atmosphere?.depth) ?? 0,
          throttle: throttleHeld,
          resting,
        },
        ...(cut ? { cut } : {}),
        ...targetOf(run),
        ...storesFor(run),
        ...gameAxes(),
      };
      const delay = await delayOf(
        run,
        partial,
        input,
        paths,
        span.seconds,
        bodies,
        identity.vesselId,
      );
      if (seq !== flights || stopped) return;
      const made: RunMade = {
        ...partial,
        generation: ++generation,
        ...(delay ? { delay } : {}),
      };
      const given = liveRunOf(made);
      publish(given);
      standing = { made, input, paths, seconds: span.seconds };
      carried = {
        run: given,
        names: [...carriedBy(parts)].flatMap(([name, held]) => {
          const begun = given.storeAt?.(base, name);
          return begun !== undefined &&
            Math.abs(begun - held.amount) <= held.capacity * STORE_WITHIN
            ? [name]
            : [];
        }),
      };
    };
    const fail = (e: unknown) =>
      seq === flights
        ? publish(none(base, e instanceof Error ? e.message : String(e)))
        : undefined;

    let run: Awaited<ReturnType<typeof flown>>;
    try {
      run = await flown(below);
    } catch (e) {
      return fail(e);
    }
    if (seq !== flights || stopped) return;
    if (!run || run.samples.length === 0)
      return publish(none(base, reasons.noRun));
    if (resting || highest === undefined) return give(run);

    /* Above the highest terrain of the body the craft cannot be at the ground, so the ground says nothing of the run. */
    const low = (r: Flown) =>
      r.samples.find(
        (s) => s.body === aboutName && s.flight.altitudeAsl <= highest,
      );
    if (!low(run)) return give(run);

    /* Below it the ground matters, and only the game's own heights can say where it is. */
    const unknownBelow = (r: Flown) => {
      const at = low(r);
      return give(
        r,
        at
          ? {
              t: at.t,
              reason: reasons.groundBelow(highest, aboutName),
            }
          : undefined,
      );
    };
    const source = context.terrain?.();
    if (!source) return unknownBelow(run);

    /** Where the run meets the ground by the game's heights: the height there, or `null` where it does not, or `undefined` where the game gave none. */
    const meeting = async (r: Flown, ground: number | undefined) => {
      const near = r.track.filter(
        (p) =>
          (p.body ?? input.body.name) === aboutName && p.altitude <= highest,
      );
      const places = near.map((p) => ({
        latitude: p.latitude,
        longitude: p.longitude,
      }));
      const landing = r.outcome.kind === "impact" ? r.outcome : undefined;
      if (landing && (landing.body ?? input.body.name) === aboutName)
        places.push({
          latitude: landing.latitude,
          longitude: landing.longitude,
        });
      if (places.length === 0) return null;
      const heights = await source
        .heights(aboutName, places)
        .catch(() => undefined);
      if (!heights || heights.length !== places.length) return undefined;
      for (const [i, p] of near.entries()) {
        const height = Math.max(0, heights[i] ?? Number.NaN);
        if (p.altitude <= height) return height;
      }
      if (!landing) return null;
      const there = Math.max(0, heights[near.length] ?? Number.NaN);
      return Number.isFinite(there) ? there : undefined;
    };

    /* Flown again down to the ground it meets, until the ground it was flown over is the ground it meets there. */
    let current = run;
    let ground = below;
    let last = Number.POSITIVE_INFINITY;
    for (;;) {
      let met: number | null | undefined;
      try {
        met = await meeting(current, ground);
      } catch {
        met = undefined;
      }
      if (seq !== flights || stopped) return;
      if (met === undefined) return unknownBelow(current);
      if (met === null) return give(current);
      const step =
        ground === undefined
          ? Number.POSITIVE_INFINITY
          : Math.abs(met - ground);
      /* The ground it meets stands as the ground flown over once a further flight no longer brings the two nearer. */
      if (step === 0 || step >= last) return give(current);
      last = step;
      ground = met;
      try {
        const again = await flown(met);
        if (seq !== flights || stopped) return;
        if (!again || again.samples.length === 0) return unknownBelow(current);
        current = again;
      } catch {
        return unknownBelow(current);
      }
    }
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

  /** Whether a reading of the craft's parts has a stored amount further from the run that stands than {@link STORE_WITHIN} of its capacity. */
  const storeMissed = (parts: VesselParts, validAt: number | undefined) => {
    const run = current;
    if (!run || carried?.run !== run || validAt === undefined) return false;
    if (validAt <= run.startUt) return false;
    const held = carriedBy(parts);
    return carried.names.some((name) => {
      const read = held.get(name);
      const modelled = run.storeAt?.(validAt, name);
      return (
        read !== undefined &&
        modelled !== undefined &&
        Math.abs(read.amount - modelled) > read.capacity * STORE_WITHIN
      );
    });
  };

  /**
   * Notes how far the run's store has been from each field a prediction model
   * publishes of `topic`, for every entry of a list payload together. It
   * measures and nothing more: a published field that misses never flies the
   * run again.
   */
  const measurePublished = (
    topic: string,
    payload: unknown,
    validAt: number | undefined,
  ) => {
    const rows = getPredictionModels().flatMap((model) =>
      (model.publishes ?? []).filter((row) => row.topic === topic),
    );
    if (rows.length === 0 || payload == null) return;
    const entries = Array.isArray(payload) ? payload : [payload];
    const regime = regimeOf(
      num(heard.flight?.altitudeAsl) ?? 0,
      num(heard.control?.throttle) ?? 0,
      AT_REST.has(Number(heard.identity?.situation)),
    );
    measure(
      validAt,
      () => {
        const out: Record<string, number> = {};
        for (const row of rows) {
          for (const entry of entries as Record<string, unknown>[]) {
            const name =
              row.entryKey === undefined ? "" : entry?.[row.entryKey];
            if (typeof name !== "string" || validAt === undefined) continue;
            const places: { value: unknown; store: string }[] = [];
            if (row.within === undefined) {
              places.push({
                value: entry?.[row.field],
                store:
                  typeof row.store === "function"
                    ? row.store(name, "")
                    : row.store,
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
              const modelled = current?.storeAt?.(validAt, store);
              if (read === undefined || modelled === undefined) continue;
              const figure = publishedFigure(topic, figureField(row));
              out[figure] = Math.max(
                out[figure] ?? 0,
                Math.abs(read - modelled),
              );
            }
          }
        }
        return out as Residuals;
      },
      regime,
    );
  };

  /**
   * The run a retry was started for. A run that ends at its own start, because
   * the provider refused the first ask after a game loaded or an input was not
   * yet whole, has no figures to compare a reading with, so nothing else would
   * fly it again until its key changed. Flown again from the next orbit
   * reading, one retry at a time.
   */
  let retriedFor: LiveRunFlown | undefined;
  const retryEmpty = () => {
    if (inAir > 0) return;
    if (!current || current.startUt !== current.endUt) return;
    if (retriedFor === current) return;
    retriedFor = current;
    void fly("empty run");
  };

  /**
   * Flies again from newer readings of the same craft. While a flight is in
   * the air this does nothing: that flight starts later than the run that
   * stands and is flown against the same things, and a flight taken over
   * gives the store no run, so taking over at every reading would leave the
   * run that stands in place however old it grew.
   */
  const want = (because: string, outside?: Missed) => {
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
    void fly(because, outside);
  };

  const look = () => {
    const next = keyOf();
    if (next === undefined) return;
    /* A reading the key does not hold, such as the bodies, can arrive after the rest, and nothing else would fly the run it was missing for. */
    if (next === key) {
      if (lastBase === undefined) void fly("first readings");
      return;
    }
    const previous = key === undefined ? undefined : JSON.parse(key);
    key = next;
    const now = JSON.parse(next);
    /* A different craft, or the same craft with other parts or about another body, has no run worth keeping. */
    if (previous === undefined || previous[0] !== now[0]) envelope.clear();
    if (
      previous === undefined ||
      previous[0] !== now[0] ||
      JSON.stringify(previous[2]) !== JSON.stringify(now[2]) ||
      previous[3] !== now[3] ||
      previous[4] !== now[4] ||
      previous[5] !== now[5]
    )
      publish(undefined);
    craft = now[0];
    void fly("what the run is flown against changed");
  };

  const releases = TOPICS.map(([topic, field]) =>
    context.watch(topic, (payload, validAt, isCurrent) => {
      if (stopped || !isCurrent) return;
      (heard as Record<string, unknown>)[field] =
        payload == null
          ? undefined
          : wrapTopicPayload(topic as never, payload as never);
      models.heard(topic, (heard as Record<string, unknown>)[field]);
      if (field === "orbit") heard.orbitAt = validAt;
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
      if (field === "parts" && heard.parts && storeMissed(heard.parts, validAt))
        want("a stored amount off the run");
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
    comms?.stop();
    unlistenPast();
    unlistenRead();
    unwatchElsewhere?.();
    craft = undefined;
    setLiveRun(undefined);
    context.onRun?.(undefined);
  };
}

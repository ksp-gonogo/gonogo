import {
  COAST_SAMPLE_LIMIT,
  carryStart,
  levelStoreOf,
  loadEphemeris,
  type PathSource,
  type PredictionClient,
  type PredictionInput,
  type PredictionRun,
  SolarSystem,
  type Vec3,
} from "@ksp-gonogo/prediction";
import type {
  PendingEntry,
  PredictionModel,
  StageDeltaVEntry,
  SystemBodies,
  VesselAttitude,
  VesselControl,
  VesselFlight,
  VesselFlightModel,
  VesselIdentity,
  VesselOrbit,
  VesselParts,
  VesselStructure,
  VesselTarget,
} from "@ksp-gonogo/sitrep-sdk";
import { Situation } from "@ksp-gonogo/sitrep-sdk";
import { num } from "../planning/editorAdapter";
import { flightPredictionInput, startTurn } from "../planning/flightAdapter";
import type { TerrainSource, watchModels } from "../planning/planningRun";
import { stockPowerModel } from "../planning/stockPower";
import { bodyPlacesKey, type heldBodyPlaces } from "./bodyPlaces";
import { type HoldAnswer, liveHoldOf } from "./hold";
import { reasons } from "./reasons";
import type { RunMade } from "./runOf";
import { type Span, spanOf } from "./span";
import { heldToLanding, storeEndsOf, storesOf } from "./stores";
import { targetAsked, targetColumnsOf } from "./target";

/** The craft as it was heard at one instant, which a run is flown from. */
export interface HeardState {
  orbit: VesselOrbit;
  /** The game time the orbit was read at, which the run starts from. */
  orbitAt: number;
  flight?: VesselFlight;
  parts: VesselParts;
  model: VesselFlightModel;
  structure: VesselStructure;
  identity: VesselIdentity;
  bodies: SystemBodies;
  control?: VesselControl;
  attitude?: VesselAttitude;
  /** The command centre's queue of commands in flight. */
  pending: readonly PendingEntry[];
  stages?: readonly StageDeltaVEntry[];
  target?: VesselTarget;
  /** The game time the target was read at. */
  targetAt?: number;
}

/** What a run is flown with, apart from the state it starts from. */
export interface FlyWith {
  client: Pick<PredictionClient, "predict">;
  /** The elected propagation provider's paths and body places, or `undefined` where there is none. */
  paths: PathSource | undefined;
  terrain?: TerrainSource;
  /** The registered prediction models, as {@link watchModels} builds them. */
  models: readonly PredictionModel[];
  /** The aero model a craft with these aerodynamics is flown by. */
  aeroOf: (
    aerodynamics: string,
  ) => ReturnType<ReturnType<typeof watchModels>["aero"]>;
  /** Where the bodies stand over a run, held from one flight to the next. */
  bodyPlaces: ReturnType<typeof heldBodyPlaces>;
  /** True once the caller no longer wants this flight, which then answers `undefined`. */
  stale: () => boolean;
}

/** How a run treats a pilot input that is not known or that a pilot is giving by hand. */
export type UnknownControls = "not-known" | "released";

export interface FlyFromAsk {
  /** The game time to fly to. Absent, the span is worked out from the state. */
  until?: number;
  /** A game time the run reaches where the span worked out from the state ends sooner, as for readings that come further apart than that span. Nothing with `until`. */
  reaching?: number;
  /** Absent states the run not known where a pilot input is not known. */
  unknownControls?: UnknownControls;
  /** Radians of true anomaly between two samples of a coast that keeps to its conic. Absent spaces the run's coasts by height. */
  coastTurn?: number;
}

/** A flown run, ready to be given its measured spread and its delay. */
export type FlownFrom = {
  made: Omit<RunMade, "generation" | "envelope" | "delay">;
  input: PredictionInput;
  paths: PathSource;
  /** The seconds the run was asked to fly. */
  seconds: number;
};

/**
 * The answer to a flight: a flown run, or why none could be flown from that
 * state, or `undefined` where the flight is no longer wanted or the craft's
 * parts are not all heard yet.
 */
export type FlyFromAnswer =
  | FlownFrom
  | { notKnown: string; baseUt: number }
  | undefined;

const AT_REST = new Set<number>([
  Situation.Landed,
  Situation.Splashed,
  Situation.PreLaunch,
]);

/** A craft with no pilot input: throttle closed, nothing steering it. */
const RELEASED: Exclude<HoldAnswer, { notKnown: string }> = {
  hold: { changes: [] },
  throttle: 0,
};

/** The seconds a run asked to end at `until` flies, cut short where a command it cannot apply arrives first. */
function spanTo(
  until: number,
  baseUt: number,
  cap: { t: number; reason: string } | undefined,
): Span {
  const seconds = Math.max(0, until - baseUt);
  return cap && cap.t < seconds
    ? { seconds: Math.max(0, cap.t), reason: cap.reason, terminal: false }
    : { seconds, reason: reasons.timeAsked, terminal: false };
}

/**
 * Flies the craft forward from a state it was heard in: its place and
 * velocity, the game time, its parts and stage as heard then, and its controls
 * as recorded with the commands then on their way applied when they arrive.
 * Flies to `ask.until`, or, with none, as far as the state says a run can
 * usefully go. Where `ask.unknownControls` is `"released"`, a pilot input that
 * is not known or that is being given by hand is taken as released, so the
 * craft coasts on its velocity.
 */
export async function flyFrom(
  state: HeardState,
  ask: FlyFromAsk,
  using: FlyWith,
): Promise<FlyFromAnswer> {
  const { orbit, parts, model, structure, identity, bodies } = state;
  const { control, attitude, flight } = state;
  const base = state.orbitAt;
  const none = (notKnown: string) => ({ notKnown, baseUt: base });
  const fail = (e: unknown) =>
    using.stale()
      ? undefined
      : none(e instanceof Error ? e.message : String(e));

  let hold = liveHoldOf({
    control,
    attitude,
    pending: state.pending,
    baseUt: base,
    craft: `vessel:${identity.vesselId}`,
  });
  if ("notKnown" in hold) {
    if (ask.unknownControls !== "released") return none(hold.notKnown);
    hold = RELEASED;
  }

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
  if (made === "part-missing") return undefined;
  if (typeof made === "string")
    return none(
      made === "no-body" ? reasons.bodyUnlisted : reasons.partsUnlisted,
    );
  const aero = using.aeroOf(made.input.craft.aerodynamics);
  if (aero.kind === "none" || aero.kind === "waiting")
    return none(reasons.aeroUnset);

  const about = bodies.bodies.find((b) => b.index === orbit.referenceBodyIndex);
  const worked =
    ask.until === undefined
      ? spanOf({
          orbit,
          baseUt: base,
          throttle: hold.throttle,
          stages: state.stages ?? [],
          resting,
          rotationPeriod: num(about?.rotationPeriod),
          ...(hold.cap ? { capAt: hold.cap } : {}),
        })
      : spanTo(ask.until, base, hold.cap);
  if ("notKnown" in worked) return none(worked.notKnown);
  /* A command the run cannot apply ends it wherever it is asked to reach. */
  const further =
    ask.until === undefined && ask.reaching !== undefined && !hold.cap
      ? ask.reaching - base
      : 0;
  const span =
    further > worked.seconds ? { ...worked, seconds: further } : worked;
  /*
   * The engine samples a coast at most a minute apart and does not sample the
   * moment a run is capped, so a run that ends at a time, and not at a command
   * it cannot apply, is flown a sample's spacing past it and cut there: its
   * last stretch is then drawn between two samples rather than held at the
   * last one.
   */
  const pastAsked =
    hold.cap && span.reason === hold.cap.reason ? 0 : COAST_SAMPLE_LIMIT;

  const paths = using.paths;
  if (!paths) return none(reasons.noProvider);

  const asl = num(flight?.altitudeAsl);
  const terrain = num(flight?.altitudeTerrain);
  /* The height of the ground under the craft now, which the game states and the run never carries ahead. */
  const below =
    asl !== undefined && terrain !== undefined
      ? Math.max(0, asl - terrain)
      : undefined;
  const highest = num(about?.highestTerrain);
  if (resting && below === undefined) return none(reasons.groundUnread);
  if (!resting && highest === undefined)
    return none(reasons.terrainUnstated(about?.name ?? "the body"));

  const turn = startTurn(attitude);
  const sceneTurnsBelow = num(attitude?.sceneTurnsBelow);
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
      ...(turn ? { turn } : {}),
      ...(sceneTurnsBelow === undefined ? {} : { sceneTurnsBelow }),
      ...(resting ? { resting: true } : {}),
    },
  };
  /* The craft's own charge is flown with whatever models are registered, as Planning flies it. */
  const stock = stockPowerModel(
    { parts: parts.parts },
    { parts: model.parts },
    true,
  );
  const flying = [...(stock ? [stock] : []), ...using.models];
  if (flying.length > 0) input = { ...input, models: flying };
  /* The target is asked of the provider with the bodies, and a target the provider refuses costs the run its target figures and nothing else. */
  const asked = targetAsked(state.target, bodies);
  const placesKey = bodyPlacesKey(bodies);
  let targetNote: string | undefined =
    "notKnown" in asked ? asked.notKnown : undefined;
  const withTarget = "vessel" in asked && asked.vessel ? [asked.vessel] : [];
  const placed = async (vessels: PredictionInput["vessels"]) => {
    const asking = { ...input, ...(vessels ? { vessels } : {}) };
    const ephemeris = await loadEphemeris(
      asking,
      paths,
      span.seconds + pastAsked,
      (system) =>
        using.bodyPlaces(placesKey, system, paths, span.seconds + pastAsked),
    );
    return asking.system
      ? { ...asking, system: { ...asking.system, ephemeris } }
      : asking;
  };
  /* A craft in physics is read with its orbit's epoch a step before the reading, and the provider carries it from there to the run's start. */
  try {
    input = await carryStart(input, paths);
  } catch (e) {
    return fail(e);
  }
  if (using.stale()) return undefined;
  try {
    input = await placed(withTarget.length > 0 ? withTarget : undefined);
  } catch (e) {
    if (withTarget.length === 0) return fail(e);
    targetNote = e instanceof Error ? e.message : String(e);
    try {
      input = await placed(undefined);
    } catch (again) {
      return fail(again);
    }
  }
  if (using.stale()) return undefined;

  const indexOf = (name: string) =>
    bodies.bodies.find((b) => b.name === name)?.index;
  const aboutName = about?.name ?? input.body.name;
  /* What the models that flew the run leave out, one sentence each. Every run of one flight is flown by the same models, so the last answer speaks for all of them. */
  let leftOut: readonly string[] = [];
  /** The main run of the craft flown over `ground`, or why none could be. */
  const flown = async (ground: number | undefined) => {
    const answer = await using.client.predict({
      input: {
        ...input,
        ...(ground === undefined ? {} : { ground: [ground] }),
      },
      ...(aero.kind === "ready" ? { aero: aero.aero } : {}),
      paths,
      batches: 0,
      maxTime: span.seconds + pastAsked,
      ...(ask.coastTurn === undefined ? {} : { coastTurn: ask.coastTurn }),
    });
    if (answer)
      leftOut = [...(answer.modelGaps ?? []), ...(answer.aeroGaps ?? [])].map(
        (gap) => gap.label,
      );
    return answer?.runs[answer.centre];
  };
  /** The target's place at each sample of a run, or why none is stated. */
  const targetOf = (r: PredictionRun) => {
    if (targetNote !== undefined) return { target: { notKnown: targetNote } };
    if (!("id" in asked) || !input.system) return {};
    try {
      const system = SolarSystem.of(input);
      if (!system) return {};
      const turn = num(state.target?.sceneTurn);
      const turnsBelow = num(state.target?.sceneTurnsBelow);
      const period = num(about?.rotationPeriod);
      const radius = num(about?.radius);
      const scene =
        turn !== undefined &&
        turnsBelow !== undefined &&
        state.targetAt !== undefined &&
        period !== undefined &&
        period !== 0 &&
        radius !== undefined
          ? {
              toGame: (v: { pos: Vec3; vel: Vec3 }) => system.toGame(v),
              turn,
              at: state.targetAt,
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
  const storesFor = (r: PredictionRun) => {
    const names = [
      ...new Set(
        flying.flatMap((m) => [
          ...(m.stores?.map((x) => x.resource) ?? []),
          ...(m.conditions?.map((c) => c.resource) ?? []),
          ...(m.conditions?.flatMap((c) =>
            c.followedBy?.startsAt === undefined ||
            c.followedBy.store !== undefined
              ? []
              : [levelStoreOf(c.id)],
          ) ?? []),
        ]),
      ),
    ];
    const series = heldToLanding(r);
    const kept = storesOf(series, names);
    const ends = storeEndsOf(series, names);
    return {
      ...(kept ? { stores: kept } : {}),
      ...(ends ? { storeEnds: ends } : {}),
    };
  };
  const give = (
    flew: PredictionRun,
    cutAt?: { t: number; reason: string },
  ): FlownFrom => {
    const past = pastAsked > 0 && flew.outcome.t > span.seconds;
    const cut =
      cutAt ??
      (past
        ? {
            t: span.seconds,
            reason: span.reason,
            ...(ask.until === undefined ? { forWantOfTime: true } : {}),
          }
        : undefined);
    /* Of the samples past the end of a run that ends for want of time, only the first is kept: the one its last stretch is drawn to. */
    const drawnTo =
      past && !cutAt && ask.until === undefined
        ? flew.samples.findIndex((sample) => sample.t >= span.seconds)
        : -1;
    const run =
      drawnTo < 0
        ? flew
        : { ...flew, samples: flew.samples.slice(0, drawnTo + 1) };
    return {
      made: {
        run,
        baseUt: base,
        spanReason: span.reason,
        /* A craft held at rest to the end of its span ran out of time as one still flying did. */
        spanBound:
          run.outcome.kind === "flying" || run.outcome.kind === "resting",
        gaps: [...leftOut, ...(hold.gaps ?? [])],
        indexOfBody: indexOf,
        regime: {
          depth: num(model.atmosphere?.depth) ?? 0,
          throttle: hold.throttle,
          resting,
        },
        ...(cut ? { cut } : {}),
        ...targetOf(run),
        ...storesFor(run),
        ...gameAxes(),
      },
      input,
      paths,
      seconds: span.seconds,
    };
  };

  let run: Awaited<ReturnType<typeof flown>>;
  try {
    run = await flown(below);
  } catch (e) {
    return fail(e);
  }
  if (using.stale()) return undefined;
  if (!run || run.samples.length === 0) return none(reasons.noRun);
  if (resting || highest === undefined) return give(run);

  /* Above the highest terrain of the body the craft cannot be at the ground, so the ground says nothing of the run. */
  const low = (r: PredictionRun) =>
    r.samples.find(
      (s) => s.body === aboutName && s.flight.altitudeAsl <= highest,
    );
  if (!low(run)) return give(run);

  /* Below it the ground matters, and only the game's own heights can say where it is. */
  const unknownBelow = (r: PredictionRun) => {
    const at = low(r);
    return give(
      r,
      at
        ? { t: at.t, reason: reasons.groundBelow(highest, aboutName) }
        : undefined,
    );
  };
  const source = using.terrain;
  if (!source) return unknownBelow(run);

  /** Where the run meets the ground by the game's heights: the height there, or `null` where it does not, or `undefined` where the game gave none. */
  const meeting = async (r: PredictionRun) => {
    const near = r.track.filter(
      (p) => (p.body ?? input.body.name) === aboutName && p.altitude <= highest,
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
      met = await meeting(current);
    } catch {
      met = undefined;
    }
    if (using.stale()) return undefined;
    if (met === undefined) return unknownBelow(current);
    if (met === null) return give(current);
    const step =
      ground === undefined ? Number.POSITIVE_INFINITY : Math.abs(met - ground);
    /* The ground it meets stands as the ground flown over once a further flight no longer brings the two nearer. */
    if (step === 0 || step >= last) return give(current);
    last = step;
    ground = met;
    try {
      const again = await flown(met);
      if (using.stale()) return undefined;
      if (!again || again.samples.length === 0) return unknownBelow(current);
      current = again;
    } catch {
      return unknownBelow(current);
    }
  }
}

import {
  loadEphemeris,
  type PathSource,
  type PredictionClient,
  type PredictionInput,
} from "@ksp-gonogo/prediction";
import {
  type PendingEntry,
  Situation,
  type StageDeltaVEntry,
  type SystemBodies,
  type VesselAttitude,
  type VesselControl,
  type VesselFlight,
  type VesselFlightModel,
  type VesselIdentity,
  type VesselOrbit,
  type VesselParts,
  type VesselStructure,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import {
  type LiveRunState,
  onLiveRunAskedPast,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { num } from "../planning/editorAdapter";
import { flightPredictionInput } from "../planning/flightAdapter";
import type { TerrainSource } from "../planning/planningRun";
import {
  type Figure,
  ResidualEnvelope,
  type Residuals,
  regimeFor,
} from "./envelope";
import { liveHoldOf } from "./hold";
import { type LiveRunFlown, liveRunOf, noRun } from "./runOf";
import { spanOf } from "./span";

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
}

const TOPICS = [
  ["vessel.orbit", "orbit"],
  ["vessel.flight", "flight"],
  ["vessel.parts", "parts"],
  ["vessel.flightModel", "model"],
  ["vessel.structure", "structure"],
  ["vessel.identity", "identity"],
  ["vessel.control", "control"],
  ["vessel.attitude", "attitude"],
  ["trackingStation.bodies", "bodies"],
  ["system.uplink.pending", "pending"],
  ["dv.stages", "stages"],
] as const satisfies readonly (readonly [string, keyof Heard])[];

const AT_REST = new Set<number>([
  Situation.Landed,
  Situation.Splashed,
  Situation.PreLaunch,
]);

/** The tau the orbit's mean anomaly turns through. */
const TAU = 2 * Math.PI;

/** The difference of two angles in radians, as a distance from 0 to pi. */
const angleBetween = (a: number, b: number) => {
  const d = Math.abs(a - b) % TAU;
  return d > Math.PI ? TAU - d : d;
};

/**
 * Flies the craft forward from its latest readings with its controls held and
 * the commands already sent applied when they arrive, and gives each run to
 * the store as `vessel.flight` and `vessel.orbit`'s modelled values, for as
 * long as it is mounted.
 *
 * It flies again only when something changes: the craft, its parts, the body
 * it is about, its stage, its controls, or the commands on their way to it;
 * when a reading lies outside the spread of what the run was measured to miss
 * by; or when a reading wants a value past a run that ended for want of time.
 * Never once per reading.
 */
export function startLiveRun(context: LiveRunContext): () => void {
  const heard: Heard = {};
  const envelope = new ResidualEnvelope();
  let key: string | undefined;
  let craft: string | undefined;
  let current: LiveRunFlown | undefined;
  /** The orbit reading time the last run started from. */
  let lastBase: number | undefined;
  /** A run is wanted but the orbit it would start from is the one the last run did. */
  let waiting = false;
  let flights = 0;
  let stopped = false;

  let generation = 0;
  let relayedSteps = "";
  const none = (base: number, why: string) => noRun(base, why, ++generation);

  const publish = (run: LiveRunFlown | undefined) => {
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
      flight === undefined,
    ]);
  };

  const regimeOf = (altitude: number, throttle: number, rest: boolean) =>
    regimeFor(altitude, {
      depth: num(heard.model?.atmosphere?.depth) ?? 0,
      throttle,
      resting: rest,
    });

  const fly = async () => {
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
          made === "no-body"
            ? "the body the craft is about is not among those the game listed"
            : "the craft's parts are not listed",
        ),
      );
    if (made.input.craft.aerodynamics !== "stock")
      return publish(
        none(
          base,
          "no aero model is set up here for this craft's aerodynamics",
        ),
      );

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
    if (!paths)
      return publish(
        none(base, "the game has not given a propagation provider"),
      );

    const asl = num(flight?.altitudeAsl);
    const terrain = num(flight?.altitudeTerrain);
    const ground =
      asl !== undefined && terrain !== undefined
        ? Math.max(0, asl - terrain)
        : undefined;
    const otherGaps = [
      "the craft starts pointing along its path, as its own pointing is not carried into the run",
      ...hold.gaps,
    ];

    let input: PredictionInput = {
      ...made.input,
      craft: { ...made.input.craft, name: identity.name ?? "" },
      start: {
        // biome-ignore lint/style/noNonNullAssertion: a prediction input from a flying craft always has a start
        ...made.input.start!,
        hold: hold.hold,
        ...(resting ? { resting: true } : {}),
      },
      ...(ground === undefined ? {} : { ground: [ground] }),
    };
    try {
      const ephemeris = await loadEphemeris(input, paths, span.seconds);
      if (input.system)
        input = { ...input, system: { ...input.system, ephemeris } };
    } catch (e) {
      return seq === flights
        ? publish(none(base, e instanceof Error ? e.message : String(e)))
        : undefined;
    }
    if (seq !== flights || stopped) return;

    const indexOf = (name: string) =>
      bodies.bodies.find((b) => b.name === name)?.index;
    const throttleHeld = hold.throttle;
    /** The main run of the craft flown over `ground`, or why none could be. */
    const flown = async (ground: number | undefined) => {
      const answer = await context.client.predict({
        input: {
          ...input,
          ...(ground === undefined ? {} : { ground: [ground] }),
        },
        paths,
        batches: 0,
        maxTime: span.seconds,
      });
      return answer?.runs[answer.centre];
    };
    const give = (
      run: NonNullable<Awaited<ReturnType<typeof flown>>>,
      gaps: readonly string[],
    ) =>
      publish(
        liveRunOf({
          run,
          baseUt: base,
          spanReason: span.reason,
          spanBound: run.outcome.kind === "flying",
          gaps,
          indexOfBody: indexOf,
          envelope,
          regime: {
            depth: num(heard.model?.atmosphere?.depth) ?? 0,
            throttle: throttleHeld,
            resting,
          },
          generation: ++generation,
        }),
      );

    let run: Awaited<ReturnType<typeof flown>>;
    try {
      run = await flown(ground);
    } catch (e) {
      return seq === flights
        ? publish(none(base, e instanceof Error ? e.message : String(e)))
        : undefined;
    }
    if (seq !== flights || stopped) return;
    if (!run || run.samples.length === 0)
      return publish(none(base, "the simulation gave no run"));

    /* Where the ground matters is where the craft comes down, so a run that does not come down says nothing of terrain. */
    const comesDown = run.outcome.kind === "impact";
    const heightUnknown =
      ground === undefined
        ? "the ground height is not read, so the ground is taken as sea level"
        : "terrain ahead of the craft is not known; the ground is taken as the height below it now";
    give(run, comesDown ? [heightUnknown, ...otherGaps] : otherGaps);
    if (!comesDown || run.outcome.kind !== "impact") return;

    /* The game's own height at the place it comes down, and the run flown again down to that ground. */
    const source = context.terrain?.();
    if (!source) return;
    const landing = run.outcome;
    const places = [
      { latitude: landing.latitude, longitude: landing.longitude },
    ];
    const heights = await source
      .heights(landing.body ?? input.body.name, places)
      .catch(() => undefined);
    const height = heights?.[0];
    if (seq !== flights || stopped || height === undefined) return;
    const real = Math.max(0, height);
    if (real === ground) return give(run, otherGaps);
    try {
      const again = await flown(real);
      if (seq !== flights || stopped) return;
      if (again && again.samples.length > 0) give(again, otherGaps);
    } catch {
      /* The first run stands, with its gap. */
    }
  };

  /** Compares a reading with the run at its instant, notes the difference, and says whether the run has missed by more than it has before. */
  const measure = (
    validAt: number | undefined,
    residualsOf: (s: LiveRunState) => Residuals,
    regime: string,
  ) => {
    const run = current;
    if (!run || run.notKnown !== undefined || validAt === undefined)
      return false;
    const state = run.stateAt(validAt);
    const lead = validAt - run.startUt;
    if (!state || lead <= 0) return false;
    const residuals = residualsOf(state);
    const outside = envelope.outside(regime, lead, residuals);
    envelope.record(regime, lead, residuals);
    const steps = JSON.stringify(envelope.export());
    if (steps !== relayedSteps) {
      relayedSteps = steps;
      context.onRun?.(run);
    }
    return outside;
  };

  const want = () => {
    if (
      lastBase !== undefined &&
      heard.orbitAt !== undefined &&
      heard.orbitAt <= lastBase
    ) {
      waiting = true;
      return;
    }
    void fly();
  };

  const look = () => {
    const next = keyOf();
    if (next === undefined || next === key) return;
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
    void fly();
  };

  const releases = TOPICS.map(([topic, field]) =>
    context.watch(topic, (payload, validAt, isCurrent) => {
      if (stopped || !isCurrent) return;
      (heard as Record<string, unknown>)[field] =
        payload == null
          ? undefined
          : wrapTopicPayload(topic as never, payload as never);
      if (field === "orbit") heard.orbitAt = validAt;

      if (field === "flight" && heard.flight) {
        const flight = heard.flight;
        const asl = num(flight.altitudeAsl);
        const speed = num(flight.orbitalSpeed);
        const regime = regimeOf(
          asl ?? 0,
          num(heard.control?.throttle) ?? 0,
          AT_REST.has(Number(heard.identity?.situation)),
        );
        if (
          measure(
            validAt,
            (s) => ({
              ...(asl === undefined
                ? {}
                : { altitudeAsl: Math.abs(asl - s.altitudeAsl) }),
              ...(speed === undefined
                ? {}
                : { orbitalSpeed: Math.abs(speed - s.orbitalSpeed) }),
            }),
            regime,
          )
        )
          want();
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
        if (
          m !== undefined &&
          epoch !== undefined &&
          sma !== undefined &&
          mu !== undefined &&
          validAt !== undefined &&
          measure(
            validAt,
            (s) => {
              const rate = Math.sqrt(mu / Math.abs(sma) ** 3);
              const observed = m + rate * (validAt - epoch);
              return {
                meanAnomalyAtEpoch: angleBetween(
                  observed,
                  s.meanAnomalyAtEpoch,
                ),
              } satisfies Partial<Record<Figure, number>>;
            },
            regime,
          )
        )
          want();
        if (waiting) void fly();
      }
      look();
    }),
  );

  const unlistenPast = onLiveRunAskedPast(() => {
    if (current && !current.terminal && current.notKnown === undefined) want();
  });

  return () => {
    stopped = true;
    flights++;
    for (const release of releases) release();
    unlistenPast();
    craft = undefined;
    setLiveRun(undefined);
    context.onRun?.(undefined);
  };
}

import {
  loadEphemeris,
  type PathSource,
  type PredictionClient,
  type PredictionInput,
  SolarSystem,
  type Vec3,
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
  type VesselTarget,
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
import { reasons } from "./reasons";
import { type LiveRunFlown, liveRunOf, noRun } from "./runOf";
import { spanOf } from "./span";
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
  /** The game time the target was read at. */
  targetAt?: number;
}

/** The Topic whose controls the run holds, named once so the reading of its speed mode is plain. */
const CONTROL_TOPIC = "vessel.control";

/** The Topic of the craft the run flies against, named once so the reading of its scene axes is plain. */
const TARGET_TOPIC = "vessel.target";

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
          made === "no-body" ? reasons.bodyUnlisted : reasons.partsUnlisted,
        ),
      );
    if (made.input.craft.aerodynamics !== "stock")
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
          roll: num(attitude?.roll) ?? 0,
        },
        ...(resting ? { resting: true } : {}),
      },
    };
    /* The target is asked of the provider with the bodies, and a target the provider refuses costs the run its target figures and nothing else. */
    const asked = targetAsked(heard.target, bodies);
    let targetNote: string | undefined =
      "notKnown" in asked ? asked.notKnown : undefined;
    const withTarget = "vessel" in asked && asked.vessel ? [asked.vessel] : [];
    const placed = async (vessels: PredictionInput["vessels"]) => {
      const asking = { ...input, ...(vessels ? { vessels } : {}) };
      const ephemeris = await loadEphemeris(asking, paths, span.seconds);
      return asking.system
        ? { ...asking, system: { ...asking.system, ephemeris } }
        : asking;
    };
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
    const give = (run: Flown, cut?: { t: number; reason: string }) =>
      publish(
        liveRunOf({
          run,
          baseUt: base,
          spanReason: span.reason,
          spanBound: run.outcome.kind === "flying",
          gaps: [],
          indexOfBody: indexOf,
          envelope,
          regime: {
            depth: num(heard.model?.atmosphere?.depth) ?? 0,
            throttle: throttleHeld,
            resting,
          },
          generation: ++generation,
          ...(cut ? { cut } : {}),
          ...targetOf(run),
        }),
      );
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
      give(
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
      if (field === "target") heard.targetAt = validAt;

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
        if (
          measure(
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

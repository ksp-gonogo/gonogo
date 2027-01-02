import {
  type BodyEntry,
  PropagationHorizonKind,
  TrajectoryKind,
} from "../__generated__/contract";
import {
  asStatic,
  isDeterministicValue,
  isValue,
  type Value,
} from "../unit-system";
import { dynamicValue } from "../unit-system/value";
import { deriveEscapeVelocity, derivePeriod } from "./body-derivations";
import { CORE_UPLINK_CLIENT } from "./uplink-clients";

// ---------------------------------------------------------------------------
// "What do we know about this body?", answered once per Sitrep frame.
//
// ONCE, not once per consumer. A per-consumer memo on `[systemBodies, ut]`
// re-runs the whole map every frame, because `ut` moves every frame, and there
// are four consumers: TrackingStation's body, TrackingStation's config component,
// TransferWindow, and `useBodyRotation` (which OrbitView calls precisely to
// AVOID the catalogue cost, while its own first line would pay it).
//
// ## What this DERIVES, and what it only carries
//
// Deliberately small. It derives two things, and both are ours because the
// game has no answer to give:
//
//   escapeVelocity  √(2μ/r). `CelestialBody` has no escape-velocity member at
//                   all, confirmed by a member dump of the installed assembly.
//   period          `2π√(a³/μ_parent)`, and this one is a judgement rather than a
//                   gap. `Orbit.period` exists, but decompiled it is
//                   `2π/meanMotion` over `meanMotion = √(μ/|a|³)`, which is
//                   character-for-character the expression below. There is no
//                   authority to defer to and no error to fix, only a join to
//                   the parent's `gravParameter` to avoid, and that parent is
//                   already in hand here. So it stays ours, unlike the three
//                   above, each of which closed a real gap.
//
// Everything else is CARRIED from the wire. Mass, surface gravity, hill sphere
// and orbital period were client-side derivations until the contract grew them
// (Sitrep.Contract/SystemPayloads.cs), on the stated grounds that deriving them
// from gravParameter "never wastes wire bytes". That trade cost more than the
// bytes: two of the four were already sampled into the host's own dictionary
// and dropped before they reached the payload, and the hill-sphere derivation
// used the textbook a·(1−e)·∛(m/3M) where KSP uses a·(1−e)·(m/M)^(1/3), so
// every hill sphere the app drew was about 31% too small.
//
// The catalogue is also where the index-to-name question the tree asks in seven
// other places belongs, so `nameByIndex` / `indexByName` ride along: they are a
// function of exactly the same one Topic, they cost a string per body, and a
// body's index is how every other Topic refers to it.
// ---------------------------------------------------------------------------

/**
 * How far a body's orbital elements may be carried forward, as the
 * propagation provider states it: the same horizon a craft's orbit carries,
 * as plain numbers. `untilUt` is an instant, not a duration.
 *
 * In stock KSP every body has {@link ANALYTIC_BODY_HORIZON}: its orbit is
 * fixed, so its position at any UT is known. In an n-body game the provider
 * says how far each body's elements hold. Useful for telling the operator how
 * far ahead a body's position on a solar system diagram can be trusted. Held by
 * {@link CelestialBody}.
 *
 * @category Solar system and fleet
 */
export interface BodyHorizon {
  /** How far ahead the elements hold. */
  kind: PropagationHorizonKind;
  /** The kind of trajectory they describe. */
  trajectoryKind: TrajectoryKind;
  /** The last UT these elements hold for; set iff `kind` is `Until`. */
  untilUt: number | null;
}

/**
 * The horizon of a body on a fixed orbit, as in stock KSP: `Unbounded` and
 * `Analytic`. A body whose payload carries no horizon is given this one. Useful
 * as the horizon of a body whose position is always known. Held by
 * {@link CelestialBody}.
 *
 * @category Solar system and fleet
 */
export const ANALYTIC_BODY_HORIZON: BodyHorizon = Object.freeze({
  kind: PropagationHorizonKind.Unbounded,
  trajectoryKind: TrajectoryKind.Analytic,
  untilUt: null,
});

/**
 * A body's atmosphere. Each field is null when the game did not report it.
 * Useful for showing the operator whether a body has air and how deep it is.
 * Held by {@link CelestialBody}; used by the system view.
 *
 * @category Solar system and fleet
 */
export interface BodyAtmosphere {
  /** Atmosphere height, metres. */
  depth: number | null;
  /** Whether the atmosphere is breathable / oxygenated. */
  hasOxygen: boolean | null;
  /** Sea-level pressure, kPa. */
  seaLevelPressure: number | null;
}

/**
 * A body's figures as `Value`s, as the payload carried them, for showing in a
 * readout: they keep their units and their static mark. Each is `null` when
 * the game did not report it. Useful for showing the operator a body's size,
 * mass and gravity in their units. Held by {@link CelestialBody}.
 *
 * @category Solar system and fleet
 */
export interface BodyFigures {
  /** The body's radius. */
  radius: Value<"m"> | null;
  /** The body's mass. */
  mass: Value<"kg"> | null;
  /** Gravity at the surface. */
  surfaceGravity: Value<"g"> | null;
  /** The sidereal rotation period's length, with a retrograde sign dropped. */
  dayLength: Value<"s"> | null;
  /** How deep the atmosphere is, or `null` for a body with none. */
  atmosphereDepth: Value<"m"> | null;
}

/**
 * One body of the solar system, as {@link CelestialFacts} holds it. Numbers
 * here are plain, for drawing and arithmetic: lengths in metres, angles in
 * degrees except the mean anomaly in radians, times in seconds. To show one
 * with its unit, use `figures`. A field is `null` when the game did not report
 * it, and the orbit fields are `null` for the root star. Useful for drawing a
 * body on a solar system diagram and for showing the operator its facts. Held
 * by {@link CelestialFacts}; used by the transfer window planner and the kit's
 * ephemeris figure.
 *
 * @category Solar system and fleet
 */
export interface CelestialBody {
  /** The body's index in the game. */
  index: number;
  /** The body's name. */
  name: string | null;
  /** The name of the body it orbits. */
  referenceBody: string | null;
  /** Whether this is the home world, where the Space Center is; null when the catalogue does not say. */
  isHome?: boolean | null;
  /** Mean radius, metres. */
  radius: number | null;
  /** Sphere-of-influence radius, metres. */
  soi: number | null;
  /** Gravitational parameter (G times mass), m³/s². */
  gravParameter: number | null;
  // ── Orbit (null for the root star) ──────────────────────────────────────
  /** Semi-major axis, metres. */
  semiMajorAxis: number | null;
  /** Eccentricity. */
  eccentricity: number | null;
  /** Inclination, degrees. */
  inclination: number | null;
  /** Longitude of the ascending node, degrees. */
  lan: number | null;
  /** Argument of periapsis, degrees. */
  argumentOfPeriapsis: number | null;
  /** Mean anomaly at `epoch`, radians. */
  meanAnomalyAtEpoch: number | null;
  /** The UT the mean anomaly is for. */
  epoch: number | null;
  /**
   * The gravitational parameter this body's orbit is a conic about, m³/s²,
   * where the catalogue states one: the parent's and the body's own together.
   * Absent otherwise. Read it through {@link orbitGravParameterOf}.
   */
  orbitGravParameter?: number;
  /** How far these elements may be carried forward; see {@link BodyHorizon}. */
  horizon: BodyHorizon;
  /**
   * Whether this body's position at any instant is exact: `true` while its
   * horizon is `Unbounded` and `Analytic`, and for the root star. In an n-body
   * game it is `false`, and a figure computed from the body is as old as the
   * catalogue it came from.
   */
  deterministic: boolean;
  /** Orbital period, seconds, computed from the semi-major axis and the orbit's gravitational parameter, as {@link orbitGravParameterOf} gives it. */
  period: number | null;
  /**
   * The shortest orbital period, seconds, among the orbits this body's place
   * relative to its parent moves with: its own, those of the bodies orbiting
   * it, and those of the other bodies orbiting its parent. Where bodies move
   * under one another's pull, each wobbles about the centre of mass of its
   * satellites with their periods, and so does the body it is placed against.
   * Absent where the catalogue was not derived from a body list; null when no
   * orbit in the system has a period.
   */
  systemPeriod?: number | null;
  /** Mass, kilograms. */
  mass: number | null;
  /** Surface gravity, in g. */
  geeASL: number | null;
  /** Escape velocity at the surface, m/s, computed from the gravitational parameter and radius. */
  escapeVelocity: number | null;
  /** Hill-sphere radius, metres; `null` for the root star. */
  hillSphere: number | null;
  // ── Almanac (on the wire) ───────────────────────────────────────────────
  /** Time for one rotation, seconds. */
  rotationPeriod: number | null;
  /**
   * The body's rotation angle at UT 0, degrees. With `rotationPeriod` it
   * places a point on the surface in the frame the orbit is measured in.
   */
  initialRotation: number | null;
  /** Whether the body always shows the same face to its parent. */
  tidallyLocked: boolean | null;
  /** Whether the body rotates: its rotation period is finite and not zero. */
  rotates: boolean | null;
  /** Whether the body has an ocean. */
  hasOcean: boolean | null;
  /** The game's description of the body. */
  description: string | null;
  /** Atmosphere descriptor; null when the body is airless. */
  atmosphere: BodyAtmosphere | null;
  // ── Atmosphere convenience mirrors (kept for existing consumers) ────────
  /** Whether the body has an atmosphere. */
  hasAtmosphere: boolean | null;
  /** How high the atmosphere reaches, metres; the same as `atmosphere.depth`. */
  maxAtmosphere: number | null;
  /** Whether the atmosphere has oxygen; the same as `atmosphere.hasOxygen`. */
  hasOxygen: boolean | null;
  /** The body's figures with their units, for showing; see {@link BodyFigures}. */
  figures: BodyFigures;
}

/**
 * Every body in the solar system as the latest `trackingStation.bodies` describes it,
 * computed once per frame. Read it with `useProcessor(CELESTIAL_FACTS)`. Useful
 * for looking up a body by index or name. Used by the system view and the
 * transfer window planner.
 *
 * @category Solar system and fleet
 */
export interface CelestialFacts {
  /** Every body, in the order `trackingStation.bodies` lists them. */
  bodies: CelestialBody[];
  /** Each body's name by its index. */
  // Plain records, not Maps: the processor compares results structurally, and a Map would differ every frame.
  nameByIndex: Record<number, string>;
  /** Each body's index by its name. */
  indexByName: Record<string, number>;
}

/**
 * The one place a body's wire quantities lose their units.
 *
 * `CelestialBody` is the system diagram's model, and the diagram is arithmetic:
 * semi-major axes get scaled to plot coordinates, radii to pixel radii, and the
 * results go into SVG attributes. It is also where a body's numbers are
 * validated, since a body that has not fully resynced yet arrives with holes in
 * it, and `null` is what the readouts already understand.
 */
function numOrNull(
  x: number | { magnitude: number } | null | undefined,
): number | null {
  const n = typeof x === "object" && x !== null ? x.magnitude : x;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** The delivered value itself where it is one, so its stamp survives, or a fresh one around a bare magnitude. */
function figureOrNull<Unit extends string>(
  x: Value<Unit> | number | null | undefined,
  unit: Unit,
): Value<Unit> | null {
  if (isValue(x)) return x.isFinite() ? x : null;
  return typeof x === "number" && Number.isFinite(x)
    ? dynamicValue(unit, x)
    : null;
}

/** A figure's size with its sign dropped, still static where the figure was: the sign is a direction, not part of the fact. */
function lengthOf<Unit extends string>(
  figure: Value<Unit> | null,
): Value<Unit> | null {
  if (figure === null) return null;
  return figure.static ? asStatic(figure.abs()) : figure.abs();
}

function boolOrNull(x: boolean | null | undefined): boolean | null {
  return typeof x === "boolean" ? x : null;
}

/**
 * The gravitational parameter a body's orbit is read with, m³/s²: the one its
 * orbit states, and otherwise its parent's. `null` when neither is known. Use
 * it wherever a body is moved along its own orbit; a body's own gravity, and its
 * parent's pull on anything else, are each body's `gravParameter`. Used by the
 * body poses and the transfer window planner.
 *
 * @category Solar system and fleet
 */
export function orbitGravParameterOf(
  body: CelestialBody,
  parent: CelestialBody | null | undefined,
): number | null {
  return body.orbitGravParameter ?? parent?.gravParameter ?? null;
}

/**
 * The horizon this body's elements carry, or the analytic reading when the
 * payload carries none; see {@link ANALYTIC_BODY_HORIZON} for why absence reads
 * that way and `Unspecified` does not.
 */
function mapHorizon(wire: BodyEntry["horizon"] | undefined): BodyHorizon {
  if (wire === undefined || wire === null) return ANALYTIC_BODY_HORIZON;
  return {
    kind: wire.kind,
    trajectoryKind: wire.trajectoryKind,
    untilUt: numOrNull(wire.untilUt),
  };
}

/** Whether every element the wire delivered for this orbit carries the deterministic stamp. */
function orbitIsDeterministic(orbit: NonNullable<BodyEntry["orbit"]>): boolean {
  const elements = Object.values(orbit).filter(isValue);
  return elements.length > 0 && elements.every(isDeterministicValue);
}

function mapBody(
  entry: BodyEntry,
  byIndex: Map<number, BodyEntry>,
): CelestialBody {
  const parentEntry =
    entry.parentIndex != null ? byIndex.get(entry.parentIndex) : undefined;
  const referenceBody = parentEntry?.name ?? null;
  const parentGravParameter = numOrNull(parentEntry?.gravParameter);

  const radius = numOrNull(entry.radius);
  const gravParameter = numOrNull(entry.gravParameter);

  const orbit = entry.orbit ?? null;
  const semiMajorAxis = orbit ? numOrNull(orbit.sma) : null;
  const eccentricity = orbit ? numOrNull(orbit.ecc) : null;
  const inclination = orbit ? numOrNull(orbit.inc) : null;
  const lan = orbit ? numOrNull(orbit.lan) : null;
  const argumentOfPeriapsis = orbit ? numOrNull(orbit.argPe) : null;
  const meanAnomalyAtEpoch = orbit ? numOrNull(orbit.meanAnomalyAtEpoch) : null;
  const epoch = orbit ? numOrNull(orbit.epoch) : null;

  const rawAtmosphere = entry.atmosphere ?? null;
  const atmosphere: BodyAtmosphere | null = rawAtmosphere
    ? {
        depth: numOrNull(rawAtmosphere.depth),
        hasOxygen: boolOrNull(rawAtmosphere.hasOxygen),
        seaLevelPressure: numOrNull(rawAtmosphere.seaLevelPressure),
      }
    : null;

  const ownOrbitParameter = orbit ? numOrNull(orbit.orbitGravParameter) : null;

  const rotationPeriod = numOrNull(entry.rotationPeriod);

  return {
    index: entry.index,
    name: entry.name ?? null,
    referenceBody,
    radius,
    soi: numOrNull(entry.sphereOfInfluence),
    gravParameter,
    semiMajorAxis,
    eccentricity,
    inclination,
    lan,
    argumentOfPeriapsis,
    meanAnomalyAtEpoch,
    epoch,
    ...(ownOrbitParameter === null
      ? {}
      : { orbitGravParameter: ownOrbitParameter }),
    horizon: mapHorizon(entry.horizon),
    deterministic: orbit === null || orbitIsDeterministic(orbit),
    period: derivePeriod(
      semiMajorAxis,
      ownOrbitParameter ?? parentGravParameter,
    ),
    mass: numOrNull(entry.mass),
    geeASL: numOrNull(entry.surfaceGravity),
    escapeVelocity: deriveEscapeVelocity(gravParameter, radius),
    hillSphere: numOrNull(entry.hillSphere),
    rotationPeriod,
    initialRotation: numOrNull(entry.initialRotation),
    isHome: boolOrNull(entry.isHome),
    tidallyLocked: boolOrNull(entry.tidallyLocked),
    rotates:
      rotationPeriod === null
        ? null
        : Number.isFinite(rotationPeriod) && rotationPeriod !== 0,
    hasOcean: boolOrNull(entry.hasOcean),
    description: entry.description ?? null,
    atmosphere,
    hasAtmosphere: atmosphere !== null,
    maxAtmosphere: atmosphere?.depth ?? null,
    hasOxygen: atmosphere?.hasOxygen ?? null,
    figures: {
      radius: figureOrNull(entry.radius, "m"),
      mass: figureOrNull(entry.mass, "kg"),
      surfaceGravity: figureOrNull(entry.surfaceGravity, "g"),
      dayLength: lengthOf(figureOrNull(entry.rotationPeriod, "s")),
      atmosphereDepth: figureOrNull(rawAtmosphere?.depth, "m"),
    },
  };
}

/** The shortest period among `body`'s own orbit, its satellites' and its parent's satellites', or null when none has one. */
function shortestSystemPeriod(
  body: CelestialBody,
  all: readonly CelestialBody[],
): number | null {
  let shortest: number | null = null;
  for (const other of all) {
    const takesPart =
      other.index === body.index ||
      (body.name !== null && other.referenceBody === body.name) ||
      (body.referenceBody !== null &&
        other.referenceBody === body.referenceBody);
    if (!takesPart || other.period === null || !(other.period > 0)) continue;
    if (shortest === null || other.period < shortest) shortest = other.period;
  }
  return shortest;
}

/** Nothing known yet. One frozen instance, so an empty catalogue is equal to itself. */
const NOTHING_KNOWN: CelestialFacts = {
  bodies: [],
  nameByIndex: {},
  indexByName: {},
};

/**
 * Returns {@link CelestialFacts} from a `trackingStation.bodies` payload's `bodies`. The
 * same computation {@link CELESTIAL_FACTS} runs each frame, for use without a
 * running telemetry stream, such as in a test. Where a body is at an instant is
 * a different question, answered by `systemPosesFrom`. Useful for checking the
 * bodies the operator would see without a game running. Used by the built-in
 * reckoners.
 *
 * @category Solar system and fleet
 */
export function deriveCelestialFacts(
  wire: readonly BodyEntry[] | undefined,
): CelestialFacts {
  if (!wire || wire.length === 0) return NOTHING_KNOWN;
  const byIndex = new Map<number, BodyEntry>();
  for (const b of wire) byIndex.set(b.index, b);
  const mapped = wire.map((b) => mapBody(b, byIndex));
  const bodies = mapped.map((body) => ({
    ...body,
    systemPeriod: shortestSystemPeriod(body, mapped),
  }));
  const nameByIndex: Record<number, string> = {};
  const indexByName: Record<string, number> = {};
  for (const body of bodies) {
    if (body.name === null) continue;
    nameByIndex[body.index] = body.name;
    indexByName[body.name] = body.index;
  }
  return { bodies, nameByIndex, indexByName };
}

/**
 * The processor that computes {@link CelestialFacts} once per frame. Read it
 * with `useProcessor(CELESTIAL_FACTS)`, or list it in a contribution's `deps`.
 * Do not register a processor with the same id. Useful for showing the operator
 * facts about the bodies of the solar system. Used by the orbit view widget,
 * the transfer window planner and the system view.
 *
 * @category Solar system and fleet
 */
export const CELESTIAL_FACTS = CORE_UPLINK_CLIENT.registerProcessor({
  id: "celestial-facts",
  // A READING rather than the bare payload, so the derivation can tell a
  // catalogue that has arrived from one that has not. A body catalogue is a
  // FACT: it changes when the game changes, and nothing changes it down a link
  // that is not delivering, so a held one is still the catalogue and is used
  // as-is. `pending` and `absent` both mean there is nothing to enrich.
  deps: [{ reading: "trackingStation.bodies" }] as const,
  compute: ([reading]): CelestialFacts => {
    const known =
      reading.state === "observed" || reading.state === "held"
        ? reading.value
        : undefined;
    return deriveCelestialFacts(known?.bodies);
  },
});

/**
 * Returns the body with this index, or `null` when the catalogue has none.
 * Useful for naming or measuring the body a Topic refers to by index. Used by
 * the transfer window planner and the landing status.
 *
 * @category Solar system and fleet
 */
export function bodyAtIndex(
  facts: CelestialFacts | undefined,
  index: number | null | undefined,
): CelestialBody | null {
  if (!facts || index == null) return null;
  return facts.bodies.find((b) => b.index === index) ?? null;
}

/**
 * Returns the body with this name, or `null` when the catalogue has none.
 * Useful for finding the body a vessel orbits from its name. Used by the map
 * view's telemetry.
 *
 * @category Solar system and fleet
 */
export function bodyNamed(
  facts: CelestialFacts | undefined,
  name: string | null | undefined,
): CelestialBody | null {
  if (!facts || !name) return null;
  return facts.bodies.find((b) => b.name === name) ?? null;
}

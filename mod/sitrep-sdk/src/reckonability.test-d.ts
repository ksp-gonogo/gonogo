// Type-level tests for the contract's reckonability declarations.
//
// Enforced by `tsc` via `tsconfig.test-d.json`, same as `units.test-d.ts` and
// for the same reason: vitest 4's `expectTypeOf` is unreliable in this
// workspace, so a direct compiler pass is the gate. Runtime behaviour lives in
// `reckonability.test.ts`, the generated TEXT in
// `generated-reckonability.test.ts`.
//
// Two things are being held. The basis vocabulary exists TWICE on purpose, once
// in C# (`ReckoningBases`, the machine-readable catalogue codegen emits) and
// once hand-written in `reading.ts` (`ReckoningBasis`, which carries the prose
// saying what each model assumes and where it stops being true, and which is
// the most-read documentation in that file). Redefining one as an alias of the
// other loses that prose; a type-level equality is the cheapest thing that fails
// when the two sets drift. And the field unions have to be real keys of the real
// payloads, because `ReckonableReading<Payload, ReckonableKey>` constrains `ReckonableKey extends keyof Payload`: a
// stale generated field name must be a compile error at the wiring point rather
// than a `Pick` that silently yields `{}`.

import type { GeneratedReckoningBasis } from "./__generated__/reckonability";
import type { ReckoningBasis } from "./reading";
import type { ReckonableFields, ReckonableTopic } from "./reckonability";
import type { TopicId, TopicPayload } from "./topics";

type Equal<Left, Right> =
  (<Probe>() => Probe extends Left ? 1 : 2) extends <
    Probe,
  >() => Probe extends Right ? 1 : 2
    ? true
    : false;
type Expect<Condition extends true> = Condition;

// The hand-written union and the generated catalogue name the same models.
type _BasisSetsAgree = Expect<Equal<ReckoningBasis, GeneratedReckoningBasis>>;

// Every declared Topic is a real Topic, so `useTelemetry`'s conditional arm can never fire on a name the topic map has never heard of.
type _ReckonableTopicsAreTopics = Expect<
  Equal<Extract<ReckonableTopic, TopicId>, ReckonableTopic>
>;

// The per-Topic field unions, spelled out rather than derived, so adding a mark is a deliberate edit here as well as in the contract.
type _TargetFields = Expect<
  Equal<
    ReckonableFields<"vessel.target">,
    | "relativePosition"
    | "relativeVelocity"
    | "orbitRelativePosition"
    | "orbitRelativeVelocity"
  >
>;
type _DockFields = Expect<
  Equal<
    ReckonableFields<"vessel.dock">,
    "distance" | "forwardDot" | "relativePosition" | "relativeVelocity"
  >
>;
type _FlightFields = Expect<
  Equal<
    ReckonableFields<"vessel.flight">,
    | "latitude"
    | "longitude"
    | "altitudeAsl"
    | "verticalSpeed"
    | "surfaceSpeed"
    | "orbitalSpeed"
    | "gForce"
    | "dynamicPressureKPa"
    | "mach"
    | "atmDensity"
    | "atmosphericTemperature"
  >
>;
type _PropulsionFields = Expect<
  Equal<
    ReckonableFields<"vessel.propulsion">,
    "totalMass" | "dryMass" | "currentThrust" | "availableThrust" | "massFlow"
  >
>;
type _ResourceFields = Expect<
  Equal<ReckonableFields<"vessel.resources">, "resources">
>;
type _DvSummaryFields = Expect<
  Equal<
    ReckonableFields<"dv.summary">,
    "stageCount" | "totalDvVac" | "totalDvActual"
  >
>;
type _OrbitTruthFields = Expect<
  Equal<ReckonableFields<"vessel.orbit.truth">, "position" | "velocity">
>;

/*
 * A coast moves the phase, a burn moves every element, and a coast across a
 * sphere-of-influence change moves the body and its gravitational parameter
 * with them, so the union is every element any of those models moves. The patch
 * chain is not among them: nothing changes what KSP has already solved.
 */
type _OrbitFields = Expect<
  Equal<
    ReckonableFields<"vessel.orbit">,
    | "referenceBodyIndex"
    | "sma"
    | "ecc"
    | "inc"
    | "lan"
    | "argPe"
    | "meanAnomalyAtEpoch"
    | "epoch"
    | "timeToAp"
    | "timeToPe"
    | "mu"
  >
>;

// An unmarked Topic answers `never`, which is what makes the conditional in `useTelemetry` safe to write over every `TopicId`.
//
// This one is principled rather than merely unmarked
// today: it is a CATALOGUE, not a reading of anything, so there is nothing for a
// model to move. The tree changes once a session and is permanently stale, and
// a hold-last is the right reading of it, which is why the input-horizon rule
// says an unmodelled input "makes no claim about how far it reaches".
type _UnmarkedIsNever = Expect<
  Equal<ReckonableFields<"trackingStation.bodies">, never>
>;

// Each declared field is a real key of its real payload. This is the assertion
// that turns a codegen typo into a compile error rather than an empty `Pick`.
type KeysHold<Topic extends ReckonableTopic> = Equal<
  Extract<ReckonableFields<Topic>, keyof TopicPayload<Topic>>,
  ReckonableFields<Topic>
>;
type _TargetKeys = Expect<KeysHold<"vessel.target">>;
type _DockKeys = Expect<KeysHold<"vessel.dock">>;
type _FlightKeys = Expect<KeysHold<"vessel.flight">>;
type _OrbitTruthKeys = Expect<KeysHold<"vessel.orbit.truth">>;

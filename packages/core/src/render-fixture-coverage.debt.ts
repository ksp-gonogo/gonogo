/**
 * The two lists behind `render-fixture-coverage.test.ts`.
 *
 * <p>Every entry is one `<widget dir>#<field>` pair the scan found: a payload
 * field name the widget's own source dereferences, belonging to a topic its
 * fixtures emit, that no fixture in its `__fixtures__` dir ever carries with a
 * non-null value. Which of the two lists it goes in is the whole judgement, and
 * it is a judgement about the match, not about the widget.</p>
 *
 * <p><b>{@link COINCIDENTAL}</b> is for a match that was never a payload read:
 * a plot coordinate called `x`, a canvas call `ctx.arc`, a local spec's own
 * `id`, the `Reading` discriminant `state`. The scan compares names, so these
 * are the price of that approximation and they are not debt anybody can pay.
 * Unconstrained: add and remove by reviewed edit, with the line that earned it
 * quoted in a comment.</p>
 *
 * <p><b>{@link RENDER_GAP}</b> is the real thing: the widget reads the field and
 * no fixture shows it, so the branch that renders it has never been looked at.
 * SHRINK-ONLY, graded against a base revision by the gate's second test. The way
 * off the list is to feed the field in a fixture and look at what it draws.</p>
 */

/**
 * Matches that are not payload reads, so no fixture could ever answer them.
 *
 * Each is quoted with the code that earned it, because the only thing worth
 * checking about one of these in a year is whether that line still says what
 * the comment claims.
 */
export const COINCIDENTAL: readonly string[] = [
  // `Math.max(run.startUt, fromUt)` and `run.outcome?.ut ?? run.endUt`, the live run's own span, not a Topic's
  "packages/components/src/LandingStatus#startUt",
  "packages/components/src/LandingStatus#endUt",
  // `outcome.bodyIndex !== bodyIndex`, the body a live run's outcome comes down on, not a Topic's `bodyIndex`
  "packages/components/src/LandingStatus#bodyIndex",
  // `heat.temperature` and `heat.share`, a part's heat against its limit as the widget works it out, not payload fields
  "packages/components/src/LandingStatus#temperature",
  "packages/components/src/LandingStatus#share",
  // `prediction?.bounds?.hi`, how far a carried altitude may be out, not a part's box in `vessel.parts`
  "packages/components/src/LandingStatus#bounds",
  // `layer.description?.split(URGENCY_JOIN)[0]`, a plotted line's words for a screen reader, not a payload field
  "packages/components/src/LandingStatus#description",
  /*
   * `payload.kind === "button"` in the widget's `useActionInput` handler: a
   * SERIAL INPUT discriminant, not a telemetry field. It had no payload field
   * to collide with until `BodyEntry.horizon` landed, which gave `trackingStation.bodies`
   * a nested `kind` and made the name a match. ResourceOps reads no body at all;
   * the topic reaches its fixtures through the shared stream.
   */
  "packages/components/src/ResourceOps#kind",
  /*
   * `payload.kind === "button"` in the widget's `useActionInput` handlers: the
   * same serial input discriminant as ResourceOps, which collides with
   * `vessel.identity`'s `kind` now that the widget reads that topic.
   */
  /*
   * `timeToAp: solve?.timeToAp ?? undefined,` and its `timeToPe` twin in the
   * Maneuver step's editor: the orbital solve of the orbit the prediction has
   * at the step, not a read of `vessel.orbit`'s own fields of the same names.
   */
  "packages/components/src/FlightPlan#timeToAp",
  "packages/components/src/FlightPlan#timeToPe",
  // `...predicted.orbit,`, the prediction's own result, not a Topic's `orbit`
  "packages/components/src/FlightPlan#orbit",
  // `typeof step.inputs.nodes === "string"`, the ids of the nodes a plan step has placed, not `career.status`'s tech `nodes`
  "packages/components/src/FlightPlan#nodes",
  // `spec.id`, the local facility spec used as a React key
  "packages/components/src/SpaceCenterStatus#id",
  // `const { shape } = getWidgetShape(w, h);`, the tile's landscape or portrait shape, not `vessel.parts`' part `shape`
  "packages/components/src/PowerSystems#shape",
  /*
   * React keys on local rows, which collide with the `key` of
   * `career.status.objectivesSettled`: `<Fragment key={figure.key}>`,
   * `key={e.key}` on a tech-graph edge and `<li key={result.key}>`.
   */
  "packages/components/src/LaunchDirector#key",
  /*
   * `useRef(...).current` in useLaunchCommands and the action registry, the React ref
   * slot; `<StageNumber>Stage {s.stage}</StageNumber>` in CraftStages, a stage-stack
   * entry's own number off the craft's topology, not `StageDeltaVEntry.stage`; and
   * `max` from the `Math.max` clamp in flightFigures.
   */
  "packages/components/src/LaunchDirector#current",
  "packages/components/src/LaunchDirector#stage",
  "packages/components/src/LaunchDirector#max",
  "packages/components/src/ResearchAndDevelopment#key",
  // `filter.active ? matches : null`, whether the search box holds anything, not a payload field
  "packages/components/src/ResearchAndDevelopment#active",
  "packages/components/src/ScienceData#key",
  // `reading.state`
  "packages/components/src/SpaceCenterStatus#state",
  "packages/components/src/LaunchDirector#state",
  // `flight.missionTime`, the useFlightState hook's own result, not a payload field
  "packages/components/src/LaunchDirector#missionTime",
  "packages/components/src/Navball#state",
  "packages/components/src/PowerSystems#state",
  "packages/components/src/ScienceData#state",
  "packages/components/src/AdministrationBuilding#state",
  /*
   * `reading.state` here too, but ResearchAndDevelopment also reads a tech node's own
   * `e.state` in `parseTechNodes`, so the discriminant is not the whole answer.
   * It stays a coincidence for a different reason: the `state` the scan matched
   * belongs to `CareerContract`, which ResearchAndDevelopment never reads, and
   * `CareerTechNode` declares `unlocked` and no `state` at all. No fixture of
   * `career.status` can carry the field this widget is looking for.
   */
  "packages/components/src/ResearchAndDevelopment#state",
  /*
   * `body.period` and `body.referenceBody` off `CelestialBody`, the sdk's
   * derived body record (`celestial-facts.ts`: `period` is `2π√(a³/μ_parent)`
   * and `referenceBody` is the parent's resolved NAME). Both share a name with
   * `OrbitPatch`, which TransferWindow never reads: it takes the origin from
   * `orbit.referenceBodyIndex` and everything else from `useCelestialBodies`.
   * The two already render and always have. `period` sets the spacing of the
   * synodic window list ("in 7.3 y", "in 14.6 y") and the transit figures;
   * `referenceBody` is how `parentMu` finds the Sun, without which no row has a
   * Δv at all.
   */
  "packages/components/src/TransferWindow#period",
  "packages/components/src/TransferWindow#referenceBody",
  /*
   * Flight Plan locals that share a name with a career.status field now that its
   * fixture emits that Topic: `all.filter((k) => !k.group)` is the step kinds
   * list and `e.category` is a plan figure's tab. Neither dereferences a payload.
   */
  "packages/components/src/FlightPlan#all",
  "packages/components/src/FlightPlan#category",
];

/**
 * Read by the widget, carried by no fixture: nobody has seen these render.
 *
 * Shrink-only. Adding one is not a way to record a known gap, it is the gate
 * refusing a new one: feed the field in a fixture instead.
 */
export const RENDER_GAP: readonly string[] = [
  "packages/components/src/Objectives#description",
];

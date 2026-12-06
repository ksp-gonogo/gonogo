import type { TopicPayload } from "../topics";
import type { PredictedTopic } from "./prediction-adapter/table";

/**
 * The Topics that can never carry a forward model, such as `time.warp` and
 * `vessel.crew`. Useful for telling the operator's screen that a reading of one
 * is always the last observed value and is never advanced. Used by
 * `useTelemetry` to narrow its return type: a read of one is typed
 * `UnmodelledReading`, which has no `reckoning: "available"` member, so a caller
 * cannot write a branch for a reckoning that cannot occur.
 *
 * A Topic missing from this list is not classified by it: absence means no model
 * has been written yet. Add a Topic only when no model could ever exist for it,
 * and say why in the comment beside the entry. A Topic that is both listed here
 * and marked reckonable in the contract is a contradiction, and
 * `never-reckonable.test.ts` fails on it.
 */
export const NEVER_RECKONABLE = [
  /*
   * **Two different reasons live in this one list, and they are kept in separate
   * named groups because they want opposite responses later.** "No model can
   * exist" is permanent and closed. "A model could exist and we are not paying for
   * it every frame" is an engineering decision and an invitation: make the model
   * cheaper and it moves out. Conflating them would lose that difference, and the
   * second group would rot into looking like the first.
   *
   * Why declaring this is sound when declaring the positive is not
   *
   * A static "this IS propagatable" is a lie waiting to happen at topic level: an
   * orbit is propagatable except during a burn or past an unmodelled SOI change,
   * so whether a model can answer is a fact about the current moment and no
   * attribute can express it. A reading's `reckoning` is therefore still decided
   * per frame, by whether a model is on offer.
   *
   * What the contract can declare is the other half of that
   * sentence: `[SitrepReckonable]` marks one value with the model that carries it
   * and the published inputs that model needs, which is a statement about the wire
   * rather than about any frame. The two answer different questions and neither
   * replaces the other: the mark says a consumer holding only the stream could
   * advance this value, and the per-frame `reckoning` says whether anything
   * actually did. A marked value that cannot be answered this frame says so, and
   * names the input that stopped it (`ReckoningDecline`).
   *
   * The negative is the other way round. "This can never be reckoned" is a
   * permanent fact about the quantity: an attitude has no model and never will, an
   * accident report is immutable, a discrete state the vessel changes on its own
   * has nothing to model. Declaring that costs nothing in honesty and buys a
   * caller the knowledge that a branch they might write can never be taken.
   *
   * Command-echo topics belong here too, which is a consistency check rather than
   * a special case: a commanded state is not a forward model of anything and
   * belongs on its own channel, composed beside a reading rather than inside it,
   * so as far as `Reading` is concerned `vessel.control` has no model.
   *
   * Why a list here rather than a registry, and why it cannot rot
   *
   * A list that merely records the default has no source construct to scan for,
   * so it rots without ever failing. This one is not that, because **it has the
   * compiler as a consumer**: a wrong entry surfaces the moment someone writes a
   * `reckoning.status === "available"` branch that then refuses to compile.
   *
   * A list nothing reads rots. A list the type checker reads cannot.
   *
   * What is not checked, deliberately, is the other direction. Nothing asserts
   * that every Topic appears here or is deliberately absent, and a total
   * classification would be the wrong guarantee to want: absence means "no model
   * has been written yet", which is the honest default and the state most topics
   * are permanently in. `never-reckonable.test.ts` therefore checks only that
   * every entry names a real Topic, that no entry also has a registered model,
   * that there are no duplicates, and that the runtime predicate agrees with the
   * list. Do not read "classified" into it: a topic missing from this list is not
   * an omission to be caught.
   *
   * The list still earns its place beside the positive declaration, because the
   * two do not partition anything between them: most Topics are in neither, which
   * is the honest default of "no model has been written yet". What the list adds
   * is the permanent negative, and it is the only one of the three states the
   * compiler can act on by dropping members. A topic in both is a contradiction,
   * and `never-reckonable.test.ts` fails on it.
   */
  // ── Unmodellable: no model can exist, permanently ──────────────────────────

  // -- Command echo. Not a forward model at all: a commanded state belongs
  // beside a reading rather than inside it, and folding it in would put two
  // clocks in one type. `vessel.control` is partly echo and partly the inputs a
  // run steers with, so it is listed by field in `NEVER_RECKONABLE_FIELDS`.
  "time.warp",
  "robotics.servos",

  // -- Immutable records of something that already happened. Nothing left to
  // model, and advancing them would be inventing history.
  "crash.lastCrash",
  "recovery.lastSummary",
  "flight.started",
  "flight.ended",
  "flight.vesselChanged",

  // -- Configuration and catalogues. They change when the GAME changes, never
  // continuously, so a model has no dimension to move them along.
  //
  // `trackingStation.bodies` belongs here, and the channel is the only thing that does:
  // it never moves, so a reckoner would have to hand it a NEW set of elements
  // each frame, and nothing does or should. Where a body IS at an instant is a
  // different question, answered by `SYSTEM_POSES` on top of the channel the way
  // `vessel.orbit`'s solve is on its own: evaluating the catalogue's elements at
  // an instant reads a published fact rather than advancing a payload, and the
  // pose it returns carries the currency (exact, modelled, held, withdrawn) the
  // bare numbers cannot.
  "trackingStation.bodies",
  "time.calendar",
  "game.dlc",
  "spaceCenter.launchSites",
  "spaceCenter.partsAvailable",
  "robotics.available",

  // -- Identity, roster and crew. A name does not propagate, and a crew list
  // changes by event rather than continuously.
  "vessel.identity",
  "vessel.crew",
  "commandCentre.roster",
  "commandCentre.unreachable",
  "spaceCenter.crewRoster",
  "spaceCenter.astronautComplex",

  // -- Scene and mode: discrete states the game switches, never quantities.
  "spaceCenter.scene",
  "vessel.physics.mode",
  "career.mode",
  "ksp.revertAvailability",
  "flight.current",

  // -- A vessel's parts change by event (a decoupler, a dock), so between
  // events they are exact. They stay listed until the prediction field table
  // has rows for them, because a Topic the table does not cover has no
  // producer for the reckoning its type would promise.
  "vessel.parts",

  // -- Ground-side bookkeeping about our own commands and links, which is observed or it is nothing.
  "comms.control",
  "comms.connectivity",

  // -- The route home. A path changes DISCRETELY: a relay drops below the
  // horizon and the chain re-solves to a different set of hops, so there is no
  // dimension to advance it along. All three declarable bases
  // (kepler-propagation, linear-dead-reckoning, rate-integration) move a
  // continuous quantity, and none of them can produce a topology. Declaring it
  // says the route shown is the route AS OBSERVED and stops a later author
  // extrapolating one. The per-hop DISTANCES are continuous and could be
  // modelled; the chain they belong to cannot, and it is the chain this topic
  // carries.
  "comms.path",

  // -- Science records and archives: a catalogue of what has been collected,
  // advanced by an event rather than by a rate. `science.lab` is deliberately
  // NOT here: stored science against a science rate is a real class-B pairing.
  "science.archive",
  "science.experiments",
  "science.experimentBreakdown",
  "science.instruments",
  "science.sensors",

  // ── Too expensive to model every frame ─────────────────────────────────────
  //
  // A model COULD exist for these and we have decided not to pay for it on the
  // frame path. This is the answer to cost, and it is a better one than making
  // the reckoning lazy: it is a declared, reviewable decision sitting beside
  // every other classification rather than a mechanism hidden in the type that
  // nobody reads. An Uplink that cannot pay declares its topic here and says
  // why, and making the model cheaper is what moves it back out.
  //
  // Deliberately EMPTY. Provider-supplied compute on the frame path is what this
  // whole pipeline already is (a mapper runs every tick, a published processor and a
  // processor every frame), so a reckoning is not special and nothing here has
  // earned an exemption yet. An entry needs evidence of a real per-frame cost,
  // named in its comment.
] as const satisfies readonly string[];

/**
 * The fields of a Topic that can never be predicted although the rest of it
 * can, such as the commanded state of `vessel.control` (SAS, gear) beside its
 * throttle and steering inputs. Useful for telling the operator's screen that a
 * field is always the last observed value. A Topic with some of its fields
 * here reads through `useTelemetry` as a `TopicReading`, with these fields
 * standing as observed inside `reckoning.value`; only a Topic whose every field
 * is unmodellable narrows to `UnmodelledReading`.
 *
 * Each field named here must be a field the prediction field table gives no
 * column, and a field the table answers cannot be listed; `never-reckonable.test.ts`
 * fails on either.
 */
export const NEVER_RECKONABLE_FIELDS = {
  "vessel.control": [
    "sas",
    "sasAvailable",
    "sasUnavailableReason",
    "sasMode",
    "speedMode",
    "sasModesAvailable",
    "rcs",
    "gear",
    "brakes",
    "lights",
    "abort",
    "precisionControl",
    "flyByWire",
  ],
} as const satisfies {
  readonly [Topic in PredictedTopic]?: readonly (keyof NonNullable<
    TopicPayload<Topic>
  >)[];
};

/**
 * A Topic declared unmodellable: the union of the names in
 * `NEVER_RECKONABLE`. Useful for typing a reading that is always the last
 * observed value. Used by `useTelemetry` to choose the reading type it returns.
 */
export type NeverReckonable = (typeof NEVER_RECKONABLE)[number];

const declared: ReadonlySet<string> = new Set(NEVER_RECKONABLE);

/**
 * Whether `topic` is declared unmodellable, the runtime counterpart of the
 * `NeverReckonable` type.
 */
export function isNeverReckonable(topic: string): boolean {
  return declared.has(topic);
}

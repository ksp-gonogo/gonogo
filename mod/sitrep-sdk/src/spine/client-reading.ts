import type {
  ModelledField,
  ReadingFrom,
  ReckonableReading,
  ReckonerFor,
  ReckoningDecline,
  TopicModel,
  TopicReading,
} from "../reading";
import { topicReading } from "../reading";
import { isValue, value } from "../unit-system/value";
import { VISIBLE_GAP_SECONDS } from "./view-clock";

/**
 * Minting a reading from the timeline.
 *
 * The `Reading` union itself, its reckoning types and every consumer-side accessor
 * live in `@ksp-gonogo/sitrep-sdk`, because an Uplink widget receives one and cannot
 * import this package. Re-exported here so existing imports read the same.
 */
/**
 * Producer-side, and it stays here for a reason worth stating: a reckoner receives a
 * `TimelinePoint`, which is the store's own type. So a third-party Uplink can use a
 * reading completely and cannot yet provide a model for one. That is a real gap in
 * the devkit rather than an accident of where this line sits.
 */

export type {
  BandKind,
  DeclaredTopicReckoning,
  HeldGrade,
  ModelledField,
  Reading,
  ReadingReckoning,
  ReadingState,
  ReckonableReading,
  ReckonedBands,
  ReckonerAnswer,
  ReckonerDefinition,
  ReckonerFor,
  ReckonerFrame,
  Reckoning,
  ReckoningBasis,
  ReckoningDecline,
  ReservedReadingKey,
  TopicCurrency,
  TopicFields,
  TopicModel,
  TopicReading,
  TopicReckoning,
  TopicReckoningAvailable,
  UncertaintyBand,
  UnmodelledReading,
} from "../reading";
export {
  bandIn,
  bandIsWellFormed,
  bandSide,
  fieldReckoning,
  hasAnswered,
  observedAt,
  observedValue,
  readingOf,
  topicReading,
  withoutReckoning,
} from "../reading";

import type { TimelinePoint } from "./client-timeline";
import type { StreamStatusValue } from "./stream-status";

/** The two instants a reading is built for. */
export interface ReadingInstants {
  /** Where the model is asked to reach: the frame's SCET. */
  readonly reckonUt: number;
  /** The received edge the observation was sampled at. */
  readonly receivedUt: number;
}

/** The entry in `modelled` covering the whole payload, if the model claims it. */
function rootCoverage(model: {
  modelled: readonly ModelledField[];
}): ModelledField | undefined {
  return model.modelled.find((field) => field.path === "");
}

/**
 * Refuse a model whose `modelled` names a path its own result does not carry.
 *
 * A field read looks its modelled value up at the path, so a path the result
 * lacks would answer `available` with nothing in it, and an operator would read
 * a band around a value that is not there. The result is where the check is
 * made because a model is built per frame and only its result says what it
 * produced. The test is that the key is present, not that its value is defined:
 * a model may legitimately carry a field it cannot compute as `undefined`.
 */
function assertModelledPathsPresent(
  owner: string,
  modelled: readonly ModelledField[],
  result: unknown,
): void {
  for (const { path } of modelled) {
    if (path === "") continue;
    let current: unknown = result;
    for (const segment of path.split(".")) {
      if (
        current === null ||
        typeof current !== "object" ||
        !(segment in current)
      ) {
        throw new Error(
          `The "${owner}" model claims to move "${path}", but the payload it returned has no "${segment}" there.\n\n` +
            "A model may only name paths its result carries: a field read at the path would answer `available` with no value. " +
            "Return the field, or drop it from `modelled`.",
        );
      }
      current = (current as Record<string, unknown>)[segment];
    }
  }
}

/** Run `model` for `viewUt` and refuse a result that lacks a path the model claims. */
/**
 * The first path a model claims to move whose value in `result` is a number
 * that is not finite, or `undefined` when every one is. A model that divides by
 * nothing or solves an orbit it cannot would otherwise be shown as an answer.
 * Only the claimed paths are looked at: the rest of the payload is the
 * observation carried along.
 */
function nonFiniteModelledPath(
  modelled: readonly ModelledField[],
  result: unknown,
): string | undefined {
  for (const { path } of modelled) {
    let current: unknown = result;
    for (const segment of path === "" ? [] : path.split(".")) {
      current =
        current !== null && typeof current === "object"
          ? Reflect.get(current, segment)
          : undefined;
    }
    if (typeof current === "number" && !Number.isFinite(current)) return path;
    if (isValue(current) && !current.isFinite()) return path;
  }
  return undefined;
}

function reckonedValue<Payload>(
  owner: string,
  model: TopicModel<Payload>,
  viewUt: number,
): Payload {
  const result = model.reckon(viewUt);
  assertModelledPathsPresent(owner, model.modelled, result);
  return result;
}

/**
 * Builds a reading from what the store already knows: the sampled point (or
 * its absence), the status `TimelineStore.sampleStatus` derived for the same
 * frame, and optionally a reckoner to ask for a forward model. Pure. Useful for
 * giving the operator a Topic's value with its age and any modelled figure.
 * Used by the timeline store, the built-in reckoners and the provider's non-hook
 * reads.
 *
 * With no reckoner, one that declines, or one whose coverage does not reach
 * the payload root, the reading is `reckoning: { status: "none" }` whatever
 * its `state`.
 *
 * - `at` names both instants and is required
 * - `unowned` is the mod's verdict that nothing will ever publish this Topic,
 *   and applies only to the empty case
 * - `owner` is which registered owner's model this is, stamped onto the
 *   reckoning. It defaults to `"core"`
 * - `declined` is the caller's answer for a Topic whose contract declares a
 *   value reckonable. It turns the value-bearing `"none"` arms into
 *   `ReckonableReading`'s
 */
export function readingFrom<Payload>(
  point: TimelinePoint<Payload> | undefined,
  status: StreamStatusValue,
  at: ReadingInstants,
  reckoner?: ReckonerFor<Payload>,
  unowned?: boolean,
  declined?: undefined,
  owner?: string,
  from?: ReadingFrom,
): TopicReading<Payload>;
export function readingFrom<Payload>(
  point: TimelinePoint<Payload> | undefined,
  status: StreamStatusValue,
  at: ReadingInstants,
  reckoner: ReckonerFor<Payload> | undefined,
  unowned: boolean,
  declined: ReckoningDecline,
  owner?: string,
  from?: ReadingFrom,
): ReckonableReading<Payload, keyof Payload>;
export function readingFrom<Payload>(
  point: TimelinePoint<Payload> | undefined,
  status: StreamStatusValue,
  at: ReadingInstants,
  reckoner?: ReckonerFor<Payload>,
  unowned = false,
  declined?: ReckoningDecline,
  owner = "core",
  from?: ReadingFrom,
): TopicReading<Payload> | ReckonableReading<Payload, keyof Payload> {
  // Spread into each arm that carries a value, so a live reading has no `from` key at all.
  const supplied = from ? { from } : {};
  /*
   * With no reckoner, one that declines, or one whose coverage does not reach the
   * payload root, the reading is `reckoning: { status: "none" }` whatever its `state`. That is
   * deliberately the default: absence of a model is a real statement ("nothing
   * trustworthy can be said"), so nothing here invents one, and a model that moves
   * one field of forty-seven has not modelled the payload a whole-topic read asks
   * for.
   *
   * `at` names both instants and is required rather than optional: every
   * reckoning is a function of them, and a default would let a caller build a
   * reading whose modelled value silently answered for the wrong moment. The
   * observation itself is `point`, already sampled at the received edge.
   *
   * `unowned` is the mod's verdict that nothing will ever publish this topic. It
   * only ever redirects the empty case, and it needs no guard against the other
   * thing an empty case can mean: `status` is `"resyncing"` both for a cold topic
   * and for one whose points a rewind dropped, but the verdict already tells them
   * apart. A topic that has ever published was necessarily acked when it was
   * subscribed, and an ack settles ownership for the life of the connection, so a
   * mid-resync topic can never be carrying an `unowned` verdict. Earning the
   * verdict positively is `TopicOwnershipTracker`'s job; this function trusts it.
   *
   * `owner` is which registered owner's model this is, stamped onto the reckoning
   * so a caller can tell core's vanilla from an Uplink's without reading the
   * numbers and guessing. It defaults to `"core"` because every model that
   * reaches here without one is core's own: a published processor's label, or a field
   * read borrowing its record's.
   *
   * `declined` is the caller's answer for a topic whose contract declares a value
   * reckonable, and it turns the value-bearing `"none"` arms into
   * `ReckonableReading`'s. It is the caller's rather than this function's because
   * the reason is a fact about the topic (which published inputs the mark named,
   * which of them failed to arrive) and this function has never been told which
   * topic it is building for. Omit it and the reading is exactly what it always
   * was: an undeclared topic has nothing to explain, because nothing promised it a
   * model.
   */
  if (!point || status === "resyncing") {
    return topicReading(
      unowned
        ? { state: "unowned", reckoning: { status: "none" } }
        : { state: "pending", reckoning: { status: "none" } },
    );
  }
  // A tombstone outranks every staleness grade, the same precedence
  // `sampleRawStatus` uses and for the same reason: a confirmed absence is a
  // stronger claim than "may have changed, cannot tell". It also has no
  // observed VALUE to carry, so nothing here could model it anyway.
  if (point.payload === null || status === "absent") {
    return topicReading({
      state: "absent",
      reckoning: { status: "none" },
      atUt: value("ut", point.validAt),
      ...supplied,
    });
  }
  const live = status === "live";
  /*
   * Asked on a LIVE reading too, which is the point of the reckoning axis being
   * separate from the staleness one. A conic solved from the elements on the
   * wire is forward-modelled whether or not the last packet was late, and until
   * the axes split there was no way for the reading to say so: claiming a model
   * meant also claiming we had missed updates. `grade` is `undefined` here, so a
   * reckoner that integrates from the last observation can still decline where
   * `currentAtReckonTime` holds.
   *
   * The model RUNS here, once per reading build, which is once per frame per
   * topic actually read. Eager rather than pulled: provider-supplied compute on
   * the frame path is what this whole pipeline already is, and cost is answered
   * by declaring a topic too expensive rather than by a mechanism in the type.
   * Running it once is also what stops one question asked twice inside a frame
   * giving two answers, which a thunk called at two call sites would.
   */
  const { reckonUt, receivedUt } = at;
  const model = reckoner?.(point, live ? undefined : status, reckonUt);
  const root = model && rootCoverage(model);
  /* Held in an object so that a model whose answer is `undefined` is still told apart from no model at all. */
  const answer =
    model && root
      ? { model, root, value: reckonedValue(owner, model, reckonUt) }
      : undefined;
  const notANumber = answer
    ? nonFiniteModelledPath(answer.model.modelled, answer.value)
    : undefined;
  if (notANumber !== undefined) {
    declined = {
      reason: "model-inapplicable",
      ...(notANumber === "" ? {} : { input: notANumber }),
    };
  }
  const modelled =
    answer && notANumber === undefined
      ? ({
          status: "available",
          value: answer.value,
          atUt: value("ut", reckonUt),
          beyondReceived: reckonUt - receivedUt >= VISIBLE_GAP_SECONDS,
          basis: answer.root.basis,
          modelled: answer.model.modelled,
          owner,
          /*
           * Asked only where the model was actually used, and at the same
           * `reckonUt` it was reckoned for, so a model sharing work between the
           * two can cache on the argument.
           */
          bands: answer.model.bandAt?.(reckonUt),
          ...(answer.model.gaps && answer.model.gaps.length > 0
            ? { gaps: answer.model.gaps }
            : {}),
        } as const)
      : undefined;
  /*
   * The three reckoning arms in the order the type ranks them: a model that
   * answered, a declared model that said why it could not, and the silence of a
   * topic nothing ever promised one for. A caller passing `declined` for a
   * topic whose model DID answer gets the answer, which is the point of the
   * decline being an arm rather than a field sitting beside one.
   */
  const reckoning = modelled ??
    (declined ? ({ status: "declined", declined } as const) : undefined) ?? {
      status: "none" as const,
    };
  if (live) {
    return topicReading({
      state: "observed",
      reckoning,
      value: point.payload,
      atUt: value("ut", point.validAt),
      ...supplied,
    });
  }
  return topicReading({
    state: "held",
    reckoning,
    value: point.payload,
    asOfUt: value("ut", point.validAt),
    grade: status,
    ...supplied,
  });
}

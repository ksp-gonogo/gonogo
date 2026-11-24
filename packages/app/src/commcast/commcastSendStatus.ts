import type { SendStatus, Value } from "@ksp-gonogo/sitrep-sdk";

/** One pair of the contact plan; an absent edge is a window already open at the plan's start or still open at its horizon. */
export interface PlannedContact {
  a: string;
  b: string;
  horizonUt: Value<"ut">;
  /** Why the pair has no reach, as the plan states it; absent when it has reach or says nothing. */
  noReachReason?: string | null;
  windows: readonly {
    openUt?: Value<"ut"> | null;
    closeUt?: Value<"ut"> | null;
  }[];
  /** The stretches the plan cannot say whether the pair is in contact; absent when every moment is known. */
  notKnown?:
    | readonly {
        fromUt?: Value<"ut"> | null;
        toUt?: Value<"ut"> | null;
      }[]
    | null;
}

/**
 * When the plan next opens direct contact between two addresses after `utNow`.
 * Undefined when the plan does not cover the pair, predicts no window before the
 * pair's horizon, or predicts contact at `utNow`: the roster has just said
 * otherwise, and the live link outranks a prediction. Undefined too when a
 * stretch the plan cannot say lies between now and that window, since contact
 * may come back within it.
 */
export function nextContactUt(
  plan: readonly PlannedContact[],
  from: string,
  to: string,
  utNow: Value<"ut">,
): Value<"ut"> | undefined {
  const pair = plan.find(
    (p) => (p.a === from && p.b === to) || (p.a === to && p.b === from),
  );
  if (!pair) return undefined;
  for (const window of pair.windows) {
    const closes = window.closeUt ?? pair.horizonUt;
    if (!closes.greaterThan(utNow)) continue;
    const opens = window.openUt?.greaterThan(utNow) ? window.openUt : undefined;
    return opens && !notKnownBefore(pair, utNow, opens) ? opens : undefined;
  }
  return undefined;
}

/** Whether a stretch the plan cannot say overlaps the time from `from` to `to`. */
function notKnownBefore(
  pair: PlannedContact,
  from: Value<"ut">,
  to: Value<"ut">,
): boolean {
  return (pair.notKnown ?? []).some(
    (span) =>
      (span.fromUt === undefined ||
        span.fromUt === null ||
        span.fromUt.lessThan(to)) &&
      (span.toUt === undefined ||
        span.toUt === null ||
        span.toUt.greaterThan(from)),
  );
}

/**
 * Why the plan has no contact between this vantage and the addressees: the
 * reason of the first pair that has one the app can say. Undefined when no pair
 * has a reason or the plan does not hold the pair.
 */
export function noReachReasonOf(
  plan: readonly PlannedContact[],
  from: string,
  to: readonly string[],
): "unpowered" | undefined {
  for (const id of to) {
    const pair = plan.find(
      (p) => (p.a === from && p.b === id) || (p.a === id && p.b === from),
    );
    if (pair?.noReachReason === "unpowered") return "unpowered";
  }
  return undefined;
}

/**
 * The status for a send to a group, given who in it the roster no longer lists.
 * `backInSeconds` is how long until the plan predicts every one of them back in
 * direct contact with this vantage; a relay can bring one back sooner, so it is
 * the latest the contact returns rather than the earliest. Without it the return
 * is unknown. Either way the words go now and nothing holds them for the return,
 * so they are likely lost; an addressee in contact has no status to show.
 */
export function sendStatusFor(
  unreachable: readonly string[],
  backInSeconds?: Value<"s">,
  noReachReason?: "unpowered",
): SendStatus | undefined {
  if (unreachable.length === 0) return undefined;
  return {
    contact:
      backInSeconds === undefined
        ? noReachReason === undefined
          ? { kind: "none" }
          : { kind: "none", reason: noReachReason }
        : { kind: "back-in", seconds: backInSeconds },
    arrival: "likely-lost",
  };
}

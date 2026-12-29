import type { PathSource } from "@ksp-gonogo/prediction";
import { DROP_TOLERANCE, NOISE_TOLERANCE } from "../shared/orbitDrift";
import { type SearchRules, useHeldSearch } from "../shared/useHeldSearch";
import type { TransferContext, TransferResult } from "./transferPlan";
import { outOfDate, sameTransfer, searchTransfer } from "./transferSearch";

/** How long the search's inputs hold still before the provider is asked, so an edit typed a key at a time makes one search. */
const HOLD_STILL_MS = 400;

/** How soon to ask again when the provider says it is still working. */
const RETRY_MS = 1000;

/** The least real time before asking again when a search ends with no plan, or behind a plan whose orbit has moved. */
const ASK_AGAIN_MS = 5000;

/**
 * Where a transfer search stands: not asked for, waiting on the provider, or
 * ended as {@link TransferResult} says.
 */
export type HeldTransfer =
  | { kind: "idle" }
  | { kind: "waiting" }
  | TransferResult;

const usable = (
  input: TransferContext,
  result: TransferResult,
  now: TransferContext,
): boolean =>
  result.kind === "plan" && !outOfDate(result.plan, input.nowUt, now.nowUt);

const RULES: SearchRules<TransferContext, TransferResult> = {
  holdStillMs: HOLD_STILL_MS,
  same: (held, now) => sameTransfer(held, now, DROP_TOLERANCE),
  usable,
  askAgainIn: ({ input, result, tookMs }, now) => {
    if (result.kind === "refused" && result.stillWorking) return RETRY_MS;
    if (result.kind !== "plan") return ASK_AGAIN_MS;
    if (!usable(input, result, now)) return HOLD_STILL_MS;
    return sameTransfer(input, now, NOISE_TOLERANCE)
      ? null
      : Math.max(ASK_AGAIN_MS, tookMs);
  },
  run: (input, source, last) =>
    searchTransfer(
      input,
      source,
      last ? last.ran.to.nowUt - last.ran.from.nowUt : 0,
    ),
};

/**
 * The transfer search for `ctx` against the propagation provider `source`.
 * A search runs to its end and its answer is held while the craft, its orbit,
 * the target and the periapsis stay close to how they were asked, however
 * `ctx.nowUt` moves; a change to any of them drops the answer at once. While a
 * plan is shown for an orbit that has moved at all, another search runs behind
 * it and its plan replaces the shown one. A plan whose burn is about to pass is
 * dropped and searched again, from as much later as the last search took. With
 * no source the answer stays waiting.
 */
export function useTransferPlan(
  ctx: TransferContext | null,
  source: PathSource | undefined,
): HeldTransfer {
  const held = useHeldSearch(ctx, source, RULES);
  if (!ctx) return { kind: "idle" };
  if (!held) return { kind: "waiting" };
  const { input, result } = held;
  return result.kind === "plan" && !usable(input, result, ctx)
    ? { kind: "waiting" }
    : result;
}

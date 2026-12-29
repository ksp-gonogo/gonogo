import type { ManeuverPlan } from "@ksp-gonogo/core";
import { DEFAULT_LEAD_SECONDS, type PathSource } from "@ksp-gonogo/prediction";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { DROP_TOLERANCE, sameOrbit } from "../shared/orbitDrift";
import {
  planBodyTransferOn,
  type TransferContext,
  type TransferResult,
} from "./transferPlan";

/** The least game time left before a planned burn, in seconds, for the plan to stand. */
const LEAST_NOTICE_SECONDS = DEFAULT_LEAD_SECONDS / 2;

/** How many searches a fired trigger makes for one whose plan is still ahead of an orbit that has held. */
const FIRED_SEARCHES = 3;

/** How soon a fired trigger asks again, and for how long, when the provider says it is still working. */
const FIRED_RETRY_MS = 1000;
const FIRED_RETRIES = 120;

/**
 * The transfer for a fired trigger, searched from the instant `read` gives.
 * Searched again where the provider is still working, and where the orbit has
 * changed or the burn has come too close by the time the answer arrives.
 * `read` returning null, for a craft with nothing to plan from, ends it with
 * no transfer.
 */
export async function searchFiredTransfer(
  read: () => TransferContext | null,
  source: PathSource,
): Promise<TransferResult> {
  let lead = 0;
  let retries = 0;
  for (let searches = 0; searches < FIRED_SEARCHES; ) {
    const asked = read();
    if (!asked) break;
    const result = await searchTransfer(asked, source, lead);
    if (result.kind === "refused" && result.stillWorking) {
      if (++retries > FIRED_RETRIES) return result;
      await new Promise((resolve) => setTimeout(resolve, FIRED_RETRY_MS));
      continue;
    }
    if (result.kind !== "plan") return result;
    const now = read();
    if (!now) break;
    if (
      sameTransfer(asked, now, DROP_TOLERANCE) &&
      !outOfDate(result.plan, asked.nowUt, now.nowUt)
    )
      return result;
    lead = now.nowUt - asked.nowUt;
    searches++;
  }
  return { kind: "none" };
}

/** Whether a search asked from `a` answers `b`, with the craft's orbit within `tolerance`: everything a transfer depends on but the instant it is planned from. */
export function sameTransfer(
  a: TransferContext,
  b: TransferContext,
  tolerance: number,
): boolean {
  return (
    a.vesselId === b.vesselId &&
    a.craftBody.index === b.craftBody.index &&
    a.target.name === b.target.name &&
    a.periapsisAltitude === b.periapsisAltitude &&
    a.craft.mu === b.craft.mu &&
    sameOrbit(a.craft, b.craft, tolerance)
  );
}

/** Whether a plan's burn is too close to add, or the view clock has gone back to well before the plan was asked for. */
export function outOfDate(
  plan: ManeuverPlan,
  askedUt: number,
  nowUt: number,
): boolean {
  return (
    plan.ut
      .minus(value("ut", nowUt))
      .lessThan(value("s", LEAST_NOTICE_SECONDS)) ||
    askedUt - nowUt > LEAST_NOTICE_SECONDS
  );
}

/**
 * The transfer search for `ctx`, planned from `leadSeconds` after its instant
 * so the burn is still ahead when a slow provider answers. A dispatch that
 * never reached the game reads as a refusal in its own words.
 */
export async function searchTransfer(
  ctx: TransferContext,
  source: PathSource,
  leadSeconds: number,
): Promise<TransferResult> {
  try {
    return await planBodyTransferOn(
      { ...ctx, nowUt: ctx.nowUt + Math.max(0, leadSeconds) },
      source,
    );
  } catch (error) {
    return {
      kind: "refused",
      refusal:
        error instanceof Error
          ? `The request did not reach the game: ${error.message}`
          : "The request did not reach the game.",
      stillWorking: false,
    };
  }
}

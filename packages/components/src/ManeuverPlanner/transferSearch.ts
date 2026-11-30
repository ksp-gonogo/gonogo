import type { ManeuverPlan } from "@ksp-gonogo/core";
import { DEFAULT_LEAD_SECONDS, type PathSource } from "@ksp-gonogo/prediction";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { sameOrbit } from "./orbitDrift";
import {
  planBodyTransferOn,
  type TransferContext,
  type TransferResult,
} from "./transferPlan";

/** The least game time left before a planned burn, in seconds, for the plan to stand. */
const LEAST_NOTICE_SECONDS = DEFAULT_LEAD_SECONDS / 2;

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

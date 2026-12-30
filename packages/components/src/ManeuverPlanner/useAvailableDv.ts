import { useInSpaceDv } from "@ksp-gonogo/core";
import { UNAGED_DELTA_V_BUDGET, useProcessor } from "@ksp-gonogo/sitrep-client";
import { pickReading, type Reading, type Value } from "@ksp-gonogo/sitrep-sdk";

/** The mark on an available Δv that was worked out rather than read from the game. */
export const WORKED_DV = { kind: "modelled", caption: "predicted" } as const;

/**
 * The vacuum Δv a burn can be given, and whether it was worked out here. It is
 * the game's vessel total, except that the game gives 0 for an engine breathing
 * air, so a craft with one that changes mode by itself has its mode in space
 * counted. Never a sum of the stage rows, which come from a different list.
 */
export function useAvailableDv(): {
  reading: Reading<Value<"m/s">> | undefined;
  value: Value<"m/s"> | undefined;
  worked: boolean;
} {
  const budget = useProcessor(UNAGED_DELTA_V_BUDGET);
  const inSpace = useInSpaceDv();
  const held =
    budget?.state === "observed" || budget?.state === "held"
      ? budget.value
      : undefined;
  const worked = held === undefined ? undefined : inSpace;
  return {
    reading:
      budget === undefined
        ? undefined
        : pickReading(budget, (b) => worked ?? b.totalVac ?? undefined),
    value: worked ?? held?.totalVac ?? undefined,
    worked: worked !== undefined,
  };
}

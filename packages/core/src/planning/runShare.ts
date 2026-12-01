import { value } from "@ksp-gonogo/sitrep-sdk";
import { writeQuantity } from "@ksp-gonogo/ui-kit";

/**
 * A share of a prediction's simulated runs as a whole percentage, the figure
 * written as the kit writes it with the sign against it ("34%"), for every
 * place a prediction says how many of its runs did something. A share that is neither none nor all never reads as
 * either: one run of many is under 1%, all but one over 99%. With no runs it
 * is `undefined`.
 */
export function shareOfRuns(n: number, of: number): string | undefined {
  if (of <= 0) return undefined;
  const pct = Math.round((100 * n) / of);
  const percent = (p: number) =>
    writeQuantity(value("%", p), { decimals: 0 }).replace(/\s%$/u, "%");
  if (n > 0 && pct === 0) return `<${percent(1)}`;
  if (n < of && pct === 100) return `>${percent(99)}`;
  return percent(pct);
}

/** The noun for a prediction's runs, wherever one is needed. */
export const SIMULATED_RUNS = "simulated runs";

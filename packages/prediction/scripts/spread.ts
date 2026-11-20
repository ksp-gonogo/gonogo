/*
 * Flies each recorded flight's craft and script as a whole prediction and
 * prints where the real flight sits in the spread of its drawn runs, with
 * what the prediction cost. Run from the package:
 * `pnpm exec tsx scripts/spread.ts`.
 */
import { predict } from "../src/predict";
import type { Pilot } from "../src/providers";
import {
  kmBetween,
  type RecordedFlight,
  recordedCraft,
  recordedFlight,
  twoStageCraft,
  twoStageFlight,
} from "../src/test/fixtures";
import { splashPilot } from "../src/test/splashPilot";
import { twoStagePilot } from "../src/test/twoStagePilot";
import type { PredictionInput } from "../src/types";

/** The share of `values` below `x`, as a percentage. */
const below = (values: readonly number[], x: number) =>
  (100 * values.filter((v) => v < x).length) / values.length;

const at = (sorted: readonly number[], share: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];

async function spread(
  name: string,
  craft: Omit<PredictionInput, "plan">,
  pilot: Pilot,
  flight: RecordedFlight,
): Promise<void> {
  const input: PredictionInput = { ...craft, plan: { steps: [] } };
  const started = performance.now();
  let mainMs = 0;
  const arrivals: string[] = [];
  const prediction = await predict(input, {
    pilot,
    onPartial: (p) => {
      const ms = performance.now() - started;
      if (p.runs.length === 1) mainMs = ms;
      arrivals.push(`${p.runs.length} at ${(ms / 1000).toFixed(1)} s`);
    },
  });
  if (!prediction) return;
  const total = performance.now() - started;
  const drawn = prediction.runs.filter((r) => r.weight > 0);
  const landed = drawn.flatMap((r) =>
    r.outcome.kind === "impact" ? [r.outcome] : [],
  );
  const ranges = landed
    .map((o) => kmBetween(o, input.launch))
    .sort((a, b) => a - b);
  const apexes = drawn.map((r) => r.apex.altitude / 1000).sort((a, b) => a - b);
  const realRange = kmBetween(flight.impact, input.launch);
  const realApex = Math.max(...flight.samples.map((s) => s.altitude)) / 1000;
  const misses = landed
    .map((o) => kmBetween(o, flight.impact))
    .sort((a, b) => a - b);
  const main = prediction.runs[prediction.centre];
  const inside = (sorted: readonly number[], x: number) =>
    x >= at(sorted, 0.05) && x <= at(sorted, 0.95) ? "inside" : "outside";

  console.log(`\n${name}: ${drawn.length} drawn runs, ${landed.length} landed`);
  console.log(
    `  range  real ${realRange.toFixed(1)} km, main run ${main.outcome.kind === "impact" ? kmBetween(main.outcome, input.launch).toFixed(1) : "n/a"} km, drawn 5% ${at(ranges, 0.05).toFixed(1)}  50% ${at(ranges, 0.5).toFixed(1)}  95% ${at(ranges, 0.95).toFixed(1)}  (least ${ranges[0].toFixed(1)}, most ${ranges[ranges.length - 1].toFixed(1)})`,
  );
  console.log(
    `         the real flight is beyond ${below(ranges, realRange).toFixed(0)}% of the drawn runs, ${inside(ranges, realRange)} the middle 90%`,
  );
  console.log(
    `  apex   real ${realApex.toFixed(1)} km, main run ${(main.apex.altitude / 1000).toFixed(1)} km, drawn 5% ${at(apexes, 0.05).toFixed(1)}  50% ${at(apexes, 0.5).toFixed(1)}  95% ${at(apexes, 0.95).toFixed(1)}`,
  );
  console.log(
    `         the real flight is above ${below(apexes, realApex).toFixed(0)}% of the drawn runs, ${inside(apexes, realApex)} the middle 90%`,
  );
  console.log(
    `  landing  nearest drawn run ${misses[0].toFixed(1)} km from the real one, ${misses.filter((m) => m <= 2).length} within 2 km, ${misses.filter((m) => m <= 5).length} within 5 km`,
  );
  console.log(
    `  cost   main run ${mainMs.toFixed(0)} ms, ${(total / 1000).toFixed(1)} s in all, ${((total - mainMs) / drawn.length).toFixed(0)} ms a drawn run, track points ${drawn.reduce((s, r) => s + r.track.length, 0)}`,
  );
  console.log(`  published  ${arrivals.join(", ")}`);
}

await spread("scripted launch", recordedCraft(), splashPilot, recordedFlight());
await spread("two stages", twoStageCraft(), twoStagePilot, twoStageFlight());

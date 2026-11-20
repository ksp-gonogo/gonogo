/*
 * Measures what each candidate error source does to the landing point of the
 * two recorded flights, and how far the model's thrust, propellant use and
 * air are from the first flight's own. Run from the package:
 * `pnpm exec tsx scripts/sources.ts`.
 */
import { stockAero } from "../src/aero/stock";
import { airAt } from "../src/body";
import { planPilot } from "../src/pilot/planPilot";
import type { HandSlack, Pilot } from "../src/providers";
import { simulate } from "../src/simulate";
import {
  kmBetween,
  recordedCraft,
  recordedFlight,
  twoStageCraft,
} from "../src/test/fixtures";
import { splashPilot } from "../src/test/splashPilot";
import { twoStagePilot } from "../src/test/twoStagePilot";
import type {
  PredictionInput,
  PredictionRun,
  RunConditions,
} from "../src/types";

const scripted: PredictionInput = { ...recordedCraft(), plan: { steps: [] } };
const twoStage: PredictionInput = { ...twoStageCraft(), plan: { steps: [] } };

interface Measured {
  t: number;
  altitude: number;
  thrust?: number;
  mass?: number;
  temperature?: number;
  atmDensity?: number;
}
const real: Measured[] = recordedFlight().samples;
const model = await simulate(scripted, { aero: stockAero, pilot: splashPilot });
const modelAt = (t: number) =>
  model.samples.reduce((best, s) =>
    Math.abs(s.t - t) < Math.abs(best.t - t) ? s : best,
  );
const spreadOf = (ratios: number[]) => {
  const mean = ratios.reduce((s, v) => s + v, 0) / ratios.length;
  const sd = Math.sqrt(
    ratios.reduce((s, v) => s + (v - mean) ** 2, 0) / ratios.length,
  );
  return `mean ${mean.toFixed(4)}  sd ${sd.toFixed(4)}  least ${Math.min(...ratios).toFixed(4)}  most ${Math.max(...ratios).toFixed(4)}`;
};
const thrust: number[] = [];
const temperature: number[] = [];
const density: number[] = [];
for (const r of real) {
  const m = modelAt(r.t);
  if ((r.thrust ?? 0) > 1 && m.propulsion.currentThrust > 1)
    thrust.push((r.thrust ?? 0) / m.propulsion.currentThrust);
  const air = airAt(scripted.body, r.altitude);
  if (r.temperature && air.temperature > 0)
    temperature.push(r.temperature / air.temperature);
  if (r.atmDensity && air.density > 0) density.push(r.atmDensity / air.density);
}
const burning = real.filter((r) => (r.thrust ?? 0) > 1 && r.mass !== undefined);
const first = burning[0];
const last = burning[burning.length - 1];
console.log("the first recorded flight over the model, as ratios");
console.log(`  thrust           ${spreadOf(thrust)}`);
console.log(`  air temperature  ${spreadOf(temperature)}`);
console.log(`  air density      ${spreadOf(density)}`);
console.log(
  `  propellant burned ${(((first.mass ?? 0) - (last.mass ?? 0)) / (modelAt(first.t).propulsion.totalMass - modelAt(last.t).propulsion.totalMass)).toFixed(4)}`,
);

const moved = async (
  input: PredictionInput,
  pilot: Pilot,
  rows: ReadonlyArray<
    readonly [
      string,
      { conditions?: Partial<RunConditions>; hand?: Partial<HandSlack> },
    ]
  >,
) => {
  const fly = (
    conditions?: Partial<RunConditions>,
    hand?: Partial<HandSlack>,
  ): Promise<PredictionRun> =>
    simulate(input, {
      aero: stockAero,
      pilot,
      record: "track",
      conditions,
      hand: {
        stageDelay: 0,
        throttleDelay: 0,
        pitchError: 0,
        headingError: 0,
        ...hand,
      },
    });
  const base = (await fly()).outcome;
  for (const [label, { conditions, hand }] of rows) {
    const run = await fly(conditions, hand);
    const o = run.outcome;
    const where =
      o.kind === "impact" && base.kind === "impact"
        ? `lands ${kmBetween(o, base).toFixed(2).padStart(6)} km away, ${kmBetween(o, input.launch).toFixed(1)} km downrange`
        : o.kind === "orbit"
          ? `orbit ${(o.apoapsis / 1000).toFixed(1)} by ${(o.periapsis / 1000).toFixed(1)} km at ${o.inclination.toFixed(2)}°`
          : o.kind;
    console.log(`  ${label.padEnd(22)} ${where}`);
  }
};

/* Each source at the ends of the spread it would be given: the aero forces' tails, and the others at the most the first flight shows. */
const modelRows = [
  ["as the model has it", {}],
  ["aero x 0.85", { conditions: { aero: 0.85 } }],
  ["aero x 1.15", { conditions: { aero: 1.15 } }],
  ["aero x 0.999", { conditions: { aero: 0.999 } }],
  ["aero x 1.001", { conditions: { aero: 1.001 } }],
  ["thrust x 0.992", { conditions: { thrust: 0.992 } }],
  ["thrust x 1.008", { conditions: { thrust: 1.008 } }],
  ["Isp x 0.9995", { conditions: { isp: 0.9995 } }],
  ["Isp x 1.0005", { conditions: { isp: 1.0005 } }],
  ["temperature x 0.995", { conditions: { temperature: 0.995 } }],
  ["temperature x 1.005", { conditions: { temperature: 1.005 } }],
] as const;
console.log("\nscripted launch, flown by its script");
await moved(scripted, splashPilot, modelRows);
console.log("\ntwo stages, flown by its script");
await moved(twoStage, twoStagePilot, modelRows);

const handRows = [
  ["a steady hand", {}],
  ["pitch 2.5° low", { hand: { pitchError: -2.5 } }],
  ["pitch 2.5° high", { hand: { pitchError: 2.5 } }],
  ["heading 2.5° left", { hand: { headingError: -2.5 } }],
  ["heading 2.5° right", { hand: { headingError: 2.5 } }],
  ["throttle 1 s late", { hand: { throttleDelay: 1 } }],
  ["staging 2 s late", { hand: { stageDelay: 2 } }],
  ["aero x 0.85", { conditions: { aero: 0.85 } }],
  ["aero x 1.15", { conditions: { aero: 1.15 } }],
] as const;
const up = {
  id: "up",
  kind: "launch",
  inputs: { heading: 90, clearAltitude: 10_000 },
};
for (const [name, craft] of [
  ["scripted launch's craft", scripted],
  ["two stages' craft", twoStage],
] as const) {
  console.log(`\n${name}, flown by hand through a launch step`);
  await moved(
    { ...craft, plan: { steps: [up] } },
    planPilot(craft.body),
    handRows,
  );
}

/* The two-stage craft with the propellant to make orbit, as the pinned flight to orbit has it. */
const orbiter: PredictionInput = {
  ...twoStage,
  craft: {
    ...twoStage.craft,
    parts: twoStage.craft.parts.map((p) => {
      const by =
        p.name === "fuelTankSmallFlat" ? 3 : p.name === "fuelTank.long" ? 2 : 1;
      return {
        ...p,
        resources: p.resources.map((r) => ({
          ...r,
          amount: r.amount * by,
          maxAmount: r.maxAmount * by,
        })),
      };
    }),
  },
  plan: {
    steps: [
      up,
      {
        id: "orbit",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: 80_000 },
      },
    ],
  },
};
console.log(
  "\nthe same craft with the propellant for orbit, flown by hand to one",
);
await moved(orbiter, planPilot(orbiter.body), handRows);

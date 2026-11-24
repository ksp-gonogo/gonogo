import type { PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const PROBE = "236635546";

const toOrbit: PlanStep[] = [
  { id: "wait", kind: "wait-time", inputs: { duration: value("s", 60) } },
  {
    id: "up",
    kind: "launch",
    inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
  },
  {
    id: "orbit",
    kind: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
  },
];

describe("the coast the models follow past an orbit", () => {
  it("is on the orbit the last sample reports, reaching its lowest where that orbit says its periapsis is", async () => {
    const probe = (altitude: number): PredictionModel => ({
      id: "test.low",
      resources: [
        {
          partId: PROBE,
          resource: "ElectricCharge",
          perSecond: -0.01,
          when: { kind: "below-altitude", body: "Kerbin", altitude },
        },
      ],
    });
    const base: PredictionInput = {
      ...munCraft(),
      system: stockSystem(77_560),
      plan: { steps: toOrbit },
    };
    const flown = (models: PredictionModel[]) => {
      const i = { ...base, models };
      return simulate(i, {
        paths: keplerPaths,
        aero: stockAero,
        pilot: planPilot(i.body, i.system),
      });
    };
    const bare = await flown([]);
    const end = bare.samples[bare.samples.length - 1];
    const middle = (end.orbit.periapsis + end.orbit.apoapsis) / 2;
    const run = await flown([probe(middle)]);
    const series = run.resources ?? [];
    const charge = (i: number) => series[i].amounts.ElectricCharge.current;
    const falling = series
      .map((p, i) => ({ p, i }))
      .filter(({ p, i }) => p.t > end.t && i > 0 && charge(i) < charge(i - 1));
    expect(falling.length).toBeGreaterThan(10);
    /* The first stretch below it, before a gap of a quarter orbit. */
    const first = [falling[0]];
    for (const next of falling.slice(1)) {
      if (next.p.t - first[first.length - 1].p.t > 100) break;
      first.push(next);
    }
    const middleOfIt = (first[0].p.t + first[first.length - 1].p.t) / 2;
    /* Below the orbit's mean height the craft is within a quarter period either side of its periapsis. */
    expect(
      Math.abs(middleOfIt - (end.t + (end.orbit.timeToPe ?? 0))),
    ).toBeLessThan(30);
  }, 60_000);
});

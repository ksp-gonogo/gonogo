import type { PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft, twoStageCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput } from "./types";

/** Units of Oxygen a second one kerbal breathes where the air is not breathable. */
const BREATH = 0.00172379825;
const HELD = 187;

const breathing = (partId: string): PredictionModel => ({
  id: "test.breathing",
  stores: [{ resource: "Oxygen", capacity: HELD, amount: HELD }],
  processes: [
    {
      partId,
      inputs: { Oxygen: BREATH },
      outputs: {},
      factors: [{ kind: "breathable", invert: true }],
    },
  ],
  conditions: [
    {
      id: "out.Oxygen",
      resource: "Oxygen",
      atOrBelow: 0,
      effects: [],
      mark: "Oxygen out",
      followedBy: { afterSeconds: 180, mark: "Crew lost", tone: "no-go" },
    },
  ],
});

const withAir = (
  body: PredictionInput["body"],
  hasOxygen: boolean,
): PredictionInput["body"] => ({
  ...body,
  ...(body.atmosphere ? { atmosphere: { ...body.atmosphere, hasOxygen } } : {}),
});

const fly = (input: PredictionInput) =>
  simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
  });

const onThePad = (hasOxygen: boolean): PredictionInput => {
  const base = munCraft();
  return {
    ...base,
    body: withAir(base.body, hasOxygen),
    system: stockSystem(77_560),
    plan: {
      steps: [
        { id: "w", kind: "wait", inputs: { duration: value("s", 3_600) } },
      ],
    },
    models: [breathing(base.craft.parts[0].id)],
  };
};

describe("breathing once a flight has ended on the ground", () => {
  it("draws nothing from a craft standing in breathable air on the pad", async () => {
    const run = await fly(onThePad(true));
    expect(run.events.map((e) => e.text)).not.toContain("Oxygen out");
    expect(run.events.map((e) => e.text)).not.toContain("Crew lost");
    expect(run.coast?.end).toBe("steady");
  });

  it("draws nothing from a craft the game has landed in breathable air", async () => {
    const base = twoStageCraft();
    const radius = base.body.radius;
    const run = await simulate(
      {
        ...base,
        body: withAir(base.body, true),
        system: stockSystem(77_560),
        start: {
          position: [radius + 0.5, 0, 0],
          velocity: [0, (2 * Math.PI * radius) / 21_549.425, 0],
          stage: 2,
          throttle: 0,
          resting: true,
        },
        plan: { steps: [] },
        models: [breathing(base.craft.parts[0].id)],
      },
      {
        paths: keplerPaths,
        aero: stockAero,
        pilot: planPilot(base.body, stockSystem(77_560)),
        maxTime: 120,
        ground: 0,
      },
    );
    expect(run.outcome.kind).toBe("resting");
    expect(run.events.map((e) => e.text)).not.toContain("Oxygen out");
  });

  it("still runs a crew out of Oxygen where the air holds none", async () => {
    const run = await fly(onThePad(false));
    expect(run.events.find((e) => e.text === "Oxygen out")?.t).toBeCloseTo(
      HELD / BREATH,
      0,
    );
  });
});

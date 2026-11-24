import { stockAero } from "../aero/stock";
import { simulate } from "../simulate";
import { munCraft } from "../test/fixtures";
import { stockSystem } from "../test/system";
import { keplerPaths } from "../testing/keplerPaths";
import type { PredictionInput } from "../types";
import { planPilot } from "./planPilot";

/* A plan written with bare numbers where a step takes a quantity, as a hand-written plan or an old saved one may be. */
const input = (): PredictionInput => ({
  ...munCraft(),
  system: stockSystem(77_560),
  plan: {
    steps: [
      {
        id: "up",
        kind: "launch",
        inputs: { heading: 90, clearAltitude: 10_000 },
      },
      {
        id: "orbit",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: 80_000 },
      },
    ],
  },
});

describe("a step that holds a bare number for a quantity", () => {
  it("flies to the step's default and reaches its orbit, rather than waiting on a target it cannot read for the whole horizon", async () => {
    const i = input();
    const run = await simulate(i, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(i.body, i.system),
    });
    expect(run.outcome.kind).toBe("orbit");
    expect(
      run.steps.find((s) => s.stepId === "orbit")?.reachedAt,
    ).toBeDefined();
    expect(run.track.length).toBeLessThan(5_000);
  }, 60_000);
});

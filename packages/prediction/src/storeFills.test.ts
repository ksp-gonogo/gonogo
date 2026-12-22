import type { PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput } from "./types";

const CHARGE = "Charge";

/** The first entry of the resource series that holds `amount`, for a store that moves by `perSecond` while the craft waits on the pad. */
async function reaches(
  store: { capacity: number; amount: number },
  perSecond: number,
  amount: number,
) {
  const base = munCraft();
  const model: PredictionModel = {
    id: "test.store",
    stores: [{ resource: CHARGE, ...store }],
    resources: [
      { partId: base.craft.parts[0].id, resource: CHARGE, perSecond },
    ],
  };
  const input: PredictionInput = {
    ...base,
    system: stockSystem(77_560),
    plan: {
      steps: [{ id: "w", kind: "wait", inputs: { duration: value("s", 600) } }],
    },
    models: [model],
  };
  const run = await simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
  });
  return run.resources?.find(
    (entry) => Math.abs(entry.amounts[CHARGE]?.current - amount) < 1e-6,
  )?.t;
}

describe("the resource series at the moment a store fills or empties", () => {
  it.each([
    61, 90, 120.5, 125,
  ])("has an entry when a store fills %s seconds in", async (seconds) => {
    const t = await reaches(
      { capacity: 1_000, amount: 1_000 - 5 * seconds },
      5,
      1_000,
    );
    expect(t).toBeCloseTo(seconds, 0);
    expect(Math.abs((t ?? Number.NaN) - seconds)).toBeLessThan(0.1);
  });

  it.each([
    61, 120.5,
  ])("has an entry when a store empties %s seconds in", async (seconds) => {
    const t = await reaches({ capacity: 1_000, amount: 5 * seconds }, -5, 0);
    expect(Math.abs((t ?? Number.NaN) - seconds)).toBeLessThan(0.1);
  });
});

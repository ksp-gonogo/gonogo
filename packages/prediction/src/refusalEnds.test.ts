import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import type { CoastAsk, CoastSource } from "./flightPaths";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const UT = 77_560;
const KERBIN_MU = 3_531_600_000_000;
const WORDS =
  "The provider flies a burn here only about the body the game's frame is centred on";

const steps: PlanStep[] = [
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
  {
    id: "mun",
    kind: "transfer",
    inputs: { to: "Mun", arrivalPeriapsis: value("m", 15_000) },
  },
  {
    id: "capture",
    kind: "reach-orbit",
    inputs: { body: "Mun", periapsis: value("m", 10_000) },
  },
  { id: "wait", kind: "wait-time", inputs: { duration: value("s", 600) } },
];

const input = (): PredictionInput => ({
  ...munCraft(),
  system: stockSystem(UT),
  plan: { steps },
});

/* Counts every ask made after the first one it refused. */
const refusing = (
  refuses: (ask: CoastAsk) => boolean,
  knownFromUt?: number,
) => {
  const seen = { refused: 0, after: 0 };
  const source: CoastSource = {
    paths: async (asks) => {
      if (seen.refused > 0) seen.after += asks.length;
      const answers = await keplerPaths.paths(asks.filter((a) => !refuses(a)));
      let next = 0;
      return asks.map((ask) => {
        if (!refuses(ask)) return answers?.[next++];
        seen.refused++;
        return {
          kind: "refused",
          refusal: WORDS,
          stillWorking: false,
          ...(knownFromUt === undefined ? {} : { knownFromUt }),
        };
      });
    },
  };
  return { seen, source };
};

const fly = (paths: CoastSource) => {
  const flight = input();
  return simulate(flight, {
    aero: stockAero,
    pilot: planPilot(flight.body, flight.system),
    paths,
  });
};

describe("a flight the provider refuses", () => {
  it("asks nothing more after a refused burn", async () => {
    const { seen, source } = refusing((a) => !!a.burn && a.mu < KERBIN_MU / 10);
    const run = await fly(source);
    expect(seen.refused).toBe(1);
    expect(run.refused).toBe(WORDS);
    expect(seen.after).toBe(0);
  }, 60_000);

  it("asks nothing more after a refusal the pilot heard", async () => {
    const { seen, source } = refusing((a) => a.analytic === true);
    const run = await fly(source);
    expect(seen.refused).toBeGreaterThan(0);
    expect(run.refused).toBe(WORDS);
    expect(seen.after).toBe(0);
  }, 60_000);

  it("asks nothing more after a refusal that says where the provider holds from", async () => {
    const { seen, source } = refusing(
      (a) => !!a.burn && a.mu < KERBIN_MU / 10,
      UT + 1_000_000,
    );
    const run = await fly(source);
    expect(seen.refused).toBe(1);
    expect(run.refused).toBe(WORDS);
    expect(seen.after).toBe(0);
  }, 60_000);
});

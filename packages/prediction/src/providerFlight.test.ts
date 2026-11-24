import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { coast } from "./conic";
import type { CoastAnswer, CoastAsk, CoastSource } from "./flightPaths";
import { NO_PROVIDER } from "./flightPaths";
import { length } from "./math";
import { planPilot } from "./pilot/planPilot";
import { predict } from "./predict";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const KERBIN_MU = 3_531_600_000_000;
const RADIUS = 700_000;
const UT = 77_560;
const SPEED = Math.sqrt(KERBIN_MU / RADIUS);

const inOrbit = (steps: readonly PlanStep[] = []): PredictionInput => ({
  ...munCraft(),
  system: stockSystem(UT),
  start: { position: [RADIUS, 0, 0], velocity: [0, SPEED, 0], stage: 1 },
  plan: { steps },
});

const burn: PlanStep = {
  id: "burn",
  kind: "burn",
  inputs: {
    at: value("s", 300),
    prograde: value("m/s", 50),
    normal: value("m/s", 0),
    radial: value("m/s", 0),
  },
};

const fly = (input: PredictionInput, paths?: CoastSource) =>
  simulate(input, {
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
    ...(paths ? { paths } : {}),
  });

/* A provider whose gravity is 1 % stronger than the conic's, so a path read off a conic cannot pass for its answer. */
const stronger: CoastSource = {
  paths: async (asks) =>
    asks.map((ask): CoastAnswer => {
      const count = Math.max(2, ask.maxPoints);
      return {
        kind: "integrated",
        centreBodyIndex: ask.bodyIndex,
        states: Array.from({ length: count }, (_, i) => {
          const ut = ask.ut + ((ask.toUt - ask.ut) * i) / (count - 1);
          return {
            ut,
            ...coast(
              { pos: ask.pos, vel: ask.vel },
              ask.mu * 1.01,
              ut - ask.ut,
            ),
          };
        }),
      };
    }),
};

const refusing = (
  refusal: string,
  refuses: (ask: CoastAsk) => boolean,
): CoastSource => ({
  paths: async (asks) => {
    const answers = await keplerPaths.paths(asks.filter((a) => !refuses(a)));
    let next = 0;
    return asks.map((ask) =>
      refuses(ask)
        ? { kind: "refused", refusal, stillWorking: false }
        : answers?.[next++],
    );
  },
});

describe("a flight that asks the propagation provider", () => {
  it("rides the provider's path and no conic of its own", async () => {
    const onKepler = await fly(inOrbit(), keplerPaths);
    const onStronger = await fly(inOrbit(), stronger);
    const at = (run: typeof onKepler) => run.track.at(-1)?.altitude ?? 0;
    expect(Math.abs(at(onStronger) - at(onKepler))).toBeGreaterThan(100);
  });

  it("ends at the first coast with no provider, and says so", async () => {
    const run = await fly(inOrbit());
    expect(run.outcome.kind).toBe("flying");
    expect(run.refused).toBe(NO_PROVIDER);
    expect(run.outcome.t).toBe(0);
  });

  it("ends where the provider refuses a coast, in its own words", async () => {
    const words = "The integrator's build is not available to integrate this.";
    const run = await fly(
      inOrbit(),
      refusing(words, () => true),
    );
    expect(run.refused).toBe(words);
    expect(run.error).toBe(words);
    expect(run.outcome.kind).toBe("flying");
  });

  it("ends where the provider refuses a burn, past the coast it answered", async () => {
    const words = "The elected propagation provider cannot fly a burn.";
    const run = await fly(
      inOrbit([burn]),
      refusing(words, (ask) => ask.burn !== undefined),
    );
    expect(run.refused).toBe(words);
    expect(run.outcome.kind).toBe("flying");
    expect(run.outcome.t).toBeGreaterThan(250);
    expect(run.outcome.t).toBeLessThan(320);
  });

  it("leaves drawn runs the provider refused out of the count", async () => {
    const words = "The integrator's build is not available to integrate this.";
    let mainFlown = false;
    const prediction = await predict(inOrbit([burn]), {
      batches: 1,
      paths: refusing(words, () => mainFlown),
      onPartial: () => {
        mainFlown = true;
      },
    });
    const main = prediction?.runs[prediction.centre];
    const drawn = prediction?.runs.filter((r) => r.weight > 0) ?? [];
    expect(main?.refused).toBeUndefined();
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.every((r) => r.refused === words)).toBe(true);
    expect(prediction?.feasibility[0]).toMatchObject({
      stepId: "burn",
      met: 1,
      of: 1,
    });
  });

  it("ends as a refusal when a wait rule says the provider refused", async () => {
    const words = "The integrator's build is not available to integrate this.";
    const input = inOrbit([{ id: "wait", kind: "test.wait", inputs: {} }]);
    const provider = {
      begin: () => ({
        step: () => ({ done: false, refused: words, cannotEnd: words }),
      }),
    };
    const run = await simulate(input, {
      aero: stockAero,
      pilot: planPilot(input.body, input.system, [
        { steps: new Set(["test.wait"]), provider } as never,
      ]),
      paths: keplerPaths,
    });
    expect(run.refused).toBe(words);
    expect(run.steps[0]?.reachedAt).toBeUndefined();
  });

  it("flies each burn window through the provider", async () => {
    const asked: CoastAsk[] = [];
    await fly(inOrbit([burn]), {
      paths: (asks) => {
        asked.push(...asks);
        return keplerPaths.paths(asks);
      },
    });
    const windows = asked.filter((a) => a.burn);
    expect(windows.length).toBeGreaterThan(0);
    for (const w of windows) expect(w.burn).toHaveLength(1);
  });

  it("follows a plan that ends in orbit two orbits on from a launch", async () => {
    const input: PredictionInput = {
      ...munCraft(),
      system: stockSystem(UT),
      plan: {
        steps: [
          {
            id: "up",
            kind: "launch",
            inputs: {
              heading: value("°", 90),
              clearAltitude: value("m", 10_000),
            },
          },
          {
            id: "orbit",
            kind: "reach-orbit",
            inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
          },
        ],
      },
    };
    const run = await fly(input, keplerPaths);
    expect(run.outcome.kind).toBe("orbit");
    const madeAt = run.steps.find((s) => s.stepId === "orbit")?.reachedAt ?? 0;
    expect(madeAt).toBeGreaterThan(0);
    if (run.outcome.kind !== "orbit") return;
    const sma = 600_000 + (run.outcome.apoapsis + run.outcome.periapsis) / 2;
    const period = 2 * Math.PI * Math.sqrt(sma ** 3 / KERBIN_MU);
    expect(run.outcome.t - madeAt).toBeGreaterThan(1.9 * period);
    expect(run.outcome.t - madeAt).toBeLessThan(2.2 * period);
    expect(run.track.at(-1)?.t).toBeCloseTo(run.outcome.t, 3);
    expect(length([run.outcome.apoapsis, 0, 0])).toBeGreaterThan(70_000);
  }, 60_000);
});

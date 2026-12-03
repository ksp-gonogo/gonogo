import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { loadEphemeris } from "./ephemeris";
import type { CoastAnswer, PathSource } from "./flightPaths";
import { add } from "./math";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerSource } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const UT = 77_560;
const KERBIN = 1;
const MUN = 2;
const WANTED = 15_000;
const OFF: readonly [number, number, number] = [250_000, 0, 0];

const plan = (capturedAt: number): PlanStep[] => [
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
    inputs: { to: "Mun", arrivalPeriapsis: value("m", WANTED) },
  },
  {
    id: "capture",
    kind: "reach-orbit",
    inputs: { body: "Mun", periapsis: value("m", capturedAt) },
  },
];

const moved = (s: { pos: readonly number[] }, by: number) =>
  add(s.pos as [number, number, number], [
    OFF[0] * by,
    OFF[1] * by,
    OFF[2] * by,
  ]);

/*
 * A provider whose Mun sits 250 km from its conic all along: its accurate
 * table, and every path it reads about the Mun, place the Mun there. Those
 * paths feel no Mun, so the flight only places the crossing with them. Its
 * analytic table is the conic, as a search's would be.
 */
const offConic: PathSource = {
  paths: async (asks) => {
    const answers = await keplerSource.paths(asks);
    return answers?.map((answer, i): CoastAnswer | undefined => {
      const ask = asks[i];
      if (!answer || answer.kind === "refused" || ask.analytic) return answer;
      const by =
        ask.bodyIndex === KERBIN && ask.centreBodyIndex === MUN
          ? -1
          : ask.bodyIndex === MUN && ask.centreBodyIndex === KERBIN
            ? 1
            : 0;
      if (by === 0) return answer;
      return {
        ...answer,
        states: answer.states.map((s) => ({ ...s, pos: moved(s, by) })),
      };
    });
  },
  bodies: async (ask, listed) => {
    const answer = await keplerSource.bodies(ask, listed);
    if (answer.kind !== "states" || ask.answer !== "accurate") return answer;
    if (ask.bodyIndex !== MUN || ask.centreBodyIndex !== KERBIN) return answer;
    return {
      kind: "states",
      states: answer.states.map((s) => ({ ...s, pos: moved(s, 1) })),
    };
  },
};

const fly = async (source: PathSource, capturedAt: number) => {
  const base: PredictionInput = {
    ...munCraft(),
    system: stockSystem(UT),
    plan: { steps: plan(capturedAt) },
  };
  const input: PredictionInput = {
    ...base,
    system: base.system && {
      ...base.system,
      ephemeris: await loadEphemeris(base, source),
    },
  };
  return simulate(input, {
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
    paths: source,
  });
};

describe("the correction after a transfer", () => {
  it("brings the arrival to the periapsis the step asks for about the provider's Mun", async () => {
    const run = await fly(offConic, 10_000);
    const arrival = run.events.find((e) => e.text === "Mun periapsis");
    expect(arrival?.height).toBeDefined();
    expect(Math.abs((arrival?.height ?? 0) - WANTED)).toBeLessThan(1_000);
    expect(
      run.steps.find((s) => s.stepId === "capture")?.reachedAt,
    ).toBeDefined();
  }, 120_000);
});

describe("a capture whose orbit is higher than the arrival", () => {
  for (const [name, source] of [
    ["the provider's Mun", offConic],
    ["the stock Mun", keplerSource],
  ] as const) {
    it(`raises the orbit to the height the step asks for, about ${name}`, async () => {
      const run = await fly(source, 100_000);
      expect(
        run.steps.find((s) => s.stepId === "capture")?.reachedAt,
      ).toBeDefined();
      expect(run.outcome).toMatchObject({ kind: "orbit", body: "Mun" });
      const orbit = run.outcome as { periapsis: number; apoapsis: number };
      expect(orbit.periapsis).toBeGreaterThan(95_000);
      expect(orbit.apoapsis).toBeLessThan(105_000);
    }, 120_000);
  }
});

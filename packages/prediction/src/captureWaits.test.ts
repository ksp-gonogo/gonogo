import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import type { CoastAsk, CoastSource } from "./flightPaths";
import { planPilot, type WaitEndRule } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const UT = 77_560;
const KERBIN_MU = 3_531_600_000_000;
const PARKING = 680_000;

const launch: PlanStep = {
  id: "up",
  kind: "launch",
  inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
};
const orbit: PlanStep = {
  id: "orbit",
  kind: "reach-orbit",
  inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
};
const transfer: PlanStep = {
  id: "mun",
  kind: "transfer",
  inputs: { to: "Mun", arrivalPeriapsis: value("m", 15_000) },
};
const capture: PlanStep = {
  id: "capture",
  kind: "reach-orbit",
  inputs: { body: "Mun", periapsis: value("m", 10_000) },
};
const land: PlanStep = { id: "land", kind: "land", inputs: { on: "Mun" } };
const wait: PlanStep = {
  id: "wait",
  kind: "wait-time",
  inputs: { duration: value("s", 600) },
};

const fromPad = (...more: PlanStep[]): PredictionInput => ({
  ...munCraft(),
  system: stockSystem(UT),
  plan: { steps: [launch, orbit, transfer, ...more] },
});

const fromOrbit = (...more: PlanStep[]): PredictionInput => ({
  ...munCraft(),
  system: stockSystem(UT),
  start: {
    position: [PARKING, 0, 0],
    velocity: [0, Math.sqrt(KERBIN_MU / PARKING), 0],
    stage: 1,
  },
  plan: { steps: [transfer, ...more] },
});

const fly = (
  input: PredictionInput,
  paths: CoastSource = keplerPaths,
  rules: readonly WaitEndRule[] = [],
) =>
  simulate(input, {
    aero: stockAero,
    pilot: planPilot(input.body, input.system, rules),
    paths,
  });

const reachedAt = (run: Awaited<ReturnType<typeof fly>>, id: string) =>
  run.steps.find((s) => s.stepId === id)?.reachedAt;

const ruled: PlanStep = { id: "ruled", kind: "test.wait", inputs: {} };

/* One flight through every wait a plan can put at the target, read by each test that only reads it. */
const bodiesAsked: string[] = [];
const rule: WaitEndRule = {
  steps: new Set(["test.wait"]),
  provider: {
    begin: () => ({
      step: (s) => {
        bodiesAsked.push(s.body);
        return { done: true };
      },
    }),
  },
};
let whole: ReturnType<typeof fly> | undefined;
const wholeFlight = () => {
  whole ??= fly(fromPad(capture, ruled, wait, land), keplerPaths, [rule]);
  return whole;
};

const refusingWhen = (
  words: string,
  refuses: (ask: CoastAsk) => boolean,
): CoastSource => ({
  paths: async (asks) => {
    const answers = await keplerPaths.paths(asks.filter((a) => !refuses(a)));
    let next = 0;
    return asks.map((ask) =>
      refuses(ask)
        ? { kind: "refused", refusal: words, stillWorking: false }
        : answers?.[next++],
    );
  },
});

describe("a wait the plan puts after a transfer", () => {
  it("is flown about the target after a capture", async () => {
    const run = await wholeFlight();
    expect(run.steps.every((s) => s.covered)).toBe(true);
    const ruledAt = reachedAt(run, "ruled") ?? Number.NaN;
    const waited = reachedAt(run, "wait") ?? Number.NaN;
    expect(ruledAt).toBeGreaterThanOrEqual(
      reachedAt(run, "capture") ?? Number.POSITIVE_INFINITY,
    );
    expect(waited - ruledAt).toBeGreaterThanOrEqual(600 - 1);
    expect(waited - ruledAt).toBeLessThan(620);
  }, 60_000);

  it("asks a wait rule with the craft about the target", async () => {
    await wholeFlight();
    expect(new Set(bodiesAsked)).toEqual(new Set(["Mun"]));
  }, 60_000);

  it("is flown between a capture and a landing", async () => {
    const run = await wholeFlight();
    expect(reachedAt(run, "land")).toBeGreaterThan(
      reachedAt(run, "wait") ?? Number.POSITIVE_INFINITY,
    );
    expect(run.outcome).toMatchObject({ kind: "impact", body: "Mun" });
  }, 60_000);

  it("is flown after a capture from a craft already in orbit", async () => {
    const run = await fly(fromOrbit(capture, wait));
    expect(run.steps.every((s) => s.covered)).toBe(true);
    expect(reachedAt(run, "wait")).toBeGreaterThan(
      reachedAt(run, "capture") ?? Number.POSITIVE_INFINITY,
    );
  }, 60_000);

  it("ends in the provider's words when it refuses the coast of the wait", async () => {
    const words = "The integrator's build is not available to integrate this.";
    const captured = reachedAt(await wholeFlight(), "capture") ?? Number.NaN;
    const run = await fly(
      fromPad(capture, wait),
      refusingWhen(
        words,
        /* The transfer's search also asks about Kerbin at later times, so only a coast about the Mun is refused. */
        (a) => !a.burn && a.mu < KERBIN_MU / 10 && a.ut >= UT + captured - 1e-3,
      ),
    );
    expect(run.refused).toBe(words);
    expect(reachedAt(run, "capture")).toBeDefined();
    expect(reachedAt(run, "wait")).toBeUndefined();
  }, 60_000);

  it("ends in the provider's words when it refuses the path about the target", async () => {
    const words = "The integrator's build is not available to integrate this.";
    const run = await fly(
      fromPad(capture),
      refusingWhen(words, (a) => a.centreBodyIndex !== undefined),
    );
    expect(run.refused).toBe(words);
    expect(run.events.some((e) => e.text === "Enter Mun SOI")).toBe(false);
    expect(reachedAt(run, "capture")).toBeUndefined();
  }, 60_000);

  it("stays unflown after a flyby with no capture", async () => {
    const run = await fly(fromPad(wait));
    const step = run.steps.find((s) => s.stepId === "wait");
    expect(step?.covered).toBe(false);
    expect(step?.reachedAt).toBeUndefined();
  }, 60_000);
});

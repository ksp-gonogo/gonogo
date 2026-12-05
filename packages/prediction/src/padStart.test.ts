import { readFileSync } from "node:fs";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { flightState } from "./ephemeris";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { twoStageCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

/** What the game streamed of a craft standing on the launch pad. Its parts are not in the recording, so the craft flown is the two-stage one. */
const pad = JSON.parse(
  readFileSync(
    new URL("./__fixtures__/pad-prelaunch.frames.json", import.meta.url),
    "utf8",
  ),
);

const launch: PlanStep = {
  id: "up",
  kind: "launch",
  inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
};

/** The two-stage craft where the recorded craft stood, with no stage fired yet. */
const onThePad = (steps: PlanStep[]): PredictionInput => {
  const system = stockSystem(pad.ut);
  const kerbin = system.bodies.find((b) => b.name === "Kerbin");
  if (!kerbin) throw new Error("no Kerbin in the stock system");
  return {
    ...twoStageCraft(),
    system,
    start: {
      ...flightState(pad["vessel.orbit"], kerbin, pad.ut),
      stage: 3,
      throttle: pad["vessel.control"].throttle,
      resting: true,
    },
    plan: { steps },
  };
};

const fly = (input: PredictionInput) =>
  simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
    ground: 0,
  });

describe("a run from a craft standing on the pad", () => {
  it("starts where the game has the craft", async () => {
    const run = await fly(onThePad([launch]));
    const first = run.track[0];
    expect(first.latitude).toBeCloseTo(pad["vessel.flight"].latitude, 3);
    expect(first.altitude).toBeCloseTo(
      pad["vessel.flight"].altitudeAslCentreOfMass,
      0,
    );
  });

  it("flies the launch its plan opens with", async () => {
    const run = await fly(onThePad([launch]));
    expect(Math.max(...run.track.map((p) => p.altitude))).toBeGreaterThan(
      10_000,
    );
    const up = run.steps.find((s) => s.stepId === "up");
    expect(up?.reachedAt).toBeGreaterThan(0);
    expect(run.outcome.kind).not.toBe("resting");
  });

  it("holds the craft through the waits its plan opens with, then launches", async () => {
    const run = await fly(
      onThePad([
        { id: "wait", kind: "wait", inputs: { duration: value("s", 60) } },
        launch,
      ]),
    );
    const reached = new Map(run.steps.map((s) => [s.stepId, s.reachedAt]));
    expect(reached.get("wait")).toBeCloseTo(60, 0);
    expect(reached.get("up")).toBeGreaterThan(60);
  });

  it("stays at rest with a plan that has no launch to fly", async () => {
    const run = await simulate(onThePad([]), {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(twoStageCraft().body, stockSystem(pad.ut)),
      ground: 0,
      maxTime: 120,
    });
    expect(run.outcome.kind).toBe("resting");
  });
});

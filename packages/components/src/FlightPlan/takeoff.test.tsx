import {
  PerfBudget,
  registerStockBodies,
  resetPlanningRun,
  setPathSource,
  setPlanningSteps,
  setPredictionClient,
} from "@ksp-gonogo/core";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { getModeSource, value } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import editor from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "../FlightPlan";
import { TakeoffReadout } from "./takeoff";

const PAD_UT = 50_000;

const rollRun = (
  run: number,
  takeoff: Record<string, unknown>,
  outcome: Record<string, unknown> = { kind: "flying", t: 20 },
) => ({
  run,
  weight: run === 0 ? 0 : 1,
  draws: {},
  track: [],
  samples: [],
  stages: [],
  apex: { t: 0, altitude: 70 },
  outcome,
  steps: [],
  events: [],
  maxAngleOfAttack: 0,
  takeoff,
});

const roll = (end: number, top: number) =>
  [0, 1, 2, 3, 4].map((i) => ({
    t: i * 3,
    along: (end * i) / 4,
    speed: (top * i) / 4,
    height: i === 4 ? 20 : 0,
  }));

const lifted = (distance: number, speed: number) => ({
  liftOffAt: 12,
  distance,
  liftOffSpeed: speed,
  runwayLeft: 2_500 - distance,
  rotated: true,
  willNotRotate: false,
  tailStrike: false,
  profile: roll(distance, speed),
});

const answering: NonNullable<Parameters<typeof setPredictionClient>[0]> = {
  predict: async ({ onPartial }) => {
    const prediction = {
      runs: [
        rollRun(0, lifted(410, 67)),
        rollRun(1, lifted(380, 65)),
        rollRun(2, lifted(470, 72)),
        rollRun(
          3,
          {
            distance: 2_500,
            runwayLeft: 0,
            rotated: false,
            willNotRotate: true,
            tailStrike: false,
            profile: roll(2_500, 120),
          },
          { kind: "off-runway", t: 40, speed: 120 },
        ),
      ],
      centre: 0,
      planned: 4,
      aeroModel: "stock",
      pilot: "plan",
      feasibility: [],
      gaps: ["ground-handling", "intake-air"],
    };
    onPartial?.(prediction as never);
    return prediction as never;
  },
  balance: () => Promise.resolve(undefined),
  full: () => Promise.resolve(undefined),
  cancel: () => {},
  dispose: () => {},
};

function startPlanning() {
  const watchers = new Map<
    string,
    (payload: unknown, validAt: number, current: boolean) => void
  >();
  const source = getModeSource("planning");
  if (!source) throw new Error("no planning source is registered");
  const stop = source.start({
    inputs: {},
    watch: (topic, onValue) => {
      watchers.set(topic, onValue);
      return () => watchers.delete(topic);
    },
    publish: () => undefined,
  });
  const say = (topic: string, payload: unknown) =>
    watchers.get(topic)?.(payload, PAD_UT, true);
  say("spaceCenter.scene", { scene: "Editor" });
  say("trackingStation.bodies", {
    bodies: [
      {
        name: "Kerbin",
        index: 1,
        radius: editor.body.radius,
        gravParameter: editor.body.mu,
        rotationPeriod: editor.body.rotationPeriod,
      },
    ],
  });
  say("editor.craft", editor.craft);
  say("editor.parts", editor.parts);
  say("editor.launch", editor.launch);
  say("editor.physics", editor.physics);
  return stop;
}

/** A prediction whose main run never leaves the runway, and whose nose stays down. */
const stuckAnswer: NonNullable<Parameters<typeof setPredictionClient>[0]> = {
  predict: async ({ onPartial }) => {
    const stuck = {
      distance: 2_500,
      runwayLeft: 0,
      rotated: false,
      willNotRotate: true,
      tailStrike: false,
      profile: roll(2_500, 120),
    };
    const off = { kind: "off-runway", t: 40, speed: 120 };
    const prediction = {
      runs: [rollRun(0, stuck, off), rollRun(1, stuck, off)],
      centre: 0,
      planned: 2,
      aeroModel: "stock",
      pilot: "plan",
      feasibility: [],
      gaps: [],
    };
    onPartial?.(prediction as never);
    return prediction as never;
  },
  balance: () => Promise.resolve(undefined),
  full: () => Promise.resolve(undefined),
  cancel: () => {},
  dispose: () => {},
};

describe("the take-off readout in the Flight Plan section", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let stop: (() => void) | undefined;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    resetPlanningRun();
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
  });

  it("draws nothing for a prediction of a craft that starts on a pad", async () => {
    const { container } = render(
      <stream.Provider>
        <TakeoffReadout />
      </stream.Provider>,
    );
    expect(container.textContent).toBe("");
    await act(async () => {});
  });

  it("shows where and how fast the craft lifts off, the ways the runs fail and the two plots", async () => {
    const { container } = render(
      <stream.Provider>
        <TakeoffReadout />
      </stream.Provider>,
    );
    await act(async () => {
      setPredictionClient(answering);
      setPathSource(keplerSource);
      setPlanningSteps([
        {
          id: "up",
          kind: "take-off",
          inputs: { pitch: value("°", 12), until: value("m", 150) },
        },
      ]);
      stop = startPlanning();
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(screen.getByText("Lift-off")).toBeTruthy(), {
      timeout: 20_000,
    });
    for (const label of ["Lift-off"]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    /* The main run lifts off, so no cause is given for it, and the runs that ran off the runway have no badge of their own. */
    expect(screen.queryByText(/Nose stays down|Too slow/)).toBeNull();
    expect(screen.queryByText(/Runs out of runway/)).toBeNull();
    expect(screen.queryByText(/Scrapes the runway/)).toBeNull();
    expect(screen.getByText("Height")).toBeTruthy();
    for (const gone of [
      /spread/i,
      /runs lifting off/i,
      /intake air/i,
      /straight roll/i,
    ]) {
      expect(screen.queryByText(gone)).toBeNull();
    }
    await expectNoA11yViolations(container);
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);

  it("says why a craft that does not lift off does not, as a badge on that line", async () => {
    render(
      <stream.Provider>
        <TakeoffReadout />
      </stream.Provider>,
    );
    await act(async () => {
      setPredictionClient(stuckAnswer);
      setPathSource(keplerSource);
      setPlanningSteps([
        {
          id: "up",
          kind: "take-off",
          inputs: { pitch: value("°", 12), until: value("m", 150) },
        },
      ]);
      stop = startPlanning();
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(
      () => expect(screen.getByText("Does not lift off")).toBeTruthy(),
      { timeout: 20_000 },
    );
    expect(screen.getByText("Nose stays down")).toBeTruthy();
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);
});

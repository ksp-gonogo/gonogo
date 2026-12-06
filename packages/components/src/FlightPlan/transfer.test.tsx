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
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import editor from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "../FlightPlan";
import type { PlanPhase } from "./phases";
import type { PlanStep } from "./plan";
import { TransferReadout } from "./transfer";

const PAD_UT = 50_000;

const step: PlanStep = {
  id: "out",
  kind: "transfer",
  inputs: { to: "Mun", arrivalPeriapsis: value("m", 15_000) },
};

const phase: PlanPhase = {
  stepId: "out",
  kind: "transfer",
  label: "Transfer",
  from: PAD_UT + 300,
  to: PAD_UT + 300 + 6_000,
};

/** A client whose one run arrives where `arrival` says, or nowhere. */
const answering = (
  arrival: { body: string; periapsis: number } | undefined,
): NonNullable<Parameters<typeof setPredictionClient>[0]> => ({
  predict: async ({ onPartial }) => {
    const prediction = {
      runs: [
        {
          run: 0,
          weight: 0,
          draws: {},
          track: [],
          samples: [],
          stages: [],
          apex: { t: 0, altitude: 80_000 },
          outcome: { kind: "flying", t: 7_800 },
          steps: [],
          events: [],
          maxAngleOfAttack: 0,
          ...(arrival ? { arrival: { ...arrival, t: 7_800, speed: 800 } } : {}),
        },
      ],
      centre: 0,
      planned: 0,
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
});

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

/** The text of the value on the line labelled `label`. */
const lineOf = (label: string) =>
  screen.getByText(label).parentElement?.textContent?.replace(label, "") ?? "";

describe("the arrival figures on a Transfer step", () => {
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

  async function predicted(
    arrival: Parameters<typeof answering>[0],
    shown: PlanPhase | undefined,
  ) {
    const view = render(
      <stream.Provider>
        <TransferReadout step={step} phase={shown} />
      </stream.Provider>,
    );
    await act(async () => {
      setPredictionClient(answering(arrival));
      setPathSource(keplerSource);
      setPlanningSteps([step]);
      stop = startPlanning();
      await new Promise((r) => setTimeout(r, 0));
    });
    return view;
  }

  async function finish() {
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }

  it("shows the periapsis at the target and the time from the step's start to passing it", async () => {
    const { container } = await predicted(
      { body: "Mun", periapsis: 14_997 },
      phase,
    );
    await waitFor(() => expect(lineOf("Periapsis")).toMatch(/15\.0\s*km/), {
      timeout: 20_000,
    });
    expect(lineOf("Time to periapsis")).toMatch(/2\s*h\s*5\s*min/);
    await expectNoA11yViolations(container);
    await finish();
  }, 30_000);

  it.each([
    [
      "the run ended before the encounter",
      undefined,
      { ...phase, unmet: true as const },
    ],
    ["the prediction has not placed the step", undefined, undefined],
    [
      "the arrival is at another body",
      { body: "Minmus", periapsis: 9_000 },
      phase,
    ],
  ])(
    "holds both places with the null token when %s",
    async (_, arrival, shown) => {
      await predicted(arrival, shown);
      expect(lineOf("Periapsis")).toBe(NULL_DISPLAY);
      expect(lineOf("Time to periapsis")).toBe(NULL_DISPLAY);
      await finish();
    },
    30_000,
  );
});

import {
  defineUplinkClient,
  PerfBudget,
  registerStockBodies,
  resetPlanningRun,
  setPathSource,
  setPredictionClient,
} from "@ksp-gonogo/core";
import type {
  FramedRequest,
  FramedRun,
  Prediction,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { getModeSource, value } from "@ksp-gonogo/sitrep-sdk";
import { resetScreenModeForTests } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import editor from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "../FlightPlan";
import type { FlightPlan } from "./plan";
import { PlanAxisSteps, usePlanAxis } from "./planFigures";
import { resetPlanStoreCache, savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

const PAD_UT = 50_000;
const BOOT = "phase-test.boot.1";

type Client = NonNullable<Parameters<typeof setPredictionClient>[0]>;

const launch: FlightPlan = {
  id: "pad-up",
  name: "Pad launch",
  reserve: 0.1,
  steps: [
    {
      id: "go",
      kind: "launch",
      inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
    },
  ],
};

/** A prediction of one run that met each step at the second given for it, and flew on to `endsAt` seconds where one is given. */
const predictionOf = (
  reached: Readonly<Record<string, number>>,
  endsAt?: number,
) => ({
  runs: [
    {
      run: 0,
      weight: 0,
      draws: {},
      track: [],
      samples: [],
      ...(endsAt === undefined ? {} : { resources: [{ t: endsAt }] }),
      stages: [{ t: 2, stage: 1, activated: [], dropped: [] }],
      apex: { t: 20, altitude: 9_000 },
      outcome: { kind: "flying", t: 60 },
      steps: Object.entries(reached).map(([stepId, reachedAt]) => ({
        stepId,
        covered: true,
        reachedAt,
      })),
      events: [],
      maxAngleOfAttack: 0,
    },
  ],
  centre: 0,
  planned: 1,
  aeroModel: "stock",
  pilot: "plan",
  feasibility: Object.keys(reached).map((stepId) => ({
    stepId,
    met: 1,
    of: 1,
  })),
  gaps: [],
});

/** The planning source started as the hosting screen starts it, hearing the editor's craft and bodies. */
function startPlanning(): () => void {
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

/** The stretches the whole-plan figures draw their strip of steps from, in seconds into the prediction. */
function Stretches() {
  const { origin, phases, to } = usePlanAxis();
  return (
    <ul
      aria-label="Stretches"
      data-ends={to === undefined ? undefined : Math.round(to - origin)}
    >
      {phases.map((p, i) => (
        <li key={p.stepId}>
          {`${i > 0 ? ", " : ""}${p.label} ${Math.round(p.from - origin)} to ${Math.round(p.to - origin)}`}
        </li>
      ))}
    </ul>
  );
}

describe("a pinned step the prediction met", () => {
  const uplink = defineUplinkClient({
    id: "phase-test",
    version: "0.0.0-dev",
    name: "Phase Test",
    description: "A test Uplink.",
  });
  uplink.registerContribution({
    id: "phase-test-kind",
    contributes: "flight-plan.steps",
    compute: () => [
      {
        id: "phase-test.boot",
        name: "Boot file",
        group: "Phase test",
        pinned: true,
        inputs: { cpu: { label: "CPU", default: "" } },
      },
    ],
  });
  uplink.registerContribution({
    id: "phase-test-step",
    contributes: "flight-plan.pinned-steps",
    compute: () => [
      {
        id: BOOT,
        kind: "phase-test.boot",
        inputs: { cpu: "flight" },
        reason: "Remove it where it was set",
      },
    ],
  });
  uplink.registerContribution({
    id: "phase-test-meter",
    contributes: "flight-plan.step-meters",
    compute: () => [
      {
        step: "phase-test.boot",
        label: "Booted for",
        value: "",
        valueFor: ({ from, to }: { from: number; to: number }) =>
          `${Number((to - from).toFixed(2))} s`,
      },
    ],
  });

  let stream: ReturnType<typeof setupStreamFixture>;
  let stop: (() => void) | undefined;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    resetPlanningRun();
    resetPlanStoreCache();
    localStorage.clear();
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    setPathSource(keplerSource);
  });

  afterEach(() => {
    act(() => {
      stop?.();
      resetScreenModeForTests();
    });
    stop = undefined;
  });

  /** Shows the Flight Plan section, with `beside` next to it as a mode's pane holds its sections, and answers its prediction with the boot step met `at` seconds in. */
  async function predicted(at: number, beside?: ReactNode, endsAt?: number) {
    const asks: {
      steps: readonly string[];
      answer: (p: object) => void;
      partial: (p: object) => void;
    }[] = [];
    const client: Client = {
      predict: ((request: FramedRequest) =>
        new Promise<Prediction<FramedRun> | undefined>((resolve) => {
          asks.push({
            steps: request.input.plan.steps.map((s) => s.id),
            partial: (p) => request.onPartial?.(p as Prediction<FramedRun>),
            answer: (p) => resolve(p as Prediction<FramedRun>),
          });
        })) as Client["predict"],
      balance: () => Promise.resolve(undefined),
      full: () => Promise.resolve(undefined),
      cancel: () => undefined,
      dispose: () => undefined,
    };
    setPredictionClient(client);
    savePlan(launch);
    applyHere(EDITOR_CRAFT, launch.id);
    render(
      <stream.Provider>
        <ModalProvider>
          <FlightPlanSection />
          {beside}
        </ModalProvider>
      </stream.Provider>,
    );
    act(() => loadSave(stream.emit));
    await act(async () => {
      stream.emit("spaceCenter.scene", { scene: "Editor" });
      stop = startPlanning();
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(asks).toHaveLength(1));
    expect(asks[0].steps).toEqual([BOOT, "go"]);
    await act(async () => {
      const done = predictionOf({ [BOOT]: at, go: 30 }, endsAt);
      asks[0].partial(done);
      asks[0].answer(done);
    });
  }

  it.each([
    ["the moment the run began", 0],
    ["a little into the run", 0.04],
  ])("opens to its readings when it was met %s", async (_when, at) => {
    await predicted(at);

    fireEvent.click(
      await screen.findByRole("button", { name: "Open step 1 figures" }),
    );
    expect(await screen.findByText("Booted for")).toBeInTheDocument();
    expect(screen.getByText(`${at} s`)).toBeInTheDocument();
    expect(screen.queryByText("Not reached in the prediction")).toBeNull();
    await act(async () => {});
  });

  it("has its stretch among the steps a whole-plan figure draws when it took time", async () => {
    await predicted(
      12,
      <PlanAxisSteps>
        <Stretches />
      </PlanAxisSteps>,
    );

    await waitFor(() =>
      expect(screen.getByRole("list", { name: "Stretches" }).textContent).toBe(
        "Boot file 0 to 12, Launch 12 to 30",
      ),
    );
    await act(async () => {});
  });

  it("gives a whole-plan figure an axis that runs to the end of the prediction, past the last step met", async () => {
    await predicted(
      12,
      <PlanAxisSteps>
        <Stretches />
      </PlanAxisSteps>,
      90,
    );

    await waitFor(() =>
      expect(
        screen
          .getByRole("list", { name: "Stretches" })
          .getAttribute("data-ends"),
      ).toBe("90"),
    );
    expect(screen.getByRole("list", { name: "Stretches" }).textContent).toBe(
      "Boot file 0 to 12, Launch 12 to 30",
    );
    await act(async () => {});
  });
});

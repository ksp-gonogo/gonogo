import {
  DashboardItemContext,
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
import { setModeLayer } from "@ksp-gonogo/sitrep-client";
import {
  clearPredictionModels,
  getModeSource,
  registerPredictionModel,
  type SectionStatus,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  resetScreenModeForTests,
  TelemetryOverlayProvider,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@ksp-gonogo/test-utils";
import { ContributionsProvider, ModalProvider } from "@ksp-gonogo/ui-kit";
import { useCallback, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import editor from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "../FlightPlan";
import { FlightPlanComponent } from "./index";
import { PlanPinnedSlotContext } from "./pinnedSlot";
import type { FlightPlan } from "./plan";
import {
  readFlightPlanSet,
  resetPlanStoreCache,
  savePlan,
  updatePlan,
} from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

const PAD_UT = 50_000;

type Client = NonNullable<Parameters<typeof setPredictionClient>[0]>;
type Predict = Client["predict"];

/** A client that is asked and never answers. */
const silent: Client = {
  predict: (() => new Promise(() => undefined)) as Predict,
  balance: () => Promise.resolve(undefined),
  full: () => Promise.resolve(undefined),
  cancel: () => undefined,
  dispose: () => undefined,
};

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

/** One run of a prediction that flew `steps`, meeting each of `met` and reaching none of the rest. */
const runOf = (
  run: number,
  steps: readonly string[],
  met: readonly string[],
  events: readonly unknown[] = [],
) => ({
  run,
  weight: run === 0 ? 0 : 1,
  draws: {},
  track: [],
  samples: [],
  stages: [{ t: 2, stage: 1, activated: [], dropped: [] }],
  apex: { t: 20, altitude: 9_000 },
  outcome: {
    kind: "impact",
    t: 60,
    latitude: -0.1,
    longitude: -74,
    speed: 212,
  },
  steps: steps.map((stepId) => ({
    stepId,
    covered: true,
    ...(met.includes(stepId) ? { reachedAt: 30 } : {}),
  })),
  events,
  maxAngleOfAttack: 0,
});

/** A prediction of `planned` runs, of which those given have flown, every one meeting the steps in `met`. */
const predictionOf = (
  steps: readonly string[],
  met: readonly string[],
  flown: number,
  planned: number,
  events: readonly unknown[] = [],
) => ({
  runs: Array.from({ length: flown }, (_, i) => runOf(i, steps, met, events)),
  centre: 0,
  planned,
  aeroModel: "stock",
  pilot: "plan",
  /* As the prediction counts: the drawn runs once any has flown, without the main run, and the main run alone until then. */
  feasibility: steps.map((stepId) => {
    const of = flown > 1 ? flown - 1 : flown;
    return {
      stepId,
      met: met.includes(stepId) ? of : 0,
      of,
      ...(flown > 1 ? { drawn: true as const } : {}),
    };
  }),
  gaps: [],
});

/**
 * What the pane is built of, without its words: each element's tag and role
 * and the elements in it. jsdom lays nothing out, so a pane whose shape this
 * gives the same draws its boxes in the same places.
 */
/** The section under a heading that shows what it reports: its state, and the work under way beside it. */
function Headed({
  reportStatus,
}: {
  reportStatus?: (status: SectionStatus | undefined) => void;
}) {
  const [status, setStatus] = useState<SectionStatus | undefined>();
  const report = useCallback(
    (next: SectionStatus | undefined) => {
      setStatus(next);
      reportStatus?.(next);
    },
    [reportStatus],
  );
  return (
    <>
      <div data-testid="pane-heading">
        <span>{status?.label}</span>
        <span>{status?.progress}</span>
      </div>
      <FlightPlanSection reportStatus={report} />
    </>
  );
}

function shapeOf(element: Element): string {
  const role = element.getAttribute("role");
  return `<${element.tagName.toLowerCase()}${role ? ` ${role}` : ""}>${[
    ...element.children,
  ]
    /* The dashboard tile beside the pane is not the pane: its header drops its badge for a plan on plan. */
    .filter((child) => child.getAttribute("data-testid") !== "plan-tile")
    .map(shapeOf)
    .join("")}</>`;
}

/** A client the test answers by hand: each ask is kept, with the steps it was asked to fly. */
/** Text with the kit's unbreakable spaces, between a figure and its unit, read as plain ones. */
const spaced = (text: string | null) => text?.replace(/[\u00a0\u202f]/g, " ");

/** The row of the plan's step `n`, counted from 1: the smallest element holding both its remove control and its name. */
function step(n: number): HTMLElement {
  const remove = screen.getByRole("button", { name: `Remove step ${n}` });
  const names = ["Launch", "Reach orbit"];
  let row: HTMLElement | null = remove.parentElement;
  while (
    row &&
    !names.some((name) =>
      within(row as HTMLElement).queryByRole("button", { name }),
    )
  )
    row = row.parentElement;
  if (!row) throw new Error(`no row for step ${n}`);
  return row;
}

function byHand() {
  const asks: {
    steps: readonly string[];
    partial: (p: object) => void;
    flown: (run: number, seconds: number, ended: boolean) => void;
    answer: (p: object) => void;
  }[] = [];
  const predict = (request: FramedRequest) =>
    new Promise<Prediction<FramedRun> | undefined>((resolve) => {
      asks.push({
        steps: request.input.plan.steps.map((s) => s.id),
        partial: (p) => request.onPartial?.(p as Prediction<FramedRun>),
        flown: (run, seconds, ended) => request.onFlown?.(run, seconds, ended),
        answer: (p) => resolve(p as Prediction<FramedRun>),
      });
    });
  const client: Client = {
    predict: predict as Predict,
    balance: () => Promise.resolve(undefined),
    full: () => Promise.resolve(undefined),
    cancel: () => undefined,
    dispose: () => undefined,
  };
  return { client, asks };
}

/** The planning source started as the hosting screen starts it, hearing the editor's craft and bodies, all but the topics `unheard` names. */
function startPlanning(unheard: readonly string[] = []): () => void {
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
  const say = (topic: string, payload: unknown) => {
    if (!unheard.includes(topic)) watchers.get(topic)?.(payload, PAD_UT, true);
  };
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

/** A model whose engine rules say how the first engine's propellant settles, as an engine mod's model does. */
function registerUllageModel(): void {
  registerPredictionModel({
    id: "test.ullage",
    deps: ["editor.parts"],
    build: () => ({
      id: "test.ullage",
      engines: [
        {
          partId: editor.parts.parts[0].id,
          ullage: {
            settings: {
              stabilityPower: 0.5,
              naturalDiffusionAccThreshold: 0.005,
              naturalDiffusionRateX: 0.05,
              naturalDiffusionRateY: 0.06,
              translateAxialCoefficientX: 0.3,
              translateAxialCoefficientY: 1.5,
              translateSidewayCoefficientX: 0.05,
              translateSidewayCoefficientY: 0.03,
              rotateYawPitchCoefficientX: 0.018,
              rotateYawPitchCoefficientY: 0.012,
              rotateRollCoefficientX: 0.018,
              rotateRollCoefficientY: 0.024,
            },
          },
        },
      ],
    }),
  });
}

describe("the Flight Plan's planning pane", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let stop: (() => void) | undefined;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    resetPlanningRun();
    resetPlanStoreCache();
    clearPredictionModels();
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
    clearPredictionModels();
  });

  /** The element a pane would hold under its scroller, when a test gives the editor one. */
  let pinnedSlot: HTMLElement | null = null;

  const open = async (
    plan: FlightPlan,
    client: Client = silent,
    reportStatus?: (status: SectionStatus | undefined) => void,
    unheard: readonly string[] = [],
  ) => {
    setPredictionClient(client);
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
    const view = render(
      <stream.Provider>
        <ModalProvider>
          <PlanPinnedSlotContext.Provider value={pinnedSlot}>
            <Headed reportStatus={reportStatus} />
          </PlanPinnedSlotContext.Provider>
          <DashboardItemContext.Provider value={{ instanceId: "plan-tile" }}>
            <div data-testid="plan-tile">
              <FlightPlanComponent config={{}} id="plan-tile" h={12} />
            </div>
          </DashboardItemContext.Provider>
        </ModalProvider>
      </stream.Provider>,
    );
    act(() => loadSave(stream.emit));
    await act(async () => {
      stream.emit("spaceCenter.scene", { scene: "Editor" });
      stop = startPlanning(unheard);
      await new Promise((r) => setTimeout(r, 0));
    });
    return view;
  };

  describe("the Δv the prediction used", () => {
    const toOrbit: FlightPlan = {
      ...launch,
      steps: [
        ...launch.steps,
        {
          id: "orbit",
          kind: "reach-orbit",
          inputs: { body: "Kerbin", periapsis: value("km", 80) },
        },
      ],
    };

    it("is kept on the steps it flew, without asking for the run again", async () => {
      const { client, asks } = byHand();
      await open(toOrbit, client);
      await waitFor(() => expect(asks).toHaveLength(1));
      const flown = predictionOf(["go", "orbit"], ["go", "orbit"], 3, 3);
      const used = (median: number) => ({ median, min: median, max: median });
      await act(async () =>
        asks[0].answer({
          ...flown,
          feasibility: flown.feasibility.map((f) => ({
            ...f,
            dvUsed: used(f.stepId === "go" ? 900 : 2_300),
          })),
        }),
      );
      await waitFor(() =>
        expect(
          readFlightPlanSet().plans[0]?.steps.map((s) =>
            s.needsDv?.in("m/s").valueOf(),
          ),
        ).toEqual([900, 2_300]),
      );
      await act(async () => {});
      expect(asks).toHaveLength(1);
    });
  });

  describe("Add step", () => {
    it("leaves out settling propellant where no model in force settles it", async () => {
      await open(launch);
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "+ Launch" })).toBeTruthy(),
      );
      expect(
        screen.queryByRole("button", { name: "+ Settle propellant" }),
      ).toBeNull();
      await act(async () => {});
    });

    it("offers settling propellant where a model in force settles it", async () => {
      registerUllageModel();
      await open(launch);
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "+ Settle propellant" }),
        ).toBeTruthy(),
      );
      await act(async () => {});
    });

    it("keeps a settle step a plan already holds", async () => {
      await open({
        ...launch,
        steps: [
          ...launch.steps,
          {
            id: "settle-propellant-2",
            kind: "settle-propellant",
            inputs: {
              source: "RCS",
              duration: value("s", 5),
              count: 1,
            },
          },
        ],
      });
      await waitFor(() =>
        expect(
          screen.getAllByRole("button", { name: /Settle propellant/ }).length,
        ).toBeGreaterThan(0),
      );
      expect(
        screen.queryByRole("button", { name: "+ Settle propellant" }),
      ).toBeNull();
      await act(async () => {});
    });
  });

  describe("the Add step list", () => {
    it("is drawn in the pane's pinned section, closed, when the pane has one", async () => {
      pinnedSlot = document.createElement("div");
      document.body.append(pinnedSlot);
      try {
        await open(launch);
        const toggle = await screen.findByRole("button", { name: "Add step" });
        expect(pinnedSlot.contains(toggle)).toBe(true);
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        fireEvent.click(toggle);
        expect(
          within(pinnedSlot).getByRole("button", { name: "+ Launch" }),
        ).toBeTruthy();
        await act(async () => {});
      } finally {
        pinnedSlot.remove();
        pinnedSlot = null;
      }
    });

    it("opens by default and folds away under its own Add step control", async () => {
      await open(launch);
      const toggle = await screen.findByRole("button", { name: "Add step" });
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(screen.getByRole("button", { name: "+ Launch" })).toBeTruthy();
      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(screen.queryByRole("button", { name: "+ Launch" })).toBeNull();
      await act(async () => {});
    });

    it("closes once a step is added, and keeps the screen's choice as it was", async () => {
      await open(launch);
      const toggle = await screen.findByRole("button", { name: "Add step" });
      fireEvent.click(screen.getByRole("button", { name: "+ Launch" }));
      expect(toggle.isConnected).toBe(true);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(toggle);
      expect(localStorage.getItem("gonogo.flightPlan.addStepOpen")).toBeNull();
      await act(async () => {});
    });

    it("reads Add step once, on its control, with the filter box still named by it", async () => {
      await open(launch);
      await screen.findByRole("button", { name: "Add step" });
      const drawn = screen
        .getAllByText(/^add step$/i)
        .filter((el) => getComputedStyle(el).position !== "absolute");
      expect(drawn).toHaveLength(1);
      expect(drawn[0].closest("button")).toBeTruthy();
      expect(screen.getByRole("searchbox", { name: "Add step" })).toBeTruthy();
      await act(async () => {});
    });

    it("stays as this screen last left it", async () => {
      const first = await open(launch);
      fireEvent.click(await screen.findByRole("button", { name: "Add step" }));
      act(() => stop?.());
      stop = undefined;
      first.unmount();
      await open(launch);
      const toggle = await screen.findByRole("button", { name: "Add step" });
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(screen.queryByRole("button", { name: "+ Launch" })).toBeNull();
      await act(async () => {});
    });
  });

  describe("an input that names a body", () => {
    const toOrbit = (body: string): FlightPlan => ({
      ...launch,
      steps: [
        ...launch.steps,
        {
          id: "reach-orbit-2",
          kind: "reach-orbit",
          inputs: { body, periapsis: value("km", 80) },
        },
      ],
    });

    it("says a body no body is named for is not known, rather than leaving the step out", async () => {
      await open(toOrbit("kerbin"));
      await screen.findByText('No body named "kerbin"');
      expect(screen.getAllByText("Not known").length).toBeGreaterThan(0);
      await act(async () => {});
    });

    it("says nothing of a body the tracking station knows", async () => {
      await open(toOrbit("Kerbin"));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "+ Launch" })).toBeTruthy(),
      );
      expect(screen.queryByText(/No body named/)).toBeNull();
      await act(async () => {});
    });

    it("offers the known bodies and keeps a body typed in another case in the body's own spelling", async () => {
      await open(toOrbit("Kerbin"));
      fireEvent.click(
        await screen.findByRole("button", { name: "Reach orbit" }),
      );
      const dialog = await screen.findByRole("dialog");
      const field = within(dialog).getByRole("combobox", { name: "Body" });
      fireEvent.focus(field);
      expect(
        within(dialog).getByRole("option", { name: "Kerbin" }),
      ).toBeTruthy();
      fireEvent.change(field, { target: { value: "kerbin" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(
          readFlightPlanSet().plans.find((p) => p.id === launch.id)?.steps[1]
            ?.inputs.body,
        ).toBe("Kerbin"),
      );
      await act(async () => {});
    });
  });

  describe("an input with names to suggest", () => {
    const withStep = (step: FlightPlan["steps"][number]): FlightPlan => ({
      ...launch,
      steps: [...launch.steps, step],
    });

    it("offers the known bodies for a Pick target step and advises on a name it does not know, which still saves", async () => {
      await open(
        withStep({
          id: "target-2",
          kind: "target",
          inputs: { target: "Kerbin" },
        }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Pick target" }),
      );
      const dialog = await screen.findByRole("dialog");
      const field = within(dialog).getByRole("combobox", { name: "Target" });
      fireEvent.focus(field);
      expect(
        within(dialog).getByRole("option", { name: "Kerbin" }),
      ).toBeTruthy();
      expect(within(dialog).queryByText(/No body or craft named/)).toBeNull();
      fireEvent.change(field, { target: { value: "Moon" } });
      expect(
        within(dialog).getByText('No body or craft named "Moon"'),
      ).toBeTruthy();
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(
          readFlightPlanSet().plans.find((p) => p.id === launch.id)?.steps[1]
            ?.inputs.target,
        ).toBe("Moon"),
      );
      expect(
        await screen.findByText('No body or craft named "Moon"'),
      ).toBeTruthy();
      await act(async () => {});
    });

    it("offers the plan's Maneuver steps for a Wait until a maneuver node and advises on a node the plan does not hold", async () => {
      await open({
        ...launch,
        steps: [
          ...launch.steps,
          {
            id: "maneuver-2",
            kind: "maneuver",
            inputs: { at: value("s", 600), prograde: value("m/s", 10) },
          },
          {
            id: "wait-3",
            kind: "wait",
            inputs: { until: "maneuver node", node: 1 },
          },
        ],
      });
      fireEvent.click(await screen.findByRole("button", { name: "Wait" }));
      const dialog = await screen.findByRole("dialog");
      const field = within(dialog).getByRole("combobox", { name: "Node" });
      fireEvent.focus(field);
      expect(within(dialog).getByRole("option", { name: "1" })).toBeTruthy();
      expect(within(dialog).queryByText(/No maneuver node/)).toBeNull();
      fireEvent.change(field, { target: { value: "2" } });
      expect(within(dialog).getByText("No maneuver node 2")).toBeTruthy();
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(
          readFlightPlanSet().plans.find((p) => p.id === launch.id)?.steps[2]
            ?.inputs.node,
        ).toBe(2),
      );
      await act(async () => {});
    });
  });

  describe("while a prediction is flown", () => {
    const heading = () => screen.getByTestId("pane-heading");
    it("says it is simulating, with the share of runs flown once a batch is back", async () => {
      const { client, asks } = byHand();
      await open(launch, client);
      await waitFor(() => expect(asks).toHaveLength(1));
      expect(await within(heading()).findByText("Simulating")).toBeTruthy();
      await act(async () => {
        asks[0].partial(predictionOf(["go"], ["go"], 1, 97));
      });
      expect(
        await within(heading()).findByText(/^Simulating 1%$/),
      ).toBeTruthy();
      await act(async () => {
        const done = predictionOf(["go"], ["go"], 97, 97);
        asks[0].partial(done);
        asks[0].answer(done);
      });
      await waitFor(() =>
        expect(within(heading()).queryByText(/^Simulating/)).toBeNull(),
      );
    });

    it("counts each run still flying as the part of the main run's length it has flown", async () => {
      const { client, asks } = byHand();
      await open(launch, client);
      await waitFor(() => expect(asks).toHaveLength(1));
      /* Runs flown before the main run has ended have no length to be measured against yet. */
      await act(async () => {
        for (let run = 1; run <= 24; run++) asks[0].flown(run, 100, false);
      });
      expect(await within(heading()).findByText("Simulating")).toBeTruthy();
      await act(async () => {
        asks[0].flown(0, 200, true);
        asks[0].partial(predictionOf(["go"], ["go"], 1, 97));
      });
      /* The main run, and 24 runs each half flown: 13 of 97. */
      expect(
        await within(heading()).findByText(/^Simulating 13%$/),
      ).toBeTruthy();
      await act(async () => {
        for (let run = 1; run <= 24; run++) asks[0].flown(run, 400, false);
      });
      /* A run flying past the main run's length is not yet a whole run: 1 + 24 x 0.95 of 97. */
      expect(
        await within(heading()).findByText(/^Simulating 25%$/),
      ).toBeTruthy();
      await act(async () => {
        for (let run = 1; run <= 24; run++) asks[0].flown(run, 400, true);
        asks[0].flown(25, 20, false);
        asks[0].flown(25, 10, false);
      });
      expect(
        await within(heading()).findByText(/^Simulating 26%$/),
      ).toBeTruthy();
    });

    it("says how long the main run has flown until it is back, then the share of runs flown", async () => {
      const { client, asks } = byHand();
      await open(launch, client);
      await waitFor(() => expect(asks).toHaveLength(1));
      await act(async () => asks[0].flown(0, 130, false));
      expect(
        spaced(within(heading()).getByText(/^Simulating T\+/).textContent),
      ).toBe("Simulating T+2min 10s");
      await act(async () => {
        asks[0].flown(0, 200, true);
        asks[0].partial(predictionOf(["go"], ["go"], 1, 97));
      });
      expect(within(heading()).getByText(/^Simulating 1%$/)).toBeTruthy();
    });

    it("says how far the next prediction is beside one that is out of date, which stays on show", async () => {
      const { client, asks } = byHand();
      await open(launch, client);
      await waitFor(() => expect(asks).toHaveLength(1));
      await act(async () => {
        const done = predictionOf(["go"], [], 3, 3);
        asks[0].partial(done);
        asks[0].answer(done);
      });
      fireEvent.click(screen.getByRole("button", { name: "+ Land" }));
      await waitFor(() => expect(asks).toHaveLength(2));
      await act(async () => asks[1].flown(0, 130, false));
      expect(
        within(heading()).getByText(/^Out of date · Simulating T\+/),
      ).toBeTruthy();
      expect(within(step(1)).getByText("Likely to fail")).toBeTruthy();
    });

    it("says Simulating in place of On plan while runs still fly, and no word once they are done", async () => {
      const { client, asks } = byHand();
      const said: (SectionStatus | undefined)[] = [];
      await open(launch, client, (status) => said.push(status));
      await waitFor(() => expect(asks).toHaveLength(1));
      await waitFor(() =>
        expect(said.at(-1)).toMatchObject({
          label: "Simulating",
          progress: "",
        }),
      );
      await act(async () => {
        asks[0].partial(predictionOf(["go"], ["go"], 33, 97));
      });
      await waitFor(() =>
        expect(spaced(said.at(-1)?.label ?? null)).toBe("Simulating 34%"),
      );
      expect(said.at(-1)?.progress ?? "").toBe("");
      await act(async () => {
        const done = predictionOf(["go"], ["go"], 97, 97);
        asks[0].partial(done);
        asks[0].answer(done);
      });
      await waitFor(() =>
        expect(said.at(-1)).toMatchObject({ label: "", progress: "" }),
      );
      expect(said.map((s) => s?.label)).not.toContain("On plan");
    });

    it("says Simulating beside a failing verdict while runs still fly", async () => {
      const { client, asks } = byHand();
      const said: (SectionStatus | undefined)[] = [];
      await open(launch, client, (status) => said.push(status));
      await waitFor(() => expect(asks).toHaveLength(1));
      await act(async () => {
        asks[0].partial(predictionOf(["go"], [], 33, 97));
      });
      await waitFor(() =>
        expect(said.at(-1)?.label).toMatch(/^Exp\. fail at step 1$/),
      );
      expect(spaced(said.at(-1)?.progress ?? null)).toBe("Simulating 34%");
    });

    it("has the dashboard tile say Simulating beside its verdict while runs still fly", async () => {
      const { client, asks } = byHand();
      await open(launch, client);
      await waitFor(() => expect(asks).toHaveLength(1));
      await act(async () => {
        asks[0].partial(predictionOf(["go"], [], 33, 97));
      });
      const tile = () => screen.getByTestId("plan-tile");
      await waitFor(() =>
        expect(within(tile()).getByText(/^Exp\. fail at step 1$/)).toBeTruthy(),
      );
      expect(within(tile()).getByText(/^Simulating 34%$/)).toBeTruthy();
    });

    it("claims no verdict in the pane or the tile before anything of the plan has been predicted", async () => {
      const said: (string | undefined)[] = [];
      await open(launch, silent, (status) => said.push(status?.label), [
        "editor.physics",
      ]);
      const tile = () => screen.getByTestId("plan-tile");
      await waitFor(() =>
        expect(within(tile()).getByText("Simulating")).toBeTruthy(),
      );
      expect(within(tile()).queryByText("On plan")).toBeNull();
      expect(within(heading()).getByText("Simulating")).toBeTruthy();
      expect(said).not.toContain("On plan");
    });

    it("has the dashboard tile say Simulating while the prediction is not back, and never On plan while planning", async () => {
      const { client, asks } = byHand();
      await open(launch, client);
      await waitFor(() => expect(asks).toHaveLength(1));
      const tile = () => screen.getByTestId("plan-tile");
      await waitFor(() =>
        expect(within(tile()).getByText("Simulating")).toBeTruthy(),
      );
      expect(within(tile()).queryByText("On plan")).toBeNull();
      await act(async () => {
        const done = predictionOf(["go"], ["go"], 3, 3);
        asks[0].partial(done);
        asks[0].answer(done);
      });
      await waitFor(() =>
        expect(within(tile()).queryByText(/^Simulating/)).toBeNull(),
      );
      expect(within(tile()).queryByText("On plan")).toBeNull();
    });

    it("keeps the last prediction on show while the next is flown, a step added since not known", async () => {
      const { client, asks } = byHand();
      await open(launch, client);
      await waitFor(() => expect(asks).toHaveLength(1));
      await act(async () => {
        const done = predictionOf(["go"], [], 3, 3);
        asks[0].partial(done);
        asks[0].answer(done);
      });
      await waitFor(() =>
        expect(within(step(1)).getByText("Likely to fail")).toBeTruthy(),
      );
      fireEvent.click(screen.getByRole("button", { name: "+ Reach orbit" }));
      expect(await within(heading()).findByText("Out of date")).toBeTruthy();
      await waitFor(() => expect(asks).toHaveLength(2));
      expect(
        within(heading()).getByText("Out of date · Simulating"),
      ).toBeTruthy();
      expect(within(step(1)).getByText("Likely to fail")).toBeTruthy();
      expect(within(step(2)).getByText("Not known")).toBeTruthy();
      await act(async () => {
        asks[1].partial(predictionOf(asks[1].steps, [], 1, 3));
      });
      await waitFor(() =>
        expect(within(step(2)).getByText("Likely to fail")).toBeTruthy(),
      );
      expect(within(heading()).getByText(/^Simulating 33%$/)).toBeTruthy();
    });

    it("keeps the pane's shape from one prediction to the next, and claims no verdict for a prediction out of date or not yet back", async () => {
      const { client, asks } = byHand();
      const said: (string | undefined)[] = [];
      const view = await open(launch, client, (status) =>
        said.push(status?.label),
      );
      await waitFor(() => expect(asks).toHaveLength(1));
      const before = shapeOf(view.container);
      /* The heading claims no verdict from the time the prediction is asked for until it is back. */
      await waitFor(() => expect(said.at(-1)).toBe("Simulating"));
      const asked = said.length - 1;
      await act(async () => {
        const done = predictionOf(["go"], ["go"], 3, 3);
        asks[0].partial(done);
        asks[0].answer(done);
      });
      await waitFor(() => expect(said.at(-1)).toBe(""));
      expect(said).not.toContain("On plan");
      const shown = shapeOf(view.container);
      expect(shown).toEqual(before);
      act(() =>
        updatePlan(launch.id, (p) => ({
          ...p,
          steps: p.steps.map((s) => ({
            ...s,
            inputs: { ...s.inputs, clearAltitude: value("m", 12_000) },
          })),
        })),
      );
      expect(await within(heading()).findByText("Out of date")).toBeTruthy();
      expect(said.at(-1)).toBe("Out of date");
      expect(shapeOf(view.container)).toEqual(shown);
      await waitFor(() => expect(asks).toHaveLength(2));
      expect(
        within(heading()).getByText("Out of date · Simulating"),
      ).toBeTruthy();
      expect(shapeOf(view.container)).toEqual(shown);
      await act(async () => {
        const done = predictionOf(["go"], ["go"], 3, 3);
        asks[1].partial(done);
        asks[1].answer(done);
      });
      await waitFor(() => expect(said.at(-1)).toBe(""));
      expect(
        within(heading()).queryByText(/Out of date|Simulating/),
      ).toBeNull();
      expect(shapeOf(view.container)).toEqual(shown);
    });
  });

  describe("a pinned step whose script the prediction runs", () => {
    const BOOT = "pane-test.boot";
    const uplink = defineUplinkClient({
      id: "pane-test",
      version: "0.0.0-dev",
      name: "Pane Test",
      description: "A test Uplink.",
    });
    uplink.registerContribution({
      id: "pane-test-kind",
      contributes: "flight-plan.steps",
      compute: () => [
        {
          id: BOOT,
          name: "Boot file",
          group: "Pane test",
          pinned: true,
          inputs: {},
        },
      ],
    });
    uplink.registerContribution({
      id: "pane-test-step",
      contributes: "flight-plan.pinned-steps",
      compute: () =>
        aboard
          ? [{ id: "boot", kind: BOOT, inputs: {}, reason: "Remove it there" }]
          : null,
    });
    /* The step is on the craft for these tests alone. */
    let aboard = false;
    beforeEach(() => {
      aboard = true;
    });
    afterEach(() => {
      aboard = false;
      act(() => setModeLayer(undefined));
    });

    const event = (t: number, more: object) => ({
      t,
      kind: "note",
      text: "launch.ks",
      source: "launch.ks",
      runner: "main",
      startedBy: "boot",
      ...more,
    });
    const waits = event(1, {
      text: "launch.ks waits for staging",
      waits: "staging",
    });

    it.each([
      ["still waits when the run ends", [waits], false],
      [
        "ends after the moment on screen",
        [waits, event(200, { ends: true })],
        false,
      ],
      [
        "has ended by the moment on screen",
        [event(1, {}), event(50, { ends: true })],
        true,
      ],
    ])("reads Done only once its script has ended: one that %s", async (_what, events, done) => {
      const { client, asks } = byHand();
      setPredictionClient(client);
      savePlan(launch);
      applyHere(EDITOR_CRAFT, launch.id);
      const planned = setupStreamFixture({
        pinnedUt: PAD_UT + 100,
        suspendFrames: true,
      });
      const view = render(
        <stream.Provider>
          <planned.Provider>
            <span />
          </planned.Provider>
          <TelemetryOverlayProvider
            overlay={{
              mode: "planning",
              topics: ["vessel", "dv"],
              client: planned.client,
              store: planned.store,
            }}
          >
            <ContributionsProvider
              slots={["flight-plan.steps", "flight-plan.pinned-steps"]}
            >
              <ModalProvider>
                <Headed />
                <DashboardItemContext.Provider value={{ instanceId: "t" }}>
                  <div data-testid="plan-tile">
                    <FlightPlanComponent config={{}} id="t" h={14} />
                  </div>
                </DashboardItemContext.Provider>
              </ModalProvider>
            </ContributionsProvider>
          </TelemetryOverlayProvider>
        </stream.Provider>,
      );
      act(() => loadSave(stream.emit));
      await act(async () => {
        stream.emit("spaceCenter.scene", { scene: "Editor" });
        stop = startPlanning();
        await new Promise((r) => setTimeout(r, 0));
      });
      await waitFor(() => expect(asks.at(-1)?.steps).toEqual(["boot", "go"]));
      await act(async () => {
        const p = predictionOf(["boot", "go"], ["boot"], 97, 97, events);
        asks.at(-1)?.partial(p);
        asks.at(-1)?.answer(p);
      });
      act(() => {
        setModeLayer({
          mode: "planning",
          entry: 1,
          modelled: true,
          frames: [],
          steps: [
            { id: "boot", kind: BOOT, fromUt: PAD_UT, toUt: PAD_UT + 1 },
            {
              id: "go",
              kind: "launch",
              fromUt: PAD_UT + 1,
              toUt: PAD_UT + 300,
              unmet: true,
            },
          ],
        });
        planned.emit(
          "vessel.identity",
          {
            vesselId: "v1",
            situation: 6,
            parentBodyIndex: 1,
            launchUt: PAD_UT,
          },
          { validAt: PAD_UT, deliveredAt: 10_000 },
        );
      });
      await act(async () => {});
      const tile = within(view.getByTestId("plan-tile"));
      expect(tile.getByText("Boot file")).toBeTruthy();
      /* The launch is not met, so the boot step is the only one that can be done. */
      expect(tile.queryAllByText("Done")).toHaveLength(done ? 1 : 0);
      /* The pane judges the whole flight ahead, so it calls no step done. */
      expect(screen.getAllByText("Boot file")).toHaveLength(2);
      expect(screen.queryAllByText("Done")).toHaveLength(done ? 1 : 0);
    });
  });

  describe("a step a script touches", () => {
    const flown = async (events: readonly unknown[]) => {
      const { client, asks } = byHand();
      await open(launch, client);
      await waitFor(() => expect(asks).toHaveLength(1));
      await act(async () => {
        const done = predictionOf(["go"], [], 97, 97, events);
        asks[0].partial(done);
        asks[0].answer(done);
      });
      return within(step(1));
    };

    it("reads Stalls where the pilot stalls on it, with the script and what it waits for", async () => {
      const row = await flown([
        {
          t: 3,
          kind: "note",
          text: "",
          step: "go",
          stalls: true,
          source: "boot/agwait.ks",
          waits: "action group 1",
        },
      ]);
      await row.findByText("Stalls");
      expect(row.getByText("action group 1")).toBeTruthy();
      expect(row.getByText("boot/agwait.ks")).toBeTruthy();
      expect(row.queryByText("Likely to fail")).toBeNull();
    });

    const tile = () => within(screen.getByTestId("plan-tile"));
    /* The script holding the throttle when it stops, as one flying the craft does. */
    const held = {
      t: 0,
      kind: "throttle",
      text: "",
      source: "boot/launch.ks",
      holds: ["throttle"],
    };
    const failed = {
      holds: [],
      ends: true,
      t: 3,
      kind: "error",
      text: "boot/launch.ks, line 5: Tried to push Infinity into the stack.",
      source: "boot/launch.ks",
      line: 5,
    };

    it("reads Error on the step a script stops in, with its file and line in place of the step's verdict", async () => {
      const row = await flown([held, failed]);
      await row.findByText("Error");
      /* The error's row speaks for the script, so what it held before is not said as well. */
      expect(row.queryByText(/^flies/)).toBeNull();
      expect(row.getByText("boot/launch.ks")).toBeTruthy();
      expect(row.getByText("line 5")).toBeTruthy();
      expect(row.queryByText("Likely to fail")).toBeNull();
    });

    it("has a row for each line a file stops at on one step", async () => {
      const complaints = vi.spyOn(console, "error");
      const row = await flown([
        held,
        failed,
        { ...held, t: 3.5 },
        { ...failed, t: 4, line: 9 },
      ]);
      await row.findByText("line 9");
      expect(row.getByText("line 5")).toBeTruthy();
      expect(
        complaints.mock.calls.filter((c) => String(c[0]).includes("same key")),
      ).toEqual([]);
      complaints.mockRestore();
    });

    it("leaves the step in flight its own verdict where the script held nothing as it stopped", async () => {
      const row = await flown([failed]);
      await row.findByText("Likely to fail");
      expect(row.queryByText("Error")).toBeNull();
      expect(row.queryByText("line 5")).toBeNull();
      expect(tile().queryByText("Error")).toBeNull();
    });

    it("reads Error on a step that stalls on a script that stopped on one", async () => {
      const row = await flown([
        failed,
        {
          t: 3,
          kind: "note",
          text: "",
          step: "go",
          stalls: true,
          source: "boot/launch.ks",
        },
      ]);
      await waitFor(() => expect(row.getAllByText("Error")).toHaveLength(1));
      expect(row.queryByText("Stalls")).toBeNull();
    });

    it("reads Stalls on the tile too, in place of the step's verdict and with the reason row", async () => {
      await flown([
        {
          t: 3,
          kind: "note",
          text: "",
          step: "go",
          stalls: true,
          source: "boot/agwait.ks",
          waits: "action group 1",
        },
      ]);
      await tile().findByText("Stalls");
      expect(tile().getByText("action group 1")).toBeTruthy();
      expect(tile().getByText("boot/agwait.ks")).toBeTruthy();
      expect(tile().queryByText("Likely to fail")).toBeNull();
    });

    it("says on the tile what a step gives and what the script started by a step waits for", async () => {
      await flown([
        {
          t: 3,
          kind: "action",
          text: "boot/agwait.ks waits for action group 1",
          source: "boot/agwait.ks",
          waits: "action group 1",
          givenBy: "go",
          startedBy: "go",
        },
      ]);
      await tile().findByText("gives action group 1");
      expect(tile().getByText("waits for action group 1")).toBeTruthy();
    });

    it("reads Error on the tile for the step a script stops in, with no file or line", async () => {
      await flown([held, failed]);
      await tile().findByText("Error");
      expect(tile().queryByText("boot/launch.ks")).toBeNull();
      expect(tile().queryByText("line 5")).toBeNull();
      expect(tile().queryByText("Likely to fail")).toBeNull();
    });

    it("reads Error once on the tile for a step that stalls on a script that stopped on one", async () => {
      await flown([
        failed,
        {
          t: 3,
          kind: "note",
          text: "",
          step: "go",
          stalls: true,
          source: "boot/launch.ks",
        },
      ]);
      await waitFor(() => expect(tile().getAllByText("Error")).toHaveLength(1));
      expect(tile().queryByText("Stalls")).toBeNull();
    });

    it("leaves what a script gives and flies to the pane", async () => {
      const row = await flown([
        {
          t: 0,
          kind: "throttle",
          text: "",
          source: "boot/launch.ks",
          holds: ["throttle"],
        },
      ]);
      await row.findByText("flies throttle");
      expect(tile().queryByText("flies throttle")).toBeNull();
    });

    it("says when a script let go of the controls it flew the step with", async () => {
      const row = await flown([
        {
          t: 2,
          kind: "throttle",
          text: "",
          source: "boot/launch.ks",
          holds: ["attitude"],
        },
        {
          t: 12,
          kind: "throttle",
          text: "",
          source: "boot/launch.ks",
          holds: [],
        },
      ]);
      await row.findAllByText(
        "flies steering, overrides heading, let go at T+12s",
      );
    });

    it("says what it gives a script that waits for it", async () => {
      const row = await flown([
        {
          t: 3,
          kind: "action",
          text: "",
          source: "node.ks",
          waits: "maneuver node",
          givenBy: "go",
        },
      ]);
      await row.findByText("gives maneuver node");
      expect(row.getByText("node.ks")).toBeTruthy();
      expect(row.queryByText("Waiting")).toBeNull();
    });

    it("says which controls a script flies it with, and calls that no conflict", async () => {
      const row = await flown([
        {
          t: 0,
          kind: "throttle",
          text: "",
          source: "boot/launch.ks",
          holds: ["attitude", "throttle"],
        },
      ]);
      await row.findByText("flies throttle, steering, overrides heading");
      expect(row.getByText("boot/launch.ks")).toBeTruthy();
      expect(row.queryByText(/conflict|still running/)).toBeNull();
    });
  });

  describe("a step likely to fail", () => {
    const flownOnce = async (events: readonly unknown[] = []) => {
      const { client, asks } = byHand();
      await open(launch, client);
      await waitFor(() => expect(asks).toHaveLength(1));
      await act(async () => {
        const done = predictionOf(["go"], [], 97, 97, events);
        asks[0].partial(done);
        asks[0].answer(done);
      });
      return within(step(1)).findByText("Likely to fail");
    };

    it("says on its badge how many runs met it and how the main run ended", async () => {
      const badge = await flownOnce();
      expect(spaced(badge.getAttribute("aria-description"))).toBe(
        "Main run reached 9.0 km of 10 km. Main run landed at 212 m/s",
      );
      fireEvent.focus(badge);
      /* The tip drawn is hidden from assistive technology, which reads the badge's description. */
      await waitFor(() =>
        expect(
          spaced(
            document.querySelector("[data-tooltip-tip]")?.textContent ?? null,
          ),
        ).toBe("Main run reached 9.0 km of 10 km. Main run landed at 212 m/s"),
      );
    });

    it("names the main run where it is the only run flown", async () => {
      const { client, asks } = byHand();
      await open(launch, client);
      await waitFor(() => expect(asks).toHaveLength(1));
      await act(async () => {
        asks[0].partial(predictionOf(["go"], [], 1, 97));
      });
      const badge = await within(step(1)).findByText("Likely to fail");
      expect(spaced(badge.getAttribute("aria-description"))).toBe(
        "Reached 9.0 km of 10 km, which landed at 212 m/s",
      );
    });

    it("counts the drawn runs a step was met in while the Simulating chip says the share of runs flown", async () => {
      const { client, asks } = byHand();
      await open(launch, client);
      await waitFor(() => expect(asks).toHaveLength(1));
      await act(async () => {
        asks[0].partial(predictionOf(["go"], [], 33, 97));
      });
      const badge = await within(step(1)).findByText("Likely to fail");
      expect(screen.getAllByText(/^Simulating 34%$/).length).toBeGreaterThan(0);
      expect(spaced(badge.getAttribute("aria-description"))).toBe(
        "Main run reached 9.0 km of 10 km. Main run landed at 212 m/s",
      );
    });

    it("gives the main run's own reason for the step where the pilot left one", async () => {
      const badge = await flownOnce([
        { t: 10, kind: "note", step: "go", text: "Engine would not light" },
      ]);
      expect(spaced(badge.getAttribute("aria-description"))).toBe(
        "Main run reached 9.0 km of 10 km. Main run: Engine would not light",
      );
    });
  });
});

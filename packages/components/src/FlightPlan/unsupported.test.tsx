import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
  resetPlanningRun,
  setPathSource,
  setPredictionClient,
} from "@ksp-gonogo/core";
import { asTheWorkerHandsOn } from "@ksp-gonogo/core/test";
import {
  type FramedRequest,
  type Prediction,
  predict,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { getModeSource, value } from "@ksp-gonogo/sitrep-sdk";
import {
  enterScreenMode,
  resetScreenModeForTests,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import plane from "../../../core/src/planning/__fixtures__/editor-plane.json";
import twoStage from "../../../core/src/planning/__fixtures__/editor-two-stage.json";
import {
  flightWire,
  transferNodeFor,
} from "../../../core/src/planning/flightFixture";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "../FlightPlan";
import { FlightPlanComponent } from "./index";
import type { FlightPlan } from "./plan";
import { craftId, resetPlanStoreCache, savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";
import { UNSUPPORTED } from "./unsupported";

const UT = 50_000;

/** A client that is asked and never answers: the craft the model cannot fly never reaches it. */
const silent: NonNullable<Parameters<typeof setPredictionClient>[0]> = {
  predict: (() => new Promise(() => undefined)) as Predict,
  balance: () => Promise.resolve(undefined),
  full: () => Promise.resolve(undefined),
  cancel: () => undefined,
  dispose: () => undefined,
};

const takeOff: FlightPlan = {
  id: "plane-up",
  name: "Plane take-off",
  reserve: 0.1,
  steps: [
    {
      id: "up",
      kind: "take-off",
      inputs: { pitch: value("°", 12), until: value("m", 150) },
    },
  ],
};

const launch: FlightPlan = {
  id: "pad-up",
  name: "Pad launch",
  reserve: 0.1,
  steps: [
    {
      id: "go",
      kind: "launch",
      inputs: { heading: value("°", 90) },
    },
  ],
};

type Wire = typeof plane;
type Say = (topic: string, payload: unknown) => void;
type Predict = NonNullable<
  Parameters<typeof setPredictionClient>[0]
>["predict"];
/** A flight of the craft as the test makes it. */
type Fly = (request: FramedRequest) => Promise<Prediction | undefined>;
/** `fly` as a client's predict, its flight handed on to Planning as the worker hands one on. */
const handedOn = (fly: Fly) =>
  ((request: FramedRequest) =>
    fly(request).then(asTheWorkerHandsOn(request).each)) as Predict;

const kerbin = (body: Wire["body"]) => ({
  bodies: [
    {
      name: "Kerbin",
      index: 1,
      radius: body.radius,
      gravParameter: body.mu,
      rotationPeriod: body.rotationPeriod,
    },
  ],
});

function startPlanning(scene: string): { say: Say; stop: () => void } {
  const watchers = new Map<
    string,
    (p: unknown, v: number, c: boolean) => void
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
  const say: Say = (topic, payload) => watchers.get(topic)?.(payload, UT, true);
  say("spaceCenter.scene", { scene });
  return { say, stop };
}

/** A hangar craft's readings, changed by `edit` before they are said. */
const hangar = (edit: (w: Wire) => void = () => undefined): Wire => {
  const w = structuredClone(plane) as Wire;
  edit(w);
  return w;
};

const sayEditor = (say: Say, w: Wire) => {
  say("trackingStation.bodies", kerbin(w.body));
  say("editor.craft", { ...w.craft, name: "Test craft" });
  say("editor.parts", w.parts);
  say("editor.launch", w.launch);
  say("editor.physics", w.physics);
};

function vesselIdOf(identity: unknown): string {
  return typeof identity === "object" &&
    identity !== null &&
    "vesselId" in identity
    ? String(identity.vesselId)
    : "";
}

describe("the Flight Plan section when the prediction cannot fly the craft", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let stop: (() => void) | undefined;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    resetPlanningRun();
    resetPlanStoreCache();
    localStorage.clear();
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    setPredictionClient(silent);
    setPathSource(keplerSource);
  });

  afterEach(() => {
    act(() => stop?.());
    stop = undefined;
  });

  const open = async (
    plan: FlightPlan,
    scene: "Editor" | "Flight",
    feed: (say: Say) => void,
    keys: string | string[] = [EDITOR_CRAFT, craftId("SPH", "Test craft")],
    report?: () => void,
  ) => {
    savePlan(plan);
    for (const key of [keys].flat()) applyHere(key, plan.id);
    const { container } = render(
      <stream.Provider>
        <ModalProvider>
          <FlightPlanSection reportStatus={report} />
          <DashboardItemContext.Provider value={{ instanceId: "plan-tile" }}>
            <FlightPlanComponent config={{}} id="plan-tile" h={12} />
          </DashboardItemContext.Provider>
        </ModalProvider>
      </stream.Provider>,
    );
    act(() => loadSave(stream.emit));
    await act(async () => {
      stream.emit("spaceCenter.scene", { scene });
      const started = startPlanning(scene);
      stop = started.stop;
      feed(started.say);
      await new Promise((r) => setTimeout(r, 0));
    });
    return container;
  };

  const editorCases: ReadonlyArray<
    [keyof typeof UNSUPPORTED, FlightPlan, (w: Wire) => void]
  > = [
    [
      "no-take-off",
      launch,
      (w) => {
        w.craft.facility = 2;
      },
    ],
    [
      "runway",
      takeOff,
      (w) => {
        w.launch.siteName = "Island Airfield";
      },
    ],
    [
      "no-wheels",
      takeOff,
      (w) => {
        for (const p of w.physics.parts)
          (p as { wheel?: unknown }).wheel = null;
      },
    ],
    [
      "gear-layout",
      takeOff,
      (w) => {
        const wheels = w.physics.parts.filter(
          (p) => (p as { wheel?: unknown }).wheel,
        );
        for (const p of wheels.slice(1))
          (p as { wheel?: unknown }).wheel = null;
      },
    ],
    [
      "part-missing",
      takeOff,
      (w) => {
        w.physics.parts = w.physics.parts.slice(1);
      },
    ],
    [
      "part-unread",
      takeOff,
      (w) => {
        w.physics.parts = w.physics.parts.map((part) => ({
          ...part,
          canopies: [{}],
        }));
      },
    ],
    [
      "no-thrust",
      takeOff,
      (w) => {
        w.physics.parts = w.physics.parts.map((part) => ({
          ...part,
          engines: [],
        }));
      },
    ],
    [
      "no-parts",
      takeOff,
      (w) => {
        w.parts.parts = [];
      },
    ],
  ];

  it.each(
    editorCases,
  )("says why in the editor: %s", async (reason, plan, edit) => {
    const container = await open(plan, "Editor", (say) =>
      sayEditor(say, hangar(edit)),
    );
    await waitFor(() =>
      expect(screen.getAllByText(UNSUPPORTED[reason]).length).toBeGreaterThan(
        0,
      ),
    );
    await expectNoA11yViolations(container);
  });

  it.each(
    editorCases,
  )("never claims a verdict on the section header or the tile: %s", async (reason, plan, edit) => {
    const report = vi.fn();
    await open(
      plan,
      "Editor",
      (say) => sayEditor(say, hangar(edit)),
      undefined,
      report as never,
    );
    await waitFor(() =>
      expect(report).toHaveBeenLastCalledWith(
        expect.objectContaining({ label: "No prediction", tone: "caution" }),
      ),
    );
    /* The section's body and the tile each say the reason once, and the tile's badge says the state. */
    expect(screen.getAllByText(UNSUPPORTED[reason])).toHaveLength(2);
    expect(screen.getAllByText("No prediction")).toHaveLength(1);
    /* No other line repeats the reason with a "No prediction:" lead. */
    expect(screen.queryByText(/^No prediction:/)).toBeNull();
    expect(screen.queryByText(/On plan/i)).toBeNull();
    for (const call of report.mock.calls.slice(-1))
      expect(call[0]?.label).not.toBe("On plan");
  });

  it("says why in flight when the body the craft is about is not among the bodies listed", async () => {
    const flying = flightWire(
      twoStage as never,
      kerbin(twoStage.body) as never,
      UT,
      {
        node:
          (await transferNodeFor(kerbin(twoStage.body) as never, UT)) ?? false,
      },
    );
    await open(
      launch,
      "Flight",
      (say) => {
        stream.emit("vessel.identity", flying["vessel.identity"]);
        say("trackingStation.bodies", { bodies: [] });
        for (const [topic, payload] of Object.entries(flying))
          say(topic, payload);
      },
      vesselIdOf(flying["vessel.identity"]),
    );
    await waitFor(() =>
      expect(
        screen.getAllByText(UNSUPPORTED["no-body"]).length,
      ).toBeGreaterThan(0),
    );
  });

  it("says a provider's refusal in flight, in the provider's own words, and keeps the plan", async () => {
    const words = "Orbit Lab's build is not available to integrate this.";
    enterScreenMode({
      mode: "planning",
      name: "Planning",
      answers: "craft",
      modelled: true,
    });
    const flying = flightWire(
      twoStage as never,
      kerbin(twoStage.body) as never,
      UT,
      {
        node:
          (await transferNodeFor(kerbin(twoStage.body) as never, UT)) ?? false,
      },
    );
    await open(
      launch,
      "Flight",
      (say) => {
        setPredictionClient({
          ...silent,
          predict: ({ input, paths, onPartial }) =>
            predict(input, { batches: 0, paths, onPartial }),
        });
        setPathSource({
          ...keplerSource,
          paths: async (asks) =>
            asks.map(() => ({
              kind: "refused" as const,
              refusal: words,
              stillWorking: false,
            })),
        });
        stream.emit("vessel.identity", flying["vessel.identity"]);
        say("trackingStation.bodies", kerbin(twoStage.body));
        for (const [topic, payload] of Object.entries(flying))
          say(topic, payload);
      },
      vesselIdOf(flying["vessel.identity"]),
    );
    await waitFor(() =>
      expect(screen.getAllByText(words).length).toBeGreaterThan(0),
    );
    expect(screen.queryByText("No plan applied")).toBeNull();
    await act(async () => resetScreenModeForTests());
  });

  it("says a provider's refusal to place the bodies before the flight, in its words, with no verdict on any step", async () => {
    const words = "The game cannot say accurately where a body will be.";
    enterScreenMode({
      mode: "planning",
      name: "Planning",
      answers: "craft",
      modelled: true,
    });
    const flying = flightWire(
      twoStage as never,
      kerbin(twoStage.body) as never,
      UT,
      {
        node:
          (await transferNodeFor(kerbin(twoStage.body) as never, UT)) ?? false,
      },
    );
    await open(
      launch,
      "Flight",
      (say) => {
        setPredictionClient({
          ...silent,
          predict: ({ input, paths, onPartial }) =>
            predict(input, { batches: 0, paths, onPartial }),
        });
        setPathSource({
          ...keplerSource,
          bodies: async (ask, listed) =>
            ask.answer === "accurate"
              ? { kind: "refused" as const, refusal: words }
              : keplerSource.bodies(ask, listed),
        });
        stream.emit("vessel.identity", flying["vessel.identity"]);
        /* A moon, so there is a body for the provider to place. */
        say("trackingStation.bodies", {
          bodies: [
            ...kerbin(twoStage.body).bodies,
            {
              name: "Mun",
              index: 2,
              parentIndex: 1,
              radius: 200_000,
              gravParameter: 6.5138e10,
              sphereOfInfluence: 2_429_559,
              orbit: {
                sma: 12_000_000,
                ecc: 0,
                inc: 0,
                lan: 0,
                argPe: 0,
                meanAnomalyAtEpoch: 1.7,
                epoch: 0,
              },
            },
          ],
        });
        for (const [topic, payload] of Object.entries(flying))
          say(topic, payload);
      },
      vesselIdOf(flying["vessel.identity"]),
    );
    await waitFor(() =>
      expect(screen.getAllByText(words).length).toBeGreaterThan(0),
    );
    expect(screen.getAllByText("No prediction").length).toBeGreaterThan(0);
    expect(screen.queryByText(UNSUPPORTED.failed)).toBeNull();
    expect(screen.queryByText(/^Met$/i)).toBeNull();
    await act(async () => resetScreenModeForTests());
  });

  const refusedWords = "Orbit Lab's build is not available to integrate this.";
  const twoSteps: FlightPlan = {
    ...launch,
    steps: [
      ...launch.steps,
      {
        id: "up",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("km", 80) },
        needsDv: value("m/s", 3_400),
      },
    ],
  };
  const openInFlight = async (
    plan: FlightPlan,
    fly: Fly,
    report?: () => void,
  ) => {
    enterScreenMode({
      mode: "planning",
      name: "Planning",
      answers: "craft",
      modelled: true,
    });
    const flying = flightWire(
      twoStage as never,
      kerbin(twoStage.body) as never,
      UT,
      {
        node:
          (await transferNodeFor(kerbin(twoStage.body) as never, UT)) ?? false,
      },
    );
    const container = await open(
      plan,
      "Flight",
      (say) => {
        setPredictionClient({ ...silent, predict: handedOn(fly) });
        stream.emit("vessel.identity", flying["vessel.identity"]);
        say("trackingStation.bodies", kerbin(twoStage.body));
        for (const [topic, payload] of Object.entries(flying))
          say(topic, payload);
      },
      vesselIdOf(flying["vessel.identity"]),
      report,
    );
    return container;
  };

  /** A real prediction of the plan, with a drawn run added and the main run and that drawn run refused as `shape` says. */
  const flownAs =
    (shape: {
      mainRefused: boolean;
      drawnRefused: boolean;
      mainRefusedAfterLastStep?: boolean;
    }): Fly =>
    async ({ input, paths }) => {
      const flown = await predict(input, { batches: 0, paths });
      if (!flown) return undefined;
      const main = flown.runs[flown.centre];
      if (!main) throw new Error("the prediction flew no main run");
      const refuse = (run: typeof main) => ({
        ...run,
        refused: refusedWords,
        steps: run.steps.map((step, i) =>
          i === 0 ? step : { stepId: step.stepId, covered: true },
        ),
      });
      const drawn = { ...main, run: flown.runs.length, weight: 1 };
      const pastTheLast = (run: typeof main) => ({
        ...run,
        refused: refusedWords,
        steps: run.steps.map((step) => ({
          ...step,
          covered: true,
          reachedAt: step.reachedAt ?? 100,
        })),
      });
      const runs = flown.runs.map((run, i) => {
        if (i !== flown.centre) return run;
        if (shape.mainRefusedAfterLastStep) return pastTheLast(run);
        return shape.mainRefused ? refuse(run) : run;
      });
      return {
        ...flown,
        runs: [...runs, shape.drawnRefused ? refuse(drawn) : drawn],
      };
    };

  it("says No prediction in both badges and the words in the widget and in the pane when the main run is refused", async () => {
    const reports: unknown[] = [];
    await openInFlight(
      twoSteps,
      flownAs({ mainRefused: true, drawnRefused: true }),
      ((status: unknown) => reports.push(status)) as never,
    );
    await waitFor(() =>
      expect(screen.getAllByText(refusedWords)).toHaveLength(2),
    );
    expect(screen.getAllByText("No prediction").length).toBeGreaterThan(0);
    expect(screen.queryByText("On plan")).toBeNull();
    expect(reports.at(-1)).toMatchObject({ label: "No prediction" });
    await act(async () => resetScreenModeForTests());
  });

  it("keeps the verdict and prints the words in the widget and in the pane when only a drawn run is refused", async () => {
    const reports: unknown[] = [];
    await openInFlight(
      twoSteps,
      flownAs({ mainRefused: false, drawnRefused: true }),
      ((status: unknown) => reports.push(status)) as never,
    );
    await waitFor(() =>
      expect(screen.getAllByText(refusedWords)).toHaveLength(2),
    );
    /* A round flown for the craft before its last reading stays on show until the craft has stood for the settle. */
    await waitFor(() => expect(screen.queryByText("No prediction")).toBeNull());
    expect(screen.getAllByText(refusedWords)).toHaveLength(2);
    expect(reports.at(-1)).not.toMatchObject({ label: "No prediction" });
    await act(async () => resetScreenModeForTests());
  });

  it("keeps the verdict and prints the words in the widget and in the pane when the main run is refused after its last step", async () => {
    const reports: unknown[] = [];
    await openInFlight(
      twoSteps,
      flownAs({
        mainRefused: false,
        drawnRefused: false,
        mainRefusedAfterLastStep: true,
      }),
      ((status: unknown) => reports.push(status)) as never,
    );
    await waitFor(() =>
      expect(screen.getAllByText(refusedWords)).toHaveLength(2),
    );
    /* A round flown for the craft before its last reading stays on show until the craft has stood for the settle. */
    await waitFor(() => expect(screen.queryByText("No prediction")).toBeNull());
    expect(screen.getAllByText(refusedWords)).toHaveLength(2);
    expect(reports.at(-1)).not.toMatchObject({ label: "No prediction" });
    await act(async () => resetScreenModeForTests());
  });

  it("marks the steps after a script read the prediction does not carry as not predicted, and says where, with no No prediction", async () => {
    const stop = "launch.ks, line 14: SHIP:SENSORS is not in the prediction";
    const reports: unknown[] = [];
    await openInFlight(
      twoSteps,
      async ({ input, paths }) => {
        const flown = await predict(input, { batches: 0, paths });
        if (!flown) return undefined;
        return {
          ...flown,
          runs: flown.runs.map((run, i) =>
            i !== flown.centre
              ? run
              : {
                  ...run,
                  notPredicted: { t: 30, text: stop },
                  events: [
                    ...run.events,
                    {
                      t: 30,
                      kind: "error" as const,
                      text: stop,
                      source: "launch.ks",
                      line: 14,
                      unknown: true as const,
                    },
                  ],
                  steps: run.steps.map((step, n) =>
                    n === 0
                      ? step
                      : {
                          stepId: step.stepId,
                          covered: true,
                          unknown: true as const,
                        },
                  ),
                },
          ),
        };
      },
      ((status: unknown) => reports.push(status)) as never,
    );
    await waitFor(() =>
      expect(screen.getAllByText("Not predicted").length).toBeGreaterThan(0),
    );
    expect(screen.getAllByText(stop).length).toBeGreaterThan(0);
    expect(screen.queryByText("No prediction")).toBeNull();
    expect(screen.queryByText(/^Error$/)).toBeNull();
    expect(reports.at(-1)).not.toMatchObject({ label: "No prediction" });
    await act(async () => resetScreenModeForTests());
  });

  it("marks a step after the stop that the script does not fly as not predicted too, never as not reached", async () => {
    const stop = "launch.ks, line 14: SHIP:SENSORS is not in the prediction";
    const reports: unknown[] = [];
    await openInFlight(
      twoSteps,
      async ({ input, paths }) => {
        const flown = await predict(input, { batches: 0, paths });
        if (!flown) return undefined;
        return {
          ...flown,
          runs: flown.runs.map((run, i) =>
            i !== flown.centre
              ? run
              : {
                  ...run,
                  notPredicted: { t: 30, text: stop },
                  events: [
                    ...run.events,
                    {
                      t: 30,
                      kind: "error" as const,
                      text: stop,
                      source: "launch.ks",
                      line: 14,
                      unknown: true as const,
                    },
                  ],
                  steps: run.steps.map((step, n) =>
                    n === 0
                      ? step
                      : {
                          stepId: step.stepId,
                          covered: false,
                          unknown: true as const,
                        },
                  ),
                },
          ),
        };
      },
      ((status: unknown) => reports.push(status)) as never,
    );
    await waitFor(() =>
      expect(screen.getAllByText("Not predicted").length).toBeGreaterThan(0),
    );
    expect(screen.getAllByText(stop).length).toBeGreaterThan(0);
    expect(screen.queryByText("Not reached")).toBeNull();
    await act(async () => resetScreenModeForTests());
  });

  it("says every gap of a model in flight, as in the editor, and not only a provider's refusal", async () => {
    const said =
      "Data sent home is not known, as the antennas' idle draw was not read";
    await openInFlight(twoSteps, async ({ input, paths }) => {
      const flown = await predict(input, { batches: 0, paths });
      return flown
        ? {
            ...flown,
            modelGaps: [{ id: "uplink.transmission", label: said }],
          }
        : undefined;
    });
    await waitFor(() => expect(screen.getByText(said)).toBeInTheDocument());
    await act(async () => resetScreenModeForTests());
  });

  describe("a step whose result rests on something not known", () => {
    const DATA = "Temperature Scan data in Shores";
    /* An antenna whose state is not known, and so the charge it draws, beside a sensor that records into a store nothing else reads. */
    const flownWith = (antenna: boolean) => {
      const seen: { events: string[]; unknown: string[] } = {
        events: [],
        unknown: [],
      };
      const fly: Fly = async ({ input, paths }) => {
        const partId = input.craft.parts[0].id;
        const flown = await predict(
          {
            ...input,
            models: [
              {
                id: "test.not-known",
                switches: [
                  { id: "sensor", partId, label: "Sensor" },
                  ...(antenna
                    ? [{ id: "antenna", partId, label: "Antenna" }]
                    : []),
                ],
                stores: [{ resource: "science", capacity: 10, label: DATA }],
                resources: antenna
                  ? [
                      {
                        partId,
                        resource: "ElectricCharge",
                        perSecond: -0.01,
                        switch: "antenna",
                      },
                    ]
                  : [],
                processes: [
                  {
                    partId,
                    inputs: {},
                    outputs: { science: 1 },
                    switch: "sensor",
                  },
                ],
              },
            ],
          },
          { batches: 0, paths },
        );
        const main = flown?.runs[flown.centre];
        seen.events = main?.events.map((e) => e.text) ?? [];
        seen.unknown = main?.unknown?.map((u) => u.name ?? u.resource) ?? [];
        return flown;
      };
      return { fly, seen };
    };
    const openInEditor = (fly: Fly) =>
      open(twoSteps, "Editor", (say) => {
        setPredictionClient({ ...silent, predict: handedOn(fly) });
        sayEditor(say, structuredClone(twoStage) as never);
      });

    it("names the charge on the card and leaves out a science store the step does not use, which the run's own list still holds", async () => {
      const { fly, seen } = flownWith(true);
      await openInEditor(fly);
      await waitFor(() =>
        expect(
          screen.getAllByText("ElectricCharge not known").length,
        ).toBeGreaterThan(0),
      );
      expect(screen.queryByText(new RegExp(DATA))).toBeNull();
      expect(seen.unknown.sort()).toEqual(["ElectricCharge", DATA].sort());
      expect(seen.events).toContain(`${DATA} not known`);
      expect(seen.events).toContain("ElectricCharge not known");
      await act(async () => resetScreenModeForTests());
    });

    it("leaves the steps known where only the science store is not known", async () => {
      const { fly, seen } = flownWith(false);
      await openInEditor(fly);
      await waitFor(() => expect(seen.unknown).toEqual([DATA]));
      await act(async () => {});
      expect(screen.queryByText(/not known/)).toBeNull();
      expect(seen.events).toContain(`${DATA} not known`);
      await act(async () => resetScreenModeForTests());
    });
  });

  describe("a range notice", () => {
    const said = "Sending data home is shown as a range";
    const withNotice = async ({ input, paths }: Parameters<Fly>[0]) => {
      const flown = await predict(input, { batches: 0, paths });
      return flown
        ? {
            ...flown,
            modelGaps: [
              { id: "range.test", label: said },
              { id: "kept.test", label: "A notice with no range" },
            ],
          }
        : undefined;
    };

    it("is left out while no figure of the prediction is drawn as a range", async () => {
      await openInFlight(twoSteps, withNotice);
      await waitFor(() =>
        expect(screen.getByText("A notice with no range")).toBeInTheDocument(),
      );
      expect(screen.queryByText(said)).toBeNull();
      await act(async () => resetScreenModeForTests());
    });

    it("is said once while some amount of the prediction is drawn as a range", async () => {
      await openInFlight(twoSteps, async (args) => {
        const flown = await withNotice(args);
        if (!flown) return undefined;
        return {
          ...flown,
          runs: flown.runs.map((r, i) =>
            i === flown.centre
              ? {
                  ...r,
                  resources: [
                    {
                      t: 0,
                      amounts: {
                        ElectricCharge: { current: 1, max: 2, low: 1, high: 2 },
                      },
                      parts: {},
                    },
                  ],
                }
              : r,
          ),
        };
      });
      await waitFor(() => expect(screen.getByText(said)).toBeInTheDocument());
      await act(async () => resetScreenModeForTests());
    });
  });

  it("says once, in the pane, where the models stop being stated when the flight ends with nowhere to carry the craft on from", async () => {
    await openInFlight(twoSteps, async ({ input, paths }) => {
      const flown = await predict(input, { batches: 0, paths });
      if (!flown) return undefined;
      return {
        ...flown,
        runs: flown.runs.map((r, i) =>
          i === flown.centre
            ? { ...r, coast: { to: 120, end: "none" as const } }
            : r,
        ),
      };
    });
    await waitFor(() =>
      expect(
        screen.getAllByText("Not known past the end of the plan"),
      ).toHaveLength(1),
    );
    await act(async () => resetScreenModeForTests());
  });

  it("draws nothing for a craft the prediction can fly", async () => {
    await open(takeOff, "Editor", (say) => sayEditor(say, hangar()));
    expect(screen.queryByText(/^No prediction/)).toBeNull();
  });
});

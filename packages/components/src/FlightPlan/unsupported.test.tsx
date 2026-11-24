import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
  resetPlanningRun,
  setPredictionClient,
} from "@ksp-gonogo/core";
import { getModeSource, value } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import plane from "../../../core/src/planning/__fixtures__/editor-plane.json";
import twoStage from "../../../core/src/planning/__fixtures__/editor-two-stage.json";
import { flightWire } from "../../../core/src/planning/flightFixture";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "../FlightPlan";
import { FlightPlanComponent } from "./index";
import type { FlightPlan } from "./plan";
import { applyPlan, resetPlanStoreCache, savePlan } from "./planStore";
import { FlightPlanSection } from "./section";
import { UNSUPPORTED } from "./unsupported";

const UT = 50_000;

/** A client that is asked and never answers: the craft the model cannot fly never reaches it. */
const silent: NonNullable<Parameters<typeof setPredictionClient>[0]> = {
  predict: () => new Promise(() => undefined),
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
  say("editor.craft", w.craft);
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
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
  });

  const open = async (
    plan: FlightPlan,
    scene: "Editor" | "Flight",
    feed: (say: Say) => void,
    key = "editor",
    report?: () => void,
  ) => {
    savePlan(plan);
    applyPlan(key, plan.id);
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
      "editor",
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

  it("draws nothing for a craft the prediction can fly", async () => {
    await open(takeOff, "Editor", (say) => sayEditor(say, hangar()));
    expect(screen.queryByText(/^No prediction/)).toBeNull();
  });
});

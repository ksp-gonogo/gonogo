import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
  resetPlanningRun,
  setPathSource,
  setPredictionClient,
} from "@ksp-gonogo/core";
import { asTheWorkerHandsOn } from "@ksp-gonogo/core/test";
import type { FramedRequest, Prediction } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { getModeSource, value } from "@ksp-gonogo/sitrep-sdk";
import {
  enterScreenMode,
  resetScreenModeForTests,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { commandArgs } from "@ksp-gonogo/sitrep-sdk/testing";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import twoStage from "../../../core/src/planning/__fixtures__/editor-two-stage.json";
import { flightWire } from "../../../core/src/planning/flightFixture";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "../FlightPlan";
import {
  FlightPlanComponent,
  FlightPlanUpkeep,
  TRANSFER_UNPLANNED,
} from "./index";
import { quantityOf } from "./inputs";
import type { FlightPlan } from "./plan";
import { readFlightPlanSet, resetPlanStoreCache, savePlan } from "./planStore";
import { applyHere, loadSave, SAVE } from "./saveScene";
import { stepsMark } from "./transferNode";

const UT = 50_000;
/* The fixture's craft lifted off this long before `UT`. */
const LAUNCH = UT - 1_800;
/* The run second the stub prediction centres its transfer burn on. */
const BURN_T = 900;

const PLAN: FlightPlan = {
  id: "to-the-mun",
  name: "To the Mun",
  reserve: 0.1,
  steps: [
    {
      id: "up",
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: value("km", 80) },
      needsDv: value("m/s", 3_400),
    },
    {
      id: "out",
      kind: "transfer",
      inputs: { to: "Mun", arrivalPeriapsis: value("km", 15) },
      needsDv: value("m/s", 860),
    },
  ],
};

type Say = (topic: string, payload: unknown) => void;
type Client = NonNullable<Parameters<typeof setPredictionClient>[0]>;
type Fly = (request: FramedRequest) => Promise<Prediction | undefined>;

/** A prediction of one run that plans the transfer burn `burn`, or none. */
const flying =
  (burn: boolean): Fly =>
  async () =>
    ({
      runs: [
        {
          run: 0,
          weight: 0,
          draws: {},
          track: [],
          samples: [],
          stages: [],
          apex: { t: 0, altitude: 100_000 },
          outcome: { kind: "flying", t: 7_800 },
          steps: [],
          events: [],
          maxAngleOfAttack: 0,
          ...(burn
            ? {
                transferBurn: {
                  step: "out",
                  t: BURN_T,
                  prograde: 852.5,
                  normal: 1.5,
                  radial: -3.25,
                },
              }
            : {}),
        },
      ],
      centre: 0,
      planned: 0,
      aeroModel: "stock",
      pilot: "plan",
      feasibility: [],
      gaps: [],
    }) as never;

const client = (fly: Fly): Client => ({
  predict: ((request: FramedRequest) =>
    fly(request).then(asTheWorkerHandsOn(request).each)) as Client["predict"],
  balance: () => Promise.resolve(undefined),
  full: () => Promise.resolve(undefined),
  cancel: () => undefined,
  dispose: () => undefined,
});

const kerbin = {
  bodies: [
    {
      name: "Kerbin",
      index: 1,
      radius: twoStage.body.radius,
      gravParameter: twoStage.body.mu,
      rotationPeriod: twoStage.body.rotationPeriod,
    },
  ],
};

function startPlanning(): { say: Say; stop: () => void } {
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
  say("spaceCenter.scene", { scene: "Flight" });
  return { say, stop };
}

const PLACE = /^Place node/;

describe("a Transfer step's node in flight", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let stop: (() => void) | undefined;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    resetPlanningRun();
    resetPlanStoreCache();
    localStorage.clear();
    stream = setupStreamFixture({ pinnedUt: UT, suspendFrames: true });
    setPathSource(keplerSource);
  });

  afterEach(async () => {
    act(() => stop?.());
    stop = undefined;
    await act(async () => resetScreenModeForTests());
  });

  async function open(fly: Fly, plan: FlightPlan = PLAN) {
    enterScreenMode({
      mode: "planning",
      name: "Planning",
      answers: "craft",
      modelled: true,
    });
    const wire = flightWire(twoStage as never, kerbin as never, UT);
    savePlan(plan);
    /* The fixture's craft is called "fixture". */
    applyHere("fixture", plan.id);
    const { container } = render(
      <stream.Provider>
        <ModalProvider>
          <DashboardItemContext.Provider value={{ instanceId: "plan-tile" }}>
            <FlightPlanComponent config={{}} id="plan-tile" h={12} />
          </DashboardItemContext.Provider>
        </ModalProvider>
      </stream.Provider>,
    );
    act(() => loadSave(stream.emit));
    await act(async () => {
      stream.emit("spaceCenter.scene", { scene: "Flight" });
      stream.emit("vessel.identity", wire["vessel.identity"]);
      stream.emit("vessel.orbit", wire["vessel.orbit"]);
      setPredictionClient(client(fly));
      const started = startPlanning();
      stop = started.stop;
      started.say("trackingStation.bodies", kerbin);
      for (const [topic, payload] of Object.entries(wire))
        started.say(topic, payload);
      await new Promise((r) => setTimeout(r, 0));
    });
    return container;
  }

  it("places the burn the prediction planned for it, and keeps the node on the step", async () => {
    const handler = vi.fn((_command: string, _args: unknown) => ({
      success: true,
      payload: "node-7",
    }));
    stream.transport.setCommandHandler(handler);
    const container = await open(flying(true));

    const button = await screen.findByRole(
      "button",
      { name: PLACE },
      { timeout: 20_000 },
    );
    await waitFor(() => expect(button).toBeEnabled(), { timeout: 20_000 });
    await expectNoA11yViolations(container);
    fireEvent.click(button);

    await waitFor(() =>
      expect(handler).toHaveBeenCalledWith(
        "vessel.maneuver.add",
        expect.anything(),
      ),
    );
    const sent = handler.mock.calls.find((c) => c[0] === "vessel.maneuver.add");
    expect(commandArgs<"vessel.maneuver.add">(sent?.[1])).toMatchObject({
      ut: UT + BURN_T,
      prograde: 852.5,
      normal: 1.5,
      radialOut: -3.25,
    });
    await waitFor(() =>
      expect(readFlightPlanSet().plans[0]?.steps[1]?.inputs.node).toBe(
        "node-7",
      ),
    );
    const out = readFlightPlanSet().plans[0]?.steps[1];
    if (!out) throw new Error("the plan lost its Transfer step");
    expect(quantityOf(out, "at")?.in("s").valueOf()).toBeCloseTo(
      UT + BURN_T - LAUNCH,
      6,
    );
    /* The step's Δv stays its own figure for the transfer. */
    expect(out.inputs.prograde).toBeUndefined();
    expect(out.needsDv?.in("m/s").valueOf()).toBe(860);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: PLACE })).toBeNull(),
    );
  }, 30_000);

  it("holds Place node while the prediction has planned no burn for it", async () => {
    await open(flying(false));
    const held = await screen.findByRole(
      "button",
      { name: PLACE },
      { timeout: 20_000 },
    );
    expect(held).toHaveAttribute("aria-disabled", "true");
    expect(held.getAttribute("aria-description")).toContain(TRANSFER_UNPLANNED);
  }, 30_000);

  it("keeps the burn a run in flight planned on the plan", async () => {
    await open(flying(true));
    await waitFor(
      () =>
        expect(readFlightPlanSet().plans[0]?.plannedTransfer).toEqual({
          step: "out",
          craft: `${SAVE}/fixture`,
          of: stepsMark(PLAN.steps),
          ut: UT + BURN_T,
          prograde: 852.5,
          normal: 1.5,
          radial: -3.25,
        }),
      { timeout: 20_000 },
    );
  }, 30_000);
});

/** {@link PLAN} with the burn a run in flight kept for its Transfer step, from steps whose mark is `of`. */
const kept = (of = stepsMark(PLAN.steps)): FlightPlan => ({
  ...PLAN,
  plannedTransfer: {
    step: "out",
    craft: `${SAVE}/fixture`,
    of,
    ut: UT + BURN_T,
    prograde: 852.5,
    normal: 1.5,
    radial: -3.25,
  },
});

describe("a Transfer step's node once Planning is left", () => {
  let stream: ReturnType<typeof setupStreamFixture>;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    resetPlanningRun();
    resetPlanStoreCache();
    localStorage.clear();
    stream = setupStreamFixture({ pinnedUt: UT });
  });

  async function fly(plan: FlightPlan) {
    savePlan(plan);
    applyHere("fixture", plan.id);
    const wire = flightWire(twoStage as never, kerbin as never, UT);
    render(
      <stream.Provider>
        <ModalProvider>
          <DashboardItemContext.Provider value={{ instanceId: "plan-tile" }}>
            <FlightPlanUpkeep />
            <FlightPlanComponent config={{}} id="plan-tile" h={12} />
          </DashboardItemContext.Provider>
        </ModalProvider>
      </stream.Provider>,
    );
    act(() => loadSave(stream.emit));
    await act(async () => {
      stream.emit("spaceCenter.scene", { scene: "Flight" });
      stream.emit("vessel.identity", wire["vessel.identity"]);
      stream.emit("vessel.orbit", wire["vessel.orbit"]);
      stream.emit("vessel.flight", wire["vessel.flight"]);
    });
  }

  const inHand = (dv: number) =>
    stream.emit("dv.summary", {
      stageCount: 1,
      totalDvVac: dv,
      totalDvAsl: dv,
      totalDvActual: dv,
    });
  /** The game's plan: node-9 with `left` m/s still to burn, or no node. */
  const listing = (left?: number) =>
    stream.emit("vessel.maneuver", {
      planner: "stock",
      nodes:
        left === undefined
          ? []
          : [
              {
                id: "node-9",
                ut: UT + BURN_T,
                dvRadial: 0,
                dvNormal: 0,
                dvPrograde: 848.9,
                dvTotal: 848.9,
                dvRemaining: left,
                frame: 0,
                patches: [],
              },
            ],
    });
  /* The figure as read, with the unit's non-breaking space as a plain one. */
  const need = () =>
    screen
      .getByText("Need")
      .nextElementSibling?.textContent?.replace(/\s/g, " ");

  it("places the burn the plan kept, with no run live", async () => {
    const handler = vi.fn((_command: string, _args: unknown) => ({
      success: true,
      payload: "node-8",
    }));
    stream.transport.setCommandHandler(handler);
    await fly(kept());

    /* The Δv left is the craft's vacuum figure, so it is named so beside the atmospheric one the Fuel widget gives. */
    expect(await screen.findByText("Left in vacuum")).toBeTruthy();
    const button = await screen.findByRole("button", { name: PLACE });
    expect(button).toHaveAccessibleName(/^Place node at T\+/);
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() =>
      expect(handler).toHaveBeenCalledWith(
        "vessel.maneuver.add",
        expect.anything(),
      ),
    );
    const sent = handler.mock.calls.find((c) => c[0] === "vessel.maneuver.add");
    expect(commandArgs<"vessel.maneuver.add">(sent?.[1])).toMatchObject({
      ut: UT + BURN_T,
      prograde: 852.5,
      normal: 1.5,
      radialOut: -3.25,
    });
    await waitFor(() =>
      expect(readFlightPlanSet().plans[0]?.steps[1]?.inputs.node).toBe(
        "node-8",
      ),
    );
  });

  it("holds Place node where the plan was edited after the burn was kept", async () => {
    await fly(kept("edited"));
    const held = await screen.findByRole("button", { name: PLACE });
    expect(held).toHaveAttribute("aria-disabled", "true");
    expect(held.getAttribute("aria-description")).toContain(TRANSFER_UNPLANNED);
  });

  it("keeps the Δv in hand at the press where the transfer is the step being flown", async () => {
    stream.transport.setCommandHandler(() => ({
      success: true,
      payload: "node-9",
    }));
    const steps = PLAN.steps.filter((s) => s.id === "out");
    await fly({ ...kept(stepsMark(steps)), steps });
    await act(async () =>
      stream.emit("dv.summary", {
        stageCount: 1,
        totalDvVac: 1_900,
        totalDvAsl: 1_900,
        totalDvActual: 1_900,
      }),
    );
    const button = await screen.findByRole("button", { name: PLACE });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() =>
      expect(readFlightPlanSet().plans[0]?.steps[0]?.inputs.node).toBe(
        "node-9",
      ),
    );
    const out = readFlightPlanSet().plans[0]?.steps[0];
    if (!out) throw new Error("the plan lost its Transfer step");
    expect(quantityOf(out, "dvAtNode")?.in("m/s").valueOf()).toBe(1_900);
  });
  it("needs what the game's node has left, and offers Place node again once the game drops the node", async () => {
    stream.transport.setCommandHandler(() => ({
      success: true,
      payload: "node-9",
    }));
    const steps = PLAN.steps.filter((s) => s.id === "out");
    await fly({ ...kept(stepsMark(steps)), steps });
    await act(async () => inHand(1_900));
    const button = await screen.findByRole("button", { name: PLACE });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() =>
      expect(readFlightPlanSet().plans[0]?.steps[0]?.inputs.node).toBe(
        "node-9",
      ),
    );

    /* Placed: the game's node is 848.9 m/s against the step's own 860. */
    await act(async () => listing(848.9));
    await waitFor(() => expect(need()).toBe("849 m/s"));
    expect(screen.queryByRole("button", { name: PLACE })).toBeNull();

    /* After the burn: 842 m/s spent, the stage dry with 7.7 m/s of the node left. */
    await act(async () => {
      inHand(1_058);
      listing(7.7);
    });
    await waitFor(() => expect(need()).toBe("8 m/s"));

    /* Deleted in the game: the burn kept from before it is stale, so the step waits for one planned from this orbit. */
    await act(async () => listing());
    const back = await screen.findByRole("button", { name: PLACE });
    expect(back.getAttribute("aria-description")).toContain(TRANSFER_UNPLANNED);
    expect(readFlightPlanSet().plans[0]?.steps[0]?.inputs.node).toBeUndefined();

    /* What the node last had left stays the need, until a new node or the encounter ends it. */
    await waitFor(() => expect(need()).toBe("8 m/s"));
    expect(
      readFlightPlanSet().plans[0]?.steps[0]?.inputs.dvNodeLeft,
    ).toMatchObject({ magnitude: 7.7 });
  });
});

import {
  clearAugments,
  DashboardItemContext,
  registerAugment,
} from "@ksp-gonogo/core";
import { ManeuverFrame, Situation, value } from "@ksp-gonogo/sitrep-sdk";
import { commandArgs } from "@ksp-gonogo/sitrep-sdk/testing";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { FlightPlanComponent } from "./index";
import { quantityOf, textOf } from "./inputs";
import { maneuverStepOf } from "./maneuver";
import { MANEUVER_TIME_PASSED as PASSED } from "./nodePlacement";
import { type FlightPlan, MANEUVER } from "./plan";
import {
  resetPlanStoreCache,
  savePlan,
  setFlightPlanWriter,
  setRemoteFlightPlans,
} from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { asFlown, FlightPlanSection } from "./section";
import { FlightPlanUpkeep } from "./upkeep";

const NOW = 1_000_000;
const LAUNCH = NOW - 1_000;
const VESSEL = "mun-hopper";

/* A Maneuver step's figures as plain numbers, in seconds from lift-off and m/s, for a fixture to state and a test to read back. */
type Figures = {
  at: number;
  prograde: number;
  normal: number;
  radial: number;
  node?: string;
};

const withManeuver = ({
  at,
  prograde,
  normal,
  radial,
  node,
}: Figures): FlightPlan => ({
  id: "with-maneuver",
  name: "With a maneuver",
  reserve: 0.1,
  steps: [
    {
      id: "s1",
      kind: "launch",
      inputs: { heading: value("°", 90) },
    },
    {
      id: "maneuver-2",
      kind: MANEUVER,
      inputs: {
        at: value("s", at),
        prograde: value("m/s", prograde),
        normal: value("m/s", normal),
        radial: value("m/s", radial),
        ...(node ? { node } : {}),
      },
    },
  ],
});

const stored = (): FlightPlan[] =>
  JSON.parse(localStorage.getItem("gonogo.flightPlans") ?? "[]");

/* The plan's Maneuver step as saved, its quantities read back as numbers in the units the fixtures state them in. */
const storedStep = (index = 1): Partial<Figures> => {
  const step = stored()[0]?.steps[index];
  if (!step) return {};
  const read = (k: string, unit: "s" | "m/s") =>
    quantityOf(step, k)?.in(unit).magnitude;
  const node = textOf(step, "node");
  return {
    at: read("at", "s"),
    prograde: read("prograde", "m/s"),
    normal: read("normal", "m/s"),
    radial: read("radial", "m/s"),
    ...(node ? { node } : {}),
  };
};

/* The app's own modal host sits above the telemetry provider, as here. */
function mount(fixture: ReturnType<typeof setupStreamFixture>) {
  const view = render(
    <ModalProvider>
      <fixture.Provider>
        <FlightPlanUpkeep />
        <FlightPlanSection />
      </fixture.Provider>
    </ModalProvider>,
  );
  act(() => loadSave(fixture.emit));
  return view;
}

function inFlight(fixture: ReturnType<typeof setupStreamFixture>) {
  fixture.emit("spaceCenter.scene", { scene: "Flight" });
  fixture.emit("vessel.identity", {
    vesselId: VESSEL,
    name: "Mun Hopper",
    vesselType: 0,
    situation: Situation.Orbiting,
    parentBodyIndex: 1,
    launchUt: LAUNCH,
  });
  fixture.emit("vessel.orbit", {
    referenceBodyIndex: 1,
    sma: 700_000,
    ecc: 0.01,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    epoch: NOW,
    mu: 3.5316e12,
    patches: [],
    horizon: ANALYTIC_UNBOUNDED_HORIZON,
  });
  fixture.emit("trackingStation.bodies", {
    bodies: [
      {
        name: "Kerbin",
        index: 1,
        parentIndex: 0,
        radius: 600_000,
        orbit: null,
      },
    ],
  });
}

afterEach(() => {
  act(() => {
    setRemoteFlightPlans(undefined);
    setFlightPlanWriter(undefined);
  });
});

describe("a Maneuver step", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
  });

  it("is offered under Add step in the editor and edited with the planner's presets", async () => {
    const plan = withManeuver({ at: 0, prograde: 0, normal: 0, radial: 0 });
    savePlan({ ...plan, steps: plan.steps.slice(0, 1) });
    applyHere(EDITOR_CRAFT, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    mount(fixture);
    act(() => fixture.emit("spaceCenter.scene", { scene: "Editor" }));

    fireEvent.click(await screen.findByRole("button", { name: "+ Maneuver" }));
    fireEvent.click(await screen.findByRole("button", { name: "Maneuver" }));
    const dialog = await screen.findByRole("dialog", { name: "Maneuver" });
    const picker = within(dialog).getByLabelText("Maneuver preset");
    expect(
      within(picker)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      "Circularise at Apoapsis",
      "Circularise at Periapsis",
      "Custom burn at Apoapsis",
      "Custom burn at Periapsis",
      "Custom burn at Ascending node",
      "Custom burn at Descending node",
      "Match inclination",
    ]);
    expect(within(dialog).queryByLabelText(/^At/)).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "Place node" }),
    ).not.toBeInTheDocument();
    await act(async () => {});
  });

  it("cannot place a second node while the game has yet to list the step's own", async () => {
    const plan = withManeuver({
      at: 600,
      prograde: 100,
      normal: 0,
      radial: 0,
      node: "node-9",
    });
    savePlan(plan);
    applyHere(VESSEL, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    const handler = vi.fn((_command: string, _args: unknown) => ({
      success: true,
      payload: "node-10",
    }));
    fixture.transport.setCommandHandler(handler);
    mount(fixture);
    act(() => inFlight(fixture));

    fireEvent.click(await screen.findByRole("button", { name: "Maneuver" }));
    const dialog = await screen.findByRole("dialog", { name: "Maneuver" });
    const place = within(dialog).getByRole("button", { name: "Place node" });
    expect(place.getAttribute("aria-disabled")).toBe("true");
    expect(place.getAttribute("aria-description")).toBe(
      "This step's node is already placed",
    );
    fireEvent.click(place);
    await act(async () => {});
    expect(handler.mock.calls.map((c) => c[0])).not.toContain(
      "vessel.maneuver.add",
    );
  });

  it("places its node in flight at its time from the craft's launch, and keeps the node's id", async () => {
    const plan = withManeuver({
      at: 1_600,
      prograde: 100,
      normal: 0,
      radial: 0,
    });
    savePlan(plan);
    applyHere(VESSEL, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    const handler = vi.fn((_command: string, _args: unknown) => ({
      success: true,
      payload: "node-9",
    }));
    fixture.transport.setCommandHandler(handler);
    mount(fixture);
    act(() => inFlight(fixture));

    fireEvent.click(await screen.findByRole("button", { name: "Maneuver" }));
    const dialog = await screen.findByRole("dialog", { name: "Maneuver" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Place node" }));

    await waitFor(() =>
      expect(handler).toHaveBeenCalledWith(
        "vessel.maneuver.add",
        expect.anything(),
      ),
    );
    const sent = handler.mock.calls.find((c) => c[0] === "vessel.maneuver.add");
    expect(commandArgs<"vessel.maneuver.add">(sent?.[1])).toMatchObject({
      ut: LAUNCH + 1_600,
      prograde: 100,
      normal: 0,
      radialOut: 0,
    });
    await waitFor(() =>
      expect(stored()[0]?.steps[1]?.inputs.node).toBe("node-9"),
    );
    await act(async () => {});
  });

  it("says in flight when its time from lift-off has already passed, offers no node, and still saves it", async () => {
    const plan = withManeuver({ at: 1, prograde: 100, normal: 0, radial: 0 });
    savePlan(plan);
    applyHere(VESSEL, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    mount(fixture);
    act(() => inFlight(fixture));
    fireEvent.click(await screen.findByRole("button", { name: "Maneuver" }));
    const dialog = await screen.findByRole("dialog", { name: "Maneuver" });
    expect(within(dialog).getByText(PASSED)).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Place node" }),
    ).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeEnabled();
    await act(async () => {});
  });

  it("says nothing of a time from lift-off still ahead", async () => {
    const plan = withManeuver({
      at: NOW - LAUNCH + 600,
      prograde: 100,
      normal: 0,
      radial: 0,
    });
    savePlan(plan);
    applyHere(VESSEL, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    mount(fixture);
    act(() => inFlight(fixture));
    fireEvent.click(await screen.findByRole("button", { name: "Maneuver" }));
    const dialog = await screen.findByRole("dialog", { name: "Maneuver" });
    expect(within(dialog).queryByText(PASSED)).toBeNull();
    await act(async () => {});
  });

  it("follows its node when the node is changed elsewhere", async () => {
    const plan = withManeuver({
      at: 600,
      prograde: 100,
      normal: 0,
      radial: 0,
      node: "node-9",
    });
    Object.assign(plan.steps[1].inputs, { preset: "circularize-apo" });
    savePlan(plan);
    applyHere(VESSEL, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    mount(fixture);
    act(() => {
      inFlight(fixture);
      fixture.emit("vessel.maneuver", {
        nodes: [
          {
            id: "node-9",
            ut: LAUNCH + 700,
            dvRadial: 5,
            dvNormal: 0,
            dvPrograde: 120,
            dvTotal: Math.hypot(5, 120),
            frame: ManeuverFrame.RadialNormalPrograde,
            patches: [],
          },
        ],
        planner: "stock",
      });
    });

    await waitFor(() =>
      expect(storedStep()).toMatchObject({
        at: 700,
        prograde: 120,
        radial: 5,
        node: "node-9",
      }),
    );
    /* The node's Δv is no longer the preset's, so the step stops claiming it. */
    expect(stored()[0]?.steps[1]?.inputs.preset).toBeUndefined();
    await act(async () => {});
  });

  it("follows its node's time alone on a Transfer step, which keeps its own Δv", async () => {
    const plan: FlightPlan = {
      id: "to-the-mun",
      name: "To the Mun",
      reserve: 0.1,
      steps: [
        { id: "s1", kind: "launch", inputs: { heading: value("°", 90) } },
        {
          id: "out",
          kind: "transfer",
          inputs: { to: "Mun", at: value("s", 600), node: "node-9" },
          needsDv: value("m/s", 860),
        },
      ],
    };
    savePlan(plan);
    applyHere(VESSEL, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    render(
      <fixture.Provider>
        <FlightPlanUpkeep />
      </fixture.Provider>,
    );
    act(() => loadSave(fixture.emit));
    act(() => {
      inFlight(fixture);
      fixture.emit("vessel.maneuver", {
        nodes: [
          {
            id: "node-9",
            ut: LAUNCH + 700,
            dvRadial: 5,
            dvNormal: 0,
            dvPrograde: 840,
            dvTotal: Math.hypot(5, 840),
            frame: ManeuverFrame.RadialNormalPrograde,
            patches: [],
          },
        ],
        planner: "stock",
      });
    });
    await waitFor(() => expect(storedStep()).toMatchObject({ at: 700 }));
    expect(storedStep()).toEqual({ at: 700, node: "node-9" });
    expect(stored()[0]?.steps[1]?.needsDv).toMatchObject({ magnitude: 860 });
    await act(async () => {});
  });

  describe("a Transfer step whose node the game no longer lists", () => {
    /* The node was placed with 1900 m/s in hand, for a burn whose time from lift-off has passed. */
    const placed: FlightPlan = {
      id: "to-the-mun",
      name: "To the Mun",
      reserve: 0.1,
      steps: [
        { id: "s1", kind: "launch", inputs: { heading: value("°", 90) } },
        {
          id: "out",
          kind: "transfer",
          inputs: {
            to: "Mun",
            at: value("s", 600),
            node: "node-9",
            dvAtNode: value("m/s", 1_900),
          },
          needsDv: value("m/s", 860),
        },
      ],
      plannedTransfer: {
        step: "out",
        craft: "save/craft",
        of: "before-the-press",
        ut: LAUNCH + 600,
        prograde: 848,
        normal: 0,
        radial: 0,
      },
    };
    const listing = (nodes: unknown[]) => ({ nodes, planner: "stock" });
    const NODE = {
      id: "node-9",
      ut: LAUNCH + 600,
      dvRadial: 0,
      dvNormal: 0,
      dvPrograde: 848,
      dvTotal: 848,
      frame: ManeuverFrame.RadialNormalPrograde,
      patches: [],
    };

    /** Lists the node, with `left` m/s still to burn where given, then the craft's Δv in hand, then lists no node where `removed`. */
    async function fly(dvInHand: number, removed: boolean, left?: number) {
      savePlan(placed);
      applyHere(VESSEL, placed.id);
      const fixture = setupStreamFixture({
        pinnedUt: NOW,
        suspendFrames: true,
      });
      render(
        <fixture.Provider>
          <FlightPlanUpkeep />
        </fixture.Provider>,
      );
      act(() => loadSave(fixture.emit));
      act(() => {
        inFlight(fixture);
        fixture.emit("dv.summary", {
          stageCount: 1,
          totalDvVac: dvInHand,
          totalDvAsl: dvInHand,
          totalDvActual: dvInHand,
        });
        fixture.emit(
          "vessel.maneuver",
          listing([left === undefined ? NODE : { ...NODE, dvRemaining: left }]),
        );
      });
      if (removed) act(() => fixture.emit("vessel.maneuver", listing([])));
      await act(async () => {});
    }
    const inputs = () => stored()[0]?.steps[1]?.inputs;

    it("can be placed again where its burn was not flown, though its time has passed", async () => {
      await fly(1_900, true);
      await waitFor(() => expect(inputs()).toEqual({ to: "Mun" }));
      expect(stored()[0]?.plannedTransfer).toBeDefined();
    });

    it("can be placed again where its burn was flown before the node went, from a burn planned after it", async () => {
      await fly(1_052, true);
      await waitFor(() =>
        expect(inputs()).toEqual({
          to: "Mun",
          dvFlown: expect.objectContaining({ magnitude: 848 }),
        }),
      );
      expect(stored()[0]?.plannedTransfer).toBeUndefined();
    });

    it("keeps what the node last had left where the game gave it, once its burn was flown", async () => {
      await fly(1_052, true, 7.1);
      await waitFor(() =>
        expect(inputs()).toEqual({
          to: "Mun",
          dvNodeLeft: expect.objectContaining({ magnitude: 7.1 }),
        }),
      );
    });

    it("keeps its node while the game still lists it", async () => {
      await fly(1_900, false);
      expect(inputs()).toMatchObject({ node: "node-9" });
      expect(inputs()?.dvAtNode).toMatchObject({ magnitude: 1_900 });
    });
  });

  it("follows its node on the screen that holds the plans with no Flight Plan open", async () => {
    const plan = withManeuver({
      at: 600,
      prograde: 100,
      normal: 0,
      radial: 0,
      node: "node-9",
    });
    savePlan(plan);
    applyHere(VESSEL, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    render(
      <fixture.Provider>
        <FlightPlanUpkeep />
      </fixture.Provider>,
    );
    act(() => loadSave(fixture.emit));
    act(() => {
      inFlight(fixture);
      fixture.emit("vessel.maneuver", {
        nodes: [
          {
            id: "node-9",
            ut: LAUNCH + 700,
            dvRadial: 5,
            dvNormal: 0,
            dvPrograde: 120,
            dvTotal: Math.hypot(5, 120),
            frame: ManeuverFrame.RadialNormalPrograde,
            patches: [],
          },
        ],
        planner: "stock",
      });
    });
    await waitFor(() =>
      expect(storedStep()).toMatchObject({ at: 700, prograde: 120 }),
    );
    await act(async () => {});
  });

  it("sends nothing from a joined screen whose readings lag the main screen's", async () => {
    const plan = withManeuver({
      at: 600,
      prograde: 100,
      normal: 0,
      radial: 0,
      node: "node-9",
    });
    /* The plan as the main screen holds it once it has seen the node moved, which this screen has not seen yet. */
    const moved = withManeuver({
      at: 700,
      prograde: 120,
      normal: 0,
      radial: 5,
      node: "node-9",
    });
    const sent: FlightPlan[] = [];
    setFlightPlanWriter({
      save: (p) => sent.push(p),
      remove: () => {},
      apply: () => {},
      send: () => {},
      carry: () => {},
      launch: () => {},
      blocked: () => undefined,
      onBlockedChange: () => () => {},
    });
    setRemoteFlightPlans({
      plans: [{ ...moved, save: "Apollo" }],
      applied: { [`Apollo/${VESSEL}`]: moved.id },
      applies: {},
      fired: {},
    });
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "plan-tile" }}>
          <FlightPlanComponent config={{}} id="plan-tile" h={12} />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );
    act(() => loadSave(fixture.emit));
    act(() => {
      inFlight(fixture);
      fixture.emit("vessel.maneuver", {
        nodes: [
          {
            id: "node-9",
            ut: LAUNCH + 600,
            dvRadial: 0,
            dvNormal: 0,
            dvPrograde: 100,
            dvTotal: 100,
            frame: ManeuverFrame.RadialNormalPrograde,
            patches: [],
          },
        ],
        planner: "stock",
      });
    });
    await act(async () => {});
    expect(sent).toEqual([]);
  });

  it("added on the pad has no time from lift-off until the craft has launched", () => {
    const step = maneuverStepOf(
      withManeuver({ at: 600, prograde: 100, normal: 0, radial: 0 }),
      {
        ut: value("ut", NOW + 600),
        prograde: 100,
        normal: 0,
        radial: 0,
        requiredDeltaV: 100,
      },
      "node-1",
      undefined,
    );
    expect(quantityOf(step, "at")).toBeUndefined();
    expect(asFlown(step).inputs.at).toBeUndefined();
  });

  it("is added in flight from the Maneuver Planner's own presets, one step per node the game takes", async () => {
    const plan = withManeuver({
      at: 600,
      prograde: 100,
      normal: 0,
      radial: 0,
    });
    savePlan({ ...plan, steps: plan.steps.slice(0, 1) });
    applyHere(VESSEL, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    const handler = vi.fn((_command: string, _args: unknown) => ({
      success: true,
      payload: "node-1",
    }));
    fixture.transport.setCommandHandler(handler);
    mount(fixture);
    act(() => inFlight(fixture));

    fireEvent.click(await screen.findByRole("button", { name: "+ Maneuver" }));
    const dialog = await screen.findByRole("dialog", { name: "Maneuver" });
    fireEvent.click(
      await within(dialog).findByRole("button", { name: "Add node" }),
    );

    await waitFor(() => expect(stored()[0]?.steps).toHaveLength(2));
    const [, added] = stored()[0]?.steps ?? [];
    expect(added?.kind).toBe(MANEUVER);
    expect(added?.inputs.node).toBe("node-1");
    const sent = handler.mock.calls.find((c) => c[0] === "vessel.maneuver.add");
    const ut = commandArgs<"vessel.maneuver.add">(sent?.[1])?.ut as number;
    expect(storedStep(1).at).toBeCloseTo(ut - LAUNCH, 6);
    await act(async () => {});
  });

  it("shows every section an Uplink adds to the Maneuver Planner, as the widget does", async () => {
    registerAugment({
      id: "test-planner-section",
      augments: "maneuver-planner.sections",
      component: () => <div>from-planner-section</div>,
    });
    const plan = withManeuver({ at: 600, prograde: 100, normal: 0, radial: 0 });
    savePlan(plan);
    applyHere(VESSEL, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    const view = mount(fixture);
    act(() => inFlight(fixture));

    fireEvent.click(await screen.findByRole("button", { name: "+ Maneuver" }));
    const dialog = await screen.findByRole("dialog", { name: "Maneuver" });
    expect(
      await within(dialog).findByText("from-planner-section"),
    ).toBeInTheDocument();
    view.unmount();
    clearAugments();
  });

  it("names the game's target in the rendezvous preset", async () => {
    const plan = withManeuver({ at: 600, prograde: 100, normal: 0, radial: 0 });
    savePlan({ ...plan, steps: plan.steps.slice(0, 1) });
    applyHere(VESSEL, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    mount(fixture);
    act(() => {
      inFlight(fixture);
      fixture.emit("vessel.target", { name: "Mun Station", kind: 0 });
    });

    fireEvent.click(await screen.findByRole("button", { name: "+ Maneuver" }));
    const dialog = await screen.findByRole("dialog", { name: "Maneuver" });
    fireEvent.change(within(dialog).getByLabelText("Maneuver preset"), {
      target: { value: "hohmann-rendezvous-target" },
    });
    expect(
      await within(dialog).findByText(/Target: Mun Station/),
    ).toBeInTheDocument();
    await act(async () => {});
  });

  for (const [when, at, keeps] of [
    ["before its burn, takes the step's link with it", 1_600, false],
    ["after its burn, leaves the completed step as it is", 600, true],
  ] as const) {
    it(`a node removed ${when}`, async () => {
      const plan = withManeuver({
        at,
        prograde: 100,
        normal: 0,
        radial: 0,
        node: "node-9",
      });
      savePlan(plan);
      applyHere(VESSEL, plan.id);
      const fixture = setupStreamFixture({
        pinnedUt: NOW,
        suspendFrames: true,
      });
      mount(fixture);
      const listing = (nodes: unknown[]) =>
        fixture.emit("vessel.maneuver", { nodes, planner: "stock" });
      act(() => {
        inFlight(fixture);
        listing([
          {
            id: "node-9",
            ut: LAUNCH + at,
            dvRadial: 0,
            dvNormal: 0,
            dvPrograde: 100,
            dvTotal: 100,
            frame: ManeuverFrame.RadialNormalPrograde,
            patches: [],
          },
        ]);
      });
      await act(async () => {});
      act(() => listing([]));

      await waitFor(() =>
        expect(stored()[0]?.steps[1]?.inputs.node).toBe(
          keeps ? "node-9" : undefined,
        ),
      );
      expect(storedStep()).toMatchObject({
        at,
        prograde: 100,
      });
      await act(async () => {});
    });
  }
});

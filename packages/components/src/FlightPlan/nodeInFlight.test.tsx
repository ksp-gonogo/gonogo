import { DashboardItemContext } from "@ksp-gonogo/core";
import {
  ManeuverFrame,
  Quality,
  Situation,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { TelemetryOverlayProvider } from "@ksp-gonogo/sitrep-sdk/spine";
import { commandArgs } from "@ksp-gonogo/sitrep-sdk/testing";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@ksp-gonogo/test-utils";
import {
  ModalProvider,
  NULL_DISPLAY,
  WidgetMetaContext,
  type WidgetMetaContextValue,
} from "@ksp-gonogo/ui-kit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ManeuverPlannerComponent } from "../ManeuverPlanner";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { FlightPlanComponent } from "./index";
import { type FlightPlan, MANEUVER } from "./plan";
import { readFlightPlanSet, resetPlanStoreCache, savePlan } from "./planStore";
import { applyHere, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";
import { FlightPlanUpkeep } from "./upkeep";

/** Where a Maneuver step's node can be placed in flight: from the Maneuver Planner, and nowhere that shows a predicted flight. */

const NOW = 1_000_000;
const LAUNCH = NOW - 1_000;
const VESSEL = "mun-hopper";

const PLAN: FlightPlan = {
  id: "with-maneuver",
  name: "With a maneuver",
  reserve: 0.1,
  steps: [
    { id: "s1", kind: "launch", inputs: { heading: value("°", 90) } },
    {
      id: "maneuver-2",
      kind: MANEUVER,
      inputs: {
        at: value("s", 1_600),
        prograde: value("m/s", 100),
        normal: value("m/s", 0),
        radial: value("m/s", 0),
      },
    },
  ],
};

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
}

const PLANNER: WidgetMetaContextValue = {
  componentId: "maneuver-planner",
  contributionSlots: [],
};

function planner() {
  return (
    <WidgetMetaContext.Provider value={PLANNER}>
      <DashboardItemContext.Provider value={{ instanceId: "planner" }}>
        <ManeuverPlannerComponent config={{}} id="planner" w={14} h={22} />
      </DashboardItemContext.Provider>
    </WidgetMetaContext.Provider>
  );
}

const PLACE = "Place node at T+26min 40s";
const place = () => screen.queryByRole("button", { name: PLACE });
/* Longer than a command button's SENT flash. */
const FLASH = { timeout: 4_000 };

describe("a Maneuver step's node in flight", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
    savePlan(PLAN);
    applyHere(VESSEL, PLAN.id);
  });

  function live(handler?: (command: string, args: unknown) => unknown) {
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    if (handler) fixture.transport.setCommandHandler(handler);
    render(<fixture.Provider>{planner()}</fixture.Provider>);
    act(() => loadSave(fixture.emit));
    return fixture;
  }

  it("is placed from the Maneuver Planner, which then offers it no more", async () => {
    const handler = vi.fn((_command: string, _args: unknown) => ({
      success: true,
      payload: "node-9",
    }));
    const fixture = live(handler);
    act(() => inFlight(fixture));

    fireEvent.click(await screen.findByRole("button", { name: PLACE }));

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
      expect(readFlightPlanSet().plans[0]?.steps[1]?.inputs.node).toBe(
        "node-9",
      ),
    );
    await waitFor(() => expect(place()).toBeNull());
    await act(async () => {});
  });

  /** The mod's acceptance of the latest press, sent ahead of the reply a delayed command waits for. */
  const accept = (fixture: ReturnType<typeof setupStreamFixture>) =>
    act(() => {
      fixture.transport.emitRaw({
        type: "command-accepted",
        requestId: fixture.transport.sentCommands.at(-1)?.requestId ?? "",
        oneWaySeconds: 40,
      });
      fixture.emitFrame();
    });

  it("is sent once while its reply is on the way, however often it is pressed", async () => {
    const handler = vi.fn((_command: string, _args: unknown) => ({
      success: true,
      payload: "node-9",
    }));
    const fixture = live(handler);
    act(() => inFlight(fixture));
    fixture.transport.holdCommands();
    const button = await screen.findByRole("button", { name: PLACE });

    fireEvent.click(button);
    accept(fixture);
    /* Past the button's SENT flash, with the reply still on its way. */
    const again = await screen.findByRole("button", { name: PLACE }, FLASH);
    fireEvent.click(again);

    expect(fixture.transport.sentCommands).toHaveLength(1);
    expect(again.getAttribute("aria-description")).toContain(
      "This step's node is being placed",
    );

    await act(async () => {
      fixture.transport.answerHeldCommands();
    });
    await waitFor(() => expect(place()).toBeNull());
    await act(async () => {});
  });

  it("says it is held with no route to the craft, in the mod's own words, rather than being placed", async () => {
    const fixture = live();
    act(() => inFlight(fixture));
    fixture.transport.holdCommands();
    const button = await screen.findByRole("button", { name: PLACE });

    fireEvent.click(button);
    const warning =
      "This centre's plan has no route to the craft, so the command waits here with no release time";
    act(() => {
      fixture.transport.emitRaw({
        type: "command-accepted",
        requestId: fixture.transport.sentCommands.at(-1)?.requestId ?? "",
        warning,
      });
      fixture.emitFrame();
    });

    const held = await screen.findByRole("button", { name: PLACE }, FLASH);
    await waitFor(() =>
      expect(held.getAttribute("aria-description")).toContain(warning),
    );
    expect(held.getAttribute("aria-description")).not.toContain("being placed");
    await act(async () => {
      fixture.transport.answerHeldCommands();
    });
    await act(async () => {});
  });

  /** Two planners on one screen, each with its own control for the one step. */
  async function twoControls(
    handler?: (command: string, args: unknown) => unknown,
  ) {
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    if (handler) fixture.transport.setCommandHandler(handler);
    render(
      <fixture.Provider>
        {planner()}
        {planner()}
      </fixture.Provider>,
    );
    act(() => loadSave(fixture.emit));
    act(() => inFlight(fixture));
    fixture.transport.holdCommands();
    const [first, second] = await screen.findAllByRole("button", {
      name: PLACE,
    });
    return { fixture, first, second };
  }

  it("is held on every control for the step, not only the one pressed", async () => {
    const { fixture, first, second } = await twoControls();

    fireEvent.click(first);
    accept(fixture);
    fireEvent.click(second);

    expect(fixture.transport.sentCommands).toHaveLength(1);
    await act(async () => {
      fixture.transport.answerHeldCommands();
    });
    await act(async () => {});
  });

  it("is offered again when the game refuses the node", async () => {
    const { fixture, first, second } = await twoControls(() => ({
      success: false,
      errorCode: 1,
    }));
    fireEvent.click(first);
    accept(fixture);
    await act(async () => {
      fixture.transport.answerHeldCommands();
    });
    fireEvent.click(second);

    expect(fixture.transport.sentCommands).toHaveLength(2);
    await act(async () => {});
  });

  /** The applied plan with its Maneuver step's inputs changed. */
  const withStep = (inputs: Record<string, unknown>) =>
    savePlan({
      ...PLAN,
      steps: [
        PLAN.steps[0],
        {
          ...PLAN.steps[1],
          inputs: { ...PLAN.steps[1].inputs, ...inputs },
        } as FlightPlan["steps"][number],
      ],
    });

  it("goes at the next apoapsis the command can reach, for a step anchored there", async () => {
    withStep({ moment: "apoapsis" });
    const handler = vi.fn((_command: string, _args: unknown) => ({
      success: true,
      payload: "node-9",
    }));
    const fixture = live(handler);
    act(() => inFlight(fixture));

    expect(
      await screen.findByText("Maneuver 100 m/s at apoapsis"),
    ).toBeTruthy();
    fireEvent.click(
      await screen.findByRole("button", { name: "Place node at apoapsis" }),
    );

    await waitFor(() => expect(handler).toHaveBeenCalled());
    const sent = handler.mock.calls.find((c) => c[0] === "vessel.maneuver.add");
    /* At periapsis at NOW, so apoapsis is half an orbit on. */
    const half = Math.PI * Math.sqrt(700_000 ** 3 / 3.5316e12);
    expect(commandArgs<"vessel.maneuver.add">(sent?.[1]).ut).toBeCloseTo(
      NOW + half,
      0,
    );
    await act(async () => {});
  });

  it("is not offered once its time has passed, and says so", async () => {
    withStep({ at: value("s", 400) });
    const fixture = live();
    act(() => inFlight(fixture));

    expect(
      await screen.findByText("This time has already passed"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Place node/ })).toBeNull();
    await act(async () => {});
  });

  it("draws its control disabled where the orbit has no such point", async () => {
    withStep({ moment: "ascending node" });
    const fixture = live();
    /* The fixture's orbit lies on the equator. */
    act(() => inFlight(fixture));

    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Place node at ascending node" })
          .getAttribute("aria-description"),
      ).toContain("This orbit has no ascending node"),
    );
    await act(async () => {});
  });

  it("waits, and does not say the orbit has no periapsis, where a closed orbit's place is not known at the time on screen", async () => {
    withStep({ moment: "periapsis" });
    const fixture = live();
    act(() => inFlight(fixture));
    /* A craft the game is simulating, read a second before the time on screen, with nothing to carry it there. */
    act(() =>
      fixture.emit(
        "vessel.orbit",
        {
          referenceBodyIndex: 1,
          sma: 700_000,
          ecc: 0.01,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: 0,
          epoch: NOW - 1,
          mu: 3.5316e12,
          timeToAp: 825,
          timeToPe: 1_650,
          patches: [],
          horizon: ANALYTIC_UNBOUNDED_HORIZON,
        },
        { validAt: NOW - 1, quality: Quality.Loaded },
      ),
    );

    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Place node at periapsis" })
          .getAttribute("aria-description"),
      ).toContain("Waiting for a settled orbit"),
    );
    await act(async () => {});
  });

  /* Outbound on an escape path, so its one periapsis is behind the craft. */
  const outbound = (fixture: ReturnType<typeof setupStreamFixture>) =>
    fixture.emit("vessel.orbit", {
      referenceBodyIndex: 1,
      sma: -1_000_000,
      ecc: 1.7,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0.5,
      epoch: NOW,
      mu: 3.5316e12,
      patches: [],
      horizon: ANALYTIC_UNBOUNDED_HORIZON,
    });

  it("says periapsis has passed once an escape path is outbound", async () => {
    withStep({ moment: "periapsis" });
    const fixture = live();
    act(() => {
      inFlight(fixture);
      outbound(fixture);
    });

    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Place node at periapsis" })
          .getAttribute("aria-description"),
      ).toContain("Periapsis has already passed"),
    );
    await act(async () => {});
  });

  it.each([
    ["a custom burn", 100],
    ["a worked-out burn with no predicted orbit", 0],
  ])("says the same in the editor of %s", async (_, prograde) => {
    withStep({ moment: "periapsis", prograde: value("m/s", prograde) });
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    render(
      <ModalProvider>
        <fixture.Provider>
          <FlightPlanSection />
        </fixture.Provider>
      </ModalProvider>,
    );
    act(() => loadSave(fixture.emit));
    act(() => {
      inFlight(fixture);
      outbound(fixture);
    });

    fireEvent.click(await screen.findByRole("button", { name: "Maneuver" }));
    const dialog = await screen.findByRole("dialog", { name: "Maneuver" });

    await waitFor(() =>
      expect(
        within(dialog)
          .getByRole("button", { name: "Place node" })
          .getAttribute("aria-description"),
      ).toBe("Periapsis has already passed"),
    );
    await act(async () => {});
  });

  /** The step's editor, opened from the pane of a predicted flight. */
  async function openEditor() {
    underPrediction(<FlightPlanSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Maneuver" }));
    return screen.findByRole("dialog", { name: "Maneuver" });
  }

  const choose = (dialog: HTMLElement, preset: string) =>
    fireEvent.change(within(dialog).getByLabelText("Maneuver preset"), {
      target: { value: preset },
    });

  const saved = () => readFlightPlanSet().plans[0]?.steps[1]?.inputs;

  it("keeps a saved step's time as the picker's entry until a preset is chosen", async () => {
    const dialog = await openEditor();
    const picker = within(dialog).getByLabelText("Maneuver preset");
    expect(
      within(picker).getByRole("option", { name: "Burn at T+26min 40s" }),
    ).toBeTruthy();
    expect(within(dialog).queryByLabelText(/^At/)).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await act(async () => {});

    expect(saved()?.moment).toBeUndefined();
    expect(saved()?.at).toBeDefined();
  });

  it("anchors the step to the chosen preset's point and drops its time", async () => {
    const dialog = await openEditor();
    choose(dialog, "custom-dn");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await act(async () => {});

    expect(saved()?.moment).toBe("descending node");
    expect(saved()?.at).toBeUndefined();
    expect(saved()?.prograde).toBeDefined();
  });

  it("offers a step with no time of its own no time to choose", async () => {
    withStep({ at: undefined, moment: "periapsis" });
    const dialog = await openEditor();

    expect(
      within(dialog).queryByRole("option", { name: /^Burn at T/ }),
    ).toBeNull();
    await act(async () => {});
  });

  it("reads its figures as unknown, and saves no circularising burn, without a predicted orbit", async () => {
    const dialog = await openEditor();
    choose(dialog, "circularize-apo");
    await act(async () => {});

    for (const label of ["ΔV", "New Ap", "New Pe", "New Ecc", "New T"]) {
      expect(
        within(dialog).getByText(label).nextElementSibling?.textContent,
      ).toBe(NULL_DISPLAY);
    }
    const save = within(dialog).getByRole("button", { name: "Save" });
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(save.getAttribute("aria-description")).toBe(
      "Waiting for a settled orbit",
    );
  });

  const offeredBy = (scope: HTMLElement) =>
    within(within(scope).getByLabelText("Maneuver preset"))
      .getAllByRole("option")
      .map((o) => o.textContent);

  it("offers no burn at a set time from the plan's + Maneuver", async () => {
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    render(
      <ModalProvider>
        <fixture.Provider>
          <FlightPlanSection />
        </fixture.Provider>
      </ModalProvider>,
    );
    act(() => loadSave(fixture.emit));
    act(() => inFlight(fixture));

    fireEvent.click(await screen.findByRole("button", { name: "+ Maneuver" }));
    const dialog = await screen.findByRole("dialog", { name: "Maneuver" });

    expect(offeredBy(dialog)).toContain("Custom burn at Apoapsis");
    expect(offeredBy(dialog)).not.toContain("Custom burn at UT");
    await act(async () => {});
  });

  it("still offers a burn at a set time on the Maneuver Planner", async () => {
    live();

    expect(offeredBy(document.body)).toContain("Custom burn at UT");
    await act(async () => {});
  });

  it("lists no applied plan inside the plan's own Maneuver dialog", async () => {
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    render(
      <ModalProvider>
        <fixture.Provider>
          <FlightPlanSection />
        </fixture.Provider>
      </ModalProvider>,
    );
    act(() => loadSave(fixture.emit));
    act(() => inFlight(fixture));

    fireEvent.click(await screen.findByRole("button", { name: "+ Maneuver" }));
    const dialog = await screen.findByRole("dialog", { name: "Maneuver" });
    await act(async () => {});

    expect(within(dialog).queryByText("Applied plan")).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: /Place node/ }),
    ).toBeNull();
  });

  it("is not offered before the craft is flying", async () => {
    const fixture = live();
    act(() => fixture.emit("spaceCenter.scene", { scene: "SpaceCenter" }));
    await act(async () => {});

    expect(place()).toBeNull();
  });

  /* A predicted flight holds the craft's identity and no way to command it. */
  function underPrediction(content: React.ReactNode) {
    const game = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    const run = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    render(
      <ModalProvider>
        <game.Provider>
          <run.Provider>
            <span />
          </run.Provider>
          <TelemetryOverlayProvider
            overlay={{
              mode: "planning",
              topics: ["vessel.identity", "vessel.orbit"],
              wholeCraft: true,
              client: run.client,
              store: run.store,
            }}
          >
            {content}
          </TelemetryOverlayProvider>
        </game.Provider>
      </ModalProvider>,
    );
    act(() => loadSave(game.emit));
    act(() => {
      inFlight(game);
      inFlight(run);
    });
  }

  it("is not offered in the pane of a predicted flight, where the step is still edited", async () => {
    underPrediction(<FlightPlanSection />);

    fireEvent.click(await screen.findByRole("button", { name: "Maneuver" }));
    const dialog = await screen.findByRole("dialog", { name: "Maneuver" });

    expect(within(dialog).getByRole("button", { name: "Save" })).toBeEnabled();
    expect(
      within(dialog).queryByRole("button", { name: /Place node/ }),
    ).toBeNull();
    await act(async () => {});
  });

  it("is not offered by the Maneuver Planner of a predicted flight", async () => {
    underPrediction(planner());
    await act(async () => {});

    expect(place()).toBeNull();
  });
});

describe("Place node on the Flight Plan widget's step", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
  });

  const maneuver = (id: string, at: number) => ({
    id,
    kind: MANEUVER,
    inputs: {
      at: value("s", at),
      prograde: value("m/s", 100),
      normal: value("m/s", 0),
      radial: value("m/s", 0),
    },
  });

  function tile(steps: FlightPlan["steps"] | undefined) {
    savePlan({ ...PLAN, steps: steps ?? PLAN.steps });
    if (steps) applyHere(VESSEL, PLAN.id);
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    const handler = vi.fn((_command: string, _args: unknown) => ({
      success: true,
      payload: "node-9",
    }));
    fixture.transport.setCommandHandler(handler);
    render(
      <ModalProvider>
        <fixture.Provider>
          <DashboardItemContext.Provider value={{ instanceId: "plan-tile" }}>
            <FlightPlanComponent config={{}} id="plan-tile" h={12} />
          </DashboardItemContext.Provider>
        </fixture.Provider>
      </ModalProvider>,
    );
    act(() => loadSave(fixture.emit));
    act(() => inFlight(fixture));
    return { fixture, handler };
  }

  const buttons = () => screen.queryAllByRole("button", { name: /Place node/ });

  it("is on the next unplaced Maneuver step alone", async () => {
    const { handler } = tile([
      PLAN.steps[0],
      maneuver("gone", 400),
      maneuver("next", 1_600),
      maneuver("after", 2_000),
    ]);

    await waitFor(() => expect(buttons()).toHaveLength(1));
    expect(screen.getByText("This time has already passed")).toBeTruthy();
    fireEvent.click(buttons()[0]);

    await waitFor(() => expect(handler).toHaveBeenCalled());
    const sent = handler.mock.calls.find((c) => c[0] === "vessel.maneuver.add");
    expect(commandArgs<"vessel.maneuver.add">(sent?.[1]).ut).toBe(
      LAUNCH + 1_600,
    );
    await act(async () => {});
  });

  it("locks by itself where maneuver planning is locked", async () => {
    const { fixture } = tile([PLAN.steps[0], maneuver("next", 1_600)]);
    act(() => {
      fixture.emit("system.uplink.gates", {
        channels: [],
        gates: [
          {
            command: "vessel.maneuver.add",
            verdict: {
              outcome: 1,
              errorCode: "notUnlocked",
              detail: "",
              missing: [
                { kind: 1, id: "MissionControl", name: "Mission Control" },
              ],
            },
          },
        ],
      });
    });

    await waitFor(() =>
      expect(buttons()[0]?.getAttribute("aria-description")).toContain(
        "Mission Control",
      ),
    );
    expect(screen.getByRole("heading", { name: "FLIGHT PLAN" })).toBeTruthy();
    expect(screen.getAllByText(/Maneuver/).length).toBeGreaterThan(0);
    await act(async () => {});
  });

  it("offers nothing before lift-off, where there is no orbit to place a node on", async () => {
    const { fixture } = tile([
      PLAN.steps[0],
      {
        ...maneuver("round", 1_600),
        inputs: { ...maneuver("round", 1_600).inputs, moment: "apoapsis" },
      },
    ]);
    await waitFor(() => expect(buttons()).toHaveLength(1));
    act(() => {
      fixture.emit("vessel.identity", {
        vesselId: VESSEL,
        name: "Mun Hopper",
        vesselType: 0,
        situation: Situation.PreLaunch,
        parentBodyIndex: 1,
        launchUt: null,
      });
    });

    await waitFor(() => expect(buttons()).toHaveLength(0));
    expect(screen.getByText(/at apoapsis/)).toBeTruthy();
    await act(async () => {});
  });

  it("offers a plan to apply where none is applied", async () => {
    tile(undefined);

    fireEvent.click(await screen.findByRole("button", { name: "Apply plan" }));
    const dialog = await screen.findByRole("dialog", { name: "Apply plan" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));

    expect(await screen.findByText(/Maneuver/)).toBeTruthy();
    expect(screen.queryByText("No plan applied")).toBeNull();
    await act(async () => {});
  });
});

describe("a Reach orbit step on a path out of the air", () => {
  const ORBIT: FlightPlan = {
    id: "to-orbit",
    name: "To orbit",
    reserve: 0.1,
    steps: [
      {
        id: "reach-orbit-1",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
      },
    ],
  };
  const RADIUS = 600_000;
  const MU = 3.5316e12;
  /* Apoapsis 80 km up, periapsis deep inside the body. */
  const APOAPSIS = RADIUS + 80_000;
  const SMA = (APOAPSIS + 100_000) / 2;

  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
    savePlan(ORBIT);
    applyHere(VESSEL, ORBIT.id);
  });

  async function flying(handler: (command: string, args: unknown) => unknown) {
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    fixture.transport.setCommandHandler(handler);
    render(
      <fixture.Provider>
        <FlightPlanUpkeep />
        <ModalProvider>
          <DashboardItemContext.Provider value={{ instanceId: "tile" }}>
            <FlightPlanComponent config={{}} id="tile" h={20} />
          </DashboardItemContext.Provider>
        </ModalProvider>
      </fixture.Provider>,
    );
    act(() => loadSave(fixture.emit));
    act(() => {
      inFlight(fixture);
      fixture.emit("trackingStation.bodies", {
        bodies: [
          {
            index: 1,
            name: "Kerbin",
            radius: RADIUS,
            atmosphere: { depth: 70_000 },
          },
        ],
      });
      fixture.emit(
        "vessel.orbit",
        {
          referenceBodyIndex: 1,
          sma: SMA,
          ecc: APOAPSIS / SMA - 1,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: 3,
          epoch: NOW,
          mu: MU,
          patches: [],
          horizon: ANALYTIC_UNBOUNDED_HORIZON,
        },
        { validAt: NOW },
      );
      fixture.emitFrame();
    });

    return fixture;
  }

  it("places the burn that circularises it at apoapsis", async () => {
    const handler = vi.fn((_command: string, _args: unknown) => ({
      success: true,
      payload: "node-3",
    }));
    await flying(handler);

    const button = await screen.findByRole("button", {
      name: /^Place node at/,
    });
    await waitFor(() =>
      expect(button.getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(button);

    await waitFor(() =>
      expect(handler).toHaveBeenCalledWith(
        "vessel.maneuver.add",
        expect.anything(),
      ),
    );
    const sent = commandArgs<"vessel.maneuver.add">(
      handler.mock.calls.find((c) => c[0] === "vessel.maneuver.add")?.[1],
    );
    expect(sent.prograde).toBeCloseTo(
      Math.sqrt(MU / APOAPSIS) - Math.sqrt(MU * (2 / APOAPSIS - 1 / SMA)),
      0,
    );
    await waitFor(() =>
      expect(readFlightPlanSet().plans[0]?.steps[0]?.inputs.nodes).toBe(
        "node-3",
      ),
    );
    expect(
      readFlightPlanSet().plans[0]?.steps[0]?.inputs.prograde,
    ).toBeUndefined();
    await act(async () => {});
  });

  const listing = (ids: string[]) => ({
    planner: "stock",
    nodes: ids.map((id, i) => ({
      id,
      ut: NOW + 600 + i * 600,
      dvRadial: 0,
      dvNormal: 0,
      dvPrograde: 100,
      dvTotal: 100,
      dvRemaining: 100,
      frame: ManeuverFrame.RadialNormalPrograde,
      patches: [],
    })),
  });

  it("places both burns to an orbit above where the path comes to", async () => {
    savePlan({
      ...ORBIT,
      steps: ORBIT.steps.map((s) => ({
        ...s,
        inputs: { ...s.inputs, periapsis: value("m", 200_000) },
      })),
    });
    resetPlanStoreCache();
    let placed = 0;
    const handler = vi.fn((_command: string, _args: unknown) => {
      placed += 1;
      return { success: true, payload: `node-${placed}` };
    });
    const fixture = await flying(handler);

    const button = await screen.findByRole("button", {
      name: /^Place 2 nodes/,
    });
    await waitFor(() =>
      expect(button.getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(button);

    await waitFor(() =>
      expect(readFlightPlanSet().plans[0]?.steps[0]?.inputs.nodes).toBe(
        "node-1 node-2",
      ),
    );
    const sent = handler.mock.calls
      .filter((c) => c[0] === "vessel.maneuver.add")
      .map((c) => commandArgs<"vessel.maneuver.add">(c[1]));
    expect(sent).toHaveLength(2);
    const circular = (r: number) => Math.sqrt(MU / r);
    const raised = APOAPSIS + RADIUS + 200_000;
    expect(sent[0]?.prograde).toBeCloseTo(
      Math.sqrt(MU * (2 / APOAPSIS - 2 / raised)) -
        Math.sqrt(MU * (2 / APOAPSIS - 1 / SMA)),
      0,
    );
    expect(sent[1]?.prograde).toBeCloseTo(
      circular(RADIUS + 200_000) -
        Math.sqrt(MU * (2 / (RADIUS + 200_000) - 2 / raised)),
      0,
    );
    /* Half an orbit of the transfer between the two. */
    expect(Number(sent[1]?.ut) - Number(sent[0]?.ut)).toBeCloseTo(
      Math.PI * Math.sqrt((raised / 2) ** 3 / MU),
      0,
    );

    act(() => fixture.emit("vessel.maneuver", listing(["node-1", "node-2"])));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /^Place (node|2 nodes)/ }),
      ).toBeNull(),
    );
    act(() => fixture.emit("vessel.maneuver", listing([])));
    await waitFor(() =>
      expect(
        readFlightPlanSet().plans[0]?.steps[0]?.inputs.nodes,
      ).toBeUndefined(),
    );
    await screen.findByRole("button", { name: /^Place 2 nodes/ });
    await act(async () => {});
  });
});

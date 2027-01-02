import { setModeLayer } from "@ksp-gonogo/sitrep-client";
import { CatalogContact, Situation, value } from "@ksp-gonogo/sitrep-sdk";
import { TelemetryOverlayProvider } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, renderHook } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import twoStage from "../../../core/src/planning/__fixtures__/editor-two-stage.json";
import { flightWire } from "../../../core/src/planning/flightFixture";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { resetManualDoneCache } from "./manualStep";
import type { FlightPlan, PlanStep } from "./plan";
import { recordPlanStepFired } from "./planFired";
import {
  applyPlan,
  resetPlanStoreCache,
  setRemoteFlightPlans,
  useApplyCount,
} from "./planStore";
import { applyHere, loadSave } from "./saveScene";
import { currentStepIndex, scorePlan } from "./scoring";
import { usePlanLive } from "./usePlanLive";

const plan: FlightPlan = {
  id: "p",
  name: "P",
  reserve: 0.1,
  steps: [{ id: "up", kind: "launch", inputs: {} }],
};

function emitCraft(
  fixture: ReturnType<typeof setupStreamFixture>,
  situation: Situation,
  launchUt: number | null,
  dvVac: number,
  vesselId = "v1",
) {
  loadSave(fixture.emit);
  fixture.emit("vessel.identity", {
    vesselId,
    name: "Active Vessel",
    vesselType: 0,
    situation,
    parentBodyIndex: 1,
    launchUt,
  });
  fixture.emit("dv.summary", {
    stageCount: 3,
    totalDvVac: dvVac,
    totalDvAsl: dvVac,
    totalDvActual: dvVac,
  });
}

const span = (id: string, fromUt: number, toUt: number) => ({
  id,
  kind: "step",
  fromUt,
  toUt,
});

/** The plan's progress along a predicted run that lifted off at 0, read at the cursor, with the step spans Planning states and a sample of the flight at each time given. */
function predicted(
  flown: FlightPlan,
  {
    cursor,
    spans,
    sampledAt,
    flown: applied = true,
    launchUt = 0,
  }: {
    cursor: number;
    spans?: (ReturnType<typeof span> & { unmet?: boolean })[];
    sampledAt: number[];
    flown?: boolean;
    /** The lift-off the run states: `null` for a run that fires no stage. */
    launchUt?: number | null;
  },
) {
  act(() =>
    setModeLayer({
      mode: "planning",
      entry: 1,
      modelled: true,
      frames: [],
      ...(spans ? { steps: spans } : {}),
    }),
  );
  const live = setupStreamFixture({ pinnedUt: cursor, suspendFrames: true });
  const run = setupStreamFixture({ pinnedUt: cursor, suspendFrames: true });
  const hook = renderHook(() => usePlanLive(flown, applied), {
    wrapper: ({ children }) => (
      <live.Provider>
        <run.Provider>
          <span />
        </run.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel", "dv"],
            client: run.client,
            store: run.store,
          }}
        >
          {children}
        </TelemetryOverlayProvider>
      </live.Provider>
    ),
  });
  const identity = {
    vesselId: "v1",
    situation: 6,
    parentBodyIndex: 1,
    launchUt,
  };
  act(() => {
    loadSave(live.emit);
    live.emit("vessel.identity", identity);
    for (const t of sampledAt) {
      const when = { validAt: t, deliveredAt: t * 1000 };
      run.emit("vessel.identity", identity, when);
      run.emit("vessel.flight", { altitudeAsl: 20_000 }, when);
    }
  });
  return hook;
}

describe("the plan's live flight", () => {
  afterEach(() => {
    act(() => setModeLayer(undefined));
  });

  it("keeps the Δv held on the pad when the mission time stops being known in flight", () => {
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    const { result } = renderHook(() => usePlanLive(plan), {
      wrapper: fixture.Provider,
    });
    act(() => emitCraft(fixture, Situation.PreLaunch, null, 5_000));
    expect(result.current.progress.vacuumDvAtLaunch?.in("m/s").valueOf()).toBe(
      5_000,
    );
    act(() => emitCraft(fixture, Situation.Flying, 0, 3_000));
    act(() => emitCraft(fixture, Situation.Flying, null, 2_500));
    expect(result.current.progress.vacuumDvAtLaunch?.in("m/s").valueOf()).toBe(
      5_000,
    );
  });

  it("plans a Reach orbit step's burns from the craft's own orbit while Planning shows a predicted one", () => {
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
    const circular = (altitude: number) =>
      flightWire(twoStage as never, kerbin as never, 100, { altitude });
    const toHigher: FlightPlan = {
      ...plan,
      steps: [
        {
          id: "up",
          kind: "reach-orbit",
          inputs: { body: "Kerbin", periapsis: value("km", 300) },
        },
      ],
    };
    act(() =>
      setModeLayer({
        mode: "planning",
        entry: 1,
        modelled: true,
        frames: [],
      }),
    );
    const live = setupStreamFixture({ pinnedUt: 100, suspendFrames: true });
    const run = setupStreamFixture({ pinnedUt: 100, suspendFrames: true });
    const { result } = renderHook(() => usePlanLive(toHigher), {
      wrapper: ({ children }) => (
        <live.Provider>
          <run.Provider>
            <span />
          </run.Provider>
          <TelemetryOverlayProvider
            overlay={{
              mode: "planning",
              topics: ["vessel", "dv"],
              client: run.client,
              store: run.store,
            }}
          >
            {children}
          </TelemetryOverlayProvider>
        </live.Provider>
      ),
    });
    act(() => {
      loadSave(live.emit);
      live.emit("trackingStation.bodies", kerbin);
      const craft = circular(250_000);
      live.emit("vessel.identity", craft["vessel.identity"]);
      live.emit("vessel.orbit", craft["vessel.orbit"]);
      /* The prediction at the moment on screen has the craft in the orbit the step asks for. */
      const ahead = circular(300_000);
      run.emit("vessel.identity", ahead["vessel.identity"]);
      run.emit("vessel.orbit", ahead["vessel.orbit"]);
    });

    expect(
      result.current.live.reachBurns
        ?.get("up")
        ?.map((b) => Math.round(b.prograde.in("m/s").valueOf())),
    ).toEqual([29, 29]);
  });

  describe("the latch across a reload and a revert", () => {
    beforeEach(() => {
      localStorage.clear();
    });

    const groups = (state: boolean) => ({
      actionGroups: [{ index: 1, state }],
    });

    function fly(vesselId = "v1", epoch?: number) {
      const fixture = setupStreamFixture({
        pinnedUt: 112,
        suspendFrames: true,
      });
      const hook = renderHook(() => usePlanLive(plan), {
        wrapper: fixture.Provider,
      });
      const meta = epoch === undefined ? undefined : { timelineEpoch: epoch };
      act(() => {
        fixture.emit("vessel.control", groups(false), meta);
        emitCraft(fixture, Situation.PreLaunch, null, 5_000, vesselId);
      });
      act(() => {
        fixture.emit("vessel.control", groups(true), meta);
        fixture.emit("vessel.flight", { altitudeAsl: 20_000 }, meta);
        emitCraft(fixture, Situation.Flying, 0, 4_000, vesselId);
      });
      return { fixture, hook };
    }

    it("keeps when each step finished and each group fired across a reload", () => {
      const first = fly();
      expect(first.hook.result.current.progress.doneAt.has("up")).toBe(true);
      expect(first.hook.result.current.live.firedAt.has(1)).toBe(true);
      first.hook.unmount();

      const second = fly();
      const { progress, live } = second.hook.result.current;
      expect(Number(progress.doneAt.get("up"))).toBe(112);
      expect(Number(live.firedAt.get(1))).toBe(112);
      expect(Number(progress.vacuumDvAtLaunch)).toBe(5_000);
    });

    it("clears the latch when the craft is back on the pad", () => {
      const first = fly();
      act(() => emitCraft(first.fixture, Situation.PreLaunch, null, 5_000));
      const { progress, live } = first.hook.result.current;
      expect(progress.doneAt.size).toBe(0);
      expect(live.firedAt.size).toBe(0);
      first.hook.unmount();
      expect(
        JSON.parse(localStorage.getItem("gonogo.flightPlans.latch") ?? "{}")[
          "Apollo/v1/p"
        ]?.doneAt ?? {},
      ).toEqual({});
    });

    it("clears the latch when a newer timeline starts", () => {
      const first = fly("v1", 0);
      expect(first.hook.result.current.progress.doneAt.has("up")).toBe(true);
      act(() => {
        first.fixture.emit("vessel.control", groups(false), {
          timelineEpoch: 1,
        });
        emitCraft(first.fixture, Situation.Flying, null, 4_000);
      });
      expect(first.hook.result.current.progress.doneAt.size).toBe(0);
      expect(first.hook.result.current.live.firedAt.size).toBe(0);
    });

    it("gives each craft its own latch", () => {
      const a = fly("v1");
      a.hook.unmount();
      const fixture = setupStreamFixture({
        pinnedUt: 112,
        suspendFrames: true,
      });
      const b = renderHook(() => usePlanLive(plan), {
        wrapper: fixture.Provider,
      });
      act(() => emitCraft(fixture, Situation.PreLaunch, null, 3_000, "v2"));
      expect(b.result.current.progress.doneAt.size).toBe(0);
      expect(Number(b.result.current.progress.vacuumDvAtLaunch)).toBe(3_000);
    });

    it("reads a craft that is not known yet as unknown, never as a stored latch", () => {
      const first = fly();
      first.hook.unmount();
      const fixture = setupStreamFixture({
        pinnedUt: 112,
        suspendFrames: true,
      });
      const { result } = renderHook(() => usePlanLive(plan), {
        wrapper: fixture.Provider,
      });
      expect(result.current.progress.doneAt.size).toBe(0);
      expect(result.current.live.missionTime).toBeUndefined();
    });
  });

  describe("a wait step in a flown plan", () => {
    beforeEach(() => {
      localStorage.clear();
      resetManualDoneCache();
    });

    const wait = (
      id: string,
      kind: string,
      inputs: PlanStep["inputs"],
    ): PlanStep => ({ id, kind, inputs });
    const minute = wait("hold", "wait", { duration: value("s", 60) });
    const climb: PlanStep = { id: "up", kind: "launch", inputs: {} };
    const burn = wait("burn", "maneuver", { at: value("s", 100) });
    const of = (...steps: PlanStep[]): FlightPlan => ({ ...plan, steps });

    function mount(flown: FlightPlan) {
      const fixture = setupStreamFixture({
        pinnedUt: 10,
        suspendFrames: true,
      });
      const hook = renderHook(() => usePlanLive(flown), {
        wrapper: fixture.Provider,
      });
      const pad = () =>
        act(() => emitCraft(fixture, Situation.PreLaunch, null, 5_000));
      /* The clock moves in its own pass, so the samples are judged at the new view time. */
      const at = (ut: number) => {
        act(() => fixture.scrubTo(ut));
        act(() => {
          fixture.emit("vessel.flight", { altitudeAsl: 20_000 });
          emitCraft(fixture, Situation.Flying, 0, 4_000);
        });
      };
      const done = () => [...hook.result.current.progress.doneAt.keys()];
      const current = () =>
        currentStepIndex(flown, hook.result.current.progress);
      return { fixture, hook, pad, at, done, current };
    }

    it("starts a plan first seen on a craft already flying at that moment, so a first wait is done that long after", () => {
      const flight = mount(
        of(wait("hold", "wait", { duration: value("s", 30) })),
      );
      flight.at(100);
      flight.at(129);
      expect(flight.done()).toEqual([]);
      flight.at(130);
      expect(flight.done()).toEqual(["hold"]);
    });

    it("stops counting at the last contact with a craft declared lost", () => {
      const flight = mount(of(climb, minute));
      flight.pad();
      flight.at(30);
      act(() =>
        flight.fixture.emit("trackingStation.catalog", {
          entries: [
            { vesselId: "v1", contact: CatalogContact.Lost, lastContactUt: 40 },
          ],
        }),
      );
      flight.at(200);
      expect(flight.hook.result.current.live.missionTime?.magnitude).toBe(40);
      expect(flight.done()).toEqual(["up"]);
    });

    it.each([
      ["silent", CatalogContact.Silent, "v1"],
      ["overdue", CatalogContact.Overdue, "v1"],
      ["another craft's loss", CatalogContact.Lost, "v2"],
    ])("counts on for %s", (_, contact, vesselId) => {
      const flight = mount(of(climb, minute));
      flight.pad();
      flight.at(30);
      act(() =>
        flight.fixture.emit("trackingStation.catalog", {
          entries: [{ vesselId, contact, lastContactUt: 40 }],
        }),
      );
      flight.at(200);
      expect(flight.hook.result.current.live.missionTime?.magnitude).toBe(200);
      expect(flight.done()).toEqual(["up", "hold"]);
    });

    it("is done once its time has passed since the step before it, and the plan moves on", () => {
      const flight = mount(of(climb, minute, burn));
      flight.pad();
      flight.at(30);
      expect(flight.done()).toEqual(["up"]);
      expect(flight.current()).toBe(1);
      flight.at(89);
      expect(flight.done()).toEqual(["up"]);
      flight.at(90);
      expect(flight.done()).toEqual(["up", "hold"]);
      flight.at(100);
      expect(flight.done()).toEqual(["up", "hold", "burn"]);
    });

    it("counts from lift-off as the first step of a plan seen on the pad", () => {
      const flight = mount(of(minute));
      flight.pad();
      flight.at(59);
      expect(flight.done()).toEqual([]);
      flight.at(60);
      expect(flight.done()).toEqual(["hold"]);
    });

    it("keeps that it was seen on the pad across a reload", () => {
      const first = mount(of(minute));
      first.pad();
      first.at(30);
      first.hook.unmount();
      const second = mount(of(minute));
      second.at(60);
      expect(second.done()).toEqual(["hold"]);
    });

    it("holds the steps after a first wait on a craft first seen flying until the wait is done", () => {
      const flight = mount(of(minute, burn));
      flight.at(500);
      expect(flight.done()).toEqual([]);
      expect(flight.current()).toBe(0);
      flight.at(560);
      expect(flight.done()).toEqual(["hold", "burn"]);
    });

    it.each([
      "apoapsis",
      "maneuver node",
      "altitude",
      "phase angle",
    ])("is passed over as not known where the flight cannot tell the end of a wait until %s", (until) => {
      const manual = wait("hand", "manual", {
        label: "Deploy",
        duration: value("s", 30),
      });
      const flight = mount(of(climb, wait("hold", "wait", { until }), manual));
      flight.pad();
      flight.at(500);
      expect(flight.done()).toEqual(["up"]);
      /* The manual step is the one being flown, so its Done button is offered. */
      expect(flight.current()).toBe(2);
      act(() => flight.hook.result.current.markDone("hand"));
      expect(flight.done()).toEqual(["up", "hand"]);
      expect(flight.current()).toBe(1);
    });

    it("leaves a step fired as the plan reaches it not known behind a wait that is not known", () => {
      const fairing = wait("fairing", "action-group", {
        group: 2,
        when: "none",
      });
      const flight = mount(
        of(
          climb,
          wait("hold", "wait", { until: "maneuver node", node: 1 }),
          fairing,
        ),
      );
      flight.pad();
      flight.at(500);
      expect(flight.done()).toEqual(["up"]);
      expect(flight.hook.result.current.progress.notKnown).toContain("fairing");
    });

    it("never reads a step fired as the plan reaches it as done until its group changes", () => {
      const fairing = wait("fairing", "action-group", {
        group: 1,
        when: "none",
      });
      const flight = mount(of(climb, fairing, burn));
      flight.pad();
      act(() =>
        flight.fixture.emit("vessel.control", {
          actionGroups: [{ index: 1, state: false }],
        }),
      );
      flight.at(500);
      expect(flight.done()).toEqual(["up", "burn"]);
      act(() =>
        flight.fixture.emit("vessel.control", {
          actionGroups: [{ index: 1, state: true }],
        }),
      );
      expect(flight.done()).toEqual(["up", "burn", "fairing"]);
    });

    it("holds the steps after an Action group step that waits for telemetry until its group fires", () => {
      const fairing = wait("fairing", "action-group", {
        group: 1,
        armed: "yes",
        when: "threshold",
        reading: "vessel.flight.altitudeAsl",
        op: ">=",
        limit: value("m", 50_000),
      });
      const flight = mount(of(climb, fairing, burn));
      flight.pad();
      act(() =>
        flight.fixture.emit("vessel.control", {
          actionGroups: [{ index: 1, state: false }],
        }),
      );
      flight.at(500);
      expect(flight.done()).toEqual(["up"]);
      expect(flight.current()).toBe(1);
      act(() =>
        flight.fixture.emit("vessel.control", {
          actionGroups: [{ index: 1, state: true }],
        }),
      );
      flight.at(510);
      expect(flight.done()).toEqual(["up", "fairing", "burn"]);
    });

    it("is the current step while nothing after it is left to fly", () => {
      const flight = mount(
        of(climb, wait("hold", "wait", { until: "maneuver node", node: 1 })),
      );
      flight.pad();
      flight.at(500);
      expect(flight.done()).toEqual(["up"]);
      expect(flight.current()).toBe(1);
    });

    it("keeps the steps the craft has done at their own times along a run predicted in flight, and takes the rest from the run", () => {
      const rest = wait("rest", "wait", { duration: value("s", 60) });
      const flown = of(climb, minute, rest);
      const flight = mount(flown);
      flight.pad();
      flight.at(30);
      flight.at(90);
      expect(flight.done()).toEqual(["up", "hold"]);
      const held = new Map(flight.hook.result.current.progress.doneAt);
      flight.hook.unmount();

      /* The run is predicted from now, 120 s into the flight, and holds only what is left to do. */
      const { result } = predicted(flown, {
        cursor: 200,
        spans: [span("rest", 120, 180)],
        sampledAt: [120, 195],
      });
      const doneAt = result.current.progress.doneAt;
      expect([...doneAt.keys()]).toEqual(["up", "hold", "rest"]);
      expect(doneAt.get("up")).toEqual(held.get("up"));
      expect(doneAt.get("hold")).toEqual(held.get("hold"));
      expect(Number(doneAt.get("rest"))).toBe(180);
    });
  });

  describe("a plan along a predicted run", () => {
    beforeEach(() => {
      localStorage.clear();
    });

    const climb: PlanStep = { id: "up", kind: "launch", inputs: {} };
    const wait = (id: string, seconds: number): PlanStep => ({
      id,
      kind: "wait",
      inputs: { duration: value("s", seconds) },
    });
    const of = (...steps: PlanStep[]): FlightPlan => ({ ...plan, steps });
    const waits = of(climb, wait("hold", 300), wait("rest", 600));
    const spans = [
      span("up", 0, 760.2),
      span("hold", 760.2, 1_060.2),
      span("rest", 1_060.2, 1_660.2),
    ];
    /* Coasting samples further apart than the gap between a step's end and the one after it. */
    const sampledAt = [1, 760.9, 1_060.2, 1_073.4, 1_665, 1_676.1];
    const times = (
      doneAt: ReturnType<typeof usePlanLive>["progress"]["doneAt"],
    ) => [...doneAt].map(([id, at]) => [id, Number(at)]);

    it("is done in a run that fires no stage, timed from the run's start", () => {
      const { result } = predicted(of(wait("hold", 120), wait("rest", 600)), {
        cursor: 1_400,
        spans: [span("hold", 1_000, 1_120), span("rest", 1_120, 1_720)],
        sampledAt: [1_001, 1_300],
        launchUt: null,
      });
      expect(times(result.current.progress.doneAt)).toEqual([["hold", 120]]);
      expect(Number(result.current.live.missionTime)).toBe(400);
      expect(result.current.live.launchUt).toBe(1_000);
    });

    it("is done at the run's own step ends, however far apart its samples are", () => {
      const { result } = predicted(waits, {
        cursor: 2_000,
        spans,
        sampledAt,
      });
      expect(times(result.current.progress.doneAt)).toEqual([
        ["up", 760.2],
        ["hold", 1_060.2],
        ["rest", 1_660.2],
      ]);
    });

    it("is done only as far as the cursor has come, with no sample at the step's end", () => {
      const { result } = predicted(waits, {
        cursor: 1_061,
        spans,
        sampledAt: [1, 700, 1_500],
      });
      expect(times(result.current.progress.doneAt)).toEqual([
        ["up", 760.2],
        ["hold", 1_060.2],
      ]);
    });

    it("is not done with a step the run ended while still in", () => {
      const { result } = predicted(waits, {
        cursor: 2_000,
        spans: [spans[0], { ...span("hold", 760.2, 900), unmet: true }],
        sampledAt,
      });
      expect(times(result.current.progress.doneAt)).toEqual([["up", 760.2]]);
      expect([...(result.current.progress.notKnown ?? [])]).toEqual([]);
    });

    it("does not know a step the run did not fly, and takes the one after it from the run", () => {
      const burn: PlanStep = {
        id: "burn",
        kind: "maneuver",
        inputs: { at: value("s", 100) },
      };
      const { result } = predicted(of(climb, burn, wait("rest", 600)), {
        cursor: 2_000,
        spans: [spans[0], span("rest", 760.2, 1_360.2)],
        sampledAt,
      });
      expect(times(result.current.progress.doneAt)).toEqual([
        ["up", 760.2],
        ["rest", 1_360.2],
      ]);
      expect([...(result.current.progress.notKnown ?? [])]).toEqual(["burn"]);
    });

    it("says nothing of a step the run did not fly until the cursor reaches it", () => {
      const { result } = predicted(of(climb, wait("hold", 300)), {
        cursor: 500,
        spans: [spans[0]],
        sampledAt,
      });
      expect(result.current.progress.doneAt.size).toBe(0);
      expect([...(result.current.progress.notKnown ?? [])]).toEqual([]);
    });

    it("fires an Action group at the end of its step, and goes on past one the run never met", () => {
      const group = (id: string, n: number): PlanStep => ({
        id,
        kind: "action-group",
        inputs: { group: n, when: "none" },
      });
      const { result } = predicted(
        of(climb, group("never", 1), group("fairing", 2), wait("rest", 600)),
        {
          cursor: 2_000,
          spans: [
            spans[0],
            { ...span("never", 760.2, 1_900), unmet: true },
            span("fairing", 760.2, 760.2),
            span("rest", 760.2, 1_360.2),
          ],
          sampledAt,
        },
      );
      expect(times(result.current.progress.doneAt)).toEqual([
        ["up", 760.2],
        ["fairing", 760.2],
        ["rest", 1_360.2],
      ]);
      expect(
        [...result.current.live.firedAt].map(([n, at]) => [n, Number(at)]),
      ).toEqual([[2, 760.2]]);
    });

    it("has nothing done before the run has stated its steps", () => {
      const { result } = predicted(waits, { cursor: 2_000, sampledAt });
      expect(result.current.progress.doneAt.size).toBe(0);
      expect([...(result.current.progress.notKnown ?? [])]).toEqual([]);
    });
  });

  describe("a Land step on the body the craft lifts off from", () => {
    beforeEach(() => {
      localStorage.clear();
    });

    it("is not done in the moment the game reads the craft as landed at lift-off, and is once it comes down", () => {
      const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
      const flown: FlightPlan = {
        ...plan,
        steps: [{ id: "down", kind: "land", inputs: { on: "Kerbin" } }],
      };
      const hook = renderHook(() => usePlanLive(flown), {
        wrapper: fixture.Provider,
      });
      act(() => {
        fixture.emit("trackingStation.bodies", {
          bodies: [{ index: 1, name: "Kerbin", radius: 600_000 }],
        });
        emitCraft(fixture, Situation.PreLaunch, null, 5_000);
      });
      expect(hook.result.current.live.body).toBe("Kerbin");
      const done = () => [...hook.result.current.progress.doneAt.keys()];
      const at = (ut: number, situation: Situation) => {
        act(() => fixture.scrubTo(ut));
        act(() => emitCraft(fixture, situation, 10, 4_000));
      };

      at(10, Situation.Landed);
      expect(done()).toEqual([]);
      at(40, Situation.Flying);
      expect(done()).toEqual([]);
      at(300, Situation.Landed);
      expect(done()).toEqual(["down"]);
    });
  });

  describe("a step the flight has no way to judge, or judges from the pad", () => {
    beforeEach(() => {
      localStorage.clear();
    });

    const burn: PlanStep = {
      id: "burn",
      kind: "maneuver",
      inputs: { at: value("s", 100) },
    };
    const takeOff: PlanStep = {
      id: "roll",
      kind: "take-off",
      inputs: { until: value("m", 150) },
    };

    function fly(steps: PlanStep[], padAltitude: number | null = 70) {
      const flown: FlightPlan = { ...plan, steps };
      const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
      const hook = renderHook(() => usePlanLive(flown), {
        wrapper: fixture.Provider,
      });
      if (padAltitude !== null) {
        act(() => {
          fixture.emit("vessel.flight", { altitudeAsl: padAltitude });
          emitCraft(fixture, Situation.PreLaunch, null, 5_000);
        });
      }
      const at = (ut: number, altitudeAsl: number) => {
        act(() => fixture.scrubTo(ut));
        act(() => {
          fixture.emit("vessel.flight", { altitudeAsl });
          emitCraft(fixture, Situation.Flying, 0, 4_000);
        });
      };
      const done = () => [...hook.result.current.progress.doneAt.keys()];
      const score = () =>
        scorePlan(
          flown,
          hook.result.current.live,
          hook.result.current.progress,
        );
      return { hook, at, done, score };
    }

    it("is done taking off once the craft is its height above where it stood", () => {
      const flight = fly([takeOff, burn]);
      flight.at(30, 219);
      expect(flight.done()).toEqual([]);
      expect(flight.score().current).toBe(0);
      flight.at(40, 220);
      expect(flight.done()).toEqual(["roll"]);
    });

    it("keeps the height it stood at across a reload", () => {
      const first = fly([takeOff]);
      first.at(30, 100);
      first.hook.unmount();
      const second = fly([takeOff], null);
      second.at(40, 220);
      expect(second.done()).toEqual(["roll"]);
    });

    it("does not know a take-off it never saw from the pad, and holds back nothing", () => {
      const flight = fly([takeOff, burn], null);
      flight.at(500, 3_000);
      expect(flight.done()).toEqual(["burn"]);
    });

    it.each([
      "target",
      "settle-propellant",
      "demo.ascent",
    ])("passes over a %s step as not known, never done", (kind) => {
      const flight = fly([{ id: "x", kind, inputs: {} }, burn]);
      flight.at(500, 3_000);
      expect(flight.done()).toEqual(["burn"]);
      expect([...(flight.hook.result.current.progress.notKnown ?? [])]).toEqual(
        ["x"],
      );
    });

    it("gives no Δv verdict past a step that needs Δv and is not known to have flown", () => {
      const ascent: PlanStep = {
        id: "x",
        kind: "demo.ascent",
        inputs: {},
        needsDv: value("m/s", 3_400),
      };
      const hand: PlanStep = { id: "hand", kind: "manual", inputs: {} };
      const later: PlanStep = {
        id: "later",
        kind: "land",
        inputs: { on: "Mun" },
        needsDv: value("m/s", 500),
      };
      const flight = fly([ascent, hand, later]);
      flight.at(500, 3_000);
      const scored = flight.score();
      expect(scored.current).toBe(1);
      expect(scored.steps.map((s) => s.status.kind)).toEqual([
        "unscored",
        "current",
        "unscored",
      ]);
      expect(scored.need).toBeUndefined();
      expect(scored.margin).toBeUndefined();
      expect(scored.left).toBeDefined();
      expect(scored.state.kind).toBe("unknown");
    });
  });

  describe("what latches a step", () => {
    beforeEach(() => {
      localStorage.clear();
      resetPlanStoreCache();
    });

    function fly(flown: boolean) {
      const fixture = setupStreamFixture({
        pinnedUt: 112,
        suspendFrames: true,
      });
      const hook = renderHook(() => usePlanLive(plan, flown), {
        wrapper: fixture.Provider,
      });
      act(() => {
        fixture.emit("vessel.flight", { altitudeAsl: 20_000 });
        emitCraft(fixture, Situation.Flying, 0, 4_000);
      });
      return hook;
    }

    const stored = () => localStorage.getItem("gonogo.flightPlans.latch");

    it("is never a preview of a plan the craft is not flying", () => {
      const preview = fly(false);
      expect(preview.result.current.progress.doneAt.size).toBe(0);
      act(() => preview.result.current.markDone("up"));
      expect(stored()).toBeNull();
      expect(localStorage.getItem("gonogo.flightPlans.manualDone")).toBeNull();
    });

    it("is never a preview of a plan the craft is not flying, along a predicted run", () => {
      const { result } = predicted(plan, {
        cursor: 200,
        spans: [span("up", 0, 90)],
        sampledAt: [1, 90, 150],
        flown: false,
      });
      expect(result.current.progress.doneAt.size).toBe(0);
    });

    it("counts each save's applies apart, though copied saves share vessel ids", () => {
      applyPlan({ save: "Apollo", craft: "v1" }, plan.id);
      applyPlan({ save: "Apollo", craft: "v1" }, plan.id);
      applyPlan({ save: "Gemini", craft: "v1" }, plan.id);
      const { result } = renderHook(() => [
        useApplyCount({ save: "Apollo", craft: "v1" }),
        useApplyCount({ save: "Gemini", craft: "v1" }),
      ]);
      expect(result.current).toEqual([2, 1]);
    });

    it("forgets a manual step's Done mark when the plan is applied again", () => {
      const hand: FlightPlan = {
        ...plan,
        steps: [{ id: "hand", kind: "manual", inputs: {} }],
      };
      applyHere("v1", hand.id);
      const fixture = setupStreamFixture({
        pinnedUt: 112,
        suspendFrames: true,
      });
      const { result } = renderHook(() => usePlanLive(hand, true), {
        wrapper: fixture.Provider,
      });
      act(() => emitCraft(fixture, Situation.Flying, 0, 4_000));
      act(() => result.current.markDone("hand"));
      expect(result.current.progress.doneAt.has("hand")).toBe(true);
      act(() => applyHere("v1", hand.id));
      expect(result.current.progress.doneAt.size).toBe(0);
    });

    it("starts again when the plan is applied again", () => {
      applyHere("v1", plan.id);
      const first = fly(true);
      expect(first.result.current.progress.doneAt.has("up")).toBe(true);
      first.unmount();
      applyHere("v1", plan.id);
      const fixture = setupStreamFixture({
        pinnedUt: 112,
        suspendFrames: true,
      });
      const second = renderHook(() => usePlanLive(plan, true), {
        wrapper: fixture.Provider,
      });
      act(() => emitCraft(fixture, Situation.Flying, 0, 4_000));
      expect(second.result.current.progress.doneAt.size).toBe(0);
    });

    const chutes: PlanStep = {
      id: "g",
      kind: "action-group",
      inputs: {
        group: 5,
        armed: "yes",
        when: "threshold",
        reading: "vessel.flight.altitudeAsl",
        op: ">=",
        limit: value("m", 0),
      },
    };

    function join(fired: boolean) {
      const flown: FlightPlan = { ...plan, steps: [chutes] };
      setRemoteFlightPlans({
        plans: [flown],
        applied: { "Apollo/v1": flown.id },
        applies: { "Apollo/v1": 2 },
        fired: fired
          ? {
              [`Apollo/v1/${flown.id}/g`]: {
                save: "Apollo",
                vessel: "v1",
                plan: flown.id,
                step: "g",
                apply: 2,
                flight: 40,
                ut: 386,
              },
            }
          : {},
      });
      const fixture = setupStreamFixture({
        pinnedUt: 500,
        suspendFrames: true,
      });
      const hook = renderHook(() => usePlanLive(flown, true), {
        wrapper: fixture.Provider,
      });
      act(() => {
        fixture.emit("vessel.flight", { altitudeAsl: 20_000 });
        emitCraft(fixture, Situation.Flying, 40, 4_000);
      });
      return hook;
    }

    it("never reads a step with a condition as fired because the condition holds", () => {
      expect(join(false).result.current.progress.doneAt.size).toBe(0);
      act(() => setRemoteFlightPlans(undefined));
    });

    it("reads on a joined screen as the main screen says it fired", () => {
      const hook = join(true);
      expect(Number(hook.result.current.progress.doneAt.get("g"))).toBe(346);
      hook.unmount();
      act(() => setRemoteFlightPlans(undefined));
    });

    describe("on a screen joined to the main screen", () => {
      afterEach(() => {
        act(() => setRemoteFlightPlans(undefined));
      });

      /* The main screen judged the launch done 30 s after lift-off, under the second apply of the plan. */
      const hostLatch = (epoch?: number) => ({
        "Apollo/v1/p": {
          ...(epoch === undefined ? {} : { epoch }),
          apply: 2,
          doneAt: { up: 30 },
          failedAt: {},
          firedAt: {},
        },
      });

      function joinedFlight(latches?: ReturnType<typeof hostLatch>) {
        setRemoteFlightPlans({
          plans: [plan],
          applied: { "Apollo/v1": plan.id },
          applies: { "Apollo/v1": 2 },
          fired: {},
          ...(latches ? { latches } : {}),
        });
        const fixture = setupStreamFixture({
          pinnedUt: 500,
          suspendFrames: true,
        });
        const hook = renderHook(() => usePlanLive(plan, true), {
          wrapper: fixture.Provider,
        });
        act(() => {
          fixture.emit("vessel.flight", { altitudeAsl: 20_000 });
          emitCraft(fixture, Situation.Flying, 40, 4_000);
        });
        return hook;
      }

      it("shows each step done at the time the main screen judged it, not when this screen first saw it", () => {
        const { result } = joinedFlight(hostLatch());
        expect(Number(result.current.progress.doneAt.get("up"))).toBe(30);
      });

      it("takes the main screen's time when it arrives after this screen judged the step itself", () => {
        const { result } = joinedFlight();
        expect(Number(result.current.progress.doneAt.get("up"))).toBe(460);
        act(() =>
          setRemoteFlightPlans({
            plans: [plan],
            applied: { "Apollo/v1": plan.id },
            applies: { "Apollo/v1": 2 },
            fired: {},
            latches: hostLatch(),
          }),
        );
        expect(Number(result.current.progress.doneAt.get("up"))).toBe(30);
      });

      it("judges the steps itself while the main screen keeps no record of this apply", () => {
        const { result } = joinedFlight({
          "Apollo/v1/p": { ...hostLatch()["Apollo/v1/p"], apply: 1 },
        });
        expect(Number(result.current.progress.doneAt.get("up"))).toBe(460);
      });

      it("goes back to the main screen's record once the craft it saw on the pad has lifted off", () => {
        setRemoteFlightPlans({
          plans: [plan],
          applied: { "Apollo/v1": plan.id },
          applies: { "Apollo/v1": 2 },
          fired: {},
          latches: hostLatch(),
        });
        const fixture = setupStreamFixture({
          pinnedUt: 500,
          suspendFrames: true,
        });
        const { result } = renderHook(() => usePlanLive(plan, true), {
          wrapper: fixture.Provider,
        });
        act(() => emitCraft(fixture, Situation.PreLaunch, null, 5_000));
        expect(result.current.progress.doneAt.size).toBe(0);
        act(() => {
          fixture.emit("vessel.flight", { altitudeAsl: 20_000 });
          emitCraft(fixture, Situation.Flying, 40, 4_000);
        });
        expect(Number(result.current.progress.doneAt.get("up"))).toBe(30);
      });

      it("keeps nothing of its own", () => {
        joinedFlight();
        expect(localStorage.getItem("gonogo.flightPlans.latch")).toBeNull();
      });
    });

    describe("a step edited after it ended", () => {
      const fired = (after: number): PlanStep => ({
        id: "g",
        kind: "action-group",
        inputs: { group: 5, when: "time", after: value("s", after) },
      });

      function flyEdited(first: PlanStep, applied = false) {
        if (!applied) applyHere("v1", "p");
        const fixture = setupStreamFixture({
          pinnedUt: 500,
          suspendFrames: true,
        });
        const hook = renderHook(
          ({ flown }: { flown: FlightPlan }) => {
            const { live, progress } = usePlanLive(flown, true);
            return scorePlan(flown, live, progress);
          },
          {
            wrapper: fixture.Provider,
            initialProps: { flown: { ...plan, steps: [first] } },
          },
        );
        act(() => {
          fixture.emit("vessel.flight", { altitudeAsl: 20_000 });
          emitCraft(fixture, Situation.Flying, 40, 4_000);
        });
        return hook;
      }

      it("shows its Done time beside the condition it was judged against, not the edited one", () => {
        const hook = flyEdited(fired(300));
        act(() =>
          recordPlanStepFired(
            {
              save: "Apollo",
              vessel: "v1",
              plan: "p",
              step: "g",
              apply: 1,
              flight: 40,
            },
            346,
          ),
        );
        hook.rerender({ flown: { ...plan, steps: [fired(4_200)] } });
        const [step] = hook.result.current.steps;
        expect(step?.status).toEqual({ kind: "done", at: value("s", 306) });
        expect(Number(step?.step.inputs.after)).toBe(300);
      });

      it("keeps the step as it was judged across a reload", () => {
        const first = flyEdited({
          id: "up",
          kind: "launch",
          inputs: { clearAltitude: value("m", 10_000) },
        });
        first.unmount();
        const second = flyEdited(
          {
            id: "up",
            kind: "launch",
            inputs: { clearAltitude: value("m", 15_000) },
          },
          true,
        );
        const [step] = second.result.current.steps;
        expect(step?.status.kind).toBe("done");
        expect(Number(step?.step.inputs.clearAltitude)).toBe(10_000);
      });

      it("is judged as edited once the plan is applied again", () => {
        const hook = flyEdited({
          id: "up",
          kind: "launch",
          inputs: { clearAltitude: value("m", 10_000) },
        });
        hook.rerender({
          flown: {
            ...plan,
            steps: [
              {
                id: "up",
                kind: "launch",
                inputs: { clearAltitude: value("m", 30_000) },
              },
            ],
          },
        });
        act(() => applyHere("v1", "p"));
        const [step] = hook.result.current.steps;
        expect(step?.status.kind).not.toBe("done");
        expect(Number(step?.step.inputs.clearAltitude)).toBe(30_000);
      });
    });

    it("is done at the moment its alarm fired, for the apply that fired it", () => {
      const fairing: PlanStep = {
        id: "g",
        kind: "action-group",
        inputs: {
          group: 5,
          when: "threshold",
          reading: "vessel.flight.altitudeAsl",
          op: ">=",
          limit: value("m", 90_000),
        },
      };
      const flown: FlightPlan = { ...plan, steps: [fairing] };
      applyHere("v1", flown.id);
      const fixture = setupStreamFixture({
        pinnedUt: 500,
        suspendFrames: true,
      });
      const { result } = renderHook(() => usePlanLive(flown, true), {
        wrapper: fixture.Provider,
      });
      act(() => emitCraft(fixture, Situation.Flying, 40, 4_000));
      expect(result.current.progress.doneAt.size).toBe(0);
      act(() =>
        recordPlanStepFired(
          {
            save: "Apollo",
            vessel: "v1",
            plan: flown.id,
            step: "g",
            apply: 1,
            flight: 40,
          },
          386,
        ),
      );
      expect(Number(result.current.progress.doneAt.get("g"))).toBe(346);
      expect(Number(result.current.live.firedAt.get(5))).toBe(346);
      act(() => applyHere("v1", flown.id));
      expect(result.current.progress.doneAt.size).toBe(0);
    });
  });
});

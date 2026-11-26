import { Situation, value } from "@ksp-gonogo/sitrep-sdk";
import { TelemetryOverlayProvider } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, renderHook } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

describe("the plan's live flight", () => {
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
    const minute = wait("hold", "wait-time", { duration: value("s", 60) });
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
        of(wait("hold", "wait-time", { duration: value("s", 30) })),
      );
      flight.at(100);
      flight.at(129);
      expect(flight.done()).toEqual([]);
      flight.at(130);
      expect(flight.done()).toEqual(["hold"]);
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
      "wait-orbit",
      "wait-node",
      "wait-altitude",
      "wait-phase",
    ])("is passed over as not known where the flight cannot tell the end of a %s", (kind) => {
      const manual = wait("hand", "manual", {
        label: "Deploy",
        duration: value("s", 30),
      });
      const flight = mount(of(climb, wait("hold", kind, {}), manual));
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
        of(climb, wait("hold", "wait-node", { node: 1 }), fairing),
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
      const flight = mount(of(climb, wait("hold", "wait-node", { node: 1 })));
      flight.pad();
      flight.at(500);
      expect(flight.done()).toEqual(["up"]);
      expect(flight.current()).toBe(1);
    });

    it.each([
      { cursor: 50, expected: ["up"] },
      { cursor: 200, expected: ["up", "hold", "burn"] },
    ])("is judged the same way along a predicted run, at the cursor $cursor", ({
      cursor,
      expected,
    }) => {
      const fairing = wait("fairing", "action-group", {
        group: 2,
        when: "none",
      });
      const flown = of(
        climb,
        minute,
        wait("node", "wait-node", {}),
        fairing,
        burn,
      );
      const live = setupStreamFixture({
        pinnedUt: cursor,
        suspendFrames: true,
      });
      const run = setupStreamFixture({
        pinnedUt: cursor,
        suspendFrames: true,
      });
      const { result } = renderHook(() => usePlanLive(flown), {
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
      const when = (validAt: number) => ({
        validAt,
        deliveredAt: validAt * 1000,
      });
      act(() => {
        run.emit(
          "vessel.identity",
          { vesselId: "v1", situation: 6, parentBodyIndex: 1, launchUt: 0 },
          when(1),
        );
        for (const t of [1, 30, 90, 150])
          run.emit("vessel.flight", { altitudeAsl: 20_000 }, when(t));
        live.emit("vessel.identity", {
          vesselId: "v1",
          situation: 6,
          parentBodyIndex: 1,
          launchUt: 0,
        });
      });
      expect([...result.current.progress.doneAt.keys()]).toEqual(expected);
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
      const live = setupStreamFixture({ pinnedUt: 200, suspendFrames: true });
      const run = setupStreamFixture({ pinnedUt: 200, suspendFrames: true });
      const { result } = renderHook(() => usePlanLive(plan, false), {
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
      const when = (validAt: number) => ({
        validAt,
        deliveredAt: validAt * 1000,
      });
      act(() => {
        run.emit(
          "vessel.identity",
          { vesselId: "v1", situation: 6, parentBodyIndex: 1, launchUt: 0 },
          when(1),
        );
        for (const t of [1, 30, 90, 150])
          run.emit("vessel.flight", { altitudeAsl: 20_000 }, when(t));
        live.emit("vessel.identity", {
          vesselId: "v1",
          situation: 6,
          parentBodyIndex: 1,
          launchUt: 0,
        });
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

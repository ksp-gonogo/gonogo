import {
  applyPlan,
  resetPlanStoreCache,
  savePlan,
} from "@ksp-gonogo/components";
import { memoryStorage } from "@ksp-gonogo/core/test";
import {
  setActiveTelemetryClientForTests,
  setActiveTimelineStoreForTests,
  setActiveViewClockForTests,
} from "@ksp-gonogo/sitrep-client";
import { Situation, value } from "@ksp-gonogo/sitrep-sdk";
import { act, render } from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { AlarmHostService } from "./AlarmHostService";
import { PlanAlarmSync } from "./PlanAlarmSync";

const CRAFT = "craft-1";
const SAVE = "Apollo";
const PLAN = {
  id: "p1",
  name: "One",
  reserve: 0.1,
  steps: [
    {
      id: "g",
      kind: "action-group",
      inputs: {
        group: 5,
        armed: "yes",
        when: "threshold",
        reading: "vessel.flight.altitudeAsl",
        op: ">=",
        limit: value("m", 0),
        sustain: value("s", 0),
      },
    },
  ],
};

/**
 * One page load of the main screen against a mod that fires every alarm the
 * moment it is armed, which is what a condition that already holds does. The
 * real alarm host, bridge and plan sync run on a real client; `storage` is what
 * a reload keeps.
 */
function load(storage: Storage, arms: string[], clockAt: number) {
  const fixture = setupStreamFixture({
    pinnedUt: clockAt,
    suspendFrames: true,
  });
  const roster = new Map<string, object>();
  let ut = clockAt;
  let epoch = 1;
  const meta = () => ({ validAt: ut, deliveredAt: ut, timelineEpoch: epoch });
  const publish = () =>
    act(() => fixture.emit("alarm.activeList", [...roster.values()], meta()));
  const fire = (id: string) =>
    queueMicrotask(() => {
      publish();
      act(() =>
        fixture.emit(
          "alarm.scet.fired",
          { id, firedAtUt: ut, actionsWithheld: false },
          meta(),
        ),
      );
    });
  fixture.transport.setCommandHandler((command, args) => {
    const id = String(Reflect.get(Object(args), "id"));
    if (command === "alarm.scet.plan.upload") {
      /* Every step not sent as already ended is armed, and fires at once. */
      const steps: unknown = Reflect.get(Object(args), "steps");
      for (const step of Array.isArray(steps) ? steps : []) {
        const stepId: unknown = Reflect.get(Object(step), "id");
        if (typeof stepId !== "string") continue;
        if (Reflect.get(Object(step), "endedAtUt") != null) continue;
        arms.push(stepId);
        roster.set(stepId, {
          ...Object(step),
          state: 1,
          firedAtUt: ut,
        });
        fire(stepId);
      }
      return { success: true };
    }
    if (command === "alarm.scet.arm") {
      arms.push(id);
      roster.set(id, { ...Object(args), id, state: 1, firedAtUt: ut });
      queueMicrotask(() => {
        publish();
        act(() =>
          fixture.emit(
            "alarm.scet.fired",
            { id, firedAtUt: ut, actionsWithheld: false },
            meta(),
          ),
        );
      });
    }
    if (command === "alarm.scet.disarm") {
      roster.delete(id);
      queueMicrotask(publish);
    }
    return null;
  });
  setActiveTelemetryClientForTests(fixture.client);
  setActiveTimelineStoreForTests(fixture.store);
  setActiveViewClockForTests(fixture.store.clock);
  const host = new AlarmHostService(null, { storage, tickIntervalMs: 1_000 });
  const view = render(
    <fixture.Provider>
      <PlanAlarmSync service={host} />
    </fixture.Provider>,
  );
  const settle = async () => {
    for (let i = 0; i < 4; i += 1) {
      await act(() => vi.advanceTimersByTimeAsync(1_100));
    }
  };
  return {
    host,
    settle,
    publish,
    /** The craft reports, at `at`, having lifted off at `launchUt`, `null` while on the pad. */
    async craft(at: number, launchUt: number | null) {
      ut = at;
      act(() => {
        fixture.store.clock.scrubTo(at);
        fixture.store.beginFrame();
      });
      act(() =>
        fixture.emit(
          "ksp.saves",
          { save: SAVE, quicksave: null, previousQuicksave: null },
          meta(),
        ),
      );
      act(() =>
        fixture.emit(
          "vessel.identity",
          {
            vesselId: CRAFT,
            name: CRAFT,
            vesselType: 0,
            situation:
              launchUt === null ? Situation.PreLaunch : Situation.Orbiting,
            parentBodyIndex: 1,
            launchUt,
          },
          meta(),
        ),
      );
      publish();
      await settle();
    },
    async revert(at: number, launchUt: number | null) {
      epoch += 1;
      await this.craft(at, launchUt);
    },
    close() {
      view.unmount();
      host.dispose();
    },
  };
}

describe("a plan's alarm fires its group once per apply", () => {
  let page: ReturnType<typeof load> | undefined;
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    resetPlanStoreCache();
    savePlan(PLAN);
    applyPlan({ save: SAVE, craft: CRAFT }, PLAN.id);
  });
  afterEach(() => {
    page?.close();
    page = undefined;
    setActiveTelemetryClientForTests(undefined);
    setActiveViewClockForTests(undefined);
    vi.useRealTimers();
  });

  it("is not armed again at lift-off after firing on the pad", async () => {
    const arms: string[] = [];
    page = load(memoryStorage(), arms, 100);
    await page.craft(100, null);
    expect(arms).toHaveLength(1);
    await page.craft(200, 150);
    expect(arms).toHaveLength(1);
  });

  it("is not armed again by a reload whose clock starts behind the fire", async () => {
    const storage = memoryStorage();
    const arms: string[] = [];
    page = load(storage, arms, 385);
    await page.craft(385, 37);
    expect(arms).toHaveLength(1);
    page.close();
    page = load(storage, arms, 109);
    page.publish();
    await page.settle();
    await page.craft(600, 37);
    expect(arms).toHaveLength(1);
  });

  it("is not armed again when the alarm has left the list, however it left", async () => {
    const storage = memoryStorage();
    const arms: string[] = [];
    page = load(storage, arms, 385);
    await page.craft(385, 37);
    page.close();
    storage.removeItem("gonogo.alarms.list");
    page = load(storage, arms, 542);
    await page.craft(542, 37);
    expect(arms).toHaveLength(1);
  });

  it("is armed again by applying the plan again", async () => {
    const arms: string[] = [];
    page = load(memoryStorage(), arms, 385);
    await page.craft(385, 37);
    act(() => applyPlan({ save: SAVE, craft: CRAFT }, PLAN.id));
    await page.settle();
    expect(arms).toHaveLength(2);
  });

  it("is armed again by a revert, though its alarm is no longer held", async () => {
    const storage = memoryStorage();
    const arms: string[] = [];
    page = load(storage, arms, 385);
    await page.craft(385, 37);
    page.close();
    storage.removeItem("gonogo.alarms.list");
    page = load(storage, arms, 542);
    await page.craft(542, 37);
    expect(arms).toHaveLength(1);
    await page.revert(200, 37);
    expect(arms).toHaveLength(2);
  });

  it("is armed again by a revert to before it fired", async () => {
    const arms: string[] = [];
    page = load(memoryStorage(), arms, 385);
    await page.craft(385, 37);
    await page.revert(200, 37);
    expect(arms).toHaveLength(2);
  });
});

describe("the operator's own alarm after a reload", () => {
  let page: ReturnType<typeof load> | undefined;
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    resetPlanStoreCache();
  });
  afterEach(() => {
    page?.close();
    page = undefined;
    setActiveTelemetryClientForTests(undefined);
    setActiveViewClockForTests(undefined);
    vi.useRealTimers();
  });

  async function fired(storage: Storage, arms: string[]) {
    page = load(storage, arms, 385);
    await page.craft(385, 37);
    page.host.addAlarm({
      name: "Fairing",
      trigger: {
        kind: "threshold",
        dataKey: "vessel.flight.altitudeAsl",
        topic: "vessel.flight",
        fieldPath: "altitudeAsl",
        op: ">=",
        value: 0,
        sustainSeconds: 0,
        vantage: "scet",
      },
      onFire: [{ kind: "action-group", action: "AG5" }],
    });
    page.publish();
    await page.settle();
    expect(arms).toHaveLength(1);
  }

  it("is not armed again by a view clock that starts behind the fire", async () => {
    const storage = memoryStorage();
    const arms: string[] = [];
    await fired(storage, arms);
    page?.close();
    page = load(storage, arms, 109);
    await page.craft(109, 37);
    await page.craft(600, 37);
    expect(arms).toHaveLength(1);
    expect(page.host.snapshot().alarms[0]?.state).toBe("fired");
  });

  it("is armed again once the mod states a later timeline behind the fire", async () => {
    const arms: string[] = [];
    await fired(memoryStorage(), arms);
    await page?.revert(200, 37);
    expect(arms).toHaveLength(2);
  });
});

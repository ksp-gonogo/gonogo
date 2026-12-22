import {
  planStepFiredAt,
  planStepsFiredOn,
  recordPlanStepFired,
} from "@ksp-gonogo/components";
import { memoryStorage } from "@ksp-gonogo/core/test";
import {
  KspParameterState,
  ScetAlarmActionKind,
  ScetAlarmConditionKind,
  ScetAlarmThresholdOp,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PeerHostService } from "../peer/PeerHostService";
import type { PeerMessage } from "../peer/protocol";
import { AlarmHostService } from "./AlarmHostService";
import { ScetAlarmBridge } from "./ScetAlarmBridge";
import type { Alarm, AlarmTrigger, PlanAlarmWant } from "./types";

const noPeers = {
  onPeerConnect: (() => () => {}) as PeerHostService["onPeerConnect"],
  onAlarmAdd: (() => () => {}) as PeerHostService["onAlarmAdd"],
  onAlarmUpdate: (() => () => {}) as PeerHostService["onAlarmUpdate"],
  onAlarmDelete: (() => () => {}) as PeerHostService["onAlarmDelete"],
  onAlarmAcknowledge: (() => () => {}) as PeerHostService["onAlarmAcknowledge"],
  onAlarmAckUnscheduledWarp: (() =>
    () => {}) as PeerHostService["onAlarmAckUnscheduledWarp"],
  onAlarmWarpIntent: (() => () => {}) as PeerHostService["onAlarmWarpIntent"],
  onAlarmControl: (() => () => {}) as PeerHostService["onAlarmControl"],
  sendToPeer: (_peerId: string, _msg: PeerMessage) => {},
  broadcast: (_msg: PeerMessage) => {},
} as PeerHostService;

const above = (value: number): AlarmTrigger => ({
  kind: "threshold",
  dataKey: "vessel.flight.altitudeAsl",
  topic: "vessel.flight",
  fieldPath: "altitudeAsl",
  op: ">=",
  value,
  sustainSeconds: 0,
  vantage: "scet",
});

const aboardAbove = (limit: number): PlanAlarmWant["aboard"] => ({
  name: "",
  condition: {
    kind: ScetAlarmConditionKind.Threshold,
    ut: value("ut", 0),
    leadSeconds: value("s", 0),
    topic: "vessel.flight",
    fieldPath: "altitudeAsl",
    op: ScetAlarmThresholdOp.GreaterThanOrEqual,
    threshold: limit,
    sustainSeconds: value("s", 0),
    contractId: "",
    parameterTitle: "",
    targetState: KspParameterState.Complete,
  },
  afterSeconds: value("s", 0),
  onFire: [{ kind: ScetAlarmActionKind.ActionGroup, group: 2 }],
  stopsWarp: true,
});

const want = (step: string, value: number) => ({
  step,
  name: `Group ${step}`,
  group: 2,
  trigger: above(value),
  aboard: aboardAbove(value),
});

const scope = (vessel: string, plan = "p1", flight = 1_000) => ({
  save: "Apollo",
  vessel,
  plan,
  flight,
});

const onPad = (vessel: string, plan = "p1") => ({
  save: "Apollo",
  vessel,
  plan,
});

const step = {
  save: "Apollo",
  vessel: "craft-1",
  plan: "p1",
  step: "a",
};

const firedAlarm = (flight?: number): Alarm => ({
  id: "f",
  name: "Group a",
  trigger: above(55_000),
  state: "fired",
  createdBy: "main",
  createdAt: 0,
  matchSinceUT: 5,
  owner: { ...step, ...(flight === undefined ? {} : { flight }) },
  onFire: [{ kind: "action-group", action: "AG2" }],
});

describe("the alarms a plan's Action group steps arm", () => {
  let service: AlarmHostService | null = null;
  beforeEach(() => localStorage.clear());
  afterEach(() => service?.dispose());

  function start(stored: Alarm[] = []) {
    const storage = memoryStorage();
    storage.setItem("gonogo.alarms.list", JSON.stringify(stored));
    service = new AlarmHostService(noPeers, {
      storage,
      tickIntervalMs: 3_600_000,
    });
    return service;
  }
  it("arms one alarm per step that fires its group, which the operator's list does not show", () => {
    const s = start();
    s.syncPlanAlarms(scope("craft-1"), [want("a", 55_000)]);
    expect(s.snapshot().alarms).toEqual([]);
    const owned = s.plannedAlarms();
    expect(owned).toHaveLength(1);
    expect(owned[0]).toMatchObject({
      owner: {
        save: "Apollo",
        plan: "p1",
        step: "a",
        vessel: "craft-1",
        flight: 1_000,
      },
      state: "pending",
      onFire: [{ kind: "action-group", action: "AG2" }],
    });
  });

  it("sends the craft the plan whole, once while it is unchanged and again with the next revision when it changes", () => {
    const s = start();
    const upload = vi.fn();
    vi.spyOn(ScetAlarmBridge.prototype, "upload").mockImplementation(upload);
    s.syncPlanAlarms(scope("craft-1"), [want("a", 55_000), want("b", 70_000)]);
    s.syncPlanAlarms(scope("craft-1"), [want("a", 55_000), want("b", 70_000)]);
    expect(upload).toHaveBeenCalledTimes(1);
    const first = upload.mock.calls[0][0];
    expect(first).toMatchObject({
      save: "Apollo",
      vessel: "vessel:craft-1",
      plan: "p1",
    });
    const ids = s.plannedAlarms().map((x) => x.id);
    expect(first.steps.map((x: { id: string }) => x.id)).toEqual(ids);
    expect(first.steps[0].endedAtUt).toBeNull();
    s.syncPlanAlarms(scope("craft-1"), [want("a", 60_000)]);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls[1][0].revision).toBeGreaterThan(first.revision);
    expect(upload.mock.calls[1][0].steps).toHaveLength(1);
  });

  it("counts an upload above every one sent before the page was reloaded, so the craft takes it", () => {
    const upload = vi.fn();
    vi.spyOn(ScetAlarmBridge.prototype, "upload").mockImplementation(upload);
    const storage = memoryStorage();
    const load = () => {
      service?.dispose();
      service = new AlarmHostService(noPeers, {
        storage,
        tickIntervalMs: 3_600_000,
      });
      return service;
    };
    const before = load();
    for (const limit of [50_000, 55_000, 60_000])
      before.syncPlanAlarms(scope("craft-1"), [want("a", limit)]);
    load().syncPlanAlarms(scope("craft-1"), [want("a", 70_000)]);
    const revisions = upload.mock.calls.map(([args]) => args.revision);
    expect(revisions).toHaveLength(4);
    expect(revisions[3]).toBeGreaterThan(revisions[2]);
  });

  it("counts an upload above those another host sent earlier", () => {
    const upload = vi.fn();
    vi.spyOn(ScetAlarmBridge.prototype, "upload").mockImplementation(upload);
    const host = (nowMs: number) => {
      service?.dispose();
      service = new AlarmHostService(noPeers, {
        storage: memoryStorage(),
        tickIntervalMs: 3_600_000,
        nowMs: () => nowMs,
      });
      return service;
    };
    const first = host(Date.UTC(2027, 0, 1, 12, 0));
    for (const limit of [50_000, 55_000, 60_000])
      first.syncPlanAlarms(scope("craft-1"), [want("a", limit)]);
    host(Date.UTC(2027, 0, 1, 12, 5)).syncPlanAlarms(scope("craft-1"), [
      want("a", 70_000),
    ]);
    const revisions = upload.mock.calls.map(([args]) => args.revision);
    expect(revisions[3]).toBeGreaterThan(revisions[2]);
  });

  it("sends a step that has fired with the instant it fired at, so the craft does not arm it again", () => {
    const s = start();
    const upload = vi.fn();
    vi.spyOn(ScetAlarmBridge.prototype, "upload").mockImplementation(upload);
    recordPlanStepFired({ ...step, flight: 1_000 }, 1_234);
    s.syncPlanAlarms(scope("craft-1"), [want("a", 55_000), want("b", 70_000)]);
    const steps = upload.mock.calls[0][0].steps;
    expect(Number(steps[0].endedAtUt)).toBe(1_234);
    expect(steps[1].endedAtUt).toBeNull();
  });

  it("tells a fired armed step as any fired alarm is told, and never a step that only moves the plan on", () => {
    const gate: Alarm = {
      ...firedAlarm(),
      id: "gate",
      owner: { ...step, step: "up" },
      onFire: [],
    };
    const s = start([firedAlarm(), gate]);
    expect(s.snapshot().alarms.map((a) => a.id)).toEqual(["f"]);
  });

  it("retargets a step whose condition changed, and removes one the plan no longer has", () => {
    const s = start();
    s.syncPlanAlarms(scope("craft-1"), [want("a", 55_000), want("b", 70_000)]);
    const a = s.plannedAlarms().find((x) => x.owner?.step === "a")?.id;
    s.syncPlanAlarms(scope("craft-1"), [want("a", 60_000)]);
    expect(s.plannedAlarms().map((x) => x.owner?.step)).toEqual(["a"]);
    expect(s.plannedAlarms()[0].id).toBe(a);
    expect(s.plannedAlarms()[0].trigger).toMatchObject({ value: 60_000 });
  });

  it("leaves a step that has fired as it is, so it does not fire again", () => {
    const fired: Alarm = {
      id: "f",
      name: "Group a",
      trigger: above(55_000),
      state: "fired",
      createdBy: "main",
      createdAt: 0,
      matchSinceUT: 5,
      owner: {
        save: "Apollo",
        plan: "p1",
        step: "a",
        vessel: "craft-1",
        flight: 1_000,
      },
      onFire: [{ kind: "action-group", action: "AG2" }],
    };
    const s = start([fired]);
    s.syncPlanAlarms(scope("craft-1"), [want("a", 90_000)]);
    expect(s.plannedAlarms()).toHaveLength(1);
    expect(s.plannedAlarms()[0]).toMatchObject({
      id: "f",
      state: "fired",
      trigger: { value: 55_000 },
    });
  });

  it("leaves the operator's own alarms and another craft's alone", () => {
    const own: Alarm = {
      id: "mine",
      name: "Mine",
      trigger: above(10_000),
      state: "pending",
      createdBy: "main",
      createdAt: 0,
    };
    const s = start([own]);
    s.syncPlanAlarms(scope("craft-1"), [want("a", 55_000)]);
    s.syncPlanAlarms(scope("craft-2"), [want("a", 55_000)]);
    s.syncPlanAlarms(scope("craft-1"), []);
    expect(s.plannedAlarms().map((x) => x.owner?.vessel)).toEqual(["craft-2"]);
    expect(s.snapshot().alarms.map((x) => x.id)).toEqual(["mine"]);
  });

  it("makes one alarm a step when two screens load the same plan on the same craft and flight", () => {
    const s = start();
    s.syncPlanAlarms(scope("craft-1"), [want("a", 55_000), want("b", 70_000)]);
    s.syncPlanAlarms(scope("craft-1"), [want("a", 55_000), want("b", 70_000)]);
    expect(s.plannedAlarms().map((x) => x.owner?.step)).toEqual(["a", "b"]);
  });

  it("takes a plan's alarms off the craft when it is taken off, and leaves another plan's", () => {
    const s = start();
    s.syncPlanAlarms(scope("craft-1", "p1"), [want("a", 55_000)]);
    s.syncPlanAlarms(scope("craft-1", "p2"), [want("a", 60_000)]);
    s.syncPlanAlarms(scope("craft-1", "p1"), []);
    expect(s.plannedAlarms().map((x) => x.owner?.plan)).toEqual(["p2"]);
  });

  it("starts a craft launched again from the plan with fresh alarms, since the earlier flight's have fired", () => {
    const fired: Alarm = {
      id: "f",
      name: "Group a",
      trigger: above(55_000),
      state: "fired",
      createdBy: "main",
      createdAt: 0,
      matchSinceUT: 5,
      owner: {
        save: "Apollo",
        plan: "p1",
        step: "a",
        vessel: "craft-1",
        flight: 1_000,
      },
      onFire: [{ kind: "action-group", action: "AG2" }],
    };
    const s = start([fired]);
    s.syncPlanAlarms(scope("craft-1", "p1", 9_000), [want("a", 55_000)]);
    const all = s.plannedAlarms();
    expect(all).toHaveLength(1);
    expect(all[0].id).not.toBe("f");
    expect(all[0]).toMatchObject({
      state: "pending",
      owner: { flight: 9_000 },
    });
  });

  it("hands an alarm armed before lift-off to the flight that follows, which then has its launch time", () => {
    const s = start();
    s.syncPlanAlarms(onPad("craft-1"), [want("a", 55_000)]);
    const id = s.plannedAlarms()[0].id;
    expect(s.plannedAlarms()[0].owner?.flight).toBeUndefined();

    s.syncPlanAlarms(scope("craft-1"), [want("a", 55_000)]);

    expect(s.plannedAlarms().map((x) => x.id)).toEqual([id]);
    expect(s.plannedAlarms()[0].owner?.flight).toBe(1_000);
  });

  it("hands a fire made before lift-off to the flight that follows, so it is not armed again, and the flight after that arms it", () => {
    recordPlanStepFired(step, 5);
    const s = start();
    s.syncPlanAlarms(onPad("craft-1"), [want("a", 55_000)]);
    expect(s.plannedAlarms()).toEqual([]);

    s.syncPlanAlarms(scope("craft-1"), [want("a", 55_000)]);

    expect(s.plannedAlarms()).toEqual([]);
    expect(planStepsFiredOn("Apollo", "craft-1")).toEqual([
      expect.objectContaining({ flight: 1_000, ut: 5 }),
    ]);
    expect(planStepFiredAt({ ...step, flight: 9_000 })).toBeUndefined();
    s.syncPlanAlarms(scope("craft-1", "p1", 9_000), [want("a", 55_000)]);
    expect(s.plannedAlarms()).toHaveLength(1);
  });

  it("keeps a flown craft's alarm while the craft stands on the pad with no flight begun", () => {
    const s = start([firedAlarm(1_000)]);
    s.syncPlanAlarms(onPad("craft-1"), [want("a", 55_000)]);
    expect(s.plannedAlarms()).toEqual([
      expect.objectContaining({
        id: "f",
        owner: expect.objectContaining({ flight: 1_000 }),
      }),
    ]);
  });

  it("reads a stored alarm and a stored fire with a launch time of 0 as of a flight not known", () => {
    localStorage.setItem(
      "gonogo.flightPlans.fired",
      JSON.stringify({
        "Apollo/craft-1/p1/a": { ...step, flight: 0, apply: 0, ut: 5 },
      }),
    );
    const s = start([firedAlarm(0)]);
    expect(s.plannedAlarms()[0].owner).not.toHaveProperty("flight");
    expect(planStepsFiredOn("Apollo", "craft-1")[0]).not.toHaveProperty(
      "flight",
    );

    s.syncPlanAlarms(scope("craft-1"), [want("a", 55_000)]);

    expect(s.plannedAlarms()).toEqual([
      expect.objectContaining({
        id: "f",
        state: "fired",
        owner: expect.objectContaining({ flight: 1_000 }),
      }),
    ]);
    expect(planStepFiredAt({ ...step, flight: 1_000 })).toBe(5);
  });
});

import { memoryStorage } from "@ksp-gonogo/core/test";
import { afterEach, describe, expect, it } from "vitest";
import type { PeerHostService } from "../peer/PeerHostService";
import type { PeerMessage } from "../peer/protocol";
import { AlarmHostService } from "./AlarmHostService";
import type { Alarm, AlarmTrigger } from "./types";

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

const want = (step: string, value: number) => ({
  step,
  name: `Group ${step}`,
  group: 2,
  trigger: above(value),
});

const scope = (vessel: string, plan = "p1", flight = 1_000) => ({
  save: "Apollo",
  vessel,
  plan,
  flight,
});

describe("the alarms a plan's Action group steps arm", () => {
  let service: AlarmHostService | null = null;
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
});

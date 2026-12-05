import {
  applyPlan,
  carryLaunchPlan,
  type FlightPlan,
  readFlightPlanSet,
  recordPlanStepFired,
  resetPlanStoreCache,
  savePlan,
  setRemoteFlightPlans,
  useFlightPlanChangeBlock,
} from "@ksp-gonogo/components";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { render } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, renderHook } from "@ksp-gonogo/test-utils";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_ALARM_SERVICE } from "../alarms/AlarmHostContext";
import { PlanAlarmSync } from "../alarms/PlanAlarmSync";
import type { PlanAlarmWant } from "../alarms/types";
import {
  acceptFlightPlanWrites,
  followFlightPlans,
  NOT_APPROVED,
  NOT_LINKED,
  publishFlightPlans,
} from "../flightPlans/link";
import { PeerClientService } from "../peer/PeerClientService";
import { PeerHostService } from "../peer/PeerHostService";
import { asPeerMessage, type PeerMessage } from "../peer/protocol";
import type { StationLink } from "../peer/stationLink";
import { approveConnection } from "../test/approveStation";
import { setupStreamFixture } from "../test/setupStreamFixture";

type Listener = (...args: unknown[]) => void;

const { FakePeer } = vi.hoisted(() => {
  class FakePeer {
    private listeners = new Map<string, Listener[]>();
    static last: FakePeer | null = null;
    constructor(_id?: string) {
      FakePeer.last = this;
      queueMicrotask(() => this.emit("open", "FAKE-PEER-ID"));
    }
    on(event: string, cb: Listener) {
      const bucket = this.listeners.get(event) ?? [];
      bucket.push(cb);
      this.listeners.set(event, bucket);
    }
    emit(event: string, ...args: unknown[]) {
      this.listeners.get(event)?.forEach((cb) => {
        cb(...args);
      });
    }
    reconnect() {}
    destroy() {}
  }
  return { FakePeer };
});

vi.mock("peerjs", () => ({ default: FakePeer }));

/** The host's end of a station's link: what the station sends is emitted as data, and what the host sends is kept. */
class HostEnd {
  private listeners = new Map<string, Listener[]>();
  peer = "station-peer";
  sent: unknown[] = [];
  on(event: string, cb: Listener) {
    const bucket = this.listeners.get(event) ?? [];
    bucket.push(cb);
    this.listeners.set(event, bucket);
  }
  emit(event: string, ...args: unknown[]) {
    this.listeners.get(event)?.forEach((cb) => {
      cb(...args);
    });
  }
  send(msg: unknown) {
    this.sent.push(msg);
  }
  close() {}
}

/** The station's end: what it sends reaches the host's end as data. */
function stationLink(to: HostEnd): StationLink {
  return {
    peer: "host-peer",
    open: true,
    send: (data) => to.emit("data", data),
    close: () => {},
    on: () => undefined,
  };
}

const PLAN: FlightPlan = {
  id: "p1",
  name: "Mun landing",
  reserve: 0.1,
  steps: [
    { id: "s1", kind: "launch", inputs: { heading: 90 } },
    {
      id: "s2",
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: 80_000 },
    },
  ],
};

const CRAFT_1 = { save: "Apollo", craft: "craft-1" };
const CRAFT_2 = { save: "Apollo", craft: "craft-2" };

describe("the main screen's flight plan, on a station and a pilot screen", () => {
  let host: PeerHostService | null = null;
  let stop: (() => void) | null = null;

  beforeEach(() => {
    FakePeer.last = null;
    localStorage.clear();
    resetPlanStoreCache();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("no network in test"))),
    );
  });
  afterEach(() => {
    stop?.();
    setRemoteFlightPlans(undefined);
    host?.stop();
    vi.unstubAllGlobals();
  });

  async function start() {
    host = new PeerHostService();
    await host.start();
    const stops = [publishFlightPlans(host), acceptFlightPlanWrites(host)];
    stop = () => {
      for (const s of stops) s();
    };
    return host;
  }

  /** A peer linked to the main screen by the real peer classes; approved unless it is left waiting. */
  function join(seat: "pilot" | undefined, approved = true) {
    const end = new HostEnd();
    FakePeer.last?.emit("connection", end);
    end.emit("open");
    if (approved) approveConnection(end);
    const peer = new PeerClientService(seat ? { seat } : {});
    peer["conn"] = stationLink(end);
    const delivered = new Set<unknown>();
    const pump = () => {
      for (const raw of end.sent) {
        if (delivered.has(raw)) continue;
        delivered.add(raw);
        const msg = asPeerMessage(raw);
        if (msg) peer["handleMessage"](msg as PeerMessage);
      }
    };
    return { end, peer, pump };
  }

  const told = (end: HostEnd) =>
    (end.sent as { type?: string }[]).filter((m) => m.type === "flight-plans");

  it.each([
    ["station", undefined],
    ["pilot screen", "pilot"],
  ] as const)("reaches a %s with the plan applied on the main screen, and a change there updates it", async (_name, seat) => {
    await start();
    savePlan(PLAN);
    applyPlan(CRAFT_1, "p1");
    const { peer, pump } = join(seat);
    pump();
    const seen: { plans: FlightPlan[]; applied: Record<string, string> }[] = [];
    peer.onFlightPlansChange((set) => seen.push(set));

    expect(seen.at(-1)?.applied).toEqual({ "Apollo/craft-1": "p1" });
    expect(seen.at(-1)?.plans.map((p) => p.name)).toEqual(["Mun landing"]);

    /* The main screen renames the plan and applies it to another craft. */
    savePlan({ ...PLAN, name: "Mun landing, east" });
    applyPlan(CRAFT_2, "p1");
    pump();
    expect(seen.at(-1)?.plans.map((p) => p.name)).toEqual([
      "Mun landing, east",
    ]);
    expect(seen.at(-1)?.applied).toEqual({
      "Apollo/craft-1": "p1",
      "Apollo/craft-2": "p1",
    });
  });

  it("is shown there read-only: a joined screen reads the main screen's plan and cannot save or apply one", async () => {
    await start();
    savePlan(PLAN);
    applyPlan(CRAFT_1, "p1");
    const { peer, pump } = join("pilot");
    pump();
    const stopFollowing = followFlightPlans(peer, { writable: false });

    expect(readFlightPlanSet().applied).toEqual({ "Apollo/craft-1": "p1" });
    savePlan({ ...PLAN, id: "mine", name: "Mine" });
    applyPlan(CRAFT_1, undefined);
    const after = readFlightPlanSet();
    expect(after.plans.map((p) => p.id)).toEqual(["p1"]);
    expect(after.applied).toEqual({ "Apollo/craft-1": "p1" });

    stopFollowing();
  });

  it("carries to a joined screen when each step ended, so it shows the main screen's Done times", async () => {
    await start();
    localStorage.setItem(
      "gonogo.flightPlans.latch",
      JSON.stringify({
        "Apollo/craft-1/p1": {
          apply: 1,
          doneAt: { s1: 30 },
          failedAt: {},
          firedAt: {},
          padAlt: 71.2,
        },
      }),
    );
    savePlan(PLAN);
    applyPlan(CRAFT_1, "p1");
    const { peer, pump } = join(undefined);
    pump();
    localStorage.clear();
    resetPlanStoreCache();
    const stopFollowing = followFlightPlans(peer, { writable: false });

    expect(readFlightPlanSet().latches).toEqual({
      "Apollo/craft-1/p1": {
        apply: 1,
        doneAt: { s1: 30 },
        failedAt: {},
        firedAt: {},
      },
    });
    stopFollowing();
  });

  it("carries to a joined screen which apply is flown and which steps have fired", async () => {
    await start();
    savePlan(PLAN);
    applyPlan(CRAFT_1, "p1");
    const { peer, pump } = join(undefined);
    recordPlanStepFired(
      {
        save: "Apollo",
        vessel: "craft-1",
        plan: "p1",
        step: "s2",
        apply: 1,
        flight: 40,
      },
      386,
    );
    pump();
    /* The joined screen shares this process's storage, so its own record is emptied before it follows. */
    localStorage.clear();
    resetPlanStoreCache();
    const stopFollowing = followFlightPlans(peer, { writable: false });

    expect(readFlightPlanSet().applies).toEqual({ "Apollo/craft-1": 1 });
    expect(Object.values(readFlightPlanSet().fired)).toEqual([
      expect.objectContaining({ step: "s2", ut: 386 }),
    ]);
    stopFollowing();
    expect(readFlightPlanSet().fired).toEqual({});
  });

  it("is told to a peer only once the main screen has approved it, the gate alarms have", async () => {
    await start();
    savePlan(PLAN);
    applyPlan(CRAFT_1, "p1");

    const waiting = join(undefined, false);
    const approved = join("pilot");
    savePlan({ ...PLAN, name: "Changed" });

    expect(told(waiting.end)).toEqual([]);
    expect(told(approved.end).length).toBeGreaterThan(0);
  });

  it("takes a launch from a station through the main screen, whose store gives the plan to the vessel that appears", async () => {
    await start();
    const station = join(undefined);
    station.pump();
    savePlan(PLAN);
    const craft = "craft:VAB/Mun landing craft";
    applyPlan({ save: "Apollo", craft }, "p1");

    station.peer.sendFlightPlanLaunch({ save: "Apollo", craft, planId: "p1" });

    expect(
      carryLaunchPlan({
        save: "Apollo",
        vesselId: "v1",
        name: "Mun landing craft",
        onPad: true,
        launchUt: undefined,
      }),
    ).toBe(true);
    expect(readFlightPlanSet().applied["Apollo/v1"]).toBe("p1");
  });

  it("saves and applies from a station through the main screen, which stores it and tells every screen", async () => {
    await start();
    const first = join(undefined);
    const second = join(undefined);
    first.pump();
    second.pump();
    const seen: { plans: FlightPlan[]; applied: Record<string, string> }[] = [];
    second.peer.onFlightPlansChange((set) => seen.push(set));

    first.peer.sendFlightPlanSave(PLAN);
    first.peer.sendFlightPlanApply(CRAFT_1, "p1");

    /* The main screen holds it, in its own store. */
    const main = readFlightPlanSet();
    expect(main.plans.map((p) => p.name)).toEqual(["Mun landing"]);
    expect(main.applied).toEqual({ "Apollo/craft-1": "p1" });
    /* And a second station is told it, as is the station that asked. */
    second.pump();
    first.pump();
    expect(seen.at(-1)?.applied).toEqual({ "Apollo/craft-1": "p1" });
    expect(seen.at(-1)?.plans.map((p) => p.id)).toEqual(["p1"]);

    first.peer.sendFlightPlanRemove("p1");
    expect(readFlightPlanSet().plans).toEqual([]);
  });

  it("applies a station's plan unsent when asked to: the main screen applies it and records nothing as sent to the craft", async () => {
    await start();
    const station = join(undefined);
    station.pump();

    station.peer.sendFlightPlanSave(PLAN);
    station.peer.sendFlightPlanApply(CRAFT_1, "p1", true);

    const main = readFlightPlanSet();
    expect(main.applied).toEqual({ "Apollo/craft-1": "p1" });
    expect(main.sent ?? {}).toEqual({});
    /* Every screen is told the plan is unsent, so none marks it as sent. */
    const seen: { unsent?: Readonly<Record<string, string>> }[] = [];
    station.peer.onFlightPlansChange((set) => seen.push(set));
    station.pump();
    expect(seen.at(-1)?.unsent).toEqual({ "Apollo/craft-1": "p1" });

    station.peer.sendFlightPlanSend(CRAFT_1);
    station.pump();
    expect(seen.at(-1)?.unsent ?? {}).toEqual({});
    expect(Object.keys(readFlightPlanSet().sent ?? {})).toEqual([
      "Apollo/craft-1",
    ]);
  });

  it("takes a station's plan when a pilot hosts, stores it and arms its alarm", async () => {
    const main = await start();
    main.setHostSeat("pilot");
    const station = join(undefined);
    station.pump();
    const armed: PlanAlarmWant[] = [];
    const fixture = setupStreamFixture({ pinnedUt: 100, suspendFrames: true });
    const view = render(
      createElement(
        fixture.Provider,
        null,
        createElement(PlanAlarmSync, {
          service: {
            ...NO_ALARM_SERVICE,
            syncPlanAlarms: (_scope, wanted) => armed.push(...wanted),
          },
        }),
      ),
    );

    act(() => {
      station.peer.sendFlightPlanSave({
        ...PLAN,
        save: "Apollo",
        steps: [
          {
            id: "chutes",
            kind: "action-group",
            inputs: {
              group: 5,
              armed: "yes",
              when: "time",
              after: value("s", 30),
            },
          },
        ],
      });
      station.peer.sendFlightPlanApply(CRAFT_1, "p1");
    });
    act(() => {
      fixture.emit("ksp.saves", {
        save: "Apollo",
        quicksave: null,
        previousQuicksave: null,
      });
      fixture.emit("vessel.identity", {
        vesselId: "craft-1",
        name: "craft-1",
        vesselType: 0,
        situation: 3,
        parentBodyIndex: 1,
        launchUt: 40,
      });
    });

    expect(readFlightPlanSet().applied).toEqual({ "Apollo/craft-1": "p1" });
    expect(armed.map((w) => [w.step, w.group])).toContainEqual(["chutes", 5]);
    view.unmount();
  });

  it("refuses a pilot seat's change, which only shows plans", async () => {
    await start();
    const pilot = join("pilot");
    /* The host learns a screen's seat from the station-info it sends on joining. */
    pilot.end.emit("data", {
      type: "station-info",
      name: "Pilot",
      seat: "pilot",
    });
    pilot.pump();

    pilot.peer.sendFlightPlanSave(PLAN);
    pilot.peer.sendFlightPlanApply(CRAFT_1, "p1");

    expect(readFlightPlanSet().plans).toEqual([]);
    expect(readFlightPlanSet().applied).toEqual({});
  });

  it("tells a station why it cannot change plans while its link is down or the main screen has not approved it, and nothing once it can", async () => {
    await start();
    const { peer, pump } = join(undefined);
    pump();
    const stopFollowing = followFlightPlans(peer, { writable: true });
    const { result } = renderHook(() => useFlightPlanChangeBlock());

    expect(result.current).toBe(NOT_LINKED);
    act(() => peer["emitConnStatus"]("connected"));
    expect(result.current).toBeUndefined();
    act(() => peer["setApproval"]("pending"));
    expect(result.current).toBe(NOT_APPROVED);
    act(() => peer["setApproval"]("approved"));
    expect(result.current).toBeUndefined();
    act(() => peer["emitConnStatus"]("reconnecting"));
    expect(result.current).toBe(NOT_LINKED);

    act(() => stopFollowing());
    expect(result.current).toBeUndefined();
  });
});

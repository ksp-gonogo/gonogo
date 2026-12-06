import type { FrozenPlanInputs } from "@ksp-gonogo/components";
import { setPathSource } from "@ksp-gonogo/core";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  setActiveTelemetryClientForTests,
  setActiveTimelineStoreForTests,
  setActiveViewClockForTests,
  TelemetryClient,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import {
  CommandErrorCode,
  PropagationHorizonKind,
  TrajectoryKind,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { orbitLiveRun, StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ManeuverTriggerHostService,
  type ManeuverTriggerPeerHost,
} from "./ManeuverTriggerHostService";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    length: 0,
    clear: () => map.clear(),
    key: () => null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
  } as Storage;
}

/**
 * `readLiveOrbit()`/`readVesselName()`'s stream leg: real `TimelineStore`
 * fed directly via `TimelineStore.ingest`/`StubTransport.emit`,
 * registered as the accessors' source via `setActiveTimelineStoreForTests`.
 * No React/`TelemetryProvider` needed: this is a plain-class unit test.
 *
 * Also the trigger `dataKey` read's stream leg now (`getValue`) and the
 * maneuver-node fire's command-dispatch leg (`dispatchActiveCommand`):
 * `setActiveTelemetryClientForTests` registers the same client a mounted
 * `TelemetryProvider` would, so
 * `dispatchActiveCommand("data", "o.addManeuverNode[...]")` routes
 * through `client.dispatch` instead of falling back unrouted. `calls`
 * records every dispatched `{command, args}` pair via
 * `transport.setCommandHandler`, replacing the old `execute()`-call log.
 *
 * `client.subscribe(...)` is required up front so `StubTransport.emit`
 * actually delivers (its subscription-gating: see its own doc comment);
 * `store.beginFrame()` after each emit both advances `currentFrame()` (what
 * `sample()` reads relative to) and fires `subscribeFrame` listeners (what
 * `bindVesselWatcher`'s `onActiveTimelineFrame` re-evaluates on).
 */
function buildOrbitStoreFixture(pinnedUt: number) {
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const clock = new ViewClock({
    nowWall: () => 0,
    warpRate: () => 1,
    delaySeconds: () => 0,
  });
  clock.scrubTo(pinnedUt);
  const store = new TimelineStore(clock);
  client.attachStore(store);
  const dropOrbitReader = client.subscribe("vessel.orbit", () => {});
  client.subscribe("vessel.identity", () => {});
  client.subscribe("trackingStation.bodies", () => {});

  const calls: Array<{ command: string; args: unknown }> = [];
  let answer: unknown = null;
  let breaks = false;
  transport.setCommandHandler((command, args) => {
    calls.push({ command, args });
    if (breaks) throw new Error("handler threw");
    return answer;
  });

  setActiveTimelineStoreForTests(store);
  setActiveTelemetryClientForTests(client);

  return {
    store,
    calls,
    /** Lets go of this fixture's own `vessel.orbit` subscription, as a widget does when it leaves the dashboard. */
    dropOrbitReader,
    isSubscribed: (topic: string) => transport.isSubscribed(topic),
    /** What the mod answers every command with from here on. */
    answerWith(result: unknown): void {
      answer = result;
    },
    /** Every command from here on comes back as an error frame with no typed reason. */
    breakHandler(): void {
      breaks = true;
    },
    emitOrbit(payload: unknown): void {
      transport.emit("vessel.orbit", payload);
      store.beginFrame();
    },
    emitIdentity(payload: unknown): void {
      transport.emit("vessel.identity", payload);
      store.beginFrame();
    },
    /** The first frame of a new timeline the game started at `ut` (a quickload, a revert), carrying `payload` as the craft's orbit. */
    emitOrbitOnNewTimeline(payload: unknown, epoch: number, ut: number): void {
      transport.emit("vessel.orbit", payload, {
        timelineEpoch: epoch,
        validAt: ut,
      });
      store.beginFrame();
    },
    emitBodies(payload: unknown): void {
      transport.emit("trackingStation.bodies", payload);
      store.beginFrame();
    },
  };
}

/**
 * An Earth-sized body under a name no stock table carries, which is what a
 * planet pack hands over: the same index the orbit already references,
 * reported with its own radius. A planner that resolves the radius by name against the bundled
 * stock bodies finds nothing here and silently plans no transfer at all.
 */
function seedRenamedBodyOrbit(pinnedUt = 1_000_000) {
  setActiveViewClockForTests({ viewUt: () => pinnedUt });
  const storeFixture = buildOrbitStoreFixture(pinnedUt);
  storeFixture.emitBodies({
    bodies: [
      {
        index: 1,
        name: "Earth",
        /*
         * Real `Value`s: `wrap-units.ts` hydrates every declared quantity as
         * the payload is decoded, so a plain `{ magnitude, unit }` literal is
         * a shape the stream never delivers.
         */
        radius: value("m", 6_371_000),
        surfaceGravity: value("g", 1),
      },
    ],
  });
  storeFixture.emitOrbit({
    ...kerbinOrbitPayload(pinnedUt, 6_771_000),
    mu: 3.986e14,
  });
  storeFixture.emitIdentity({
    vesselId: "test-vessel",
    name: "Test Vessel",
    vesselType: 0,
    situation: 0,
    parentBodyIndex: 1,
  });
  return storeFixture;
}

/**
 * Self-consistent Kerbin-like orbit. `meanAnomalyAtEpoch: 0` + `epoch:
 * pinnedUt` puts the vessel at periapsis exactly at the pinned view-UT.
 * `sma` is also what this file's `dataKey: "vessel.orbit.sma"` triggers
 * threshold against, 700_000 at the default below.
 */
function kerbinOrbitPayload(pinnedUt: number, sma = 700_000) {
  return {
    referenceBodyIndex: 1,
    sma,
    ecc: 0.01,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    epoch: pinnedUt,
    mu: 3.5316e12,
    patches: [],
    /*
     * The reach and shape a live sample states. The service solves its apsides
     * through the conic over these elements, so without them nothing vouches
     * for that conic and there is no orbit to plan against at all.
     */
    horizon: {
      kind: PropagationHorizonKind.Unbounded,
      trajectoryKind: TrajectoryKind.Analytic,
    },
  };
}

const FROZEN: FrozenPlanInputs = {
  preset: "circularize-apo",
  prograde: 0,
  normal: 0,
  radial: 0,
  burnInSeconds: 60,
  utMode: "relative",
  burnAtUT: 0,
  targetInclination: 0,
  targetAltitudeKm: 100,
  standoffMeters: 500,
};

function seedKerbinOrbit(pinnedUt = 1_000_000) {
  setActiveViewClockForTests({ viewUt: () => pinnedUt });
  const storeFixture = buildOrbitStoreFixture(pinnedUt);
  /*
   * The conic over the elements below declares the roster as an input, so a
   * scene that never emits one has no model and the service has no orbit to
   * plan against.
   */
  storeFixture.emitBodies({
    bodies: [{ index: 1, name: "Kerbin", radius: value("m", 600_000) }],
  });
  storeFixture.emitOrbit(kerbinOrbitPayload(pinnedUt));
  storeFixture.emitIdentity({
    vesselId: "test-vessel",
    name: "Test Vessel",
    vesselType: 0,
    situation: 0,
  });
  return storeFixture;
}

/**
 * Every id the service is still guarding against a second fire whose trigger
 * is no longer listed.
 *
 * Reaches into `fired` on purpose. The guard only has an observable effect
 * while its trigger is still listed, so a set that has been accumulating ids
 * all session behaves exactly like a pruned one from outside, and nothing but
 * the set itself can tell them apart.
 */
function strandedFiredIds(svc: ManeuverTriggerHostService): string[] {
  const listed = svc.snapshot().triggers.map((t) => t.id);
  // biome-ignore lint/complexity/useLiteralKeys: `fired` is private, so dot access does not compile
  return [...svc["fired"]].filter((id) => !listed.includes(id));
}

/** The first listed trigger's dispatch failure. */
function dispatchFailureOf(svc: ManeuverTriggerHostService) {
  const failure = svc.snapshot().triggers[0]?.failure;
  if (failure?.kind !== "dispatch") throw new Error("no dispatch failure");
  return failure;
}

describe("ManeuverTriggerHostService", () => {
  let storage: Storage;
  /**
   * A service's frame subscription outlives whichever store is registered, so
   * one left undisposed would go on evaluating against the next test's store.
   */
  let built: ManeuverTriggerHostService[];
  beforeEach(() => {
    vi.useFakeTimers();
    setPathSource(keplerSource);
    /* The live run states the craft's orbit at the pinned instant, which the service plans against. */
    setLiveRun(
      orbitLiveRun({
        referenceBodyIndex: 1,
        sma: 700_000,
        ecc: 0.01,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 1_000_000,
        mu: 3.5316e12,
      }),
    );
    storage = memoryStorage();
    built = [];
  });
  afterEach(() => {
    setPathSource(undefined);
    setLiveRun(undefined);
    for (const svc of built) svc.dispose();
    vi.useRealTimers();
    setActiveViewClockForTests(undefined);
    setActiveTimelineStoreForTests(undefined);
    setActiveTelemetryClientForTests(undefined);
  });

  function makeService() {
    const svc = new ManeuverTriggerHostService(null, {
      nowMs: () => 1_700_000_000_000,
      storage,
    });
    built.push(svc);
    return svc;
  }

  describe("what a station is sent", () => {
    function fakeHost() {
      const sent: { to: string | "all"; type: string }[] = [];
      let onConnect: ((peerId: string) => void) | undefined;
      const host = {
        broadcast: (m: { type: string }) =>
          sent.push({ to: "all", type: m.type }),
        sendToPeer: (peerId: string, m: { type: string }) =>
          sent.push({ to: peerId, type: m.type }),
        onTriggerArm: () => () => {},
        onTriggerCancel: () => () => {},
        onPeerConnect: (cb: (peerId: string) => void) => {
          onConnect = cb;
          return () => {};
        },
      };
      return { host, sent, connect: (id: string) => onConnect?.(id) };
    }

    function makeHosted() {
      const fake = fakeHost();
      const svc = new ManeuverTriggerHostService(fake.host, {
        nowMs: () => 1_700_000_000_000,
        storage,
      });
      built.push(svc);
      return { svc, ...fake };
    }

    it("sends no trigger-snapshot over a quiet second of stream frames", () => {
      const storeFixture = seedKerbinOrbit();
      const { sent } = makeHosted();
      storeFixture.emitOrbit(kerbinOrbitPayload(1_000_000));
      vi.advanceTimersByTime(10);
      const before = sent.length;
      for (let i = 0; i < 100; i++) {
        storeFixture.emitOrbit(kerbinOrbitPayload(1_000_000 + i));
        vi.advanceTimersByTime(10);
      }
      expect(sent.length - before).toBe(0);
    });

    it("sends one when a trigger is armed and gives a joining station the current list", () => {
      seedKerbinOrbit();
      const { svc, sent, connect } = makeHosted();
      const before = sent.length;
      svc.arm({
        dataKey: "v.altitude",
        op: ">",
        value: 1e12,
        inputs: {} as FrozenPlanInputs,
      });
      expect(
        sent.slice(before).filter((m) => m.type === "trigger-snapshot"),
      ).toHaveLength(1);
      connect("station-a");
      expect(sent.at(-1)).toEqual({
        to: "station-a",
        type: "trigger-snapshot",
      });
    });
  });

  it("adds an armed trigger and surfaces it in the snapshot", () => {
    const svc = makeService();
    seedKerbinOrbit();
    // 700_000 (baseline sma) stays below 800_000: pending, not fired.
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 800_000,
      inputs: FROZEN,
    });
    const snap = svc.snapshot();
    expect(snap.triggers).toHaveLength(1);
    expect(snap.triggers[0].dataKey).toBe("vessel.orbit.sma");
    expect(snap.triggers[0].vesselName).toBe("Test Vessel");
  });

  it("fires immediately when the condition is already true at arm time, and lists it as sent until its node settles", async () => {
    const svc = makeService();
    seedKerbinOrbit();
    // 700_000 (baseline sma) already meets >= 700_000.
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 700_000,
      inputs: FROZEN,
    });
    expect(svc.snapshot().triggers.map((t) => t.sent)).toEqual([true]);
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.snapshot().triggers).toHaveLength(0);
  });

  it("plans a node from the received edge, and sends one that lands in time", async () => {
    const svc = makeService();
    const pinnedUt = 1_000_000;
    const storeFixture = seedKerbinOrbit(pinnedUt);
    // A light-time of 240 s: the craft is at pinnedUt, the screen has it from 240 s earlier, and a command lands 240 s later.
    setActiveViewClockForTests({
      viewUt: () => pinnedUt - 240,
      scetUt: () => pinnedUt,
      commandArrivalUt: () => pinnedUt + 240,
    });
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 700_000,
      inputs: {
        ...FROZEN,
        preset: "custom-ut",
        prograde: 10,
        burnInSeconds: 1_000,
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    const args = storeFixture.calls.find(
      (c) => c.command === "vessel.maneuver.add",
    )?.args;
    const ut =
      typeof args === "object" && args !== null && "ut" in args
        ? args.ut
        : undefined;
    expect(ut).toBeCloseTo(pinnedUt - 240 + 1_000, 0);
  });

  it("sends nothing for a node that would land after its own time, and lists the trigger with its refusal", async () => {
    const svc = makeService();
    const pinnedUt = 1_000_000;
    const storeFixture = seedKerbinOrbit(pinnedUt);
    setActiveViewClockForTests({
      viewUt: () => pinnedUt - 240,
      scetUt: () => pinnedUt,
      commandArrivalUt: () => pinnedUt + 240,
    });
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 700_000,
      inputs: {
        ...FROZEN,
        preset: "custom-ut",
        prograde: 10,
        burnInSeconds: 60,
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    const { refused } = dispatchFailureOf(svc);
    expect(refused).toHaveLength(1);
    expect(refused[0].errorCode).toBe(CommandErrorCode.Range);
    expect(refused[0].detail).toMatch(/at or after the time it acts at/);
    expect(storeFixture.calls.map((c) => c.command)).not.toContain(
      "vessel.maneuver.add",
    );
  });

  it("lists a fired trigger with the mod's own refusal, on every screen and across a reload", async () => {
    const svc = makeService();
    const storeFixture = seedKerbinOrbit();
    storeFixture.answerWith({
      success: false,
      errorCode: CommandErrorCode.NoVessel,
      detail: "no active vessel",
    });
    const broadcasts: unknown[] = [];
    svc.subscribe((snap) => broadcasts.push(snap));
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 700_000,
      inputs: { ...FROZEN, preset: "custom-ut", prograde: 10 },
    });
    await vi.advanceTimersByTimeAsync(0);
    const [trigger] = svc.snapshot().triggers;
    const { refused } = dispatchFailureOf(svc);
    expect(refused[0].errorCode).toBe(CommandErrorCode.NoVessel);
    expect(refused[0].detail).toBe("no active vessel");
    expect(broadcasts.at(-1)).toEqual(svc.snapshot());

    const sent = storeFixture.calls.length;
    svc.dispose();
    const reloaded = makeService();
    expect(dispatchFailureOf(reloaded).refused[0].errorCode).toBe(
      CommandErrorCode.NoVessel,
    );
    // Still true, and still not sent again: a refused trigger has fired.
    storeFixture.emitOrbit(kerbinOrbitPayload(1_000_000));
    await vi.advanceTimersByTimeAsync(0);
    expect(storeFixture.calls).toHaveLength(sent);

    reloaded.cancel(trigger.id);
    expect(reloaded.snapshot().triggers).toEqual([]);
  });

  it("lists a fired trigger whose plan cannot be computed, on every screen and across a reload, and never sends it", async () => {
    const svc = makeService();
    const storeFixture = seedKerbinOrbit();
    const broadcasts: unknown[] = [];
    svc.subscribe((snap) => broadcasts.push(snap));
    // A rendezvous with no target: the orbit is there, the plan is not.
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 700_000,
      inputs: { ...FROZEN, preset: "hohmann-rendezvous-target" },
    });
    const [trigger] = svc.snapshot().triggers;
    expect(trigger.failure).toEqual({ kind: "no-plan", reason: "no-target" });
    expect(broadcasts.at(-1)).toEqual(svc.snapshot());
    expect(storeFixture.calls).toEqual([]);

    svc.dispose();
    const reloaded = makeService();
    expect(reloaded.snapshot().triggers[0].failure).toEqual({
      kind: "no-plan",
      reason: "no-target",
    });
    storeFixture.emitOrbit(kerbinOrbitPayload(1_000_000));
    await vi.advanceTimersByTimeAsync(0);
    expect(storeFixture.calls).toEqual([]);

    reloaded.cancel(trigger.id);
    expect(reloaded.snapshot().triggers).toEqual([]);
  });

  it("lists a fired trigger with no orbit to plan from", () => {
    const svc = makeService();
    const storeFixture = seedKerbinOrbit();
    const { horizon: _horizon, ...unvouched } = kerbinOrbitPayload(1_000_000);
    storeFixture.emitOrbit(unvouched);
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 700_000,
      inputs: FROZEN,
    });
    expect(svc.snapshot().triggers[0].failure).toEqual({
      kind: "no-plan",
      reason: "no-orbit",
    });
    expect(storeFixture.calls).toEqual([]);
  });

  it("lists a fired trigger whose node came back as an error frame as failed, not refused", async () => {
    const svc = makeService();
    const storeFixture = seedKerbinOrbit();
    storeFixture.breakHandler();
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 700_000,
      inputs: { ...FROZEN, preset: "custom-ut", prograde: 10 },
    });
    await vi.advanceTimersByTimeAsync(0);
    const failure = dispatchFailureOf(svc);
    expect(failure.failed).toHaveLength(1);
    expect(failure.refused).toEqual([]);

    const sent = storeFixture.calls.length;
    storeFixture.emitOrbit(kerbinOrbitPayload(1_000_000));
    await vi.advanceTimersByTimeAsync(0);
    expect(storeFixture.calls).toHaveLength(sent);
  });

  it("lists a trigger fired with no stream mounted as never sent", async () => {
    const svc = makeService();
    seedKerbinOrbit();
    setActiveTelemetryClientForTests(undefined);
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 700_000,
      inputs: { ...FROZEN, preset: "custom-ut", prograde: 10 },
    });
    await vi.advanceTimersByTimeAsync(0);
    const failure = dispatchFailureOf(svc);
    expect(failure.undelivered).toHaveLength(1);
    expect(failure.failed).toEqual([]);
  });

  it("clears a trigger whose node was taken, and lists no refusal for it", async () => {
    const svc = makeService();
    const storeFixture = seedKerbinOrbit();
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 700_000,
      inputs: { ...FROZEN, preset: "custom-ut", prograde: 10 },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(storeFixture.calls.map((c) => c.command)).toContain(
      "vessel.maneuver.add",
    );
    expect(svc.snapshot().triggers).toEqual([]);
  });

  it("plans a transfer around a body the stock table has never heard of", async () => {
    const svc = makeService();
    const storeFixture = seedRenamedBodyOrbit();
    // sma is 6_771_000, so this is already true and the trigger fires at arm time, the same path the tests above use.
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 6_000_000,
      inputs: {
        ...FROZEN,
        preset: "hohmann-to-altitude",
        targetAltitudeKm: 200,
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    // The transfer is measured from the body's own radius. Without one the
    // plan comes back null and nothing is dispatched at all.
    expect(storeFixture.calls.map((c) => c.command)).toContain(
      "vessel.maneuver.add",
    );
  });

  it("fires when the watched value crosses the threshold after arming", async () => {
    const svc = makeService();
    const storeFixture = seedKerbinOrbit();
    // 700_000 stays below 750_000: pending until the orbit changes.
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 750_000,
      inputs: FROZEN,
    });
    expect(storeFixture.calls).toEqual([]);
    // Bump sma so it clears 750_000.
    storeFixture.emitOrbit(kerbinOrbitPayload(1_000_000, 800_000));
    // The command dispatch settles on a microtask (StubTransport answers `command-request` via `queueMicrotask`): drain it before asserting.
    await vi.advanceTimersByTimeAsync(0);
    expect(storeFixture.calls.length).toBe(1);
    expect(storeFixture.calls[0].command).toBe("vessel.maneuver.add");
    expect(svc.snapshot().triggers).toHaveLength(0);
  });

  it("fires on a field no widget is reading any more, because the trigger keeps its own subscription", async () => {
    const svc = makeService();
    const storeFixture = seedKerbinOrbit();
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 750_000,
      inputs: FROZEN,
    });
    storeFixture.dropOrbitReader();
    storeFixture.emitOrbit(kerbinOrbitPayload(1_000_000, 800_000));
    await vi.advanceTimersByTimeAsync(0);
    expect(storeFixture.calls.map((c) => c.command)).toEqual([
      "vessel.maneuver.add",
    ]);
    expect(svc.snapshot().triggers).toHaveLength(0);
  });

  it("subscribes what a burn is planned from while a trigger waits, and lets go after", () => {
    const svc = makeService();
    const storeFixture = seedKerbinOrbit();
    expect(storeFixture.isSubscribed("vessel.target")).toBe(false);

    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 750_000,
      inputs: FROZEN,
    });
    expect(storeFixture.isSubscribed("vessel.target")).toBe(true);

    svc.cancel(svc.snapshot().triggers[0].id);
    svc.dispose();
    expect(storeFixture.isSubscribed("vessel.target")).toBe(false);
  });

  it("fires a trigger armed while its condition is false, once the condition becomes true", async () => {
    const svc = makeService();
    const storeFixture = seedKerbinOrbit();

    // 700_000 stays below 750_000, so this arms pending and reads as armed against the live vessel.
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 750_000,
      inputs: FROZEN,
    });
    expect(svc.snapshot().triggers).toHaveLength(1);
    expect(svc.snapshot().triggers[0].vesselName).toBe("Test Vessel");
    expect(storeFixture.calls).toEqual([]);

    // 700_000 -> 800_000, clearing the 750_000 threshold.
    storeFixture.emitOrbit(kerbinOrbitPayload(1_000_000, 800_000));
    await vi.advanceTimersByTimeAsync(0);

    expect(storeFixture.calls.length).toBe(1);
    expect(storeFixture.calls[0].command).toBe("vessel.maneuver.add");
    expect(svc.snapshot().triggers).toHaveLength(0);
  });

  it("auto-clears triggers when the active vessel changes", () => {
    const svc = makeService();
    const storeFixture = seedKerbinOrbit();
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 800_000,
      inputs: FROZEN,
    });
    expect(svc.snapshot().triggers).toHaveLength(1);
    storeFixture.emitIdentity({
      vesselId: "different-vessel",
      name: "Different Vessel",
      vesselType: 0,
      situation: 0,
    });
    expect(svc.snapshot().triggers).toHaveLength(0);
  });

  /**
   * `fired` is the guard that stops a listed trigger firing twice, so it only
   * ever needs ids that are still listed. An id left in it after its trigger
   * has gone cannot suppress anything, ids being minted per arm and never
   * reused, but it is held for the service's lifetime, which is the app's.
   */
  it("holds no fired id for a trigger that is no longer listed", async () => {
    const svc = makeService();
    const storeFixture = seedKerbinOrbit();

    // Stays pending: 700_000 is below 800_000.
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 800_000,
      inputs: FROZEN,
    });
    // Already true at 700_000, so this one fires as it is armed and leaves the list immediately, putting its id in `fired`.
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 700_000,
      inputs: FROZEN,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.snapshot().triggers).toHaveLength(1);
    expect(strandedFiredIds(svc)).toEqual([]);

    // The vessel swap drops the pending one, leaving nothing listed at all.
    storeFixture.emitIdentity({
      vesselId: "different-vessel",
      name: "Different Vessel",
      vesselType: 0,
      situation: 0,
    });
    expect(svc.snapshot().triggers).toHaveLength(0);
    expect(strandedFiredIds(svc)).toEqual([]);
  });

  describe("a game load", () => {
    function armedAt(ut: { now: number }) {
      setActiveViewClockForTests({ viewUt: () => ut.now });
    }

    it("drops a trigger armed after the instant the load went back to", () => {
      const svc = makeService();
      const storeFixture = seedKerbinOrbit();
      const ut = { now: 1_000_000 };
      armedAt(ut);
      svc.arm({
        dataKey: "vessel.orbit.sma",
        op: ">=",
        value: 750_000,
        inputs: FROZEN,
      });

      ut.now = 999_000;
      storeFixture.emitOrbitOnNewTimeline(
        kerbinOrbitPayload(999_000),
        1,
        999_000,
      );

      expect(svc.snapshot().triggers).toEqual([]);
    });

    it("keeps a trigger armed before the instant the load went back to", () => {
      const svc = makeService();
      const storeFixture = seedKerbinOrbit();
      const ut = { now: 1_000_000 };
      armedAt(ut);
      svc.arm({
        dataKey: "vessel.orbit.sma",
        op: ">=",
        value: 750_000,
        inputs: FROZEN,
      });

      ut.now = 1_000_200;
      storeFixture.emitOrbitOnNewTimeline(
        kerbinOrbitPayload(1_000_200),
        1,
        1_000_200,
      );

      expect(svc.snapshot().triggers).toHaveLength(1);
    });

    it("arms again a trigger that fired after the instant the load went back to", async () => {
      const svc = makeService();
      const storeFixture = seedKerbinOrbit();
      const ut = { now: 1_000_000 };
      armedAt(ut);
      svc.arm({
        dataKey: "vessel.orbit.sma",
        op: ">=",
        value: 750_000,
        inputs: FROZEN,
      });
      ut.now = 1_000_500;
      storeFixture.emitOrbit(kerbinOrbitPayload(1_000_000, 800_000));
      await vi.advanceTimersByTimeAsync(0);
      expect(svc.snapshot().triggers).toHaveLength(0);

      ut.now = 1_000_200;
      storeFixture.emitOrbitOnNewTimeline(
        kerbinOrbitPayload(1_000_200),
        1,
        1_000_200,
      );

      const [again] = svc.snapshot().triggers;
      expect(again).toMatchObject({
        dataKey: "vessel.orbit.sma",
        op: ">=",
        value: 750_000,
      });
      expect(again?.sent).toBeUndefined();
      expect(again?.failure).toBeUndefined();
    });
  });

  it("persists triggers across construction and restores them on load", () => {
    const svc1 = makeService();
    seedKerbinOrbit();
    svc1.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 999_999,
      inputs: FROZEN,
    });
    expect(svc1.snapshot().triggers).toHaveLength(1);
    svc1.dispose();
    const svc2 = makeService();
    expect(svc2.snapshot().triggers).toHaveLength(1);
    expect(svc2.snapshot().triggers[0].dataKey).toBe("vessel.orbit.sma");
  });

  /**
   * A reload, which is the case the test above cannot reach: the service is
   * rebuilt with nothing registered yet, exactly as `MainScreen` rebuilds it
   * on a refresh. A trigger armed against a named vessel has to survive that
   * gap, because the constructor evaluates before any vessel identity has
   * arrived and an unknown vessel is not a different one.
   */
  it("keeps a trigger armed against a named vessel across a reload with no store", () => {
    const svc1 = makeService();
    seedKerbinOrbit();
    svc1.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 999_999,
      inputs: FROZEN,
    });
    expect(svc1.snapshot().triggers[0].vesselName).toBe("Test Vessel");
    svc1.dispose();

    // The reload: everything the provider registered is gone before the service is rebuilt.
    setActiveTimelineStoreForTests(undefined);
    setActiveViewClockForTests(undefined);
    const svc2 = makeService();

    expect(svc2.snapshot().triggers).toHaveLength(1);
    expect(svc2.snapshot().triggers[0].vesselName).toBe("Test Vessel");
    // Storage keeps it too: a drop here rewrites the list and loses it for every later reload as well.
    expect(
      JSON.parse(storage.getItem("gonogo.maneuverTriggers.list") ?? "[]"),
    ).toHaveLength(1);
  });

  it("cancel() removes a pending trigger and emits a snapshot", () => {
    const svc = makeService();
    const storeFixture = seedKerbinOrbit();
    svc.arm({
      dataKey: "vessel.orbit.sma",
      op: ">=",
      value: 999_999,
      inputs: FROZEN,
    });
    const id = svc.snapshot().triggers[0].id;
    let lastSize = -1;
    svc.subscribe((s) => {
      lastSize = s.triggers.length;
    });
    svc.cancel(id);
    expect(svc.snapshot().triggers).toHaveLength(0);
    expect(lastSize).toBe(0);
    expect(storeFixture.calls).toEqual([]);
  });

  describe("with a peer host", () => {
    /** A peer host whose arm and cancel listeners can be fired by hand, and whose released listeners stop hearing. */
    function fakePeerHost() {
      type ArmListener = Parameters<ManeuverTriggerPeerHost["onTriggerArm"]>[0];
      type CancelListener = Parameters<
        ManeuverTriggerPeerHost["onTriggerCancel"]
      >[0];
      const arms = new Set<ArmListener>();
      const cancels = new Set<CancelListener>();
      return {
        host: {
          broadcast: vi.fn(),
          sendToPeer: vi.fn(),
          onTriggerArm: (cb: ArmListener) => {
            arms.add(cb);
            return () => arms.delete(cb);
          },
          onTriggerCancel: (cb: CancelListener) => {
            cancels.add(cb);
            return () => cancels.delete(cb);
          },
          onPeerConnect: () => () => {},
        } satisfies ManeuverTriggerPeerHost,
        arm: (msg: Parameters<ArmListener>[1]) => {
          for (const cb of [...arms]) cb("station-A", msg);
        },
        cancel: (id: string) => {
          for (const cb of [...cancels]) cb("station-A", id);
        },
        listeners: () => arms.size + cancels.size,
      };
    }

    it("stops hearing stations once disposed, so a replaced service arms and fires nothing", async () => {
      const peer = fakePeerHost();
      const storeFixture = seedKerbinOrbit();
      const old = new ManeuverTriggerHostService(peer.host, {
        storage: memoryStorage(),
      });
      // A trigger already true, left in the old service.
      old.arm({
        dataKey: "vessel.orbit.sma",
        op: ">=",
        value: 800_000,
        inputs: FROZEN,
      });
      old.dispose();
      expect(peer.listeners()).toBe(0);
      const current = new ManeuverTriggerHostService(peer.host, { storage });
      built.push(current);
      storeFixture.emitOrbit(kerbinOrbitPayload(1_000_000, 900_000));
      peer.arm({
        type: "trigger-arm",
        dataKey: "vessel.orbit.sma",
        op: "<=",
        value: 1,
        inputs: FROZEN,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(storeFixture.calls).toEqual([]);
      expect(current.snapshot().triggers).toHaveLength(1);
      expect(old.snapshot().triggers).toHaveLength(1);
      expect(old.snapshot().triggers[0].sent).toBeUndefined();
    });

    it("lists a fired trigger as sent, refuses to cancel it, and drops it when its node is taken", async () => {
      const peer = fakePeerHost();
      seedKerbinOrbit();
      const svc = new ManeuverTriggerHostService(peer.host, { storage });
      built.push(svc);
      peer.arm({
        type: "trigger-arm",
        dataKey: "vessel.orbit.sma",
        op: ">=",
        value: 700_000,
        inputs: FROZEN,
      });
      const [sent] = svc.snapshot().triggers;
      expect(sent.sent).toBe(true);
      peer.cancel(sent.id);
      expect(svc.snapshot().triggers).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(svc.snapshot().triggers).toHaveLength(0);
    });
  });
});

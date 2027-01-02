import {
  TelemetryClient,
  TelemetryProvider,
  type TimelineStore,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-client";
import type { Meta, TransportStatus } from "@ksp-gonogo/sitrep-sdk";
import {
  createFakeWallClock,
  makeMeta,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, cleanup, render, screen } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FlightOutcomeBanner } from "../components/FlightOutcomeBanner";
import { SHIP_CRASH_SPLASHDOWN } from "./fixtures/crash-payloads";
import recorded from "./fixtures/two-crashes-at-home.json";

/*
 * Which crash reports the banner takes as news, over the whole live path: the
 * provider builds its own view clock, so the delay and the view are worked out
 * from the frames as they are in the app.
 */

const HOME = "ground:Kerbin: KSC";
const NEAR = "near-craft";
const FAR = "far-craft";

/** A transport whose connection the test can drop and restore. */
function droppable() {
  const transport = new StubTransport();
  const listeners = new Set<(status: TransportStatus) => void>();
  let status: TransportStatus = "connected";
  Object.defineProperty(transport, "status", { get: () => status });
  transport.onStatusChange = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const setUp = (up: boolean) => {
    status = up ? "connected" : "reconnecting";
    for (const listener of listeners) listener(status);
  };
  return { transport, setUp };
}

function setup() {
  const wall = createFakeWallClock();
  const { transport, setUp } = droppable();
  const client = new TelemetryClient(transport);
  let store: TimelineStore | undefined;
  const viewClockOptions = { nowWall: wall.now };

  function Tap() {
    store = useTelemetryStoreOptional();
    return null;
  }

  render(
    <ModalProvider>
      <TelemetryProvider client={client} viewClockOptions={viewClockOptions}>
        <FlightOutcomeBanner />
        <Tap />
      </TelemetryProvider>
    </ModalProvider>,
  );

  const frame = () => {
    store?.clock.emitFrame();
    store?.beginFrame();
  };
  const meta = (overrides: Partial<Meta>) => ({
    vantage: HOME,
    timelineEpoch: 2,
    ...overrides,
  });
  const send = (topic: string, payload: unknown, m: Partial<Meta>) =>
    act(() => {
      transport.emit(topic, payload, meta(m));
      frame();
    });
  /** The mod's answer to a subscribe, which follows the last value it hands over. */
  const subscribed = (ut: number, m: Partial<Meta> = {}) =>
    act(() => {
      for (const topic of ["crash.lastCrash", "recovery.lastSummary"]) {
        transport.emitRaw({
          type: "event",
          topic,
          name: "subscribed",
          meta: makeMeta(meta({ validAt: ut, deliveredAt: ut, ...m })),
          keyframeIntervalUt: 3600,
        });
      }
    });
  const focus = (
    vesselId: string,
    oneWaySeconds: number | null,
    ut: number,
  ) => {
    send(
      "ksp.activeVessel",
      { vesselId, name: vesselId },
      { validAt: ut, deliveredAt: ut },
    );
    send(
      "comms.delay",
      { oneWaySeconds, source: 1, meta: { source: `vessel:${vesselId}` } },
      { validAt: ut, deliveredAt: ut },
    );
  };
  const crash = (
    vesselId: string,
    ut: number,
    deliveredAt: number,
    m: Partial<Meta> = {},
  ) => {
    const report = { ...SHIP_CRASH_SPLASHDOWN, vesselId, vesselName: vesselId };
    const sent = { validAt: ut, deliveredAt, ...m };
    send("crash.lastCrash", { ...report, ut }, sent);
    send("crash.hasRecent", { recent: true }, sent);
  };

  return { wall, setUp, send, subscribed, focus, crash, frame };
}

const banner = () => screen.queryByText(/VESSEL DESTROYED/);
const recoveryBanner = () => screen.queryByText(/VESSEL RECOVERED/);

describe("which crash reports are news", () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("announces both crashes at home when the game has moved on to a piece with no link", () => {
    const t = setup();
    t.subscribed(77278);
    const announced: string[] = [];
    let at = 0;
    for (const f of recorded) {
      act(() => {
        t.wall.advanceBy((f.afterMs - at) / 1000);
        vi.advanceTimersByTime(f.afterMs - at);
      });
      at = f.afterMs;
      t.send(f.topic, f.payload, f.meta);
      if (f.topic === "crash.lastCrash" && f.payload !== null && banner()) {
        announced.push(
          screen.getByText(/parts? lost/).textContent ?? "no count",
        );
      }
    }
    expect(announced).toEqual(["3 parts lost", "4 parts lost"]);
  });

  const ONE_WAY = 38;
  const CRASH_UT = 1100;
  const ARRIVAL_UT = CRASH_UT + ONE_WAY;

  /** A page opening at `ut`, handed the crash the mod last sent and then the answer to its subscribe. */
  function loadPage(ut: number) {
    const t = setup();
    t.focus(FAR, ONE_WAY, ut);
    t.crash(FAR, CRASH_UT, ARRIVAL_UT);
    t.subscribed(ut);
    t.wall.advanceBy(1);
    act(() => t.frame());
    return t;
  }

  /** A page that hears the crash arrive and announces it. */
  function announceCrash() {
    const t = setup();
    t.subscribed(1000);
    t.focus(FAR, ONE_WAY, 1001);
    t.wall.advanceBy(ARRIVAL_UT - 1001);
    t.focus(FAR, ONE_WAY, ARRIVAL_UT);
    t.crash(FAR, CRASH_UT, ARRIVAL_UT);
    act(() => t.frame());
    expect(banner()).not.toBeNull();
  }

  it.each([
    5, 30, 70, 100, 300,
  ])("does not announce the crash again on a reload %s s later", (seconds) => {
    announceCrash();
    cleanup();
    loadPage(ARRIVAL_UT + seconds);
    expect(banner()).toBeNull();
  });

  it.each([
    5, 30, 70, 100, 300,
  ])("does not announce it again %s s later with the game paused", (seconds) => {
    announceCrash();
    cleanup();
    act(() => {
      vi.advanceTimersByTime(seconds * 1000);
    });
    loadPage(ARRIVAL_UT + 1);
    expect(banner()).toBeNull();
  });

  it("announces a fresh crash that arrived while the page was away, once", () => {
    loadPage(ARRIVAL_UT + 5);
    expect(banner()).not.toBeNull();
    cleanup();
    loadPage(ARRIVAL_UT + 10);
    expect(banner()).toBeNull();
  });

  it("does not announce a crash that arrived long before the page opened", () => {
    loadPage(ARRIVAL_UT + 300);
    expect(banner()).toBeNull();
  });

  it("announces a far craft's crash while a near craft is flying", () => {
    const t = setup();
    t.subscribed(1000);
    t.focus(NEAR, 0.01, 1001);
    t.wall.advanceBy(299);
    t.focus(NEAR, 0.01, 1300);
    t.wall.advanceBy(1);
    t.crash(FAR, 1001, 1301);
    expect(banner()).not.toBeNull();
  });

  it("keeps the banner up when the game moves to another craft just after", () => {
    const t = setup();
    t.subscribed(1000);
    t.focus(FAR, 0.001, 1001);
    t.crash(FAR, 1002, 1002.001);
    expect(banner()).not.toBeNull();
    t.send("crash.lastCrash", null, { validAt: 1002.5, deliveredAt: 1002.5 });
    t.focus(NEAR, 0.001, 1002.5);
    t.wall.advanceBy(1);
    t.focus(NEAR, 0.001, 1003.5);
    expect(banner()).not.toBeNull();
  });

  it("does not announce the last crash handed to a page that has just opened", () => {
    const t = setup();
    t.focus(NEAR, null, 5000);
    t.crash(FAR, 1000, 5000);
    t.subscribed(5000);
    act(() => t.frame());
    expect(banner()).toBeNull();
  });

  it("does not announce a crash handed over again after the connection drops or the game restarts", () => {
    const t = setup();
    t.subscribed(1000);
    t.focus(NEAR, 0.01, 1001);
    act(() => t.setUp(false));
    t.wall.advanceBy(4000);
    act(() => t.setUp(true));
    t.focus(NEAR, 0.01, 5000);
    t.crash(FAR, 1500, 5000);
    t.subscribed(5000);
    expect(banner()).toBeNull();

    t.wall.advanceBy(200);
    t.crash("third-craft", 5000, 5200);
    expect(banner()).not.toBeNull();
  });

  it("does not announce the last crash another command centre hands over", () => {
    const t = setup();
    t.subscribed(1000);
    t.focus(NEAR, 0.01, 1001);
    t.wall.advanceBy(3000);
    t.focus(NEAR, 0.01, 4001);
    t.crash(FAR, 1500, 4001, { vantage: "ground:Duna" });
    expect(banner()).toBeNull();
  });

  it("does not announce a crash a station is given from what the main screen kept", () => {
    const t = setup();
    t.subscribed(1000);
    t.focus(NEAR, 0.01, 9000);
    t.crash(FAR, 1500, 1700);
    expect(banner()).toBeNull();
  });

  it("announces a crash once, however often the mod sends it", () => {
    const t = setup();
    t.subscribed(1000);
    t.focus(NEAR, 0.01, 1001);
    t.crash(FAR, 1001, 1002, { sampleId: 1 });
    expect(banner()).not.toBeNull();
    act(() => vi.advanceTimersByTime(11_000));
    expect(banner()).toBeNull();
    t.crash(FAR, 1001, 1003, { sampleId: 2 });
    expect(banner()).toBeNull();
  });

  it("takes the banner down when the game goes back to before the crash", () => {
    const t = setup();
    t.subscribed(1000);
    t.focus(NEAR, 0.01, 1001);
    t.crash(NEAR, 1002, 1002);
    t.wall.advanceBy(1);
    act(() => t.frame());
    expect(banner()).not.toBeNull();
    t.send(
      "ksp.activeVessel",
      { vesselId: NEAR, name: NEAR },
      { validAt: 900, deliveredAt: 900, timelineEpoch: 3 },
    );
    expect(banner()).toBeNull();
  });

  /** Home watching a craft 300 s away, with the view still short of UT 1310. */
  function watchingFarCraft() {
    const t = setup();
    t.subscribed(1000);
    t.focus(FAR, 300, 1001);
    t.wall.advanceBy(310);
    t.focus(FAR, 300, 1311);
    return t;
  }

  const recovery = (capturedAtUT: number) => ({
    capturedAtUT,
    vesselName: NEAR,
    scienceEarned: 0,
    fundsEarned: 0,
    reputationEarned: 0,
    scienceBreakdown: [],
    partBreakdown: [],
    resourceBreakdown: [],
    crewBreakdown: [],
  });

  /** A quickload to UT 1250, then the new timeline played past UT 1610. */
  function reloadAndPlayOn(t: ReturnType<typeof setup>) {
    const later = { timelineEpoch: 3 };
    for (const ut of [1250, 1610]) {
      t.send(
        "ksp.activeVessel",
        { vesselId: FAR, name: FAR },
        { validAt: ut, deliveredAt: ut, ...later },
      );
      t.send(
        "comms.delay",
        {
          oneWaySeconds: 300,
          source: 1,
          meta: { source: `vessel:${FAR}` },
        },
        { validAt: ut, deliveredAt: ut, ...later },
      );
      t.wall.advanceBy(360);
    }
    act(() => t.frame());
  }

  it("does not announce a crash the view had not reached when the game went back", () => {
    const t = watchingFarCraft();
    t.crash(NEAR, 1310, 1311);
    expect(banner()).toBeNull();
    reloadAndPlayOn(t);
    expect(banner()).toBeNull();
  });

  it("does not announce a recovery the view had not reached when the game went back", () => {
    const t = watchingFarCraft();
    t.send("recovery.lastSummary", recovery(1310), {
      validAt: 1310,
      deliveredAt: 1311,
    });
    expect(recoveryBanner()).toBeNull();
    reloadAndPlayOn(t);
    expect(recoveryBanner()).toBeNull();
  });

  it("announces a crash and a recovery of the new timeline that arrive first of it", () => {
    for (const topic of ["crash", "recovery"]) {
      const t = watchingFarCraft();
      const later = { validAt: 1255, deliveredAt: 1256, timelineEpoch: 3 };
      if (topic === "crash") t.crash(NEAR, 1255, 1256, later);
      else t.send("recovery.lastSummary", recovery(1255), later);
      t.wall.advanceBy(360);
      act(() => t.frame());
      expect(topic === "crash" ? banner() : recoveryBanner()).not.toBeNull();
      cleanup();
    }
  });
});

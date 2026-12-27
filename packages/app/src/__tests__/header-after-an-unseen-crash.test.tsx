import "@ksp-gonogo/components";
import { RequiresGuard } from "@ksp-gonogo/components";
import {
  DashboardItemContext,
  getComponent,
  registerDataSource,
} from "@ksp-gonogo/core";
import {
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import {
  createFakeWallClock,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignalDelayReadout } from "../components/SignalDelayReadout";
import {
  forgetHeldSignalLoss,
  SignalLossIndicator,
} from "../components/SignalLossIndicator";

const DELAY = 261;
const CRAFT = "vessel:abc";
const meta = { source: CRAFT };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  forgetHeldSignalLoss();
  vi.useRealTimers();
});

/** A screen flying one craft a signal delay behind the game. */
function screen() {
  const wall = createFakeWallClock();
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const store = new TimelineStore(
    new ViewClock({
      nowWall: wall.now,
      warpRate: () => 1,
      delaySeconds: () => DELAY,
    }),
  );
  const view = render(
    <TelemetryProvider client={client} store={store}>
      <header data-testid="header">
        <SignalDelayReadout />
      </header>
      <div data-testid="strip">
        <SignalLossIndicator />
      </div>
      <Widget id="comm-signal" />
      <Widget id="crew-status" />
    </TelemetryProvider>,
  );
  const send = (topic: string, payload: unknown, validAt: number) =>
    transport.emit(topic, payload, {
      validAt,
      deliveredAt: validAt + DELAY,
      vantage: "ksc",
      source: CRAFT,
    });
  const shared = (ut: number) => {
    send(
      "commandCentre.roster",
      [{ id: "ksc", displayName: "KSC", active: true, isHome: true }],
      ut,
    );
    send("ksp.activeVessel", { vesselId: "abc" }, ut);
  };
  /* Steps the game on from the first arrival, reporting every 30 s, and reads the screen at each mark. */
  const run = async (
    report: (ut: number) => void,
    marks: number[],
    read: (ground: number) => void,
  ) => {
    for (let ground = DELAY; ground <= Math.max(...marks); ground += 10) {
      await act(async () => {
        const ut = ground - DELAY;
        if (ut % 30 === 0) report(ut);
        store.beginFrame();
        wall.advanceBy(10);
        vi.advanceTimersByTime(10_000);
        store.beginFrame();
      });
      if (marks.includes(ground)) read(ground);
    }
  };
  const text = (id: string) =>
    view.getByTestId(id).textContent?.replace(/\s+/g, " ").trim() ?? "";
  return { send, shared, run, text };
}

function Widget({ id }: { id: string }) {
  const def = getComponent(id);
  if (!def) throw new Error(`no widget ${id}`);
  const Component = def.component as React.ComponentType<{ id: string }>;
  return (
    <DashboardItemContext.Provider value={{ instanceId: id }}>
      <section data-testid={id}>
        <RequiresGuard
          awaitsFirstSignal={def.awaitsFirstSignal}
          channels={def.channels}
          optionalChannels={def.optionalChannels}
          title={def.name}
        >
          <Component id={id} />
        </RequiresGuard>
      </section>
    </DashboardItemContext.Provider>
  );
}

/* The game's host is up: without one every widget says so instead of reading. */
registerDataSource({
  id: "sitrep",
  name: "Sitrep",
  status: "connected",
  connect: async () => {},
  disconnect: () => {},
  schema: () => [],
  subscribe: () => () => {},
  onStatusChange: () => () => {},
  configSchema: () => [],
  configure: () => {},
  getConfig: () => ({}),
});

describe("ten minutes after the last link report of a craft destroyed unheard", () => {
  it("keeps saying the link is lost", async () => {
    const { send, shared, run, text } = screen();

    /* The craft is heard until it loses the link at 300, says so until 600, and is destroyed unheard. */
    const lostAt = 300;
    const lastLinkAt = 600;
    const report = (ut: number) => {
      const up = ut < lostAt;
      shared(ut);
      send("comms.delay", { oneWaySeconds: up ? DELAY : null, meta }, ut);
      send("commandCentre.activeVesselDelay", { centres: [], meta }, ut);
      if (ut <= lastLinkAt) {
        send("comms.link", { connected: up, meta }, ut);
        send("comms.connectivity", { connected: up, meta }, ut);
      }
      if (up) {
        send(
          "vessel.identity",
          { vesselId: "abc", name: "Probe", vesselType: 8 },
          ut,
        );
        send("vessel.crew", { count: 1, capacity: 1, crew: [], meta }, ut);
        send("vessel.comms", { connected: true, signalStrength: 0.5 }, ut);
      }
    };
    const lastArrival = lastLinkAt + DELAY;
    const marks = [240, 360, 600].map((s) => lastArrival + s);

    let read = 0;
    await run(report, marks, () => {
      read += 1;
      expect(text("header")).toBe("Signal delay: disconnected");
      expect(text("strip")).toContain("SIGNAL LOSS");
      expect(text("comm-signal")).toContain("Signal lost");
      expect(text("comm-signal")).not.toContain("Awaiting");
      expect(text("crew-status")).not.toContain("Awaiting");
    });
    expect(read).toBe(marks.length);
  });
});

describe("a craft whose delay says there is no path home", () => {
  it.each([
    ["the link still reads up", 900],
    ["the link has gone quiet", 300],
  ])("draws no delay figure where %s", async (_, lastLinkAt) => {
    const { send, shared, run, text } = screen();
    const report = (ut: number) => {
      shared(ut);
      send("comms.delay", { oneWaySeconds: ut < 300 ? DELAY : null, meta }, ut);
      if (ut <= lastLinkAt) {
        send("comms.link", { connected: true, meta }, ut);
      }
    };

    let header = "";
    await run(report, [DELAY + 900], () => {
      header = text("header");
    });
    expect(header).not.toContain("4min");
  });
});

describe("a craft destroyed in contact, once the ground has heard", () => {
  const destroyedAt = 600;
  /* What the stream says of a craft that is gone: nothing where each of its topics stood. */
  const gone = (
    send: (topic: string, payload: unknown, validAt: number) => void,
    ut: number,
  ) => {
    send("ksp.activeVessel", null, ut);
    for (const topic of [
      "vessel.identity",
      "vessel.crew",
      "vessel.comms",
      "comms.link",
      "comms.connectivity",
    ]) {
      send(topic, null, ut);
    }
  };

  it.each([
    ["on a screen open all along", 0],
    ["on a screen opened after", destroyedAt],
  ])("claims no signal, no delay and no wait for one %s", async (_, openedAt) => {
    const { send, shared, run, text } = screen();
    const report = (ut: number) => {
      if (ut < openedAt) return;
      send(
        "commandCentre.roster",
        [{ id: "ksc", displayName: "KSC", active: true, isHome: true }],
        ut,
      );
      if (ut >= destroyedAt) {
        gone(send, ut);
        return;
      }
      shared(ut);
      send("comms.delay", { oneWaySeconds: DELAY, meta }, ut);
      send("commandCentre.activeVesselDelay", { centres: [], meta }, ut);
      send("comms.link", { connected: true, meta }, ut);
      send("comms.connectivity", { connected: true, meta }, ut);
      send(
        "vessel.identity",
        { vesselId: "abc", name: "Probe", vesselType: 8 },
        ut,
      );
      send("vessel.crew", { count: 1, capacity: 1, crew: [], meta }, ut);
      send("vessel.comms", { connected: true, signalStrength: 0.5 }, ut);
    };
    const heard = destroyedAt + DELAY;
    const marks = [10, 60, 600].map((s) => heard + s);

    let read = 0;
    await run(report, marks, () => {
      read += 1;
      expect(text("header")).toBe(
        `Signal delay unknown, no link report yet${NULL_DISPLAY}`,
      );
      expect(text("strip")).toBe("");
      expect(text("comm-signal")).not.toMatch(/Awaiting|Signal connected/);
      expect(text("crew-status")).not.toContain("Awaiting");
    });
    expect(read).toBe(marks.length);
  });
});

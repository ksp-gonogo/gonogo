import { type RelayedRun, runFromRelay, useTelemetry } from "@ksp-gonogo/core";
import { TelemetryClient, TelemetryProvider } from "@ksp-gonogo/sitrep-client";
import type { Meta, ServerMessage } from "@ksp-gonogo/sitrep-sdk";
import {
  getViewUt,
  liveRunNow,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeerClientService } from "../peer/PeerClientService";
import { PeerHostService } from "../peer/PeerHostService";
import type { PeerMessage } from "../peer/protocol";
import type { StationLink } from "../peer/stationLink";
import { PeerTransport } from "./PeerTransport";
import { PilotVantage } from "./PilotVantage";
import {
  type OpenVantageSession,
  SitrepVantageSessions,
} from "./SitrepVantageSessions";

const CRAFT_ID = "2e88f8dc-113d-407a-8479-155c73f476e9";
const CRAFT = `vessel:${CRAFT_ID}`;
const HOME = "ground:Kerbin: KSC";
const START = 100_000;
const DELAY = 1_200;

/**
 * A pilot's page joined to a host by code: the host's relay, its session at the
 * active craft and the peer link are the app's own, and the test speaks for the
 * mod on that session.
 */
function joinedPilot(
  pilot = new PeerClientService({ seat: "pilot", fliesOwnRun: true }),
) {
  const host = new PeerHostService();
  host.layerNow = () => 0;
  host.layerPause = async () => {};

  const toPilot: StationLink = {
    peer: "station-pilot",
    open: true,
    close: () => {},
    on: () => undefined,
    // biome-ignore lint/complexity/useLiteralKeys: the station's intake is private, and a string key is how a test reaches it
    send: (message: PeerMessage) => pilot["handleMessage"](message),
  };
  const toHost: StationLink = {
    peer: "gonogo-host",
    open: true,
    close: () => {},
    on: () => undefined,
    // biome-ignore lint/complexity/useLiteralKeys: the host's intake is private, and a string key is how a test reaches it
    send: (message: PeerMessage) => host["handleIncoming"](message, toPilot),
  };
  // biome-ignore lint/complexity/useLiteralKeys: the host's connections are private, and a string key is how a test reaches them
  host["connections"].add(toPilot);
  // biome-ignore lint/complexity/useLiteralKeys: the station's link is private, and a string key is how a test reaches it
  pilot["conn"] = toHost;
  // biome-ignore lint/complexity/useLiteralKeys: the station's status is private, and a string key is how a test reaches it
  pilot["connStatus"] = "connected";
  toPilot.send({ type: "station-approval", state: "approved" });

  const opened: string[] = [];
  let hear: ((message: ServerMessage) => void) | undefined;
  const openSession: OpenVantageSession = (vantage) => {
    opened.push(vantage);
    return {
      subscribe: () => () => {},
      requestRate: () => () => {},
      onRawMessage: (cb) => {
        hear = cb;
        return () => {
          hear = undefined;
        };
      },
      dispose: () => {},
    };
  };

  const client = new TelemetryClient(new PeerTransport(pilot));
  const view = render(
    <>
      <SitrepVantageSessions peerHost={host} openSession={openSession} />
      <TelemetryProvider client={client}>
        <PilotVantage />
        <CraftNamed />
        <LinkShown />
      </TelemetryProvider>
    </>,
  );
  let seq = 0;
  const say = (topic: string, payload: unknown, meta: Partial<Meta>) =>
    hear?.({
      type: "stream-data",
      topic,
      payload,
      meta: makeMeta({ timelineEpoch: 1, seq: ++seq, ...meta }),
    });
  return { host, opened, say, view, client };
}

/** The instant the page shows, as UT. */
function viewUt(): number {
  return getViewUt()?.magnitude ?? Number.NaN;
}

function CraftNamed() {
  const identity = useTelemetry("vessel.identity");
  return (
    <p data-testid="craft">
      {identity.state === "observed" || identity.state === "held"
        ? identity.value.name
        : identity.state}
    </p>
  );
}

function LinkShown() {
  const link = useTelemetry("comms.link");
  return (
    <p data-testid="link">
      {link.state === "observed" || link.state === "held"
        ? link.value.connected
          ? "connected"
          : "lost"
        : link.state}
    </p>
  );
}

const source = { source: CRAFT };

function aboard(say: ReturnType<typeof joinedPilot>["say"], ut: number) {
  const live = { validAt: ut, deliveredAt: ut, vantage: CRAFT };
  say("ksp.activeVessel", { vesselId: CRAFT_ID, name: "LFV-1b" }, live);
  say(
    "vessel.identity",
    { vesselId: CRAFT_ID, name: "LFV-1b", meta: source },
    live,
  );
  say("vessel.orbit", { referenceBodyIndex: 2, meta: source }, live);
  say("comms.delay", { oneWaySeconds: DELAY, meta: source }, live);
  say(
    "commandCentre.activeVesselDelay",
    { centres: [{ id: CRAFT, oneWaySeconds: 0 }], noRoute: false },
    live,
  );
}

afterEach(() => setLiveRun(undefined));

describe("a pilot joined through a host far from the craft", () => {
  it("is told at once that the craft is gone, and never sees it flying again", async () => {
    const { opened, say, view, client } = joinedPilot();
    expect(opened).toEqual(["active-craft"]);
    await act(async () => {
      aboard(say, START);
      aboard(say, START + 1);
    });
    await waitFor(() =>
      expect(screen.getByTestId("craft").textContent).toBe("LFV-1b"),
    );

    /* The mod puts the session at home until another craft is flown, and home's readings go out at the end of the tick before, ahead of the word that the craft is gone. */
    const lost = START + 2;
    await act(async () => {
      say(
        "comms.delay",
        { oneWaySeconds: DELAY, meta: source },
        { validAt: START + 1, deliveredAt: START + 1, vantage: HOME },
      );
    });
    await act(async () => {
      const gone = { deliveredAt: lost, vantage: "meta" };
      say("ksp.activeVessel", null, { ...gone, validAt: lost });
      for (const topic of ["vessel.identity", "vessel.orbit"]) {
        say(topic, null, { ...gone, validAt: lost - 0.001 });
      }
    });
    expect(client.observedVantage).toBe(HOME);
    await waitFor(() =>
      expect(screen.getByTestId("craft").textContent).toBe("absent"),
    );

    view.unmount();
    await act(async () => {});
  });

  it("does not read home's older word of the craft as news, nor run its clock back, while it waits and once home has heard", async () => {
    const { say, view } = joinedPilot();
    await act(async () => {
      aboard(say, START);
      aboard(say, START + 1);
    });
    await waitFor(() =>
      expect(screen.getByTestId("craft").textContent).toBe("LFV-1b"),
    );
    const lost = START + 2;
    const gone = { validAt: lost - 0.001, deliveredAt: lost, vantage: "meta" };
    await act(async () => {
      say("vessel.identity", null, gone);
      say("vessel.orbit", null, gone);
    });
    await waitFor(() =>
      expect(screen.getByTestId("craft").textContent).toBe("absent"),
    );

    const shown: string[] = [];
    let clock = viewUt();
    const hearFromHome = async (at: number, craftStillFlying: boolean) => {
      await act(async () => {
        const meta = {
          validAt: craftStillFlying ? at - DELAY : lost - 0.001,
          deliveredAt: at,
          vantage: HOME,
        };
        const named = {
          vesselId: CRAFT_ID,
          name: "LFV-1b",
          meta: source,
        };
        say("vessel.identity", craftStillFlying ? named : null, meta);
        say(
          "comms.delay",
          { oneWaySeconds: DELAY, meta: source },
          { validAt: at, deliveredAt: at, vantage: HOME },
        );
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));
      });
      shown.push(screen.getByTestId("craft").textContent ?? "");
      expect(viewUt()).toBeGreaterThanOrEqual(clock);
      clock = viewUt();
    };
    for (const after of [1, 5, DELAY / 2, DELAY - 1]) {
      await hearFromHome(lost + after, true);
    }
    await hearFromHome(lost + DELAY, false);
    await hearFromHome(lost + DELAY + 5, false);

    expect(shown).toEqual(shown.map(() => "absent"));
    expect(clock).toBeGreaterThanOrEqual(lost + DELAY + 5);
    view.unmount();
    await act(async () => {});
  });

  it("reads connected at once when the ground's word of a lost link came first", async () => {
    const { say, view } = joinedPilot();
    const at = { validAt: START, meta: source };
    await act(async () => {
      say(
        "comms.link",
        { connected: false, meta: source },
        { validAt: START, deliveredAt: START + DELAY, vantage: HOME, seq: 20 },
      );
    });
    await waitFor(() =>
      expect(screen.getByTestId("link").textContent).toBe("lost"),
    );

    /* The seat's report of the same instant, numbered before the ground's delayed copy of it. */
    await act(async () => {
      aboard(say, START);
      say(
        "comms.link",
        { connected: true, meta: at.meta },
        { validAt: at.validAt, deliveredAt: START, vantage: CRAFT, seq: 10 },
      );
    });
    await waitFor(() =>
      expect(screen.getByTestId("link").textContent).toBe("connected"),
    );
    view.unmount();
    await act(async () => {});
  });

  it("reads its own prediction of the craft, not the one the host flies from readings a delay older", async () => {
    const { host, view } = joinedPilot();
    const own = runFromRelay(run(1, 32_600));
    setLiveRun(own);
    const sent = vi.spyOn(host, "broadcast");
    host.setLiveRun(run(7, 100_000));
    await waitFor(() => expect(sent).toHaveBeenCalled());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(liveRunNow()).toBe(own);

    host.setLiveRun(null);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(liveRunNow()).toBe(own);
    view.unmount();
  });
});

describe("a station joined through a host, which flies no prediction of its own", () => {
  it("reads the one the host flies", async () => {
    const { host, view } = joinedPilot(new PeerClientService());
    host.setLiveRun(run(7, 100_000));
    await waitFor(() =>
      expect(liveRunNow()?.stateAt(START + 50)?.altitudeAsl).toBe(100_000),
    );
    view.unmount();
    await act(async () => {});
  });
});

/** A short run of the craft at one height, as the host relays it. */
function run(generation: number, height: number): RelayedRun {
  const t = [0, 100];
  const all = (v: number) => t.map(() => v);
  return {
    generation,
    startUt: START,
    endUt: START + 100,
    endReason: "the time asked for ran out",
    gaps: [],
    terminal: false,
    columns: {
      t,
      body: all(2),
      altitudeAsl: all(height),
      orbitalSpeed: all(466),
      sma: all(300_000),
      ecc: all(0),
      inc: all(0),
      lan: all(0),
      argPe: all(0),
      meanAnomalyAtEpoch: all(0),
      mu: all(6.5e10),
    },
    regime: { depth: 0, throttle: 0, resting: false },
    steps: {},
  };
}

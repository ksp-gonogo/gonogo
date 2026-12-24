import type { Transport, TransportStatus } from "@ksp-gonogo/sitrep-client";
import type { ClientMessage, ServerMessage } from "@ksp-gonogo/sitrep-sdk";
import { useTelemetry } from "@ksp-gonogo/sitrep-sdk";
import {
  useLatestValue,
  useTelemetryStore,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { LockScope } from "@ksp-gonogo/ui-kit";
import { useSyncExternalStore } from "react";
import { describe, expect, it } from "vitest";
import { SitrepTelemetryProvider } from "./SitrepTelemetryProvider";

/** A socket that keeps the mod's side of the subscriptions: one plain set, whoever asked. */
class ModSocket implements Transport {
  status: TransportStatus = "connected";
  readonly held = new Set<string>();
  /** Called at each unsubscribe, the first of which is the old game's client letting go. */
  onRelease: (() => void) | undefined;
  private readonly listeners = new Set<(m: ServerMessage) => void>();
  private readonly statuses = new Set<(s: TransportStatus) => void>();
  send(message: ClientMessage) {
    if (message.type === "subscribe") this.held.add(message.topic);
    if (message.type === "unsubscribe") {
      this.held.delete(message.topic);
      this.onRelease?.();
    }
  }
  onMessage(listener: (m: ServerMessage) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onStatusChange(listener: (s: TransportStatus) => void) {
    this.statuses.add(listener);
    return () => this.statuses.delete(listener);
  }
  become(status: TransportStatus) {
    this.status = status;
    for (const l of [...this.statuses]) l(status);
  }
  /** Delivers only what is subscribed, as the mod does. */
  emit(topic: string, payload: unknown, epoch: number, ut: number, at = ut) {
    if (!this.held.has(topic)) return;
    this.deliver({
      type: "stream-data",
      topic,
      payload,
      meta: makeMeta({ timelineEpoch: epoch, validAt: ut, deliveredAt: at }),
    });
  }
  private deliver(message: object) {
    for (const l of [...this.listeners]) l(message as ServerMessage);
  }
  hello(bootId: string) {
    this.deliver({
      type: "hello",
      bootId,
      timelineEpoch: 0,
      modVersion: "1",
      contractMajor: 52,
      contractMinor: 28,
    });
  }
}

/** Runs something the game does, and stays inside `act` until the page has drawn it, which it does on the next frame. */
const delivered = (happens: () => void) =>
  act(async () => {
    happens();
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
  });

/** Opens on the page while the restart is being taken in, as a control does when the link comes back. */
class Shown {
  private on = false;
  private readonly listeners = new Set<() => void>();
  show() {
    if (this.on) return;
    this.on = true;
    for (const l of [...this.listeners]) l();
  }
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  read = () => this.on;
}

const TOPICS = ["comms.delay", "vessel.flight"] as const;

function Latest({ topic }: { topic: string }) {
  useLatestValue(topic);
  return null;
}

function OpensLater({ shown, topic }: { shown: Shown; topic: string }) {
  return useSyncExternalStore(shown.subscribe, shown.read) ? (
    <Latest topic={topic} />
  ) : null;
}

function Reader({ topic }: { topic: (typeof TOPICS)[number] }) {
  useTelemetry(topic);
  return null;
}

describe("the subscriptions a page holds, across a game restart with the page left open", () => {
  for (const topic of TOPICS) {
    it(`still holds ${topic} when something that reads it opens as the restart is taken in`, async () => {
      const socket = new ModSocket();
      const shown = new Shown();
      render(
        <SitrepTelemetryProvider transport={socket}>
          <LockScope>
            <Reader topic={topic} />
          </LockScope>
          <OpensLater shown={shown} topic={topic} />
        </SitrepTelemetryProvider>,
      );
      await delivered(() => socket.hello("run-a"));
      expect(socket.held).toContain(topic);

      socket.onRelease = () => shown.show();
      await delivered(() => socket.hello("run-b"));

      expect(shown.read()).toBe(true);
      expect(socket.held).toContain(topic);
    });
  }

  it("moves a reader that opened as the restart was taken in onto the new game", async () => {
    const socket = new ModSocket();
    const shown = new Shown();
    render(
      <SitrepTelemetryProvider transport={socket}>
        <OpensLater shown={shown} topic="vessel.flight" />
      </SitrepTelemetryProvider>,
    );
    await delivered(() => socket.hello("run-a"));
    expect(socket.held).not.toContain("vessel.flight");

    socket.onRelease = () => shown.show();
    await delivered(() => socket.hello("run-b"));

    expect(socket.held).toContain("vessel.flight");
  });
});

const DELAY = 60;
const CRAFT = "9f9f0343-ff26-40b5-a8ed-6827ac23cb67";

/** Reads the clock everything on the page is timed by, the camera's picture included. */
function pageOn(socket: ModSocket) {
  const seen: { store?: ReturnType<typeof useTelemetryStore> } = {};
  function Clock() {
    seen.store = useTelemetryStore();
    return null;
  }
  render(
    <SitrepTelemetryProvider transport={socket}>
      <Clock />
      <LockScope>
        <Reader topic="comms.delay" />
      </LockScope>
    </SitrepTelemetryProvider>,
  );
  const clock = () => {
    if (!seen.store) throw new Error("the page has no store");
    return seen.store.clock;
  };
  return {
    store: () => seen.store,
    /** How far the view stands behind the newest instant the game has reached. */
    behind: (now: number) => now - clock().confirmedEdgeUt(),
  };
}

/** The craft is named at once, with no delay. */
const flightLoads = (socket: ModSocket, epoch: number, ut: number) =>
  delivered(() => {
    socket.emit(
      "ksp.activeVessel",
      { vesselId: CRAFT, name: "Orbiter" },
      epoch,
      ut,
    );
  });

const delayArrives = (
  socket: ModSocket,
  epoch: number,
  ut: number,
  oneWaySeconds = DELAY,
) =>
  delivered(() => {
    socket.emit(
      "comms.delay",
      {
        oneWaySeconds,
        source: 1,
        meta: { source: `vessel:${CRAFT}` },
      },
      epoch,
      ut,
    );
  });

async function inFlight(epoch: number, ut: number) {
  const socket = new ModSocket();
  const page = pageOn(socket);
  await delivered(() => socket.hello("run-a"));
  await flightLoads(socket, epoch, ut);
  await delayArrives(socket, epoch, ut + DELAY);
  expect(page.behind(ut + DELAY)).toBeCloseTo(DELAY, 0);
  return { socket, page, now: ut + DELAY };
}

describe("the signal delay a page shows by, as it opens or is reloaded", () => {
  it("asks for the craft and its delay ahead of everything else", () => {
    const socket = new ModSocket();
    pageOn(socket);
    expect([...socket.held].slice(0, 2)).toEqual([
      "ksp.activeVessel",
      "comms.delay",
    ]);
  });

  it("shows nothing until the delay of the craft is known", async () => {
    const socket = new ModSocket();
    const page = pageOn(socket);
    await delivered(() => socket.hello("run-a"));
    expect(page.behind(2_000)).toBe(Number.POSITIVE_INFINITY);
    await flightLoads(socket, 1, 2_000);
    expect(page.behind(2_000)).toBe(Number.POSITIVE_INFINITY);
    await delayArrives(socket, 1, 2_010);
    expect(page.behind(2_010)).toBeCloseTo(DELAY, 0);
  });

  it("comes up at once in a game with no signal delay", async () => {
    const socket = new ModSocket();
    const page = pageOn(socket);
    await delivered(() => socket.hello("run-a"));
    await flightLoads(socket, 1, 2_000);
    await delayArrives(socket, 1, 2_000, 0);
    expect(page.behind(2_000)).toBeCloseTo(0, 0);
  });
});

describe("the signal delay a page shows by, across a game restart with the page left open", () => {
  const epochs = [
    ["lower than", 1],
    ["equal to", 4],
    ["higher than", 9],
  ] as const;
  const saves = [
    ["an earlier", 2_000],
    ["a later", 90_000],
  ] as const;

  for (const [order, epoch] of epochs) {
    for (const [which, ut] of saves) {
      it(`takes the new game's delay, on ${which} save with an epoch ${order} the old one's`, async () => {
        const { socket, page } = await inFlight(4, 50_000);
        await delivered(() => socket.hello("run-b"));
        await flightLoads(socket, epoch, ut);

        expect(page.behind(ut)).toBe(Number.POSITIVE_INFINITY);

        await delayArrives(socket, epoch, ut + DELAY);
        expect(page.behind(ut + DELAY)).toBeCloseTo(DELAY, 0);
      });
    }
  }

  it("shows nothing of the new flight until its delay is known", async () => {
    const { socket, page } = await inFlight(4, 50_000);
    await delivered(() => socket.hello("run-b"));
    for (let ut = 2_000; ut < 2_000 + DELAY; ut += 10) {
      await flightLoads(socket, 1, ut);
      expect(page.behind(ut)).toBe(Number.POSITIVE_INFINITY);
    }
  });

  it("runs at the present again once a craft with no delay says so", async () => {
    const { socket, page } = await inFlight(4, 50_000);
    await delivered(() => socket.hello("run-b"));
    await flightLoads(socket, 1, 2_000);
    await delayArrives(socket, 1, 2_000, 0);
    expect(page.behind(2_000)).toBeCloseTo(0, 0);
  });

  it("runs at the present with no craft active", async () => {
    const { socket, page } = await inFlight(4, 50_000);
    await delivered(() => socket.hello("run-b"));
    await delivered(() => socket.emit("ksp.activeVessel", null, 1, 2_000));
    expect(page.behind(2_000)).toBeCloseTo(0, 0);
  });

  it("throws nothing away when the link drops and comes back to the same game", async () => {
    const { socket, page, now } = await inFlight(4, 50_000);
    const store = page.store();
    await delivered(() => socket.become("reconnecting"));
    await delivered(() => socket.become("connected"));
    await delivered(() => socket.hello("run-a"));

    expect(page.store()).toBe(store);
    expect(socket.held).toContain("comms.delay");
    expect(page.behind(now)).toBeCloseTo(DELAY, 0);
  });

  it("keeps the delay through a quickload in the same game", async () => {
    const { socket, page } = await inFlight(4, 50_000);
    const store = page.store();
    await flightLoads(socket, 5, 49_000);

    expect(page.store()).toBe(store);
    expect(page.behind(49_000)).toBeGreaterThanOrEqual(DELAY - 1);
    await delayArrives(socket, 5, 49_000 + DELAY);
    expect(page.behind(49_000 + DELAY)).toBeCloseTo(DELAY, 0);
  });
});

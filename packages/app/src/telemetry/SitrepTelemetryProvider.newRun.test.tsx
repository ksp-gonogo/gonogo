import { useTelemetry } from "@ksp-gonogo/core";
import type { Transport, TransportStatus } from "@ksp-gonogo/sitrep-client";
import type { ClientMessage, ServerMessage } from "@ksp-gonogo/sitrep-sdk";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import {
  act,
  probeText,
  render,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { SitrepTelemetryProvider } from "./SitrepTelemetryProvider";

/** A transport the host drives: it is sent no hello, and can be told the game restarted. */
class RelayedWire implements Transport {
  status: TransportStatus = "connected";
  /** How many times anything has started listening: the provider once, and each client it builds once. */
  listened = 0;
  private readonly listeners = new Set<(m: ServerMessage) => void>();
  private readonly restarts = new Set<() => void>();
  send(_message: ClientMessage) {}
  onMessage(listener: (m: ServerMessage) => void) {
    this.listened += 1;
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onStatusChange() {
    return () => {};
  }
  onGameRestart(listener: () => void) {
    this.restarts.add(listener);
    return () => this.restarts.delete(listener);
  }
  deliver(message: object) {
    for (const l of [...this.listeners]) l(message as ServerMessage);
  }
  tellOfRestart() {
    for (const l of [...this.restarts]) l();
  }
  gameState(bootId: string) {
    this.deliver({
      type: "game-state",
      state: "ready",
      scene: "FLIGHT",
      bootId,
      timelineEpoch: 0,
    });
  }
  throttle(throttle: number, timelineEpoch: number, validAt: number) {
    this.deliver({
      type: "stream-data",
      topic: "vessel.control",
      payload: { throttle },
      meta: makeMeta({ timelineEpoch, validAt, deliveredAt: validAt }),
    });
  }
}

function Throttle() {
  const reading = useTelemetry("vessel.control");
  return (
    <div data-testid="throttle">
      {reading.state === "observed" || reading.state === "held"
        ? probeText(reading.value.throttle)
        : reading.state}
    </div>
  );
}

const reads = (text: string) =>
  waitFor(() => expect(screen.getByTestId("throttle").textContent).toBe(text));

async function mountOnFirstGame() {
  const wire = new RelayedWire();
  render(
    <SitrepTelemetryProvider transport={wire}>
      <Throttle />
    </SitrepTelemetryProvider>,
  );
  await act(async () => {
    wire.gameState("run-a");
    wire.throttle(0.75, 5, 5000);
  });
  await reads("0.75");
  return wire;
}

describe("a screen the host relays to, across a game restart", () => {
  it("starts over when the game's state names another run and nobody said the game restarted", async () => {
    const wire = await mountOnFirstGame();
    await act(async () => {
      wire.gameState("run-b");
    });
    await act(async () => {
      wire.throttle(0.2, 1, 100);
    });
    await reads("0.2");
    await act(async () => {});
  });

  it("starts over once, not twice, when it was told the game restarted and the new run is then named", async () => {
    const wire = await mountOnFirstGame();
    const before = wire.listened;
    await act(async () => {
      wire.tellOfRestart();
    });
    await act(async () => {
      wire.gameState("run-b");
    });
    await act(async () => {
      wire.throttle(0.2, 1, 100);
    });
    await reads("0.2");
    expect(wire.listened - before).toBe(1);
    await act(async () => {});
  });

  it("keeps what it holds when the game's state names the same run again", async () => {
    const wire = await mountOnFirstGame();
    const before = wire.listened;
    await act(async () => {
      wire.gameState("run-a");
    });
    await reads("0.75");
    expect(wire.listened).toBe(before);
    await act(async () => {});
  });
});

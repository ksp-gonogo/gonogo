// @vitest-environment jsdom

import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import type { ClientMessage, ServerMessage } from "../envelope";
import { act, installTestHost, render, screen } from "../testing";
import { TelemetryClient } from "./client";
import {
  TelemetryProvider,
  useTelemetryClientOptional,
  useTelemetryStoreOptional,
} from "./context";
import { modeAnswersGate } from "./mode-command-gate";
import type { TelemetryOverlay } from "./overlay-context";
import { TelemetryOverlayProvider } from "./telemetry-overlay";
import type { TimelineStore } from "./timeline-store";
import { useCommand } from "./use-command";

class SilentTransport implements Transport {
  status: TransportStatus = "connected";
  /** The commands sent, leaving out the subscriptions the provider opens. */
  readonly sent: ClientMessage[] = [];
  send(message: ClientMessage) {
    if (message.type !== "subscribe") this.sent.push(message);
  }
  onMessage(_listener: (m: ServerMessage) => void) {
    return () => {};
  }
  onStatusChange() {
    return () => {};
  }
}

function overlayOf(
  mode: string,
  client: TelemetryClient,
  wholeCraft = true,
): TelemetryOverlay {
  return {
    mode,
    topics: [],
    wholeCraft,
    client,
    store: {} as TimelineStore,
  } as TelemetryOverlay;
}

describe("modeAnswersGate", () => {
  const client = new TelemetryClient(new SilentTransport());

  it("stops a command to a craft while a mode answers for the craft", () => {
    const gate = modeAnswersGate(
      overlayOf("planning", client),
      "vessel.control.setSas",
    );
    expect(gate?.blocked).toBe(true);
    expect(gate?.detail).toBe(
      "the screen shows a predicted flight, not the game",
    );
    expect(
      modeAnswersGate(overlayOf("replay", client), "vessel.control.setSas")
        ?.detail,
    ).toBe("the screen shows a recording, not the game");
  });

  it("leaves a command alone when no mode answers for the craft", () => {
    expect(modeAnswersGate(undefined, "vessel.control.setSas")).toBeUndefined();
    expect(
      modeAnswersGate(
        overlayOf("planning", client, false),
        "vessel.control.setSas",
      ),
    ).toBeUndefined();
  });

  it("leaves dashboard commands, program commands and home commands alone", () => {
    const planning = overlayOf("planning", client);
    expect(modeAnswersGate(planning, "mode.exit")).toBeUndefined();
    expect(modeAnswersGate(planning, "settings.save")).toBeUndefined();
    expect(modeAnswersGate(planning, "time.setPaused")).toBeUndefined();
    expect(modeAnswersGate(planning, "ksp.launch")).toBeUndefined();
    expect(modeAnswersGate(planning, "alarm.scet.arm")).toBeUndefined();
  });
});

function Press({ command }: { command: string }) {
  const handle = useCommand(command, { rail: false });
  return (
    <>
      <button
        type="button"
        onClick={() =>
          void handle.dangerouslySendWithoutInput({}).catch(() => {})
        }
      >
        send
      </button>
      <output data-testid="stops">{String(handle.gateStopsPress)}</output>
      <output data-testid="blocked">{String(handle.gate?.blocked)}</output>
      <output data-testid="refusals">{handle.refusals.length}</output>
    </>
  );
}

function Over({
  mode,
  children,
}: {
  mode: string | undefined;
  children: ReactNode;
}) {
  const client = useTelemetryClientOptional();
  const store = useTelemetryStoreOptional();
  const overlay =
    mode && client && store ? { ...overlayOf(mode, client), store } : undefined;
  return (
    <TelemetryOverlayProvider overlay={overlay}>
      {children}
    </TelemetryOverlayProvider>
  );
}

function mount(command: string, mode: string | undefined) {
  const transport = new SilentTransport();
  const client = new TelemetryClient(transport);
  render(
    <TelemetryProvider client={client}>
      <Over mode={mode}>
        <Press command={command} />
      </Over>
    </TelemetryProvider>,
  );
  return transport;
}

describe("useCommand in a mode that answers for the craft", () => {
  it("reports the gate as blocked and refuses the press without sending", async () => {
    const transport = mount("vessel.control.setSas", "planning");
    expect(screen.getByTestId("blocked").textContent).toBe("true");
    expect(screen.getByTestId("stops").textContent).toBe("true");
    await act(async () => screen.getByText("send").click());
    expect(transport.sent).toEqual([]);
    expect(screen.getByTestId("refusals").textContent).toBe("1");
  });

  it("logs the command and the reason when it refuses the press", async () => {
    const info = vi.fn();
    const tag = vi.fn(() => ({ info }));
    const remove = installTestHost({ logger: { tag } as never });
    try {
      mount("vessel.control.setSas", "planning");
      await act(async () => screen.getByText("send").click());
    } finally {
      remove();
    }
    expect(tag).toHaveBeenCalledWith("command");
    expect(info).toHaveBeenCalledWith(
      expect.stringContaining("vessel.control.setSas refused locally"),
      expect.objectContaining({
        command: "vessel.control.setSas",
        reason: "the screen shows a predicted flight, not the game",
      }),
    );
  });

  it("sends as usual with no mode on", async () => {
    const transport = mount("vessel.control.setSas", undefined);
    expect(screen.getByTestId("blocked").textContent).toBe("undefined");
    await act(async () => screen.getByText("send").click());
    expect(transport.sent.length).toBeGreaterThan(0);
  });

  it("still sends a dashboard command", async () => {
    const transport = mount("mode.exit", "planning");
    await act(async () => screen.getByText("send").click());
    expect(transport.sent.length).toBeGreaterThan(0);
  });
});

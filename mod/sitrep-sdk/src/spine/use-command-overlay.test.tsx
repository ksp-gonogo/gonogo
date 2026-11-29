// @vitest-environment jsdom

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { type ReactNode, useSyncExternalStore } from "react";
import { describe, expect, it } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import type { ClientMessage, ServerMessage } from "../envelope";
import { act, render } from "../testing";
import { TelemetryClient } from "./client";
import { TelemetryProvider } from "./context";
import type { TelemetryOverlay } from "./overlay-context";
import type { ProcessorHandle } from "./processors";
import { TelemetryOverlayProvider } from "./telemetry-overlay";
import { TimelineStore } from "./timeline-store";
import { useCommand } from "./use-command";
import { useProcessor } from "./use-processor";
import { ViewClock } from "./view-clock";

setFlagsFromString("--expose-gc");
const exposedGc: unknown = runInNewContext("gc");
function gc(): void {
  if (typeof exposedGc !== "function") throw new Error("gc is not exposed");
  exposedGc();
}

class SilentTransport implements Transport {
  status: TransportStatus = "connected";
  send(_message: ClientMessage) {}
  onMessage(_listener: (m: ServerMessage) => void) {
    return () => {};
  }
  onStatusChange() {
    return () => {};
  }
}

const NO_PROCESSOR: ProcessorHandle<number> = { id: "test:none" };

function Derived() {
  return <output>{String(useProcessor(NO_PROCESSOR))}</output>;
}

function Press() {
  const handle = useCommand("mode.exit", { rail: false });
  return <output>{String(handle.gate?.blocked)}</output>;
}

/* The overlay is read from here rather than passed in, so the element the first render is given holds none of them. */
let shownOverlay: TelemetryOverlay | undefined;
const shownListeners = new Set<() => void>();
function show(overlay: TelemetryOverlay | undefined) {
  shownOverlay = overlay;
  for (const listener of shownListeners) listener();
}
function Over({ children }: { children: ReactNode }) {
  const overlay = useSyncExternalStore(
    (listener) => {
      shownListeners.add(listener);
      return () => shownListeners.delete(listener);
    },
    () => shownOverlay,
  );
  return (
    <TelemetryOverlayProvider overlay={overlay}>
      {children}
    </TelemetryOverlayProvider>
  );
}

const overlayOf = () =>
  ({
    mode: "planning",
    topics: [],
    wholeCraft: true,
    client: new TelemetryClient(new SilentTransport()),
    store: new TimelineStore(
      new ViewClock({ delaySeconds: () => 0, warpRate: () => 1 }),
    ),
  }) as TelemetryOverlay;

function mountOver(client: TelemetryClient, reader: ReactNode) {
  const first = overlayOf();
  show(first);
  const view = render(
    <TelemetryProvider client={client}>
      <Over>{reader}</Over>
    </TelemetryProvider>,
  );
  return { view, gone: new WeakRef(first) };
}

describe("a hook under a mode's overlay", () => {
  it.each([
    ["useCommand", <Press key="press" />],
    ["useProcessor", <Derived key="derived" />],
  ])("%s keeps no overlay the screen has replaced", async (_name, reader) => {
    const client = new TelemetryClient(new SilentTransport());
    const { view, gone } = mountOver(client, reader);
    for (let i = 0; i < 3; i++) {
      await act(async () => show(overlayOf()));
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
    expect(gone.deref()).toBeUndefined();
    view.unmount();
    show(undefined);
  });
});

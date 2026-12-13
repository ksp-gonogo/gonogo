// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import type { ClientMessage, ServerMessage } from "../envelope";
import { act, render } from "../testing";
import { TelemetryClient } from "./client";
import { TelemetryProvider } from "./context";
import type { TelemetryOverlay } from "./overlay-context";
import { usePlanForSlot } from "./plan";
import {
  TelemetryOverlayProvider,
  useTelemetryOverlay,
  useTelemetryOverlaySelector,
} from "./telemetry-overlay";
import { TimelineStore } from "./timeline-store";
import { useTelemetry } from "./use-telemetry";
import { ViewClock } from "./view-clock";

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

const overlayOf = (): TelemetryOverlay => ({
  mode: "planning",
  topics: [],
  wholeCraft: true,
  client: new TelemetryClient(new SilentTransport()),
  store: new TimelineStore(
    new ViewClock({ delaySeconds: () => 0, warpRate: () => 1 }),
  ),
});

const forming = (places: number): TelemetryOverlay["forming"] => ({
  superseded: false,
  paths: [
    {
      main: true,
      places: Array.from({ length: places }, () => ({
        latitude: 0,
        longitude: 0,
      })),
    },
  ],
});

describe("a Topic reader under an overlay that is sent again", () => {
  it("does not render again when only the paths forming change", () => {
    const first = overlayOf();
    let topicRenders = 0;
    let overlayRenders = 0;
    function Topic() {
      topicRenders++;
      useTelemetry("vessel.orbit");
      return null;
    }
    function Parts() {
      overlayRenders++;
      return (
        <output>{useTelemetryOverlay()?.forming?.paths.length ?? 0}</output>
      );
    }
    /* One element, so a render of the provider alone leaves its children as they were. */
    const children = (
      <>
        <Topic />
        <Parts />
      </>
    );
    const tree = (overlay: TelemetryOverlay) => (
      <TelemetryProvider client={first.client}>
        <TelemetryOverlayProvider overlay={overlay}>
          {children}
        </TelemetryOverlayProvider>
      </TelemetryProvider>
    );
    const view = render(tree({ ...first, forming: forming(1) }));
    const topicBefore = topicRenders;
    const overlayBefore = overlayRenders;
    act(() => {
      view.rerender(tree({ ...first, forming: forming(2) }));
    });
    expect(topicRenders - topicBefore).toBe(0);
    expect(overlayRenders - overlayBefore).toBe(1);
  });
});

describe("the plan an augment is handed under an overlay that is sent again", () => {
  it("is the same plan, with no render, when only the paths forming change", () => {
    const first = overlayOf();
    const plans = new Set<unknown>();
    let renders = 0;
    function Plan() {
      renders++;
      plans.add(usePlanForSlot());
      return null;
    }
    const children = <Plan />;
    const tree = (overlay: TelemetryOverlay) => (
      <TelemetryProvider client={first.client}>
        <TelemetryOverlayProvider overlay={overlay}>
          {children}
        </TelemetryOverlayProvider>
      </TelemetryProvider>
    );
    const view = render(tree({ ...first, forming: forming(1) }));
    const before = renders;
    act(() => {
      view.rerender(tree({ ...first, forming: forming(5) }));
    });
    expect(renders - before).toBe(0);
    expect(plans.size).toBe(1);
  });
});

describe("a reader that selects one part of an overlay that is sent again", () => {
  it("renders again only when what it selected changed", () => {
    const first = overlayOf();
    let renders = 0;
    function Selected() {
      renders++;
      const paths = useTelemetryOverlaySelector(
        (o) => o?.forming?.paths.length ?? 0,
      );
      return <output>{paths}</output>;
    }
    const children = <Selected />;
    const tree = (overlay: TelemetryOverlay) => (
      <TelemetryProvider client={first.client}>
        <TelemetryOverlayProvider overlay={overlay}>
          {children}
        </TelemetryOverlayProvider>
      </TelemetryProvider>
    );
    const view = render(tree({ ...first, forming: forming(1) }));
    const before = renders;
    act(() => {
      view.rerender(tree({ ...first, forming: forming(5) }));
    });
    expect(renders - before).toBe(0);
    act(() => {
      view.rerender(
        tree({
          ...first,
          forming: {
            superseded: false,
            paths: [...forming(1)!.paths, ...forming(1)!.paths],
          },
        }),
      );
    });
    expect(renders - before).toBe(1);
  });
});

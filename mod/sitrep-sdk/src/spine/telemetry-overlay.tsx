import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { TelemetryClient } from "./client";
import {
  useTelemetryClientOptional,
  useTelemetryStoreOptional,
} from "./context";
import {
  isDashboardTopic,
  type OverlayCell,
  OverlayCellContext,
  type OverlayRouting,
  OverlayRoutingContext,
  type OverlayRun,
  type OverlaySubsolarPoint,
  overlayCovers,
  routingCovers,
  type TelemetryOverlay,
  useTelemetryOverlay,
  useTelemetryOverlayRouting,
  useTelemetryOverlaySelector,
} from "./overlay-context";
import type { TimelineStore } from "./timeline-store";

function routingOf(overlay: TelemetryOverlay): OverlayRouting {
  return {
    mode: overlay.mode,
    topics: overlay.topics,
    wholeCraft: overlay.wholeCraft,
    isWorld: overlay.isWorld,
    isKeptAtHome: overlay.isKeptAtHome,
    client: overlay.client,
    store: overlay.store,
  };
}

function sameRouting(a: OverlayRouting, b: OverlayRouting): boolean {
  return (
    a.mode === b.mode &&
    a.wholeCraft === b.wholeCraft &&
    a.isWorld === b.isWorld &&
    a.isKeptAtHome === b.isKeptAtHome &&
    a.client === b.client &&
    a.store === b.store &&
    (a.topics === b.topics ||
      (a.topics.length === b.topics.length &&
        a.topics.every((t, i) => t === b.topics[i])))
  );
}

/* A function of its own, so the closures that outlive the first render hold the cell's value and not the overlay that first render was handed. */
function makeCell(initial: TelemetryOverlay | undefined) {
  const listeners = new Set<() => void>();
  let current = initial;
  return {
    cell: {
      get: () => current,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } satisfies OverlayCell,
    set(next: TelemetryOverlay | undefined) {
      if (next === current) return;
      current = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

/*
 * The overlay reaches readers two ways. Its routing is context, kept as the
 * same object while the routing is the same, so a Topic read, which needs only
 * that, is not rendered again when a prediction sends more runs or a longer
 * path. The whole overlay is a cell that readers subscribe to, and it is
 * brought up to date once the render is committed.
 */
export function TelemetryOverlayProvider({
  overlay,
  children,
}: {
  overlay: TelemetryOverlay | undefined;
  children: ReactNode;
}) {
  const [cell] = useState(() => makeCell(overlay));
  const routing = useRef<OverlayRouting | undefined>(undefined);
  const wanted = overlay
    ? !routing.current || !sameRouting(routing.current, overlay)
    : false;
  if (!overlay) routing.current = undefined;
  if (overlay && wanted) routing.current = routingOf(overlay);
  useLayoutEffect(() => cell.set(overlay), [cell, overlay]);
  return (
    <OverlayCellContext.Provider value={cell.cell}>
      <OverlayRoutingContext.Provider value={routing.current}>
        {children}
      </OverlayRoutingContext.Provider>
    </OverlayCellContext.Provider>
  );
}

/** The client and store a read of `topic` goes to: the overlay's when it covers the Topic, else the live stream's. */
export function useTelemetrySourceFor(topic: string): {
  client: TelemetryClient | undefined;
  store: TimelineStore | undefined;
} {
  const routing = useTelemetryOverlayRouting();
  // gonogo:reads none
  const client = useTelemetryClientOptional();
  // gonogo:reads none
  const store = useTelemetryStoreOptional();
  if (routing && routingCovers(routing, topic)) {
    return { client: routing.client, store: routing.store };
  }
  return { client, store };
}

export {
  isDashboardTopic,
  type OverlayRouting,
  type OverlayRun,
  type OverlaySubsolarPoint,
  overlayCovers,
  type TelemetryOverlay,
  useTelemetryOverlay,
  useTelemetryOverlayRouting,
  useTelemetryOverlaySelector,
};

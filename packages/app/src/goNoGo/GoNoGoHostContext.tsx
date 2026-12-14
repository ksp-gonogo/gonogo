import type { ReactNode } from "react";
import { createContext, useContext, useEffect, useState } from "react";
import type { GoNoGoHostService, GoNoGoSnapshot } from "./GoNoGoHostService";

const GoNoGoHostContext = createContext<GoNoGoHostService | null>(null);

export function GoNoGoHostProvider({
  service,
  children,
}: {
  service: GoNoGoHostService;
  children: ReactNode;
}) {
  return (
    <GoNoGoHostContext.Provider value={service}>
      {children}
    </GoNoGoHostContext.Provider>
  );
}

/**
 * Returns the host service, or null if no provider is mounted. The
 * component uses this: on station screens there's no host aggregator so
 * the hook returning null is how the component knows to render its
 * station-mode UI.
 */
export function useGoNoGoHost(): GoNoGoHostService | null {
  return useContext(GoNoGoHostContext);
}

/** Reactive snapshot: re-renders on any state change. */
export function useGoNoGoSnapshot(): GoNoGoSnapshot | null {
  const service = useGoNoGoHost();
  const [snapshot, setSnapshot] = useState<GoNoGoSnapshot | null>(() =>
    service ? service.getSnapshot() : null,
  );
  useEffect(() => {
    if (!service) {
      setSnapshot(null);
      return;
    }
    let shown = service.getSnapshot();
    setSnapshot(shown);
    /*
     * The service notifies on every frame once a craft has launched. A snapshot that says what the last one said is dropped here rather than handed to setSnapshot: React parks a state update that changes nothing on the hook's queue, and only a render of this very component empties it, so a component that never renders again would hold one update per frame for as long as the page stays open.
     */
    return service.subscribe(() => {
      const next = service.getSnapshot();
      if (sameSnapshot(shown, next)) return;
      shown = next;
      setSnapshot(next);
    });
  }, [service]);
  return snapshot;
}

/** Whether two snapshots say the same thing. The abort and the notice are compared by identity, which the service keeps until either changes. */
export function sameSnapshot(a: GoNoGoSnapshot, b: GoNoGoSnapshot): boolean {
  return (
    a.centre === b.centre &&
    a.launched === b.launched &&
    a.reopened === b.reopened &&
    a.abort === b.abort &&
    a.notice === b.notice &&
    a.countdown?.t0Ms === b.countdown?.t0Ms &&
    a.config.countdownLengthMs === b.config.countdownLengthMs &&
    a.config.onGo === b.config.onGo &&
    a.config.onGoLabel === b.config.onGoLabel &&
    a.stations.length === b.stations.length &&
    a.stations.every((station, i) => {
      const other = b.stations[i];
      return (
        station.peerId === other?.peerId &&
        station.name === other.name &&
        station.status === other.status
      );
    })
  );
}

import type { DataSource } from "@ksp-gonogo/core";
import { DataSourceWrapper } from "@ksp-gonogo/data";
import { debugPeer } from "@ksp-gonogo/logger";
import type { PeerHostService } from "./PeerHostService";

interface SeriesRange {
  t: number[];
  v: unknown[];
}

type QueryRangeAware = {
  queryRange: (
    key: string,
    from: number,
    to: number,
    flightId?: string,
  ) => Promise<SeriesRange>;
};

type CollectionAware = {
  subscribeCollection: (
    keys: readonly string[],
    cb: (values: unknown[]) => void,
  ) => () => void;
};

type LatestValueAware = {
  getLatestValue: (key: string) => unknown;
};

function hasQueryRange(
  source: DataSource,
): source is DataSource & QueryRangeAware {
  return typeof (source as Partial<QueryRangeAware>).queryRange === "function";
}

function hasSubscribeCollection(
  source: DataSource,
): source is DataSource & CollectionAware {
  return (
    typeof (source as Partial<CollectionAware>).subscribeCollection ===
    "function"
  );
}

function hasGetLatestValue(
  source: DataSource,
): source is DataSource & LatestValueAware {
  return (
    typeof (source as Partial<LatestValueAware>).getLatestValue === "function"
  );
}

export class PeerBroadcastingDataSource extends DataSourceWrapper {
  private seenKeys = new Set<string>();

  constructor(real: DataSource, host: PeerHostService) {
    super(real);
    const schemaKeys = real.schema();
    debugPeer("PBDS wrap", {
      id: real.id,
      schemaKeyCount: schemaKeys.length,
    });
    // Tell the host where to find this source's latest cached values for
    // peer-data-subscribe back-fill. The real source has the cache; the
    // wrapper forwards via DataSourceWrapper.getLatestValue. Registering
    // by id keys back-fill on host-side identity rather than the global
    // data-source registry, which can be overwritten by station-side
    // PCDS construction in same-process tests. Optional-chain because
    // some tests inject a host stub without the back-fill API.
    host.registerSourceForBackfill?.(real.id, this);
    // Subscribe to every schema key for the lifetime of the wrapper, we do
    // NOT unsubscribe in disconnect(). Reason: MainScreen's StrictMode
    // mount→unmount→mount cycle calls wrapper.disconnect() between the two
    // setups; if we unsubbed, the broadcast callbacks would be gone on the
    // second mount (real.connect() doesn't re-run the wrapper constructor),
    // and the station would see zero telemetry. The wrapper is registered in
    // the registry for the lifetime of the app, so lifetime-of-wrapper is the
    // correct scope for broadcasting.
    //
    // Safe to do this before `buffered.connect()` thanks to the
    // schema-aware guard in BufferedDataSource.subscribe (see comment
    // there): a schema key won't trigger a demand-sub, so no
    // double-fire when connect's upfront subscription lands.
    for (const { key } of schemaKeys) {
      real.subscribe(key, (value) => {
        if (!this.seenKeys.has(key)) {
          this.seenKeys.add(key);
          debugPeer("PBDS first value", { id: this.id, key });
        }
        host.broadcast({ type: "data", sourceId: this.id, key, value });
      });
    }

    this.real.onStatusChange((status) => {
      host.broadcast({ type: "status", sourceId: this.id, status });
    });
  }

  // The BufferedDataSource extensions. When the wrapped source doesn't
  // implement them (e.g. a raw source wrapped for broadcasting), fall back to
  // the base `subscribe` contract and return empty history.
  async queryRange(
    key: string,
    from: number,
    to: number,
    flightId?: string,
  ): Promise<SeriesRange> {
    if (hasQueryRange(this.real)) {
      return this.real.queryRange(key, from, to, flightId);
    }
    return { t: [], v: [] };
  }

  get getLatestValue(): LatestValueAware["getLatestValue"] | undefined {
    if (!hasGetLatestValue(this.real)) return undefined;
    return this.real.getLatestValue.bind(this.real);
  }

  subscribeCollection(
    keys: readonly string[],
    cb: (values: unknown[]) => void,
  ): () => void {
    if (hasSubscribeCollection(this.real)) {
      return this.real.subscribeCollection(keys, cb);
    }
    // Fall back to individual subscribes for sources that don't support batched collection (e.g. a raw wrapper without buffering).
    const snapshot: unknown[] = new Array<unknown>(keys.length).fill(undefined);
    const unsubs: Array<() => void> = [];
    keys.forEach((key, i) => {
      unsubs.push(
        this.real.subscribe(key, (value) => {
          snapshot[i] = value;
          cb(snapshot.slice());
        }),
      );
    });
    return () => {
      unsubs.forEach((u) => {
        u();
      });
    };
  }

  /*
   * Flight-aware methods aren't part of the `DataSource` interface, but
   * the buffered source they wrap defines them. Forward them through so
   * widgets like FlightsManager keep working when this wrapper is the
   * registered source for `data` (i.e. on the main screen with peer
   * hosting active).
   */
  getCurrentFlight(): unknown {
    const real = this.real as { getCurrentFlight?: () => unknown };
    return real.getCurrentFlight?.() ?? null;
  }

  onFlightChange(cb: () => void): () => void {
    const real = this.real as {
      onFlightChange?: (cb: () => void) => () => void;
    };
    return real.onFlightChange?.(cb) ?? (() => {});
  }

  onFlightListChange(cb: () => void): () => void {
    const real = this.real as {
      onFlightListChange?: (cb: () => void) => () => void;
    };
    return real.onFlightListChange?.(cb) ?? (() => {});
  }

  listFlights(): Promise<unknown[]> {
    const real = this.real as { listFlights?: () => Promise<unknown[]> };
    return real.listFlights?.() ?? Promise.resolve([]);
  }

  findMissionForFlight(flightId: string): Promise<unknown> {
    const real = this.real as {
      findMissionForFlight?: (flightId: string) => Promise<unknown>;
    };
    return real.findMissionForFlight?.(flightId) ?? Promise.resolve(null);
  }

  getFlight(id: string): Promise<unknown> {
    const real = this.real as {
      getFlight?: (id: string) => Promise<unknown>;
    };
    return real.getFlight?.(id) ?? Promise.resolve(null);
  }

  saveFlightPrediction(id: string, prediction: unknown): Promise<void> {
    const real = this.real as {
      saveFlightPrediction?: (id: string, prediction: unknown) => Promise<void>;
    };
    return real.saveFlightPrediction?.(id, prediction) ?? Promise.resolve();
  }

  getFlightPrediction(id: string): Promise<unknown> {
    const real = this.real as {
      getFlightPrediction?: (id: string) => Promise<unknown>;
    };
    return real.getFlightPrediction?.(id) ?? Promise.resolve(null);
  }

  exportFlight(id: string): Promise<unknown> {
    const real = this.real as {
      exportFlight?: (id: string) => Promise<unknown>;
    };
    if (!real.exportFlight) {
      return Promise.reject(
        new Error("exportFlight not supported by wrapped source"),
      );
    }
    return real.exportFlight(id);
  }

  saveMissionPart(
    meta: unknown,
    part: number,
    fixture: unknown,
  ): Promise<void> {
    const real = this.real as {
      saveMissionPart?: (
        meta: unknown,
        part: number,
        fixture: unknown,
      ) => Promise<void>;
    };
    if (!real.saveMissionPart) {
      return Promise.reject(
        new Error("saveMissionPart not supported by wrapped source"),
      );
    }
    return real.saveMissionPart(meta, part, fixture);
  }

  saveMission(record: unknown): Promise<void> {
    const real = this.real as {
      saveMission?: (record: unknown) => Promise<void>;
    };
    if (!real.saveMission) {
      return Promise.reject(
        new Error("saveMission not supported by wrapped source"),
      );
    }
    return real.saveMission(record);
  }

  setFlightEndReason(
    id: string,
    endReason: number,
    joinedVesselName?: string,
    joinedVesselId?: string,
  ): Promise<void> {
    const real = this.real as {
      setFlightEndReason?: (
        id: string,
        endReason: number,
        joinedVesselName?: string,
        joinedVesselId?: string,
      ) => Promise<void>;
    };
    return (
      real.setFlightEndReason?.(
        id,
        endReason,
        joinedVesselName,
        joinedVesselId,
      ) ?? Promise.resolve()
    );
  }

  reopenFlight(id: string): Promise<void> {
    const real = this.real as { reopenFlight?: (id: string) => Promise<void> };
    return real.reopenFlight?.(id) ?? Promise.resolve();
  }

  evictFullHistoryStore(missionId?: string): void {
    const real = this.real as {
      evictFullHistoryStore?: (missionId?: string) => void;
    };
    real.evictFullHistoryStore?.(missionId);
  }

  saveContractFinish(finish: unknown): Promise<void> {
    const real = this.real as {
      saveContractFinish?: (finish: unknown) => Promise<void>;
    };
    if (!real.saveContractFinish) {
      return Promise.reject(
        new Error("saveContractFinish not supported by wrapped source"),
      );
    }
    return real.saveContractFinish(finish);
  }

  listContractFinishes(): Promise<unknown[]> {
    const real = this.real as {
      listContractFinishes?: () => Promise<unknown[]>;
    };
    return real.listContractFinishes?.() ?? Promise.resolve([]);
  }

  deleteFlight(id: string): Promise<void> {
    const real = this.real as {
      deleteFlight?: (id: string) => Promise<void>;
    };
    return real.deleteFlight?.(id) ?? Promise.resolve();
  }

  clearAllFlights(): Promise<void> {
    const real = this.real as { clearAllFlights?: () => Promise<void> };
    return real.clearAllFlights?.() ?? Promise.resolve();
  }

  setFlightStarred(id: string, starred: boolean): Promise<void> {
    const real = this.real as {
      setFlightStarred?: (id: string, starred: boolean) => Promise<void>;
    };
    return real.setFlightStarred?.(id, starred) ?? Promise.resolve();
  }

  pruneFlightsKeepLatest(opts: { keepCount: number }): Promise<string[]> {
    const real = this.real as {
      pruneFlightsKeepLatest?: (opts: {
        keepCount: number;
      }) => Promise<string[]>;
    };
    return real.pruneFlightsKeepLatest?.(opts) ?? Promise.resolve([]);
  }

  addChapter(flightId: string, chapter: unknown): Promise<unknown> {
    const real = this.real as {
      addChapter?: (flightId: string, chapter: unknown) => Promise<unknown>;
    };
    return real.addChapter?.(flightId, chapter) ?? Promise.resolve(null);
  }

  updateChapter(
    flightId: string,
    chapterId: string,
    patch: unknown,
  ): Promise<unknown> {
    const real = this.real as {
      updateChapter?: (
        flightId: string,
        chapterId: string,
        patch: unknown,
      ) => Promise<unknown>;
    };
    return (
      real.updateChapter?.(flightId, chapterId, patch) ?? Promise.resolve(null)
    );
  }

  removeChapter(flightId: string, chapterId: string): Promise<unknown> {
    const real = this.real as {
      removeChapter?: (flightId: string, chapterId: string) => Promise<unknown>;
    };
    return real.removeChapter?.(flightId, chapterId) ?? Promise.resolve(null);
  }
}

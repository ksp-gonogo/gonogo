import type {
  ConfigField,
  DataSource,
  DataSourceStatus,
} from "@ksp-gonogo/core";
import { PerfBudget, type PredictionSnapshot } from "@ksp-gonogo/core";
import { logger } from "@ksp-gonogo/logger";
import {
  buildFullHistoryStore,
  type ReplayFixture,
  resolveValueTopic,
  type TimelineStore,
} from "@ksp-gonogo/sitrep-client";
import {
  type FlightEndReason,
  getKeepCount,
  ListenerSet,
} from "@ksp-gonogo/sitrep-sdk";
import { getTopicFieldCatalog } from "../schema/topicFieldCatalog";
import type {
  ContractFinish,
  MissionMeta,
  MissionRecord,
  MissionStore,
} from "../storage/MissionStore";
import type {
  DataKeyMeta,
  FlightChapterRecord,
  FlightRecord,
  SeriesRange,
} from "../types";
import { withMissionPart } from "./buildMissionRecord";

/**
 * Full-history-store rebuilds are one-shot/user-triggered (panel expand),
 * never a steady-state loop: but `MissionHistorySource` is still a
 * registry-visible `DataSource`, and the rule that any new data source
 * must register a sample-rate/dispatch-rate PerfBudget is written to catch
 * exactly the failure mode a memoization bug here would cause: a cache-key
 * miss on every render turning "expand one graph panel" into "replay this
 * mission's entire fixture every frame". Threshold is generous (rebuilding
 * the same or a handful of different missions within a minute is normal
 * click-around use; dozens/sec is a real regression), this is a defensive
 * tripwire, not a steady-state capacity budget.
 */
const FULL_HISTORY_REBUILD_BUDGET = new PerfBudget({
  name: "MissionHistorySource full-history rebuilds/min",
  threshold: 20,
  windowMs: 60_000,
  unit: "rebuilds",
});

/**
 * The `"data"`/`BufferedDataSource` replacement for the flight-history
 * surface (`FlightsManager`, `FlightGraph`, `ChaptersEditor`, and the
 * flight-history peer RPCs): reads exclusively off `MissionStore`'s
 * "press record" recordings instead of always-on flat-key capture.
 *
 * Registered under a fresh id (`"missionHistory"`, see
 * `packages/app/src/dataSources/missionHistory.ts`) rather than reusing
 * `"data"`: `"data"`/`BufferedDataSource` are being deleted wholesale in a
 * later pass (P4c-b) and are untouched by this port.
 *
 * Per-mission `queryRange` reads are served by replaying that mission's
 * `ReplayFixture` through `buildFullHistoryStore` (unbounded retention,
 * unlike every live `TimelineStore`) and caching the resulting store by
 * mission id: `evictFullHistoryStore` lets a caller (the FlightGraph panel,
 * on collapse/unmount) drop the cache entry rather than holding a whole
 * mission's frame history in memory indefinitely.
 */
export class MissionHistorySource implements DataSource {
  readonly id = "missionHistory";
  readonly name = "Mission History";
  status: DataSourceStatus = "connected";

  private readonly flightListSubscribers = new ListenerSet();
  private readonly historyCache = new Map<string, Promise<TimelineStore>>();
  /**
   * The newest change under way for each mission. A change to a mission waits
   * for the ones before it, since the part write that makes the mission exist
   * is not awaited by the recorder that starts it.
   */
  private readonly changesInOrder = new Map<string, Promise<unknown>>();

  /**
   * Where the parts a recording hands in under its own mission id are stored,
   * once that is known: in the mission an earlier page stored for the same
   * flight, from that mission's next part on. A recording with no such mission
   * is stored under its own id, which is the `null` kept here.
   */
  private readonly continuations = new Map<
    string,
    { into: MissionMeta; firstPart: number } | null
  >();

  constructor(private readonly missionStore: MissionStore) {}

  /** Waits for the changes still being written, so a read sees every part handed in before it. */
  private async settled(): Promise<void> {
    if (this.changesInOrder.size === 0) return;
    await Promise.all([...this.changesInOrder.values()]);
  }

  /**
   * There is no live connection to open: this source only reads IndexedDB, so
   * its status is always "connected". Connecting is the app starting, which is
   * when keep latest prunes what earlier sessions left.
   */
  async connect(): Promise<void> {
    await this.pruneToKeepCount();
  }

  disconnect(): void {}

  schema(): DataKeyMeta[] {
    // The same vocabulary a live picker offers: a recording is read back with the keys it was recorded under.
    return getTopicFieldCatalog();
  }

  subscribe(_key: string, _cb: (value: unknown) => void): () => void {
    // No live values to push: Missions are finished recordings, read only
    // through queryRange. Matches BufferedDataSource's contract shape
    // without a live upstream: return a no-op unsubscribe.
    return () => {};
  }

  onStatusChange(_cb: (status: DataSourceStatus) => void): () => void {
    return () => {};
  }

  configSchema(): ConfigField[] {
    return [];
  }

  configure(_config: Record<string, unknown>): void {}

  getConfig(): Record<string, unknown> {
    return {};
  }

  async queryRange(
    key: string,
    fromUt: number,
    toUt: number,
    missionId?: string,
  ): Promise<SeriesRange> {
    if (!missionId) return { t: [], v: [] };
    // The same resolution a live read uses, so a recording is queried under the
    // keys a picker offers. A key naming nothing resolves to nothing, and the
    // empty range below is the honest answer to a subject that no longer exists.
    const topic = resolveValueTopic(key);
    if (!topic) return { t: [], v: [] };

    const store = await this.getFullHistoryStore(missionId);
    if (!store) return { t: [], v: [] };

    // A DERIVED topic has no buffered range of its own: `sampleRange` returns
    // `undefined` for one by construction. Calling it for every mapped key
    // landing on `spaceCenter.state.*` or `system.state.*` answers with an empty series,
    // which the graph renders as "No recorded samples": the same words it uses for a
    // recording that genuinely holds nothing. `sampleProcessorRange` replays the
    // processor's `compute` over its raw inputs' own buffered ranges instead,
    // the branch `useDataSeries` already takes for the live window.
    const points = store.isProcessorTopic(topic)
      ? store.sampleProcessorRange(topic, fromUt, toUt)
      : store.sampleRange(topic, fromUt, toUt);
    if (!points) return { t: [], v: [] };
    return {
      t: points.map((p) => p.validAt),
      v: points.map((p) => p.payload),
    };
  }

  async listFlights(): Promise<FlightRecord[]> {
    if (this.changesInOrder.size > 0) await this.settled();
    const missions = await this.missionStore.listMissions();
    return missions.map(missionMetaToFlightRecord);
  }

  /** The stored mission recording `flightId`, or null when none does, as for a flight recorded before missions kept the id. */
  async findMissionForFlight(flightId: string): Promise<MissionMeta | null> {
    await this.settled();
    const missions = await this.missionStore.listMissions();
    return missions.find((m) => m.flightId === flightId) ?? null;
  }

  async getFlight(id: string): Promise<FlightRecord | null> {
    const meta = await this.missionStore.getMissionMeta(id);
    return meta ? missionMetaToFlightRecord(meta) : null;
  }

  /**
   * Persists a finished recording and fires `onFlightListChange`, the only
   * correct way to save a new mission. A caller that instead writes straight
   * to its own `MissionStore` instance (bypassing this method) still lands
   * the row in IndexedDB, but `PeerHostService.attachFlightListChangeBroadcaster`
   * only forwards this source's `onFlightListChange`, so connected stations
   * never learn a new recording exists until some unrelated mutation fires
   * the listener (or they reconnect). See `RecordingControls.stopRecording`.
   */
  async saveMission(record: MissionRecord): Promise<void> {
    await this.missionStore.saveMission(record);
    this.flightListSubscribers.fire();
    await this.pruneToKeepCount(record.meta.id);
  }

  /**
   * Stores one part of a recording that is saved in several, with the
   * mission's meta as it stands once the part is counted, and fires
   * `onFlightListChange`. `part` counts from 0. A mission is listed from its
   * first stored part on, and reads back as one recording.
   */
  async saveContractFinish(finish: ContractFinish): Promise<void> {
    await this.missionStore.saveContractFinish(finish);
    this.flightListSubscribers.fire();
  }

  listContractFinishes(): Promise<ContractFinish[]> {
    return this.missionStore.listContractFinishes();
  }

  async saveMissionPart(
    meta: MissionMeta,
    part: number,
    fixture: ReplayFixture,
  ): Promise<void> {
    let storedId = meta.id;
    await this.inOrder(meta.id, async () => {
      const continued = await this.continuationOf(meta);
      if (continued) {
        storedId = continued.into.id;
        await this.missionStore.saveMissionPart(
          withMissionPart(continued.into, meta),
          continued.firstPart + part,
          fixture,
        );
        return;
      }
      await this.missionStore.saveMissionPart(meta, part, fixture);
    });
    // A graph open on this mission holds a store built from fewer parts.
    this.historyCache.delete(storedId);
    this.flightListSubscribers.fire();
    await this.pruneToKeepCount(storedId);
  }

  /**
   * The stored mission a recording's parts carry on, decided when its first part
   * arrives: a page opened mid-flight records the flight again under an id of
   * its own, and the history lists a flight once.
   */
  private async continuationOf(
    meta: MissionMeta,
  ): Promise<{ into: MissionMeta; firstPart: number } | null> {
    if (this.continuations.has(meta.id)) {
      return this.continuations.get(meta.id) ?? null;
    }
    const earlier =
      meta.flightId === undefined
        ? undefined
        : (await this.missionStore.listMissions()).find(
            (m) => m.flightId === meta.flightId && m.id !== meta.id,
          );
    const continued = earlier
      ? { into: earlier, firstPart: earlier.partCount ?? 1 }
      : null;
    this.continuations.set(meta.id, continued);
    return continued;
  }

  /**
   * Applies keep latest, when it is on, to the missions stored now. The one
   * just stored is still being recorded, so it is never the one removed, and a
   * failure here is the prune's own: the write it follows has already landed.
   */
  private async pruneToKeepCount(keepId?: string): Promise<void> {
    const keepCount = getKeepCount();
    if (keepCount <= 0) return;
    try {
      await this.pruneFlightsKeepLatest({ keepCount, keepId });
    } catch (err) {
      logger.warn("[MissionHistorySource] keep latest could not prune", {
        err: String(err),
      });
    }
  }

  async exportFlight(id: string): Promise<ReplayFixture> {
    const loaded = await this.missionStore.getMissionFixture(id);
    return loaded?.fixture ?? { frames: [] };
  }

  /** Keeps the prediction that was on screen when the flight launched, to be drawn as the spread beside its replay. */
  async saveFlightPrediction(
    id: string,
    prediction: PredictionSnapshot,
  ): Promise<void> {
    await this.missionStore.saveMissionPrediction(id, prediction);
  }

  /** The prediction kept with a flight, or `null` when it launched with none. */
  async getFlightPrediction(id: string): Promise<PredictionSnapshot | null> {
    return this.missionStore.getMissionPrediction(id);
  }

  async deleteFlight(id: string): Promise<void> {
    await this.missionStore.deleteMission(id);
    this.historyCache.delete(id);
    this.flightListSubscribers.fire();
  }

  async clearAllFlights(): Promise<void> {
    await this.missionStore.clearAllMissions();
    this.historyCache.clear();
    this.flightListSubscribers.fire();
  }

  async setFlightStarred(id: string, starred: boolean): Promise<void> {
    const meta = await this.missionStore.getMissionMeta(id);
    if (!meta || Boolean(meta.starred) === starred) return;
    await this.missionStore.updateMissionMeta(id, { starred });
    this.flightListSubscribers.fire();
  }

  /**
   * Records why a stored mission's flight ended, for a flight whose recording
   * stopped before the end was announced (the operator left the flight scene
   * and the vessel was recovered later). Does nothing when the mission is gone
   * or already holds a reason.
   */
  async setFlightEndReason(
    id: string,
    endReason: FlightEndReason,
    joinedVesselName?: string,
    joinedVesselId?: string,
  ): Promise<void> {
    await this.inOrder(id, async () => {
      const stored = this.continuations.get(id)?.into.id ?? id;
      const meta = await this.missionStore.getMissionMeta(stored);
      if (!meta) {
        logger.warn(
          "[MissionHistorySource] end reason for a mission not stored",
          { id },
        );
        return;
      }
      if (meta.endReason !== undefined) return;
      await this.missionStore.updateMissionMeta(stored, {
        endReason,
        ...(joinedVesselId === undefined ? {} : { joinedVesselId }),
        ...(joinedVesselName === undefined ? {} : { joinedVesselName }),
      });
      this.flightListSubscribers.fire();
    });
  }

  private inOrder<T>(id: string, change: () => Promise<T>): Promise<T> {
    const before = this.changesInOrder.get(id);
    const done = before ? before.then(change, change) : change();
    const tail = done.catch(() => {});
    this.changesInOrder.set(id, tail);
    void tail.then(() => {
      if (this.changesInOrder.get(id) === tail) this.changesInOrder.delete(id);
    });
    return done;
  }

  /**
   * Takes the end off a stored mission whose flight is flying again, which is
   * what a craft coming off a dock does to the flight that ended when it
   * docked.
   */
  async reopenFlight(id: string): Promise<void> {
    await this.missionStore.updateMissionMeta(
      this.continuations.get(id)?.into.id ?? id,
      {
        endReason: undefined,
        joinedVesselId: undefined,
        joinedVesselName: undefined,
      },
    );
    this.flightListSubscribers.fire();
  }

  async addChapter(
    missionId: string,
    chapter: Omit<FlightChapterRecord, "id"> & { id?: string },
  ): Promise<FlightRecord | null> {
    const meta = await this.missionStore.getMissionMeta(missionId);
    if (!meta) return null;
    const id =
      chapter.id ??
      (typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `ch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    const next: FlightChapterRecord = {
      id,
      label: chapter.label,
      startMs: chapter.startMs,
      endMs: chapter.endMs,
    };
    const chapters = [...(meta.chapters ?? []), next];
    await this.missionStore.updateMissionMeta(missionId, { chapters });
    this.flightListSubscribers.fire();
    return missionMetaToFlightRecord({ ...meta, chapters });
  }

  async updateChapter(
    missionId: string,
    chapterId: string,
    patch: Partial<Omit<FlightChapterRecord, "id">>,
  ): Promise<FlightRecord | null> {
    const meta = await this.missionStore.getMissionMeta(missionId);
    if (!meta) return null;
    const chapters = (meta.chapters ?? []).map((c) =>
      c.id === chapterId ? { ...c, ...patch } : c,
    );
    await this.missionStore.updateMissionMeta(missionId, { chapters });
    this.flightListSubscribers.fire();
    return missionMetaToFlightRecord({ ...meta, chapters });
  }

  async removeChapter(
    missionId: string,
    chapterId: string,
  ): Promise<FlightRecord | null> {
    const meta = await this.missionStore.getMissionMeta(missionId);
    if (!meta) return null;
    const chapters = (meta.chapters ?? []).filter((c) => c.id !== chapterId);
    await this.missionStore.updateMissionMeta(missionId, { chapters });
    this.flightListSubscribers.fire();
    return missionMetaToFlightRecord({ ...meta, chapters });
  }

  async pruneFlightsKeepLatest(opts: {
    keepCount: number;
    keepId?: string;
  }): Promise<string[]> {
    const removed = await this.missionStore.pruneMissionsKeepLatest(opts);
    for (const id of removed) this.historyCache.delete(id);
    if (removed.length > 0) this.flightListSubscribers.fire();
    return removed;
  }

  onFlightListChange(cb: () => void): () => void {
    return this.flightListSubscribers.add(cb);
  }

  /**
   * Drops one mission's cached full-history store (or all of them when
   * called with no id): called by `FlightGraph` on panel collapse/unmount
   * so a long FlightsManager session graphing many missions doesn't hold
   * every one's entire frame history in memory forever.
   */
  evictFullHistoryStore(missionId?: string): void {
    if (missionId) this.historyCache.delete(missionId);
    else this.historyCache.clear();
  }

  private async getFullHistoryStore(
    missionId: string,
  ): Promise<TimelineStore | undefined> {
    const cached = this.historyCache.get(missionId);
    if (cached) return cached;

    const built = (async () => {
      const loaded = await this.missionStore.getMissionFixture(missionId);
      if (!loaded) throw new Error(`mission fixture not found: ${missionId}`);
      FULL_HISTORY_REBUILD_BUDGET.record();
      return buildFullHistoryStore(loaded.fixture);
    })();
    this.historyCache.set(missionId, built);
    try {
      return await built;
    } catch {
      this.historyCache.delete(missionId);
      return undefined;
    }
  }
}

function missionMetaToFlightRecord(meta: MissionMeta): FlightRecord {
  const elapsedMs = Math.max(0, (meta.lastFrameUt - meta.firstFrameUt) * 1000);
  return {
    id: meta.id,
    vesselName: meta.vesselName,
    launchName: meta.launchName,
    launchedAt: meta.launchedAt,
    lastSampleAt: meta.launchedAt + elapsedMs,
    // Missions have no live revert-detection concept (a mission only exists
    // once recording has finished), this field is unused by
    // MissionHistorySource; kept populated (elapsed UT seconds) only for
    // FlightRecord shape compatibility with existing consumers.
    lastMissionTime: meta.lastFrameUt - meta.firstFrameUt,
    sampleCount: meta.frameCount,
    starred: meta.starred,
    chapters: meta.chapters,
    // No Mission/stream equivalent captured yet: see the port plan's risk
    // flag on `outcome`. `crash.lastCrash` has a stream topic today but is a
    // single global "last notable crash" event slot, not mission-scoped or
    // queryRange-able, and there is no stream equivalent at all yet for
    // `recovery.lastSummary`. Wiring outcome capture into StreamRecorder (or
    // MissionMeta) is a real, separate follow-up, not silently dropped.
    outcome: undefined,
    endReason: meta.endReason,
    evaKerbals: meta.evaKerbals,
    joinedVesselId: meta.joinedVesselId,
    joinedVesselName: meta.joinedVesselName,
    tags: meta.tags,
    firstFrameUt: meta.firstFrameUt,
    lastFrameUt: meta.lastFrameUt,
    firstValidUt: meta.firstValidUt,
    lastValidUt: meta.lastValidUt,
  };
}

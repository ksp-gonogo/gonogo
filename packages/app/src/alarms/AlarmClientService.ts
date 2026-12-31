import { holdActiveTopicRead } from "@ksp-gonogo/sitrep-client";
import type { PeerClientService } from "../peer/PeerClientService";
import type {
  AlarmFireAction,
  AlarmRequestedBy,
  AlarmSnapshot,
  AlarmTrigger,
} from "./types";
import { DEFAULT_WARP_SAFETY_MARGIN_SECONDS } from "./types";
import { WarpObserver } from "./WarpObserver";

/**
 * Station-side mirror of AlarmHostService. Receives snapshots from the
 * host; exposes the same read+CRUD surface the host does so widgets can
 * use the same API on either screen.
 */

export const EMPTY_SNAPSHOT: AlarmSnapshot = {
  alarms: [],
  ut: null,
  warp: { index: 0, rate: 1, mode: "UNKNOWN" },
  unscheduledWarp: null,
  warpTo: null,
  warpSafetyMarginSeconds: DEFAULT_WARP_SAFETY_MARGIN_SECONDS,
};

/** How often a screen watching its own warp reads it, as often as the host does. */
const OWN_WARP_TICK_MS = 1_000;

const warpKey = ({ warp, unscheduledWarp }: AlarmSnapshot): string =>
  `${warp.index} ${warp.rate} ${warp.mode} ${unscheduledWarp?.index ?? "-"}`;

type Listener = (snap: AlarmSnapshot) => void;
type FireListener = (fire: { id: string; name: string; ut: number }) => void;

export class AlarmClientService {
  private current: AlarmSnapshot = EMPTY_SNAPSHOT;
  private fromHost: AlarmSnapshot = EMPTY_SNAPSHOT;
  /** Set while this screen judges its own warp, in place of the host's verdict. */
  private ownWarp: WarpObserver | null = null;
  private snapshotListeners = new Set<Listener>();
  private fireListeners = new Set<FireListener>();
  private client: PeerClientService;

  constructor(client: PeerClientService) {
    this.client = client;
    this.client.onAlarmSnapshot((snap) => {
      this.fromHost = snap;
      this.publish();
    });
    this.client.onAlarmFired((fire) => {
      for (const cb of this.fireListeners) cb(fire);
    });
  }

  /**
   * Judge unscheduled warp from this screen's own telemetry and presses, for a
   * pilot: the host's verdict is about what mission control asked for, as seen
   * one signal delay late, and says nothing about what this seat did. Returns
   * the function that stops it.
   */
  watchOwnWarp({
    nowMs = () => Date.now(),
  }: {
    nowMs?: () => number;
  } = {}): () => void {
    const observer = new WarpObserver(
      {
        getAlarms: () => this.fromHost.alarms,
        getObservedUT: () => this.fromHost.ut,
        isWarpToActive: () => this.fromHost.warpTo !== null,
      },
      nowMs,
    );
    this.ownWarp = observer;
    const release = holdActiveTopicRead("time.warp");
    const tick = setInterval(() => {
      const before = warpKey(this.current);
      observer.observeWarp();
      observer.detectUnscheduled();
      this.publish(before);
    }, OWN_WARP_TICK_MS);
    this.publish();
    return () => {
      clearInterval(tick);
      release();
      this.ownWarp = null;
      this.publish();
    };
  }

  /** Hand the listeners a new snapshot, or nothing when `unchanged` still describes it. */
  private publish(unchanged?: string): void {
    const own = this.ownWarp;
    const unscheduled = own?.getUnscheduled();
    const next = own
      ? {
          ...this.fromHost,
          warp: own.getWarp(),
          unscheduledWarp: unscheduled ? { ...unscheduled } : null,
        }
      : this.fromHost;
    if (unchanged !== undefined && warpKey(next) === unchanged) return;
    this.current = next;
    for (const cb of this.snapshotListeners) cb(next);
  }

  snapshot(): AlarmSnapshot {
    return this.current;
  }

  subscribe(cb: Listener): () => void {
    this.snapshotListeners.add(cb);
    return () => this.snapshotListeners.delete(cb);
  }

  onFire(cb: FireListener): () => void {
    this.fireListeners.add(cb);
    return () => this.fireListeners.delete(cb);
  }

  addAlarm(input: {
    name: string;
    notes?: string;
    trigger: AlarmTrigger;
    requestedBy?: AlarmRequestedBy;
    eventKey?: string;
    onFire?: AlarmFireAction[];
  }): void {
    this.client.sendAlarmAdd(input);
  }

  updateAlarm(
    id: string,
    patch: {
      name?: string;
      notes?: string;
      trigger?: AlarmTrigger;
      onFire?: AlarmFireAction[];
    },
  ): void {
    this.client.sendAlarmUpdate(id, patch);
  }

  deleteAlarm(id: string): void {
    this.client.sendAlarmDelete(id);
  }

  acknowledgeAlarm(id: string): void {
    this.client.sendAlarmAcknowledge(id);
  }

  acknowledgeUnscheduledWarp(): void {
    if (!this.ownWarp) {
      this.client.sendAlarmAckUnscheduledWarp();
      return;
    }
    if (this.ownWarp.acknowledgeUnscheduled()) this.publish();
  }

  registerStationWarpIntent(index: number): void {
    this.client.sendAlarmWarpIntent(index);
  }

  /** Tells the host this screen's own warp press was deliberate, at the rate the host last reported. */
  announceWarpIntent(): void {
    this.ownWarp?.registerIntent();
    this.client.sendAlarmWarpIntent(this.current.warp.index);
  }

  acknowledgeAlarmsCancelled(): void {
    this.client.sendAlarmControl("acknowledge-cancelled");
  }

  beginWarpTo(): void {
    this.client.sendAlarmControl("warp-to-begin");
  }

  beginWarpToFirstSignal(): void {
    this.client.sendAlarmControl("warp-to-first-signal");
  }

  cancelWarpTo(): void {
    this.client.sendAlarmControl("warp-to-cancel");
  }

  setWarpSafetyMargin(seconds: number): void {
    this.client.sendAlarmControl("warp-margin", seconds);
  }
}

import {
  applyPlanningInput,
  followPlanning,
  getPlanningShared,
  hostPlanning,
  type PlanningInput,
  type PlanningShared,
  startPlanningRunner,
  subscribePlanningShared,
  takePlanningShared,
  usePlanningActive,
} from "@ksp-gonogo/core";
import { useTelemetryClientOptional } from "@ksp-gonogo/sitrep-client";
import { type ModeSourceOutput, Staleness } from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useSyncExternalStore } from "react";
import type { ConnStatus } from "../peer/PeerClientService";
import { PlanningPredicting } from "../telemetry/PlanningPredictionFeeder";

/** The part of the peer host the planning run is sent and asked through. */
interface PlanningRelay {
  setPlanningShare(share: PlanningShared | null): void;
  onPlanningInput(
    cb: (peerId: string, input: PlanningInput) => void,
  ): () => void;
  getPlanners(): { id: string; name: string }[];
  onPlannersChange(cb: () => void): () => void;
}

/**
 * `next` with every field that says the same as in `before` given as
 * `before`'s, so the share sends a station only the fields that changed. A
 * prediction that settles publishes its result again, built afresh to the same
 * content.
 */
export function unchangedKept(
  before: ModeSourceOutput | undefined,
  next: ModeSourceOutput | undefined,
): ModeSourceOutput | undefined {
  if (!before || !next) return next;
  const was = new Map<string, unknown>(Object.entries(before));
  const kept: Record<string, unknown> = {};
  let same = was.size === Object.keys(next).length;
  for (const [key, value] of Object.entries(next)) {
    const held = was.get(key);
    if (held !== undefined && saysTheSame(held, value)) kept[key] = held;
    else {
      kept[key] = value;
      same = false;
    }
  }
  return same ? before : { ...next, ...kept };
}

/* Whether two values of a result hold the same content, read in place: a result is megabytes written out, and one that settles is published again to the same content. Values that differ only in the order of their keys, or in a key that holds `undefined`, say the same. */
function saysTheSame(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b)
    return Number.isNaN(a) && Number.isNaN(b);
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1)
      if (!saysTheSame(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const one = a as Record<string, unknown>;
  const other = b as Record<string, unknown>;
  if (one.byteLength !== undefined || other.byteLength !== undefined)
    return sameBytes(a, b);
  const keys = Object.keys(one);
  let stated = 0;
  for (let i = 0; i < keys.length; i += 1) {
    const value = one[keys[i]];
    if (value === undefined) continue;
    stated += 1;
    if (!saysTheSame(value, other[keys[i]])) return false;
  }
  const others = Object.keys(other);
  if (others.length === stated) return true;
  for (let i = 0; i < others.length; i += 1)
    if (other[others[i]] !== undefined) stated -= 1;
  return stated === 0;
}

function sameBytes(a: object, b: object): boolean {
  if (
    !ArrayBuffer.isView(a) ||
    !ArrayBuffer.isView(b) ||
    Object.getPrototypeOf(a) !== Object.getPrototypeOf(b) ||
    a.byteLength !== b.byteLength
  )
    return false;
  const one = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const other = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < one.length; i += 1) if (one[i] !== other[i]) return false;
  return true;
}

/**
 * Flies planning's prediction on this screen for every screen, its own
 * included, while any of them plans, and sends each station the run as it
 * forms, with what the planning source shows of it, so a station that starts
 * planning by itself already holds it. A change a station asks of the plan's
 * steps, its start or the run the tiles read is made here, and every screen is
 * sent the run flown for it. Renders nothing. Mount it once, inside the
 * telemetry provider of the screen that hosts the mesh.
 */
export function PlanningHost({ host }: { host: PlanningRelay }) {
  const here = usePlanningActive();
  const elsewhere = useSyncExternalStore(
    (cb) => host.onPlannersChange(cb),
    () => host.getPlanners().some((p) => p.id !== "host"),
  );
  useEffect(() => {
    const unhost = hostPlanning();
    /* A result published again to the same content keeps the fields it had, so a station is sent only what changed of it. */
    let standing: ModeSourceOutput | undefined;
    const send = () => {
      const share = getPlanningShared();
      standing = unchangedKept(standing, share.output);
      host.setPlanningShare({ ...share, output: standing });
    };
    send();
    const stopSending = subscribePlanningShared(send);
    const stopAsking = host.onPlanningInput((_peer, input) =>
      applyPlanningInput(input),
    );
    return () => {
      stopAsking();
      stopSending();
      unhost();
      host.setPlanningShare(null);
    };
  }, [host]);
  return here || elsewhere ? <PlanningFlier /> : null;
}

function PlanningFlier() {
  const client = useTelemetryClientOptional();
  useEffect(() => {
    if (!client) return;
    return startPlanningRunner({
      watch: (topic, onValue) =>
        client.subscribeFrames(topic, (payload, meta) =>
          onValue(
            payload,
            meta?.validAt,
            (meta?.staleness ?? Staleness.Fresh) === Staleness.Fresh,
          ),
        ),
    });
  }, [client]);
  return <PlanningPredicting />;
}

/** The part of a joined screen's link to the host that planning goes through. */
interface PlanningLink {
  sendPlanningInput(input: PlanningInput): void;
  getPlanningShare(): PlanningShared | undefined;
  onPlanningShare(cb: (share: PlanningShared | undefined) => void): () => void;
  onConnectionStatus(cb: (status: ConnStatus) => void): () => void;
}

/**
 * Has this screen show the planning run the host flies, and send the host each
 * change asked here of it, through `link`. While the link is down the screen
 * shows no prediction, and the run comes back whole with the link. Returns the
 * function that stops it.
 */
export function followHostPlanning(link: PlanningLink): () => void {
  const send = (input: PlanningInput) => link.sendPlanningInput(input);
  let unfollow = followPlanning(send);
  takePlanningShared(link.getPlanningShare());
  const stopShares = link.onPlanningShare(takePlanningShared);
  let connected = false;
  const stopStatus = link.onConnectionStatus((status) => {
    const now = status === "connected";
    /* A new link asks the host again for what this screen last asked of the plan. */
    if (now && !connected) unfollow = followPlanning(send);
    connected = now;
  });
  return () => {
    stopStatus();
    stopShares();
    unfollow();
  };
}

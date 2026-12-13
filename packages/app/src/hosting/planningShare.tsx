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
function unchangedKept(
  before: ModeSourceOutput | undefined,
  next: ModeSourceOutput | undefined,
): ModeSourceOutput | undefined {
  if (!before || !next) return next;
  const was = new Map<string, unknown>(Object.entries(before));
  const kept: Record<string, unknown> = {};
  let same = was.size === Object.keys(next).length;
  for (const [key, value] of Object.entries(next)) {
    const held = was.get(key);
    if (
      held === value ||
      (held !== undefined && JSON.stringify(held) === JSON.stringify(value))
    )
      kept[key] = held;
    else {
      kept[key] = value;
      same = false;
    }
  }
  return same ? before : { ...next, ...kept };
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

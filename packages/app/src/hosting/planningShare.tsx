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
import { Staleness } from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useRef, useSyncExternalStore } from "react";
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
 * Flies planning's prediction on this screen for every screen, its own
 * included, while any of them plans, and sends each station the run as it
 * forms. A change a station asks of the plan's steps, its start or the run
 * the tiles read is made here, and every screen is sent the run flown for
 * it. Renders nothing. Mount it once, inside the telemetry provider of the
 * screen that hosts the mesh.
 */
export function PlanningHost({ host }: { host: PlanningRelay }) {
  const here = usePlanningActive();
  const elsewhere = useSyncExternalStore(
    (cb) => host.onPlannersChange(cb),
    () => host.getPlanners().some((p) => p.id !== "host"),
  );
  const elsewhereNow = useRef(elsewhere);
  const sendNow = useRef<() => void>(undefined);
  useEffect(() => {
    const unhost = hostPlanning();
    /*
     * A station planning with the whole dashboard shows the mode layer this
     * screen relays, so the source's output goes only while a station plans
     * by itself.
     */
    const send = () => {
      const share = getPlanningShared();
      host.setPlanningShare(
        elsewhereNow.current ? share : { ...share, output: undefined },
      );
    };
    sendNow.current = send;
    send();
    const stopSending = subscribePlanningShared(send);
    const stopAsking = host.onPlanningInput((_peer, input) =>
      applyPlanningInput(input),
    );
    return () => {
      sendNow.current = undefined;
      stopAsking();
      stopSending();
      unhost();
      host.setPlanningShare(null);
    };
  }, [host]);
  useEffect(() => {
    elsewhereNow.current = elsewhere;
    sendNow.current?.();
  }, [elsewhere]);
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

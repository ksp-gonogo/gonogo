import { getPathSource, startLiveRun } from "@ksp-gonogo/core";
import { createPredictionClient } from "@ksp-gonogo/prediction";
import { useTelemetryClientOptional } from "@ksp-gonogo/sitrep-client";
import { Staleness } from "@ksp-gonogo/sitrep-sdk";
import { useEffect } from "react";
import { peerHostService } from "../peer/PeerHostService";
import { publishLiveRun } from "./liveRunBus";
import { useGameTerrainSource } from "./PlanningPredictionFeeder";

/**
 * Flies the live run while something reads it, in a worker of its own, so the
 * modelled flight and orbit figures of the active craft come from a simulation
 * of it. A reading on this screen that takes a modelled value reads it, and so
 * does every station attached to this screen. Renders nothing. Mount it inside
 * the telemetry provider.
 */
export function LiveRunFeeder() {
  const client = useTelemetryClientOptional();
  const terrain = useGameTerrainSource();
  useEffect(() => {
    // A browser without workers shows the readings and no modelled figures.
    if (!client || typeof Worker === "undefined") return;
    const predictions = createPredictionClient(
      new Worker(new URL("./predictionWorker.ts", import.meta.url), {
        type: "module",
      }),
    );
    const stop = startLiveRun({
      watch: (topic, onValue) =>
        client.subscribeFrames(topic, (payload, meta) =>
          onValue(
            payload,
            meta?.validAt,
            (meta?.staleness ?? Staleness.Fresh) === Staleness.Fresh,
          ),
        ),
      client: predictions,
      paths: getPathSource,
      terrain: () => terrain,
      onRun: publishLiveRun,
      /* The run is sent on to every station attached to this screen, and each of them reads it. */
      readElsewhere: () => peerHostService.getConnectedPeerIds().length > 0,
      watchReadElsewhere: (onChange) =>
        peerHostService.onPeerConnect(() => onChange()),
    });
    return () => {
      stop();
      predictions.dispose();
    };
  }, [client, terrain]);
  return null;
}

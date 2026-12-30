import {
  createContactSweeper,
  getPathSource,
  startLiveRun,
} from "@ksp-gonogo/core";
import { logger } from "@ksp-gonogo/logger";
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
    /* A worker flies one prediction and drops it for a newer one, so the spans a chart asks for at warp have a worker of their own and never take the live run's flight. */
    const spans = createPredictionClient(
      new Worker(new URL("./predictionWorker.ts", import.meta.url), {
        type: "module",
      }),
    );
    /* The delay along the route home asks the comms model of every link at every sample, so it is worked out in a worker too. */
    const delays = createContactSweeper(
      new Worker(new URL("./contactWorker.ts", import.meta.url), {
        type: "module",
      }),
      (message) =>
        logger.warn("The live run's delay could not be worked out", {
          message,
        }),
    );
    const stop = startLiveRun({
      watch: (topic, onValue) =>
        client.subscribeFrames(topic, (payload, meta) =>
          onValue(
            payload,
            meta?.validAt,
            (meta?.staleness ?? Staleness.Fresh) === Staleness.Fresh,
            meta?.deliveredAt,
          ),
        ),
      onNewTimeline: (listener) => client.onTimelineChange(listener),
      client: predictions,
      spanClient: spans,
      delays,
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
      spans.dispose();
      delays.dispose();
    };
  }, [client, terrain]);
  return null;
}

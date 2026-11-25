import { getPathSource, startLiveRun } from "@ksp-gonogo/core";
import { createPredictionClient } from "@ksp-gonogo/prediction";
import { useTelemetryClientOptional } from "@ksp-gonogo/sitrep-client";
import { Staleness } from "@ksp-gonogo/sitrep-sdk";
import { useEffect } from "react";
import { publishLiveRun } from "./liveRunBus";
import { useGameTerrainSource } from "./PlanningPredictionFeeder";

/**
 * Flies the live run for the whole life of the screen, in a worker of its
 * own, so the modelled flight and orbit figures of the active craft come from
 * a simulation of it. Renders nothing. Mount it inside the telemetry provider.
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
    });
    return () => {
      stop();
      predictions.dispose();
    };
  }, [client, terrain]);
  return null;
}

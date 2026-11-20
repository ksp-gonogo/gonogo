import { setPredictionClient, useDesignActive } from "@ksp-gonogo/core";
import { logger } from "@ksp-gonogo/logger";
import { createPredictionClient } from "@ksp-gonogo/prediction";
import { useEffect } from "react";
import { useDesignCentreOnLandings } from "./useDesignCentreOnLandings";

const warn = (message: string, context: Record<string, unknown>) =>
  logger.warn(message, context);

function Predicting() {
  useDesignCentreOnLandings();
  useEffect(() => {
    // A browser without workers still shows the craft; it predicts nothing.
    if (typeof Worker === "undefined") return;
    const client = createPredictionClient(
      new Worker(new URL("./predictionWorker.ts", import.meta.url), {
        type: "module",
      }),
    );
    setPredictionClient(client, warn);
    return () => {
      setPredictionClient(undefined);
      client.dispose();
    };
  }, []);
  return null;
}

/**
 * Gives design mode's source the worker its predictions fly in, for as long
 * as design mode is on at mission control. Renders nothing. Mount it inside
 * the telemetry provider.
 */
export function DesignPredictionFeeder() {
  return useDesignActive() ? <Predicting /> : null;
}

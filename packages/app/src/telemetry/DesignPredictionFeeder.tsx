import {
  setPredictionClient,
  useDesignActive,
  useDesignPrediction,
} from "@ksp-gonogo/core";
import { logger } from "@ksp-gonogo/logger";
import { createPredictionClient } from "@ksp-gonogo/prediction";
import { useEffect } from "react";

const warn = (message: string, context: Record<string, unknown>) =>
  logger.warn(message, context);

function Predicting() {
  useEffect(() => {
    // A browser without workers still shows the craft; it predicts nothing.
    if (typeof Worker === "undefined") return;
    const client = createPredictionClient(
      new Worker(new URL("./predictionWorker.ts", import.meta.url), {
        type: "module",
      }),
    );
    setPredictionClient(client);
    return () => {
      setPredictionClient(undefined);
      client.dispose();
    };
  }, []);
  useDesignPrediction(warn);
  return null;
}

/**
 * Keeps design mode's prediction of the editor's craft running, in a worker,
 * for as long as design mode is on. Renders nothing. Mount it inside the
 * telemetry provider.
 */
export function DesignPredictionFeeder() {
  return useDesignActive() ? <Predicting /> : null;
}

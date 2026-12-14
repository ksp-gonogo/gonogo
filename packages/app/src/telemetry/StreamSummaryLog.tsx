import { logger } from "@ksp-gonogo/logger";
import {
  useTelemetryClientOptional,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-client";
import { useEffect } from "react";
import { noteMessage } from "../logs/recentMessages";
import { startStreamSummary } from "./streamSummary";
import { startWarpDropLog } from "./warpDrop";

/**
 * Writes what the game's stream delivered to this screen every ten seconds,
 * with the numbers of the view clock it feeds, and notes each message as it
 * arrives so a held page thread can be logged with the messages it was
 * handling. Renders nothing.
 */
export function StreamSummaryLog() {
  const client = useTelemetryClientOptional();
  const store = useTelemetryStoreOptional();
  useEffect(() => {
    if (!client || !store) return;
    const log = logger.tag("sitrep");
    const stopSummary = startStreamSummary(client, store.clock, log);
    const stopWarp = startWarpDropLog(client, store.clock, log);
    const stopNoting = client.onRawMessage((message) => noteMessage(message));
    return () => {
      stopNoting();
      stopSummary();
      stopWarp();
    };
  }, [client, store]);
  return null;
}

import { useTelemetryClientOptional } from "@ksp-gonogo/sitrep-client";
import type { FlightTagSource } from "@ksp-gonogo/sitrep-sdk";
import { useEffect } from "react";

/**
 * Reads the Topic a flight tag source names and reports whether the tag
 * applies, now and each time the Topic changes. Draws nothing. Mounted by the
 * auto-recorder, one for each registered source.
 */
export function FlightTagWatch({
  source,
  onApplies,
}: {
  source: FlightTagSource;
  onApplies: (source: FlightTagSource, applies: boolean) => void;
}) {
  const client = useTelemetryClientOptional();
  useEffect(() => {
    if (!client) return;
    const release = client.subscribeFrames(source.topic, (payload) => {
      onApplies(source, payload != null && source.applies(payload));
    });
    return () => {
      release();
      onApplies(source, false);
    };
  }, [client, source, onApplies]);
  return null;
}

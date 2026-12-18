import { useStream } from "@ksp-gonogo/sitrep-client";

/** A config form that prints a live reading, to show what telemetry a config modal can see. */
export function LiveAltitudeConfig() {
  const reading = useStream<number>("v.alt");
  return (
    <output>
      {reading.state === "observed" || reading.state === "held"
        ? reading.value
        : "no telemetry"}
    </output>
  );
}

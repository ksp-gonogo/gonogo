import { useTelemetry } from "@ksp-gonogo/core";
import { useGameStatus } from "@ksp-gonogo/sitrep-client";

/**
 * Whether the active craft's link report has been heard and is held only
 * because the game is loading a scene now, as it does on a switch to a craft
 * out of physics range. No signal is awaited then: the craft has reported, and
 * its last report stands until the load ends.
 *
 * After a quickload the readings from before it can stand on past the end of
 * the load. Those are not this: the loaded game has yet to report.
 */
export function useLinkHeldByLoad(): boolean {
  const link = useTelemetry("comms.link");
  const loading = useGameStatus().state === "loading";
  return loading && link.state === "held" && link.grade === "loading";
}

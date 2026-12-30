import { useGameStatus } from "@ksp-gonogo/sitrep-client";
import { heldBySilence } from "@ksp-gonogo/sitrep-sdk";
import { useTelemetry } from "./useTelemetry";

/**
 * Whether the command centre this screen stands at has no route to the active
 * craft, as that centre's own `commandCentre.activeVesselDelay` says. Such a
 * centre is sent none of the craft's channels, so its first report never
 * comes.
 */
export function readNoRoute<V extends { noRoute?: boolean }>(
  delays: { state: string; value?: V } | undefined,
): boolean {
  if (delays === undefined) return false;
  if (delays.state !== "observed" && delays.state !== "held") return false;
  return delays.value?.noRoute === true;
}

/** See {@link readNoRoute}. */
export function useNoRouteToCraft(): boolean {
  return readNoRoute(useTelemetry("commandCentre.activeVesselDelay"));
}

/**
 * Whether a `comms.link` reading is the vessel's first report still crossing
 * the distance to the command centre: nothing has arrived, the game clock
 * jumped past the last report and the next has not had time to cross, or a
 * loaded game has yet to report. A link that arrived saying it has nothing is an
 * answer and is not awaited, and neither is a hold with another stated cause
 * (a blackout, a dropped connection, a recorded replay). Nor is a craft whose
 * reports stopped while the game ran on: it has been heard, so its last report
 * stands.
 *
 * The grade `"loading"` covers both a scene being loaded now and readings from
 * before a quickload that outlast it. With `sceneLoading` true it is the first:
 * the craft has been heard, as on a switch to one out of physics range, so its
 * last report stands and nothing is awaited until the load ends.
 */
export function isAwaitingFirstSignal(
  link: { state: string; grade?: string },
  sceneLoading = false,
): boolean {
  if (link.state === "pending") return true;
  if (link.state !== "held" || heldBySilence(link)) return false;
  return link.grade === "held" || (link.grade === "loading" && !sceneLoading);
}

/**
 * Whether the vessel's link report has not yet reached this command centre.
 * Everything that draws the awaiting notice decides when with this and nothing
 * else, so the header, the strip and the widgets always agree.
 */
export function useAwaitingFirstSignal(): boolean {
  const sceneLoading = useGameStatus().state === "loading";
  const awaiting = isAwaitingFirstSignal(
    useTelemetry("comms.link"),
    sceneLoading,
  );
  return useNoRouteToCraft() ? false : awaiting;
}

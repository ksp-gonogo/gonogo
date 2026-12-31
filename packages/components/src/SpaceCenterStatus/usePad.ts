import { useTelemetry } from "@ksp-gonogo/core";
import { type SpaceCenterState, useStream } from "@ksp-gonogo/sitrep-client";
import { stillTrue } from "@ksp-gonogo/sitrep-sdk";
import { parseLaunchSites } from "../LaunchDirector/pads";

export interface Pad {
  /** `true` with a vessel on the pad or a vehicle standing ready on any pad; `null` or `undefined` when nobody has said. */
  taken: boolean | null | undefined;
  /** Name of the vessel holding the pad, when one does. */
  vesselTitle: string | undefined;
  /** Names of the vehicles standing ready, empty when a vessel holds the pad. */
  standing: readonly string[];
}

/** What is on the pad. It changes only when a vehicle rolls or launches, so the last report holds. */
export function usePad(): Pad {
  const state = stillTrue(
    useStream<SpaceCenterState>("spaceCenter.state"),
    undefined,
  );
  const sites = parseLaunchSites(
    stillTrue(useTelemetry("spaceCenter.launchSites"), undefined),
  );
  const occupied = state?.padOccupied;
  const standing =
    occupied === true ? [] : (sites ?? []).flatMap((site) => site.standing);
  return {
    taken: standing.length > 0 ? true : occupied,
    vesselTitle: state?.padVesselTitle ?? undefined,
    standing,
  };
}

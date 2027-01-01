import { useTelemetryStoreOptional } from "@ksp-gonogo/sitrep-client";
import {
  RosterPlaceSource,
  type TrackingStationCatalog,
} from "@ksp-gonogo/sitrep-sdk";
import { useSyncExternalStore } from "react";

/**
 * Whether the craft's situation is known only from a sighting: the craft has
 * sent nothing, and the command centre's catalog has it where it was seen and
 * not where it said it was. A craft seen on the ground is not one that has
 * reported a touchdown.
 */
export function useOnlySighted(vesselId: string | null | undefined): boolean {
  const store = useTelemetryStoreOptional();
  return useSyncExternalStore(
    (onChange) => store?.subscribeFrame(onChange) ?? (() => {}),
    () => {
      if (!store || vesselId == null) return false;
      if (!store.isCatalogFallback("vessel.identity")) return false;
      const catalog = store.sample<TrackingStationCatalog>(
        "trackingStation.catalog",
      )?.payload;
      const entry = catalog?.entries.find((e) => e.vesselId === vesselId);
      return entry?.placeSource !== RosterPlaceSource.Heard;
    },
  );
}

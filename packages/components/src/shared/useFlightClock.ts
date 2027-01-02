import { useTelemetry } from "@ksp-gonogo/core";
import { useViewUt } from "@ksp-gonogo/sitrep-client";
import {
  CatalogContact,
  type CatalogEntry,
  stillTrue,
  type Value,
} from "@ksp-gonogo/sitrep-sdk";

/** How far a craft's flight has been counted. */
export interface FlightClock {
  /** The craft's catalog entry once the command centre has declared it lost, or undefined. */
  lost: CatalogEntry | undefined;
  /** The universal time the flight runs to: the view's own, or the last contact for a lost craft. Undefined while neither is known. */
  ut: Value<"ut"> | undefined;
}

/**
 * The time a craft's flight runs to: the view's own time, or its last contact once the command centre has declared it lost. Useful for stopping a mission time when there is no further word of the flight. Used by the Launch & Recovery and Flight Plan widgets.
 */
export function useFlightClock(vesselId: string | undefined): FlightClock {
  const viewUt = useViewUt();
  // Only a declared loss stops the clock. Silence short of that says nothing new about the flight.
  const lost = stillTrue(
    useTelemetry("trackingStation.catalog"),
    undefined,
  )?.entries.find(
    (entry) =>
      entry.vesselId === vesselId && entry.contact === CatalogContact.Lost,
  );
  return { lost, ut: lost ? (lost.lastContactUt ?? undefined) : viewUt };
}

import { useMemo } from "react";
import type { PlanFlightRun, PlanSubsolarPoint, SlotPlan } from "../api/types";
import { isValue } from "../unit-system/value";
import {
  type OverlayRun,
  type OverlaySubsolarPoint,
  type TelemetryOverlay,
  useTelemetryOverlay,
} from "./overlay-context";

const FLIGHT = "vessel.flight";

/* A decoded field is a quantity, an undecoded one a bare number. */
function read(payload: unknown, key: string, unit: string): number | undefined {
  if (payload === null || typeof payload !== "object" || !(key in payload))
    return undefined;
  const v: unknown = Reflect.get(payload, key);
  if (typeof v === "number") return v;
  return isValue(v) ? v.in(unit).valueOf() : undefined;
}

/* A run's track as a plan states it, kept by the run's own array of samples, which a layer keeps the same for a run it sends again: each run is converted once, whatever number of slots and batches read it. */
const trackOfSamples = new WeakMap<object, PlanFlightRun["samples"]>();

/** One run's track as a plan states it, with any sample that lacks a place or a height left out. */
function flightRun(run: OverlayRun): PlanFlightRun {
  let samples = trackOfSamples.get(run.samples);
  if (!samples) {
    samples = run.samples
      .flatMap((sample) => {
        const latitude = read(sample.payload, "latitude", "°");
        const longitude = read(sample.payload, "longitude", "°");
        const altitude = read(sample.payload, "altitudeAsl", "m");
        return latitude === undefined ||
          longitude === undefined ||
          altitude === undefined
          ? []
          : [{ ut: sample.validAt, latitude, longitude, altitude }];
      })
      .sort((a, b) => a.ut - b.ut);
    trackOfSamples.set(run.samples, samples);
  }
  return {
    weight: run.weight,
    ...(run.devices && run.devices.length > 0 ? { devices: run.devices } : {}),
    ...(run.steps && run.steps.length > 0 ? { steps: run.steps } : {}),
    samples,
  };
}

/** The star's place at `ut` between the two stated points either side of it, going the short way round in longitude; `undefined` outside the span they cover. */
function subsolarBetween(
  points: readonly OverlaySubsolarPoint[],
  ut: number,
): PlanSubsolarPoint | undefined {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last || ut < first.ut || ut > last.ut) return undefined;
  let hi = points.findIndex((p) => p.ut >= ut);
  if (hi < 0) hi = points.length - 1;
  const b = points[hi] as OverlaySubsolarPoint;
  const a = points[Math.max(0, hi - 1)] as OverlaySubsolarPoint;
  if (b.ut === a.ut) return { latitude: b.latitude, longitude: b.longitude };
  const f = (ut - a.ut) / (b.ut - a.ut);
  let turn = b.longitude - a.longitude;
  if (turn > 180) turn -= 360;
  if (turn < -180) turn += 360;
  const longitude =
    ((((a.longitude + turn * f + 180) % 360) + 360) % 360) - 180;
  return { latitude: a.latitude + (b.latitude - a.latitude) * f, longitude };
}

/** The plan an overlay holds, as an augment's `planning` component is given it. */
export function planOf(overlay: TelemetryOverlay): SlotPlan {
  const points = overlay.subsolar ?? [];
  return {
    runs: (overlay.runs?.(FLIGHT) ?? [])
      .map(flightRun)
      .filter((run) => run.weight > 0 && run.samples.length > 1),
    subsolarAt: (ut) => subsolarBetween(points, ut),
    ...(overlay.steps && overlay.steps.length > 0
      ? { steps: overlay.steps }
      : {}),
  };
}

/**
 * The plan the screen's mode predicts, for the host of a slot to hand an
 * augment's `planning` component: `undefined` unless the screen is in planning
 * mode. The same object for as long as the overlay holds the same runs and sun.
 */
export function usePlanForSlot(): SlotPlan | undefined {
  const overlay = useTelemetryOverlay();
  return useMemo(
    () => (overlay?.mode === "planning" ? planOf(overlay) : undefined),
    [overlay],
  );
}

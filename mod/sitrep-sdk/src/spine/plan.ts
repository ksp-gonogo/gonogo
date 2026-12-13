import { useMemo } from "react";
import type { PlanFlightRun, PlanSubsolarPoint, SlotPlan } from "../api/types";
import { isValue } from "../unit-system/value";
import {
  type OverlayRun,
  type OverlaySubsolarPoint,
  type TelemetryOverlay,
  useTelemetryOverlaySelector,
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
    ...(run.steps ? { steps: run.steps } : {}),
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

/* What a plan is made of, and nothing else an overlay holds. */
interface PlanParts {
  runs: readonly OverlayRun[];
  points: readonly OverlaySubsolarPoint[];
  steps: TelemetryOverlay["steps"];
}

const partsOf = (
  overlay: TelemetryOverlay | undefined,
): PlanParts | undefined =>
  overlay?.mode === "planning"
    ? {
        runs: overlay.runs?.(FLIGHT) ?? [],
        points: overlay.subsolar ?? [],
        steps: overlay.steps,
      }
    : undefined;

const sameJson = (a: unknown, b: unknown) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

/* The runs a layer sends again keep their samples array, so a run is the same by that and by what it says of its weight, devices and steps. */
const samePlanParts = (
  a: PlanParts | undefined,
  b: PlanParts | undefined,
): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.runs.length === b.runs.length &&
    a.runs.every((run, i) => {
      const other = b.runs[i] as OverlayRun;
      return (
        run.samples === other.samples &&
        run.weight === other.weight &&
        sameJson(run.devices, other.devices) &&
        sameJson(run.steps, other.steps)
      );
    }) &&
    sameJson(a.points, b.points) &&
    sameJson(a.steps, b.steps));

function planFrom({ runs, points, steps }: PlanParts): SlotPlan {
  return {
    runs: runs
      .map(flightRun)
      .filter((run) => run.weight > 0 && run.samples.length > 1),
    subsolarAt: (ut) => subsolarBetween(points, ut),
    ...(steps && steps.length > 0 ? { steps } : {}),
  };
}

/** The plan an overlay holds, as an augment's `planning` component is given it. */
export function planOf(overlay: TelemetryOverlay): SlotPlan {
  return planFrom(partsOf({ ...overlay, mode: "planning" }) as PlanParts);
}

/**
 * The plan the screen's mode predicts, for the host of a slot to hand an
 * augment's `planning` component: `undefined` unless the screen is in planning
 * mode. The same object for as long as the overlay holds the same runs, steps
 * and sun, and the caller renders again only when one of them changes.
 */
export function usePlanForSlot(): SlotPlan | undefined {
  const parts = useTelemetryOverlaySelector(partsOf, samePlanParts);
  return useMemo(() => (parts ? planFrom(parts) : undefined), [parts]);
}

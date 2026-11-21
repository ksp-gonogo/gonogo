import type { Band, PlanningTakeoff } from "@ksp-gonogo/core";
import type { PlotLayer } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { writeQuantity } from "@ksp-gonogo/ui-kit";
import type { MergedPlot } from "../Plots/mergePlots";

const HEADROOM = 1.12;
/** The least the vertical axis spans, so a craft that stays on the ground still gets readable ticks. */
const LEAST_RANGE = { "m/s": 10, m: 10 } as const;

const metres = (v: number) => writeQuantity(value("m", v), { decimals: 0 });
const speed = (v: number) => writeQuantity(value("m/s", v), { decimals: 0 });

function plot(
  subject: string,
  title: string,
  yUnit: "m" | "m/s",
  band: Band,
  describe: string,
  mark?: { x: number; y: number; label: string },
): MergedPlot | undefined {
  const reach = Math.max(
    ...[band.main, band.high].flatMap((c) => c.map((p) => p.x)),
  );
  const top = Math.max(
    ...[band.main, band.high].flatMap((c) => c.map((p) => p.y)),
  );
  if (!(reach > 0)) return undefined;
  const layers: PlotLayer[] = [];
  if (band.low.length > 1)
    layers.push({
      kind: "region",
      id: `${subject}-runs`,
      boundary: band.low,
      boundaryHigh: band.high,
      side: "between",
      tone: "neutral",
      opacity: 0.25,
      description: `${describe}, shaded across the drawn runs`,
    });
  layers.push({
    kind: "series",
    id: `${subject}-main`,
    points: band.main,
    tone: "neutral",
    emphasis: "bright",
    weight: 1.5,
    description: describe,
  });
  if (mark)
    layers.push({
      kind: "annotation",
      id: `${subject}-liftoff`,
      at: { x: mark.x, y: mark.y },
      across: "x",
      tone: "neutral",
      label: mark.label,
    });
  return {
    subject,
    key: subject,
    title,
    frame: {
      kind: "cartesian",
      xDomain: [0, reach * HEADROOM],
      yDomain: [0, Math.max(top * HEADROOM, LEAST_RANGE[yUnit])],
      xUnit: "m",
      yUnit,
    },
    layers,
  };
}

/**
 * The take-off's two plots: speed and height against the metres rolled and
 * flown along the runway's line, each the main run with the area the drawn
 * runs cover shaded about it. The speed plot marks where the craft lifts off.
 */
export function takeoffPlots(takeoff: PlanningTakeoff): MergedPlot[] {
  const { main } = takeoff;
  const liftOff =
    main.liftOffAt !== undefined && main.liftOffSpeed !== undefined
      ? {
          x: main.distance,
          y: main.liftOffSpeed,
          label: `LIFT-OFF ${metres(main.distance)}`,
        }
      : undefined;
  return [
    plot(
      "takeoff-speed",
      "Speed",
      "m/s",
      takeoff.speed,
      liftOff
        ? `speed along the runway, lifting off at ${speed(liftOff.y)} after ${metres(liftOff.x)}`
        : "speed along the runway, without lifting off",
      liftOff,
    ),
    plot(
      "takeoff-height",
      "Height",
      "m",
      takeoff.height,
      "height above the runway along the roll and the first climb",
    ),
  ].flatMap((p) => p ?? []);
}

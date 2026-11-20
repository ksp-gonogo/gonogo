import type { PlanningLanding } from "@ksp-gonogo/core";
import type { PlotLayer } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { writeQuantity } from "@ksp-gonogo/ui-kit";
import type { MergedPlot } from "../Plots/mergePlots";

const HEADROOM = 1.12;

const speed = (v: number) => writeQuantity(value("m/s", v), { decimals: 0 });
const height = (m: number) => writeQuantity(value("m", m), { decimals: 0 });

/**
 * The descent profile of the predicted run, drawn in the live profile's own
 * frame: speed across and height up, with the opening of each canopy marked
 * on the path. `undefined` for a run with no descent to draw.
 */
export function planningDescentPlot(
  landing: PlanningLanding,
): MergedPlot | undefined {
  const { descent, touchdown, chutes } = landing;
  if (descent.length < 2 || !touchdown) return undefined;
  const top = Math.max(...descent.map((d) => d.altitude));
  const fastest = Math.max(...descent.map((d) => d.speed));
  if (!(top > 0) || !(fastest > 0)) return undefined;
  const layers: PlotLayer[] = [
    {
      kind: "series",
      id: "predicted-descent",
      points: descent.map((d) => ({ x: d.speed, y: d.altitude })),
      tone: "neutral",
      emphasis: "bright",
      weight: 1.5,
      description: `predicted descent from ${height(top)} to the ground at ${speed(touchdown.speed)}`,
    },
  ];
  for (const [id, label, at] of [
    ["part-open", "PART OPEN", chutes?.semiDeployed],
    ["full-open", "FULL OPEN", chutes?.deployed],
  ] as const) {
    if (!at) continue;
    layers.push({
      kind: "annotation",
      id,
      at: { x: at.speed, y: at.altitude },
      across: "x",
      tone: "neutral",
      label: `${label} ${height(at.altitude)}`,
    });
  }
  layers.push({
    kind: "caption",
    id: "touchdown",
    anchor: "bottom-right",
    caption: "TOUCHDOWN SPEED",
    text: speed(touchdown.speed),
    tone: "neutral",
  });
  return {
    subject: "descent-profile",
    key: "descent-profile",
    title: "Descent profile",
    frame: {
      kind: "spatial",
      xDomain: [0, fastest * HEADROOM],
      yDomain: [0, top * HEADROOM],
    },
    layers,
  };
}

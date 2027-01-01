import type { PlotLayer, PlotPoint } from "@ksp-gonogo/sitrep-sdk";
import type { MergedPlot } from "../Plots/mergePlots";
import { VESSEL_REST_PX } from "./craftMarks";

/** Metres east and north of the predicted site. */
export interface FromSite {
  east: number;
  north: number;
}

/** Where a place on the ground is drawn, or null where the picture holds none of that ground. */
type GroundPlace = (at: FromSite) => PlotPoint | null;

/**
 * The ground each side view was drawn over, by its mark for the craft. A plot
 * is plain layers by the time it is on screen, and a craft that has come down
 * is placed on the ground of a picture drawn before it did.
 */
const PLACES = new WeakMap<PlotLayer, GroundPlace>();

/** Every layer that tells of the craft in flight: its fall, its burn, and how far it has still to go. */
const IN_FLIGHT = new Set([
  "sight",
  "velocity",
  "burn",
  "descent-rate",
  "ground-speed",
  "site-angle",
  "vessel-edge",
  "vessel-range",
]);
/** The ground track from under the craft to the site, in as many pieces as the ground hides. */
const TRACK = /^drift(-\d+)?$/;

/** Keeps how the ground of `layers` is placed, for {@link landedSideView}. */
export function rememberGround(
  layers: readonly PlotLayer[],
  place: GroundPlace,
): void {
  for (const layer of layers)
    if (layer.id === "vessel") PLACES.set(layer, place);
}

/**
 * The side view of a craft that is down: the last one drawn in flight, with
 * the craft standing on the ground, or the water, at `at` and nothing of its fall about it. A
 * craft whose place is unknown, or off the picture, is not drawn.
 */
export function landedSideView(
  { layers, held }: Pick<MergedPlot, "layers" | "held">,
  at: FromSite | undefined,
  splashed: boolean,
): PlotLayer[] {
  return layers.flatMap((layer): PlotLayer[] => {
    if (IN_FLIGHT.has(layer.id) || TRACK.test(layer.id)) return [];
    if (layer.id !== "vessel" || layer.kind !== "marker") return [layer];
    const ground = at && PLACES.get(layer)?.(at);
    return ground
      ? [
          {
            ...layer,
            at: ground,
            markState: held ? "held" : "current",
            offsetPx: -VESSEL_REST_PX,
            description: splashed
              ? "vessel on the water"
              : "vessel on the ground",
          },
        ]
      : [];
  });
}

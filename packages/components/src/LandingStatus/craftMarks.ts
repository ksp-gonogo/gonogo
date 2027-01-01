import type { PlotLayer, PlotPoint } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { writeQuantity } from "@ksp-gonogo/ui-kit";

/**
 * The marks a side-on plot puts on and about the craft: the burn lit now as a flame, the two speeds in the corners, and the words and measures they are drawn by.
 */

/** How far ahead the velocity vector is drawn, seconds: where the vessel will be, unpowered, if nothing changes. */
export const VELOCITY_LOOKAHEAD_S = 10;
/** The longest the velocity line is drawn, as a share of the frame; a faster craft's line approaches it and never passes it. */
export const VELOCITY_MAX_SHARE = 0.5;
/** The vessel mark's radius in pixels, which it is raised by when it rests on the ground. */
export const VESSEL_REST_PX = 5;
/** How far above the ground, as a fraction of the frame's height, the mark stops being raised: about the mark's own size. */
const REST_FRACTION = 0.03;
/** The flame's least length, as a share of the frame: a gentle burn is still a stub. */
const FLAME_MIN_SHARE = 0.015;
/** The flame's greatest length, as a share of the frame: twice the vessel icon's diameter, the icon being about 4.5% of the frame. */
const FLAME_MAX_SHARE = 0.09;
/** The speed a burn adds in ten seconds, m/s, at which the flame is about two thirds grown. */
const FLAME_KNEE_MPS = 30;
/** The flame's greatest half width, as a multiple of its length. */
const FLAME_WIDTH_SHARE = 0.3;
/** The vessel icon's radius as a share of the frame: the flame starts at the icon's edge, so none of it is under the mark. */
const ICON_RADIUS_SHARE = 0.0225;

function fmtSpeed(v: number): string {
  return writeQuantity(value("m/s", v), { decimals: 0 });
}

/** How far the vessel mark is raised, in pixels, up the screen being negative: within a few pixels of the ground by up to its own radius, so a craft at the surface rests on it rather than half in it. */
export function restOffsetPx(aglMeters: number, heightSpan: number): number {
  const taper = Math.max(0, 1 - aglMeters / heightSpan / REST_FRACTION);
  return taper > 0 ? -VESSEL_REST_PX * taper : 0;
}

/**
 * The burn lit now, as a flame: it points the way the engine must fire, opposite to the burn's effect on the craft, and is short, a flame and not an arrow.
 * Its length is a share of the frame (the vessel icon is a fixed size, so a share of the frame stands for it), saturating with the burn so a hard one is no longer than twice the icon and a gentle one is still a stub.
 * `drawn` is the burn as the plot's view of it leaves it, which sets the flame's direction, mapped to the screen the way the velocity line is, so a purely retrograde burn's flame runs along that line; `burn` is the whole of it, which sets the length. Null with no burn.
 */
export function burnFlame(
  drawn: { up: number; along: number } | null | undefined,
  burn: { up: number; along: number } | null | undefined,
  craft: PlotPoint,
  span: { x: number; y: number },
): PlotLayer | null {
  if (!burn || !drawn || (burn.up === 0 && burn.along === 0)) return null;
  const gained = Math.hypot(burn.up, burn.along) * VELOCITY_LOOKAHEAD_S;
  const reach =
    FLAME_MIN_SHARE +
    (FLAME_MAX_SHARE - FLAME_MIN_SHARE) *
      (1 - Math.exp(-gained / FLAME_KNEE_MPS));
  const fireX = -drawn.along / span.x;
  const fireY = -drawn.up / span.y;
  const fire = Math.hypot(fireX, fireY);
  const sx = fireX / fire;
  const sy = fireY / fire;
  // A point on the flame, `along` the way it fires and `across` it, in shares of the frame, as data.
  const at = (alongShare: number, acrossShare: number) => ({
    x:
      craft.x +
      (sx * (alongShare + ICON_RADIUS_SHARE) - sy * acrossShare) * span.x,
    y:
      craft.y +
      (sy * (alongShare + ICON_RADIUS_SHARE) + sx * acrossShare) * span.y,
  });
  const half = FLAME_WIDTH_SHARE * reach;
  return {
    kind: "region",
    id: "burn",
    side: "between",
    // One edge each way from the craft to the tip, swelling and then closing to a point.
    boundary: [
      at(0, half * 0.6),
      at(reach * 0.3, half),
      at(reach * 0.7, half * 0.55),
      at(reach, 0),
    ],
    boundaryHigh: [
      at(0, -half * 0.6),
      at(reach * 0.3, -half),
      at(reach * 0.7, -half * 0.55),
      at(reach, 0),
    ],
    tone: "warn",
    opacity: 0.95,
    description: `the burn lit now adds ${fmtSpeed(gained)} to the speed over ${writeQuantity(
      value("s", VELOCITY_LOOKAHEAD_S),
    )}; the engine fires the opposite way`,
  };
}

/** What the velocity line says of a craft descending at `down` and crossing the ground at `level`, m/s. */
export function descentDescription(down: number, level: number): string {
  return `descending ${fmtSpeed(down)}, ground speed ${fmtSpeed(
    level,
  )}, projected ${writeQuantity(value("s", VELOCITY_LOOKAHEAD_S))} ahead`;
}

/** The two speeds, inside the frame's upper corners: there is no axis to read them off. None for a craft that is not moving. */
export function descentCaptions(down: number, level: number): PlotLayer[] {
  if (!(down > 0) && !(level > 0)) return [];
  return [
    {
      kind: "caption",
      id: "descent-rate",
      anchor: "top-left",
      text: `↓ ${fmtSpeed(down)}`,
      tone: "go",
    },
    {
      kind: "caption",
      id: "ground-speed",
      anchor: "top-right",
      text: `→ ${fmtSpeed(level)}`,
      tone: "go",
    },
  ];
}

import {
  registerAugment,
  useGameContext,
  usePlanningBalance,
} from "@ksp-gonogo/core";
import type { VesselSchematicOverlayContext } from "./slots";

type Point = { x: number; y: number; z: number };

interface Mark {
  id: string;
  /** What the mark is, as its hover tip and accessible name say. */
  name: string;
  at: Point;
  /** The way the force it stands for pushes the craft, or absent for a mark with no force. */
  direction?: Point;
  colour: string;
}

/** Where a point the diagram projected, in metres, lands on screen under the operator's zoom and pan. */
export function diagramPixel(
  q: { lat: number; axial: number },
  {
    width,
    height,
    bounds,
    baseScale,
    camera = FITTED,
  }: Pick<
    VesselSchematicOverlayContext,
    "width" | "height" | "bounds" | "baseScale" | "camera"
  >,
) {
  const x = width / 2 + (q.lat - bounds.cx) * baseScale;
  const y = height / 2 - (q.axial - bounds.cy) * baseScale;
  return {
    x: x * camera.zoom + camera.panX,
    y: y * camera.zoom + camera.panY,
  };
}

/** Radius of a mark's ball, in pixels. */
const R = 6;
/** Radius of the area a mark answers the pointer over, in pixels. */
const HIT = 11;
/** Length of a force's line from the mark's centre, in pixels. */
const ARROW = 30;
/** Pixels an arrowhead reaches back from the tip, and to either side. */
const HEAD = 6;
/** Dark edge under every mark and line, so they read on the grey parts and the black ground alike. */
const HALO = "var(--color-surface-app)";

const FITTED = { zoom: 1, panX: 0, panY: 0 };

const toPoint = (v: readonly number[] | undefined): Point | undefined =>
  v ? { x: v[0], y: v[1], z: v[2] } : undefined;

/** The ball of a mark, centred exactly on `x`, `y`: quartered for the mass, as the game draws its own centre of mass, solid for a force. */
function Ball({
  x,
  y,
  colour,
  quartered,
}: Readonly<{ x: number; y: number; colour: string; quartered: boolean }>) {
  return (
    <>
      <circle cx={x} cy={y} r={R} fill={HALO} stroke={HALO} strokeWidth={5} />
      <circle
        cx={x}
        cy={y}
        r={R}
        fill={quartered ? HALO : colour}
        stroke={colour}
        strokeWidth={1.5}
      />
      {quartered && (
        <path
          d={`M${x},${y} L${x + R},${y} A${R},${R} 0 0 0 ${x},${y - R} Z M${x},${y} L${x - R},${y} A${R},${R} 0 0 0 ${x},${y + R} Z`}
          fill={colour}
        />
      )}
    </>
  );
}

/** A force's line from the mark's centre along `dx`, `dy` (a unit step on screen), with its arrowhead at the tip. */
function Arrow({
  x,
  y,
  dx,
  dy,
  colour,
}: Readonly<{ x: number; y: number; dx: number; dy: number; colour: string }>) {
  const tx = x + dx * ARROW;
  const ty = y + dy * ARROW;
  const head = (side: number) =>
    `${tx - dx * HEAD - dy * HEAD * 0.6 * side},${ty - dy * HEAD + dx * HEAD * 0.6 * side}`;
  const path = `${x},${y} ${tx},${ty}`;
  const tip = `${head(1)} ${tx},${ty} ${head(-1)}`;
  return (
    <>
      <polyline points={path} fill="none" stroke={HALO} strokeWidth={4.5} />
      <polyline points={tip} fill="none" stroke={HALO} strokeWidth={4.5} />
      <polyline points={path} fill="none" stroke={colour} strokeWidth={1.5} />
      <polyline points={tip} fill="none" stroke={colour} strokeWidth={1.5} />
    </>
  );
}

/**
 * The craft's centres of mass, thrust and lift on the diagram while planning
 * mode is on: a ball at each place the editor craft's parts put it, centred
 * on that place, a line from the thrust ball along the engines' exhaust, and
 * one from the lift ball the way the air lifts the craft. Each ball names itself in a hover tip.
 * The marks follow the diagram's zoom and pan, and keep their own size on screen.
 */
function PlanningBalanceOverlay({
  width,
  height,
  bounds,
  baseScale,
  project,
  camera = FITTED,
}: VesselSchematicOverlayContext) {
  const { mode } = useGameContext();
  const balance = usePlanningBalance();
  if (mode !== "planning" || !balance || !project) return null;
  const marks: Mark[] = [
    {
      id: "thrust",
      name: "Centre of thrust",
      at: toPoint(balance.centreOfThrust),
      /* Along the exhaust, the way the game's own centre of thrust arrow points, so the two read alike. */
      direction: toPoint(
        balance.thrustDirection && [
          -balance.thrustDirection[0],
          -balance.thrustDirection[1],
          -balance.thrustDirection[2],
        ],
      ),
      colour: "var(--color-caution-mark)",
    },
    {
      id: "lift",
      name: "Centre of lift",
      at: toPoint(balance.centreOfLift),
      direction: toPoint(balance.liftDirection),
      colour: "var(--color-info-mark)",
    },
    {
      id: "mass",
      name: "Centre of mass",
      at: toPoint(balance.centreOfMass),
      colour: "var(--color-text-primary)",
    },
  ].flatMap((m) => (m.at ? [{ ...m, at: m.at }] : []));

  const onScreen = (p: Point) =>
    diagramPixel(project(p), { width, height, bounds, baseScale, camera });
  /* The line's step on screen, or none for a force pointing at or away from the viewer. */
  const step = (m: Mark, from: { x: number; y: number }) => {
    if (!m.direction) return undefined;
    const to = onScreen({
      x: m.at.x + m.direction.x,
      y: m.at.y + m.direction.y,
      z: m.at.z + m.direction.z,
    });
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const size = Math.hypot(dx, dy);
    return size < 1e-3 * baseScale * camera.zoom
      ? undefined
      : { dx: dx / size, dy: dy / size };
  };

  return (
    <svg
      width={width}
      height={height}
      style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
      role="img"
      aria-label="Centres of mass, thrust and lift"
    >
      {marks.map((m) => {
        const p = onScreen(m.at);
        const s = step(m, p);
        return (
          <g key={m.id} data-mark={m.id} style={{ pointerEvents: "all" }}>
            <title>{m.name}</title>
            {s && (
              <Arrow x={p.x} y={p.y} dx={s.dx} dy={s.dy} colour={m.colour} />
            )}
            <Ball x={p.x} y={p.y} colour={m.colour} quartered={!m.direction} />
            <circle cx={p.x} cy={p.y} r={HIT} fill="transparent" />
          </g>
        );
      })}
    </svg>
  );
}

registerAugment({
  id: "vessel-schematic.planning-balance",
  augments: "vessel-schematic.overlay",
  component: PlanningBalanceOverlay,
});

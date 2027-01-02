import { CORE_UPLINK_CLIENT, standingSituation } from "@ksp-gonogo/core";
import type { PlotLayer, Tone, Value } from "@ksp-gonogo/sitrep-sdk";
import {
  observedAt,
  projectDescent,
  relativeDensityCurve,
  terminalVelocityCurve,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { writeQuantity } from "@ksp-gonogo/ui-kit";
import { drawnFrom, lastValue } from "../shared/drawnFrom";
import { parentBodyFromTopics } from "../shared/streamBody";
import { isPowered, judgedTouchdown, touchdownSpeedOf } from "./fullDeployFall";
import { isGroundedSituation } from "./grounded";
import { touchdownBand } from "./hazardVerdict";
import { runTouchdownSpeed } from "./useRunImpact";

/**
 * The descent profile as a contributed plot: a velocity-height instrument with speed on X and height above ground on Y, so the bottom edge is the ground. The bold curve is the terminal-velocity line, the equilibrium glide the vessel settles onto.
 * LandingStatus cannot name this plot and holds nothing an outside author lacks, so the widget would lose its own profile the moment the seam stopped carrying one.
 */
/**
 * Urgency is driven entirely by the do-nothing outcome (the touchdown speed with any parachute still to open counted) and the altitude left, never the current speed.
 * The outcome is judged by the landing verdict's own touchdown bands (`touchdownBand`), so the profile and the verdict never disagree about the same speed.
 */
/** Below this altitude a touchdown the verdict calls `DIVERT` has no room left to correct, so caution escalates. */
const CRITICAL_ALTITUDE_M = 1500;

export type ProfileUrgency = "safe" | "caution" | "urgent";

/** The do-nothing touchdown outcome as an action-urgency tier. */
export function classifyUrgency(
  touchdownSpeed: number,
  altitude: number,
  steadyUnderCanopy = false,
  touchdownLimit?: Value<"m/s"> | null,
): ProfileUrgency {
  const band = touchdownBand(touchdownSpeed, touchdownLimit);
  if (band === "SAFE") return "safe";
  // A craft settled at its terminal speed under open canopies has nothing left to act on, so only a speed clear of the divert edge by the release margin is urgent, not the scatter about it.
  const clearOfEdge =
    !steadyUnderCanopy ||
    touchdownBand(
      touchdownSpeed / (1 + URGENCY_RELEASE_MARGIN),
      touchdownLimit,
    ) === "DIVERT";
  if (band === "DIVERT" && altitude <= CRITICAL_ALTITUDE_M && clearOfEdge) {
    return "urgent";
  }
  return "caution";
}

const URGENCY_RANK: Record<ProfileUrgency, number> = {
  safe: 0,
  caution: 1,
  urgent: 2,
};

/**
 * How far below a band edge, as a fraction of the edge, the touchdown speed must fall before a more urgent tier is given up. Under full chutes the projected speed scatters 5.25 to 6.34 m/s sample to sample about a real descent of 5.7 to 6.5, so 15% of the 6 m/s edge (0.9 m/s) clears the scatter.
 */
const URGENCY_RELEASE_MARGIN = 0.15;

/**
 * The tier to show, given the one shown last (`undefined` for none). Rising to a more urgent tier happens on the first sample past the band edge; a tier is given up only once the speed is below its edge by the release margin, so scatter on an edge does not flip the badge.
 */
export function holdUrgency(
  held: ProfileUrgency | undefined,
  touchdownSpeed: number,
  altitude: number,
  steadyUnderCanopy = false,
  touchdownLimit?: Value<"m/s"> | null,
): ProfileUrgency {
  const now = classifyUrgency(
    touchdownSpeed,
    altitude,
    steadyUnderCanopy,
    touchdownLimit,
  );
  if (held === undefined || URGENCY_RANK[now] >= URGENCY_RANK[held]) return now;
  const credited = classifyUrgency(
    touchdownSpeed / (1 - URGENCY_RELEASE_MARGIN),
    altitude,
    steadyUnderCanopy,
    touchdownLimit,
  );
  return URGENCY_RANK[credited] < URGENCY_RANK[held] ? credited : held;
}

/** Urgency in the framework's severity words, the only thing a layer may name; the palette belongs to the drawing host. */
const URGENCY_TONE: Record<ProfileUrgency, Tone> = {
  safe: "go",
  caution: "warn",
  urgent: "nogo",
};

/** Short HUD word, kept terse like the corner readouts. */
const URGENCY_WORD: Record<ProfileUrgency, string> = {
  safe: "SAFE",
  caution: "CAUTION",
  urgent: "URGENT",
};

/** The accessible phrase, so colour is never the only channel carrying urgency (WCAG 1.4.1). */
const URGENCY_COPY: Record<ProfileUrgency, string> = {
  safe: "SAFE, no action needed",
  caution: "CAUTION, action needed soon",
  urgent: "URGENT, slow now",
};

// Haze bands are density halvings, compressed near the ground and spread higher up like the real atmosphere, to read like the in-game altimeter's banded blue.
const HAZE_STOPS = 48;
const HAZE_MAX_OPACITY = 0.45;
/** A flat wash of the body colour under the bands, so the sky keeps its hue where banding has faded. */
const HAZE_BASE_OPACITY = 0.12;
/** Below this density fraction there is no band left; it fades to nothing. */
const HAZE_BAND_FLOOR_DENSITY = 0.03;
const HAZE_BAND_BLUR = 3;
/** For an unknown body or one with no `atmosphereColor`; a single muted hue, so it reads as texture rather than a legend. */
const HAZE_DEFAULT_TINT = "var(--color-info-mark)";

/** Points sampled along the terminal curve. */
const CURVE_STEPS = 28;
/** Headroom above the vessel so its mark is not on the frame; also the top the terminal curve is sampled to. */
const ALTITUDE_HEADROOM = 1.12;
const SPEED_HEADROOM = 1.12;
/** Bold like the terrain plots' key strokes. */
export const CURVE_WEIGHT = 2.7;
export const TRACE_WEIGHT = 1.5;
/** The drag chevron's size carries the drag-to-weight ratio, clamped so a huge reading cannot run away. */
const DRAG_MAX_RATIO = 3;
const DRAG_MIN_SCALE = 0.2;
const DRAG_MAX_SCALE = 1.4;
export const DECEL_WASH_OPACITY = 0.1;

export interface DescentProfileInputs {
  /** The craft is on the ground or the water: the plot states no urgency and no touchdown speed of its own. */
  landed?: boolean;
  /** Current surface speed, m/s. */
  currentSpeed: number | null;
  /** Current height above terrain, m (0 = touchdown). */
  currentAltitude: number | null;
  /** Terminal velocity at the current air density, m/s. */
  terminalVelocity: number | null;
  /** Terminal velocity at ground density on the drag measured now, m/s: the curve's lower anchor. */
  projectedTouchdownSpeed: number | null;
  /** The parachutes still to open fully: the touchdown speed with them open, m/s, and the height they open at, m, or null where the opening has begun. Absent when none is still to open. */
  fullDeploy?: { touchdownSpeed: number; altitude: number | null } | null;
  /** The descent on the engines' thrust while they burn: the speed it touches down at, m/s, or null where the thrust stops the craft above the ground. Absent with no engine burning. */
  powered?: { touchdownSpeed: number | null } | null;
  /** The speed the prediction run has the craft touching down at, m/s. It stands in for the figures on drag above. */
  runSpeed?: number | null;
  /** This body's own sky, from `BodyDefinition.atmosphereColor`. */
  atmosphereColor?: string | null;
  /** The speed the craft survives touching down at; the verdict's fixed bands are used when absent. */
  touchdownLimit?: Value<"m/s"> | null;
  /** The speed the touchdown is judged by where that is not the whole speed: the speed into the ground, m/s, of a craft arriving on its wheels. `touchdownLimit` is then the limit on it. */
  sinkSpeed?: number | null;
  /** Aggregate drag force divided by vessel weight: >1 decelerating. */
  dragToWeight?: number | null;
  /** Surface gravity, m/s^2; without it there is no predicted trace at all rather than one against a guessed body. */
  surfaceGravity?: number | null;
  /** The tier to draw, already held against the previous sample; classified from the touchdown speed alone when absent. */
  urgency?: ProfileUrgency;
  /** True airspeed as a Mach number; above Mach 1 the transonic drag rise is still to come, so the projection is an estimate. */
  mach?: number | null;
}

/** The plot's axes and the two model functions every layer derives from, or null unless both terminal anchors and the current altitude are positive. */
export function descentFrame(inputs: Readonly<DescentProfileInputs>): {
  xDomain: [number, number];
  yDomain: [number, number];
  altitude: number;
  speed: number | null;
  terminalVelocityAt: (altitudeM: number) => number;
  relativeDensity: (altitudeM: number) => number;
  /** The speed the craft touches down at, or null where its engines stop it above the ground. */
  touchdownSpeed: number | null;
  /** The height the terminal curve steps at as the parachutes open, and the curve above it; null with none to open. */
  opening: {
    altitude: number;
    terminalVelocityAbove: (altitudeM: number) => number;
  } | null;
} | null {
  const {
    currentAltitude,
    currentSpeed,
    terminalVelocity,
    projectedTouchdownSpeed,
  } = inputs;
  const ok = (v: number | null | undefined): v is number =>
    v != null && Number.isFinite(v) && v > 0;
  if (
    !ok(currentAltitude) ||
    !ok(terminalVelocity) ||
    !ok(projectedTouchdownSpeed)
  ) {
    return null;
  }
  const anchors = {
    speedNow: terminalVelocity,
    altitudeNow: currentAltitude,
    groundSpeed: projectedTouchdownSpeed,
  };
  const speed = ok(currentSpeed) ? currentSpeed : null;
  const measuredCurve = terminalVelocityCurve(anchors);
  const deploy = ok(inputs.fullDeploy?.touchdownSpeed)
    ? inputs.fullDeploy
    : null;
  // A craft already below the height is one whose parachutes are opening now.
  const opensAt = Math.min(
    deploy?.altitude ?? currentAltitude,
    currentAltitude,
  );
  const slowed = (deploy?.touchdownSpeed ?? 0) / projectedTouchdownSpeed;
  return {
    xDomain: [
      Math.max(terminalVelocity, projectedTouchdownSpeed, speed ?? 0) *
        SPEED_HEADROOM,
      0,
    ],
    yDomain: [0, currentAltitude * ALTITUDE_HEADROOM],
    altitude: currentAltitude,
    speed,
    terminalVelocityAt: deploy
      ? (altitudeM) =>
          measuredCurve(altitudeM) * (altitudeM <= opensAt ? slowed : 1)
      : measuredCurve,
    // The air is the same whatever the parachutes do, so it stays on the measured anchors.
    relativeDensity: relativeDensityCurve(anchors),
    touchdownSpeed: inputs.powered
      ? inputs.powered.touchdownSpeed
      : (inputs.runSpeed ?? deploy?.touchdownSpeed ?? projectedTouchdownSpeed),
    opening: deploy
      ? { altitude: opensAt, terminalVelocityAbove: measuredCurve }
      : null,
  };
}

/** Snaps density down to the nearest halving level, floored to nothing at the top. */
function bandLevel(density: number): number {
  if (density < HAZE_BAND_FLOOR_DENSITY) return 0;
  return Math.min(1, 2 ** Math.floor(Math.log2(density)));
}

// `writeQuantity` rather than `<Unit>`: SVG `<text>` cannot contain a `<span>`.
function fmtSpeed(v: number): string {
  return writeQuantity(value("m/s", v), { decimals: 0 });
}

function fmtAlt(m: number): string {
  return writeQuantity(value("m", m), { decimals: 0 });
}

/** The falls between here and the ground, top first: one, or two split at the height the parachutes open at. */
function fallLegs(frame: NonNullable<ReturnType<typeof descentFrame>>) {
  const { altitude, terminalVelocityAt, opening } = frame;
  if (!opening || opening.altitude >= altitude) {
    return [{ top: altitude, bottom: 0, terminalVelocityAt }];
  }
  return [
    {
      top: altitude,
      bottom: opening.altitude,
      terminalVelocityAt: opening.terminalVelocityAbove,
    },
    { top: opening.altitude, bottom: 0, terminalVelocityAt },
  ];
}

/** A reading as the plain number the plot's axes are drawn in. */
function plain(reading: Value | null | undefined): number | null {
  return reading?.magnitude ?? null;
}

type ReadoutCorner = "bottom-left" | "top-right" | "bottom-right";

/** The share of the plot's height the readout in a corner takes, and of its width, which is more at the left: the region's own words run up that edge. */
const READOUT_HEIGHT_SHARE = 0.3;
const READOUT_WIDTH_SHARE = { left: 0.72, right: 0.64 };

/**
 * The corner of the descent profile its lines leave room in for the touchdown
 * speed: the first with enough of it, or the one with the most. High up the
 * lines end at the bottom right; low down the air is the same all the way, so
 * they stand upright at the left.
 */
function readoutCorner(layers: readonly PlotLayer[]): ReadoutCorner {
  const drawn = layers.flatMap((l) => (l.kind === "series" ? l.points : []));
  const marks = layers.flatMap((l) => (l.kind === "marker" ? [l.at] : []));
  const points = [...drawn, ...marks];
  const top = Math.max(...points.map(({ y }) => y));
  // The curve runs on above the craft, past the speeds the plot shows.
  const upToCraft = points.filter(({ y }) => y * ALTITUDE_HEADROOM <= top);
  const fastest = Math.max(...upToCraft.map(({ x }) => x)) * SPEED_HEADROOM;
  const shares = points.map(({ x, y }) => ({
    x: 1 - x / fastest,
    y: y / top,
  }));
  const low = shares.filter(({ y }) => y <= READOUT_HEIGHT_SHARE);
  const high = shares.filter(({ y }) => y >= 1 - READOUT_HEIGHT_SHARE);
  const fromLeft = (near: typeof shares) =>
    Math.min(1, ...near.map(({ x }) => x));
  const fromRight = (near: typeof shares) =>
    Math.min(1, ...near.map(({ x }) => 1 - x));
  const room: [ReadoutCorner, number][] = [
    ["bottom-left", fromLeft(low) / READOUT_WIDTH_SHARE.left],
    ["bottom-right", fromRight(low) / READOUT_WIDTH_SHARE.right],
    ["top-right", fromRight(high) / READOUT_WIDTH_SHARE.right],
  ];
  const enough = room.find(([, share]) => share >= 1);
  const [corner] =
    enough ?? room.reduce((best, next) => (next[1] > best[1] ? next : best));
  return corner;
}

/** The "TOUCHDOWN SPEED" corner of the descent profile. */
export function touchdownCaption(
  speed: number,
  tone: Tone,
  anchor: ReadoutCorner = "bottom-left",
): PlotLayer & { kind: "caption" } {
  return {
    kind: "caption",
    id: "touchdown",
    anchor,
    caption: "TOUCHDOWN SPEED",
    text: fmtSpeed(speed),
    tone,
  };
}

/** Stands between where the craft is and how urgent that is, in the words read out for its mark. */
const URGENCY_JOIN = "; ";

/** Stands between where the craft is and which side of its terminal velocity it is on. */
const TERMINAL_JOIN = ", ";

/** The layers of the descent profile that say what a fall is doing or will do. */
const TOLD_OF_THE_FALL = new Set([
  "urgency",
  "touchdown",
  "decelerating",
  "drag",
  "settle",
]);

/** The marks of the descent profile coloured by how urgent the descent is. */
const URGENCY_COLOURED = new Set([
  "trace-estimate",
  "trace-settled",
  "settle",
  "vessel",
]);

/**
 * The descent profile of a craft that is down: the last one drawn in flight
 * with no urgency in its words or colours, nothing of what the fall was still
 * doing, and `speed`, the m/s it touched down at, in place of the prediction.
 * A null `speed` writes none.
 */
export function landedProfile(
  layers: readonly PlotLayer[],
  speed: number | null,
): PlotLayer[] {
  const marks = layers
    .filter(({ id }) => !TOLD_OF_THE_FALL.has(id))
    .map((layer): PlotLayer => {
      if (!URGENCY_COLOURED.has(layer.id)) return layer;
      if (layer.kind !== "marker")
        return { ...layer, tone: "neutral" } as PlotLayer;
      // Where the craft is, without how that stands to its terminal velocity.
      const description = layer.description
        ?.split(URGENCY_JOIN)[0]
        .split(TERMINAL_JOIN)[0];
      return { ...layer, tone: "neutral", description };
    });
  return speed === null
    ? marks
    : [...marks, touchdownCaption(speed, "neutral", readoutCorner(marks))];
}

/** The word for how urgent a touchdown at `speed` m/s is, in the corner of the descent profile. */
export function urgencyCaption(
  speed: number,
  altitude: number,
  limit?: Value<"m/s"> | null,
): PlotLayer & { kind: "caption" } {
  const urgency = classifyUrgency(speed, altitude, false, limit);
  return {
    kind: "caption",
    id: "urgency",
    anchor: "bottom-left",
    text: URGENCY_WORD[urgency],
    tone: URGENCY_TONE[urgency],
  };
}

/**
 * The body's sky up to `top` metres: a flat wash of its colour under bands
 * that halve with the air's density, which `densityAt` gives against the
 * ground's. Over a body whose air ends below `top`, the wash ends with it.
 */
export function skyLayers(
  colour: string | null | undefined,
  top: number,
  densityAt: (altitudeM: number) => number,
  airDepth = top,
): PlotLayer[] {
  const tint = colour != null && colour.length > 0 ? colour : HAZE_DEFAULT_TINT;
  const ends = airDepth < top;
  return [
    {
      kind: "field",
      id: "atmosphere-base",
      along: "y",
      tint,
      maxOpacity: HAZE_BASE_OPACITY,
      stops: [
        { at: 0, intensity: 1 },
        { at: ends ? airDepth : top, intensity: 1 },
        ...(ends
          ? [
              { at: airDepth * 1.0001, intensity: 0 },
              { at: top, intensity: 0 },
            ]
          : []),
      ],
    },
    {
      kind: "field",
      id: "atmosphere-bands",
      along: "y",
      tint,
      maxOpacity: HAZE_MAX_OPACITY,
      blur: HAZE_BAND_BLUR,
      stops: Array.from({ length: HAZE_STOPS + 1 }, (_, i) => {
        const at = (top * i) / HAZE_STOPS;
        return { at, intensity: bandLevel(densityAt(at)) };
      }),
    },
  ];
}

/** Every mark the descent profile draws in the plot's data space; empty when the plot cannot be drawn, never a substituted zero. */
export function buildDescentLayers(
  inputs: Readonly<DescentProfileInputs>,
): PlotLayer[] {
  const frame = descentFrame(inputs);
  if (!frame) return [];
  const { altitude, speed, terminalVelocityAt, relativeDensity, opening } =
    frame;
  const altTop = frame.yDomain[1];
  const vtGround = frame.touchdownSpeed;
  const vtNow = inputs.terminalVelocity as number;

  const urgency =
    inputs.urgency ??
    classifyUrgency(
      inputs.sinkSpeed ?? vtGround ?? 0,
      altitude,
      false,
      inputs.touchdownLimit,
    );
  const tone = inputs.landed ? "neutral" : URGENCY_TONE[urgency];
  const layers: PlotLayer[] = [];

  // Drawn from the same model as the curve (v_t proportional to 1/sqrt(rho)), so the haze and the curve cannot disagree.
  layers.push(...skyLayers(inputs.atmosphereColor, altTop, relativeDensity));

  const curvePoints = Array.from({ length: CURVE_STEPS + 1 }, (_, i) => {
    const y = (altTop * i) / CURVE_STEPS;
    return { x: terminalVelocityAt(y), y };
  });
  if (opening) {
    const { altitude: y, terminalVelocityAbove } = opening;
    const above = curvePoints.findIndex((p) => p.y > y);
    curvePoints.splice(
      above === -1 ? curvePoints.length : above,
      0,
      { x: terminalVelocityAt(y), y },
      { x: terminalVelocityAbove(y), y },
    );
  }

  // At speeds above the curve the vessel is faster than terminal and slowing; neutral, since colour on this plot means action urgency.
  layers.push({
    kind: "region",
    id: "decelerating",
    boundary: curvePoints,
    side: "right",
    tone: "neutral",
    opacity: DECEL_WASH_OPACITY,
    label: "DECELERATING",
    description:
      "at speeds above the terminal curve the vessel is decelerating: drag exceeds weight there",
  });

  // A neutral reference tone, not the accent green of a SAFE mark, so the mark reads as sitting on the line.
  layers.push({
    kind: "series",
    id: "terminal-curve",
    points: curvePoints,
    tone: "neutral",
    emphasis: "bright",
    weight: CURVE_WEIGHT,
    description: `terminal velocity ${fmtSpeed(vtNow)} at ${fmtAlt(altitude)}${
      vtGround === null ? "" : `, projected touchdown ${fmtSpeed(vtGround)}`
    }`,
  });

  // Without surface gravity there is no trace, rather than a trace against a substituted body.
  const gravity =
    inputs.surfaceGravity != null &&
    Number.isFinite(inputs.surfaceGravity) &&
    inputs.surfaceGravity > 0
      ? inputs.surfaceGravity
      : null;
  type Projection = ReturnType<typeof projectDescent>;
  let projection = null as Projection | null;
  // The trace is a fall under weight and drag, which a craft on its engines is not making.
  if (gravity != null && speed != null && !inputs.powered) {
    // Each fall starts at the speed the one above it ended with, and the height it settles at is the lowest leg's.
    for (const { top, bottom, terminalVelocityAt: curve } of fallLegs(frame)) {
      const above: Projection | null = projection;
      const leg = projectDescent({
        startSpeed: above?.touchdownSpeed ?? speed,
        startAltitude: top - bottom,
        surfaceGravity: gravity,
        terminalVelocityAt: (h) => curve(h + bottom),
      });
      const points = leg.points.map((p) => ({
        ...p,
        altitude: p.altitude + bottom,
      }));
      projection = {
        points: above ? [...above.points, ...points.slice(1)] : points,
        settleAltitude:
          leg.settleAltitude === null
            ? (above?.settleAltitude ?? null)
            : leg.settleAltitude + bottom,
        touchdownSpeed: leg.touchdownSpeed,
      };
    }
  }

  if (projection) {
    const settleAlt = projection.settleAltitude;
    const splitIndex =
      settleAlt != null
        ? projection.points.findIndex((p) => p.altitude <= settleAlt)
        : -1;
    const toPoint = (p: { speed: number; altitude: number }) => ({
      x: p.speed,
      y: p.altitude,
    });
    // Above Mach 1 the constant-drag-coefficient assumption is at its worst, so the trace splits at the settle point and the estimate reads differently.
    const supersonic =
      inputs.mach != null && Number.isFinite(inputs.mach) && inputs.mach > 1;
    const upper =
      splitIndex > 0
        ? projection.points.slice(0, splitIndex + 1)
        : projection.points;
    layers.push({
      kind: "series",
      id: "trace-estimate",
      points: upper.map(toPoint),
      tone,
      weight: TRACE_WEIGHT,
      dashed: supersonic,
      description:
        settleAlt != null
          ? `projected descent settles onto the terminal curve at ${fmtAlt(
              settleAlt,
            )}, reaching the ground at ${fmtSpeed(projection.touchdownSpeed)}`
          : `projected descent never settles onto the terminal curve, reaching the ground at ${fmtSpeed(
              projection.touchdownSpeed,
            )}`,
    });
    if (splitIndex > 0) {
      layers.push({
        kind: "series",
        id: "trace-settled",
        points: projection.points.slice(splitIndex).map(toPoint),
        tone,
        weight: TRACE_WEIGHT,
      });
      const settle = projection.points[splitIndex];
      // A bar under the altitude the vessel has left is a vehicle that arrives fast: the read the plot exists for.
      layers.push({
        kind: "annotation",
        id: "settle",
        at: { x: settle.speed, y: settle.altitude },
        across: "x",
        tone,
        label: `SETTLES ${fmtAlt(settle.altitude)}`,
      });
    }
  }

  if (speed != null) {
    layers.push({
      kind: "marker",
      id: "vessel",
      at: { x: speed, y: altitude },
      shape: "dot",
      tone,
      emphasis: "bright",
      description: `${fmtSpeed(speed)} at ${fmtAlt(altitude)}${TERMINAL_JOIN}${
        speed > vtNow ? "above" : "below"
      } terminal${inputs.landed ? "" : `${URGENCY_JOIN}${URGENCY_COPY[urgency]}`}`,
    });

    // Drag pulls the vessel back, so the chevron sits above the dot and carries only a size, not a direction.
    const ratio = inputs.dragToWeight;
    if (ratio != null && Number.isFinite(ratio) && ratio > 0) {
      layers.push({
        kind: "marker",
        id: "drag",
        at: { x: speed, y: altitude },
        shape: "chevron-up",
        tone: "neutral",
        emphasis: "faint",
        offsetPx: -11,
        scale:
          DRAG_MIN_SCALE +
          (DRAG_MAX_SCALE - DRAG_MIN_SCALE) *
            (Math.min(ratio, DRAG_MAX_RATIO) / DRAG_MAX_RATIO),
        // The ratio is never carried by the chevron's size alone (WCAG 1.4.1).
        description: `drag ${ratio.toFixed(1)}× weight`,
      });
    }
  }

  // The vessel mark's position against the labelled Y axis is the height, so no corner readout repeats it.
  // A prediction for a craft already down describes a fall it is not making.
  if (vtGround === null || inputs.landed) return layers;
  const anchor = readoutCorner(layers);
  layers.push(
    {
      kind: "caption",
      id: "urgency",
      anchor,
      text: URGENCY_WORD[urgency],
      tone,
    },
    touchdownCaption(vtGround, tone, anchor),
  );

  return layers;
}

/** What the badge showed last and the descent it was shown for. */
interface ShownUrgency {
  vesselId: string | null;
  /** The game time of the sample the tier was judged from. */
  at: Value<"ut"> | null;
  tier: ProfileUrgency;
}

/** Where a sample sits: which vessel, at what game time. */
interface DescentSample {
  vesselId: string | null;
  at: Value<"ut"> | null;
}

/**
 * The tier to show for a sample, held against the tier shown for the previous sample of the same descent. A different vessel, or a sample earlier in game time than the last one (a revert, a quickload, a replayed timeline) is a different descent, so its first sample is classified fresh.
 */
export function nextShownUrgency(
  shown: ShownUrgency | null,
  sample: DescentSample,
  touchdownSpeed: number,
  altitude: number,
  steadyUnderCanopy = false,
  touchdownLimit?: Value<"m/s"> | null,
): ShownUrgency {
  const sameDescent =
    shown !== null &&
    shown.vesselId === sample.vesselId &&
    (shown.at === null || sample.at === null || !sample.at.lessThan(shown.at));
  return {
    ...sample,
    tier: holdUrgency(
      sameDescent ? shown.tier : undefined,
      touchdownSpeed,
      altitude,
      steadyUnderCanopy,
      touchdownLimit,
    ),
  };
}

/** The badge's memory, which lives with the contribution: its `compute` is shared by every widget showing the plot. Cleared whenever the descent data is absent. */
let shownUrgency: ShownUrgency | null = null;

/**
 * The descent profile, contributed as a whole plot through `CORE_UPLINK_CLIENT`, the same route a third party uses.
 *
 * It re-derives the burn datum from Topic values as the widget does, since a contribution gets nothing else. Relevance is the `null` return alone: `descentFrame` produces a frame only once the mod's terminal-velocity model has a reading, so no second predicate can disagree with the marks.
 */
CORE_UPLINK_CLIENT.registerContribution({
  id: "descent-profile",
  contributes: "plots",
  deps: [
    "vessel.identity",
    "trackingStation.bodies",
    "vessel.flight",
    "vessel.surface",
    "vessel.landing",
  ],
  compute: (topics) => {
    const flight = lastValue(topics["vessel.flight"]);
    const surface = lastValue(topics["vessel.surface"]);
    const landing = lastValue(topics["vessel.landing"]);
    const body = parentBodyFromTopics(topics);
    const sample: DescentSample = {
      vesselId: lastValue(topics["vessel.identity"])?.vesselId ?? null,
      at: observedAt(topics["vessel.landing"]) ?? null,
    };
    // The burn datum as the widget derives it: the lowest point above terrain, falling back to CoM radar altitude when `vessel.surface` is null.
    const height = plain(surface?.heightFromTerrain ?? flight?.altitudeTerrain);
    const runSpeed = isPowered(landing)
      ? undefined
      : runTouchdownSpeed(
          sample.vesselId ?? undefined,
          lastValue(topics["vessel.identity"])?.parentBodyIndex,
        );
    const judged = judgedTouchdown(landing, runSpeed);
    const inputs: DescentProfileInputs = {
      currentSpeed: plain(flight?.surfaceSpeed),
      currentAltitude: height,
      terminalVelocity: plain(landing?.terminalVelocity),
      projectedTouchdownSpeed: plain(landing?.projectedTouchdownSpeed),
      fullDeploy:
        landing?.fullDeployTouchdownSpeed == null
          ? null
          : {
              touchdownSpeed:
                runSpeed ?? landing.fullDeployTouchdownSpeed.magnitude,
              altitude: plain(landing.parachuteFullDeployAltitude),
            },
      powered: isPowered(landing)
        ? { touchdownSpeed: plain(touchdownSpeedOf(landing)) }
        : null,
      runSpeed,
      atmosphereColor: body?.atmosphereColor ?? null,
      touchdownLimit: judged.limit,
      sinkSpeed:
        landing?.touchdownSinkLimit == null ? null : plain(judged.speed),
      dragToWeight: plain(landing?.dragToWeightRatio),
      // The reported gravity first, then the one the elements imply, both off `trackingStation.bodies` so planet packs resolve.
      surfaceGravity:
        body?.surfaceGravity ??
        (body?.gm != null && body.radius > 0
          ? body.gm / (body.radius * body.radius)
          : null),
      mach: plain(flight?.mach),
      landed:
        surface?.landedAt != null ||
        isGroundedSituation(
          standingSituation(lastValue(topics["vessel.identity"])),
        ),
    };
    const frame = descentFrame(inputs);
    if (!frame) {
      shownUrgency = null;
      return null;
    }
    shownUrgency = nextShownUrgency(
      shownUrgency,
      sample,
      inputs.sinkSpeed ?? frame.touchdownSpeed ?? 0,
      frame.altitude,
      landing?.descentRegime === "at-terminal" &&
        landing?.parachuteDeployment === "deployed",
      inputs.touchdownLimit,
    );
    inputs.urgency = shownUrgency.tier;
    return [
      {
        subject: "descent-profile",
        title: "Descent profile",
        frame: {
          kind: "spatial",
          xDomain: frame.xDomain,
          yDomain: frame.yDomain,
        },
        layers: buildDescentLayers(inputs),
        held: drawnFrom([
          topics["vessel.flight"],
          topics["vessel.surface"],
          topics["vessel.landing"],
        ]),
      },
    ];
  },
});

import type { PlotLayer, Tone, Value } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import type { LiveRunChuteSafe } from "@ksp-gonogo/sitrep-sdk/spine";
import { writeQuantity } from "@ksp-gonogo/ui-kit";
import {
  type Box,
  boxAround,
  isClear,
  placeAt,
  placeBeside,
  type Side,
  type Spot,
  type Taken,
} from "./captionPlacing";
import {
  CURVE_WEIGHT,
  DECEL_WASH_OPACITY,
  skyLayers,
  TRACE_WEIGHT,
  touchdownCaption,
  urgencyCaption,
} from "./descentLayers";
import type { EntryMoment, EntryMoments } from "./entryMoments";
import type { EntryPath, EntryPoint } from "./entryPath";

/** Everything the two plots of an entry are drawn from. */
export interface EntryDrawing {
  path: EntryPath;
  moments: EntryMoments;
  /** The instant on show. */
  nowUt: number;
  /** The craft at that instant: as received, or as the run has it while nothing is heard. */
  craft: EntryPoint | undefined;
  /** How far along the ground each point of the path is from the craft, m. */
  along: { flown: readonly number[]; ahead: readonly number[] } | undefined;
  /** The run brings the craft to the ground. */
  touchesDown: boolean;
  /** m/s. Absent where the run has no touchdown. */
  touchdownSpeed?: number;
  /** The speed the craft survives coming down at, where it is known. */
  touchdownLimit?: Value<"m/s">;
  chuteSafe?: readonly LiveRunChuteSafe[];
  body: {
    /** Metres. */
    airDepth: number;
    radius: number;
    /** m/s², at the datum. */
    gravity: number | null;
    /** How thick the air is at a height against the datum's, 0 to 1. */
    airAt: (altitude: number) => number;
    tint?: string | null;
  };
  /** The height the plots reach up to, m. */
  ceiling: number;
}

/** A plot of the entry, ready for the chart. */
export interface EntryPlot {
  xDomain: [number, number];
  yDomain: [number, number];
  layers: PlotLayer[];
}

/** The plot's size in pixels, which its words are placed by. */
export interface PlotSize {
  width: number;
  height: number;
}

const FLOWN_WEIGHT = 1.8;
const THREE_G = 3;
const LOAD_CURVE_WEIGHT = 1;
/** A series as thin as a rule across the plot. */
const RULE_WEIGHT = 2 / 3;
const CHUTE_SAFE_OPACITY = 0.16;
const MARK_SCALE = 0.8;
/** Room past the fastest the craft goes. */
const SPEED_HEADROOM = 1.12;
/** Room past the touchdown, as a share of the way to it, which the words at the foot of the trajectory are written in. */
const PAST_TOUCHDOWN = 0.3;
/** Least load a terminal speed is worked from, in g: under it the air barely tells. */
const LEAST_LOAD = 0.004;
/** How long after a parachute begins to open the craft's load says how fast it is slowing rather than how fast it would fall, s. */
const CANOPY_SETTLES_SECONDS = 14;
/** Heights the terminal curve is averaged over, as a share of the plot's. */
const CURVE_STEPS = 60;
/** Dots a mark or the craft takes up. */
const MARK_PX = 14;
/** Above this a height is written in whole kilometres, as far down as the plot shows. */
const WHOLE_KM_FROM = 9_950;
const ONE_KM = 1_000;
const NEARLY_ONE_KM = 950;
/** A load that would be written as none at all gets no mark. */
const LEAST_MARKED_LOAD = 0.05;
/** How far past the top of the plot its curves are worked out, so they run off it. */
const CURVE_OVERRUN = 1.1;
/** The height the vertical words at a plot's edge are centred on, and the room they take: the chart's own type. */
const EDGE_WORD_CHAR_PX = 6.7;
const EDGE_WORD_PX = 14;
/** The room the corner words take, from the chart's own type, inboard of any words up the edge. */
const CORNER_CHAR_PX = 5.8;
const CORNER_INSET_PX = 24;
const CORNER_LINE_PX = 12;

/** A height as the entry writes it: a whole kilometre high up, a tenth of one near the ground. */
export function entryHeight(m: number): string {
  const { height, decimals } = heightFigure(m);
  return writeQuantity(height, { decimals });
}

/** A height with the decimals it is written to. One that rounds to a kilometre is given as one, so a parachute set to open there does not read a metre short. */
export function heightFigure(m: number): {
  height: Value<"m">;
  decimals: number;
} {
  const roundsToOne = m >= NEARLY_ONE_KM && m < ONE_KM;
  const shown = roundsToOne ? ONE_KM : m;
  return {
    height: value("m", shown),
    decimals: shown >= ONE_KM && shown < WHOLE_KM_FROM ? 1 : 0,
  };
}

function loadWord(g: number): string {
  return writeQuantity(value("g", g), { decimals: 1 });
}

interface Curve {
  x: number;
  y: number;
}

const inOrder = (path: EntryPath): readonly EntryPoint[] => [
  ...path.flown,
  ...path.ahead.slice(path.flown.length > 0 ? 1 : 0),
];

/** True in the seconds after a parachute begins to open, or opens the rest of the way. */
function canopySettling({ chutesPart, chutesFull }: EntryMoments) {
  const opens = [chutesPart, chutesFull].flatMap((m) => (m ? [m.ut] : []));
  return (ut: number) =>
    opens.some((at) => ut >= at - 1 && ut <= at + CANOPY_SETTLES_SECONDS);
}

/**
 * The speed at each height that loads the craft as it flies at `target` g, or
 * at its own weight for none: the load goes as the square of the speed, so it
 * is the craft's own speed there scaled by the root of the one over the other.
 * Only from what was received or predicted, and only off the engines.
 */
function loadCurve(
  { path, moments, body, ceiling }: EntryDrawing,
  target: number | undefined,
  lowest = 0,
): Curve[] {
  const settling = canopySettling(moments);
  const byHeight = new Map<number, Curve[]>();
  for (const p of inOrder(path)) {
    if (p.load === undefined || p.load < LEAST_LOAD || p.burning) continue;
    if (
      p.altitude > ceiling * CURVE_OVERRUN ||
      p.altitude < lowest ||
      settling(p.ut)
    )
      continue;
    const weight =
      body.gravity === null
        ? undefined
        : value("m/s²", body.gravity / (1 + p.altitude / body.radius) ** 2)
            .in("g")
            .valueOf();
    const wanted = target ?? weight;
    if (wanted === undefined) continue;
    const step = Math.round((p.altitude / ceiling) * CURVE_STEPS);
    const at = { x: p.speed * Math.sqrt(wanted / p.load), y: p.altitude };
    byHeight.set(step, [...(byHeight.get(step) ?? []), at]);
  }
  const mean = (ns: readonly number[]) =>
    ns.reduce((a, b) => a + b, 0) / ns.length;
  return [...byHeight.values()]
    .map((group) => ({
      x: mean(group.map((p) => p.x)),
      y: mean(group.map((p) => p.y)),
    }))
    .sort((a, b) => a.y - b.y);
}

/** The speed a curve gives at a height, or nothing above and below what it covers. */
function curveAt(curve: readonly Curve[], y: number): number | undefined {
  const i = curve.findIndex((p) => p.y >= y);
  if (i <= 0) return i === 0 ? curve[0].x : undefined;
  const a = curve[i - 1];
  const b = curve[i];
  return a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y || 1);
}

/** Puts data points on the plot's pixels and back. */
function scalesOf(
  { xDomain, yDomain }: Pick<EntryPlot, "xDomain" | "yDomain">,
  { width, height }: PlotSize,
) {
  const [x0, x1] = xDomain;
  const [y0, y1] = yDomain;
  return {
    toPx: (p: Curve): Spot => ({
      x: ((p.x - x0) / (x1 - x0)) * width,
      y: height - ((p.y - y0) / (y1 - y0)) * height,
    }),
    fromPx: (s: Spot): Curve => ({
      x: x0 + (s.x / width) * (x1 - x0),
      y: y0 + ((height - s.y) / height) * (y1 - y0),
    }),
  };
}

/** The words of each thing that happens, most important first: where there is room for only some, the last are left off. */
function momentMarks(
  moments: EntryMoments,
): { id: string; moment: EntryMoment; text: string }[] {
  const { chutesPart, peakHeat, load, chutesFull } = moments;
  const at = (m: EntryMoment) =>
    m.altitude === undefined ? "" : ` ${entryHeight(m.altitude)}`;
  return [
    ...(chutesPart
      ? [
          {
            id: "chutes-part",
            moment: chutesPart,
            text: `SEMI-DEPLOYED${at(chutesPart)}`,
          },
        ]
      : []),
    ...(peakHeat
      ? [
          {
            id: "peak-heat",
            moment: peakHeat,
            text: `PEAK HEAT${at(peakHeat)}`,
          },
        ]
      : []),
    ...(load?.load === undefined || load.load < LEAST_MARKED_LOAD
      ? []
      : [
          {
            id: "peak-load",
            moment: load,
            text: `${loadWord(load.load)}${at(load)}`,
          },
        ]),
    ...(chutesFull
      ? [
          {
            id: "chutes-full",
            moment: chutesFull,
            text: `DEPLOYED${at(chutesFull)}`,
          },
        ]
      : []),
  ];
}

/** A label with no mark of its own, centred on a place in pixels. */
function wordsAt(
  id: string,
  at: Curve,
  label: string,
  emphasis?: "bright",
): PlotLayer {
  return {
    kind: "marker",
    id,
    at,
    shape: "none",
    label,
    tone: "neutral",
    ...(emphasis ? { emphasis } : {}),
  };
}

/** A point of the way down with its instant. */
interface Timed extends Curve {
  ut: number;
}

/** The corners a caption may take, and the room `lines` lines of `chars` characters take in one. */
type Corner = "bottom-right" | "bottom-left" | "top-left" | "top-right";

function cornerBox(
  corner: Corner,
  chars: number,
  lines: number,
  { width, height }: PlotSize,
): Box {
  const w = CORNER_INSET_PX + chars * CORNER_CHAR_PX;
  const h = lines * CORNER_LINE_PX + 10;
  const right = corner.endsWith("right");
  const top = corner.startsWith("top");
  return {
    x0: right ? width - w : 0,
    x1: right ? width : w,
    y0: top ? 0 : height - h,
    y1: top ? h : height,
  };
}

/** The first corner clear for a caption, which it then takes: one clear of `avoiding` too where there is one, since those lines can stop short of the words. */
function takeCorner(
  corners: readonly Corner[],
  chars: number,
  lines: number,
  size: PlotSize,
  taken: Taken,
  avoiding: readonly Spot[][],
): { anchor: Corner; box: Box } | undefined {
  const places = corners.map((anchor) => ({
    anchor,
    box: cornerBox(anchor, chars, lines, size),
  }));
  const strict = { ...taken, curves: [...taken.curves, ...avoiding] };
  const place =
    places.find(({ box }) => isClear(box, strict)) ??
    places.find(({ box }) => isClear(box, taken));
  if (place) taken.boxes.push(place.box);
  return place;
}

/** The room a region's own words take, up the middle of the plot's edge. */
function edgeWords(
  side: "left" | "right",
  text: string,
  { width, height }: PlotSize,
): Box {
  return boxAround(
    {
      x: side === "left" ? EDGE_WORD_PX / 2 : width - EDGE_WORD_PX / 2,
      y: height / 2,
    },
    EDGE_WORD_PX,
    text.length * EDGE_WORD_CHAR_PX,
  );
}

/** How urgent the touchdown the run ends in is, or nothing for a run with none and for one whose touchdown has gone by, which leaves nothing to act on. */
function urgencyOf({
  touchdownSpeed,
  touchdownLimit,
  craft,
  ceiling,
  path,
  nowUt,
}: EntryDrawing) {
  const downBy = path.ahead.at(-1)?.ut ?? Number.POSITIVE_INFINITY;
  return touchdownSpeed === undefined || nowUt >= downBy
    ? undefined
    : urgencyCaption(
        touchdownSpeed,
        craft?.altitude ?? ceiling,
        touchdownLimit,
      );
}

/** The way the craft has come and the way it is going, drawn with `x` across. */
function trackLayers(
  tone: Tone,
  flown: readonly Curve[],
  ahead: readonly Curve[],
): PlotLayer[] {
  return [
    ...(flown.length > 1
      ? [
          {
            kind: "series",
            id: "flown",
            points: flown,
            tone,
            emphasis: "bright",
            weight: FLOWN_WEIGHT,
            description: "the way the craft has come",
          } satisfies PlotLayer,
        ]
      : []),
    ...(ahead.length > 1
      ? [
          {
            kind: "series",
            id: "trace-estimate",
            points: ahead,
            tone,
            dashed: true,
            weight: TRACE_WEIGHT,
            description: "the way the prediction has it going",
          } satisfies PlotLayer,
        ]
      : []),
  ];
}

/** Each thing that happens as a mark, solid once its time has come and hollow while it is ahead, with its words beside it where they fit. */
function momentLayers(
  drawing: EntryDrawing,
  placeOf: (moment: EntryMoment) => Curve | undefined,
  plot: Pick<EntryPlot, "xDomain" | "yDomain">,
  size: PlotSize,
  taken: Taken,
  sides: readonly Side[],
): PlotLayer[] {
  const { toPx, fromPx } = scalesOf(plot, size);
  const placed = momentMarks(drawing.moments).flatMap((mark) => {
    const at = placeOf(mark.moment);
    return at && at.y <= plot.yDomain[1] ? [{ ...mark, at }] : [];
  });
  /* The parachutes open fully too near the ground to tell from it while the plot takes in the whole of the air. */
  const shown = placed.filter(
    (m) => m.id !== "chutes-full" || isClose(drawing),
  );
  for (const { at } of shown)
    taken.boxes.push(boxAround(toPx(at), MARK_PX, MARK_PX));
  return shown.flatMap(({ id, moment, text, at }): PlotLayer[] => {
    const words = placeBeside(toPx(at), text, sides, taken);
    return [
      {
        kind: "marker",
        id,
        at,
        shape: moment.ut <= drawing.nowUt ? "dot" : "ring",
        tone: "neutral",
        emphasis: "bright",
        scale: MARK_SCALE,
        description: text.toLowerCase(),
      },
      ...(words ? [wordsAt(`${id}-words`, fromPx(words), text, "bright")] : []),
    ];
  });
}

function isClose({ ceiling, body }: EntryDrawing): boolean {
  return ceiling < body.airDepth;
}

/** The line across the top of the air in pixels, where it is in the plot. */
function airLine(
  { body, ceiling }: EntryDrawing,
  { width, height }: PlotSize,
): Spot[][] {
  if (body.airDepth >= ceiling) return [];
  const y = height * (1 - body.airDepth / ceiling);
  return [[0, width].map((x) => ({ x, y }))];
}

/** The top of the air and its words, above the line where they fit and wherever along it they fit. The line stops short of a readout in the corner it would run through. */
function airTop(
  drawing: EntryDrawing,
  plot: Pick<EntryPlot, "xDomain" | "yDomain">,
  size: PlotSize,
  taken: Taken,
  readout?: Box,
): PlotLayer[] {
  const [across] = airLine(drawing, size);
  if (!across) return [];
  const { airDepth } = drawing.body;
  const { fromPx } = scalesOf(plot, size);
  const text = `AIR ${entryHeight(airDepth)}`;
  const line = across[0].y;
  const cut = readout && line > readout.y0 && line < readout.y1;
  const [from, to] = !cut
    ? [0, size.width]
    : readout.x0 === 0
      ? [readout.x1, size.width]
      : [0, readout.x0];
  const drawn = [from, to].map((x) => ({ x, y: line }));
  taken.curves.push(drawn);
  const spots = [-8, 9].flatMap((off) =>
    [0.93, 0.8, 0.65, 0.5, 0.35, 0.2, 0.08].map((share) => ({
      x: Math.min(
        Math.max(share * size.width, text.length * 3 + 4),
        size.width - text.length * 3 - 4,
      ),
      y: line + off,
    })),
  );
  const at = placeAt(spots, text, taken);
  const description = `the top of the air, ${entryHeight(airDepth)}`;
  return [
    cut
      ? {
          kind: "series",
          id: "air",
          points: drawn.map(fromPx),
          tone: "neutral",
          dashed: true,
          weight: RULE_WEIGHT,
          description,
        }
      : {
          kind: "rule",
          id: "air",
          along: "y",
          value: airDepth,
          tone: "neutral",
          dashed: true,
          description,
        },
    ...(at ? [wordsAt("air-words", fromPx(at), text, "bright")] : []),
  ];
}

/** The points from where the line first comes down into the plot. */
function within<P extends Curve>(
  points: readonly P[],
  ceiling: number,
): readonly P[] {
  const first = points.findIndex((p) => p.y <= ceiling);
  return first <= 0 ? points : points.slice(first - 1);
}

/** The descent profile through the air: speed across from the fastest to none, height up. */
export function entryProfile(drawing: EntryDrawing, size: PlotSize): EntryPlot {
  const { path, moments, body, ceiling, craft, chuteSafe } = drawing;
  const urgency = urgencyOf(drawing);
  const tone = urgency?.tone ?? "neutral";
  const curveOf = (points: readonly EntryPoint[]) =>
    points.map((p) => ({ x: p.speed, y: p.altitude }));
  const flown = within(curveOf(path.flown), ceiling);
  const ahead = within(curveOf(path.ahead), ceiling);
  const fastest = Math.max(
    1,
    ...[...flown, ...ahead].filter((p) => p.y <= ceiling).map((p) => p.x),
  );
  const fastestShown = fastest * SPEED_HEADROOM;
  const plot: Pick<EntryPlot, "xDomain" | "yDomain"> = {
    xDomain: [fastestShown, 0],
    yDomain: [0, ceiling],
  };
  const { toPx, fromPx } = scalesOf(plot, size);
  const terminal = loadCurve(drawing, undefined);
  const threeG = loadCurve(
    drawing,
    THREE_G,
    moments.chutesPart?.altitude ?? 0,
  ).filter((p) => p.x <= fastestShown * 1.5);
  const taken: Taken = {
    ...size,
    curves: [flown, ahead, terminal, threeG].map((c) => c.map(toPx)),
    boxes: craft
      ? [
          boxAround(
            toPx({ x: craft.speed, y: craft.altitude }),
            MARK_PX,
            MARK_PX,
          ),
        ]
      : [],
  };

  const layers = [...skyLayers(body.tint, ceiling, body.airAt, body.airDepth)];
  if (chuteSafe) {
    const edge = edgeWords("right", "CHUTE SAFE", size);
    const fits = isClear(edge, taken);
    if (fits) taken.boxes.push(edge);
    layers.push({
      kind: "region",
      id: "chute-safe",
      boundary: chuteSafe.map((s) => ({ x: s.speed, y: s.altitude })),
      side: "left",
      tone: "go",
      opacity: CHUTE_SAFE_OPACITY,
      ...(fits ? { label: "CHUTE SAFE" } : {}),
      description:
        "the speeds at each height the parachutes are safe to open at",
    });
  }
  const slowing = "DECELERATING";
  const edge = edgeWords("left", slowing, size);
  /* A curve that lies wholly off the plot leaves nothing for the words to name. */
  const named = terminal.some(
    (p) => p.x < fastestShown && p.y <= plot.yDomain[1],
  );
  const atEdge = named && isClear(edge, taken);
  if (terminal.length > 1) {
    if (atEdge) taken.boxes.push(edge);
    layers.push(
      {
        kind: "region",
        id: "decelerating",
        boundary: terminal,
        side: "right",
        tone: "neutral",
        opacity: DECEL_WASH_OPACITY,
        ...(atEdge ? { label: slowing } : {}),
        description:
          "at speeds above the terminal curve drag exceeds weight, so the craft is slowing",
      },
      {
        kind: "series",
        id: "terminal-curve",
        points: terminal,
        tone: "neutral",
        emphasis: "bright",
        weight: CURVE_WEIGHT,
        description: "the speed at each height at which drag equals weight",
      },
    );
  }
  if (threeG.length > 1)
    layers.push({
      kind: "series",
      id: "three-g",
      points: threeG,
      tone: "neutral",
      dashed: true,
      weight: LOAD_CURVE_WEIGHT,
      description: "the speed at each height at which the air loads it at 3 g",
    });
  layers.push(...trackLayers(tone, flown, ahead));

  let readout: Box | undefined;
  if (drawing.touchdownSpeed !== undefined) {
    const place = takeCorner(
      ["bottom-left", "top-right", "top-left"],
      "TOUCHDOWN SPEED".length,
      3,
      size,
      taken,
      airLine(drawing, size),
    );
    readout = place?.box;
    if (place)
      layers.push(...(urgency ? [{ ...urgency, anchor: place.anchor }] : []), {
        ...touchdownCaption(drawing.touchdownSpeed, tone),
        anchor: place.anchor,
      });
  }
  layers.push(...airTop(drawing, plot, size, taken, readout));
  layers.push(
    ...momentLayers(
      drawing,
      (m) =>
        m.speed === undefined || m.altitude === undefined
          ? undefined
          : { x: m.speed, y: m.altitude },
      plot,
      size,
      taken,
      ["above-right", "below-left", "right", "left", "below", "above"],
    ),
  );
  /* From the fastest, where the curve has most room round it. */
  for (const p of threeG.filter((c) => c.x < fastestShown * 0.9).reverse()) {
    const at = placeBeside(toPx(p), "3 g", ["below", "above"], taken);
    if (!at) continue;
    layers.push(wordsAt("three-g-words", fromPx(at), "3 g"));
    break;
  }
  if (named && !atEdge) {
    const spots: Spot[] = [];
    for (let y = size.height * 0.5; y < size.height - 12; y += 8)
      for (const share of [0.12, 0.2, 0.3, 0.4, 0.5])
        spots.push({ x: share * size.width, y });
    const inRegion = spots.filter((s) => {
      const slowest = fromPx({
        x: s.x + (slowing.length * CORNER_CHAR_PX) / 2,
        y: s.y - 6,
      });
      const edgeSpeed = curveAt(terminal, slowest.y);
      return edgeSpeed !== undefined && slowest.x > edgeSpeed;
    });
    const at = placeAt(inRegion, slowing, taken);
    if (at) layers.push(wordsAt("decelerating-words", fromPx(at), slowing));
  }
  if (craft)
    layers.push(craftMark({ x: craft.speed, y: craft.altitude }, tone));
  return { ...plot, layers };
}

function craftMark(at: Curve, tone: Tone): PlotLayer {
  return {
    kind: "marker",
    id: "vessel",
    at,
    shape: "dot",
    tone,
    emphasis: "bright",
    description: "the craft now",
  };
}

/** The trajectory from the side: the ground to the touchdown across, height up. Nothing where no point of it states a place. */
export function trajectory(
  drawing: EntryDrawing,
  size: PlotSize,
): EntryPlot | undefined {
  const { path, along, craft, ceiling, body, touchesDown, nowUt } = drawing;
  const tone = urgencyOf(drawing)?.tone ?? "neutral";
  if (!along) return undefined;
  const join = (
    points: readonly EntryPoint[],
    xs: readonly number[],
  ): Timed[] => points.map((p, i) => ({ x: xs[i], y: p.altitude, ut: p.ut }));
  const flown = within(join(path.flown, along.flown), ceiling);
  const ahead = within(join(path.ahead, along.ahead), ceiling);
  const all = [...flown, ...ahead];
  const first = all[0];
  const last = all.at(-1);
  if (!first || !last || !(last.x > first.x)) return undefined;
  const length = last.x - first.x;
  const plot: Pick<EntryPlot, "xDomain" | "yDomain"> = {
    xDomain: [first.x, last.x + length * PAST_TOUCHDOWN],
    yDomain: [0, ceiling],
  };
  const { toPx } = scalesOf(plot, size);
  const placeAtUt = (ut: number): Curve | undefined => {
    const i = all.findIndex((p) => p.ut >= ut);
    if (i < 0) return undefined;
    const a = all[Math.max(0, i - 1)];
    const b = all[i];
    const share = (ut - a.ut) / (b.ut - a.ut || 1);
    return { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share };
  };
  const craftAt = craft ? (placeAtUt(nowUt) ?? last) : undefined;
  const taken: Taken = {
    ...size,
    curves: [flown, ahead].map((c) => c.map(toPx)),
    boxes: craftAt ? [boxAround(toPx(craftAt), MARK_PX, MARK_PX)] : [],
  };
  const layers = [
    ...skyLayers(body.tint, ceiling, body.airAt, body.airDepth),
    ...trackLayers(tone, flown, ahead),
  ];
  let readout: Box | undefined;
  if (touchesDown && craftAt) {
    const place = takeCorner(
      ["bottom-left", "top-right", "bottom-right"],
      "TO TOUCHDOWN".length,
      2,
      size,
      taken,
      airLine(drawing, size),
    );
    readout = place?.box;
    if (place)
      layers.push({
        kind: "caption",
        id: "to-touchdown",
        anchor: place.anchor,
        caption: "TO TOUCHDOWN",
        text: entryHeight(last.x - craftAt.x),
        tone: "neutral",
      });
    layers.push({
      kind: "marker",
      id: "touchdown-place",
      at: last,
      shape: "cross",
      tone: "info",
      emphasis: "bright",
      description: "where the craft comes down",
    });
  }
  layers.push(...airTop(drawing, plot, size, taken, readout));
  layers.push(
    ...momentLayers(drawing, (m) => placeAtUt(m.ut), plot, size, taken, [
      "right",
      "above-right",
      "below-left",
      "left",
      "above",
      "below",
    ]),
  );
  if (craftAt) layers.push(craftMark(craftAt, tone));
  return { ...plot, layers };
}

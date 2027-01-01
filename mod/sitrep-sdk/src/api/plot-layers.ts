/**
 * The plot layer vocabulary: everything a plot may draw inside its own frame.
 *
 * This is the contents of a `PlotEntry` (see `./plots.ts`), reachable only by
 * the contributor who owns the plot. It was briefly a framework-universal
 * segment, `${componentId}.plot-layers`, completed for every widget in the app
 * so that anyone could draw into anyone's chart. That was the wrong altitude
 * twice over: it gave a plot-layer seam to the sixty widgets that have no plot,
 * and it made a mark something you add to somebody else's instrument rather
 * than something your own instrument is made of. Drawing into a plot you do not
 * own is a real capability and a lower layer than this one; it is not this
 * vocabulary's job and there is no slot for it.
 *
 * Two rules hold the whole design up:
 *
 * 1. **A layer is stated in the plot's own data space, never in pixels.** An
 *    author writes metres and metres per second against the `PlotFrame` their
 *    own plot declared; the renderer owns every scale, the clip and the paint
 *    order. That is what lets one vocabulary serve a velocity-height plot, a
 *    pressure-altitude plot and a wall-clock trace, and it is what lets an
 *    arranger resize a plot without any mark on it moving relative to another.
 * 2. **A layer names a tone, never a colour.** The same split
 *    `SystemEntityStyle` already draws for `tracking-station.entities`: an author
 *    says how alarming a thing is and the renderer resolves the token, so a
 *    palette change cannot leave a plot's marks behind. The two exceptions are
 *    `PlotFieldLayer.tint` and `PlotWaterLayer.tint`, for the reason VesselSchematic's
 *    resource meters carry a fill colour: a body's own sky or sea is an
 *    identity colour, not a status.
 *
 * Absence is drawn as absence by construction: a layer that is not contributed
 * draws nothing and, because `description` is the only route into the plot's
 * accessible name, says nothing either. There is no shape in this vocabulary
 * that renders a missing reading as a zero.
 */

import type { Tone } from "./tone";

/**
 * How loudly a layer is drawn within its tone. Useful for letting a guide
 * recede behind a measurement. Set as the `emphasis` of a {@link PlotLayer}.
 *
 * @category Plots
 */
export type PlotEmphasis = "faint" | "normal" | "bright";

/**
 * A point in the plot's own data space: `x` in the X axis's units, `y` in the
 * Y axis's units. Useful for placing a mark or a vertex of a curve on a plot.
 * Used by the layers of a {@link PlotEntry}, such as {@link PlotSeriesLayer}.
 *
 * @category Plots
 */
export interface PlotPoint {
  /** The position along the X axis, in the plot's data space. */
  x: number;
  /** The position along the Y axis, in the plot's data space. */
  y: number;
}

interface PlotLayerBase {
  /** Stable id, unique within the contributing client. Becomes the React key. */
  id: string;
  /** Which Y axis this layer is measured against. Defaults to `"primary"`. */
  axis?: "primary" | "secondary";
  /** What state the layer shows. Layers are coloured by {@link Tone}, never by a colour of their own. */
  tone?: Tone;
  /** How loudly the layer is drawn within its tone: `"faint"`, `"normal"` or `"bright"`. */
  emphasis?: PlotEmphasis;
  /**
   * One clause for the plot's accessible name, which the host assembles by
   * joining every layer's. Shape-only marks (a region, a field, a tick) carry
   * their whole reading here, since colour and position are not channels a
   * screen reader has (WCAG 1.4.1).
   */
  description?: string;
  /** Ascending paint order within a kind. Ties keep contribution order. */
  z?: number;
}

/**
 * A curve or a trace: points joined in the order given. Useful for showing the
 * operator how a reading, such as speed against height, has moved or is
 * predicted to. One of the {@link PlotLayer} kinds a {@link PlotEntry} draws.
 *
 * @category Plots
 */
export interface PlotSeriesLayer extends PlotLayerBase {
  /** Marks this layer as a series. */
  kind: "series";
  /** The points of the series, in order. */
  points: readonly PlotPoint[];
  /** Defaults to `"line"`. `"step"` holds each y to the next x. */
  style?: "line" | "step" | "scatter";
  /** Marks a projection or a reference rather than a measurement. */
  dashed?: boolean;
  /** Multiplier on the plot's own series weight. Defaults to 1. */
  weight?: number;
  /**
   * With `style: "scatter"`, each dot's radius in the plot's x units, so the
   * dots grow and shrink with the plot. Without it a dot is drawn at a fixed
   * size set by `weight`.
   */
  radius?: number;
}

/**
 * A straight line at a constant value on one axis, with an optional label: an
 * atmosphere ceiling, max-Q, a stall speed, an antenna's range limit. Useful
 * for showing the operator where a limit sits. One of the {@link PlotLayer}
 * kinds a {@link PlotEntry} draws.
 *
 * @category Plots
 */
export interface PlotRuleLayer extends PlotLayerBase {
  /** Marks this layer as a rule. */
  kind: "rule";
  /** The axis `value` is on: `"y"` draws a horizontal rule at that y, `"x"` a vertical rule at that x. */
  along: "x" | "y";
  /** Where on the axis the rule stands. */
  value: number;
  /** The words drawn beside it. */
  label?: string;
  /** Defaults to true: a rule is a reference, not a measurement. */
  dashed?: boolean;
}

/**
 * A shaded area, either between two boundaries or on one side of a single one.
 * Useful for showing the operator a region of the plot, such as speeds that
 * cannot be slowed in time. One of the {@link PlotLayer} kinds a
 * {@link PlotEntry} draws.
 *
 * The one-sided forms shade "everything right of this curve" without knowing
 * the plot's range: the widget closes the shape along the plot's own edges.
 * `"right"` is the side of the larger X and `"left"` the side of the smaller,
 * on a plot whose range is given largest first too.
 *
 * @category Plots
 */
export interface PlotRegionLayer extends PlotLayerBase {
  /** Marks this layer as a region. */
  kind: "region";
  /** The edge the region is bounded by. */
  boundary: readonly PlotPoint[];
  /** `"between"` pairs `boundary` with `boundaryHigh`; the rest are half-planes. */
  side: "left" | "right" | "above" | "below" | "between";
  /** The upper edge, for a `"between"` region. */
  boundaryHigh?: readonly PlotPoint[];
  /** 0..1. Defaults to a value the host picks for the tone. */
  opacity?: number;
  /** Names the region, drawn up its own free edge rather than in the legend. */
  label?: string;
  /**
   * Draws the region as diagonal hatching rather than a wash: ground, sky or
   * space the plot has no reading of, so it reads as unknown rather than as a
   * measured quantity. `opacity` sets the strength of the hatching.
   */
  hatched?: boolean;
}

/**
 * A wash whose intensity varies along one axis: an atmosphere's density, a
 * belt's flux, a night side. It is drawn as background, so it carries an
 * intensity rather than a value and never gets an axis label. Useful for
 * showing the operator where a condition is strong or weak. One of the
 * {@link PlotLayer} kinds a {@link PlotEntry} draws.
 *
 * @category Plots
 */
export interface PlotFieldLayer extends PlotLayerBase {
  /** Marks this layer as a field. */
  kind: "field";
  /** Which axis the intensity varies along. */
  along: "x" | "y";
  /** Sampled intensities (0..1) at data-space positions, in any order. */
  stops: readonly { at: number; intensity: number }[];
  /**
   * A colour belonging to the thing itself, such as a body's sky: the one
   * layer that takes a colour. Absent, the layer is tinted by `tone`.
   */
  tint?: string;
  /** Peak opacity at intensity 1. Defaults to a host value. */
  maxOpacity?: number;
  /** Softens the stops into bands rather than stripes. Data-space free. */
  blur?: number;
}

/**
 * A point mark at one `(x, y)`: where a thing is. Useful for showing the
 * operator where a vessel or a target stands on the plot. One of the
 * {@link PlotLayer} kinds a {@link PlotEntry} draws.
 *
 * @category Plots
 */
export interface PlotMarkerLayer extends PlotLayerBase {
  /** Marks this layer as a marker. */
  kind: "marker";
  /** Where the mark stands. */
  at: PlotPoint;
  /** Defaults to `"dot"`. `"none"` draws no mark: the label alone, centred on the point. */
  shape?:
    | "dot"
    | "ring"
    | "cross"
    | "chevron-up"
    | "chevron-down"
    | "vessel"
    | "none";
  /**
   * How the position of a `"vessel"` mark is known, which decides its shape and
   * fill: `"current"` is a reading of now (a {@link Reading} whose state is
   * `"observed"`), `"held"` the last observation kept past its time (state
   * `"held"`), `"modelled"` where a model carries the craft to now (a
   * reckoning), and `"lost"` the last place of a craft given up on, which no
   * reading state stands for. Defaults to `"current"`; ignored for every other
   * shape.
   */
  markState?: "current" | "held" | "modelled" | "lost";
  /** Multiplier on the plot's own marker size. Defaults to 1. */
  scale?: number;
  /**
   * Pixels along the Y axis to move the mark off its point, to sit beside
   * another mark rather than on it. The one measurement in pixels rather than
   * in the plot's data space.
   */
  offsetPx?: number;
  /** The words drawn beside it. */
  label?: string;
}

/**
 * A short bar through a point, with a label at that point, for a reading whose
 * position is the reading. Useful for labelling a single value on the plot. One
 * of the {@link PlotLayer} kinds a {@link PlotEntry} draws.
 *
 * @category Plots
 */
export interface PlotAnnotationLayer extends PlotLayerBase {
  /** Marks this layer as an annotation. */
  kind: "annotation";
  /** Where the annotation stands. */
  at: PlotPoint;
  /** The direction the bar is drawn in: `"x"`, the default, draws a horizontal tick and `"y"` a vertical one. A rule's `along` reads the other way: `along: "y"` draws a horizontal line at a value on the Y axis. */
  across?: "x" | "y";
  /** The words drawn beside it. */
  label?: string;
}

/**
 * Text pinned to a corner or an edge of the plot rather than to a point. The
 * widget keeps captions from overlapping as the plot resizes. Useful for
 * giving the operator a readout that belongs to the whole plot. One of the
 * {@link PlotLayer} kinds a {@link PlotEntry} draws.
 *
 * @category Plots
 */
export interface PlotCaptionLayer extends PlotLayerBase {
  /** Marks this layer as a caption. */
  kind: "caption";
  /** Which corner or edge of the plot the caption sits at. */
  anchor:
    | "top-left"
    | "top-right"
    | "bottom-left"
    | "bottom-right"
    | "left-edge"
    | "right-edge";
  /** The caption's words. */
  text: string;
  /** A small dim word above `text`, for a label/value pair. */
  caption?: string;
}

/**
 * A two-dimensional field sampled over a rectangle of the plot's data space:
 * the terrain under a landing site, a scan's coverage over a region, a flux
 * map. {@link PlotFieldLayer} varies along one axis only. Useful for showing
 * the operator the ground around a vessel. One of the {@link PlotLayer} kinds a
 * {@link PlotEntry} draws.
 *
 * `values` are raw, in the field's own unit; the widget scales them across the
 * grid's own range and picks the colours. Band edges are drawn as contour
 * lines, so close bands read as steep.
 *
 * A grid whose values are all equal draws flat. Do not contribute a grid with a
 * non-finite value in it: it would shift the scale of every other cell.
 *
 * @category Plots
 */
export interface PlotReliefLayer extends PlotLayerBase {
  /** Marks this layer as a relief. */
  kind: "relief";
  /** Row-major, exactly `size * size` finite samples, the first row along `bounds.y0`: the foot of the plot when its Y axis runs up. */
  values: readonly number[];
  /** The N of the NxN grid. */
  size: number;
  /** The data-space rectangle the grid spans, corner to corner. */
  bounds: { x0: number; y0: number; x1: number; y1: number };
  /** Discrete elevation bands. Defaults to 6. */
  bands?: number;
  /**
   * Colours by absolute height instead of across the values' own range: each band is this many metres of height, and the colours repeat up and down the ramp, so the same height is the same colour whatever else is drawn with it.
   */
  bandMetres?: number;
  /**
   * A state per value, one each, in the same order as `values`, for ground that is not plainly seen, drawn without changing the height it is coloured by or darkening it: `0` plain, `1` outside the view (desaturated), `2` hidden by terrain (desaturated and tinted red), `3` no data (flat grey), `4` nothing drawn (the plot's background shows, and the cell's value, which still has to be finite, sways neither the colours nor the cells beside it), `5` open water (one flat colour whatever the value, which sways nothing either). Defaults to plain everywhere.
   */
  veil?: readonly number[];
  /**
   * The colour of the body's own liquid (the `liquidColor` of its definition), a CSS colour, for the cells `veil` marks as open water: an identity colour, like a water layer's `tint`, not a status. The renderer keeps its hue and draws it at the brightness of the theme's water. Absent, those cells take the theme's own water colour.
   */
  waterTint?: string;
}

/**
 * Open water, drawn as a moving sea surface that reads as liquid at every zoom
 * and never as relief. The renderer animates it in real time and draws a still
 * frame where motion is reduced.
 *
 * The waves are fixed to the body, not to the plot: `origin` says where the
 * plot's own origin stands on it, so as a window follows a craft the sea slides
 * past with the ground. A plan view is shaded one flat cell at a time, on the
 * cells a relief of the same bounds is drawn on, so the sea is as coarse as the
 * land beside it.
 *
 * Useful for showing the operator where a vessel would meet the sea. One of the
 * {@link PlotLayer} kinds a {@link PlotEntry} draws.
 *
 * @category Plots
 */
export interface PlotWaterLayer extends PlotLayerBase {
  /** Marks this layer as water. */
  kind: "water";
  /**
   * How the sea is seen. `"plan"`: from above, the plot's x east and y north
   * of its origin, in metres. `"section"`: from the side, x metres along a
   * track and y height, with the still surface at `y = 0`; the surface rises
   * and falls with the waves and the water fills below it.
   */
  view: "plan" | "section";
  /** The data-space rectangle the sea covers, corner to corner. */
  bounds: { x0: number; y0: number; x1: number; y1: number };
  /** Where the plot's origin stands, metres east and north of the body's own origin. */
  origin: { east: number; north: number };
  /** In a section, the bearing the track runs on, degrees clockwise from north. */
  bearingDeg?: number;
  /** The body's surface gravity, m/s squared: it sets how fast each wave runs. */
  gravity: number;
  /**
   * The colour of the body's own liquid (the `liquidColor` of its definition), a CSS colour: an
   * identity colour, like a field's `tint`, not a status. The renderer keeps
   * its hue and draws it at the brightness of the theme's water, so the sea
   * stays as quiet as the tone's. Absent, the sea takes `tone`'s colour.
   */
  tint?: string;
  /**
   * The ground's heights over `bounds`, row-major from the northern row and
   * the western column, metres against the sea's surface: the sea is wherever
   * the ground lies below it. Judged on the same cells a relief of the same
   * bounds is drawn on, so a coast meets the land cell for cell. All of
   * `bounds` is sea when omitted.
   */
  sea?: { size: number; heights: readonly number[] };
  /**
   * In a section, the x positions the surface is sampled at, the same as the
   * ground beside it, so the waterline steps as the ground line does. Evenly
   * spaced when omitted.
   */
  samples?: readonly number[];
}

/**
 * One layer of a plot: a data series, a guide line, a shaded region, a field,
 * markers, labels, a caption, relief or open water. Useful for building up a
 * plot the operator reads at a glance. Listed in the `layers` of a
 * {@link PlotEntry}.
 *
 * Every position is in the plot's own data space, in the units of the
 * {@link PlotFrame}'s axes, never in pixels (apart from a marker's
 * `offsetPx`); the widget does the scaling, the
 * clipping and the drawing order. Every layer is coloured by its `tone`, never
 * by a colour, except a field's `tint`, a water layer's `tint` and a relief's
 * `waterTint`. A layer's `description` is the only
 * way it reaches the plot's accessible name.
 *
 * @category Plots
 */
export type PlotLayer =
  | PlotSeriesLayer
  | PlotRuleLayer
  | PlotRegionLayer
  | PlotFieldLayer
  | PlotMarkerLayer
  | PlotAnnotationLayer
  | PlotCaptionLayer
  | PlotReliefLayer
  | PlotWaterLayer;

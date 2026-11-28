import { latLonToMap } from "@ksp-gonogo/core";
import type { TrackSample } from "@ksp-gonogo/sitrep-client";
import {
  paintVesselMark,
  RANGE_MARK,
  RECKONING_MARK,
  splitAtPoleCrossings,
  wrapPathInView,
} from "@ksp-gonogo/ui-kit";
import type { EncounterKind } from "../shared/encounterKind";
import {
  SPREAD_STROKE_SCALE,
  visibleSpreadPoints,
} from "../shared/orbitSpread";
import {
  type Camera,
  cameraTransform,
  visibleWorldX,
  WORLD_H,
  WORLD_W,
  widestZoom,
  worldRepeats,
} from "./camera";
import {
  type BaseSurfaceLayer,
  baseSurfacePainted,
  paintBaseSurface,
} from "./paintBaseSurface";
import {
  DETAIL_SKETCH,
  deepZoomSketchAlpha,
  detailSketchAlpha,
} from "./pencilSketch";
import { clamp01, getTrajectoryStyle, lerp } from "./trajectoryStyle";
import type { InkSketch } from "./usePencilBase";
import type { TrajectoryPoint } from "./useTrajectoryBuffer";

/**
 * The sizes of the map's marks and tracks, in screen pixels. A map is a busy
 * ground and is read from across a room, so everything on it is half as large
 * again as the kit's own mark: the vessel, its crosshair, the forward tracks
 * and the markers at their ends. None of them scales with the zoom.
 */
export const MAP_MARK = {
  /** The vessel mark's radius: the kit's 4 px, half as large again. */
  radius: 6,
  crosshair: 12,
  crosshairWidth: 1.5,
  trackWidth: 2.25,
  trackDash: 6,
  /** The SOI ring's radius and the impact cross's half-size. */
  endMarker: 9,
  endMarkerDot: 2.25,
} as const;

/** Projects lat/lon (degrees) onto a canvas of the given size, per-body offset included. */
export type MapProjection = (
  w: number,
  h: number,
  lat: number,
  lon: number,
) => { x: number; y: number };

/**
 * Resolve a CSS custom property to a concrete colour for a `<canvas>` 2D
 * context, which cannot resolve `var(--...)` and paints black when handed one.
 */
export function canvasColor(
  el: HTMLElement,
  varName: string,
  fallback: string,
): string {
  const v = getComputedStyle(el).getPropertyValue(varName).trim();
  return v || fallback;
}

/**
 * A theme colour at a given strength, for a `<canvas>` 2D context: the custom
 * property is resolved on the canvas, then mixed with transparent. A property
 * the page does not define draws nothing.
 */
export function canvasTint(
  el: HTMLElement,
  varName: string,
  percent: number,
): string {
  const resolved = canvasColor(el, varName, "transparent");
  const strength = `${percent}`.concat("%");
  return `color-mix(in srgb, ${resolved} ${strength}, transparent)`;
}

/** Sizes a canvas to the container and returns its 2D context, or `null` where the platform has none. */
export function sizedContext(
  canvas: HTMLCanvasElement,
  w: number,
  h: number,
): CanvasRenderingContext2D | null {
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  return canvas.getContext("2d");
}

/**
 * The base surface: panel fill, the composited texture and layers, then the
 * graticule. Leaves the context in screen space.
 */
export function paintMapBase(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  {
    w,
    h,
    camera,
    textureImage,
    sketch,
    inkSketch,
    bodyColor,
    suppressVanilla,
    layers,
  }: Readonly<{
    w: number;
    h: number;
    camera: Camera;
    textureImage: CanvasImageSource | null;
    sketch?: CanvasImageSource | null;
    /** The close-zoom sketch, drawn in place of `sketch` once it is ready. */
    inkSketch?: InkSketch | null;
    bodyColor: string | undefined;
    suppressVanilla: boolean;
    layers: readonly BaseSurfaceLayer[];
  }>,
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = canvasColor(canvas, "--color-surface-panel", "#0d0d0d");
  ctx.fillRect(0, 0, w, h);

  // Keyed off paintBaseSurface's own predicate so the grid cannot disagree with what was painted.
  const surfacePainted = baseSurfacePainted({
    textureImage,
    sketch,
    bodyColor,
    suppressVanilla,
    layers,
  });
  for (const shift of worldRepeats(0, WORLD_W, camera, w)) {
    ctx.setTransform(...cameraTransform(camera, w, h, shift));
    paintBaseSurface(ctx, {
      textureImage,
      wash: canvasTint(canvas, "--color-shadow", 25),
      sketch,
      inkSketch:
        inkSketch?.coarse != null
          ? {
              coarse: inkSketch.coarse,
              fine: inkSketch.canvas,
              paper: inkSketch.paper,
              alpha: detailSketchAlpha(camera.zoom / widestZoom(w)),
              shown: deepZoomSketchAlpha(
                (camera.zoom * WORLD_W) / DETAIL_SKETCH.width,
              ),
            }
          : null,
      bodyColor,
      suppressVanilla,
      layers,
      worldW: WORLD_W,
      worldH: WORLD_H,
    });

    // lineWidth compensates for zoom so grid lines stay 1 screen pixel.
    ctx.strokeStyle = surfacePainted
      ? canvasTint(canvas, "--color-highlight", 5)
      : canvasColor(canvas, "--color-surface-raised", "#1a1a1a");
    ctx.lineWidth = 1 / camera.zoom;
    for (let lat30 = -60; lat30 <= 60; lat30 += 30) {
      const { y } = latLonToMap(lat30, 0, WORLD_W, WORLD_H);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(WORLD_W, y);
      ctx.stroke();
    }
    for (let lon30 = -150; lon30 <= 180; lon30 += 30) {
      const { x } = latLonToMap(0, lon30, WORLD_W, WORLD_H);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, WORLD_H);
      ctx.stroke();
    }

    ctx.strokeStyle = surfacePainted
      ? canvasTint(canvas, "--color-highlight", 15)
      : canvasColor(canvas, "--color-border-subtle", "#2a2a2a");
    ctx.lineWidth = 1.5 / camera.zoom;
    const { y: eqY } = latLonToMap(0, 0, WORLD_W, WORLD_H);
    ctx.beginPath();
    ctx.moveTo(0, eqY);
    ctx.lineTo(WORLD_W, eqY);
    ctx.stroke();
    const { x: pmX } = latLonToMap(0, 0, WORLD_W, WORLD_H);
    ctx.beginPath();
    ctx.moveTo(pmX, 0);
    ctx.lineTo(pmX, WORLD_H);
    ctx.stroke();
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/**
 * Stroke a track's runs with one fade continuous across the whole list, each
 * run carried across the antimeridian and drawn in every repeat of the world
 * in view. Caller owns the transform, lineWidth and dash.
 */
function drawFadedSegments(
  ctx: CanvasRenderingContext2D,
  segments: readonly TrackSample[][],
  toMap: MapProjection,
  rgb: readonly [number, number, number],
  view: Readonly<{ min: number; max: number }>,
): void {
  const total = segments.reduce((sum, seg) => sum + seg.length, 0);
  if (total === 0) return;
  const [r, g, b] = rgb;
  let globalIndex = 0;
  for (const segment of segments) {
    const projected = segment.map((sample, i) => ({
      ...toMap(WORLD_W, WORLD_H, sample.lat, sample.lon),
      t: (globalIndex + i) / Math.max(1, total - 1),
    }));
    for (const copy of wrapPathInView(projected, WORLD_W, view.min, view.max)) {
      for (let i = 1; i < copy.length; i++) {
        const alpha = Math.max(0.15, 1 - 0.85 * copy[i].t);
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(copy[i - 1].x, copy[i - 1].y);
        ctx.lineTo(copy[i].x, copy[i].y);
        ctx.stroke();
      }
    }
    globalIndex += segment.length;
  }
}

function lastSample(segments: readonly TrackSample[][]): TrackSample | null {
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    if (seg.length > 0) return seg[seg.length - 1];
  }
  return null;
}

/**
 * The forward tracks and their markers, in world space so they pan and zoom
 * with the map: the current-orbit prediction, each planned manoeuvre over it,
 * the SOI ring and the impact cross.
 */
export function paintPrediction(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  {
    w,
    h,
    camera,
    predictionSegments,
    maneuverSegments,
    adjustedMap,
    encounterKind,
    impactLat,
    impactLon,
  }: Readonly<{
    w: number;
    h: number;
    camera: Camera;
    predictionSegments: readonly TrackSample[][];
    maneuverSegments: readonly TrackSample[][][];
    adjustedMap: MapProjection;
    encounterKind: EncounterKind | null;
    impactLat: number | undefined;
    impactLon: number | undefined;
  }>,
): void {
  ctx.clearRect(0, 0, w, h);

  const hasMain = predictionSegments.length > 0;
  const hasManeuvers = maneuverSegments.some((s) => s.length > 0);
  if (!hasMain && !hasManeuvers) return;

  ctx.setTransform(...cameraTransform(camera, w, h));
  // Compensate stroke + dash for camera zoom so they stay visually consistent at any scale.
  ctx.lineWidth = MAP_MARK.trackWidth / camera.zoom;
  ctx.setLineDash([
    MAP_MARK.trackDash / camera.zoom,
    MAP_MARK.trackDash / camera.zoom,
  ]);

  const view = visibleWorldX(camera, w);
  // Current-orbit prediction: amber, faded proportional to time from now.
  drawFadedSegments(ctx, predictionSegments, adjustedMap, [255, 180, 64], view);

  // Planned maneuvers: cyan, drawn over the main prediction.
  for (const segments of maneuverSegments) {
    drawFadedSegments(ctx, segments, adjustedMap, [64, 200, 255], view);
  }

  ctx.setLineDash([]);

  // SOI marker: the track ends where its patch does, so the last sample is the ground point at the transition.
  const last = encounterKind === null ? null : lastSample(predictionSegments);
  if (last !== null && Number.isFinite(last.lat) && Number.isFinite(last.lon)) {
    const { x, y: ey } = adjustedMap(WORLD_W, WORLD_H, last.lat, last.lon);
    const r = MAP_MARK.endMarker / camera.zoom;
    ctx.strokeStyle =
      encounterKind === "encounter"
        ? canvasTint(canvas, "--color-diagram-encounter", 90)
        : canvasTint(canvas, "--color-diagram-flyby", 90);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = MAP_MARK.trackWidth / camera.zoom;
    for (const shift of worldRepeats(x, x, camera, w, MAP_MARK.endMarker)) {
      const ex = x + shift;
      ctx.beginPath();
      ctx.arc(ex, ey, r, 0, Math.PI * 2);
      ctx.stroke();
      // Inner dot so the ring is legible even at low zoom.
      ctx.beginPath();
      ctx.arc(ex, ey, MAP_MARK.endMarkerDot / camera.zoom, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (impactLat !== undefined && impactLon !== undefined) {
    const { x, y: iy } = adjustedMap(WORLD_W, WORLD_H, impactLat, impactLon);
    const crossSize = MAP_MARK.endMarker / camera.zoom;
    ctx.strokeStyle = canvasTint(canvas, "--color-diagram-impact", 90);
    ctx.lineWidth = MAP_MARK.trackWidth / camera.zoom;
    for (const shift of worldRepeats(x, x, camera, w, MAP_MARK.endMarker)) {
      const ix = x + shift;
      ctx.beginPath();
      ctx.moveTo(ix - crossSize, iy - crossSize);
      ctx.lineTo(ix + crossSize, iy + crossSize);
      ctx.moveTo(ix + crossSize, iy - crossSize);
      ctx.lineTo(ix - crossSize, iy + crossSize);
      ctx.stroke();
    }
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/**
 * How wide a stretch of the flown trail is on screen, from the width its style
 * gives it (1 in vacuum, up to about 8 deep in the air at speed). Between two
 * thirds of the forward track's width and twice it, so the trail sits in
 * proportion with the dashed track beside it at every zoom.
 */
export function trailScreenWidth(styleWidth: number): number {
  return MAP_MARK.trackWidth * lerp(2 / 3, 2, clamp01((styleWidth - 1) / 7));
}

/**
 * The flown trail, drawn from its points in world space so it pans and zooms
 * with the map, carried across the antimeridian and drawn in every repeat of
 * the world in view, broken only where it flies over a pole. Each stretch is
 * in the colour and weight its flight regime gives it. The weight is a width
 * on screen: the stroke is divided by the zoom, as the forward track's is, so
 * the trail's shape grows with the map and its line does not.
 */
export function paintTrail(
  ctx: CanvasRenderingContext2D,
  {
    w,
    h,
    camera,
    points,
    adjustedMap,
    hasAtmosphere,
    maxAtmosphere,
  }: Readonly<{
    w: number;
    h: number;
    camera: Camera;
    points: readonly TrajectoryPoint[];
    adjustedMap: MapProjection;
    hasAtmosphere: boolean | undefined;
    maxAtmosphere: number | undefined;
  }>,
): void {
  ctx.clearRect(0, 0, w, h);
  if (points.length < 2) return;
  ctx.setTransform(...cameraTransform(camera, w, h));
  const view = visibleWorldX(camera, w);
  for (const run of splitAtPoleCrossings(points)) {
    const projected = run.map((point) => ({
      ...adjustedMap(WORLD_W, WORLD_H, point.lat, point.lon),
      point,
    }));
    for (const copy of wrapPathInView(projected, WORLD_W, view.min, view.max)) {
      for (let i = 1; i < copy.length; i++) {
        const to = copy[i].point;
        const style = getTrajectoryStyle({
          alt: to.alt,
          maxAtmosphere: maxAtmosphere ?? 100_000,
          hasAtmosphere: hasAtmosphere ?? false,
          q: to.q,
          mach: to.mach,
          speed: to.speed,
          vSpeed: to.vSpeed,
        });
        const [r, g, b] = style.color;
        // The kit's standard for a range: the part after the moment on screen is the same line, dimmer and thinner.
        const part = RANGE_MARK[to.ahead ? "ahead" : "reached"];
        ctx.strokeStyle = `rgba(${r},${g},${b},${style.alpha * part.alpha})`;
        ctx.lineWidth =
          (trailScreenWidth(style.width) * part.width) / camera.zoom;
        ctx.beginPath();
        ctx.moveTo(copy[i - 1].x, copy[i - 1].y);
        ctx.lineTo(copy[i].x, copy[i].y);
        ctx.stroke();
      }
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/**
 * The vessel's mark and crosshair at a screen-space point, for a position that
 * is a reading of now. A held or modelled one is drawn by the kit's
 * `paintVesselPositions` with {@link paintCrosshair} behind it.
 */
export function paintVesselMarker(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
): void {
  paintCrosshair(canvas, ctx, x, y, false);
  // A map is ocean, land, desert and ice, so the mark takes its keyline here.
  paintVesselMark(canvas, ctx, "current", x, y, MAP_MARK.radius, {
    keyline: true,
  });
}

/**
 * The band of ground the craft may be on, as a thick line through `points` in
 * screen pixels, in the colour of a modelled position. Nothing is drawn where
 * the line is shorter than a pixel.
 */
export function paintSpread(
  ctx: CanvasRenderingContext2D,
  points: readonly { x: number; y: number }[],
): void {
  const drawn = visibleSpreadPoints(points, 1);
  if (drawn === null) return;
  ctx.save();
  ctx.beginPath();
  drawn.forEach((p, i) => {
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  ctx.strokeStyle = RECKONING_MARK.modelled.color;
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = MAP_MARK.trackWidth * SPREAD_STROKE_SCALE;
  ctx.lineCap = "butt";
  ctx.lineJoin = "round";
  ctx.setLineDash([]);
  ctx.stroke();
  ctx.restore();
}

/** The crosshair through a position: solid for a current one, dashed where it is held. */
export function paintCrosshair(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  held: boolean,
): void {
  ctx.strokeStyle = canvasTint(canvas, "--color-accent-fg", 60);
  ctx.lineWidth = MAP_MARK.crosshairWidth;
  ctx.setLineDash(held ? [3, 3] : []);
  const cross = MAP_MARK.crosshair;
  ctx.beginPath();
  ctx.moveTo(x - cross, y);
  ctx.lineTo(x + cross, y);
  ctx.moveTo(x, y - cross);
  ctx.lineTo(x, y + cross);
  ctx.stroke();
  ctx.setLineDash([]);
}

import { getAugmentsForSlot } from "@ksp-gonogo/core";
import type { TrackSample } from "@ksp-gonogo/sitrep-client";
import type { Value } from "@ksp-gonogo/sitrep-sdk";
import { paintVesselPositions } from "@ksp-gonogo/ui-kit";
import { type RefObject, useEffect, useRef, useState } from "react";
import type { EncounterKind } from "../shared/encounterKind";
import {
  type Camera,
  nearestRepeatX,
  WORLD_H,
  WORLD_W,
  worldRepeats,
  worldToScreen,
} from "./camera";
import {
  MAP_MARK,
  type MapProjection,
  paintCrosshair,
  paintMapBase,
  paintPrediction,
  paintSpread,
  paintTrail,
  paintVesselMarker,
  sizedContext,
} from "./canvasPaint";
import type { GroundPoint } from "./modelledSpread";
import { groupBaseLayersByUplink } from "./orderBaseLayers";
import type { BaseSurfaceLayer } from "./paintBaseSurface";
import type { useBaseLayers } from "./useBaseLayers";
import type { ModelledPosition } from "./useModelledPosition";
import {
  baseIsSketch,
  useDetailPencilBase,
  usePencilBase,
} from "./usePencilBase";
import type { TrajectoryPoint } from "./useTrajectoryBuffer";
import { shouldSuppressVanillaBase } from "./vanillaSuppression";

interface MapPaintingInputs {
  containerSize: { w: number; h: number } | null;
  camera: Camera;
  /** The body's name, which seeds the sketch so it draws the same on every screen. */
  bodyId: string | undefined;
  bodyTexture: string | undefined;
  bodyColor: string | undefined;
  /** How finely the body's pencil map is drawn, 0 to 1. */
  bodyDetail: number;
  /** Whether the body has a liquid ocean, which the pencil map runs its coastline round. */
  bodyHasOcean: boolean | undefined;
  /** Whether the save has reached this body; `false` shows the sketch in place of the texture where no base layer is active. */
  bodyVisited: boolean | undefined;
  baseLayers: ReturnType<typeof useBaseLayers>;
  /** The flown trail's buffer, newest last, and a count that moves whenever its content does. */
  trajectoryRef: RefObject<TrajectoryPoint[]>;
  trajectoryCount: number;
  hasAtmosphere: boolean | undefined;
  maxAtmosphere: number | undefined;
  vesselOnThisBody: boolean;
  predictionSegments: TrackSample[][];
  maneuverSegments: TrackSample[][][];
  impactLat: number | undefined;
  impactLon: number | undefined;
  adjustedMap: MapProjection;
  encounterKind: EncounterKind | null;
  lat: Value<"°"> | undefined;
  lon: Value<"°"> | undefined;
  /** See `MapTelemetry.positionHeld`. */
  positionHeld: boolean;
  /** See `MapTelemetry.modelledPosition`. */
  modelledPosition: ModelledPosition | null;
  /** See `MapTelemetry.statedSpread`. */
  statedSpread: readonly GroundPoint[] | null;
}

/**
 * The body's texture, loaded once per body so camera changes do not reload it. `textureReady` is true once the load has settled, with or without a picture, so the map paints either way; `textureImage` is the picture, or null when there is none.
 */
export function useBodyTexture(bodyTexture: string | undefined) {
  const [settled, setSettled] = useState<{
    src: string;
    image: HTMLImageElement | null;
  } | null>(null);

  /*
   * The settled load is one state value naming its own source, never a flag
   * reset by the effect and set again by `onload`: an image already cached can
   * settle before React commits the reset, the two updates batch to "no
   * change", and the map is never repainted with the picture.
   */
  useEffect(() => {
    if (!bodyTexture) return;
    const img = new Image();
    // A load that finishes after the body changed must not install the old body's texture.
    let current = true;
    img.onload = () => {
      if (current) setSettled({ src: bodyTexture, image: img });
    };
    img.onerror = () => {
      if (current) setSettled({ src: bodyTexture, image: null });
    };
    img.src = bodyTexture;
    return () => {
      current = false;
    };
  }, [bodyTexture]);

  if (!bodyTexture) return { textureImage: null, textureReady: true };
  const ready = settled?.src === bodyTexture;
  return {
    textureImage: ready ? settled.image : null,
    textureReady: ready,
  };
}

/** Marks the canvas with what it has still to draw, which holds a docs picture back until it is there. */
function markDrawing(canvas: HTMLCanvasElement, what: string | false): void {
  if (what === false) delete canvas.dataset.drawing;
  else canvas.dataset.drawing = what;
}

/**
 * Keeps the five stacked map canvases painted: base surface, overlay, the
 * flown trail, the forward tracks and the vessel marker, each in every repeat
 * of the world in view. Returns the refs to
 * mount them on, and whether the vessel marker is drawn.
 */
export function useMapPainting({
  containerSize,
  camera,
  bodyId,
  bodyTexture,
  bodyColor,
  bodyDetail,
  bodyHasOcean,
  bodyVisited,
  baseLayers,
  trajectoryRef,
  trajectoryCount,
  hasAtmosphere,
  maxAtmosphere,
  vesselOnThisBody,
  predictionSegments,
  maneuverSegments,
  impactLat,
  impactLon,
  adjustedMap,
  encounterKind,
  lat,
  lon,
  positionHeld,
  modelledPosition,
  statedSpread,
}: Readonly<MapPaintingInputs>) {
  const baseRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const dataRef = useRef<HTMLCanvasElement>(null);
  const persistentDataRef = useRef<HTMLCanvasElement>(null);
  const predictionRef = useRef<HTMLCanvasElement>(null);

  const { textureImage, textureReady } = useBodyTexture(bodyTexture);
  const { sketch: detailSketch, building: sketchBuilding } =
    useDetailPencilBase(
      textureImage,
      bodyId,
      bodyDetail,
      textureImage !== null &&
        baseIsSketch(
          bodyVisited,
          getAugmentsForSlot("ground-track.base").length > 0,
        ),
      bodyHasOcean,
    );
  const pencil = usePencilBase(
    textureImage,
    bodyId,
    bodyDetail,
    containerSize?.w,
    bodyHasOcean,
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: baseLayers.version bumps when the ground-track.base slot supplies (or withdraws) a canvas; the canvas reference is stable across mutations (tracked via a ref rather than state), so we depend on the version to trigger a redraw
  useEffect(() => {
    const canvas = baseRef.current;
    if (!canvas) return;
    // The attribute names the paint the canvas shows; a body whose picture is still loading has not been drawn yet.
    if (!textureReady) canvas.dataset.mapBase = "pending";
    // Said here and not in the markup, so the mark comes off with the paint it is about and not a frame before it.
    markDrawing(
      canvas,
      textureReady
        ? sketchBuilding && "the fine sketch of the surface"
        : "the surface picture",
    );
    if (!containerSize || !textureReady) return;
    const { w, h } = containerSize;
    const ctx = sizedContext(canvas, w, h);
    if (!ctx) return;

    // Stackable layers composite in draw order over the stock texture. Suppression needs the suppressing augment's Domain live and withholds the real texture; the sketch stays as the base.
    const activeBaseAugments = getAugmentsForSlot("ground-track.base");
    /* A Domain that has not answered counts as live until it says otherwise. */
    const mayBeLive = (id: string) =>
      baseLayers.suppressionAvailabilityRef.current.get(id) === true ||
      baseLayers.suppressionPendingRef.current.has(id);
    const suppressVanilla = shouldSuppressVanillaBase(
      activeBaseAugments.map((a) => ({
        suppressesVanillaBase: a.suppressesVanillaBase,
        available: mayBeLive(a.id),
      })),
    );
    const layers: BaseSurfaceLayer[] = [];
    for (const augment of groupBaseLayersByUplink(activeBaseAugments)) {
      const layerCanvas = baseLayers.canvasesRef.current.get(augment.id);
      if (layerCanvas) layers.push({ id: augment.id, canvas: layerCanvas });
    }
    const baseAugmentActive =
      layers.length > 0 || activeBaseAugments.some((a) => mayBeLive(a.id));
    const sketch = baseIsSketch(bodyVisited, baseAugmentActive) ? pencil : null;
    paintMapBase(canvas, ctx, {
      w,
      h,
      camera,
      textureImage,
      sketch,
      inkSketch: sketch ? detailSketch : null,
      bodyColor,
      suppressVanilla,
      layers,
    });
    canvas.dataset.mapBase = textureImage ? "textured" : "plain";
  }, [
    containerSize,
    camera,
    textureReady,
    textureImage,
    pencil,
    detailSketch,
    sketchBuilding,
    bodyVisited,
    bodyColor,
    baseLayers.version,
  ]);

  // The overlay canvas is cleared only: coverage is a paint gate handed to base augments, not a drawn overlay.
  useEffect(() => {
    const canvas = overlayRef.current;
    if (!canvas || !containerSize) return;
    const { w, h } = containerSize;
    const ctx = sizedContext(canvas, w, h);
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
  }, [containerSize]);

  // trajectoryCount drives the redraw: the buffer's ref is stable but its content is not.
  // biome-ignore lint/correctness/useExhaustiveDependencies: trajectoryCount triggers the redraw when the buffer's content changes
  useEffect(() => {
    const canvas = persistentDataRef.current;
    if (!canvas || !containerSize) return;
    const { w, h } = containerSize;
    const ctx = sizedContext(canvas, w, h);
    if (!ctx) return;
    paintTrail(ctx, {
      w,
      h,
      camera,
      // The trail is the vessel's track, meaningless projected through another body's frame.
      points: vesselOnThisBody ? (trajectoryRef.current ?? []) : [],
      adjustedMap,
      hasAtmosphere,
      maxAtmosphere,
    });
  }, [
    containerSize,
    camera,
    trajectoryCount,
    vesselOnThisBody,
    adjustedMap,
    hasAtmosphere,
    maxAtmosphere,
  ]);

  useEffect(() => {
    const canvas = predictionRef.current;
    if (!canvas || !containerSize) return;
    const { w, h } = containerSize;
    const ctx = sizedContext(canvas, w, h);
    if (!ctx) return;
    paintPrediction(canvas, ctx, {
      w,
      h,
      camera,
      predictionSegments,
      maneuverSegments,
      adjustedMap,
      encounterKind,
      impactLat,
      impactLon,
    });
  }, [
    containerSize,
    camera,
    predictionSegments,
    maneuverSegments,
    impactLat,
    impactLon,
    adjustedMap,
    encounterKind,
  ]);

  // Only on the vessel's own body, and never with a NaN position.
  const vesselMarked =
    vesselOnThisBody &&
    lat !== undefined &&
    lon !== undefined &&
    lat.isFinite() &&
    lon.isFinite();

  useEffect(() => {
    const canvas = dataRef.current;
    if (!canvas || !containerSize) return;
    const { w, h } = containerSize;
    const ctx = sizedContext(canvas, w, h);
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);

    if (!vesselMarked || lat === undefined || lon === undefined) return;
    const { x: wx, y: wy } = adjustedMap(
      WORLD_W,
      WORLD_H,
      lat.magnitude,
      lon.magnitude,
    );
    // The modelled position sits in the same repeat of the world as the held one beside it.
    const modelled =
      modelledPosition === null
        ? undefined
        : adjustedMap(
            WORLD_W,
            WORLD_H,
            modelledPosition.lat,
            modelledPosition.lon,
          );
    const margin = MAP_MARK.crosshair + MAP_MARK.radius;
    for (const shift of worldRepeats(wx, wx, camera, w, margin)) {
      const { x, y } = worldToScreen(wx + shift, wy, camera, w, h);
      if (modelled === undefined && !positionHeld) {
        // The ground the reading's own bands allow, under the marker, in the repeat of the world the marker is in.
        if (statedSpread) {
          paintSpread(
            ctx,
            statedSpread.map((g) => {
              const m = adjustedMap(WORLD_W, WORLD_H, g.lat, g.lon);
              return worldToScreen(
                nearestRepeatX(m.x, wx) + shift,
                m.y,
                camera,
                w,
                h,
              );
            }),
          );
        }
        paintVesselMarker(canvas, ctx, x, y);
        continue;
      }
      // The observation is held wherever it is not the current marker: the kit draws it as the held square, beside a modelled position where there is one.
      paintCrosshair(canvas, ctx, x, y, true);
      if (modelled !== undefined && modelledPosition?.spread) {
        // Each point in the repeat of the world nearest the modelled one, so a stretch across the antimeridian stays one line.
        paintSpread(
          ctx,
          modelledPosition.spread.map((g) => {
            const m = adjustedMap(WORLD_W, WORLD_H, g.lat, g.lon);
            return worldToScreen(
              nearestRepeatX(m.x, modelled.x) +
                (nearestRepeatX(modelled.x, wx) - modelled.x) +
                shift,
              m.y,
              camera,
              w,
              h,
            );
          }),
        );
      }
      const modelledAt =
        modelled === undefined
          ? undefined
          : worldToScreen(
              nearestRepeatX(modelled.x, wx) + shift,
              modelled.y,
              camera,
              w,
              h,
            );
      paintVesselPositions(
        canvas,
        ctx,
        { held: { x, y }, modelled: modelledAt },
        MAP_MARK.radius,
        { keyline: true },
      );
    }
  }, [
    containerSize,
    camera,
    lat,
    lon,
    adjustedMap,
    vesselMarked,
    positionHeld,
    modelledPosition,
    statedSpread,
  ]);

  return {
    baseRef,
    overlayRef,
    dataRef,
    persistentDataRef,
    predictionRef,
    vesselMarked,
  };
}

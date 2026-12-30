import type { ComponentProps } from "@ksp-gonogo/core";
import {
  AugmentSlot,
  defineTopicManifest,
  getAugmentsForSlot,
  latLonToMap,
  registerComponent,
} from "@ksp-gonogo/core";
import { useBodyTextureUrl } from "@ksp-gonogo/data";
import { Switch } from "@ksp-gonogo/ui";
import {
  declinedState,
  derivedMarking,
  MapLegend,
  MapLegendKey,
  Panel,
  PanZoomViewport,
  RECKONING_MARK,
  ReadoutCaption,
  Section,
  Tooltip,
  WidgetScopeProvider,
} from "@ksp-gonogo/ui-kit";
import { useCallback, useEffect, useMemo, useState } from "react";
import { OrbitalEventChips } from "../shared/OrbitalEventChips";
import { groundTrackActions, useGroundTrackActions } from "./actions";
import { CompactGroundTrack } from "./CompactGroundTrack";
import {
  followZoom,
  nearestRepeatX,
  pathBox,
  WORLD_H,
  WORLD_W,
  worldToScreen,
  zoomBounds,
} from "./camera";
import {
  BaseCanvas,
  BodyLabel,
  CANVAS_CONTAINER,
  DataCanvas,
  MapBody,
  MapFrame,
  MapOuter,
  NoSignal,
  OverlayAugmentLayer,
  OverlayCanvas,
  PersistentDataCanvas,
  PredictedAugmentLayer,
  PredictionCanvas,
  ToolbarRow,
} from "./GroundTrack.styles";
import { GroundTrackConfigComponent } from "./GroundTrackConfig";
import { MapPoiLayer } from "./MapPoiLayer";
import type {
  GroundTrackScope,
  MapBaseLayerContext,
  MapOverlayContext,
} from "./slots";
import {
  LANDING_SPREAD_RAMP,
  TrackAnnotations,
  type TrackKeys,
} from "./TrackAnnotations";
import type { GroundTrackConfig } from "./types";
import { useBaseLayers } from "./useBaseLayers";
import { useCamera } from "./useCamera";
import { useCoverageGate } from "./useCoverageGate";
import { useGroundTrackPrediction } from "./useGroundTrackPrediction";
import { useMapPainting } from "./useMapPainting";
import { useMapResize } from "./useMapResize";
import { useMapTelemetry } from "./useMapTelemetry";
import { useSeriesTrail } from "./useSeriesTrail";
import { useTrajectoryBuffer } from "./useTrajectoryBuffer";
import {
  VanillaHoldProbe,
  VanillaSuppressionProbe,
} from "./VanillaSuppressionProbe";
// Side-effect only: registers the vanilla POI provider MapPoiLayer renders.
import "./flagPoiProvider";
import "./vanillaPoiProvider";
import read from "./ground-track.declarations.g";

export type { GroundTrackActions } from "./actions";
export type {
  GroundTrackScope,
  MapBaseLayerContext,
  MapOverlayContext,
} from "./slots";

/** The share of the map a framed path fills, which leaves room around it for its marks. */
const PATH_FILL = 0.6;

const topics = defineTopicManifest({
  /* Only the bodies are required: with no vessel the map shows the home body, and a required vessel Topic would put the dashboard's "No active vessel" in its place. `trackingStation.bodies` is matched by the name the running game reports, not the bundled stock table. `vessel.orbit` also carries the next apsis the chip row solves from its elements. */
  channels: ["trackingStation.bodies"],
  optionalChannels: read.optionalChannels,
  fields: [
    "vessel.flight.latitude",
    "vessel.flight.longitude",
    "vessel.flight.altitudeAsl",
    "vessel.flight.altitudeTerrain",
    "vessel.flight.verticalSpeed",
    "vessel.flight.surfaceSpeed",
    "vessel.flight.dynamicPressureKPa",
    "vessel.flight.mach",
    "vessel.maneuver.nodes",
    "vessel.identity.parentBodyIndex",
    "vessel.identity.situation",
    "vessel.orbit.patches",
    "vessel.orbit.encounter",
    "vessel.orbit.mu",
    "vessel.orbit.horizon",
  ],
});

function GroundTrackComponent({
  config,
  w,
  h,
}: Readonly<ComponentProps<GroundTrackConfig>>) {
  const trajectoryLength = config?.trajectoryLength ?? 2000;
  const predictionEnabled = config?.showPrediction ?? true;
  const bodyOverride = config?.bodyOverride;
  // Vanilla POIs are reference points, not an opt-in feature: default on.
  const showPois = config?.showPois ?? true;

  const [trackKeys, setTrackKeys] = useState<TrackKeys>({
    predictedSpread: false,
    landingSpread: false,
  });
  const telemetry = useMapTelemetry(bodyOverride);
  const {
    lat,
    lon,
    speed,
    body,
    targetBodyId,
    vesselOnThisBody,
    encounterKind,
    latNumber,
    lonNumber,
  } = telemetry;

  const { outerRef, containerSize } = useMapResize();
  const {
    camera,
    setCamera,
    baseZoom,
    viewMode,
    setViewMode,
    handMoved,
    panZoom,
  } = useCamera(containerSize);

  useGroundTrackActions({
    viewMode,
    setViewMode,
    setCamera,
    baseZoom,
    containerSize,
  });

  const liveTrail = useTrajectoryBuffer({
    lat: latNumber,
    lon: lonNumber,
    altSea: telemetry.altSea,
    q: telemetry.q,
    mach: telemetry.mach,
    speed,
    vSpeed: telemetry.vSpeed,
    trajectoryLength,
    track: `${telemetry.vesselId ?? ""} over ${targetBodyId ?? ""}`,
  });
  const seriesTrail = useSeriesTrail();
  const { trajectoryRef, trajectoryCount } = seriesTrail ?? liveTrail;
  // A path known whole ends where it ends; only a live vessel's impact is worked out from its orbit.
  const impactLat = seriesTrail ? seriesTrail.impact?.lat : telemetry.impactLat;
  const impactLon = seriesTrail ? seriesTrail.impact?.lon : telemetry.impactLon;

  const baseLayers = useBaseLayers();

  // Per-augment settings off the saved config; `undefined` means no overrides.
  const augmentSettings: Record<string, Record<string, unknown>> | undefined =
    config?.augmentSettings;

  // Zero registered coverage sources means paint fully open, not paint nothing.
  const coverageGate = useCoverageGate(targetBodyId, augmentSettings);

  // Per-body coordinate offsets: applied in both world canvas and screen space
  const adjustedMap = useCallback(
    (canvasW: number, canvasH: number, rawLat: number, rawLon: number) => {
      const lonOff = body?.longitudeOffset ?? 0;
      const latOff = body?.latitudeOffset ?? 0;
      const adjLon = ((((rawLon + lonOff + 180) % 360) + 360) % 360) - 180;
      const adjLat = Math.max(-90, Math.min(90, rawLat + latOff));
      return latLonToMap(adjLat, adjLon, canvasW, canvasH);
    },
    [body?.latitudeOffset, body?.longitudeOffset],
  );

  /*
   * A path known whole is framed when it arrives: the map moves to hold the
   * path and where it ends, as close as the map zooms. Once the operator has
   * moved the map by hand it stays where they put it.
   */
  const pathEnd = trajectoryRef.current.at(-1);
  const seriesKey = seriesTrail
    ? `${trajectoryCount}:${pathEnd?.lat}:${pathEnd?.lon}`
    : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the path is read from its ref when its key changes
  useEffect(() => {
    const points = trajectoryRef.current;
    if (!seriesKey || handMoved || !containerSize || points.length < 2) return;
    const { minX, maxX, minY, maxY } = pathBox(
      points.map((p) => adjustedMap(WORLD_W, WORLD_H, p.lat, p.lon)),
    );
    const fit = Math.min(
      containerSize.w / Math.max(maxX - minX, 1e-6),
      containerSize.h / Math.max(maxY - minY, 1e-6),
    );
    const { min, max } = zoomBounds(baseZoom);
    setCamera({
      zoom: Math.min(max, Math.max(min, fit * PATH_FILL)),
      panX: (minX + maxX) / 2,
      panY: (minY + maxY) / 2,
    });
  }, [seriesKey, handMoved, containerSize?.w, containerSize?.h, baseZoom]);

  useEffect(() => {
    if (
      viewMode !== "follow" ||
      latNumber === undefined ||
      lonNumber === undefined
    )
      return;
    const { x: wx, y: wy } = adjustedMap(
      WORLD_W,
      WORLD_H,
      latNumber,
      lonNumber,
    );
    // An unknown speed leaves the zoom where it is rather than claiming the craft is stationary.
    setCamera((prev) => ({
      zoom: speed === undefined ? prev.zoom : followZoom(speed, baseZoom),
      panX: wx,
      panY: wy,
    }));
  }, [viewMode, latNumber, lonNumber, speed, adjustedMap, baseZoom, setCamera]);

  const {
    predictionSegments,
    maneuverSegments,
    declined: trackDeclined,
  } = useGroundTrackPrediction({
    enabled: predictionEnabled && telemetry.predictable,
    trajectory: telemetry.trajectory,
    orbitPatches: telemetry.orbitPatches,
    maneuverNodes: telemetry.maneuverNodes,
    targetBodyId,
    universalTime: telemetry.universalTime,
  });

  const bodyTexture = useBodyTextureUrl(targetBodyId) ?? undefined;

  const {
    baseRef,
    overlayRef,
    dataRef,
    persistentDataRef,
    predictionRef,
    vesselMarked,
  } = useMapPainting({
    containerSize,
    camera,
    bodyId: targetBodyId,
    bodyTexture,
    bodyColor: body?.color,
    bodyDetail: telemetry.bodyDetail,
    bodyHasOcean: body?.hasOcean,
    bodyVisited: telemetry.bodyVisited,
    baseLayers,
    trajectoryRef,
    trajectoryCount,
    hasAtmosphere: body?.hasAtmosphere,
    maxAtmosphere: body?.maxAtmosphere,
    vesselOnThisBody,
    predictionSegments,
    maneuverSegments,
    impactLat,
    impactLon,
    adjustedMap,
    encounterKind,
    lat,
    lon,
    positionHeld: telemetry.positionHeld,
    modelledPosition: telemetry.modelledPosition,
    statedSpread: telemetry.statedSpread,
  });

  const displayName = body?.name ?? targetBodyId;

  // Too small to read the canvas: collapse to a lat/lon readout.
  const cols = w ?? 12;
  const rows = h ?? 18;
  const showMap = rows >= 6 && cols >= 6;
  const showToolbarChips = showMap && cols >= 8;
  const showFollowToggle = showMap && cols >= 9;
  const showBodyLabel = cols >= 5;

  /** What stands in for a position that was never reported, shared so the two branches say the same thing. A held position is marked by its readouts. */
  const positionNotice =
    (lat !== undefined && lon !== undefined) ||
    telemetry.markerWithheld ||
    telemetry.followsHome
      ? undefined
      : targetBodyId === undefined
        ? "Waiting for telemetry..."
        : "No position data";

  const scope: GroundTrackScope = useMemo(
    () => ({ bodyName: displayName }),
    [displayName],
  );

  const mapW = containerSize?.w;
  const mapH = containerSize?.h;
  /* The same function until the camera, the map's size or the body's offsets move, so the layers placed by it draw again only then. */
  const project = useCallback(
    (projLat: number, projLon: number) => {
      const { x: wx, y: wy } = adjustedMap(WORLD_W, WORLD_H, projLat, projLon);
      // The map repeats east and west, and a point is placed in the repeat nearest the centre of the view.
      return worldToScreen(
        nearestRepeatX(wx, camera.panX),
        wy,
        camera,
        mapW ?? 0,
        mapH ?? 0,
      );
    },
    [adjustedMap, camera, mapW, mapH],
  );
  const period = WORLD_W * camera.zoom;
  const repeats = useMemo(
    () => (mapW === undefined ? undefined : { width: mapW, period }),
    [mapW, period],
  );

  if (!showMap) {
    return (
      <WidgetScopeProvider widget="ground-track" scope={scope}>
        <CompactGroundTrack
          bodyLabel={showBodyLabel && displayName ? displayName : undefined}
          lat={telemetry.latitudeReading}
          lon={telemetry.longitudeReading}
          altitude={
            (telemetry.altSeaReadout !== undefined ||
              telemetry.altSea !== undefined) &&
            rows >= 5
              ? telemetry.altitudeReading
              : undefined
          }
          modelledPosition={telemetry.modelledPosition}
          positionMarking={derivedMarking(telemetry.latitudeReading, true)}
          positionNotice={positionNotice}
        />
      </WidgetScopeProvider>
    );
  }

  // `overlay` is null until the container has measured.
  const baseLayerContext: MapBaseLayerContext | null = containerSize
    ? {
        bodyId: targetBodyId,
        width: containerSize.w,
        height: containerSize.h,
        augmentSettings,
        coverageGate,
        onLayer: baseLayers.onLayer,
      }
    : null;
  const overlayContext: MapOverlayContext | null = containerSize
    ? {
        width: containerSize.w,
        height: containerSize.h,
        camera,
        worldW: WORLD_W,
        worldH: WORLD_H,
        bodyName: targetBodyId,
        bodyRadius: body?.radius,
        vesselLat: vesselOnThisBody ? latNumber : undefined,
        vesselLon: vesselOnThisBody ? lonNumber : undefined,
        held: vesselOnThisBody ? telemetry.latitudeReading : undefined,
        project,
      }
    : null;

  // The augment badges stay beside the title; state and controls get their own row. No floating header: this much chrome would cover the map.
  const toolbar =
    (showBodyLabel && displayName) || (showFollowToggle && vesselOnThisBody) ? (
      <ToolbarRow>
        {showBodyLabel && displayName && (
          <BodyLabel>
            {displayName}
            {bodyOverride ? " (pinned)" : ""}
          </BodyLabel>
        )}
        {showFollowToggle && vesselOnThisBody && (
          <Switch
            checked={viewMode === "follow"}
            onChange={(on) => setViewMode(on ? "follow" : "global")}
            label="Follow"
          />
        )}
        {showToolbarChips && vesselOnThisBody && <OrbitalEventChips />}
      </ToolbarRow>
    ) : undefined;

  const trackRefused = telemetry.trajectoryWithheld?.declined ?? trackDeclined;

  return (
    <WidgetScopeProvider widget="ground-track" scope={scope}>
      <Panel
        panelTitle="GROUND TRACK"
        compactTitle={["GROUND", "TRACK"]}
        panelToolbar={toolbar}
        sections={[
          <Section key="map" fill>
            <MapBody>
              <MapFrame>
                <MapOuter ref={outerRef}>
                  <PanZoomViewport
                    panZoom={panZoom}
                    label="Map"
                    style={{
                      ...CANVAS_CONTAINER,
                      ...(containerSize
                        ? { width: containerSize.w, height: containerSize.h }
                        : undefined),
                    }}
                  >
                    <BaseCanvas
                      ref={baseRef}
                      data-testid="ground-track-base-canvas"
                      data-map-base="pending"
                    />
                    <OverlayCanvas ref={overlayRef} />
                    {overlayContext && showPois && (
                      <MapPoiLayer
                        bodyId={targetBodyId}
                        project={project}
                        repeats={repeats}
                      />
                    )}
                    {overlayContext &&
                      getAugmentsForSlot("ground-track.predicted").length >
                        0 && (
                        <PredictedAugmentLayer>
                          <AugmentSlot
                            name="ground-track.predicted"
                            props={overlayContext}
                          />
                        </PredictedAugmentLayer>
                      )}
                    {overlayContext && (
                      <TrackAnnotations
                        project={project}
                        period={period}
                        onKeys={setTrackKeys}
                      />
                    )}
                    <PersistentDataCanvas
                      ref={persistentDataRef}
                      data-testid="ground-track-trail-canvas"
                    />
                    {/* A canvas has no inspectable content, so the drawn segment count and markers are exposed here. */}
                    <PredictionCanvas
                      ref={predictionRef}
                      data-prediction-segments={predictionSegments.length}
                      data-encounter-marker={encounterKind ?? undefined}
                      data-impact-marker={
                        impactLat !== undefined ? "" : undefined
                      }
                    />
                    <DataCanvas
                      ref={dataRef}
                      data-testid="ground-track-data-canvas"
                      data-vessel-marker={vesselMarked ? "" : undefined}
                      data-vessel-position={vesselPosition(
                        vesselMarked,
                        telemetry.positionHeld,
                      )}
                      data-vessel-modelled={
                        vesselMarked && telemetry.modelledPosition !== null
                          ? ""
                          : undefined
                      }
                    />
                    {positionNotice !== undefined && (
                      <NoSignal>{positionNotice}</NoSignal>
                    )}
                    {baseLayerContext && (
                      <AugmentSlot
                        name="ground-track.base"
                        props={baseLayerContext}
                      />
                    )}
                    {getAugmentsForSlot("ground-track.base").map((a) =>
                      a.suppressesVanillaBase === true && a.requires ? (
                        <VanillaHoldProbe
                          key={a.id}
                          id={a.id}
                          domain={a.requires}
                          onPendingChange={baseLayers.onSuppressPendingChange}
                        />
                      ) : null,
                    )}
                    {getAugmentsForSlot("ground-track.base")
                      .filter((a) => a.suppressesVanillaBase === true)
                      .map((a) => (
                        <VanillaSuppressionProbe
                          key={a.id}
                          augment={a}
                          onAvailableChange={
                            baseLayers.onSuppressAvailabilityChange
                          }
                        />
                      ))}
                    {overlayContext && (
                      <OverlayAugmentLayer>
                        <AugmentSlot
                          name="ground-track.overlay"
                          props={overlayContext}
                        />
                      </OverlayAugmentLayer>
                    )}
                  </PanZoomViewport>
                </MapOuter>
              </MapFrame>
            </MapBody>
          </Section>,
          /* Every key for what is drawn over the map, the widget's own and an Uplink's, so the map carries nothing but the map. */
          trackKeys.predictedSpread ||
          trackKeys.landingSpread ||
          getAugmentsForSlot("ground-track.legend").length > 0 ? (
            <Section key="legend">
              <MapLegend>
                {trackKeys.predictedSpread ? (
                  <MapLegendKey
                    label="Predicted path"
                    shape="line"
                    background={RECKONING_MARK.modelled.color}
                  />
                ) : null}
                {trackKeys.landingSpread ? (
                  <MapLegendKey
                    label="Predicted landing zone"
                    shape="ramp"
                    background={LANDING_SPREAD_RAMP}
                    swatchLabel="Predicted landing zone, low to high"
                  />
                ) : null}
                <AugmentSlot name="ground-track.legend" props={{}} />
              </MapLegend>
            </Section>
          ) : null,
          /* Under the map, not over it: only the forward track is refused. */
          trackRefused && predictionEnabled && telemetry.hasPatchChain ? (
            <Section key="withheld">
              <Tooltip text={trackRefused.note} focusable placement="above">
                <ReadoutCaption role="status" data-track-refused>
                  {declinedState(trackRefused) ?? "NO DATA"}: no predicted
                  ground track
                </ReadoutCaption>
              </Tooltip>
            </Section>
          ) : null,
          /* No frame caption: a ground track is always body-fixed. */
        ]}
      />
    </WidgetScopeProvider>
  );
}

registerComponent<GroundTrackConfig>({
  id: "ground-track",
  name: "Ground Track",
  description: "Your vessel's ground track on a map of the current body.",
  tags: ["telemetry"],
  defaultSize: { w: 12, h: 18 },
  minSize: { w: 4, h: 4 },
  component: GroundTrackComponent,
  configComponent: GroundTrackConfigComponent,
  // `vessel.orbit` is read by `OrbitalEventChips` inside this widget, so it is declared here.
  channels: topics.channels,
  // The space centre markers are reference points on the map, not a ground control.
  seats: ["mission-control", "pilot"],
  ...read,
  // The point-of-interest providers mount through a registry, so the scan cannot follow what the stock one reads and sends.
  optionalChannels: [
    ...read.optionalChannels,
    "spaceCenter.pois",
    "surface.sites",
  ],
  commands: [...read.commands, "vessel.target.set"],
  fields: topics.fields,
  defaultConfig: {
    trajectoryLength: 2000,
    showPrediction: true,
  },
  actions: groundTrackActions,
  augmentSlots: [
    "ground-track.overlay",
    "ground-track.predicted",
    "ground-track.legend",
    "ground-track.sections",
    "ground-track.base",
    "ground-track.actions",
  ],
  pushable: true,
});

export { GroundTrackComponent, VanillaSuppressionProbe };

/** How the drawn marker's position is known, for anything reading the canvas from outside. */
function vesselPosition(
  marked: boolean,
  held: boolean,
): "held" | "current" | undefined {
  if (!marked) return undefined;
  return held ? "held" : "current";
}

export {
  LANDING_FIELD,
  landingField,
  middleLanding,
  type WeightedRun,
} from "./runDensity";

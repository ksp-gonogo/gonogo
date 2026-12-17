import type { CSSProperties } from "react";
import { useCallback, useId, useMemo } from "react";
import { ClusterLayer } from "./ClusterLayer";
import { CLUSTER_GAP_PX, findDenseClusters } from "./denseCluster";
import { FuelLineArrow } from "./FuelLineArrow";
import { anyMeterHeld, HeldHatchPattern, NO_METERS } from "./partMeters";
import { ShipPartGroup } from "./ShipPartGroup";
import { computeShipBaseScale, paintOrder, project } from "./shipLayout";
import type {
  VesselSchematicPart,
  VesselSchematicPartMeterEntry,
} from "./shipTopology";
import { type TransferDrawing, TransferLayer } from "./TransferLayer";

export {
  computeShipLayout,
  SHIP_DIAGRAM_PADDING,
  type ShipBounds,
} from "./shipLayout";

export interface Camera {
  zoom: number;
  panX: number;
  panY: number;
}

const IDENTITY: Camera = { zoom: 1, panX: 0, panY: 0 };

export interface ShipDiagramSvgProps {
  parts: readonly VesselSchematicPart[];
  width: number;
  height: number;
  /** `VesselSchematicPart.flightId`, stringified, of the one part to ring. */
  highlightPartId?: string | null;
  highlightColor?: string;
  /** Defaults to identity (zoom=1, pan=0,0): that's what the harness uses. */
  cam?: Camera;
  /** When provided, each part `<g>` becomes interactive. Omit for a static render. */
  onPartHover?: (part: VesselSchematicPart | null) => void;
  /** Fired on keyboard focus with the part's pre-transform centre, for tooltip placement. */
  onPartFocus?: (
    part: VesselSchematicPart,
    center: { x: number; y: number },
  ) => void;
  /**
   * Fired when a part is activated: left click, Enter/Space, or right click
   * (`contextmenu`, also a touch long-press). Carries the same pre-transform
   * centre as `onPartFocus`. Right click matches KSP's own PAW gesture; left
   * click and Enter make the same surface reachable without a mouse.
   */
  onPartActivate?: (
    part: VesselSchematicPart,
    center: { x: number; y: number },
  ) => void;
  /** Current throttle (0..1+). Gates engine flames so a staged but idle engine renders no thrust. Defaults to 1. */
  throttle?: number;
  /** True while the vessel makes thrust, which lights a solid booster at any throttle. Defaults to the throttle being above zero. */
  thrusting?: boolean;
  /**
   * Per-part resource meters keyed by stringified `VesselSchematicPart.flightId`,
   * from the `vessel-schematic.part-meters` slot. An empty or omitted map renders no
   * bars, which is what render paths outside the contribution framework get.
   */
  partMeters?: ReadonlyMap<string, readonly VesselSchematicPartMeterEntry[]>;
  /** The most pixels one metre of craft may draw at, so a small craft keeps its size beside a large one instead of filling the viewport. Omit to always fill it. */
  maxScale?: number;
  /** The id of the dense cluster whose expanded box is open, or null for none. */
  openClusterId?: string | null;
  /** Fired when the expand icon beside a cluster is pressed, with its id, or null to close. Omit for a static render, which still draws the icon and any open box. */
  onToggleCluster?: (id: string | null) => void;
  /** Tanks being picked for a transfer, and transfers running. Omit when there are none. */
  transferDrawing?: TransferDrawing;
}

/**
 * Pure SVG rendering of the ship diagram, separate from the interactive
 * `ShipDiagram` shell so it renders without zoom/pan state or tooltip chrome.
 */
export function ShipDiagramSvg({
  parts,
  width,
  height,
  highlightPartId,
  highlightColor = "var(--color-tag-yellow-fg)",
  cam = IDENTITY,
  onPartHover,
  onPartFocus,
  onPartActivate,
  throttle = 1,
  thrusting = throttle > 0,
  partMeters,
  maxScale,
  openClusterId = null,
  onToggleCluster,
  transferDrawing,
}: Readonly<ShipDiagramSvgProps>) {
  const { projected, bounds, stages, edges } = useMemo(
    () => project(parts),
    [parts],
  );
  // Kept across renders that change nothing about the parts.
  const { drawOrder, fuelLines, partsById } = useMemo(
    () => ({
      drawOrder: paintOrder(projected),
      fuelLines: projected.filter((p) => p.type === "fuel-line"),
      partsById: new Map(projected.map((p) => [p.flightId, p])),
    }),
    [projected],
  );
  // useId's colons would need escaping inside url(#...).
  const heldHatchId = `ship-held-hatch-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const baseScale = computeShipBaseScale(bounds, width, height, maxScale);
  const { cx, cy } = bounds;
  // Kept while the fit is, so a part that has not changed is not drawn again.
  const toBase = useCallback(
    (lat: number, axial: number) => ({
      x: width / 2 + (lat - cx) * baseScale,
      y: height / 2 - (axial - cy) * baseScale,
    }),
    [width, height, cx, cy, baseScale],
  );

  if (parts.length === 0) {
    return (
      <svg
        width={width}
        height={height}
        role="img"
        aria-label="Ship diagram"
        style={ROOT_SVG_STYLE}
      >
        <text
          x={width / 2}
          y={height / 2}
          textAnchor="middle"
          fill="var(--color-text-dim)"
          fontSize={11}
        >
          No vessel topology yet.
        </text>
      </svg>
    );
  }

  const clusters = findDenseClusters(
    projected,
    CLUSTER_GAP_PX / (baseScale * cam.zoom),
  );

  const transform = `translate(${cam.panX}, ${cam.panY}) scale(${cam.zoom})`;
  const stroke = (n: number) => n / cam.zoom;

  const interactive = !!onPartHover;

  return (
    <svg
      width={width}
      height={height}
      // A cluster's expand control is focusable, and an img role may not hold one.
      role={interactive || clusters.length > 0 ? "graphics-document" : "img"}
      aria-label="Ship diagram"
      style={ROOT_SVG_STYLE}
    >
      {anyMeterHeld(partMeters) && (
        <defs>
          <HeldHatchPattern id={heldHatchId} zoom={cam.zoom} />
        </defs>
      )}
      <g transform={transform}>
        <line
          x1={toBase(0, bounds.cy + bounds.h / 2 + 0.5).x}
          y1={toBase(0, bounds.cy + bounds.h / 2 + 0.5).y}
          x2={toBase(0, bounds.cy - bounds.h / 2 - 0.5).x}
          y2={toBase(0, bounds.cy - bounds.h / 2 - 0.5).y}
          stroke="var(--color-text-dim)"
          strokeWidth={stroke(1)}
          opacity={0.25}
        />

        {stages.map((axial, i) => {
          const a = toBase(bounds.cx - bounds.w, axial);
          const b = toBase(bounds.cx + bounds.w, axial);
          return (
            <line
              // biome-ignore lint/suspicious/noArrayIndexKey: stages is a flat number[] from a stable derivation; index is the natural id
              key={`stage-${i}-${axial}`}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              stroke="var(--color-text-primary)"
              strokeDasharray={`${stroke(4)} ${stroke(4)}`}
              strokeWidth={stroke(1)}
              opacity={0.18}
            />
          );
        })}

        {edges.map((e) => {
          const a = toBase(e.a.lat, e.a.axial);
          const b = toBase(e.b.lat, e.b.axial);
          return (
            <line
              key={`edge-${e.a.flightId}-${e.b.flightId}`}
              data-edge="parent-child"
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              stroke="var(--color-border-strong)"
              strokeWidth={stroke(0.5)}
              opacity={0.5}
            />
          );
        })}

        {drawOrder.map((p) => (
          <ShipPartGroup
            key={p.flightId}
            p={p}
            toBase={toBase}
            cam={cam}
            highlightPartId={highlightPartId}
            highlightColor={highlightColor}
            throttle={throttle}
            thrusting={thrusting}
            meters={partMeters?.get(String(p.flightId)) ?? NO_METERS}
            heldHatchId={heldHatchId}
            interactive={interactive}
            onPartHover={onPartHover}
            onPartFocus={onPartFocus}
            onPartActivate={onPartActivate}
          />
        ))}

        {fuelLines.map((line) => {
          const sourceId = line.parentFlightId;
          const targetId = line.fuelLineTarget ?? null;
          const source = sourceId != null ? partsById.get(sourceId) : null;
          const target = targetId != null ? partsById.get(targetId) : null;
          if (!source || !target) return null;
          const a = toBase(source.lat, source.axial);
          const b = toBase(target.lat, target.axial);
          return (
            <FuelLineArrow
              key={`fuel-line-${line.flightId}`}
              from={a}
              to={b}
              zoom={cam.zoom}
            />
          );
        })}

        {transferDrawing && (
          <TransferLayer
            drawing={transferDrawing}
            partsById={partsById}
            toBase={toBase}
            zoom={cam.zoom}
          />
        )}
      </g>
      {clusters.length > 0 && (
        <ClusterLayer
          clusters={clusters}
          toScreen={(lat, axial) => {
            const b = toBase(lat, axial);
            return {
              x: b.x * cam.zoom + cam.panX,
              y: b.y * cam.zoom + cam.panY,
            };
          }}
          width={width}
          openId={openClusterId}
          onToggle={(id) => onToggleCluster?.(id)}
          onPickPart={
            onPartActivate
              ? (part) => {
                  const c = toBase(part.lat, part.axial);
                  onPartActivate(part, {
                    x: c.x * cam.zoom + cam.panX,
                    y: c.y * cam.zoom + cam.panY,
                  });
                }
              : undefined
          }
        />
      )}
    </svg>
  );
}

// Local sibling ordering inside DiagramWrap's stacking context (above the ambient tint, below the overlay layer), not app-global chrome.
const SVG_LAYER_Z = 1;
const ROOT_SVG_STYLE: CSSProperties = {
  display: "block",
  flex: 1,
  position: "relative",
  zIndex: SVG_LAYER_Z,
};

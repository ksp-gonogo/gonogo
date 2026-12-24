import type { CommsHop, Value } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  Cluster,
  type ReckoningMarking,
  Stack,
  Text,
  Tooltip,
  Unit,
  VisuallyHidden,
} from "@ksp-gonogo/ui-kit";
import { Fragment } from "react";
import {
  buildCommsRouteNodes,
  type CommsRouteNode,
  commsBottleneckHopId,
  commsHopId,
  commsLegTime,
} from "./commsRoute";
import { MarkedCountdown } from "./MarkedCountdown";
import { CAPTION_LABEL_STYLE } from "./tones";

const RAIL_WIDTH_PX = 20;
const RAIL_STOP_DIAMETER_PX = 10;

/**
 * The vertical train-schedule: vessel at the top, command centre at the
 * bottom, each leg's distance, signal delay and contributed bitrate between its
 * two stops. Renders nothing for an empty `hops` list.
 */
export function CommsPathRoute({
  hops,
  vesselLabel,
  centreLabel,
  nameOf,
  pathDelay,
  pathMarking = null,
  rateByHopId,
  rateMarkingByHopId,
}: {
  hops: readonly CommsHop[];
  vesselLabel: string;
  centreLabel: string;
  /** An intermediate stop's name by its hop id, where known. */
  nameOf?: (nodeId: string) => string | undefined;
  /** The path's total one-way delay; an explicit null is not a delay of zero. */
  pathDelay: Value<"s"> | null | undefined;
  /** The held mark for a path that stands through a scene load. */
  pathMarking?: ReckoningMarking | null;
  /** Per-hop forward bitrate (bits/sec) keyed by `commsHopId`. */
  rateByHopId: ReadonlyMap<string, number>;
  /** The held mark of each rate read from a held reading, keyed by `commsHopId`. */
  rateMarkingByHopId: ReadonlyMap<string, ReckoningMarking>;
}) {
  const nodes = buildCommsRouteNodes(hops, vesselLabel, centreLabel, nameOf);
  if (nodes.length === 0) return null;
  const bottleneckId = commsBottleneckHopId(hops, rateByHopId);
  return (
    <Stack style={{ minWidth: 0 }}>
      <Text level="muted" size="xs" style={CAPTION_LABEL_STYLE}>
        Route
      </Text>
      <div>
        {nodes.map((node, i) => {
          const hop = i < hops.length ? hops[i] : undefined;
          const hopId = hop ? commsHopId(hop.from, hop.to) : undefined;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: stops have no stable identity beyond their position along the rail
            <Fragment key={i}>
              <CommsPathStop
                node={node}
                emphasize={i === 0 || i === nodes.length - 1}
              />
              {hop && hopId !== undefined && (
                <CommsPathLeg
                  hop={hop}
                  hops={hops}
                  pathDelay={pathDelay}
                  pathMarking={pathMarking}
                  rate={rateByHopId.get(hopId)}
                  rateMarking={rateMarkingByHopId.get(hopId)}
                  isBottleneck={hopId === bottleneckId}
                />
              )}
            </Fragment>
          );
        })}
      </div>
    </Stack>
  );
}

/** One stop on the rail: a circle marker plus the stop's label. */
function CommsPathStop({
  node,
  emphasize,
}: {
  node: CommsRouteNode;
  emphasize: boolean;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "var(--gap-related)",
      }}
    >
      <RailSlot stop />
      <Tooltip text={node.title} focusable>
        <Text size="sm" weight={emphasize ? "semibold" : "regular"}>
          {node.label}
        </Text>
      </Tooltip>
    </div>
  );
}

/**
 * One leg's distance, signal delay and, when contributed, forward bitrate. The
 * bottleneck hop's rate is tinted amber, with a hidden hint and a hover title
 * so colour is never the only signal.
 */
function CommsPathLeg({
  hop,
  hops,
  pathDelay,
  pathMarking,
  rate,
  rateMarking,
  isBottleneck,
}: {
  hop: CommsHop;
  hops: readonly CommsHop[];
  pathDelay: Value<"s"> | null | undefined;
  pathMarking: ReckoningMarking | null;
  /** This hop's forward bitrate (bits/sec), or undefined when none was contributed. */
  rate: number | undefined;
  rateMarking: ReckoningMarking | undefined;
  /** Whether this hop is the path's minimum-rate (limiting) hop. */
  isBottleneck: boolean;
}) {
  const legTime = commsLegTime(hop, hops, pathDelay);
  const hasDetail = hop.distanceMeters !== undefined || rate !== undefined;
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "var(--gap-related)",
        minHeight: hasDetail ? undefined : "var(--size-comms-hop)",
      }}
    >
      <RailSlot stop={false} />
      {hasDetail && (
        <Cluster align="baseline" style={{ color: "var(--color-text-dim)" }}>
          {hop.distanceMeters !== undefined && (
            <Text level="muted" size="xs">
              <Unit
                value={hop.distanceMeters}
                marked={pathMarking ?? undefined}
              />
            </Text>
          )}
          {legTime !== undefined && (
            // `Countdown` renders a breaking space, unlike `Unit`, so it needs its own nowrap.
            <Text level="muted" size="xs" style={{ whiteSpace: "nowrap" }}>
              <MarkedCountdown value={legTime} marking={pathMarking} />
            </Text>
          )}
          {rate !== undefined && (
            <Tooltip
              text={
                isBottleneck
                  ? "Slowest hop: caps end-to-end throughput"
                  : undefined
              }
              focusable
            >
              <Text
                level="muted"
                size="xs"
                weight={isBottleneck ? "semibold" : "regular"}
                style={{
                  whiteSpace: "nowrap",
                  // `Text`'s warn tone is the near-black chip foreground, so standalone warning text uses the muted token.
                  color: isBottleneck ? "var(--color-warn-text)" : undefined,
                }}
              >
                <Unit value={value("bit/s", rate)} marked={rateMarking} />
                {isBottleneck && (
                  <VisuallyHidden>
                    , slowest hop, limits end-to-end rate
                  </VisuallyHidden>
                )}
              </Text>
            </Tooltip>
          )}
        </Cluster>
      )}
    </div>
  );
}

/**
 * One row's slice of the dashed rail, plus the circle marker at a stop row.
 * Adjoining slots share an edge so the dashes read as one continuous rail.
 */
function RailSlot({ stop }: { stop: boolean }) {
  return (
    <div
      aria-hidden="true"
      style={{
        position: "relative",
        width: RAIL_WIDTH_PX,
        alignSelf: "stretch",
        flexShrink: 0,
      }}
    >
      <div
        style={{
          position: "absolute",
          left: RAIL_WIDTH_PX / 2 - 1,
          top: 0,
          bottom: 0,
          borderLeft:
            "var(--border-width-strong) dashed var(--color-border-subtle)",
        }}
      />
      {stop && (
        <div
          style={{
            position: "absolute",
            left: (RAIL_WIDTH_PX - RAIL_STOP_DIAMETER_PX) / 2,
            top: "50%",
            transform: "translateY(-50%)",
            width: RAIL_STOP_DIAMETER_PX,
            height: RAIL_STOP_DIAMETER_PX,
            // The border is inside the diameter, or the circle sits off the rail's centre line.
            boxSizing: "border-box",
            borderRadius: "50%",
            background: "var(--color-surface-panel)",
            border: "var(--border-width-strong) solid var(--color-text-dim)",
          }}
        />
      )}
    </div>
  );
}

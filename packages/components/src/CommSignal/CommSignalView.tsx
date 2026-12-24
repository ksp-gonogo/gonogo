import type { ComponentProps } from "@ksp-gonogo/core";
import { useContributions, useTelemetry } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  Cluster,
  EmptyState,
  Grid,
  getWidgetShape,
  HeldFigure,
  heldMarking,
  NULL_DISPLAY,
  Panel,
  type ReckoningMarking,
  Section,
  Stack,
  Tooltip,
  Unit,
  VisuallyHidden,
} from "@ksp-gonogo/ui-kit";
import { type ReactNode, useMemo } from "react";
import { loadMarking, standingValue } from "../shared/standing";
import { CommSignalDetailRows } from "./CommSignalDetailRows";
import { CommsPathRoute } from "./CommsPathRoute";
import { commsHopId, commsNodeNames, commsRouteRelayCount } from "./commsRoute";
import type { CommSignalConfig } from "./config";
import { SignalBars, SignalHeadline } from "./SignalBars";
import {
  connectionAnnouncement,
  hopHint,
  signalCaption,
} from "./signalVerdict";
import { TONE_TEXT_COLOR } from "./tones";
import { useSignalVerdict } from "./useSignalVerdict";

/** For a tile too narrow for the whole name; the full one stays its accessible name and tooltip. */
const COMPACT_TITLE = ["COMMS", "COMM"] as const;

/** The figure beside the bars. Nulled when the link is held, including the control label, which is read off the held `vessel.comms`. */
function signalHeadline({
  noSignal,
  connected,
  percent,
  controlLabel,
  strengthAwaited,
}: {
  noSignal: boolean;
  connected: boolean | undefined;
  percent: ReactNode | null;
  controlLabel: string;
  strengthAwaited: boolean;
}): ReactNode {
  if (noSignal) return NULL_DISPLAY;
  if (connected === false) return "LOS";
  if (percent !== null) return percent;
  // Not the control state in its place: that is the craft's own word, and the active route's strength has yet to come.
  if (strengthAwaited) return NULL_DISPLAY;
  return controlLabel;
}

export function CommSignalComponent({
  w,
  h,
}: Readonly<ComponentProps<CommSignalConfig>>) {
  const {
    connected,
    noSignal,
    streamLost,
    nothingHasArrived,
    noRoute,
    pct,
    bars,
    control,
    quantity,
    strengthMark,
    strengthHeld,
    strengthAwaited,
    strengthTip,
  } = useSignalVerdict();
  // Reckonable, but read without its model because it is drawn in the verdicts' styling.
  const delayReading = useTelemetry("comms.delay");
  // A lost link has no route, so the last delay and path are not shown as if they still held.
  const lost = connected === false;
  const delay = lost ? undefined : standingValue(delayReading)?.oneWaySeconds;

  // A relay is a craft the command centre has heard of, so its name is on the catalog; the network names every node, ground stations included. A name does not go out of date, so a held list still names its nodes.
  const catalogReading = useTelemetry("trackingStation.catalog");
  const catalogEntries =
    catalogReading.state === "observed" || catalogReading.state === "held"
      ? catalogReading.value.entries
      : undefined;
  const networkReading = useTelemetry("comms.network");
  const networkNodes =
    networkReading.state === "observed" || networkReading.state === "held"
      ? networkReading.value.nodes
      : undefined;
  const nameOf = useMemo(
    () => commsNodeNames(networkNodes, catalogEntries),
    [networkNodes, catalogEntries],
  );

  // The far end is whatever centre the path ends at, named by the receiving centre; the network names a ground-station last hop when the centre record has not arrived.
  const centreReading = useTelemetry("comms.commandCentre");
  const commandCentreName =
    centreReading.state === "observed" ||
    (centreReading.state === "held" && centreReading.grade === "loading")
      ? centreReading.value.displayName
      : undefined;

  const pathReading = useTelemetry("comms.path");
  const hops = (lost ? undefined : standingValue(pathReading)?.hops) ?? [];
  const relayCount = commsRouteRelayCount(hops);
  const lastHop = hops.at(-1);
  const centreLabel =
    commandCentreName && commandCentreName.length > 0
      ? commandCentreName
      : lastHop?.toIsHome
        ? (nameOf(lastHop.to) ?? lastHop.to)
        : undefined;

  const identityReading = useTelemetry("vessel.identity");
  // A name does not go out of date, so the last one received still names the craft through a blackout.
  const vesselName =
    identityReading.state === "observed" || identityReading.state === "held"
      ? identityReading.value.name
      : undefined;
  const vesselLabel =
    vesselName && vesselName.length > 0 ? vesselName : "Vessel";

  // Per-hop bitrate comes from a contribution, never the core hop; bare CommNet has none and the schedule is otherwise unchanged.
  const hopRateEntries = useContributions("comm-signal.hop-rates");
  const { rateByHopId, rateMarkingByHopId } = useMemo(() => {
    const rates = new Map<string, number>();
    const markings = new Map<string, ReckoningMarking>();
    for (const entry of hopRateEntries) {
      const id = commsHopId(entry.fromNodeId, entry.toNodeId);
      rates.set(id, entry.bitsPerSec);
      const marking = heldMarking(entry.held);
      if (marking) markings.set(id, marking);
    }
    return { rateByHopId: rates, rateMarkingByHopId: markings };
  }, [hopRateEntries]);

  // One Uplink fills the rate and target rows; the slot's own priority band picks which.
  const linkRate = useContributions("comm-signal.link-rate")[0];

  /*
   * The empty state is for never-arrived only. A panel that has something
   * must not hide it when its verdicts are held: it renders with null lines
   * and the badge instead.
   */
  if (nothingHasArrived && !noSignal) {
    return (
      <Panel
        panelTitle="COMMNET"
        compactTitle={COMPACT_TITLE}
        sections={
          <Section>
            <EmptyState>
              {noRoute ? "No route to the craft" : "No signal data"}
            </EmptyState>
          </Section>
        }
      />
    );
  }

  // The verdict the header's delay readout takes: a link reported down wins over a path and a delay, which are not drawn as a working route.
  const linkUp = connected !== false;
  const cols = w ?? 6;
  const rows = h ?? 5;
  // Wide-short: put the bars/headline cluster and the detail grid side-by-side so the width is used instead of clustering top-left.
  const isLandscape = getWidgetShape(w, h).shape === "landscape";
  // The route sentence wraps to four lines at three columns, so a three-column tile keeps the bars and the figure, which state the connection.
  const showSubtitle = rows >= 4 && cols >= 4;
  const showDetailGrid = rows >= 4 && cols >= 4;
  // Portrait stacks the route below the readout and needs more rows; below the threshold the caption keeps a hop-count hint.
  const showFullPath = cols >= 5 && (isLandscape ? rows >= 4 : rows >= 6);
  const hint = hopHint({
    connected,
    hopCount: hops.length,
    relayCount,
    showFullPath,
  });
  const figure =
    pct === null ? null : <Unit value={value("%", pct * 100)} decimals={0} />;
  const mark = strengthMark ?? strengthHeld;
  const percent =
    figure !== null && mark !== null ? (
      <HeldFigure kind={mark.kind ?? "current"} caption={mark.caption}>
        {figure}
      </HeldFigure>
    ) : (
      figure
    );
  const headline = signalHeadline({
    noSignal,
    connected,
    percent,
    controlLabel: control.label,
    strengthAwaited,
  });
  const headlineWithTip =
    strengthTip !== null && !noSignal && connected !== false ? (
      <Tooltip text={strengthTip} focusable>
        <span>{headline}</span>
      </Tooltip>
    ) : (
      headline
    );

  const liveRegion = (
    <VisuallyHidden role="status" aria-live="polite">
      {connectionAnnouncement(connected)}
    </VisuallyHidden>
  );
  return (
    <Panel
      panelTitle="COMMNET"
      compactTitle={COMPACT_TITLE}
      sections={[
        showSubtitle && (
          <Section key="caption" full>
            {liveRegion}
            <span
              style={{
                fontSize: "var(--font-size-caption)",
                color:
                  connected === false
                    ? "var(--color-nogo-text)"
                    : "var(--color-text-dim)",
                letterSpacing: "calc(0.04em * var(--tracking-scale))",
              }}
            >
              {signalCaption({ noSignal, connected, centreLabel, hint })}
            </span>
          </Section>
        ),
        /* One section holding both blocks in a wrapping row: two grid sections would split the width into equal columns and leave the route a gulf away from the readouts. */
        <Section key="signal">
          {showSubtitle ? null : liveRegion}
          {!showSubtitle && noSignal && (
            <span
              style={{
                fontSize: "var(--font-size-caption)",
                color: TONE_TEXT_COLOR.warn,
                letterSpacing: "calc(0.04em * var(--tracking-scale))",
              }}
            >
              No signal
            </span>
          )}
          <Cluster justify="start" align="start" gap="section" wrap>
            <Stack gap="related">
              <Cluster
                justify="start"
                gap={cols < 4 ? "caption" : undefined}
                wrap
              >
                <SignalBars
                  bars={bars}
                  tone={noSignal ? "neutral" : control.tone}
                  noSignal={noSignal}
                  streamLost={streamLost}
                />
                <SignalHeadline
                  headline={headlineWithTip}
                  lost={connected === false}
                />
              </Cluster>
              {showDetailGrid && (
                <Grid
                  cols="auto 1fr"
                  gap="label-value"
                  rowGap="related"
                  align="baseline"
                >
                  <CommSignalDetailRows
                    control={control}
                    delay={delay}
                    delayMarking={loadMarking(delayReading)}
                    linkUp={linkUp}
                    noSignal={noSignal}
                    quantity={quantity}
                    linkRate={connected === false ? undefined : linkRate}
                  />
                </Grid>
              )}
            </Stack>
            {showFullPath && linkUp && (
              <CommsPathRoute
                hops={hops}
                vesselLabel={vesselLabel}
                centreLabel={centreLabel ?? "Command centre"}
                nameOf={nameOf}
                pathDelay={delay}
                pathMarking={loadMarking(pathReading)}
                rateByHopId={rateByHopId}
                rateMarkingByHopId={rateMarkingByHopId}
              />
            )}
          </Cluster>
        </Section>,
      ]}
    />
  );
}

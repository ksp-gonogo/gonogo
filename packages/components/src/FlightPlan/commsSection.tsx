import {
  CORE_UPLINK_CLIENT,
  type ContactSeries,
  contactSeries,
  outOfContactBetween,
  type PlanningContacts,
  planningContactsNow,
  registerAugment,
  usePlanningContacts,
  usePlanningRun,
} from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  ChartMarks,
  type ChartSeries,
  DataLine,
  DataLineGroup,
  EmptyState,
  Inline,
  NullValue,
  Stack,
  UnframedGraph,
  Unit,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { useRef } from "react";
import { dataColor } from "../shared/dataPalette";
import { FigureLegend, StepStrip, stepBands, usePlotInsets } from "./figures";
import { PlanAxisSteps, PlanFigures, usePlanAxis } from "./planFigures";
import { chartMarksAt, usePlanStepMarks } from "./stepMarks";

/**
 * Why the section has no contact figures, in the words its empty body gives.
 * `runReady` says the prediction's run has flown, so contact figures that are
 * absent are still being worked out and not absent for want of a run.
 */
export function contactsReason(
  contacts: PlanningContacts | undefined,
  runReady = false,
): string | undefined {
  switch (contacts?.state) {
    case undefined:
      return runReady ? "Not known yet." : "No predicted run";
    case "no-antenna":
      return "No antenna";
    case "no-model":
      return "No comms model";
    case "no-stations":
      return "No ground station";
    case "not-heard":
      return "Not known yet.";
    default:
      return undefined;
  }
}

/** The one-way delay above which the section shows it, in seconds. */
export const DELAY_SHOWN_ABOVE_SECONDS = 1;

const SECONDS_PER_MINUTE = 60;
const DISTANCE_HEIGHT_PX = 150;
const ROW_PX = 26;
const AXIS_PX = 14;

/** The widest a left margin grows to, and the least, in pixels. */
const GUTTER_MAX_PX = 150;
const GUTTER_MIN_PX = 72;
/** Pixels a character of a row label takes, with the gap before the plot. */
const CHAR_PX = 7.4;
const GUTTER_PAD_PX = 10;

const NO_CONTACT = "var(--color-nogo-mark)";
const UNCERTAIN = "var(--color-caution-mark)";
const NOT_KNOWN = "var(--color-neutral-mark)";

/** The palette entries the links use, none of them near the colour of no contact or of the runs disagreeing: steel blue, spring, orchid, cyan, periwinkle. */
const LINK_PALETTE = [0, 8, 2, 4, 7];

/** The colour of the link a station carries the signal on, in the line above and the bar below. */
const linkColor = (station: number) =>
  dataColor(LINK_PALETTE[station % LINK_PALETTE.length]);

/**
 * The least left margin of every chart of the Comms tab, wide enough for the
 * longest station name. Every chart takes the same figure, so their plots
 * start and end at the same pixel.
 */
export function commsGutter(labels: readonly string[]): number {
  const longest = Math.max(0, ...labels.map((l) => l.length));
  return Math.min(
    GUTTER_MAX_PX,
    Math.max(GUTTER_MIN_PX, longest * CHAR_PX + GUTTER_PAD_PX),
  );
}

/**
 * The distance to the nearest station along the flight, in the style of the
 * Flight Plan's other figures: a row of names above, the plan's steps in a
 * strip over the plot, the same time axis and no title. The line takes the
 * colour of the link that carries the signal at each moment, and the colour
 * of no contact where none does. Under the plot, one row for each station
 * shows when its link carries the signal, on the same axis and between the
 * same plot edges.
 */
function ContactCharts({
  series,
  gutter,
}: {
  series: ContactSeries;
  gutter: number;
}) {
  const { origin: startUt, phases, to } = usePlanAxis();
  const container = useRef<HTMLDivElement>(null);
  const insets = usePlotInsets(container);
  const stepMarks = usePlanStepMarks();
  if (to === undefined) return null;
  const marks = chartMarksAt(
    stepMarks,
    (ut) => (ut - startUt) / SECONDS_PER_MINUTE,
  );
  const { top, rows } = series;
  const domain: [number, number] = [0, (to - startUt) / SECONDS_PER_MINUTE];
  const lines: ChartSeries[] = series.line.map((piece) => ({
    id: `distance-${piece.carrier ?? "out"}`,
    label: piece.notKnown
      ? "Contact not known"
      : piece.carrier === undefined
        ? "Out of contact"
        : (rows[piece.carrier]?.label ?? "Link"),
    axis: "primary" as const,
    color: piece.notKnown
      ? NOT_KNOWN
      : piece.carrier === undefined
        ? NO_CONTACT
        : linkColor(piece.carrier),
    data: piece.points,
  }));
  const shaded: ChartSeries[] = [
    {
      id: "no-contact",
      label: "No contact",
      axis: "primary",
      color: NO_CONTACT,
      type: "band",
      fillOpacity: 0.3,
      data: series.noContact,
    },
    ...(series.notKnown.x.length > 0
      ? [
          {
            id: "not-known",
            label: "Contact not known",
            axis: "primary" as const,
            color: NOT_KNOWN,
            type: "band" as const,
            fillOpacity: 0.3,
            data: series.notKnown,
          },
        ]
      : []),
    ...(series.uncertain.x.length > 0
      ? [
          {
            id: "uncertain",
            label: "Some simulated runs lose contact",
            axis: "primary" as const,
            color: UNCERTAIN,
            type: "band" as const,
            fillOpacity: 0.3,
            data: series.uncertain,
          },
        ]
      : []),
  ];
  const bars: ChartSeries[] = rows.map((row, i) => ({
    id: `link-${row.label}`,
    label: row.label,
    axis: "primary",
    color: linkColor(i),
    type: "band",
    fillOpacity: 1,
    data: row.band,
  }));
  const centres = rows.map((_, i) => rows.length - 1 - i + 0.5);
  return (
    <Stack gap="related-dense">
      <FigureLegend series={shaded} />
      <StepStrip
        phases={phases}
        domain={domain}
        startUt={startUt}
        insets={insets}
      />
      <ChartMarks marks={marks}>
        <div
          ref={container}
          style={{ height: DISTANCE_HEIGHT_PX, width: "100%" }}
        >
          <UnframedGraph
            series={[...stepBands(phases, lines, startUt), ...shaded, ...lines]}
            xKind="value"
            xDomain={domain}
            xUnit="min"
            yDomainPrimary={[0, top]}
            yUnit="m"
            yAxisLabel="m"
            chrome="bare"
            legend="none"
            crosshair={false}
            yGutter={gutter}
            height={DISTANCE_HEIGHT_PX}
            aria-label="Distance to the nearest station along the flight"
          />
        </div>
        <div style={{ height: rows.length * ROW_PX + AXIS_PX, width: "100%" }}>
          <UnframedGraph
            series={bars}
            xKind="value"
            xDomain={domain}
            hideXAxis
            yDomainPrimary={[0, rows.length]}
            yTickValues={centres}
            yTickFormat={(v) => {
              const i = centres.findIndex((c) => Math.abs(c - v) < 1e-6);
              return i < 0 ? "" : rows[i].label;
            }}
            chrome="bare"
            legend="none"
            crosshair={false}
            yGutter={gutter}
            height={rows.length * ROW_PX + AXIS_PX}
            aria-label="Which link carries the signal along the flight"
          />
        </div>
      </ChartMarks>
    </Stack>
  );
}

/**
 * How long the predicted flight is in contact, the longest stretch out of it
 * and the number of losses, each a dash while no part of the flight is known.
 */
export function ContactFigures({ contacts }: { contacts: PlanningContacts }) {
  const someUnknown = (contacts.notKnown?.length ?? 0) > 0;
  /* Under a second of known flight is none: it writes as 0s, and taking the unknown stretches from the whole can leave a rounding remainder. */
  const nothingKnown = contacts.coveredSeconds < 1;
  return (
    <DataLineGroup>
      <DataLine label="In contact" aligned>
        {nothingKnown ? (
          <NullValue />
        ) : (
          <>
            <Unit value={value("s", contacts.contactSeconds)} /> of{" "}
            <Unit value={value("s", contacts.coveredSeconds)} />
            {someUnknown ? " known" : null}
          </>
        )}
      </DataLine>
      <DataLine label="Longest gap" aligned>
        {nothingKnown ? (
          <NullValue />
        ) : (
          <Unit value={value("s", contacts.longestGapSeconds)} />
        )}
      </DataLine>
      <DataLine label="Losses of signal" aligned>
        {nothingKnown ? <NullValue /> : contacts.lossCount}
      </DataLine>
    </DataLineGroup>
  );
}

/**
 * The Comms section of the Planning pane: how long the predicted flight is in
 * contact with a ground station, drawn along the flight for all stations and
 * for each, the longest stretch out of contact, the number of times contact is
 * lost and, past one second, the delay along the flight. Shown in the Planning
 * pane beside the Flight Plan section.
 */
function CommsSection() {
  return (
    <PlanAxisSteps>
      <CommsSectionBody />
    </PlanAxisSteps>
  );
}

function CommsSectionBody() {
  const contacts = usePlanningContacts();
  const { origin } = usePlanAxis();
  const reason = contactsReason(contacts, usePlanningRun().status === "ready");
  if (reason !== undefined || !contacts) {
    return <EmptyState>{reason}</EmptyState>;
  }
  const series = contactSeries(contacts, origin);
  const gutter = commsGutter(
    [...contacts.stations, ...contacts.relays].map((st) => st.name),
  );
  const delay = contacts.maxDelaySeconds;
  return (
    <Stack gap="related-compact">
      {series ? <ContactCharts series={series} gutter={gutter} /> : null}
      <ContactFigures contacts={contacts} />
      {delay !== undefined && delay > DELAY_SHOWN_ABOVE_SECONDS ? (
        <PlanFigures category={CATEGORY} yGutter={gutter} />
      ) : null}
    </Stack>
  );
}

/** The category the delay figure is contributed to, drawn inside this section rather than as a tab of its own. */
export const CATEGORY = "Comms";

CORE_UPLINK_CLIENT.registerContribution({
  id: "flight-plan-comms-plan-figures",
  contributes: "flight-plan.plan-figures",
  compute: () => [
    {
      category: CATEGORY,
      subject: "delay",
      series: [
        {
          id: "comms-delay",
          label: "Delay",
          source: { topic: "comms.delay", field: "oneWaySeconds" },
        },
      ],
      unit: "s",
    },
  ],
});

/** The out-of-contact time of a step's stretch as the step meter writes it, or `undefined` when the craft is in contact throughout. */
export function outOfContactLabel(
  contacts: PlanningContacts | undefined,
  stretch: { from: number; to: number },
): string | undefined {
  if (!contacts || contacts.state !== "ready") return undefined;
  const seconds = outOfContactBetween(contacts, stretch.from, stretch.to);
  return seconds > 0 ? writeQuantity(value("s", seconds)) : undefined;
}

CORE_UPLINK_CLIENT.registerContribution({
  id: "flight-plan-comms-step-meters",
  contributes: "flight-plan.step-meters",
  compute: () => [
    {
      step: "*",
      label: "Out of contact",
      value: "",
      valueFor: (stretch) => outOfContactLabel(planningContactsNow(), stretch),
    },
  ],
});

registerAugment({
  id: "flight-plan.comms.planning",
  augments: "mode-sections.planning",
  label: "Comms",
  priority: 1,
  component: CommsSection,
});

export { CommsSection };

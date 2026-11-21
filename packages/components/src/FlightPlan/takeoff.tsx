import {
  SIMULATED_RUNS,
  shareOfRuns,
  usePlanningBalance,
  usePlanningTakeoff,
} from "@ksp-gonogo/core";
import { type Tone, value } from "@ksp-gonogo/sitrep-sdk";
import {
  Badge,
  DataLine,
  DataLineGroup,
  Stack,
  Unit,
} from "@ksp-gonogo/ui-kit";
import { DrawnPlots } from "../Plots/PlotBoard";
import { alignmentOf } from "./alignment";
import { takeoffPlots } from "./takeoffPlots";

/** The height, in px, the two plots are fitted into. */
const PLOT_HEIGHT_PX = 230;

/** A reading with its badge pushed to the right edge of the readout, so the badges of consecutive lines stand in one column. */
function WithBadge({
  badge,
  children,
}: Readonly<{
  badge: { label: string; tone: Tone } | undefined;
  children: React.ReactNode;
}>) {
  return (
    <span
      style={{
        display: "flex",
        width: "100%",
        justifyContent: "space-between",
        alignItems: "baseline",
        gap: "var(--gap-related-compact)",
      }}
    >
      <span>{children}</span>
      {badge && (
        <Badge size="sm" tone={badge.tone}>
          {badge.label}
        </Badge>
      )}
    </span>
  );
}

/** Why a craft does not leave the ground, in the words the badge on its lift-off line gives. */
const CAUSE = { nose: "Nose stays down", slow: "Too slow" } as const;

/**
 * How the craft's take-off from a runway goes in the predicted flight: the
 * alignment of its lift and thrust against its mass, where it lifts off and,
 * when it does not, why, and plots of speed and height along the runway with
 * the drawn runs shaded about the main run. The badges stand in one column at
 * the right. Drawn in the Flight Plan section when the plan starts with a
 * take-off.
 */
export function TakeoffReadout() {
  const takeoff = usePlanningTakeoff();
  const balance = usePlanningBalance();
  if (!takeoff) return null;
  const { main } = takeoff;
  const alignment = balance ? alignmentOf(balance) : [];
  return (
    <Stack gap="related-dense">
      <DataLineGroup>
        {alignment.map((line) => (
          <DataLine key={line.id} label={line.label} aligned>
            <WithBadge badge={line.badge}>{line.reading}</WithBadge>
          </DataLine>
        ))}
        <DataLine label="Lift-off" aligned>
          <WithBadge
            badge={
              takeoff.cause
                ? { label: CAUSE[takeoff.cause], tone: "caution" }
                : undefined
            }
          >
            {main.liftOffAt === undefined ? (
              "Does not lift off"
            ) : (
              <>
                T+ <Unit value={value("s", main.liftOffAt)} decimals={0} /> at{" "}
                <Unit value={value("m", main.distance)} decimals={0} />
              </>
            )}
          </WithBadge>
        </DataLine>
        {takeoff.tailStrike > 0 && (
          <DataLine label="Tail" aligned tone="caution">
            {`Scrapes the runway in ${shareOfRuns(takeoff.tailStrike, takeoff.of)} of ${SIMULATED_RUNS}`}
          </DataLine>
        )}
      </DataLineGroup>
      <DrawnPlots
        plots={takeoffPlots(takeoff)}
        minPlotPx={200}
        fitHeight={PLOT_HEIGHT_PX}
      />
    </Stack>
  );
}

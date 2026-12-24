import { datedFrom, value } from "@ksp-gonogo/sitrep-sdk";
import {
  Countdown,
  Grid,
  NULL_DISPLAY,
  Section,
  SectionTitle,
  Text,
  Unit,
} from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";
import { useHeldRegime } from "./descentRegime";
import { impactTimeField, isPowered, touchdownSpeedOf } from "./fullDeployFall";
import { GridCellPair, Mps } from "./readouts";
import type { LandingModel } from "./useLandingModel";

/** Air thin enough that the descent is effectively vacuum, so the readout says so rather than quoting zeroes. */
const NEGLIGIBLE_DENSITY = 0.001; // kg/m³, the base unit a bare operand takes

function airDensity({ flight, flightReading }: LandingModel): ReactNode {
  if (flight?.atmDensity == null || !flight.atmDensity.isFinite()) {
    return NULL_DISPLAY;
  }
  if (flight.atmDensity.lessThan(NEGLIGIBLE_DENSITY)) return "negligible";
  return <Unit value={flightReading.atmDensity} decimals={3} />;
}

/** The atmospheric and unsolved boards; a vacuum solve reads from `SolutionReadouts` instead. */
export function DescentBoard({ model }: Readonly<{ model: LandingModel }>) {
  const {
    board,
    landing,
    landingReading,
    landingCurrency,
    flight,
    solution,
    solveCurrency,
    orbitImpactSeconds,
    runImpactSeconds,
    runSpeed,
  } = model;

  const regime = useHeldRegime(
    landing?.descentRegime,
    landing?.dragToWeightRatio,
  );

  if (board === "atmospheric-aware") {
    const impactField = impactTimeField(landing);
    return (
      <Section>
        <SectionTitle>Atmospheric descent (estimate)</SectionTitle>
        <Grid cols="auto 1fr" gap="label-value" rowGap="readout-row">
          <GridCellPair label="Terminal">
            {<Mps v={landing?.terminalVelocity} from={landingCurrency} />}
          </GridCellPair>
          <GridCellPair label="Touchdown">
            {
              <Mps
                v={touchdownSpeedOf(landing, runSpeed)}
                from={runSpeed === undefined ? landingCurrency : solveCurrency}
              />
            }
          </GridCellPair>
          <GridCellPair label="Impact in">
            {runImpactSeconds != null ? (
              <Countdown
                value={datedFrom(solveCurrency, value("s", runImpactSeconds))}
                precise
              />
            ) : landing?.[impactField] == null ? (
              NULL_DISPLAY
            ) : (
              <Countdown value={landingReading[impactField]} precise />
            )}
          </GridCellPair>
          {/* The regime weighs drag against weight, which says nothing of a descent the engines hold. */}
          {regime && !isPowered(landing) && (
            <GridCellPair label="Regime">{regime}</GridCellPair>
          )}
        </Grid>
        {runSpeed === undefined &&
          landing?.fullDeployTouchdownSpeed == null && (
            <Text level="muted" size="xs">
              est · current config
              {landing?.parachuteState === "armed" ? " · excludes chute" : ""}
            </Text>
          )}
      </Section>
    );
  }

  // In atmosphere with no terminal velocity yet: show velocity, air density and that drag is still building, labelled as an estimate.
  if (board === "atmospheric-estimate") {
    return (
      <Section>
        <SectionTitle>Atmospheric descent (estimate)</SectionTitle>
        <Grid cols="auto 1fr" gap="label-value" rowGap="readout-row">
          <GridCellPair label="Vertical">
            {<Mps v={solution.verticalSpeed} from={solveCurrency} />}
          </GridCellPair>
          <GridCellPair label="Horizontal">
            {<Mps v={solution.horizontalSpeed} from={solveCurrency} />}
          </GridCellPair>
          <GridCellPair label="Air density">{airDensity(model)}</GridCellPair>
        </Grid>
        <Text level="muted" size="xs">
          {flight?.atmDensity?.lessThan(NEGLIGIBLE_DENSITY)
            ? "negligible drag · near free-fall, terminal velocity resolves as air thickens"
            : "above terminal · drag building, terminal velocity resolves as descent continues"}
        </Text>
      </Section>
    );
  }

  if (board === "atmospheric-unmodelled") {
    return (
      <Section>
        <Text level="muted" size="xs">
          descent in atmosphere · no terrain model (no body data)
        </Text>
      </Section>
    );
  }

  // Not yet falling toward terrain, but the craft's own orbit meets the surface: the warning comes from the conic, whatever body it is around.
  if (board === "not-descending" && orbitImpactSeconds != null) {
    return (
      <Section>
        <SectionTitle>Orbit meets the surface</SectionTitle>
        <Grid cols="auto 1fr" gap="label-value" rowGap="readout-row">
          <GridCellPair label="Impact in">
            <Countdown
              value={datedFrom(solveCurrency, value("s", orbitImpactSeconds))}
              precise
            />
          </GridCellPair>
        </Grid>
      </Section>
    );
  }

  if (board === "no-solution") {
    return (
      <Section>
        <Text level="muted">no solution · no body data</Text>
      </Section>
    );
  }

  return null;
}

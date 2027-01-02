import { deriveReading, readingOf, value } from "@ksp-gonogo/sitrep-sdk";
import { Grid, Section, SectionTitle, Text } from "@ksp-gonogo/ui-kit";
import { Fragment, type ReactNode } from "react";
import { descentVelocityOf } from "./crossSectionPlot";
import { GridCellPair, Metres, Mps, ReadingMps } from "./readouts";
import type { LandingModel } from "./useLandingModel";

type Model = Readonly<{ model: LandingModel }>;

/** The solve's velocity split; the atmospheric-estimate board carries its own, and this never depends on a plot restating it. */
export function VelocitySection({ model }: Model) {
  const { board, solution } = model;
  if (board === "atmospheric-estimate" || solution.horizontalSpeed == null) {
    return null;
  }
  return (
    <Section>
      <SectionTitle>Velocity</SectionTitle>
      <SpeedGrid model={model} />
    </Section>
  );
}

/**
 * The craft's vertical and horizontal speeds. While the figures for now are the
 * prediction's, each row shows the speed last received and the predicted one
 * on rows of their own, labelled as the altitude's are; `children` are further rows of the same grid.
 */
export function SpeedGrid({
  model,
  children,
}: Model & Readonly<{ children?: ReactNode }>) {
  const { flightReading, solution, solveCurrency, speedsCarried } = model;
  const rows = [
    ["Vertical", "verticalSpeed"],
    ["Horizontal", "horizontalSpeed"],
  ] as const;
  const received =
    flightReading.state === "observed" || flightReading.state === "held"
      ? descentVelocityOf(flightReading.value)
      : undefined;
  if (!speedsCarried || received === undefined) {
    return (
      <Grid cols="auto 1fr" gap="label-value" rowGap="readout-row">
        {rows.map(([label, key]) => (
          <GridCellPair key={key} label={label}>
            <Mps v={solution[key]} from={solveCurrency} />
          </GridCellPair>
        ))}
        {children}
      </Grid>
    );
  }
  const speed = (figure: number | null) =>
    figure === null ? undefined : value("m/s", figure);
  return (
    <Grid cols="auto 1fr" gap="label-value" rowGap="readout-row">
      {rows.map(([label, key]) => (
        <Fragment key={key}>
          <GridCellPair label={label}>{null}</GridCellPair>
          <GridCellPair label="Last observed">
            <ReadingMps
              reading={readingOf(flightReading, (f) =>
                speed(descentVelocityOf(f)[key]),
              )}
              figure={received[key]}
            />
          </GridCellPair>
          <GridCellPair label="Prediction">
            <ReadingMps
              reading={deriveReading(
                flightReading,
                (f) => speed(descentVelocityOf(f)[key]),
                () => speed(solution[key]),
              )}
              figure={solution[key]}
            />
          </GridCellPair>
        </Fragment>
      ))}
      {children}
    </Grid>
  );
}

/** Plain AGL, for a width with no altitude rail. */
export function HeightSection({ model }: Model) {
  return (
    <Section>
      <SectionTitle>Height</SectionTitle>
      <Grid cols="auto 1fr" gap="label-value" rowGap="readout-row">
        <GridCellPair label="AGL">
          {<Metres m={model.heightFromTerrain} from={model.solveCurrency} />}
        </GridCellPair>
      </Grid>
    </Section>
  );
}

export function DivertSection({ model }: Model) {
  const { landed, noLandingVector, targetRange } = model;
  if (landed || noLandingVector || targetRange === undefined) return null;
  return (
    <Section>
      <SectionTitle>Divert</SectionTitle>
      <Grid cols="auto 1fr" gap="label-value" rowGap="readout-row">
        <GridCellPair label="Target range">
          {<Metres m={targetRange} from={model.solveCurrency} />}
        </GridCellPair>
      </Grid>
    </Section>
  );
}

export function ComDatumNote({ model }: Model) {
  if (!model.usingComDatum) return null;
  return (
    <Text level="muted" size="xs">
      root-part altitude (lowest-point datum unavailable)
    </Text>
  );
}

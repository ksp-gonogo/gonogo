import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  Countdown,
  Grid,
  HeldFigure,
  NULL_DISPLAY,
  Section,
  SectionTitle,
  Unit,
} from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";
import { Temp } from "../ThermalStatus/readouts";
import { heightFigure } from "./entryLayers";
import type { EntryMoment } from "./entryMoments";
import { GridCellPair, Mps } from "./readouts";
import type { Entry } from "./useEntry";

/** Nearer than this to its moment, a row says it is happening, s. */
const NOW_WITHIN = 1.5;

/** A moment against the instant on show: how long until it, or how long since. */
function When({ ut, nowUt }: { ut: number; nowUt: number }) {
  const ahead = ut - nowUt;
  if (Math.abs(ahead) < NOW_WITHIN) return "now";
  const until = <Countdown value={value("s", Math.abs(ahead))} precise />;
  return ahead > 0 ? <>in {until}</> : <>{until} ago</>;
}

function Height({ m }: { m: number | undefined }) {
  if (m === undefined) return NULL_DISPLAY;
  const { height, decimals } = heightFigure(m);
  return <Unit value={height} decimals={decimals} />;
}

function Load({ g }: { g: number | undefined }) {
  return g === undefined ? (
    NULL_DISPLAY
  ) : (
    <Unit value={value("g", g)} decimals={1} />
  );
}

/**
 * What happens on the way down through the air, and when: predicted until its
 * moment has come, and as it was received from then on. While every row is
 * predicted the heading says so for them all; once one has been received, each
 * that is still predicted carries the mark of its own.
 */
export function EntrySection({ entry }: Readonly<{ entry: Entry }>) {
  const { moments, nowUt } = entry.drawing;
  const { peakHeat, load, chutesPart, chutesFull } = moments;
  const received = [peakHeat, load, chutesPart, chutesFull].some(
    (m) => m?.measured,
  );
  const row = (
    label: string,
    moment: EntryMoment | undefined,
    figures: (moment: EntryMoment) => ReactNode,
  ) => {
    if (!moment)
      return <GridCellPair label={label}>{NULL_DISPLAY}</GridCellPair>;
    const when = <When ut={moment.ut} nowUt={nowUt} />;
    const marked = received && !moment.measured;
    return (
      <GridCellPair
        label={label}
        tone={(moment.heat?.share ?? 0) >= 1 ? "nogo" : undefined}
      >
        {figures(moment)} ·{" "}
        {marked ? <Predicted>{when}</Predicted> : <Whole>{when}</Whole>}
      </GridCellPair>
    );
  };
  return (
    <Section>
      <SectionTitle>{received ? "Entry" : "Entry (predicted)"}</SectionTitle>
      <Grid
        data-grid-clipped=""
        cols="auto 1fr"
        gap="label-value"
        rowGap="readout-row"
      >
        {row("Peak heat", peakHeat, ({ heat }) =>
          heat ? (
            <>
              {heat.title}{" "}
              <Whole>
                <Temp kelvin={heat.temperature} />,{" "}
                <Unit value={value("%", heat.share * 100)} decimals={0} /> of
                limit
              </Whole>
            </>
          ) : (
            NULL_DISPLAY
          ),
        )}
        {row("Entry load", load, (m) => (
          <Whole>
            <Load g={m.load} /> at <Height m={m.altitude} />
          </Whole>
        ))}
        {entry.parachutes &&
          row("Chutes semi-deployed", chutesPart, (m) => (
            <Whole>
              <Height m={m.altitude} />, <Mps v={m.speed} />
            </Whole>
          ))}
        {entry.parachutes &&
          row("Chutes deployed", chutesFull, (m) => (
            <Whole>
              <Height m={m.altitude} />, <Load g={m.load} />
            </Whole>
          ))}
      </Grid>
    </Section>
  );
}

/** Figures that stay on one line beside their label, and break between each other once the tile is too narrow for that. */
function Whole({ children }: { children: ReactNode }) {
  return <span data-grid-whole="">{children}</span>;
}

/** The mark of a row still predicted, at its end. */
function Predicted({ children }: { children: ReactNode }) {
  return (
    <HeldFigure data-grid-whole="" kind="modelled" caption="predicted">
      {children}
    </HeldFigure>
  );
}

import type { Reading, Value } from "@ksp-gonogo/sitrep-sdk";
import {
  EmptyState,
  Meter,
  type MeterProps,
  NULL_DISPLAY,
  Panel,
  Section,
  Stack,
  Unit,
  VisuallyHidden,
} from "@ksp-gonogo/ui-kit";
import { BAND_COLOR, BAND_LABEL, type Band, bandBadge } from "./bands";
import { FluxReading, TempOverMax, TempReading } from "./readouts";
import {
  bandTagStyle,
  MAX_TAG_STYLE,
  READOUT_GROUPS_STYLE,
  ROW_BODY_STYLE,
  ROW_HEADER_STYLE,
  ROW_LABEL_STYLE,
  TEMP_READOUT_STYLE,
  TEMP_VALUE_STYLE,
} from "./styles";
import type { Overheat } from "./useOverheat";

type KelvinReading = Reading<Value<"K">> | undefined;

export interface MeterRow {
  band: Band;
  /** True when `ratio` is drawn from the model, so the row writes the ratio rather than temperatures the model does not carry. */
  modelled: boolean;
  ratio: MeterProps["value"];
  temp: KelvinReading;
  max: KelvinReading;
}

export interface ThermalStatusViewProps {
  noData: boolean;
  /** Draw the model's figures where the readings carry them. */
  reckoned?: boolean;
  worstBand: Band;
  /** Each row is `null` when it is not drawn. */
  hottest: (MeterRow & { name: string | undefined }) | null;
  engine: MeterRow | null;
  shield: {
    temp: Reading<Value<"K">> | undefined;
    flux: Reading<Value<"kW">> | undefined;
  } | null;
  /** The first part the live run has overheating ahead of now; `null` when it is not drawn. */
  overheat?: Overheat | null;
}

export function ThermalStatusView({
  noData,
  reckoned = false,
  worstBand,
  hottest,
  engine,
  shield,
  overheat = null,
}: ThermalStatusViewProps) {
  const badge = bandBadge(worstBand);
  return (
    <>
      {worstBand === "critical" && !noData && (
        <VisuallyHidden role="alert" aria-live="assertive">
          Thermal critical
        </VisuallyHidden>
      )}
      <Panel
        panelTitle="THERMAL"
        panelBadges={[badge]}
        sections={[
          noData && (
            <Section key="absence" full>
              <EmptyState>No thermal data</EmptyState>
            </Section>
          ),
          /* No ScrollArea here: Panel's body is already the scroller. */
          !noData && (overheat || hottest || engine || shield) && (
            <Section key="rows" full>
              <Stack style={READOUT_GROUPS_STYLE}>
                {overheat && (
                  <Section>
                    <div style={ROW_HEADER_STYLE}>
                      <div style={ROW_LABEL_STYLE}>{overheat.text}</div>
                      <span style={bandTagStyle("critical")}>
                        in <Unit value={overheat.in} />
                      </span>
                    </div>
                  </Section>
                )}

                {hottest && (
                  <Section>
                    <div style={ROW_HEADER_STYLE}>
                      <div style={ROW_LABEL_STYLE}>Hottest part</div>
                      <span style={bandTagStyle(hottest.band)}>
                        {BAND_LABEL[hottest.band]}
                      </span>
                    </div>
                    <Meter
                      label={hottest.name ?? NULL_DISPLAY}
                      value={hottest.ratio}
                      reckoned={reckoned}
                      fillColor={BAND_COLOR[hottest.band]}
                      valueLabelNode={
                        hottest.modelled ? undefined : (
                          <TempOverMax temp={hottest.temp} max={hottest.max} />
                        )
                      }
                    />
                  </Section>
                )}

                {engine && (
                  <Section>
                    <div style={ROW_HEADER_STYLE}>
                      <div style={ROW_LABEL_STYLE}>Hottest engine</div>
                      <span style={bandTagStyle(engine.band)}>
                        {BAND_LABEL[engine.band]}
                      </span>
                    </div>
                    <Meter
                      label="Temperature"
                      value={engine.ratio}
                      fillColor={BAND_COLOR[engine.band]}
                      valueLabelNode={
                        <TempOverMax temp={engine.temp} max={engine.max} />
                      }
                    />
                  </Section>
                )}

                {shield && (
                  <Section>
                    <div style={ROW_LABEL_STYLE}>Heat shield</div>
                    <div style={ROW_BODY_STYLE}>
                      <div style={TEMP_READOUT_STYLE}>
                        <span style={TEMP_VALUE_STYLE}>
                          <TempReading
                            reading={shield.temp}
                            reckoned={reckoned}
                          />
                        </span>
                        <span style={MAX_TAG_STYLE}>
                          · flux{" "}
                          <FluxReading
                            reading={shield.flux}
                            reckoned={reckoned}
                          />
                        </span>
                      </div>
                    </div>
                  </Section>
                )}
              </Stack>
            </Section>
          ),
        ]}
      />
    </>
  );
}

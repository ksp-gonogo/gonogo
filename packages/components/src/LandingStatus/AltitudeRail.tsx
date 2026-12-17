/**
 * The altimeter as a full-height rail down one edge of the landing widget: AGL falling toward the ground line, the suicide-burn ignition band shaded as a hot zone, and, under delay, the ignition cue beneath it.
 * `agl` is handed to the `Tape` as a whole reading so the rail marks a held height itself; before data arrives it renders an empty scale.
 * The scale is a window around the craft sized by its height and vertical speed: below it, as far as it falls in `LOOKAHEAD_SECONDS` (never less than a tenth of its height) and no lower than the lower of the ground and sea level, so the scale tightens as the craft closes on the ground. Both levels are always drawn, pinned to an edge when off the scale. A craft on the ground has nothing below it to scale to, so its scale ends at the ground line.
 */

import { type Reading, type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { Tape, Text, writeQuantity } from "@ksp-gonogo/ui-kit";
import { memo } from "react";
import { sameContent } from "../shared/sameContent";

/** The rail's scale, drawn again only when a figure it shows moves: its band, markers and limits are worked out anew on every render of the rail. */
const RailTape = memo(Tape<"m">, sameContent);

/** Where the model puts the craft now on the rail's scale, with the interval it claims around that. */
export interface RailPrediction {
  value: Value<"m">;
  bounds?: { lo: Value<"m">; hi: Value<"m"> };
}

export interface AltitudeRailProps {
  /** Height above terrain, of the vessel's lowest point unless `centreOfMass`. */
  agl: Reading<Value<"m">>;
  /** The vessel rests on the ground: the scale ends at the ground line, not at sea level beneath it. */
  landed?: boolean;
  /** The height is the root part's, the lowest-point datum being unavailable: the rail draws no burn band and names no ignition. */
  centreOfMass?: boolean;
  /** Descent rate, downward-positive, m/s; `null` when unknown, which runs the scale down to the lower of the ground and sea level. */
  verticalSpeed: number | null;
  /** Where the model puts the craft now, as a height on this rail's scale. Drawn beside the pointer, never in its place. */
  prediction?: RailPrediction | null;
  /** Sea level as a height on this rail's scale: below the ground over land, above it below sea level. */
  seaLevel?: Value<"m"> | null;
  /** AGL at which the suicide burn must begin, metres. */
  ignitionAltitude: number | null;
  /** Seconds to the latest ignition. */
  suicideBurnCountdown: number | null;
  /** True while the engines are lit, from a reading of now: the footer says so instead of counting down to an ignition that has happened. */
  burning?: boolean;
  /** The burn solve rests on a dated reading: no ignition band is drawn and the footer names nothing, since "no burn" would claim the solve found none. */
  instructionWithheld?: boolean;
  /** The link is live, so the widget's headline already counts down to the burn and the footer would repeat it: no footer is written and the scale takes its height. */
  live?: boolean;
}

/** How far ahead the scale looks along the craft's vertical motion. */
const LOOKAHEAD_SECONDS = 20;

/** Round up to a "nice" 1/2/5 x 10^n tick spacing. */
function niceStep(x: number): number {
  if (!(x > 0)) return 100;
  const pow = 10 ** Math.floor(Math.log10(x));
  const n = x / pow;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * pow;
}

/** An instrument dimension: the least height at which the scale's end labels and ticks stay clear of one another. */
const RAIL_MIN_SCALE_PX = 100;

export function AltitudeRail({
  agl,
  centreOfMass = false,
  landed = false,
  prediction = null,
  seaLevel = null,
  verticalSpeed,
  ignitionAltitude,
  suicideBurnCountdown,
  burning = false,
  instructionWithheld = false,
  live = false,
}: Readonly<AltitudeRailProps>) {
  const ground = value("m", 0);
  const height = agl.value ?? ground;
  // Quantised to the millimetre: the solve reaches this through pow and exp, whose last bits differ between platforms, and the rail must draw the same band everywhere.
  const ignition =
    !centreOfMass && ignitionAltitude != null && ignitionAltitude > 0
      ? value("m", Math.round(ignitionAltitude * 1000) / 1000)
      : null;
  const predicted = prediction?.bounds?.hi ?? prediction?.value ?? ground;
  const floor = landed || seaLevel === null ? ground : ground.min(seaLevel);
  const reach =
    verticalSpeed === null
      ? null
      : value("m", Math.abs(verticalSpeed) * LOOKAHEAD_SECONDS);
  const rising = verticalSpeed !== null && verticalSpeed < 0;
  const above = rising && reach !== null ? height.plus(reach) : height;
  const top = above
    .max(predicted)
    .max(ignition ?? ground)
    .max(value("m", 1));
  const bottom =
    reach === null
      ? floor
      : floor.max(height.minus(reach.max(height.scaled(0.1))));
  const span = top.minus(bottom);
  const tickStep = value("m", niceStep(span.magnitude / 4));

  // The hot band: from the ground up to the ignition altitude, the region in which the burn must already have started.
  const zones =
    ignition != null
      ? [
          {
            from: ground,
            to: ignition,
            color: "var(--color-nogo-text)",
            label: "burn",
          },
        ]
      : undefined;

  const near = suicideBurnCountdown != null && suicideBurnCountdown <= 5;
  // Written only under delay, where the headline shows the burn-GO clock and nothing else counts down to ignition, and only with a burn to describe.
  const footer =
    centreOfMass || instructionWithheld || live
      ? null
      : burning
        ? "burning"
        : suicideBurnCountdown == null
          ? null
          : suicideBurnCountdown <= 0
            ? "past ignition"
            : `ignite in ${writeQuantity(value("s", Math.ceil(suicideBurnCountdown)))}`;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        height: "100%",
        // Root-relative, so the rail's rhythm tracks the browser font size.
        gap: "0.25rem",
        minWidth: 0,
      }}
    >
      {/* Never shrunk below the scale's own labels: a tile short enough to squeeze it further scrolls instead of painting the scale onto the ignition cue. */}
      <div style={{ flex: 1, minHeight: RAIL_MIN_SCALE_PX, width: "100%" }}>
        <RailTape
          fillHeight
          labelSide="right"
          width={64}
          value={agl}
          min={bottom}
          max={top.plus(span.scaled(0.1))}
          tickStep={tickStep}
          groundLine={ground}
          seaLevel={seaLevel ?? undefined}
          zones={zones}
          markers={
            prediction === null
              ? undefined
              : [
                  {
                    value: prediction.value,
                    bounds: prediction.bounds,
                    color: "var(--color-warn-mark)",
                    label: "prediction",
                  },
                ]
          }
          aria-label={
            centreOfMass
              ? "Root-part altitude above terrain"
              : "Altitude above terrain"
          }
        />
      </div>
      {/* Panel.Body supplies the outer inset. */}
      {footer !== null && (
        <div style={{ alignSelf: "stretch" }}>
          <Text tone={near ? "go" : undefined} level="muted" size="xs">
            {footer}
          </Text>
        </div>
      )}
    </div>
  );
}

import { AugmentSlot } from "@ksp-gonogo/core";
import type { Tone } from "@ksp-gonogo/sitrep-sdk";
import {
  Card,
  Cluster,
  type ContributedEntries,
  Contribution,
  EmptyState,
  FramedDisplay,
  Inline,
  Meter,
  MeterStack,
  ReadoutCaption,
  Stack,
} from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";
import { CrewMoveControl } from "./CrewMoveControl";
import { EvaKerbalRow } from "./EvaKerbalRow";

/** Avatar cell bounds. Sized off the roster's measured width, not the viewport, since a tile's width has no fixed relation to the window. */
const AVATAR_CELL_MIN_PX = 36;
const AVATAR_CELL_MAX_PX = 56;
/** Fraction of the measured roster width the avatar cell targets before clamping. */
const AVATAR_CELL_WIDTH_FRACTION = 0.2;
/** Seed width until the first measurement lands: the default 6-column width, so first paint is mid-range. */
export const AVATAR_MEASURE_SEED = { w: 232, h: 0 };

export function avatarCellSizePx(containerWidthPx: number): number {
  return Math.round(
    Math.min(
      AVATAR_CELL_MAX_PX,
      Math.max(
        AVATAR_CELL_MIN_PX,
        containerWidthPx * AVATAR_CELL_WIDTH_FRACTION,
      ),
    ),
  );
}

export function renderRoster({
  known,
  outOfContact,
  crewCount,
  outsideCount = 0,
  names,
  seats,
  avatarSizePx,
  avatarBound,
  rowToneByName,
  omitCardFor,
  suppressNameFor,
}: {
  known: boolean;
  /** The craft has no link home, so a roster that never arrived is not one still to come. */
  outOfContact: boolean;
  crewCount: number | undefined;
  /** Kerbals of this craft who are outside it: it is not unmanned while any are. */
  outsideCount?: number;
  names: string[];
  /** The title of the part each kerbal sits in, by name, for the ones the vessel says. */
  seats: ReadonlyMap<string, string>;
  avatarSizePx: number;
  /** Reserve the leading avatar cell: an augment that can render is bound to `crew-status.avatar`. */
  avatarBound: boolean;
  rowToneByName: ReadonlyMap<string, Tone>;
  /** Skip this row's Card entirely: the EVA header already named this
   *  kerbal and nothing else is bound to their row. */
  omitCardFor?: string;
  /** Keep this row's Card, but drop its name text: the EVA header already
   *  named this kerbal, and the Card still has other content to show. */
  suppressNameFor?: string;
}): React.ReactNode {
  if (!known) {
    return outOfContact ? (
      <EmptyState>Out of contact, who is aboard is not known</EmptyState>
    ) : (
      <EmptyState>Waiting for telemetry...</EmptyState>
    );
  }

  // Only conclude "Unmanned" once the headcount itself has arrived; capacity can land first.
  if (crewCount === undefined) {
    return <EmptyState>Waiting for telemetry...</EmptyState>;
  }

  if (crewCount === 0) {
    return (
      <EmptyState>
        {outsideCount > 0 ? "No kerbals aboard" : "Unmanned, no kerbals aboard"}
      </EmptyState>
    );
  }

  const rosterListStyle = {
    listStyle: "none",
    margin: "var(--gap-related-comfortable) 0 0",
    padding: 0,
    /* Wider than the gap inside each Card, so rows read as separate surfaces. */
    gap: "var(--gap-section)",
  } as const;

  if (names.length === 0) {
    return (
      <Stack as="ul" style={rosterListStyle}>
        <EmptyState>
          {crewCount} aboard, names unavailable. Crew names can be withheld when
          the vessel is out of CommNet range
        </EmptyState>
      </Stack>
    );
  }

  return (
    <Stack as="ul" style={rosterListStyle}>
      {names.map((name, index) => {
        if (name === omitCardFor) return null;
        const suppressName = name === suppressNameFor;
        return (
          <Card
            as="li"
            key={name}
            tone={rowToneByName.get(name)}
            // The row's identity for assistive tech while its visible name is suppressed.
            aria-label={suppressName ? name : undefined}
            /* The avatar is a visual, so it sits in a framed left aside; the aside sets the frame's corner. */
            title={suppressName ? undefined : name}
            titleRight={
              <Inline>
                <AugmentSlot
                  name="crew-status.row-badges"
                  props={{ crewName: name, crewIndex: index }}
                />
              </Inline>
            }
            left={
              avatarBound ? (
                <CrewAvatarCell
                  sizePx={avatarSizePx}
                  slot={
                    <div style={AVATAR_LAYER_STYLE}>
                      <div style={{ width: "100%", height: "100%" }}>
                        <AugmentSlot
                          name="crew-status.avatar"
                          props={{ crewName: name, crewIndex: index }}
                        />
                      </div>
                    </div>
                  }
                />
              ) : undefined
            }
          >
            {seats.has(name) && (
              <Cluster justify="start" align="center" style={SEAT_ROW_STYLE}>
                <ReadoutCaption>{seats.get(name)}</ReadoutCaption>
                <CrewMoveControl name={name} />
              </Cluster>
            )}
            <Contribution
              slot="meters"
              component={CrewMeters}
              filter={(entry) => entry.row === name}
            />
          </Card>
        );
      })}
    </Stack>
  );
}

/**
 * The Move button's hit target is taller than the part-name line beside it.
 * The negative block margin lets the button overhang the row's padding so the
 * row stays as tall as the text and the button stays centred on it.
 */
const SEAT_ROW_STYLE = {
  marginBlock: "calc(-1 * var(--overhang-glyph-button))",
} as const;

// The augment slot layer fills the avatar cell and centres its content.
const AVATAR_LAYER_STYLE = {
  position: "absolute",
  inset: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
} as const;

/** The meters Uplinks addressed to one kerbal, as a stack under the kerbal's name. */
function CrewMeters({ entries }: ContributedEntries<"meters">) {
  return (
    <MeterStack style={CREW_METERS_STYLE} role="group" aria-label="Vitals">
      {entries.map((entry) => (
        <Meter
          key={entry.id}
          label={entry.label}
          value={entry.value}
          tone={entry.tone}
          valueLabel={entry.valueLabel}
        />
      ))}
    </MeterStack>
  );
}

/** Indents a row's contributed meters under the kerbal's name, and keeps a gap
 *  before the next roster row. Carried on the stack itself rather than on a
 *  wrapper here, so a kerbal with no meters leaves no padding behind. */
const CREW_METERS_STYLE = {
  paddingBottom: "var(--gap-crew-meters)",
  paddingLeft: "var(--indent-row)",
} as const;

/** Framed square for the avatar augment; `position: relative` so the slot layer fills it. */
function CrewAvatarCell({
  slot,
  sizePx,
}: Readonly<{ slot: ReactNode; sizePx: number }>) {
  return (
    <FramedDisplay
      data-testid="crew-avatar-cell"
      style={{
        position: "relative",
        flex: "0 0 auto",
        width: `${sizePx}px`,
        height: `${sizePx}px`,
      }}
    >
      {slot}
    </FramedDisplay>
  );
}

/** The kerbals outside the craft, named and marked as out, each with its helmet, kit and lamp. */
export function EvaCrewList({
  kerbals,
}: Readonly<{
  kerbals: readonly {
    kerbalVesselId: string | null | undefined;
    name: string;
  }[];
}>) {
  return (
    <Stack as="ul" style={EVA_LIST_STYLE}>
      {kerbals.map((kerbal) => (
        <EvaKerbalRow
          key={kerbal.kerbalVesselId ?? kerbal.name}
          kerbalVesselId={kerbal.kerbalVesselId}
          name={kerbal.name}
        />
      ))}
    </Stack>
  );
}

const EVA_LIST_STYLE = {
  listStyle: "none",
  margin: "var(--gap-related-comfortable) 0 0",
  padding: 0,
  gap: "var(--gap-section)",
} as const;

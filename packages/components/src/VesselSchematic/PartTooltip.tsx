import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  Box,
  Floating,
  HeldFigure,
  heldFigureOf,
  heldMarking,
  Meter,
  resourceColor,
  Unit,
} from "@ksp-gonogo/ui-kit";
import type { CSSProperties } from "react";
import { PartActionCount } from "./PartActionMenu";
import { ONLY_IN_FLIGHT } from "./PartWindow";
import { CHUTE_STATE_TEXT, chuteStateOf } from "./partChute";
import { METER_STATUS_COLOR } from "./partMeters";
import type {
  VesselSchematicPart,
  VesselSchematicPartActionEntry,
  VesselSchematicPartMetaEntry,
  VesselSchematicPartMeterEntry,
} from "./shipTopology";

/** The hovered part's facts, its contributed meters and status rows, and a raw row for any resource no meter covers. */
export function PartTooltip({
  hovered,
  meters,
  meta,
  pointer,
  showActionCount,
  notInFlight = false,
  contributedActions,
}: {
  hovered: VesselSchematicPart;
  /** The same `partMeters` list the in-body bars read, rendered through ui-kit's `<Meter>`. */
  meters: readonly VesselSchematicPartMeterEntry[];
  meta: readonly VesselSchematicPartMetaEntry[];
  /** The viewport point the card attaches to: the pointer, or the focused part's centre. */
  pointer: { x: number; y: number };
  showActionCount: boolean;
  /** True in the vehicle editor: where the actions would be counted the card says the game offers none. */
  notInFlight?: boolean;
  /** The part's buttons from `vessel-schematic.part-actions`, counted with the game's own. */
  contributedActions?: readonly VesselSchematicPartActionEntry[];
}) {
  const meteredResourceNames = new Set(meters.map((m) => m.resource));
  const otherResources =
    hovered.resources?.filter((r) => !meteredResourceNames.has(r.n)) ?? [];
  const maxTemperatureK = hovered.maxTemperatureK ?? hovered.maxTemp;
  const chuteState = chuteStateOf(hovered.partState);
  return (
    <Floating anchor={pointer} style={TOOLTIP}>
      <div style={TOOLTIP_TITLE}>{hovered.title || hovered.name}</div>
      <div style={TOOLTIP_ROW}>
        <span>type</span>
        <span style={TOOLTIP_ROW_VALUE}>{hovered.type}</span>
      </div>
      <div style={TOOLTIP_ROW}>
        <span>mass</span>
        <span style={TOOLTIP_ROW_VALUE}>
          <Unit
            value={hovered.dryMass == null ? null : value("t", hovered.dryMass)}
            decimals={3}
          />
        </span>
      </div>
      {hovered.temperatureK !== undefined &&
      maxTemperatureK != null &&
      maxTemperatureK > 0 ? (
        <div style={TOOLTIP_ROW}>
          <span>temp</span>
          <span style={TOOLTIP_ROW_VALUE}>
            <Unit value={value("K", hovered.temperatureK)} decimals={0} />
            {" / "}
            <Unit value={value("K", maxTemperatureK)} decimals={0} />
          </span>
        </div>
      ) : null}
      {chuteState ? (
        <div style={TOOLTIP_ROW}>
          <span>parachute</span>
          <span style={TOOLTIP_ROW_VALUE}>
            {CHUTE_STATE_TEXT.get(chuteState) ?? chuteState}
          </span>
        </div>
      ) : null}
      <div style={TOOLTIP_ROW}>
        <span>stage</span>
        <span style={TOOLTIP_ROW_VALUE}>{hovered.stage}</span>
      </div>
      {/* Mounting is the subscription that makes the mod enumerate the part's PAW, so only for the hovered part. */}
      {showActionCount && notInFlight ? (
        <div style={TOOLTIP_ROW}>{ONLY_IN_FLIGHT}</div>
      ) : null}
      {showActionCount && !notInFlight ? (
        <>
          <PartActionCount
            flightId={hovered.flightId}
            contributed={contributedActions}
          />
          <div style={TOOLTIP_ROW}>Open to see this part's window</div>
        </>
      ) : null}
      {meters.map((m) => (
        <TooltipMeter key={`meter-${m.resource}`} entry={m} />
      ))}
      {otherResources.map((r) => (
        <div style={TOOLTIP_ROW} key={r.n}>
          <span>{r.n}</span>
          <span style={TOOLTIP_ROW_VALUE}>
            <Unit value={value("units", r.a)} decimals={0} />
            {" / "}
            <Unit value={value("units", r.c)} decimals={0} />
          </span>
        </div>
      ))}
      {meta.map((m) =>
        m.kind === "ratio" ? (
          <Meter
            key={`meta-${m.label}`}
            label={m.label}
            value={
              m.value == null
                ? null
                : heldFigureOf(value("ratio", m.value), m.held)
            }
            tone={m.tone}
          />
        ) : (
          <div style={TOOLTIP_ROW} key={`meta-${m.label}`}>
            <span>{m.label}</span>
            <span style={TOOLTIP_ROW_VALUE}>
              <MetaText text={m.text} held={m.held} />
            </span>
          </div>
        ),
      )}
    </Floating>
  );
}

/** A contributed text row's text, with the held mark while the reading it came from is held. */
function MetaText({
  text,
  held,
}: Pick<VesselSchematicPartMetaEntry, "held"> & { text: string | undefined }) {
  const marking = heldMarking(held);
  if (marking === null || text === undefined) return <>{text}</>;
  return (
    <HeldFigure kind={marking.kind} caption={marking.caption}>
      {text}
    </HeldFigure>
  );
}

/** One contributed meter, in a frame in the layout when its status is low or critical so the next row cannot paint over it the way it did an outline. */
function TooltipMeter({ entry: m }: { entry: VesselSchematicPartMeterEntry }) {
  const meter = (
    <Meter
      label={m.displayName}
      /* Handed over as they arrived: `Meter` marks a held figure and places a band, which a bare quantity would strip. */
      value={m.amount}
      capacity={m.capacity}
      fillColor={resourceColor(m.resource)}
    />
  );
  if (!m.status) return meter;
  return (
    <Box
      bordered
      pad="chip"
      radius="regular"
      style={{ borderColor: METER_STATUS_COLOR[m.status] }}
    >
      {meter}
    </Box>
  );
}

const TOOLTIP: CSSProperties = {
  background: "var(--color-surface-sunken)",
  color: "var(--color-text-primary)",
  fontSize: "var(--font-size-compact)",
  padding: "var(--inset-surface)",
  border: "var(--border-width-hairline) solid var(--color-border-strong)",
  borderRadius: "var(--radius-regular)",
  pointerEvents: "none",
  minWidth: "140px",
};

const TOOLTIP_TITLE: CSSProperties = {
  fontWeight: "var(--font-weight-semibold)",
  color: "var(--color-go-text)",
  marginBottom: "var(--gap-under-title)",
  wordBreak: "break-word",
};

const TOOLTIP_ROW: CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  gap: "var(--gap-section)",
  color: "var(--color-text-muted)",
};

const TOOLTIP_ROW_VALUE: CSSProperties = { color: "var(--color-text-primary)" };

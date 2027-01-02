import { useTelemetry } from "@ksp-gonogo/core";
import { useCommand, useStream } from "@ksp-gonogo/sitrep-client";
import { type SystemUplinkHealth, stillTrue } from "@ksp-gonogo/sitrep-sdk";
import { CloseIcon } from "@ksp-gonogo/ui";
import { type BoundControlCommand, IconButton } from "@ksp-gonogo/ui-kit";
import type { CSSProperties, ReactNode } from "react";
import { type FleetVessel, hasEnded, isLost } from "./fleet";

/** The command that takes a craft off this command centre's catalog, or null for one that cannot be dismissed. */
export type DismissVessel = (vessel: FleetVessel) => BoundControlCommand | null;

/**
 * The dismissal a widget hands to every place it shows a destroyed or lost craft, set up once in the widget's own body.
 * A lost craft that is the one being flown has none: its own screens say it is lost from its catalog entry.
 * Nor has any lost craft under a mod that cannot dismiss one.
 */
export function useDismissEnded(): DismissVessel {
  const dismiss = useCommand("trackingStation.catalog.dismiss");
  const flownId = stillTrue(useTelemetry("vessel.identity"), null)?.vesselId;
  const dismissesLost = useModDismissesLost();
  return (vessel) =>
    hasEnded(vessel) ||
    (dismissesLost && isLost(vessel) && vessel.id !== flownId)
      ? dismiss.with(
          { vesselId: vessel.id },
          { label: `Dismiss ${vessel.name}` },
        )
      : null;
}

/**
 * Whether the running mod takes a lost craft off the catalog, which it does from
 * contract 52.31. An earlier mod answers that it did and drops the request.
 */
function useModDismissesLost(): boolean {
  const health = useStream<SystemUplinkHealth>("system.uplinkHealth");
  const contract =
    health.state === "observed" || health.state === "held"
      ? health.value.coreContract
      : null;
  if (contract === null) return false;
  return contract.major > 52 || (contract.major === 52 && contract.minor >= 31);
}

/** The width and height of the mark at the start of a craft's row, which the dismissal stands in for. */
const MARK_SIZE = 8;

const SLOT: CSSProperties = {
  position: "relative",
  flex: "0 0 auto",
  width: MARK_SIZE,
  height: MARK_SIZE,
};

/** At the end of a line the control takes the whole of its target, 24 px on a mouse and the touch target under a finger, so it never lies over the badge before it; only under a finger does that make the line taller. */
const SLOT_LINE_END: CSSProperties = {
  ...SLOT,
  width: "max(24px, var(--control-height-touch))",
  height: `max(${MARK_SIZE}px, var(--control-height-touch))`,
};

const CENTRED: CSSProperties = {
  position: "absolute",
  top: "50%",
  left: "50%",
  transform: "translate(-50%, -50%)",
  display: "flex",
};

/*
 * In a row the craft's name starts 7 px after the mark, and a tap on it must not
 * dismiss the craft. The glyph stays centred on the mark, so the target reaches
 * as far left, up and down as the button is large, and its right side is cut
 * 11 px from the centre: the 4 px half of the mark and the 7 px before the name.
 * A clip path cuts what a pointer can hit as well as what is drawn, so the
 * other three sides are let out far enough to keep the focus ring.
 */
const AT_MARK: CSSProperties = {
  ...CENTRED,
  clipPath: "inset(-4px calc(50% - 11px) -4px -4px)",
};

/**
 * Takes a destroyed or lost craft off this command centre's catalog. At
 * `mark` it is drawn in the place of the mark at the start of the craft's row;
 * at `line-end` it takes its own room at the end of a line, after the craft's
 * badge. Draws `children`, the mark itself, for any other craft or with no
 * dismissal to call.
 */
export function DismissEnded({
  vessel,
  onDismiss,
  place = "mark",
  children = null,
}: {
  vessel: FleetVessel;
  onDismiss?: DismissVessel;
  place?: "mark" | "line-end";
  children?: ReactNode;
}) {
  const command = onDismiss?.(vessel);
  if (command == null) return children;
  /* The control is laid out of the flow on a box no taller than the mark, so its target can be as large as a finger needs while the line keeps the height it has without it. */
  return (
    <span style={place === "mark" ? SLOT : SLOT_LINE_END}>
      <span style={place === "mark" ? AT_MARK : CENTRED}>
        <IconButton
          command={command}
          aria-label={`Dismiss ${vessel.name} from the catalog`}
        >
          <CloseIcon size={12} />
        </IconButton>
      </span>
    </span>
  );
}

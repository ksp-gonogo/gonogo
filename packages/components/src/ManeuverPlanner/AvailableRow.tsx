import { value } from "@ksp-gonogo/sitrep-sdk";
import { NULL_DISPLAY, type ReckoningMarking, Unit } from "@ksp-gonogo/ui-kit";
import { FeasibilityChip, Label, PreviewValue, ValueNum } from "./styles";

interface AvailableRowProps {
  /** Vessel-total ΔV in m/s off the shared budget, `null` when there is no usable figure. */
  availableDeltaV: number | null;
  /** The mark on the available figure where it was worked out here, else `null`. */
  availableMarking?: ReckoningMarking | null;
  feasible: boolean | null;
}

/** The vessel's vacuum ΔV total beside the plan's feasibility verdict, labelled with the vacuum basis. */
export function AvailableRow({
  availableDeltaV,
  availableMarking,
  feasible,
}: AvailableRowProps) {
  return (
    <>
      <Label>Available (VAC)</Label>
      <PreviewValue>
        <ValueNum>
          {availableDeltaV === null ? (
            NULL_DISPLAY
          ) : (
            <Unit
              value={value("m/s", availableDeltaV)}
              marked={availableMarking}
              decimals={0}
            />
          )}
        </ValueNum>
        {feasible !== null && (
          <FeasibilityChip $ok={feasible}>
            {feasible ? "OK" : "SHORT"}
          </FeasibilityChip>
        )}
      </PreviewValue>
    </>
  );
}

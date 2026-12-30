import { value } from "@ksp-gonogo/sitrep-sdk";
import { type ReckoningMarking, Unit } from "@ksp-gonogo/ui-kit";
import type { PlanResult } from "./planning";
import {
  FeasibilityBanner,
  FeasibilityBannerBody,
  FeasibilityBannerTitle,
} from "./styles";

interface ShortfallBannerProps {
  feasible: boolean | null;
  plan: PlanResult;
  requiredDeltaV: number;
  /** Vessel-total ΔV in m/s off the shared budget, `null` when there is no usable figure. */
  availableDeltaV: number | null;
  /** The mark on the available figure where it was worked out here, else `null`. */
  availableMarking?: ReckoningMarking | null;
  /** The mark the required figure inherits from the orbit the plan was computed from. */
  marking: ReckoningMarking | null;
}

export function ShortfallBanner({
  feasible,
  plan,
  requiredDeltaV,
  availableDeltaV,
  availableMarking,
  marking,
}: ShortfallBannerProps) {
  const available = availableDeltaV;
  // The null check only narrows for the compiler: the planner judges feasibility only against a real figure.
  if (feasible !== false || !plan || available === null) return null;
  return (
    <FeasibilityBanner role="status" aria-live="polite">
      <FeasibilityBannerTitle>
        ΔV shortfall: can't add node
      </FeasibilityBannerTitle>
      <FeasibilityBannerBody>
        Required{" "}
        <Unit
          value={value("m/s", requiredDeltaV)}
          marked={marking}
          decimals={0}
        />{" "}
        · available (VAC){" "}
        <Unit
          value={value("m/s", available)}
          marked={availableMarking}
          decimals={0}
        />{" "}
        ·{" "}
        <Unit
          value={value("m/s", requiredDeltaV - available)}
          marked={marking ?? availableMarking}
          decimals={0}
        />{" "}
        short.
      </FeasibilityBannerBody>
    </FeasibilityBanner>
  );
}

import { usePlanningArrival, usePlanningStartUt } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { DataLine, DataLineGroup, NullValue, Unit } from "@ksp-gonogo/ui-kit";
import type { PlanPhase } from "./phases";
import type { PlanStep } from "./plan";

/**
 * How a Transfer step arrives at its target in the predicted flight: the
 * periapsis above the target's surface, and the time from the step's start to
 * passing it. Both hold the null token until the prediction reaches the target.
 * Drawn in the detail of the Transfer step.
 */
export function TransferReadout({
  step,
  phase,
}: Readonly<{ step: PlanStep; phase: PlanPhase | undefined }>) {
  const arrival = usePlanningArrival();
  const startUt = usePlanningStartUt();
  const arrived =
    phase && !phase.unmet && arrival && arrival.body === step.inputs.to
      ? {
          periapsis: arrival.periapsis,
          after: startUt + arrival.t - phase.from,
        }
      : undefined;
  return (
    <DataLineGroup>
      <DataLine label="Periapsis" aligned>
        {arrived ? (
          <Unit value={value("m", arrived.periapsis).in("km")} decimals={1} />
        ) : (
          <NullValue />
        )}
      </DataLine>
      <DataLine label="Time to periapsis" aligned>
        {arrived ? <Unit value={value("s", arrived.after)} /> : <NullValue />}
      </DataLine>
    </DataLineGroup>
  );
}

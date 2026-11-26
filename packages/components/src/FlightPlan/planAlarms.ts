import { ACTION_GROUP_READINGS, actionGroupOf } from "@ksp-gonogo/core";
import type { TopicId, UplinkAlarmTrigger } from "@ksp-gonogo/sitrep-sdk";
import type { FlightPlan } from "./plan";
import { useFlightPlan } from "./planStore";
import { useCraftPlanId } from "./section";

/** The alarm one Action group step asks for: the group to fire, and the published alarm trigger that fires it. */
export interface PlanAlarmRequest {
  plan: string;
  step: string;
  name: string;
  group: number;
  trigger: UplinkAlarmTrigger;
}

/**
 * The alarms a plan asks for, one per Action group step that has a condition:
 * the alarm's own trigger shapes, so the craft judges and fires it as it does
 * any alarm. A step with no condition asks for none: it has nothing for an
 * alarm to watch. A time after lift-off is turned into the game time it falls
 * at, so it asks for none before `launchUt` is known. A step on a reading the
 * prediction does not produce asks for none.
 */
export function planAlarmRequests(
  plan: FlightPlan | undefined,
  launchUt: number | undefined,
): PlanAlarmRequest[] {
  if (!plan) return [];
  return plan.steps.flatMap((step): PlanAlarmRequest[] => {
    const spec = actionGroupOf(step);
    if (!spec) return [];
    const base = {
      plan: plan.id,
      step: step.id,
      name: spec.label === "" ? `Action group ${spec.group}` : spec.label,
      group: spec.group,
    };
    if (spec.when === "time") {
      if (launchUt === undefined || spec.after === undefined) return [];
      return [
        {
          ...base,
          /* No lead: nothing is to be warned of, and a lead would slow the warp the operator is flying. */
          trigger: {
            kind: "time",
            ut: launchUt + spec.after,
            leadSeconds: 0,
          },
        },
      ];
    }
    if (spec.when !== "threshold") return [];
    const reading = spec.reading;
    if (
      reading === undefined ||
      !(reading in ACTION_GROUP_READINGS) ||
      spec.limit === undefined
    )
      return [];
    const cut = reading.lastIndexOf(".");
    return [
      {
        ...base,
        trigger: {
          kind: "threshold",
          topic: reading.slice(0, cut) as TopicId,
          fieldPath: reading.slice(cut + 1),
          op: spec.op,
          value: spec.limit,
          sustainSeconds: spec.sustain,
          vantage: spec.vantage,
        },
      },
    ];
  });
}

/** The plan applied to the craft being looked at, with no plan when none is. */
export function useAppliedFlightPlan(): FlightPlan | undefined {
  return useFlightPlan(useCraftPlanId());
}

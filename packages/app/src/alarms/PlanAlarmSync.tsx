import {
  planAlarmRequests,
  useAppliedFlightPlan,
  useApplyCount,
  useLoadedSave,
} from "@ksp-gonogo/components";
import { useTelemetry } from "@ksp-gonogo/core";
import { stillTrue } from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useRef } from "react";
import { toAlarmTrigger } from "../uplinks/useAlarmRequest";
import type { AlarmService } from "./AlarmHostContext";

/**
 * Arms the alarms the plan applied to the craft being flown asks for: an Action
 * group step with a condition becomes an alarm owned by the plan, which the
 * craft judges and fires as it does any alarm, and which is removed when the
 * plan is. Draws nothing.
 *
 * The alarms belong to the craft this screen is looking at, which is the one
 * the plan was applied to, to that apply of it and to that craft's flight by
 * its launch time. Only
 * a screen that holds the alarms arms them, which is the main screen: a station
 * or pilot screen shows the main screen's plan and has no service to arm with,
 * so it does nothing, and a plan is armed once.
 */
export function PlanAlarmSync({ service }: { service: AlarmService }) {
  const plan = useAppliedFlightPlan();
  const save = useLoadedSave();
  const identity = stillTrue(useTelemetry("vessel.identity"), undefined);
  const vessel = identity?.vesselId;
  const launchUt =
    identity?.launchUt == null ? undefined : Number(identity.launchUt);
  const apply = useApplyCount(
    save === undefined || vessel === undefined
      ? undefined
      : { save, craft: vessel },
  );
  /* The plan this screen last armed on each craft of each save, so taking a plan off a craft takes its alarms off. */
  const armed = useRef(new Map<string, string>());
  useEffect(() => {
    const sync = service.syncPlanAlarms;
    /* With no save known there is no applied plan to read, which is not the same as one taken off. */
    if (!sync || vessel === undefined || save === undefined) return;
    const flight = launchUt ?? 0;
    const craft = `${save}/${vessel}`;
    const before = armed.current.get(craft);
    if (before !== undefined && before !== plan?.id) {
      sync.call(service, { plan: before, save, vessel, flight }, []);
    }
    if (!plan) {
      armed.current.delete(craft);
      return;
    }
    armed.current.set(craft, plan.id);
    sync.call(
      service,
      { plan: plan.id, save, vessel, flight, apply },
      planAlarmRequests(plan, launchUt).map((r) => ({
        step: r.step,
        name: r.name,
        group: r.group,
        trigger: toAlarmTrigger(r.trigger),
      })),
    );
  }, [service, plan, save, vessel, launchUt, apply]);
  return null;
}

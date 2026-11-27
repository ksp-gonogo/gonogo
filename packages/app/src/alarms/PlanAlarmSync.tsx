import {
  planAlarmRequests,
  useApplyCount,
  useFlownFlightPlan,
  useLoadedSave,
  usePlanStepsFired,
} from "@ksp-gonogo/components";
import { useTelemetry } from "@ksp-gonogo/core";
import { CELESTIAL_FACTS, useProcessor } from "@ksp-gonogo/sitrep-client";
import { Situation, stillTrue } from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useMemo, useRef } from "react";
import { toAlarmTrigger } from "../uplinks/useAlarmRequest";
import type { AlarmService } from "./AlarmHostContext";

const NO_STEPS: readonly { id: string }[] = [];

/**
 * Sends the craft being flown the plan applied to it, as one upload the craft
 * works through on its own clock: each step up to the last Action group step
 * becomes an alarm owned by the plan, ended by the condition the craft judges
 * aboard, and an armed step fires its group as it ends. Taking the plan off
 * the craft sends it an empty one. Draws nothing.
 *
 * The alarms belong to the craft this screen is looking at, which is the one
 * the plan was applied to, to that apply of it and to that craft's flight by
 * its launch time. Only a screen that holds the alarms arms them, which is the
 * host: a screen joined to it shows the host's plan and has no service to arm
 * with, so it does nothing, and a plan is armed once.
 */
export function PlanAlarmSync({ service }: { service: AlarmService }) {
  const plan = useFlownFlightPlan();
  const facts = useProcessor(CELESTIAL_FACTS);
  const ctx = useMemo(
    () => ({
      indexOfBody: (name: string) =>
        facts?.state === "observed" || facts?.state === "held"
          ? facts.value?.bodies.find((b) => b.name === name)?.index
          : undefined,
    }),
    [facts],
  );
  const save = useLoadedSave();
  const identity = stillTrue(useTelemetry("vessel.identity"), undefined);
  const vessel = identity?.vesselId;
  const launchUt =
    identity?.launchUt == null ? undefined : Number(identity.launchUt);
  /* A launched craft whose launch time cannot be read: which flight its alarms are for is not known. */
  const flightUnread =
    launchUt === undefined && identity?.situation !== Situation.PreLaunch;
  const apply = useApplyCount(
    save === undefined || vessel === undefined
      ? undefined
      : { save, craft: vessel },
  );
  /* A fire forgotten, as a revert does, leaves its step to be armed again. */
  const fired = usePlanStepsFired(
    {
      save: save ?? "",
      vessel: vessel ?? "",
      plan: plan?.id ?? "",
      apply,
      flight: launchUt,
    },
    plan?.steps ?? NO_STEPS,
  );
  /* The plan this screen last armed on each craft of each save, so taking a plan off a craft takes its alarms off. */
  const armed = useRef(new Map<string, string>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: synced again when a step's fire is recorded or forgotten, which the effect reads through the service
  useEffect(() => {
    const sync = service.syncPlanAlarms;
    /* With no save known there is no applied plan to read, which is not the same as one taken off. */
    if (!sync || vessel === undefined || save === undefined) return;
    /* Nothing is armed or removed until the flight can be told. */
    if (flightUnread) return;
    const craft = `${save}/${vessel}`;
    const before = armed.current.get(craft);
    if (before !== undefined && before !== plan?.id) {
      sync.call(service, { plan: before, save, vessel, flight: launchUt }, []);
    }
    if (!plan) {
      armed.current.delete(craft);
      return;
    }
    armed.current.set(craft, plan.id);
    sync.call(
      service,
      { plan: plan.id, save, vessel, flight: launchUt, apply },
      planAlarmRequests(plan, ctx).map((r) => ({
        step: r.step,
        name: r.name,
        ...(r.group === undefined ? {} : { group: r.group }),
        /* Never judged here: the craft ends the step, and the fire notice says so. */
        trigger: toAlarmTrigger({ kind: "time", ut: 0, leadSeconds: 0 }),
        aboard: r.aboard,
      })),
    );
  }, [service, plan, ctx, save, vessel, launchUt, flightUnread, apply, fired]);
  return null;
}

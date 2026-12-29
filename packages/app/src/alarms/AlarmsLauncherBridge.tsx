import {
  type AlarmCreator,
  type AlarmManagerLookup,
  type AlarmsLauncher,
  AlarmsLauncherProvider,
  type PendingAlarmSummary,
} from "@ksp-gonogo/components";
import { useModal } from "@ksp-gonogo/ui";
import { type ReactNode, useCallback, useMemo } from "react";
import { ModalTelemetryBridge } from "../telemetry/ModalTelemetryBridge";
import { AlarmsModal, type AlarmsModalProps } from "./AlarmsModal";
import type { Alarm, AlarmSnapshot, AlarmTrigger } from "./types";

/**
 * Provides an `AlarmsLauncher` to the subtree that wraps `useModal().open`
 * so widgets (e.g. `ActionGroup`) can open the alarms modal pre-populated
 * with `onFire` set to a chosen action key. Identical wiring
 * for main + station: only the backing snapshot/CRUD callbacks change,
 * which the screens already build for `AlarmsFab`.
 */
export function AlarmsLauncherBridge({
  useSnapshot,
  onAdd,
  onUpdate,
  onDelete,
  onWarpTo,
  children,
}: {
  useSnapshot: () => AlarmSnapshot;
  onAdd: AlarmsModalProps["onAdd"];
  onUpdate: AlarmsModalProps["onUpdate"];
  onDelete: AlarmsModalProps["onDelete"];
  onWarpTo: () => void;
  children: ReactNode;
}) {
  const { open } = useModal();
  const launcher: AlarmsLauncher = useCallback(
    (opts) => {
      open(
        <ModalTelemetryBridge>
          <AlarmsModal
            useSnapshot={useSnapshot}
            onAdd={onAdd}
            onUpdate={onUpdate}
            onDelete={onDelete}
            prefill={{
              name: opts.name,
              onFire:
                opts.action === undefined
                  ? undefined
                  : [{ kind: "action-group", action: opts.action }],
            }}
          />
        </ModalTelemetryBridge>,
        { title: "Mission Alarms" },
      );
    },
    [open, useSnapshot, onAdd, onUpdate, onDelete],
  );
  // Direct-create path used by Mission Director's parameter bells, and by an
  // Uplink's own alarm request. Skips the modal entirely: the click already
  // encodes everything the alarm needs (contract id, parameter title, target
  // state; or the Uplink's trigger and its dedupe key).
  const creator: AlarmCreator<AlarmTrigger> = useCallback(
    (req) => {
      onAdd({
        name: req.name?.trim() || defaultNameForTrigger(req.trigger),
        trigger: req.trigger,
        requestedBy: req.requestedBy,
        eventKey: req.eventKey,
      });
    },
    [onAdd],
  );
  const snap = useSnapshot();
  const manager = useMemo<AlarmManagerLookup>(() => {
    return {
      find: (matcher) => {
        for (const a of snap.alarms) {
          if (matcher(a.trigger as unknown)) return a.id;
        }
        return null;
      },
      remove: (id: string) => {
        onDelete(id);
      },
    };
  }, [snap, onDelete]);
  const pending = useMemo(
    () => pendingAlarmSummaries(snap.alarms, snap.scetArmRefusals),
    [snap],
  );
  return (
    <AlarmsLauncherProvider
      launcher={launcher}
      creator={creator as AlarmCreator<unknown>}
      manager={manager}
      pending={pending}
      warpTo={onWarpTo}
    >
      {children}
    </AlarmsLauncherProvider>
  );
}

/**
 * The alarms yet to fire, soonest first. An alarm with no instant sorts after
 * every alarm with one, in the order it was set.
 *
 * One the simulation refused to watch is left out, since it can never fire and
 * so can never stop a warp it was set to end.
 */
export function pendingAlarmSummaries(
  alarms: readonly Alarm[],
  refused: Readonly<Record<string, string>> | null = {},
): PendingAlarmSummary[] {
  const refusals = refused ?? {};
  return alarms
    .filter((a) => a.state === "pending" || a.state === "arming")
    .filter((a) => !(a.id in refusals))
    .map((a) => ({
      id: a.id,
      name: a.name,
      ut: a.trigger.kind === "time" ? a.trigger.ut : (a.followedUT ?? null),
    }))
    .sort((a, b) => {
      if (a.ut === null) return b.ut === null ? 0 : 1;
      if (b.ut === null) return -1;
      return a.ut - b.ut;
    });
}

function defaultNameForTrigger(trigger: AlarmTrigger): string {
  if (trigger.kind === "contract-parameter") {
    return `${trigger.parameterTitle} → ${trigger.targetState}`;
  }
  return "Alarm";
}

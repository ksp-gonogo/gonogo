import type { ComponentProps } from "@ksp-gonogo/core";
import {
  defineTopicManifest,
  registerComponent,
  useActionInput,
  useGameContext,
} from "@ksp-gonogo/core";
import { useCommand, useFrameSelect } from "@ksp-gonogo/sitrep-client";
import {
  type AnyBoundCommand,
  observedValue,
  stillTrue,
  type TinyEssential,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { NULL_DISPLAY, writeQuantity } from "@ksp-gonogo/ui-kit";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  useAlarmCreator,
  useAlarmsLauncher,
  usePendingAlarms,
  useWarpToAlarm,
} from "../shared/AlarmsLauncher";
import { magnitudeOf } from "../shared/magnitude";
import { sameContent } from "../shared/sameContent";
import { figureFromHere, useDelayFromHere } from "../shared/useDelayFromHere";
import { useWarpIntent } from "../shared/WarpIntent";
import type { TimeTrigger } from "../TransferWindow/config";
import { delayRequiringAlarm } from "./alarmGate";
import {
  type WarpControlActions,
  type WarpControlConfig,
  warpActions,
} from "./config";
import { WarpControlConfigForm } from "./WarpControlConfigForm";
import { WarpControlView } from "./WarpControlView";
import read from "./warp-control.declarations.g";
import {
  type WarpEventTarget,
  warpEventTargets,
  warpToEvent,
} from "./warpEvents";
import { normalizeWarpMode, topWarpIndex, warpLabel } from "./warpLevels";

export { delayRequiringAlarm } from "./alarmGate";
export type { WarpControlActions, WarpControlConfig } from "./config";

const topics = defineTopicManifest({
  channels: ["time.warp"],
  optionalChannels: read.optionalChannels,
  fields: [
    "time.warp.warpRate",
    "time.warp.warpRateIndex",
    "time.warp.maxWarpRateIndex",
    "time.warp.warpMode",
    "time.warp.paused",
    "comms.delay.oneWaySeconds",
    "vessel.orbit.patches",
    "vessel.identity.vesselId",
    "trackingStation.catalog.entries",
    "comms.nextLoss.ut",
    "comms.nextLoss.nextAcquisitionUt",
    "comms.nextLoss.basis",
    "comms.nextLoss.lowConfidence",
    "comms.nextLoss.coveredToUt",
    "vessel.light.nextSunriseUt",
    "vessel.light.nextSunsetUt",
    "vessel.light.basis",
    "vessel.light.sunlit",
    "vessel.light.sweptToUt",
  ],
});

/** Everything the body and the tiny form share: the warp reading, the pause and alarm gates, and the actions bound to them. */
function useWarpControl(config: WarpControlConfig | undefined) {
  // Every warp field is a discrete simulation mode that cannot drift between updates, so the last state received still holds.
  const warpReading = topics.useTelemetry("time.warp");
  const warp = stillTrue(warpReading, undefined);
  const indexRaw = warp?.warpRateIndex;
  const isPaused = warp?.paused;
  const announceWarpIntent = useWarpIntent();
  const warpCmd = useCommand("time.setWarpIndex");
  const pauseCmd = useCommand("time.setPaused");

  // Optimistic pause intent, so a click before the confirming push lands still sends the right state.
  const [pauseIntent, setPauseIntent] = useState<boolean | null>(null);
  const effectivePaused = pauseIntent ?? isPaused;
  const isPausedRef = useRef(isPaused);
  isPausedRef.current = isPaused;
  // The intent ends when the game confirms it, and also when the game stops saying anything about pause, since no later push would end it.
  useEffect(() => {
    if (pauseIntent === null) return;
    if (isPaused === pauseIntent || isPaused === undefined) {
      setPauseIntent(null);
    }
  }, [pauseIntent, isPaused]);

  // Warp works in Flight, SpaceCenter and TrackingStation: a wider gate than the shared `flight` requirement.
  const { scene, hasGameSignal } = useGameContext();
  const warpableScene =
    scene === "Flight" ||
    scene === "SpaceCenter" ||
    scene === "TrackingStation";

  const currentIndex =
    typeof indexRaw === "number" && Number.isFinite(indexRaw)
      ? Math.round(indexRaw)
      : null;

  const pending = usePendingAlarms();
  const openAlarms = useAlarmsLauncher();
  const createAlarm = useAlarmCreator<TimeTrigger>();
  const warpTo = useWarpToAlarm();
  const delayReading = topics.useTelemetry("comms.delay");
  const delayFromHere = useDelayFromHere();
  const delayHere =
    delayFromHere === undefined
      ? stillTrue(delayReading, undefined)
      : { oneWaySeconds: value("s", delayFromHere) };
  const blockingDelay = delayRequiringAlarm(delayHere);
  // Only in flight, and only with an alarm pipeline that could satisfy the gate.
  const alarmRequired =
    config?.requireAlarmUnderDelay !== false &&
    scene === "Flight" &&
    pending !== null &&
    pending.length === 0 &&
    blockingDelay !== null;

  const eventReadings = {
    orbit: observedValue(topics.useTelemetry("vessel.orbit")),
    catalog: stillTrue(
      topics.useTelemetry("trackingStation.catalog"),
      undefined,
    ),
    identity: stillTrue(topics.useTelemetry("vessel.identity"), undefined),
    loss: stillTrue(topics.useTelemetry("comms.nextLoss"), undefined),
    light: stillTrue(topics.useTelemetry("vessel.light"), undefined),
    oneWaySeconds: delayHere?.oneWaySeconds?.valueOf(),
  };
  // Judged against the clock every frame, and the same list until a target's instant or wording changes.
  const eventsRef = useRef<readonly WarpEventTarget[]>([]);
  const events = useFrameSelect((clock) => {
    const viewUt = clock?.viewUt();
    const next = warpEventTargets({
      ...eventReadings,
      viewUt:
        viewUt !== undefined && Number.isFinite(viewUt) ? viewUt : undefined,
    });
    if (!sameContent(next, eventsRef.current)) eventsRef.current = next;
    return eventsRef.current;
  });

  const mode = normalizeWarpMode(warp?.warpMode);
  const [refusedPresses, setRefusedPresses] = useState(0);
  /*
   * The rung last commanded, held while the reading still shows the rung it
   * was commanded from, so a second step builds on the first instead of
   * repeating it. Dropped when the reading moves or the command does not take.
   */
  const commandedRef = useRef<{ index: number; from: number | null } | null>(
    null,
  );
  const stepBase =
    commandedRef.current !== null && commandedRef.current.from === currentIndex
      ? commandedRef.current.index
      : currentIndex;
  const stepBaseRef = useRef(stepBase);
  stepBaseRef.current = stepBase;
  /* Announced before the command, so this screen alone skips its unscheduled-warp alert for it. */
  const noteWarpSent = (idx: number) => {
    announceWarpIntent?.();
    commandedRef.current = { index: idx, from: currentIndex };
    stepBaseRef.current = idx;
  };
  const noteWarpSentRef = useRef(noteWarpSent);
  noteWarpSentRef.current = noteWarpSent;
  // One command per rung, kept while the handle is, so a button given the same rung is given the same command.
  const warpCommand = useMemo(() => {
    const byRung = new Map<number, AnyBoundCommand>();
    return (idx: number): AnyBoundCommand => {
      const kept = byRung.get(idx);
      if (kept) return kept;
      const command = warpCmd.with(
        { index: idx },
        {
          label: `Warp to ${warpLabel(idx, mode)}`,
          before: () => noteWarpSentRef.current(idx),
          onRejected: () => {
            commandedRef.current = null;
          },
        },
      );
      byRung.set(idx, command);
      return command;
    };
  }, [warpCmd, mode]);
  // A bound key presses a warp without a button of this widget's own to draw the outcome.
  const setWarp = (idx: number) => {
    noteWarpSent(idx);
    warpCmd.dangerouslySendWithoutInput({ index: idx }).catch(() => {
      commandedRef.current = null;
    });
  };
  const effectivePausedRef = useRef(effectivePaused);
  effectivePausedRef.current = effectivePaused;
  const pausedAskedRef = useRef<boolean | null>(null);
  const pauseCommand = pauseCmd.toArgs<boolean>((paused) => ({ paused }), {
    label: "Pause",
    before: (args) => {
      const next = args?.paused ?? !effectivePausedRef.current;
      pausedAskedRef.current = next;
      effectivePausedRef.current = next;
      setPauseIntent(next);
    },
    // An acknowledged command that left the game's state unchanged did not take.
    onConfirmed: () => {
      if (isPausedRef.current !== pausedAskedRef.current) {
        setPauseIntent(null);
      }
    },
    onRejected: () => setPauseIntent(null),
  });
  // A bound key toggles pause without a button of this widget's own to draw the outcome.
  const togglePause = () => {
    const next = !effectivePausedRef.current;
    effectivePausedRef.current = next;
    setPauseIntent(next);
    pauseCmd
      .dangerouslySendWithoutInput({ paused: next })
      .then(() => {
        if (isPausedRef.current !== next) setPauseIntent(null);
      })
      .catch(() => setPauseIntent(null));
  };

  const armEventAction = (
    id: string,
    payload: { kind: string; value?: unknown },
  ) => {
    if (payload.kind === "button" && payload.value !== true) return undefined;
    const target = events.find((e) => e.id === id);
    if (
      !createAlarm ||
      !target ||
      !warpToEvent(target, { createAlarm, warpTo })
    ) {
      return undefined;
    }
    return { Armed: target.alarmName };
  };

  useActionInput<WarpControlActions>({
    "step-up": (payload) => {
      if (payload.kind === "button" && payload.value !== true) return undefined;
      if (currentIndex === null) return undefined;
      if (alarmRequired) {
        setRefusedPresses((n) => n + 1);
        return undefined;
      }
      const next = Math.min(
        topWarpIndex(mode),
        (stepBaseRef.current ?? currentIndex) + 1,
      );
      setWarp(next);
      return { Warp: warpLabel(next, mode) };
    },
    "step-down": (payload) => {
      if (payload.kind === "button" && payload.value !== true) return undefined;
      if (currentIndex === null) return undefined;
      const next = Math.max(0, (stepBaseRef.current ?? currentIndex) - 1);
      setWarp(next);
      return { Warp: warpLabel(next, mode) };
    },
    stop: (payload) => {
      if (payload.kind === "button" && payload.value !== true) return undefined;
      setWarp(0);
      return { Warp: "1×" };
    },
    "toggle-pause": (payload) => {
      if (payload.kind === "button" && payload.value !== true) return undefined;
      const next = !effectivePausedRef.current;
      togglePause();
      return { Paused: next };
    },
    "warp-to-contact": (payload) => armEventAction("contact", payload),
    "warp-to-soi": (payload) => armEventAction("soi", payload),
    "warp-to-loss": (payload) => armEventAction("loss", payload),
    "warp-to-sunrise": (payload) => armEventAction("sunrise", payload),
    "warp-to-sunset": (payload) => armEventAction("sunset", payload),
  });

  return {
    events,
    warp,
    scene,
    hasGameSignal,
    warpableScene,
    currentIndex,
    effectivePaused,
    alarmRequired,
    blockingDelay,
    refusedPresses,
    oneWayDelay: figureFromHere(delayReading.oneWaySeconds, delayFromHere),
    pending,
    createAlarm,
    openAlarms,
    setWarp,
    warpCommand,
    pauseCommand,
  };
}

/** The tiny form: the warp level, and the one button that drops it to realtime. */
function useWarpEssentials({
  config,
}: Readonly<ComponentProps<WarpControlConfig>>): readonly TinyEssential[] {
  const { warp, warpableScene, hasGameSignal, currentIndex, warpCommand } =
    useWarpControl(config);
  const physics = normalizeWarpMode(warp?.warpMode) === "Physics";
  const realtime = currentIndex === 0;
  return [
    {
      label: "WARP",
      word:
        warp === undefined
          ? NULL_DISPLAY
          : currentIndex !== null
            ? warpLabel(currentIndex, normalizeWarpMode(warp.warpMode))
            : `${writeQuantity(warp.warpRate, { decimals: 0 })}×`,
      tone: physics ? "warn" : "neutral",
    },
    {
      label: "RESET",
      control: {
        label: "▶ 1×",
        active: realtime,
        disabled: realtime || (hasGameSignal && !warpableScene),
        title: "Reset time warp to 1×",
        command: warpCommand(0),
      },
    },
  ];
}

/**
 * Time-warp control: the current warp rate and a ladder of step buttons. The
 * full 8-button ladder yields to a 3-button stepper when the tile is small.
 */
function WarpControlComponent({
  config,
  w,
  h,
}: Readonly<ComponentProps<WarpControlConfig>>) {
  const {
    events,
    warp,
    scene,
    hasGameSignal,
    warpableScene,
    currentIndex,
    effectivePaused,
    alarmRequired,
    blockingDelay,
    refusedPresses,
    oneWayDelay,
    pending,
    createAlarm,
    openAlarms,
    warpCommand,
    pauseCommand,
  } = useWarpControl(config);

  return (
    <WarpControlView
      cols={w ?? 6}
      rows={h ?? 5}
      scene={scene}
      dimBody={hasGameSignal && !warpableScene}
      currentRate={magnitudeOf(warp?.warpRate)}
      mode={normalizeWarpMode(warp?.warpMode)}
      currentIndex={currentIndex}
      maxIndex={
        typeof warp?.maxWarpRateIndex === "number" &&
        Number.isFinite(warp.maxWarpRateIndex)
          ? Math.round(warp.maxWarpRateIndex)
          : null
      }
      paused={effectivePaused}
      alarmRequired={alarmRequired}
      blockingDelay={blockingDelay}
      refusedPresses={refusedPresses}
      oneWayDelay={oneWayDelay}
      nextAlarm={pending?.[0] ?? null}
      createAlarm={createAlarm}
      events={events}
      warpCommand={warpCommand}
      pauseCommand={pauseCommand}
      onOpenAlarms={() => openAlarms?.({})}
    />
  );
}

registerComponent<WarpControlConfig>({
  id: "warp-control",
  name: "Warp Control",
  description: "Set time warp, or warp to an upcoming event.",
  tags: ["control", "time"],
  // Nine rows hold the rate readout, both rows of the rails ladder, the alarm button and delay line under delay, and the warp-to row.
  defaultSize: { w: 6, h: 9 },
  // Below it the ladder has no room.
  minSize: { w: 4, h: 4 },
  // The ladder and the rate readout need a whole row to sit on one line.
  mobileWidth: "full",
  // A phone tile draws the rate, its label, the ladder and the warp-to row, which the default row count would cut under the scroll fade.
  mobileHeight: 210,
  component: WarpControlComponent,
  tiny: {
    title: "WARP",
    bindsActions: true,
    useEssentials: useWarpEssentials,
  },
  configComponent: WarpControlConfigForm,
  channels: topics.channels,
  ...read,
  fields: topics.fields,
  // The scene and career reads only dim it; warp is a pilot's control.
  seats: ["mission-control", "pilot"],
  defaultConfig: { requireAlarmUnderDelay: true },
  actions: warpActions,
  augmentSlots: ["warp-control.stepper"],
  pushable: true,
});

export { WarpControlComponent };

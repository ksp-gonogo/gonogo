import type {
  LiveChange,
  LiveHold,
  PilotAttitude,
} from "@ksp-gonogo/prediction";
import {
  isCommandId,
  type PendingEntry,
  SasMode,
  SpeedDisplayMode,
  type VesselAttitude,
  type VesselControl,
} from "@ksp-gonogo/sitrep-sdk";
import { num } from "../planning/editorAdapter";
import { reasons } from "./reasons";

/** What the craft's controls hold and what is on its way to them, as readings and the command queue say. */
export interface HoldReadings {
  control: VesselControl | undefined;
  attitude: VesselAttitude | undefined;
  /** The command centre's queue of commands in flight. */
  pending: readonly PendingEntry[];
  /** The game time the run starts at. */
  baseUt: number;
  /** The craft the run flies, as the queue names a craft: `"vessel:<id>"`. */
  craft: string;
}

export type HoldAnswer =
  | {
      hold: LiveHold;
      /** The throttle the craft holds now. */
      throttle: number;
      /** The first command that reaches the craft and that the run cannot apply, as seconds from the start. */
      cap?: { t: number; reason: string };
      /** What the controls are doing that the run leaves out, one sentence each. */
      gaps?: readonly string[];
    }
  | { notKnown: string };

/** Commands that change nothing the run flies. */
const NO_EFFECT = new Set([
  "vessel.control.setLights",
  "vessel.control.setPrecisionControl",
  "vessel.control.setRcs",
]);

/** Commands whose effect on the flight the run does not model. */
const NOT_MODELLED = new Set([
  "vessel.control.setAbort",
  "vessel.control.setActionGroup",
  "vessel.control.setAxes",
  "vessel.control.setFlyByWire",
  "vessel.control.holdFlyByWire",
  "vessel.control.setGear",
  "vessel.control.setBrakes",
]);

const SAS_NAMES: Record<number, string> = {
  [SasMode.Normal]: "normal",
  [SasMode.Antinormal]: "anti-normal",
  [SasMode.RadialIn]: "radial in",
  [SasMode.RadialOut]: "radial out",
  [SasMode.Target]: "target",
  [SasMode.AntiTarget]: "anti-target",
  [SasMode.Maneuver]: "manoeuvre",
  [SasMode.Unknown]: "an unknown",
};

/** The velocity the navball shows in each speed mode the run follows. */
const NAVBALL: Partial<Record<number, LiveHold["navball"]>> = {
  [SpeedDisplayMode.Orbit]: "orbit",
  [SpeedDisplayMode.Surface]: "surface",
};

/** Where SAS in `mode` points the craft, or why it cannot be said. */
function pointing(
  mode: number,
  attitude: VesselAttitude | undefined,
  speedMode: number | undefined,
): { to: PilotAttitude; steady?: true } | { notKnown: string } {
  if (mode === SasMode.StabilityAssist) {
    const heading = num(attitude?.heading);
    const pitch = num(attitude?.pitch);
    if (heading === undefined || pitch === undefined)
      return { notKnown: reasons.pointingUnread };
    return { to: { kind: "heading", heading, pitch }, steady: true };
  }
  if (mode === SasMode.Prograde || mode === SasMode.Retrograde) {
    const kind = mode === SasMode.Prograde ? "prograde" : "retrograde";
    if (speedMode === SpeedDisplayMode.Orbit)
      return { to: { kind, frame: "orbit" } };
    if (speedMode === SpeedDisplayMode.Surface)
      return { to: { kind, frame: "surface" } };
    return {
      notKnown:
        speedMode === SpeedDisplayMode.Target
          ? reasons.speedModeTarget
          : reasons.speedModeUnread,
    };
  }
  return { notKnown: reasons.sasModeUnmodelled(SAS_NAMES[mode] ?? "this") };
}

const sameCraft = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** When a command in flight reaches the craft, as UT, or `undefined` where its route gave no time. */
function arrivalOf(entry: PendingEntry): number | undefined {
  const predicted = num(entry.predictedArrivalUt);
  if (predicted !== undefined) return predicted;
  const sent = num(entry.dispatchedAt);
  const way = num(entry.oneWaySeconds);
  return sent === undefined || way === undefined ? undefined : sent + way;
}

/**
 * The controls the live run holds: throttle and pointing as the craft's
 * reading says, the stick taken as released from here on, then each command in flight applied at the time it reaches the
 * craft. Or why the run cannot be flown, which is a statement and not zero.
 */
export function liveHoldOf({
  control,
  attitude,
  pending,
  baseUt,
  craft,
}: HoldReadings): HoldAnswer {
  const throttle = num(control?.throttle);
  if (throttle === undefined) return { notKnown: reasons.throttleUnread };
  if (control?.flyByWire === true) return { notKnown: reasons.flyByWire };
  if (typeof control?.sas !== "boolean") return { notKnown: reasons.sasUnread };
  if (
    [attitude?.heading, attitude?.pitch, attitude?.roll].some(
      (angle) => num(angle) === undefined,
    )
  )
    return { notKnown: reasons.pointingUnread };

  const speedMode = num(control.speedMode);
  const shown = speedMode === undefined ? undefined : NAVBALL[speedMode];
  let sasOn = control.sas;
  let mode: number = num(control.sasMode) ?? SasMode.Unknown;
  let start: Pick<LiveHold, "attitude" | "steady"> = {};
  /** Why the run cannot say where SAS points the craft, while it coasts with the pointing it was read with. */
  let unpointed: string | undefined;
  if (sasOn) {
    const held = pointing(mode, attitude, speedMode);
    /* A direction the run does not model moves a coasting craft's path by nothing, so the craft is flown as it points now and the run says what it left out. Under thrust the direction decides the path, and an SAS mode that was not read says nothing of what the craft is doing. */
    const coasts =
      throttle === 0 &&
      mode !== SasMode.Unknown &&
      "notKnown" in held &&
      held.notKnown !== reasons.speedModeUnread;
    if ("notKnown" in held && !coasts) return held;
    if ("notKnown" in held) {
      unpointed = held.notKnown;
      start = {
        attitude: {
          kind: "heading",
          heading: num(attitude?.heading) ?? 0,
          pitch: num(attitude?.pitch) ?? 0,
        },
        steady: true,
      };
    } else
      start = held.steady
        ? { attitude: held.to, steady: true }
        : { attitude: held.to };
  }
  const gaps = unpointed === undefined ? [] : [unpointed];

  const due = pending
    .map((entry) => ({ entry, at: arrivalOf(entry) }))
    .filter(({ at }) => at === undefined || at > baseUt)
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const changes: LiveChange[] = [];
  let cap: { t: number; reason: string } | undefined;
  const stop = (t: number, reason: string) => {
    if (cap === undefined || t < cap.t) cap = { t, reason };
  };

  for (const { entry, at } of due) {
    const command = entry.command;
    const handled =
      command === "vessel.control.setThrottle" ||
      command === "vessel.control.setSas" ||
      command === "vessel.control.setSasMode" ||
      command === "vessel.control.stage";
    /* A command no Uplink-free build knows is an Uplink's, and the run cannot say what it does to the flight. */
    const unmodelled = NOT_MODELLED.has(command) || !isCommandId(command);
    if (NO_EFFECT.has(command)) continue;
    if (!handled && !unmodelled) continue;
    /* A command for another craft is not this run's, and one that names no craft cannot be given to this one. */
    if (entry.craft && !sameCraft(entry.craft, craft)) continue;
    if (!entry.craft) {
      stop(at === undefined ? 0 : at - baseUt, reasons.commandNoCraft(command));
      continue;
    }
    if (at === undefined) {
      stop(0, reasons.commandArrivalUnknown(command));
      continue;
    }
    const t = at - baseUt;
    if (unmodelled) {
      stop(t, reasons.commandUnmodelled(command));
      continue;
    }
    const value = num(entry.commandedValue);
    /* Thrust that starts while SAS points the craft somewhere the run does not model ends the run there. */
    const thrusts =
      command === "vessel.control.stage" ||
      (command === "vessel.control.setThrottle" && (value ?? 0) > 0);
    if (unpointed !== undefined && thrusts) {
      stop(t, unpointed);
      continue;
    }
    if (command === "vessel.control.stage") {
      changes.push({ t, stage: 1 });
      continue;
    }
    if (value === undefined) {
      stop(t, reasons.commandValueUnknown(command));
      continue;
    }
    if (command === "vessel.control.setThrottle") {
      changes.push({ t, throttle: value });
      continue;
    }
    if (command === "vessel.control.setSas") sasOn = value === 1;
    else mode = value;
    unpointed = undefined;
    if (!sasOn) {
      changes.push({ t, attitude: null });
      continue;
    }
    const held = pointing(mode, attitude, speedMode);
    if ("notKnown" in held) {
      stop(t, held.notKnown);
      continue;
    }
    changes.push({
      t,
      attitude: held.to,
      ...(held.steady ? { steady: true } : {}),
    });
  }

  return {
    hold: { ...start, ...(shown ? { navball: shown } : {}), changes },
    throttle,
    ...(cap ? { cap } : {}),
    ...(gaps.length > 0 ? { gaps } : {}),
  };
}

import type {
  LiveChange,
  LiveHold,
  PilotAttitude,
} from "@ksp-gonogo/prediction";
import {
  isCommandId,
  type PendingEntry,
  SasMode,
  type VesselAttitude,
  type VesselControl,
} from "@ksp-gonogo/sitrep-sdk";
import { num } from "../planning/editorAdapter";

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
      /** What the run takes for granted about the controls. */
      gaps: readonly string[];
      /** The first command that reaches the craft and that the run cannot apply, as seconds from the start. */
      cap?: { t: number; reason: string };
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

const FRAME_GAP =
  "SAS prograde and retrograde follow the navball's speed mode, which is not read, so the orbit's is taken";

/** Where SAS in `mode` points the craft, or why it cannot be said. */
function pointing(
  mode: number,
  attitude: VesselAttitude | undefined,
): { to: PilotAttitude; gap?: string } | { notKnown: string } {
  if (mode === SasMode.StabilityAssist) {
    const heading = num(attitude?.heading);
    const pitch = num(attitude?.pitch);
    if (heading === undefined || pitch === undefined)
      return { notKnown: "the craft's pointing is not read" };
    return { to: { kind: "heading", heading, pitch } };
  }
  if (mode === SasMode.Prograde)
    return { to: { kind: "prograde", frame: "orbit" }, gap: FRAME_GAP };
  if (mode === SasMode.Retrograde)
    return { to: { kind: "retrograde", frame: "orbit" }, gap: FRAME_GAP };
  return { notKnown: `SAS ${SAS_NAMES[mode] ?? "this"} mode is not modelled` };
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
 * reading says, then each command in flight applied at the time it reaches the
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
  if (throttle === undefined)
    return { notKnown: "the throttle setting is not read" };
  if (control?.flyByWire === true)
    return { notKnown: "a fly-by-wire override is steering the craft" };
  if (
    [control?.pitch, control?.yaw, control?.roll].some((axis) => {
      const v = num(axis);
      return v !== undefined && v !== 0;
    })
  )
    return { notKnown: "the craft is being steered by hand" };
  if (typeof control?.sas !== "boolean")
    return { notKnown: "whether SAS is on is not read" };

  const gaps = new Set<string>();
  let sasOn = control.sas;
  let mode: number = num(control.sasMode) ?? SasMode.StabilityAssist;
  let start: PilotAttitude | undefined;
  if (sasOn) {
    const held = pointing(mode, attitude);
    if ("notKnown" in held) return held;
    start = held.to;
    if (held.gap) gaps.add(held.gap);
  }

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
      stop(
        at === undefined ? 0 : at - baseUt,
        `${command} is on its way and the queue does not say which craft it is for`,
      );
      continue;
    }
    if (at === undefined) {
      stop(0, `${command} is on its way and when it arrives is not known`);
      continue;
    }
    const t = at - baseUt;
    if (unmodelled) {
      stop(t, `${command} reaches the craft and what it does is not modelled`);
      continue;
    }
    const value = num(entry.commandedValue);
    if (command === "vessel.control.stage") {
      changes.push({ t, stage: 1 });
      continue;
    }
    if (value === undefined) {
      stop(
        t,
        `${command} reaches the craft and the value it sets is not known`,
      );
      continue;
    }
    if (command === "vessel.control.setThrottle") {
      changes.push({ t, throttle: value });
      continue;
    }
    if (command === "vessel.control.setSas") sasOn = value === 1;
    else mode = value;
    if (!sasOn) {
      changes.push({ t, attitude: null });
      continue;
    }
    const held = pointing(mode, attitude);
    if ("notKnown" in held) {
      stop(t, held.notKnown);
      continue;
    }
    if (held.gap) gaps.add(held.gap);
    changes.push({ t, attitude: held.to });
  }

  return {
    hold: { ...(start ? { attitude: start } : {}), changes },
    throttle,
    gaps: [...gaps],
    ...(cap ? { cap } : {}),
  };
}

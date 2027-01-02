import { parachutesRerigged } from "@ksp-gonogo/core";
import { useFrameSelect } from "@ksp-gonogo/sitrep-client";
import {
  instantOfLiveRun,
  type LiveRun,
  liveRunForReading,
  type RunInstant,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { useEffect, useRef } from "react";

/**
 * How long the last landing is kept with no run to give one, in seconds of
 * game time. A run is taken away whenever the craft's parts change and comes
 * back once the next is flown, so a gap of a few seconds says nothing about
 * the landing; one much longer is a craft the prediction no longer follows.
 * Game time going back, as a load takes it, drops the landing at once, and so
 * does any change of a parachute but an armed one opening.
 */
export const RUN_KEPT_SECONDS = 10;

/** Where and how fast a run has the craft reaching the ground: the game time, and the speed over the ground in m/s. */
export interface RunLanding {
  ut: number;
  speed: number;
  /** Degrees. */
  latitude: number;
  longitude: number;
}

/**
 * `run` as it reads for a craft at the body `bodyIndex`: an impact on another
 * body is no landing on this one, so the run is given with no outcome. Where
 * either body is not known, the run is read as it stands.
 */
export function runAtBody<Run extends LiveRun | undefined>(
  run: Run,
  bodyIndex: number | null | undefined,
): Run {
  return run !== undefined && comesDownElsewhere(run, bodyIndex)
    ? { ...run, outcome: undefined }
    : run;
}

function comesDownElsewhere(
  { outcome }: LiveRun,
  bodyIndex: number | null | undefined,
): boolean {
  return (
    outcome?.kind === "impact" &&
    outcome.bodyIndex !== undefined &&
    bodyIndex != null &&
    outcome.bodyIndex !== bodyIndex
  );
}

/** The landing the run gives on the body `bodyIndex`, `null` where it leaves the craft on an orbit or brings it down on another body, and `undefined` with no run that says either. */
function runImpact(
  run: LiveRun | undefined,
  bodyIndex: number | null | undefined,
): RunOutcome {
  if (!run || run.notKnown !== undefined) return undefined;
  if (run.outcome?.kind === "orbit" || comesDownElsewhere(run, bodyIndex))
    return null;
  return run.outcome?.kind === "impact" ? run.outcome : undefined;
}

/**
 * The craft as the run has it reaching the ground, where that comes between
 * `readUt`, the time the craft was last read at, and `ut`, the time it is shown
 * at: nothing has said yet whether it landed. The run goes on past there with
 * the craft at rest for the stores and the link, which is not a landing
 * anything has reported.
 */
export function runLandingBetween(
  readUt: number,
  ut: number,
  bodyIndex: number | null | undefined,
): RunInstant | undefined {
  const run = liveRunForReading();
  const down = runImpact(run, bodyIndex);
  return run && down && readUt <= down.ut && down.ut < ut
    ? instantOfLiveRun(run, down.ut)
    : undefined;
}

/** The height above sea level, in metres, the run has the craft reach the ground at: the ground there, as the game gave it to the run. `undefined` where the run does not bring the craft down. */
export function runLandingAltitude(
  bodyIndex: number | null | undefined,
): number | undefined {
  const run = liveRunForReading();
  const down = runImpact(run, bodyIndex);
  return down ? run?.stateAt(down.ut)?.altitudeAsl : undefined;
}

type RunOutcome = RunLanding | null | undefined;

/** A landing a run gave, and the game time and craft it was last given for. */
interface Standing extends RunLanding {
  seenAt: number;
  vesselId: string | undefined;
  /** Each parachute's state, by part id, when this landing was first given. */
  chutes: Readonly<Record<string, string>>;
}

/** The landing that stands now, from what the run gives and the one that stood before. */
function standingLanding(
  given: RunOutcome,
  before: Standing | undefined,
  viewUt: number,
  vesselId: string | undefined,
  chutes: Readonly<Record<string, string>>,
): Standing | undefined {
  if (given === null) return undefined;
  if (given !== undefined) {
    /* The run from before a change is still given for a moment after the reading that says so, so a landing keeps what it was first given under */
    const same = before?.ut === given.ut && before.speed === given.speed;
    return {
      ...given,
      seenAt: viewUt,
      vesselId,
      chutes: same ? { ...chutes, ...before.chutes } : chutes,
    };
  }
  if (before === undefined || before.vesselId !== vesselId) return undefined;
  if (parachutesRerigged(before.chutes, chutes)) return undefined;
  const gone = viewUt - before.seenAt;
  return gone < 0 || gone > RUN_KEPT_SECONDS ? undefined : before;
}

/* What the mounted widget is showing, for the descent plot, which is worked out from Topics alone and has no hook to hold a landing across a gap in the runs */
let shown: Standing | undefined;

/** The speed in m/s the run has the craft `vesselId` touching down at: the run's own, else the one the widget is still showing. */
export function runTouchdownSpeed(
  vesselId: string | undefined,
  bodyIndex: number | null | undefined,
): number | undefined {
  const given = runImpact(liveRunForReading(), bodyIndex);
  if (given !== undefined) return given?.speed;
  return shown?.vesselId === vesselId ? shown?.speed : undefined;
}

/** The landing the live run has for a craft, and whether a changed parachute has yet to be flown. */
export interface CraftRunLanding {
  landing: RunLanding | undefined;
  /** A parachute has changed since the last landing a run gave, and no run has given one since, nor said it cannot. */
  unflown: boolean;
}

/**
 * The landing the live run has for the craft `vesselId`, read again on every
 * frame, which keeps the run flown. While the run is missing it is the last
 * landing one gave, for {@link RUN_KEPT_SECONDS}, or until a parachute in
 * `chutes`, each one's state by part id, changes. `bodyIndex` is the body the
 * craft is at: a run that brings it down on another gives no landing.
 */
export function useRunLanding(
  viewUt: number,
  vesselId: string | undefined,
  bodyIndex: number | null | undefined,
  chutes: Readonly<Record<string, string>>,
): CraftRunLanding {
  const ut = useFrameSelect(() => {
    const given = runImpact(liveRunForReading(), bodyIndex);
    return given && given.ut;
  });
  const speed = useFrameSelect(
    () => runImpact(liveRunForReading(), bodyIndex)?.speed,
  );
  const cannotFly = useFrameSelect(
    () => liveRunForReading()?.notKnown !== undefined,
  );
  const latitude = useFrameSelect(
    () => runImpact(liveRunForReading(), bodyIndex)?.latitude,
  );
  const longitude = useFrameSelect(
    () => runImpact(liveRunForReading(), bodyIndex)?.longitude,
  );
  const given =
    ut === null
      ? null
      : ut === undefined ||
          speed === undefined ||
          latitude === undefined ||
          longitude === undefined
        ? undefined
        : { ut, speed, latitude, longitude };
  const last = useRef<Standing>(undefined);
  const before = last.current;
  last.current = standingLanding(given, before, viewUt, vesselId, chutes);
  /* The craft whose changed parachute is still to be flown */
  const awaited = useRef<{ vesselId: string | undefined }>(undefined);
  const isNew =
    given === null ||
    (given !== undefined &&
      (given.ut !== before?.ut || given.speed !== before?.speed));
  if (isNew || cannotFly || awaited.current?.vesselId !== vesselId)
    awaited.current = undefined;
  if (
    !isNew &&
    !cannotFly &&
    before !== undefined &&
    before.vesselId === vesselId &&
    parachutesRerigged(before.chutes, chutes)
  )
    awaited.current = { vesselId };
  shown = last.current;
  useEffect(
    () => () => {
      shown = undefined;
    },
    [],
  );
  return { landing: last.current, unflown: awaited.current !== undefined };
}

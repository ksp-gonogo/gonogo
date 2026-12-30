import { useFrameSelect } from "@ksp-gonogo/sitrep-client";
import { type LiveRun, liveRunForReading } from "@ksp-gonogo/sitrep-sdk/spine";
import { useEffect, useRef } from "react";

/**
 * How long the last landing is kept with no run to give one, in seconds of
 * game time. A run is taken away whenever the craft's parts change and comes
 * back once the next is flown, so a gap of a few seconds says nothing about
 * the landing; one much longer is a craft the prediction no longer follows.
 * Game time going back, as a load takes it, drops the landing at once, and so
 * does a stowed parachute being armed.
 */
export const RUN_KEPT_SECONDS = 10;

/** Where and how fast a run has the craft reaching the ground: the game time, and the speed over the ground in m/s. */
export interface RunLanding {
  ut: number;
  speed: number;
}

/** The landing the run gives, `null` where it leaves the craft on an orbit, and `undefined` with no run that says either. */
function runImpact(run: LiveRun | undefined): RunOutcome {
  if (!run || run.notKnown !== undefined) return undefined;
  if (run.outcome?.kind === "orbit") return null;
  return run.outcome?.kind === "impact" ? run.outcome : undefined;
}

type RunOutcome = RunLanding | null | undefined;

/** A landing a run gave, and the game time and craft it was last given for. */
interface Standing extends RunLanding {
  seenAt: number;
  vesselId: string | undefined;
  /** Whether a parachute was armed or open when this landing was first given. */
  armed: boolean | undefined;
}

/** The landing that stands now, from what the run gives and the one that stood before. */
function standingLanding(
  given: RunOutcome,
  before: Standing | undefined,
  viewUt: number,
  vesselId: string | undefined,
  armed: boolean | undefined,
): Standing | undefined {
  if (given === null) return undefined;
  if (given !== undefined) {
    /* The run from before an arming is still given for a moment after the reading that says so, so a landing keeps what it was first given under */
    const same = before?.ut === given.ut && before.speed === given.speed;
    return {
      ...given,
      seenAt: viewUt,
      vesselId,
      armed: same ? (before.armed ?? armed) : armed,
    };
  }
  if (before === undefined || before.vesselId !== vesselId) return undefined;
  if (before.armed === false && armed) return undefined;
  const gone = viewUt - before.seenAt;
  return gone < 0 || gone > RUN_KEPT_SECONDS ? undefined : before;
}

/* What the mounted widget is showing, for the descent plot, which is worked out from Topics alone and has no hook to hold a landing across a gap in the runs */
let shown: Standing | undefined;

/** The speed in m/s the run has the craft `vesselId` touching down at: the run's own, else the one the widget is still showing. */
export function runTouchdownSpeed(
  vesselId: string | undefined,
): number | undefined {
  const given = runImpact(liveRunForReading());
  if (given !== undefined) return given?.speed;
  return shown?.vesselId === vesselId ? shown?.speed : undefined;
}

/**
 * The landing the live run has for the craft `vesselId`, read again on every
 * frame, which keeps the run flown. While the run is missing it is the last
 * landing one gave, for {@link RUN_KEPT_SECONDS}, or until `deployment`, the
 * craft's parachute deployment, leaves `stowed`.
 */
export function useRunLanding(
  viewUt: number,
  vesselId: string | undefined,
  deployment: string | null | undefined,
): RunLanding | undefined {
  const ut = useFrameSelect(() => {
    const given = runImpact(liveRunForReading());
    return given && given.ut;
  });
  const speed = useFrameSelect(() => runImpact(liveRunForReading())?.speed);
  const orbits = ut === null;
  const given = orbits
    ? null
    : ut === undefined || speed === undefined
      ? undefined
      : { ut, speed };
  const last = useRef<Standing>(undefined);
  last.current = standingLanding(
    given,
    last.current,
    viewUt,
    vesselId,
    deployment == null ? undefined : deployment !== "stowed",
  );
  shown = last.current;
  useEffect(
    () => () => {
      shown = undefined;
    },
    [],
  );
  return last.current;
}

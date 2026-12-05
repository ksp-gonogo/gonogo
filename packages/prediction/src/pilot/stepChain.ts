import type { PilotCommand, PilotRun, PilotState } from "../providers";
import type { PlanStep } from "../types";

/*
 * Each wrapper that flies one kind of step takes its steps out of the plan
 * before handing it inward, so an inner wrapper never sees a step an outer one
 * flies. A step's "step before it" is still the one before it in the whole
 * plan, of any kind, so each wrapper reads the whole plan, and the reached
 * times of every step, through these two links.
 */
const wholePlans = new WeakMap<readonly PlanStep[], readonly PlanStep[]>();
const outerRuns = new WeakMap<PilotRun, PilotRun>();
const innerRuns = new WeakMap<PilotRun, PilotRun>();

/** A wrapper that can reach, at this moment, its steps whose step before it has just been reached, and add what they do to a command. */
export interface CatchesUp {
  catchUp(state: PilotState, command: PilotCommand): PilotCommand;
}

const catchesUp = (run: PilotRun): run is PilotRun & CatchesUp =>
  typeof (run as Partial<CatchesUp>).catchUp === "function";

/** A wrapper that can be watching for what one of its steps waits on, though nothing is left to fly. */
interface Awaits {
  readonly awaiting?: boolean;
}

/** Whether `run`, or any run it wraps, is watching for what one of its steps waits on. */
export function awaiting(run: PilotRun): boolean {
  for (let r: PilotRun | undefined = run; r; r = innerRuns.get(r))
    if ((r as Awaits).awaiting === true) return true;
  return false;
}

/** `flown`, the plan a wrapper hands inward, remembered as part of `given`, the plan the wrapper was handed. */
export function handedInward(
  given: readonly PlanStep[],
  flown: readonly PlanStep[],
): readonly PlanStep[] {
  wholePlans.set(flown, wholePlanOf(given));
  return flown;
}

/** The whole plan a wrapper's plan was cut from, or the plan itself when no wrapper cut it. */
export function wholePlanOf(plan: readonly PlanStep[]): readonly PlanStep[] {
  return wholePlans.get(plan) ?? plan;
}

/** Records that `outer` wraps `inner`, so `inner` can read the steps `outer` reaches. */
export function wrapped<R extends PilotRun>(inner: PilotRun, outer: R): R {
  outerRuns.set(inner, outer);
  innerRuns.set(outer, inner);
  return outer;
}

/** `run` and every run it wraps, outermost first. */
export function runsWithin(run: PilotRun): PilotRun[] {
  const runs: PilotRun[] = [];
  for (let r: PilotRun | undefined = run; r; r = innerRuns.get(r)) runs.push(r);
  return runs;
}

/**
 * When the step `id` of `plan` became the active step: when the step before it
 * in the whole plan was reached, by whichever wrapper flies it, or `started`
 * for the plan's first step. `undefined` while it is not active.
 */
export function activeSince(
  run: PilotRun,
  plan: readonly PlanStep[],
  id: string,
  started: number | undefined,
): number | undefined {
  const whole = wholePlanOf(plan);
  const index = whole.findIndex((s) => s.id === id);
  if (index < 0) return undefined;
  if (index === 0) return started;
  let outermost = run;
  for (let next = outerRuns.get(run); next; next = outerRuns.get(next))
    outermost = next;
  return outermost.reached.get(whole[index - 1].id);
}

/**
 * `command` with every step of the plan reached that became active this
 * moment, by any wrapper. A step an outer wrapper reaches after the inner ones
 * have answered can make an inner wrapper's step active, so the outermost
 * wrapper asks every wrapper again until none reaches anything more. Inner
 * wrappers hand their command back as it is: the outermost one does this once.
 */
export function caughtUp(
  run: PilotRun,
  state: PilotState,
  command: PilotCommand,
): PilotCommand {
  if (outerRuns.has(run)) return command;
  let c = command;
  for (let round = 0; round < 8; round += 1) {
    const before = run.reached.size;
    for (let r: PilotRun | undefined = run; r; r = innerRuns.get(r))
      if (catchesUp(r)) c = r.catchUp(state, c);
    if (run.reached.size === before) break;
  }
  return c;
}

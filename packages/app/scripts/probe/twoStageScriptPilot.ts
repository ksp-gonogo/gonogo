import type {
  Pilot,
  PilotCommand,
  PilotEvent,
  PilotRun,
  PilotState,
  PlanStep,
} from "@ksp-gonogo/prediction";

/*
 * A copy of the flight model's own test pilot, which this package cannot
 * import, for the comparison render.
 *
 * The script the second recorded flight flew, statement for statement, from
 * its engine lighting:
 *
 *     lock throttle to 1.
 *     lock steering to heading(90, 90).
 *     stage.
 *     wait until ship:airspeed >= 100.
 *     lock steering to heading(90, 80).
 *     wait 6.
 *     lock steering to srfprograde.
 *     wait until ship:availablethrust < 1.
 *     stage.
 *     wait 1.
 *     wait until ship:availablethrust < 1.
 *     lock throttle to 0.
 *     lock steering to prograde.
 */
class TwoStageRun implements PilotRun {
  readonly reached = new Map<string, number>();
  readonly covers = new Set<string>();
  readonly events: PilotEvent[] = [];
  readonly error = undefined;
  readonly finished = false;
  private line = 0;
  private since = 0;

  private next(t: number, kind: PilotEvent["kind"], text: string): void {
    this.line += 1;
    this.since = t;
    this.events.push({ t, kind, text });
  }

  step(s: PilotState): PilotCommand {
    let stage = 0;
    if (this.line === 0) {
      stage = 1;
      this.next(s.t, "stage", "stage");
    }
    if (this.line === 1 && s.surfaceSpeed >= 100)
      this.next(s.t, "steer", "heading(90, 80)");
    if (this.line === 2 && s.t - this.since >= 6)
      this.next(s.t, "steer", "srfprograde");
    if (this.line === 3 && s.availableThrust < 1) {
      stage = 1;
      this.next(s.t, "stage", "stage");
    }
    if (this.line === 4 && s.t - this.since >= 1)
      this.next(s.t, "note", "wait 1");
    if (this.line === 5 && s.availableThrust < 1)
      this.next(s.t, "throttle", "throttle 0");

    const attitude: PilotCommand["attitude"] = [
      { kind: "heading" as const, heading: 90, pitch: 90 },
      { kind: "heading" as const, heading: 90, pitch: 90 },
      { kind: "heading" as const, heading: 90, pitch: 80 },
      { kind: "prograde" as const, frame: "surface" as const },
      { kind: "prograde" as const, frame: "surface" as const },
      { kind: "prograde" as const, frame: "surface" as const },
      { kind: "prograde" as const, frame: "orbit" as const },
    ][this.line];
    return { throttle: this.line >= 6 ? 0 : 1, attitude, stage };
  }
}

export const twoStagePilot: Pilot = {
  id: "test:two-stage",
  begin: () => new TwoStageRun(),
};

/** The step kind of a script the plan starts. */
export const SCRIPT_KIND = "mock.script";

/*
 * A script the plan starts, from its own step. It needs a target: with none
 * picked by a step before it, it waits for one from the moment it starts, and
 * the plan flies on while it does.
 */
class WaitingRun implements PilotRun {
  readonly reached = new Map<string, number>();
  readonly covers: Set<string>;
  readonly events: PilotEvent[] = [];
  readonly error = undefined;
  readonly finished = false;
  private started = false;
  private readonly targeted: boolean;

  constructor(plan: readonly PlanStep[]) {
    this.covers = new Set(
      plan.filter((x) => x.kind === SCRIPT_KIND).map((x) => x.id),
    );
    const first = plan.findIndex((x) => x.kind === SCRIPT_KIND);
    this.targeted = plan.slice(0, first).some((x) => x.kind === "target");
  }

  step(s: PilotState): PilotCommand {
    if (!this.started) {
      this.started = true;
      for (const id of this.covers) this.reached.set(id, s.t);
      if (!this.targeted)
        this.events.push({
          t: s.t,
          kind: "action",
          text: "",
          source: "rendezvous.ks",
          waits: "a target to be picked",
        });
    }
    return { throttle: 0, leaves: ["throttle", "attitude"] };
  }
}

export const waitingPilot: Pilot = {
  id: "test:waiting-script",
  begin: (plan) => new WaitingRun(plan),
};

/** A stand-in step kind for a script a computer on the craft runs when the flight reaches it. */
export const SCRIPT_STEP = "probe.script";

/** A stand-in step kind that holds the plan until a script has ended. */
export const WAIT_SCRIPT_STEP = "probe.wait-script";

/** What the script reads that the prediction does not carry. */
export const NOT_PREDICTED_READ =
  "launch.ks, line 14: SHIP:SENSORS is not in the prediction";

/*
 * launch.ks as a script pilot flies it: the "Script" step is reached when
 * the script starts, the script then holds the throttle and steering through
 * the climb, turning over with height and staging on burnout, while the plan
 * holds on "Wait for script".
 * Three minutes in it reads a value the prediction does not carry, and reports
 * it as a script pilot does: an error event marked unknown, and both signals
 * for a run that stopped being predicted.
 */
class StoppingRun implements PilotRun {
  readonly reached = new Map<string, number>();
  readonly covers: Set<string>;
  readonly events: PilotEvent[] = [];
  readonly error = undefined;
  readonly finished = false;
  notPredicted: string | undefined;
  cannotFollow: string | undefined;
  private readonly script: string | undefined;
  private line = 0;

  constructor(plan: readonly PlanStep[]) {
    this.covers = new Set(
      plan
        .filter((x) => x.kind === SCRIPT_STEP || x.kind === WAIT_SCRIPT_STEP)
        .map((x) => x.id),
    );
    this.script = plan.find((x) => x.kind === SCRIPT_STEP)?.id;
  }

  step(s: PilotState): PilotCommand {
    let stage = 0;
    if (this.line === 0) {
      if (this.script) this.reached.set(this.script, s.t);
      this.events.push({
        t: s.t,
        kind: "note",
        text: "launch.ks runs on main",
        source: "launch.ks",
      });
      this.events.push({ t: s.t, kind: "stage", text: "launch.ks: stage" });
      stage = 1;
      this.line = 1;
    }
    if (this.line === 1 && s.surfaceSpeed >= 100) this.line = 2;
    if (this.line === 2 && s.availableThrust < 1) {
      this.events.push({ t: s.t, kind: "stage", text: "launch.ks: stage" });
      stage = 1;
      this.line = 3;
    }
    if (s.t >= 180 && this.notPredicted === undefined) {
      this.events.push({
        t: s.t,
        kind: "error",
        text: NOT_PREDICTED_READ,
        source: "launch.ks",
        line: 14,
        unknown: true,
      });
      this.notPredicted = NOT_PREDICTED_READ;
      this.cannotFollow = NOT_PREDICTED_READ;
    }
    const pitch =
      this.line <= 1
        ? 90
        : Math.max(10, 85 - 75 * Math.sqrt(Math.max(0, s.altitude) / 60_000));
    const attitude: PilotCommand["attitude"] = {
      kind: "heading",
      heading: 90,
      pitch,
    };
    return { throttle: 1, attitude, stage };
  }
}

export const stoppingPilot: Pilot = {
  id: "test:stopping-script",
  alongside: true,
  begin: (plan) => new StoppingRun(plan),
};

import type {
  Pilot,
  PilotCommand,
  PilotEvent,
  PilotRun,
  PilotState,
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

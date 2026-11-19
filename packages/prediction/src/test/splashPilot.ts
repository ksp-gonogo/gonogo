import type { Pilot, PilotCommand, PilotRun, PilotState } from "../providers";
import type { PilotEvent } from "../types";

/*
 * The boot script the recorded flight flew, statement for statement:
 *
 *     SET CUTOFF_AP TO 22200.
 *     LOCK THROTTLE TO 1.
 *     LOCK STEERING TO HEADING(180, 90).
 *     STAGE.
 *     WAIT UNTIL ALTITUDE > 1000.
 *     LOCK STEERING TO HEADING(180, 60).
 *     WAIT UNTIL ALTITUDE > 4000.
 *     LOCK STEERING TO HEADING(180, 45).
 *     WAIT UNTIL APOAPSIS > CUTOFF_AP.
 *     LOCK THROTTLE TO 0.
 *     WHEN VERTICALSPEED < 0 THEN { CHUTES ON. }
 *     WAIT UNTIL ALTITUDE < 100.
 *
 * A script that never sees its apoapsis pass the cutoff stays on that line:
 * the throttle stays open, the steering stays locked and the parachute
 * trigger is never set.
 */
class SplashRun implements PilotRun {
  readonly reached = new Map<string, number>();
  readonly covers = new Set<string>();
  readonly events: PilotEvent[] = [];
  readonly error = undefined;
  finished = false;
  private line = 0;
  private pitch = 90;
  private throttle = 1;
  private chuteTrigger = false;
  private chutes = false;

  step(s: PilotState): PilotCommand {
    let stage = 0;
    if (this.line === 0) {
      stage = 1;
      this.line = 1;
      this.events.push({ t: s.t, kind: "stage", text: "STAGE" });
    }
    if (this.line === 1 && s.altitude > 1000) {
      this.pitch = 60;
      this.line = 2;
      this.events.push({ t: s.t, kind: "steer", text: "HEADING(180, 60)" });
    }
    if (this.line === 2 && s.altitude > 4000) {
      this.pitch = 45;
      this.line = 3;
      this.events.push({ t: s.t, kind: "steer", text: "HEADING(180, 45)" });
    }
    if (this.line === 3 && s.apoapsis > 22_200) {
      this.throttle = 0;
      this.chuteTrigger = true;
      this.line = 4;
      this.events.push({ t: s.t, kind: "throttle", text: "cutoff" });
    }
    if (this.chuteTrigger && !this.chutes && s.verticalSpeed < 0) {
      this.chutes = true;
      this.events.push({ t: s.t, kind: "action", text: "CHUTES ON" });
    }
    if (this.line === 4 && s.altitude < 100) this.finished = true;
    return {
      throttle: this.throttle,
      attitude: { kind: "heading", heading: 180, pitch: this.pitch },
      stage,
      parachutes: this.chutes,
    };
  }
}

export const splashPilot: Pilot = {
  id: "test:splash.ks",
  begin: () => new SplashRun(),
};

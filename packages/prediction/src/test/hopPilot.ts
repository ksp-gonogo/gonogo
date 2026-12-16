import type { Pilot, PilotCommand, PilotRun, PilotState } from "../providers";
import type { PilotEvent } from "../types";

/** One of the boot scripts that hopped the craft in `parachute-hop.input.json`. */
export interface Hop {
  heading: number;
  pitch: number;
  /** The apoapsis the script cuts its engine at, in metres. */
  apoapsis: number;
}

/** Flies the craft as the boot script did, statement for statement. */
export function hopPilot({ heading, pitch, apoapsis }: Hop): Pilot {
  /*
   * The script:
   *
   *     LOCK STEERING TO HEADING(heading, pitch).
   *     LOCK THROTTLE TO MIN(1, 1.7 * SHIP:MASS * 9.81 / SHIP:AVAILABLETHRUST).
   *     STAGE.
   *     WAIT UNTIL SHIP:APOAPSIS > apoapsis.
   *     LOCK THROTTLE TO 0.
   *     WAIT UNTIL SHIP:VERTICALSPEED < -10.
   *     CHUTES ON.
   */
  class HopRun implements PilotRun {
    readonly reached = new Map<string, number>();
    readonly covers = new Set<string>();
    readonly events: PilotEvent[] = [];
    readonly error = undefined;
    readonly finished = false;
    private line: "stage" | "burn" | "coast" | "chutes" = "stage";

    step(s: PilotState): PilotCommand {
      const stage = this.line === "stage" ? 1 : 0;
      if (stage === 1) this.line = "burn";
      if (this.line === "burn" && s.apoapsis > apoapsis) this.line = "coast";
      if (this.line === "coast" && s.verticalSpeed < -10) this.line = "chutes";
      return {
        throttle:
          this.line === "burn"
            ? Math.min(
                1,
                (1.7 * s.mass * 9.81) / Math.max(s.availableThrust, 0.1),
              )
            : 0,
        attitude: { kind: "heading", heading, pitch },
        stage,
        parachutes: this.line === "chutes",
      };
    }
  }
  return { id: "test:hop.ks", begin: () => new HopRun() };
}

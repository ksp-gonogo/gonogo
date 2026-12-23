import type {
  Pilot,
  PilotAttitude,
  PilotCommand,
  PilotRun,
  PilotState,
} from "../providers";
import type { LiveHold, PilotEvent } from "../types";
import type { ScriptSteered } from "./handOver";

class Hold implements PilotRun {
  readonly reached = new Map<string, number>();
  readonly covers = new Set<string>();
  readonly events: PilotEvent[] = [];
  readonly finished = false;
  readonly error = undefined;
  private applied = 0;
  private attitude: PilotAttitude | undefined;
  private steady: boolean;
  private readonly changes: LiveHold["changes"];
  private readonly navball: LiveHold["navball"];

  constructor(
    hold: LiveHold,
    private throttle: number,
  ) {
    this.attitude = hold.attitude;
    this.steady = hold.steady === true;
    this.navball = hold.navball;
    this.changes = [...hold.changes].sort((a, b) => a.t - b.t);
  }

  step(s: PilotState): ScriptSteered {
    let stage = 0;
    for (
      let change = this.changes[this.applied];
      change !== undefined && change.t <= s.t;
      change = this.changes[++this.applied]
    ) {
      if (change.throttle !== undefined) this.throttle = change.throttle;
      if (change.attitude !== undefined) {
        this.attitude = change.attitude ?? undefined;
        this.steady = change.steady === true;
      }
      stage += change.stage ?? 0;
    }
    const next = this.changes[this.applied];
    return {
      throttle: this.throttle,
      /* The craft's own SAS holds it. */
      steeredByScript: false,
      ...(this.attitude ? { attitude: this.attitude } : {}),
      ...(this.attitude && this.steady ? { steady: true } : {}),
      ...(this.navball ? { navball: this.navball } : {}),
      ...(stage > 0 ? { stage } : {}),
      /* Nothing changes until the next command arrives, so the run may coast on the provider's path until then. */
      holdFor: next === undefined ? Number.POSITIVE_INFINITY : next.t - s.t,
    };
  }
}

/**
 * A pilot that flies a craft already in flight with no plan: it keeps the
 * throttle and pointing the craft's controls hold, and applies each command
 * already sent at the time it reaches the craft. It decides nothing of its
 * own. Used for a run that shows what the craft does if nobody touches it.
 */
export function holdPilot(hold: LiveHold, throttle: number): Pilot {
  return { id: "live-hold", begin: () => new Hold(hold, throttle) };
}

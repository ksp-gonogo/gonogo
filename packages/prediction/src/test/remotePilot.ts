import type {
  Pilot,
  PilotCommand,
  PilotReview,
  PilotRun,
  PilotState,
} from "../providers";

/** What carries over from one step to the next: a stage, an action group or the parachutes happen once, at the step they are asked. */
const carried = (c: PilotCommand): PilotCommand => ({
  throttle: c.throttle,
  ...(c.attitude ? { attitude: c.attitude } : {}),
  ...(c.steeringSet !== undefined ? { steeringSet: c.steeringSet } : {}),
});

const departs = (c: PilotCommand, held: PilotCommand) =>
  (c.stage ?? 0) > 0 ||
  (c.actionGroups?.length ?? 0) > 0 ||
  c.parachutes === true ||
  JSON.stringify(carried(c)) !== JSON.stringify(carried(held));

/**
 * A run whose decisions are made by an engine that only goes forward, as a
 * pilot outside the app is: the engine is never copied, and steps once
 * through each state it is shown, stopping at the first whose command is not
 * the one held.
 */
class RemoteRun implements PilotRun {
  private held: PilotCommand = { throttle: 0 };
  private window: PilotState[] = [];
  private replay = 0;
  private next: PilotCommand | undefined;
  private started = false;
  reviews = 0;

  constructor(
    private readonly engine: PilotRun,
    private readonly ahead: number,
  ) {}

  get reached() {
    return this.engine.reached;
  }
  get covers() {
    return this.engine.covers;
  }
  get events() {
    return this.engine.events;
  }
  /* Until the steps before the engine's change of mind are flown again, the run is as it was then. */
  private get settled(): boolean {
    return this.replay === 0 && !this.next;
  }
  get finished() {
    return this.settled && this.engine.finished;
  }
  get error() {
    return this.settled ? this.engine.error : undefined;
  }

  step(s: PilotState): PilotCommand | Promise<PilotCommand> {
    if (this.replay > 0) {
      this.replay--;
      return carried(this.held);
    }
    if (this.next) {
      const c = this.next;
      this.next = undefined;
      this.held = c;
      return { ...c, ahead: this.ahead };
    }
    if (!this.started) {
      this.started = true;
      const c = this.engine.step(s) as PilotCommand;
      this.held = c;
      return { ...c, ahead: this.ahead };
    }
    this.window.push(s);
    return { ...carried(this.held), ahead: this.ahead };
  }

  async review(): Promise<PilotReview> {
    this.reviews++;
    const states = this.window;
    this.window = [];
    for (const [i, s] of states.entries()) {
      const finished = this.engine.finished;
      const c = this.engine.step(s) as PilotCommand;
      if (departs(c, this.held) || this.engine.finished !== finished) {
        this.replay = i;
        this.next = c;
        return { held: i };
      }
    }
    return { held: states.length };
  }

  snapshot(): PilotRun {
    return this;
  }
}

/** `pilot` flown as if its decisions came from outside the app, `ahead` seconds at a time. Each run is kept in `runs`. */
export function remoteOf(pilot: Pilot, ahead: number) {
  const runs: RemoteRun[] = [];
  const remote: Pilot = {
    id: `remote:${pilot.id}`,
    flownByHand: pilot.flownByHand,
    begin(plan, hand, flying, settings) {
      const run = new RemoteRun(
        pilot.begin(plan, hand, flying, settings),
        ahead,
      );
      runs.push(run);
      return run;
    },
  };
  return { pilot: remote, runs };
}

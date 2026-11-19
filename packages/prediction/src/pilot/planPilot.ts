import type { Pilot, PilotCommand, PilotRun, PilotState } from "../providers";
import type {
  PilotEvent,
  PlanStep,
  PlanTrigger,
  PredictionBody,
} from "../types";

/** Degrees the pilot lets the nose stray from the craft's path through the air during the climb. */
const OFF_PATH = 5;
/** Seconds the game makes a pilot wait between two stagings. */
const STAGING_COOLDOWN = 0.5625;

const num = (step: PlanStep | undefined, key: string): number | undefined => {
  const v = step?.inputs[key];
  return typeof v === "number" ? v : undefined;
};
const str = (step: PlanStep | undefined, key: string): string | undefined => {
  const v = step?.inputs[key];
  return typeof v === "string" ? v : undefined;
};

function triggered(trigger: PlanTrigger, s: PilotState): boolean {
  if (trigger.kind === "time") return s.t >= trigger.at;
  const now = trigger.quantity === "altitude" ? s.altitude : s.apoapsis;
  return trigger.op === ">=" ? now >= trigger.value : now <= trigger.value;
}

class PlanRun implements PilotRun {
  readonly reached = new Map<string, number>();
  readonly covers = new Set<string>();
  readonly events: PilotEvent[] = [];
  readonly error = undefined;
  finished = false;

  private readonly launch: PlanStep | undefined;
  private readonly orbit: PlanStep | undefined;
  private readonly fired = new Set<string>();
  private lastStaged = Number.NEGATIVE_INFINITY;
  private launched = false;
  private cut = false;
  private cutNoted = false;
  private circularising = false;

  constructor(
    private readonly steps: readonly PlanStep[],
    private readonly body: PredictionBody,
  ) {
    /*
     * The pilot flies the plan from its start for as long as it knows how:
     * a launch, then an orbit of the launch body. The first step it does not
     * know ends what it flies.
     */
    const first = steps[0];
    if (first?.kind === "launch") {
      this.launch = first;
      this.covers.add(first.id);
      const second = steps[1];
      if (
        second?.kind === "reach-orbit" &&
        (str(second, "body") ?? body.name) === body.name
      ) {
        this.orbit = second;
        this.covers.add(second.id);
      }
    }
    if (!this.launch) this.finished = true;
  }

  private note(t: number, kind: PilotEvent["kind"], text: string): void {
    this.events.push({ t, kind, text });
  }

  private intents(s: PilotState): number[] {
    const groups: number[] = [];
    for (const step of this.steps) {
      if (!this.covers.has(step.id)) continue;
      step.intents?.forEach((intent, i) => {
        const key = `${step.id}:${i}`;
        if (this.fired.has(key) || !triggered(intent.trigger, s)) return;
        this.fired.add(key);
        groups.push(intent.group);
        this.note(s.t, "action", intent.label);
      });
    }
    return groups;
  }

  step(s: PilotState): PilotCommand {
    if (!this.launch) return { throttle: 0 };
    const depth = this.body.atmosphere?.depth ?? 0;
    const heading = num(this.launch, "heading") ?? 90;
    const clear = num(this.launch, "clearAltitude") ?? 10_000;
    const target = num(this.orbit, "periapsis");

    if (!this.reached.has(this.launch.id) && s.altitude >= clear)
      this.reached.set(this.launch.id, s.t);
    if (
      this.orbit &&
      target !== undefined &&
      !this.reached.has(this.orbit.id) &&
      s.periapsis >= target * 0.95
    ) {
      this.reached.set(this.orbit.id, s.t);
      this.finished = true;
      this.note(s.t, "throttle", "Engines cut in orbit");
      return { throttle: 0 };
    }
    /* A plan that ends at its launch has nothing more to ask once the craft is clear. */
    if (!this.orbit && this.reached.has(this.launch.id)) {
      this.finished = true;
      this.note(s.t, "throttle", "Engines cut at the end of the plan");
      return { throttle: 0 };
    }

    let stage = 0;
    if (!this.launched) {
      stage = 1;
      this.launched = true;
      this.lastStaged = s.t;
      this.note(s.t, "stage", "Launch");
    }
    /* Stages on to the next engine once the lit ones are spent, or while the craft is still held on the pad. */
    const stageOn = (): number => {
      if (
        stage > 0 ||
        s.stage <= 0 ||
        !s.enginesAhead ||
        s.t - this.lastStaged < STAGING_COOLDOWN ||
        (s.availableThrust > 0 && !(s.status === "prelaunch" && s.t > 1))
      )
        return stage;
      this.lastStaged = s.t;
      this.note(s.t, "stage", "Stage");
      return 1;
    };

    /*
     * The climb a player flies by hand: straight up to a kilometre above the
     * pad, then over along the heading as the square root of the height
     * gained, level where the air has thinned out. Once the craft is moving,
     * the nose stays within a few degrees of the way it is going, as a player
     * keeps it near the prograde marker while the air is thick.
     */
    const turnStart = 1_000;
    const turnEnd = depth > 0 ? depth * 0.65 : 20_000;
    const along = Math.min(
      1,
      Math.max(0, (s.altitude - turnStart) / (turnEnd - turnStart)),
    );
    let pitch = 90 * (1 - Math.sqrt(along));
    if (s.surfaceSpeed > 50 && s.altitude < depth) {
      const path =
        Math.asin(Math.max(-1, Math.min(1, s.verticalSpeed / s.surfaceSpeed))) *
        (180 / Math.PI);
      pitch = Math.max(path - OFF_PATH, Math.min(path + OFF_PATH, pitch));
    }
    const climb: PilotCommand["attitude"] = { kind: "heading", heading, pitch };
    const actionGroups = this.intents(s);

    if (target === undefined)
      return { throttle: 1, attitude: climb, stage: stageOn(), actionGroups };

    if (!this.cut && s.apoapsis >= target) {
      this.cut = true;
      if (!this.cutNoted)
        this.note(s.t, "throttle", "Engines cut at the target apoapsis");
      this.cutNoted = true;
    }
    /* Air still drags the apoapsis down during the coast, so the engines come back on to hold it. */
    if (this.cut && !this.circularising && s.apoapsis < target - 500)
      this.cut = false;
    if (!this.cut)
      return { throttle: 1, attitude: climb, stage: stageOn(), actionGroups };

    const radius = this.body.radius + s.apoapsis;
    const circular = Math.sqrt(this.body.mu / radius);
    const sma = this.body.radius + (s.apoapsis + s.periapsis) / 2;
    const atApoapsis = Math.sqrt(
      Math.max(0, this.body.mu * (2 / radius - 1 / sma)),
    );
    const burnTime =
      s.availableThrust > 0
        ? ((circular - atApoapsis) * s.mass) / s.availableThrust
        : Number.POSITIVE_INFINITY;
    if (
      !this.circularising &&
      s.altitude > depth &&
      s.timeToApoapsis !== undefined &&
      s.timeToApoapsis <= burnTime / 2
    ) {
      this.circularising = true;
      this.note(s.t, "throttle", "Circularising");
    }
    return {
      throttle: this.circularising ? 1 : 0,
      attitude: { kind: "prograde", frame: "orbit" },
      stage: this.circularising || s.altitude > depth ? stageOn() : stage,
      actionGroups,
    };
  }
}

/**
 * Core's own pilot: it follows the Flight Plan's launch step and, when the
 * next step is an orbit of the launch body, that too, the way a player flying
 * by hand would. It commands nothing the plan does not record.
 */
export function planPilot(body: PredictionBody): Pilot {
  return {
    id: "plan",
    begin: (steps) => new PlanRun(steps, body),
  };
}

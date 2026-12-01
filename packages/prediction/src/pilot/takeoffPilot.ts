import type {
  HandSlack,
  PilotCommand,
  PilotRun,
  PilotState,
} from "../providers";
import type { PilotEvent, PlanStep } from "../types";
import {
  abandonedAlongside,
  STAND_OFF,
  stageComingAlongside,
  stagedAlongside,
} from "./handOver";
import { amount } from "./inputs";
import {
  CORE_STEPS,
  defaultQuantity,
  quantityInput as qty,
} from "./stepVocabulary";

/** The share of the lift-off speed at which a pilot starts to rotate when the step gives no speed. */
const ROTATE_AT = 0.95;
/** The share of the lift-off speed under which the climb is flown at a shallower pitch, to keep the speed. */
const SLOW = 0.85;
/** The shallowest share of the climb pitch flown when slow. */
const LEAST_PITCH = 0.3;

const TAKE_OFF = CORE_STEPS.takeOff;

const positive = (v: number | undefined) =>
  v !== undefined && v > 0 ? v : undefined;

class TakeoffRun implements PilotRun {
  readonly reached = new Map<string, number>();
  readonly covers = new Set<string>();
  readonly events: PilotEvent[] = [];
  readonly error = undefined;
  finished = false;

  private started = false;
  private rotating = false;
  private course = 0;
  private startAltitude = 0;
  /* The craft's stage number on the ground, which any staging lowers. */
  private groundStage: number | undefined;

  constructor(
    private readonly plan: PlanStep,
    private readonly hand: HandSlack,
  ) {
    this.covers.add(plan.id);
  }

  step(s: PilotState): PilotCommand {
    if (abandonedAlongside(s)) return STAND_OFF;
    const climb =
      positive(qty(this.plan, TAKE_OFF, "pitch", "°")) ??
      defaultQuantity(TAKE_OFF, "pitch", "°");
    const height =
      positive(qty(this.plan, TAKE_OFF, "until", "m")) ??
      defaultQuantity(TAKE_OFF, "until", "m");
    const liftOff = s.liftOffSpeed ?? 0;
    const rotate =
      (positive(amount(this.plan, "rotation", "m/s")) ?? liftOff * ROTATE_AT) +
      (this.hand.rotationError ?? 0);

    if (this.groundStage === undefined) {
      this.groundStage = s.stage;
      this.course = s.heading;
      this.startAltitude = s.altitude;
    }
    if (stagedAlongside(s) || s.stage < this.groundStage) this.started = true;
    let stage = 0;
    if (!this.started && !stageComingAlongside(s)) {
      this.started = true;
      stage = 1;
      this.events.push({ t: s.t, kind: "stage", text: "Take-off" });
    }

    if (!this.rotating && s.surfaceSpeed >= rotate) {
      this.rotating = true;
      this.events.push({
        t: s.t,
        kind: "steer",
        text: "Nose up",
        passing: true,
      });
    }

    if (s.altitude - this.startAltitude >= height) {
      this.reached.set(this.plan.id, s.t);
      this.finished = true;
    }

    const slow =
      !s.onGround && liftOff > 0 && s.surfaceSpeed < liftOff * SLOW
        ? Math.max(
            LEAST_PITCH,
            (s.surfaceSpeed - liftOff * 0.6) / (liftOff * (SLOW - 0.6)),
          )
        : 1;
    const pitch = this.rotating ? climb * slow + this.hand.pitchError : 0;
    return {
      throttle: 1,
      stage,
      attitude: {
        kind: "heading",
        heading: this.course + this.hand.headingError,
        pitch,
      },
    };
  }
}

/**
 * Flies a plan whose first step is a take-off: full throttle down the
 * runway, nose raised at the rotation speed, and a climb at a set pitch for
 * the height the step asks for. The rotation speed is the step's, or a
 * share of the speed at which the wings lift the craft's weight.
 */
export const takeoffPilot = (step: PlanStep, hand: HandSlack): PilotRun =>
  new TakeoffRun(step, hand);

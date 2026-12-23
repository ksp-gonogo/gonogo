import {
  orbitsBySentence,
  type WaitEnd,
  type WaitEndAnswer,
  type WaitEndRun,
} from "@ksp-gonogo/sitrep-sdk";
import {
  circularSpeed,
  orbitSpeedAt,
  STANDARD_GRAVITY,
} from "@ksp-gonogo/sitrep-sdk/maths";
import { periapsisRadius, SolarSystem, type State } from "../conic";
import {
  FIRST_LOOK,
  NO_PROVIDER,
  nextTurn,
  type PathedState,
  PathReader,
  PathRefused,
  SteppedPath,
  type TurnAbout,
} from "../flightPaths";
import {
  add,
  cross,
  dot,
  length,
  normalize,
  scale,
  sub,
  type Vec3,
} from "../math";
import type {
  HandSlack,
  Pilot,
  PilotCommand,
  PilotLink,
  PilotRun,
  PilotState,
} from "../providers";
import {
  groundRotationOf,
  type ProvidedFall,
  type SuicideBurnInputs,
  solveSuicideBurn,
} from "../solveLanding";
import { type Apsis, stateOnCoast, type Turn } from "../suppliedCoast";
import {
  arrivalMisses,
  type CoastReader,
  planCorrection,
  planPlaneCorrection,
  planReturn,
  planTransfer,
  type TransferPlan,
} from "../transfer";
import type {
  BurnStart,
  DeclinedCorrection,
  PilotEvent,
  PlanStep,
  PredictionBody,
  PredictionSystem,
  SuppliedCoast,
  TransferBurn,
} from "../types";
import { aimAtTurn, energyAt, speedAtEnergy } from "./aimBurn";
import { amount } from "./inputs";
import {
  BURN_STEP,
  type BurnMoment,
  burnMomentOf,
  CORE_STEPS,
  defaultQuantity,
  numberInput as num,
  quantityInput as qty,
  stringInput as str,
  waitUntil,
} from "./stepVocabulary";
import { takeoffPilot } from "./takeoffPilot";
import { WAIT_KINDS, type WaitNotKnown, waitEnd, waitsForSphere } from "./wait";

const {
  launch: LAUNCH,
  takeOff: TAKE_OFF,
  reachOrbit: ORBIT,
  transfer: TRANSFER,
  land: LAND,
  wait: WAIT,
} = CORE_STEPS;

/** The name of a burn of a manoeuvre node, which holds the node's direction until it has given the node's Δv. */
export const FIXED_DV_BURN = "Fixed Δv burn";

import {
  type AlongsideState,
  abandonedAlongside,
  heldAlongside,
  STAND_OFF,
  type StandingOff,
  stageComingAlongside,
  stagedAlongside,
} from "./handOver";

/** Degrees the pilot lets the nose stray from the craft's path through the air during the climb. */
const OFF_PATH = 5;
/** Seconds the game makes a pilot wait between two stagings. */
const STAGING_COOLDOWN = 0.5625;
/** Seconds before a burn is to light that the pilot fires the stage its engine is in. */
const LIGHT_AHEAD = 5;
/** Seconds a pilot takes over the last of a burn, easing the throttle down so it ends where it should. */
const EASE = 1;
/** The least throttle a pilot eases down to. */
const EASED = 0.05;
/** Seconds the pilot lets pass after reaching orbit before the transfer burn can start, to turn the craft and set it up. */
const SETUP = 120;
/** Seconds after the transfer burn before the pilot looks at where it leads, and corrects it. */
const SETTLE = 60;
/** Seconds a pilot takes to turn the craft to a burn worked out in the middle of a coast. */
const TURN = 30;
/** Metres out of the target's equatorial plane at which an arrival is turned into it. */
const OUT_OF_PLANE = 1_000;
/** Seconds of the game's physics step, the finest an engine can be cut to. */
const PHYSICS_STEP = 0.02;
/** Seconds a correction burn is throttled to last. */
const CORRECTION_LENGTH = 4;
/** Speed over the ground, in m/s, under which a craft touching the ground counts as landed. */
const TOUCHDOWN = 6;
/** Height above the ground, m, under which a landing comes down slowly and upright. */
const FINAL_STRETCH = 100;
/** Metres a craft may be from its place on the provider's fall and still be on it. */
const ON_THE_PATH = 1;
/** How many times as long as the fall is taken to last its path is asked for, so it goes on past the ground. */
const PAST_THE_GROUND = 1.05;
/** Seconds before a landing burn is due that the pilot takes the craft back from its coast. */
const LIGHT_LEAD = 5;
/** Metres above its aim a path home may already come down to with no burn made to lower it. */
const HIGH_ENOUGH = 500;
/** The share of an atmosphere's depth a craft coming back from a flyby has its periapsis put at, deep enough to come down on the first pass. */
const ENTRY_DEPTH = 0.5;
/** Seconds before the air at which a returning craft drops everything but its parachute stage. */
const ENTRY_LEAD = 120;
/** Speed through the air, in m/s, under which a pilot opens the parachutes. */
const PARACHUTE_SAFE = 250;
/** Orbits a craft is followed round after the last of its plan, from flight. */
const ORBITS_AFTER = 2;
/** The most seconds a craft is followed after the last of its plan, from flight: 72 hours. */
const FOLLOW_LIMIT = 72 * 3_600;
/** The least seconds a craft is followed after the last of its plan, from flight. */
const FOLLOW_LEAST = 600;
/** m/s of a burn under which it is taken as done. */
const BURN_DONE = 0.05;
/** The share of a node's Δv under which what is left of it, by another pilot's burn, is taken as flown. */
const FLOWN_SHARE = 0.01;

/** The end rule of some kinds of wait step, with what its runs begin with. */
export interface WaitEndRule {
  /** The ids of the step kinds the rule ends. */
  steps: ReadonlySet<string>;
  provider: WaitEnd;
  /** What the registration's settings built from the Topics it reads. */
  settings?: unknown;
  /** The way to the page for a rule whose registration has a relay. */
  link?: PilotLink;
}

/** A wait of the plan as the pilot flies it, with the run time it ends at once that is worked out. */
interface PlanWait {
  step: PlanStep;
  until?: number;
  /** The run second a wait ended by a rule began, which its horizon counts from. */
  began?: number;
  /** The rule's run of this step, begun when the craft reaches it. */
  run?: WaitEndRun;
  /** The body the craft was about when a wait for a sphere change began. */
  body?: string;
  /** How many of the plan's manoeuvre nodes come before this wait, which begins once they are burned. */
  afterBurns?: number;
}

/**
 * A manoeuvre node's burn as the pilot flies it: its place in the plan, the
 * direction fixed at the node, and what it has delivered so far.
 */
interface NodeBurn {
  step: PlanStep;
  /** Run seconds of the node, infinite until the moment it is anchored to has been found. */
  at: number;
  /** The point of the orbit the node waits for, where the step names one in place of a time. */
  moment?: BurnMoment;
  /** The burn's Δv on the run's axes, worked out on reaching it. */
  vector?: Vec3;
  start?: number;
  delivered: number;
  lit: boolean;
  lastT?: number;
  lastThrottle: number;
  cutDueAt?: number;
  /** Where the provider says the craft is when the burn lights. */
  ahead?: State;
  /** Set once a pilot flying alongside has held the throttle before this burn lit: the node is that pilot's to fly. */
  flownAlongside?: boolean;
  /** Run seconds the burn lit at, until it has burned past its first look and its lighting is noted. */
  litAt?: number;
}

/** What a burn measured against the coast it would have flown holds of that coast. */
interface BurnReference {
  from?: { pos: Vec3; vel: Vec3; t: number; mu: number };
  /** The provider's path of that coast. */
  along?: PathReader;
}

/** Whether a wait ends at a time, which no flying changes. */
const isTimed = (step: PlanStep): boolean => {
  const until = waitUntil(step);
  return until === "time elapsed" || until === "game time";
};

/** A hand with no slack, which flies the plan to the letter. */
const STEADY: HandSlack = {
  stageDelay: 0,
  throttleDelay: 0,
  pitchError: 0,
  headingError: 0,
};

/** What a burn that moves the far side of an orbit is cut at. */
interface BurnAim {
  /** The energy per kilogram the craft's path needs, or `"conic"` where the orbit's own figures say. */
  energy: number | "conic";
  /** True once it has been worked out again from near the end of the burn. */
  close: boolean;
}

/** Where a run is past its parking orbit. */
type Beyond =
  | { kind: "planning" }
  | { kind: "waiting"; plan: TransferPlan; start: number }
  | (BurnReference & {
      kind: "burning";
      plan: TransferPlan;
      cutDueAt?: number;
      /** The throttle last set, which stays set while the pilot is late to cut. */
      throttle?: number;
    })
  | { kind: "settling"; plan: TransferPlan; until: number }
  | (BurnReference & {
      kind: "aligning";
      plan: TransferPlan;
      /** The burn's way, as a unit vector, and its size in m/s. */
      direction: Vec3;
      size: number;
      /** The run time the craft has turned to the burn by, and the burn starts. */
      start: number;
      /** Worked out afresh from the engine lit when absent, as after the pilot stages in the middle of the burn. */
      throttle?: number;
      cutDueAt?: number;
    })
  | { kind: "coasting"; plan: TransferPlan }
  | { kind: "arrived" }
  | {
      kind: "capturing";
      start: number;
      cutDueAt?: number;
      burning: boolean;
      throttle?: number;
    }
  | {
      kind: "reshaping";
      /* Out to the step's height when true, in to it when false. */
      outward: boolean;
      /* The burn that puts the far side at the height, the coast to it, then the burn that rounds the orbit there. */
      phase: "first" | "coast" | "second";
      aim?: BurnAim;
      /* Where the craft turns at the far side, on a path the provider integrates. */
      turn?: Turn | "conic";
      cutDueAt?: number;
      throttle?: number;
    }
  | { kind: "orbiting" }
  | { kind: "passing" }
  | {
      kind: "returning";
      /** The run time the craft has turned to the burn by. */
      start: number;
      burning: boolean;
      aim?: BurnAim;
      /** Where the path the craft is already on comes lowest, `null` for nowhere. */
      low?: Turn | "conic" | null;
      cutDueAt?: number;
      throttle?: number;
    }
  | { kind: "entering" }
  | { kind: "deorbiting"; aim?: BurnAim; cutDueAt?: number }
  | { kind: "descending" };

/** Degrees the nose is held below the horizon for each m/s the craft still climbs at, while circularising. */
const PITCH_PER_CLIMB = 0.1;
/** The most degrees the nose is held off the horizon while circularising. */
const PITCH_LIMIT = 15;

/** The horizon along the way the craft moves over the body, with the nose put down while it climbs and up while it falls. */
function horizon(s: PilotState, hand: HandSlack): PilotCommand["attitude"] {
  const r = length(s.position);
  const up = [s.position[0] / r, s.position[1] / r, s.position[2] / r] as const;
  const eastLength = Math.hypot(up[0], up[1]) || 1;
  const east = [-up[1] / eastLength, up[0] / eastLength, 0] as const;
  const north = [
    up[1] * east[2] - up[2] * east[1],
    up[2] * east[0] - up[0] * east[2],
    up[0] * east[1] - up[1] * east[0],
  ] as const;
  const heading =
    (Math.atan2(dot(s.velocity, east), dot(s.velocity, north)) * 180) / Math.PI;
  const pitch = Math.max(
    -PITCH_LIMIT,
    Math.min(PITCH_LIMIT, -s.verticalSpeed * PITCH_PER_CLIMB),
  );
  return {
    kind: "heading",
    heading: heading + hand.headingError,
    pitch: pitch + hand.pitchError,
  };
}

/** The throttle a correction of `size` m/s is flown at with the engine lit. */
const correctionThrottle = (s: PilotState, size: number): number =>
  Math.min(1, (size * s.mass) / (s.availableThrust * CORRECTION_LENGTH));

/** The command on a coast to a burn that starts at `start`: nothing steers the craft until it is time to turn it to `attitude`. */
function awaitBurn(
  t: number,
  start: number,
  attitude: PilotCommand["attitude"],
): PilotCommand {
  const turnAt = start - TURN;
  return t < turnAt
    ? { throttle: 0, holdFor: turnAt - t }
    : { throttle: 0, attitude, holdFor: start - t };
}

/** The state the plan's pilot is asked with on a landing under parachutes: whether the next stage to fire opens one. */
export type LandingState = PilotState & { parachutesNext?: boolean };

/** A run that is told where its craft met the ground, how fast, and the speed the craft survives there where that is known. It answers with the id of the step that made a landing under parachutes, where one did. */
export interface HearsTouchdown {
  /** When the burn that brought the craft down to its parachutes ended, absent where there was none. What the craft loses after it goes with its dropped stages. */
  readonly landingBurnEndedAt?: number;
  touchedDown(
    t: number,
    speed: number,
    limit: number | undefined,
  ): string | undefined;
}

/** The m/s a burn against the craft's motion, made at once, takes to put its periapsis at `wanted` metres from the body's centre. Zero where it is there already. */
function retrogradeFor(
  pos: Vec3,
  vel: Vec3,
  mu: number,
  wanted: number,
): number {
  const speed = length(vel);
  const closest = (less: number) => {
    const k = (speed - less) / Math.max(speed, 1e-9);
    return periapsisRadius(
      { pos, vel: [vel[0] * k, vel[1] * k, vel[2] * k] },
      mu,
    );
  };
  if (closest(0) <= wanted) return 0;
  let low = 0;
  let high = speed;
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (closest(mid) <= wanted) high = mid;
    else low = mid;
  }
  return high;
}

class PlanRun implements PilotRun, HearsTouchdown {
  readonly reached = new Map<string, number>();
  readonly burnStarts = new Map<string, BurnStart>();
  readonly covers = new Set<string>();
  readonly events: PilotEvent[] = [];
  readonly error = undefined;
  finished = false;
  /** Why the flight cannot go on, in the provider's words, when it refused a path. */
  cannotFollow: string | undefined;

  private readonly launch: PlanStep | undefined;
  private readonly orbit: PlanStep | undefined;
  private transfer: PlanStep | undefined;
  /** The body the transfer is to, by name. */
  private target: string | undefined;
  private capture: PlanStep | undefined;
  private land: PlanStep | undefined;
  /** The landing under parachutes on the body the run starts about: after a pass of the target with no orbit of it, a launch with no orbit, or an orbit of that body. */
  private landBack: PlanStep | undefined;
  landingBurnEndedAt: number | undefined;
  private beyond: Beyond = { kind: "planning" };
  private orbitNoted = false;
  private planeCorrected = false;
  /** The size in m/s of the last correction flown toward the target. */
  private lastCorrection: number | undefined;
  /** The correction the pilot did not fly, because it was no smaller than the last. */
  declinedCorrection: DeclinedCorrection | undefined;
  /** The burn planned for the transfer, once it is planned. */
  transferBurn: TransferBurn | undefined;
  private descentNoted = false;
  /** The provider's path of the fall to the ground, once a landing has asked for it. */
  private fall: SuppliedCoast | undefined;
  private lastStaged = Number.NEGATIVE_INFINITY;
  private launched = false;
  /* Set from the first look at which nobody was to fly the craft. */
  private drifting = false;
  /* The craft's stage number as it stood on the ground, which any staging lowers. */
  private groundStage: number | undefined;
  /* When this pilot was first told that one alongside had staged the craft. */
  private heardStageAt: number | undefined;
  private cut = false;
  private cutNoted = false;
  private circularising = false;
  /** When the lit engines were first seen dry, the apoapsis first seen at its target, and the orbit first seen made. */
  private dryAt: number | undefined;
  /** When the stage to fire next was first seen to separate only spent engines while another still burns. */
  private spentAt: number | undefined;
  private cutDueAt: number | undefined;
  private madeAt: number | undefined;
  /** True once a plan with no orbit after its launch has cut its engines. */
  private ended = false;
  /** When the craft was first seen coming down with nothing powered left to fly. */
  private fallingAt: number | undefined;
  /** The manoeuvre nodes a craft in flight burns, in order, and the one it is on. */
  private readonly burns: NodeBurn[] = [];
  private burnAt = 0;
  /** The plan's waits a craft in flight coasts through after its burns, and the one it is on. */
  private readonly waits: PlanWait[] = [];
  private waitAt = 0;
  /** The waits the plan puts after a capture, held until the craft is in orbit of the target. */
  private readonly waitsInOrbit: PlanWait[] = [];
  /** Run seconds to which a craft in flight is followed once its plan is done. */
  private followUntil: number | undefined;
  /** The waits a plan opens with, which hold the craft on the pad before its launch, and the one it is on. */
  private readonly padWaits: { step: PlanStep; until?: number }[] = [];
  private padWaitAt = 0;

  constructor(
    private steps: readonly PlanStep[],
    private readonly body: PredictionBody,
    private readonly hand: HandSlack,
    private readonly system: SolarSystem | undefined,
    private readonly flying = false,
    private readonly rules: readonly WaitEndRule[] = [],
  ) {
    if (flying) {
      this.fromFlight();
      return;
    }
    /*
     * The pilot flies the plan from its start for as long as it knows how:
     * a launch, then an orbit of the launch body. The first step it does not
     * know ends what it flies.
     */
    /*
     * A plan may open with waits for a time, which hold the craft on the pad
     * until they end: the launch is the step after them.
     */
    let lead = 0;
    const timedWait = (step: PlanStep | undefined) => {
      const until = step ? waitUntil(step) : undefined;
      return until === "time elapsed" || until === "game time";
    };
    while (timedWait(steps[lead])) {
      this.padWaits.push({ step: steps[lead] });
      this.covers.add(steps[lead].id);
      lead += 1;
    }
    steps = steps.slice(lead);
    const first = steps[0];
    if (first?.kind === LAUNCH.id) {
      this.launch = first;
      this.covers.add(first.id);
      const second = steps[1];
      if (
        second?.kind === ORBIT.id &&
        (str(second, ORBIT, "body") ?? body.name) === body.name
      ) {
        this.orbit = second;
        this.covers.add(second.id);
      }
    }
    /*
     * From that orbit, a transfer to a body that orbits the launch body, and
     * then an orbit of that body, a landing on it, or both in that order.
     */
    const third = steps[2];
    const to = str(third, TRANSFER, "to");
    if (
      this.orbit &&
      third?.kind === TRANSFER.id &&
      to !== undefined &&
      this.system?.body(to)?.parent === body.name
    ) {
      this.transfer = third;
      this.target = to;
      this.covers.add(third.id);
      let next = 3;
      if (
        steps[next]?.kind === ORBIT.id &&
        str(steps[next], ORBIT, "body") === to
      ) {
        this.capture = steps[next];
        this.covers.add(steps[next].id);
        next = this.takeWaitsInOrbit(steps, next + 1);
      }
      this.takeLanding(steps[next], to);
    }
    /*
     * An orbit that is the end of the pilot's own flight is followed by the
     * manoeuvre nodes and waits the plan puts after it, as from flight, and
     * then a landing on the body it orbits. A launch with no orbit after it is followed by its waits alone, and then a
     * landing back on the launch body: the craft coasts through them once its
     * engines are cut, and comes down.
     */
    if (this.orbit && !this.transfer)
      this.takeLandingFromOrbit(steps[this.takeBurnsAndWaits(steps, 2)]);
    if (this.launch && !this.orbit) {
      let next = 1;
      for (; steps[next] && this.isWait(steps[next].kind); next += 1) {
        this.waits.push({ step: steps[next] });
        this.covers.add(steps[next].id);
      }
      this.takeLandingBack(steps[next]);
    }
    /* A plan of waits alone holds the craft on the pad for them and is done when they end. */
    if (!this.launch && this.padWaits.length === 0) this.finished = true;
  }

  /** Takes the waits the plan puts after a capture, to fly about the target, and returns the index of the step after them. */
  private takeWaitsInOrbit(steps: readonly PlanStep[], from: number): number {
    let next = from;
    for (; steps[next] && this.isWait(steps[next].kind); next += 1) {
      this.waitsInOrbit.push({ step: steps[next] });
      this.covers.add(steps[next].id);
    }
    return next;
  }

  /**
   * Takes the manoeuvre nodes and waits the plan puts from `from`, in any
   * order, and returns the index of the step after them. They are flown in
   * the plan's order, so a node after a wait is flown as surely as one before
   * it, and a wait after a node counts from the end of its burn.
   */
  private takeBurnsAndWaits(steps: readonly PlanStep[], from: number): number {
    let next = from;
    for (; steps[next]; next += 1) {
      const step = steps[next];
      if (step.kind === BURN_STEP.id) {
        const moment = burnMomentOf(step);
        const at = moment
          ? Number.POSITIVE_INFINITY
          : qty(step, BURN_STEP, "at", "s");
        if (at === undefined) continue;
        this.burns.push({
          step,
          at,
          ...(moment ? { moment } : {}),
          delivered: 0,
          lit: false,
          lastThrottle: 0,
        });
        this.covers.add(step.id);
        continue;
      }
      if (!this.isWait(step.kind)) break;
      this.waits.push({ step, afterBurns: this.burns.length });
      this.covers.add(step.id);
    }
    return next;
  }

  private ruleFor(kind: string): WaitEndRule | undefined {
    return this.rules.find((r) => r.steps.has(kind));
  }

  private isWait(kind: string): boolean {
    return WAIT_KINDS.has(kind) || this.ruleFor(kind) !== undefined;
  }

  /*
   * From flight the launch and the orbit it made are behind the craft, and
   * are left to the plan to judge. The pilot flies the manoeuvre nodes and
   * waits the plan has next, then a transfer the plan has next, with an orbit of the target
   * and a landing on it after, as it does from a parking orbit. A landing on
   * the body the craft is about is flown only once nothing before it is left
   * to judge, since a craft still on its way to orbit is not coming down.
   */
  private fromFlight(): void {
    const steps = this.steps;
    let next = 0;
    while (
      steps[next]?.kind === LAUNCH.id ||
      (steps[next]?.kind === ORBIT.id &&
        (str(steps[next], ORBIT, "body") ?? this.body.name) === this.body.name)
    )
      next += 1;
    const climbing = next > 0;
    next = this.takeBurnsAndWaits(steps, next);
    if (!climbing) this.takeLandingFromOrbit(steps[next]);
    const transfer = steps[next];
    const to = str(transfer, TRANSFER, "to");
    if (
      transfer?.kind !== "transfer" ||
      to === undefined ||
      this.system?.body(to)?.parent !== this.body.name
    )
      return;
    this.transfer = transfer;
    this.target = to;
    this.covers.add(transfer.id);
    next += 1;
    if (
      steps[next]?.kind === ORBIT.id &&
      str(steps[next], ORBIT, "body") === to
    ) {
      this.capture = steps[next];
      this.covers.add(steps[next].id);
      next = this.takeWaitsInOrbit(steps, next + 1);
    }
    this.takeLanding(steps[next], to);
  }

  /** Takes the landing that follows a transfer: one on the target itself, or with no orbit of the target, one back on the body the craft left. */
  private takeLanding(step: PlanStep | undefined, to: string): void {
    if (step?.kind === LAND.id && str(step, LAND, "on") === to) {
      this.land = step;
      this.covers.add(step.id);
      return;
    }
    if (this.capture) return;
    this.takeLandingBack(step);
  }

  /**
   * True where the craft is to come back from its target with no orbit of it.
   * The transfer is then aimed round the target's far side, the pass that
   * slows the craft about the body it left and so brings its periapsis there
   * down, where the near side would throw it out to a higher orbit.
   */
  private get passesFarSide(): boolean {
    return this.landBack !== undefined;
  }

  /**
   * Takes the step after a transfer with no orbit at its target, or after a
   * launch with no orbit, where it is a landing on the body the craft left.
   * The craft comes back and lands under its parachutes, so the body needs air.
   */
  private takeLandingBack(step: PlanStep | undefined): void {
    if (
      step?.kind !== LAND.id ||
      str(step, LAND, "on") !== this.body.name ||
      (this.body.atmosphere?.depth ?? 0) <= 0
    )
      return;
    this.landBack = step;
    this.covers.add(step.id);
  }

  /** Takes a landing on the body the craft orbits: under its parachutes where the body has air, on its engines where it has none. */
  private takeLandingFromOrbit(step: PlanStep | undefined): void {
    /* With no bodies known there is no provider to follow the orbit on. */
    if (!this.system) return;
    if ((this.body.atmosphere?.depth ?? 0) > 0) {
      this.takeLandingBack(step);
      return;
    }
    if (step?.kind !== LAND.id || str(step, LAND, "on") !== this.body.name)
      return;
    this.land = step;
    this.target = this.body.name;
    this.covers.add(step.id);
  }

  /** Whether the craft is on its landing on the body it orbits, which begins once every burn and wait before it is done. */
  private landsFromOrbit(s: PilotState): boolean {
    if (!this.landBack && !this.land) return false;
    if (this.beyond.kind !== "planning") return true;
    if (s.status === "prelaunch" || s.body !== this.body.name) return false;
    this.beyond = this.land
      ? { kind: "orbiting" }
      : { kind: "returning", start: s.t + TURN, burning: false };
    return true;
  }

  /** Whether the craft has come to its landing back: on its way into the air after a transfer or from orbit, or with every step it flew before the landing reached after a launch alone. */
  private get comingDown(): boolean {
    if (this.transfer || this.orbit || this.flying)
      return this.beyond.kind === "entering";
    return this.steps.every(
      (s) =>
        s === this.landBack || !this.covers.has(s.id) || this.reached.has(s.id),
    );
  }

  /** Marks the landing back on the launch body reached, where the craft met the ground no faster than it can take. */
  touchedDown(
    t: number,
    speed: number,
    limit: number | undefined,
  ): string | undefined {
    if (!this.landBack || !this.comingDown) return undefined;
    if (speed > (limit ?? TOUCHDOWN)) return undefined;
    this.reached.set(this.landBack.id, t);
    return this.landBack.id;
  }

  /** The craft from flight: its nodes' burns, then the plan's transfer, then a coast. */
  /*
   * The plan's nodes and waits are flown in its order. A wait before a node
   * is coasted to its end first, and a node whose time it passed lights at
   * once; a wait for the node itself ends with its burn. A wait after a node
   * begins once the burn is done. A transfer's planning goes on while a node
   * before it waits for its time, and is cut short at the node's ignition.
   */
  private inFlight(s: PilotState): PilotCommand | Promise<PilotCommand> {
    const burn = this.burns[this.burnAt];
    if (burn) {
      const wait = this.waits[this.waitAt];
      const waitFirst =
        wait !== undefined && (wait.afterBurns ?? 0) <= this.burnAt;
      const waits =
        waitFirst && !burn.lit && waitUntil(wait.step) !== "maneuver node"
          ? wait
          : undefined;
      if (burn.moment && !Number.isFinite(burn.at))
        return waits
          ? this.wait(s, waits)
          : this.findMoment(s, burn, burn.moment);
      if (!this.aim(s, burn)) return this.aimAhead(s, burn);
      if (waits) return this.wait(s, waits);
      const planned =
        waitFirst || (wait === undefined && this.transfer !== undefined);
      if (burn.lit || !planned || s.t >= (burn.start ?? burn.at) - 1e-6)
        return this.node(s, burn);
      const command = this.plan(s);
      const until = (burn.start ?? burn.at) - s.t;
      const clip = (c: PilotCommand): PilotCommand =>
        c.holdFor !== undefined && c.holdFor > until
          ? { ...c, holdFor: Math.max(until, 0) }
          : c;
      return command instanceof Promise ? command.then(clip) : clip(command);
    }
    return this.plan(s);
  }

  /** The end of a plan that stops at its launch: once no parachute is left to stage there is nothing more to ask. */
  private coastedDown(s: PilotState): PilotCommand {
    if (!s.parachutesAhead) this.finished = true;
    return { throttle: 0 };
  }

  private noteBurnStart(s: PilotState, burn: NodeBurn): void {
    this.burnStarts.set(burn.step.id, {
      t: s.t,
      body: s.body,
      pos: [...s.position],
      vel: [...s.velocity],
    });
  }

  /*
   * A burn anchored to a point of the orbit takes the next one from where the
   * craft is when the burn becomes its next, which is the one the step is
   * placed at in flight. An orbit that never reaches it ends the plan there.
   */
  private findMoment(
    s: PilotState,
    burn: NodeBurn,
    moment: BurnMoment,
  ): PilotCommand | Promise<PilotCommand> {
    /* Said before the point is looked for, since an orbit with no such point is still the one the node came up on. */
    this.noteBurnStart(s, burn);
    const found = (until: number | undefined | WaitNotKnown) => {
      if (typeof until !== "number") {
        this.halt(
          s.t,
          typeof until === "object"
            ? until.notKnown
            : `No ${moment} to burn at`,
        );
        this.finished = true;
        return { throttle: 0 };
      }
      burn.at = until;
      return this.inFlight(s);
    };
    const until = waitEnd(
      { id: burn.step.id, kind: WAIT.id, inputs: { until: moment } },
      s,
      {
        mu: this.muAbout(s.body),
        radius: this.radiusAbout(s.body),
        startUt: this.system?.ut,
        system: this.system,
        horizon: s.t + FOLLOW_LIMIT,
      },
    );
    return until instanceof Promise
      ? until.then(found, (e: unknown) => this.pathFailed(e))
      : found(until);
  }

  /** The plan's own work from flight: its waits, then its transfer, then a coast. */
  private plan(s: PilotState): PilotCommand | Promise<PilotCommand> {
    const wait = this.waits[this.waitAt];
    if (wait) return this.wait(s, wait);
    if (this.transfer) return this.onward(s);
    if (this.ended) return this.coastedDown(s);
    if (this.landsFromOrbit(s)) return this.onward(s);
    if (this.followUntil === undefined) {
      const mu = this.muAbout(s.body);
      const radius = this.radiusAbout(s.body);
      const sma = radius + (s.apoapsis + s.periapsis) / 2;
      const period =
        Number.isFinite(s.apoapsis) && sma > 0
          ? 2 * Math.PI * Math.sqrt(sma ** 3 / mu)
          : FOLLOW_LIMIT;
      this.followUntil =
        s.t +
        Math.min(FOLLOW_LIMIT, Math.max(FOLLOW_LEAST, ORBITS_AFTER * period));
    }
    if (s.t >= this.followUntil) {
      this.finished = true;
      return { throttle: 0 };
    }
    return { throttle: 0, holdFor: this.followUntil - s.t };
  }

  /**
   * One wait: the craft coasts on its path, the pilot asking nothing, until
   * the time or the condition the step names. A wait that would not end inside
   * the run ends the plan there.
   */
  private wait(
    s: PilotState,
    wait: PlanWait,
    then: () => PilotCommand | Promise<PilotCommand> = () => this.inFlight(s),
  ): PilotCommand | Promise<PilotCommand> {
    const done = () => {
      this.reached.set(wait.step.id, s.t);
      this.waitAt += 1;
      return then();
    };
    if (waitUntil(wait.step) === "maneuver node") {
      const n = num(wait.step, WAIT, "node");
      const burn = n === undefined ? undefined : this.burns[n - 1];
      if (!burn) {
        this.halt(s.t, `No maneuver node ${n ?? ""}`.trim());
        this.finished = true;
        return { throttle: 0 };
      }
      if (this.reached.has(burn.step.id)) return done();
      this.aim(s, burn);
      return {
        throttle: 0,
        holdFor: Math.max((burn.start ?? burn.at) - s.t, 1),
      };
    }
    const rule = this.ruleFor(wait.step.kind);
    if (rule) return this.ruled(s, wait, rule, then);
    if (waitsForSphere(wait.step)) {
      wait.body ??= s.body;
      if (s.body !== wait.body) return done();
      return { throttle: 0, holdFor: FOLLOW_LIMIT };
    }
    const held = (until: number | undefined | WaitNotKnown) => {
      if (typeof until === "object") {
        this.note(s.t, "note", until.notKnown, wait.step.id, true);
        this.finished = true;
        return { throttle: 0 };
      }
      wait.until = until;
      if (until === undefined) {
        this.note(s.t, "note", "The wait does not end", wait.step.id);
        this.finished = true;
        return { throttle: 0 };
      }
      if (s.t >= until - 1e-6) return done();
      return { throttle: 0, holdFor: until - s.t };
    };
    if (wait.until !== undefined) return held(wait.until);
    const until = waitEnd(wait.step, s, {
      mu: this.muAbout(s.body),
      radius: this.radiusAbout(s.body),
      startUt: this.system?.ut,
      system: this.system,
      horizon: s.t + FOLLOW_LIMIT,
    });
    return until instanceof Promise
      ? until.then(held, (e: unknown) => this.pathFailed(e))
      : held(until);
  }

  /** Ends the flight on a path the provider would not give, in its words. */
  private pathFailed(e: unknown): PilotCommand {
    if (!(e instanceof PathRefused)) throw e;
    this.cannotFollow = e.message;
    this.finished = true;
    return { throttle: 0 };
  }

  /**
   * Where the craft would have coasted to by now from where a burn began, for
   * what the burn has given, from the provider.
   */
  private async coastedSince(s: PilotState, b: BurnReference): Promise<State> {
    b.along ??= new PathReader({
      t: b.from?.t ?? s.t,
      body: s.body,
      pos: b.from?.pos ?? s.position,
      vel: b.from?.vel ?? s.velocity,
    });
    const state = await b.along.at(s as PathedState, s.t);
    if (!state)
      throw new PathRefused(
        `${orbitsBySentence()}'s path ends before the burn does.`,
      );
    return state;
  }

  /**
   * The provider's path of the fall `descent` describes, where it integrates
   * that path, asked for once and kept while the craft is on it. `undefined`
   * where the fall is the one the solve flies for itself, and once the landing
   * burn is lit, when the craft leaves its coast at every step and has only
   * seconds of it left.
   */
  private async fallFrom(
    s: PilotState,
    descent: SuicideBurnInputs,
  ): Promise<ProvidedFall | undefined> {
    if (this.descentNoted || !this.system?.integrated()) return undefined;
    const held = this.fall;
    const last = held?.states.at(-1);
    if (held && last && held.body === s.body) {
      const on = stateOnCoast(held, s.t);
      /* A path that stops short of the ground is asked for again halfway along it. */
      const lasts =
        length(last.pos) < (descent.bodyRadius ?? 0) ||
        s.t < (held.t + last.t) / 2;
      if (on && lasts && length(sub(on.pos, s.position)) < ON_THE_PATH)
        return { path: held, at: s.t };
    }
    const seconds = solveSuicideBurn(descent).timeToImpact ?? FIRST_LOOK;
    const ask = (s as PathedState).askPath;
    if (!ask) return undefined;
    const answer = await ask(
      { t: s.t, body: s.body, pos: s.position, vel: s.velocity },
      s.t + seconds * PAST_THE_GROUND + 10,
    );
    if (answer.kind === "refused") throw new PathRefused(answer.refusal);
    this.fall = answer.path;
    return { path: answer.path, at: s.t };
  }

  /**
   * One wait ended by a registered rule: the craft coasts, and the rule is
   * asked at each step whether the step is done. A step still not done
   * `FOLLOW_LIMIT` seconds after it began ends the plan there.
   */
  private ruled(
    s: PilotState,
    wait: PlanWait,
    rule: WaitEndRule,
    then: () => PilotCommand | Promise<PilotCommand>,
  ): PilotCommand | Promise<PilotCommand> {
    wait.began ??= s.t;
    const began = wait.began;
    wait.run ??= rule.provider.begin(
      { id: wait.step.id, kind: wait.step.kind, inputs: wait.step.inputs },
      {
        mu: this.muAbout(s.body),
        radius: this.radiusAbout(s.body),
        soiRadius: this.soiAbout(s.body),
        rotationPeriod: s.rotationPeriod,
        sunDirection: (t) => this.system?.star(s.body, [0, 0, 0], t)?.direction,
        horizon: began + FOLLOW_LIMIT,
        coast: async (from, until) => {
          const ask = (s as PathedState).askPath;
          if (!ask) return { kind: "refused", refusal: NO_PROVIDER };
          const answer = await ask(
            {
              t: from.t,
              body: s.body,
              pos: [...from.position],
              vel: [...from.velocity],
            },
            until,
          );
          return answer.kind === "refused"
            ? answer
            : {
                kind: "path",
                points: answer.path.states.map((p) => ({
                  t: p.t,
                  position: p.pos,
                  velocity: p.vel,
                })),
              };
        },
      },
      rule.settings,
      rule.link,
    );
    const apply = (
      answer: WaitEndAnswer,
    ): PilotCommand | Promise<PilotCommand> => {
      for (const n of answer.notes ?? [])
        this.events.push({
          t: n.t,
          kind: "action",
          text: n.text,
          ...(n.quantity ? { quantity: n.quantity } : {}),
          passing: true,
        });
      if (answer.refused !== undefined) {
        this.cannotFollow = answer.refused;
        this.finished = true;
        return { throttle: 0 };
      }
      if (answer.cannotEnd !== undefined) {
        this.note(s.t, "note", answer.cannotEnd, wait.step.id, answer.unknown);
        this.finished = true;
        return { throttle: 0 };
      }
      if (answer.done) {
        this.reached.set(wait.step.id, s.t);
        this.waitAt += 1;
        return then();
      }
      if (s.t >= began + FOLLOW_LIMIT) {
        this.note(s.t, "note", "The wait does not end", wait.step.id);
        this.finished = true;
        return { throttle: 0 };
      }
      const hold = Math.min(answer.holdFor ?? 0, began + FOLLOW_LIMIT - s.t);
      return hold > 0 ? { throttle: 0, holdFor: hold } : { throttle: 0 };
    };
    const answer = wait.run.step(s);
    return answer instanceof Promise ? answer.then(apply) : apply(answer);
  }

  private soiAbout(name: string): number {
    const soi = this.system?.body(name)?.soi;
    return soi === undefined
      ? Number.POSITIVE_INFINITY
      : soi - this.radiusAbout(name);
  }

  private muAbout(name: string): number {
    return name === this.body.name
      ? this.body.mu
      : (this.system?.body(name)?.mu ?? this.body.mu);
  }

  private radiusAbout(name: string): number {
    return name === this.body.name
      ? this.body.radius
      : (this.system?.body(name)?.radius ?? 0);
  }

  /**
   * One manoeuvre node's burn: the direction is fixed against the stars where
   * the craft will be at the node, as the game's own marker is, and the burn
   * is centred on the node, lit half its length early. It ends once the
   * engines have given the node's Δv.
   */
  /** Works out a node's burn: its direction where the craft will be at the node, and when it lights. */
  private aim(s: PilotState, burn: NodeBurn): boolean {
    /*
     * A node the state carries gives the Δv still to burn, which another
     * pilot, such as a script, may already have flown, so until this burn is
     * lit it is read afresh at each look.
     */
    const node = s.nodes?.find((n) => n.id === burn.step.id);
    if (!burn.lit && node) {
      burn.vector = [...node.burnVector];
      burn.start = undefined;
    }
    if (!burn.vector) {
      const mu = this.muAbout(s.body);
      /* A burn its planner integrates is aimed where the craft is when it lights; a node's, where the node is. */
      const ahead = Math.max(
        0,
        (qty(burn.step, BURN_STEP, "ignition", "s") ?? burn.at) - s.t,
      );
      const there =
        ahead > 0 ? burn.ahead : { pos: s.position, vel: s.velocity };
      if (!there) return false;
      const prograde = normalize(there.vel);
      const normal = normalize(cross(there.pos, there.vel));
      const radial = normalize(cross(prograde, normal));
      burn.vector = add(
        scale(prograde, qty(burn.step, BURN_STEP, "prograde", "m/s") ?? 0),
        add(
          scale(normal, qty(burn.step, BURN_STEP, "normal", "m/s") ?? 0),
          scale(radial, qty(burn.step, BURN_STEP, "radial", "m/s") ?? 0),
        ),
      );
    }
    if (burn.start === undefined) {
      const accel = s.availableThrust / Math.max(s.mass, 1e-9);
      const span = accel > 0 ? length(burn.vector) / accel : 0;
      /* A burn whose planner states when it lights lights then; a constant-thrust burn at its own time; a node's is centred on it. */
      const stated =
        qty(burn.step, BURN_STEP, "ignition", "s") ??
        (num(burn.step, BURN_STEP, "constant") === 1 ? burn.at : undefined);
      /* A node's burn has no length until the engine that flies it is lit, so it is timed once the stage that lights one has fired. */
      if (stated === undefined && this.engineToLight(s)) return true;
      burn.start = stated ?? burn.at - span / 2;
    }
    return true;
  }

  /**
   * Seconds the engines of the next stage to burn would take over `dv` m/s at
   * the acceleration they start with, which is how a burn is timed once they
   * are lit. From the stage's own Δv and burn time and its engines' specific
   * impulse; no shorter than the true figure where the impulse is not known.
   * `undefined` for a craft with no stage left to burn.
   */
  private spanAhead(s: PilotState, dv: number): number | undefined {
    const next = [...(s.stageDeltaV ?? [])]
      .filter((r) => r.stage < s.stage && r.duration > 0 && r.vacuum > 0)
      .sort((a, b) => b.stage - a.stage)[0];
    if (!next) return undefined;
    const impulses = (s.parts ?? []).flatMap((p) =>
      p.engine && p.stage >= next.stage && p.stage < s.stage
        ? [p.engine.ispVacuum]
        : [],
    );
    const exhaust =
      (STANDARD_GRAVITY * impulses.reduce((sum, isp) => sum + isp, 0)) /
      Math.max(impulses.length, 1);
    if (!(exhaust > 0)) return next.duration * Math.max(1, dv / next.vacuum);
    return (
      (next.duration * (dv / exhaust)) / (1 - Math.exp(-next.vacuum / exhaust))
    );
  }

  /** Reads where the craft will be when a node's burn lights, from the provider, and flies this look again. */
  private aimAhead(s: PilotState, burn: NodeBurn): Promise<PilotCommand> {
    const lights = qty(burn.step, BURN_STEP, "ignition", "s") ?? burn.at;
    const along = new PathReader({
      t: s.t,
      body: s.body,
      pos: s.position,
      vel: s.velocity,
    });
    return along
      .at(s as PathedState, lights)
      .then((state) => {
        if (!state)
          throw new PathRefused(
            `${orbitsBySentence()}'s path ends before the burn.`,
          );
        burn.ahead = state;
        return this.inFlight(s);
      })
      .catch((e: unknown) => this.pathFailed(e));
  }

  private node(
    s: PilotState,
    burn: NodeBurn,
  ): PilotCommand | Promise<PilotCommand> {
    const label = `${FIXED_DV_BURN} ${this.burnAt + 1}`;
    if (!this.aim(s, burn)) return this.aimAhead(s, burn);
    if (!burn.lit) this.noteBurnStart(s, burn);
    const total = length(burn.vector ?? [0, 0, 0]);
    const noteLit = () => {
      if (burn.litAt === undefined) return;
      this.note(burn.litAt, "throttle", label);
      burn.litAt = undefined;
    };
    const done = () => {
      noteLit();
      this.reached.set(burn.step.id, s.t);
      this.burnAt += 1;
      return this.inFlight(s);
    };
    const attitude = {
      kind: "direction",
      direction: burn.vector ?? [0, 0, 0],
    } as const;
    /*
     * A pilot flying alongside that holds the throttle before this burn lights
     * flies the node, and the node is then its own: this one burns none of it,
     * and the step is reached when that pilot lets go, whatever it leaves.
     */
    const held = (s as AlongsideState).alongsideHolds?.includes("throttle");
    /* A pilot alongside that takes the throttle at the first look after this burn lit has taken it as the burn lit, and flies the node. */
    if (burn.lit && burn.litAt !== undefined && held) {
      burn.lit = false;
      burn.litAt = undefined;
      burn.lastT = undefined;
    }
    if (burn.lit) noteLit();
    if (!burn.lit && held) {
      burn.flownAlongside = true;
      const watched: StandingOff = {
        throttle: 0,
        attitude,
        holdFor: 1,
        standsOff: true,
      };
      return watched;
    }
    if (burn.flownAlongside && !burn.lit) return done();
    if (total < BURN_DONE) return done();
    /* What another pilot left of a node it flew, within a hundredth of the node's own Δv, is taken as flown, not burned again as a burn of its own. */
    const planned = Math.hypot(
      num(burn.step, BURN_STEP, "prograde") ?? 0,
      num(burn.step, BURN_STEP, "normal") ?? 0,
      num(burn.step, BURN_STEP, "radial") ?? 0,
    );
    if (
      !burn.lit &&
      s.nodes?.some((n) => n.id === burn.step.id) &&
      total < FLOWN_SHARE * planned
    )
      return done();
    const start = burn.start;
    if (start === undefined) {
      /* The stage that lights the engine is kept until the burn is nearly due, so the craft coasts to the node whole, as a player flies it. */
      const fireAt =
        burn.at -
        (this.spanAhead(s, total) ?? 0) / 2 -
        LIGHT_AHEAD -
        this.hand.stageDelay;
      if (s.t < fireAt) return { throttle: 0, attitude, holdFor: fireAt - s.t };
      return { throttle: 0, attitude, stage: this.spentStage(s) };
    }
    const accel = s.availableThrust / Math.max(s.mass, 1e-9);
    if (!burn.lit && s.t < start)
      return { throttle: 0, attitude, holdFor: start - s.t };
    if (!burn.lit) {
      burn.lit = true;
      burn.litAt = s.t;
    }
    /* What the engines gave since the last look, at the throttle the pilot last asked. */
    if (burn.lastT !== undefined)
      burn.delivered += burn.lastThrottle * accel * (s.t - burn.lastT);
    burn.lastT = s.t;
    const remaining = total - burn.delivered;
    const [cut, since] = this.cutDue(s, remaining <= 0, burn.cutDueAt);
    burn.cutDueAt = since;
    if (cut) {
      this.underWay(s.t, `${label} done`);
      return done();
    }
    if (s.availableThrust <= 0 && !s.enginesAhead) {
      this.halt(s.t, "Out of propellant");
      this.burnAt = this.burns.length;
      return done();
    }
    /* Past the cut the throttle stays where it was for as long as the pilot takes to close it. A constant-thrust burn is never eased. */
    const throttle =
      since !== undefined
        ? burn.lastThrottle
        : num(burn.step, BURN_STEP, "constant") === 1
          ? 1
          : this.eased(s, remaining);
    burn.lastThrottle = throttle;
    return { throttle, attitude, stage: this.spentStage(s) };
  }

  /**
   * The craft held on the pad through the waits the plan opens with, one after
   * the other, each marked reached when it ends. `undefined` once they are
   * done, and the launch begins.
   */
  private padWait(s: PilotState): PilotCommand | undefined {
    const wait = this.padWaits[this.padWaitAt];
    if (!wait) return undefined;
    const gameTime = waitUntil(wait.step) === "game time";
    if (wait.until === undefined) {
      const given = gameTime
        ? amount(wait.step, "ut", "ut")
        : amount(wait.step, "duration", "s");
      if (given === undefined) {
        /* A wait with nothing to wait for is not a wait of no time: the run says it cannot go on. */
        this.cannotFollow = gameTime
          ? "A wait step has no game time to wait until."
          : "A wait step has no duration to wait for.";
        return { throttle: 0 };
      }
      wait.until = gameTime ? given - (this.system?.ut ?? 0) : s.t + given;
    }
    if (s.t >= wait.until) {
      this.reached.set(wait.step.id, s.t);
      this.padWaitAt += 1;
      return this.padWait(s);
    }
    return { throttle: 0, holdFor: wait.until - s.t };
  }

  private note(
    t: number,
    kind: PilotEvent["kind"],
    text: string,
    step?: string,
    unknown?: true,
  ): void {
    this.events.push({
      t,
      kind,
      text,
      ...(step !== undefined ? { step } : {}),
      ...(unknown ? { unknown } : {}),
    });
  }

  /** A burn of a step starting or ending, or the engines cutting: the step has its own mark. A maneuver node's burn is not one of these, as nothing else marks the node. */
  private underWay(t: number, text: string): void {
    this.events.push({ t, kind: "throttle", text, passing: true });
  }

  /** What stops the plan, for the step it stops in when that is known. */
  private halt(t: number, text: string, step?: string): void {
    this.events.push({
      t,
      kind: "note",
      text,
      critical: true,
      ...(step !== undefined ? { step } : {}),
    });
  }

  /*
   * Nobody is to fly the craft. A wait observes it, so it still ends once
   * every step before it is met and what it waits for comes true. A step that
   * needs flying is never met, nor a wait for a node nobody has burned.
   */
  private adrift(s: PilotState): PilotCommand | Promise<PilotCommand> {
    if (!this.drifting) {
      this.drifting = true;
      /* A condition worked out on the path the craft was flying is worked out again on the one it is left on. */
      const under = this.waits[this.waitAt];
      if (under && !isTimed(under.step)) under.until = undefined;
    }
    const next = this.steps.find(
      (x) => this.covers.has(x.id) && !this.reached.has(x.id),
    );
    if (next && this.padWaits[this.padWaitAt]?.step.id === next.id)
      return this.padWait(s) ?? this.adrift(s);
    if (next && this.waitsInOrbit[0]?.step.id === next.id)
      this.waits.push(...this.waitsInOrbit.splice(0));
    const wait = this.waits[this.waitAt];
    if (!wait || wait.step.id !== next?.id || this.awaitsNodeUnburned(wait))
      return STAND_OFF;
    return this.wait(s, wait, () => this.adrift(s));
  }

  private awaitsNodeUnburned(wait: PlanWait): boolean {
    if (waitUntil(wait.step) !== "maneuver node") return false;
    const n = num(wait.step, WAIT, "node");
    const burn = n === undefined ? undefined : this.burns[n - 1];
    return !burn || !this.reached.has(burn.step.id);
  }

  step(s: PilotState): PilotCommand | Promise<PilotCommand> {
    if (abandonedAlongside(s)) return this.adrift(s);
    if (this.flying) return this.inFlight(s);
    if (!this.launch) {
      const held = this.padWait(s);
      if (held) return held;
      this.finished = true;
      return { throttle: 0 };
    }
    const hold = this.padWait(s);
    if (hold) return hold;
    const depth = this.body.atmosphere?.depth ?? 0;
    const heading =
      (qty(this.launch, LAUNCH, "heading", "°") ??
        defaultQuantity(LAUNCH, "heading", "°")) + this.hand.headingError;
    const clear =
      qty(this.launch, LAUNCH, "clearAltitude", "m") ??
      defaultQuantity(LAUNCH, "clearAltitude", "m");
    const target = this.orbit
      ? (qty(this.orbit, ORBIT, "periapsis", "m") ??
        defaultQuantity(ORBIT, "periapsis", "m"))
      : undefined;

    if (!this.reached.has(this.launch.id) && s.altitude >= clear)
      this.reached.set(this.launch.id, s.t);
    if (
      this.orbit &&
      target !== undefined &&
      !this.reached.has(this.orbit.id) &&
      s.periapsis >= target * 0.95 &&
      // An orbit whose lowest point is in the air decays, so it is not the orbit the step asked for.
      s.periapsis > depth
    ) {
      this.reached.set(this.orbit.id, s.t);
      this.madeAt = s.t;
    }
    if (
      this.madeAt !== undefined &&
      s.t - this.madeAt >= this.hand.throttleDelay
    ) {
      if (!this.orbitNoted) this.underWay(s.t, "Engines cut in orbit");
      this.orbitNoted = true;
      if (this.transfer) return this.onward(s);
      /* With no bodies known there is no provider to follow the orbit on. */
      if (!this.system && this.waits.length === 0 && this.burns.length === 0) {
        this.finished = true;
        return { throttle: 0 };
      }
      return this.inFlight(s);
    }
    /* A plan with no orbit after its launch cuts the engines once the craft is clear. */
    if (
      !this.orbit &&
      !this.ended &&
      s.t - (this.reached.get(this.launch.id) ?? Number.POSITIVE_INFINITY) >=
        this.hand.throttleDelay
    ) {
      this.ended = true;
      this.underWay(s.t, "Engines cut at the end of the plan");
    }
    /*
     * On the way down with nothing powered left to fly, a player stages on to
     * the parachutes. Firing the stage arms them, and each opens when the air
     * and the height reach its own settings.
     */
    const spent =
      this.ended ||
      (this.launched && s.availableThrust <= 0 && !s.enginesAhead);
    if (
      spent &&
      s.parachutesAhead &&
      s.verticalSpeed < 0 &&
      !heldAlongside(s)
    ) {
      this.fallingAt ??= s.t;
      if (
        s.t - this.fallingAt >= this.hand.stageDelay &&
        s.t - this.lastStaged >= STAGING_COOLDOWN
      ) {
        this.lastStaged = s.t;
        this.note(s.t, "stage", "Stage");
        return { throttle: 0, stage: 1 };
      }
    }
    if (this.ended) {
      const wait = this.waits[this.waitAt];
      if (wait) return this.wait(s, wait);
      return this.coastedDown(s);
    }

    this.groundStage ??= s.stage;
    /* A craft something else has staged, or that has left the ground, is launched. */
    if (
      stagedAlongside(s) ||
      s.stage < this.groundStage ||
      s.status !== "prelaunch"
    )
      this.launched = true;
    /* The craft may not show another's staging yet, so it is given the time a stage of this pilot's own would be. */
    if (stagedAlongside(s) && this.heardStageAt === undefined) {
      this.heardStageAt = s.t;
      this.lastStaged = s.t;
    }
    let stage = 0;
    if (!this.launched && !stageComingAlongside(s)) {
      stage = 1;
      this.launched = true;
      this.lastStaged = s.t;
      this.note(s.t, "stage", "Launch");
    }
    /* Stages on to the next engine once the lit ones are spent, or while the craft is still held on the pad: a stage that releases its launch clamp is fired too, as a player lets go once the engines are up. */
    const stageOn = (): number => {
      /* Engines another lit are given a second to lift the craft before it counts as held, from when this pilot comes to them. */
      const held =
        s.status === "prelaunch" && s.t - (this.heardStageAt ?? 0) > 1;
      if (s.availableThrust > 0) this.dryAt = undefined;
      else this.dryAt ??= s.t;
      if (s.spentAhead === true) this.spentAt ??= s.t;
      else this.spentAt = undefined;
      /*
       * Until a craft has left the ground, or a pilot alongside has staged it,
       * the launch is still being pressed, held back only while that pilot is
       * going to stage. From then on nothing is staged on while it holds a
       * control.
       */
      const underWay = s.status !== "prelaunch" || stagedAlongside(s);
      if (
        stage > 0 ||
        !this.launched ||
        (underWay ? heldAlongside(s) : stageComingAlongside(s)) ||
        s.stage <= 0 ||
        s.t - this.lastStaged < STAGING_COOLDOWN
      )
        return stage;
      const dropSpent =
        this.spentAt !== undefined &&
        s.t - this.spentAt >= this.hand.stageDelay;
      if (
        !dropSpent &&
        (!(s.enginesAhead || (held && s.clampsAhead)) ||
          (s.availableThrust > 0 && !held) ||
          (!held && s.t - (this.dryAt ?? s.t) < this.hand.stageDelay))
      )
        return stage;
      this.dryAt = undefined;
      this.spentAt = undefined;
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
    pitch = Math.min(90, pitch + this.hand.pitchError);
    const climb: PilotCommand["attitude"] = { kind: "heading", heading, pitch };

    if (target === undefined)
      return { throttle: 1, attitude: climb, stage: stageOn() };

    if (!this.cut && s.apoapsis >= target) this.cutDueAt ??= s.t;
    else this.cutDueAt = undefined;
    if (
      !this.cut &&
      this.cutDueAt !== undefined &&
      s.t - this.cutDueAt >= this.hand.throttleDelay
    ) {
      this.cut = true;
      if (!this.cutNoted)
        this.underWay(s.t, "Engines cut at the target apoapsis");
      this.cutNoted = true;
    }
    /* Air still drags the apoapsis down during the coast, so the engines come back on to hold it. */
    if (this.cut && !this.circularising && s.apoapsis < target - 500)
      this.cut = false;
    if (!this.cut) return { throttle: 1, attitude: climb, stage: stageOn() };

    const radius = this.body.radius + s.apoapsis;
    const sma = this.body.radius + (s.apoapsis + s.periapsis) / 2;
    const circular = circularSpeed(this.body.mu, radius) ?? 0;
    const atApoapsis = orbitSpeedAt(this.body.mu, radius, sma) ?? 0;
    const burnTime =
      s.availableThrust > 0
        ? ((circular - atApoapsis) * s.mass) / s.availableThrust
        : Number.POSITIVE_INFINITY;
    if (
      !this.circularising &&
      !this.engineToLight(s) &&
      s.altitude > depth &&
      s.timeToApoapsis !== undefined &&
      s.timeToApoapsis <= burnTime / 2
    ) {
      this.circularising = true;
      this.underWay(s.t, "Circularising");
    }
    return {
      throttle: this.circularising ? 1 : 0,
      /*
       * The burn is held on the horizon along the way the craft is going,
       * the nose a little below it while the craft still climbs: held on
       * prograde, a long burn begun before the apoapsis carries the craft up
       * past it and drives the apoapsis away while the periapsis comes up.
       */
      attitude: this.circularising
        ? horizon(s, this.hand)
        : { kind: "prograde", frame: "orbit" },
      stage: this.circularising || s.altitude > depth ? stageOn() : stage,
    };
  }

  /** Stages on to the next engine once the lit ones are spent, past the game's cooldown and the pilot's own delay. */
  private spentStage(s: PilotState): number {
    if (s.availableThrust > 0) this.dryAt = undefined;
    else this.dryAt ??= s.t;
    if (
      heldAlongside(s) ||
      s.availableThrust > 0 ||
      s.stage <= 0 ||
      !s.enginesAhead ||
      s.t - this.lastStaged < STAGING_COOLDOWN ||
      s.t - (this.dryAt ?? s.t) < this.hand.stageDelay
    )
      return 0;
    this.dryAt = undefined;
    this.lastStaged = s.t;
    this.note(s.t, "stage", "Stage");
    return 1;
  }

  /** True while no engine is lit and a stage the pilot may fire lights one. */
  private engineToLight(s: PilotState): boolean {
    return (
      s.availableThrust <= 0 &&
      s.stage > 0 &&
      s.enginesAhead &&
      !heldAlongside(s)
    );
  }

  /** The throttle that ends a burn with `remaining` m/s still to go gently, easing down over its last second. */
  private eased(s: PilotState, remaining: number): number {
    const accel = s.availableThrust / Math.max(s.mass, 1e-9);
    if (accel <= 0) return 1;
    return Math.max(EASED, Math.min(1, remaining / (accel * EASE)));
  }

  /** True once a cut-off has held for the pilot's own delay, from the first step it held. */
  private cutDue(
    s: PilotState,
    met: boolean,
    since: number | undefined,
  ): [boolean, number | undefined] {
    if (!met) return [false, undefined];
    const at = since ?? s.t;
    return [s.t - at >= this.hand.throttleDelay, at];
  }

  /**
   * The speed at which a burn along the craft's motion or against it leaves it
   * on a path that turns at `apsis` `wanted` metres from the body's centre, or
   * `"conic"` where the orbit's own figures say when to cut. Worked out as the
   * burn starts, from the speed `guess`, and again near its end. The craft's
   * own speed, which cuts the burn, where no path turns there.
   */
  private async speedToAim(
    s: PilotState,
    b: { aim?: BurnAim },
    apsis: Apsis,
    wanted: number,
    guess: number,
    about: TurnAbout,
  ): Promise<number | "conic"> {
    if (b.aim?.energy === "conic") return "conic";
    const speed = length(s.velocity);
    const at = (energy: number) =>
      speedAtEnergy(energy, length(s.position), about.mu);
    const aim = async (from: number, close: boolean) => {
      const energy =
        (await aimAtTurn(s as PathedState, apsis, wanted, from, about)) ??
        energyAt(speed, length(s.position), about.mu);
      b.aim = { energy, close };
      return energy;
    };
    const energy = b.aim?.energy ?? (await aim(guess, false));
    if (energy === "conic") return "conic";
    const goal = at(energy);
    const accel = s.availableThrust / Math.max(s.mass, 1e-9);
    if (b.aim?.close || Math.abs(goal - speed) > accel * EASE) return goal;
    const again = await aim(goal, true);
    return again === "conic" ? "conic" : at(again);
  }

  /** The transfer and whatever the plan does at the target, from a parking orbit about the launch body. */
  /** How the transfer's searches read a candidate coast: the provider's analytic answer, which they opt into. */
  private searchCoast(s: PilotState): CoastReader {
    return this.coastReader(s, true);
  }

  /** How a correction reads a candidate coast: the provider's accurate answer. */
  private flownCoast(s: PilotState): CoastReader {
    return this.coastReader(s, false);
  }

  private coastReader(s: PilotState, analytic: boolean): CoastReader {
    /* The path last read from the same run time to the same end, whose reads the next one's are asked from. */
    let before:
      | { t: number; until: number; path: SteppedPath; from?: SteppedPath }
      | undefined;
    return async (body, from, t, until, stepped) => {
      const start = { t, body, pos: from.pos, vel: from.vel };
      if (stepped) {
        const path = new SteppedPath(start, until, s as PathedState, analytic);
        const read = Object.assign((at: number) => path.at(at), {
          readTo: (to: number) => path.readTo(to),
          integrated: () => path.integrated,
          end: () => path.end,
        });
        if (analytic)
          return Object.assign(read, {
            foresee: (use: (along: (at: number) => State) => unknown) =>
              path.foresee(use),
          });
        /*
         * A correction's coast is mostly read within its first stretch, so an
         * outline would cost it a second round trip. Its tries share a start
         * time and an end, so each is asked from what the one before read.
         * Tries asked together have read nothing yet, so each is asked from
         * what the last try before them all read.
         */
        const same =
          before?.t === t && before.until === until ? before : undefined;
        const last =
          same && same.path.read.length === 0 ? same.from : same?.path;
        before = { t, until, path, from: last };
        return Object.assign(read, {
          foresee: () => path.recall(last ? [...last.read] : []),
        });
      }
      const reader = new PathReader(start, analytic);
      await reader.at(s as PathedState, until);
      return (at) => reader.heldAt(at);
    };
  }

  /* A refusal met in a search ends the flight in the provider's words. */
  private async onward(s: PilotState): Promise<PilotCommand> {
    try {
      return await this.onwardFlown(s);
    } catch (e) {
      return this.pathFailed(e);
    }
  }

  private async onwardFlown(s: PilotState): Promise<PilotCommand> {
    const system = this.system as SolarSystem;
    /* The transfer is searched for on the provider's analytic answer, asked for by name. */
    const search = system.forSearch();
    const target = this.target as string;
    const transfer = this.transfer as PlanStep;
    const prograde = { kind: "prograde", frame: "orbit" } as const;
    const retrograde = { kind: "retrograde", frame: "orbit" } as const;
    const mu =
      s.body === this.body.name
        ? this.body.mu
        : (system.body(s.body)?.mu ?? this.body.mu);
    const radius =
      s.body === this.body.name
        ? this.body.radius
        : (system.body(s.body)?.radius ?? 0);
    const r = length(s.position);
    const speed = length(s.velocity);
    const burnTime = (dv: number) =>
      s.availableThrust > 0 ? (dv * s.mass) / s.availableThrust : 0;

    const about = { mu, soi: system.body(s.body)?.soi };
    const returnDepth = (this.body.atmosphere?.depth ?? 0) * ENTRY_DEPTH;

    const b = this.beyond;
    /* A craft with no engine left to light can do no more of the plan. */
    if (s.availableThrust <= 0 && !s.enginesAhead && b.kind !== "planning") {
      const burning =
        b.kind === "burning" ||
        b.kind === "capturing" ||
        b.kind === "deorbiting" ||
        b.kind === "descending";
      if (burning) {
        this.halt(s.t, "Out of propellant");
        this.finished = true;
        return { throttle: 0 };
      }
    }
    if (b.kind === "planning") {
      /* A spent stage is dropped first, so the burn is reckoned with the engine that will fly it. */
      if (s.availableThrust <= 0 && s.enginesAhead)
        return { throttle: 0, stage: this.spentStage(s) };
      const goal = system.body(target);
      const around = search.stateAbout(target, s.t);
      if (!goal || !around || s.availableThrust <= 0) {
        this.halt(
          s.t,
          `No engine left for the transfer to ${target}`,
          transfer.id,
        );
        this.finished = true;
        return { throttle: 0 };
      }
      /* A first reckoning of the burn's length, from a Hohmann transfer between the two circles. */
      const far = length(around.pos);
      const guess =
        Math.sqrt((2 * mu * far) / (r * (r + far))) - Math.sqrt(mu / r);
      const plan = await planTransfer(
        search,
        s.body,
        { pos: s.position, vel: s.velocity },
        s.t,
        target,
        qty(transfer, TRANSFER, "arrivalPeriapsis", "m") ??
          defaultQuantity(TRANSFER, "arrivalPeriapsis", "m"),
        s.t + SETUP + burnTime(guess) / 2,
        this.searchCoast(s),
        this.passesFarSide ? returnDepth : undefined,
        { system, coast: this.flownCoast(s) },
      );
      if (!plan) {
        this.halt(s.t, `No transfer to ${target} found`, transfer.id);
        this.finished = true;
        return { throttle: 0 };
      }
      const start = plan.at - burnTime(plan.dv) / 2;
      this.transferBurn = {
        step: transfer.id,
        t: plan.at,
        prograde: plan.prograde,
        normal: plan.normal,
        radial: plan.radial,
      };
      this.beyond = { kind: "waiting", plan, start };
      return this.onward(s);
    }
    if (b.kind === "waiting") {
      if (s.t < b.start)
        return awaitBurn(s.t, b.start, {
          kind: "direction",
          direction: normalize(b.plan.burn),
        });
      this.underWay(s.t, `Transfer burn to ${target}`);
      this.beyond = { kind: "burning", plan: b.plan };
      return this.onward(s);
    }
    if (b.kind === "burning") {
      const direction = normalize(b.plan.burn);
      b.from ??= { pos: s.position, vel: s.velocity, t: s.t, mu };
      const coasted = await this.coastedSince(s, b);
      const given = dot(sub(s.velocity, coasted.vel), direction);
      const [cut, since] = this.cutDue(s, given >= b.plan.dv, b.cutDueAt);
      b.cutDueAt = since;
      if (cut) {
        this.underWay(s.t, "Engines cut on the transfer");
        this.beyond = { kind: "settling", plan: b.plan, until: s.t + SETTLE };
        return this.onward(s);
      }
      if (since === undefined || b.throttle === undefined)
        b.throttle = this.eased(s, b.plan.dv - given);
      return {
        throttle: b.throttle,
        attitude: { kind: "direction", direction },
        stage: this.spentStage(s),
      };
    }
    const wanted =
      qty(transfer, TRANSFER, "arrivalPeriapsis", "m") ??
      defaultQuantity(TRANSFER, "arrivalPeriapsis", "m");
    const lookAhead = (plan: TransferPlan) => 2 * (plan.arrivalAt - plan.at);
    if (b.kind === "settling") {
      if (s.t < b.until) return { throttle: 0, holdFor: b.until - s.t };
      /* A stage that ran dry as the last burn ended leaves nothing lit to correct the path with. */
      if (this.engineToLight(s))
        return { throttle: 0, stage: this.spentStage(s) };
      const here = { pos: s.position, vel: s.velocity };
      /*
       * A path that meets the target out of its plane, as one from a parking
       * orbit tilted by the heading the craft was launched on does, is turned
       * into the plane first, with a burn across the orbit as well as along
       * it. A burn along the path alone cannot bring its periapsis down to the
       * one wanted.
       */
      const off = this.planeCorrected
        ? undefined
        : await arrivalMisses(
            system,
            s.body,
            here,
            s.t,
            target,
            wanted,
            lookAhead(b.plan),
            this.flownCoast(s),
            this.passesFarSide,
          );
      /*
       * The burn across the orbit is made halfway to the target: right after
       * the transfer burn it would have to turn a path whose far end it barely
       * moves, and cost several times as much.
       */
      const halfway = b.plan.at + (b.plan.arrivalAt - b.plan.at) / 2;
      const outOfPlane =
        off !== undefined &&
        Math.abs(off.out) > OUT_OF_PLANE &&
        s.availableThrust > 0;
      if (outOfPlane && s.t < halfway) {
        this.beyond = { kind: "settling", plan: b.plan, until: halfway };
        return this.onward(s);
      }
      this.planeCorrected = true;
      if (outOfPlane) {
        const burn = await planPlaneCorrection(
          system,
          s.body,
          here,
          s.t,
          target,
          wanted,
          lookAhead(b.plan),
          this.flownCoast(s),
          this.passesFarSide,
        );
        if (burn) {
          const along = normalize(s.velocity);
          const across = normalize(cross(s.position, s.velocity));
          const vector = add(
            scale(along, burn.along),
            scale(across, burn.normal),
          );
          const size = length(vector);
          this.underWay(s.t, `Plane correction burn to ${target}`);
          this.beyond = {
            kind: "aligning",
            plan: b.plan,
            direction: scale(vector, 1 / size),
            size,
            start: s.t + TURN,
            throttle: correctionThrottle(s, size),
          };
          return this.onward(s);
        }
      }
      /*
       * The aim is the periapsis the step asks for. Corrections are flown
       * until the next one is no smaller than the last, which is as close as
       * this craft can bring it. A burn throttled to last CORRECTION_LENGTH is
       * cut a physics step late at best, and later by the pilot's own delay,
       * so that is the share of its size it can be wrong by. The throttle is
       * set by the burn's size, so a smaller burn is cut closer, and the next
       * correction takes out what the last one left.
       */
      const precision =
        (PHYSICS_STEP + this.hand.throttleDelay) / CORRECTION_LENGTH;
      const both =
        s.availableThrust > 0 && this.passesFarSide
          ? await planReturn(
              system,
              s.body,
              here,
              s.t,
              target,
              wanted,
              returnDepth,
              lookAhead(b.plan),
              this.flownCoast(s),
            )
          : undefined;
      const bothSize = both && length(both.burn);
      const found =
        bothSize !== undefined
          ? {
              missPerDv: both?.missPerDv ?? 0,
              miss: both?.miss ?? 0,
              dv: bothSize,
              resolution: precision * bothSize,
            }
          : s.availableThrust > 0
            ? await planCorrection(
                system,
                s.body,
                here,
                s.t,
                target,
                wanted,
                lookAhead(b.plan),
                this.flownCoast(s),
                precision,
                this.passesFarSide,
              )
            : undefined;
      const dv = found?.dv;
      if (
        found !== undefined &&
        this.lastCorrection !== undefined &&
        Math.abs(found.dv) >= this.lastCorrection
      )
        this.declinedCorrection = {
          dv: Math.abs(found.dv),
          missPerDv: found.missPerDv,
          miss: found.miss,
          resolution: found.resolution,
        };
      if (
        dv === undefined ||
        bothSize === 0 ||
        this.declinedCorrection !== undefined
      ) {
        this.beyond = { kind: "coasting", plan: b.plan };
        return this.onward(s);
      }
      this.lastCorrection = Math.abs(dv);
      this.underWay(s.t, `Correction burn to ${target}`);
      this.beyond = {
        kind: "aligning",
        plan: b.plan,
        direction: both
          ? normalize(both.burn)
          : scale(normalize(s.velocity), Math.sign(dv)),
        size: Math.abs(dv),
        start: s.t + TURN,
        throttle: correctionThrottle(s, Math.abs(dv)),
      };
      return this.onward(s);
    }
    if (b.kind === "aligning") {
      const attitude = { kind: "direction", direction: b.direction } as const;
      if (s.t < b.start)
        return {
          throttle: 0,
          attitude,
          holdFor: b.start - s.t,
        };
      b.from ??= { pos: s.position, vel: s.velocity, t: s.t, mu };
      /* What the burn has given is the craft's velocity against the one it would have coasted to, along the burn. */
      const coasted = await this.coastedSince(s, b);
      const given = dot(sub(s.velocity, coasted.vel), b.direction);
      const [cut, since] = this.cutDue(s, given >= b.size, b.cutDueAt);
      b.cutDueAt = since;
      if (!cut && this.engineToLight(s)) {
        b.throttle = undefined;
        return { throttle: 0, attitude, stage: this.spentStage(s) };
      }
      if (cut || s.availableThrust <= 0) {
        this.beyond = { kind: "settling", plan: b.plan, until: s.t + SETTLE };
        return this.onward(s);
      }
      b.throttle ??= correctionThrottle(s, b.size - given);
      if (since === undefined)
        b.throttle = Math.min(b.throttle, this.eased(s, b.size - given));
      return { throttle: b.throttle, attitude };
    }
    if (b.kind === "coasting") {
      if (s.body === target) {
        this.reached.set(transfer.id, s.t);
        this.beyond = { kind: "arrived" };
        return this.onward(s);
      }
      /* Past the arrival with no encounter, by a quarter of the transfer's own length, the target has been missed. */
      const late = b.plan.arrivalAt + (b.plan.arrivalAt - b.plan.at) / 4;
      if (s.t >= late) {
        this.halt(s.t, `No encounter with ${target}`, transfer.id);
        this.finished = true;
        return { throttle: 0 };
      }
      return { throttle: 0, holdFor: late - s.t };
    }
    if (b.kind === "arrived") {
      if (this.landBack) {
        this.beyond = { kind: "passing" };
        return this.onward(s);
      }
      const { approach } = s as PathedState;
      /* With no periapsis to go by, the craft coasts to the end of the provider's path. */
      if (approach === "unknown") return { throttle: 0, holdFor: FOLLOW_LIMIT };
      const toPeriapsis = approach ? approach.t - s.t : s.timeToPeriapsis;
      if (!this.capture && !this.land) {
        /* With nothing more to do at the target, the run ends as the craft passes its periapsis. */
        if (toPeriapsis !== undefined && toPeriapsis > 1e-3)
          return { throttle: 0, holdFor: toPeriapsis };
        this.finished = true;
        return { throttle: 0 };
      }
      const closest = approach
        ? s.bodyRadius + approach.periapsis
        : periapsisRadius({ pos: s.position, vel: s.velocity }, mu);
      const energy = (speed * speed) / 2 - mu / r;
      const atPeriapsis = approach
        ? approach.speed
        : Math.sqrt(2 * energy + (2 * mu) / closest);
      const dv = atPeriapsis - Math.sqrt(mu / closest);
      const start = s.t + (toPeriapsis ?? 0) - burnTime(dv) / 2;
      this.beyond = { kind: "capturing", start, burning: false };
      return this.onward(s);
    }
    if (b.kind === "capturing") {
      if (s.t < b.start && !b.burning)
        return awaitBurn(s.t, b.start, retrograde);
      if (!b.burning) this.underWay(s.t, `Capture burn at ${target}`);
      b.burning = true;
      /* The burn circularises: it ends once the craft is no faster than a circle at its height needs. */
      const circular = Math.sqrt(mu / r);
      const closed = Number.isFinite(s.apoapsis);
      const [cut, since] = this.cutDue(
        s,
        closed && speed <= circular,
        b.cutDueAt,
      );
      b.cutDueAt = since;
      if (cut) {
        this.underWay(s.t, `Engines cut in orbit of ${target}`);
        const wanted = qty(this.capture, ORBIT, "periapsis", "m");
        if (
          wanted !== undefined &&
          s.availableThrust > 0 &&
          s.periapsis < wanted * 0.95
        ) {
          this.beyond = {
            kind: "reshaping",
            outward: wanted > s.altitude,
            phase: "first",
          };
          return this.onward(s);
        }
        if (this.capture) this.reached.set(this.capture.id, s.t);
        this.beyond = { kind: "orbiting" };
        return this.onward(s);
      }
      if (since === undefined || b.throttle === undefined)
        b.throttle = this.eased(s, speed - circular);
      return {
        throttle: b.throttle,
        attitude: retrograde,
        stage: this.spentStage(s),
      };
    }
    if (b.kind === "reshaping") {
      /*
       * The capture step's orbit is reached the way a player flies it: a burn
       * where the craft is that puts the far side of the orbit at the step's
       * height, a coast to there, and a burn that rounds the orbit off at it.
       * The provider flies both burns, as every burn in the plan.
       */
      const wanted = qty(this.capture, ORBIT, "periapsis", "m") ?? 0;
      const far = radius + wanted;
      const along = b.outward ? prograde : retrograde;
      const circular = Math.sqrt(mu / r);
      if (b.phase === "first") {
        const needed = Math.sqrt(Math.max(0, mu * (2 / r - 2 / (r + far))));
        const goal = await this.speedToAim(
          s,
          b,
          b.outward ? "apoapsis" : "periapsis",
          far,
          needed,
          about,
        );
        const reaching =
          goal === "conic"
            ? b.outward
              ? s.apoapsis >= wanted
              : s.periapsis <= wanted
            : b.outward
              ? speed >= goal
              : speed <= goal;
        const [cut, since] = this.cutDue(s, reaching, b.cutDueAt);
        b.cutDueAt = since;
        if (cut || s.availableThrust <= 0) {
          this.beyond = {
            kind: "reshaping",
            outward: b.outward,
            phase: "coast",
          };
          return this.onward(s);
        }
        if (since === undefined || b.throttle === undefined)
          b.throttle = this.eased(
            s,
            Math.abs((goal === "conic" ? needed : goal) - speed),
          );
        return {
          throttle: b.throttle,
          attitude: along,
          stage: this.spentStage(s),
        };
      }
      if (b.phase === "coast") {
        b.turn ??= await nextTurn(
          s as PathedState,
          b.outward ? "apoapsis" : "periapsis",
          about,
        );
        const { turn } = b;
        /* With no far side to go by, the craft coasts to the end of the provider's path. */
        if (!turn) return { throttle: 0, holdFor: FOLLOW_LIMIT };
        const rounding =
          turn === "conic"
            ? Math.abs(Math.sqrt(mu / far) - speed * (r / far))
            : Math.abs(Math.sqrt(mu / turn.radius) - turn.speed);
        const until =
          turn === "conic"
            ? ((b.outward ? s.timeToApoapsis : s.timeToPeriapsis) ?? 0)
            : turn.t - s.t;
        const lead = burnTime(rounding) / 2;
        if (until > lead + 1e-3)
          return awaitBurn(s.t, s.t + until - lead, along);
        this.underWay(s.t, `Orbit burn at ${target}`);
        this.beyond = {
          kind: "reshaping",
          outward: b.outward,
          phase: "second",
        };
        return this.onward(s);
      }
      const rounded = b.outward ? speed >= circular : speed <= circular;
      const [cut, since] = this.cutDue(s, rounded, b.cutDueAt);
      b.cutDueAt = since;
      if (cut || s.availableThrust <= 0) {
        this.underWay(s.t, `Engines cut in orbit of ${target}`);
        if (this.capture && s.periapsis >= wanted * 0.95)
          this.reached.set(this.capture.id, s.t);
        this.beyond = { kind: "orbiting" };
        return this.onward(s);
      }
      if (since === undefined || b.throttle === undefined)
        b.throttle = this.eased(s, Math.abs(circular - speed));
      return {
        throttle: b.throttle,
        attitude: along,
        stage: this.spentStage(s),
      };
    }
    if (b.kind === "orbiting") {
      this.waits.push(...this.waitsInOrbit.splice(0));
      if (this.waits[this.waitAt]) return this.inFlight(s);
      if (!this.land) {
        this.finished = true;
        return { throttle: 0 };
      }
      this.underWay(s.t, `Deorbit burn at ${target}`);
      this.beyond = { kind: "deorbiting" };
      return this.onward(s);
    }
    if (b.kind === "passing") {
      /* Nothing is flown at the target: the craft coasts through its sphere and out. */
      if (s.body === target) return { throttle: 0, holdFor: FOLLOW_LIMIT };
      if (s.body !== this.body.name) {
        this.halt(
          s.t,
          `The pass of ${target} does not come back to ${this.body.name}`,
          this.landBack?.id,
        );
        this.finished = true;
        return { throttle: 0 };
      }
      this.beyond = { kind: "returning", start: s.t + TURN, burning: false };
      return this.onward(s);
    }
    if (b.kind === "returning") {
      /*
       * Back about the body it left, or in orbit of it, the craft needs its periapsis in the air.
       * A pass that already leaves it there needs no burn. One that does not
       * is trimmed as soon as the craft has turned, far out where it costs
       * least.
       */
      if (s.body === target) {
        this.beyond = { kind: "passing" };
        return this.onward(s);
      }
      const entry = (this.body.atmosphere?.depth ?? 0) * ENTRY_DEPTH;
      const slowing = () =>
        retrogradeFor(s.position, s.velocity, mu, radius + entry);
      b.low ??= (await nextTurn(s as PathedState, "periapsis", about)) ?? null;
      const goal =
        b.low === "conic"
          ? "conic"
          : b.burning
            ? await this.speedToAim(
                s,
                b,
                "periapsis",
                radius + entry,
                speed - slowing(),
                about,
              )
            : undefined;
      const low =
        goal === "conic"
          ? s.periapsis <= entry
          : goal === undefined
            ? typeof b.low === "object" &&
              b.low !== null &&
              b.low.radius <= radius + entry + HIGH_ENOUGH
            : speed <= goal;
      const [cut, since] = this.cutDue(s, low, b.cutDueAt);
      b.cutDueAt = since;
      if (cut) {
        if (b.burning) {
          this.landingBurnEndedAt = s.t;
          this.underWay(s.t, "Engines cut on the return");
        }
        this.beyond = { kind: "entering" };
        return this.onward(s);
      }
      if (s.availableThrust <= 0 && !s.enginesAhead) {
        this.halt(
          s.t,
          `Out of propellant before the return reaches ${this.body.name}'s air`,
          this.landBack?.id,
        );
        this.finished = true;
        return { throttle: 0 };
      }
      if (s.t < b.start && !b.burning)
        return { throttle: 0, attitude: retrograde, holdFor: b.start - s.t };
      if (!b.burning)
        this.underWay(
          s.t,
          this.transfer
            ? `Return burn to ${this.body.name}`
            : `Deorbit burn at ${this.body.name}`,
        );
      b.burning = true;
      if (since === undefined || b.throttle === undefined)
        b.throttle = this.eased(
          s,
          typeof goal === "number" ? speed - goal : slowing(),
        );
      return {
        throttle: b.throttle,
        attitude: retrograde,
        stage: this.spentStage(s),
      };
    }
    if (b.kind === "entering") {
      if (s.body === target) {
        this.beyond = { kind: "passing" };
        return this.onward(s);
      }
      const depth = this.body.atmosphere?.depth ?? 0;
      const attitude = { kind: "retrograde", frame: "surface" } as const;
      const cooled = s.t - this.lastStaged >= STAGING_COOLDOWN;
      const chuteNext = (s as LandingState).parachutesNext === true;
      if (s.altitude > depth) {
        /* The craft cannot reach the air sooner than its fastest fall over the height left. */
        const fastest = Math.sqrt(
          speed * speed + 2 * mu * (1 / (radius + depth) - 1 / r),
        );
        const least = (s.altitude - depth) / Math.max(fastest, 1);
        if (least > ENTRY_LEAD)
          return { throttle: 0, holdFor: least - ENTRY_LEAD };
        /* Close to the air, everything under the parachute stage is dropped. */
        if (s.parachutesAhead && !chuteNext && s.stage > 0 && cooled) {
          this.lastStaged = s.t;
          this.note(s.t, "stage", "Stage");
          return { throttle: 0, attitude, stage: 1 };
        }
        return { throttle: 0, attitude, holdFor: Math.max(least, 1) };
      }
      /* In the air nothing is held: the craft falls the way its shape takes it, as it does with nobody steering. */
      const safe = s.verticalSpeed < 0 && s.surfaceSpeed < PARACHUTE_SAFE;
      if (s.parachutesAhead && s.stage > 0 && cooled && (!chuteNext || safe)) {
        this.lastStaged = s.t;
        this.note(s.t, "stage", "Stage");
        return { throttle: 0, stage: 1 };
      }
      return { throttle: 0 };
    }
    if (b.kind === "deorbiting") {
      /* The periapsis is put a quarter of the body's radius under the ground, steep enough to come down near where the burn ends. */
      const under = -radius / 4;
      const goal = await this.speedToAim(
        s,
        b,
        "periapsis",
        radius + under,
        speed - retrogradeFor(s.position, s.velocity, mu, radius + under),
        about,
      );
      const [cut, since] = this.cutDue(
        s,
        goal === "conic" ? s.periapsis <= under : speed <= goal,
        b.cutDueAt,
      );
      b.cutDueAt = since;
      if (cut) {
        this.beyond = { kind: "descending" };
        return this.onward(s);
      }
      return {
        throttle: 1,
        attitude: retrograde,
        stage: this.spentStage(s),
      };
    }
    /*
     * The descent a player flies by hand: coast until the craft can only just
     * stop above the ground at full thrust, burn against its motion over the
     * ground, then come down the last of the way slowly and upright.
     */
    const land = this.land as PlanStep;
    const g = mu / (r * r);
    const accel = s.availableThrust / Math.max(s.mass, 1e-9);
    const up = dot(s.position, s.velocity) / r;
    if (
      s.altitude < 3 &&
      s.surfaceSpeed < TOUCHDOWN &&
      !this.reached.has(land.id)
    )
      this.reached.set(land.id, s.t);
    if (accel <= g) {
      const stage = this.spentStage(s);
      return {
        throttle: 1,
        attitude: { kind: "retrograde", frame: "surface" },
        stage,
      };
    }
    /* The burn is aimed to end where the slow last stretch begins, and lit a second before it must be, since a burn lit late cannot be made up. */
    const descent: SuicideBurnInputs = {
      heightFromTerrain: s.altitude - FINAL_STRETCH,
      altitudeAsl: s.altitude,
      verticalSpeed: s.verticalSpeed,
      surfaceSpeed: s.surfaceSpeed,
      mu,
      bodyRadius: radius,
      availableThrust: s.availableThrust,
      totalMass: s.mass,
      exhaustVelocity: s.exhaustVelocity,
      burnoutMass: s.burnoutMass,
      ...(s.rotationPeriod === undefined
        ? {}
        : {
            rotation: groundRotationOf(
              s.rotationPeriod,
              s.position,
              s.surfaceVelocity,
            ),
          }),
    };
    const fall = await this.fallFrom(s, descent);
    const lightIn = solveSuicideBurn({ ...descent, fall }).suicideBurnCountdown;
    const low = s.altitude < FINAL_STRETCH;
    const sinkRate = Math.max(1.5, s.altitude / 20);
    const throttle = low
      ? Math.max(0, Math.min(1, (g + (-sinkRate - up)) / accel))
      : lightIn !== null && lightIn <= 1
        ? 1
        : 0;
    /* The craft rides the provider's path down until the burn is near. */
    const holdFor =
      fall && throttle === 0
        ? Math.max(0, (lightIn ?? fallLeft(fall) / 2) - LIGHT_LEAD)
        : 0;
    if (throttle > 0 && !this.descentNoted) {
      this.underWay(s.t, `Landing burn at ${target}`);
      this.descentNoted = true;
    }
    return {
      throttle,
      attitude:
        s.surfaceSpeed > 3 && !(low && Math.abs(up) > s.surfaceSpeed * 0.9)
          ? { kind: "retrograde", frame: "surface" }
          : { kind: "heading", heading: 90, pitch: 90 },
      stage: this.spentStage(s),
      ...(holdFor > 0 ? { holdFor } : {}),
    };
  }
}

/** The seconds of path left ahead of the craft. */
const fallLeft = ({ path, at }: ProvidedFall): number =>
  (path.states.at(-1)?.t ?? at) - at;

/**
 * Core's own pilot: it follows the Flight Plan's launch step and, when the
 * next step is an orbit of the launch body, that too, the way a player flying
 * by hand would. Given the system's bodies, it flies on from that orbit to a
 * transfer to a body that orbits the launch body, and then an orbit of that
 * body and a landing on it where the plan has them next. A transfer followed
 * by a landing on the launch body is flown as a flyby: aimed so the pass sends
 * the craft back into the launch body's air, coasted through the other body's
 * sphere with no burn there, and landed under its parachutes. A landing on the
 * body the craft orbits begins with a burn out of that orbit. It commands
 * nothing the plan does not record.
 */
export function planPilot(
  body: PredictionBody,
  system?: PredictionSystem,
  rules: readonly WaitEndRule[] = [],
): Pilot {
  const bodies = system?.bodies.some((b) => b.name === body.name)
    ? new SolarSystem(body.name, system.bodies, system.ut, system.ephemeris)
    : undefined;
  return {
    id: "plan",
    flownByHand: true,
    begin: (steps, hand, flying) =>
      !flying && steps[0]?.kind === TAKE_OFF.id
        ? takeoffPilot(steps[0], hand ?? STEADY)
        : new PlanRun(steps, body, hand ?? STEADY, bodies, flying, rules),
  };
}

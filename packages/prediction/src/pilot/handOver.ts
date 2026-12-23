import { SolarSystem } from "../conic";
import { deepCopy } from "../copy";
import type { NavballSpeed } from "../navball";
import type {
  HandSlack,
  Pilot,
  PilotCommand,
  PilotLink,
  PilotRun,
  PilotState,
} from "../providers";
import {
  type BurnStart,
  type DeclinedCorrection,
  declinedCorrectionOf,
  type PilotEvent,
  type PlanStep,
  type ReportsBurnStarts,
  type TransferBurn,
  transferBurnOf,
} from "../types";
import type { WatchingCommand } from "./actionGroupSteps";
import { withFields } from "./figures";
import type { HearsTouchdown } from "./planPilot";
import { awaiting, runsWithin } from "./stepChain";

/** The state the plan's own pilot is asked with: the controls a pilot flying alongside it held at its last answer, which the plan's pilot leaves to it. */
export type AlongsideState = PilotState & {
  alongsideHolds?: readonly ("throttle" | "attitude")[];
  /** What holds them, such as the script's file, when the pilot alongside reports it. */
  alongsideSource?: string;
  /** True while that pilot is going to stage. */
  alongsideWillStage?: true;
  /** True once that pilot has staged the craft. */
  alongsideStaged?: true;
  /** True once that pilot says nobody is to fly the craft. */
  alongsideAbandoned?: true;
};

/**
 * True while a pilot flying alongside holds the throttle or the steering.
 * Core's pilot then flies only the control that pilot does not hold, and once
 * that pilot has staged or the craft is off the ground it fires no stage.
 */
export const heldAlongside = (state: PilotState): boolean =>
  (state as AlongsideState).alongsideHolds !== undefined;

/** True while a pilot flying alongside is going to stage, so the first stage on the ground is left to it. */
export const stageComingAlongside = (state: PilotState): boolean =>
  (state as AlongsideState).alongsideWillStage === true;

/** True once a pilot flying alongside has staged the craft, which has then made its launch even where it has yet to leave the ground. */
export const stagedAlongside = (state: PilotState): boolean =>
  (state as AlongsideState).alongsideStaged === true;

/** True once a pilot flying alongside says nobody is to fly the craft. */
export const abandonedAlongside = (state: PilotState): boolean =>
  (state as AlongsideState).alongsideAbandoned === true;

/** A command of core's that leaves a step unflown because a pilot alongside holds a control. */
export type StandingOff = PilotCommand & { standsOff?: true };

/** A command that says whether a script holds its attitude. One that does not say is held by a script unless its pilot is {@link Pilot.flownByHand}. */
export type ScriptSteered = PilotCommand & {
  steeredByScript?: boolean;
  /** True where the attitude is SAS in Stability Assist, which a coast holds against the game's scene and not the horizon. */
  steady?: boolean;
  /** As `LiveHold.navball` has it. */
  navball?: NavballSpeed;
};

/** The command of a pilot that stands off: nothing asked of the craft. */
export const STAND_OFF: StandingOff = { throttle: 0, standsOff: true };

/* The controls a command from a pilot flying alongside keeps for itself. */
const holdsOf = (lead: PilotCommand): ("throttle" | "attitude")[] => {
  const leaves = new Set(lead.leaves ?? []);
  return (["throttle", "attitude"] as const).filter((c) => !leaves.has(c));
};

/** A stretch of the plan flown by one pilot: the lead's steps, or a run of core's own. */
type Segment =
  | { kind: "lead"; ids: readonly string[] }
  | { kind: "core"; ids: readonly string[]; run: PilotRun };

/** One command from two pilots flying together: the lead flies every control it does not leave to `core`. */
function merged(lead: PilotCommand, core: PilotCommand): PilotCommand {
  const leaves = new Set(lead.leaves ?? []);
  const throttle = leaves.has("throttle") ? core.throttle : lead.throttle;
  const attitude = leaves.has("attitude") ? core.attitude : lead.attitude;
  const stage = (lead.stage ?? 0) + (core.stage ?? 0);
  const groups = [...(lead.actionGroups ?? []), ...(core.actionGroups ?? [])];
  const both = <
    K extends "switches" | "ownSwitches" | "groups" | "partActions" | "unknown",
  >(
    key: K,
  ) => {
    const all = [...(lead[key] ?? []), ...(core[key] ?? [])];
    return all.length > 0 ? { [key]: all } : {};
  };
  const holdFor =
    lead.holdFor !== undefined && core.holdFor !== undefined
      ? Math.min(lead.holdFor, core.holdFor)
      : undefined;
  return {
    throttle,
    ...(attitude ? { attitude } : {}),
    ...(!leaves.has("attitude") && (lead as ScriptSteered).steeredByScript
      ? { steeredByScript: true }
      : {}),
    ...(!leaves.has("attitude") && lead.steeringSet !== undefined
      ? { steeringSet: lead.steeringSet }
      : {}),
    ...(stage > 0 ? { stage } : {}),
    ...(groups.length > 0 ? { actionGroups: [...new Set(groups)] } : {}),
    ...both("switches"),
    ...both("ownSwitches"),
    ...both("groups"),
    ...both("partActions"),
    ...both("unknown"),
    ...(lead.parachutes || core.parachutes ? { parachutes: true } : {}),
    ...(holdFor !== undefined ? { holdFor } : {}),
    ...((lead as WatchingCommand).watching || (core as WatchingCommand).watching
      ? { watching: true }
      : {}),
    ...(lead.ahead !== undefined ? { ahead: lead.ahead } : {}),
  };
}

/** A run that can say nothing is left of the plan to fly but what a script alongside it may do: every step is done, or the plan is stalled on the script's. */
export interface LeftToScript {
  readonly leftToScript: boolean;
  /** True where the plan is stalled on the script's and no script is going to stage, so a craft at rest on the ground stays there. */
  readonly stuck: boolean;
  /** The step still to be met while a script that may yet go on holds the plan at it, or keeps from the plan's pilot a control that step needs. */
  readonly heldOnScript: string | undefined;
}

class Scheduled implements PilotRun, LeftToScript, HearsTouchdown {
  private readonly segments: Segment[] = [];
  private at = 0;
  /* Whether core's last answer left its step unflown for what the pilot alongside holds. */
  private stoodOff = false;
  /* Set by the first stage the pilot alongside commands, in whichever stretch it does. */
  private leadStaged = false;
  /* Whether the pilot alongside said at its last answer that it is going to stage. */
  private leadWillStage = false;
  review?: PilotRun["review"];

  constructor(
    private lead: PilotRun,
    private readonly alongside: boolean,
    private readonly byScript: boolean,
    second: Pilot,
    plan: readonly PlanStep[],
    hand: HandSlack | undefined,
    flying: boolean,
  ) {
    /*
     * The plan is cut into stretches at each change of who covers a step.
     * Each of core's stretches is begun at once, so the steps it covers are
     * known from the start, and is asked nothing until it is reached. One
     * that comes after another pilot's steps begins as from flight, because
     * the craft it takes is already off the pad, unless that pilot flies
     * alongside and nothing before it flew the craft.
     */
    for (const [i, s] of plan.entries()) {
      const isLead = lead.covers.has(s.id);
      const last = this.segments.at(-1);
      if (isLead) {
        if (last?.kind === "lead") (last.ids as string[]).push(s.id);
        else this.segments.push({ kind: "lead", ids: [s.id] });
        continue;
      }
      const rest = plan.slice(i);
      const upTo = rest.findIndex((x) => lead.covers.has(x.id));
      if (last?.kind === "core") continue;
      const steps = upTo < 0 ? rest : rest.slice(0, upTo);
      /* Steps a pilot flying alongside covers do not take the craft off the pad by themselves. */
      const offPad = alongside
        ? plan.slice(0, i).some((x) => !lead.covers.has(x.id))
        : i > 0;
      this.segments.push({
        kind: "core",
        ids: steps.map((x) => x.id),
        run: second.begin(steps, hand, flying || offPad),
      });
    }
    if (lead.review) this.review = () => lead.review?.() ?? Promise.reject();
  }

  private done(segment: Segment): boolean {
    if (segment.kind === "core") {
      if (segment.run.error !== undefined) return true;
      /* With the other pilot's steps still to come, one waiting on a reading holds them back. */
      if (
        segment.run.finished &&
        !(segment !== this.segments.at(-1) && awaiting(segment.run))
      )
        return true;
      /* A stretch of core's that hands the craft on to the other pilot ends with its own last step: following an orbit on after it is for the end of the plan. */
      return (
        segment !== this.segments.at(-1) &&
        segment.ids.every((id) => segment.run.reached.has(id))
      );
    }
    return (
      this.lead.error !== undefined ||
      this.lead.finished ||
      segment.ids.every((id) => this.lead.reached.has(id))
    );
  }

  private get cores(): PilotRun[] {
    return this.segments.flatMap((s) => (s.kind === "core" ? [s.run] : []));
  }

  /* Every run that may want to hear how the flight ended, through whatever each is wrapped in. */
  private get hearing(): Partial<HearsTouchdown>[] {
    return [this.lead, ...this.cores].flatMap(
      (r) => runsWithin(r) as Partial<HearsTouchdown>[],
    );
  }

  get landingBurnEndedAt(): number | undefined {
    return this.hearing.find((r) => r.landingBurnEndedAt !== undefined)
      ?.landingBurnEndedAt;
  }

  touchedDown(
    t: number,
    speed: number,
    limit: number | undefined,
  ): string | undefined {
    for (const run of this.hearing) {
      const landed = run.touchedDown?.(t, speed, limit);
      if (landed !== undefined) return landed;
    }
    return undefined;
  }

  get reached(): ReadonlyMap<string, number> {
    return new Map([
      ...this.lead.reached,
      ...this.cores.flatMap((r) => [...r.reached]),
    ]);
  }

  get burnStarts(): ReadonlyMap<string, BurnStart> {
    return new Map(
      [this.lead, ...this.cores].flatMap((r) => [
        ...((r as ReportsBurnStarts).burnStarts ?? []),
      ]),
    );
  }

  get covers(): ReadonlySet<string> {
    return new Set([
      ...this.lead.covers,
      ...this.cores.flatMap((r) => [...r.covers]),
    ]);
  }

  get events(): readonly PilotEvent[] {
    return [...this.lead.events, ...this.cores.flatMap((r) => r.events)];
  }

  get finished(): boolean {
    const planDone = this.segments.every((s) => this.done(s));
    return planDone && (!this.alongside || this.lead.finished);
  }

  private get scriptRuns(): boolean {
    return (
      this.alongside && !this.lead.finished && this.lead.error === undefined
    );
  }

  /* The stretch with a step still to be met. Core follows an orbit on after the plan's last step, which is no step of the plan's. */
  private get unmet(): Segment | undefined {
    return this.segments.find(
      (s) => !this.done(s) && !s.ids.every((id) => this.reached.has(id)),
    );
  }

  private blockedByScript(segment: Segment): boolean {
    return segment.kind === "lead" || this.stoodOff;
  }

  get leftToScript(): boolean {
    if (!this.scriptRuns) return false;
    const current = this.unmet;
    if (current === undefined) return true;
    return this.blockedByScript(current) && this.lead.stalled === true;
  }

  get heldOnScript(): string | undefined {
    if (!this.scriptRuns || this.lead.stalled === true) return undefined;
    const current = this.unmet;
    if (current === undefined || !this.blockedByScript(current))
      return undefined;
    return current.ids.find((id) => !this.reached.has(id));
  }

  get stuck(): boolean {
    return (
      this.leftToScript && this.lead.stalled === true && !this.leadWillStage
    );
  }

  get cannotFollow(): string | undefined {
    return this.lead.cannotFollow;
  }

  get notPredicted(): string | undefined {
    return this.lead.notPredicted;
  }

  close(): void {
    this.lead.close?.();
  }

  get declinedCorrection(): DeclinedCorrection | undefined {
    return this.cores
      .map((r) => declinedCorrectionOf(r))
      .find((d) => d !== undefined);
  }

  get transferBurn(): TransferBurn | undefined {
    return this.cores
      .map((r) => transferBurnOf(r))
      .find((b) => b !== undefined);
  }

  get error(): string | undefined {
    if (this.lead.error) return this.lead.error;
    const current = this.segments[this.at];
    return current?.kind === "core" ? current.run.error : undefined;
  }

  /* The other pilot's command, with what it says of staging noted and whether a script steers by it. */
  private asked(state: PilotState): PilotCommand | Promise<PilotCommand> {
    const note = (c: PilotCommand) => {
      if ((c.stage ?? 0) > 0) this.leadStaged = true;
      this.leadWillStage = c.willStage === true;
      return this.byScript && c.attitude
        ? ({ ...c, steeredByScript: true } as ScriptSteered)
        : c;
    };
    const command = this.lead.step(state);
    return command instanceof Promise ? command.then(note) : note(command);
  }

  step(state: PilotState): PilotCommand | Promise<PilotCommand> {
    while (
      this.at < this.segments.length - 1 &&
      this.done(this.segments[this.at])
    )
      this.at++;
    const current = this.segments[this.at];
    const leadFlies = !this.lead.finished && this.lead.error === undefined;
    if (current?.kind === "lead" && !this.done(current)) {
      const step = current.ids.find((id) => !this.lead.reached.has(id));
      return this.asked(step ? withFields(state, { step }) : state);
    }
    if (!current || current.kind === "lead" || this.done(current))
      return this.asked(state);
    const run = current.run;
    if (!this.alongside) return run.step(state);
    /* A script that has staged and ended has still staged the craft. */
    if (!leadFlies) {
      const after: AlongsideState = this.leadStaged
        ? withFields(state, { alongsideStaged: true })
        : state;
      return run.step(after);
    }
    /* The pilot alongside is asked first, so core knows what it holds at this look: a script that takes the throttle as core would light flies the node. */
    const withLead = (l: PilotCommand) => {
      const holds = holdsOf(l);
      const asked: AlongsideState =
        holds.length > 0 || l.willStage || l.abandoned || this.leadStaged
          ? withFields(state, {
              ...(holds.length > 0
                ? { alongsideHolds: holds, ...sourceOf(this.lead) }
                : {}),
              ...(l.willStage ? { alongsideWillStage: true as const } : {}),
              ...(this.leadStaged ? { alongsideStaged: true as const } : {}),
              ...(l.abandoned ? { alongsideAbandoned: true as const } : {}),
            })
          : state;
      const core = run.step(asked);
      const join = (c: StandingOff) => {
        this.stoodOff = c.standsOff === true;
        return merged(l, c);
      };
      return core instanceof Promise ? core.then(join) : join(core);
    };
    const lead = this.asked(state);
    return lead instanceof Promise ? lead.then(withLead) : withLead(lead);
  }

  snapshot(): PilotRun {
    const lead = this.lead.snapshot
      ? this.lead.snapshot()
      : deepCopy(this.lead, () => false);
    /* The solar system is shared as the simulation's own save shares it: copied, every body would be copied at every review. */
    const copy = deepCopy(
      this,
      (o) => o === this.lead || o instanceof SolarSystem,
    );
    copy.lead = lead;
    if (copy.review) copy.review = () => lead.review?.() ?? Promise.reject();
    return copy;
  }
}

/** The source named by the latest event of `run` that says it holds a control, as a field to spread. */
function sourceOf(run: PilotRun): { alongsideSource?: string } {
  const events = run.events;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.source !== undefined && e.holds !== undefined && !e.ends)
      return e.holds.length > 0 ? { alongsideSource: e.source } : {};
  }
  return {};
}

/* A run with the events of a pilot that covers none of the plan, which say why its steps have no answer, added to its own. */
function withEvents(run: PilotRun, extra: readonly PilotEvent[]): PilotRun {
  return new Proxy(run, {
    get(target, prop) {
      if (prop === "events") return [...target.events, ...extra];
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * A pilot that flies the plan steps `first` covers, wherever they fall in the
 * plan, and leaves the rest to `second`, which flies each stretch between
 * them from the craft as `first` hands it over. A plan `first` covers nothing
 * of is flown by `second` alone. When `first` is {@link Pilot.alongside}, it
 * is also asked through `second`'s stretches, from the pad, and flies every
 * control it does not leave to `second`.
 */
export function handOver(first: Pilot, second: Pilot): Pilot {
  return {
    id: `${first.id}+${second.id}`,
    flownByHand: second.flownByHand,
    begin(plan, hand, flying, settings, link?: PilotLink) {
      const lead = first.begin(plan, hand, flying, settings, link);
      if (lead.covers.size === 0) {
        const run = second.begin(plan, hand, flying);
        return lead.events.length === 0 ? run : withEvents(run, lead.events);
      }
      return new Scheduled(
        lead,
        first.alongside === true,
        !first.flownByHand,
        second,
        plan,
        hand,
        !!flying,
      );
    },
  };
}

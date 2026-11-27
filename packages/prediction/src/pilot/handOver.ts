import { deepCopy } from "../copy";
import type {
  HandSlack,
  Pilot,
  PilotCommand,
  PilotLink,
  PilotRun,
  PilotState,
} from "../providers";
import {
  type DeclinedCorrection,
  declinedCorrectionOf,
  type PilotEvent,
  type PlanStep,
} from "../types";
import type { WatchingCommand } from "./actionGroupSteps";

/** The state the plan's own pilot is asked with: the controls a pilot flying alongside it held at its last answer, which the plan's pilot leaves to it. */
export type AlongsideState = PilotState & {
  alongsideHolds?: readonly ("throttle" | "attitude")[];
};

/* The controls a command from a pilot flying alongside keeps for itself. */
const holdsOf = (lead: PilotCommand): ("throttle" | "attitude")[] => {
  const leaves = new Set(lead.leaves ?? []);
  return (["throttle", "attitude"] as const).filter((c) => !leaves.has(c));
};

/** A stretch of the plan flown by one pilot: the lead's steps, or a run of core's own. */
type Segment =
  | { kind: "lead"; ids: readonly string[] }
  | { kind: "core"; run: PilotRun };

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

class Scheduled implements PilotRun {
  private readonly segments: Segment[] = [];
  private at = 0;
  private leadHolds: ("throttle" | "attitude")[] = [];
  review?: PilotRun["review"];

  constructor(
    private lead: PilotRun,
    private readonly alongside: boolean,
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
        run: second.begin(steps, hand, flying || offPad),
      });
    }
    if (lead.review) this.review = () => lead.review?.() ?? Promise.reject();
  }

  private done(segment: Segment): boolean {
    if (segment.kind === "core")
      return segment.run.finished || segment.run.error !== undefined;
    return (
      this.lead.error !== undefined ||
      this.lead.finished ||
      segment.ids.every((id) => this.lead.reached.has(id))
    );
  }

  private get cores(): PilotRun[] {
    return this.segments.flatMap((s) => (s.kind === "core" ? [s.run] : []));
  }

  get reached(): ReadonlyMap<string, number> {
    return new Map([
      ...this.lead.reached,
      ...this.cores.flatMap((r) => [...r.reached]),
    ]);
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

  get cannotFollow(): string | undefined {
    return this.lead.cannotFollow;
  }

  get declinedCorrection(): DeclinedCorrection | undefined {
    return this.cores
      .map((r) => declinedCorrectionOf(r))
      .find((d) => d !== undefined);
  }

  get error(): string | undefined {
    if (this.lead.error) return this.lead.error;
    const current = this.segments[this.at];
    return current?.kind === "core" ? current.run.error : undefined;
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
      return this.lead.step(step ? { ...state, step } : state);
    }
    if (!current || current.kind === "lead" || this.done(current))
      return this.lead.step(state);
    const asked: AlongsideState =
      this.alongside && leadFlies && this.leadHolds.length > 0
        ? { ...state, alongsideHolds: this.leadHolds }
        : state;
    const core = current.run.step(asked);
    if (!this.alongside || !leadFlies) return core;
    const lead = this.lead.step(state);
    if (lead instanceof Promise || core instanceof Promise)
      return Promise.all([lead, core]).then(([l, c]) => {
        this.leadHolds = holdsOf(l);
        return merged(l, c);
      });
    this.leadHolds = holdsOf(lead);
    return merged(lead, core);
  }

  snapshot(): PilotRun {
    const lead = this.lead.snapshot
      ? this.lead.snapshot()
      : deepCopy(this.lead, () => false);
    const copy = deepCopy(this, (o) => o === this.lead);
    copy.lead = lead;
    if (copy.review) copy.review = () => lead.review?.() ?? Promise.reject();
    return copy;
  }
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
      if (lead.covers.size === 0) return second.begin(plan, hand, flying);
      return new Scheduled(
        lead,
        first.alongside === true,
        second,
        plan,
        hand,
        !!flying,
      );
    },
  };
}

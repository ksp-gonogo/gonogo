import type { Pilot, PilotCommand, PilotRun, PilotState } from "../providers";
import type { PilotEvent } from "../types";
import {
  type DeclinedCorrection,
  declinedCorrectionOf,
  type PlanStep,
} from "../types";
import { text } from "./inputs";
import { CORE_STEPS } from "./stepVocabulary";

/** The step kind a device step is flown as: the operator's own switch of one device, by the name the models give it. */
export const DEVICE_KIND = CORE_STEPS.switchDevice.id;

/** What a device step asks, or why it cannot be carried out. */
type Ask =
  | { devices: readonly string[]; on: boolean; name: string }
  | { reason: string };

class Switches implements PilotRun {
  private readonly at = new Map<string, number>();
  private readonly own: PilotEvent[] = [];
  private started: number | undefined;

  constructor(
    private readonly inner: PilotRun,
    private readonly plan: readonly PlanStep[],
  ) {}

  get covers(): ReadonlySet<string> {
    return new Set([
      ...this.inner.covers,
      ...this.plan.filter((s) => s.kind === DEVICE_KIND).map((s) => s.id),
    ]);
  }

  get reached(): ReadonlyMap<string, number> {
    return new Map([...this.inner.reached, ...this.at]);
  }

  get events(): readonly PilotEvent[] {
    if (this.own.length === 0) return this.inner.events;
    return [...this.inner.events, ...this.own].sort((a, b) => a.t - b.t);
  }

  /* Not finished until its steps are reached, so a schedule asks it at least once to reach them. */
  get finished(): boolean {
    return (
      this.inner.finished &&
      this.plan.every((s) => s.kind !== DEVICE_KIND || this.at.has(s.id))
    );
  }

  get error(): string | undefined {
    return this.inner.error;
  }

  get cannotFollow(): string | undefined {
    return this.inner.cannotFollow;
  }

  get declinedCorrection(): DeclinedCorrection | undefined {
    return declinedCorrectionOf(this.inner);
  }

  private ask(step: PlanStep, state: PilotState): Ask {
    const name = text(step, "device") ?? "";
    const wanted = text(step, "state");
    if (wanted !== "On" && wanted !== "Off")
      return { reason: `${wanted ?? "Nothing"} is not On or Off` };
    const devices = (state.devices ?? [])
      .filter((d) => d.label === name)
      .map((d) => d.id);
    if (devices.length === 0) return { reason: `No device is named ${name}` };
    return { devices, on: wanted === "On", name };
  }

  /** The switches of the steps reached at this moment. */
  private settle(state: PilotState): { id: string; on: boolean }[] {
    this.started ??= state.t;
    const set: { id: string; on: boolean }[] = [];
    for (const [i, step] of this.plan.entries()) {
      if (step.kind !== DEVICE_KIND || this.at.has(step.id)) continue;
      const before =
        i === 0
          ? this.started
          : (this.inner.reached.get(this.plan[i - 1].id) ??
            this.at.get(this.plan[i - 1].id));
      if (before === undefined) continue;
      this.at.set(step.id, state.t);
      const ask = this.ask(step, state);
      if ("reason" in ask) {
        this.own.push({
          t: state.t,
          kind: "note",
          text: ask.reason,
          step: step.id,
        });
        continue;
      }
      for (const id of ask.devices) set.push({ id, on: ask.on });
      this.own.push({
        t: state.t,
        kind: "action",
        text: `${ask.name} switched ${ask.on ? "on" : "off"}`,
        step: step.id,
        passing: true,
      });
    }
    return set;
  }

  step(state: PilotState) {
    const before = this.settle(state);
    const command = this.inner.step(state);
    const add = (c: PilotCommand): PilotCommand => {
      const switches = [...before, ...this.settle(state)];
      return switches.length === 0
        ? c
        : { ...c, ownSwitches: [...(c.ownSwitches ?? []), ...switches] };
    };
    return command instanceof Promise ? command.then(add) : add(command);
  }
}

/**
 * `pilot` with the plan's device steps taken out of what it flies, and flown
 * here: each is reached the moment the step before it is, and sets the devices
 * the models name as its `device` input through their own control.
 */
export function withDeviceSteps(pilot: Pilot): Pilot {
  return {
    ...pilot,
    begin(plan, hand, flying, settings, link) {
      if (!plan.some((s) => s.kind === DEVICE_KIND))
        return pilot.begin(plan, hand, flying, settings, link);
      const flown = plan.filter((s) => s.kind !== DEVICE_KIND);
      return new Switches(
        pilot.begin(flown, hand, flying, settings, link),
        plan as readonly PlanStep[],
      );
    },
  };
}

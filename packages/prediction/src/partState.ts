import type { PredictionSwitch } from "@ksp-gonogo/sitrep-sdk";

/** How near its capacity a store counts as full, in its own units. */
const FULL_EDGE = 1e-9;

/**
 * Whether each device of the craft that a model declares as a switch is on, off
 * or not known, through one predicted flight. A device starts as the craft file
 * has it and changes only where something sets it: a plan step, an action group
 * fired by the plan or a pilot, a pilot's own command, or the device's own rule
 * for running short of a resource. A device whose state
 * the craft does not give stays not known until something sets it, and is never
 * taken as on or off meanwhile.
 */
export class PartState {
  private readonly now = new Map<string, boolean | undefined>();
  private readonly switches = new Map<string, PredictionSwitch>();
  /* Devices that are off because they stopped themselves for want of a resource, which hear nothing until it recovers and are the only ones that start again by that rule. */
  private readonly held = new Set<string>();
  /* Devices that are off because they stopped themselves for want of room, which hear nothing until there is room again. */
  private readonly halted = new Set<string>();
  /* The devices with each kind of rule, which the declarations fix for the whole flight. */
  private stopping:
    | { id: string; rule: NonNullable<PredictionSwitch["stopsWhenShort"]> }[]
    | undefined;
  private halting:
    | { id: string; resource: string; owed?: string }[]
    | undefined;

  /**
   * Two models may declare the same device, as two Uplinks do for
   * one scanner, by the same id. They are one device, and every
   * field a later declaration adds joins the first: the actions it names, the
   * start state, and the rule that stops it when a resource runs short. Two
   * declarations that give the same field differently leave the device not known
   * (a start state, a rule, the part, or one action by two meanings), whichever
   * is read first.
   */
  constructor(switches: readonly PredictionSwitch[]) {
    const clash = new Set<string>();
    for (const s of switches) {
      const had = this.switches.get(s.id);
      if (!had) {
        this.switches.set(s.id, s);
        this.now.set(s.id, s.initially);
        continue;
      }
      const actions = [...(had.actions ?? [])];
      for (const a of s.actions ?? []) {
        const same = actions.find((x) => x.label === a.label);
        if (!same) {
          actions.push(a);
          continue;
        }
        if (
          same.sets !== a.sets ||
          (same.followsGroup ?? false) !== (a.followsGroup ?? false)
        )
          clash.add(s.id);
      }
      /* Every other field a later declaration gives joins the first, and one given twice differently leaves the device not known. */
      const merged: PredictionSwitch = { ...had };
      for (const [key, given] of Object.entries(s)) {
        if (key === "actions" || key === "initially" || key === "label")
          continue;
        const held: unknown = Reflect.get(merged, key);
        if (held === undefined) {
          Reflect.set(merged, key, given);
          continue;
        }
        if (JSON.stringify(held) !== JSON.stringify(given)) clash.add(s.id);
      }
      this.switches.set(s.id, {
        ...merged,
        ...(actions.length > 0 ? { actions } : {}),
      });
      const was = this.now.get(s.id);
      if (was === undefined) {
        this.now.set(s.id, s.initially);
        continue;
      }
      if (s.initially !== undefined && s.initially !== was) clash.add(s.id);
    }
    for (const id of clash) this.now.set(id, undefined);
  }

  /** Whether any device is declared. */
  get any(): boolean {
    return this.switches.size > 0;
  }

  /** On, off, or `undefined` where it is not known or no such switch is declared. */
  state(id: string): boolean | undefined {
    return this.now.get(id);
  }

  /** Whether the state a rate or process gated by `id` depends on is known: always for no gate, else only for a declared device that is on or off. */
  known(id: string | undefined): boolean {
    return id === undefined || this.now.get(id) !== undefined;
  }

  /**
   * What a rate or process gated by `id` runs at: 1 while on, 0 while off. A
   * device that is not known gives 0 here only so the sum can be taken; a caller
   * must check {@link known} first and carry the unknown, since 0 is a claim
   * the device draws nothing.
   */
  gate(id: string | undefined): number {
    if (id === undefined) return 1;
    return this.now.get(id) === true ? 1 : 0;
  }

  /** Sets a device. A switch no model declared is left alone and said so. */
  set(id: string, on: boolean): boolean {
    if (!this.switches.has(id)) return false;
    /* One that stopped itself is already off, so nothing it is told changes it: its own rule starts it again. */
    if (this.halted.has(id) || this.held.has(id)) return true;
    this.now.set(id, on);
    this.held.delete(id);
    return true;
  }

  /**
   * Sets a device through its own control, as an operator does from the
   * device's own panel: unlike {@link PartState.set} it reaches a device that
   * has stopped itself, ends that stop, and leaves the device as told. A switch
   * no model declared is left alone and said so.
   */
  setOwn(id: string, on: boolean): boolean {
    if (!this.switches.has(id)) return false;
    this.now.set(id, on);
    this.held.delete(id);
    this.halted.delete(id);
    return true;
  }

  /** Which rule has a device stopped for the moment: `"full"` for want of room, `"short"` for want of a resource, or `undefined` while it has not stopped itself. */
  stopReason(id: string): "full" | "short" | undefined {
    if (this.halted.has(id)) return "full";
    if (this.held.has(id)) return "short";
    return undefined;
  }

  /** The words the device's model gives for why it stops itself by `reason`, if it gives any. */
  stopWords(id: string, reason: "full" | "short"): string | undefined {
    return this.switches.get(id)?.stopsBecause?.[reason];
  }

  /** The devices that stop themselves when a resource runs short, each with its rule. */
  selfStopping(): {
    id: string;
    rule: NonNullable<PredictionSwitch["stopsWhenShort"]>;
  }[] {
    this.stopping ??= [...this.switches.values()].flatMap((s) =>
      s.stopsWhenShort ? [{ id: s.id, rule: s.stopsWhenShort }] : [],
    );
    return this.stopping;
  }

  /** True while a device is off because it stopped itself, and so will start again once its resource recovers. */
  stoppedItself(id: string): boolean {
    return this.held.has(id);
  }

  /** The devices that stop themselves when the craft has no room left for a resource, each with the resource. */
  selfHalting(): { id: string; resource: string; owed?: string }[] {
    this.halting ??= [...this.switches.values()].flatMap((s) =>
      s.stopsWhenFull ? [{ id: s.id, ...s.stopsWhenFull }] : [],
    );
    return this.halting;
  }

  /** Calls `seen` with each device's id, label and state, in the order they were declared. */
  each(
    seen: (id: string, label: string, on: boolean | undefined) => void,
  ): void {
    for (const s of this.switches.values())
      seen(s.id, s.label, this.now.get(s.id));
  }

  /** The store a device stopped for want of room still owes into, which a process behind its switch goes on drawing. */
  owedWhileHalted(id: string | undefined): string | undefined {
    if (id === undefined || !this.halted.has(id)) return undefined;
    return this.switches.get(id)?.stopsWhenFull?.owed;
  }

  /** True while a device is off because it stopped itself for want of room. */
  haltedItself(id: string): boolean {
    return this.halted.has(id);
  }

  /**
   * Applies a device's own rule for running out of room: one that is on stops
   * itself once the craft holds all it can of the resource, and one that
   * stopped itself starts again once there is room. Where the rule names what
   * the device owes, it stops only with some owed, and starts again once none
   * is. An `amount`, or an amount `owed`, that is not known leaves a device it
   * could have stopped or started not known either.
   */
  applyFullness(
    id: string,
    amount: number | undefined,
    capacity: number,
    owed?: number,
  ): void {
    const rule = this.switches.get(id)?.stopsWhenFull;
    const state = this.now.get(id);
    if (!rule || state === undefined) return;
    if (state === false && !this.halted.has(id)) return;
    if (
      amount === undefined ||
      (rule.owed !== undefined && owed === undefined)
    ) {
      this.now.set(id, undefined);
      this.halted.delete(id);
      return;
    }
    const full = amount >= capacity - FULL_EDGE;
    const owes = rule.owed === undefined || (owed ?? 0) > FULL_EDGE;
    if (state && full && owes) {
      this.now.set(id, false);
      this.halted.add(id);
      return;
    }
    if (!state && (rule.owed === undefined ? !full : !owes)) {
      this.now.set(id, true);
      this.halted.delete(id);
    }
  }

  /**
   * Applies a device's own rule for running short: one that is on stops itself
   * once the craft holds no more of the resource than the rule allows, and one
   * that stopped itself starts again once the craft holds the rule's share of
   * its capacity. `amount` and `capacity` are in the resource's units, and an
   * `amount` that is not known leaves a device it could have stopped or
   * started not known either.
   */
  applyShortage(
    id: string,
    amount: number | undefined,
    capacity: number,
  ): void {
    const rule = this.switches.get(id)?.stopsWhenShort;
    const state = this.now.get(id);
    if (!rule || state === undefined) return;
    if (state === false && !this.held.has(id)) return;
    if (amount === undefined) {
      this.now.set(id, undefined);
      this.held.delete(id);
      return;
    }
    if (state && amount <= rule.stopsAtOrBelow) {
      this.now.set(id, false);
      this.held.add(id);
      return;
    }
    if (!state && capacity > 0 && amount / capacity >= rule.restartsAtShare) {
      this.now.set(id, true);
      this.held.delete(id);
    }
  }

  /** Flips a device, or leaves it not known if it was: a toggle of a state nobody knows is not known either. */
  toggle(id: string): boolean {
    if (!this.switches.has(id)) return false;
    /* One that stopped itself is already off, so nothing it is told changes it: its own rule starts it again. */
    if (this.halted.has(id) || this.held.has(id)) return true;
    const was = this.now.get(id);
    this.now.set(id, was === undefined ? undefined : !was);
    this.held.delete(id);
    return true;
  }

  /** Makes a device not known from now on, for a change whose result nobody can say. */
  forgetDevice(id: string): boolean {
    if (!this.switches.has(id)) return false;
    this.now.set(id, undefined);
    this.held.delete(id);
    this.halted.delete(id);
    return true;
  }

  /**
   * Applies a part action by the label the part's menu gives it, to every
   * switch of that part whose `actions` name the label. Fired by an action
   * group, `groupOn` is the state the group has just taken, which an action that
   * follows its group does. Returns the ids it set, so a caller can tell an
   * action no switch answers.
   */
  act(partId: string, label: string, groupOn?: boolean): string[] {
    const set: string[] = [];
    for (const s of this.switches.values()) {
      if (s.partId !== partId) continue;
      const action = s.actions?.find((a) => a.label === label);
      if (!action) continue;
      if (action.followsGroup && groupOn !== undefined) this.set(s.id, groupOn);
      else this.applyOwn(s.id, action.sets);
      set.push(s.id);
    }
    return set;
  }

  /**
   * Applies an action an action group fires that the group's own state does not
   * describe, such as one a mod binds above the game's ten groups. An action that
   * follows its group is passed the opposite of the state it stood in, `target`,
   * which is not known where that state is not: the device is then not known. An
   * action that flips, or sets, does what it does whatever the group says.
   */
  actNamed(
    partId: string,
    label: string,
    target: boolean | undefined,
  ): string[] {
    const set: string[] = [];
    for (const s of this.switches.values()) {
      if (s.partId !== partId) continue;
      const action = s.actions?.find((a) => a.label === label);
      if (!action) continue;
      if (action.followsGroup) {
        if (target === undefined) this.now.set(s.id, undefined);
        else this.set(s.id, target);
      } else this.applyOwn(s.id, action.sets);
      set.push(s.id);
    }
    return set;
  }

  private applyOwn(
    id: string,
    sets: NonNullable<PredictionSwitch["actions"]>[number]["sets"],
  ): void {
    if (sets === "toggle") this.toggle(id);
    else this.set(id, sets === "on");
  }

  /** Makes every device on a part not known: something acted on the part that the prediction cannot read the effect of. */
  forgetPart(partId: string): void {
    for (const s of this.switches.values())
      if (s.partId === partId) this.now.set(s.id, undefined);
  }

  /** Makes every device not known. */
  forgetAll(): void {
    for (const id of this.switches.keys()) this.now.set(id, undefined);
  }

  /** The switches and what each is now, for a model's reading of them. */
  snapshot(): {
    id: string;
    partId: string;
    label: string;
    on?: boolean;
    actions?: PredictionSwitch["actions"];
    stoppedItself?: boolean;
  }[] {
    return [...this.switches.values()].map((s) => {
      const on = this.now.get(s.id);
      return {
        id: s.id,
        partId: s.partId,
        label: s.label,
        ...(on === undefined ? {} : { on }),
        ...(s.actions ? { actions: s.actions } : {}),
        ...(this.held.has(s.id) || this.halted.has(s.id)
          ? { stoppedItself: true }
          : {}),
      };
    });
  }
}

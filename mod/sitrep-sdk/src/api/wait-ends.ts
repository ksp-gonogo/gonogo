import type { TopicId, TopicPayload } from "../topics";
import type { PlanStepValue } from "./modes";
import {
  builtPilotUrl,
  type PilotLink,
  type PilotModule,
  type PilotState,
  type PilotVector,
} from "./pilots";
import type { UplinkClientIdentity } from "./types";

/**
 * The Flight Plan step a wait-end rule is flying: its id, its kind and the
 * values its inputs hold. Useful for a rule reading what the operator asked
 * the step for. Passed to {@link WaitEnd.begin}.
 *
 * @category Prediction
 */
export interface WaitEndStep {
  /** The step's id, unique within the plan. */
  id: string;
  /** The id of the step's kind. */
  kind: string;
  /** The values the step's inputs hold, by input id. */
  inputs: Readonly<Record<string, PlanStepValue>>;
}

/**
 * What a wait-end rule reads of the run besides the craft's own state, for
 * the body the craft is about. Distances are in metres. Passed to
 * {@link WaitEnd.begin}.
 *
 * @category Prediction
 */
export interface WaitEndContext {
  /** The body's gravitational parameter, in m³/s². */
  mu: number;
  /** The body's radius, in metres. */
  radius: number;
  /** The height of the edge of the body's sphere of influence above its datum, in metres. */
  soiRadius: number;
  /** Seconds the body takes to turn once, or `undefined` for one that does not turn. */
  rotationPeriod: number | undefined;
  /**
   * The unit vector from the body's centre toward the star at run second `t`,
   * on the axes of {@link PilotState.position}, or `undefined` when the
   * bodies are not known.
   */
  sunDirection(t: number): PilotVector | undefined;
  /** The run second past which a wait that has not ended is given up. */
  horizon: number;
  /**
   * The path the craft coasts from `from` to run second `until`, about the
   * body the craft is about, from the propagation provider in use. Useful for
   * a rule that reads where the craft will be. Absent where the prediction has
   * no provider to ask. A refusal carries the provider's own words, which a
   * rule returns as {@link WaitEndAnswer.refused}.
   */
  coast?(
    from: Pick<PilotState, "t" | "position" | "velocity">,
    until: number,
  ): Promise<WaitEndCoast>;
}

/**
 * The answer to {@link WaitEndContext.coast}: the craft's points in rising run
 * seconds, each with its place in metres and velocity in m/s on the axes of
 * {@link PilotState.position}, or the propagation provider's reason for having
 * none. The last point can fall short of the second asked for. Useful for a
 * wait-end rule that follows the craft along its coast.
 *
 * @category Prediction
 */
export type WaitEndCoast =
  | {
      /** The provider gave the path. */
      kind: "path";
      /** The craft's points along the coast, in rising run seconds. */
      points: ReadonlyArray<{
        t: number;
        position: PilotVector;
        velocity: PilotVector;
      }>;
    }
  | {
      /** The provider would not give the path. */
      kind: "refused";
      /** The provider's reason, in its own words. */
      refusal: string;
    };

/**
 * What a wait-end rule answers at one ask: whether the step is done, or how
 * many seconds the craft may coast before the rule is asked again, with the
 * marks the Timeline shows. Returned by {@link WaitEndRun.step}.
 *
 * @category Prediction
 */
export interface WaitEndAnswer {
  /** True when the step's condition holds and the plan moves on. */
  done: boolean;
  /** Seconds the craft coasts before the rule is asked again. Absent asks again at the next step. */
  holdFor?: number;
  /** Marks for the Timeline, each at its own run second, with a reading the label writes after its text in the reader's units. */
  notes?: ReadonlyArray<{
    t: number;
    text: string;
    quantity?: { magnitude: number; unit: string };
  }>;
  /** Why the step cannot end, in words the Flight Plan shows. The run ends there with it as its error. */
  cannotEnd?: string;
  /**
   * True with `cannotEnd` when the step cannot end because something it needs could not be read, such as a coverage the game did not give. The Flight Plan then gives the step no verdict, since it does not know whether the step would end. Absent, `cannotEnd` is a fact about the plan and the step is judged as one that does not end.
   */
  unknown?: true;
  /**
   * What the propagation provider said when it would not give the path, in its
   * own words. The run ends there unanswered, so it is no evidence for or
   * against the plan. Takes precedence over {@link WaitEndAnswer.cannotEnd}.
   * Return the same words in `cannotEnd` too, so a host without this field
   * still ends the run.
   */
  refused?: string;
}

/**
 * One wait step as a rule flies it: asked while the craft coasts through the
 * step, it works out whether the step's condition now holds. Made by
 * {@link WaitEnd.begin}.
 *
 * @category Prediction
 */
export interface WaitEndRun {
  /** Says whether the step is done at `state`, or how long to coast. A rule that asks something outside the app may answer with a promise. */
  step(state: PilotState): WaitEndAnswer | Promise<WaitEndAnswer>;
}

/**
 * The end rule of the Flight Plan step kinds a registration names: when a
 * step that holds the craft on its path is done. Runs inside the prediction,
 * away from the page. Useful for a wait whose end depends on the mod's own
 * model, such as a scan that ends at a coverage. Registered with
 * {@link registerWaitEnd}.
 *
 * @category Prediction
 */
export interface WaitEnd {
  /**
   * A fresh run of one wait step. `settings` is what the registration's
   * `settings` read built from the Topics it names, or `undefined`. `link`
   * reaches the registration's {@link WaitEndDefinition.relay}, and is given
   * only when it has one.
   */
  begin(
    step: WaitEndStep,
    context: WaitEndContext,
    settings?: unknown,
    link?: PilotLink,
  ): WaitEndRun;
}

/**
 * Maps each Topic in `Deps` to its newest payload, or `undefined` before it
 * has said one. Passed to {@link WaitEndDefinition.settings}.
 *
 * @category Prediction
 */
export type WaitEndSettingsTopics<Deps extends readonly TopicId[]> = {
  [Topic in Deps[number]]: TopicPayload<Topic> | undefined;
};

/**
 * A wait-end rule an Uplink adds to the prediction of a flight, for the Flight
 * Plan step kinds in `steps`, each of which covers `"wait"`. `module` is
 * loaded by the prediction worker; `settings`, called on the page with the
 * newest payload of each Topic in `deps` whenever one changes, builds the
 * plain data each run of the rule begins with. Useful for predicting a step
 * that ends on the mod's own condition. Registered with
 * {@link registerWaitEnd}.
 *
 * `settings` must return directly, not through a promise, and with `requires`
 * is called only once that Domain's `<domain>.available` Topic has said true.
 *
 * @category Prediction
 */
export interface WaitEndDefinition<
  Deps extends readonly TopicId[] = readonly TopicId[],
> {
  /** Stable id, unique across every Uplink. */
  id: string;
  /** The Uplink that registered the rule: the handle {@link defineUplinkClient} returned. It names the rule wherever the operator or the log sees it. */
  owner?: UplinkClientIdentity;
  /** A Domain id: the rule applies only while that Domain is present. */
  requires?: string;
  /** The ids of the step kinds the rule ends. */
  steps: readonly string[];
  /** Where the prediction worker finds the rule. */
  module: PilotModule;
  /** The Topics `settings` reads. */
  deps: Deps;
  /** The data each run begins with, or `null` when these Topics give the rule nothing to end by. */
  settings: (topics: WaitEndSettingsTopics<Deps>) => unknown | null;
  /** Answers, on the page, what the rule's runs send through their {@link PilotLink}, such as a read of a Topic the module cannot reach. */
  relay?: (message: unknown) => Promise<unknown>;
  /**
   * A key for what {@link WaitEndDefinition.relay} will answer for this prediction, built
   * from the same Topics as `settings`: it must change whenever any answer
   * would. Return `null` when the answers cannot be summed up in a key. With a
   * key, a prediction asked again with everything else the same, as when an
   * edit is undone, is shown from the one already flown instead of flown
   * again. Without one, or with `null`, every prediction that uses the relay is
   * flown anew. Must return directly, not through a promise.
   */
  relayKey?: (topics: WaitEndSettingsTopics<Deps>) => string | null;
}

type RegisteredWaitEnd = Omit<WaitEndDefinition, "module"> & {
  module: Required<PilotModule>;
};

const WAIT_ENDS_KEY = "__GONOGO_WAIT_ENDS__" as const;

interface WaitEndRegistry {
  entries: Map<string, { def: object; rule: RegisteredWaitEnd }>;
  listeners: Set<() => void>;
}

/* One global slot, so two copies of this package still share one registry. */
function state(): WaitEndRegistry {
  const slot = globalThis as typeof globalThis & {
    [WAIT_ENDS_KEY]?: WaitEndRegistry;
  };
  slot[WAIT_ENDS_KEY] ??= { entries: new Map(), listeners: new Set() };
  return slot[WAIT_ENDS_KEY];
}

function changed(): void {
  for (const cb of state().listeners) cb();
}

/**
 * Adds the end rule of a wait step to the prediction of a flight from the
 * vehicle editor, so a step of the kinds it names, each covering `"wait"`,
 * holds the craft on its path until the mod's own condition holds. Useful for
 * predicting a step that ends on what a mod measures. Used by Uplinks whose
 * mod has such a condition, such as a scan that ends at a coverage.
 *
 * An id already registered throws, unless the same definition is registering
 * again, which is ignored.
 *
 * @category Prediction
 */
export function registerWaitEnd<const Deps extends readonly TopicId[]>(
  def: WaitEndDefinition<Deps>,
): void {
  const entries = state().entries;
  const had = entries.get(def.id);
  if (had?.def === def) return;
  if (had) throw new Error(`Wait end "${def.id}" is already registered`);
  entries.set(def.id, {
    def,
    rule: {
      ...(def.requires ? { requires: def.requires } : {}),
      ...(def.owner ? { owner: def.owner } : {}),
      id: def.id,
      steps: def.steps,
      module: {
        url: def.module.url ?? builtPilotUrl(def.id),
        export: def.module.export,
      },
      deps: def.deps,
      settings: (topics) => def.settings(topics),
      ...(def.relay ? { relay: def.relay } : {}),
      ...(def.relayKey
        ? { relayKey: (topics) => def.relayKey?.(topics) ?? null }
        : {}),
    },
  });
  changed();
}

/**
 * Removes every registered wait-end rule, so a test starts with none.
 *
 * @category Prediction
 */
export function clearWaitEnds(): void {
  state().entries.clear();
  changed();
}

/**
 * Every wait-end rule registered so far, in the order registered. Useful for a
 * test that checks an Uplink registered the rule that ends a wait step when its
 * target is reached, which the operator sees as the step's predicted end. Used
 * by the planning source that builds the Flight Plan's prediction.
 *
 * @category Prediction
 */
export function getWaitEnds(): readonly (Omit<WaitEndDefinition, "module"> & {
  module: Required<PilotModule>;
})[] {
  return [...state().entries.values()].map((e) => e.rule);
}

/** Calls `cb` whenever a rule is registered or they are cleared, and returns the function that stops it. */
export function onWaitEndsChange(cb: () => void): () => void {
  const listeners = state().listeners;
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

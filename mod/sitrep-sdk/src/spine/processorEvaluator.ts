import { hasHost } from "../api/host";
import { logger } from "../api/logger";
import { datedFrom } from "../combine-readings";
import { PerfBudget } from "../perf/PerfBudget";
import { observedAt, type TopicCurrency } from "../reading";
import { runOutsideContributionScope } from "./contribution-scope";
import {
  type AnyProcessorDefinition,
  type Dep,
  getProcessor,
  isProcessorDep,
  isPublishedProcessor,
  isReadingDep,
  isSubjectDep,
} from "./processors";
import { subscribeTopicRead } from "./subscribe-read";
import type { TimelineStore } from "./timeline-store";

// ---------------------------------------------------------------------------
// Hand-rolled, frame-batched Processor evaluator: deps are DECLARED (static),
// not auto-tracked, so the dependency graph
// is knowable at registration time. Deliberately not a signals library: those
// solve dynamic fine-grained tracking (a harder problem this does not have)
// and push on every write, which fights the frame model. A Sitrep frame
// (TimelineStore.beginFrame/subscribeFrame) is the natural batch boundary, so
// evaluation happens once per frame, lazily, only for ACTIVATED processors
// (ref-counted by useProcessor or a direct contribution call), never eagerly
// for the whole registry. Each store has its own runtime (`ProcessorRuntime`).
// ---------------------------------------------------------------------------

// Perf-budget seam, the same pattern WebSocketTransport.onStreamFrame uses: a
// core-side PerfBudget cannot be imported here (sitrep-client -> core would
// cycle with core -> sitrep-client), so the real PerfBudget lives in the app /
// core layer and records through this injected recorder. The core-side
// registerProcessor adapter (Task 3.4) wires it to an actual PerfBudget;
// default is a no-op so the spine stays standalone and testable.
let recordEvaluation: () => void = () => {};

/**
 * Wires the recorder that counts processor evaluations, called once per compute
 * run. Useful for catching a processor that runs far more often than its inputs
 * change. Used by the processor performance budget.
 */
export function setProcessorEvaluationRecorder(fn: () => void): void {
  recordEvaluation = fn;
}

/** Counts one evaluation of a published processor, which the store runs rather than the runtime. */
export function recordPublishedEvaluation(): void {
  recordEvaluation();
}

// The fan-out counterpart, and the number a dashboard actually pays: an
// evaluation is one `compute` call however many consumers a processor has, a
// notification is one consumer woken. They are counted SEPARATELY because an
// ungated fan-out makes them indistinguishable, and the evaluation budget then
// cannot see the churn at all: the evaluations are correct and wanted, and only
// their audience is wrong.
let recordNotification: () => void = () => {};

/**
 * Wires the recorder that counts processor notifications, called once per
 * listener told. Useful for catching a result that wakes subscribers more often
 * than it changes. Used by the processor performance budget.
 */
export function setProcessorNotificationRecorder(fn: () => void): void {
  recordNotification = fn;
}

/**
 * The performance budget that counts processor results the notify guard cannot
 * compare, such as a `Map`, a `Date`, a class hiding its state behind methods, or
 * a closure in the payload. Useful for catching a processor whose subscribers
 * would be woken on every frame. Used by the processor performance budget.
 *
 * The threshold is zero, so the test gate fails any test in which a processor
 * returns one. A test that plants one on purpose resets this budget at the end.
 */
export const PROCESSOR_UNCOMPARABLE_BUDGET = new PerfBudget({
  /*
   * The third budget, and the only one that can see the notify guard failing.
   *
   * The other two measure work: evaluations, and the wakeups those evaluations
   * cost. Neither can say whether a wakeup was earned, so a guard that has
   * quietly stopped recognising the results it is handed reads off both of them
   * as a busy dashboard and nothing anywhere disagrees. See `Comparison`.
   *
   * It is defined here rather than core-side through a recorder seam like its two
   * siblings, and the difference matters. Their core-side home means they are
   * wired in the app's test setup and in no Uplink's. Every Uplink suite calls
   * `PerfBudget.installTestGate()`, and an Uplink author is the one most likely
   * to write the processor that trips this budget, so it has to be visible there.
   *
   * The threshold is zero, which makes it a gate rather than a soft cap: the test
   * gate fails any test in which a processor returns a result the guard cannot
   * read. That is the intended strictness. A processor result is data (it is
   * rendered, and it crosses PeerJS to a station screen), so a `Map`, a `Date`, a
   * class hiding its state behind methods, or a closure in the payload is a
   * defect in the processor, not a number to raise this to. A test that plants
   * one on purpose resets this budget at the end, the documented pattern for
   * every deliberate breach.
   */
  name: "Processor uncomparable results/sec",
  threshold: 0,
  windowMs: 1000,
  unit: "results",
});

/**
 * One warn per processor per shape. The budget makes it fail in CI; this makes
 * it findable at a glance in a live session, and names the shape so the author
 * has somewhere to start. Not rate-limited by time, because the set of pairs is
 * bounded by the registry and each one is worth saying exactly once.
 */
const REPORTED_UNCOMPARABLE = new Set<string>();

function reportUncomparable(id: string, shape: string): void {
  PROCESSOR_UNCOMPARABLE_BUDGET.record();
  recordUncomparable(id, shape);
  const key = `${id} ${shape}`;
  if (REPORTED_UNCOMPARABLE.has(key)) return;
  REPORTED_UNCOMPARABLE.add(key);
  const message = `[processors] "${id}" returns a result the notify guard cannot compare (${shape}), so every consumer is woken on every frame`;
  // Host-gated for the reason `PerfBudget.record` gives. The logger shim throws
  // when no host is installed, and a diagnostic that takes down the thing it is
  // observing is worse than no diagnostic.
  if (hasHost()) logger.warn(message, { processorId: id, shape });
  else console.warn(message, { processorId: id, shape });
}

// The test seam beside the budget: a case that wants the exact ids and shapes (rather than a count) reads them here without going through a rate window.
let recordUncomparable: (id: string, shape: string) => void = () => {};

/**
 * Wires the report for a processor result the notify guard cannot read (the
 * `uncomparable` arm of `Comparison`). Useful for naming the processor and the
 * shape that stopped it. Called at most once per evaluation, with the processor's
 * id and a short description of the shape, and never with a value. Pass
 * `undefined` to clear it.
 */
export function setProcessorUncomparableRecorder(
  fn: ((id: string, shape: string) => void) | undefined,
): void {
  recordUncomparable = fn ?? (() => {});
}

/** DFS collects `id` + every transitive Processor dep, id-deduped, deps-before-dependents. */
function topoOrder(
  id: string,
  seen = new Set<string>(),
  out: string[] = [],
): string[] {
  if (seen.has(id)) return out;
  seen.add(id);
  const def: AnyProcessorDefinition | undefined = getProcessor(id);
  if (!def) return out;
  for (const dep of def.deps) {
    if (isProcessorDep(dep)) topoOrder(dep.id, seen, out);
  }
  out.push(id);
  return out;
}

/**
 * The Topics `def` reads, through every processor it depends on. Useful for
 * knowing what a processor needs subscribed and which delay lane its inputs sit
 * in.
 */
export function processorInputTopics(
  def: AnyProcessorDefinition,
  seen = new Set<string>(),
  out = new Set<string>(),
): Set<string> {
  seen.add(def.id);
  for (const dep of def.deps) {
    // A reading dep names the same wire topic a bare id does; only what the
    // processor is HANDED differs. Missing this would add the dep object
    // itself as a topic and silently starve the subscription, which is the
    // failure mode `stub-transport`'s subscribed-only delivery exists to
    // surface.
    if (isReadingDep(dep)) {
      out.add(dep.reading);
      continue;
    }
    if (isProcessorDep(dep)) {
      const nested = seen.has(dep.id) ? undefined : getProcessor(dep.id);
      if (nested) processorInputTopics(nested, seen, out);
      continue;
    }
    // A subject dep names no topic until a reckon resolves its subject, and a
    // processor never will: `resolveDep` throws on one. Skipped here so the
    // refusal is that throw rather than a dep object landing in a topic set.
    if (!isSubjectDep(dep)) out.add(dep);
  }
  return out;
}

/**
 * Whether a resolved dep is a reading and not a bare payload.
 *
 * Narrowed rather than asserted, because `resolveDep` answers `unknown`.
 */
function isCurrency(value: unknown): value is TopicCurrency<unknown> {
  return typeof value === "object" && value !== null && "state" in value;
}

/**
 * Ceiling on the nodes one comparison may visit. Reaching it is an
 * `uncomparable` answer, not a quiet "different": the result still goes out
 * (that is the safe direction), but an oversized result silently degrading to
 * notify-every-frame is the very failure this guard exists to prevent, so it
 * gets reported rather than absorbed.
 */
const EQUALITY_NODE_BUDGET = 2048;

/**
 * What one comparison can answer. Three arms rather than two, and that is the
 * whole of the fix.
 *
 * ## Why the two-armed shape kept failing
 *
 * This guard has now been written twice and failed twice, the same way both
 * times, and the fault was never the comparison: it was the answer set.
 *
 * A boolean guard is a recogniser. It enumerates the shapes it knows how to
 * compare, and every shape it does not recognise falls through to `false`.
 * `false` is the safe direction (a value delivered when it need not have been
 * costs a render; a value withheld when it moved is a frozen dashboard), so
 * the fallback is correct. It is also indistinguishable from a real change,
 * which means a guard that recognises nothing at all reports as a perfectly
 * healthy, busy dashboard and nothing anywhere can tell the difference.
 *
 * - The first version gated on `Object.is(entry.value, next)`. Every `compute`
 *   allocates, so it answered `false` for every processor ever written: a
 *   guard that could not fire, at all, that nothing could see was not firing
 * - The second replaced it with a structural walk over an allowlist of
 *   prototypes (`Object.prototype`, arrays). A `Value` is
 *   `Object.create(sharedPrototype)`, so it was off the allowlist, and any
 *   result carrying so much as one wire quantity answered `false` on every
 *   frame. Units on the wire are the house style, so that was most of them
 *
 * Adding `Value` to the allowlist fixes the shape in front of us and leaves
 * the property that produced both failures exactly where it was, ready for
 * the next shape.
 *
 * ## What this does instead
 *
 * The unrecognised case gets its own arm and is reported (see
 * `setProcessorUncomparableRecorder`, and `PROCESSOR_UNCOMPARABLE_BUDGET`
 * core-side, whose threshold is zero). `uncomparable` behaves like
 * `different` (the value is delivered, nothing is withheld), so the safe
 * direction is the same. What it cannot do is fail quietly: a tenth processor
 * returning a shape this cannot read says so, naming itself and the shape,
 * rather than costing a wakeup per consumer per frame forever.
 */
type Comparison = "equal" | "different" | "uncomparable";

/**
 * Per-prototype verdict on whether own-key enumeration sees the whole of an
 * instance's state. Keyed on the prototype, not the instance: it is a fact
 * about the shape, and one lookup per node per frame is the hot path.
 */
const STATELESS_PROTOTYPE = new WeakMap<object, boolean>();

/**
 * True when nothing between `proto` and `Object.prototype` contributes state:
 * every link carries only methods (data properties whose value is a function).
 *
 * This is what handles a `Value` without naming one. `Value` is a plain data
 * object over a shared prototype that holds only methods, precisely so the two
 * own properties are all that serialise (unit-system/value.ts), and that
 * property is what makes it comparable by its own keys. Any wrapper an Uplink
 * writes in the same style is comparable for the same reason, with nothing to
 * add here.
 *
 * An accessor anywhere on the chain fails it, because a getter is state that
 * own-key enumeration cannot see, and comparing what it can see would answer
 * "equal" for two objects that differ. That direction is the dangerous one, so
 * it is the one the check is built around.
 */
function hasStatelessPrototypeChain(proto: object | null): boolean {
  if (proto === null || proto === Object.prototype) return true;
  const cached = STATELESS_PROTOTYPE.get(proto);
  if (cached !== undefined) return cached;
  let verdict = true;
  for (const key of Reflect.ownKeys(proto)) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, key);
    if (!descriptor || typeof descriptor.value !== "function") {
      verdict = false;
      break;
    }
  }
  if (verdict)
    verdict = hasStatelessPrototypeChain(Object.getPrototypeOf(proto));
  STATELESS_PROTOTYPE.set(proto, verdict);
  return verdict;
}

/** `Object.getPrototypeOf`, which the standard library types as `any`. */
function prototypeOf(value: object): object | null {
  const proto: unknown = Object.getPrototypeOf(value);
  return typeof proto === "object" ? proto : null;
}

/**
 * Whether `obj`'s own enumerable keys are the whole of what it carries.
 *
 * A plain object (or a null-prototype one) is taken as read, which keeps the
 * overwhelmingly common case at exactly the cost it had before. Anything else
 * has to earn it:
 *
 * - `[object Object]`, because a `Date`, a `Map`, a `Set`, a `Promise` and a
 *   typed array all keep their state in internal slots that no enumeration
 *   reaches, and their prototypes carry only methods, so the chain check alone
 *   waves every one of them straight through
 * - a stateless prototype chain, per above
 * - at least one own key. A method-bearing prototype whose instances expose no
 *   data of their own is not data: it is an object whose state is reachable
 *   only by calling it (a closure, a private field), and comparing zero keys
 *   against zero keys would call every such pair equal
 */
function readableByOwnKeys(obj: object): boolean {
  const proto = prototypeOf(obj);
  if (proto === Object.prototype || proto === null) return true;
  if (Object.prototype.toString.call(obj) !== "[object Object]") return false;
  if (!hasStatelessPrototypeChain(proto)) return false;
  return Object.keys(obj).length > 0;
}

/** What an `uncomparable` verdict was about, for the report. Short, and never a value. */
function describeShape(x: unknown): string {
  if (typeof x === "function") return "function";
  if (typeof x !== "object" || x === null) return typeof x;
  const tag = Object.prototype.toString.call(x);
  if (tag !== "[object Object]") return tag;
  const proto = prototypeOf(x);
  const ctor: unknown =
    proto === null ? undefined : Reflect.get(proto, "constructor");
  const name: unknown = typeof ctor === "function" ? ctor.name : undefined;
  return typeof name === "string" && name !== "Object"
    ? `${name} instance`
    : "object";
}

/** Set by `compareResults` alongside an `uncomparable` verdict; read straight after. */
let lastUncomparableShape: string | undefined;

/**
 * Structural comparison over the shapes a `compute` returns: primitives,
 * arrays, and objects whose own enumerable keys are the whole of them,
 * recursively.
 *
 * The comparison is on the result rather than on the inputs, which is where
 * this parts company with `sampleReading`'s input-identity gate one layer over.
 * Two cases in `processorEvaluator.test.ts` force it: a processor with no deps
 * whose answer is a function of `frame.viewUt` (a countdown) has no input to
 * compare and would freeze forever, and a processor that clamps or buckets a
 * moving upstream has a moving input and a still answer. Comparing the result
 * needs no declaration of which inputs a `compute` really reads.
 *
 * `different` short-circuits, `uncomparable` does not: a node this cannot read
 * says nothing about whether a sibling moved, so the walk finishes and reports
 * `uncomparable` only if it found no outright difference.
 *
 * The residual it does not catch: state held in a non-enumerable or
 * symbol-keyed own property is invisible to `Object.keys` and would compare
 * equal. That was true of the previous walk too, it is not a shape any
 * processor returns, and unlike the failures above it errs towards a stuck
 * value rather than churn, which the notification budget cannot see but a
 * widget stuck on a stale number very obviously can.
 */
function compareResults(previous: unknown, next: unknown): Comparison {
  let budget = EQUALITY_NODE_BUDGET;
  let uncomparable: string | undefined;

  function walk(a: unknown, b: unknown): Comparison {
    // Also the NaN case: `Object.is(NaN, NaN)` is true, and a telemetry derivation that yields NaN twice running has not changed its answer.
    if (Object.is(a, b)) return "equal";
    if (budget-- <= 0) {
      uncomparable ??= "node-budget";
      return "uncomparable";
    }

    // Two functions that are not the same function. Nothing decides this: two
    // closures can behave identically and there is no way to find out. Said
    // out loud, because a result carrying a thunk notifies on every frame and
    // the author is the only one who can do anything about it.
    if (typeof a === "function" && typeof b === "function") {
      uncomparable ??= "function";
      return "uncomparable";
    }
    if (
      typeof a !== "object" ||
      typeof b !== "object" ||
      a === null ||
      b === null
    ) {
      return "different";
    }

    const aIsArray = Array.isArray(a);
    if (aIsArray !== Array.isArray(b)) return "different";
    if (aIsArray) {
      const aItems = a as unknown[];
      const bItems = b as unknown[];
      if (aItems.length !== bItems.length) return "different";
      let sawUncomparable = false;
      for (let i = 0; i < aItems.length; i++) {
        const verdict = walk(aItems[i], bItems[i]);
        if (verdict === "different") return "different";
        if (verdict === "uncomparable") sawUncomparable = true;
      }
      return sawUncomparable ? "uncomparable" : "equal";
    }

    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b))
      return "different";
    if (!readableByOwnKeys(a) || !readableByOwnKeys(b)) {
      uncomparable ??= describeShape(a);
      return "uncomparable";
    }

    const aKeys = Object.keys(a);
    if (aKeys.length !== Object.keys(b).length) return "different";
    let sawUncomparable = false;
    for (const key of aKeys) {
      if (!Object.hasOwn(b, key)) return "different";
      const verdict = walk(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
      );
      if (verdict === "different") return "different";
      if (verdict === "uncomparable") sawUncomparable = true;
    }
    return sawUncomparable ? "uncomparable" : "equal";
  }

  const verdict = walk(previous, next);
  lastUncomparableShape = verdict === "uncomparable" ? uncomparable : undefined;
  return verdict;
}

/**
 * One `compute` of `def` over already-resolved `values`, with its answer dated
 * by whichever of them are readings.
 *
 * `computed` is what `compute` returned; `result` is that answer as a reader of
 * the handle receives it. A derivation whose inputs carry currency answers with
 * it, and one whose inputs do not answers the bare value it always did. The
 * opt-in is the dep list rather than a flag: a processor reading only raw topic
 * ids has nothing to date its answer by, and inventing an instant for it would
 * be a claim nothing supports.
 *
 * `compute` runs either way and runs first. It was handed the readings and has
 * already decided what a missing one means, so the dating is laid over the
 * answer rather than deciding whether there is one. See `datedFrom` for what the
 * resulting state does and does not say.
 */
export function runProcessorCompute(
  def: AnyProcessorDefinition,
  values: readonly unknown[],
  viewUt: number,
): { computed: unknown; result: unknown } {
  const computed = runOutsideContributionScope(() =>
    def.compute(values as never, { viewUt }),
  );
  const carried = def.deps.flatMap((dep, i) => {
    if (!isReadingDep(dep)) return [];
    /*
     * Through `observedAt` rather than reaching `.asOfUt ?? .atUt` by hand. A
     * reading dep resolves to a WHOLE-TOPIC reading, which maps member access
     * into field readings, so reaching the instant directly answers a reading
     * OF the instant instead of the instant.
     */
    const reading = values[i];
    if (!isCurrency(reading)) return [];
    return [
      {
        state: reading.state,
        instant: observedAt(reading),
        grade: reading.state === "held" ? reading.grade : undefined,
      },
    ];
  });
  return {
    computed,
    result: carried.length === 0 ? computed : datedFrom(carried, computed),
  };
}

/**
 * `next`, carrying the value object `previous` carried when the two are equal.
 *
 * An answer dated by its inputs is a new answer each time an input arrives, even
 * one saying what the last said. A consumer memoises on the value inside, so the
 * value stays the same object until what it says changes.
 */
function withStillValue(previous: unknown, next: unknown): unknown {
  if (!isDatedAnswer(previous) || !isDatedAnswer(next)) return next;
  if (Object.is(previous.value, next.value)) return next;
  return compareResults(previous.value, next.value) === "equal"
    ? { ...next, value: previous.value }
    : next;
}

/** Whether an answer is one `datedFrom` wrote, with the computed value inside. */
function isDatedAnswer(answer: unknown): answer is { value: unknown } {
  return isCurrency(answer) && "value" in answer;
}

interface ProcessorRuntimeEntry {
  refCount: number;
  lastFrameGeneration: number | undefined;
  value: unknown;
  listeners: Set<() => void>;
  /** Live `client.subscribe` unsubscribes for this processor's raw Topic deps, while active. */
  topicUnsubs: (() => void)[] | undefined;
}

type TopicSubscriber = (topic: string) => () => void;

/**
 * The evaluated state of every Processor against one `TimelineStore`: values,
 * ref-counts, listeners, the store's frame subscription and the raw Topic
 * subscriptions its active processors hold up. Useful for keeping derived values
 * current as the operator's telemetry arrives. Created by the telemetry context
 * provider through {@link processorRuntimeFor}.
 *
 * There is one per store, so two providers on one page each evaluate against
 * their own data and unmounting one leaves the other evaluating. Definitions stay
 * page-wide (`processors.ts`): what a processor computes is the same everywhere,
 * only what it computes from differs.
 */
export class ProcessorRuntime {
  private readonly entries = new Map<string, ProcessorRuntimeEntry>();
  private frameUnsubscribe: (() => void) | undefined;
  private activeCount = 0;
  /**
   * A processor that declares raw Topic deps must subscribe them, not merely
   * sample them off the store: a topic nothing else reads never streams, so
   * sampling it returns undefined forever. The store cannot reach its client,
   * so the provider hands its `client.subscribe` in through `setTopicSubscriber`.
   */
  private subscribeInputTopic: TopicSubscriber | undefined;

  constructor(private readonly store: TimelineStore) {}

  /**
   * Wire the raw-topic subscriber (the provider's `client.subscribe`). Back-fills
   * every already-active processor, because a child's activation runs before
   * the provider's own effect. The returned release clears it only while it is
   * still the installed one, so a second provider sharing this store cannot
   * unplug the first.
   */
  setTopicSubscriber(fn: TopicSubscriber): () => void {
    this.teardownAllTopicSubscriptions();
    this.subscribeInputTopic = fn;
    for (const [id, entry] of this.entries) {
      if (entry.refCount > 0) this.ensureTopicSubscriptions(id);
    }
    return () => {
      if (this.subscribeInputTopic !== fn) return;
      this.teardownAllTopicSubscriptions();
      this.subscribeInputTopic = undefined;
    };
  }

  /**
   * Activate a processor for the life of the caller: evaluates it (and every
   * transitive Processor dep) against the store's current frame now, then on
   * every frame boundary. Ref-counted so N activators share one evaluation.
   * Returns the deactivate function.
   */
  activate(id: string): () => void {
    const entry = this.entryFor(id);
    entry.refCount++;
    if (entry.refCount === 1) {
      this.activeCount++;
      this.frameUnsubscribe ??= this.store.subscribeFrame(() =>
        this.evaluateActive(),
      );
      this.ensureTopicSubscriptions(id);
      const token = this.store.currentFrame();
      for (const depId of topoOrder(id)) this.evaluate(depId, token);
    }
    return () => {
      entry.refCount--;
      if (entry.refCount !== 0) return;
      this.activeCount--;
      this.teardownTopicSubscriptions(entry);
      if (this.activeCount > 0) return;
      this.frameUnsubscribe?.();
      this.frameUnsubscribe = undefined;
    };
  }

  value<Result>(id: string): Result | undefined {
    return this.entries.get(id)?.value as Result | undefined;
  }

  subscribe(id: string, cb: () => void): () => void {
    const entry = this.entryFor(id);
    entry.listeners.add(cb);
    return () => {
      entry.listeners.delete(cb);
    };
  }

  /**
   * Evaluate every active processor for the current frame, now. The same work
   * the frame subscription does, for a consumer whose own `subscribeFrame`
   * listener can fire before this runtime's and must read fresh values.
   * Idempotent within a frame.
   */
  evaluateActive(): void {
    const token = this.store.currentFrame();
    for (const [id, entry] of this.entries) {
      if (entry.refCount === 0) continue;
      for (const depId of topoOrder(id)) this.evaluate(depId, token);
    }
  }

  private entryFor(id: string): ProcessorRuntimeEntry {
    let entry = this.entries.get(id);
    if (!entry) {
      entry = {
        refCount: 0,
        lastFrameGeneration: undefined,
        value: undefined,
        listeners: new Set(),
        topicUnsubs: undefined,
      };
      this.entries.set(id, entry);
    }
    return entry;
  }

  /**
   * Subscribe an active processor's transitive raw Topic deps through the
   * shared read seam, which also holds up the inputs of each dep's elected
   * reckoner, since a processor dep is resolved with `sample` and so runs that
   * model. No-op until a subscriber is wired.
   */
  private ensureTopicSubscriptions(id: string): void {
    const entry = this.entryFor(id);
    const subscribe = this.subscribeInputTopic;
    if (entry.refCount === 0 || entry.topicUnsubs || !subscribe) return;
    const subscriber = { subscribe: (topic: string) => subscribe(topic) };
    const def = getProcessor(id);
    if (!def) return;
    entry.topicUnsubs = [...processorInputTopics(def)].map((depTopic) =>
      subscribeTopicRead(subscriber, this.store, depTopic),
    );
  }

  private teardownTopicSubscriptions(entry: ProcessorRuntimeEntry): void {
    if (!entry.topicUnsubs) return;
    for (const unsub of entry.topicUnsubs) unsub();
    entry.topicUnsubs = undefined;
  }

  private teardownAllTopicSubscriptions(): void {
    for (const entry of this.entries.values()) {
      this.teardownTopicSubscriptions(entry);
    }
  }

  private resolveDep(dep: Dep, token: { generation: number }): unknown {
    if (isProcessorDep(dep)) {
      this.evaluate(dep.id, token);
      return this.entryFor(dep.id).value;
    }
    if (isReadingDep(dep)) {
      // The whole `Reading`, so a derivation can tell a current input from a
      // carried one. Without this a processor saw `point.payload` and nothing
      // else, and computed on last-contact values during a blackout while its
      // consumers rendered the result as current.
      return this.store.sampleReading(dep.reading, this.store.currentFrame());
    }
    /*
     * A subject dep is a RECKONER's, and a processor has no point to take a
     * subject from. Thrown rather than resolved to `undefined`, which is what the
     * line below would do with an object where a topic id belongs: `undefined` is
     * the spelling of an absent input, so a processor declaring one would derive
     * from nothing for ever and report it as data that had not arrived.
     */
    if (isSubjectDep(dep)) {
      throw new Error(
        "A processor cannot declare a per-subject dep: the subject is read from " +
          "a reckoner's point, and a processor has none. Resolve the subject in " +
          "the reckoner that owns it and declare the resulting topic here.",
      );
    }
    const point = this.store.sample(dep, this.store.currentFrame());
    return point ? point.payload : undefined;
  }

  private evaluate(id: string, token: { generation: number }): void {
    const entry = this.entryFor(id);
    if (entry.lastFrameGeneration === token.generation) return; // already fresh this frame
    const def = getProcessor(id);
    if (!def) return;
    /*
     * A published processor is evaluated by the store, so a handle read and a
     * Topic read of it in one frame are one evaluation and cannot disagree.
     */
    let next: unknown;
    if (isPublishedProcessor(def)) {
      next = this.store.evaluateProcessor(
        def,
        this.store.currentFrame(),
      ).result;
    } else {
      const values = def.deps.map((dep) => this.resolveDep(dep, token));
      // The frame's own frozen view time, so a processor deriving a remaining duration from an instant on the wire has a clock without reaching for a wall clock.
      const frame = this.store.currentFrame();
      next = runProcessorCompute(def, values, frame.viewUt).result;
      recordEvaluation();
    }
    entry.lastFrameGeneration = token.generation;
    // Gated on the RESULT, and on equality rather than identity. Evaluation
    // semantics are untouched (memoised within a frame, re-run across frames);
    // only the fan-out is gated. The previous result's identity is KEPT when the
    // new one is equal, which is the load-bearing half: `useProcessor` hands the
    // value to `useSyncExternalStore`, which re-reads `getSnapshot` outside any
    // notification and compares with `Object.is`, so a silenced listener over a
    // fresh identity is still an infinite render loop.
    if (def.deps.some(isReadingDep)) next = withStillValue(entry.value, next);
    const comparison = compareResults(entry.value, next);
    // Reported BEFORE the fan-out, and separately from it. This is the arm where
    // the guard is doing nothing, so it has to be visible as itself rather than
    // as a notification indistinguishable from an earned one.
    if (comparison === "uncomparable") {
      reportUncomparable(id, lastUncomparableShape ?? "unknown");
    }
    if (comparison === "equal") return;
    entry.value = next;
    for (const cb of entry.listeners) {
      recordNotification();
      cb();
    }
  }
}

const runtimes = new WeakMap<TimelineStore, ProcessorRuntime>();

/**
 * The Processor runtime that evaluates against `store`, created on first use.
 * Useful for reading or subscribing to processor results for one telemetry
 * store. Used by {@link useProcessor} and the contributions provider.
 *
 * @category Stream fixture
 */
export function processorRuntimeFor(store: TimelineStore): ProcessorRuntime {
  let runtime = runtimes.get(store);
  if (!runtime) {
    runtime = new ProcessorRuntime(store);
    runtimes.set(store, runtime);
  }
  return runtime;
}

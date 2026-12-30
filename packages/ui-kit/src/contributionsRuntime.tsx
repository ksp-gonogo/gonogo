import {
  type AnyContribution,
  hasHost,
  heldBySilence,
  isValue,
  logger,
  type ModSettingsModel,
  observedAt,
  PerfBudget,
  type Reading,
  type TopicCurrency,
  type TopicId,
  topicReading,
  type Value,
  withoutReckoning,
} from "@ksp-gonogo/sitrep-sdk";
import {
  type FrameToken,
  getContributionsForSlot,
  modSettingsTopic,
  onContributionsChange,
  type ProcessorHandle,
  processorRuntimeFor,
  readModSetting,
  runContributionCompute,
  subscribeTopicRead,
  useTelemetryClientOptional,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  COMPONENT_SLOT_SEGMENTS,
  type ContributionSlotEntry,
  ContributionsPanelStore,
  useContributions,
  useContributionsBySlotId,
} from "./contributionsRead";
import {
  type DomainAvailabilityStore,
  useDomainAvailabilityStore,
} from "./domainAvailability";
import { heldGradeOf, heldMarking } from "./readingCurrency";
import type { Store } from "./store/createStore";
import { useWidgetMeta } from "./WidgetMetaContext";

/*
 * The contribution WRITE seam: the per-frame aggregation that pulls each
 * contribution's telemetry deps and fans the computed entries into the
 * per-widget `ContributionsPanelStore` the read hooks share.
 */

/*
 * One PerfBudget per slot id, created lazily since slot ids are open-ended. It
 * counts entry sets that actually MOVED, not aggregation passes, which run on
 * every animation frame; 30 is about 3x the wire sample rate.
 */
const slotBudgets = new Map<string, PerfBudget>();
function getSlotPerfBudget(slot: string): PerfBudget {
  let budget = slotBudgets.get(slot);
  if (!budget) {
    budget = new PerfBudget({
      name: `Contributions "${slot}" entries recomputed/sec`,
      threshold: 30,
      windowMs: 1000,
      unit: "recomputes",
    });
    slotBudgets.set(slot, budget);
  }
  return budget;
}

/*
 * The budget says only that a slot moved too often. These keep what each recent
 * move changed, so the warning can name the row, the field and the mount that
 * wrote it. Field names only, never values.
 */
const slotMoves = new Map<string, { at: number; what: string[] }[]>();
const slotMovesLoggedAt = new Map<string, number>();
let mounts = 0;

function movedFields(
  previous: readonly unknown[] | undefined,
  next: readonly unknown[],
): string[] {
  if (previous === undefined) return ["first write"];
  if (previous.length !== next.length) {
    return [`rows ${previous.length} to ${next.length}`];
  }
  return next.flatMap((entry, i) => {
    const before = previous[i];
    if (entryUnchanged(before, entry)) return [];
    if (typeof before !== "object" || typeof entry !== "object") {
      return [`row ${i}`];
    }
    const a = (before ?? {}) as Record<string, unknown>;
    const b = (entry ?? {}) as Record<string, unknown>;
    return Object.keys({ ...a, ...b })
      .filter((k) => !fieldUnchanged(k, a[k], b[k]))
      .map((k) => `${String(b.contributionId)} row ${i} ${k}`);
  });
}

/** Records one move against the slot's budget and, when that trips it, logs what moved in the window, once per window. */
function recordMove(
  slot: string,
  budget: PerfBudget,
  mount: number,
  moved: readonly string[],
): void {
  const now = Date.now();
  const recent = (slotMoves.get(slot) ?? []).filter(
    (m) => m.at >= now - budget.windowMs,
  );
  recent.push({ at: now, what: moved.map((f) => `mount ${mount}: ${f}`) });
  slotMoves.set(slot, recent);
  budget.record(1, now);
  if (budget.windowTotal(now) <= budget.threshold) return;
  if (now - (slotMovesLoggedAt.get(slot) ?? 0) < budget.windowMs) return;
  slotMovesLoggedAt.set(slot, now);
  const moves: Record<string, number> = {};
  for (const { what } of recent) {
    for (const field of what) moves[field] = (moves[field] ?? 0) + 1;
  }
  const message = `[perf-budget] Contributions "${slot}" moves in the last window`;
  if (hasHost()) logger.warn(message, { moves });
  else console.warn(message, { moves });
}

// What a declared Topic reads as while no store exists to sample it: the same never-arrived reading a widget gets with no provider mounted, shared so the snapshot keeps its identity.
const NEVER_ARRIVED: Currency = topicReading<never>({
  state: "pending",
  reckoning: { status: "none" },
});

// Stable empty snapshot with no `TelemetryProvider`: a fresh `{}` would make `useSyncExternalStore` see a change every render.
const EMPTY_TOPIC_VALUES: Readonly<Record<string, unknown>> = Object.freeze({});

// Memoised per slot, since useSyncExternalStore needs a referentially stable snapshot between changes.
const slotCache = new Map<string, AnyContribution[]>();
let cacheValid = false;
onContributionsChange(() => {
  cacheValid = false;
  slotCache.clear();
});
function getContributionsForSlotCached(slot: string): AnyContribution[] {
  if (!cacheValid) {
    slotCache.clear();
    cacheValid = true;
  }
  let cached = slotCache.get(slot);
  if (cached === undefined) {
    cached = getContributionsForSlot(slot);
    slotCache.set(slot, cached);
  }
  return cached;
}

/** True for a field that is a reading rather than plain data. */
function isReading(x: unknown): x is Reading<unknown> {
  return (
    typeof x === "object" && x !== null && "state" in x && "reckoning" in x
  );
}

/** True when two readings mark what was drawn from them the same way: the same state, grade, held instant and words. */
function sameReadingMark(a: Reading<unknown>, b: Reading<unknown>): boolean {
  const markA = heldMarking(a);
  const markB = heldMarking(b);
  return (
    a.state === b.state &&
    heldGradeOf(a) === heldGradeOf(b) &&
    markA?.kind === markB?.kind &&
    markA?.caption === markB?.caption &&
    sameInstant(
      a.state === "held" ? a.asOfUt : undefined,
      b.state === "held" ? b.asOfUt : undefined,
    )
  );
}

function isPlainRecord(x: unknown): x is Record<string, unknown> {
  if (typeof x !== "object" || x === null) return false;
  const proto = Object.getPrototypeOf(x);
  return proto === Object.prototype || proto === null;
}

/** True for a value whose own keys are the whole of it: a unit-carrying value or a plain record. */
function isAllOwnKeys(x: unknown): x is Record<string, unknown> {
  return isValue(x) || isPlainRecord(x);
}

/**
 * True when two values hold the same data all the way down. Anything whose own
 * keys may not be the whole of it (a `Map`, a class instance, a function) is
 * equal only to itself, so doubt rewrites the row and never freezes it.
 */
function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => sameData(item, b[i]));
  }
  if (isValue(a) !== isValue(b)) return false;
  if (!isAllOwnKeys(a) || !isAllOwnKeys(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && sameData(a[k], b[k]))
  );
}

/**
 * True when two readings offer the same model figure. The instant the model was
 * run for is left out: it moves on every frame, whether or not the figure does.
 */
function sameModel(a: Reading<unknown>, b: Reading<unknown>): boolean {
  const { atUt: _a, ...before } = modelOf(a);
  const { atUt: _b, ...after } = modelOf(b);
  return sameData(before, after);
}

function modelOf(reading: Reading<unknown>): Record<string, unknown> {
  return { ...reading.reckoning };
}

/** True when two readings hold the same figure, marked the same way. When it was observed is left out: a newer sample of an equal figure changes nothing drawn. */
function sameReading(a: Reading<unknown>, b: Reading<unknown>): boolean {
  return (
    sameReadingMark(a, b) &&
    sameData(
      "value" in a ? a.value : undefined,
      "value" in b ? b.value : undefined,
    ) &&
    sameModel(a, b)
  );
}

/*
 * The one field of a row that says how current the row is and holds nothing the
 * row draws: the reading it was drawn from, usually a whole Topic's. Its payload
 * moves on every sample of a busy Topic, so it is compared by its mark alone.
 * A reading in any other field may be drawn, so it is compared by its value.
 */
const MARK_FIELD = "held";

/** True when one field of a row is the same on both sides. */
function fieldUnchanged(key: string, before: unknown, after: unknown): boolean {
  if (Object.is(before, after)) return true;
  if (!isReading(before) || !isReading(after)) return false;
  return key === MARK_FIELD
    ? sameReadingMark(before, after)
    : sameReading(before, after);
}

/**
 * True when the two entries carry the same data: the same reference, or two
 * objects whose own fields are each unchanged. Reference equality alone would
 * never hold, since the aggregation stamps provenance onto a fresh row every
 * frame.
 */
function entryUnchanged(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object") return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((key) =>
    fieldUnchanged(
      key,
      (a as Record<string, unknown>)[key],
      (b as Record<string, unknown>)[key],
    ),
  );
}

/** Element-wise: true when every entry holds the same value as before. */
function entriesUnchanged(
  a: readonly unknown[],
  b: readonly unknown[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!entryUnchanged(a[i], b[i])) return false;
  }
  return true;
}

function shallowEqualValues(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => Object.hasOwn(b, k) && Object.is(a[k], b[k]));
}

/** A Topic's reading as a contribution's `compute` receives it. */
type Currency = TopicCurrency<unknown, { readonly status: "none" }>;

/**
 * A Topic's reading as a contribution receives it: with its forward model
 * removed, and the previous object kept while the state, value, instant, grade
 * and {@link heldBySilence} are unchanged. Used by {@link ContributionsProvider} when it hands
 * readings to contributions.
 *
 * A modelled reading is a new object on every frame the view time moves, so
 * handing one over whole would re-run every contribution reading a modelled
 * Topic at frame rate, and rebuild its entries each time, whether or not
 * anything it draws moved.
 */
export function contributionReading(
  previous: Currency | undefined,
  next: Currency,
): Currency {
  if (previous === undefined || previous === next) return next;
  const sameCurrency =
    previous.state === next.state &&
    Object.is(
      "value" in previous ? previous.value : undefined,
      "value" in next ? next.value : undefined,
    ) &&
    sameInstant(observedAt(previous), observedAt(next)) &&
    (previous.state === "held" ? previous.grade : undefined) ===
      (next.state === "held" ? next.grade : undefined) &&
    heldBySilence(previous) === heldBySilence(next);
  return sameCurrency ? previous : next;
}

function sameInstant(
  a: Value<"ut"> | undefined,
  b: Value<"ut"> | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.equals(b);
}

interface ModSettingRef {
  readonly uplink: string;
  readonly key: string;
}

function isModSettingDep(dep: object): dep is { modSetting: ModSettingRef } {
  return "modSetting" in dep;
}

/** The key a setting dep's value arrives under in `compute`'s argument. */
function modSettingKey(ref: ModSettingRef): string {
  return `settings.${ref.uplink}.${ref.key}`;
}

/** The topics a contribution declared, which it may read through any seam unreported. */
function declaredTopicsOf(def: AnyContribution): ReadonlySet<string> {
  const topics = new Set<string>();
  for (const d of def.deps ?? []) {
    if (typeof d === "string") {
      topics.add(d);
      continue;
    }
    if (isModSettingDep(d)) {
      topics.add(modSettingKey(d.modSetting));
    }
  }
  if (def.requires) topics.add(`${def.requires}.available`);
  return topics;
}

/**
 * One slot's aggregation pipeline: bulk-reads the union of every gated-in
 * contribution's `deps` once per frame, calls each `compute()` in a plain loop
 * (no hooks, so the registered set may change freely), isolates a throwing
 * contribution, and writes the result under this slot's key. Its own
 * component, so each slot's hooks have a stable position.
 */
function SlotAggregator({
  slot,
  store,
}: {
  slot: string;
  store: Store<ContributionSlotEntry>;
}) {
  const contribs = useSyncExternalStore(
    onContributionsChange,
    () => getContributionsForSlotCached(slot),
    () => getContributionsForSlotCached(slot),
  );

  const unionDeps = useMemo(() => {
    const topics = new Set<TopicId>();
    const processors = new Map<string, ProcessorHandle<unknown>>();
    const settings = new Map<string, ModSettingRef>();
    for (const c of contribs) {
      for (const d of c.deps ?? []) {
        if (typeof d === "string") {
          topics.add(d as TopicId);
          continue;
        }
        if (isModSettingDep(d)) {
          settings.set(modSettingKey(d.modSetting), d.modSetting);
          continue;
        }
        processors.set(d.id, d);
      }
    }
    return {
      topics: Array.from(topics),
      processors: Array.from(processors.values()),
      settings: Array.from(settings.entries()),
    };
  }, [contribs]);

  const client = useTelemetryClientOptional();
  const telemetryStore = useTelemetryStoreOptional();
  const processorRuntime = telemetryStore
    ? processorRuntimeFor(telemetryStore)
    : undefined;

  // Processor freshness rides the same frame boundary as the Topic reads, so no per-processor subscription is needed.
  useEffect(() => {
    if (!processorRuntime) return;
    const deactivates = unionDeps.processors.map((p) =>
      processorRuntime.activate(p.id),
    );
    return () => {
      for (const d of deactivates) d();
    };
  }, [processorRuntime, unionDeps.processors]);

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!client || !telemetryStore) return () => {};
      // Through the shared read seam, which also holds up each dep's reckoner inputs.
      const settingsTopics = new Set(
        unionDeps.settings.map(([, ref]) => modSettingsTopic(ref.uplink)),
      );
      const unsubscribeInputs = [...unionDeps.topics, ...settingsTopics].map(
        (topic) => subscribeTopicRead(client, telemetryStore, topic),
      );
      const unsubscribeFrame = telemetryStore.subscribeFrame(() => {
        // Evaluate Processors BEFORE notifying React: this listener can fire before the evaluator's shared one. Idempotent.
        if (unionDeps.processors.length > 0) processorRuntime?.evaluateActive();
        onChange();
      });
      return () => {
        unsubscribeFrame();
        for (const u of unsubscribeInputs) u();
      };
    },
    [client, telemetryStore, processorRuntime, unionDeps],
  );

  // Keyed on the `FrameToken`, which is stable for a whole frame, so re-reads within one frame return the identical object.
  const topicCacheRef = useRef<{
    token: FrameToken;
    values: Record<string, unknown>;
  } | null>(null);
  // The readings last handed to `compute`, by Topic, so an unchanged one keeps its identity.
  const readingsRef = useRef(new Map<string, Currency>());

  // Without a store every declared Topic has not arrived; a settings or processor dep has no such reading and stays absent.
  const withoutStoreValues = useMemo((): Record<string, unknown> => {
    if (unionDeps.topics.length === 0) return EMPTY_TOPIC_VALUES;
    return Object.fromEntries(
      unionDeps.topics.map((topic) => [topic, NEVER_ARRIVED]),
    );
  }, [unionDeps]);

  const getSnapshot = useCallback((): Record<string, unknown> => {
    if (!telemetryStore) return withoutStoreValues;
    if (
      unionDeps.topics.length === 0 &&
      unionDeps.processors.length === 0 &&
      unionDeps.settings.length === 0
    ) {
      return EMPTY_TOPIC_VALUES;
    }
    const token = telemetryStore.currentFrame();
    const cached = topicCacheRef.current;
    if (cached && cached.token === token) return cached.values;
    const values: Record<string, unknown> = {};
    for (const topic of unionDeps.topics) {
      const reading = contributionReading(
        readingsRef.current.get(topic),
        withoutReckoning(telemetryStore.sampleReading(topic, token)),
      );
      readingsRef.current.set(topic, reading);
      values[topic] = reading;
    }
    for (const p of unionDeps.processors) {
      values[p.id] = processorRuntime?.value(p.id);
    }
    for (const [key, ref] of unionDeps.settings) {
      const point = telemetryStore.sample<ModSettingsModel | null>(
        modSettingsTopic(ref.uplink),
        token,
      );
      values[key] = point ? readModSetting(point.payload, ref.key) : undefined;
    }
    /*
     * A frame arrives every animation tick whether or not anything moved, so
     * the previous object is kept while its contents are unchanged. Work that
     * must advance with the clock belongs in a processor.
     */
    const next =
      cached && shallowEqualValues(cached.values, values)
        ? cached.values
        : values;
    topicCacheRef.current = { token, values: next };
    return next;
  }, [telemetryStore, processorRuntime, unionDeps, withoutStoreValues]);

  const topicValues = useSyncExternalStore(subscribe, getSnapshot);
  // The host's presence store, the same one an augment's `requires` reads, so both gates follow one rule.
  const availability = useDomainAvailabilityStore();
  const presence = useSyncExternalStore(
    availability ? availability.subscribe : NO_AVAILABILITY_SUBSCRIBE,
    () => presenceKey(contribs, availability),
    () => presenceKey(contribs, availability),
  );
  const budget = useMemo(() => getSlotPerfBudget(slot), [slot]);
  const mount = useMemo(() => ++mounts, []);
  const deregisterRef = useRef<(() => void) | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `presence` is an intentional trigger, since the store keeps its identity when a Domain comes or goes.
  useEffect(() => {
    const collected: unknown[] = [];
    for (const def of contribs) {
      if (def.requires && !availability?.isAvailable(def.requires)) continue;
      try {
        const result = runContributionCompute(
          def.id,
          declaredTopicsOf(def),
          () => def.compute(topicValues),
        );
        if (result) {
          for (const entry of result) {
            if (entry !== null && typeof entry === "object") {
              collected.push({
                ...entry,
                contributionId: def.id,
                owner: def.owner,
              });
            } else {
              // A primitive contribution cannot carry the provenance stamp, so it is stored verbatim.
              collected.push(entry);
            }
          }
        }
      } catch (err) {
        reportContributionThrew(def.id, err);
      }
    }
    const current = store.getSnapshot().find((e) => e.id === slot);
    if (current && entriesUnchanged(current.entries, collected)) return;
    // After the guard, so one record is one entry set that genuinely moved.
    recordMove(slot, budget, mount, movedFields(current?.entries, collected));
    store.update(slot, { entries: collected });
    // update() returns early on an unknown id, so the first write registers.
    if (!current) {
      deregisterRef.current = store.register({ id: slot, entries: collected });
    }
  }, [
    contribs,
    topicValues,
    slot,
    store,
    budget,
    mount,
    availability,
    presence,
  ]);

  // The aggregator is keyed by its slot, so unmounting is the slot leaving the list; its entries go with it so a reader never sees what nothing is computing.
  useEffect(
    () => () => {
      deregisterRef.current?.();
      deregisterRef.current = null;
    },
    [],
  );

  return null;
}

const NO_AVAILABILITY_SUBSCRIBE = (): (() => void) => () => {};

/** Which of these contributions' Domains are present, as a string, so a presence change re-runs them and nothing else does. */
function presenceKey(
  contribs: readonly AnyContribution[],
  availability: DomainAvailabilityStore | null,
): string {
  return contribs
    .map((c) =>
      c.requires && availability?.isAvailable(c.requires) ? c.requires : "",
    )
    .join("|");
}

/**
 * A contribution threw, which is an Uplink author's bug and must never be
 * silent. Falls back to `console.error` without a host, because the sdk's
 * `logger` throws when none is installed.
 */
function reportContributionThrew(id: string, err: unknown): void {
  const error = err instanceof Error ? err : new Error(String(err));
  const message = `Contribution "${id}" threw; skipped`;
  if (hasHost()) logger.error(message, error);
  else console.error(message, error);
}

/**
 * Runs the registered contributions for the tree below it and stores their
 * entries for {@link useContributions} to read. Useful for showing the operator
 * what Uplinks add to a widget or to the screen header. Used by the dashboard
 * grid and the screen header badges. Inside a widget it serves the
 * widget's declared `contributionSlots` plus the component segments
 * (`badges`, `filters`, `meters`) completed to `${componentId}.<segment>`.
 * `slots` names the full slot ids to serve instead, for a surface that is not
 * a widget, such as the screen header's `app.header-badges`. The dashboard
 * mounts one per widget.
 *
 * @category Extensions
 */
export function ContributionsProvider({
  slots,
  children,
}: {
  slots?: readonly string[];
  children?: ReactNode;
}): ReactElement {
  return (
    <ContributionsPanelStore.Provider>
      <ContributionsAggregation slots={slots}>
        {children}
      </ContributionsAggregation>
    </ContributionsPanelStore.Provider>
  );
}

/*
 * The framework-universal segments (`COMPONENT_SLOT_SEGMENTS`, shared with the
 * read half) are aggregated for EVERY widget on top of what it declared, so a
 * component owning one gets its contributions with nothing written by the
 * host. Only something every widget has belongs here; any other slot is
 * declared by the widget that hosts it.
 */
function ContributionsAggregation({
  slots: named,
  children,
}: {
  slots?: readonly string[];
  children?: ReactNode;
}) {
  const meta = useWidgetMeta();
  const store = ContributionsPanelStore.useStore();
  const slots = useMemo(() => {
    if (named) return named;
    const declared = meta?.contributionSlots ?? [];
    if (!meta) return declared;
    const merged = [...declared];
    for (const segment of COMPONENT_SLOT_SEGMENTS) {
      const slot = `${meta.componentId}.${segment}`;
      if (!merged.includes(slot as never)) merged.push(slot as never);
    }
    return merged;
  }, [meta, named]);

  if (!store) return <>{children}</>;

  return (
    <>
      {slots.map((slot) => (
        <SlotAggregator key={slot} slot={slot} store={store} />
      ))}
      {children}
    </>
  );
}

export { useContributions, useContributionsBySlotId };

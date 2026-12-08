import {
  flySpansOn,
  PROCESSOR_EVAL_BUDGET,
  PROCESSOR_NOTIFY_BUDGET,
  setPathSource,
} from "@ksp-gonogo/core";
import type { PathSource } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  CORE_PUBLISHED_PROCESSORS,
  DYNAMIC_WHOLE_TOPIC_PREFIXES,
  setProcessorEvaluationRecorder,
  setProcessorNotificationRecorder,
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import type { Meta } from "@ksp-gonogo/sitrep-sdk";
import type { SpanFlyer } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  createFakeWallClock,
  type FakeWallClock,
  installBodyEphemerisStandIn,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import type { JSX, ReactNode } from "react";
/**
 * A stream test adapter: a real `TelemetryProvider` and
 * `TelemetryClient`/`TimelineStore` pipeline over a `StubTransport`, which
 * delivers only once something has subscribed, exactly like production.
 *
 * - a topic under one of `DYNAMIC_WHOLE_TOPIC_PREFIXES` is sampled whole, as
 *   production samples it
 * - `pinnedUt` pins the view clock via `scrubTo`, which wins outright over
 *   the delay computation, so a nonzero `delaySeconds` needs `pinnedUt`
 *   unset and time driven with `fixture.wall.advanceBy(seconds)`
 * - `suspendFrames` stops the clock's self-rescheduling frame loop, which
 *   otherwise mints a React update every frame so `act()` never sees an
 *   empty queue. Frames then come from `fixture.emitFrame()`, and `emit()`
 *   publishes its sample synchronously on a frame minted for both clock and
 *   store. One emit is one frame; to land several topics on a single frame,
 *   emit through `fixture.transport.emit` and call `emitFrame()` once
 */
export interface StreamFixtureOptions {
  /** UT to pin the view clock at, via `clock.scrubTo`. Omit to leave the clock live, which `delaySeconds` needs. */
  pinnedUt?: number;
  /** Fixed network/display delay in seconds. Defaults to 0. */
  delaySeconds?: number;
  /** Stop the view clock's frame loop before anything subscribes, leaving `emitFrame()` the only frame source. */
  suspendFrames?: boolean;
  /**
   * The propagation provider the fixture answers paths and body places with:
   * the stand-in answering on each craft's own conic, as the stock provider
   * does, unless one is given. `null` gives none.
   */
  paths?: PathSource | null;
  /** Stands in front of whichever provider the fixture installs, so a caller can see each ask go out and come back. */
  pathsThrough?: (source: PathSource) => PathSource;
  /** Fly each span a chart draws between two samples on the fixture's provider, as the live run's engine does in the app. */
  spansFlown?: boolean;
  /** Stands in front of the span flyer `spansFlown` sets, so a caller can see each span go out and come back. */
  spansThrough?: (flyer: SpanFlyer) => SpanFlyer;
  /** Published processors not to register, by topic: an address on one then resolves to a topic nothing publishes. */
  withoutDerivedChannels?: readonly string[];
  /** Have the stub answer for topic ownership: a subscribe the test never acks reads as a topic nothing publishes. */
  decidesTopicOwnership?: boolean;
}

export interface StreamFixture {
  transport: StubTransport;
  client: TelemetryClient;
  store: TimelineStore;
  wall: FakeWallClock;
  /** Wraps `children` in the `TelemetryProvider` this fixture built. */
  Provider: (props: { children: ReactNode }) => JSX.Element;
  /** `transport.emit`, subscription-gated, plus the frame that publishes it when `suspendFrames` is set. */
  emit: (
    topic: string,
    payload: unknown,
    metaOverrides?: Partial<Meta>,
  ) => void;
  /** Mint one frame synchronously, clock and store both, the manual half of `suspendFrames`. */
  emitFrame: () => void;
  /** Move the pinned view clock to `ut` and mint the frame that shows it, so a scene can play time forward. */
  scrubTo: (ut: number) => void;
}

/** The stand-in an earlier fixture installed, taken away before the next fixture decides on its own. */
let releaseStandIn: (() => void) | undefined;

/** The span flyer an earlier fixture set, taken away before the next fixture decides on its own. */
let releaseSpans: (() => void) | undefined;

export function setupStreamFixture(
  opts: StreamFixtureOptions = {},
): StreamFixture {
  const source = opts.paths === null ? undefined : (opts.paths ?? keplerSource);
  const through =
    source && opts.pathsThrough ? opts.pathsThrough(source) : source;
  setPathSource(through);
  releaseSpans?.();
  releaseSpans =
    opts.spansFlown && through
      ? flySpansOn(through, opts.spansThrough)
      : undefined;
  /*
   * The stand-in places the bodies on the same conics, and during the read that
   * asks, so a fixture whose frames are minted by hand still draws them. A test
   * that gives its own provider, or none, keeps it.
   */
  releaseStandIn?.();
  releaseStandIn =
    opts.paths === undefined ? installBodyEphemerisStandIn() : undefined;
  // The real budgets, so the PerfBudget gate sees processor churn.
  setProcessorEvaluationRecorder(() => PROCESSOR_EVAL_BUDGET.record());
  setProcessorNotificationRecorder(() => PROCESSOR_NOTIFY_BUDGET.record());
  const wall = createFakeWallClock();
  const transport = new StubTransport({
    decidesTopicOwnership: opts.decidesTopicOwnership,
  });
  const client = new TelemetryClient(transport);
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => 1,
    delaySeconds: () => opts.delaySeconds ?? 0,
  });
  const store = new TimelineStore(clock, {
    dynamicWholeTopicPrefixes: DYNAMIC_WHOLE_TOPIC_PREFIXES,
  });
  // The production published-processor list, so a channel added there is available here by construction.
  const omitted = new Set(opts.withoutDerivedChannels ?? []);
  for (const channel of CORE_PUBLISHED_PROCESSORS) {
    if (omitted.has(channel.topic)) continue;
    store.publishProcessor(channel);
  }
  if (opts.pinnedUt !== undefined) {
    clock.scrubTo(opts.pinnedUt);
    // The store minted its first frame before the pin; a widget mounted on it would re-render on the next frame, which under suspendFrames lands after the test.
    store.beginFrame();
  }
  // Suspended before the Provider mounts: a loop that got one tick in has already scheduled the next.
  const framesSuspended = opts.suspendFrames === true;
  if (framesSuspended) clock.suspendFrames();

  /**
   * One frame carried all the way to the render: `store.beginFrame()` is what
   * a reactive read watches, and the provider only calls it on a
   * `requestAnimationFrame`, so it is called here synchronously.
   */
  const mintFrame = () => {
    clock.emitFrame();
    store.beginFrame();
  };

  function Provider({ children }: { children: ReactNode }) {
    return (
      <TelemetryProvider client={client} store={store}>
        {children}
      </TelemetryProvider>
    );
  }

  return {
    transport,
    client,
    store,
    wall,
    Provider,
    emit: (topic, payload, metaOverrides) => {
      if (emitsMuted) return;
      transport.emit(topic, payload, metaOverrides);
      if (framesSuspended) mintFrame();
    },
    emitFrame: mintFrame,
    scrubTo: (ut) => {
      clock.scrubTo(ut);
      mintFrame();
    },
  };
}

let emitsMuted = false;

/**
 * Suppress every fixture emit, so a test runs against a widget fed nothing.
 * The mechanism behind `unfed-snapshot-gate.ts`: a snapshot test that still
 * passes with this on is capturing an un-fed render. Call it only from
 * `src/test/setup.ts`, the one node-only place the env var is read, since
 * this module is also bundled for the browser. There is deliberately no
 * un-mute: flipping it mid-suite would make results depend on order.
 */
export function muteFixtureEmits(): void {
  emitsMuted = true;
}

/**
 * Whether {@link muteFixtureEmits} is in force, for the other feed path: the
 * `MockDataSource` emits in `widgetDomSnapshot` and the legacy reshapes
 * derived from them. Both halves starve together.
 */
export function fixtureEmitsMuted(): boolean {
  return emitsMuted;
}

/** A provider that refuses every path and body place in `words`. */
export function refusingPaths(words: string): PathSource {
  return {
    paths: (asks) =>
      Promise.resolve(
        asks.map(() => ({
          kind: "refused" as const,
          refusal: words,
          stillWorking: false,
        })),
      ),
    bodies: () => Promise.resolve({ kind: "refused" as const, refusal: words }),
  };
}

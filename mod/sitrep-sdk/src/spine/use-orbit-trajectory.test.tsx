// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, pathSourceStandIn, render, setupStreamFixture } from "../testing";
import { PropagationHorizonKindLike, TrajectoryKindLike } from "./kepler";
import type { OrbitTrajectory } from "./orbit-trajectory";
import type { PathSource } from "./path-source";
import { useOrbitTrajectory } from "./use-orbit-trajectory";

const KERBIN_MU = 3.5316e12;

/** A fresh object per call, as a widget that merges a reckoned overlay over the observation builds one on every render. */
function orbit(untilUt = 3000) {
  return {
    sma: 850_000,
    ecc: 0.01,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    epoch: 0,
    mu: KERBIN_MU,
    referenceBodyIndex: 1,
    horizon: {
      kind: PropagationHorizonKindLike.Until,
      trajectoryKind: TrajectoryKindLike.Integrated,
      untilUt,
    },
  };
}

function mount(pinnedUt: number) {
  const answers: (OrbitTrajectory | null)[] = [];
  const stream = setupStreamFixture({ pinnedUt });
  function Probe({ untilUt }: Readonly<{ untilUt?: number }>) {
    answers.push(useOrbitTrajectory(orbit(untilUt)));
    return null;
  }
  const view = render(
    <stream.Provider>
      <Probe />
    </stream.Provider>,
  );
  const rerender = (untilUt?: number) =>
    view.rerender(
      <stream.Provider>
        <Probe untilUt={untilUt} />
      </stream.Provider>,
    );
  return { answers, stream, rerender };
}

describe("useOrbitTrajectory holding", () => {
  it("returns the same answer for every render inside one UT second", async () => {
    const { answers, stream, rerender } = mount(100.1);
    await act(async () => {});
    const answered = answers.length - 1;
    act(() => stream.store.clock.scrubTo(100.8));
    rerender();
    rerender();
    const [first, ...rest] = answers.slice(answered);
    expect(first?.shape).toBe("arc");
    for (const a of rest) expect(a).toBe(first);
  });

  it("waits for the provider's path before it draws an arc", async () => {
    const { answers } = mount(100.1);
    const first = answers[0];
    expect(first?.shape).toBe("withheld");
    if (first?.shape === "withheld") {
      expect(first.declined.reason).toBe("input-absent");
      expect(first.declined.resolvesByWaiting).toBe(true);
    }
    await act(async () => {});
  });

  it("holds across a coast re-anchored to a later epoch, which is the same curve", async () => {
    const meanMotion = Math.sqrt(KERBIN_MU / 850_000 ** 3);
    const answers: (OrbitTrajectory | null)[] = [];
    const stream = setupStreamFixture({ pinnedUt: 100.1 });
    function Probe({ anchoredAt }: Readonly<{ anchoredAt: number }>) {
      answers.push(
        useOrbitTrajectory({
          ...orbit(),
          epoch: anchoredAt,
          meanAnomalyAtEpoch: meanMotion * anchoredAt,
        }),
      );
      return null;
    }
    const view = render(
      <stream.Provider>
        <Probe anchoredAt={100.1} />
      </stream.Provider>,
    );
    await act(async () => {});
    const answered = answers.length - 1;
    for (const at of [100.3, 100.5, 100.9]) {
      view.rerender(
        <stream.Provider>
          <Probe anchoredAt={at} />
        </stream.Provider>,
      );
    }
    const held = answers.slice(answered);
    expect(held[0]?.shape).toBe("arc");
    for (const a of held) expect(a).toBe(held[0]);
  });

  it("answers afresh when the second turns over", async () => {
    const { answers, stream, rerender } = mount(100.1);
    await act(async () => {});
    const answered = answers.at(-1);
    act(() => stream.store.clock.scrubTo(101.2));
    rerender();
    expect(answers.at(-1)).not.toBe(answered);
    await act(async () => {});
  });

  it("answers afresh when the horizon moves", async () => {
    const { answers, rerender } = mount(100.1);
    await act(async () => {});
    const answered = answers.at(-1);
    rerender(4000);
    expect(answers.at(-1)).not.toBe(answered);
    await act(async () => {});
  });
});

describe("useOrbitTrajectory when the provider is asked again for a curve it has answered", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps drawing the answered points while the new answer, whose first point falls after the view instant, comes in", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    let asks = 0;
    const source: PathSource = {
      paths: async (ask) => {
        asks++;
        const answered = (await pathSourceStandIn.paths(ask)) ?? [];
        if (asks === 1) return answered;
        return answered.map((a) =>
          a === undefined || a.kind === "refused"
            ? a
            : { ...a, states: a.states.slice(1) },
        );
      },
      bodies: (ask, listed) => pathSourceStandIn.bodies(ask, listed),
    };
    const unbounded = orbit(1e9);
    const answers: (OrbitTrajectory | null)[] = [];
    const stream = setupStreamFixture({ pinnedUt: 100.1, paths: source });
    function Probe() {
      answers.push(useOrbitTrajectory({ ...unbounded }));
      return null;
    }
    const view = render(
      <stream.Provider>
        <Probe />
      </stream.Provider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(answers.at(-1)?.shape).toBe("arc");
    const seenFrom = answers.length;
    // Past the quarter revolution the first answer was asked a margin beyond, so it no longer reaches the arc's end and the curve is asked for again.
    act(() => stream.store.clock.scrubTo(900.1));
    view.rerender(
      <stream.Provider>
        <Probe />
      </stream.Provider>,
    );
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100);
      });
    }
    expect(asks).toBeGreaterThanOrEqual(2);
    const after = answers.slice(seenFrom).map((a) => a?.shape);
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((shape) => shape === "arc")).toBe(true);
  });
});

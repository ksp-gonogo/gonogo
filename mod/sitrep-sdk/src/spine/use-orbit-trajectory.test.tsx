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

  it("holds across readings that keep the craft where the provider flies it, though the elements' own timing puts it elsewhere", async () => {
    const meanMotion = Math.sqrt(KERBIN_MU / 850_000 ** 3);
    /* A provider that has the craft round the same curve twice as fast as the elements alone would. */
    const source: PathSource = {
      paths: async (asks) =>
        (
          await pathSourceStandIn.paths(
            asks.map((ask) => ({
              ...ask,
              fromUt: undefined,
              toUt: ask.ut + 2 * (ask.toUt - ask.ut),
            })),
          )
        )?.map((answer, i) =>
          answer === undefined || answer.kind === "refused"
            ? answer
            : {
                ...answer,
                states: answer.states.map((s) => ({
                  ...s,
                  ut: asks[i].ut + (s.ut - asks[i].ut) / 2,
                })),
              },
        ),
      bodies: (ask, listed) => pathSourceStandIn.bodies(ask, listed),
    };
    const answers: (OrbitTrajectory | null)[] = [];
    const stream = setupStreamFixture({ pinnedUt: 100.1, paths: source });
    function Probe({ readAt }: Readonly<{ readAt: number }>) {
      answers.push(
        useOrbitTrajectory({
          ...orbit(),
          epoch: readAt,
          meanAnomalyAtEpoch: meanMotion * (100.1 + 2 * (readAt - 100.1)),
        }),
      );
      return null;
    }
    const view = render(
      <stream.Provider>
        <Probe readAt={100.1} />
      </stream.Provider>,
    );
    await act(async () => {});
    const answered = answers.length - 1;
    for (const at of [100.3, 100.5, 100.9]) {
      view.rerender(
        <stream.Provider>
          <Probe readAt={at} />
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

describe("useOrbitTrajectory for a craft whose elements are fitted again with every reading", () => {
  afterEach(() => vi.useRealTimers());

  /** The orbit as a later reading of a coasting craft gives it, taken at the instant on screen: the low point turned by `turn` radians and the craft the same angle back along it, with the size moved by `grow`. */
  const fitted = (turn: number, grow = 0, untilUt = 1e9) => ({
    ...orbit(untilUt),
    ecc: 0.0002,
    sma: 850_000 * (1 + grow),
    argPe: (turn * 180) / Math.PI,
    meanAnomalyAtEpoch: Math.sqrt(KERBIN_MU / 850_000 ** 3) * 100.1 - turn,
    epoch: 100.1,
  });

  function mountCounting(firstUntilUt?: number) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const counted = { asks: 0 };
    const source: PathSource = {
      paths: (ask) => {
        counted.asks++;
        return pathSourceStandIn.paths(ask);
      },
      bodies: (ask, listed) => pathSourceStandIn.bodies(ask, listed),
    };
    const answers: (OrbitTrajectory | null)[] = [];
    const stream = setupStreamFixture({ pinnedUt: 100.1, paths: source });
    function Probe({
      turn,
      grow,
      untilUt,
    }: Readonly<{ turn: number; grow?: number; untilUt?: number }>) {
      answers.push(useOrbitTrajectory(fitted(turn, grow, untilUt)));
      return null;
    }
    const view = render(
      <stream.Provider>
        <Probe turn={0} untilUt={firstUntilUt} />
      </stream.Provider>,
    );
    const reading = async (turn: number, grow?: number, untilUt?: number) => {
      view.rerender(
        <stream.Provider>
          <Probe turn={turn} grow={grow} untilUt={untilUt} />
        </stream.Provider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100);
      });
    };
    return { counted, answers, reading };
  }

  it("asks once while each reading puts the craft on the curve already answered", async () => {
    const { counted, answers, reading } = mountCounting();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(counted.asks).toBe(1);
    /* Each reading turns the low point by a tenth of a degree and moves the size by two parts in a million, as a craft in a near-circular orbit about a moon reads a second apart. */
    for (let i = 1; i <= 10; i++) await reading(-0.002 * i, 2e-6 * i);
    expect(counted.asks).toBe(1);
    expect(answers.at(-1)?.shape).toBe("arc");
  });

  it("asks once for readings taken before the instant on screen, answered from the provider's point before that instant", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    let asks = 0;
    /* A provider with points of its own answers a start between two of them from the one before it. */
    const source: PathSource = {
      paths: async (asked) => {
        asks++;
        const whole = await pathSourceStandIn.paths(
          asked.map((ask) => ({ ...ask, fromUt: undefined })),
        );
        return whole?.map((answer, i) => {
          const from = asked[i].fromUt;
          if (answer === undefined || answer.kind === "refused") return answer;
          if (from === undefined) return answer;
          const after = answer.states.findIndex((s) => s.ut > from);
          return {
            ...answer,
            states: answer.states.slice(
              Math.max((after < 0 ? answer.states.length : after) - 1, 0),
            ),
          };
        });
      },
      bodies: (ask, listed) => pathSourceStandIn.bodies(ask, listed),
    };
    const answers: (OrbitTrajectory | null)[] = [];
    const stream = setupStreamFixture({ pinnedUt: 100.1, paths: source });
    /* Each reading's epoch is 0.26 s before the instant it is drawn at. */
    const read = (n: number) => ({
      ...fitted(-0.002 * n, 2e-6 * n, 470.1 + 1.04 * n),
      meanAnomalyAtEpoch:
        Math.sqrt(KERBIN_MU / 850_000 ** 3) * 99.84 + 0.002 * n,
      epoch: 99.84,
    });
    function Probe({ n }: Readonly<{ n: number }>) {
      answers.push(useOrbitTrajectory(read(n)));
      return null;
    }
    const view = render(
      <stream.Provider>
        <Probe n={0} />
      </stream.Provider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(asks).toBe(1);
    for (let n = 1; n <= 10; n++) {
      view.rerender(
        <stream.Provider>
          <Probe n={n} />
        </stream.Provider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100);
      });
    }
    expect(asks).toBe(1);
    expect(answers.at(-1)?.shape).toBe("arc");
  });

  it("asks again once a reading puts the craft off the curve answered", async () => {
    const { counted, reading } = mountCounting();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(counted.asks).toBe(1);
    await reading(0, 0.01);
    expect(counted.asks).toBe(2);
  });

  it("asks once while the horizon the arc ends at moves on a second with each reading", async () => {
    /* The provider's horizon stands 370 s past each reading, as it does for a craft in a low orbit of a moon, and the arc is asked up to it. */
    const { counted, answers, reading } = mountCounting(470.1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(counted.asks).toBe(1);
    for (let i = 1; i <= 10; i++)
      await reading(-0.002 * i, 2e-6 * i, 470.1 + 1.04 * i);
    expect(counted.asks).toBe(1);
    expect(answers.at(-1)?.shape).toBe("arc");
    /* With the horizon 120 s on, the answer ends more than a fifth of the arc short of it. */
    await reading(-0.022, 22e-6, 470.1 + 120);
    expect(counted.asks).toBe(2);
  });
});

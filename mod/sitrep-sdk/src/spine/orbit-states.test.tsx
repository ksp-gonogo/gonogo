// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, pathSourceStandIn, render, setupStreamFixture } from "../testing";
import { PropagationHorizonKindLike, TrajectoryKindLike } from "./kepler";
import { type OrbitStatesInput, useOrbitStates } from "./orbit-states";
import type { CoastAsk, PathSource } from "./path-source";

const KERBIN_MU = 3.5316e12;
const KERBIN_SOI = 84_159_286;

/** A path source that records each call's asks and answers as the stock provider would. */
function recording() {
  const calls: CoastAsk[][] = [];
  const source: PathSource = {
    paths: (asks) => {
      calls.push([...asks]);
      return pathSourceStandIn.paths(asks);
    },
    bodies: (ask, listed) => pathSourceStandIn.bodies(ask, listed),
  };
  return { calls, source };
}

function orbit(over: Partial<OrbitStatesInput> = {}): OrbitStatesInput {
  return {
    referenceBodyIndex: 1,
    sma: 700_000,
    ecc: 0.01,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    epoch: 0,
    mu: KERBIN_MU,
    ...over,
  };
}

function mount(orbits: OrbitStatesInput[], source: PathSource, ut = 100) {
  const fixture = setupStreamFixture({ pinnedUt: ut, paths: source });
  const seen: ReturnType<typeof useOrbitStates>[] = [];
  function Probe() {
    seen.push(useOrbitStates(orbits, ut));
    return null;
  }
  const { unmount } = render(
    <fixture.Provider>
      <Probe />
    </fixture.Provider>,
  );
  fixture.subscribe("trackingStation.bodies");
  act(() => {
    fixture.emit("trackingStation.bodies", {
      bodies: [
        {
          index: 0,
          name: "Kerbol",
          parentIndex: null,
          radius: 261_600_000,
          gravParameter: 1.1723328e18,
          orbit: null,
        },
        {
          index: 1,
          name: "Kerbin",
          parentIndex: 0,
          radius: 600_000,
          gravParameter: KERBIN_MU,
          sphereOfInfluence: KERBIN_SOI,
          orbit: {
            sma: 13_599_840_256,
            ecc: 0,
            inc: 0,
            lan: 0,
            argPe: 0,
            meanAnomalyAtEpoch: 0,
            epoch: 0,
          },
        },
      ],
    });
  });
  return { seen, unmount };
}

/* The table and its gap between new curves are the page's, so each test starts a gap's length after the last. */
let wallMs = 0;
beforeEach(() => {
  wallMs += 60_000;
  vi.spyOn(performance, "now").mockImplementation(() => wallMs);
});
afterEach(async () => {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  });
  vi.restoreAllMocks();
});

describe("useOrbitStates", () => {
  it("asks for every orbit in one call, and answers each from the provider's path", async () => {
    const { calls, source } = recording();
    const low = orbit();
    const high = orbit({ sma: 2_000_000, lan: 40 });
    const { seen } = mount([low, high], source);
    await act(async () => {});
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(2);
    const states = seen[seen.length - 1];
    const a = states.stateAt(low, 150);
    const b = states.stateAt(high, 150);
    if (a === null || b === null) throw new Error("unanswered");
    const ra = Math.hypot(...a.position);
    expect(ra).toBeGreaterThan(700_000 * 0.99 - 1);
    expect(ra).toBeLessThan(700_000 * 1.01 + 1);
    const rb = Math.hypot(...b.position);
    expect(rb).toBeGreaterThan(2_000_000 * 0.99 - 1);
    expect(rb).toBeLessThan(2_000_000 * 1.01 + 1);
  });

  it("asks at once for a reader that mounts after the last one left, however recent its ask", async () => {
    const { calls, source } = recording();
    const first = mount([orbit({ lan: 61 })], source);
    await act(async () => {});
    expect(calls).toHaveLength(1);
    first.unmount();
    mount([orbit({ lan: 62 })], source);
    await act(async () => {});
    expect(calls).toHaveLength(2);
  });

  it("asks once for an orbit whose epoch is after the view instant", async () => {
    const { calls, source } = recording();
    mount([orbit({ lan: 13, epoch: 500 })], source);
    for (let i = 0; i < 5; i++) await act(async () => {});
    expect(calls).toHaveLength(1);
  });

  it("stops at the provider's stated horizon where it comes first", async () => {
    const { calls, source } = recording();
    mount(
      [
        orbit({
          lan: 75,
          horizon: {
            kind: PropagationHorizonKindLike.Until,
            trajectoryKind: TrajectoryKindLike.Integrated,
            untilUt: 160,
          },
        }),
      ],
      source,
    );
    await act(async () => {});
    expect(calls[0]?.[0]?.toUt).toBe(160);
  });

  it("asks nothing for an escaping orbit about a body that states no sphere and no horizon", async () => {
    const { calls, source } = recording();
    mount(
      [orbit({ referenceBodyIndex: 0, sma: -2_000_000, ecc: 1.5 })],
      source,
    );
    await act(async () => {});
    expect(calls).toHaveLength(0);
  });
});

describe("useOrbitStates with a provider that refuses", () => {
  it("asks once for a curve the provider would not answer, and has no state for it", async () => {
    const calls: number[] = [];
    const refusing: PathSource = {
      paths: (asks) => {
        calls.push(asks.length);
        return Promise.resolve(
          asks.map(() => ({
            kind: "refused" as const,
            refusal: "No path.",
            stillWorking: false,
          })),
        );
      },
      bodies: () =>
        Promise.resolve({ kind: "refused" as const, refusal: "No." }),
    };
    const refused = orbit({ lan: 123 });
    const { seen } = mount([refused], refusing);
    for (let i = 0; i < 5; i++) await act(async () => {});
    expect(calls).toEqual([1]);
    expect(seen[seen.length - 1].stateAt(refused, 150)).toBeNull();
  });

  it("asks once for a curve refused with where the provider holds from, and has no state for it", async () => {
    const calls: number[] = [];
    const refusing: PathSource = {
      paths: (asks) => {
        calls.push(asks.length);
        return Promise.resolve(
          asks.map(() => ({
            kind: "refused" as const,
            refusal: "Nothing is held that early.",
            stillWorking: false,
            knownFromUt: 120,
          })),
        );
      },
      bodies: () =>
        Promise.resolve({ kind: "refused" as const, refusal: "No." }),
    };
    const refused = orbit({ lan: 124 });
    const { seen } = mount([refused], refusing);
    for (let i = 0; i < 5; i++) await act(async () => {});
    expect(calls).toEqual([1]);
    expect(seen[seen.length - 1].stateAt(refused, 150)).toBeNull();
  });
});

describe("useOrbitStates with a provider whose first state falls after the instant asked from", () => {
  it("asks once for a curve it has answered, and has no state until the first one", async () => {
    const calls: CoastAsk[][] = [];
    const lateStart: PathSource = {
      paths: async (asks) => {
        calls.push([...asks]);
        const answers = (await pathSourceStandIn.paths(asks)) ?? [];
        return answers.map((answer) =>
          answer?.kind === "refused" || answer === undefined
            ? answer
            : { ...answer, states: answer.states.slice(1) },
        );
      },
      bodies: (ask, listed) => pathSourceStandIn.bodies(ask, listed),
    };
    const craft = orbit({ lan: 211 });
    const { seen } = mount([craft], lateStart);
    for (let i = 0; i < 5; i++) await act(async () => {});
    expect(calls).toHaveLength(1);
    expect(seen[seen.length - 1].stateAt(craft, 100)).toBeNull();
  });
});

describe("useOrbitStates for a craft whose path leaves its body's sphere", () => {
  /** Long enough for the bodies, and the sphere they state, to have arrived. */
  const settled = () =>
    act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    });

  /** A provider that flies the craft straight out from 5000 km at `speed` from the instant asked. */
  function straightOut(speed: number) {
    const calls: CoastAsk[][] = [];
    const source: PathSource = {
      paths: (asks) => {
        calls.push([...asks]);
        return Promise.resolve(
          asks.map((ask) => {
            const from = ask.fromUt ?? ask.ut;
            const step = (ask.toUt - from) / (ask.maxPoints - 1);
            return {
              kind: "analytic" as const,
              centreBodyIndex: ask.bodyIndex,
              states: Array.from({ length: ask.maxPoints }, (_, i) => ({
                ut: from + step * i,
                pos: [5_000_000 + speed * step * i, 0, 0] as const,
                vel: [speed, 0, 0] as const,
              })),
            };
          }),
        );
      },
      bodies: (ask, listed) => pathSourceStandIn.bodies(ask, listed),
    };
    return { calls, source, edgeUt: 100 + (KERBIN_SOI - 5_000_000) / speed };
  }

  /* The elements alone put this craft at the edge about 60 000 s on. */
  it.each([
    ["later", 1000, 311],
    ["sooner", 2000, 312],
  ])("has the craft up to the edge the provider flies it to, %s than its elements would", async (_when, speed, lan) => {
    const { calls, source, edgeUt } = straightOut(speed);
    const craft = orbit({ sma: -2_000_000, ecc: 1.5, lan });
    const { seen } = mount([craft], source);
    await settled();
    expect(calls).toHaveLength(1);
    const states = seen[seen.length - 1];
    const before = states.stateAt(craft, edgeUt - 10);
    expect(before?.position[0]).toBeCloseTo(KERBIN_SOI - 10 * speed, 0);
    expect(states.stateAt(craft, edgeUt + 10)).toBeNull();
    expect(states.stateAt(craft, edgeUt + 5000)).toBeNull();
  });

  it("has no state for a path that comes back inside the sphere it left", async () => {
    const source: PathSource = {
      paths: (asks) =>
        Promise.resolve(
          asks.map((ask) => ({
            kind: "analytic" as const,
            centreBodyIndex: ask.bodyIndex,
            states: [
              [0.5, 1000],
              [0.9, 1000],
              [1.1, 1000],
              [0.9, -1000],
              [0.5, -1000],
            ].map(([share, speed], i) => ({
              ut: 100 + i * 100,
              pos: [KERBIN_SOI * share, 0, 0] as const,
              vel: [speed, 0, 0] as const,
            })),
          })),
        ),
      bodies: (ask, listed) => pathSourceStandIn.bodies(ask, listed),
    };
    const craft = orbit({ sma: 60_000_000, ecc: 0.8, lan: 313 });
    const { seen } = mount([craft], source);
    await settled();
    const states = seen[seen.length - 1];
    expect(states.stateAt(craft, 200)).not.toBeNull();
    expect(states.stateAt(craft, 450)).toBeNull();
  });

  it("has the craft on its way in from the sphere's edge, where its first state rounds to just outside", async () => {
    const source: PathSource = {
      paths: (asks) =>
        Promise.resolve(
          asks.map((ask) => ({
            kind: "analytic" as const,
            centreBodyIndex: ask.bodyIndex,
            states: [0, 100, 200].map((after) => ({
              ut: 100 + after,
              pos: [KERBIN_SOI + 1 - 1000 * after, 0, 0] as const,
              vel: [-1000, 0, 0] as const,
            })),
          })),
        ),
      bodies: (ask, listed) => pathSourceStandIn.bodies(ask, listed),
    };
    const craft = orbit({ sma: -2_000_000, ecc: 1.5, lan: 314 });
    const { seen } = mount([craft], source);
    await settled();
    const states = seen[seen.length - 1];
    expect(states.stateAt(craft, 100)).not.toBeNull();
    expect(states.stateAt(craft, 150)).not.toBeNull();
  });

  it("does not ask again for a craft that has left", async () => {
    const { calls, source, edgeUt } = straightOut(1000);
    const craft = orbit({ sma: -2_000_000, ecc: 1.5, lan: 315 });
    const first = mount([craft], source);
    await settled();
    expect(calls).toHaveLength(1);
    first.unmount();
    mount([craft], source, edgeUt * 100);
    await settled();
    expect(calls).toHaveLength(1);
  });
});

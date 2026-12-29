// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type OrbitPatch, TransitionType } from "../__generated__/contract";
import { act, pathSourceStandIn, render, setupStreamFixture } from "../testing";
import { wrapTypePayload } from "../wrap-units";
import samples from "./__fixtures__/circular-orbit-samples.json";
import { deriveCelestialFacts } from "./celestial-facts";
import { elementsFromState } from "./elements-from-state";
import { TrajectoryKindLike } from "./kepler";
import { buildElements } from "./kepler-reckoning";
import { useOrbitStates } from "./orbit-states";
import { type PathSource, setPathSource } from "./path-source";
import { seedAtEpoch } from "./state-at-epoch";
import { useOrbitTrajectory } from "./use-orbit-trajectory";
import { usePatchChain } from "./use-patch-chain";

/*
 * Forty seconds of the real thing, a reading about once a second: a craft
 * coasting on a circular, equatorial 100 km orbit, whose node and low point
 * wander by degrees from one reading to the next because such an orbit has
 * neither.
 */
type Reading = (typeof samples)[number]["orbit"];
const START = samples[0].at;
const TICK_MS = 50;

const FACTS = deriveCelestialFacts([
  {
    index: 1,
    name: "Kerbin",
    parentIndex: undefined,
    gravParameter: { magnitude: 3.5316e12 },
  },
] as never);

type Change = (orbit: Reading, i: number) => Reading;

const coasting: Change = (orbit) => orbit;
/**
 * The readings of a craft pushed along its way at `metresPerSecond2` from the
 * first recorded one on, its place moving on without a jump as a real one does.
 */
function pushed(metresPerSecond2: number): Change {
  const first = samples[0].orbit;
  const seed = seedAtEpoch(buildElements(first));
  if (seed === null) throw new Error("the recording places its craft nowhere");
  let [pos, vel] = [[...seed.pos], [...seed.vel]];
  let ut = seed.ut;
  const step = 0.01;
  const readings = samples.map(({ orbit }) => {
    while (ut + step / 2 < orbit.epoch) {
      const far = Math.hypot(...pos);
      const fast = Math.hypot(...vel);
      vel = vel.map(
        (v, k) =>
          v +
          step *
            ((-first.mu * pos[k]) / far ** 3 + (metresPerSecond2 * v) / fast),
      );
      pos = pos.map((x, k) => x + step * vel[k]);
      ut += step;
    }
    const e = elementsFromState(
      { position: pos as never, velocity: vel as never },
      first.mu,
      orbit.epoch,
    );
    const deg = 180 / Math.PI;
    return {
      ...orbit,
      ...e,
      inc: e.inc * deg,
      lan: e.lan * deg,
      argPe: e.argPe * deg,
    };
  });
  return (_orbit, i) => readings[i];
}

/** About what an oblate body or a near moon does to a low orbit. */
const pulled = pushed(0.01);
const thrusting = pushed(20);

/** A provider that answers `ms` after it is asked, and how often it was asked. */
function slowly(ms: number) {
  const calls: number[] = [];
  const source: PathSource = {
    ...pathSourceStandIn,
    paths: (asks) => {
      calls.push(asks[0].ut);
      return new Promise((resolve) =>
        setTimeout(() => resolve(pathSourceStandIn.paths(asks)), ms),
      );
    },
  };
  return { source, calls };
}

const HOOKS = {
  curve: (orbit: Reading) =>
    useOrbitTrajectory({
      ...orbit,
      horizon: { kind: 1, trajectoryKind: TrajectoryKindLike.Integrated },
    } as never)?.shape === "arc",
  states: (orbit: Reading, ut: number) =>
    useOrbitStates([orbit], ut).stateAt(orbit, ut) !== null,
  chain: (orbit: Reading, ut: number) => {
    const chain = usePatchChain({
      patches: [patchOf(orbit)],
      frameBodyName: "Kerbin",
      facts: FACTS,
      ut: Math.floor(ut),
    });
    return (chain?.arcs[0]?.points.length ?? 0) > 2;
  },
};

/** The orbit as the first leg of a chain that meets another body at a fixed instant. */
function patchOf(orbit: Reading): OrbitPatch {
  return wrapTypePayload<OrbitPatch>("OrbitPatch", {
    ...orbit,
    period: 1958,
    startUt: START - 10,
    endUt: START + 1500,
    patchStartTransition: TransitionType.Initial,
    patchEndTransition: TransitionType.Encounter,
    peA: 100_000,
    apA: 100_000,
    referenceBody: "Kerbin",
    semiLatusRectum: orbit.sma,
    semiMinorAxis: orbit.sma,
    closestEncounterBody: null,
  } as never);
}

function scene(hook: keyof typeof HOOKS, source: PathSource, change: Change) {
  const fixture = setupStreamFixture({ pinnedUt: START, paths: source });
  let flown = change;
  let orbit = flown(samples[0].orbit, 0);
  let ut = START;
  let drawnNow = false;
  const useHook = HOOKS[hook];
  function Probe() {
    drawnNow = useHook(orbit, ut);
    return null;
  }
  const shown = () => (
    <fixture.Provider>
      <Probe />
    </fixture.Provider>
  );
  const view = render(shown());
  const drawn: { at: number; drawn: boolean }[] = [];
  return {
    drawn,
    /** Plays the recording with the clock moving between its readings. */
    play: async (seconds: number) => {
      const until = ut + seconds;
      while (ut < until) {
        ut += TICK_MS / 1000;
        const next = samples.filter((s) => s.at <= ut).length - 1;
        orbit = flown(samples[next].orbit, next);
        await act(async () => {
          fixture.store.clock.scrubTo(ut);
          view.rerender(shown());
          await vi.advanceTimersByTimeAsync(TICK_MS);
        });
        drawn.push({ at: ut, drawn: drawnNow });
      }
    },
    fly: (another: Change) => {
      flown = another;
    },
    quickload: () => {
      fixture.store.clock.observeSample(ut, ut, 1);
      fixture.store.clock.scrubTo(ut);
    },
    share: (after: number) => {
      const since = drawn.filter((d) => d.at >= after);
      return since.filter((d) => d.drawn).length / since.length;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  act(() => setPathSource(undefined));
});

const EACH = (["curve", "states", "chain"] as const).flatMap((hook) =>
  [20, 500, 1_200, 4_000].map((ms) => [hook, ms] as const),
);

describe("a craft's path while the provider takes its time", () => {
  it.each(
    EACH,
  )("the %s stays drawn on a circular orbit once the first answer is in, each ask taking %i ms", async (hook, ms) => {
    const { source, calls } = slowly(ms);
    const { play, share } = scene(hook, source, coasting);
    await play(35);
    expect(share(START + ms / 1000 + 0.2)).toBe(1);
    expect(calls).toHaveLength(1);
  });

  it.each(
    EACH,
  )("the %s stays drawn while other bodies pull the orbit about, each ask taking %i ms", async (hook, ms) => {
    const { source, calls } = slowly(ms);
    const { play, share } = scene(hook, source, pulled);
    await play(35);
    expect(share(START + ms / 1000 + 0.2)).toBe(1);
    expect(calls.length).toBeLessThan(35);
  });

  it.each(
    EACH,
  )("the %s stays drawn under thrust and is asked for again, each ask taking %i ms", async (hook, ms) => {
    const { source, calls } = slowly(ms);
    const { play, share } = scene(hook, source, thrusting);
    await play(35);
    expect(share(START + ms / 1000 + 0.2)).toBe(1);
    /* One ask at a time, the next as the last lands, and never two in a second. */
    const most = 35 / Math.max(1, ms / 1000);
    expect(calls.length).toBeGreaterThan(most / 2);
    expect(calls.length).toBeLessThanOrEqual(most + 1);
  });

  /** The first ask is out until a second in; what changes at half a second makes its answer another flight's. */
  const outdated = async (
    hook: keyof typeof HOOKS,
    change: (played: ReturnType<typeof scene>) => void,
  ) => {
    const played = scene(hook, slowly(1_000).source, coasting);
    await played.play(0.5);
    act(() => change(played));
    await played.play(1.3);
    expect(played.share(START)).toBe(0);
    await played.play(2);
    expect(played.share(START + 2.3)).toBe(1);
  };

  it.each([
    "curve",
    "states",
    "chain",
  ] as const)("the %s is not drawn from an answer about the craft flown before", (hook) =>
    outdated(hook, ({ fly }) =>
      fly(() => ({ ...samples[0].orbit, sma: 1_050_000 })),
    ));

  it.each([
    "curve",
    "states",
    "chain",
  ] as const)("the %s is not drawn from what the provider before was still asked", (hook) =>
    outdated(hook, () => setPathSource(slowly(1_000).source)));

  /* A state is read by the craft's place at an instant, which is as true after a load as before it, so it is not among these. */
  it.each([
    "curve",
    "chain",
  ] as const)("the %s is not drawn from an answer asked for before a quickload", (hook) =>
    outdated(hook, ({ quickload }) => quickload()));

  it.each([
    "curve",
    "chain",
  ] as const)("the %s stays drawn while the provider is still working on the next", async (hook) => {
    const { source, calls } = slowly(400);
    const busy: PathSource = {
      ...source,
      paths: async (asks) => {
        const answers = await source.paths(asks);
        return calls.length === 1
          ? answers
          : asks.map(() => ({
              kind: "refused" as const,
              refusal: "Still integrating.",
              stillWorking: true,
            }));
      },
    };
    const { play, share } = scene(hook, busy, thrusting);
    await play(10);
    expect(share(START + 0.6)).toBe(1);
    expect(calls.length).toBeGreaterThan(5);
    expect(calls.length).toBeLessThan(10);
  });
});

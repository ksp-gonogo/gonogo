import type { buildElements } from "@ksp-gonogo/sitrep-client";
import { act, renderHook } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { useOrbitImpactSeconds } from "./useOrbitImpact";

/** How often the Landing widget asks the provider for the path of the craft's coast. */

const COMMAND = "vessel.trajectory.fromLastKnown";
const UT = 4_700;
const RADIUS = 600_000;

type Elements = ReturnType<typeof buildElements>;

const ORBIT: Elements = {
  sma: 702_519.97,
  ecc: 0.003123,
  inc: 0.0017,
  lan: 3.02,
  argPe: 1.57,
  meanAnomalyAtEpoch: 1.2,
  epoch: UT,
  mu: 3.5316e12,
};

const meanMotion = Math.sqrt(ORBIT.mu / ORBIT.sma ** 3);

/** The same coast as the game reads it again `after` seconds on: its epoch moved, and every figure off in its last digits. */
function readAgain(after: number, i: number): Elements {
  const wobble = i % 2 === 0 ? 1 : -1;
  return {
    ...ORBIT,
    sma: ORBIT.sma * (1 + wobble * 7e-11),
    ecc: ORBIT.ecc + wobble * 7e-11,
    inc: ORBIT.inc + wobble * 6e-12,
    lan: ORBIT.lan + wobble * 8e-9,
    argPe: ORBIT.argPe - wobble * 8e-9,
    meanAnomalyAtEpoch:
      ORBIT.meanAnomalyAtEpoch + meanMotion * after + wobble * 9e-9,
    epoch: UT + after,
  };
}

/** A path that comes down through the surface 100 s after `UT`. */
const COMES_DOWN = {
  solved: true,
  path: {
    solved: true,
    centreBodyIndex: 1,
    states: [
      { ut: UT, x: RADIUS + 50_000, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
      { ut: UT + 200, x: RADIUS - 50_000, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
    ],
  },
};

function mount(answers: (asks: number) => unknown = () => COMES_DOWN) {
  const fixture = setupStreamFixture({ pinnedUt: UT, suspendFrames: true });
  const asked: unknown[] = [];
  fixture.transport.setCommandHandler((command, args) => {
    if (command !== COMMAND) return undefined;
    asked.push(args);
    return answers(asked.length);
  });
  /* Every figure the hook returned, render by render, since a blank can last one render. */
  const drawn: (number | null)[] = [];
  const hook = renderHook(
    (elements: Elements) => {
      const { seconds } = useOrbitImpactSeconds({
        elements,
        referenceBodyIndex: 1,
        bodyRadius: RADIUS,
        viewUt: UT,
        enabled: true,
      });
      drawn.push(seconds);
      return seconds;
    },
    { wrapper: fixture.Provider, initialProps: ORBIT },
  );
  /** Lets `ms` of real time pass, with each reply delivered as it comes. */
  const pass = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  return { ...hook, asked, drawn, pass };
}

describe("useOrbitImpactSeconds", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks once for a coast the game reads again and again, and keeps its figure", async () => {
    const { rerender, result, asked, pass } = mount();
    await pass(100);

    for (let i = 1; i <= 16; i += 1) {
      rerender(readAgain(i * 0.25, i));
      await pass(250);
      expect(result.current).toBeCloseTo(100, 0);
    }

    expect(asked).toHaveLength(1);
  });

  it("asks no more than once a second while a burn changes the orbit", async () => {
    const { rerender, asked, pass } = mount();
    await pass(100);

    for (let i = 1; i <= 30; i += 1) {
      rerender({ ...ORBIT, sma: ORBIT.sma + i * 500 });
      await pass(100);
    }

    expect(asked.length).toBeLessThanOrEqual(4);
    expect(asked.length).toBeGreaterThanOrEqual(3);
  });

  it("asks about the orbit a burn ended on, though no later reading changes it", async () => {
    const { rerender, result, asked, pass } = mount();
    await pass(100);

    rerender({ ...ORBIT, sma: ORBIT.sma - 5_000 });
    await pass(1_500);

    expect(asked).toHaveLength(2);
    expect(result.current).toBeCloseTo(100, 0);
  });

  it("is one coast where a near-circular orbit's periapsis swings round it", async () => {
    const { rerender, asked, pass } = mount();
    const round = { ...ORBIT, ecc: 1e-9 };
    rerender(round);
    await pass(1_500);
    const before = asked.length;

    rerender({
      ...round,
      argPe: round.argPe + 1,
      meanAnomalyAtEpoch: round.meanAnomalyAtEpoch - 1,
    });
    await pass(1_500);

    expect(asked).toHaveLength(before);
  });

  it("asks again when the orbit's plane turns", async () => {
    const { rerender, asked, pass } = mount();
    await pass(1_500);

    rerender({ ...ORBIT, inc: ORBIT.inc + 0.01 });
    await pass(100);

    expect(asked).toHaveLength(2);
  });

  /* A reading whose plane is read a little differently, with the same apsides: another ask, of an orbit no push has changed. */
  const nudged = { ...ORBIT, inc: ORBIT.inc + 1e-4 };

  it.each([
    ["is still on its way", () => new Promise(() => {})],
    [
      "says the provider is still working",
      () => ({ solved: false, stillWorking: true, refusal: "Ask again." }),
    ],
  ])("keeps its figure on a coast with unchanged apsides while the next answer %s", async (_, later) => {
    const { rerender, drawn, asked, pass } = mount((asks) =>
      asks === 1 ? COMES_DOWN : later(),
    );
    await pass(1_500);
    const from = drawn.length;

    rerender(nudged);
    await pass(500);

    expect(asked.length).toBeGreaterThan(1);
    expect(drawn.slice(from)).not.toContain(null);
  });

  it("draws no figure for a coast whose apsides a burn has changed until it is answered", async () => {
    const { rerender, result, pass } = mount((asks) =>
      asks === 1 ? COMES_DOWN : new Promise(() => {}),
    );
    /* Inside the second after the first ask, so no new ask is out yet. */
    await pass(100);

    rerender({ ...ORBIT, sma: ORBIT.sma - 5_000 });

    expect(result.current).toBeNull();
    await pass(100);
  });
});

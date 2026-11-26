// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { act, renderHook, waitFor } from "../testing";
import { solve } from "./kepler";
import { buildElements, type WireOrbitElements } from "./kepler-reckoning";
import { type CoastAsk, type PathSource, setPathSource } from "./path-source";
import { useOrbitSolveAt } from "./use-orbit-solve-at";

const MU = 3.5316e12;
const orbit: WireOrbitElements & { referenceBodyIndex: number } = {
  sma: { magnitude: 2_000_000 },
  ecc: { magnitude: 0.3 },
  inc: { magnitude: 20 },
  lan: { magnitude: 40 },
  argPe: { magnitude: 60 },
  meanAnomalyAtEpoch: { magnitude: 0.7 },
  epoch: { magnitude: 100 },
  mu: { magnitude: MU },
  referenceBodyIndex: 1,
};
const at = (seconds: number) => ({ magnitude: seconds, unit: "ut" }) as never;

function provider() {
  const asks: CoastAsk[] = [];
  const source: PathSource = {
    paths: async (batch) => {
      asks.push(...batch);
      return batch.map((ask) => {
        const state = solve(buildElements(orbit), ask.toUt);
        return {
          kind: "analytic" as const,
          centreBodyIndex: ask.bodyIndex,
          states: [
            { ut: ask.ut, pos: ask.pos, vel: ask.vel },
            { ut: ask.toUt, pos: state.position, vel: state.velocity },
          ],
        };
      });
    },
    bodies: async () => {
      throw new Error("not asked");
    },
  };
  return { source, asks };
}

afterEach(async () => {
  await act(async () => setPathSource(undefined));
});

describe("useOrbitSolveAt", () => {
  it("is undefined while the provider is asked, then holds the figures it gave", async () => {
    const { source, asks } = provider();
    setPathSource(source);
    const { result } = renderHook(() =>
      useOrbitSolveAt(orbit, at(1_900), 600_000),
    );
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toBeDefined());
    expect(asks).toHaveLength(1);
    expect(result.current).toMatchObject({
      solve: { period: expect.any(Number) },
    });
  });

  it("never shows an answer for another instant, and asks again for it", async () => {
    const { source, asks } = provider();
    setPathSource(source);
    const { result, rerender } = renderHook(
      ({ ut }: { ut: number }) => useOrbitSolveAt(orbit, at(ut), 600_000),
      { initialProps: { ut: 1_900 } },
    );
    await waitFor(() => expect(result.current).toBeDefined());
    rerender({ ut: 2_400 });
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toBeDefined());
    expect(asks).toHaveLength(2);
    expect(asks[1].toUt).toBe(2_400);
  });

  it("says not known with the reason when no provider is elected", async () => {
    const { result } = renderHook(() =>
      useOrbitSolveAt(orbit, at(1_900), 600_000),
    );
    await waitFor(() =>
      expect(result.current).toEqual({
        notKnown: "nothing is set to work out where the craft goes",
      }),
    );
  });

  it("is undefined for no orbit or no instant, and asks nothing", async () => {
    const { source, asks } = provider();
    setPathSource(source);
    const none = renderHook(() => useOrbitSolveAt(null, at(1_900), 600_000));
    const noTime = renderHook(() => useOrbitSolveAt(orbit, undefined, 600_000));
    await act(async () => {});
    expect(none.result.current).toBeUndefined();
    expect(noTime.result.current).toBeUndefined();
    expect(asks).toHaveLength(0);
  });
});

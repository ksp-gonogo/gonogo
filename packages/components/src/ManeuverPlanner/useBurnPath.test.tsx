import type { PathSource } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { act, renderHook } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BurnPathSeed } from "./burnPath";
import { useBurnPath } from "./useBurnPath";

const NOW = 1_000_000;

const PARKED: BurnPathSeed = {
  ut: NOW,
  mu: 3.5316e12,
  orbitedIndex: 1,
  sma: 700_000,
  ecc: 0.001,
  inclination: 0,
  lan: 0,
  argPe: 0,
  trueAnomaly: 10,
};

/** The two-body source, answering a path only after `ms`. */
function slowSource(ms: number): PathSource & { asks: number } {
  const source = {
    ...keplerSource,
    asks: 0,
    paths: async (...args: Parameters<PathSource["paths"]>) => {
      source.asks++;
      await new Promise((resolve) => setTimeout(resolve, ms));
      return keplerSource.paths(...args);
    },
  };
  return source;
}

/** A burn a minute ahead of a view clock that passes half a second at a time, over an orbit `drift` metres larger at each step. */
function fly(source: PathSource) {
  let steps = 0;
  let orbit = PARKED;
  const props = () => ({
    seed: { ...orbit, ut: NOW + steps / 2 },
    burnUt: NOW + steps / 2 + 60,
  });
  const hook = renderHook((p) => useBurnPath(p.seed, p.burnUt, source), {
    initialProps: props(),
  });
  const kinds: string[] = [];
  const pass = async (n: number, drift = 0) => {
    for (let i = 0; i < n; i++) {
      await act(() => vi.advanceTimersByTimeAsync(500));
      steps++;
      orbit = { ...orbit, sma: orbit.sma + drift };
      hook.rerender(props());
      kinds.push(hook.result.current.kind);
    }
  };
  const change = (over: Partial<BurnPathSeed>) => {
    orbit = { ...orbit, ...over };
    hook.rerender(props());
  };
  return { hook, pass, change, kinds };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a burn path from a slow provider", () => {
  it("settles and stays settled while the orbit's elements drift", async () => {
    const source = slowSource(900);
    const { pass, kinds } = fly(source);
    await pass(120, 3);
    expect(kinds.slice(3).every((k) => k === "ready")).toBe(true);
    expect(source.asks).toBeGreaterThan(1);
    expect(source.asks).toBeLessThanOrEqual(12);
  });

  it("asks once for an orbit that only carries numeric noise", async () => {
    const source = slowSource(900);
    const { pass, change } = fly(source);
    await pass(4);
    for (let i = 0; i < 40; i++) {
      change({ sma: PARKED.sma + (i % 2) });
      await pass(1);
    }
    expect(source.asks).toBe(1);
  });

  it("drops the answer at once when the orbit changes, and settles on the new one", async () => {
    const source = slowSource(900);
    const { pass, change, hook } = fly(source);
    await pass(4);
    change({ sma: 750_000 });
    expect(hook.result.current.kind).toBe("waiting");
    await pass(4);
    expect(hook.result.current.kind).toBe("ready");
    expect(source.asks).toBe(2);
  });
});

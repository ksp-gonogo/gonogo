import type { ParsedManeuverNode } from "@ksp-gonogo/data";
import { act, renderHook } from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CompletedEntry,
  computeCompletionUpdate,
  useBurnCompletionTracker,
} from "./BurnCompletionTracker";
import {
  type BurnContext,
  type BurnWatch,
  type OrbitShape,
  orbitShape,
} from "./burnFlown";

const BEFORE: OrbitShape = orbitShape(700_000, 0.01, 0);
const AFTER: OrbitShape = orbitShape(900_000, 0.2, 0);

function node(
  over: Partial<ParsedManeuverNode> & { target?: OrbitShape } = {},
): ParsedManeuverNode {
  const { target, ...rest } = over;
  const t = target ?? AFTER;
  return {
    id: "0",
    UT: 1000,
    deltaV: [0, 0, 30],
    frame: null,
    deltaVMagnitude: 30,
    deltaVRemaining: null,
    ignitionUt: 990,
    cutoffUt: 1010,
    orbitPatches: [
      {
        sma: t.sma,
        ecc: t.ecc,
        inc: t.inc,
      },
    ] as never,
    ...rest,
  };
}

const ctx = (over: Partial<BurnContext>): BurnContext => ({
  nowUt: 500,
  current: BEFORE,
  thrust: { thrusting: false, lastThrustEndUt: null },
  ...over,
});

const AFTER_BURN = ctx({
  nowUt: 1012,
  current: AFTER,
  thrust: { thrusting: false, lastThrustEndUt: 1009 },
});

describe("computeCompletionUpdate", () => {
  it("does nothing while the burn has not been flown", () => {
    const current = new Map<number, CompletedEntry>();
    const watches = new Map<number, BurnWatch>();
    const result = computeCompletionUpdate(
      current,
      [node()],
      watches,
      ctx({}),
      1000,
    );
    expect(result).toBe(current);
    expect(watches.get(1000)?.mismatchSeen).toBe(true);
  });

  it("marks a node complete once its burn was flown", () => {
    const current = new Map<number, CompletedEntry>();
    const watches = new Map<number, BurnWatch>();
    const planned = node();
    computeCompletionUpdate(current, [planned], watches, ctx({}), 1000);
    computeCompletionUpdate(
      current,
      [planned],
      watches,
      ctx({
        nowUt: 995,
        thrust: { thrusting: true, lastThrustEndUt: null },
      }),
      1500,
    );
    const result = computeCompletionUpdate(
      current,
      [planned],
      watches,
      AFTER_BURN,
      2000,
    );
    expect(result.get(1000)).toEqual({ snapshot: planned, completedAt: 2000 });
  });

  it("never completes a node trimmed under the old half-metre threshold", () => {
    const current = new Map<number, CompletedEntry>();
    const watches = new Map<number, BurnWatch>();
    computeCompletionUpdate(current, [node()], watches, ctx({}), 1000);
    const trimmed = node({
      deltaV: [0, 0, 0.3],
      deltaVMagnitude: 0.3,
      target: orbitShape(700_100, 0.01, 0),
    });
    computeCompletionUpdate(current, [trimmed], watches, ctx({}), 1100);
    const result = computeCompletionUpdate(
      current,
      [trimmed],
      watches,
      ctx({
        nowUt: 1012,
        thrust: { thrusting: false, lastThrustEndUt: 1009 },
      }),
      1200,
    );
    expect(result).toBe(current);
  });

  it("never completes a node whose time passed with no thrust", () => {
    const current = new Map<number, CompletedEntry>();
    const watches = new Map<number, BurnWatch>();
    computeCompletionUpdate(current, [node()], watches, ctx({}), 1000);
    const result = computeCompletionUpdate(
      current,
      [node()],
      watches,
      ctx({ nowUt: 1012 }),
      2000,
    );
    expect(result).toBe(current);
  });

  it("never completes a burn stopped short of its orbit", () => {
    const current = new Map<number, CompletedEntry>();
    const watches = new Map<number, BurnWatch>();
    computeCompletionUpdate(current, [node()], watches, ctx({}), 1000);
    const result = computeCompletionUpdate(
      current,
      [node()],
      watches,
      ctx({
        nowUt: 1012,
        current: orbitShape(800_000, 0.1, 0),
        thrust: { thrusting: false, lastThrustEndUt: 1004 },
      }),
      2000,
    );
    expect(result).toBe(current);
  });

  it("uses UT as the stable key across KSP renumbering", () => {
    const current = new Map<number, CompletedEntry>();
    const watches = new Map<number, BurnWatch>();
    computeCompletionUpdate(current, [node({ id: "0" })], watches, ctx({}), 1);
    computeCompletionUpdate(
      current,
      [node({ id: "1" })],
      watches,
      ctx({
        nowUt: 995,
        thrust: { thrusting: true, lastThrustEndUt: null },
      }),
      2,
    );
    const result = computeCompletionUpdate(
      current,
      [node({ id: "1" })],
      watches,
      AFTER_BURN,
      3,
    );
    expect(result.get(1000)?.snapshot.id).toBe("1");
  });

  it("forgets the watch of a node that left the plan", () => {
    const current = new Map<number, CompletedEntry>();
    const watches = new Map<number, BurnWatch>();
    computeCompletionUpdate(current, [node()], watches, ctx({}), 1);
    computeCompletionUpdate(current, [], watches, ctx({}), 2);
    expect(watches.size).toBe(0);
  });
});

describe("a node that outlives its hold", () => {
  it("is not found flown again once its watch has been dropped, while the craft stays on the new orbit", () => {
    const planned = node();
    const watches = new Map<number, BurnWatch>();
    let done: ReadonlyMap<number, CompletedEntry> = new Map();
    done = computeCompletionUpdate(done, [planned], watches, ctx({}), 1000);
    done = computeCompletionUpdate(
      done,
      [planned],
      watches,
      ctx({ nowUt: 995, thrust: { thrusting: true, lastThrustEndUt: null } }),
      1500,
    );
    done = computeCompletionUpdate(done, [planned], watches, AFTER_BURN, 2000);
    expect(done.size).toBe(1);

    // What the hold timer does once it has asked for the removal, while the node is still listed.
    done = new Map();
    watches.delete(1000);
    const again = computeCompletionUpdate(
      done,
      [planned],
      watches,
      AFTER_BURN,
      13000,
    );

    expect(again.size).toBe(0);
  });
});

describe("a quickload during the hold", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function flown(): {
    done: ReadonlyMap<number, CompletedEntry>;
    watches: Map<number, BurnWatch>;
  } {
    const planned = node();
    const watches = new Map<number, BurnWatch>();
    let done: ReadonlyMap<number, CompletedEntry> = new Map();
    done = computeCompletionUpdate(done, [planned], watches, ctx({}), 1000);
    done = computeCompletionUpdate(
      done,
      [planned],
      watches,
      ctx({ nowUt: 995, thrust: { thrusting: true, lastThrustEndUt: null } }),
      1500,
    );
    done = computeCompletionUpdate(done, [planned], watches, AFTER_BURN, 2000);
    return { done, watches };
  }

  it("does not show the reloaded node at the same UT as completed", () => {
    const { done, watches } = flown();
    expect(done.size).toBe(1);

    const reloaded = node({ id: "reloaded" });
    const next = computeCompletionUpdate(
      done,
      [reloaded],
      watches,
      ctx({ nowUt: 600 }),
      3000,
    );

    expect(next.has(1000)).toBe(false);
  });

  it("does not remove the reloaded node when the hold runs out", () => {
    vi.useFakeTimers();
    const removeNode = vi.fn();
    const preBurn = ctx({});
    const { rerender } = renderHook(
      ({ nodes, c }) => useBurnCompletionTracker(nodes, removeNode, c),
      { initialProps: { nodes: [node()], c: preBurn } },
    );
    rerender({
      nodes: [node()],
      c: ctx({
        nowUt: 995,
        thrust: { thrusting: true, lastThrustEndUt: null },
      }),
    });
    rerender({ nodes: [node()], c: AFTER_BURN });

    act(() => {
      vi.advanceTimersByTime(9_000);
    });
    rerender({ nodes: [node({ id: "reloaded" })], c: ctx({ nowUt: 600 }) });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });

    expect(removeNode).not.toHaveBeenCalled();
  });
});

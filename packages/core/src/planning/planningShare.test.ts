import type { ModeSample } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import {
  applyPlanningShareDelta,
  type PlanningShare,
  planningShareDelta,
  planningShareDeltaFromWire,
  planningToWire,
} from "./planningShare";

/** The part of the planning store's state these tests set. */
interface TestState {
  run:
    | {
        status: "ready";
        prediction: { runs: readonly object[]; centre: number };
      }
    | { status: "running" };
  predicts?: boolean;
  centre?: number;
  from?: number;
  landing?: { at: number; by: Map<string, number> };
}

type PlanningShared = PlanningShare<TestState>;

const run = (n: number) => ({
  run: n,
  samples: [n],
  track: [n],
  frames: ["host only"],
});

function shared(
  runs: readonly object[] | undefined,
  rest: Omit<TestState, "run"> = {},
): PlanningShared {
  return {
    state: {
      run: runs
        ? { status: "ready", prediction: { runs, centre: 0 } }
        : { status: "running" },
      predicts: true,
      ...rest,
    },
    output: undefined,
    resources: undefined,
    pilotEvents: undefined,
  };
}

/* What a screen that follows holds after each change is sent through JSON, as a data channel carries it. */
function through(
  held: PlanningShared | undefined,
  before: PlanningShared | undefined,
  after: PlanningShared,
): PlanningShared | undefined {
  const delta = planningShareDelta(before, after);
  if (!delta) return held;
  const wire = planningShareDeltaFromWire(
    JSON.parse(JSON.stringify(planningToWire(delta))),
  );
  return wire && applyPlanningShareDelta(held, wire);
}

describe("sharing a planning run with another screen", () => {
  it("sends the whole share to a screen that holds nothing, without the runs' frames", () => {
    const first = shared([run(0)]);
    const held = through(undefined, undefined, first);
    expect(held?.state.run).toEqual({
      status: "ready",
      prediction: { runs: [{ run: 0, samples: [0], track: [0] }], centre: 0 },
    });
    expect(held?.state.predicts).toBe(true);
  });

  it("sends only the runs that changed as a prediction gains its runs", () => {
    const a = run(0);
    const first = shared([a]);
    const second = shared([a, run(1)]);
    const delta = planningShareDelta(first, second);
    expect(delta?.runs?.changed.map(([i]) => i)).toEqual([1]);
    expect(delta?.state).toBeUndefined();
    const held = through(through(undefined, undefined, first), first, second);
    expect(
      held?.state.run.status === "ready" && "prediction" in held.state.run
        ? held.state.run.prediction.runs.length
        : 0,
    ).toBe(2);
  });

  it("sends nothing when nothing changed", () => {
    const first = shared([run(0)]);
    expect(
      planningShareDelta(first, { ...first, state: { ...first.state } }),
    ).toBeUndefined();
  });

  it("refuses a change made against a share the screen does not hold", () => {
    const delta = planningShareDelta(
      shared([run(0)]),
      shared([run(0), run(1)]),
    );
    expect(delta && applyPlanningShareDelta(undefined, delta)).toBeUndefined();
  });

  it("carries a field that went away, a number that is not finite and a map", () => {
    const first = shared(undefined, { from: 120 });
    const second = shared(undefined, {
      from: undefined,
      landing: { at: Number.POSITIVE_INFINITY, by: new Map([["a", 1]]) },
    });
    const held = through(through(undefined, undefined, first), first, second);
    expect(held?.state.from).toBeUndefined();
    expect(held?.state.landing).toEqual({
      at: Number.POSITIVE_INFINITY,
      by: new Map([["a", 1]]),
    });
  });

  it("keeps the output's parts that did not change as they were", () => {
    const samples: ModeSample[] = [];
    const one = {
      ...shared(undefined),
      output: {
        startUt: 0,
        endUt: 10,
        samples,
      },
    };
    const two = {
      ...one,
      output: {
        startUt: 0,
        endUt: 20,
        samples,
      },
    };
    const held = through(undefined, undefined, one);
    const next = applyPlanningShareDelta(
      held,
      planningShareDelta(one, two) as NonNullable<
        ReturnType<typeof planningShareDelta>
      >,
    );
    expect(next?.output?.endUt).toBe(20);
    expect(next?.output?.samples).toBe(held?.output?.samples);
  });

  it("sends the samples and track of the main run and the run the tiles read, and of no other", () => {
    const share = shared([run(0), run(1), run(2), run(3)], { centre: 2 });
    const held = through(undefined, undefined, share);
    const runs =
      held?.state.run.status === "ready" && "prediction" in held.state.run
        ? held.state.run.prediction.runs
        : [];
    expect(runs.map((r) => "samples" in r && "track" in r)).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });

  it("sends a run's samples once the tiles move onto it, though the run itself did not change", () => {
    const runs = [run(0), run(1), run(2)];
    const before = shared(runs, { centre: 0 });
    const after = { ...before, state: { ...before.state, centre: 1 } };
    const delta = planningShareDelta(before, after);
    expect(delta?.runs?.changed.map(([i]) => i)).toEqual([1]);
    const held = through(through(undefined, undefined, before), before, after);
    const moved =
      held?.state.run.status === "ready" && "prediction" in held.state.run
        ? held.state.run.prediction.runs[1]
        : undefined;
    expect(moved).toEqual({ run: 1, samples: [1], track: [1] });
  });
});

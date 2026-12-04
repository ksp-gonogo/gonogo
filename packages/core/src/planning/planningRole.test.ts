import { getModeSource, type ModeSourceOutput } from "@ksp-gonogo/sitrep-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyPlanningInput,
  followPlanning,
  getPlanningShared,
  hostPlanning,
  type PlanningInput,
  resetPlanningRun,
  setPlanningFrom,
  setPlanningSteps,
  startPlanningRunner,
  takePlanningShared,
} from "./planningRun";

const SHOWN: ModeSourceOutput = { startUt: 5, endUt: 50, samples: [] };

function sourceContext() {
  const published: ModeSourceOutput[] = [];
  const watched: string[] = [];
  return {
    published,
    watched,
    context: {
      inputs: {},
      watch: (topic: string) => {
        watched.push(topic);
        return () => {};
      },
      publish: (output: ModeSourceOutput) => {
        published.push(output);
        return undefined;
      },
    },
  };
}

describe("which screen flies the planning prediction", () => {
  afterEach(() => resetPlanningRun());

  it("flies its own while the page neither hosts nor follows", () => {
    const { context, watched } = sourceContext();
    const stop = getModeSource("planning")?.start(context);
    expect(watched).toEqual(["spaceCenter.scene"]);
    stop?.();
  });

  it("flies nothing on a page that follows, and shows what it is sent", () => {
    const sent: PlanningInput[] = [];
    const unfollow = followPlanning((input) => sent.push(input));
    const { context, watched, published } = sourceContext();
    const stop = getModeSource("planning")?.start(context);
    expect(watched).toEqual([]);
    takePlanningShared({
      state: { ...getPlanningShared().state, predicts: true },
      output: SHOWN,
      resources: undefined,
      pilotEvents: undefined,
    });
    expect(published.at(-1)).toBe(SHOWN);
    expect(getPlanningShared().state.predicts).toBe(true);
    stop?.();
    unfollow();
  });

  it("sends a change asked on a page that follows, once, and makes none here", () => {
    const sent: PlanningInput[] = [];
    const unfollow = followPlanning((input) => sent.push(input));
    setPlanningFrom(300);
    setPlanningFrom(300);
    expect(sent).toEqual([{ kind: "from", ut: 300 }]);
    expect(getPlanningShared().state.from).toBeUndefined();
    unfollow();
  });

  it("asks again what it last asked when it follows again", () => {
    const first: PlanningInput[] = [];
    followPlanning((input) => first.push(input));
    setPlanningSteps([], 2);
    const again: PlanningInput[] = [];
    const unfollow = followPlanning((input) => again.push(input));
    expect(again).toEqual([{ kind: "steps", steps: [], firstStep: 2 }]);
    unfollow();
  });

  it("makes a change another screen asked on the page that hosts", () => {
    const unhost = hostPlanning();
    applyPlanningInput({ kind: "from", ut: 450 });
    expect(getPlanningShared().state.from).toBe(450);
    unhost();
  });

  it("shows on its own source what the hosting page's runner flies", () => {
    const unhost = hostPlanning();
    const { context, watched } = sourceContext();
    const stop = getModeSource("planning")?.start(context);
    expect(watched).toEqual([]);
    const runner = sourceContext();
    const stopRunner = startPlanningRunner(runner.context);
    expect(runner.watched).toEqual(["spaceCenter.scene"]);
    stopRunner();
    stop?.();
    unhost();
  });

  it("takes up flying its own once a page stops following", () => {
    const unfollow = followPlanning(vi.fn());
    const { context, watched } = sourceContext();
    const stop = getModeSource("planning")?.start(context);
    expect(watched).toEqual([]);
    unfollow();
    expect(watched).toEqual(["spaceCenter.scene"]);
    stop?.();
  });
});

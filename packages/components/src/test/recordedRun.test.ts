import { liveRunNow } from "@ksp-gonogo/sitrep-sdk/spine";
import { describe, expect, it } from "vitest";
import { installRecordedRun } from "./recordedRun";

describe("installRecordedRun", () => {
  it("makes the recorded run the run the store reads until it is removed", () => {
    const remove = installRecordedRun("kerbin-coast");

    expect(liveRunNow()?.startUt).toBe(40);
    expect(liveRunNow()?.figuresAt?.(100)?.timeToAp).toBeCloseTo(880.5, 0);

    remove();
    expect(liveRunNow()).toBeUndefined();
  });

  it("holds a burning run and a run with a target beside the coast", () => {
    const remove = installRecordedRun("kerbin-steady-burn");
    expect(liveRunNow()?.figuresAt?.(50)?.currentThrust).toBeGreaterThan(0);
    remove();

    const removeTarget = installRecordedRun("kerbin-target-ahead");
    expect(liveRunNow()?.targetAt?.(100)?.id).toBe("target-craft");
    removeTarget();
  });
});

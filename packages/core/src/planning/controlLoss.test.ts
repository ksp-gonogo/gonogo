// @vitest-environment node
import { describe, expect, it } from "vitest";
import { controlLoss } from "./planningRun";

const run = (number: number, departedAt?: number, liftOff = 0) => ({
  weight: number === 0 ? 0 : 1,
  departedAt,
  stages: [{ t: liftOff }],
});

const prediction = (runs: ReturnType<typeof run>[]) => ({ runs });

describe("the runs of a prediction that lose control", () => {
  it("are none when every run holds its path", () => {
    expect(controlLoss(prediction([run(0), run(1), run(2)]))).toBeUndefined();
  });

  it("are counted among the drawn runs, with the earliest loss since lift-off", () => {
    expect(
      controlLoss(
        prediction([run(0, 12), run(1, 27.7, 1), run(2), run(3, 18.9, 1)]),
      ),
    ).toEqual({ at: expect.closeTo(17.9, 6), runs: 2, of: 3 });
  });

  it("are judged on the main run alone until a drawn run has flown", () => {
    expect(controlLoss(prediction([run(0, 18.2)]))).toEqual({
      at: 18.2,
      runs: 1,
      of: 1,
    });
  });
});

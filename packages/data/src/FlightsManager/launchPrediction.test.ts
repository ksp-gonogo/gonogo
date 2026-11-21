import {
  closePrediction,
  forgetPrediction,
  type PredictionSnapshot,
  rememberPrediction,
  takePrediction,
} from "@ksp-gonogo/core";
import { afterEach, describe, expect, it } from "vitest";

const snapshot: PredictionSnapshot = {
  craftName: "Test",
  takenAt: 0,
  runs: [],
  marks: [],
};

afterEach(() => forgetPrediction());

describe("the prediction a launch from the editor takes", () => {
  it("is handed over once, to the craft of the same name, soon after the editor was left", () => {
    rememberPrediction(snapshot);
    closePrediction(1000);
    expect(takePrediction("Test", 1500, 60_000)).toBe(snapshot);
    expect(takePrediction("Test", 1600, 60_000)).toBeUndefined();
  });

  it("is not handed to another craft", () => {
    rememberPrediction(snapshot);
    closePrediction(1000);
    expect(takePrediction("Other", 1500, 60_000)).toBeUndefined();
  });

  it("is not handed over for a launch long after the editor was left", () => {
    rememberPrediction(snapshot);
    closePrediction(1000);
    expect(takePrediction("Test", 1000 + 61_000, 60_000)).toBeUndefined();
  });

  it("is not handed over while the editor is still open", () => {
    rememberPrediction(snapshot);
    expect(takePrediction("Test", 1500, 60_000)).toBeUndefined();
  });
});

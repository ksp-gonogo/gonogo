import { afterEach, describe, expect, it } from "vitest";
import {
  clearPredictionModels,
  getPredictionModels,
  onPredictionModelsChange,
  type PredictionModelDefinition,
  registerPredictionModel,
} from "./prediction-models";

const model = (id: string): PredictionModelDefinition<readonly []> => ({
  id,
  deps: [],
  build: () => ({ id }),
});

describe("the prediction model registry", () => {
  afterEach(() => clearPredictionModels());

  it("keeps each model in the order registered, and tells a listener of each change", () => {
    const heard: number[] = [];
    const stop = onPredictionModelsChange(() =>
      heard.push(getPredictionModels().length),
    );
    registerPredictionModel(model("a"));
    registerPredictionModel(model("b"));
    expect(getPredictionModels().map((m) => m.id)).toEqual(["a", "b"]);
    clearPredictionModels();
    stop();
    registerPredictionModel(model("c"));
    expect(heard).toEqual([1, 2, 0]);
  });

  it("ignores the same definition registered again, and refuses another under a taken id", () => {
    const a = model("a");
    registerPredictionModel(a);
    registerPredictionModel(a);
    expect(getPredictionModels()).toHaveLength(1);
    expect(() => registerPredictionModel(model("a"))).toThrow(
      'Prediction model "a" is already registered',
    );
  });
});

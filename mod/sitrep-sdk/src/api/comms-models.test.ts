import { afterEach, describe, expect, it } from "vitest";
import {
  clearCommsModels,
  getCommsModels,
  onCommsModelsChange,
  registerCommsModel,
} from "./comms-models";

const def = {
  id: "test.comms",
  module: { url: "https://example.test/comms.js", export: "model" },
  deps: [] as const,
  data: () => null,
};

afterEach(() => clearCommsModels());

describe("registerCommsModel", () => {
  it("lists the model with the url its module gave", () => {
    registerCommsModel(def);
    expect(getCommsModels().map((m) => [m.id, m.module.url])).toEqual([
      ["test.comms", "https://example.test/comms.js"],
    ]);
  });

  it("ignores the same definition again and refuses another with the same id", () => {
    registerCommsModel(def);
    registerCommsModel(def);
    expect(getCommsModels()).toHaveLength(1);
    expect(() => registerCommsModel({ ...def })).toThrow(/already registered/);
  });

  it("tells a listener when a model is registered or they are cleared", () => {
    let told = 0;
    const stop = onCommsModelsChange(() => {
      told++;
    });
    registerCommsModel(def);
    clearCommsModels();
    stop();
    registerCommsModel({ ...def, id: "other" });
    expect(told).toBe(2);
  });
});

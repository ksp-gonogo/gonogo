import { afterEach, describe, expect, it } from "vitest";
import {
  clearCommsModels,
  getCommsModels,
  onCommsModelsChange,
  registerCommsModel,
  stockLinkStrength,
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

describe("stockLinkStrength", () => {
  it("is the smooth step of one less the separation over the longest range", () => {
    expect(stockLinkStrength(0, 1e9)).toBe(1);
    expect(stockLinkStrength(5e8, 1e9)).toBeCloseTo(0.5, 12);
    expect(stockLinkStrength(2.5e8, 1e9)).toBeCloseTo(0.84375, 12);
    expect(stockLinkStrength(1e9, 1e9)).toBe(0);
    expect(stockLinkStrength(2e9, 1e9)).toBe(0);
  });

  it("multiplies along a route as stock does", () => {
    const route = [stockLinkStrength(2.5e8, 1e9), stockLinkStrength(5e8, 1e9)];
    expect(
      route.reduce<number>((product, s) => product * (s ?? Number.NaN), 1),
    ).toBeCloseTo(0.421875, 12);
  });

  it("is null and not 0 where the range or the separation is not a number", () => {
    expect(stockLinkStrength(1e6, 0)).toBeNull();
    expect(stockLinkStrength(1e6, Number.NaN)).toBeNull();
    expect(stockLinkStrength(-1, 1e9)).toBeNull();
    expect(stockLinkStrength(Number.NaN, 1e9)).toBeNull();
  });
});

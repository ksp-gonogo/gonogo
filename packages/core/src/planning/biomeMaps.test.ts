import type { PlanStep } from "@ksp-gonogo/prediction";
import type { PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  biomeTopic,
  bodiesOfPlan,
  mapsKey,
  modelsNameBiomes,
  watchBiomes,
} from "./biomeMaps";

const step = (kind: string, inputs: Record<string, unknown>): PlanStep =>
  ({ id: kind, kind, inputs }) as unknown as PlanStep;

describe("the biome maps a planning run asks for", () => {
  it("names the topic of a body as the mod escapes it", () => {
    expect(biomeTopic("Kerbin")).toBe("bodies.biomes.Kerbin");
    expect(biomeTopic("Kerbin Two.0")).toBe("bodies.biomes.Kerbin%20Two%2E0");
  });

  it("asks only where a model names a store by the biome", () => {
    const plain: PredictionModel = {
      id: "a",
      processes: [{ partId: "p", inputs: {}, outputs: { Ore: 1 } }],
    };
    const per: PredictionModel = {
      id: "b",
      processes: [{ partId: "p", inputs: {}, outputs: { "data.{biome}": 1 } }],
    };
    expect(modelsNameBiomes([plain])).toBe(false);
    expect(modelsNameBiomes([plain, per])).toBe(true);
  });

  it("takes the launch body and each body a step names", () => {
    const steps = [
      step("launch", { heading: { unit: "°" } }),
      step("transfer", { target: "Mun" }),
      step("reach-orbit", { body: "Mun", note: "not a body" }),
    ];
    expect(bodiesOfPlan(steps, "Kerbin", ["Kerbin", "Mun", "Minmus"])).toEqual([
      "Kerbin",
      "Mun",
    ]);
    expect(bodiesOfPlan(undefined, undefined, ["Kerbin"])).toEqual([]);
  });

  it("watches each body once and tells the run when a map arrives", () => {
    const releases = vi.fn();
    const handlers = new Map<string, (p: unknown) => void>();
    const watch = vi.fn((topic: string, onValue: (p: unknown) => void) => {
      handlers.set(topic, onValue);
      return releases;
    });
    const changed = vi.fn();
    const biomes = watchBiomes(watch as never, changed);
    biomes.want(["Kerbin"]);
    biomes.want(["Kerbin", "Mun"]);
    expect(watch).toHaveBeenCalledTimes(2);
    expect(biomes.maps(["Kerbin", "Mun"])).toEqual({});
    handlers.get("bodies.biomes.Mun")?.([]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(biomes.maps(["Kerbin", "Mun"])).toEqual({ Mun: null });
    expect(mapsKey({ Mun: null })).toEqual([["Mun", null]]);
    biomes.stop();
    expect(releases).toHaveBeenCalledTimes(2);
  });
});

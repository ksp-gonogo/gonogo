import type { PlanStep } from "@ksp-gonogo/prediction";
import type { PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import {
  clearBiomeKnowledge,
  registerBiomeKnowledge,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  biomeTopic,
  bodiesOfPlan,
  knownKey,
  mapsKey,
  modelsNameBiomes,
  watchBiomeKnowledge,
  watchBiomes,
} from "./biomeMaps";

const step = (kind: string, inputs: PlanStep["inputs"]): PlanStep => ({
  id: kind,
  kind,
  inputs,
});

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
      step("launch", { heading: value("°", 90) }),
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

describe("where the operator knows the biomes", () => {
  afterEach(() => clearBiomeKnowledge());

  const fake = () => {
    const handlers = new Map<string, (p: unknown) => void>();
    const watch = vi.fn((topic: string, onValue: (p: unknown) => void) => {
      handlers.set(topic, onValue);
      return () => handlers.delete(topic);
    });
    return { handlers, watch };
  };
  const scanning = {
    id: "scan",
    requires: "survey",
    topicsFor: (body: string) => [`scan.${body}`],
    known: (body: string, payloads: Readonly<Record<string, unknown>>) => {
      const cells = payloads[`scan.${body}`];
      return cells instanceof Uint8Array
        ? { width: 2, height: 1, cells }
        : undefined;
    },
  };

  it("is known everywhere with no definition, and while the Domain of the only one is not there", () => {
    const { watch, handlers } = fake();
    const k = watchBiomeKnowledge(watch as never, vi.fn());
    k.want(["Kerbin"]);
    expect(k.known(["Kerbin"])).toBeUndefined();
    registerBiomeKnowledge(scanning);
    k.want(["Kerbin"]);
    expect(k.known(["Kerbin"])).toBeUndefined();
    expect(handlers.has("survey.available")).toBe(true);
    expect(handlers.has("scan.Kerbin")).toBe(false);
  });

  it("is known nowhere until the definition has said, then only where it says, once its Domain is there", () => {
    const { watch, handlers } = fake();
    const changed = vi.fn();
    registerBiomeKnowledge(scanning);
    const k = watchBiomeKnowledge(watch as never, changed);
    k.want(["Kerbin"]);
    handlers.get("survey.available")?.(true);
    k.want(["Kerbin"]);
    expect(k.known(["Kerbin"])).toEqual({ Kerbin: null });
    handlers.get("scan.Kerbin")?.(Uint8Array.from([1, 0]));
    expect(k.known(["Kerbin"])).toEqual({
      Kerbin: { width: 2, height: 1, cells: Uint8Array.from([1, 0]) },
    });
    expect(changed).toHaveBeenCalled();
    k.stop();
  });

  it("names what it was given for the key a run is flown again by", () => {
    expect(knownKey(undefined)).toBeNull();
    const a = {
      Kerbin: { width: 2, height: 1, cells: Uint8Array.from([1, 0]) },
    };
    const b = {
      Kerbin: { width: 2, height: 1, cells: Uint8Array.from([1, 1]) },
    };
    expect(knownKey(a)).not.toEqual(knownKey(b));
    expect(knownKey({ Kerbin: null })).toEqual([["Kerbin", null]]);
  });
});

describe("a watch that answers as it starts", () => {
  afterEach(() => clearBiomeKnowledge());

  /* The stream hands a payload it already holds to a new subscriber at once. */
  const answeringAtOnce = (payload: unknown) =>
    vi.fn((_topic: string, onValue: (p: unknown) => void) => {
      onValue(payload);
      return () => {};
    });

  it("asks for a map once even when the run asks again from the change it is told of", () => {
    const watch = answeringAtOnce([]);
    let biomes: ReturnType<typeof watchBiomes> | undefined;
    const ask = () => biomes?.want(["Kerbin"]);
    biomes = watchBiomes(watch as never, ask);
    biomes.want(["Kerbin"]);
    expect(watch).toHaveBeenCalledTimes(1);
  });

  it("asks for each topic of the knowledge once even when the run asks again from the change it is told of", () => {
    registerBiomeKnowledge({
      id: "scan",
      requires: "survey",
      topicsFor: (body: string) => [`scan.${body}`],
      known: () => undefined,
    });
    const watch = answeringAtOnce(true);
    let knowledge: ReturnType<typeof watchBiomeKnowledge> | undefined;
    const ask = () => knowledge?.want(["Kerbin"]);
    knowledge = watchBiomeKnowledge(watch as never, ask);
    knowledge.want(["Kerbin"]);
    expect(watch.mock.calls.map(([topic]) => topic).sort()).toEqual([
      "scan.Kerbin",
      "survey.available",
    ]);
  });
});

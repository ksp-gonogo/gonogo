import type { PilotEvent, PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { hasBounds, mergeBounds, modelsAt } from "./bounded";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput, PredictionRun } from "./types";

const PROBE = "236635546";
const CHARGE = "ElectricCharge";
const HELD = 9.999088372113436 + 4.999544186056718 + 2 * 99.99088372113418;

const event = (over: Partial<PilotEvent>): PilotEvent => ({
  t: 0,
  kind: "condition",
  text: "Out of power",
  condition: "dry",
  ...over,
});

/** A run with only what the merge reads. */
const run = (events: PilotEvent[], amounts: number[] = []): PredictionRun =>
  ({
    events,
    resources: amounts.map((current, t) => ({
      t,
      amounts: { [CHARGE]: { current, max: 100 } },
      parts: {},
    })),
  }) as unknown as PredictionRun;

describe("models flown at the ends of a figure they cannot read", () => {
  const draws = (perSecond: number): PredictionModel => ({
    id: "test.draw",
    resources: [{ partId: PROBE, resource: CHARGE, perSecond: -perSecond }],
    conditions: [
      {
        id: "dry",
        resource: CHARGE,
        atOrBelow: 0,
        effects: [],
        mark: "Out of power",
      },
    ],
  });
  const bounded: PredictionModel = {
    ...draws(1),
    bounds: { least: draws(0.9), most: draws(1.1) },
  };

  it("picks each model's own end, and leaves a model with no bounds as it is", () => {
    const plain: PredictionModel = { id: "plain" };
    expect(hasBounds([plain])).toBe(false);
    expect(hasBounds([plain, bounded])).toBe(true);
    const [a, b] = modelsAt([plain, bounded], "least");
    expect(a).toEqual(plain);
    expect(b.resources?.[0].perSecond).toBe(-0.9);
    expect(modelsAt([bounded], "nominal")[0].bounds).toBeUndefined();
  });

  it("gives a condition's time as the earliest and latest of the flights, and the nominal amount with the band between them", () => {
    const merged = mergeBounds(
      run([event({ t: 100 })], [10, 9, 8]),
      run([event({ t: 120 })], [10, 9.5, 9]),
      run([event({ t: 90 })], [10, 8.5, 7]),
    );
    expect(merged.events[0]).toMatchObject({ t: 90, latestT: 120 });
    expect(merged.events[0].possible).toBeUndefined();
    expect(merged.resources?.[2].amounts[CHARGE]).toMatchObject({
      current: 8,
      low: 7,
      high: 9,
    });
  });

  it("marks an event only one flight reaches as possible, and keeps one that no flight moves as one time", () => {
    const merged = mergeBounds(
      run([event({ t: 100 })]),
      run([]),
      run([event({ t: 90 })]),
    );
    expect(merged.events[0]).toMatchObject({
      t: 90,
      latestT: 100,
      possible: true,
    });
    const still = mergeBounds(
      run([event({ t: 100 })]),
      run([event({ t: 100 })]),
      run([event({ t: 100 })]),
    );
    expect(still.events[0].latestT).toBeUndefined();
    /* One only the least flight reaches may happen. */
    const only = mergeBounds(
      run([]),
      run([event({ t: 70, text: "Other" })]),
      run([]),
    );
    expect(only.events).toEqual([
      event({ t: 70, text: "Other", possible: true }),
    ]);
  });

  describe("through the whole prediction", () => {
    const toOrbit: PlanStep[] = [
      {
        id: "up",
        kind: "launch",
        inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
      },
      {
        id: "orbit",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
      },
    ];
    const fly = (models: PredictionModel[]) => {
      const i: PredictionInput = {
        ...munCraft(),
        system: stockSystem(77_560),
        plan: { steps: toOrbit },
        models,
      };
      return simulate(i, {
        paths: keplerPaths,
        aero: stockAero,
        pilot: planPilot(i.body, i.system),
      });
    };

    it("runs out of charge between the times the two ends give, with the amounts banded", async () => {
      const out = (r: PredictionRun) =>
        r.events.find((e) => e.text === "Out of power");
      const single = await fly([draws(1)]);
      expect(out(single)?.latestT).toBeUndefined();
      const range = await fly([bounded]);
      expect(out(range)?.t).toBeGreaterThan(HELD / 1.1 - 3);
      expect(out(range)?.t).toBeLessThan(HELD / 1.1 + 3);
      expect(out(range)?.latestT).toBeGreaterThan(HELD / 0.9 - 3);
      expect(out(range)?.latestT).toBeLessThan(HELD / 0.9 + 3);
      const at100 = range.resources?.find((s) => s.t >= 100);
      const held = at100?.amounts[CHARGE];
      expect(held?.low).toBeLessThan(held?.current ?? 0);
      expect(held?.high).toBeGreaterThan(held?.current ?? 0);
      /* The flight itself is the nominal one. */
      expect(range.outcome).toEqual(single.outcome);
    }, 120_000);
  });
});

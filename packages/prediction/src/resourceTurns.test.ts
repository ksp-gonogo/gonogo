import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import { predict } from "./predict";
import { keepTurns } from "./resourceTurns";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths, keplerSource } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput, ResourceSample } from "./types";

const at = (
  t: number,
  charge: number,
  rest: Partial<ResourceSample> = {},
): ResourceSample => ({
  t,
  amounts: { ElectricCharge: { current: charge, max: 100 } },
  parts: { probe: { ElectricCharge: -1 } },
  ...rest,
});

/* The amount the series gives at `t`, read as straight lines between its entries. */
function read(
  series: readonly ResourceSample[],
  resource: string,
  t: number,
  field: "current" | "low" | "high" = "current",
): number | undefined {
  const after = series.findIndex((s) => s.t >= t);
  if (after < 0) return undefined;
  const b = series[after];
  if (b.t === t || after === 0) return b.amounts[resource]?.[field];
  const a = series[after - 1];
  const va = a.amounts[resource]?.[field];
  const vb = b.amounts[resource]?.[field];
  if (va === undefined || vb === undefined) return undefined;
  return va + ((vb - va) * (t - a.t)) / (b.t - a.t);
}

describe("a run's resource series, kept to its turns", () => {
  it("leaves out an entry the straight line between its neighbours gives, and keeps the first, the last and every change of rate", () => {
    const series = [
      at(0, 100),
      at(10, 90),
      at(20, 80),
      at(30, 70),
      at(40, 70, { parts: {} }),
      at(50, 70, { parts: {} }),
      at(60, 70, { parts: {} }),
    ];
    expect(keepTurns(series).map((s) => s.t)).toEqual([0, 30, 40, 60]);
  });

  it("keeps an entry where the craft passes into or out of the star's light, or a part's flow changes", () => {
    const series = [
      at(0, 100, { sunlit: true }),
      at(10, 90, { sunlit: true }),
      at(20, 80, { sunlit: false }),
      at(30, 70, { sunlit: false }),
      at(40, 60, {
        sunlit: false,
        parts: { probe: { ElectricCharge: -1 }, dish: { ElectricCharge: 0 } },
      }),
      at(50, 50, {
        sunlit: false,
        parts: { probe: { ElectricCharge: -1 }, dish: { ElectricCharge: 0 } },
      }),
    ];
    expect(keepTurns(series).map((s) => s.t)).toEqual([0, 10, 20, 30, 40, 50]);
  });

  it("keeps an entry at least every minute, so a part's changing flow is never more than a minute old", () => {
    const series = Array.from({ length: 16 }, (_, k) =>
      at(k * 10, 100 - k * 10, {
        parts: { probe: { ElectricCharge: -1 - k * 0.01 } },
      }),
    );
    expect(keepTurns(series).map((s) => s.t)).toEqual([0, 60, 120, 150]);
  });

  it("keeps an entry where either end of a range turns, or a range begins", () => {
    const ranged = (t: number, low?: number, high?: number) =>
      at(t, 50, {
        amounts: {
          ElectricCharge: {
            current: 50,
            max: 100,
            ...(low === undefined ? {} : { low }),
            ...(high === undefined ? {} : { high }),
          },
        },
      });
    const series = [
      ranged(0),
      ranged(10),
      ranged(20, 50, 50),
      ranged(30, 40, 60),
      ranged(40, 30, 70),
      ranged(50, 30, 70),
      ranged(60, 30, 70),
    ];
    expect(keepTurns(series).map((s) => s.t)).toEqual([0, 10, 20, 40, 60]);
  });

  it("hands back a predicted coast of days in far fewer entries, each figure read back as it was", async () => {
    const steps: PlanStep[] = [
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
      {
        id: "wait",
        kind: "wait-time",
        inputs: { duration: value("s", 259_200) },
      },
    ];
    const base: PredictionInput = {
      ...munCraft(),
      system: stockSystem(77_560),
      plan: { steps },
    };
    const probe = base.craft.parts.find((p) =>
      p.resources.some((r) => r.name === "ElectricCharge"),
    );
    if (!probe) throw new Error("no part holds charge");
    const input: PredictionInput = {
      ...base,
      models: [
        {
          id: "test.drain",
          resources: [
            {
              partId: probe.id,
              resource: "ElectricCharge",
              perSecond: -0.0001,
            },
          ],
        },
      ],
    };
    const all =
      (
        await simulate(input, {
          paths: keplerPaths,
          aero: stockAero,
          pilot: planPilot(input.body, input.system),
          wholeSeries: true,
        })
      ).resources ?? [];
    expect(all.length).toBeGreaterThan(20_000);
    const kept = keepTurns(all);
    expect(kept.length).toBeLessThan(all.length / 5);
    for (const s of all) {
      const was = s.amounts.ElectricCharge;
      const now = read(kept, "ElectricCharge", s.t);
      /* Within a millionth of the store's size, far finer than any figure is written to. */
      expect(
        Math.abs((now ?? Number.NaN) - (was?.current ?? Number.NaN)),
      ).toBeLessThanOrEqual(1e-6 * Math.max(1, was?.max ?? 0) + 1e-9);
    }
    /* The main run a prediction hands on carries the series kept to its turns. */
    const prediction = await predict(input, {
      paths: keplerSource,
      batches: 0,
    });
    if (!prediction) throw new Error("cancelled");
    expect(prediction.runs[prediction.centre].resources?.length).toBe(
      kept.length,
    );
  }, 120_000);

  it("records a bounded flight's series to its turns as it flies, each amount and both ends of its range read back as recorded whole", async () => {
    const steps: PlanStep[] = [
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
      {
        id: "wait",
        kind: "wait-time",
        inputs: { duration: value("s", 86_400) },
      },
    ];
    const base: PredictionInput = {
      ...munCraft(),
      system: stockSystem(77_560),
      plan: { steps },
    };
    const probe = base.craft.parts.find((p) =>
      p.resources.some((r) => r.name === "ElectricCharge"),
    );
    if (!probe) throw new Error("no part holds charge");
    const drain = (perSecond: number) => ({
      id: "test.drain",
      resources: [{ partId: probe.id, resource: "ElectricCharge", perSecond }],
    });
    const input: PredictionInput = {
      ...base,
      models: [
        {
          ...drain(-0.0001),
          bounds: { least: drain(-0.00005), most: drain(-0.0002) },
        },
      ],
    };
    const fly = (wholeSeries: boolean) =>
      simulate(input, {
        paths: keplerPaths,
        aero: stockAero,
        pilot: planPilot(input.body, input.system),
        wholeSeries,
      });
    const whole = (await fly(true)).resources ?? [];
    const turned = (await fly(false)).resources ?? [];
    expect(whole.length).toBeGreaterThan(5_000);
    expect(turned.length).toBeLessThan(whole.length / 5);
    expect(
      whole.some(
        (s) =>
          (s.amounts.ElectricCharge?.low ?? 0) !==
          (s.amounts.ElectricCharge?.high ?? 0),
      ),
    ).toBe(true);
    for (const s of whole) {
      const held = s.amounts.ElectricCharge;
      if (!held) continue;
      /* The whole series took the other flights from the sample nearest each moment, within half a second, so a few ten-thousandths of a unit apart. */
      const slack = 1e-6 * Math.max(1, held.max) + 1e-3;
      for (const field of ["current", "low", "high"] as const) {
        const was = held[field];
        if (was === undefined) continue;
        const now = read(turned, "ElectricCharge", s.t, field);
        expect(Math.abs((now ?? Number.NaN) - was)).toBeLessThanOrEqual(slack);
      }
    }
  }, 180_000);
});

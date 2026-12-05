import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { SolarSystem } from "./conic";
import { length, sub } from "./math";
import { planPilot } from "./pilot/planPilot";
import { predict } from "./predict";
import { simulate } from "./simulate";
import { stockSystem } from "./test/system";
import { coast, keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput, PredictionRun } from "./types";

/** The recorded Kerbal X on the pad with its plan of launch, orbit and transfer to the Mun, and a landing on Kerbin put after them. */
function flybyAndReturn(): PredictionInput {
  const { ut, ...craft } = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/kerbal-x-mun.input.json", import.meta.url),
      "utf8",
    ),
  );
  return {
    ...craft,
    system: stockSystem(ut),
    plan: {
      steps: [
        ...craft.plan.steps,
        { id: "land-4", kind: "land", inputs: { on: "Kerbin" } },
      ],
    },
  };
}

describe("a Mun flyby with a landing back on Kerbin", () => {
  let input: PredictionInput;
  let run: PredictionRun;
  const eventAt = (text: string) => run.events.find((e) => e.text === text)?.t;

  beforeAll(async () => {
    input = flybyAndReturn();
    run = await simulate(input, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
    });
  }, 120_000);

  it("flies every step of the plan, in the plan's order", () => {
    expect(run.error).toBeUndefined();
    expect(run.steps.map((s) => [s.stepId, s.covered])).toEqual([
      ["s1", true],
      ["reach-orbit-2", true],
      ["transfer-3", true],
      ["land-4", true],
    ]);
    const reached = run.steps.map((s) => s.reachedAt);
    expect(reached.every((t) => t !== undefined)).toBe(true);
    expect(reached).toEqual([...reached].sort((a, b) => Number(a) - Number(b)));
  });

  it("coasts through the Mun's sphere of influence and out of it with no burn there", () => {
    const entered = eventAt("Enter Mun SOI");
    const left = eventAt("Leave Mun SOI");
    expect(entered).toBeDefined();
    expect(left).toBeGreaterThan(entered as number);
    const burnsAtMun = run.events.filter(
      (e) =>
        e.kind === "throttle" &&
        e.t > (entered as number) &&
        e.t < (left as number),
    );
    expect(burnsAtMun).toEqual([]);
    expect(run.arrival?.body).toBe("Mun");
    expect(run.arrival?.periapsis).toBeGreaterThan(14_000);
    expect(run.arrival?.periapsis).toBeLessThan(16_000);
  });

  it("is at one place at each crossing of the Mun's sphere, seen from Kerbin and seen from the Mun", () => {
    const system = SolarSystem.of(input) as SolarSystem;
    const mu = (name: string) =>
      input.system?.bodies.find((b) => b.name === name)?.mu ?? Number.NaN;
    const seeds = run.coasts ?? [];
    const crossings = seeds.flatMap((from, i) => {
      const to = seeds[i + 1];
      if (from.entered === undefined || to?.body !== from.entered) return [];
      /* The craft where its coast about the body it leaves ends, and where its coast about the body it enters begins, both about the body it leaves. */
      const leaving = coast(from, mu(from.body), from.until - from.t);
      const entering = system.transform(to, to.body, from.body, to.t);
      return [
        {
          bodies: `${from.body} to ${to.body}`,
          seconds: Math.abs(to.t - from.until),
          metres: length(sub(leaving.pos, entering.pos)),
          speed: length(sub(leaving.vel, entering.vel)),
        },
      ];
    });
    expect(crossings.map((c) => c.bodies)).toEqual([
      "Kerbin to Mun",
      "Mun to Kerbin",
    ]);
    for (const c of crossings) {
      expect(c.seconds).toBe(0);
      expect(c.metres).toBeLessThan(1);
      expect(c.speed).toBeLessThan(0.001);
    }
  });

  it("carries on about Kerbin after the Mun and comes down into its air", () => {
    const left = eventAt("Leave Mun SOI") as number;
    const after = run.track.filter((p) => p.t > left);
    expect(after.length).toBeGreaterThan(10);
    expect(after.every((p) => p.body === undefined)).toBe(true);
    const depth = input.body.atmosphere?.depth ?? 0;
    expect(after.some((p) => p.altitude < depth)).toBe(true);
  });

  it("is sent back into Kerbin's air by the pass itself, with no burn after the Mun", () => {
    const left = eventAt("Leave Mun SOI") as number;
    expect(
      run.events.filter((e) => e.kind === "throttle" && e.t > left),
    ).toEqual([]);
  });

  it("lands on Kerbin under its parachute, slower than the craft can take", () => {
    expect(run.departedAt).toBeUndefined();
    expect(run.parachutes?.some((p) => p.state === "deployed")).toBe(true);
    expect(run.outcome.kind).toBe("impact");
    if (run.outcome.kind !== "impact") return;
    expect(run.outcome.body).toBeUndefined();
    expect(run.outcome.touchdownLimit).toBeDefined();
    expect(run.outcome.speed).toBeLessThan(
      run.outcome.touchdownLimit as number,
    );
    const land = run.steps.find((s) => s.stepId === "land-4");
    expect(land?.reachedAt).toBeCloseTo(run.outcome.t, 0);
  });

  it("is credited with the landing when the plan is flown as a prediction flies it", async () => {
    const prediction = await predict(input, { paths: keplerPaths, batches: 0 });
    expect(prediction?.feasibility.map((f) => [f.stepId, f.met, f.of])).toEqual(
      [
        ["s1", 1, 1],
        ["reach-orbit-2", 1, 1],
        ["transfer-3", 1, 1],
        ["land-4", 1, 1],
      ],
    );
    expect(prediction?.runs[prediction.centre].departedAt).toBeUndefined();
  }, 120_000);
});

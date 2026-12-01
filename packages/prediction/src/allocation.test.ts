import { Session } from "node:inspector/promises";
import { setFlagsFromString } from "node:v8";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { LiveCraft } from "./liveCraft";
import { invertSymmetric, rotate } from "./math";
import { ModelRun, type ModelStep } from "./models";
import type { AirFlow } from "./providers";
import { crewedRocketInput } from "./test/crewedRocket";
import { recordedCraft } from "./test/fixtures";

/* Optimised in the warm-up itself, not on a background thread, so a loaded machine cannot measure code that is still being compiled. */
setFlagsFromString("--no-concurrent-recompilation");

/**
 * The bytes `fn` allocates for each call, from the heap profiler's sampling,
 * counting what is collected straight after as well as what is kept. Warmed
 * first, so the code measured is the code a long prediction runs.
 */
async function bytesPerCall(fn: () => unknown, calls: number): Promise<number> {
  for (let i = 0; i < calls; i++) fn();
  const session = new Session();
  session.connect();
  await session.post("HeapProfiler.startSampling", {
    samplingInterval: 64,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  for (let i = 0; i < calls; i++) fn();
  const { profile } = await session.post("HeapProfiler.stopSampling");
  session.disconnect();
  type Node = { selfSize: number; children: Node[] };
  const sum = (n: Node): number =>
    n.selfSize + n.children.reduce((s, c) => s + sum(c), 0);
  return sum(profile.head as Node) / calls;
}

const craft = recordedCraft().craft;
const states = craft.parts.map((part) => ({
  part,
  parachute: part.parachute ? ("stowed" as const) : undefined,
}));
const flow: AirFlow = {
  velocity: [40, 280, 25],
  angularVelocity: [0.2, 0.05, -0.1],
  centreOfMass: [0, -2.6, 0],
  density: 0.8,
  pressure: 70,
  mach: 0.85,
  partMass: craft.parts.map(
    (p) =>
      p.dryMass + p.resources.reduce((s, r) => s + r.amount * r.density, 0),
  ),
};

describe("what the integrator's hot paths allocate", () => {
  it("rotates a vector into a new vector and nothing else", async () => {
    /* Arrays of whole numbers and of fractions, as a run hands it both, so no call is optimised for one kind alone. */
    const qs = [
      [0, 0, 0, 1],
      [0.1, 0.2, 0.3, 0.927],
    ] as const;
    const vs = [
      [1, 2, 3],
      [1.5, -2.5, 0.25],
    ] as const;
    let i = 0;
    const kept: unknown[] = [];
    const perCall = await bytesPerCall(() => {
      i++;
      kept[i & 7] = rotate(qs[i & 1], vs[(i >> 1) & 1]);
    }, 200_000);
    expect(perCall).toBeLessThan(100);
  });

  it("inverts an inertia into a new matrix and nothing else", async () => {
    const ms = [
      [3, 0, 0, 0, 4, 0, 0, 0, 5],
      [3, 0.1, 0.2, 0.1, 4, 0.3, 0.2, 0.3, 5],
    ] as const;
    let i = 0;
    const kept: unknown[] = [];
    const perCall = await bytesPerCall(() => {
      i++;
      kept[i & 7] = invertSymmetric(ms[i & 1]);
    }, 200_000);
    expect(perCall).toBeLessThan(200);
  });

  it("works out a craft's air loads without a new vector for every part's every term", async () => {
    const config = stockAero.configure(states);
    const perPart =
      (await bytesPerCall(() => config.loads(flow), 20_000)) /
      craft.parts.length;
    expect(perPart).toBeLessThan(800);
  });

  it("advances a craft's resource models a tick without new arrays and closures for every process", async () => {
    const input = crewedRocketInput();
    const run = new ModelRun(input.models ?? [], input.craft.parts, undefined);
    const live = new LiveCraft(input.craft);
    const step = (t: number): ModelStep => ({
      t,
      body: "Kerbin",
      altitude: 100_000,
      attitude: [0, 0, 0, 1],
      steering: 0,
      onPad: false,
      clamped: false,
      landed: false,
      zeroG: true,
      breathable: false,
      felt: 0,
      burnAcceleration: 0,
      pushed: [0, 0, 0],
      lag: [0, 0, 0],
      rate: [0, 0, 0],
      mass: 10,
    });
    let t = 0;
    const perTick = await bytesPerCall(() => {
      t += 0.02;
      run.advance(live, step(t), 0.02);
    }, 20_000);
    expect(perTick).toBeLessThan(16_000);
  });

  it("answers a gated rate at each new step without a new table for what its gates held", async () => {
    const craft = recordedCraft().craft;
    /* What a step costs with the rate gated, less what it costs with the same rate ungated: the gate's own cost. */
    const perStep = async (gated: boolean) => {
      const run = new ModelRun(
        [
          {
            id: "test.gate",
            gates: [
              { id: "high", label: "High", anyOf: [{ altitudeMin: 50_000 }] },
            ],
            resources: [
              {
                partId: craft.parts[0].id,
                resource: "ElectricCharge",
                perSecond: -0.01,
                ...(gated ? { gate: "high" } : {}),
              },
            ],
          },
        ],
        craft.parts,
        undefined,
      );
      const live = new LiveCraft(craft);
      let t = 0;
      return bytesPerCall(() => {
        t += 0.02;
        run.untilNextCondition(live, {
          t,
          body: "Kerbin",
          altitude: 100_000,
          attitude: [0, 0, 0, 1],
          steering: 0,
          onPad: false,
          clamped: false,
          landed: false,
          zeroG: true,
          breathable: false,
          felt: 0,
          burnAcceleration: 0,
          pushed: [0, 0, 0],
          lag: [0, 0, 0],
          rate: [0, 0, 0],
          mass: 10,
        });
      }, 50_000);
    };
    const ungated = await perStep(false);
    const gated = await perStep(true);
    expect(gated - ungated).toBeLessThan(200);
  });
});

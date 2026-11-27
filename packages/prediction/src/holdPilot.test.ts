import { stockAero } from "./aero/stock";
import { holdPilot } from "./pilot/holdPilot";
import { simulate } from "./simulate";
import { twoStageCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { LiveHold, PredictionInput } from "./types";

const RADIUS = 600_000;
const MU = 3_531_600_000_000;
const DECOUPLER = "3575096243";

/** The fixture craft's upper stage alone, in a circular 100 km orbit, with the engine's stage already fired. */
function inOrbit(hold: LiveHold, throttle: number): PredictionInput {
  const base = twoStageCraft();
  const below = new Set<string>([DECOUPLER]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of base.craft.parts)
      if (p.parentId && below.has(p.parentId) && !below.has(p.id)) {
        below.add(p.id);
        grew = true;
      }
  }
  const r = RADIUS + 100_000;
  return {
    ...base,
    craft: {
      ...base.craft,
      parts: base.craft.parts.filter((p) => !below.has(p.id)),
    },
    system: stockSystem(77_560),
    start: {
      position: [r, 0, 0],
      velocity: [0, Math.sqrt(MU / r), 0],
      stage: 1,
      throttle,
      hold,
    },
    plan: { steps: [] },
  };
}

const fly = (input: PredictionInput, throttle: number, maxTime: number) =>
  simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: holdPilot(input.start?.hold ?? { changes: [] }, throttle),
    maxTime,
    record: "full",
  });

const apoapsis = (run: Awaited<ReturnType<typeof fly>>) =>
  Math.max(...run.samples.map((s) => s.orbit.apoapsis));

describe("the pilot that holds a craft's controls", () => {
  const prograde = { kind: "prograde", frame: "orbit" } as const;

  it("coasts when the throttle it holds is zero", async () => {
    const input = inOrbit({ attitude: prograde, changes: [] }, 0);
    const run = await fly(input, 0, 60);
    expect(apoapsis(run)).toBeCloseTo(100_000, -3);
  });

  it("burns when the throttle it holds is up, which the stock pilot with no steps does not", async () => {
    const input = inOrbit({ attitude: prograde, changes: [] }, 1);
    const run = await fly(input, 1, 60);
    expect(apoapsis(run)).toBeGreaterThan(110_000);
  });

  it("applies a throttle command at the time it reaches the craft", async () => {
    const early = inOrbit(
      { attitude: prograde, changes: [{ t: 5, throttle: 1 }] },
      0,
    );
    const late = inOrbit(
      { attitude: prograde, changes: [{ t: 50, throttle: 1 }] },
      0,
    );
    const a = await fly(early, 0, 60);
    const b = await fly(late, 0, 60);
    expect(apoapsis(a)).toBeGreaterThan(apoapsis(b));
    expect(apoapsis(b)).toBeGreaterThan(
      apoapsis(
        await fly(inOrbit({ attitude: prograde, changes: [] }, 0), 0, 60),
      ),
    );
  });
});

describe("a coast flown at both ends of a figure a model cannot read", () => {
  it("asks the provider each path once between its flights", async () => {
    const coasting = inOrbit(
      { attitude: { kind: "prograde", frame: "orbit" }, changes: [] },
      0,
    );
    const draws = (perSecond: number) => ({
      id: "test.draw",
      resources: [
        {
          partId: coasting.craft.parts[0].id,
          resource: "ElectricCharge",
          perSecond: -perSecond,
        },
      ],
    });
    const input: PredictionInput = {
      ...coasting,
      models: [
        { ...draws(1), bounds: { least: draws(0.9), most: draws(1.1) } },
      ],
    };
    const asked: string[] = [];
    await simulate(input, {
      paths: {
        paths: (asks) => {
          asked.push(...asks.map((ask) => JSON.stringify(ask)));
          return keplerPaths.paths(asks);
        },
      },
      aero: stockAero,
      pilot: holdPilot(input.start?.hold ?? { changes: [] }, 0),
      maxTime: 3_600,
      record: "full",
    });
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked).size).toBe(asked.length);
  });
});

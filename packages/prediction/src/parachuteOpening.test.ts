import { stockAero } from "./aero/stock";
import { LiveCraft } from "./liveCraft";
import type { Pilot } from "./providers";
import { simulate } from "./simulate";
import { parachuteHopCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { CraftPart, PartParachute } from "./types";

const base = parachuteHopCraft();

const named = (name: string): CraftPart => {
  const part = base.craft.parts.find((p) => p.name === name);
  if (!part) throw new Error(`the fixture lost its ${name}`);
  return part;
};

/* The Mk16's two animations at the speeds its part file plays them at. */
const OPENING = {
  semiSeconds: 0.98333 / 0.5,
  fullSeconds: 1.01667 / 0.12,
  curve: 2.5,
};

/** A pod of this dry mass under one Mk16 and nothing else. */
function podUnderChute(
  pod: number,
  over: Partial<PartParachute> = {},
): typeof base.craft {
  const capsule = named("mk1pod.v2");
  const chute = named("parachuteSingle");
  if (!chute.parachute)
    throw new Error("the fixture's parachute has no canopy");
  return {
    ...base.craft,
    rootPartId: capsule.id,
    parts: [
      { ...capsule, parentId: null, dryMass: pod, stackAttachments: [] },
      {
        ...chute,
        parentId: capsule.id,
        dryMass: 0.1,
        position: [0, 0.8, 0],
        stage: 0,
        stackAttachments: [],
        parachute: { ...chute.parachute, opening: OPENING, ...over },
      },
    ],
  };
}

const armed: Pilot = {
  id: "test:armed",
  begin: () => ({
    reached: new Map(),
    covers: new Set(),
    events: [],
    error: undefined,
    finished: false,
    step: () => ({
      throttle: 0,
      attitude: { kind: "retrograde", frame: "surface" },
      parachutes: true,
    }),
  }),
};

/** Drops the craft from a height above sea level at 200 m/s straight down, its parachute armed from the first moment. */
async function drop(
  craft: typeof base.craft,
  from = 15_000,
  over: { body?: typeof base.body; ground?: number } = {},
) {
  const body = over.body ?? base.body;
  const { ground: _, ...rest } = base as typeof base & { ground?: number };
  const run = await simulate(
    {
      ...rest,
      body,
      system: over.body ? undefined : stockSystem(77_560),
      craft,
      start: {
        position: [body.radius + from, 0, 0],
        velocity: [
          -200,
          ((2 * Math.PI) / body.rotationPeriod) * (body.radius + from),
          0,
        ],
        stage: 1,
        throttle: 0,
      },
      plan: { steps: [] },
    },
    {
      paths: keplerPaths,
      aero: stockAero,
      pilot: armed,
      maxTime: 600,
      ground: over.ground,
    },
  );
  if (run.outcome.kind !== "impact")
    throw new Error(`the fall ended ${run.outcome.kind}`);
  return { run, t: run.outcome.t, speed: run.outcome.speed };
}

describe("a canopy that takes its time to open", () => {
  /*
   * The touchdowns a point-mass integrator run apart from this engine gives,
   * with the canopy's area and drag coefficient each growing with its
   * animation, and drag scaled by the game's curve of speed times density.
   */
  it("lands a light pod at the open canopy's speed, sooner than one that opens at once", async () => {
    const { t, speed } = await drop(podUnderChute(1.5));
    expect(Math.abs(speed - 7.04)).toBeLessThan(0.1);
    expect(Math.abs(t - 83.9)).toBeLessThan(2);
  });

  it("does not slow a heavy pod, or one opening low, before the ground", async () => {
    const heavy = await drop(podUnderChute(3));
    expect(Math.abs(heavy.speed - 170.8)).toBeLessThan(9);
    expect(Math.abs(heavy.t - 53.4)).toBeLessThan(1);
    const low = await drop(podUnderChute(1.2, { deployAltitude: 500 }));
    expect(Math.abs(low.speed - 133.9)).toBeLessThan(7);
  });

  it("opens at once where the game gave no opening times", async () => {
    const { t } = await drop(podUnderChute(1.5, { opening: undefined }));
    expect(t).toBeGreaterThan(180);
  });

  it("does not open fully until it has finished opening part way", () => {
    const live = new LiveCraft(podUnderChute(1.5));
    live.armParachutes();
    const at = (t: number) =>
      live.updateParachutes(0.9, 400, true, t).map((o) => o.state);
    expect(at(10)).toEqual(["semi-deployed"]);
    expect(at(11.9)).toEqual([]);
    expect(at(12)).toEqual(["deployed"]);
    const canopy = () => live.aeroParts()[1].canopyOpen;
    expect(canopy()).toBe(0);
    const before = live.shapeVersion;
    at(12 + OPENING.fullSeconds / 2);
    expect(canopy()).toBeCloseTo(0.5 ** 2.5, 3);
    expect(live.shapeVersion).toBeGreaterThan(before);
    at(30);
    expect(canopy()).toBe(1);
    const open = live.shapeVersion;
    at(31);
    expect(live.shapeVersion).toBe(open);
  });

  it("takes the canopy of a craft already flying as open where it would be, rather than opening it again", () => {
    const live = new LiveCraft(podUnderChute(1.5));
    live.resumeAt(0);
    expect(live.updateParachutes(0.9, 400, true, 0)).toHaveLength(2);
    expect(live.aeroParts()[1]).toMatchObject({
      parachute: "deployed",
      canopyOpen: 1,
    });
    const high = new LiveCraft(podUnderChute(1.5));
    high.resumeAt(0);
    high.updateParachutes(0.9, 3_000, true, 0);
    high.updateParachutes(0.9, 900, true, 5);
    expect(high.aeroParts()[1]).toMatchObject({
      parachute: "deployed",
      canopyOpen: 0,
    });
  });
});

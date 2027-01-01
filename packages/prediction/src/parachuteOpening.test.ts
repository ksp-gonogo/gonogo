import { stockAero } from "./aero/stock";
import { LiveCraft } from "./liveCraft";
import type { Pilot } from "./providers";
import { simulate } from "./simulate";
import { parachuteHopCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { CraftPart, DragCube, PartParachute } from "./types";

const base = parachuteHopCraft();

const named = (name: string): CraftPart => {
  const part = base.craft.parts.find((p) => p.name === name);
  if (!part) throw new Error(`the fixture lost its ${name}`);
  return part;
};

/** Air a craft falls through slowly enough for any canopy to open. */
const SLOW = { speed: 10, mach: 0.03, density: 1 };

/* The Mk16's two animations at the speeds its part file plays them at. */
const OPENING = {
  semiSeconds: 0.98333 / 0.5,
  fullSeconds: 1.01667 / 0.12,
  curve: 2.5,
};

const cube = (
  area: DragCube["area"],
  drag: DragCube["drag"],
  depth: DragCube["depth"],
): DragCube => ({ area, drag, depth });

/* The Mk16-XL packed, part open and open, from the game's part database. */
const XL_PACKED = cube(
  [0.6257, 0.6257, 1.108, 1.108, 0.6257, 0.6257],
  [0.6347, 0.6347, 0.7327, 0.9452, 0.6358, 0.6336],
  [0.7139, 0.7139, 0.6962, 0.1664, 0.7139, 0.7139],
);
const XL: Partial<PartParachute> = {
  semiDeployed: cube(
    [15.33, 15.33, 9.338, 9.338, 15.33, 15.33],
    [0.214, 0.214, 0.6554, 0.6494, 0.2156, 0.2124],
    [1.823, 1.823, 18.06, 18.5, 1.823, 1.823],
  ),
  deployed: cube(
    [52.58, 52.58, 115, 115, 52.58, 52.58],
    [13.17, 13.17, 22.3, 22.04, 13.22, 13.12],
    [6.153, 6.153, 18.44, 18.73, 6.153, 6.153],
  ),
  opening: {
    semiSeconds: 0.61667 / 0.5,
    fullSeconds: 0.36667 / 0.12,
    curve: 2.5,
  },
  /* The game's safe-deploy figures for it, by which thin air lets it open at a speed thick air would not. */
  safeDeploy: {
    maxTemperature: 650,
    safeShare: 0.95,
    machBase: 1,
    machScalar: 1.75,
    machPower: 1.5,
    automatic: 0,
  },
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

/** Drops the craft from a height above sea level straight down, at 200 m/s unless told, its parachute armed from the first moment. */
async function drop(
  craft: typeof base.craft,
  from = 15_000,
  over: { body?: typeof base.body; ground?: number; speed?: number } = {},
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
          -(over.speed ?? 200),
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

  it("loads the craft by the same most however its samples fall across the opening", async () => {
    const most = [];
    for (const from of [6_000, 6_026, 6_052]) {
      const { run } = await drop(podUnderChute(1.2), from);
      const full = run.parachutes?.find((p) => p.state === "deployed");
      const sampled = run.samples
        .filter((s) => full && s.t >= full.t)
        .map((s) => s.flight.gForce);
      expect(full?.peakLoad?.t).toBeGreaterThan(full?.t ?? Number.NaN);
      expect(full?.peakLoad?.load).toBeGreaterThanOrEqual(Math.max(...sampled));
      most.push(full?.peakLoad?.load ?? Number.NaN);
    }
    expect(Math.max(...most) - Math.min(...most)).toBeLessThan(0.05);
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

  it("opens below its deploy altitude in air thinner than its own setting asks for", async () => {
    /* Air like Duna's over ground 4,000 m up, where the pressure is 0.033 atm and the parachutes ask for 0.04. */
    const altitude = Array.from({ length: 101 }, (_, i) => i * 500);
    const thin = {
      name: "Duna",
      radius: 320_000,
      mu: 301_363_211_975,
      rotationPeriod: 65_517.859375,
      atmosphere: {
        depth: 50_000,
        molarMass: 0.04401,
        adiabaticIndex: 1.2,
        convectionMultiplier: 1,
        shockTemperatureMultiplier: 1,
        reentryHeatScale: 1,
        table: {
          altitude,
          pressure: altitude.map((h) =>
            h >= 50_000 ? 0 : 6.755 * Math.exp(-h / 5_700),
          ),
          temperature: altitude.map(() => 230),
        },
      },
    };
    const under = podUnderChute(1.5, { ...XL, minPressure: 0.04 });
    const [pod, first] = under.parts;
    const chute = { ...first, dryMass: 0.3, dragCube: XL_PACKED };
    const { t, speed, run } = await drop(
      {
        ...under,
        parts: [
          pod,
          { ...chute, position: [-0.3, 0.8, 0] },
          { ...chute, id: "second", position: [0.3, 0.8, 0] },
        ],
      },
      15_000,
      { body: thin, ground: 4_000, speed: 350 },
    );
    expect(run.parachutes?.map((p) => p.state)).toEqual([
      "semi-deployed",
      "semi-deployed",
      "deployed",
      "deployed",
    ]);
    expect(Math.abs(t - 47.1)).toBeLessThan(1);
    expect(Math.abs(speed - 9.99)).toBeLessThan(0.5);
  });

  it("stays shut below its deploy altitude where there is no air", () => {
    const live = new LiveCraft(podUnderChute(1.5));
    live.armParachutes();
    expect(live.updateParachutes(0, 400, SLOW, 0)).toEqual([]);
    expect(live.updateParachutes(0.001, 400, SLOW, 0)).toHaveLength(1);
  });

  it("does not open fully until it has finished opening part way", () => {
    const live = new LiveCraft(podUnderChute(1.5));
    live.armParachutes();
    const at = (t: number) =>
      live.updateParachutes(0.9, 400, SLOW, t).map((o) => o.state);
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
    expect(live.updateParachutes(0.9, 400, SLOW, 0)).toHaveLength(2);
    expect(live.aeroParts()[1]).toMatchObject({
      parachute: "deployed",
      canopyOpen: 1,
    });
    const high = new LiveCraft(podUnderChute(1.5));
    high.resumeAt(0);
    high.updateParachutes(0.9, 3_000, SLOW, 0);
    high.updateParachutes(0.9, 900, SLOW, 5);
    expect(high.aeroParts()[1]).toMatchObject({
      parachute: "deployed",
      canopyOpen: 0,
    });
  });
});

describe("a Flea hop's capsule under one Mk16", () => {
  /* Pod 0.84 t, the empty booster 0.45 t and the parachute 0.1 t: the real one touched down at 6.35 m/s. */
  it("comes down as fast as the real one did", async () => {
    const craft = podUnderChute(1.29);
    const dry = {
      ...craft,
      parts: craft.parts.map((part) => ({ ...part, resources: [] })),
    };

    const { speed } = await drop(dry, 1_500);

    expect(speed).toBeGreaterThan(6.2);
    expect(speed).toBeLessThan(6.5);
  });
});

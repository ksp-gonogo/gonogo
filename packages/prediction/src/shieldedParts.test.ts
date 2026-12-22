import { readFileSync } from "node:fs";
import { stockAero } from "./aero/stock";
import { LiveCraft } from "./liveCraft";
import { length } from "./math";
import type { AirFlow, Pilot, PilotState } from "./providers";
import { simulate } from "./simulate";
import type {
  CraftPart,
  DragCube,
  PartThermal,
  PredictionCraft,
  PredictionInput,
} from "./types";

const base: PredictionInput = JSON.parse(
  readFileSync(
    new URL("./__fixtures__/two-stage.input.json", import.meta.url),
    "utf8",
  ),
);

const cubeOf = (name: string): DragCube => {
  const cube = base.craft.parts.find((p) => p.name === name)?.dragCube;
  if (!cube) throw new Error(`the fixture has no cube for ${name}`);
  return cube;
};

const isp = (vacuum: number, seaLevel: number) => [
  { x: 0, y: vacuum, in: seaLevel - vacuum, out: seaLevel - vacuum },
  { x: 1, y: seaLevel, in: seaLevel - vacuum, out: seaLevel - vacuum },
];

/* The recorded nose cone's shape at 2.5 m across. */
const SHELL: DragCube = {
  area: [8, 8, 4.86, 4.86, 8, 8],
  drag: [0.75, 0.75, 0.45, 0.94, 0.75, 0.75],
  depth: [0.6, 0.6, 0.6, 0.6, 0.6, 0.6],
};

interface Spec {
  id: string;
  name: string;
  dry: number;
  propellant?: number;
  engine?: { thrust: number; vacuum: number; seaLevel: number; stage: number };
  over?: Partial<CraftPart>;
}

const SHIELDED: Partial<CraftPart> = {
  thermal: { shieldedFromAirstream: true } as PartThermal,
};

/** A column of parts, top first, with a 1.25 m payload in a closed 2.5 m fairing over a two-stage rocket. */
function rocket(inside: Partial<CraftPart> = SHIELDED): PredictionCraft {
  const specs: Spec[] = [
    { id: "core", name: "probeCoreOcto.v2", dry: 0.1, over: inside },
    { id: "computer", name: "probeCoreOcto.v2", dry: 0.1, over: inside },
    { id: "cargo", name: "fuelTankSmallFlat", dry: 0.4, over: inside },
    {
      id: "fairing",
      name: "fairingSize2",
      dry: 0.375,
      over: { dragCube: SHELL },
    },
    { id: "tank-3", name: "fuelTank.long", dry: 0.5, propellant: 4 },
    {
      id: "engine-2",
      name: "liquidEngine3.v2",
      dry: 0.5,
      engine: { thrust: 60, vacuum: 345, seaLevel: 85, stage: 1 },
    },
    {
      id: "decoupler",
      name: "Decoupler.1",
      dry: 0.05,
      over: { decoupler: true, crossfeed: false, stage: 1 },
    },
    { id: "tank-2", name: "fuelTank.long", dry: 0.5, propellant: 4 },
    { id: "tank-1", name: "fuelTank.long", dry: 0.5, propellant: 4 },
    {
      id: "engine-1",
      name: "liquidEngine2.v2",
      dry: 1.5,
      engine: { thrust: 300, vacuum: 310, seaLevel: 265, stage: 2 },
    },
  ];
  const parts = specs.map(
    (s, i): CraftPart => ({
      id: s.id,
      parentId: i === 0 ? null : specs[i - 1].id,
      name: s.name,
      title: s.name,
      position: [0, -1 - i, 0],
      rotation: [0, 0, 0, 1],
      dryMass: s.dry,
      size: [1.25, 1, 1.25],
      stage: s.engine?.stage ?? -1,
      angularDrag: 2,
      bodyLiftMultiplier: 0,
      crashTolerance: 9,
      dragCube: s.over?.dragCube ?? cubeOf(s.name),
      resources: s.propellant
        ? [
            { name: "LiquidFuel", units: s.propellant * 90 },
            { name: "Oxidizer", units: s.propellant * 110 },
          ].map(({ name, units }) => ({
            name,
            amount: units,
            maxAmount: units,
            density: 0.005,
          }))
        : [],
      stackAttachments: [
        ...(i > 0
          ? [
              {
                partId: specs[i - 1].id,
                direction: [0, 1, 0] as [number, number, number],
              },
            ]
          : []),
        ...(i < specs.length - 1
          ? [
              {
                partId: specs[i + 1].id,
                direction: [0, -1, 0] as [number, number, number],
              },
            ]
          : []),
      ],
      ...(s.engine
        ? {
            engine: {
              maxThrust: s.engine.thrust,
              thrustLimiter: 1,
              throttleLocked: false,
              isp: isp(s.engine.vacuum, s.engine.seaLevel),
              propellants: [
                { name: "LiquidFuel", ratio: 0.9 },
                { name: "Oxidizer", ratio: 1.1 },
              ],
              gimbalRange: 3,
              thrustPosition: [0, 0, 0],
              thrustDirection: [0, 1, 0],
            },
          }
        : {}),
      ...s.over,
    }),
  );
  return { name: "Faired", rootPartId: "core", aerodynamics: "stock", parts };
}

/*
 * Straight up to a kilometre, over as the square root of height with the nose
 * within five degrees of the path, a coast once the apoapsis is at 80 km, and
 * a level burn from 45 s before it.
 */
const climb: Pilot = {
  id: "climb",
  begin: () => {
    let phase: "climb" | "coast" | "circularise" | "done" = "climb";
    let lit = false;
    let lastStaged = Number.NEGATIVE_INFINITY;
    const command = (s: PilotState) => {
      if (phase === "climb" && s.apoapsis >= 80_000) phase = "coast";
      if (
        phase === "coast" &&
        s.altitude > 70_000 &&
        (s.timeToApoapsis ?? Number.POSITIVE_INFINITY) < 45
      )
        phase = "circularise";
      if (phase === "circularise" && s.periapsis >= 72_000) phase = "done";
      if (phase === "circularise")
        return { throttle: 1, attitude: level(0) } as const;
      if (phase !== "climb")
        return {
          throttle: 0,
          attitude: { kind: "prograde", frame: "orbit" },
        } as const;
      const over = Math.min(1, Math.max(0, (s.altitude - 1_000) / 44_500));
      let pitch = 90 * (1 - Math.sqrt(over));
      if (s.surfaceSpeed > 50) {
        const path =
          (Math.asin(
            Math.max(-1, Math.min(1, s.verticalSpeed / s.surfaceSpeed)),
          ) *
            180) /
          Math.PI;
        pitch = Math.max(path - 5, Math.min(path + 5, pitch));
      }
      return { throttle: 1, attitude: level(pitch) } as const;
    };
    const level = (pitch: number) =>
      ({ kind: "heading", heading: 90, pitch }) as const;
    return {
      reached: new Map(),
      covers: new Set(),
      events: [],
      error: undefined,
      get finished() {
        return phase === "done";
      },
      step(s: PilotState) {
        const flown = command(s);
        const dry =
          s.availableThrust <= 0 && s.enginesAhead && s.t - lastStaged > 0.1;
        const stage = !lit || dry ? 1 : 0;
        if (stage) lastStaged = s.t;
        lit = true;
        return { ...flown, stage };
      },
    };
  },
};

const fly = (craft: PredictionCraft) =>
  simulate(
    { ...base, craft, plan: { steps: [] } },
    { aero: stockAero, pilot: climb, attitude: "commanded", maxTime: 1_500 },
  );

const flow = (parts: number, over: Partial<AirFlow> = {}): AirFlow => ({
  velocity: [40, 300, 0],
  angularVelocity: [0, 0, 0],
  centreOfMass: [0, -5, 0],
  density: 1,
  pressure: 90,
  mach: 0.9,
  partMass: Array.from({ length: parts }, () => 1),
  ...over,
});

describe("parts inside a closed fairing or cargo bay", () => {
  it("lets a rocket with a faired payload reach the orbit a separate integrator gives it", async () => {
    /*
     * A point-mass integrator run apart from this engine, with no drag on the
     * payload and the payload's underside covering its share of the fairing
     * base's top face, has the apoapsis at 50.63 km 90 s after launch and
     * 2,242 m/s left in orbit.
     */
    const run = await fly(rocket());
    const lit = run.stages[0].t;
    const at = run.samples.find((s) => s.t >= lit + 90);
    const apoapsis = at?.orbit.apoapsis ?? Number.NaN;
    expect(Math.abs(apoapsis - 50_633)).toBeLessThan(50_633 * 0.01);
    expect(run.outcome.kind).toBe("orbit");
    const left = run.samples.at(-1)?.dv.summary.totalDvVac ?? Number.NaN;
    expect(Math.abs(left - 2_242)).toBeLessThan(15);
  });

  it("takes no drag, lift or damping from a shielded part, whatever it is made of", () => {
    const fin: Partial<CraftPart> = {
      bodyLiftMultiplier: 1,
      liftingSurface: {
        liftCoefficient: 1,
        normal: [1, 0, 0],
        internalDrag: true,
      },
    };
    const [part] = rocket({ ...fin, ...SHIELDED }).parts;
    const [open] = rocket(fin).parts;
    const spinning = flow(1, { angularVelocity: [0.5, 0.5, 0.5] });
    const loads = stockAero.configure([{ part }]).loads(spinning);
    expect(length(loads?.force ?? [1, 1, 1])).toBe(0);
    expect(length(loads?.torque ?? [1, 1, 1])).toBe(0);
    const bare = stockAero.configure([{ part: open }]).loads(spinning);
    expect(length(bare?.force ?? [0, 0, 0])).toBeGreaterThan(1);
    expect(length(bare?.torque ?? [0, 0, 0])).toBeGreaterThan(0);
  });

  const faired = (jettisonedByStage: boolean, stage: number) => {
    const craft = rocket({ shieldedBy: ["fairing"] });
    return new LiveCraft({
      ...craft,
      parts: craft.parts.map((p) =>
        p.id === "fairing"
          ? { ...p, stage, fairingPanels: { mass: 0.2, jettisonedByStage } }
          : p,
      ),
    });
  };
  const inside = (live: LiveCraft) =>
    live
      .aeroParts()
      .filter((s) => s.shielded)
      .map((s) => s.part.id);

  it("opens to the air once the stage that throws the fairing's panels off has fired", () => {
    const live = faired(true, 0);
    live.fireStage();
    live.fireStage();
    expect(inside(live)).toEqual(["core", "computer", "cargo"]);
    const before = live.shapeVersion;
    live.fireStage();
    expect(inside(live)).toEqual([]);
    expect(live.shapeVersion).toBeGreaterThan(before);
  });

  it("stays out of the air behind a fairing no stage opens, and is in it once the fairing has left the craft", () => {
    const kept = faired(false, 0);
    while (kept.stage > 0) kept.fireStage();
    expect(inside(kept)).toEqual(["core", "computer", "cargo"]);

    const craft = rocket({ shieldedBy: ["engine-1"] });
    const live = new LiveCraft(craft);
    live.fireStage();
    expect(inside(live)).toHaveLength(3);
    live.fireStage();
    expect(inside(live)).toEqual([]);
  });

  it("leaves a shielded wing out of the centre of lift", () => {
    const wing: Partial<CraftPart> = {
      liftingSurface: {
        liftCoefficient: 1,
        normal: [1, 0, 0],
        internalDrag: true,
      },
    };
    const [inside] = rocket({ ...wing, ...SHIELDED }).parts;
    const [, outside] = rocket(wing).parts;
    const centre = (parts: CraftPart[]) =>
      stockAero
        .configure(parts.map((part) => ({ part })))
        .centreOfLift?.(flow(parts.length));
    expect(centre([inside, outside])).toEqual(centre([outside]));
    expect(centre([inside])).toBeUndefined();
  });
});

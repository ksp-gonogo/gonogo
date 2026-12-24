import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  airHeating,
  areaOfIntersection,
  cubeAlong,
  densityThermalLerp,
  HEATING,
  HeatingModel,
  type HeatingMoment,
  rectRectIntersection,
  solarAirFactor,
} from "./heating";
import type { AeroPartState } from "./providers";
import type { CraftPart, PartThermal } from "./types";

const h = HEATING;

const AIR = {
  adiabaticIndex: 1.4,
  convectionMultiplier: 1,
  shockTemperatureMultiplier: 1,
  reentryHeatScale: 1,
  temperature: 250,
};

describe("airHeating", () => {
  it("works the Newtonian shock and coefficient below the Mach blend", () => {
    const a = airHeating({ ...AIR, speed: 400, mach: 1.2, density: 0.5 });
    expect(a.shockTemperature).toBeCloseTo(400, 9);
    expect(a.externalTemperature).toBeCloseTo(400, 9);
    expect(a.convectiveCoefficient).toBeCloseTo(
      Math.sqrt(0.5) * (8.14 + 400) * 4,
      9,
    );
    expect(a.pseudoReynolds).toBeCloseTo(200, 9);
  });

  it("works the Mach shock and coefficient above the blend", () => {
    const a = airHeating({
      ...AIR,
      speed: 2500,
      mach: 8,
      density: 0.01,
      reentryHeatScale: 0.5,
      convectionMultiplier: 0.9,
    });
    expect(a.shockTemperature).toBeCloseTo(21 * 2500 ** 0.75 * 0.5, 6);
    expect(a.convectiveCoefficient).toBeCloseTo(
      1e-7 * 7 * Math.sqrt(0.01) * 2500 ** 3 * 0.9,
      6,
    );
  });

  it("blends the two between Mach 2 and 5 by the cube of the share", () => {
    const speed = 1000;
    const density = 0.2;
    const a = airHeating({ ...AIR, speed, mach: 3.5, density });
    const t = 0.5 ** 3;
    const newtonian = Math.sqrt(density) * (8.14 + speed) * 4;
    const mach = 1e-7 * 7 * Math.sqrt(density) * speed ** 3;
    expect(a.shockTemperature).toBeCloseTo(
      speed + (21 * speed ** 0.75 - speed) * t,
      9,
    );
    expect(a.convectiveCoefficient).toBeCloseTo(
      newtonian + (mach - newtonian) * t,
      9,
    );
  });

  it("keeps the air's own temperature where it is hotter than the shock", () => {
    const a = airHeating({ ...AIR, speed: 100, mach: 0.3, density: 1.2 });
    expect(a.externalTemperature).toBe(250);
    /* Above 1 kg/m³ the density is taken whole, not by its root. */
    expect(a.convectiveCoefficient).toBeCloseTo(1.2 * (8.14 + 100) * 4, 9);
  });
});

describe("densityThermalLerp", () => {
  it("takes each of the game's three branches", () => {
    expect(densityThermalLerp(0, 0, 1.4)).toBe(1);
    expect(densityThermalLerp(0.01, 0.5, 1.4)).toBeCloseTo(
      1 - Math.sqrt(Math.sqrt(0.01)),
      12,
    );
    expect(densityThermalLerp(0.1, 0.5, 1.4)).toBeCloseTo(
      0.75 - Math.sqrt(0.1),
      12,
    );
    expect(densityThermalLerp(1, 0.5, 1.4)).toBeCloseTo(0.0625, 12);
  });

  it("compresses the air behind the shock above Mach 1", () => {
    const m2 = 9;
    const behind = ((2.4 * m2) / (2 + 0.4 * m2)) * 0.01;
    expect(densityThermalLerp(0.01, 3, 1.4)).toBeCloseTo(
      1 - Math.sqrt(Math.sqrt(behind)),
      12,
    );
  });
});

describe("solarAirFactor", () => {
  it("lets the whole light through in vacuum", () => {
    expect(solarAirFactor(1, 0, 10, 1.2)).toBe(1);
  });

  it("dims the light by the air mass along the line to the star", () => {
    const r = 10;
    const k = 0.85 * 1.2;
    expect(solarAirFactor(1, 1.2, r, 1.2)).toBeCloseTo(
      k / (k + 1.2 * 1 * 0.15),
      12,
    );
    const below = Math.sqrt(2 * r + 1);
    expect(solarAirFactor(-0.5, 1.2, r, 1.2)).toBeCloseTo(
      k / (k + 1.2 * below * 0.15),
      12,
    );
  });
});

describe("rectRectIntersection", () => {
  it("gives the share of the part's box inside the central box", () => {
    expect(rectRectIntersection(1, 1, -1, 1, -1, 1)).toBe(1);
    expect(rectRectIntersection(1, 1, 0, 2, 0, 2)).toBeCloseTo(0.25, 12);
    expect(rectRectIntersection(1, 1, 2, 3, 2, 3)).toBe(0);
    expect(rectRectIntersection(1, 1, 0, 0, 0, 1)).toBe(0);
  });
});

describe("areaOfIntersection", () => {
  it("covers the edge cases the game returns early on", () => {
    expect(areaOfIntersection(1, 1, 4)).toBe(0);
    expect(areaOfIntersection(1, 0, 0)).toBe(1);
    expect(areaOfIntersection(0, 1, 0)).toBe(0);
    expect(areaOfIntersection(2, 1, 0.25)).toBe(1);
    expect(areaOfIntersection(1, 2, 0.25)).toBeCloseTo(0.25, 12);
  });

  it("works the lens two equal circles share", () => {
    /* Two unit circles a radius apart share 2π/3 − √3/2 of area. */
    expect(areaOfIntersection(1, 1, 1)).toBeCloseTo(
      ((2 * Math.PI) / 3 - Math.sqrt(3) / 2) / Math.PI,
      9,
    );
  });
});

describe("cubeAlong", () => {
  const area = [1, 1, 2, 2, 1, 1];
  const drag = [1, 1, 1, 1, 1, 1];
  const depth = [1, 1, 3, 3, 1, 1];

  it("reads the face the direction points through", () => {
    const along = cubeAlong([0, 1, 0], area, drag, depth, 0.5);
    expect(along.crossSectionalArea).toBeCloseTo(2, 12);
    expect(along.depth).toBeCloseTo(3, 12);
    expect(along.taperDot).toBeCloseTo(1, 12);
  });

  it("averages depth and taper over the faces toward the direction", () => {
    const d = Math.SQRT1_2;
    const along = cubeAlong([d, d, 0], area, [0.5, 1, 1, 1, 1, 1], depth, 0.5);
    expect(along.crossSectionalArea).toBeCloseTo(d * 1 + d * 2, 12);
    expect(along.depth).toBeCloseTo((d * 1 + d * 3) / (2 * d), 12);
    /* A face with a coefficient under 1 counts by its inverse. */
    expect(along.taperDot).toBeCloseTo((d * 2 + d * 1) / (2 * d), 12);
  });
});

const THERMAL: PartThermal = {
  maxTemp: 2000,
  skinMaxTemp: 2400,
  thermalMassModifier: 1,
  skinThermalMassModifier: 1,
  skinMassPerArea: 1,
  heatConductivity: 0.12,
  skinInternalConductionMult: 0,
  skinSkinConductionMult: 1,
  heatConvectiveConstant: 1,
  emissiveConstant: 0.4,
  absorptiveConstant: 0.25,
  shieldedFromAirstream: false,
};

const CUBE_AREA = [1, 1, 2, 2, 1, 1] as const;

function part(
  id: string,
  thermal: PartThermal | undefined,
  overrides: Partial<CraftPart> = {},
): CraftPart {
  return {
    id,
    name: id,
    title: `Part ${id}`,
    position: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    dryMass: 1,
    size: [1, 1, 1],
    stage: -1,
    resources: [],
    angularDrag: 2,
    stackAttachments: [],
    dragCube: {
      area: [...CUBE_AREA],
      drag: [1, 1, 1, 1, 1, 1],
      depth: [1, 1, 1, 1, 1, 1],
    },
    ...(thermal ? { thermal } : {}),
    ...overrides,
  } as CraftPart;
}

const states = (...parts: CraftPart[]): AeroPartState[] =>
  parts.map((p) => ({ part: p }));

const VACUUM: HeatingMoment = {
  velocity: [0, 0, 0],
  down: [0, -1, 0],
  bodyFlux: 0,
  spaceTemperature: 3,
};

/* The radiating area is the cube's whole surface; the skin's mass is its share of the part's heat capacity. */
const radArea = CUBE_AREA.reduce((s, a) => s + a, 0);
const skinMass = Math.max(
  0.1,
  Math.min(0.001 * 1 * 1 * radArea * 800, 1 * 800 * 0.5),
);

describe("HeatingModel", () => {
  it("cools a hot skin in vacuum by radiation alone", () => {
    const model = new HeatingModel();
    const skin = 1500;
    const p = part("a", {
      ...THERMAL,
      temperature: 300,
      skinTemperature: skin,
    });
    const dt = 0.1;
    model.step(states(p), {}, VACUUM, dt);
    const sigma = h.stefanBoltzmann * THERMAL.emissiveConstant * 0.001;
    const expected =
      skin - (skin ** 4 - 3 ** 4) * sigma * radArea * (dt / skinMass);
    const out = model.figures?.parts.a;
    expect(out?.skinTemperature).toBeCloseTo(expected, 9);
    /* With no skin to internal conduction the insides hold. */
    expect(out?.temperature).toBe(300);
  });

  it("warms a skin at the background's temperature by the sunlight on the faces toward the star", () => {
    const model = new HeatingModel();
    const p = part("a", { ...THERMAL, temperature: 3, skinTemperature: 3 });
    const dt = 0.5;
    const flux = 1360;
    model.step(
      states(p),
      {},
      { ...VACUUM, sun: { direction: [0, 1, 0], flux } },
      dt,
    );
    const absorbed = THERMAL.absorptiveConstant * 0.001 * flux * CUBE_AREA[2];
    expect(model.figures?.parts.a.skinTemperature).toBeCloseTo(
      3 + absorbed * (dt / skinMass),
      9,
    );
  });

  it("conducts between the skin and the insides, damped by the convergence factor", () => {
    const model = new HeatingModel();
    const p = part("a", {
      ...THERMAL,
      skinInternalConductionMult: 1,
      emissiveConstant: 0,
      temperature: 300,
      skinTemperature: 400,
    });
    const dt = 0.02;
    model.step(states(p), {}, VACUUM, dt);
    const thermalMass = Math.max(1 * 800 - skinMass, 0.1);
    const k =
      radArea *
      1 *
      (h.conductionFactor * 10 * THERMAL.heatConductivity * 0.5) *
      h.skinInternalConductionFactor;
    const flow = k * 100;
    const out = model.figures?.parts.a;
    expect(out?.temperature).toBeCloseTo(
      300 + flow * h.thermalConvergenceFactor * (dt / thermalMass),
      9,
    );
    expect(out?.skinTemperature).toBeCloseTo(
      400 - flow * h.thermalConvergenceFactor * (dt / skinMass),
      9,
    );
  });

  it("starts a part with no temperature of its own at the air's, and holds it there while the craft stands still", () => {
    const model = new HeatingModel();
    const p = part("a", { ...THERMAL, emissiveConstant: 0 });
    const air = {
      speed: 0,
      mach: 0,
      density: 1.2,
      temperature: 288,
      adiabaticIndex: 1.4,
      convectionMultiplier: 1,
      shockTemperatureMultiplier: 1,
      reentryHeatScale: 1,
    };
    for (let i = 0; i < 100; i++)
      model.step(states(p), {}, { ...VACUUM, air }, 0.02);
    const out = model.figures?.parts.a;
    expect(out?.temperature).toBeCloseTo(288, 6);
    expect(out?.skinTemperature).toBeCloseTo(288, 6);
  });

  it("reports a part once, on the step it first goes over a limit", () => {
    const model = new HeatingModel();
    const p = part("a", {
      ...THERMAL,
      temperature: 300,
      skinTemperature: 2500,
    });
    const first = model.step(states(p), {}, VACUUM, 0.01);
    expect(first.overheated.map((o) => o.id)).toEqual(["a"]);
    expect(model.figures?.maxSkinTempRatio).toBeGreaterThan(1);
    expect(model.figures?.hottestPartId).toBe("a");
    const second = model.step(states(p), {}, VACUUM, 0.01);
    expect(second.overheated).toEqual([]);
  });

  it("gives no figure for a part whose limits were not heard", () => {
    const model = new HeatingModel();
    model.step(states(part("bare", undefined)), {}, VACUUM, 0.1);
    expect(model.figures).toBeUndefined();

    model.step(
      states(
        part("bare", undefined),
        part("known", { ...THERMAL, temperature: 300, skinTemperature: 300 }),
      ),
      {},
      VACUUM,
      0.1,
    );
    expect(Object.keys(model.figures?.parts ?? {})).toEqual(["known"]);
  });

  it("gives no figure for a part with limits but no drag cube", () => {
    const model = new HeatingModel();
    model.step(
      states(part("finned", THERMAL, { dragCube: undefined })),
      {},
      VACUUM,
      0.1,
    );
    expect(model.figures).toBeUndefined();
  });

  it("burns a heat shield's ablator above its threshold and carries the heat away a step later", () => {
    const model = new HeatingModel();
    const ablator = {
      resource: "Ablator",
      lossExp: -7000,
      lossConst: 20,
      pyrolysisLossFactor: 6000,
      ablationTempThresh: 500,
      reentryConductivity: 0.01,
    };
    const shield = part(
      "shield",
      {
        ...THERMAL,
        emissiveConstant: 0,
        temperature: 300,
        skinTemperature: 1500,
        ablator,
      },
      {
        resources: [
          {
            name: "Ablator",
            amount: 200,
            maxAmount: 200,
            density: 0.001,
            specificHeatCapacity: 400,
          },
        ],
      },
    );
    const tanks = { shield: { Ablator: 200 } };
    const dt = 0.1;
    const first = model.step(states(shield), tanks, VACUUM, dt);
    const loss = 20 * Math.exp(-7000 / 1500) * 200;
    expect(first.ablated).toEqual([
      { partId: "shield", resource: "Ablator", units: expect.any(Number) },
    ]);
    expect(first.ablated[0].units).toBeCloseTo(loss * dt, 9);
    const flux = 6000 * 400 * loss * 0.001;
    expect(model.figures?.heatShieldFlux).toBeCloseTo(flux, 6);
    expect(model.figures?.heatShieldTemp).toBe(300);

    model.step(states(shield), tanks, VACUUM, dt);
    expect(model.figures?.parts.shield.skinTemperature).toBeCloseTo(
      1500 - flux * (dt / skinMass),
      6,
    );
  });
});

/*
 * A Mk1 pod with a 1.25 m heat shield, shield first from 70 km to 5.8 km, as
 * the game flew it: the air each step met (one row per second, the shield's
 * side to the airstream), the ablator the shield held, and every part's
 * temperatures after the step.
 */
const capture: { parts: CraftPart[]; rows: CaptureRow[] } = JSON.parse(
  readFileSync(
    new URL("./__fixtures__/reentry.heating.json", import.meta.url),
    "utf8",
  ),
);
const SHIELD = "56417390";

interface CaptureRow {
  dt: number;
  moment: HeatingMoment;
  tanks?: Record<string, Record<string, number>>;
  /** The game's temperatures after the step, by part id. */
  parts: Record<string, { temperature: number; skinTemperature: number }>;
}

/** Each row's ours-against-the-game skin temperatures, by part id. */
function flyCapture() {
  const model = new HeatingModel();
  return capture.rows.map((row) => {
    model.step(states(...capture.parts), row.tanks ?? {}, row.moment, row.dt);
    return Object.fromEntries(
      Object.entries(row.parts).map(([id, game]) => [
        id,
        {
          game: game.skinTemperature,
          ours: model.figures?.parts[id]?.skinTemperature,
        },
      ]),
    );
  });
}

describe("a recorded re-entry", () => {
  it("brings the heat shield's skin to the game's peak, within a twentieth", () => {
    const shield = flyCapture().map((row) => row[SHIELD]);
    const peak = (key: "game" | "ours") =>
      Math.max(...shield.map((s) => s[key] ?? Number.NaN));
    expect(Math.abs(peak("ours") - peak("game")) / peak("game")).toBeLessThan(
      0.05,
    );
  });

  it("drops the shadows the shock left when the craft loses a part", () => {
    const model = new HeatingModel();
    const [pod, chute, shield] = capture.parts;
    const air = capture.rows[capture.rows.length - 1].moment;
    const fast = capture.rows[150].moment;
    const podAfter = (parts: CraftPart[]) => {
      model.step(states(...parts), {}, air, 1);
      return model.figures?.parts[pod.id]?.skinTemperature ?? Number.NaN;
    };
    model.step(states(pod, chute, shield), {}, fast, 1);
    const hidden = podAfter([pod, chute, shield]);
    const before = podAfter([pod, chute, shield]);
    const shadowed = Math.abs(before - hidden);
    const bare = Math.abs(podAfter([pod, shield]) - before);
    expect(bare).toBeGreaterThan(5 * shadowed);
  });

  it("warms the parts behind the shield through what joins them to it", () => {
    const model = new HeatingModel();
    const peaks: Record<string, number> = {};
    for (const row of capture.rows) {
      model.step(states(...capture.parts), row.tanks ?? {}, row.moment, row.dt);
      for (const [id, figures] of Object.entries(model.figures?.parts ?? {}))
        peaks[id] = Math.max(peaks[id] ?? 0, figures.temperature);
    }
    for (const id of Object.keys(peaks)) {
      const game = Math.max(
        ...capture.rows.map((r: CaptureRow) => r.parts[id].temperature),
      );
      expect(Math.abs(peaks[id] - game) / game).toBeLessThan(0.08);
    }
  });

  it("keeps every part's temperatures within a twentieth of the game's through the flight", () => {
    let worst = 0;
    for (const row of flyCapture())
      for (const { game, ours } of Object.values(row))
        worst = Math.max(worst, Math.abs((ours ?? 0) - game) / game);
    expect(worst).toBeLessThan(0.05);
  });
});

import { describe, expect, it } from "vitest";
import { type SuicideBurnInputs, solveSuicideBurn } from "./solveLanding";

const MUN_MU = 6.5138398e10;
const MUN_RADIUS = 200_000;

/** How a flight flown step by step ended: on the ground at a speed, at rest above it, or still aloft when the time ran out. */
interface Flown {
  end: "ground" | "stopped" | "aloft";
  seconds: number;
  speed: number;
  altitude: number;
}

/*
 * The descent flown a second way, to hold the solve against: the craft's
 * position and velocity as plain x and y about the body's centre, moved in
 * steps of two milliseconds under gravity, with full thrust against the
 * velocity from `igniteAt` seconds on until the craft stops, lands or runs dry.
 */
function fly(inp: SuicideBurnInputs, igniteAt: number | null): Flown {
  const mu = inp.mu as number;
  const start = (inp.bodyRadius as number) + (inp.altitudeAsl as number);
  const ground = start - (inp.heightFromTerrain as number);
  const down = -(inp.verticalSpeed as number);
  const thrust = inp.availableThrust ?? 0;
  const flow =
    inp.exhaustVelocity === undefined ? 0 : thrust / inp.exhaustVelocity;
  const dry = inp.burnoutMass ?? 0;
  const dt = 0.002;
  let [x, y] = [0, start];
  let vx = Math.sqrt(
    Math.max(0, (inp.surfaceSpeed as number) ** 2 - down ** 2),
  );
  let vy = -down;
  let mass = inp.totalMass ?? 1;
  for (let t = 0; t < 5_000; t += dt) {
    const r = Math.hypot(x, y);
    const speed = Math.hypot(vx, vy);
    const altitude = r - ground;
    if (altitude <= 0) return { end: "ground", seconds: t, speed, altitude };
    const burning = igniteAt !== null && t >= igniteAt && mass > dry;
    const push = burning ? thrust / mass : 0;
    if (burning && push * dt >= speed)
      return { end: "stopped", seconds: t, speed: 0, altitude };
    vx += (-(mu * x) / r ** 3 - (push * vx) / Math.max(speed, 1e-9)) * dt;
    vy += (-(mu * y) / r ** 3 - (push * vy) / Math.max(speed, 1e-9)) * dt;
    x += vx * dt;
    y += vy * dt;
    if (burning) mass -= flow * dt;
  }
  return {
    end: "aloft",
    seconds: 5_000,
    speed: Math.hypot(vx, vy),
    altitude: 0,
  };
}

/*
 * A lander that has lowered its periapsis from a 10 km Mun orbit to 5 km under
 * the surface, met 8 km up on the way down: about 560 m/s, nearly all of it
 * sideways.
 */
const APOAPSIS = MUN_RADIUS + 10_000;
const PERIAPSIS = MUN_RADIUS - 5_000;
const SMA = (APOAPSIS + PERIAPSIS) / 2;
const ECC = (APOAPSIS - PERIAPSIS) / (APOAPSIS + PERIAPSIS);

/** The mean anomaly on the way down at `radius` from the Mun's centre. */
function meanAnomalyAt(radius: number): number {
  const eccentric = 2 * Math.PI - Math.acos((1 - radius / SMA) / ECC);
  return eccentric - ECC * Math.sin(eccentric);
}

function speedAt(radius: number): number {
  return Math.sqrt(MUN_MU * (2 / radius - 1 / SMA));
}

const FROM = MUN_RADIUS + 8_000;
const ACROSS = Math.sqrt(MUN_MU * SMA * (1 - ECC * ECC)) / FROM;

const FROM_LOW_ORBIT: SuicideBurnInputs = {
  heightFromTerrain: 8_000,
  altitudeAsl: 8_000,
  verticalSpeed: -Math.sqrt(speedAt(FROM) ** 2 - ACROSS ** 2),
  surfaceSpeed: speedAt(FROM),
  mu: MUN_MU,
  bodyRadius: MUN_RADIUS,
  availableThrust: 60,
  totalMass: 4,
  exhaustVelocity: 3_400,
  burnoutMass: 2,
};

describe("solveSuicideBurn: a Mun descent from low orbit", () => {
  const s = solveSuicideBurn(FROM_LOW_ORBIT);

  it("is a solved vacuum descent", () => {
    expect(s.state).toBe("vacuum-solved");
  });

  it("splits the velocity into its vertical part and the far larger horizontal one", () => {
    expect(s.verticalSpeed).toBeCloseTo(
      -(FROM_LOW_ORBIT.verticalSpeed ?? 0),
      6,
    );
    expect(s.horizontalSpeed).toBeCloseTo(ACROSS, 6);
    expect(ACROSS).toBeGreaterThan(550);
  });

  it("reaches the surface when the orbit does, by Kepler's equation", () => {
    const seconds =
      (meanAnomalyAt(MUN_RADIUS) - meanAnomalyAt(FROM)) /
      Math.sqrt(MUN_MU / SMA ** 3);
    expect(s.timeToImpact).toBeCloseTo(seconds, 1);
  });

  it("hits at the orbit's speed at the surface", () => {
    expect(s.speedAtImpact).toBeCloseTo(speedAt(MUN_RADIUS), 2);
  });

  it("has a landing vector: a burn begun now stops the craft above the ground", () => {
    expect(s.bestSpeedAtImpact).toBe(0);
    expect(fly(FROM_LOW_ORBIT, 0).end).toBe("stopped");
  });

  it("counts down to the last ignition that stops the craft above the ground", () => {
    const countdown = s.suicideBurnCountdown as number;
    expect(countdown).toBeGreaterThan(0);
    const early = fly(FROM_LOW_ORBIT, countdown - 0.5);
    expect(early.end).toBe("stopped");
    expect(early.altitude).toBeLessThan(200);
    const late = fly(FROM_LOW_ORBIT, countdown + 0.5);
    expect(late.end).toBe("ground");
    expect(late.speed).toBeGreaterThan(10);
  });

  it("puts the ignition height where the coast is at that instant, far under the craft", () => {
    const ignition = s.ignitionAltitude as number;
    expect(ignition).toBeGreaterThan(0);
    expect(ignition).toBeLessThan(2_000);
  });

  it("prices the burn near the speed it removes", () => {
    // The burn removes the speed the craft has at ignition, and a little more for the gravity it fights meanwhile.
    expect(s.burnDeltaV as number).toBeGreaterThan(speedAt(FROM));
    expect(s.burnDeltaV as number).toBeLessThan(speedAt(FROM) * 1.1);
    expect(s.burnDuration as number).toBeGreaterThan(25);
    expect(s.burnDuration as number).toBeLessThan(45);
  });
});

/*
 * A straight-down descent with no engine figures, on a body so large that
 * gravity is the same all the way down, so it can be worked by hand: g = 1.6
 * and aMax = 20 kN / 5 t = 4, so the burn slows the craft at 2.4 m/s^2.
 */
describe("solveSuicideBurn: where and when to ignite, straight down", () => {
  const G = 1.6;
  const R = 2e9;
  const H = 2_000;
  const V = 40;
  const A = 4;
  const s = solveSuicideBurn({
    heightFromTerrain: H,
    altitudeAsl: H,
    verticalSpeed: -V,
    surfaceSpeed: V,
    mu: G * R * R,
    bodyRadius: R,
    availableThrust: 20,
    totalMass: 5,
  });
  // Falling to height x the craft has v^2 = V^2 + 2G(H - x), and stopping it from there takes v^2 / 2(A - G) of height: the two agree at x = (V^2 + 2GH) / 2A.
  const ignitionHeight = (V * V + 2 * G * H) / (2 * A);
  const speedThere = Math.sqrt(V * V + 2 * G * (H - ignitionHeight));

  it("lights at the height from which the burn just stops the craft, at the speed it has by then", () => {
    expect(ignitionHeight).toBe(1_000);
    expect(s.ignitionAltitude as number).toBeCloseTo(ignitionHeight, 0);
  });

  it("counts down the fall from here to that height", () => {
    expect(s.suicideBurnCountdown as number).toBeCloseTo(
      (speedThere - V) / G,
      2,
    );
  });

  it("prices the burn from the ignition point", () => {
    const seconds = speedThere / (A - G);
    expect(s.burnDuration as number).toBeCloseTo(seconds, 2);
    expect(s.burnDeltaV as number).toBeCloseTo(A * seconds, 1);
  });

  it("falls for as long as the drop takes", () => {
    expect(s.timeToImpact as number).toBeCloseTo(
      (-V + Math.sqrt(V * V + 2 * G * H)) / G,
      2,
    );
    expect(s.speedAtImpact as number).toBeCloseTo(
      Math.sqrt(V * V + 2 * G * H),
      2,
    );
  });
});

/** The engine that lightens as it burns: the craft slows harder as its mass falls, and the burn ends when the stage's fuel does. */
describe("solveSuicideBurn: an engine with its exhaust velocity and burnout mass", () => {
  /*
   * The `descending-too-fast-to-stop` render fixture: Mun, 12 km AGL, 350 m/s down and 100 m/s horizontal, 18 kN over 5 t (dry 3 t), 900 m/s dV, local TWR about 2.48.
   * ve = 900 / ln(5/3) = 1761.85 m/s (Isp about 179.6 s), and burnoutMass is the stage's dry 3 t.
   */
  const HIGH_SPEED: SuicideBurnInputs = {
    heightFromTerrain: 12_000,
    altitudeAsl: 12_000,
    verticalSpeed: -350,
    surfaceSpeed: 364.0054944640259,
    mu: MUN_MU,
    bodyRadius: MUN_RADIUS,
    availableThrust: 18,
    totalMass: 5,
    exhaustVelocity: 900 / Math.log(5 / 3),
    burnoutMass: 3,
  };

  it("has no landing vector when the craft falls too fast to stop in the height left", () => {
    const s = solveSuicideBurn(HIGH_SPEED);
    const flown = fly(HIGH_SPEED, 0);
    expect(flown.end).toBe("ground");
    expect(s.bestSpeedAtImpact as number).toBeGreaterThan(0.5);
    expect(s.bestSpeedAtImpact as number).toBeCloseTo(flown.speed, 0);
    expect(s.suicideBurnCountdown).toBe(0);
    // Past the ignition point the height to light at is the craft's own.
    expect(s.ignitionAltitude).toBe(12_000);
  });

  it("stops sooner than the same thrust on an unchanging mass would", () => {
    const lightening = solveSuicideBurn(HIGH_SPEED);
    const unchanging = solveSuicideBurn({
      ...HIGH_SPEED,
      exhaustVelocity: undefined,
      burnoutMass: undefined,
    });
    expect(unchanging.bestSpeedAtImpact as number).toBeGreaterThan(
      lightening.bestSpeedAtImpact as number,
    );
  });

  it("gives a touchdown of 0 for a burn that fits (60 m/s at 3 km)", () => {
    const gentle = {
      ...HIGH_SPEED,
      heightFromTerrain: 3_000,
      altitudeAsl: 3_000,
      verticalSpeed: -55,
      surfaceSpeed: 60,
    };
    const s = solveSuicideBurn(gentle);
    expect(s.bestSpeedAtImpact).toBe(0);
    const countdown = s.suicideBurnCountdown as number;
    expect(countdown).toBeGreaterThan(0);
    expect(fly(gentle, countdown - 0.5).end).toBe("stopped");
    expect(fly(gentle, countdown + 0.5).end).toBe("ground");
  });

  it("has no landing vector when the fuel runs out before the craft stops, whatever the height", () => {
    // 100 km up with about 200 m/s of stage dV against 364 m/s to remove.
    const thirsty = {
      ...HIGH_SPEED,
      heightFromTerrain: 100_000,
      altitudeAsl: 100_000,
      exhaustVelocity: 200 / Math.log(5 / 3),
    };
    const s = solveSuicideBurn(thirsty);
    const flown = fly(thirsty, 0);
    expect(flown.end).toBe("ground");
    expect(s.burnDeltaV as number).toBeGreaterThan(200);
    expect(s.bestSpeedAtImpact as number).toBeCloseTo(flown.speed, 0);
  });
});

describe("solveSuicideBurn: a coast that does not come down", () => {
  // Circular speed 10 km over the Mun, sinking at 2 m/s: the path dips and climbs again far above the ground.
  const s = solveSuicideBurn({
    ...FROM_LOW_ORBIT,
    heightFromTerrain: 10_000,
    altitudeAsl: 10_000,
    verticalSpeed: -2,
    surfaceSpeed: Math.hypot(2, Math.sqrt(MUN_MU / (MUN_RADIUS + 10_000))),
  });

  it("states no impact and no ignition", () => {
    expect(s.state).toBe("vacuum-solved");
    expect(s.timeToImpact).toBeNull();
    expect(s.speedAtImpact).toBeNull();
    expect(s.suicideBurnCountdown).toBeNull();
    expect(s.ignitionAltitude).toBeNull();
  });

  it("still says a burn begun now would stop the craft", () => {
    expect(s.bestSpeedAtImpact).toBe(0);
  });
});

describe("solveSuicideBurn: gating", () => {
  it("not-descending when climbing", () => {
    const s = solveSuicideBurn({ ...FROM_LOW_ORBIT, verticalSpeed: 5 });
    expect(s.state).toBe("not-descending");
    expect(s.suicideBurnCountdown).toBeNull();
    expect(s.burnDeltaV).toBeNull();
  });

  it("not-descending when already at/below terrain", () => {
    const s = solveSuicideBurn({ ...FROM_LOW_ORBIT, heightFromTerrain: 0 });
    expect(s.state).toBe("not-descending");
  });

  it("no-solution when body radius/mu are unknown", () => {
    const s = solveSuicideBurn({ ...FROM_LOW_ORBIT, bodyRadius: undefined });
    expect(s.state).toBe("no-solution");
  });

  it("keeps impact numbers but nulls the burn when thrust cannot beat gravity", () => {
    // aMax = 4 kN / 4 t = 1 m/s^2, under the Mun's 1.5.
    const s = solveSuicideBurn({ ...FROM_LOW_ORBIT, availableThrust: 4 });
    expect(s.state).toBe("vacuum-solved");
    expect(s.speedAtImpact).not.toBeNull();
    expect(s.bestSpeedAtImpact).toBeNull();
    expect(s.burnDeltaV).toBeNull();
    expect(s.suicideBurnCountdown).toBeNull();
  });

  it("tolerates a surfaceSpeed below verticalSpeed (never negative horizontal)", () => {
    const s = solveSuicideBurn({ ...FROM_LOW_ORBIT, surfaceSpeed: 10 });
    expect(s.horizontalSpeed).toBe(0);
  });
});

/** A craft of one stage, whose figures a change to how stages follow each other must leave alone. */
describe("solveSuicideBurn: a single-stage craft", () => {
  const LOW: SuicideBurnInputs = {
    ...FROM_LOW_ORBIT,
    verticalSpeed: -25,
    surfaceSpeed: 560,
  };
  it.each([
    [
      "with fuel to spare",
      LOW,
      {
        bestSpeedAtImpact: 0,
        burnDeltaV: 585.4301537315635,
        burnDuration: 35.853422558645235,
        ignitionAltitude: 505.49336059964844,
        suicideBurnCountdown: 350.0795031799299,
      },
    ],
    [
      "too short of fuel to stop",
      { ...LOW, burnoutMass: 3.6 },
      {
        bestSpeedAtImpact: 255.17806047892722,
        burnDeltaV: 585.4301537315635,
        burnDuration: 35.853422558645235,
        ignitionAltitude: 505.49336059964844,
        suicideBurnCountdown: 350.0795031799299,
      },
    ],
    [
      "with no engine figures",
      { ...LOW, exhaustVelocity: undefined, burnoutMass: undefined },
      {
        bestSpeedAtImpact: 0,
        burnDeltaV: 586.3647998861717,
        burnDuration: 39.09098665907811,
        ignitionAltitude: 578.6866324836446,
        suicideBurnCountdown: 344.98344001319913,
      },
    ],
    [
      "falling too fast",
      {
        ...LOW,
        heightFromTerrain: 12_000,
        altitudeAsl: 12_000,
        verticalSpeed: -350,
        surfaceSpeed: 364,
        availableThrust: 18,
        totalMass: 5,
        exhaustVelocity: 1761.85,
        burnoutMass: 3,
      },
      {
        bestSpeedAtImpact: 276.20599730503903,
        burnDeltaV: 605.6326937583472,
        burnDuration: 142.36360342035883,
        ignitionAltitude: 12000,
        suicideBurnCountdown: 0,
      },
    ],
  ])("answers the same %s", (_, craft, expected) => {
    for (const laterStages of [undefined, []]) {
      const s = solveSuicideBurn({ ...craft, laterStages });
      for (const [field, figure] of Object.entries(expected))
        expect(s[field as keyof typeof expected]).toBeCloseTo(figure, 6);
    }
  });
});

describe("solveSuicideBurn: a burn that runs through two stages", () => {
  const FIRST: SuicideBurnInputs = { ...FROM_LOW_ORBIT, burnoutMass: 3.6 };
  const SECOND = {
    thrust: 30,
    startMass: 3,
    burnoutMass: 1.5,
    exhaustVelocity: 3_000,
    pause: 2,
  };

  /** The two stages flown step by step in x and y, coasting `pause` seconds between them. */
  function flyStages(igniteAt: number): Flown {
    const start = MUN_RADIUS + (FIRST.altitudeAsl as number);
    const dt = 0.002;
    const down = -(FIRST.verticalSpeed as number);
    let [x, y, vy] = [0, start, -down];
    let vx = Math.sqrt((FIRST.surfaceSpeed as number) ** 2 - down ** 2);
    let mass = FIRST.totalMass as number;
    let second = false;
    let lightAt = igniteAt;
    for (let t = 0; t < 5_000; t += dt) {
      const r = Math.hypot(x, y);
      const speed = Math.hypot(vx, vy);
      const altitude = r - MUN_RADIUS;
      if (altitude <= 0) return { end: "ground", seconds: t, speed, altitude };
      if (!second && mass <= (FIRST.burnoutMass as number)) {
        second = true;
        mass = SECOND.startMass;
        lightAt = t + SECOND.pause;
      }
      const thrust = second ? SECOND.thrust : (FIRST.availableThrust as number);
      const ve = second
        ? SECOND.exhaustVelocity
        : (FIRST.exhaustVelocity as number);
      const push = t >= lightAt ? thrust / mass : 0;
      if (push * dt >= speed)
        return { end: "stopped", seconds: t, speed: 0, altitude };
      vx += (-(MUN_MU * x) / r ** 3 - (push * vx) / speed) * dt;
      vy += (-(MUN_MU * y) / r ** 3 - (push * vy) / speed) * dt;
      x += vx * dt;
      y += vy * dt;
      if (push > 0) mass -= (thrust / ve) * dt;
    }
    return { end: "aloft", seconds: 5_000, speed: 0, altitude: 0 };
  }

  it("stops a craft whose first stage alone cannot", () => {
    expect(solveSuicideBurn(FIRST).bestSpeedAtImpact).toBeGreaterThan(100);
    const s = solveSuicideBurn({ ...FIRST, laterStages: [SECOND] });
    expect(s.bestSpeedAtImpact).toBe(0);
  });

  it("counts down to the last ignition that stops it, pause and all", () => {
    const s = solveSuicideBurn({ ...FIRST, laterStages: [SECOND] });
    const countdown = s.suicideBurnCountdown as number;
    expect(countdown).toBeGreaterThan(0);
    expect(flyStages(countdown - 0.5).end).toBe("stopped");
    expect(flyStages(countdown + 0.5).end).toBe("ground");
  });

  it("lights earlier by the time an engine takes to come on", () => {
    const at = (ignitionDelay: number) =>
      solveSuicideBurn({ ...FIRST, laterStages: [SECOND], ignitionDelay });
    expect(at(0).suicideBurnCountdown as number).toBeCloseTo(
      (at(2).suicideBurnCountdown as number) + 2,
      2,
    );
    expect(at(2).burnDuration as number).toBeCloseTo(
      at(0).burnDuration as number,
      2,
    );
  });

  it("has no landing vector when both stages run dry first", () => {
    const s = solveSuicideBurn({
      ...FIRST,
      laterStages: [{ ...SECOND, burnoutMass: 2.9 }],
    });
    expect(s.bestSpeedAtImpact as number).toBeGreaterThan(100);
  });
});

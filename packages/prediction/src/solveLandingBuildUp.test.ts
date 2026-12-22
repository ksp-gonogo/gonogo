import { describe, expect, it } from "vitest";
import { type SuicideBurnInputs, solveSuicideBurn } from "./solveLanding";

const MOON_MU = 4.9028e12;
const MOON_RADIUS = 1_737_400;
const G0 = 9.80665;
const FRAME = 0.02;

/** One frame of an engine opening from closed, written out here rather than shared with the solve. */
function openNext(open: number, rate: number, pressureFed: boolean): number {
  const gap = 1 - open;
  const tick =
    rate *
    FRAME *
    (open > 0.01
      ? (1 - open * open) * 5
      : 0.0005 + 4.05 * open * (pressureFed ? 5 : 1));
  return gap > tick && gap > 0.005 ? open + tick : 1;
}

interface Lander {
  name: string;
  thrust: number;
  engineMass: number;
  mass: number;
  dry: number;
  isp: number;
  height: number;
  down: number;
  across: number;
  pressureFed: boolean;
  /** Touchdown speed when the burn is timed as if thrust were instant, m/s. */
  lateBy: number;
}

const LANDERS: Lander[] = [
  {
    name: "45 kN pressure-fed, 8 t",
    thrust: 45,
    engineMass: 0.18,
    mass: 8,
    dry: 4,
    isp: 311,
    height: 15_000,
    down: 60,
    across: 400,
    pressureFed: true,
    lateBy: 36.7,
  },
  {
    name: "34 kN pressure-fed, 3 t",
    thrust: 34,
    engineMass: 0.1,
    mass: 3,
    dry: 1.5,
    isp: 278,
    height: 5_000,
    down: 100,
    across: 0,
    pressureFed: true,
    lateBy: 37.6,
  },
  {
    name: "66 kN pump-fed, 10 t",
    thrust: 66,
    engineMass: 0.13,
    mass: 10,
    dry: 5,
    isp: 420,
    height: 10_000,
    down: 80,
    across: 200,
    pressureFed: false,
    lateBy: 61.3,
  },
];

/** The response rate of an engine whose rate falls with the log of its thrust and mass. */
function rateOf(lander: Lander): number {
  return (
    3 /
    Math.log(
      Math.max(
        1.1,
        Math.sqrt(lander.engineMass * lander.thrust * lander.thrust),
      ),
    )
  );
}

function inputsOf(lander: Lander): SuicideBurnInputs {
  return {
    heightFromTerrain: lander.height,
    altitudeAsl: lander.height,
    verticalSpeed: -lander.down,
    surfaceSpeed: Math.hypot(lander.down, lander.across),
    mu: MOON_MU,
    bodyRadius: MOON_RADIUS,
    availableThrust: lander.thrust,
    totalMass: lander.mass,
    exhaustVelocity: lander.isp * G0,
    burnoutMass: lander.dry,
  };
}

function buildUpOf(lander: Lander) {
  return [
    {
      thrustShare: 1,
      response: {
        responseRate: rateOf(lander),
        igniteLevelMultiplier: 1,
        startupMultiplier: 1,
        startedMultiplier: 1,
        clamp: 0.005,
        pressureFedStartupMultiplier: 5,
        pressureFed: lander.pressureFed,
        instant: false,
      },
    },
  ];
}

/** The speed the craft meets the ground at, or stops above it with, when its engine is lit at `lightAt` and opens a frame at a time. */
function touchdownSpeed(
  lander: Lander,
  lightAt: number,
  instant = false,
): number {
  const step = 0.002;
  // The first step is cut short so that one of the later ones begins exactly at the ignition.
  const lead = lightAt % step;
  let t = 0;
  let [x, y] = [0, MOON_RADIUS + lander.height];
  let [vx, vy] = [lander.across, -lander.down];
  let mass = lander.mass;
  let open = 0;
  let frame = -1;
  for (let i = 0; i < 1_000_000; i++) {
    const dt = i === 0 && lead > 0 ? lead : step;
    const sinceLit = t - lightAt + 1e-9;
    const speed = Math.hypot(vx, vy);
    if (Math.hypot(x, y) <= MOON_RADIUS) return speed;
    if (sinceLit >= 0) {
      const due = Math.floor(sinceLit / FRAME + 1e-6);
      for (; frame < due; frame++) {
        open = instant ? 1 : openNext(open, rateOf(lander), lander.pressureFed);
      }
    }
    const push = (lander.thrust * open) / mass;
    if (push * dt >= speed) return 0;
    const at = (px: number, py: number, u: number, v: number) => {
      const r3 = Math.hypot(px, py) ** 3;
      const s = Math.max(Math.hypot(u, v), 1e-9);
      return [
        (-MOON_MU * px) / r3 - (push * u) / s,
        (-MOON_MU * py) / r3 - (push * v) / s,
      ];
    };
    const [ax, ay] = at(x, y, vx, vy);
    const [mu, mv] = [vx + (ax * dt) / 2, vy + (ay * dt) / 2];
    const [bx, by] = at(x + (vx * dt) / 2, y + (vy * dt) / 2, mu, mv);
    x += mu * dt;
    y += mv * dt;
    vx += bx * dt;
    vy += by * dt;
    t += dt;
    mass -= ((lander.thrust * open) / (lander.isp * G0)) * dt;
  }
  throw new Error("still aloft");
}

describe("a landing burn on engines whose thrust builds", () => {
  it.each(LANDERS)("lands $name under 2 m/s", (lander) => {
    const solved = solveSuicideBurn({
      ...inputsOf(lander),
      thrustBuildUp: buildUpOf(lander),
    });
    expect(
      touchdownSpeed(lander, solved.suicideBurnCountdown as number),
    ).toBeLessThan(2);
  });

  it.each(
    LANDERS,
  )("would hit at $lateBy m/s in $name timed as if thrust were instant", (lander) => {
    const countdown = solveSuicideBurn(inputsOf(lander))
      .suicideBurnCountdown as number;
    expect(touchdownSpeed(lander, countdown, true)).toBeLessThan(2);
    expect(
      Math.abs(touchdownSpeed(lander, countdown) - lander.lateBy),
    ).toBeLessThan(1);
  });
});

const STOCK: SuicideBurnInputs = {
  heightFromTerrain: 8_000,
  altitudeAsl: 8_600,
  verticalSpeed: -120,
  surfaceSpeed: 260,
  mu: 6.5138398e10,
  bodyRadius: 200_000,
  availableThrust: 60,
  totalMass: 9,
  exhaustVelocity: 345 * G0,
  burnoutMass: 5,
};

describe("a landing burn on engines that state no thrust build-up", () => {
  it("gives a one-stage lander exactly the figures of instant thrust", () => {
    const solved = solveSuicideBurn(STOCK);
    expect(solved).toEqual({
      state: "vacuum-solved",
      gravity: 1.4969540349809578,
      verticalSpeed: 120,
      horizontalSpeed: 230.65125189341592,
      timeToImpact: 52.24592704496855,
      speedAtImpact: 304.14872938580754,
      bestSpeedAtImpact: 0,
      burnDeltaV: 333.72079867264773,
      burnDuration: 47.66851760564487,
      ignitionAltitude: 4174.122189681773,
      suicideBurnCountdown: 27.832193318734014,
      maxAccel: 6.666666666666667,
    });
    expect(solveSuicideBurn({ ...STOCK, thrustBuildUp: [] })).toEqual(solved);
  });

  it("gives a two-stage lander exactly the figures of instant thrust", () => {
    expect(
      solveSuicideBurn({
        ...STOCK,
        availableThrust: 20,
        burnoutMass: 8.6,
        laterStages: [
          {
            thrust: 60,
            startMass: 4,
            burnoutMass: 2.5,
            exhaustVelocity: 345 * G0,
            pause: 2,
          },
        ],
      }),
    ).toEqual({
      state: "vacuum-solved",
      gravity: 1.4969540349809578,
      verticalSpeed: 120,
      horizontalSpeed: 230.65125189341592,
      timeToImpact: 52.24592704496855,
      speedAtImpact: 304.14872938580754,
      bestSpeedAtImpact: 172.71541793600426,
      burnDeltaV: 340.8603757077303,
      burnDuration: 79.79730073795955,
      ignitionAltitude: 8000,
      suicideBurnCountdown: 0,
      maxAccel: 2.2222222222222223,
    });
  });
});

describe("a burn whose engines are already running", () => {
  const lander = LANDERS[1];
  const low = { ...inputsOf(lander), heightFromTerrain: 300 };

  it("does not build its thrust a second time", () => {
    const cold = solveSuicideBurn({ ...low, thrustBuildUp: buildUpOf(lander) });
    const running = solveSuicideBurn({
      ...low,
      thrustBuildUp: buildUpOf(lander),
      openNow: 1,
    });
    const instant = solveSuicideBurn(low);
    expect(running.bestSpeedAtImpact).toBe(instant.bestSpeedAtImpact);
    expect(cold.bestSpeedAtImpact as number).toBeGreaterThan(
      running.bestSpeedAtImpact as number,
    );
  });
});

describe("a later stage whose thrust builds", () => {
  it("brings the burn forward, and only by the share of thrust that builds", () => {
    const later = {
      thrust: 45,
      startMass: 7,
      burnoutMass: 4,
      exhaustVelocity: 311 * G0,
      pause: 2,
    };
    const at = (thrustShare: number) =>
      solveSuicideBurn({
        ...inputsOf(LANDERS[0]),
        burnoutMass: 7.5,
        laterStages: [
          {
            ...later,
            thrustBuildUp: [{ ...buildUpOf(LANDERS[0])[0], thrustShare }],
          },
        ],
      }).suicideBurnCountdown as number;
    expect(at(1)).toBeLessThan(at(0.5));
    expect(at(0.5)).toBeLessThan(at(0));
  });
});

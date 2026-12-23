import { describe, expect, it } from "vitest";
import { add, cross, dot, length, scale, sub, type Vec3 } from "./math";
import { solveSuicideBurn } from "./solveLanding";

/*
 * The descent flown a second way, to hold the solve against: position and
 * velocity as plain x, y and z about the body's centre in the frame that does
 * not turn, with the ground turning about z beneath the craft and the thrust
 * held against the velocity over that ground.
 */
interface Body {
  mu: number;
  radius: number;
  period: number;
}

interface Descent {
  altitude: number;
  down: number;
  /** Speed over the ground, m/s. */
  across: number;
  /** Degrees clockwise from north. */
  course: number;
  latitude: number;
}

interface Craft {
  thrust: number;
  mass: number;
  /** How fast the engine's throttle opens once lit; thrust is full at once when left out. */
  responseRate?: number;
}

type Flight = readonly [position: Vec3, velocity: Vec3];

const MUN: Body = {
  mu: 65_138_397_520.78069,
  radius: 200_000,
  period: 138_984.37657447575,
};
const MINMUS: Body = {
  mu: 1_765_800_026.3124719,
  radius: 60_000,
  period: 40_400,
};
const EXHAUST = 345 * 9.80665;
const DEG = Math.PI / 180;
const EAST = 90;
const WEST = 270;

const spinOf = (body: Body): Vec3 => [0, 0, (2 * Math.PI) / body.period];
const overGround = (body: Body, [position, velocity]: Flight): Vec3 =>
  sub(velocity, cross(spinOf(body), position));

function begin(body: Body, d: Descent): Flight {
  const latitude = d.latitude * DEG;
  const course = d.course * DEG;
  const up: Vec3 = [Math.cos(latitude), 0, Math.sin(latitude)];
  const north: Vec3 = [-Math.sin(latitude), 0, Math.cos(latitude)];
  const along = add(
    scale([0, 1, 0], Math.sin(course)),
    scale(north, Math.cos(course)),
  );
  const position = scale(up, body.radius + d.altitude);
  const ground = add(scale(up, -d.down), scale(along, d.across));
  return [position, add(ground, cross(spinOf(body), position))];
}

function advance(
  body: Body,
  flight: Flight,
  dt: number,
  accelAt: (after: number) => number,
): Flight {
  const slope = (at: Flight, after: number): Flight => {
    const [position, velocity] = at;
    const ground = overGround(body, at);
    const pull = -body.mu / length(position) ** 3;
    const push = accelAt(after) / Math.max(length(ground), 1e-9);
    return [velocity, sub(scale(position, pull), scale(ground, push))];
  };
  const on = (k: Flight, h: number): Flight => [
    add(flight[0], scale(k[0], h)),
    add(flight[1], scale(k[1], h)),
  ];
  const a = slope(flight, 0);
  const b = slope(on(a, dt / 2), dt / 2);
  const c = slope(on(b, dt / 2), dt / 2);
  const d = slope(on(c, dt), dt);
  const mean = (i: 0 | 1): Vec3 =>
    scale(add(add(a[i], d[i]), scale(add(b[i], c[i]), 2)), 1 / 6);
  return on([mean(0), mean(1)], dt);
}

const COAST_STEP = 0.05;
const BURN_STEP = 0.01;
const FRAME = 2 * BURN_STEP;

/** One physics frame of a pressure-fed engine's throttle opening, written out here rather than shared with the solve. */
function openNext(open: number, rate: number): number {
  const gap = 1 - open;
  const tick =
    rate *
    FRAME *
    (open > 0.01 ? (1 - open * open) * 5 : 0.0005 + 4.05 * open * 5);
  return gap > tick && gap > 0.005 ? open + tick : 1;
}

/** The whole fall, a flight every `COAST_STEP`, and when and how fast it meets the ground. */
function fall(body: Body, descent: Descent) {
  const flights = [begin(body, descent)];
  for (;;) {
    const at = flights[flights.length - 1];
    const next = advance(body, at, COAST_STEP, () => 0);
    const above = length(at[0]) - body.radius;
    const below = body.radius - length(next[0]);
    if (below >= 0)
      return {
        flights,
        seconds: (flights.length - 1 + above / (above + below)) * COAST_STEP,
        speed: length(overGround(body, next)),
      };
    flights.push(next);
  }
}

/** What the game would report of the flight, solved as the widget solves it. */
function solveAt(body: Body, craft: Craft, flight: Flight) {
  const [position, velocity] = flight;
  const r = length(position);
  const up = scale(position, 1 / r);
  const ground = overGround(body, flight);
  const north = sub([0, 0, 1], scale(up, up[2]));
  const east = cross([0, 0, 1], up);
  return solveSuicideBurn({
    heightFromTerrain: r - body.radius,
    altitudeAsl: r - body.radius,
    verticalSpeed: dot(up, velocity),
    surfaceSpeed: length(ground),
    mu: body.mu,
    bodyRadius: body.radius,
    availableThrust: craft.thrust,
    totalMass: craft.mass,
    exhaustVelocity: EXHAUST,
    burnoutMass: craft.mass / 4,
    ...(craft.responseRate === undefined
      ? {}
      : {
          thrustBuildUp: [
            {
              thrustShare: 1,
              response: {
                responseRate: craft.responseRate,
                igniteLevelMultiplier: 1,
                startupMultiplier: 1,
                startedMultiplier: 1,
                clamp: 0.005,
                pressureFedStartupMultiplier: 5,
                pressureFed: true,
                instant: false,
              },
            },
          ],
        }),
    rotation: {
      period: body.period,
      latitude: Math.asin(up[2]) / DEG,
      course: Math.atan2(dot(ground, east), dot(ground, north)) / DEG,
    },
  });
}

/** Lights the engine at the countdown's zero, the countdown solved again every half second on the way down. */
function flyTheCountdown(
  body: Body,
  craft: Craft,
  descent: Descent,
  timedAs: Craft = craft,
) {
  const { flights } = fall(body, descent);
  let flight = flights[0];
  for (let i = 0; i < flights.length; i += 10) {
    flight = flights[i];
    const countdown = solveAt(body, timedAs, flight).suicideBurnCountdown;
    if (countdown === null) throw new Error("no countdown");
    if (countdown > 0.5) continue;
    if (countdown > 0) flight = advance(body, flight, countdown, () => 0);
    break;
  }
  const flow = craft.thrust / EXHAUST;
  let open = craft.responseRate === undefined ? 1 : 0;
  let burnt = 0;
  for (let t = 0; ; t += BURN_STEP) {
    if (craft.responseRate !== undefined && Math.round(t / BURN_STEP) % 2 === 0)
      open = openNext(open, craft.responseRate);
    const share = open;
    const before = burnt;
    const accel = (after: number) =>
      (craft.thrust * share) / (craft.mass - before - flow * share * after);
    burnt += flow * share * BURN_STEP;
    const speed = length(overGround(body, flight));
    const height = length(flight[0]) - body.radius;
    if (speed <= accel(0) * BURN_STEP) return { impactSpeed: 0, height };
    if (height <= 0) return { impactSpeed: speed, height: 0 };
    flight = advance(body, flight, BURN_STEP, accel);
  }
}

const MUN_DESCENT = { altitude: 12_000, down: 30, across: 520, latitude: 0 };
const MINMUS_DESCENT = { altitude: 8_000, down: 10, across: 140, latitude: 0 };
const STRONG = { thrust: 60, mass: 4 };

const cases: [string, Body, Craft, Descent][] = [
  ["Mun, heading east", MUN, STRONG, { ...MUN_DESCENT, course: EAST }],
  ["Mun, heading west", MUN, STRONG, { ...MUN_DESCENT, course: WEST }],
  [
    "Mun on a weak engine, heading east",
    MUN,
    { thrust: 20, mass: 4 },
    { ...MUN_DESCENT, course: EAST },
  ],
  [
    "Mun on a weak engine, heading west",
    MUN,
    { thrust: 20, mass: 4 },
    { ...MUN_DESCENT, course: WEST },
  ],
  ["Minmus, heading east", MINMUS, STRONG, { ...MINMUS_DESCENT, course: EAST }],
  ["Minmus, heading west", MINMUS, STRONG, { ...MINMUS_DESCENT, course: WEST }],
  [
    "Minmus on a weak engine, heading east",
    MINMUS,
    { thrust: 4, mass: 4 },
    { ...MINMUS_DESCENT, course: EAST },
  ],
  [
    "Minmus on a weak engine, heading west",
    MINMUS,
    { thrust: 4, mass: 4 },
    { ...MINMUS_DESCENT, course: WEST },
  ],
  [
    "Minmus from 40 degrees north, heading south-west",
    MINMUS,
    STRONG,
    { ...MINMUS_DESCENT, latitude: 40, course: 225 },
  ],
  [
    "Minmus over the pole",
    MINMUS,
    STRONG,
    { ...MINMUS_DESCENT, latitude: 85, course: 0 },
  ],
  [
    "Minmus, straight down",
    MINMUS,
    STRONG,
    { ...MINMUS_DESCENT, across: 0, course: 0 },
  ],
];

/** The solve's step size leaves its stop up to half a metre off the ground's height, which a burn at full thrust can meet at a few m/s. */
const TOUCH = 5;

/** A lander on a pressure-fed engine, whose response rate falls with the log of its thrust and mass. */
const BUILDING = {
  thrust: 45,
  mass: 8,
  responseRate: 3 / Math.log(Math.sqrt(0.18 * 45 * 45)),
};

describe("solveSuicideBurn: thrust that builds, over ground that turns with the body", () => {
  it.each([
    ["east", EAST],
    ["west", WEST],
  ])("heading %s on the Mun, the burn lit at zero stops just above the ground", (_, course) => {
    const descent = { ...MUN_DESCENT, course };
    const flown = flyTheCountdown(MUN, BUILDING, descent);
    expect(flown.impactSpeed).toBeLessThan(TOUCH);
    expect(flown.height).toBeLessThan(1);
  });

  it.each([
    ["east", EAST],
    ["west", WEST],
  ])("heading %s on the Mun, the burn timed as if thrust were instant meets the ground hard", (_, course) => {
    const late = flyTheCountdown(
      MUN,
      BUILDING,
      { ...MUN_DESCENT, course },
      { ...BUILDING, responseRate: undefined },
    );
    expect(late.impactSpeed).toBeGreaterThan(15);
  });
});

describe("solveSuicideBurn: over ground that turns with the body", () => {
  it.each(
    cases,
  )("%s: the burn lit at zero stops just above the ground", (_, body, craft, descent) => {
    const flown = flyTheCountdown(body, craft, descent);
    expect(flown.impactSpeed).toBeLessThan(TOUCH);
    expect(flown.height).toBeLessThan(1);
  });

  it.each(
    cases,
  )("%s: the time and speed at impact are the fall's own", (_, body, craft, descent) => {
    const { flights, seconds, speed } = fall(body, descent);
    const solved = solveAt(body, craft, flights[0]);
    expect(Math.abs((solved.timeToImpact as number) - seconds)).toBeLessThan(
      0.1,
    );
    expect(Math.abs((solved.speedAtImpact as number) - speed)).toBeLessThan(
      0.1,
    );
  });
});

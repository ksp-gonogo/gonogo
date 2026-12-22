import { solve } from "@ksp-gonogo/sitrep-sdk/spine";
import { describe, expect, it } from "vitest";
import { groundRotationOf } from "./groundRotation";

const DEG = Math.PI / 180;
const MINMUS = { radius: 60_000, period: 40_400, mu: 1_765_800_026.3124719 };

type Vector = readonly [number, number, number];
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A craft on its way down to a periapsis under Minmus's surface, as the game reports it, with the course worked from its place and velocity. */
function falling(inc: number, argPe: number, meanAnomalyAtEpoch = 5) {
  const elements = {
    sma: 45_000,
    ecc: 0.55,
    inc: inc * DEG,
    lan: 0.6,
    argPe: argPe * DEG,
    meanAnomalyAtEpoch,
    epoch: 0,
    mu: MINMUS.mu,
  };
  const { position: pos, velocity: vel } = solve(elements, 0);
  const r = Math.hypot(...pos);
  const up: Vector = [pos[0] / r, pos[1] / r, pos[2] / r];
  const flat = Math.hypot(up[0], up[1]);
  const east: Vector = [-up[1] / flat, up[0] / flat, 0];
  const north: Vector = [
    (-up[2] * up[0]) / flat,
    (-up[2] * up[1]) / flat,
    flat,
  ];
  const spin = (2 * Math.PI) / MINMUS.period;
  const ground: Vector = [
    vel[0] + spin * pos[1],
    vel[1] - spin * pos[0],
    vel[2],
  ];
  return {
    inputs: {
      bodyRadius: MINMUS.radius,
      rotationPeriod: MINMUS.period,
      latitude: Math.asin(up[2]) / DEG,
      altitudeAsl: r - MINMUS.radius,
      elements,
    },
    down: -dot(vel, up),
    course: Math.atan2(dot(ground, east), dot(ground, north)) / DEG,
  };
}

describe("groundRotationOf", () => {
  it.each([
    ["east along the equator", 0, 20],
    ["west along the equator", 180, 20],
    ["north-east", 50, 60],
    ["south-east", 50, 200],
    ["north-west", 130, 60],
    ["south-west", 130, 200],
    ["north over the poles", 90, 60],
  ])("gives the way the craft crosses the ground, heading %s", (_, inc, argPe) => {
    const { inputs, course, down } = falling(inc, argPe);
    expect(down).toBeGreaterThan(0);
    const rotation = groundRotationOf(inputs);
    expect(rotation?.period).toBe(MINMUS.period);
    expect(rotation?.latitude).toBe(inputs.latitude);
    const turn = (rotation?.course as number) - course;
    expect(Math.cos(turn * DEG)).toBeCloseTo(1, 8);
  });

  it("gives nothing for a body that does not turn, or without the orbit or the latitude", () => {
    const { inputs } = falling(50, 60);
    expect(
      groundRotationOf({ ...inputs, rotationPeriod: undefined }),
    ).toBeUndefined();
    expect(
      groundRotationOf({ ...inputs, elements: undefined }),
    ).toBeUndefined();
    expect(
      groundRotationOf({ ...inputs, latitude: undefined }),
    ).toBeUndefined();
  });
});

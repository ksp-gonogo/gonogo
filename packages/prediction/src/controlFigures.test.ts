import { describe, expect, it } from "vitest";
import { craftControl } from "./controlFigures";
import { cross, type Vec3 } from "./math";

const FORWARD: Vec3 = [0, 1, 0];
const TOP: Vec3 = [0, 0, -1];
/* Across the craft, nose toward the top positive. */
const ACROSS = cross(FORWARD, TOP);
const NOSE_RIGHT_AXIS = cross(FORWARD, ACROSS);

describe("the control a craft reports", () => {
  it("is the command itself when the steering axes are the craft's own", () => {
    const { pitch, yaw } = craftControl(
      [0.5, -0.25],
      ACROSS,
      NOSE_RIGHT_AXIS,
      FORWARD,
      TOP,
    );
    expect(pitch).toBeCloseTo(0.5);
    expect(yaw).toBeCloseTo(-0.25);
  });

  it("follows the craft's axes when the steering axes are turned about the nose", () => {
    /* The steering pair a quarter turn about the nose from the craft's own: a full command on the first axis is a full yaw. */
    const { pitch, yaw } = craftControl(
      [1, 0],
      NOSE_RIGHT_AXIS,
      [-ACROSS[0], -ACROSS[1], -ACROSS[2]],
      FORWARD,
      TOP,
    );
    expect(pitch).toBeCloseTo(0);
    expect(Math.abs(yaw)).toBeCloseTo(1);
  });

  it("keeps the size of the command whichever way the axes are turned", () => {
    const tilt = Math.PI / 5;
    const a: Vec3 = [
      Math.cos(tilt) * ACROSS[0] + Math.sin(tilt) * NOSE_RIGHT_AXIS[0],
      Math.cos(tilt) * ACROSS[1] + Math.sin(tilt) * NOSE_RIGHT_AXIS[1],
      Math.cos(tilt) * ACROSS[2] + Math.sin(tilt) * NOSE_RIGHT_AXIS[2],
    ];
    const b = cross(FORWARD, a);
    const { pitch, yaw } = craftControl([0.6, 0.8], a, b, FORWARD, TOP);
    expect(Math.hypot(pitch, yaw)).toBeCloseTo(1);
  });
});

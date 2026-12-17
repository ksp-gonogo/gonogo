import { cross, dot, type Vec3 } from "./math";

/**
 * The pitch and yaw a craft reports for a steering command given about two
 * axes of the simulation's own choosing.
 *
 * `steerA` and `steerB` are the axes the commands act about. The reported
 * figures are the same command resolved onto the craft's own axes: pitch about
 * the line across the craft, positive turning the nose toward its top, and yaw
 * about its top, positive turning the nose to the craft's right. `forward` is
 * the nose and `top` the way the craft's top faces, both unit vectors at right
 * angles to each other.
 */
export function craftControl(
  command: readonly [number, number],
  steerA: Vec3,
  steerB: Vec3,
  forward: Vec3,
  top: Vec3,
): { pitch: number; yaw: number } {
  const pitchAxis = cross(forward, top);
  const yawAxis = cross(forward, pitchAxis);
  const onto = (axis: Vec3) =>
    command[0] * dot(steerA, axis) + command[1] * dot(steerB, axis) + 0;
  return { pitch: onto(pitchAxis), yaw: onto(yawAxis) };
}

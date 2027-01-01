import { type Vec3, viewFovDegrees } from "../LandingStatus/vesselView";
import { rigFixture } from "./replayRig";

/**
 * Ground a real flight surveyed, for the plots that draw it: the widest terrain grid of the recorded crash from a 6 km orbit.
 * What the craft sees of it is worked out here from the grid alone, by walking the line from the craft in fine steps and by the angle a point stands off the way it looks, so a plot is never checked against its own sight lines.
 */

interface Survey {
  siteHeights: number[];
  siteHeightsSize: number;
  siteHeightsExtentMeters: number;
}

function isSurvey(payload: unknown): payload is Survey {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "siteHeights" in payload &&
    Array.isArray(payload.siteHeights) &&
    "siteHeightsSize" in payload &&
    "siteHeightsExtentMeters" in payload
  );
}

const SURVEYS: readonly Survey[] = rigFixture(
  "landing-crashfall",
).frames.flatMap((raw) => {
  const frame: unknown = JSON.parse(raw);
  return typeof frame === "object" &&
    frame !== null &&
    "payload" in frame &&
    isSurvey(frame.payload)
    ? [frame.payload]
    : [];
});

/** The widest survey of the flight: 4.6 km of crater ground. */
export const [GROUND] = SURVEYS;
const SIZE = GROUND.siteHeightsSize;
export const EXTENT = GROUND.siteHeightsExtentMeters;

/** The surveyed height at a point, metres east and north of the site, read between the four samples about it; null outside them. */
export function heightAt(east: number, north: number): number | null {
  const col = ((east + EXTENT / 2) * SIZE) / EXTENT - 0.5;
  const row = ((EXTENT / 2 - north) * SIZE) / EXTENT - 0.5;
  const [c, r] = [Math.floor(col), Math.floor(row)];
  if (c < 0 || r < 0 || c >= SIZE - 1 || r >= SIZE - 1) return null;
  const h = (i: number, j: number) => GROUND.siteHeights[j * SIZE + i];
  const top = h(c, r) + (h(c + 1, r) - h(c, r)) * (col - c);
  const foot = h(c, r + 1) + (h(c + 1, r + 1) - h(c, r + 1)) * (col - c);
  return top + (foot - top) * (row - r);
}

/** How far the ground stands over the line from the craft to a point at its highest, metres: negative where nothing reaches the line. */
export function standsOver(eye: Vec3, p: Vec3): number {
  let most = Number.NEGATIVE_INFINITY;
  const steps = 800;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const ground = heightAt(
      eye[0] + (p[0] - eye[0]) * t,
      eye[1] + (p[1] - eye[1]) * t,
    );
    if (ground != null)
      most = Math.max(most, ground - (eye[2] + (p[2] - eye[2]) * t));
  }
  return most;
}

/** How far inside the circle the craft looks through a point lies, as a share of the circle's radius: below 1 inside it, above 1 outside it. */
export function acrossTheCircle(
  eye: Vec3,
  heightMeters: number,
  p: Vec3,
): number {
  const site = [0, 0, heightAt(0, 0) ?? 0];
  const a = [0, 1, 2].map((i) => p[i] - eye[i]);
  const b = [0, 1, 2].map((i) => site[i] - eye[i]);
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (dot <= 0) return Number.POSITIVE_INFINITY;
  const off = Math.acos(
    Math.min(1, dot / (Math.hypot(...a) * Math.hypot(...b))),
  );
  return (
    Math.tan(off) / Math.tan((viewFovDegrees(heightMeters) * Math.PI) / 360)
  );
}

/** Whether a point lies in the circle the craft looks through, `slack` of its radius to the good. */
export const inTheCircle = (
  eye: Vec3,
  heightMeters: number,
  p: Vec3,
  slack = 0,
): boolean => acrossTheCircle(eye, heightMeters, p) <= 1 + slack;

/** Every surveyed ground point of a fine lattice reaching `half` metres each way from the site. */
export const latticeWithin = (half: number): Vec3[] =>
  Array.from({ length: 140 * 140 }, (_, i): Vec3[] => {
    const east = ((i % 140) / 139 - 0.5) * 2 * half;
    const north = (Math.floor(i / 140) / 139 - 0.5) * 2 * half;
    const up = heightAt(east, north);
    return up == null ? [] : [[east, north, up]];
  }).flat();

/** The lattice over the whole survey. */
export const LATTICE = latticeWithin(EXTENT / 2);

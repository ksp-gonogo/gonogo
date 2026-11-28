import { describe, expect, it } from "vitest";
import { balanceOf } from "./balance";
import { twoStageCraft } from "./test/fixtures";
import { planeCraft } from "./test/planeCraft";

describe("the balance of a craft", () => {
  it("puts a plane's lift behind its mass when its wings and tail trail the centre of mass", () => {
    const balance = balanceOf(planeCraft());
    expect(balance?.plane).toBe(true);
    expect(balance?.centreOfMass[2]).toBeCloseTo(-0.53, 1);
    expect(balance?.centreOfLift).toBeDefined();
    expect(balance?.liftBehind ?? 0).toBeGreaterThan(0);
  });

  it("reads the lift at the angle of attack it is given", () => {
    const one = balanceOf(planeCraft(), 1);
    const three = balanceOf(planeCraft());
    expect(one?.centreOfLift).toBeDefined();
    expect(one?.liftBehind ?? 0).toBeGreaterThan(0);
    expect(one?.centreOfLift).not.toEqual(three?.centreOfLift);
  });

  it("puts the lift ahead of the mass when the wings are moved forward of it", () => {
    const craft = planeCraft();
    const forward = {
      ...craft,
      parts: craft.parts.map((p) =>
        p.id.startsWith("wing") || p.id === "elevator"
          ? { ...p, position: [p.position[0], p.position[1], 2.5] as const }
          : p,
      ),
    };
    expect(balanceOf(forward)?.liftBehind ?? 0).toBeLessThan(0);
  });

  it("finds the thrust line above the centre of mass and the nose-down turn that puts on the craft", () => {
    const balance = balanceOf(planeCraft());
    /* The jet sits 0.5 m above the fuselage axis, and the mass a little below it. */
    expect(balance?.centreOfThrust?.[1]).toBeCloseTo(0.5, 2);
    expect(balance?.thrustOffset ?? 0).toBeGreaterThan(0.3);
    expect(balance?.thrustMoment ?? 0).toBeLessThan(0);
  });

  it("puts the thrust through the mass when the jet is on the centre of mass's line", () => {
    const craft = planeCraft(-0.9, 0);
    const balance = balanceOf(craft);
    expect(balance?.thrustOffset ?? 1).toBeLessThan(0.3);
  });
});

describe("the directions of thrust and lift", () => {
  it("points a jet's thrust along the craft's nose, and a wing's lift up", () => {
    const balance = balanceOf(planeCraft());
    expect(balance?.thrustDirection?.[2] ?? 0).toBeGreaterThan(0.99);
    expect(balance?.liftDirection?.[1] ?? 0).toBeGreaterThan(0.9);
  });

  it("gives a finned rocket a lift direction, and the same rocket without its fins none", () => {
    const craft = twoStageCraft().craft;
    const finless = {
      ...craft,
      parts: craft.parts.filter((p) => p.name !== "basicFin"),
    };
    expect(balanceOf(craft)?.liftDirection).toBeDefined();
    expect(balanceOf(finless)?.thrustDirection).toBeDefined();
    expect(balanceOf(finless)?.liftDirection).toBeUndefined();
  });
});

/* The craft-frame plane as the editor publishes it: positions in the root part's own frame, the root turn identity. */
const publishedFrame = (craft: ReturnType<typeof planeCraft>) => {
  const turn = (p: readonly [number, number, number]) =>
    [p[0], p[2], -p[1]] as const;
  const root = craft.parts.find((p) => p.id === craft.rootPartId);
  const [rx, ry, rz, rw] = root?.rotation ?? [0, 0, 0, 1];
  /* conj(rootTurn) * q for the root's quarter turn about X, with a part's own turn composed after it */
  const back = (q: readonly [number, number, number, number]) => {
    const [x, y, z, w] = q;
    return [
      rw * x - rx * w - ry * z + rz * y,
      rw * y - ry * w - rz * x + rx * z,
      rw * z - rz * w - rx * y + ry * x,
      rw * w + rx * x + ry * y + rz * z,
    ] as const;
  };
  return {
    ...craft,
    parts: craft.parts.map((p) => ({
      ...p,
      position: turn(p.position),
      rotation: back(p.rotation),
    })),
  };
};

describe("a plane as the hangar publishes it", () => {
  it("reads as a plane with its lift behind the mass when its axes are the root part's own", () => {
    const published = publishedFrame(planeCraft());
    expect(published.parts[0].rotation[3]).toBeCloseTo(1, 6);
    const asRocket = balanceOf(published);
    expect(asRocket?.plane).toBe(false);
    const balance = balanceOf(published, 3, true);
    expect(balance?.plane).toBe(true);
    expect(balance?.liftBehind ?? 0).toBeGreaterThan(0.1);
  });

  it("finds the same lift, behind the mass by the same distance, as the craft built with its nose along +Z", () => {
    const upright = balanceOf(planeCraft());
    const published = balanceOf(publishedFrame(planeCraft()), 3, true);
    expect(published?.liftBehind).toBeCloseTo(upright?.liftBehind ?? 99, 5);
    expect(published?.centreOfMass[1]).toBeCloseTo(
      upright?.centreOfMass[2] ?? 99,
      5,
    );
  });
});

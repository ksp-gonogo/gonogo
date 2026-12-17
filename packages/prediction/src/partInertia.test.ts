import { LiveCraft } from "./liveCraft";
import type { Quat } from "./math";
import { scriptInertia } from "./steering";
import { parachuteHopCraft } from "./test/fixtures";

/** The hop craft cut down to its pod, at the craft's origin, with this mass and inertia. */
function onePart(dryMass: number, inertia?: number[], rotation?: Quat) {
  const { craft } = parachuteHopCraft();
  const root = craft.parts.find((p) => p.id === craft.rootPartId);
  if (!root) throw new Error("the craft has no root part");
  const { inertia: _, ...pod } = root;
  return new LiveCraft({
    ...craft,
    parts: [
      {
        ...pod,
        dryMass,
        resources: [],
        ...(inertia ? { inertia } : {}),
        ...(rotation ? { rotation } : {}),
      },
    ],
  }).massProperties();
}

describe("a part's own inertia", () => {
  it("is the game's figure for each tonne, and a part lighter than one tonne turns as if it weighed one", () => {
    const heavy = onePart(2, [0.4, 0.2, 0.3, 0, 0, 0]).inertia;
    expect([heavy[0], heavy[4], heavy[8]]).toEqual([0.8, 0.4, 0.6]);
    const light = onePart(0.037, [0.4, 0.2, 0.3, 0, 0, 0]).inertia;
    expect([light[0], light[4], light[8]]).toEqual([0.4, 0.2, 0.3]);
  });

  it("turns with the part, with what couples two of its axes", () => {
    const half = Math.SQRT1_2;
    /* A quarter turn about Y carries the part's X to the craft's -Z, and its Z to the craft's X. */
    const turned = onePart(1, [0.4, 0.2, 0.3, 0.05, 0, 0], [0, half, 0, half]);
    expect(turned.inertia[0]).toBeCloseTo(0.3, 9);
    expect(turned.inertia[8]).toBeCloseTo(0.4, 9);
    expect(turned.inertia[1]).toBeCloseTo(0, 9);
    expect(turned.inertia[5]).toBeCloseTo(-0.05, 9);
    expect(turned.inertia[7]).toBeCloseTo(-0.05, 9);
  });

  it("is a uniform box of the part's size where the game gave none", () => {
    const { craft } = parachuteHopCraft();
    const pod = craft.parts.find((p) => p.id === craft.rootPartId);
    const [x, y] = pod?.size ?? [0, 0];
    expect(onePart(0.6).inertia[8]).toBeCloseTo(
      (0.6 / 12) * (x * x + y * y),
      9,
    );
  });
});

describe("the inertia a script steers by", () => {
  it("is the craft's own in pitch, and takes each part's nose for its top in yaw and roll", () => {
    const { a, b, roll } = scriptInertia(
      {
        inertia: [5, 0, 0, 0, 1.5, 0, 0, 0, 5.2],
        partInertia: [2, 0, 0, 0, 1, 0, 0, 0, 2.2],
      },
      [0, 1, 0],
      [0, 0, 1],
      [0, 0, -1],
      [-1, 0, 0],
    );
    expect(b).toBeCloseTo(5, 9);
    expect(a).toBeCloseTo(4, 9);
    expect(roll).toBeCloseTo(2.7, 9);
  });
});

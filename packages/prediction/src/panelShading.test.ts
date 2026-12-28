import type { PredictionModel, PredictionPanel } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import recorded from "./__fixtures__/kerbal-x-fc3.solids.json";
import { LiveCraft } from "./liveCraft";
import type { Quat, Vec3 } from "./math";
import { ModelRun, type ModelStep } from "./models";
import type { CraftPart, PartSolid, PredictionCraft } from "./types";

const DEG = Math.PI / 180;
const RATING = 1.64;

/* The game's axes mirror the run's along Z: a place and a direction change the sign of Z, a turn the signs of X and Y. */
const mirrored = (v: readonly number[]): Vec3 => [v[0], v[1], 0 - v[2]];
const triple = (v: readonly number[]): Vec3 => [v[0], v[1], v[2]];
const mirroredTurn = (q: readonly number[]): Quat => [
  0 - q[0],
  0 - q[1],
  q[2],
  q[3],
];

const part = (
  id: string,
  position: Vec3,
  over: Partial<CraftPart> = {},
): CraftPart => ({
  id,
  parentId: id === "root" ? null : "root",
  name: id,
  title: id,
  position,
  rotation: [0, 0, 0, 1],
  dryMass: 1,
  size: [1, 1, 1],
  stage: -1,
  resources: [],
  angularDrag: 0,
  stackAttachments: [],
  ...over,
});

const battery = {
  resources: [
    { name: "ElectricCharge", amount: 0, maxAmount: 1e9, density: 0 },
  ],
};

/* A box of the given half-widths about a centre, as a collider's points and faces. */
const box = (centre: Vec3, half: Vec3): PartSolid => {
  const points: number[] = [];
  for (let corner = 0; corner < 8; corner++)
    for (let axis = 0; axis < 3; axis++)
      points.push(
        centre[axis] + ((corner >> axis) & 1 ? half[axis] : 0 - half[axis]),
      );
  return {
    points,
    triangles: [
      0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0,
      1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5,
    ],
  };
};

const sunAt = (direction: Vec3): Partial<ModelStep> => ({
  star: {
    direction,
    distance: 13_599_840_256,
    radius: 261_600_000,
    shadowed: false,
    light: 1,
  },
});

const step = (over: Partial<ModelStep>): ModelStep => ({
  t: 0,
  body: "Kerbin",
  altitude: 100_000,
  attitude: [0, 0, 0, 1],
  steering: 0,
  onPad: false,
  landed: false,
  zeroG: true,
  breathable: false,
  clamped: false,
  felt: 0,
  burnAcceleration: 0,
  pushed: [0, 0, 0],
  lag: [0, 0, 0],
  rate: [0, 0, 0],
  mass: 10,
  ...over,
});

/* What each panel makes at one step, in units a second, by part. */
function made(
  parts: readonly CraftPart[],
  panels: Record<string, PredictionPanel>,
  at: Partial<ModelStep>,
  staged = false,
): Record<string, number> {
  const model: PredictionModel = {
    id: "test.panels",
    resources: Object.entries(panels).map(([partId, panel]) => ({
      partId,
      resource: "ElectricCharge",
      perSecond: RATING,
      when: { kind: "sunlit" },
      panel,
    })),
  };
  const run = new ModelRun([model], parts, undefined, true);
  const craft: PredictionCraft = {
    name: "test",
    rootPartId: parts[0].id,
    parts,
    aerodynamics: "stock",
  };
  const live = new LiveCraft(craft);
  if (staged) live.fireStage();
  run.advance(live, step(at), 0);
  return Object.fromEntries(
    Object.keys(panels).map((id) => [
      id,
      run.series[0].parts[id]?.ElectricCharge ?? 0,
    ]),
  );
}

describe("a solar panel behind another part of its craft", () => {
  /* The panel looks along the game's +Z from half a metre up its part, and the star stands along that. */
  const fixed: PredictionPanel = {
    shape: "flat",
    tracking: false,
    normal: [0, 0, 1],
    ray: { origin: [0, 0, 0.5], offset: 0.25 },
  };
  const star = sunAt(mirrored([0, 0, 1]));
  const root = part("root", [0, 0, 0], battery);
  const inTheWay = (over: Partial<CraftPart> = {}) =>
    part("wall", mirrored([0, 0, 5]), {
      colliders: [box([0, 0, 0], [1, 1, 0.1])],
      ...over,
    });

  it("makes its rating with nothing in the way, as a panel that names no line of sight does", () => {
    const { ray: _, ...plain } = fixed;
    const beside = part("wall", mirrored([5, 0, 5]), {
      colliders: [box([0, 0, 0], [1, 1, 0.1])],
    });
    expect(made([root, beside], { root: fixed }, star).root).toBeCloseTo(
      RATING,
      9,
    );
    expect(made([root, inTheWay()], { root: plain }, star).root).toBeCloseTo(
      RATING,
      9,
    );
    expect(made([root], { root: fixed }, star).root).toBeCloseTo(RATING, 9);
  });

  it("makes nothing while a part stands on its line to the star", () => {
    expect(made([root, inTheWay()], { root: fixed }, star).root).toBe(0);
  });

  it("is not shaded by a part behind it, by its own part, or by a part that has left the craft", () => {
    const behind = part("wall", mirrored([0, 0, -5]), {
      colliders: [box([0, 0, 0], [1, 1, 0.1])],
    });
    expect(made([root, behind], { root: fixed }, star).root).toBeCloseTo(
      RATING,
      9,
    );
    const own = { ...root, colliders: [box([0, 0, 5], [1, 1, 0.1])] };
    expect(made([own], { root: fixed }, star).root).toBeCloseTo(RATING, 9);
    const dropped = inTheWay({ decoupler: true, stage: 0 });
    expect(made([root, dropped], { root: fixed }, star).root).toBe(0);
    expect(made([root, dropped], { root: fixed }, star, true).root).toBeCloseTo(
      RATING,
      9,
    );
  });

  it("sees out of a solid its line starts inside, and stops on the next one", () => {
    const around = part("tank", [0, 0, 0], {
      colliders: [box([0, 0, 0], [2, 2, 2])],
    });
    expect(made([root, around], { root: fixed }, star).root).toBeCloseTo(
      RATING,
      9,
    );
    expect(made([root, around, inTheWay()], { root: fixed }, star).root).toBe(
      0,
    );
  });

  it("follows the craft as it turns", () => {
    /* An eighth of a turn about the run's X swings the wall off the line to a star that stays put, and leaves the panel facing the star aslant. */
    const eighth = Math.PI / 8;
    expect(
      made(
        [root, inTheWay()],
        { root: fixed },
        {
          ...star,
          attitude: [Math.sin(eighth), 0, 0, Math.cos(eighth)],
        },
      ).root,
    ).toBeCloseTo(RATING * Math.SQRT1_2, 9);
  });

  it("carries a tracking panel's point of view round its pivot to the star's side", () => {
    /* The point rides a metre off a pivot along the game's X; a wall above shades it only once the panel has turned up to a star overhead. */
    const tracking: PredictionPanel = {
      shape: "flat",
      tracking: true,
      normal: [0, 0, 1],
      ray: {
        origin: [0, 0, 1],
        offset: 0.25,
        pivot: { origin: [0, 0, 0], axis: [1, 0, 0] },
      },
    };
    const above = part("wall", mirrored([0, 5, 0]), {
      colliders: [box([0, 0, 0], [0.2, 0.1, 0.2])],
    });
    const overhead = sunAt(mirrored([0, 1, 0]));
    expect(made([root, above], { root: tracking }, overhead).root).toBe(0);
    const still = { ...tracking, tracking: false, normal: [0, 1, 0] as const };
    expect(made([root, above], { root: still }, overhead).root).toBeCloseTo(
      RATING,
      9,
    );
  });

  it("makes the same whichever way a tracking panel was turned when the craft was read", () => {
    const readAt = (degrees: number): PredictionPanel => {
      const cos = Math.cos(degrees * DEG);
      const sin = Math.sin(degrees * DEG);
      return {
        shape: "flat",
        tracking: true,
        normal: [0, 0 - sin, cos],
        ray: {
          origin: [0, 0 - sin, cos],
          offset: 0.25,
          pivot: { origin: [0, 0, 0], axis: [1, 0, 0] },
        },
      };
    };
    const above = part("wall", mirrored([0, 5, 0]), {
      colliders: [box([0, 0, 0], [0.2, 0.1, 0.2])],
    });
    const seen = new Set<number>();
    for (let sun = 0; sun < 360; sun += 15) {
      const star = sunAt(
        mirrored([0, Math.sin(sun * DEG), Math.cos(sun * DEG)]),
      );
      const fresh = made([root, above], { root: readAt(0) }, star).root;
      seen.add(Math.round(fresh * 100));
      for (const degrees of [8, 95, 200])
        expect(
          made([root, above], { root: readAt(degrees) }, star).root,
        ).toBeCloseTo(fresh, 9);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual([0, 164]);
  });
});

describe("a tracking solar panel and the angle of its pivot to the star", () => {
  /* The pivot runs along the game's X, so the panel can face any star in the plane across X and none along it. */
  const tracking: PredictionPanel = {
    shape: "flat",
    tracking: true,
    normal: [0, 0, 1],
    ray: {
      origin: [0, 0, 0.5],
      offset: 0.25,
      pivot: { origin: [0, 0, 0], axis: [2, 0, 0] },
    },
  };
  const root = part("root", [0, 0, 0], battery);
  const madeAtAngle = (fromAxis: number, attitude?: Quat) =>
    made(
      [root],
      { root: tracking },
      {
        ...sunAt(
          mirrored([Math.cos(fromAxis * DEG), Math.sin(fromAxis * DEG), 0]),
        ),
        ...(attitude ? { attitude } : {}),
      },
    ).root;

  it("makes its whole rating with the pivot square to the star, whichever way round the pivot the star stands", () => {
    expect(madeAtAngle(90)).toBeCloseTo(RATING, 9);
    expect(madeAtAngle(-90)).toBeCloseTo(RATING, 9);
    expect(
      made([root], { root: tracking }, sunAt(mirrored([0, 0, -1]))).root,
    ).toBeCloseTo(RATING, 9);
  });

  it("makes the sine of the angle between the pivot and the star, down to nothing with the pivot along it", () => {
    expect(madeAtAngle(30)).toBeCloseTo(RATING * 0.5, 9);
    expect(madeAtAngle(150)).toBeCloseTo(RATING * 0.5, 9);
    expect(madeAtAngle(5)).toBeCloseTo(RATING * Math.sin(5 * DEG), 9);
    expect(madeAtAngle(0)).toBeCloseTo(0, 9);
    expect(madeAtAngle(180)).toBeCloseTo(0, 9);
  });

  it("goes by the pivot as the part and the craft stand", () => {
    /* A quarter turn of the craft about the run's Z carries the pivot from across the star to along it. */
    const quarter: Quat = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
    expect(madeAtAngle(90, quarter)).toBeCloseTo(0, 6);
    expect(madeAtAngle(0, quarter)).toBeCloseTo(RATING, 6);
  });

  it("makes its whole rating at any angle when it names no pivot", () => {
    const { ray: _, ...plain } = tracking;
    expect(
      made([root], { root: plain }, sunAt(mirrored([1, 0, 0]))).root,
    ).toBeCloseTo(RATING, 9);
  });
});

describe("the panels of a recorded craft, against the game's own readings", () => {
  const parts = recorded.parts.map((p, i) =>
    part(p.id, mirrored(p.position), {
      parentId: i === 0 ? null : recorded.parts[0].id,
      rotation: mirroredTurn(p.rotation),
      colliders: p.colliders,
      ...(i === 0 ? battery : {}),
    }),
  );
  const panels: Record<string, PredictionPanel> = Object.fromEntries(
    recorded.panels.map((p) => [
      p.partId,
      {
        shape: "flat",
        tracking: true,
        normal: triple(p.normal),
        ray: {
          origin: triple(p.ray.origin),
          offset: p.ray.offset,
          pivot: {
            origin: triple(p.ray.pivot.origin),
            axis: triple(p.ray.pivot.axis),
          },
        },
      },
    ]),
  );
  /* The sun in the plane across the panels, so many degrees from the nose toward the game's -Z. */
  const at = (degrees: number) =>
    made(
      parts,
      panels,
      sunAt(
        mirrored([0, Math.cos(degrees * DEG), 0 - Math.sin(degrees * DEG)]),
      ),
    );
  const lit = (degrees: number, id: string) => at(degrees)[id] > 0;
  /* The first angle from `from` toward `to`, in steps of a twentieth of a degree, at which the panel's state differs from the one it has at `from`. */
  const turnsAt = (id: string, from: number, to: number) => {
    const first = lit(from, id);
    const stride = to > from ? 0.05 : -0.05;
    for (let a = from; stride > 0 ? a <= to : a >= to; a += stride)
      if (lit(a, id) !== first) return a;
    return Number.NaN;
  };
  const [first, second] = recorded.panels.map((p) => p.partId);

  it("has both panels dark with the sun ahead of the nose and behind the tail, and lit abeam", () => {
    for (const degrees of [0, 10, 20, 30, 140, 160, 180])
      expect(at(degrees)).toEqual({ [first]: 0, [second]: 0 });
    for (const degrees of [50, 80, 110]) {
      expect(at(degrees)[first]).toBeCloseTo(RATING, 6);
      expect(at(degrees)[second]).toBeCloseTo(RATING, 6);
    }
  });

  it("lights both panels within half a degree of where the game did", () => {
    for (const id of [first, second])
      expect(
        Math.abs(turnsAt(id, 20, 60) - recorded.observed.lightsAt),
      ).toBeLessThan(0.5);
  });

  it("darkens the panel that went dark first within a degree of where the game did, and the other within five", () => {
    const dark = [first, second].map((id) => turnsAt(id, 100, 150));
    expect(
      Math.abs(Math.min(...dark) - recorded.observed.darkensAt),
    ).toBeLessThan(1);
    expect(
      Math.abs(Math.max(...dark) - recorded.observed.darkensAt),
    ).toBeLessThan(5);
  });
});

describe("a solar panel under a fairing or in a cargo bay", () => {
  const panel: PredictionPanel = {
    shape: "flat",
    tracking: false,
    normal: [0, 0, 1],
    ray: { origin: [0, 0, 0.5], offset: 0.25 },
  };
  const star = sunAt(mirrored([0, 0, 1]));
  const under = (by: string) =>
    part("root", [0, 0, 0], { ...battery, shieldedBy: [by] });
  /* The shell stands between the panel and the star until its panels are thrown. */
  const fairing = (jettisonedByStage: boolean) =>
    part("fairing", mirrored([0, 0, 5]), {
      stage: 0,
      fairingPanels: { mass: 0.2, jettisonedByStage },
      colliders: [box([0, 0, 0], [1, 1, 0.1])],
    });

  it("makes nothing while the fairing is closed, and its rating once a stage has thrown the panels off", () => {
    const craft = [under("fairing"), fairing(true)];
    expect(made(craft, { root: panel }, star).root).toBe(0);
    expect(made(craft, { root: panel }, star, true).root).toBeCloseTo(
      RATING,
      9,
    );
  });

  it("makes nothing behind a fairing no stage opens", () => {
    const craft = [under("fairing"), fairing(false)];
    expect(made(craft, { root: panel }, star, true).root).toBe(0);
  });

  it("makes nothing inside a closed cargo bay, and its rating in one that is open", () => {
    const bay = part("bay", mirrored([5, 0, 0]));
    expect(made([under("bay"), bay], { root: panel }, star).root).toBe(0);
    /* The game names no part over a panel in an open bay. */
    const open = part("root", [0, 0, 0], { ...battery, shieldedBy: [] });
    expect(made([open, bay], { root: panel }, star).root).toBeCloseTo(
      RATING,
      9,
    );
  });

  it("makes nothing on a part the game only says is shielded, and names no cover for", () => {
    const covered = part("root", [0, 0, 0], {
      ...battery,
      thermal: { shieldedFromAirstream: true } as CraftPart["thermal"],
    });
    expect(made([covered], { root: panel }, star).root).toBe(0);
  });

  it("makes nothing from a panel that says nothing about its shape", () => {
    const bay = part("bay", mirrored([5, 0, 0]));
    const model: PredictionModel = {
      id: "test.plain",
      resources: [
        {
          partId: "root",
          resource: "ElectricCharge",
          perSecond: RATING,
          when: { kind: "sunlit" },
        },
      ],
    };
    const parts = [under("bay"), bay];
    const run = new ModelRun([model], parts, undefined, true);
    const live = new LiveCraft({
      name: "test",
      rootPartId: "root",
      parts,
      aerodynamics: "stock",
    });
    run.advance(live, step(star), 0);
    expect(run.series[0].parts.root?.ElectricCharge ?? 0).toBe(0);
  });
});

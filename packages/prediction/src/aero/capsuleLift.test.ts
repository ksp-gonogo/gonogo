import { dot, normalize } from "../math";
import type { AirFlow } from "../providers";
import type { CraftPart, PartLiftingSurface } from "../types";
import { stockAero } from "./stock";

/*
 * A capsule's base and a heat shield lift only with nothing attached under
 * them, only when the air meets that face, and only across the flow. A capsule
 * keeps the body lift of an ordinary part, unless the part under it is lifting.
 */
const base = (extra: Partial<PartLiftingSurface> = {}): PartLiftingSurface => ({
  liftCoefficient: 0.35,
  normal: [0, -1, 0],
  internalDrag: false,
  curve: "CapsuleBottom",
  oneSided: true,
  acrossFlowOnly: true,
  keepsBodyLift: true,
  ...extra,
});

const part = (
  id: string,
  y: number,
  more: Partial<CraftPart> = {},
): CraftPart => ({
  id,
  parentId: null,
  name: id,
  title: id,
  position: [0, y, 0],
  rotation: [0, 0, 0, 1],
  dryMass: 1,
  size: [1.25, 1, 1.25],
  centreOfMassOffset: [0, 0, 0],
  centreOfPressureOffset: [0, 0, 0],
  centreOfLiftOffset: [0, 0, 0],
  stage: -1,
  resources: [],
  angularDrag: 0,
  stackAttachments: [],
  dragCube: {
    area: [1, 1, 1.2, 1.2, 1, 1],
    drag: [0.8, 0.8, 0.4, 0.9, 0.8, 0.8],
    depth: [0.6, 0.6, 0.6, 0.6, 0.6, 0.6],
  },
  ...more,
});

/** Nose up with the air 20 degrees off the axis, from above the nose or from below the base. */
const flow = (from: "nose" | "base", parts: number): AirFlow => {
  const angle = (20 * Math.PI) / 180;
  const along = from === "nose" ? 1 : -1;
  return {
    velocity: [100 * Math.sin(angle), along * 100 * Math.cos(angle), 0],
    angularVelocity: [0, 0, 0],
    centreOfMass: [0, 0, 0],
    density: 1,
    pressure: 90,
    mach: 0.3,
    partMass: Array(parts).fill(1),
  };
};

const force = (parts: CraftPart[], from: "nose" | "base") => {
  const loads = stockAero
    .configure(parts.map((p) => ({ part: p })))
    .loads(flow(from, parts.length));
  if (!loads) throw new Error("no loads");
  return loads.force;
};

const plain = part("pod", 0);
const pod = (covered: boolean, provider?: string) =>
  part("pod", 0, {
    liftingSurface: base(covered ? { coveredBy: "below" } : {}),
    bodyLiftProvider: provider,
  });
const below = part("below", -1);

describe("a capsule's lift", () => {
  it("is an ordinary part's body lift while a part is attached under it", () => {
    for (const from of ["nose", "base"] as const)
      expect(force([pod(true), below], from)).toEqual(
        force([plain, below], from),
      );
  });

  it("is an ordinary part's body lift while the air meets its nose", () => {
    expect(force([pod(false)], "nose")).toEqual(force([plain], "nose"));
  });

  it("adds its base's lift across the flow, and no drag, once the part under it has gone", () => {
    const along = normalize(flow("base", 1).velocity);
    const whole = force([pod(true)], "base");
    const bare = force([plain], "base");
    const added: [number, number, number] = [
      whole[0] - bare[0],
      whole[1] - bare[1],
      whole[2] - bare[2],
    ];
    expect(dot(added, along)).toBeCloseTo(0, 9);
    /*
     * 5 kPa on the capsule curve at cos 20° with the game's 0.036, its Mach
     * factor of 0.0625 and the part's 0.35, less the share along the flow.
     */
    expect(Math.hypot(...added)).toBeGreaterThan(0.5);
    expect(Math.hypot(...added)).toBeLessThan(1);
    /* The force pushes along the base's inward side, which is up the craft. */
    expect(added[1]).toBeGreaterThan(0);
  });

  it("gives up its body lift to a heat shield under it that is lifting", () => {
    const shield = part("below", -1, { liftingSurface: base() });
    const with_ = force([pod(true, "below"), shield], "base");
    const noBodyLift = force(
      [{ ...pod(true), bodyLiftMultiplier: 0 }, shield],
      "base",
    );
    expect(with_).toEqual(noBodyLift);
    expect(with_).not.toEqual(force([pod(true), shield], "base"));
    /* Nose first the shield lifts nothing, so the capsule has its own again. */
    expect(force([pod(true, "below"), shield], "nose")).toEqual(
      force([pod(true), shield], "nose"),
    );
    /* And again once the shield has gone. */
    expect(force([pod(true, "below")], "base")).toEqual(
      force([pod(false)], "base"),
    );
  });
});

describe("the centre of lift", () => {
  it("leaves out a surface whose lift is switched off", () => {
    const at = (parts: CraftPart[]) =>
      stockAero
        .configure(parts.map((p) => ({ part: p })))
        .centreOfLift?.(flow("base", parts.length));
    expect(at([pod(true), below])).toBeUndefined();
    expect(at([pod(true)])?.[1]).toBeCloseTo(0, 9);
  });
});

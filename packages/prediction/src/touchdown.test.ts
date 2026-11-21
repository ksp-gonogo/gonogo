import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import type { Quat, Vec3 } from "./math";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { type ContactPart, touchdownLimit } from "./touchdown";
import type { PredictionInput } from "./types";

const part = (
  _id: string,
  position: Vec3,
  crashTolerance: number | undefined,
  size: Vec3 = [1, 1, 1],
): ContactPart => ({
  position,
  size,
  rotation: [0, 0, 0, 1],
  ...(crashTolerance === undefined ? {} : { crashTolerance }),
});

/** A stack along the craft's y axis: a pod on top, a tank, a leg at the foot. */
const STACK = [
  part("pod", [0, 2, 0], 6),
  part("tank", [0, 1, 0], 9),
  part("leg", [0, 0, 0], 12),
];

const UPRIGHT: Quat = [0, 0, 0, 1];
const UP: Vec3 = [0, 1, 0];

describe("the speed a craft survives touching down at", () => {
  it("is the tolerance of the part that meets the ground first, not the root's or the weakest", () => {
    expect(touchdownLimit(STACK, UPRIGHT, UP)).toBe(12);
  });

  it("follows the attitude: a craft on its head lands on the pod", () => {
    const upsideDown: Quat = [1, 0, 0, 0];
    expect(touchdownLimit(STACK, upsideDown, UP)).toBe(6);
  });

  it("takes the smallest tolerance among parts at the same height", () => {
    const wide = [
      part("a", [-1, 0, 0], 20),
      part("b", [1, 0, 0], 7),
      part("c", [0, 1, 0], 3),
    ];
    expect(touchdownLimit(wide, UPRIGHT, UP)).toBe(7);
  });

  it("counts a part's extent, so a tall tank's foot is lower than a short part's centre", () => {
    const tall = [
      part("tank", [0, 1, 0], 9, [1, 4, 1]),
      part("cap", [0, 0.5, 0], 30),
    ];
    expect(touchdownLimit(tall, UPRIGHT, UP)).toBe(9);
  });

  it("gives none when a part that meets the ground has no tolerance recorded", () => {
    expect(
      touchdownLimit(
        [part("leg", [0, 0, 0], undefined), STACK[0]],
        UPRIGHT,
        UP,
      ),
    ).toBeUndefined();
  });

  it("gives none for a craft with no parts", () => {
    expect(touchdownLimit([], UPRIGHT, UP)).toBeUndefined();
  });
});

describe("a run that comes down", () => {
  const input: PredictionInput = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/offset-upper-stage.input.json", import.meta.url),
      "utf8",
    ),
  );
  const fly = (given: PredictionInput) =>
    simulate(given, {
      aero: stockAero,
      pilot: planPilot(given.body, given.system),
    });

  it("carries what it survives when every part has a tolerance, and nothing when the game gave none", async () => {
    const without = await fly(input);
    expect(without.outcome.kind).toBe("impact");
    expect(
      without.outcome.kind === "impact" && without.outcome.touchdownLimit,
    ).toBeFalsy();
    const withTolerance = await fly({
      ...input,
      craft: {
        ...input.craft,
        parts: input.craft.parts.map((p) => ({ ...p, crashTolerance: 11 })),
      },
    });
    expect(
      withTolerance.outcome.kind === "impact"
        ? withTolerance.outcome.touchdownLimit
        : undefined,
    ).toBe(11);
  });
});

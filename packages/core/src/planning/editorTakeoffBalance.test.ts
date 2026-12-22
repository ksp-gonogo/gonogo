// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { balanceOf } from "@ksp-gonogo/prediction";
import {
  type EditorCraft,
  type EditorLaunch,
  type EditorParts,
  type EditorPhysics,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { craftParts, massDisagreement, predictionInput } from "./editorAdapter";

const CRAFTS = ["plane", "aft12", "aft18", "twin", "fwd"] as const;
const WITHIN = 0.005;

interface Game {
  com: number[];
  col: number[];
  parts: { mass: number; resourceMass: number; comRoot: number[] }[];
}

/*
 * Five Spaceplane Hangar crafts as a real game sent them, each beside the
 * game's own part-by-part figures and its centre of mass marker. The engine,
 * wing and elevon parts all carry a centre of mass offset.
 */
const load = (tag: (typeof CRAFTS)[number]) => {
  const w = JSON.parse(
    readFileSync(
      join(
        process.cwd(),
        `src/planning/__fixtures__/editor-takeoff-${tag}.json`,
      ),
      "utf8",
    ),
  );
  const craft = wrapTopicPayload<EditorCraft>("editor.craft", w.craft);
  const parts = wrapTopicPayload<EditorParts>("editor.parts", w.parts);
  const physics = wrapTopicPayload<EditorPhysics>("editor.physics", w.physics);
  const launch = wrapTopicPayload<EditorLaunch>("editor.launch", w.launch);
  const made = craftParts(parts.parts, physics.parts);
  if (typeof made === "string") throw new Error(made);
  const game: Game = w.probe;
  return {
    craft,
    parts,
    physics,
    launch,
    body: w.body,
    game,
    input: {
      craft: {
        name: tag,
        rootPartId: physics.rootPartId,
        parts: made,
        aerodynamics: "stock" as const,
      },
    },
  };
};

const miss = (a: readonly number[], b: readonly number[]) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe.each(CRAFTS)("the take-off craft %s", (tag) => {
  it("has the centre of mass its own part figures give", () => {
    const { game } = load(tag);
    const mass = game.parts.reduce((s, p) => s + p.mass + p.resourceMass, 0);
    const centre = [0, 1, 2].map(
      (i) =>
        game.parts.reduce(
          (s, p) => s + (p.mass + p.resourceMass) * p.comRoot[i],
          0,
        ) / mass,
    );
    expect(miss(centre, game.com)).toBeLessThan(0.001);
  });

  it("has a balance centre of mass within 5 mm of the game's marker", () => {
    const { game, input } = load(tag);
    const balance = balanceOf(input.craft, undefined, true);
    expect(miss(balance?.centreOfMass ?? [9, 9, 9], game.com)).toBeLessThan(
      WITHIN,
    );
  });

  it("has an adapter centre of mass within 5 mm of the game's marker", () => {
    const { craft, input } = load(tag);
    const off = massDisagreement(craft, input as never);
    expect(off.centre).toBeLessThan(WITHIN);
  });

  it("has a balance centre of lift within 5 mm of the game's marker along the craft", () => {
    const { game, input } = load(tag);
    const balance = balanceOf(input.craft, undefined, true);
    /* The marker is a point: the game places it by the lift of the surfaces alone, so only the way along the nose is held. */
    expect(balance?.centreOfLift?.[1]).toBeCloseTo(game.col[1], 2);
    expect(
      Math.abs((balance?.centreOfLift?.[1] ?? 9) - game.col[1]),
    ).toBeLessThan(WITHIN);
  });

  /* The twin's extra engine puts its centre of mass 7 cm behind the main wheels, so it has no gear to take off from. */
  it("is read for its wheels in the frame the game publishes", () => {
    const { craft, parts, physics, launch, body } = load(tag);
    const input = predictionInput(craft, parts, physics, launch, body, [
      { id: "to", kind: "take-off", inputs: {} } as never,
    ]);
    if (tag === "twin") expect(input).toBe("gear-layout");
    else expect(input).not.toBeTypeOf("string");
  });
});

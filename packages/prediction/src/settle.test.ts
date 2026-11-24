import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { RCS_SOURCE, settleGaps, settleSource } from "./settle";
import type { CraftPart, PartEngine, PartRcs } from "./types";

const AXIS = [0, 1, 0] as const;

/* The RV-105 RCS thruster block as the stock part is configured: 1 kN a thruster, 240 s in vacuum, burning MonoPropellant. */
const BLOCK: PartRcs = {
  thrusterPower: 1,
  thrustLimiter: 1,
  fullThrust: false,
  fullThrustMin: 0.2,
  isp: [
    { x: 0, y: 240 },
    { x: 1, y: 100 },
  ],
  propellants: [{ name: "MonoPropellant", ratio: 1 }],
  thrusterDirections: [
    [0, 1, 0],
    [0, -1, 0],
    [1, 0, 0],
    [-1, 0, 0],
  ],
};

const part = (id: string, over: Partial<CraftPart>): CraftPart =>
  ({
    id,
    title: id,
    rotation: [0, 0, 0, 1],
    resources: [],
    ...over,
  }) as CraftPart;

/** A motor's engine fields with the ones a settle test does not read left at none. */
function engineOf(
  fields: Pick<
    PartEngine,
    "maxThrust" | "thrustLimiter" | "isp" | "propellants" | "thrustDirection"
  > &
    Partial<PartEngine>,
): PartEngine {
  return {
    throttleLocked: false,
    gimbalRange: 0,
    thrustPosition: [0, 0, 0],
    ...fields,
  };
}

describe("what a settling source gives along an engine's axis", () => {
  it("adds the thrusters of every RCS block that push the craft along the axis, and none that push across it", () => {
    const source = settleSource(
      [part("a", { rcs: [BLOCK] }), part("b", { rcs: [BLOCK] })],
      () => true,
      RCS_SOURCE,
      AXIS,
    );
    expect(source?.thrust).toBeCloseTo(2, 9);
    /* 2 kN at 240 s: 2000 N over an exhaust speed of 240 * 9.80665 m/s. */
    expect(source?.massFlow).toBeCloseTo(2000 / (240 * 9.80665), 9);
    expect(source?.propellants.map((p) => p.name)).toEqual(["MonoPropellant"]);
  });

  it("gives a module's power once for each way its nozzles push, not for each entry its list names, as the game measured", () => {
    /* The RV-105's nine entries as the game's wire read them with the engine mod loaded: each nozzle named twice and the attach normal. */
    const listed: PartRcs = {
      ...BLOCK,
      thrusterPower: 0.578,
      thrusterDirections: [
        [0, 0, -1],
        [0, 0, 1],
        [0, -1, 0],
        [0, 1, 0],
        [0, 0, -1],
        [0, 0, 1],
        [0, -1, 0],
        [0, 1, 0],
        [1, 0, 0],
      ],
    };
    const ring = [1, 2, 3, 4].map((i) => part(String(i), { rcs: [listed] }));
    const source = settleSource(ring, () => true, RCS_SOURCE, AXIS);
    expect(source?.thrust).toBeCloseTo(4 * 0.578, 9);
  });

  it("fires a thruster at an angle for its share of the power, or all of it past the module's full-thrust share", () => {
    const slanted: PartRcs = {
      ...BLOCK,
      thrusterDirections: [[Math.sqrt(0.5), Math.sqrt(0.5), 0]],
    };
    const share = settleSource(
      [part("a", { rcs: [slanted] })],
      () => true,
      RCS_SOURCE,
      AXIS,
    );
    expect(share?.thrust).toBeCloseTo(0.5, 9);
    const full = settleSource(
      [part("a", { rcs: [{ ...slanted, fullThrust: true }] })],
      () => true,
      RCS_SOURCE,
      AXIS,
    );
    expect(full?.thrust).toBeCloseTo(Math.sqrt(0.5), 9);
  });

  it("takes the engines of the named part, along the axis they push", () => {
    const motor = part("m", {
      title: "Sepratron I",
      engine: engineOf({
        maxThrust: 18,
        thrustLimiter: 1,
        isp: [{ x: 0, y: 118 }],
        propellants: [{ name: "SolidFuel", ratio: 1 }],
        thrustDirection: [0, 1, 0],
      }),
    });
    const source = settleSource([motor], () => true, "Sepratron I", AXIS);
    expect(source?.thrust).toBe(18);
    expect(source?.own).toEqual(["m"]);
    expect(source?.propellants.map((p) => p.name)).toEqual(["SolidFuel"]);
  });

  it("fires only as many of a motor's parts as asked, and only those that still hold propellant", () => {
    const motor = (id: string) =>
      part(id, {
        title: "Sepratron I",
        engine: engineOf({
          maxThrust: 18,
          thrustLimiter: 1,
          throttleLocked: true,
          isp: [{ x: 0, y: 250 }],
          propellants: [{ name: "SolidFuel", ratio: 1 }],
          thrustDirection: [0, 1, 0],
        }),
      });
    const four = ["a", "b", "c", "d"].map(motor);
    const pair = settleSource(four, () => true, "Sepratron I", AXIS, {
      count: 2,
    });
    expect(pair?.thrust).toBe(36);
    expect(pair?.own).toEqual(["a", "b"]);
    expect(pair?.locked).toBe(true);
    const next = settleSource(four, () => true, "Sepratron I", AXIS, {
      count: 2,
      fuelled: (p) => p.id !== "a" && p.id !== "b",
    });
    expect(next?.own).toEqual(["c", "d"]);
  });

  it("gives nothing for a source that is not aboard or pushes the wrong way", () => {
    const blocks = [part("a", { rcs: [BLOCK] })];
    expect(settleSource(blocks, () => false, RCS_SOURCE, AXIS)).toBeUndefined();
    expect(
      settleSource(blocks, () => true, "Sepratron I", AXIS),
    ).toBeUndefined();
    expect(
      settleSource(blocks, () => true, RCS_SOURCE, [0, 0, 1]),
    ).toBeUndefined();
  });
});

describe("what the settling steps leave out", () => {
  const motor = (id: string) =>
    part(id, {
      title: "Sepratron I",
      engine: engineOf({
        maxThrust: 18,
        thrustLimiter: 1,
        throttleLocked: true,
        isp: [{ x: 0, y: 250 }],
        propellants: [{ name: "SolidFuel", ratio: 1 }],
        thrustDirection: [0, 1, 0],
      }),
    });
  const step = (count: number) => ({
    id: "s",
    kind: "settle-propellant",
    inputs: { source: "Sepratron I", duration: value("s", 5), count },
    intents: [],
  });
  const four = ["a", "b", "c", "d"].map(motor);

  it("says that an odd number of motors on symmetric pairs spins the stage", () => {
    expect(settleGaps(four, [step(1)])).toEqual([
      {
        id: "settle-odd:Sepratron I",
        label:
          "An odd number of Sepratron I spins the stage, which is not predicted",
      },
    ]);
    expect(settleGaps(four, [step(3), step(1)])).toHaveLength(1);
  });

  it("says nothing for a pair, for all of them, for RCS or for a part there is one of", () => {
    expect(settleGaps(four, [step(2)])).toEqual([]);
    expect(settleGaps(four, [step(4)])).toEqual([]);
    expect(settleGaps([motor("a")], [step(1)])).toEqual([]);
    expect(
      settleGaps(four, [
        {
          id: "r",
          kind: "settle-propellant",
          inputs: { source: "RCS", duration: value("s", 1) },
          intents: [],
        },
      ]),
    ).toEqual([]);
  });
});

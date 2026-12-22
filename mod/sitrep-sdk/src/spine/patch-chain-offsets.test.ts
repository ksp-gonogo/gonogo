import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type BodyEntry,
  PropagationHorizonKind,
  TrajectoryKind,
} from "../__generated__/contract";
import { value } from "../unit-system/value";
import { BODY_EPHEMERIS, ephemerisGrid } from "./body-ephemeris";
import { systemPosesFrom } from "./body-pose";
import { deriveCelestialFacts } from "./celestial-facts";
import { bodyOffsetAt } from "./patch-chain";

const MUN_SMA = 12_000_000;

const FACTS = deriveCelestialFacts([
  {
    index: 0,
    name: "Kerbin",
    parentIndex: null,
    gravParameter: value("m³/s²", 3.5316e12),
    orbit: null,
  } as BodyEntry,
  {
    index: 1,
    name: "Mun",
    parentIndex: 0,
    gravParameter: value("m³/s²", 6.5138398e10),
    orbit: {
      sma: value("m", MUN_SMA),
      ecc: value("1", 0),
      inc: value("°", 0),
      lan: value("°", 0),
      argPe: value("°", 0),
      meanAnomalyAtEpoch: value("rad", 0),
      epoch: value("ut", 0),
    },
  } as BodyEntry,
]);

describe("bodyOffsetAt", () => {
  it("puts a body at its orbit's radius from the frame body", () => {
    const at = bodyOffsetAt(FACTS, "Kerbin", "Mun", 0, null);
    expect(Math.hypot(at?.x ?? 0, at?.y ?? 0, at?.z ?? 0)).toBeCloseTo(
      MUN_SMA,
      -1,
    );
  });

  it("answers for the instant asked, so a patch beginning later is drawn about where the body will be", () => {
    const now = bodyOffsetAt(FACTS, "Kerbin", "Mun", 0, null);
    const later = bodyOffsetAt(FACTS, "Kerbin", "Mun", 60_000, null);
    expect(now).not.toBeNull();
    expect(later).not.toBeNull();
    // 60,000 s is about 0.43 of the Mun's period, so the two places are far apart.
    expect(
      Math.hypot(
        (later?.x ?? 0) - (now?.x ?? 0),
        (later?.y ?? 0) - (now?.y ?? 0),
      ),
    ).toBeGreaterThan(MUN_SMA / 2);
  });

  it("is null for a body the catalogue does not carry", () => {
    expect(bodyOffsetAt(FACTS, "Kerbin", "Duna", 0, null)).toBeNull();
    expect(bodyOffsetAt(FACTS, "Nowhere", "Mun", 0, null)).toBeNull();
  });
});

describe("bodyOffsetAt with a provider that integrates the bodies", () => {
  const UNTIL = 600;
  /** The Mun where the provider's own path has it: round Kerbin a little faster than its published elements say. */
  const RATE = 5e-5;
  const placed = (ut: number) => ({
    x: MUN_SMA * Math.cos(RATE * ut),
    y: MUN_SMA * Math.sin(RATE * ut),
  });
  const facts = {
    ...FACTS,
    bodies: FACTS.bodies.map((b) =>
      b.name === "Mun"
        ? {
            ...b,
            deterministic: false,
            horizon: {
              ...b.horizon,
              kind: PropagationHorizonKind.Until,
              trajectoryKind: TrajectoryKind.Integrated,
              untilUt: UNTIL,
            },
          }
        : b,
    ),
  };

  let release = () => {};
  beforeEach(() => {
    BODY_EPHEMERIS.clear();
    release = BODY_EPHEMERIS.setSource({
      answersInline: true,
      ask(demands) {
        for (const demand of demands) {
          const uts = ephemerisGrid(demand.body, demand.parent, demand.ut);
          BODY_EPHEMERIS.answer(
            demand,
            uts,
            uts.map((ut) => {
              const { x, y } = placed(ut);
              return {
                position: [x, y, 0],
                velocity: [-RATE * y, RATE * x, 0],
              };
            }),
          );
        }
      },
    });
  });
  afterEach(() => {
    release();
    BODY_EPHEMERIS.clear();
  });

  it.each([
    600, 1_200, 4_200, 87_000,
  ])("puts the body where the provider has it at %i s, however long its published elements hold", (ut) => {
    const at = bodyOffsetAt(facts, "Kerbin", "Mun", ut, null);
    const { x, y } = placed(ut);
    expect(
      Math.hypot((at?.x ?? 0) - x, (at?.y ?? 0) - y),
      "metres from the provider's place",
    ).toBeLessThan(100);
  });

  it("draws the body itself at the same place, so a craft beside it stays beside it", () => {
    const pose = systemPosesFrom(facts, BODY_EPHEMERIS, 4_200, null)
      .poseByIndex[1];
    const at = bodyOffsetAt(facts, "Kerbin", "Mun", 4_200, null);
    expect(pose.currency).toBe("modelled");
    expect(pose.atUt).toBe(4_200);
    expect(pose.position).toEqual([at?.x, at?.y, at?.z]);
  });
});

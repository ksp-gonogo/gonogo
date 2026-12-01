import { describe, expect, it } from "vitest";
import type { BodyEntry, OrbitEntry } from "../__generated__/contract";
import { asDeterministic, value } from "../unit-system";
import { BODY_EPHEMERIS, listedBodyOf } from "./body-ephemeris";
import { poseAtIndex, systemPosesFrom } from "./body-pose";
import { elementsOf, parentOf } from "./catalogue-elements";
import { deriveCelestialFacts } from "./celestial-facts";
import { bodyOrbitInput } from "./orbit-trajectory";

const ANGLES = ["inc", "lan", "argPe"] as const;

/** A catalogue of a star and one planet on a circular orbit in the reference plane, as stock lists Kerbin, less the angle named. */
function catalogue(without?: (typeof ANGLES)[number]) {
  const orbit: OrbitEntry = {
    sma: asDeterministic(value("m", 1.36e10)),
    ecc: asDeterministic(value("1", 0)),
    inc: asDeterministic(value("°", 0)),
    lan: asDeterministic(value("°", 0)),
    argPe: asDeterministic(value("°", 0)),
    meanAnomalyAtEpoch: asDeterministic(value("rad", 3.14)),
    epoch: asDeterministic(value("ut", 0)),
  };
  if (without !== undefined) delete orbit[without];
  const horizon = { kind: 0, trajectoryKind: 0 };
  const entries: BodyEntry[] = [
    { index: 0, name: "Star", horizon, gravParameter: value("m³/s²", 1.17e18) },
    {
      index: 1,
      name: "Planet",
      horizon,
      parentIndex: 0,
      gravParameter: value("m³/s²", 3.53e12),
      orbit,
    },
  ];
  const facts = deriveCelestialFacts(entries);
  const planet = facts.bodies[1];
  return { facts, planet, star: parentOf(facts, planet) };
}

/** A provider that places the body wherever it is asked, whatever the catalogue lists. */
const placesAnything: typeof BODY_EPHEMERIS = {
  ...BODY_EPHEMERIS,
  read: () => ({ position: [1.36e10, 0, 0], velocity: [0, 9_000, 0] }),
};

describe("a body whose angles are all zero", () => {
  const { facts, planet, star } = catalogue();

  it("has elements, a path and a pose", () => {
    expect(elementsOf(planet, star)).toMatchObject({
      inc: 0,
      lan: 0,
      argPe: 0,
    });
    expect(listedBodyOf(planet, star)?.orbit?.inc).toBe(0);
    expect(bodyOrbitInput(planet, star)?.inc).toBe(0);
    const pose = poseAtIndex(
      systemPosesFrom(facts, placesAnything, 100, null),
      1,
    );
    expect(pose?.trueAnomaly).toBe(0);
  });
});

describe.each(ANGLES)("a body the catalogue lists with no %s", (angle) => {
  const { facts, planet, star } = catalogue(angle);

  it("has no elements", () => {
    expect(elementsOf(planet, star)).toBeNull();
  });

  it("is listed to a path source with no orbit", () => {
    expect(listedBodyOf(planet, star)?.orbit).toBeUndefined();
  });

  it("has no path to draw", () => {
    expect(bodyOrbitInput(planet, star)).toBeNull();
  });

  it("is withdrawn rather than placed", () => {
    const pose = poseAtIndex(
      systemPosesFrom(facts, placesAnything, 100, null),
      1,
    );
    expect(pose?.currency).toBe("withdrawn");
    expect(pose?.position).toBeNull();
  });
});

import {
  asDeterministic,
  type BodyEntry,
  deriveCelestialFacts,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { placeBodyRings } from "./diagramGeometry";
import { INERTIAL_PLACEMENT } from "./projection";

function ringsOf(angles: Partial<Record<"inc" | "lan" | "argPe", number>>) {
  const degrees = (magnitude: number) => asDeterministic(value("°", magnitude));
  const horizon = { kind: 0, trajectoryKind: 0 };
  const entries: BodyEntry[] = [
    { index: 0, name: "Star", horizon, gravParameter: value("m³/s²", 1.17e18) },
    {
      index: 1,
      name: "Planet",
      horizon,
      parentIndex: 0,
      gravParameter: value("m³/s²", 3.53e12),
      orbit: {
        sma: asDeterministic(value("m", 1.36e10)),
        ecc: asDeterministic(value("1", 0)),
        meanAnomalyAtEpoch: asDeterministic(value("rad", 3.14)),
        epoch: asDeterministic(value("ut", 0)),
        inc: angles.inc === undefined ? undefined : degrees(angles.inc),
        lan: angles.lan === undefined ? undefined : degrees(angles.lan),
        argPe: angles.argPe === undefined ? undefined : degrees(angles.argPe),
      },
    },
  ];
  const facts = deriveCelestialFacts(entries);
  return placeBodyRings({
    parent: facts.bodies[0],
    children: [facts.bodies[1]],
    placement: INERTIAL_PLACEMENT,
    plotScale: 1e-8,
    viewUt: 100,
  });
}

describe("a body's ring on the system diagram", () => {
  it("is drawn for a path whose angles are all zero", () => {
    expect(ringsOf({ inc: 0, lan: 0, argPe: 0 })[0].ring).not.toBe("");
  });

  it.each([
    ["inc", { lan: 0, argPe: 0 }],
    ["lan", { inc: 0, argPe: 0 }],
    ["argPe", { inc: 0, lan: 0 }],
  ])("is not drawn for a body listed with no %s", (_missing, angles) => {
    expect(ringsOf(angles)[0].ring).toBeFalsy();
  });
});

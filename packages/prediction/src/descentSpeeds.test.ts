import { describe, expect, it } from "vitest";
import {
  descentSpeeds,
  type SuicideBurnInputs,
  solveSuicideBurn,
} from "./solveLanding";

const FALLING: SuicideBurnInputs = {
  heightFromTerrain: 100_000,
  altitudeAsl: 100_000,
  verticalSpeed: -0.03,
  surfaceSpeed: 2_200,
  mu: 3.5316e12,
  bodyRadius: 600_000,
  availableThrust: 60,
  totalMass: 4,
};

/** Everything the solve says about reaching the ground, taken off it. */
function withoutTheGround(inp: SuicideBurnInputs) {
  return {
    ...solveSuicideBurn(inp),
    timeToImpact: null,
    speedAtImpact: null,
    bestSpeedAtImpact: null,
    burnDeltaV: null,
    burnDuration: null,
    ignitionAltitude: null,
    suicideBurnCountdown: null,
    state: "not-descending",
  };
}

describe("descentSpeeds", () => {
  it.each<[string, SuicideBurnInputs]>([
    ["a craft coming down", FALLING],
    ["one going up", { ...FALLING, verticalSpeed: 4 }],
    ["one with no engine", { ...FALLING, availableThrust: undefined }],
    ["one falling straight down", { ...FALLING, surfaceSpeed: undefined }],
    ["one whose body is not known", { ...FALLING, mu: undefined }],
    ["one over no known height", { ...FALLING, heightFromTerrain: undefined }],
  ])("gives %s the speeds the landing solve gives it", (_, inp) => {
    expect(descentSpeeds(inp)).toEqual(withoutTheGround(inp));
  });

  it("flies nothing: it never looks at the ground ahead or at the stages that would burn", () => {
    const unread = (name: string) => () => {
      throw new Error(`${name} was read`);
    };
    const inp = Object.defineProperties(
      { ...FALLING },
      {
        terrainAhead: { get: unread("the ground ahead") },
        laterStages: { get: unread("a later stage") },
      },
    );

    expect(descentSpeeds(inp).verticalSpeed).toBeCloseTo(0.03);
    expect(() => solveSuicideBurn(inp)).toThrow("was read");
  });
});

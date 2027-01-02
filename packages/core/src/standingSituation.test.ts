import { Situation } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { atRest, standingSituation } from "./standingSituation";

describe("the situation a craft is judged by", () => {
  it("is landed for a craft on the ground that the game calls flying", () => {
    for (const situation of [Situation.SubOrbital, Situation.Flying]) {
      const identity = { situation, onGround: true };
      expect(standingSituation(identity)).toBe(Situation.Landed);
      expect(atRest(identity)).toBe(true);
    }
  });

  it("is the game's own for a craft it already calls down", () => {
    for (const situation of [
      Situation.Landed,
      Situation.Splashed,
      Situation.PreLaunch,
    ]) {
      const identity = { situation, onGround: true };
      expect(standingSituation(identity)).toBe(situation);
      expect(atRest(identity)).toBe(true);
    }
  });

  it("is the game's own for a craft off the ground", () => {
    const identity = { situation: Situation.SubOrbital, onGround: false };
    expect(standingSituation(identity)).toBe(Situation.SubOrbital);
    expect(atRest(identity)).toBe(false);
  });

  it("is the game's own where nothing says whether it is on the ground", () => {
    expect(standingSituation({ situation: Situation.Flying })).toBe(
      Situation.Flying,
    );
    expect(
      standingSituation({ situation: Situation.Unknown, onGround: null }),
    ).toBe(Situation.Unknown);
    expect(atRest({ situation: Situation.Landed })).toBe(true);
  });

  it("is not known with no identity", () => {
    expect(standingSituation(undefined)).toBeUndefined();
    expect(atRest(undefined)).toBe(false);
  });
});

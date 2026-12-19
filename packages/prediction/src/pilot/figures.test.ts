import { describe, expect, it } from "vitest";
import { type LookFigures, withFields, withFigures } from "./figures";

const counted = () => {
  const reads: string[] = [];
  const figures: LookFigures = {
    orbit: () => {
      reads.push("orbit");
      return undefined;
    },
    wetMass: () => {
      reads.push("wetMass");
      return 4.5;
    },
    stageDeltaV: () => {
      reads.push("stageDeltaV");
      return [];
    },
    parts: () => {
      reads.push("parts");
      return [];
    },
  };
  return { reads, figures };
};

const facts = { t: 12, mass: 3 };

describe("the figures a look gives a pilot", () => {
  it("works out none of them until one is read, and each once", () => {
    const { reads, figures } = counted();
    const { state } = withFigures({ ...facts }, figures);
    expect(reads).toEqual([]);
    expect(state.wetMass).toBe(4.5);
    expect(state.wetMass).toBe(4.5);
    expect(reads).toEqual(["wetMass"]);
  });

  it("works out none of them for a copy the hand-over makes, and gives them to it when read", () => {
    const { reads, figures } = counted();
    const { state } = withFigures({ ...facts }, figures);
    const copy = withFields(state, { step: "s" });
    expect(reads).toEqual([]);
    expect(copy.step).toBe("s");
    expect(copy.mass).toBe(3);
    expect(copy.wetMass).toBe(4.5);
    expect(state.wetMass).toBe(4.5);
    expect(reads).toEqual(["wetMass"]);
  });

  it("leaves a figure not read before the look ends absent", () => {
    const { reads, figures } = counted();
    const { state, endLook } = withFigures({ ...facts }, figures);
    expect(state.wetMass).toBe(4.5);
    endLook();
    expect(state.wetMass).toBe(4.5);
    expect(state.parts).toBeUndefined();
    expect(reads).toEqual(["wetMass"]);
  });
});

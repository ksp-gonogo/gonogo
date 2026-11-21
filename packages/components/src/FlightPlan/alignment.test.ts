import type { Balance } from "@ksp-gonogo/core";
import { describe, expect, it } from "vitest";
import { alignmentOf } from "./alignment";

const balance = (extra: Partial<Balance>): Balance => ({
  centreOfMass: [0, 0, 0],
  plane: true,
  ...extra,
});

describe("the alignment of lift and thrust against mass", () => {
  it("calls lift behind the mass stable and says by how much", () => {
    const [lift] = alignmentOf(balance({ liftBehind: 0.42 }));
    expect(lift).toMatchObject({
      id: "lift",
      reading: expect.stringMatching(/^[\d.]+\s?\w+ behind mass$/),
      badge: { label: "Stable", tone: "go" },
    });
  });

  it("calls lift ahead of the mass unstable", () => {
    const [lift] = alignmentOf(balance({ liftBehind: -1.3 }));
    expect(lift).toMatchObject({
      reading: "1.3\u00a0m ahead of mass",
      badge: { label: "Unstable", tone: "nogo" },
    });
  });

  it("calls lift at the mass neutral", () => {
    const [lift] = alignmentOf(balance({ liftBehind: 0.01 }));
    expect(lift.badge).toEqual({ label: "Neutral", tone: "caution" });
  });

  it("says a thrust line through the mass is level, and one off it by the turn it puts on a plane", () => {
    const through = alignmentOf(balance({ thrustOffset: 0.01 }));
    expect(through[0]).toMatchObject({
      reading: "through mass",
      badge: { label: "Level", tone: "go" },
    });
    const off = alignmentOf(
      balance({ thrustOffset: 1.4, thrustMoment: -40.2 }),
    );
    expect(off[0].reading).toMatch(/^1\.4\sm off mass, nose down 40,200\sN·m$/);
    expect(off[0].badge?.tone).toBe("caution");
  });

  it("says nothing of a craft with no engine or no lift", () => {
    expect(alignmentOf(balance({}))).toEqual([]);
  });
});

import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { survivableSpeedOf } from "./fullDeployFall";

const speed = (n: number) => value("m/s", n);
const craft = {
  touchdownLimit: speed(12),
  touchdownLimitUnderParachutes: speed(7),
};

describe("the speed a touchdown is judged against", () => {
  it("is the hanging one with a parachute armed over a fast descent", () => {
    const limit = survivableSpeedOf({
      ...craft,
      parachuteDeployment: "armed",
      fullDeployTouchdownSpeed: speed(6),
    });

    expect(limit).toEqual(speed(7));
  });

  it("is the hanging one while a canopy is out", () => {
    const limit = survivableSpeedOf({
      ...craft,
      parachuteDeployment: "semi-deployed",
    });

    expect(limit).toEqual(speed(7));
  });

  it("leaves a powered landing's limit alone while its parachute is unused", () => {
    const limit = survivableSpeedOf({
      ...craft,
      parachuteDeployment: "armed",
      fullDeployTouchdownSpeed: speed(6),
      upwardThrustToWeight: value("1", 1.4),
    });

    expect(limit).toEqual(speed(12));
  });

  it("is the craft's own with no parachute", () => {
    const limit = survivableSpeedOf({ touchdownLimit: speed(12) });

    expect(limit).toEqual(speed(12));
  });
});

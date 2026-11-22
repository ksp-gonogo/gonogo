import { writeQuantity } from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { netRate, netUnit } from "./chargeRate";

describe("the net rate Power Systems draws", () => {
  it("reads EC/s for electric charge, through the SDK's one registration", () => {
    expect(netUnit("ElectricCharge")).toBe("EC/s");
    expect(writeQuantity(netRate("ElectricCharge", -0.15))).toBe("-0.15 EC/s");
  });

  it("reads units per second for any other resource", () => {
    expect(netUnit("LiquidFuel")).toBe("units/s");
    expect(writeQuantity(netRate("LiquidFuel", 2))).toBe("2.00 units/s");
  });
});

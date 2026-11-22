import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { speakQuantity, writeQuantity } from "./units";

describe("electric charge per second", () => {
  it("is written as EC/s where a figure asks for it, with no package of the app loaded", () => {
    expect(writeQuantity(value("units/s", 1), { format: "EC/s" })).toBe(
      "1.00\u00a0EC/s",
    );
  });

  it("is spoken as electric charge per second", () => {
    expect(speakQuantity(value("units/s", 1), { format: "EC/s" })).toBe(
      "1.00 electric charge per second",
    );
  });

  it("leaves units per second as it is when nothing asks", () => {
    expect(writeQuantity(value("units/s", 1))).toBe("1.00\u00a0units/s");
  });
});

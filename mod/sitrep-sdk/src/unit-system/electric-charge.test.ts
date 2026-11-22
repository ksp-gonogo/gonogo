import { describe, expect, it, vi } from "vitest";
import * as Dim from "./dimension";
import { declaredUnitFor, lookupUnit, onUnitRegistered } from "./registry";

describe("electric charge per second", () => {
  it("is known from the start, as units per second written the way the game writes it", () => {
    expect(lookupUnit("EC/s")).toMatchObject({
      kind: "resourceFlow",
      ratio: 1,
      dim: { resource: 1, s: -1 },
    });
  });

  it("is not what a computed resource flow is called", () => {
    expect(declaredUnitFor(Dim.key({ resource: 1, s: -1 }))).toBe("units/s");
  });

  it("is announced to the kit, which writes it by its own word", () => {
    const heard = vi.fn();
    onUnitRegistered(heard);
    expect(heard).toHaveBeenCalledWith(
      expect.objectContaining({
        symbol: "EC/s",
        word: "electric charge per second",
      }),
    );
  });
});

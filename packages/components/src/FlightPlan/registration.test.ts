import { getComponent } from "@ksp-gonogo/core";
import { getAugmentsForSlot } from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import "./index";

describe("the Flight Plan widget's module", () => {
  it("also puts the Flight Plan section in the Planning pane, ahead of Comms", () => {
    expect(
      getAugmentsForSlot("mode-sections.planning").map((a) => a.id),
    ).toEqual(["flight-plan.pane.planning", "flight-plan.comms.planning"]);
  });
});

describe("flight-plan registration", () => {
  it("names each Topic it reads once", () => {
    const optional = getComponent("flight-plan")?.optionalChannels ?? [];
    expect(optional).toContain("vessel.maneuver");
    expect(optional).toEqual([...new Set(optional)]);
  });
});

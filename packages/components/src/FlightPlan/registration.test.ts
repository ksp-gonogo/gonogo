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

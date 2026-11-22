import type { PlanStep, Prediction } from "@ksp-gonogo/prediction";
import { describe, expect, it } from "vitest";
import { flightBoundGroups, gapsFor } from "./planningRun";

const prediction: Pick<Prediction, "gaps"> = {
  gaps: ["action-groups", "parachute-safety"],
};

const firing = (group: number): PlanStep[] => [
  {
    id: "s1",
    kind: "action-group",
    inputs: { group, label: "Go", when: "time", after: 10 },
  },
];

describe("the action-groups gap line", () => {
  it("stays when a stock group the plan fires has an action bound", () => {
    const craft = {
      actionGroups: [{ group: "Custom03", mask: 0, actions: [] }],
      customGroups: null,
    };
    expect(gapsFor(prediction, craft, firing(3))).toContain("action-groups");
  });

  it("goes when the craft binds nothing to the group the plan fires", () => {
    const craft = { actionGroups: [], customGroups: [] };
    expect(gapsFor(prediction, craft, firing(3))).not.toContain(
      "action-groups",
    );
  });

  it("stays when the plan fires a group above the stock ten that the backend lists", () => {
    const craft = {
      actionGroups: [],
      customGroups: [{ index: 37, name: "Solar", state: null }],
    };
    expect(gapsFor(prediction, craft, firing(37))).toContain("action-groups");
  });

  it("goes when the plan fires a group above ten that the backend does not list", () => {
    const craft = {
      actionGroups: [],
      customGroups: [{ index: 37, name: "Solar", state: null }],
    };
    expect(gapsFor(prediction, craft, firing(38))).not.toContain(
      "action-groups",
    );
  });
});

describe("the action-groups gap line in flight", () => {
  const parts = {
    parts: [
      {
        id: "a",
        actionBindings: [
          { action: "Toggle", groups: ["Custom03", "Light"], groupsMask: 0 },
        ],
      },
      { id: "b", actionBindings: [] },
    ],
  } as never;

  it("stays when a part's action is bound to a stock group the plan fires", () => {
    const craft = flightBoundGroups(parts, undefined);
    expect(gapsFor(prediction, craft, firing(3))).toContain("action-groups");
  });

  it("stays for a group above ten that vessel.control lists", () => {
    const craft = flightBoundGroups(parts, {
      actionGroups: [{ index: 37, name: "Solar", state: false }],
    });
    expect(gapsFor(prediction, craft, firing(37))).toContain("action-groups");
  });

  it("goes when nothing is bound to the group the plan fires", () => {
    const craft = flightBoundGroups(parts, undefined);
    expect(gapsFor(prediction, craft, firing(4))).not.toContain(
      "action-groups",
    );
  });
});

import { describe, expect, it } from "vitest";
import { getWaitEnds, registerWaitEnd } from "./wait-ends";

describe("a wait-end rule's owner", () => {
  it("is kept on the registered rule when the Uplink gives it, and absent when it does not", () => {
    registerWaitEnd({
      id: "test.owned",
      owner: { id: "test", version: "1.0.0", name: "Test Uplink" },
      steps: ["test.step"],
      module: { export: "rule", url: "data:text/javascript," },
      deps: [],
      settings: () => null,
    });
    registerWaitEnd({
      id: "test.unowned",
      steps: ["test.other"],
      module: { export: "rule", url: "data:text/javascript," },
      deps: [],
      settings: () => null,
    });
    const rules = getWaitEnds();
    expect(rules.find((r) => r.id === "test.owned")?.owner?.name).toBe(
      "Test Uplink",
    );
    expect(rules.find((r) => r.id === "test.unowned")?.owner).toBeUndefined();
  });
});

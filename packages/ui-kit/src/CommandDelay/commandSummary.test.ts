import { describe, expect, it } from "vitest";
import { commandSummary } from "./commandSummary";

describe("commandSummary", () => {
  it("reads one state in full, singular and plural", () => {
    expect(
      commandSummary({ unconfirmed: 0, failed: 1, answered: 0, tiny: false }),
    ).toBe("1 command failed");
    expect(
      commandSummary({ unconfirmed: 0, failed: 3, answered: 0, tiny: false }),
    ).toBe("3 commands failed");
    expect(
      commandSummary({ unconfirmed: 1, failed: 0, answered: 0, tiny: false }),
    ).toBe("1 command unconfirmed");
    expect(
      commandSummary({ unconfirmed: 2, failed: 0, answered: 0, tiny: false }),
    ).toBe("2 commands unconfirmed");
  });

  it("reads both states as one line, unconfirmed first, the noun agreeing with the failed count", () => {
    expect(
      commandSummary({ unconfirmed: 1, failed: 2, answered: 0, tiny: false }),
    ).toBe("1 unconfirmed, 2 failed commands");
    expect(
      commandSummary({ unconfirmed: 2, failed: 1, answered: 0, tiny: false }),
    ).toBe("2 unconfirmed, 1 failed command");
  });

  it("folds an answered command into the line, in its fixed place", () => {
    expect(
      commandSummary({ unconfirmed: 1, failed: 3, answered: 1, tiny: false }),
    ).toBe("1 unconfirmed, 3 failed, 1 answered command");
    expect(
      commandSummary({ unconfirmed: 0, failed: 2, answered: 2, tiny: false }),
    ).toBe("2 failed, 2 answered commands");
    expect(
      commandSummary({ unconfirmed: 0, failed: 0, answered: 2, tiny: false }),
    ).toBe("2 unconfirmed commands answered");
  });

  it("shortens for a tile too small for the full words", () => {
    expect(
      commandSummary({ unconfirmed: 1, failed: 2, answered: 0, tiny: true }),
    ).toBe("1 no reply, 2 failed");
    expect(
      commandSummary({ unconfirmed: 0, failed: 3, answered: 0, tiny: true }),
    ).toBe("3 failed");
    expect(
      commandSummary({ unconfirmed: 1, failed: 2, answered: 1, tiny: true }),
    ).toBe("1 no reply, 2 failed, 1 answered");
  });

  it("is empty with nothing to count", () => {
    expect(
      commandSummary({ unconfirmed: 0, failed: 0, answered: 0, tiny: false }),
    ).toBe("");
  });
});

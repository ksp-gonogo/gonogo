import { describe, expect, it } from "vitest";
import { markLabel, stepReasons } from "./planningRun";

describe("a pilot's event as a Timeline mark", () => {
  it("writes a reading after the text in the reader's units", () => {
    expect(
      markLabel({
        t: 10,
        kind: "action",
        text: "Scan reaches",
        quantity: { magnitude: 25, unit: "%" },
      }),
    ).toBe("Scan reaches 25 %");
  });

  it("leaves an event with no reading as its text", () => {
    expect(markLabel({ t: 10, kind: "action", text: "Fire group 1" })).toBe(
      "Fire group 1",
    );
  });

  it("marks a note that is for a plan step with its words, and leaves any other note unmarked", () => {
    expect(
      markLabel({ t: 10, kind: "note", text: "No scanner", step: "s" }),
    ).toBe("No scanner");
    expect(markLabel({ t: 10, kind: "note", text: "Out of propellant" })).toBe(
      undefined,
    );
  });
});

describe("the reason a step was left", () => {
  it("is the first note made for the step, by step id", () => {
    const reasons = stepReasons({
      events: [
        { t: 1, kind: "note", text: "Out of propellant" },
        { t: 2, kind: "note", text: "First", step: "a" },
        { t: 3, kind: "note", text: "Second", step: "a" },
      ],
    });
    expect([...reasons]).toEqual([["a", "First"]]);
  });
});

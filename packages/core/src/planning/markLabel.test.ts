import { describe, expect, it } from "vitest";
import { markLabel } from "./planningRun";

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
});

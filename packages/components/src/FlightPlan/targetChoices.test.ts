// @vitest-environment node
import { describe, expect, it } from "vitest";
import { targetChoices } from "./targetChoices";

describe("the names a Pick target step offers", () => {
  it("lists the bodies, then the craft, each name once and none blank", () => {
    expect(
      targetChoices(
        ["Kerbin", "Mun", ""],
        ["Kerbin Station", "Kerbin Station", "", "Mun"],
      ),
    ).toEqual([
      { key: "Kerbin", group: "Bodies" },
      { key: "Mun", group: "Bodies" },
      { key: "Kerbin Station", group: "Craft" },
    ]);
  });
});

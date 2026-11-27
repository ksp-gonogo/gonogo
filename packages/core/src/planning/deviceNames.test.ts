import { describe, expect, it } from "vitest";
import { deviceNamesOf } from "./planningRun";

describe("the devices a step can name", () => {
  it("lists each device the models declare once, in the order they give them", () => {
    expect(
      deviceNamesOf([
        {
          switches: [
            { id: "a", partId: "1", label: "Radar scanner" },
            { id: "b", partId: "2", label: "Floodlight" },
          ],
        },
        { switches: [{ id: "c", partId: "3", label: "Radar scanner" }] },
        {},
      ]),
    ).toEqual(["Radar scanner", "Floodlight"]);
  });

  it("lists none when no model declares a device", () => {
    expect(deviceNamesOf([])).toEqual([]);
  });
});

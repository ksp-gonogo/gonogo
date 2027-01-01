import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { nextView, type ViewHeld, type ViewReading } from "./entryView";

/** A craft falling at Kerbin, 35 km up. */
const FALLING: ViewReading = {
  vesselId: "capsule",
  timeline: 1,
  over: false,
  airDepth: 70_000,
  altitude: value("m", 35_000),
  height: value("m", 35_000),
  verticalSpeed: value("m/s", -215),
  inOrbit: false,
};

/** The view after each reading in turn. */
function views(...readings: Partial<ViewReading>[]) {
  let held: ViewHeld | undefined;
  return readings.map((reading) => {
    held = nextView(held, { ...FALLING, ...reading });
    return held.view;
  });
}
const at = (height: number, more: Partial<ViewReading> = {}) => ({
  altitude: value("m", height),
  height: value("m", height),
  ...more,
});

describe("which plots a descent shows", () => {
  it("shows the entry down to 10 km, and the ground from there", () => {
    expect(views(at(77_000), at(35_000), at(10_001), at(9_999))).toEqual([
      "entry",
      "entry",
      "entry",
      "site",
    ]);
  });

  it("does not swap back and forth about 10 km", () => {
    expect(
      views(at(10_050), at(9_990), at(10_020), at(9_980), at(11_900)),
    ).toEqual(["entry", "site", "site", "site", "site"]);
  });

  it("goes back to the entry for a craft that climbs well clear of it", () => {
    expect(views(at(9_990), at(12_100))).toEqual(["site", "entry"]);
  });

  it("measures 10 km from the ground, not from the sea", () => {
    expect(
      views(
        at(12_000, { altitude: value("m", 14_500) }),
        at(9_900, { altitude: value("m", 12_400) }),
      ),
    ).toEqual(["entry", "site"]);
  });

  it("never shows it in vacuum or over a body with no air", () => {
    expect(
      views(
        { airDepth: 0 },
        { airDepth: 0, altitude: value("m", 3_000), height: value("m", 3_000) },
      ),
    ).toEqual(["site", "site"]);
  });

  it("waits for the craft to come near the air, and for a path that meets it", () => {
    expect(views(at(250_000), at(79_000))).toEqual(["site", "entry"]);
    expect(views(at(75_000, { inOrbit: true }))).toEqual(["site"]);
  });

  it("does not show it to a craft climbing away from the pad", () => {
    expect(
      views(
        at(15_000, { verticalSpeed: value("m/s", 400) }),
        at(40_000, { verticalSpeed: value("m/s", 900) }),
      ),
    ).toEqual(["site", "site"]);
  });

  it("stands through a climb inside the air, and ends where the craft is out of it again", () => {
    expect(
      views(
        at(45_000),
        at(50_000, { verticalSpeed: value("m/s", 120) }),
        at(79_000, { verticalSpeed: value("m/s", 200) }),
        at(81_000, { verticalSpeed: value("m/s", 190) }),
        at(79_500, { verticalSpeed: value("m/s", 180) }),
      ),
    ).toEqual(["entry", "entry", "entry", "site", "site"]);
  });

  it("starts afresh for another craft, and after a load", () => {
    expect(views(at(9_990), at(11_000, { vesselId: "other" }))).toEqual([
      "site",
      "entry",
    ]);
    expect(views(at(9_990), at(11_000, { timeline: 2 }))).toEqual([
      "site",
      "entry",
    ]);
  });

  it("gives way once the craft is down, and holds what it showed while no height is reported", () => {
    expect(views(at(35_000), { altitude: undefined }, { over: true })).toEqual([
      "entry",
      "entry",
      "site",
    ]);
  });

  it("says when the craft came to a view from the other, and not when it opened with it", () => {
    let held: ViewHeld | undefined;
    const came = [
      at(9_500),
      at(12_500),
      at(12_400),
      at(9_900),
      at(9_800),
      at(9_700, { vesselId: "lander" }),
    ].map((reading) => {
      held = nextView(held, { ...FALLING, ...reading });
      return [held.view, held.through];
    });
    expect(came).toEqual([
      ["site", false],
      ["entry", true],
      ["entry", true],
      ["site", true],
      ["site", true],
      ["site", false],
    ]);
  });
});

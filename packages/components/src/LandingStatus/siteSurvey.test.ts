import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { needsSurvey, type SiteQuestion, surveyedLanding } from "./siteSurvey";

const asked: SiteQuestion = {
  vesselId: "vessel:a",
  body: "Kerbin",
  bodyRadius: value("m", 600_000),
  latitude: value("°", 0),
  longitude: value("°", 0),
  fromLatitude: value("°", 0),
  fromLongitude: value("°", -1),
  heightAboveTerrain: value("m", 10_000),
  verticalSpeed: value("m/s", -100),
  surfaceSpeed: value("m/s", 200),
};

/** A square 2 400 m across on 24 heights, so one spacing is 100 m, about 0.00955 degrees of this body. */
const held = {
  asked,
  site: {
    ready: true,
    latitude: value("°", 0),
    terrainElevation: value("m", 50),
    siteHeightsSize: value("count", 24),
    siteHeightsExtentMeters: value("m", 2_400),
  },
};

describe("when the ground is read again", () => {
  it("reads it with nothing in hand", () => {
    expect(needsSurvey(undefined, asked)).toBe(true);
  });

  it("keeps a reading while the place and the craft move by less than the spacing of its heights", () => {
    expect(
      needsSurvey(held, {
        ...asked,
        longitude: value("°", 0.009),
        fromLongitude: value("°", -0.991),
        heightAboveTerrain: value("m", 8_000),
      }),
    ).toBe(false);
  });

  it.each([
    ["the place has moved", { longitude: value("°", 0.011) }],
    ["the craft has moved", { fromLongitude: value("°", -0.98) }],
    [
      "the height has changed by more than a quarter",
      {
        heightAboveTerrain: value("m", 7_000),
      },
    ],
    ["the craft is another one", { vesselId: "vessel:b" }],
  ])("reads it again once %s", (_, change) => {
    expect(needsSurvey(held, { ...asked, ...change })).toBe(true);
  });
});

describe("a reading with closer heights over the ground in view", () => {
  // 600 m across on 24 heights, a quarter of the spacing about the site
  const withView = {
    asked,
    site: {
      ...held.site,
      viewHeightsSize: value("count", 24),
      viewHeightsExtentMeters: value("m", 600),
    },
  };

  it("is read again sooner as the craft moves, and no sooner as the place does", () => {
    const craft = { ...asked, fromLongitude: value("°", -0.995) };
    expect(needsSurvey(held, craft)).toBe(false);
    expect(needsSurvey(withView, craft)).toBe(true);
    expect(
      needsSurvey(withView, { ...asked, longitude: value("°", 0.005) }),
    ).toBe(false);
  });

  it("is never kept longer for a view wider than the square about the site", () => {
    const wide = {
      asked,
      site: { ...withView.site, viewHeightsExtentMeters: value("m", 9_600) },
    };
    expect(
      needsSurvey(wide, { ...asked, fromLongitude: value("°", -0.98) }),
    ).toBe(true);
  });
});

describe("the ground a reading puts in place of the mod's", () => {
  const landing = {
    sampleSource: "sub-vessel",
    predictedTerrainElevation: value("m", 900),
    timeToImpact: value("s", 30),
  };

  it("replaces the site and leaves everything else", () => {
    const out = surveyedLanding(landing, "vessel:a", held);
    expect(out.predictedTerrainElevation).toEqual(value("m", 50));
    expect(out.sampleSource).toBe("predicted");
    expect(out.timeToImpact).toEqual(value("s", 30));
  });

  it("drops the mod's own ground in view where the reading has none, since that is about another place", () => {
    const viewed = { ...landing, viewHeights: [value("m", 1)] };
    expect(
      surveyedLanding(viewed, "vessel:a", held).viewHeights,
    ).toBeUndefined();
  });

  it("places its heights about its own place, never where the mod's lay", () => {
    const placed = {
      ...landing,
      siteHeightsLatitude: value("°", 7),
      siteHeightsLongitude: value("°", 8),
    };
    const out = surveyedLanding(placed, "vessel:a", {
      asked,
      site: { ...held.site, longitude: value("°", 3) },
    });
    expect(out.siteHeightsLatitude).toEqual(value("°", 0));
    expect(out.siteHeightsLongitude).toEqual(value("°", 3));
  });

  it("leaves a craft the reading was not taken for, and a landing with no site", () => {
    expect(surveyedLanding(landing, "vessel:b", held)).toBe(landing);
    const bare = { sampleSource: null };
    expect(surveyedLanding(bare, "vessel:a", held)).toBe(bare);
  });
});

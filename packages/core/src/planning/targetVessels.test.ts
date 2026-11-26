// @vitest-environment node
import {
  Situation,
  type SystemBodies,
  type TrackingStationCatalog,
  VesselType,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { relayCraftOf, targetVesselsOf } from "./editorAdapter";

const BODIES = wrapTopicPayload<SystemBodies>("trackingStation.bodies", {
  bodies: [
    { name: "Kerbin", index: 1, radius: 600_000, gravParameter: 3.5316e12 },
    {
      name: "Mun",
      index: 2,
      parentIndex: 1,
      radius: 200_000,
      gravParameter: 6.5138e10,
    },
  ],
} as never);

const orbit = {
  sma: 700_000,
  ecc: 0.01,
  inc: 1,
  lan: 2,
  argPe: 3,
  meanAnomalyAtEpoch: 0.5,
  epoch: 1_000,
};

const CATALOG = wrapTopicPayload<TrackingStationCatalog>(
  "trackingStation.catalog",
  {
    entries: [
      {
        vesselId: "a",
        name: "Station",
        vesselType: VesselType.Station,
        situation: Situation.Orbiting,
        bodyIndex: 1,
        orbit: { ...orbit },
      },
      {
        vesselId: "b",
        name: "Station",
        vesselType: VesselType.Station,
        situation: Situation.Orbiting,
        bodyIndex: 2,
        orbit: { ...orbit },
      },
      {
        vesselId: "c",
        name: "Lost",
        vesselType: VesselType.Probe,
        situation: Situation.Orbiting,
        bodyIndex: 9,
        orbit: { ...orbit },
      },
      {
        vesselId: "d",
        name: "Half",
        vesselType: VesselType.Probe,
        situation: Situation.Orbiting,
        bodyIndex: 1,
        orbit: { ...orbit, sma: null },
      },
    ],
  } as never,
);

const pick = (...names: string[]) =>
  names.map((target, i) => ({
    id: `p${i}`,
    kind: "target",
    inputs: { target },
  }));

describe("the craft a plan picks as its target", () => {
  it("gives each craft a Pick target step names, with the body it is about and its orbit", () => {
    expect(targetVesselsOf(CATALOG, BODIES, pick("Station"))).toEqual([
      { name: "Station", about: "Kerbin", orbit },
    ]);
  });

  it("leaves out a body's name, a craft not known, one about an unlisted body and one whose orbit lacks a figure", () => {
    expect(
      targetVesselsOf(CATALOG, BODIES, pick("Mun", "Nowhere", "Lost", "Half")),
    ).toEqual([]);
  });

  it("gives nothing for a plan with no Pick target step, or before the catalog is heard", () => {
    expect(
      targetVesselsOf(CATALOG, BODIES, [
        { id: "up", kind: "launch", inputs: {} },
      ]),
    ).toEqual([]);
    expect(targetVesselsOf(undefined, BODIES, pick("Station"))).toEqual([]);
  });
});

describe("the other craft a comms model can pass the signal through", () => {
  it("gives each craft the model lists that the catalog places, under its id for the provider and by its name for the sweep", () => {
    expect(relayCraftOf(CATALOG, BODIES, ["vessel:a", "vessel:b"])).toEqual({
      vessels: [
        { name: "vessel:a", about: "Kerbin", orbit },
        { name: "vessel:b", about: "Mun", orbit },
      ],
      relays: [
        { id: "vessel:a", name: "Station", about: "Kerbin" },
        { id: "vessel:b", name: "Station", about: "Mun" },
      ],
    });
  });

  it("leaves out a craft the catalog does not hold, one about an unlisted body and one whose orbit lacks a figure, and gives none where the model lists none", () => {
    const none = { vessels: [], relays: [] };
    expect(
      relayCraftOf(CATALOG, BODIES, ["vessel:z", "vessel:c", "vessel:d"]),
    ).toEqual(none);
    expect(relayCraftOf(CATALOG, BODIES, undefined)).toEqual(none);
    expect(relayCraftOf(undefined, BODIES, ["vessel:a"])).toEqual(none);
  });
});

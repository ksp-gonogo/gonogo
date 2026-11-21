// @vitest-environment node
import {
  Situation,
  type SystemBodies,
  type TrackingStationCatalog,
  VesselType,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { targetVesselsOf } from "./editorAdapter";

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

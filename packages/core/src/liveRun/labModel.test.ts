import { type TopicPayload, value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { labData, labModel, labScience } from "./labModel";

type Labs = TopicPayload<"science.lab">;

const lab = (over: Partial<Labs[number]> = {}): Labs[number] =>
  Object.assign(
    {} as Labs[number],
    {
      partId: "7",
      partName: "Mobile Processing Lab",
      dataStored: value("Mit", 100),
      dataStorage: value("Mit", 750),
      storedScience: value("science", 3),
      scienceCap: value("science", 500),
      /* A game day is 21600 seconds, so this is a hundredth of a science a second for each Mit held. */
      scienceRatePerMit: value("science/day", 216),
      scienceYield: value("1", 5),
      producing: true,
    },
    over,
  );

describe("the science lab model", () => {
  it("drains the data held by the share the converter processes and makes the yield of science from each Mit", () => {
    const model = labModel([lab()]);
    /* One science a second at five science a Mit is a fifth of a Mit a second from 100 held. */
    const share = 1 / (5 * 100);
    expect(model?.stores).toEqual([
      expect.objectContaining({
        resource: labData("7"),
        capacity: 750,
        amount: 100,
      }),
      expect.objectContaining({
        resource: labScience("7"),
        capacity: 500,
        amount: 3,
      }),
    ]);
    const process = model?.processes?.[0];
    expect(process?.scaledBy).toBe(labData("7"));
    expect(process?.inputs[labData("7")]).toBeCloseTo(share, 12);
    expect(process?.outputs[labScience("7")]).toBeCloseTo(5 * share, 12);
  });

  it.each([
    ["is not producing", { producing: false }],
    ["producing is not known", { producing: null }],
    ["holds no data", { dataStored: value("Mit", 0) }],
    ["has no yield read", { scienceYield: null }],
    ["has no rate read", { scienceRatePerMit: null }],
    ["has no cap read", { scienceCap: null }],
    ["has no part", { partId: null }],
  ])("leaves out a lab that %s", (_name, over) => {
    expect(labModel([lab(over)])).toBeNull();
  });

  it("models only the labs that qualify", () => {
    const model = labModel([lab(), lab({ partId: "8", producing: false })]);
    expect(model?.processes).toHaveLength(1);
  });

  it("has no model where there are no labs", () => {
    expect(labModel(undefined)).toBeNull();
    expect(labModel([])).toBeNull();
  });
});

import { stockPairKey } from "@ksp-gonogo/prediction";
import type { CommsStockModel } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import {
  EDITOR_CRAFT_ID,
  stockCommsInput,
  stockEditorInput,
} from "./stockComms";

const model = (over: Record<string, unknown> = {}): CommsStockModel =>
  ({ pairs: [], nodes: [], occluders: [], ...over }) as never;

describe("the stock comms model's input", () => {
  it("is null before the Topic has said anything", () => {
    expect(stockCommsInput(undefined)).toBeNull();
  });

  it("keys each pair by its sorted ids and keeps an absent range absent", () => {
    const input = stockCommsInput(
      model({
        pairs: [
          {
            first: "ground:KSC",
            second: "vessel:a",
            relayRelayRange: 5_000,
            firstRelaySecondTransmitRange: null,
            secondRelayFirstTransmitRange: 100,
            signalMultiplier: 0.5,
          },
        ],
      }),
    );
    expect(input?.value.pairs[stockPairKey("vessel:a", "ground:KSC")]).toEqual({
      relayRelayRange: 5_000,
      firstRelaySecondTransmitRange: null,
      secondRelayFirstTransmitRange: 100,
      signalMultiplier: 0.5,
    });
  });

  it("carries each node's curves and offset, and a missing curve as null", () => {
    const input = stockCommsInput(
      model({
        nodes: [
          {
            id: "vessel:a",
            distanceOffset: 150,
            relayCurve: [{ time: 0, value: 0, inTangent: 0, outTangent: 1 }],
            transmitCurve: null,
          },
        ],
      }),
    );
    expect(input?.value.curves["vessel:a"]).toEqual({
      relay: [{ time: 0, value: 0, inTangent: 0, outTangent: 1 }],
      transmit: null,
    });
    expect(input?.value.distanceOffsets?.["vessel:a"]).toBe(150);
  });

  it("passes the occluders through", () => {
    const input = stockCommsInput(
      model({
        occluders: [{ bodyIndex: 1, radiusX: 5, radiusY: 5, radiusZ: 0 }],
      }),
    );
    expect(input?.value.occluders).toEqual([
      { bodyIndex: 1, radiusX: 5, radiusY: 5, radiusZ: 0 },
    ]);
  });
});

describe("the link order in the stock comms model's input", () => {
  const node = (id: string, linkOrder: unknown, freePlaces: unknown) => ({
    id,
    distanceOffset: 0,
    relayCurve: null,
    transmitCurve: null,
    linkOrder,
    freePlaces,
  });

  it("is each node's links by place, an empty place as null, with the time it was read at", () => {
    const input = stockCommsInput(
      model({
        linkOrderUt: 1234.5,
        nodes: [
          node("vessel:a", ["ground:KSC", "", "vessel:b"], [1]),
          node("ground:KSC", ["vessel:a"], []),
          node("vessel:b", ["vessel:a"], []),
        ],
      }),
    );
    expect(input?.value.linkOrder).toEqual({
      ut: 1234.5,
      nodes: {
        "vessel:a": { places: ["ground:KSC", null, "vessel:b"], free: [1] },
        "ground:KSC": { places: ["vessel:a"], free: [] },
        "vessel:b": { places: ["vessel:a"], free: [] },
      },
    });
  });

  it("is null where the time is not stated or any node's order is not", () => {
    const nodes = [node("vessel:a", [], []), node("ground:KSC", null, null)];
    expect(
      stockCommsInput(model({ linkOrderUt: 5, nodes }))?.value.linkOrder,
    ).toBeNull();
    expect(
      stockCommsInput(model({ nodes: [node("vessel:a", [], [])] }))?.value
        .linkOrder,
    ).toBeNull();
  });
});

describe("the stock comms model's input with the editor craft", () => {
  const curve = [
    { time: 0, value: 0, inTangent: 0, outTangent: 0 },
    { time: 1, value: 1, inTangent: 0, outTangent: 0 },
  ];
  const links = (over: Record<string, unknown> = {}) =>
    ({
      signalSpeed: null,
      nodes: [
        {
          id: "KSC",
          name: "KSC",
          reachMeters: 1,
          relayRelayRange: 5e6,
          craftRelayStationTransmitRange: null,
          stationRelayCraftTransmitRange: 2e6,
        },
      ],
      relayCurve: curve,
      transmitCurve: null,
      ...over,
    }) as never;
  const network = model({
    nodes: [
      {
        id: "ground:KSC",
        distanceOffset: 0,
        relayCurve: curve,
        transmitCurve: null,
      },
    ],
  });

  it("adds the craft's curves and a pair to each station by its id", () => {
    const value = stockEditorInput(network, links())?.value;
    expect(value?.curves[EDITOR_CRAFT_ID]).toEqual({
      relay: curve,
      transmit: null,
    });
    expect(value?.curves["ground:KSC"].relay).toEqual(curve);
    expect(value?.pairs[stockPairKey(EDITOR_CRAFT_ID, "ground:KSC")]).toEqual({
      relayRelayRange: 5e6,
      firstRelaySecondTransmitRange: null,
      secondRelayFirstTransmitRange: 2e6,
      signalMultiplier: 1,
    });
  });

  it("adds a pair to each other craft of the save the editor links give ranges for, by its own id, and none where they give no such craft", () => {
    const withCraft = stockEditorInput(
      network,
      links({
        craft: [
          {
            id: "vessel:a",
            name: "Relay",
            reachMeters: 4e6,
            relayRelayRange: 4e6,
            craftRelayStationTransmitRange: 3e6,
            stationRelayCraftTransmitRange: null,
          },
        ],
      }),
    )?.value;
    expect(withCraft?.pairs[stockPairKey(EDITOR_CRAFT_ID, "vessel:a")]).toEqual(
      {
        relayRelayRange: 4e6,
        firstRelaySecondTransmitRange: 3e6,
        secondRelayFirstTransmitRange: null,
        signalMultiplier: 1,
      },
    );
    const without = stockEditorInput(network, links())?.value;
    expect(Object.keys(without?.pairs ?? {})).toEqual([
      stockPairKey(EDITOR_CRAFT_ID, "ground:KSC"),
    ]);
  });

  it("is the network's alone where there are no editor links, and null where there is no network", () => {
    expect(
      stockEditorInput(network, undefined)?.value.curves[EDITOR_CRAFT_ID],
    ).toBeUndefined();
    expect(stockEditorInput(undefined, links())).toBeNull();
  });
});

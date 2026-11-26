import type { CommsEnd, CommsFrames } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import {
  evaluateCurve,
  type StockCommsModelData,
  type StockCurveKey,
  type StockNodeCurves,
  type StockPairFacts,
  stockCommsModel,
  stockPairKey,
} from "./stockCommsModel";

const KERBIN_CENTRE: readonly [number, number, number] = [0, 0, 0];
const frames: CommsFrames = {
  bodyPosition: () => KERBIN_CENTRE,
  bodyOrientation: () => undefined,
  bodyRadius: () => undefined,
};

const end = (
  id: string,
  position: readonly [number, number, number],
): CommsEnd => ({ id, position, isGroundStation: false });

const facts = (over: Partial<StockPairFacts> = {}): StockPairFacts => ({
  relayRelayRange: 1_000_000,
  firstRelaySecondTransmitRange: 500_000,
  secondRelayFirstTransmitRange: 500_000,
  signalMultiplier: 1,
  ...over,
});

/* Zero tangents at both ends make the Hermite curve the smooth step. */
const SMOOTH: readonly StockCurveKey[] = [
  { time: 0, value: 0, inTangent: 0, outTangent: 0 },
  { time: 1, value: 1, inTangent: 0, outTangent: 0 },
];
const smooth: StockNodeCurves = { relay: SMOOTH, transmit: SMOOTH };

const OCCLUDER = {
  bodyIndex: 1,
  radiusX: 600_000,
  radiusY: 600_000,
  radiusZ: 600_000,
};

const modelOf = (
  pair: StockPairFacts,
  more: Partial<StockCommsModelData> = {},
) =>
  stockCommsModel.configure({
    pairs: { [stockPairKey("vessel:a", "vessel:b")]: pair },
    curves: { "vessel:a": smooth, "vessel:b": smooth },
    occluders: [],
    ...more,
  });

const linkAt = (
  model: ReturnType<typeof modelOf>,
  a: readonly [number, number, number],
  b: readonly [number, number, number],
) => model.linkAt(end("vessel:a", a), end("vessel:b", b), 0, frames);

describe("the stock comms model: range", () => {
  it("is full at no separation and nothing at the edge of range", () => {
    const model = modelOf(facts());
    expect(linkAt(model, [2e6, 0, 0], [2e6, 0, 0]).strength).toBe(1);
    const edge = linkAt(model, [2e6, 0, 0], [3e6, 0, 0]);
    expect(edge.strength).toBe(0);
    expect(edge.connected).toBe(false);
    expect(edge.reason).toBe("range");
    expect(edge.known).toBe(true);
  });

  it("answers the same either way round and carries no rate, route cost or tech level", () => {
    const model = modelOf(facts());
    const a = model.linkAt(
      end("vessel:a", [2e6, 0, 0]),
      end("vessel:b", [2.4e6, 0, 0]),
      0,
      frames,
    );
    const b = model.linkAt(
      end("vessel:b", [2.4e6, 0, 0]),
      end("vessel:a", [2e6, 0, 0]),
      0,
      frames,
    );
    expect(a).toEqual(b);
    expect(a.connected).toBe(true);
    expect(a.strength).toBeGreaterThan(0);
    expect(a.strength).toBeLessThan(1);
    expect(a.rateBitsPerSecond).toBeNull();
    expect(a.routeCost).toBeNull();
    expect(a.receiverTechLevel).toBeNull();
  });

  it("scales by the signal multiplier", () => {
    const full = linkAt(modelOf(facts()), [2e6, 0, 0], [2.4e6, 0, 0]);
    const half = linkAt(
      modelOf(facts({ signalMultiplier: 0.5 })),
      [2e6, 0, 0],
      [2.4e6, 0, 0],
    );
    expect(half.strength).toBeCloseTo((full.strength ?? 0) / 2, 12);
  });

  it("adds the nodes' distance offsets to the separation", () => {
    const plain = linkAt(modelOf(facts()), [2e6, 0, 0], [2.4e6, 0, 0]);
    const offset = linkAt(
      modelOf(facts(), { distanceOffsets: { "vessel:a": 100_000 } }),
      [2e6, 0, 0],
      [2.4e6, 0, 0],
    );
    const direct = linkAt(modelOf(facts()), [2e6, 0, 0], [2.5e6, 0, 0]);
    expect(offset.strength).toBe(direct.strength);
    expect(offset.strength).toBeLessThan(plain.strength ?? 0);
  });

  describe("where the craft's direct antenna outreaches its relay antenna", () => {
    /* The second node is the craft: its transmit antenna reaches the first node's relay antenna at 2,000 km, the two relay antennas each other at 500 km. */
    const model = modelOf(
      facts({
        relayRelayRange: 500_000,
        firstRelaySecondTransmitRange: 2_000_000,
        secondRelayFirstTransmitRange: null,
      }),
    );
    const ask = (separation: number, starts: "first" | "second" | "neither") =>
      model.linkAt(
        { ...end("vessel:a", [2e6, 0, 0]), isRouteStart: starts === "first" },
        {
          ...end("vessel:b", [2e6 + separation, 0, 0]),
          isRouteStart: starts === "second",
        },
        0,
        frames,
      );

    it("carries by the craft's direct antenna where the craft starts the route", () => {
      const near = ask(400_000, "second");
      expect(near.strength).toBeCloseTo(0.8 * 0.8 * (3 - 2 * 0.8), 12);
      const far = ask(1_000_000, "second");
      expect(far.connected).toBe(true);
      expect(far.strength).toBeCloseTo(0.5 * 0.5 * (3 - 2 * 0.5), 12);
    });

    it("carries by the relay pairing alone where both ends pass the route on", () => {
      expect(ask(400_000, "neither").strength).toBeCloseTo(
        0.2 * 0.2 * (3 - 2 * 0.2),
        12,
      );
      const far = ask(1_000_000, "neither");
      expect(far.connected).toBe(true);
      expect(far.strength).toBe(0);
    });

    it("carries by the relay pairing where the other end starts the route, whose own antenna cannot reach the craft's relay", () => {
      expect(ask(400_000, "first").strength).toBeCloseTo(
        0.2 * 0.2 * (3 - 2 * 0.2),
        12,
      );
    });

    it("answers the same whichever end is asked from", () => {
      const forward = ask(400_000, "second");
      const back = model.linkAt(
        { ...end("vessel:b", [2.4e6, 0, 0]), isRouteStart: true },
        end("vessel:a", [2e6, 0, 0]),
        0,
        frames,
      );
      expect(back.strength).toBe(forward.strength);
    });

    it("does not link beyond every pairing's range", () => {
      expect(ask(2_500_000, "second").connected).toBe(false);
    });
  });

  it("does not know a pair it was given no facts for", () => {
    const answer = stockCommsModel
      .configure({ pairs: {}, curves: {}, occluders: [] })
      .linkAt(
        end("vessel:a", [2e6, 0, 0]),
        end("vessel:b", [2.1e6, 0, 0]),
        0,
        frames,
      );
    expect(answer.known).toBe(false);
    expect(answer.strength).toBeNull();
  });

  it("states that the game searches for the route in link order", () => {
    expect(
      stockCommsModel.configure({ pairs: {}, curves: {}, occluders: [] })
        .routeSearch,
    ).toBe("linkOrder");
  });

  it("hands on the link order its data states, and null where the data states none", () => {
    const linkOrder = { ut: 5, nodes: {} };
    const data = { pairs: {}, curves: {}, occluders: [] };
    expect(stockCommsModel.configure({ ...data, linkOrder }).linkOrder).toBe(
      linkOrder,
    );
    expect(stockCommsModel.configure(data).linkOrder).toBeNull();
  });
});

describe("the stock comms model: line of sight", () => {
  const model = modelOf(facts({ relayRelayRange: 5_000_000 }), {
    occluders: [OCCLUDER],
  });

  it("does not link two ends with the body between them", () => {
    const answer = linkAt(model, [-1_000_000, 0, 0], [1_000_000, 0, 0]);
    expect(answer.known).toBe(true);
    expect(answer.connected).toBe(false);
    expect(answer.strength).toBe(0);
    expect(answer.reason).toBe("blocked");
  });

  it("links two ends on the same side of the body", () => {
    const answer = linkAt(model, [1_000_000, 0, 0], [1_000_000, 500_000, 0]);
    expect(answer.connected).toBe(true);
  });

  it("clears the body's edge and is blocked just inside it", () => {
    const passing = (offset: number) =>
      linkAt(model, [-1_000_000, offset, 0], [1_000_000, offset, 0]);
    expect(passing(600_001).connected).toBe(true);
    expect(passing(599_999).connected).toBe(false);
  });

  it("lets an end inside the occluder see outward and blocks it looking inward", () => {
    const outward = linkAt(model, [0, 0, 590_000], [0, 0, 1_500_000]);
    expect(outward.connected).toBe(true);
    const inward = linkAt(model, [0, 0, 590_000], [0, 0, -1_500_000]);
    expect(inward.known).toBe(true);
    expect(inward.connected).toBe(false);
  });

  it("is not known past an occluder that is not a sphere", () => {
    const flat = modelOf(facts({ relayRelayRange: 5_000_000 }), {
      occluders: [{ ...OCCLUDER, radiusZ: 590_000 }],
    });
    expect(linkAt(flat, [-1_000_000, 0, 0], [1_000_000, 0, 0]).known).toBe(
      false,
    );
  });

  it("ignores an occluder with a zero semi-axis", () => {
    const none = modelOf(facts({ relayRelayRange: 5_000_000 }), {
      occluders: [{ ...OCCLUDER, radiusX: 0 }],
    });
    expect(linkAt(none, [-1_000_000, 0, 0], [1_000_000, 0, 0]).connected).toBe(
      true,
    );
  });
});

describe("the stock comms model: range curves", () => {
  const linear: readonly StockCurveKey[] = [
    { time: 0, value: 0, inTangent: 1, outTangent: 1 },
    { time: 1, value: 1, inTangent: 1, outTangent: 1 },
  ];

  it("works the strength from each antenna's own curve", () => {
    const custom = modelOf(facts(), {
      curves: {
        "vessel:a": { relay: linear, transmit: linear },
        "vessel:b": { relay: linear, transmit: linear },
      },
    });
    // 400 000 m of a 1 000 000 m range: normalized range 0.6, so a linear curve gives 0.6.
    const answer = linkAt(custom, [2e6, 0, 0], [2.4e6, 0, 0]);
    expect(answer.strength).toBeCloseTo(0.6, 12);
    const stock = linkAt(modelOf(facts()), [2e6, 0, 0], [2.4e6, 0, 0]);
    expect(stock.strength).toBeCloseTo(0.6 * 0.6 * (3 - 2 * 0.6), 12);
  });

  it("takes the geometric mean of the two ends' curves", () => {
    const none: readonly StockCurveKey[] = [
      { time: 0, value: 0, inTangent: 0, outTangent: 0 },
      { time: 1, value: 0.25, inTangent: 0, outTangent: 0 },
    ];
    const mixed = modelOf(facts(), {
      curves: {
        "vessel:a": { relay: linear, transmit: linear },
        "vessel:b": { relay: none, transmit: none },
      },
    });
    const answer = linkAt(mixed, [2e6, 0, 0], [2e6, 0, 0]);
    // Normalized range 1: sqrt(1 * 0.25).
    expect(answer.strength).toBeCloseTo(0.5, 12);
  });

  it("does not know a pair in range whose curve was not captured", () => {
    const bare = modelOf(facts(), {
      curves: { "vessel:a": smooth },
    });
    const answer = linkAt(bare, [2e6, 0, 0], [2.4e6, 0, 0]);
    expect(answer.known).toBe(false);
    expect(answer.strength).toBeNull();
  });

  it("does not need a curve for a pair out of range", () => {
    const bare = modelOf(facts(), { curves: {} });
    const answer = linkAt(bare, [2e6, 0, 0], [5e6, 0, 0]);
    expect(answer.known).toBe(true);
    expect(answer.connected).toBe(false);
  });
});

describe("evaluating a range curve", () => {
  const keys: readonly StockCurveKey[] = [
    { time: 0, value: 2, inTangent: 0, outTangent: 4 },
    { time: 0.5, value: 4, inTangent: 0, outTangent: 0 },
    { time: 1, value: 8, inTangent: 0, outTangent: 0 },
  ];

  it("is 0 for no keys, and the end values outside the keys", () => {
    expect(evaluateCurve([], 0.5)).toBe(0);
    expect(evaluateCurve(keys, -3)).toBe(2);
    expect(evaluateCurve(keys, 9)).toBe(8);
  });

  it("returns a key's own value at its time", () => {
    expect(evaluateCurve(keys, 0.5)).toBe(4);
    expect(evaluateCurve(keys, 0)).toBe(2);
    expect(evaluateCurve(keys, 1)).toBe(8);
  });

  it("interpolates by Hermite between keys", () => {
    /*
     * Segment 0 to 0.5 with v0=2, m0=4*0.5=2, v1=4, m1=0, at t=0.5 of the segment:
     * h00=0.5, h10=0.125, h01=-0.125 and h11=0.5, so 0.5*2 + 0.125*2 + 0 + 0.5*4 = 3.25.
     */
    expect(evaluateCurve(keys, 0.25)).toBeCloseTo(3.25, 12);
  });
});

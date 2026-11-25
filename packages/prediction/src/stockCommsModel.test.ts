import type { CommsEnd, CommsFrames } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockCommsModel, stockPairKey } from "./stockCommsModel";

const frames = {} as CommsFrames;
const end = (id: string, x: number): CommsEnd => ({
  id,
  position: [x, 0, 0],
  isGroundStation: false,
});
const model = stockCommsModel.configure({
  ranges: { [stockPairKey("vessel:a", "ground:g")]: 1_000_000 },
});

describe("the stock comms model", () => {
  it("is full at no separation and falls to nothing at the edge of range", () => {
    expect(
      model.linkAt(end("vessel:a", 0), end("ground:g", 0), 0, frames).strength,
    ).toBe(1);
    const edge = model.linkAt(
      end("vessel:a", 0),
      end("ground:g", 1_000_000),
      0,
      frames,
    );
    expect(edge.strength).toBe(0);
    expect(edge.connected).toBe(false);
    expect(edge.known).toBe(true);
  });

  it("answers the same either way round and carries no rate or route cost", () => {
    const a = model.linkAt(
      end("vessel:a", 0),
      end("ground:g", 400_000),
      0,
      frames,
    );
    const b = model.linkAt(
      end("ground:g", 400_000),
      end("vessel:a", 0),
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

  it("does not know a pair whose range was not captured", () => {
    const answer = model.linkAt(
      end("vessel:a", 0),
      end("vessel:b", 10),
      0,
      frames,
    );
    expect(answer.known).toBe(false);
    expect(answer.strength).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { buildMissionRecord } from "./buildMissionRecord";

function frame(validAt: number, deliveredAt: number): string {
  return JSON.stringify({
    type: "stream-data",
    topic: "vessel.flight",
    payload: {},
    meta: { validAt, deliveredAt },
  });
}

describe("buildMissionRecord", () => {
  it("keeps when the samples were valid apart from when their frames arrived", () => {
    // Recorded across a four second delay: what arrives at 100 was true at 96.
    const record = buildMissionRecord({
      vesselName: "Kerbal X",
      launchedAt: 1,
      fixture: { frames: [frame(96, 100), frame(126, 130), frame(156, 160)] },
    });

    expect(record?.meta).toMatchObject({
      firstFrameUt: 100,
      lastFrameUt: 160,
      firstValidUt: 96,
      lastValidUt: 156,
    });
  });

  it("leaves the state a recording began from out of the flight's span", () => {
    const carried = JSON.stringify({
      type: "stream-data",
      topic: "trackingStation.bodies",
      carried: true,
      payload: {},
      meta: { validAt: 5, deliveredAt: 5 },
    });
    const record = buildMissionRecord({
      vesselName: "Kerbal X",
      launchedAt: 1,
      fixture: { frames: [carried, frame(96, 100), frame(156, 160)] },
    });

    expect(record?.meta).toMatchObject({
      firstFrameUt: 100,
      lastFrameUt: 160,
      firstValidUt: 96,
      lastValidUt: 156,
    });
  });

  it("states no valid-time span for frames that carry none", () => {
    const record = buildMissionRecord({
      vesselName: "Kerbal X",
      launchedAt: 1,
      fixture: {
        frames: [JSON.stringify({ meta: { deliveredAt: 100 } })],
      },
    });

    expect(record?.meta.firstFrameUt).toBe(100);
    expect(record?.meta).not.toHaveProperty("firstValidUt");
    expect(record?.meta).not.toHaveProperty("lastValidUt");
  });

  it("takes the span a recorder counted, and reads no frame to find it", () => {
    const record = buildMissionRecord({
      vesselName: "Kerbal X",
      launchedAt: 1,
      fixture: {
        // Reading either frame would throw.
        frames: ["not JSON", "nor this"],
        span: {
          arrived: 2,
          firstDeliveredAt: 100,
          lastDeliveredAt: 160,
          firstValidAt: 96,
          lastValidAt: 156,
        },
      },
    });

    expect(record?.meta).toMatchObject({
      firstFrameUt: 100,
      lastFrameUt: 160,
      firstValidUt: 96,
      lastValidUt: 156,
      frameCount: 2,
    });
  });

  it("records nothing where the recorder counted no frame arriving", () => {
    expect(
      buildMissionRecord({
        vesselName: "Kerbal X",
        launchedAt: 1,
        fixture: { frames: [frame(5, 5)], span: { arrived: 0 } },
      }),
    ).toBeNull();
  });
});

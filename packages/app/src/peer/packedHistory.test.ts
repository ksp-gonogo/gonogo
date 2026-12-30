import {
  isValue,
  parseServerMessage,
  type StreamData,
} from "@ksp-gonogo/sitrep-sdk";
import { type Packable, pack, unpack } from "peerjs-js-binarypack";
import { afterEach, describe, expect, it, vi } from "vitest";
import { packHistory, unpackHistory } from "./packedHistory";

const frame = (
  n: number,
  extra: Record<string, unknown> = {},
): StreamData<unknown> =>
  ({
    type: "stream-data",
    topic: "vessel.flight",
    payload: {
      altitude: { value: n * 1.5, unit: "m" },
      speed: n / 3,
      name: "Mün lander",
      ...extra,
    },
    meta: { validAt: n, deliveredAt: n, quality: 1 },
  }) as StreamData<unknown>;

/** `value` as a station holds it once the link's own packer has carried it. */
const linked = (value: object) =>
  unpack(pack(value as Packable) as ArrayBuffer);

const overTheLink = (message: object) =>
  unpack(pack(message as Packable) as ArrayBuffer) as {
    json: ArrayBuffer;
    gzipped?: true;
    wide?: true;
  };

/** The frames packed, which fails the test for frames that are sent as they are. */
async function packed(frames: StreamData<unknown>[]) {
  const answer = await packHistory(frames);
  if (!answer) throw new Error("the frames were not packed");
  return answer;
}

/* A frame as the hosting screen's client holds it: read off the game's own text, its quantities in their units. */
const liveFrame = (n: number) =>
  parseServerMessage(
    JSON.stringify({
      type: "stream-data",
      topic: "vessel.flight",
      payload: {
        altitudeAsl: 71_000.5 + n,
        verticalSpeed: -12.25,
        surfaceSpeed: 2200,
        latitude: -0.0972,
        situation: "ORBITING",
      },
      meta: { validAt: 1000 + n, deliveredAt: 1000 + n, quality: 1 },
    }),
  ) as StreamData<unknown>;

describe("packHistory", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("gives back the frames it was given, across the link's own packer", async () => {
    const frames = Array.from({ length: 6000 }, (_, n) => frame(n));
    const answer = await packed(frames);
    expect(answer.gzipped).toBe(true);
    expect(answer.wide).toBeUndefined();
    expect(await unpackHistory(overTheLink(answer))).toEqual(frames);
  });

  it("carries numbers JSON cannot write", async () => {
    const frames = [
      frame(1, { mass: 5.2915158e22, twr: Number.POSITIVE_INFINITY }),
    ];
    const answer = await packed(frames);
    expect(answer.wide).toBe(true);
    expect(await unpackHistory(overTheLink(answer))).toEqual(frames);
    expect(frames[0].payload).toMatchObject({ mass: 5.2915158e22 });
  });

  it("sends plain text from a browser that cannot gzip", async () => {
    vi.stubGlobal("CompressionStream", undefined);
    const frames = [frame(1), frame(2)];
    const answer = await packed(frames);
    expect(answer.gzipped).toBeUndefined();
    expect(await unpackHistory(overTheLink(answer))).toEqual(frames);
  });

  it("answers an empty range with no frames", async () => {
    expect(await unpackHistory(overTheLink(await packed([])))).toEqual([]);
  });

  it("gives a station the frames of the hosting screen's client as the link's packer gave them", async () => {
    const frames = [liveFrame(0), liveFrame(1)];
    const quantities = Object.values(Object(frames[0].payload)).filter(isValue);
    expect(quantities.length).toBeGreaterThan(2);
    /* What a station was given before: each value written by the link's packer. */
    const before = linked(frames);

    expect(await unpackHistory(overTheLink(await packed(frames)))).toEqual(
      before,
    );
  });

  it("packs nothing for frames that hold bytes, which JSON text cannot carry", async () => {
    const map = frame(1, { segments: [new Uint8Array([1, 2, 3])] });
    expect(await packHistory([frame(0), map])).toBeUndefined();
  });

  it("refuses bytes that are not a list of frames", async () => {
    const json = new TextEncoder().encode('{"frames":[]}');
    await expect(unpackHistory({ json })).rejects.toThrow(/no list of frames/);
  });
});

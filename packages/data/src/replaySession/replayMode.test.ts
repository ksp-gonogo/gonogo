import type { PredictionSnapshot } from "@ksp-gonogo/core";
import { describe, expect, it } from "vitest";
import { replayOutput } from "./replayMode";

const frame = (topic: string, validAt: number, carried?: boolean): string =>
  JSON.stringify({
    type: "stream-data",
    topic,
    ...(carried ? { carried } : {}),
    payload: {},
    meta: { validAt, deliveredAt: validAt },
  });

describe("a recording as what the replay mode shows", () => {
  it("runs its timeline over the flight, not back to the state the recording began from", () => {
    const frames = [
      frame("trackingStation.bodies", 10, true),
      frame("vessel.flight", 500),
      frame("vessel.flight", 560),
    ];
    const output = replayOutput(frames);
    expect([output.startUt, output.endUt]).toEqual([500, 560]);
    // Every frame is still handed on, the carried one included: it is what the first moment shows.
    expect(output.frames).toEqual(frames);
  });

  it("has nothing to show for a recording that holds only the state it began from", () => {
    const output = replayOutput([frame("trackingStation.bodies", 10, true)]);
    expect(output.noTimeline).toBe("Nothing recorded");
  });
});

const flight = (validAt: number, altitude: number): string =>
  JSON.stringify({
    type: "stream-data",
    topic: "vessel.flight",
    payload: { altitudeAsl: altitude },
    meta: { validAt, deliveredAt: validAt },
  });

const identity = (validAt: number, launchUt: number): string =>
  JSON.stringify({
    type: "stream-data",
    topic: "vessel.identity",
    payload: { launchUt },
    meta: { validAt, deliveredAt: validAt },
  });

const prediction: PredictionSnapshot = {
  craftName: "Test",
  takenAt: 0,
  marks: [],
  runs: [
    {
      weight: 0.5,
      landed: true,
      track: [
        { t: 0, latitude: -0.1, longitude: -74.5, altitude: 70 },
        { t: 30, latitude: -0.1, longitude: -74.4, altitude: 4000 },
      ],
    },
    { weight: 0.5, landed: false, track: [] },
  ],
};

describe("a recorded launch beside its prediction", () => {
  it("sets the predicted runs on the recording's own clock, from its lift-off", () => {
    const output = replayOutput(
      [identity(1000, 1000), flight(1000, 75), flight(1060, 9000)],
      prediction,
    );
    expect(output.runs).toHaveLength(2);
    expect(output.runs?.[0]?.weight).toBe(0.5);
    expect(output.runs?.[0]?.landed).toBe(true);
    expect(output.runs?.[0]?.samples.map((x) => x.validAt)).toEqual([
      1000, 1030,
    ]);
    expect(output.runs?.[0]?.samples[1]?.payload).toEqual({
      latitude: -0.1,
      longitude: -74.4,
      altitudeAsl: 4000,
    });
  });

  it("counts from the recording's first moment when it states no earlier launch", () => {
    const output = replayOutput(
      [flight(2000, 75), flight(2060, 9000)],
      prediction,
    );
    expect(output.runs?.[0]?.samples.map((x) => x.validAt)).toEqual([
      2000, 2030,
    ]);
  });

  it("draws no prediction for a flight that began in orbit", () => {
    const output = replayOutput(
      [flight(1000, 150_000), flight(1060, 150_000)],
      prediction,
    );
    expect(output.runs).toBeUndefined();
  });

  it("draws none for a launch that had no prediction", () => {
    const output = replayOutput([flight(1000, 75), flight(1060, 9000)], null);
    expect(output.runs).toBeUndefined();
  });
});

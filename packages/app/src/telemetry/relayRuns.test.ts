import type { Meta, StreamData } from "@ksp-gonogo/sitrep-sdk";
import { Quality, Staleness } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { REPLAY_RUN_BYTES, RelayRuns } from "./relayRuns";

function frame(
  topic: string,
  payload: unknown,
  meta: Partial<Meta> = {},
): StreamData<unknown> {
  return {
    type: "stream-data",
    topic,
    payload,
    meta: {
      source: "test",
      validAt: 0,
      seq: 0,
      deliveredAt: 0,
      vantage: "test",
      quality: Quality.OnRails,
      active: false,
      staleness: Staleness.Fresh,
      timelineEpoch: 0,
      ...meta,
    },
  };
}

const heldBytes = (runs: RelayRuns, topic: string) =>
  runs
    .frames(topic)
    .reduce((sum, held) => sum + JSON.stringify(held.payload).length, 0);

describe("the runs the relay holds for late subscribers", () => {
  it("holds no more of a Topic of large frames than a replay sends, however long the stream runs", () => {
    const runs = new RelayRuns();
    const grid = "g".repeat(600_000);
    const sizes: number[] = [];
    for (let validAt = 1; validAt <= 400; validAt++) {
      runs.hold(frame("terrain.grid.Kerbin", { grid }, { validAt }), 60);
      sizes.push(heldBytes(runs, "terrain.grid.Kerbin"));
    }

    const newest = JSON.stringify({ grid }).length;
    expect(Math.max(...sizes)).toBeLessThanOrEqual(REPLAY_RUN_BYTES + newest);
    expect(sizes.at(-1)).toBe(sizes[10]);
    expect(runs.frames("terrain.grid.Kerbin")).toEqual(
      runs.replay("terrain.grid.Kerbin", 0),
    );
    expect(runs.frames("terrain.grid.Kerbin").at(-1)?.meta.validAt).toBe(400);
  });

  it("holds the newest frame of a Topic whose every frame is past the bound", () => {
    const runs = new RelayRuns();
    for (let validAt = 1; validAt <= 5; validAt++) {
      runs.hold(
        frame(
          "bodies.map",
          { map: "m".repeat(2 * REPLAY_RUN_BYTES) },
          { validAt },
        ),
        60,
      );
    }

    expect(runs.frames("bodies.map").map((held) => held.meta.validAt)).toEqual([
      5,
    ]);
  });

  it("holds the count its caller gives of a Topic of small frames", () => {
    const runs = new RelayRuns();
    for (let validAt = 1; validAt <= 1000; validAt++) {
      runs.hold(frame("vessel.flight", { altitude: validAt }, { validAt }), 60);
    }

    expect(runs.frames("vessel.flight")).toHaveLength(60);
    expect(runs.replay("vessel.flight", 0)).toHaveLength(60);
  });

  it("empties a run when a frame of a newer timeline epoch arrives, and measures the new run from nothing", () => {
    const runs = new RelayRuns();
    const grid = "g".repeat(400_000);
    for (let validAt = 1; validAt <= 3; validAt++) {
      runs.hold(frame("terrain.grid.Mun", { grid }, { validAt }), 60);
    }
    for (let validAt = 1; validAt <= 3; validAt++) {
      runs.hold(
        frame("terrain.grid.Mun", { grid }, { validAt, timelineEpoch: 1 }),
        60,
      );
    }

    expect(
      runs
        .frames("terrain.grid.Mun")
        .map((held) => [held.meta.timelineEpoch, held.meta.validAt]),
    ).toEqual([
      [1, 1],
      [1, 2],
      [1, 3],
    ]);
  });
});

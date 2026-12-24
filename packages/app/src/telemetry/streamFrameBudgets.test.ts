import { PerfBudget } from "@ksp-gonogo/core";
import type { StreamFrameInfo } from "@ksp-gonogo/sitrep-client";
import { type ServerMessage, Staleness } from "@ksp-gonogo/sitrep-sdk";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import {
  isReplayedMessage,
  recordStreamFrame,
  SITREP_REPLAY_BUDGET,
  SITREP_STREAM_BUDGET,
} from "./streamFrameBudgets";

/* Frames per Topic the mod measured: a craft already being read, and the first view of a craft nobody was reading. */
const LATE_SUBSCRIBER_PER_TOPIC = 52;
const FIRST_VIEW_PER_TOPIC = 300;
/* The 17 Topics in VesselViewProvider.LaneTopics, the comms link, power, two robotics and five science Topics. */
const LANE_TOPICS = 26;

const NOW = 1_000_000;

function replay(frames: number): void {
  for (let i = 0; i < frames; i++) {
    const info: StreamFrameInfo = {
      topic: `craft.lane.${i % LANE_TOPICS}`,
      byteLength: 200,
      replayed: true,
    };
    recordStreamFrame(info, NOW);
  }
}

afterEach(() => {
  SITREP_STREAM_BUDGET.reset();
  SITREP_REPLAY_BUDGET.reset();
});

describe("stream frame budgets", () => {
  it("a late subscriber's replay trips neither budget, and none of it counts as live", () => {
    replay(LANE_TOPICS * LATE_SUBSCRIBER_PER_TOPIC);

    expect(SITREP_STREAM_BUDGET.windowTotal(NOW)).toBe(0);
    expect(SITREP_STREAM_BUDGET.getExceedanceCount()).toBe(0);
    expect(SITREP_REPLAY_BUDGET.getExceedanceCount()).toBe(0);
  });

  it("the first view of a background craft stays off the live budget and under the replay budget", () => {
    replay(LANE_TOPICS * FIRST_VIEW_PER_TOPIC);

    expect(SITREP_STREAM_BUDGET.windowTotal(NOW)).toBe(0);
    expect(SITREP_STREAM_BUDGET.getExceedanceCount()).toBe(0);
    expect(SITREP_REPLAY_BUDGET.windowTotal(NOW)).toBe(7800);
    expect(SITREP_REPLAY_BUDGET.getExceedanceCount()).toBe(0);
  });

  it("a replay sent over and over inside one second trips the replay budget and not the live one", () => {
    for (let pass = 0; pass < 4; pass++) {
      replay(LANE_TOPICS * FIRST_VIEW_PER_TOPIC);
    }

    expect(SITREP_REPLAY_BUDGET.getExceedanceCount()).toBeGreaterThan(0);
    expect(SITREP_STREAM_BUDGET.getExceedanceCount()).toBe(0);
    SITREP_REPLAY_BUDGET.reset();
  });

  it("a live burst still trips the live budget and leaves the replay budget alone", () => {
    for (let i = 0; i < 751; i++) {
      recordStreamFrame(
        { topic: "vessel.orbit", byteLength: 200, replayed: false },
        NOW,
      );
    }

    expect(SITREP_STREAM_BUDGET.getExceedanceCount()).toBeGreaterThan(0);
    expect(SITREP_REPLAY_BUDGET.windowTotal(NOW)).toBe(0);
    SITREP_STREAM_BUDGET.reset();
  });

  it("registers both budgets at module scope", () => {
    const names = PerfBudget.getAll().map((b) => b.name);
    expect(names).toContain("Telemetry stream frames/sec");
    expect(names).toContain("Telemetry replayed frames/sec");
  });
});

describe("isReplayedMessage", () => {
  const frame = (staleness: Staleness): ServerMessage => ({
    type: "stream-data",
    topic: "vessel.flight",
    payload: {},
    meta: makeMeta({ validAt: 1, deliveredAt: 2, staleness }),
  });

  it("is true for a recorded frame only", () => {
    expect(isReplayedMessage(frame(Staleness.Recorded))).toBe(true);
    expect(isReplayedMessage(frame(Staleness.Fresh))).toBe(false);
  });
});

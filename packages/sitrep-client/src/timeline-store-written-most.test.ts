import { describe, expect, it } from "vitest";
import { makeMeta } from "./stub-transport";
import type { TimelinePoint } from "./timeline";
import { TIMELINE_STORE_WRITTEN_MOST, TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

const LARGE_TOPICS = 40;
const SMALL_TOPICS = 20;
const ROUNDS = 2000;
/* One string shared by every large sample, so the run holds one copy of it however many points refer to it. */
const LARGE = "x".repeat(8000);
const SMALL = "y".repeat(400);

function point(validAt: number, text: string): TimelinePoint<{ text: string }> {
  return {
    validAt,
    payload: { text },
    meta: makeMeta({ validAt, deliveredAt: validAt }),
    epoch: 0,
  };
}

function replay(): { store: TimelineStore; most: number } {
  const store = new TimelineStore(
    new ViewClock({ delaySeconds: () => 0, warpRate: () => 1 }),
  );
  let most = 0;
  for (let round = 0; round < ROUNDS; round++) {
    for (let i = 0; i < LARGE_TOPICS; i++) {
      store.ingest(`large.${i}`, point(round, LARGE));
    }
    for (let i = 0; i < SMALL_TOPICS; i++) {
      store.ingest(`small.${i}`, point(round, SMALL));
    }
    most = Math.max(most, store.heldWritten());
  }
  return { store, most };
}

describe("TimelineStore total size", () => {
  it("holds a long stream across many Topics at its size bound", () => {
    const { store, most } = replay();

    expect(most).toBeLessThanOrEqual(TIMELINE_STORE_WRITTEN_MOST);
    expect(store.heldWritten()).toBeLessThanOrEqual(
      TIMELINE_STORE_WRITTEN_MOST,
    );
    expect(store.heldWritten()).toBeGreaterThan(
      TIMELINE_STORE_WRITTEN_MOST * 0.9,
    );
  });

  it("drops points from the largest Topics and none from the rest", () => {
    const { store } = replay();
    const alone = new TimelineStore(
      new ViewClock({ delaySeconds: () => 0, warpRate: () => 1 }),
    );
    for (let round = 0; round < ROUNDS; round++) {
      alone.ingest("large.0", point(round, LARGE));
      alone.ingest("small.0", point(round, SMALL));
    }
    const largeAlone = alone.getTimeline("large.0");
    const smallAlone = alone.getTimeline("small.0");

    for (let i = 0; i < SMALL_TOPICS; i++) {
      const small = store.getTimeline(`small.${i}`);
      expect(small.size).toBe(smallAlone.size);
      expect(small.droppedThroughUt).toBe(smallAlone.droppedThroughUt);
    }
    const sizes: number[] = [];
    for (let i = 0; i < LARGE_TOPICS; i++) {
      const large = store.getTimeline(`large.${i}`);
      sizes.push(large.written);
      expect(large.size).toBeLessThan(largeAlone.size);
      expect(large.written).toBeGreaterThan(smallAlone.written);
      expect(large.latest()?.validAt).toBe(ROUNDS - 1);
    }
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThan(
      TIMELINE_STORE_WRITTEN_MOST / 16,
    );
  });

  it("keeps the newest point of every Topic when those alone are past the bound", () => {
    const store = new TimelineStore(
      new ViewClock({ delaySeconds: () => 0, warpRate: () => 1 }),
    );
    const huge = "z".repeat(5_000_000);
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 40; i++) {
        store.ingest(`huge.${i}`, point(round, huge));
      }
    }

    for (let i = 0; i < 40; i++) {
      const timeline = store.getTimeline(`huge.${i}`);
      expect(timeline.size).toBe(1);
      expect(timeline.latest()?.validAt).toBe(2);
    }
  });
});

import { describe, expect, it, vi } from "vitest";
import { TelemetryClient } from "./client";
import { makeMeta, StubTransport } from "./stub-transport";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

function timelineCount(store: TimelineStore): number {
  // biome-ignore lint/complexity/useLiteralKeys: counts the store's private map
  return (store["timelines"] as Map<string, unknown>).size;
}

describe("idle timelines", () => {
  function setup() {
    const clock = new ViewClock({ delaySeconds: () => 0, warpRate: () => 1 });
    const store = new TimelineStore(clock);
    const client = new TelemetryClient(new StubTransport());
    client.attachStore(store);
    return { store, client };
  }

  function feed(store: TimelineStore, topic: string, validAt: number) {
    store.ingest(topic, {
      validAt,
      payload: 1,
      meta: makeMeta({ validAt, deliveredAt: validAt }),
      epoch: 0,
    });
  }

  it("drops the timelines of per-subject Topics once nothing subscribes to them", () => {
    vi.useFakeTimers();
    try {
      const { store, client } = setup();
      const before = timelineCount(store);
      const topics = Array.from(
        { length: 40 },
        (_, i) => `vessel.partActions.${i}`,
      );
      const releases = topics.map((t) => client.subscribe(t, () => {}));
      for (const t of topics) feed(store, t, 1);
      expect(timelineCount(store)).toBe(before + 40);
      const revision = store.dataRevision();

      for (const release of releases) release();
      vi.advanceTimersByTime(30_000);
      expect(timelineCount(store)).toBe(before + 40);

      vi.advanceTimersByTime(31_000);
      expect(timelineCount(store)).toBe(before);
      expect(store.dataRevision()).toBeGreaterThanOrEqual(revision);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the history of a Topic that is subscribed again within the grace", () => {
    vi.useFakeTimers();
    try {
      const { store, client } = setup();
      const release = client.subscribe("body.coverage.Kerbin.biome", () => {});
      feed(store, "body.coverage.Kerbin.biome", 1);
      release();
      vi.advanceTimersByTime(20_000);
      const again = client.subscribe("body.coverage.Kerbin.biome", () => {});
      vi.advanceTimersByTime(120_000);
      expect(store.getTimeline("body.coverage.Kerbin.biome").size).toBe(1);
      again();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a Topic whose window a reader still holds", () => {
    vi.useFakeTimers();
    try {
      const { store, client } = setup();
      const release = client.subscribe("vessel.partActions.a", () => {});
      feed(store, "vessel.partActions.a", 1);
      const unhold = store.holdWindow("vessel.partActions.a", 60);
      release();
      vi.advanceTimersByTime(200_000);
      expect(timelineCount(store)).toBe(1);
      unhold();
      vi.advanceTimersByTime(61_000);
      expect(timelineCount(store)).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a Topic that is still read without a subscription", () => {
    vi.useFakeTimers();
    try {
      const { store, client } = setup();
      const release = client.subscribe("editor.craft", () => {});
      feed(store, "editor.craft", 1);
      release();
      for (let i = 0; i < 20; i++) {
        vi.advanceTimersByTime(10_000);
        expect(store.getTimeline("editor.craft").latest()).toBeDefined();
      }
      expect(timelineCount(store)).toBe(1);
      vi.advanceTimersByTime(130_000);
      expect(timelineCount(store)).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

import { createFakeWallClock, makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { TimelineStore, ViewClock } from "./index";

const TOPIC = "vessel.flight";

function mount() {
  const wall = createFakeWallClock(0);
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => 1,
    delaySeconds: () => 0,
  });
  const store = new TimelineStore(clock);
  const ingest = (
    validAt: number,
    payload: unknown = { altitudeAsl: validAt },
    extra: { gapSinceUt?: number } = {},
  ) => {
    wall.advanceBy(Math.max(0, validAt - wall.now()));
    store.ingest(TOPIC, {
      validAt,
      payload,
      meta: makeMeta({ validAt, deliveredAt: validAt, ...extra }),
      epoch: 0,
    });
  };
  const times = () =>
    (store.getTimeline(TOPIC)?.range(0, Number.POSITIVE_INFINITY) ?? []).map(
      (p) => p.validAt,
    );
  return { store, ingest, times };
}

describe("a full timeline under a held window", () => {
  it("drops the oldest while nothing holds a window", () => {
    const { ingest, times } = mount();

    for (let ut = 1; ut <= 5000; ut++) ingest(ut);

    expect(times()).toHaveLength(1500);
    expect(times()[0]).toBe(3501);
  });

  it("covers the held window from its opening, inside the same bound", () => {
    const { store, ingest, times } = mount();
    store.holdWindow(TOPIC, 86_400);

    for (let ut = 1; ut <= 20_000; ut++) ingest(ut);

    expect(times().length).toBeLessThanOrEqual(1500);
    expect(times()[0]).toBe(1);
  });

  it("covers the held window from its opening when large samples fill the bound early", () => {
    const { store, ingest, times } = mount();
    store.holdWindow(TOPIC, 86_400);
    // 1500 points may hold 6,144,000 characters between them, which is 153 of these.
    const large = { text: "x".repeat(40_000) };

    for (let ut = 1; ut <= 2000; ut++) ingest(ut, large);

    expect(times().length).toBeLessThanOrEqual(153);
    expect(times().length).toBeGreaterThan(100);
    expect(times()[0]).toBe(1);
    expect(times().at(-1)).toBe(2000);
  });

  it("goes back to dropping the oldest once the window is let go", () => {
    const { store, ingest, times } = mount();
    const release = store.holdWindow(TOPIC, 86_400);
    for (let ut = 1; ut <= 5000; ut++) ingest(ut);
    release();

    for (let ut = 5001; ut <= 8000; ut++) ingest(ut);

    expect(times()).toHaveLength(1500);
    expect(times()[0]).toBe(6501);
  });

  it("keeps the sample that opens a hole and the one that states no value", () => {
    const { store, ingest, times } = mount();
    store.holdWindow(TOPIC, 86_400);

    for (let ut = 1; ut <= 20_000; ut++) {
      if (ut === 100) {
        ingest(ut, null);
        continue;
      }
      if (ut === 200) {
        ingest(ut, undefined, { gapSinceUt: 150 });
        continue;
      }
      ingest(ut);
    }

    expect(times()).toContain(100);
    expect(times()).toContain(200);
  });
});

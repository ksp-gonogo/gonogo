import { describe, expect, it } from "vitest";
import { makeMeta } from "./stub-transport";
import { ClientTimeline, type TimelinePoint } from "./timeline";

function point(
  validAt: number,
  payload: number | null,
  overrides: { epoch?: number; seq?: number; deliveredAt?: number } = {},
): TimelinePoint<number | null> {
  return {
    validAt,
    payload,
    meta: makeMeta({
      validAt,
      seq: overrides.seq ?? 0,
      deliveredAt: overrides.deliveredAt ?? validAt,
    }),
    epoch: overrides.epoch ?? 0,
  };
}

describe("ClientTimeline", () => {
  it("ingests points and reads the latest value at-or-before a UT (hold-last)", () => {
    const timeline = new ClientTimeline<number | null>();
    timeline.append(point(10, 100));
    timeline.append(point(20, 200));
    timeline.append(point(30, 300));

    expect(timeline.at(5)).toBeUndefined(); // before first point
    expect(timeline.at(10)?.payload).toBe(100);
    expect(timeline.at(15)?.payload).toBe(100); // holds last known
    expect(timeline.at(20)?.payload).toBe(200);
    expect(timeline.at(29)?.payload).toBe(200);
    expect(timeline.at(30)?.payload).toBe(300);
    expect(timeline.at(1000)?.payload).toBe(300); // latest holds forever
  });

  it("inserts out-of-order deliveries sorted by validAt", () => {
    const timeline = new ClientTimeline<number | null>();
    timeline.append(point(30, 300));
    timeline.append(point(10, 100));
    timeline.append(point(20, 200));

    expect(timeline.at(15)?.payload).toBe(100);
    expect(timeline.at(25)?.payload).toBe(200);
    expect(timeline.latest()?.payload).toBe(300);
  });

  it("range() returns exactly the points a scan of every point would, for any window", () => {
    const timeline = new ClientTimeline<number | null>();
    const validAts = [0, 1, 1, 1, 2.5, 4, 4, 7, 9, 9, 12];
    for (const [seq, validAt] of validAts.entries()) {
      timeline.append(point(validAt, seq, { seq }));
    }
    const all = timeline.range(
      Number.NEGATIVE_INFINITY,
      Number.POSITIVE_INFINITY,
    );
    expect(all).toHaveLength(validAts.length);
    const edges = [
      Number.NEGATIVE_INFINITY,
      -1,
      0,
      0.5,
      1,
      2.5,
      3,
      4,
      9,
      12,
      13,
      Number.POSITIVE_INFINITY,
      Number.NaN,
    ];
    for (const from of edges) {
      for (const to of edges) {
        expect(timeline.range(from, to)).toEqual(
          all.filter((p) => p.validAt >= from && p.validAt <= to),
        );
      }
    }
  });

  it("range() returns points inclusive of both bounds", () => {
    const timeline = new ClientTimeline<number | null>();
    timeline.append(point(10, 100));
    timeline.append(point(20, 200));
    timeline.append(point(30, 300));

    expect(timeline.range(10, 20).map((p) => p.payload)).toEqual([100, 200]);
    expect(timeline.range(11, 19)).toEqual([]);
  });

  it("bumps revision on append and on eviction, not on a no-op evictBelow", () => {
    const timeline = new ClientTimeline<number | null>();
    timeline.append(point(10, 100));
    const afterAppend = timeline.revision;
    expect(afterAppend).toBeGreaterThan(0);

    timeline.evictBelow(-1000); // no-op, nothing below this bound
    expect(timeline.revision).toBe(afterAppend);

    timeline.evictBelow(10.5); // evicts the point at validAt 10
    expect(timeline.revision).toBeGreaterThan(afterAppend);
    expect(timeline.at(1000)).toBeUndefined();
  });

  it("evictBelow keeps exactly the points at or after the bound, in order, for any bound", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let trial = 0; trial < 300; trial++) {
      const timeline = new ClientTimeline<number | null>();
      const count = Math.floor(random() * 40);
      for (let i = 0; i < count; i++)
        timeline.append(
          point(Math.floor(random() * 20), i, {
            seq: Math.floor(random() * 3),
          }),
        );
      const held = timeline.range(-Infinity, Infinity);
      const bounds = [
        -Infinity,
        Infinity,
        Number.NaN,
        Math.floor(random() * 22) - 1,
        random() * 20,
      ];
      const bound = bounds[trial % bounds.length];
      const revision = timeline.revision;
      const dropped = timeline.droppedThroughUt;
      timeline.evictBelow(bound);
      const kept = held.filter((p) => p.validAt >= bound);
      expect(timeline.range(-Infinity, Infinity)).toEqual(kept);
      expect(timeline.size).toBe(kept.length);
      expect(timeline.revision > revision).toBe(kept.length < held.length);
      expect(timeline.droppedThroughUt).toBe(dropped);
    }
  });

  it("is bounded to a retention window behind the latest ingested sample, old points are evicted", () => {
    const timeline = new ClientTimeline<number | null>({
      retentionSeconds: 100,
    });
    timeline.append(point(0, 0));
    timeline.append(point(50, 50));
    expect(timeline.at(50)?.payload).toBe(50);
    expect(timeline.range(0, 50).length).toBe(2);

    // Pushes the retention floor to 150 (250 - 100), the two old points (validAt 0, 50) fall outside the window and are evicted.
    timeline.append(point(250, 250));

    expect(timeline.range(0, 50)).toEqual([]);
    expect(timeline.at(50)).toBeUndefined();
    expect(timeline.at(250)?.payload).toBe(250);
  });

  describe("a landed blackout dump", () => {
    // The blackout recorder dumps a whole outage window at once, so the
    // arriving points span the outage's UT while the newest of them sits at the
    // reacquisition instant. The UT-relative auto-eviction this class used to
    // run measured its floor from `latest.validAt`, so a dump wider than the
    // window destroyed its own oldest half the moment it landed: the retained
    // span collapsed to the newest `retentionSeconds` of it and everything
    // behind, INCLUDING the pre-outage tail, went. The server holding the
    // window carefully is worth nothing if the client discards it on arrival.
    it("survives ingest whatever UT it spans, with no timelineOptions set", () => {
      const timeline = new ClientTimeline<number | null>();
      timeline.append(point(0, 0));

      // A twenty-minute outage, sampled every two UT seconds: far wider than the 300s window that used to be the default.
      for (let ut = 100; ut <= 1300; ut += 2) timeline.append(point(ut, ut));

      expect(timeline.at(100)?.payload).toBe(100);
      expect(timeline.at(0)?.payload).toBe(0);
      expect(timeline.range(0, 1300).length).toBe(602);
    });

    it("is still bounded, by POINT COUNT, dropping the oldest and saying so", () => {
      const timeline = new ClientTimeline<number | null>({ maxPoints: 10 });
      for (let ut = 1; ut <= 25; ut += 1) timeline.append(point(ut, ut));

      expect(timeline.range(0, 100).length).toBe(10);
      expect(timeline.at(100)?.payload).toBe(25);
      // The oldest went, not the newest.
      expect(timeline.at(15)).toBeUndefined();
      expect(timeline.at(16)?.payload).toBe(16);
      // ...and what went is readable rather than inferred from a hole.
      expect(timeline.droppedThroughUt).toBe(15);
    });

    // Verifying a claim rather than trusting it: a STEADY delay of any
    // magnitude was never the hazard, because both bounds are measured off the
    // buffer's own contents and neither reads a delay. What broke the old
    // UT-window bound was the SPAN of one arriving burst, not how late it was.
    // Delay is modelled here as an offset between validAt and deliveredAt: the
    // points arrive in order at a steady rate, hours behind the instants they
    // describe.
    it("is unaffected by how large a steady delay is", () => {
      const near = new ClientTimeline<number | null>({ maxPoints: 10 });
      const far = new ClientTimeline<number | null>({ maxPoints: 10 });
      for (let ut = 1; ut <= 8; ut += 1) {
        near.append(point(ut, ut, { deliveredAt: ut }));
        // Forty-five minutes of light-time, arriving at the same steady rate.
        far.append(point(ut, ut, { deliveredAt: ut + 2700 }));
      }
      expect(far.range(0, 100).map((p) => p.payload)).toEqual(
        near.range(0, 100).map((p) => p.payload),
      );
      expect(far.droppedThroughUt).toBe(near.droppedThroughUt);
    });

    it("reports nothing dropped while it is inside its bound", () => {
      const timeline = new ClientTimeline<number | null>({ maxPoints: 10 });
      timeline.append(point(1, 1));
      timeline.append(point(2, 2));
      expect(timeline.droppedThroughUt).toBeUndefined();
    });
  });

  describe("per-epoch reset (client-side ghost avoidance)", () => {
    it("drops epoch-0 points and never returns epoch-0 data once a higher-epoch sample arrives (rewind)", () => {
      const timeline = new ClientTimeline<number | null>();
      timeline.append(point(100, 111, { epoch: 0 }));
      expect(timeline.at(100)?.payload).toBe(111);
      expect(timeline.epoch).toBe(0);

      // Quickload rewind: engine restarts UT lower, under a new epoch.
      timeline.append(point(50, 999, { epoch: 1 }));

      expect(timeline.epoch).toBe(1);
      // The stale-ghost check: reading anywhere, including at/after the old epoch-0 validAt, must never resurrect epoch-0's payload.
      expect(timeline.at(100)?.payload).toBe(999);
      expect(timeline.at(1000)?.payload).toBe(999);
      expect(timeline.range(0, 1000).map((p) => p.payload)).toEqual([999]);
    });

    it("discards a stale-epoch straggler that arrives after the epoch has already bumped", () => {
      const timeline = new ClientTimeline<number | null>();
      timeline.append(point(50, 999, { epoch: 1 }));
      const revisionAfterBump = timeline.revision;

      // A late-arriving epoch-0 sample, queued behind the rewind.
      timeline.append(point(200, 111, { epoch: 0 }));

      expect(timeline.epoch).toBe(1);
      expect(timeline.revision).toBe(revisionAfterBump); // no-op, not appended
      expect(timeline.at(1000)?.payload).toBe(999);
    });

    it("adoptEpoch proactively drops points and adopts a higher epoch with no incoming sample", () => {
      const timeline = new ClientTimeline<number | null>();
      timeline.append(point(100, 111, { epoch: 0 }));
      expect(timeline.epoch).toBe(0);

      timeline.adoptEpoch(1);

      expect(timeline.epoch).toBe(1);
      expect(timeline.at(1000)).toBeUndefined();
      expect(timeline.range(0, 1000)).toEqual([]);
    });

    it("adoptEpoch is a no-op for an epoch at-or-below the current one", () => {
      const timeline = new ClientTimeline<number | null>();
      timeline.append(point(100, 111, { epoch: 1 }));
      const revisionBefore = timeline.revision;

      timeline.adoptEpoch(1); // same epoch
      timeline.adoptEpoch(0); // lower epoch

      expect(timeline.epoch).toBe(1);
      expect(timeline.revision).toBe(revisionBefore);
      expect(timeline.at(1000)?.payload).toBe(111);
    });
  });
});

describe("ClientTimeline.supersedeBefore", () => {
  const shed = (payload: number | null) =>
    payload === null ? null : -Math.abs(payload);

  it("sheds every point older than the one on screen and leaves that one and every later one whole", () => {
    const timeline = new ClientTimeline<number | null>();
    for (const ut of [1, 2, 3, 4, 5]) timeline.append(point(ut, ut));

    timeline.supersedeBefore(3.5, shed);

    expect(timeline.range(0, 10).map((p) => p.payload)).toEqual([
      -1, -2, 3, 4, 5,
    ]);
  });

  it("sheds each point once as the edge moves on", () => {
    const timeline = new ClientTimeline<number | null>();
    for (const ut of [1, 2, 3]) timeline.append(point(ut, ut));
    timeline.supersedeBefore(3, shed);
    timeline.append(point(4, 4));

    timeline.supersedeBefore(4, shed);

    expect(timeline.range(0, 10).map((p) => p.payload)).toEqual([
      -1, -2, -3, 4,
    ]);
  });

  it("sheds a point arriving out of order below the edge on the next pass", () => {
    const timeline = new ClientTimeline<number | null>();
    for (const ut of [1, 2, 3]) timeline.append(point(ut, ut));
    timeline.supersedeBefore(3, shed);

    timeline.append(point(1.5, 15));
    timeline.supersedeBefore(3, shed);

    expect(timeline.range(0, 10).map((p) => p.payload)).toEqual([
      -1, -15, -2, 3,
    ]);
  });

  it("replaces a shed point rather than changing the one a reader already holds", () => {
    const timeline = new ClientTimeline<number | null>();
    timeline.append(point(1, 1));
    const held = timeline.at(1);
    timeline.append(point(2, 2));
    const revision = timeline.revision;

    timeline.supersedeBefore(2, shed);

    expect(held?.payload).toBe(1);
    expect(timeline.at(1)?.payload).toBe(-1);
    expect(timeline.revision).toBe(revision + 1);
  });
});

describe("ClientTimeline payload size bound", () => {
  /* A payload that writes as about `chars` characters of JSON, such as a catalogue of every body. */
  const heavy = (
    validAt: number,
    chars: number,
  ): TimelinePoint<{ text: string } | null> => ({
    validAt,
    payload: { text: "x".repeat(chars) },
    meta: makeMeta({ validAt, seq: 0, deliveredAt: validAt }),
    epoch: 0,
  });

  it("keeps fewer points of a Topic whose samples are large, dropping the oldest and saying so", () => {
    const timeline = new ClientTimeline<{ text: string } | null>({
      maxPoints: 10,
    });
    // Ten points may hold 40,960 characters between them, which is two of these.
    for (let ut = 1; ut <= 9; ut += 1) timeline.append(heavy(ut, 20_000));

    expect(timeline.range(0, 100).map((p) => p.validAt)).toEqual([8, 9]);
    expect(timeline.droppedThroughUt).toBe(7);
  });

  it("holds the same size however long large samples keep arriving", () => {
    const timeline = new ClientTimeline<{ text: string } | null>({
      maxPoints: 10,
    });
    for (let ut = 1; ut <= 50; ut += 1) timeline.append(heavy(ut, 9_000));
    const early = timeline.range(0, 10_000).length;
    for (let ut = 51; ut <= 5_000; ut += 1) timeline.append(heavy(ut, 9_000));

    expect(early).toBe(4);
    expect(timeline.range(0, 10_000).length).toBe(4);
  });

  it("keeps every point its count allows of a Topic whose samples are small", () => {
    const timeline = new ClientTimeline<{ text: string } | null>({
      maxPoints: 10,
    });
    for (let ut = 1; ut <= 25; ut += 1) timeline.append(heavy(ut, 1_000));

    expect(timeline.range(0, 100).length).toBe(10);
  });

  it("keeps the newest sample even when it alone is larger than the bound", () => {
    const timeline = new ClientTimeline<{ text: string } | null>({
      maxPoints: 10,
    });
    timeline.append(heavy(1, 1_000));
    timeline.append(heavy(2, 100_000));

    expect(timeline.range(0, 100).map((p) => p.validAt)).toEqual([2]);
  });

  it("counts a shed sample at its shed size, so a long history of them stays", () => {
    const timeline = new ClientTimeline<{ text: string } | null>({
      maxPoints: 10,
    });
    for (let ut = 1; ut <= 10; ut += 1) {
      timeline.append(heavy(ut, 20_000));
      timeline.supersedeBefore(ut, () => ({ text: "" }));
    }

    expect(timeline.range(0, 100).length).toBe(10);
  });

  it("makes room again when the bound drops with the Topic's rate", () => {
    const timeline = new ClientTimeline<{ text: string } | null>({
      maxPoints: 10,
    });
    timeline.scaleMaxPoints(2);
    for (let ut = 1; ut <= 9; ut += 1) timeline.append(heavy(ut, 20_000));
    expect(timeline.range(0, 100).length).toBe(4);

    timeline.scaleMaxPoints(1);

    expect(timeline.range(0, 100).length).toBe(2);
  });
});

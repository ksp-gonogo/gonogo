import { describe, expect, it } from "vitest";
import { type EventOccurrence, EventTimeline } from "./event-timeline";

function occ(
  ut: number,
  kind: string,
  payload: unknown = null,
  epoch = 0,
): EventOccurrence {
  return { ut, kind, payload, epoch };
}

describe("EventTimeline", () => {
  it("keeps occurrences sorted by ut regardless of arrival order", () => {
    const t = new EventTimeline();
    t.append(occ(30, "b"));
    t.append(occ(10, "a"));
    t.append(occ(20, "c"));
    expect(t.all().map((o) => o.ut)).toEqual([10, 20, 30]);
    expect(t.latest()?.ut).toBe(30);
  });

  it("keeps arrival order for occurrences at the same ut", () => {
    const t = new EventTimeline();
    t.append(occ(10, "first"));
    t.append(occ(10, "second"));
    expect(t.all().map((o) => o.kind)).toEqual(["first", "second"]);
  });

  describe("reveal gating", () => {
    it("hides an occurrence until now passes ut + delay", () => {
      const t = new EventTimeline();
      t.append(occ(100, "storm"));
      expect(t.revealed({ now: 104, delaySeconds: 5 })).toEqual([]);
      expect(
        t.revealed({ now: 105, delaySeconds: 5 }).map((o) => o.ut),
      ).toEqual([100]);
    });

    it("reveals immediately with zero delay (LAN / TrueNow)", () => {
      const t = new EventTimeline();
      t.append(occ(100, "storm"));
      expect(t.revealed({ now: 100 }).map((o) => o.ut)).toEqual([100]);
    });

    it("drops occurrences whose ut fell during a blackout, forever", () => {
      const t = new EventTimeline();
      t.append(occ(50, "during-blackout"));
      t.append(occ(150, "after-recovery"));
      // Link down 0..100, up thereafter.
      const connectivityAt = (ut: number) => ut >= 100;
      // Even long after both matured, the blackout one never reveals.
      const revealed = t.revealed({ now: 10_000, connectivityAt });
      expect(revealed.map((o) => o.kind)).toEqual(["after-recovery"]);
    });
  });

  describe("range / since queries", () => {
    it("range is inclusive on both bounds", () => {
      const t = new EventTimeline();
      [10, 20, 30, 40].forEach((ut) => {
        t.append(occ(ut, `e`));
      });
      expect(t.range(20, 30).map((o) => o.ut)).toEqual([20, 30]);
    });

    it("since is strictly after", () => {
      const t = new EventTimeline();
      [10, 20, 30].forEach((ut) => {
        t.append(occ(ut, `e`));
      });
      expect(t.since(20).map((o) => o.ut)).toEqual([30]);
    });
  });

  describe("epoch / rewind", () => {
    it("discards a stale-epoch straggler", () => {
      const t = new EventTimeline();
      t.append(occ(10, "a", null, 1));
      t.append(occ(5, "straggler", null, 0));
      expect(t.epoch).toBe(1);
      expect(t.all().map((o) => o.kind)).toEqual(["a"]);
    });

    it("drops the whole buffer on a higher-epoch rewind", () => {
      const t = new EventTimeline();
      t.append(occ(10, "old", null, 0));
      t.append(occ(20, "old2", null, 0));
      t.append(occ(5, "new", null, 1));
      expect(t.epoch).toBe(1);
      expect(t.all().map((o) => o.kind)).toEqual(["new"]);
    });

    it("adoptEpoch clears when higher and no-ops otherwise", () => {
      const t = new EventTimeline();
      t.append(occ(10, "a", null, 2));
      t.adoptEpoch(1);
      expect(t.all()).toHaveLength(1);
      t.adoptEpoch(3);
      expect(t.all()).toHaveLength(0);
      expect(t.epoch).toBe(3);
    });
  });

  describe("retention", () => {
    it("auto-evicts occurrences older than the retention window", () => {
      const t = new EventTimeline({ retentionSeconds: 100 });
      t.append(occ(10, "old"));
      t.append(occ(200, "new"));
      // latest ut 200 - 100 retention = 100 floor, so ut 10 is gone.
      expect(t.all().map((o) => o.kind)).toEqual(["new"]);
    });

    it("keeps an occurrence the delay has not let the operator see yet", () => {
      // Ten minutes one way: what happened at UT 10 is seen at 610.
      const t = new EventTimeline({ retentionSeconds: 100 });
      t.append(occ(10, "engine out"));
      expect(t.revealed({ now: 20, delaySeconds: 600 })).toEqual([]);

      // More happens while that news is still travelling.
      t.append(occ(400, "later"));

      expect(
        t.revealed({ now: 620, delaySeconds: 600 }).map((o) => o.kind),
      ).toEqual(["engine out"]);
    });

    it("still evicts behind the delay it was last asked with", () => {
      const t = new EventTimeline({ retentionSeconds: 100 });
      t.append(occ(10, "old"));
      t.revealed({ now: 20, delaySeconds: 600 });
      t.append(occ(800, "new"));

      // 800 - 600 delay - 100 retention = 100 floor.
      expect(t.all().map((o) => o.kind)).toEqual(["new"]);
    });

    it("evictBelow keeps exactly the occurrences at or after the bound, in order, for any bound", () => {
      let seed = 11;
      const random = () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
      };
      for (let trial = 0; trial < 300; trial++) {
        const t = new EventTimeline();
        const count = Math.floor(random() * 40);
        for (let i = 0; i < count; i++)
          t.append(occ(Math.floor(random() * 20), `e${i}`));
        const held = t.all();
        const bounds = [
          -Infinity,
          Infinity,
          Number.NaN,
          Math.floor(random() * 22) - 1,
          random() * 20,
        ];
        const bound = bounds[trial % bounds.length];
        const revision = t.revision;
        t.evictBelow(bound);
        const kept = held.filter((o) => o.ut >= bound);
        expect(t.all()).toEqual(kept);
        expect(t.revision > revision).toBe(kept.length < held.length);
      }
    });

    it("evictBelow drops occurrences under an external bound", () => {
      const t = new EventTimeline();
      [10, 20, 30].forEach((ut) => {
        t.append(occ(ut, `e`));
      });
      t.evictBelow(20);
      expect(t.all().map((o) => o.ut)).toEqual([20, 30]);
    });
  });
});

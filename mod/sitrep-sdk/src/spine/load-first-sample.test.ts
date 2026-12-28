import { describe, expect, it } from "vitest";
import { makeMeta } from "../testing/stub-transport";
import type { TimelinePoint } from "../timeline";
import { ClientTimeline } from "./client-timeline";

/** The instant the launch save holds, and the craft's first sample a physics tick after it. */
const SAVED = 276302.40000034124;
const FIRST = 276302.42000034126;

const point = (
  payload: string | null,
  validAt: number,
  epoch = 1,
): TimelinePoint<string | null> => ({
  validAt,
  epoch,
  payload,
  meta: makeMeta({ validAt, timelineEpoch: epoch }),
});

/** A flight as a screen holds it: no craft in the editor, then the craft from its first sample on. */
function flight(firstUt = FIRST): ClientTimeline<string | null> {
  const timeline = new ClientTimeline<string | null>();
  timeline.append(point(null, SAVED - 0.62));
  timeline.append(point("on the pad", firstUt));
  timeline.append(point("in flight", SAVED + 28));
  return timeline;
}

describe("a load back to the launch of the craft being flown", () => {
  it("keeps the craft's first sample and nothing from later in the flight", () => {
    const timeline = flight();

    timeline.retainThrough(SAVED);
    timeline.retainThrough(SAVED);

    expect(timeline.at(SAVED)?.payload).toBe("on the pad");
    expect(timeline.latest()?.payload).toBe("on the pad");
  });

  it("keeps it after a long flight has dropped the oldest samples", () => {
    const timeline = new ClientTimeline<string | null>({ maxPoints: 2 });
    timeline.append(point(null, SAVED - 0.62));
    for (const [payload, after] of [
      ["on the pad", FIRST - SAVED],
      ["climbing", 10],
      ["in orbit", 600],
    ] as const) {
      timeline.append(point(payload, SAVED + after));
    }

    timeline.retainThrough(SAVED);

    expect(timeline.latest()?.payload).toBe("on the pad");
  });

  it("keeps it again on a second load of the same save", () => {
    const timeline = flight();
    timeline.retainThrough(SAVED);
    timeline.append(point("flying again", SAVED + 1.02, 2));

    timeline.retainThrough(SAVED);

    expect(timeline.latest()?.payload).toBe("on the pad");
  });

  it("leaves no craft where the craft began well after the instant loaded, as in the editor", () => {
    const timeline = flight(SAVED + 1);

    timeline.retainThrough(SAVED);

    expect(timeline.latest()?.payload).toBeNull();
  });

  it("brings back the later reading, not the first sample, on a load from later in the flight", () => {
    const timeline = flight();

    timeline.retainThrough(SAVED + 30);

    expect(timeline.latest()?.payload).toBe("in flight");
  });

  it("forgets the first sample once an earlier instant has been loaded", () => {
    const timeline = flight();
    timeline.retainThrough(SAVED);

    timeline.retainThrough(SAVED - 31);
    timeline.retainThrough(SAVED);

    expect(timeline.latest()).toBeUndefined();
  });

  it("keeps nothing later than the instant loaded where a reading already stands there", () => {
    const timeline = flight();

    timeline.retainThrough(SAVED + 27.99);

    expect(timeline.latest()?.payload).toBe("on the pad");
    expect(timeline.latest()?.validAt).toBe(FIRST);
  });
});

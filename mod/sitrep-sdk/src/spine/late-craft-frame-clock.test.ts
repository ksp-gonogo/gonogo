import { describe, expect, it } from "vitest";
import { makeMeta } from "../testing/stub-transport";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

const CRAFT = "fleet.e86434ce-59b0-4d84-b6e7-0cb93c95abd8";
const EPOCH = 31;
const DELAY = 26;
const NOW_UT = 587305.5;

/* Two readings stated for an earlier instant, as recorded off the wire: delivered 23 s behind the frames around them. */
const LATE = [
  { topic: "dv.stages", seq: 266048 },
  { topic: "dv.summary", seq: 266049 },
].map((frame) => ({
  ...frame,
  validAt: 587256.5400012,
  deliveredAt: 587282.47908270988,
}));

function rig() {
  let wall = 0;
  const clock = new ViewClock({
    nowWall: () => wall,
    warpRate: () => 1,
    delaySeconds: () => DELAY,
  });
  const store = new TimelineStore(clock);
  const deliver = (
    topic: string,
    source: string,
    validAt: number,
    deliveredAt: number,
  ) =>
    store.ingest(topic, {
      validAt,
      payload: {},
      epoch: EPOCH,
      meta: makeMeta({ source, validAt, deliveredAt, timelineEpoch: EPOCH }),
    });
  const live = () => {
    const ut = NOW_UT + wall;
    deliver("time.warp", "system", ut, ut);
    deliver("vessel.flight", CRAFT, ut - DELAY, ut);
  };
  const late = () => {
    for (const f of LATE) deliver(f.topic, CRAFT, f.validAt, f.deliveredAt);
  };
  const wait = (seconds: number) => {
    wall += seconds;
  };
  return { clock, live, late, wait, deliver, gameUt: () => NOW_UT + wall };
}

describe("a craft's reading delivered long after it was due", () => {
  it("leaves the game's UT where it was", () => {
    const { clock, live, late, gameUt } = rig();
    live();
    late();
    expect(clock.utNowEstimate()).toBeCloseTo(gameUt(), 6);
  });

  it("does not make the clock run fast afterwards", () => {
    const { clock, live, late, wait, gameUt } = rig();
    live();
    late();
    for (let i = 0; i < 100; i++) {
      wait(0.25);
      expect(clock.utNowEstimate()).toBeLessThanOrEqual(gameUt() + 1e-6);
      live();
    }
  });

  it("does not hide the game's UT going back within the timeline", () => {
    const { clock, live, deliver } = rig();
    live();
    deliver("time.warp", "system", 587200, 587200);
    expect(clock.utNowEstimate()).toBe(587200);
    deliver("vessel.flight", CRAFT, 587201 - DELAY, 587201);
    expect(clock.utNowEstimate()).toBe(587201);
  });
});

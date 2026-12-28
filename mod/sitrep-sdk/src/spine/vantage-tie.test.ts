import { describe, expect, it } from "vitest";
import { makeMeta } from "../testing/stub-transport";
import { ClientTimeline } from "./client-timeline";

const SEAT = "vessel:2e88f8dc";
const GROUND = "ground:Kerbin: KSC";

/** A link report taken at UT 100. The mod numbers every frame from one count, so the ground's delayed copy carries the higher number. */
function report(vantage: string, seq: number, connected: boolean) {
  return {
    validAt: 100,
    epoch: 0,
    payload: { connected },
    meta: makeMeta({ validAt: 100, vantage, seq }),
  };
}

function newestOf(...reports: ReturnType<typeof report>[]) {
  const timeline = new ClientTimeline<{ connected: boolean }>();
  for (const one of reports) timeline.append(one);
  return timeline.at(100)?.payload?.connected;
}

describe("two samples of one instant", () => {
  it("reads the seat's when the station moved from the ground to the seat", () => {
    expect(newestOf(report(GROUND, 20, false), report(SEAT, 10, true))).toBe(
      true,
    );
  });

  it("reads the ground's when the station moved back from the seat", () => {
    expect(newestOf(report(SEAT, 10, true), report(GROUND, 20, false))).toBe(
      false,
    );
    expect(newestOf(report(SEAT, 30, true), report(GROUND, 20, false))).toBe(
      false,
    );
  });

  it("goes by sequence within one vantage, whatever order they arrive in", () => {
    expect(newestOf(report(SEAT, 11, false), report(SEAT, 10, true))).toBe(
      false,
    );
    expect(newestOf(report(SEAT, 10, true), report(SEAT, 11, false))).toBe(
      false,
    );
  });
});

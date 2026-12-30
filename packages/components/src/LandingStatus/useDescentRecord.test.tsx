import { value } from "@ksp-gonogo/sitrep-sdk";
import { act, renderHook } from "@ksp-gonogo/test-utils";
import { StrictMode } from "react";
import { describe, expect, it } from "vitest";
import { type DescentReading, useDescentRecord } from "./useDescentRecord";

const FALLING: DescentReading = {
  vesselId: "a",
  timeline: 0,
  landed: false,
  verticalSpeed: -40,
  sampleUt: 100,
  speed: 41,
  surfaceGap: 900,
  brakingAcceleration: null,
  airCanBrake: false,
  limit: value("m/s", 12),
  onWheels: false,
  slope: 3,
  roughness: 0.4,
};

function recording(first: DescentReading) {
  let draws = 0;
  const { result, rerender } = renderHook(
    (now: DescentReading) => {
      draws++;
      return useDescentRecord(now);
    },
    { initialProps: first },
  );
  return {
    read: (now: DescentReading) => {
      act(() => rerender(now));
      return result.current;
    },
    record: () => result.current,
    draws: () => draws,
  };
}

describe("useDescentRecord", () => {
  it("holds a reading in the draw that brings it, and asks for no other", () => {
    const craft = recording(FALLING);
    expect(craft.record().history).toEqual([-40]);

    const next = craft.read({ ...FALLING, verticalSpeed: -42 });

    expect(next.history).toEqual([-40, -42]);
    expect(craft.draws()).toBe(2);
  });

  it("takes a speed into the trend once, however many draws show it", () => {
    const craft = recording(FALLING);
    craft.read({ ...FALLING, slope: 4 });
    craft.read({ ...FALLING, slope: 5 });

    expect(craft.record().history).toEqual([-40]);
    expect(craft.record().ground?.slope).toBe(5);
  });

  it("counts a reading once where React draws it twice", () => {
    const { result } = renderHook(() => useDescentRecord(FALLING), {
      wrapper: StrictMode,
    });

    expect(result.current.history).toEqual([-40]);
  });

  it("keeps the limit and the ground read on the way down once the craft is down", () => {
    const craft = recording(FALLING);
    const down = craft.read({
      ...FALLING,
      landed: true,
      limit: null,
      slope: 20,
      roughness: undefined,
    });

    expect(down.limit?.magnitude).toBe(12);
    expect(down.ground).toEqual({ slope: 3, roughness: 0.4 });
  });

  it.each([
    ["another craft", { vesselId: "b" }],
    ["a reverted flight", { timeline: 1 }],
  ])("starts over for %s, from the reading that shows it", (_, change) => {
    const craft = recording(FALLING);
    craft.read({ ...FALLING, verticalSpeed: -42 });

    const fresh = craft.read({
      ...FALLING,
      ...change,
      verticalSpeed: -5,
      speed: 6,
    });

    expect(fresh.history).toEqual([-5]);
    expect(fresh.domain).toEqual([-5, 0]);
    expect(fresh.touchdown).toEqual({ speed: 6, sink: 5 });
  });
});

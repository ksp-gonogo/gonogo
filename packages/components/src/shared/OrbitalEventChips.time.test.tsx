import { DashboardItemContext, WidgetMetaContext } from "@ksp-gonogo/core";
import { useViewClockOptional } from "@ksp-gonogo/sitrep-client";
import { act } from "@ksp-gonogo/test-utils";
import { memo, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { TargetPickerComponent } from "../TargetPicker";
import { framesAtBothRates, mountBesideFresh } from "../test/keepsTime";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import {
  type StreamFixture,
  setupStreamFixture,
} from "../test/setupStreamFixture";
import { OrbitalEventChips } from "./OrbitalEventChips";

const START = 1_000_000;
/** The transition falls inside the warped frames, so both chips are also seen going away. */
const TRANSITION = START + 1200;
const WARP = { step: 40, frames: 40 };

/** One orbit sample, and none after it: every change on screen from here on is the time's. */
function emitOrbitOnce(fixture: StreamFixture) {
  act(() => {
    fixture.emit("trackingStation.bodies", {
      bodies: [
        { name: "Kerbin", index: 1, radius: 600_000 },
        { name: "Mun", index: 2, radius: 200_000 },
      ],
    });
    fixture.emit("vessel.orbit", {
      referenceBodyIndex: 1,
      sma: 700_000,
      ecc: 0.01,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 1,
      epoch: START,
      mu: 3.5316e12,
      horizon: ANALYTIC_UNBOUNDED_HORIZON,
      encounter: { transitionType: 2, transitionUt: TRANSITION, bodyIndex: 2 },
      patches: [],
    });
  });
}

/** What stood on screen at each frame with the orbit held still, checked against a copy mounted on that frame. */
function playOneOrbit(element: ReactElement) {
  const fixture = setupStreamFixture({ pinnedUt: START, suspendFrames: true });
  const { at } = mountBesideFresh(fixture, element);
  emitOrbitOnce(fixture);
  const seen = { "1x": [] as string[], warp: [] as string[] };
  for (const { rate, ut } of framesAtBothRates(START, WARP)) {
    const { standing, fresh } = at(ut);
    expect(standing, `${ut - START} s in, at ${rate}`).toBe(fresh);
    seen[rate].push(standing);
  }
  return seen;
}

const picker = (
  <WidgetMetaContext.Provider
    value={{ componentId: "target-picker", contributionSlots: [] }}
  >
    <DashboardItemContext.Provider value={{ instanceId: "tp" }}>
      <TargetPickerComponent id="tp" w={10} h={14} />
    </DashboardItemContext.Provider>
  </WidgetMetaContext.Provider>
);

describe("the orbital event chips with no new orbit sample", () => {
  it.each([
    ["on their own", <OrbitalEventChips key="chips" />],
    ["in the Target Picker", picker],
  ])("count down on every frame, at 1x and under warp, %s", (_, element) => {
    const seen = playOneOrbit(element);

    expect(seen["1x"][0]).toContain("ENC");
    expect(seen["1x"][0]).toContain("NEXT");
    // Six seconds of frames, and the figures step once in each.
    expect(new Set(seen["1x"]).size).toBeGreaterThanOrEqual(6);
    // Every warped frame passes many seconds, so until the transition each one shows other figures.
    const before = seen.warp.slice(0, 25);
    expect(new Set(before).size).toBe(before.length);
    expect(seen.warp.at(-1)).not.toContain("ENC");
  });

  it("would be caught standing still: a figure read from the clock with nothing following it fails the same comparison", () => {
    const Stuck = memo(function Stuck() {
      return <span>{useViewClockOptional()?.viewUt()}</span>;
    });
    expect(() => playOneOrbit(<Stuck />)).toThrow("s in, at 1x");
  });
});

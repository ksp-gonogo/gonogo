import { useTelemetry } from "@ksp-gonogo/core";
import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { installRecordedRun } from "../test/recordedRun";
import { setupStreamFixture } from "../test/setupStreamFixture";

/** A quarter turn about the scene's second axis over the minute between the reading at UT 40 and the view at UT 100: a quarter of a revolution a minute. */
const QUARTER_TURN = { x: 0, y: 0.25, z: 0 };

type DockReading = ReturnType<typeof useTelemetry<"vessel.dock">>;

function Probe({ onReading }: { onReading: (reading: DockReading) => void }) {
  onReading(useTelemetry("vessel.dock"));
  return null;
}

/**
 * The dock figures the store reckons at UT 100 from a reading taken at UT 40,
 * with the target ahead on the recorded run. The probe is unmounted before the
 * run is taken away, since taking it away changes what a mounted probe reads.
 */
function reckonedAt100(over: Record<string, unknown>) {
  const removeRun = installRecordedRun("kerbin-target-ahead");
  const fixture = setupStreamFixture({ pinnedUt: 100, suspendFrames: true });
  let latest: DockReading | undefined;
  const { unmount } = render(
    <fixture.Provider>
      <Probe onReading={(reading) => (latest = reading)} />
    </fixture.Provider>,
  );
  try {
    return reckonedFrom(fixture, over, () => latest);
  } finally {
    unmount();
    removeRun();
  }
}

function reckonedFrom(
  fixture: ReturnType<typeof setupStreamFixture>,
  over: Record<string, unknown>,
  latest: () => DockReading | undefined,
) {
  act(() => {
    fixture.emit(
      "vessel.dock",
      {
        relativePosition: { x: 0, y: 0, z: 1800 },
        relativeVelocity: { x: 0, y: 0, z: -1 },
        distance: 1800,
        forwardDot: -1,
        ownPortRight: { x: 1, y: 0, z: 0 },
        ownPortUp: { x: 0, y: 1, z: 0 },
        ownPortForward: { x: 0, y: 0, z: 1 },
        targetPortForward: { x: 0, y: 0, z: -1 },
        targetLoaded: false,
        targetSasOn: null,
        targetSasMode: null,
        targetTranslating: null,
        ...over,
      },
      { validAt: 40 },
    );
  });
  const reading = latest();
  const reckoning =
    reading && "reckoning" in reading ? reading.reckoning : undefined;
  if (reckoning?.status !== "available")
    throw new Error(`not reckoned: ${JSON.stringify(reckoning)}`);
  return reckoning.value;
}

describe("the docking figures of a target drifting and spinning on a recorded run", () => {
  it("move the range with the target's drift on the run, though it is not loaded", () => {
    const figures = reckonedAt100({});
    expect(figures.distance.magnitude).not.toBeCloseTo(1800, 0);
    expect(figures.forwardDot?.magnitude).toBeCloseTo(-1);
  });

  it("turn the own port's axes with the craft, swinging the offset onto another axis", () => {
    const turning = reckonedAt100({ ownAngularVelocity: QUARTER_TURN });
    expect(Math.abs(turning.relativePosition.x.magnitude)).toBeGreaterThan(500);
  });

  it("follow the target's spin in the angle between the ports", () => {
    const figures = reckonedAt100({ targetAngularVelocity: QUARTER_TURN });
    expect(figures.forwardDot?.magnitude).toBeGreaterThan(-0.5);
  });
});

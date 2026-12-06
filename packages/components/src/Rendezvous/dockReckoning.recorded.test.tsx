import { useTelemetry } from "@ksp-gonogo/core";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { installRecordedRun } from "../test/recordedRun";
import { setupStreamFixture } from "../test/setupStreamFixture";

let removeRun: (() => void) | undefined;

afterEach(() => {
  removeRun?.();
  removeRun = undefined;
});

/** A quarter turn about the scene's second axis over the minute between the reading at UT 40 and the view at UT 100: a quarter of a revolution a minute. */
const QUARTER_TURN = { x: 0, y: 0.25, z: 0 };

function Probe({ onReading }: { onReading: (reading: unknown) => void }) {
  onReading(useTelemetry("vessel.dock"));
  return null;
}

/** The dock figures the store reckons at UT 100 from a reading taken at UT 40, with the target ahead on the recorded run. */
function reckonedAt100(over: Record<string, unknown>) {
  removeRun = installRecordedRun("kerbin-target-ahead");
  const fixture = setupStreamFixture({ pinnedUt: 100, suspendFrames: true });
  let latest: unknown;
  render(
    <fixture.Provider>
      <Probe onReading={(reading) => (latest = reading)} />
    </fixture.Provider>,
  );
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
  const reading = latest as {
    reckoning: {
      status: string;
      value?: {
        relativePosition: { x: { magnitude: number } };
        distance: { magnitude: number };
        forwardDot: { magnitude: number };
      };
    };
  };
  if (reading.reckoning.status !== "available" || !reading.reckoning.value)
    throw new Error(`not reckoned: ${JSON.stringify(reading.reckoning)}`);
  return reading.reckoning.value;
}

describe("the docking figures of a target drifting and spinning on a recorded run", () => {
  it("move the range with the target's drift on the run, though it is not loaded", () => {
    const figures = reckonedAt100({});
    expect(figures.distance.magnitude).not.toBeCloseTo(1800, 0);
    expect(figures.forwardDot.magnitude).toBeCloseTo(-1);
  });

  it("turn the own port's axes with the craft, swinging the offset onto another axis", () => {
    const turning = reckonedAt100({ ownAngularVelocity: QUARTER_TURN });
    expect(Math.abs(turning.relativePosition.x.magnitude)).toBeGreaterThan(500);
  });

  it("follow the target's spin in the angle between the ports", () => {
    const figures = reckonedAt100({ targetAngularVelocity: QUARTER_TURN });
    expect(figures.forwardDot.magnitude).toBeGreaterThan(-0.5);
  });
});

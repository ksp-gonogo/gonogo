import { liveRunNow } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { installRecordedRun } from "../test/recordedRun";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { type MapTelemetry, useMapTelemetry } from "./useMapTelemetry";

/** The craft's last sample left it at `SEEN`, and the map is read a light-time later. */
const DELAY = 60;
const SEEN = 100;
const NOW = SEEN + DELAY;

let telemetry: MapTelemetry | undefined;
function Probe() {
  telemetry = useMapTelemetry(undefined);
  return null;
}

function longitudeAt(ut: number): number {
  const longitude = liveRunNow()?.figuresAt?.(ut)?.longitude;
  if (longitude === undefined) throw new Error(`no longitude at ${ut}`);
  return ((longitude + 540) % 360) - 180;
}

function mountDelayed(situation = 3) {
  const state = liveRunNow()?.stateAt(SEEN);
  if (!state) throw new Error("the recorded run does not cover the sample");
  const { altitudeAsl, orbitalSpeed, ...elements } = state;
  const fixture = setupStreamFixture({
    delaySeconds: DELAY,
    suspendFrames: true,
  });
  render(
    <fixture.Provider>
      <Probe />
    </fixture.Provider>,
  );
  const meta = { validAt: SEEN, deliveredAt: NOW };
  act(() => {
    fixture.emit(
      "trackingStation.bodies",
      {
        bodies: [
          {
            name: "Kerbin",
            index: 1,
            parentIndex: 0,
            radius: 600_000,
            orbit: null,
            rotationPeriod: 21_549.425,
          },
        ],
      },
      meta,
    );
    fixture.emit(
      "vessel.identity",
      { vesselId: "v1", name: "MkI", situation, parentBodyIndex: 1 },
      meta,
    );
    fixture.emit(
      "vessel.orbit",
      {
        ...elements,
        epoch: SEEN,
        encounter: null,
        patches: [
          {
            ...elements,
            epoch: SEEN,
            startUt: SEEN,
            endUt: SEEN + 1800,
            period: 1800,
            patchStartTransition: 0,
            patchEndTransition: 0,
            referenceBody: "Kerbin",
          },
        ],
        horizon: { kind: 1, trajectoryKind: 1, untilUt: null, departure: null },
      },
      meta,
    );
    fixture.emit(
      "vessel.flight",
      {
        latitude: 0,
        longitude: longitudeAt(SEEN),
        altitudeAsl,
        orbitalSpeed,
      },
      meta,
    );
    fixture.emitFrame();
  });
}

describe("Ground Track's modelled mark under signal delay", () => {
  let removeRun: () => void;
  beforeEach(() => {
    removeRun = installRecordedRun("kerbin-coast");
  });
  afterEach(() => {
    telemetry = undefined;
  });
  // Taken away once every widget is unmounted: one still mounted redraws a frame later without it.
  afterAll(() => removeRun());

  it("stands where the prediction puts the craft at the instant shown", () => {
    mountDelayed();

    expect(telemetry?.latitudeReading.reckoning.status).toBe("available");
    expect(telemetry?.modelledPosition?.lon).toBeCloseTo(longitudeAt(NOW), 6);
  });

  it("stands beside the place the craft was last observed at", () => {
    mountDelayed();

    expect(telemetry?.lon?.magnitude).toBeCloseTo(longitudeAt(SEEN), 6);
    expect(telemetry?.lonNumber).toBeCloseTo(longitudeAt(SEEN), 6);
  });
});

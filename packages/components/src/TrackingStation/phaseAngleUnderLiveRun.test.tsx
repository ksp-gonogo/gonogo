import { useLivePhaseAngles, usePhaseAngle } from "@ksp-gonogo/sitrep-client";
import { act, renderHook, waitFor } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { KERBIN_MU, systemBodies } from "../test/phaseAngleRig";
import { installRecordedRun } from "../test/recordedRun";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { normalizePhaseAngle } from "./transferWindow";
import { useCelestialBodies } from "./useCelestialBodies";

/**
 * The phase angles while the live run carries the vessel's orbit. The run
 * states its own elements at each instant, which differ from the observation's
 * in the last digits even on a coast.
 */

/** The orbit the `kerbin-coast` recording was flown from. */
const COAST = {
  referenceBodyIndex: 1,
  sma: 681_500,
  ecc: 0.005135,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0,
  epoch: 40,
  mu: KERBIN_MU,
  horizon: ANALYTIC_UNBOUNDED_HORIZON,
};

/** Kerbin at index 1, as the recording has it, with the Mun and Minmus about it. */
const SYSTEM = {
  bodies: systemBodies([
    { index: 2, name: "Mun", lan: 134 },
    { index: 3, name: "Minmus", lan: 28, sma: 47_000_000 },
  ]).bodies.map((b) =>
    b.name === "Kerbin" ? { ...b, index: 1 } : { ...b, parentIndex: 1 },
  ),
};

let unmountReader: (() => void) | undefined;
let removeRun: (() => void) | undefined;
// The reader goes first: one still mounted when the run is taken away redraws a frame later without it.
afterEach(() => {
  unmountReader?.();
  unmountReader = undefined;
  removeRun?.();
  removeRun = undefined;
});

function mountAt(pinnedUt: number) {
  const fixture = setupStreamFixture({ pinnedUt, suspendFrames: true });
  const { result, unmount } = renderHook(
    () => {
      const bodies = useCelestialBodies();
      const mun = bodies.find((b) => b.name === "Mun") ?? null;
      return {
        labels: useLivePhaseAngles(bodies.filter((b) => b.name !== "Kerbin")),
        reading: usePhaseAngle(mun),
      };
    },
    { wrapper: fixture.Provider },
  );
  unmountReader = unmount;
  act(() => {
    fixture.emit("trackingStation.bodies", SYSTEM, { validAt: 40 });
    fixture.emit("vessel.orbit", COAST, { validAt: 40 });
  });
  return { result, fixture };
}

describe("phase angles while the live run carries the orbit", () => {
  it.each([
    41, 100, 400,
  ])("marks every moon at game time %i, on an orbit observed at 40", async (at) => {
    removeRun = installRecordedRun("kerbin-coast");
    const { result } = mountAt(at);
    await waitFor(() => expect(result.current.reading?.value).toBeDefined());
    expect([...result.current.labels.keys()]).toEqual([2, 3]);
    expect(result.current.labels.get(2)).toBeCloseTo(
      normalizePhaseAngle(
        result.current.reading?.value?.magnitude ?? Number.NaN,
      ),
      1,
    );
    await act(async () => {});
  });

  it("keeps the marks drawn before the first run once that run lands", async () => {
    const { result, fixture } = mountAt(41);
    await waitFor(() => expect(result.current.labels.size).toBe(2));
    const before = result.current.labels.get(2) ?? Number.NaN;
    act(() => {
      removeRun = installRecordedRun("kerbin-coast");
      fixture.store.beginFrame();
    });
    await act(async () => {});
    expect(result.current.reading?.reckoning.status).toBe("available");
    expect([...result.current.labels.keys()]).toEqual([2, 3]);
    expect(result.current.labels.get(2)).toBeCloseTo(before, 1);
  });

  it("keeps the modelled angle beside the observed one", async () => {
    removeRun = installRecordedRun("kerbin-coast");
    const { result } = mountAt(400);
    await waitFor(() => expect(result.current.reading?.value).toBeDefined());
    const reading = result.current.reading;
    expect(reading?.reckoning.status).toBe("available");
    if (reading?.reckoning.status !== "available") return;
    expect(reading.reckoning.modelled.magnitude).toBeCloseTo(
      reading.value?.magnitude ?? Number.NaN,
      1,
    );
    await act(async () => {});
  });
});

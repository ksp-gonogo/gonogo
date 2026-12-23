import { PerfBudget, registerStockBodies } from "@ksp-gonogo/core";
import { Quality, Situation } from "@ksp-gonogo/sitrep-sdk";
import { type LiveRun, setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, renderHook, waitFor } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import recorded from "./__fixtures__/recorded/deorbit-through-air.json";
import { useLandingModel } from "./useLandingModel";

/*
 * A capsule with no engine after its deorbit burn, as the game published it
 * on a flight to splashdown: at apoapsis 138 km up on an orbit whose periapsis
 * is 24 km above the sea, and again 53 km up inside the air. Each reading
 * carries the game time the prediction, flown from that reading, has the
 * capsule reaching the sea. The game had it down at `splashedUt`.
 */
type Reading = typeof recorded.vacuum;

/** A live run from `reading` that ends where the prediction has the capsule come down. */
function runDownFrom(reading: Reading): LiveRun {
  return {
    startUt: reading.ut,
    endUt: reading.impactUt,
    endReason: "the craft reaches the ground",
    gaps: [],
    events: [],
    outcome: {
      kind: "impact",
      ut: reading.impactUt,
      latitude: -0.03,
      longitude: -21.9,
      speed: 8.3,
      bodyIndex: 1,
    },
    stateAt: () => undefined,
    spreadAt: () => undefined,
  };
}

/** A live run from `reading` that leaves the craft on its orbit. */
function runOnOrbitFrom(reading: Reading): LiveRun {
  return {
    startUt: reading.ut,
    endUt: reading.ut + 1800,
    endReason: "one orbit ahead",
    gaps: [],
    events: [],
    outcome: {
      kind: "orbit",
      ut: reading.ut + 1800,
      bodyIndex: 1,
      apoapsis: 138_000,
      periapsis: 24_000,
      inclination: 0.1,
    },
    stateAt: () => undefined,
    spreadAt: () => undefined,
  };
}

describe("LandingStatus on a deorbit whose periapsis is inside the air", () => {
  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
  });

  afterEach(async () => {
    setLiveRun(undefined);
    /* The widget asks for the craft's path again one second after the first ask, which is waited out while the tree is still mounted. */
    await act(() => new Promise((resolve) => setTimeout(resolve, 1000)));
  });

  function mountAt(reading: Reading, orbit: object = reading.orbit) {
    const stream = setupStreamFixture({
      pinnedUt: reading.ut,
      suspendFrames: true,
    });
    const hook = renderHook(() => useLandingModel(), {
      wrapper: stream.Provider,
    });
    act(() => {
      stream.emit("trackingStation.bodies", {
        bodies: [
          {
            name: "Kerbin",
            index: 1,
            parentIndex: 0,
            radius: 600_000,
            atmosphere: { depth: 70_000 },
            orbit: null,
          },
        ],
      });
      stream.emit("vessel.identity", {
        vesselId: "soak-x",
        name: "Soak X",
        vesselType: 0,
        situation: Situation.SubOrbital,
        parentBodyIndex: 1,
        launchUt: null,
      });
      stream.emit("vessel.orbit", orbit, { quality: Quality.Loaded });
      stream.emit("vessel.flight", reading.flight);
      stream.emit("vessel.surface", {
        biome: "Water",
        landedAt: null,
        heightFromTerrain: reading.flight.altitudeTerrain,
      });
      stream.emit("vessel.propulsion", {
        availableThrust: 0,
        currentThrust: 0,
        totalMass: 3,
        dryMass: 3,
      });
      stream.emit("comms.delay", { source: 0, oneWaySeconds: 0 });
    });
    return { stream, result: hook.result };
  }

  it.each([
    ["at apoapsis, above the air", recorded.vacuum],
    ["53 km up, inside the air", recorded.air],
  ])("counts down to where the live run has the capsule come down, %s", async (_where, reading) => {
    setLiveRun(runDownFrom(reading));
    const { result } = mountAt(reading);

    await waitFor(() =>
      expect(result.current.orbitImpactSeconds).not.toBeNull(),
    );
    expect(result.current.orbitImpactSeconds).toBeCloseTo(
      reading.impactUt - reading.ut,
      3,
    );
    /* The capsule was down within two seconds of that. */
    expect(Math.abs(reading.impactUt - recorded.splashedUt)).toBeLessThan(2);
    await act(async () => {});
  });

  it("takes up a landing the run gains after the widget is on screen", async () => {
    const { stream, result } = mountAt(recorded.vacuum);
    expect(result.current.orbitImpactSeconds).toBeNull();
    setLiveRun(runDownFrom(recorded.vacuum));
    act(() => stream.emitFrame());
    await waitFor(() =>
      expect(result.current.orbitImpactSeconds).not.toBeNull(),
    );
    await act(async () => {});
  });

  it("gives no time while the run leaves the craft on its orbit", async () => {
    setLiveRun(runOnOrbitFrom(recorded.vacuum));
    const { result } = mountAt(recorded.vacuum);
    await act(async () => {});
    expect(result.current.orbitImpactSeconds).toBeNull();
  });

  it("gives no time to a craft on an orbit clear of the air, whatever the run has", async () => {
    setLiveRun(runDownFrom(recorded.vacuum));
    const { result } = mountAt(recorded.vacuum, {
      ...recorded.vacuum.orbit,
      sma: 738_000,
      ecc: 0.0001,
      patches: undefined,
    });
    await act(async () => {});
    expect(result.current.orbitImpactSeconds).toBeNull();
  });
});

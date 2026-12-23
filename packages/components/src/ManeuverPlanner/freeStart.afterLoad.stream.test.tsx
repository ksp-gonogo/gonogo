import { DashboardItemContext } from "@ksp-gonogo/core";
import { Quality } from "@ksp-gonogo/sitrep-sdk";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { ManeuverPlannerComponent } from "./index";

/*
 * The view is pinned, so every sample's countdown is the game's own at the same
 * instant and an unchanged burn moment prints an unchanged "Burn in". The
 * periapsis instants are the ones a 100 x 100 km Kerbin orbit reported on a
 * coasting craft, one sample about every eleven seconds: the eccentricity is
 * too small for the elements to fix where the periapsis is, so it wanders.
 */
const PERIOD = 1958;
const WANDERING_PE = [1697, 1803, 1760, 1744, 1803, 1723];

function mount(delaySeconds = 0) {
  const fixture = setupStreamFixture({
    pinnedUt: 90_000,
    suspendFrames: true,
    delaySeconds,
  });
  render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "mnv-free" }}>
        <ManeuverPlannerComponent
          id="mnv-free"
          config={{ defaultPreset: "hohmann-to-altitude" }}
        />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("trackingStation.bodies", {
      bodies: [{ index: 1, name: "Kerbin", radius: 600_000 }],
    });
  });
  return fixture;
}

function sample(
  fixture: ReturnType<typeof mount>,
  timeToPe: number,
  ecc = 0.0001,
  at = 90_000,
  timelineEpoch = 0,
) {
  act(() => {
    fixture.emit(
      "vessel.orbit",
      {
        referenceBodyIndex: 1,
        sma: 700_000,
        ecc,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: at,
        mu: 3.5316e12,
        timeToAp: (timeToPe + PERIOD / 2) % PERIOD,
        timeToPe,
        horizon: ANALYTIC_UNBOUNDED_HORIZON,
      },
      { quality: Quality.Loaded, validAt: at, timelineEpoch },
    );
  });
}

function burnIns(): string[] {
  return screen
    .getAllByText("Burn in")
    .map((label) => label.nextElementSibling?.textContent ?? "");
}

const SAVED_AT = 10_000;

/** The plan made at 90 000, then a quickload to the save made at 10 000 on the same orbit. */
async function planThenLoadBack(delaySeconds: number) {
  const fixture = mount(delaySeconds);
  sample(fixture, 300, 0.0001, 9_000);
  for (const pe of WANDERING_PE) sample(fixture, pe);
  await waitFor(() => expect(burnIns()).toHaveLength(2));
  act(() => {
    fixture.transport.emitRaw({
      type: "game-state",
      state: "loading",
      scene: "FLIGHT",
    } as never);
    for (const topic of ["vessel.orbit", "trackingStation.bodies"]) {
      fixture.transport.emitRaw({
        type: "event",
        topic,
        name: "timeline-reset",
        keptThroughUt: SAVED_AT,
        meta: makeMeta({ timelineEpoch: 1, validAt: SAVED_AT }),
      } as never);
    }
    fixture.emitFrame();
    fixture.transport.emitRaw({
      type: "game-state",
      state: "ready",
      scene: "FLIGHT",
    } as never);
    fixture.emit(
      "trackingStation.bodies",
      { bodies: [{ index: 1, name: "Kerbin", radius: 600_000 }] },
      { timelineEpoch: 1, validAt: SAVED_AT },
    );
    fixture.scrubTo(SAVED_AT);
  });
  for (const pe of WANDERING_PE) sample(fixture, pe, 0.0001, SAVED_AT, 1);
  await waitFor(() => expect(burnIns()).toHaveLength(2));
  return { after: burnIns() };
}

describe("a free Hohmann start after a quickload to long before it was planned", () => {
  it("is within one orbit of now with no signal delay", async () => {
    const { after } = await planThenLoadBack(0);
    expect(after[0]).toMatch(/^\d+(min|s)/);
  });

  it("is within one orbit of now under a signal delay", async () => {
    const { after } = await planThenLoadBack(30);
    expect(after[0]).toMatch(/^\d+(min|s)/);
  });
});

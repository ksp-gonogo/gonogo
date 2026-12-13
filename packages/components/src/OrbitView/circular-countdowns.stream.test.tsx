import { DashboardItemContext } from "@ksp-gonogo/core";
import { Quality } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { OrbitViewComponent } from "./index";

/** The readout beside `label`; the diagram labels its apsides with the same words. */
function rowText(label: string): string {
  const labelCell = screen
    .getAllByText(label, { exact: true })
    .find((el) => !(el instanceof SVGElement));
  return labelCell?.nextElementSibling?.textContent?.trim() ?? "";
}

/**
 * On a circular orbit the apsides have no place: which way periapsis points is
 * rounding noise that moves from one sample to the next, and a countdown to it
 * leaps about with it.
 */
describe("Orbit View countdowns to the apsides", () => {
  it.each([
    { ecc: 0.0000002, shown: false },
    { ecc: 0.001, shown: true },
  ])("at eccentricity $ecc are shown: $shown", async ({ ecc, shown }) => {
    const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "ov-circular" }}>
          <OrbitViewComponent id="ov-circular" w={9} h={18} />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("trackingStation.bodies", {
        bodies: [{ name: "Kerbin", index: 1, radius: 600000 }],
      });
      fixture.emit(
        "vessel.orbit",
        {
          referenceBodyIndex: 1,
          sma: 850000,
          ecc,
          inc: 0,
          lan: 0,
          argPe: 137,
          mu: 3.5316e12,
          horizon: ANALYTIC_UNBOUNDED_HORIZON,
          meanAnomalyAtEpoch: 1,
          epoch: 10,
        },
        { quality: Quality.OnRails },
      );
    });

    await waitFor(() => expect(rowText("Ap")).toContain("km"));
    for (const row of ["t-Ap", "t-Pe"]) {
      if (shown) expect(rowText(row), row).toMatch(/\d+\s*(min|s)/);
      else expect(rowText(row), row).toBe(NULL_DISPLAY);
    }
    // The diagram marks the apsides on the same condition.
    const marks = screen
      .queryAllByText(/^(Ap|Pe)$/)
      .filter((el) => el instanceof SVGElement);
    expect(marks).toHaveLength(shown ? 2 : 0);
    // The period is a property of the whole orbit, so it is shown either way.
    expect(rowText("T")).toContain("min");
    await act(async () => {});
  });
});

import { DashboardItemContext } from "@ksp-gonogo/core";
import { Quality } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { OrbitViewComponent } from "./index";

/** "packed" claims the orbit exists and the craft is loaded, so only the reason that names the loaded case may say it. */

const EARTH = {
  index: 1,
  name: "Earth",
  gravParameter: 3.986e14,
  radius: 6371000,
  atmosphere: { depth: 140000, hasOxygen: true, seaLevelPressure: 101.3 },
};

const HIGH_CIRCULAR = 6371000 + 400000;

function scene(
  orbit: Record<string, unknown>,
  quality: Quality = Quality.OnRails,
  situation = 3,
) {
  const fixture = setupStreamFixture({
    pinnedUt: 10,
    suspendFrames: true,
  });
  render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "ov-nos" }}>
        <OrbitViewComponent id="ov-nos" w={9} h={18} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("trackingStation.bodies", { bodies: [EARTH] });
    fixture.emit("vessel.identity", {
      vesselId: "ov-nos-vessel",
      name: "Test Vessel",
      vesselType: 0,
      situation,
      parentBodyIndex: 1,
    });
    fixture.emit(
      "vessel.orbit",
      {
        referenceBodyIndex: 1,
        sma: HIGH_CIRCULAR,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 10,
        horizon: ANALYTIC_UNBOUNDED_HORIZON,
        mu: 3.986e14,
        ...orbit,
      },
      { quality },
    );
  });
}

describe("OrbitView's empty sentence follows the reason the conic withdrew", () => {
  it("gives a craft under physics no empty sentence at all: its orbit is drawn", () => {
    scene({}, Quality.Loaded);

    expect(screen.queryByText(/No orbital data|packed/)).toBeNull();
  });

  it("does not say packed for a coast inside the air", () => {
    scene({ sma: 6371000 + 60000 });

    expect(screen.queryByText(/packed/)).toBeNull();
    expect(screen.getByText("No orbital data")).toBeInTheDocument();
  });

  it("does not say packed past the predicted SOI transition while the wire still reports this patch, and says there is no orbital data, since the orbit is not carried to the end of the patch", () => {
    scene({ encounter: { transitionUt: 5 } });

    expect(screen.queryByText(/packed/)).toBeNull();
    expect(screen.getByText("No orbital data")).toBeInTheDocument();
  });

  it("draws the orbit, and no empty sentence at all, for an analytic coast above the air", () => {
    // The control: without it every assertion above would also pass on a widget that had stopped drawing anything.
    scene({});

    expect(screen.queryByText(/No orbital data|packed/)).toBeNull();
  });

  it("draws no diagram when the orbit's argument of periapsis is not reported, rather than turning it to zero", () => {
    scene({ argPe: null });

    expect(document.querySelector("svg")).toBeNull();
    // The figures come from the other elements, so they stand and nothing claims the orbit is missing.
    expect(screen.queryByText("No orbital data")).toBeNull();
  });

  it.each([
    [0, "Landed"],
    [1, "Splashed"],
    [2, "On the pad"],
  ])("names a craft at rest in the status pill instead of drawing its frozen orbit (situation %i)", (situation, sentence) => {
    scene({ ecc: 0.2 }, Quality.OnRails, situation);

    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(screen.queryByText(/Sub-orbital|SUB-O/)).toBeNull();
    expect(screen.queryByText("Pe")).toBeNull();
    expect(screen.getByText("equator")).toBeInTheDocument();
  });

  it("keeps the periapsis row for the same orbit on a craft in flight", () => {
    scene({ ecc: 0.2 }, Quality.OnRails, 5);

    expect(screen.getByText("Pe")).toBeInTheDocument();
  });
});

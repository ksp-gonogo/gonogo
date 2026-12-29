import { ContributionsProvider, WidgetMetaContext } from "@ksp-gonogo/core";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { skipOrbitStatesGap } from "../test/skipOrbitStatesGap";
import { TrackingStationComponent } from "./index";
import "./vesselOrbitsContribution";

/** A second press on a body switches the picture to it, and the body is then in the middle of it, however the view had been moved. */

skipOrbitStatesGap();

const META = {
  componentId: "tracking-station",
  contributionSlots: ["tracking-station.entities"] as const,
};

const orbit = (sma: number, meanAnomalyAtEpoch = 0) => ({
  sma,
  ecc: 0,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch,
  epoch: 0,
});

/* With motion reduced a change of view is applied at once. */
beforeEach(() => {
  const spy = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("reduce"),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
  onTestFinished(() => spy.mockRestore());
});

/** `onPad` is a craft with no orbit to draw, which leaves a body with nothing orbiting it alone in its own picture. */
function mountScene(frame: string, { onPad = false } = {}) {
  const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
  const view = render(
    <fixture.Provider>
      <WidgetMetaContext.Provider value={META}>
        <ContributionsProvider>
          <TrackingStationComponent
            config={{ frame } as never}
            id="sv-centre"
            w={10}
            h={14}
          />
        </ContributionsProvider>
      </WidgetMetaContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("trackingStation.bodies", {
      bodies: [
        {
          index: 0,
          name: "Kerbol",
          parentIndex: null,
          radius: 261_600_000,
          gravParameter: 1.1723328e18,
          orbit: null,
        },
        {
          index: 1,
          name: "Kerbin",
          parentIndex: 0,
          radius: 600_000,
          gravParameter: 3.5316e12,
          sphereOfInfluence: 84_159_286,
          orbit: orbit(13_599_840_256, 3.14),
        },
        {
          index: 2,
          name: "Mun",
          parentIndex: 1,
          radius: 200_000,
          gravParameter: 6.5138398e10,
          sphereOfInfluence: 2_429_559,
          orbit: orbit(12_000_000, 1.7),
        },
        {
          index: 3,
          name: "Duna",
          parentIndex: 0,
          radius: 320_000,
          gravParameter: 3.0136321e11,
          sphereOfInfluence: 47_921_949,
          orbit: orbit(20_726_155_264, 1),
        },
      ],
    });
    fixture.emit("vessel.identity", {
      vesselId: "v-active",
      name: "Active Craft",
      vesselType: 0,
      situation: onPad ? 4 : 3,
      parentBodyIndex: 1,
    });
    if (onPad) return;
    fixture.emit("vessel.orbit", {
      referenceBodyIndex: 1,
      ...orbit(3_000_000),
      mu: 3.5316e12,
      horizon: { kind: 1, trajectoryKind: 1 },
    });
  });
  return view;
}

/** Where the middle of the diagram's view sits, in plot units from the frame body. */
function viewCentre(container: HTMLElement): [number, number] {
  const box = container
    .querySelector('svg[aria-label^="System view around"]')
    ?.getAttribute("viewBox")
    ?.split(" ")
    .map(Number) as [number, number, number, number];
  return [box[0] + box[2] / 2, box[1] + box[3] / 2];
}

async function pressTwice(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name })).toHaveAttribute(
      "aria-pressed",
      "true",
    ),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

const focusVessel = () => screen.findByRole("button", { name: "Focus vessel" });

function expectCentred(container: HTMLElement) {
  const [x, y] = viewCentre(container);
  expect(x).toBeCloseTo(0, 6);
  expect(y).toBeCloseTo(0, 6);
}

describe("TrackingStation: switching to a body centres it", () => {
  it("centres a moon switched to while the view was following the craft", async () => {
    const { container } = mountScene("auto");
    fireEvent.click(await focusVessel());

    await pressTwice("Mun");

    await waitFor(() => expectCentred(container));
    expect(await focusVessel()).toHaveAttribute("aria-pressed", "false");
  });

  it("draws a body with nothing orbiting it at the middle, with the ways back", async () => {
    const { container } = mountScene("auto", { onPad: true });

    await pressTwice("Mun");

    expect(
      await screen.findByRole("group", { name: "System view around Mun" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mun" })).toBeInTheDocument();
    expect(screen.queryByText(/No bodies orbiting/)).toBeNull();
    expectCentred(container);
    expect(
      screen.getByRole("button", { name: "Reset view" }),
    ).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "System view" }));
    });
    expect(
      await screen.findByRole("group", { name: "System view around Kerbol" }),
    ).toBeInTheDocument();
  });

  it("centres a planet switched to from a moved view of a frame chosen in the settings", async () => {
    const { container } = mountScene("Kerbol");
    fireEvent.click(await focusVessel());
    fireEvent.click(await focusVessel());
    expect(Math.hypot(...viewCentre(container))).toBeGreaterThan(1);

    await pressTwice("Duna");

    await waitFor(() => expectCentred(container));
  });

  it("centres the body already at the middle of the frame when it is pressed again from a moved view", async () => {
    const { container } = mountScene("auto");
    fireEvent.click(await focusVessel());
    fireEvent.click(await focusVessel());
    expect(Math.hypot(...viewCentre(container))).toBeGreaterThan(1);

    await pressTwice("Kerbin");

    await waitFor(() => expectCentred(container));
  });
});

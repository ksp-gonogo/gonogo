import { clearActionHandlers, DashboardItemContext } from "@ksp-gonogo/core";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { ExperimentsComponent } from "./index";

afterEach(() => clearActionHandlers());

function mountWithTotal() {
  const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "held-tip" }}>
        <ExperimentsComponent id="held-tip" w={6} h={7} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("science.experiments", [
      { subjectId: "mysteryGoo@KerbinSrfLanded", dataAmount: 7.5 },
    ]);
    fixture.emit("science.instruments", [
      {
        partId: "77",
        partName: "Mystery Goo™ Containment Unit",
        experimentId: "mysteryGoo",
        deployed: false,
        inoperable: false,
        rerunnable: false,
        holdsData: true,
      },
    ]);
  });
  return fixture;
}

/** The pointer arriving on an element and moving over it, which is what readies and then times a tip. */
function pointAt(element: HTMLElement) {
  fireEvent.pointerEnter(element);
  fireEvent.pointerMove(element);
}

const openTips = () =>
  [...document.querySelectorAll("[data-tooltip-tip]")].map(
    (t) => t.textContent,
  );

describe("Experiments: the stored-data total's tooltips", () => {
  it("opens only the held tip on a held figure, so nothing sits over it", async () => {
    const fixture = mountWithTotal();
    act(() => {
      fixture.store.setTransportConnected(false);
      fixture.store.beginFrame();
    });

    await screen.findByText(/7\.5/);
    pointAt(document.querySelector("[data-figure]") as HTMLElement);

    await waitFor(() =>
      expect(openTips()).toEqual([expect.stringMatching(/^OFFLINE, as of /)]),
    );
  });

  it("opens the meaning of the figure while it is current", async () => {
    mountWithTotal();

    await screen.findByText(/7\.5/);
    pointAt(
      document.querySelector(
        "[data-tooltip='Total stored science data (mits)']",
      ) as HTMLElement,
    );

    await waitFor(() =>
      expect(openTips()).toEqual(["Total stored science data (mits)"]),
    );
  });
});

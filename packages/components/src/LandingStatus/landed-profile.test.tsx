import { DashboardItemContext, registerStockBodies } from "@ksp-gonogo/core";
import { Situation } from "@ksp-gonogo/sitrep-sdk";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { LandingStatusComponent } from "./index";

const KERBIN = {
  index: 1,
  name: "Kerbin",
  radius: 600_000,
  gravParameter: 3.5316e12,
  hasAtmosphere: true,
  maxAtmosphere: 70_000,
  parentIndex: 0,
  orbit: null,
};

/** The landing prediction under a parachute, and the one made for the same capsule on the ground with its canopy gone. */
const UNDER_CHUTE = {
  terminalVelocity: 8.5,
  projectedTouchdownSpeed: 8.4,
  touchdownLimit: 12,
  predictedSlopeAngle: 2,
};
const CANOPY_GONE = {
  terminalVelocity: 40,
  projectedTouchdownSpeed: 36,
  touchdownLimit: 12,
  predictedSlopeAngle: 40,
};

let restore: () => void;
beforeEach(() => {
  restore = installSizedResizeObserver({ w: 720, h: 640 });
  registerStockBodies();
});
afterEach(() => restore());

async function parachuteLanding() {
  const fixture = setupStreamFixture({ suspendFrames: true, pinnedUt: 100 });
  const view = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "landed" }}>
        <WidgetContributions Widget={LandingStatusComponent}>
          <LandingStatusComponent id="landed" w={14} h={24} />
        </WidgetContributions>
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  const sample = async (
    t: number,
    situation: number,
    height: number,
    sink: number,
    landing: object | null,
  ) => {
    await act(async () => {
      const at = { validAt: t };
      fixture.emit(
        "vessel.identity",
        {
          vesselId: "capsule",
          name: "Capsule",
          vesselType: 0,
          situation,
          parentBodyIndex: KERBIN.index,
        },
        at,
      );
      fixture.emit("vessel.landing", landing, at);
      fixture.emit(
        "vessel.flight",
        {
          altitudeAsl: 70 + height,
          altitudeTerrain: height,
          verticalSpeed: -sink,
          surfaceSpeed: sink,
        },
        at,
      );
    });
  };
  await act(async () => {
    fixture.emit(
      "trackingStation.bodies",
      { bodies: [KERBIN] },
      { validAt: 0 },
    );
  });
  await sample(90, Situation.Flying, 60, 8.5, UNDER_CHUTE);
  await sample(96, Situation.Flying, 9, 8.5, UNDER_CHUTE);
  const layer = (id: string) =>
    view.container.querySelector(`[data-plot-layer="${id}"]`)?.textContent ??
    null;
  return { sample, layer, view };
}

describe("the descent profile once the craft is down", () => {
  it.each([
    ["landed", Situation.Landed],
    ["splashed", Situation.Splashed],
  ])("keeps the held touchdown speed and drops the urgency on a %s craft", async (_, down) => {
    const { sample, layer, view } = await parachuteLanding();
    await waitFor(() => expect(layer("urgency")).not.toBeNull());

    await sample(97, down, 0.3, 0.01, CANOPY_GONE);

    // The plot writes whole m/s, as it does in flight.
    await waitFor(() =>
      expect(layer("touchdown")).toMatch(/^TOUCHDOWN SPEED9\sm\/s$/),
    );
    expect(layer("urgency")).toBeNull();
    expect(visibleText(view.container)).not.toContain("URGENT");
    expect(visibleText(view.container)).not.toContain("DIVERT");
    await act(async () => {});
  });

  it.each([
    ["landed", Situation.Landed],
    ["splashed", Situation.Splashed],
  ])("writes one touchdown speed and no urgency on the last picture of a %s craft sent no prediction", async (_, down) => {
    const { sample, layer, view } = await parachuteLanding();
    await waitFor(() => expect(layer("urgency")).not.toBeNull());
    const profile = () =>
      view.container.querySelector('[data-plot-subject="descent-profile"]')
        ?.innerHTML ?? "";
    expect(profile()).toContain("terminal; ");

    await sample(97, down, 0.3, 0.01, null);

    await waitFor(() => expect(layer("urgency")).toBeNull());
    expect(
      view.container.querySelectorAll('[data-plot-layer="touchdown"]'),
    ).toHaveLength(1);
    expect(layer("touchdown")).toMatch(/^TOUCHDOWN SPEED9\sm\/s$/);
    expect(profile()).not.toContain("terminal; ");
    await act(async () => {});
  });
});

describe("what is said of the fall once it is over", () => {
  /** A capsule on the water still bobs, so its vertical speed is not zero. */
  const BOB = 0.4;
  const TOLD = [
    ["with a terminal velocity", CANOPY_GONE],
    ["with none", { predictedSlopeAngle: 2 }],
  ] as const;

  it.each(
    TOLD.flatMap(([told, landing]) =>
      [
        ["landed", Situation.Landed] as const,
        ["splashed", Situation.Splashed] as const,
      ].map(([word, down]) => [word, told, down, landing] as const),
    ),
  )("says nothing of it on a %s craft %s", async (_, __, down, landing) => {
    const { sample, layer, view } = await parachuteLanding();
    await waitFor(() => expect(layer("urgency")).not.toBeNull());

    await sample(97, down, 0.3, BOB, landing);

    await waitFor(() => expect(layer("urgency")).toBeNull());
    const said = visibleText(view.container);
    expect(said).not.toContain("Atmospheric descent");
    expect(said).not.toContain("drag");
    expect(said).not.toContain("NO SITE");
    for (const id of ["decelerating", "drag", "settle"]) {
      expect(layer(id), id).toBeNull();
    }
    const profile =
      view.container.querySelector('[data-plot-subject="descent-profile"]')
        ?.innerHTML ?? "";
    expect(profile).not.toContain("DECELERATING");
    expect(profile).not.toContain("SETTLES");
    expect(profile).not.toMatch(/(above|below) terminal|decelerating/);
    await act(async () => {});
  });
});

describe("the way round the descent profile is drawn", () => {
  it("has a slower craft nearer the right edge, and the touchdown speed clear of the upright line at the left", async () => {
    const { sample, view } = await parachuteLanding();
    const craft = () =>
      Number(
        view.container
          .querySelector(
            '[data-plot-subject="descent-profile"] [data-plot-layer="vessel"]',
          )
          ?.getAttribute("cx"),
      );
    await sample(97, Situation.Flying, 40, 30, UNDER_CHUTE);
    const fast = craft();
    await sample(98, Situation.Flying, 20, 12, UNDER_CHUTE);
    await waitFor(() => expect(craft()).not.toBe(fast));
    const slower = craft();
    // The fastest thing drawn sets the range, so the slow craft is read against a range its own speed does not set.
    await sample(99, Situation.Flying, 9, 2, UNDER_CHUTE);
    await waitFor(() => expect(craft()).not.toBe(slower));
    expect(craft()).toBeGreaterThan(slower);

    const words = view.container.querySelector('[data-plot-layer="touchdown"]');
    expect(words?.getAttribute("text-anchor")).toBe("end");
    await act(async () => {});
  });
});

/** The lowest part survives less than the parachute brings it down at, and the game still has the craft whole. */
const HARD_UNDER_CHUTE = {
  ...UNDER_CHUTE,
  touchdownLimit: 7,
  sampleSource: "sub-vessel",
};

describe("the site verdict once the craft is down", () => {
  it.each([
    ["landed", Situation.Landed],
    ["splashed", Situation.Splashed],
  ])("gives no DIVERT to a %s craft that is still being sent a site", async (_, down) => {
    const { sample, view } = await parachuteLanding();
    await sample(97, Situation.Flying, 5, 8.6, HARD_UNDER_CHUTE);
    await waitFor(() =>
      expect(visibleText(view.container)).toContain("DIVERT"),
    );

    await sample(98, down, 0.3, 0.01, HARD_UNDER_CHUTE);

    await waitFor(() =>
      expect(visibleText(view.container)).not.toContain("DIVERT"),
    );
    expect(visibleText(view.container)).toMatch(/LANDED|SPLASHED/);
    await act(async () => {});
  });
});

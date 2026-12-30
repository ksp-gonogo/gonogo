import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
} from "@ksp-gonogo/core";
import { setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, expect, it } from "vitest";
import {
  type RigFixture,
  startRigReplay,
  wireFixture,
} from "../test/replayRig";
import { settlePathRequest } from "../test/settlePathRequest";
import {
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { LandingStatusComponent } from "./index";

settlePathRequest();

/** The speed the prediction showed all the way through the recorded opening, m/s. */
const PREDICTED = 6.5;

/**
 * The recording with the limit the craft has hanging under its canopy, which it
 * was made too early to carry: that of the engine it hung on, 7 m/s.
 */
function withHangingLimit(recorded: RigFixture): RigFixture {
  return {
    frames: recorded.frames.map((raw) => {
      const frame = JSON.parse(raw);
      const chute = frame.payload?.parachuteDeployment;
      if (frame.topic !== "vessel.landing" || !chute || chute === "stowed") {
        return raw;
      }
      frame.payload.touchdownLimitUnderParachutes = 7;
      return JSON.stringify(frame);
    }),
  };
}

afterEach(() => act(() => setLiveRun(undefined)));

it("stays out of URGENT while the craft swings under its opening canopy", async () => {
  const restore = installSizedResizeObserver({ w: 720, h: 640 });
  registerStockBodies();
  const replay = startRigReplay(
    withHangingLimit(wireFixture("landing-canopy-open")),
  );
  act(() =>
    setLiveRun({
      startUt: 0,
      endUt: 1e9,
      endReason: "the craft reaches the ground",
      gaps: [],
      events: [],
      outcome: {
        kind: "impact",
        ut: 77_650,
        latitude: 0,
        longitude: 0,
        speed: PREDICTED,
        bodyIndex: 1,
      },
      stateAt: () => undefined,
      spreadAt: () => undefined,
    }),
  );
  const { container, unmount } = render(
    <replay.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "rig" }}>
        <WidgetContributions Widget={LandingStatusComponent}>
          <LandingStatusComponent id="rig" w={14} h={24} />
        </WidgetContributions>
      </DashboardItemContext.Provider>
    </replay.Provider>,
  );
  const tiers = new Set<string>();
  let divert = false;
  for (let s = 0; s <= Math.ceil(replay.duration); s += 0.25) {
    for (const b of PerfBudget.getAll()) b.reset();
    await act(async () => {
      replay.advanceTo(s);
      await new Promise((r) => setTimeout(r, 60));
    });
    const tier = container
      .querySelector('[data-plot-layer="urgency"]')
      ?.textContent?.trim();
    if (tier) tiers.add(tier);
    divert ||= /DIVERT/.test(visibleText(container));
  }
  unmount();
  restore();
  expect([...tiers]).toEqual(["CAUTION"]);
  expect(divert).toBe(false);
}, 300_000);

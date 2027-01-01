import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
} from "@ksp-gonogo/core";
import {
  registerCoreReckoners,
  runFromRelay,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, cleanup, render } from "@ksp-gonogo/test-utils";
import {
  expectNoA11yViolations,
  visibleText,
} from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { settlePathRequest } from "../test/settlePathRequest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  flushResizeObservers,
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import {
  entryScene,
  type FlownEntry,
  type SceneOptions,
} from "./__fixtures__/entry/entryScene";
import { FLIGHTS } from "./__fixtures__/entry/flights";
import { LandingStatusComponent } from "./index";

settlePathRequest();

const { kerbin: KERBIN, noChutes: NO_CHUTES, burnsUp: BURNS_UP } = FLIGHTS;

const HOTTEST = KERBIN.run.peakHeat?.ut ?? 0;
const PART = KERBIN.run.events?.find((e) => e.kind === "parachute")?.ut ?? 0;

/** Seconds into the flight the craft is first below a height. */
const below = (flown: FlownEntry, altitude: number) => {
  const i = flown.run.columns.altitudeAsl.findIndex((a) => a < altitude);
  return flown.run.columns.t[i];
};

describe("LandingStatus through an entry", () => {
  let restoreResizeObserver: () => void;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    registerCoreReckoners();
    restoreResizeObserver = installSizedResizeObserver({ w: 500, h: 720 });
  });

  afterEach(() => {
    act(() => setLiveRun(undefined));
    restoreResizeObserver();
  });

  async function show(
    flown: FlownEntry,
    options: SceneOptions,
    { w = 14, h = 24, predicted = true } = {},
  ) {
    const scene = entryScene(flown, options);
    const stream = setupStreamFixture({
      pinnedUt: scene.ut,
      suspendFrames: true,
    });
    if (predicted) setLiveRun(runFromRelay(scene.run));
    const { container } = render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land-entry" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="land-entry" w={w} h={h} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await flushResizeObservers();
    act(() => {
      for (const e of scene.emits)
        stream.transport.emit(e.channel, e.value, { validAt: e.at });
      if (options.heard !== undefined)
        stream.store.setTransportConnected(false);
      stream.emitFrame();
    });
    await flushResizeObservers();
    act(() => stream.emitFrame());
    return { container, text: visibleText() };
  }

  const TODAYS = ["Touchdown view", "Touchdown site", "Cross-section"];

  it("gives the plots to the way down above 10 km, with the rows of what is coming", async () => {
    const { text, container } = await show(KERBIN, { at: HOTTEST - 30 });
    expect(text).toContain("Descent profile");
    for (const title of TODAYS) expect(text).not.toContain(title);
    expect(text).toContain("Entry (predicted)");
    expect(text).toMatch(/Peak heat.*Heat Shield.*of limit · in \d/s);
    expect(text).toMatch(/Entry load.*at \d+\s*km · in/s);
    expect(text).toContain("Chutes part open");
    expect(text).toContain("Chutes full");
    await expectNoA11yViolations(container);
  });

  it("is today's four plots below 10 km, with no entry rows", async () => {
    const { text } = await show(KERBIN, { at: below(KERBIN, 9_500) });
    for (const title of [...TODAYS, "Descent profile"])
      expect(text).toContain(title);
    expect(text).not.toContain("Way down");
    expect(text).not.toContain("Peak heat");
  });

  it("drops the word predicted from the heading once a row has been received, and marks the rest", async () => {
    const { text, container } = await show(KERBIN, { at: PART + 5 });
    expect(text).not.toContain("Entry (predicted)");
    expect(text).toMatch(/Chutes part open.*ago/s);
    expect(
      container.querySelectorAll('[data-reckoning-mark="modelled"]').length,
    ).toBeGreaterThan(0);
  });

  it("keeps the plots and gives no figure for a row with no prediction", async () => {
    const { text, container } = await show(
      KERBIN,
      { at: HOTTEST - 30 },
      { predicted: false },
    );
    expect(text).toContain("Descent profile");
    expect(container.querySelector("[data-entry-plots]")).not.toBeNull();
    expect(text).not.toMatch(/Peak heat\s*0/);
    expect(text).not.toContain("TO TOUCHDOWN");
  });

  it("says how long ago a predicted moment was while nothing is heard of the craft", async () => {
    const { text } = await show(KERBIN, {
      at: HOTTEST + 20,
      heard: HOTTEST - 40,
    });
    expect(text).toMatch(/Peak heat.*of limit · \d+s ago/s);
    expect(text).toContain("Entry (predicted)");
  });

  it("stands while nothing is heard of the craft, below 10 km and past its predicted landing", async () => {
    const landsAt = KERBIN.run.outcome?.ut ?? 0;
    for (const at of [below(KERBIN, 5_000), landsAt + 20]) {
      const { text, container } = await show(KERBIN, {
        at,
        heard: HOTTEST - 40,
      });
      expect(container.querySelector("[data-entry-plots]")).not.toBeNull();
      for (const title of TODAYS) expect(text).not.toContain(title);
      expect(text).toMatch(/Chutes part open.*ago/s);
      cleanup();
    }
  });

  it("has no parachute rows on a craft without any", async () => {
    const { text } = await show(NO_CHUTES, { at: 60 });
    expect(text).toContain("Peak heat");
    expect(text).not.toContain("Chutes");
  });

  it("says how far past its limit a part goes on a craft that burns up", async () => {
    const { text } = await show(BURNS_UP, { at: 15 });
    const share = Number(/(\d+)\s*% of limit/.exec(text)?.[1]);
    expect(share).toBeGreaterThan(100);
  });

  it("keeps the rows alone on a tile too narrow for plots", async () => {
    const { text, container } = await show(
      KERBIN,
      { at: HOTTEST - 30 },
      { w: 6, h: 10 },
    );
    expect(text).toContain("Entry (predicted)");
    expect(container.querySelector("[data-entry-plots]")).toBeNull();
    expect(text).not.toContain("Way down");
  });
});

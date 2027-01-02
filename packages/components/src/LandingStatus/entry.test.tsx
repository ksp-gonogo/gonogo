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
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, cleanup, render } from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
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

  const TODAYS = ["Touchdown view", "Touchdown site", "Side view"];

  it("gives the plots to the way down above 10 km, with the rows of what is coming", async () => {
    const { text, container } = await show(KERBIN, { at: HOTTEST - 30 });
    expect(text).toContain("Descent profile");
    for (const title of TODAYS) expect(text).not.toContain(title);
    expect(text).toContain("Entry (predicted)");
    expect(text).toMatch(/Peak heat.*Heat Shield.*of limit · in \d/s);
    expect(text).toMatch(/Entry load.*at \d+\s*km · in/s);
    expect(text).toContain("Chutes semi-deployed");
    expect(text).toContain("Chutes deployed");
    await expectNoA11yViolations(container);
  });

  it("leaves the parachutes and the touchdown out on a pass that skips out of the air, and has them on the one it lands on", async () => {
    const { text } = await show(FLIGHTS.skipThenLands, { at: 20 });
    expect(text).toContain("Descent profile");
    expect(text).toContain("Peak heat");
    expect(text).not.toContain("Chutes");
    expect(text).not.toContain("TOUCHDOWN SPEED");
    cleanup();
    const lands = await show(FLIGHTS.skipThenLands, { at: 1_520 });
    expect(lands.text).toContain("Chutes deployed");
    expect(lands.text).toContain("TOUCHDOWN SPEED");
  });

  it("is today's four plots below 10 km, with no entry rows", async () => {
    const { text } = await show(KERBIN, { at: below(KERBIN, 9_500) });
    for (const title of [...TODAYS, "Descent profile"])
      expect(text).toContain(title);
    expect(text).not.toContain("Trajectory");
    expect(text).not.toContain("Peak heat");
  });

  it("drops the word predicted from the heading once a row has been received, and marks the rest", async () => {
    const { text, container } = await show(KERBIN, { at: PART + 5 });
    expect(text).not.toContain("Entry (predicted)");
    expect(text).toMatch(/Chutes semi-deployed.*ago/s);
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
      expect(text).toMatch(/Chutes semi-deployed.*ago/s);
      cleanup();
    }
  });

  it("shows the peaks that went by before the screen joined, once the main screen sends them", async () => {
    const scene = entryScene(KERBIN, { at: PART + 5 });
    const joined = scene.ut - 2;
    const stream = setupStreamFixture({
      pinnedUt: scene.ut,
      suspendFrames: true,
    });
    let answer = () => {};
    const answered = new Promise<void>((done) => {
      answer = done;
    });
    stream.store.setHistorySource({
      request: async (topic, fromUt, toUt) => {
        await answered;
        return scene.emits
          .filter(
            (e) =>
              e.channel === topic &&
              e.at >= fromUt &&
              e.at <= toUt &&
              e.at < joined,
          )
          .map((e, seq) => ({
            validAt: e.at,
            epoch: 0,
            payload: e.value,
            meta: makeMeta({ validAt: e.at, seq }),
          }));
      },
    });
    setLiveRun(runFromRelay(scene.run));
    render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land-entry" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="land-entry" w={14} h={24} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await flushResizeObservers();
    const newest = new Map(scene.emits.map((e) => [e.channel, e]));
    act(() => {
      for (const e of scene.emits)
        if (e.at >= joined || newest.get(e.channel) === e)
          stream.transport.emit(e.channel, e.value, { validAt: e.at });
      stream.emitFrame();
    });
    await flushResizeObservers();
    expect(visibleText()).not.toMatch(
      new RegExp(`Peak heat[^${NULL_DISPLAY}]*of limit`),
    );

    await act(async () => {
      answer();
      await new Promise((done) => setTimeout(done, 0));
    });
    act(() => stream.emitFrame());
    await flushResizeObservers();
    expect(visibleText()).toMatch(/Peak heat.*Heat Shield.*of limit · .*ago/s);
    expect(visibleText()).toMatch(/Entry load\s*[\d.]+.*at \d+\s*km · .*ago/s);
  });

  it("keeps what it received through a resize that draws it anew, on a screen that keeps only what is read", async () => {
    const scene = entryScene(KERBIN, { at: HOTTEST + 40 });
    const stream = setupStreamFixture({
      pinnedUt: scene.ut,
      suspendFrames: true,
    });
    /* The main screen has yet to answer, so nothing thrown away can come back. */
    stream.store.setHistorySource({
      request: () => new Promise<never>(() => {}),
    });
    setLiveRun(runFromRelay(scene.run));
    /* Another key is another instance, which is what the dashboard makes of it in changing between grid and list. */
    const screenAt = (layout: "grid" | "list") => (
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land-entry" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent
              key={layout}
              config={{}}
              id="land-entry"
              w={14}
              h={24}
            />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>
    );
    const { rerender } = render(screenAt("grid"));
    await flushResizeObservers();
    const send = (wanted: (channel: string) => boolean) => {
      act(() => {
        for (const e of scene.emits)
          if (wanted(e.channel))
            stream.transport.emit(e.channel, e.value, { validAt: e.at });
        stream.emitFrame();
      });
    };
    /* The widget holds the flight once it knows there is air, so that comes first, as it does on a screen watching the way down. */
    const isBody = (channel: string) =>
      channel === "trackingStation.bodies" || channel === "vessel.identity";
    send(isBody);
    await flushResizeObservers();
    send((channel) => !isBody(channel));
    await flushResizeObservers();
    act(() => stream.emitFrame());
    expect(visibleText()).not.toContain("Entry (predicted)");

    for (const layout of ["list", "grid"] as const) {
      rerender(screenAt(layout));
      await flushResizeObservers();
      act(() => stream.emitFrame());
      await flushResizeObservers();
      expect(visibleText()).toContain("Entry");
      expect(visibleText()).not.toContain("Entry (predicted)");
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
    expect(text).not.toContain("Trajectory");
  });
});

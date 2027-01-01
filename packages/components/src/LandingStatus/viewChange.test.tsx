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
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settlePathRequest } from "../test/settlePathRequest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  flushResizeObservers,
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { entryScene } from "./__fixtures__/entry/entryScene";
import { FLIGHTS } from "./__fixtures__/entry/flights";
import { CHANGE_MS } from "./ChangingPlots";
import { LandingStatusComponent } from "./index";
import { SETTLED_MS } from "./useViewChange";

settlePathRequest();

const KERBIN = FLIGHTS.kerbin;
/** Seconds into the flight the craft is first below a height. */
const below = (altitude: number) =>
  KERBIN.run.columns.t[
    KERBIN.run.columns.altitudeAsl.findIndex((a) => a < altitude)
  ];

/** The entry's plots are 400 px wide and the board's 150, each with its heading above it. jsdom lays nothing out. */
function placeOf(this: HTMLElement): DOMRect {
  const wide = this.closest("[data-entry-plots]") !== null;
  if (this.closest("[data-moving-plot]")) {
    const px = (v: string) => Number.parseFloat(v) || 0;
    const { left, top, width, height } = this.style;
    return new DOMRect(px(left), px(top), px(width), px(height));
  }
  if (this.matches("[data-plot-square]"))
    return wide
      ? new DOMRect(40, 30, 400, 200)
      : new DOMRect(240, 330, 150, 150);
  if (this.matches("[data-plot-heading]"))
    return wide ? new DOMRect(40, 5, 400, 17) : new DOMRect(240, 305, 150, 17);
  return new DOMRect(0, 0, 500, 700);
}

describe("the change between the entry's plots and the ground's", () => {
  let undo: (() => void)[];
  let now: number;
  let queued: Map<number, FrameRequestCallback>;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    registerCoreReckoners();
    now = 10_000;
    queued = new Map();
    let id = 0;
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout"],
    });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((draw) => {
      id += 1;
      queued.set(id, draw);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((n) => {
      queued.delete(n);
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      placeOf,
    );
    undo = [];
  });

  afterEach(() => {
    act(() => setLiveRun(undefined));
    for (const f of undo) f();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** One drawn frame, `ms` after the last. */
  const frame = (ms: number) =>
    act(async () => {
      now += ms;
      await vi.advanceTimersByTimeAsync(ms);
      const due = [...queued.values()];
      queued.clear();
      for (const draw of due) draw(now);
    });

  async function open(
    at: number,
    {
      w = 14,
      h = 24,
      px = { w: 500, h: 1200 },
      reduced = false,
      settled = true,
      room = true,
    } = {},
  ) {
    undo.push(installSizedResizeObserver(px));
    if (room) {
      const Sized = globalThis.ResizeObserver;
      /* Every box is given the window's size, and a header as tall as the window leaves the plots no room, so it is left unmeasured. */
      globalThis.ResizeObserver = class extends Sized {
        observe(target: Element) {
          if (!target.closest('[style*="grid-area: header"]'))
            super.observe(target);
        }
      };
    }
    if (reduced) {
      const original = window.matchMedia;
      window.matchMedia = ((query: string) => ({
        matches: query.includes("reduce"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        onchange: null,
        dispatchEvent: () => false,
      })) as typeof window.matchMedia;
      undo.push(() => {
        window.matchMedia = original;
      });
    }
    const stream = setupStreamFixture({
      pinnedUt: entryScene(KERBIN, { at }).ut,
      suspendFrames: true,
    });
    const { container } = render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land-change" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="land-change" w={w} h={h} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await flushResizeObservers();
    let heard = Number.NEGATIVE_INFINITY;
    /** Carries the flight on to `t`, with the craft lifted to `height` where one is given. */
    const flyTo = async (t: number, height?: number) => {
      const scene = entryScene(KERBIN, { at: t });
      act(() => {
        setLiveRun(runFromRelay(scene.run));
        for (const e of scene.emits) {
          if (e.at <= heard) continue;
          const lifted =
            height !== undefined && e.at === scene.ut
              ? {
                  "vessel.flight": {
                    altitudeAsl: height,
                    altitudeTerrain: height,
                  },
                  "vessel.surface": { heightFromTerrain: height },
                }[e.channel]
              : undefined;
          stream.transport.emit(
            e.channel,
            lifted ? Object.assign({}, e.value, lifted) : e.value,
            { validAt: e.at },
          );
        }
        heard = scene.ut;
        stream.scrubTo(scene.ut);
      });
      await flushResizeObservers();
    };
    await flyTo(at);
    if (settled) await frame(SETTLED_MS + 1);
    const moving = (subject: string) =>
      container.querySelector<HTMLElement>(`[data-moving-plot="${subject}"]`);
    return {
      container,
      flyTo,
      changing: () => container.querySelector("[data-view-change]") !== null,
      moving,
      /** The left edge and the width a plot is drawn at on its way. */
      boxOf: (subject: string) => {
        const box = moving(subject)?.querySelector<HTMLElement>(
          ":scope > [data-plot-square]",
        );
        return [box?.style.left, box?.style.width].map((v) =>
          Number.parseFloat(v ?? ""),
        );
      },
      /** Every element left shifted, faded or hidden by the movement. */
      leftOver: () =>
        [...container.querySelectorAll<HTMLElement>("[style]")].filter(
          (el) => el.style.translate || el.style.visibility === "hidden",
        ),
      hidden: (subject: string) =>
        container.querySelector<HTMLElement>(`[data-plot-subject="${subject}"]`)
          ?.style.visibility === "hidden",
      entryUp: () => container.querySelector("[data-entry-plots]") !== null,
    };
  }

  const ABOVE = below(10_600);
  const UNDER = below(9_900);

  it("carries both plots from their wide places to their square ones, and lets go", async () => {
    const on = await open(ABOVE);
    expect([on.entryUp(), on.changing()]).toEqual([true, false]);

    await on.flyTo(UNDER);
    expect(on.changing()).toBe(true);
    expect(on.boxOf("descent-profile")).toEqual([40, 400]);
    expect(on.hidden("descent-profile")).toBe(true);
    expect(on.hidden("landing-cross-section")).toBe(true);

    await frame(16);
    await frame(CHANGE_MS / 2);
    for (const subject of ["descent-profile", "landing-cross-section"])
      expect(on.boxOf(subject)).toEqual([140, 275]);

    await frame(CHANGE_MS / 2);
    expect([on.entryUp(), on.changing()]).toEqual([false, false]);
    expect(on.leftOver()).toEqual([]);
  });

  it("goes back the same way for a bounce above 12 km", async () => {
    const on = await open(ABOVE);
    await on.flyTo(UNDER);
    await frame(16);
    await frame(CHANGE_MS);
    expect(on.changing()).toBe(false);

    await frame(SETTLED_MS);
    await on.flyTo(UNDER + 4, 12_500);
    expect(on.changing()).toBe(true);
    expect(on.boxOf("descent-profile")).toEqual([240, 150]);
    await frame(16);
    await frame(CHANGE_MS / 2);
    expect(on.boxOf("descent-profile")).toEqual([140, 275]);
    await frame(CHANGE_MS / 2);
    expect([on.entryUp(), on.changing()]).toEqual([true, false]);
    expect(on.leftOver()).toEqual([]);
  });

  it("keeps drawing what is received on the way", async () => {
    const on = await open(ABOVE);
    await on.flyTo(UNDER);
    await frame(16);
    await frame(CHANGE_MS / 4);
    const path = () =>
      on.moving("descent-profile")?.querySelector("svg")?.innerHTML;
    const before = path();
    await on.flyTo(UNDER + 6);
    expect(on.changing()).toBe(true);
    expect(path()).not.toBe(before);
  });

  it("swaps at once where less motion is asked for", async () => {
    const on = await open(ABOVE, { reduced: true });
    expect(on.entryUp()).toBe(true);
    await on.flyTo(UNDER);
    expect([on.entryUp(), on.changing()]).toEqual([false, false]);
    expect(on.leftOver()).toEqual([]);
  });

  it("opens in the middle of a descent with nothing moving, as what it knows comes in", async () => {
    const on = await open(ABOVE, { settled: false });
    expect([on.entryUp(), on.changing()]).toEqual([true, false]);
    await frame(200);
    await on.flyTo(UNDER);
    expect([on.entryUp(), on.changing()]).toEqual([false, false]);
    expect(on.leftOver()).toEqual([]);
  });

  it("opens below 10 km with nothing moving", async () => {
    const on = await open(UNDER, { settled: false });
    expect([on.entryUp(), on.changing()]).toEqual([false, false]);
  });

  it("carries the profile alone on a tile too short for the trajectory", async () => {
    const on = await open(ABOVE, {
      w: 8,
      h: 12,
      px: { w: 300, h: 280 },
      room: false,
    });
    expect(on.container.textContent).not.toContain("Trajectory");
    await on.flyTo(UNDER);
    expect(on.moving("descent-profile")).not.toBeNull();
    expect(on.moving("landing-cross-section")).toBeNull();
    expect(on.hidden("landing-cross-section")).toBe(false);
    await frame(16);
    await frame(CHANGE_MS);
    expect(on.changing()).toBe(false);
    expect(on.leftOver()).toEqual([]);
  });
});

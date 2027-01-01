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
import { drawFramesByHand, styledPlace } from "../test/movingFrames";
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
import { GATHER_MS, SETTLED_MS } from "./useViewChange";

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
  if (this.closest("[data-moving-plot]")) return styledPlace(this);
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
  let frame: ReturnType<typeof drawFramesByHand>;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    registerCoreReckoners();
    frame = drawFramesByHand(placeOf);
    undo = [];
  });

  afterEach(() => {
    act(() => setLiveRun(undefined));
    for (const f of undo) f();
    vi.useRealTimers();
    vi.restoreAllMocks();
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
    /** Flies on to `t` and past the moment in which plots that come or go together are gathered. */
    const turnAt = async (t: number, height?: number) => {
      await flyTo(t, height);
      await frame(GATHER_MS + 1);
    };
    const moving = (subject: string) =>
      container.querySelector<HTMLElement>(`[data-moving-plot="${subject}"]`);
    return {
      container,
      flyTo,
      turnAt,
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

    await on.turnAt(UNDER);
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

  const BOTH = ["descent-profile", "landing-cross-section"];

  /** Where a mark of a plot is drawn, in the plot's own pixels. */
  const markIn = (plot: Element | null, id: string) => {
    const mark = plot?.querySelector(`[data-plot-layer="${id}"]`);
    const [x, y] = ["cx", "cy"].map((a) =>
      Number.parseFloat(mark?.getAttribute(a) ?? ""),
    );
    return { x, y };
  };

  /* Each pair of heights stands in one range of the plot, which closes in as the craft comes down. */
  it.each(
    BOTH.flatMap((subject) => [
      { subject, from: 40_000, to: 39_000 },
      { subject, from: 20_000, to: 19_000 },
      { subject, from: 12_000, to: 11_000 },
    ]),
  )("moves the craft right and down in the plot of $subject as it falls from $from m to $to m", async ({
    subject,
    from,
    to,
  }) => {
    const on = await open(below(from));
    const craft = () =>
      markIn(
        on.container.querySelector(`[data-plot-subject="${subject}"]`),
        "vessel",
      );
    const first = craft();
    await on.flyTo(below(to));
    expect(craft().x).toBeGreaterThan(first.x);
    expect(craft().y).toBeGreaterThan(first.y);
  });

  it("has the peak heat, the load and the parachutes in the same order in both plots, left to right", async () => {
    const on = await open(below(40_000));
    for (const subject of BOTH) {
      const plot = on.container.querySelector(
        `[data-plot-subject="${subject}"]`,
      );
      const across = ["peak-heat", "peak-load", "chutes-part"].map(
        (id) => markIn(plot, id).x,
      );
      expect(across[0]).toBeLessThan(across[1]);
      expect(across[1]).toBeLessThan(across[2]);
    }
  });

  it("keeps both plots the same way round on the way", async () => {
    const on = await open(ABOVE);
    /** How far right of the craft the way ahead of it ends, which turns negative in a plot that turns over. */
    const aheadOf = (plot: Element | null) => {
      const across = (
        plot
          ?.querySelector('[data-plot-layer="trace-estimate"]')
          ?.getAttribute("d") ?? ""
      )
        .split(/[ML ]+/)
        .filter(Boolean)
        .map((p) => Number.parseFloat(p));
      return (across.at(-1) ?? Number.NaN) - across[0];
    };
    for (const subject of BOTH)
      expect(
        aheadOf(on.container.querySelector(`[data-plot-subject="${subject}"]`)),
      ).toBeGreaterThan(0);
    await on.turnAt(UNDER);
    await frame(16);
    for (let i = 0; i < 4; i++) {
      for (const subject of BOTH)
        expect(aheadOf(on.moving(subject))).toBeGreaterThan(0);
      await frame(CHANGE_MS / 5);
    }
  });

  it("goes back the same way for a bounce above 12 km", async () => {
    const on = await open(ABOVE);
    await on.turnAt(UNDER);
    await frame(16);
    await frame(CHANGE_MS);
    expect(on.changing()).toBe(false);

    await frame(SETTLED_MS);
    await on.turnAt(UNDER + 4, 12_500);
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
    await on.turnAt(UNDER);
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
    await on.turnAt(UNDER);
    expect(on.moving("descent-profile")).not.toBeNull();
    expect(on.moving("landing-cross-section")).toBeNull();
    expect(on.hidden("landing-cross-section")).toBe(false);
    await frame(16);
    await frame(CHANGE_MS);
    expect(on.changing()).toBe(false);
    expect(on.leftOver()).toEqual([]);
  });
});

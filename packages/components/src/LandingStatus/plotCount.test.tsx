import {
  DashboardItemContext,
  PerfBudget,
  registerContribution,
  registerStockBodies,
} from "@ksp-gonogo/core";
import type { PlotEntry } from "@ksp-gonogo/sitrep-sdk";
import { Staleness } from "@ksp-gonogo/sitrep-sdk";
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
import mun from "./__fixtures__/final-approach-mun.json";
import { CHANGE_MS } from "./ChangingPlots";
import { VESSEL_REST_PX } from "./craftMarks";
import { LandingStatusComponent } from "./index";
import { GATHER_MS, SETTLED_MS } from "./useViewChange";

settlePathRequest();

type Topics = Record<string, unknown>;

const DESCENT: Record<string, object | null> = Object.fromEntries(
  mun._stream.emits.map((e) => [e.channel, e.value]),
);
const WITH = (name: string, over: object) => ({
  [name]: { ...DESCENT[name], ...over },
});

/** The craft at `height`, `east` degrees along from where the descent has it. */
const at = (height: number, over: object = {}): Topics => ({
  ...WITH("vessel.flight", {
    altitudeAsl: height + 120,
    altitudeTerrain: height,
    ...over,
  }),
  ...WITH("vessel.surface", { heightFromTerrain: height }),
});
const NO_READING: Topics = { "vessel.landing": null };
const STILL = { verticalSpeed: 0, surfaceSpeed: 0, orbitalSpeed: 0 };
const ORBIT: Topics = {
  ...NO_READING,
  ...at(50_000, { verticalSpeed: 2, surfaceSpeed: 500, orbitalSpeed: 510 }),
  ...WITH("vessel.orbit", { sma: 250_000, ecc: 0.01 }),
  ...WITH("vessel.identity", { situation: 5 }),
};
const PAD: Topics = {
  ...NO_READING,
  ...at(1, STILL),
  ...WITH("vessel.identity", { situation: 2 }),
};
const LANDED: Topics = {
  ...NO_READING,
  ...at(1, STILL),
  ...WITH("vessel.identity", { situation: 0 }),
};

const OURS = ["vessel-view", "touchdown-site", "landing-cross-section"];

const GUEST: PlotEntry = {
  subject: "guest",
  title: "Guest plot",
  frame: {
    xDomain: [0, 100],
    xUnit: "m",
    yDomain: [0, 100],
    yUnit: "m",
  },
  layers: [
    { kind: "rule", id: "guest-rule", along: "y", value: 50, label: "50" },
  ],
};

/** The type of a craft the other author has no plot for. */
const NO_GUEST = 3;
/** Whether the other author's plot has something to draw, which a test sets. */
let guestShown: (landing: unknown) => boolean = () => false;

registerContribution({
  id: "guest-plot",
  contributes: "plots",
  deps: ["vessel.landing", "vessel.identity"],
  compute: (topics) => {
    const identity = topics["vessel.identity"];
    const landing = topics["vessel.landing"];
    const carried =
      identity.state === "observed" && identity.value?.vesselType !== NO_GUEST;
    return carried &&
      guestShown(landing.state === "observed" ? landing.value : undefined)
      ? [GUEST]
      : null;
  },
});

/** The plots of a board stand in one row 480 px wide, which jsdom does not lay out. */
function placeOf(this: HTMLElement): DOMRect {
  if (this.closest("[data-view-change]")) return styledPlace(this);
  const cell = this.closest("[data-plot-cell]");
  const cells = [...document.querySelectorAll("[data-plot-cell]")];
  const each = 480 / Math.max(1, cells.length);
  const left = cell ? cells.indexOf(cell) * each : 0;
  if (this.matches("[data-plot-square]"))
    return new DOMRect(left, 125, each - 10, each - 10);
  if (this.matches("[data-plot-heading]"))
    return new DOMRect(left, 100, each - 10, 17);
  return new DOMRect(0, 0, 500, 700);
}

describe("how many plots Landing Status shows", () => {
  let undo: (() => void)[];
  let frame: ReturnType<typeof drawFramesByHand>;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    frame = drawFramesByHand(placeOf);
    undo = [installSizedResizeObserver({ w: 500, h: 1200 })];
  });

  afterEach(() => {
    for (const f of undo) f();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function open(first: Topics, { settled = true, reduced = false } = {}) {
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
    const stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    const { container } = render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "count" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="count" w={14} h={24} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await flushResizeObservers();
    let ut = 10;
    /** A second later: every Topic as the descent has it but for `over`. */
    const send = async (over: Topics, meta: object = {}) => {
      ut += 1;
      await act(async () => {
        for (const [name, value] of Object.entries({ ...DESCENT, ...over }))
          stream.transport.emit(name, value, { validAt: ut, ...meta });
        stream.scrubTo(ut);
      });
      await flushResizeObservers();
    };
    await send(first);
    if (settled) await frame(SETTLED_MS + 1);
    const board = () =>
      [
        ...container.querySelectorAll<HTMLElement>("[data-plot-subject]"),
      ] as const;
    return {
      container,
      send,
      /** Sends, then lets the movement it starts run out. */
      settle: async (over: Topics, meta?: object) => {
        await send(over, meta);
        await frame(GATHER_MS + 1);
        await frame(16);
        await frame(CHANGE_MS + 1);
      },
      plots: () => board().map((el) => el.dataset.plotSubject),
      cell: (subject: string) =>
        board().find((el) => el.dataset.plotSubject === subject),
      moving: () =>
        [...container.querySelectorAll<HTMLElement>("[data-moving-plot]")].map(
          (el) => el.dataset.movingPlot,
        ),
      leaving: () =>
        [...container.querySelectorAll<HTMLElement>("[data-leaving-plot]")].map(
          (el) => el.dataset.leavingPlot,
        ),
      changing: () => container.querySelector("[data-view-change]") !== null,
      heldPlots: () =>
        container.querySelectorAll("[data-plot-heading] [data-held-mark]")
          .length,
      picture: (subject: string) =>
        container.querySelector(`[data-plot-subject="${subject}"] svg`)
          ?.innerHTML,
      leftOver: () =>
        [...container.querySelectorAll<HTMLElement>("[style]")].filter(
          (el) => el.style.translate || el.style.visibility === "hidden",
        ),
    };
  }

  describe("with nothing to draw", () => {
    it.each([
      ["on the pad", PAD, "PRE-LAUNCH"],
      ["in orbit", ORBIT, "NO LANDING PREDICTION"],
    ])("draws no frames %s, and says why once", async (_where, topics, said) => {
      const on = await open(topics);
      expect(on.plots()).toEqual([]);
      const text = on.container.textContent ?? "";
      expect(text.split(said)).toHaveLength(2);
      expect(text).not.toMatch(/Awaiting|Touchdown view|Side view/);
    });

    it("leaves no place for the plots in the layout", async () => {
      const on = await open(ORBIT);
      expect(on.container.querySelector('[style*="grid-area: plots"]')).toBe(
        null,
      );
    });
  });

  it("reads the layout's own spacing when the window is measured, never for a reading", async () => {
    const board = await open({});
    const layout = board.container.querySelector("[data-plot-subject]");
    const styles = vi.spyOn(window, "getComputedStyle");
    await board.send(at(900));
    await board.send(at(800));
    const around = styles.mock.calls.filter(([el]) => el.contains(layout));
    expect(around).toHaveLength(0);
  });

  it("draws the three plots of a landing with no air, and no more", async () => {
    const on = await open({});
    expect(on.plots()).toEqual(OURS);
  });

  describe("the last picture of each plot", () => {
    it("stays through a second with no landing reading", async () => {
      const on = await open({});
      const before = on.picture("touchdown-site");
      await on.settle(NO_READING);
      expect(on.plots()).toEqual(OURS);
      expect(on.picture("touchdown-site")).toBe(before);
      expect(on.heldPlots()).toBe(0);
    });

    it("gives way to the next reading", async () => {
      const on = await open({});
      await on.settle(NO_READING);
      const before = on.picture("landing-cross-section");
      await on.settle(at(120));
      expect(on.picture("landing-cross-section")).not.toBe(before);
    });

    it("stays once the craft is down, with no held mark", async () => {
      const on = await open({});
      await on.settle(LANDED);
      await on.settle(LANDED);
      expect(on.plots()).toEqual(OURS);
      expect(on.heldPlots()).toBe(0);
      expect(on.container.textContent).toContain("LANDED");
    });

    it("goes when the craft flies off again", async () => {
      const on = await open({});
      await on.settle(LANDED);
      await on.settle({ ...NO_READING, ...at(400, { verticalSpeed: 40 }) });
      expect(on.plots()).toEqual([]);
    });

    it.each([
      ["a hover", at(182, STILL)],
      ["a climb of less than half the height", at(260, { verticalSpeed: 5 })],
    ])("stays through %s", async (_what, over) => {
      const on = await open({});
      await on.settle({ ...NO_READING, ...over });
      expect(on.plots()).toEqual(OURS);
    });

    it("stays through a bounce off the ground", async () => {
      const on = await open({});
      await on.settle(at(2));
      await on.settle(LANDED);
      await on.settle({ ...NO_READING, ...at(12, { verticalSpeed: 2 }) });
      expect(on.plots()).toEqual(OURS);
    });

    it.each([
      ["has climbed past one and a half times its height", at(280)],
      ["has left the ground the picture shows", at(180, { longitude: 0.3 })],
      ["is in orbit", { ...ORBIT, ...at(180) }],
    ])("goes once the craft %s", async (_what, over) => {
      const on = await open({});
      await on.settle({ ...NO_READING, ...over });
      expect(on.plots()).toEqual([]);
    });

    it("does not come back when the craft comes back down with no reading", async () => {
      const on = await open({});
      await on.settle({ ...NO_READING, ...at(400) });
      await on.settle({ ...NO_READING, ...at(180) });
      expect(on.plots()).toEqual([]);
    });

    it("goes at once with a switch of craft", async () => {
      const on = await open({});
      await on.settle(LANDED);
      const other = WITH("vessel.identity", { vesselId: "other" });
      await on.send({ ...ORBIT, ...other });
      expect([on.plots(), on.changing()]).toEqual([[], false]);
      await on.settle(LANDED);
      expect(on.plots()).toEqual([]);
    });

    it("goes at once with a revert", async () => {
      const on = await open({});
      await on.settle(LANDED);
      await on.send(PAD, { timelineEpoch: 1 });
      expect([on.plots(), on.changing()]).toEqual([[], false]);
    });

    it("carries the held mark once contact is lost", async () => {
      const on = await open({});
      await on.settle(NO_READING);
      await on.settle(NO_READING, { staleness: Staleness.Held });
      expect(on.plots()).toEqual(OURS);
      expect(on.heldPlots()).toBe(OURS.length);
    });
  });

  describe("the side view once the craft is down", () => {
    const SITE = DESCENT["vessel.landing"] as {
      predictedLongitude: number;
      siteHeights: number[];
      viewHeights: number[];
      groundTrackElevations: number[];
    };
    const LOW = at(20);
    /** Down at the predicted site, or `east` degrees along from it. */
    const down = (situation: number, east = 0): Topics => ({
      ...NO_READING,
      ...at(1, { ...STILL, longitude: SITE.predictedLongitude + east }),
      ...WITH("vessel.identity", { situation }),
    });
    const sea = (heights: number[]) => heights.map(() => -60);
    const SEA: Topics = {
      "trackingStation.bodies": {
        bodies: (
          DESCENT["trackingStation.bodies"] as { bodies: object[] }
        ).bodies.map((body) => ({ ...body, hasOcean: true })),
      },
    };
    const OVER_SEA: Topics = {
      ...SEA,
      ...LOW,
      ...WITH("vessel.landing", {
        siteHeights: sea(SITE.siteHeights),
        viewHeights: sea(SITE.viewHeights),
        groundTrackElevations: sea(SITE.groundTrackElevations),
      }),
    };
    const IN_FLIGHT = [
      "sight",
      "drift",
      "velocity",
      "burn",
      "descent-rate",
      "ground-speed",
      "site-angle",
    ];
    const side = (on: Awaited<ReturnType<typeof open>>) => {
      const layer = (id: string) =>
        on.container.querySelector(
          `[data-plot-subject="landing-cross-section"] [data-plot-layer="${id}"]`,
        );
      return {
        has: (ids: string[]) => ids.filter((id) => layer(id) !== null),
        /** Where the craft's mark and the middle of the site's are drawn. */
        marks: () => {
          const numbers = (text: string | null | undefined) =>
            (text?.match(/-?[\d.]+/g) ?? []).map(Number);
          const [x, y] = numbers(
            layer("vessel")
              ?.querySelector("[data-vessel-mark]")
              ?.getAttribute("transform"),
          );
          const [x0, y0, x1] = numbers(layer("site")?.getAttribute("d"));
          return { craft: { x, y }, site: { x: (x0 + x1) / 2, y: y0 } };
        },
      };
    };

    it("stands the craft on the ground with nothing of its fall about it", async () => {
      const on = await open(LOW);
      expect(side(on).has(IN_FLIGHT)).toEqual(IN_FLIGHT);
      await on.settle(down(0));
      expect(side(on).has(IN_FLIGHT)).toEqual([]);
      const ground = ["terrain", "landing-zone", "site"];
      expect(side(on).has(ground)).toEqual(ground);
      const said = on.cell("landing-cross-section")?.textContent;
      expect(said).toContain("090°");
      expect(said).toContain("270°");
      expect(said).not.toMatch(/m\/s|down/);
      const { craft, site } = side(on).marks();
      expect(craft.x).toBeCloseTo(site.x);
      expect(craft.y).toBeCloseTo(site.y - VESSEL_REST_PX);
    });

    it("stands it where it came down, not where it was predicted to", async () => {
      const on = await open(LOW);
      await on.settle(down(0, 0.001));
      const { craft, site } = side(on).marks();
      expect(craft.x).toBeGreaterThan(site.x + 1);
    });

    it("draws no craft where it came down off the picture", async () => {
      const on = await open(LOW);
      await on.settle(down(0, 0.5));
      expect(side(on).has(["terrain", "vessel"])).toEqual(["terrain"]);
    });

    it("keeps the last picture as it was after a crash", async () => {
      const on = await open(LOW);
      await on.settle({
        ...down(0),
        "crash.hasRecent": { recent: true },
        "crash.lastCrash": {
          ut: 12,
          vesselId: "synthetic-lander",
          vesselName: "Synthetic Lander",
          vesselType: "Lander",
          body: "Mun",
          eventKind: "Crash",
          what: "Mun",
          situation: "FLYING",
          latitude: 0,
          longitude: SITE.predictedLongitude,
          altitude: 121,
          partsLost: [{ partName: "fuelTank" }],
          kerbalsKilled: [],
          crewAboard: [],
          flightStats: {
            highestAltitude: 6000,
            highestSpeedOverLand: 84,
            highestGee: 3,
            groundDistance: 0,
          },
        },
      });
      expect(on.container.textContent).toContain("CRASHED");
      expect(side(on).has(["sight", "descent-rate", "vessel"])).toHaveLength(3);
    });

    it("stands a splashed craft on the sea the same way", async () => {
      const on = await open(OVER_SEA);
      expect(side(on).has(["velocity", "descent-rate"])).toHaveLength(2);
      await on.settle({ ...SEA, ...down(1) });
      expect(side(on).has(IN_FLIGHT)).toEqual([]);
      expect(side(on).has(["terrain", "site"])).toHaveLength(2);
      expect(on.cell("landing-cross-section")?.textContent).toContain("270°");
      const { craft, site } = side(on).marks();
      expect(craft.x).toBeCloseTo(site.x);
      expect(craft.y).toBeCloseTo(site.y - VESSEL_REST_PX);
    });
  });

  describe("plots coming and going", () => {
    it("fades the plots of a landing in together", async () => {
      const on = await open(ORBIT);
      await on.send({});
      expect(on.plots()).toEqual([]);
      await frame(GATHER_MS + 1);
      expect([on.plots(), on.changing()]).toEqual([OURS, true]);
      for (const subject of OURS)
        expect(on.cell(subject)?.style.opacity).toBe("0");
      await frame(16);
      await frame(CHANGE_MS * 0.7);
      for (const subject of OURS) {
        const shown = Number(on.cell(subject)?.style.opacity);
        expect(shown).toBeGreaterThan(0);
        expect(shown).toBeLessThan(1);
      }
      await frame(CHANGE_MS);
      expect(on.changing()).toBe(false);
      expect(on.leftOver()).toEqual([]);
      expect(on.cell("vessel-view")?.style.opacity).toBe("");
    });

    it("fades them out where they stand when a descent is given up", async () => {
      const on = await open({});
      await on.send({ ...NO_READING, ...at(400) });
      expect(on.plots()).toEqual(OURS);
      await frame(GATHER_MS + 1);
      expect(on.plots()).toEqual([]);
      expect(on.leaving()).toEqual(OURS);
      await frame(16);
      await frame(CHANGE_MS + 1);
      expect([on.changing(), on.leaving()]).toEqual([false, []]);
    });

    it.each([
      ["with less motion asked for", { reduced: true }],
      ["on a page just opened", { settled: false }],
    ])("changes at once %s", async (_when, options) => {
      const on = await open(ORBIT, options);
      await on.send({});
      expect([on.plots(), on.changing()]).toEqual([OURS, false]);
    });

    it("changes nothing for a plot gone and back within a moment", async () => {
      const on = await open({});
      await on.send({ ...NO_READING, ...at(400) });
      await frame(GATHER_MS / 2);
      await on.send({});
      await frame(GATHER_MS + 1);
      expect([on.plots(), on.changing()]).toEqual([OURS, false]);
    });
  });

  describe("another author's plot", () => {
    const show = (when: typeof guestShown) => {
      guestShown = when;
      undo.push(() => {
        guestShown = () => false;
      });
    };
    const WITHOUT = WITH("vessel.identity", { vesselType: NO_GUEST });

    it("comes in with ours moving up to make room for it", async () => {
      show(() => true);
      const on = await open(WITHOUT);
      expect(on.plots()).toEqual(OURS);
      await on.send({});
      await frame(GATHER_MS + 1);
      expect(on.plots()).toEqual([...OURS, "guest"]);
      expect(on.moving()).toEqual(OURS);
      expect(on.cell("guest")?.style.opacity).toBe("0");
      await frame(16);
      await frame(CHANGE_MS / 2);
      const square = on.container.querySelector<HTMLElement>(
        '[data-moving-plot="touchdown-site"] > [data-plot-square]',
      );
      /* From 160 across and 150 wide to 120 and 110 */
      expect(Number.parseFloat(square?.style.left ?? "")).toBeCloseTo(140);
      expect(Number.parseFloat(square?.style.width ?? "")).toBeCloseTo(130);
      await frame(CHANGE_MS);
      expect(on.leftOver()).toEqual([]);
    });

    it("leaves with ours moving back", async () => {
      show((landing) => landing != null);
      const on = await open({});
      expect(on.plots()).toEqual([...OURS, "guest"]);
      await on.send({ ...ORBIT });
      await frame(GATHER_MS + 1);
      expect(on.leaving()).toEqual([...OURS, "guest"]);
      await frame(16);
      await frame(CHANGE_MS + 1);
      expect(on.plots()).toEqual([]);
    });

    it("stands by itself where it has something to draw and ours have not", async () => {
      show(() => true);
      const on = await open(PAD);
      expect(on.plots()).toEqual(["guest"]);
    });

    it("keeps its last picture after a landing as ours do", async () => {
      show((landing) => landing != null);
      const on = await open({});
      await on.settle(LANDED);
      expect(on.plots()).toEqual([...OURS, "guest"]);
    });
  });
});

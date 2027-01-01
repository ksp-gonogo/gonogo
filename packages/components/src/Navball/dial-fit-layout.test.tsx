import { DashboardItemContext } from "@ksp-gonogo/core";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { NavballComponent } from "./index";
import { ATTITUDE_CHROME_PX, MIN_DIAL_PX } from "./useDialFit";

/**
 * jsdom lays nothing out, so these size the panel's boxes as a browser would
 * and deliver each box's report on its own, in every order. The attitude
 * column takes the room the tile leaves it, except under the numeric readout,
 * which it cannot be shorter than: a measurement taken there overstates the
 * room, and the layout must come out the same whatever was drawn or reported
 * before.
 */

const COLUMN_WIDTH = 151;
const HEADER_PX = 30;
const GAP_PX = 8;

const pristineObserver = globalThis.ResizeObserver;
const pristineComputedStyle = globalThis.getComputedStyle;
afterEach(() => {
  vi.restoreAllMocks();
  globalThis.ResizeObserver = pristineObserver;
});

interface Tile {
  /** The room the tile leaves the attitude column with the control row out. */
  room: number;
  /** The readout's own height, which the column cannot shrink below while it is drawn. */
  readout: number;
  /** The control row's height now. */
  row: number;
}

/** The panel body's own boxes. Found by position, since these run thousands of times and a query is slow in jsdom. */
function boxes() {
  const body = document.querySelector("[data-panel-body]");
  const [header, attitude, grid] = body?.children ?? [];
  return { body, header, attitude, column: attitude?.firstElementChild, grid };
}
const dialIn = (column: Element | null | undefined) =>
  column?.getElementsByTagName("svg")[0] ?? null;
const dial = () => dialIn(boxes().column);
const controls = () => boxes().grid?.firstElementChild ?? null;

const isRow = (el: HTMLElement) => el.style.gap === "var(--gap-rows)";

type Box = "column" | "row" | "panel";
const boxOf = (el: HTMLElement): Box => {
  if (isRow(el)) return "row";
  return el.parentElement?.hasAttribute("data-section-fill")
    ? "column"
    : "panel";
};

const ORDERS: Box[][] = [
  ["column", "row", "panel"],
  ["column", "panel", "row"],
  ["row", "column", "panel"],
  ["row", "panel", "column"],
  ["panel", "column", "row"],
  ["panel", "row", "column"],
];

/** The height a browser would give a box in the DOM as it stands; null for a box the layout has nothing to say about. */
function heightIn(tile: Tile, el: Element): number | null {
  if (el instanceof HTMLElement && isRow(el)) return tile.row;
  const { body, header, column, grid } = boxes();
  const rowDrawn = (grid?.childElementCount ?? 0) > 0;
  if (el === body) return HEADER_PX + GAP_PX + tile.room;
  if (el === header) return HEADER_PX;
  if (el === grid) return rowDrawn ? tile.row : 0;
  if (el === grid?.firstElementChild) return tile.row;
  if (el !== column) return null;
  const free = tile.room - (rowDrawn ? tile.row + GAP_PX : 0);
  return dialIn(column) === null ? Math.max(free, tile.readout) : free;
}

function installLayout(tile: Tile, order: Box[]) {
  const live: Array<{
    el: HTMLElement;
    report: () => void;
    last: number | null;
  }> = [];
  class Observer implements ResizeObserver {
    constructor(private readonly cb: ResizeObserverCallback) {}
    observe(target: Element): void {
      live.push({
        el: target as HTMLElement,
        last: null,
        report: () =>
          this.cb(
            [
              {
                target,
                contentRect: {
                  width: COLUMN_WIDTH,
                  height: heightIn(tile, target),
                } as DOMRectReadOnly,
              } as ResizeObserverEntry,
            ],
            this,
          ),
      });
    }
    unobserve(target: Element): void {
      const at = live.findIndex(({ el }) => el === target);
      if (at >= 0) live.splice(at, 1);
    }
    disconnect(): void {}
  }
  globalThis.ResizeObserver = Observer;
  vi.spyOn(globalThis, "getComputedStyle").mockImplementation((el, pseudo) => {
    const height = heightIn(tile, el);
    if (height === null) return pristineComputedStyle(el, pseudo);
    // A detached element's own declaration, since jsdom's cascade is slow and resolves none of these lengths.
    const { style } = document.createElement("div");
    style.width = `${COLUMN_WIDTH}px`;
    style.height = `${height}px`;
    style.rowGap = `${GAP_PX}px`;
    return style;
  });

  /** Delivers one changed box, the earliest in the order; false once none has changed. */
  const deliverOne = (): boolean => {
    const next = live
      .filter(({ el, last }) => el.isConnected && heightIn(tile, el) !== last)
      .sort(
        (a, b) => order.indexOf(boxOf(a.el)) - order.indexOf(boxOf(b.el)),
      )[0];
    if (next === undefined) return false;
    next.last = heightIn(tile, next.el);
    act(() => next.report());
    return true;
  };
  return {
    deliver(reports: number) {
      for (let i = 0; i < reports && deliverOne(); i++);
    },
    /** Delivers until nothing changes, and says what is drawn then. */
    settle(): string {
      for (let i = 0; i < 40; i++) if (!deliverOne()) return drawn();
      return "never settles";
    },
  };
}

function mount(tile: Tile, order: Box[]) {
  const layout = installLayout(tile, order);
  const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  const view = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "nav" }}>
        <NavballComponent config={{}} id="nav" w={5} h={8} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  return {
    ...layout,
    unmount: view.unmount,
    attitudeArrives: () =>
      act(() => {
        fixture.emit("vessel.attitude", {
          headingRootFrame: 90,
          pitchRootFrame: 45,
          rollRootFrame: 0,
        });
      }),
  };
}

const drawn = () =>
  `${dial() === null ? "figures" : `dial ${dial()?.getAttribute("width")}`}${controls() === null ? "" : " + row"}`;

/** The one layout a tile has: the row beside the dial, else the dial, else the figures over the row. */
function expectedFor({ room, row }: Tile): string {
  const fits = (height: number) =>
    Math.min(COLUMN_WIDTH - 42, height - ATTITUDE_CHROME_PX);
  const besideRow = fits(room - row - GAP_PX);
  if (besideRow >= MIN_DIAL_PX) return `dial ${besideRow} + row`;
  if (fits(room) >= MIN_DIAL_PX) return `dial ${fits(room)}`;
  return "figures + row";
}

const DIAL_ROOM = MIN_DIAL_PX + ATTITUDE_CHROME_PX;

describe("the navball's layout follows from its tile, not from the order it was measured in", () => {
  for (const readout of [100, 190]) {
    for (const row of [28, 64, 144]) {
      it(`one layout per size on first paint: readout ${readout}, row ${row}`, () => {
        const withRow = DIAL_ROOM + row + GAP_PX;
        const rooms = [DIAL_ROOM - 1, DIAL_ROOM, withRow - 1, withRow];
        const wrong: string[] = [];
        for (const room of rooms) {
          for (const order of ORDERS) {
            // How many reports land before the attitude does, and before the control inputs grow the row.
            for (const before of [0, 1, 9]) {
              const tile = { room, readout, row: 28 };
              const nav = mount(tile, order);
              nav.deliver(before);
              nav.attitudeArrives();
              nav.deliver(before);
              tile.row = row;
              const got = nav.settle();
              if (got !== expectedFor(tile)) {
                wrong.push(
                  `room ${room}, ${order.join(">")}, ${before} before: ${got}, not ${expectedFor(tile)}`,
                );
              }
              nav.unmount();
            }
          }
        }
        expect(wrong).toEqual([]);
      });
    }
  }

  it("draws the same layout at each size growing and shrinking", () => {
    const wrong: string[] = [];
    for (const order of ORDERS) {
      for (const readout of [100, 190]) {
        const tile = { room: 140, readout, row: 64 };
        const nav = mount(tile, order);
        nav.attitudeArrives();
        nav.settle();
        const sizes = [140, 153, 154, 155, 170, 188, 225, 226, 227, 260];
        for (const room of [...sizes, ...[...sizes].reverse(), 260, 140]) {
          tile.room = room;
          const got = nav.settle();
          if (got !== expectedFor(tile)) {
            wrong.push(
              `room ${room}, readout ${readout}, ${order.join(">")}: ${got}, not ${expectedFor(tile)}`,
            );
          }
        }
        nav.unmount();
      }
    }
    expect(wrong).toEqual([]);
  });

  it("takes the row back when it shrinks while it is left out", () => {
    const tile = { room: 200, readout: 100, row: 102 };
    const nav = mount(tile, ORDERS[0]);
    nav.attitudeArrives();
    expect(nav.settle()).toBe("dial 109");
    tile.row = 28;
    expect(nav.settle()).toBe("dial 90 + row");
  });
});

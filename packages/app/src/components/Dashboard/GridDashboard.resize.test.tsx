import {
  type ComponentProps,
  clearContributions,
  clearRegistry,
  registerComponent,
} from "@ksp-gonogo/core";
import { act, render } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import type { Layout } from "react-grid-layout";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@ksp-gonogo/components", () => ({
  SeatGuard: (props: { children: React.ReactNode }) => <>{props.children}</>,
  RequiresGuard: (props: { children: React.ReactNode }) => (
    <>{props.children}</>
  ),
}));

vi.mock("../../pushToMain/PushClientContext", () => ({
  usePushClient: () => null,
}));

import { GridDashboard } from "./GridDashboard";
import { type DashboardState, useDashboardState } from "./useDashboardState";

function StubWidget(_: ComponentProps) {
  return <div />;
}

/* The middle tile has a neighbour on every side, so a resize from any handle has something to push. */
const LAYOUT: Layout = [
  { i: "above", x: 8, y: 0, w: 8, h: 8 },
  { i: "left", x: 0, y: 0, w: 8, h: 16 },
  { i: "middle", x: 8, y: 8, w: 8, h: 8 },
  { i: "right", x: 16, y: 0, w: 8, h: 16 },
  { i: "below", x: 8, y: 16, w: 8, h: 8 },
];

let dashboard: DashboardState;

function Harness() {
  const state = useDashboardState({
    items: LAYOUT.map(({ i }) => ({ i, componentId: "stub" })),
    layout: LAYOUT,
  });
  dashboard = state;
  return (
    <GridDashboard
      items={state.items}
      layout={state.layout}
      onLayoutChange={state.handleLayoutChange}
      updateItemConfig={vi.fn()}
      updateItemMappings={vi.fn()}
      updateItemMobileWidth={vi.fn()}
      updateItemMobileHeight={vi.fn()}
      removeItem={vi.fn()}
      moveItemUp={vi.fn()}
      moveItemDown={vi.fn()}
    />
  );
}

const cells = (layout: Layout) =>
  [...layout]
    .sort((a, b) => a.i.localeCompare(b.i))
    .map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));

type Point = readonly [x: number, y: number];

/**
 * Drags a handle of the middle tile through `path` and gives the layout the
 * dashboard ends with. Each entry of `path` is the moves made before React
 * next renders; the release comes before the last of them is rendered.
 */
function resize(handle: string, path: readonly (readonly Point[])[]): Layout {
  const { unmount } = render(
    <ModalProvider>
      <Harness />
    </ModalProvider>,
  );
  const grip = document.querySelector(
    `[data-i="middle"] .react-resizable-handle-${handle}`,
  );
  if (!grip) throw new Error(`no ${handle} handle`);
  const send = (type: string, target: EventTarget, [x, y]: Point) =>
    target.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: x,
        clientY: y,
      }),
    );
  act(() => {
    send("mousedown", grip, [0, 0]);
  });
  path.forEach((moves, n) => {
    act(() => {
      for (const point of moves) send("mousemove", document, point);
      if (n === path.length - 1)
        send("mouseup", document, moves[moves.length - 1] ?? [0, 0]);
    });
  });
  const layout = cells(dashboard.layout);
  unmount();
  return layout;
}

describe("resizing a tile", () => {
  beforeEach(() => {
    clearRegistry();
    clearContributions();
    registerComponent({
      id: "stub",
      name: "Stub",
      description: "Test stub",
      tags: [],
      component: StubWidget,
    });
    vi.spyOn(globalThis, "getComputedStyle").mockReturnValue({
      width: "1260px",
    } as CSSStyleDeclaration);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["se", [90, 90]],
    ["e", [90, 0]],
    ["s", [0, 90]],
    ["sw", [-90, 90]],
    ["w", [-90, 0]],
    ["n", [0, -90]],
    ["ne", [90, -90]],
    ["nw", [-90, -90]],
  ] as const)("ends a quick drag of the %s handle where a slow one ends", (handle, [
    x,
    y,
  ]) => {
    const half: Point = [x / 2, y / 2];
    /* Where the neighbours are pushed to depends on the steps the grid draws, so each quick drag is held to the slow one with the same drawn steps. */
    const oneStep = resize(handle, [[[x, y]], []]);
    const twoSteps = resize(handle, [[half], [[x, y]], []]);
    expect(oneStep).not.toEqual(cells(LAYOUT));
    expect(resize(handle, [[half, [x, y]]])).toEqual(oneStep);
    expect(resize(handle, [[half], [[x, y]]])).toEqual(twoSteps);
  });

  it("keeps the first size when a tile is dragged out and quickly back", () => {
    expect(resize("se", [[[90, 90]], [[0, 0]]])).toEqual(cells(LAYOUT));
  });
});

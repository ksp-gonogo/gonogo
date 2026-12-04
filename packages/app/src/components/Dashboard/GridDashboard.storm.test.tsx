import {
  type ComponentProps,
  clearContributions,
  clearRegistry,
  registerComponent,
} from "@ksp-gonogo/core";
import { act, render } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { useEffect } from "react";
import type { Layout } from "react-grid-layout";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
import type { DashboardItem } from "./index";
import { type DashboardState, useDashboardState } from "./useDashboardState";

function StubWidget(_: ComponentProps) {
  return <div />;
}

const FLIGHT_ITEMS: DashboardItem[] = [
  { i: "f1", componentId: "stub" },
  { i: "f2", componentId: "stub" },
];
const FLIGHT_LAYOUT: Layout = [
  { i: "f1", x: 0, y: 0, w: 6, h: 6 },
  { i: "f2", x: 6, y: 0, w: 6, h: 6 },
];
/* The planning layout starts below the top row, so the grid compacts it and has a layout of its own to report. */
const PLANNING_ITEMS: DashboardItem[] = [
  { i: "p1", componentId: "stub" },
  { i: "p2", componentId: "stub" },
  { i: "p3", componentId: "stub" },
];
const PLANNING_LAYOUT: Layout = [
  { i: "p1", x: 0, y: 2, w: 13, h: 14 },
  { i: "p2", x: 13, y: 2, w: 9, h: 14 },
  { i: "p3", x: 22, y: 2, w: 5, h: 14 },
];

/** The most layout reports the harness passes on, so a storm ends the test instead of hanging it. */
const REPORT_CEILING = 60;

let dashboard: DashboardState;
let reports = 0;

/**
 * A dashboard as a screen mounts it, with one addition: the moment the flight
 * layout is on screen, the planning layout replaces it from an effect, which
 * is how a scene change switches layouts. The second replacement therefore
 * arrives while the grid still holds the first one unreported.
 */
function Harness() {
  const state = useDashboardState({ items: [], layout: [] });
  dashboard = state;
  const { items, replaceState } = state;
  const showingFlight = items[0]?.i === "f1";
  useEffect(() => {
    if (showingFlight) replaceState(PLANNING_ITEMS, PLANNING_LAYOUT);
  }, [showingFlight, replaceState]);
  if (items.length === 0) return null;
  return (
    <GridDashboard
      items={items}
      layout={state.layout}
      onLayoutChange={(next) => {
        reports += 1;
        if (reports <= REPORT_CEILING) state.handleLayoutChange(next);
      }}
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

describe("GridDashboard under two layout replacements in a row", () => {
  beforeEach(() => {
    reports = 0;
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

  it("settles on the second layout instead of swapping it with the grid's copy of the first for ever", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <ModalProvider>
        <Harness />
      </ModalProvider>,
    );
    // An earlier layout the grid has taken in and reported, so the next two replacements meet a settled grid.
    await act(async () => {
      dashboard.replaceState(
        [{ i: "s1", componentId: "stub" }],
        [{ i: "s1", x: 0, y: 0, w: 4, h: 4 }],
      );
    });
    reports = 0;

    await act(async () => {
      dashboard.replaceState(FLIGHT_ITEMS, FLIGHT_LAYOUT);
    });

    expect(reports).toBeLessThan(6);
    expect(cells(dashboard.layout)).toEqual([
      { i: "p1", x: 0, y: 0, w: 13, h: 14 },
      { i: "p2", x: 13, y: 0, w: 9, h: 14 },
      { i: "p3", x: 22, y: 0, w: 5, h: 14 },
    ]);
    errors.mockRestore();
  });
});

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  clearRegistry,
  registerComponent,
  TOUR_TARGETS,
  type TourTarget,
  tourTarget,
} from "@ksp-gonogo/core";
import { SerialDeviceProvider, SerialDeviceService } from "@ksp-gonogo/serial";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import {
  FabClusterProvider,
  FabClusterToggle,
  ModalProvider,
} from "@ksp-gonogo/ui";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { type ComponentProps, useState } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ComponentOverlay,
  OverlayProvider,
} from "../components/ComponentOverlay";
import { Dashboard } from "../components/Dashboard";
import { EmptyDashboardNotice } from "../components/Dashboard/EmptyDashboardNotice";
import { MissionProfilesService } from "../missionProfiles/MissionProfilesService";
import { ProfileDashboard } from "../missionProfiles/ProfileDashboard";
import { ProfileDashboardProvider } from "../missionProfiles/ProfileDashboardContext";
import { TourHost } from "./TourHost";
import { placeCard, standClear } from "./target";
import { hasSeenTour, markTourSeen, requestTour } from "./tourStore";
import { TOURS } from "./tours";

const NOOP = () => {};

/** The host on the main screen, with nothing on its dashboard unless told. */
const Host = (props: Partial<ComponentProps<typeof TourHost>>) => (
  <TourHost
    screen="main"
    hosting
    widgets={false}
    layouts={false}
    lastAddedId={null}
    {...props}
  />
);

const card = () => document.querySelector<HTMLElement>("[data-tour-card]");
const title = () => card()?.querySelector("h2")?.textContent;

/** Past the host's look and the frame after it. */
const settle = (ms = 600) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory())
      return ["node_modules", "dist", "tour"].includes(e.name)
        ? []
        : sources(path);
    return /(?<!\.test)\.tsx$/.test(e.name) ? [readFileSync(path, "utf8")] : [];
  });
}

beforeEach(() => {
  localStorage.clear();
  clearRegistry();
});

describe("tour targets", () => {
  const here = import.meta.dirname;
  /*
   * The app is walked. A mark in another package is read from its own file,
   * spelled out whole so turbo-input-coverage can see that the task hashes it.
   */
  const drawn = [
    ...sources(resolve(here, "..")),
    ...[
      resolve(here, "../../../components/src/FlightPlan/dvLine.tsx"),
      resolve(here, "../../../components/src/FlightPlan/editor.tsx"),
      resolve(here, "../../../components/src/FlightPlan/planHeader.tsx"),
      resolve(here, "../../../components/src/FlightPlan/steps.tsx"),
      resolve(here, "../../../ui/src/FabClusterToggle.tsx"),
    ].map((path) => readFileSync(path, "utf8")),
  ];
  const pointedAt = new Set(
    Object.values(TOURS).flatMap((steps) =>
      steps.flatMap((s) => [
        ...s.at.map((p) => p.target),
        ...(s.nextOnNew ?? []),
        ...(s.under ? [s.under] : []),
      ]),
    ),
  );

  it.each([...pointedAt])("a component marks itself as %s", (target) => {
    expect(
      drawn.some((text) => text.includes(`tourTarget("${target}")`)),
      `a tour step points at "${target}" and no component this test reads is marked with it`,
    ).toBe(true);
  });

  it("keeps no target that no step points at", () => {
    expect(TOUR_TARGETS.filter((t) => !pointedAt.has(t))).toEqual([]);
  });

  const marks = (target: TourTarget) =>
    document.querySelectorAll(`[data-tour="${target}"]`).length;

  it("are on the dashboard, empty and with a widget", () => {
    registerComponent({
      id: "tour-widget",
      name: "Tour widget",
      description: "A widget with an action.",
      tags: [],
      component: () => null,
      actions: [{ id: "go", label: "Go", accepts: ["button"] }],
    });
    const layouts = new ProfileDashboard(
      new MissionProfilesService("main", localStorage),
      NOOP,
      { items: [], layout: [] },
    );
    const dashboard = (items: { i: string; componentId: string }[]) => (
      <ModalProvider>
        <SerialDeviceProvider
          service={new SerialDeviceService({ screenKey: "test" })}
        >
          <OverlayProvider addItems={NOOP} updateItemConfig={NOOP}>
            <ProfileDashboardProvider value={layouts}>
              <Dashboard
                items={items}
                layout={items.map(({ i }) => ({ i, x: 0, y: 0, w: 6, h: 6 }))}
                onLayoutChange={NOOP}
                updateItemConfig={NOOP}
                updateItemMappings={NOOP}
                updateItemMobileWidth={NOOP}
                updateItemMobileHeight={NOOP}
                removeItem={NOOP}
                moveItemUp={NOOP}
                moveItemDown={NOOP}
              />
            </ProfileDashboardProvider>
            <ComponentOverlay />
            <FabClusterProvider>
              <FabClusterToggle />
            </FabClusterProvider>
          </OverlayProvider>
        </SerialDeviceProvider>
      </ModalProvider>
    );
    const view = render(dashboard([]));
    expect(marks("empty-analytics")).toBe(1);
    expect(marks("empty-default-layouts")).toBe(1);
    expect(marks("empty-add-widget")).toBe(1);
    expect(marks("menu")).toBe(1);
    view.rerender(dashboard([{ i: "a", componentId: "tour-widget" }]));
    expect(marks("empty-add-widget")).toBe(0);
    expect(marks("widget-bar")).toBe(1);
    expect(marks("widget-gear")).toBe(1);
  });
});

describe("the dashboard tour", () => {
  it("starts by itself once on a screen with nothing on it", async () => {
    const view = render(<Host />);
    await settle();
    expect(title()).toBe("Your dashboard");
    expect(card()).toHaveFocus();
    await expectNoA11yViolations(document.body);
    view.unmount();
    render(<Host />);
    await settle();
    expect(card()).toBeNull();
  });

  it.each([
    ["widgets", { widgets: true }],
    ["a layout with nothing on it", { layouts: true }],
  ])("does not start for someone who has %s, then or after clearing it", async (_, has) => {
    const view = render(<Host {...has} />);
    view.rerender(<Host />);
    await settle();
    expect(card()).toBeNull();
    expect(hasSeenTour("dashboard", "main")).toBe(true);
  });

  it.each([
    ["an alarm", { role: "alert" }],
    ["an ABORT", { role: "status", "aria-live": "assertive" }],
  ])("waits until %s is gone", async (_, attributes) => {
    const up = document.createElement("div");
    for (const [name, value] of Object.entries(attributes))
      up.setAttribute(name, value);
    up.textContent = "Flight Director: ABORT";
    document.body.append(up);
    render(<Host />);
    await settle(1200);
    expect(card()).toBeNull();
    expect(hasSeenTour("dashboard", "main")).toBe(false);
    up.remove();
    await settle();
    expect(card()).toBeVisible();
  });

  it("waits for an open dialog, and steps aside for one", async () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    render(<Host />);
    await settle();
    expect(card()).toBeNull();
    dialog.remove();
    await settle();
    expect(card()).toBeVisible();
    document.body.append(dialog);
    await settle(50);
    expect(card()).not.toBeVisible();
    await userEvent.setup().keyboard("{Escape}");
    dialog.remove();
    await settle(50);
    expect(card()).toBeVisible();
  });
});

describe("a running tour", () => {
  const open = async () => {
    markTourSeen("dashboard", "main");
    render(
      <>
        <button type="button" {...tourTarget("menu")}>
          Menu
        </button>
        <Host />
      </>,
    );
    screen.getByRole("button", { name: "Menu" }).focus();
    act(() => requestTour("dashboard"));
    await settle(50);
  };

  it("starts on request once seen, and Escape leaves it and gives focus back", async () => {
    await open();
    expect(card()).toHaveFocus();
    await userEvent.setup().keyboard("{Escape}");
    expect(card()).toBeNull();
    expect(screen.getByRole("button", { name: "Menu" })).toHaveFocus();
  });

  it("goes through every step by button, with focus on the card, and ends", async () => {
    await open();
    const user = userEvent.setup();
    for (const step of TOURS.dashboard.slice(1)) {
      await user.click(screen.getByRole("button", { name: "Next" }));
      expect(title()).toBe(step.title);
      expect(card()).toHaveFocus();
    }
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(card()).toBeNull();
  });

  it("is worked by keyboard alone, with its step named and described", async () => {
    await open();
    const user = userEvent.setup();
    const region = () =>
      screen.getByRole("region", { name: title() ?? "no title" });
    expect(region()).toHaveAccessibleDescription(TOURS.dashboard[0].otherwise);
    await user.tab();
    expect(screen.getByRole("button", { name: "Leave tour" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(title()).toBe("Sharing logs (optional)");
    expect(region()).toHaveFocus();
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "Back" })).toHaveFocus();
    await user.keyboard(" ");
    expect(title()).toBe("Your dashboard");
    await user.tab();
    await user.keyboard("{Enter}");
    expect(card()).toBeNull();
    expect(screen.getByRole("button", { name: "Menu" })).toHaveFocus();
  });

  it("leaves focus where the operator put it when it ends", async () => {
    await open();
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    await userEvent.setup().keyboard("{Escape}");
    expect(card()).toBeNull();
    expect(field).toHaveFocus();
    field.remove();
  });

  it("says what a step is about when the thing it points at is not there", async () => {
    render(<Host widgets />);
    act(() => requestTour("planning"));
    await settle(50);
    expect(card()).toHaveTextContent(TOURS.planning[0].otherwise);
  });
});

describe("the step about sharing logs", () => {
  const next = async () => {
    await userEvent.setup().click(screen.getByRole("button", { name: "Next" }));
    await settle(50);
  };

  it("points at the switch, which works by keyboard and leaves the step up", async () => {
    render(
      <>
        <EmptyDashboardNotice />
        <Host />
      </>,
    );
    await settle();
    await next();
    expect(title()).toBe("Sharing logs (optional)");
    expect(card()).toHaveTextContent("2 of 8");
    expect(card()).toHaveAccessibleDescription(
      "This is optional, and off unless you turn it on. It sends anonymous logs and errors to the developer, which helps them find the cause if you have a problem. You can change it at any time in Settings, under General.",
    );
    const toggle = screen.getByRole("checkbox", {
      name: "Send anonymous logs and errors",
    });
    expect(document.querySelector("[data-tour-now]")).toContainElement(toggle);
    expect(toggle).not.toBeChecked();

    const user = userEvent.setup();
    await user.tab({ shift: true });
    expect(toggle).toHaveFocus();
    await user.keyboard(" ");
    await settle(50);
    expect(toggle).toBeChecked();
    expect(title()).toBe("Sharing logs (optional)");
    expect(card()).toBeVisible();
    await user.click(toggle);
    await settle(50);
    expect(toggle).not.toBeChecked();
    expect(title()).toBe("Sharing logs (optional)");

    await next();
    expect(title()).toBe("Default layouts");
    expect(toggle).not.toBeChecked();
  });

  it("says where the setting is when the switch is not on the screen", async () => {
    render(<Host widgets />);
    act(() => requestTour("dashboard"));
    await settle(50);
    await next();
    expect(document.querySelector("[data-tour-now]")).toBeNull();
    expect(card()).toHaveAccessibleDescription(
      "This is optional, and off unless you turn it on in Settings, under General. It sends anonymous logs and errors to the developer, which helps them find the cause if you have a problem. You can change it at any time.",
    );
  });

  it("is left out, and not counted, on a screen that does not host the game", async () => {
    render(<Host hosting={false} />);
    await settle();
    expect(card()).toHaveTextContent("1 of 7");
    await next();
    expect(title()).toBe("Default layouts");
    expect(card()).toHaveTextContent("2 of 7");
  });
});

describe("a step the operator does", () => {
  /** A dashboard that takes the default layouts and a widget by button, as the real one does. */
  function Screen() {
    const [layouts, setLayouts] = useState(false);
    const [added, setAdded] = useState<string | null>(null);
    return (
      <>
        {layouts || added ? null : (
          <button
            type="button"
            {...tourTarget("empty-default-layouts")}
            onClick={() => setLayouts(true)}
          >
            Add default layouts
          </button>
        )}
        <button type="button" onClick={() => setAdded("mine")}>
          Add widget
        </button>
        {added ? (
          <>
            <div data-i="other" {...tourTarget("widget-bar")} />
            <div data-i="mine">
              <div {...tourTarget("widget-bar")} />
            </div>
          </>
        ) : null}
        <Host
          widgets={layouts || added !== null}
          layouts={layouts}
          lastAddedId={added}
        />
      </>
    );
  }
  const press = async (name: string) => {
    await userEvent.setup().click(screen.getByRole("button", { name }));
    await settle(50);
  };
  const atLayouts = async () => {
    render(<Screen />);
    await settle();
    await press("Next");
    await press("Next");
    expect(title()).toBe("Default layouts");
  };

  it("goes on by itself, says so, and points at the widget added", async () => {
    await atLayouts();
    await press("Add default layouts");
    expect(title()).toBe("Add a widget");
    expect(card()).toHaveFocus();
    expect(document.querySelector("[data-live-region]")).toHaveTextContent(
      /^Add a widget\. Now add a widget of your own\./,
    );
    await press("Add widget");
    expect(title()).toBe("Move and resize");
    expect(
      document.querySelector("[data-tour-now]")?.parentElement,
    ).toHaveAttribute("data-i", "mine");
  });

  it("passes over adding a widget for someone who did that instead of the layouts", async () => {
    await atLayouts();
    await press("Add widget");
    expect(title()).toBe("Move and resize");
  });

  it("stays on a step gone back to until it is done again", async () => {
    await atLayouts();
    await press("Add default layouts");
    await press("Back");
    expect(title()).toBe("Default layouts");
    await press("Next");
    expect(title()).toBe("Add a widget");
  });
});

describe("where the card goes", () => {
  const size = { width: 340, height: 160 };
  it("stays on screen and off the target on a wide screen", () => {
    const view = { width: 1440, height: 900 };
    const menu = { left: 1380, top: 840, width: 48, height: 48 };
    const at = placeCard(menu, size, view);
    expect(at.left + size.width).toBeLessThan(menu.left);
    expect(at.top + size.height).toBeLessThan(view.height);
  });
  it("keeps to the half of a phone the target is not in", () => {
    const view = { width: 390, height: 844 };
    const low = { left: 330, top: 780, width: 48, height: 48 };
    expect(placeCard(low, size, view).top).toBeLessThan(100);
    expect(placeCard({ ...low, top: 40 }, size, view).top).toBeGreaterThan(600);
  });
  it("pointing at nothing, is centred unless that covers what it is kept under", () => {
    const view = { width: 390, height: 844 };
    expect(placeCard(undefined, size, view).top).toBe(342);
    expect(placeCard(undefined, size, view, undefined, 562).top).toBe(576);
    expect(placeCard(undefined, size, view, undefined, 800).top).toBe(672);
  });
});

describe("where the card goes to leave a banner clear", () => {
  const size = { width: 340, height: 160 };
  const view = { width: 390, height: 844 };
  const bar = { left: 16, top: 700, width: 358, height: 56 };

  it("is where it was, when it covers no banner", () => {
    const at = { left: 25, top: 12 };
    expect(standClear(at, size, view, [bar])).toBe(at);
  });
  it("is just over a bar at the bottom of a phone", () => {
    expect(standClear({ left: 25, top: 672 }, size, view, [bar])).toEqual({
      left: 25,
      top: 700 - 14 - size.height,
    });
  });
  it("is just under an ABORT at the top", () => {
    const abort = { left: 100, top: 20, width: 120, height: 40 };
    expect(standClear({ left: 25, top: 12 }, size, view, [abort])).toEqual({
      left: 25,
      top: 20 + 40 + 14,
    });
  });
  it("is off the target too, where there is room", () => {
    const target = { left: 16, top: 560, width: 358, height: 40 };
    const at = standClear({ left: 25, top: 672 }, size, view, [bar], target);
    expect(at?.top).toBe(560 - 14 - size.height);
  });
  it("is over the target rather than the banner, where only one can be clear", () => {
    const target = { left: 0, top: 0, width: 390, height: 690 };
    const at = standClear({ left: 25, top: 672 }, size, view, [bar], target);
    expect(at?.top).toBeLessThanOrEqual(700 - size.height);
  });
  it("is nowhere, on a screen too small for both", () => {
    const small = { width: 390, height: 280 };
    const low = { ...bar, top: 136 };
    expect(standClear({ left: 25, top: 60 }, size, small, [low])).toBe(
      undefined,
    );
  });
});

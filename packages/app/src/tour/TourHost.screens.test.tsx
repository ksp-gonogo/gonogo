import "@ksp-gonogo/components";
import { ErrorBoundary } from "@ksp-gonogo/core";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, screen, within } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANALYTICS_CONSENT_KEY } from "../analytics/AnalyticsConsentService";
import { MainScreen } from "../screens/MainScreen";
import { StationScreen } from "../screens/StationScreen";
import { JoinedGameProvider } from "../settings/JoinedGameContext";
import { resetSitrepRuntimeForTests } from "../telemetry/sitrepRuntime";
import { hasSeenTour, markTourSeen } from "./tourStore";

const card = () => document.querySelector<HTMLElement>("[data-tour-card]");

/** Past the time a tour takes to start by itself. */
const settle = (ms = 900) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

/** Mounts a whole screen past its first-run setup; each test unmounts it, since its clocks keep ticking. */
async function mount(node: ReactNode) {
  const view = render(
    <ErrorBoundary>
      <ModalProvider>{node}</ModalProvider>
    </ErrorBoundary>,
  );
  await settle();
  return view;
}

beforeEach(() => {
  resetSitrepRuntimeForTests();
  localStorage.clear();
  localStorage.setItem(ANALYTICS_CONSENT_KEY, "disabled");
  localStorage.setItem("gonogo.uplinkHubWizard.firstRunSeen", "1");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("no network in test");
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const main = () => <MainScreen transport={new StubTransport()} />;
const oneWidget = JSON.stringify({
  items: [{ i: "warp", componentId: "warp-control" }],
  layout: [{ i: "warp", x: 0, y: 0, w: 4, h: 4 }],
});

describe("the dashboard tour on a real screen", () => {
  it("starts on a mission control screen with nothing on it", async () => {
    const { unmount } = await mount(main());
    expect(card()).toHaveAttribute("data-tour-card", "dashboard");
    unmount();
  });

  it.each([
    ["has the step about sharing logs where it hosts the game", true, 8],
    ["leaves that step out where it does not", false, 7],
  ])("%s", async (_, hosting, steps) => {
    const { unmount } = await mount(
      <MainScreen hosting={hosting} transport={new StubTransport()} />,
    );
    const user = userEvent.setup();
    const titles: (string | null | undefined)[] = [];
    for (let n = 1; n <= steps; n++) {
      expect(card()).toHaveTextContent(`${n} of ${steps}`);
      titles.push(card()?.querySelector("h2")?.textContent);
      await user.click(
        within(card() as HTMLElement).getByRole("button", {
          name: n === steps ? "Done" : "Next",
        }),
      );
      await settle(50);
    }
    expect(card()).toBeNull();
    expect(titles.slice(0, 3)).toEqual(
      hosting
        ? ["Your dashboard", "Sharing logs (optional)", "Default layouts"]
        : ["Your dashboard", "Default layouts", "Add a widget"],
    );
    unmount();
  });

  it.each([
    "gonogo:dashboard:main",
    "gonogo:dashboard:main:Flight",
    "gonogo:dashboard:main:SpaceCenter",
  ])("does not start for a dashboard an earlier release saved as %s", async (key) => {
    localStorage.setItem(key, oneWidget);
    const { unmount } = await mount(main());
    expect(card()).toBeNull();
    expect(hasSeenTour("dashboard", "main")).toBe(true);
    unmount();
  });

  it("does not start for a saved layout", async () => {
    localStorage.setItem(
      "gonogo.missionProfiles.main",
      JSON.stringify([
        {
          id: "a",
          name: "Launch",
          screen: "main",
          items: [],
          layout: [],
          updatedAt: 1,
        },
      ]),
    );
    const { unmount } = await mount(main());
    expect(card()).toBeNull();
    unmount();
  });

  it.each([
    [
      "a pilot's screen",
      <MainScreen key="p" screen="pilot" transport={new StubTransport()} />,
    ],
    [
      "a screen that joined by code",
      <JoinedGameProvider key="j" game={{ code: "ABC123", seat: "pilot" }}>
        <MainScreen transport={new StubTransport()} />
      </JoinedGameProvider>,
    ],
    ["a station", <StationScreen key="s" code="ABC123" />],
  ])("does not start on %s", async (_, node) => {
    const { unmount } = await mount(node);
    expect(card()).toBeNull();
    unmount();
  });
});

describe("Settings, Help", () => {
  it.each([
    ["Dashboard tour", "dashboard"],
    ["Planning tour", "planning"],
  ])("starts the %s again", async (button, id) => {
    markTourSeen("dashboard", "main");
    markTourSeen("planning", "main");
    const { unmount } = await mount(main());
    expect(card()).toBeNull();
    const user = userEvent.setup();
    act(() => screen.getByRole("button", { name: /^Settings/ }).focus());
    await user.keyboard("{Enter}");
    const settings = within(await screen.findByRole("dialog"));
    await user.click(settings.getByRole("tab", { name: "Help" }));
    await user.click(settings.getByRole("button", { name: button }));
    await settle(100);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(card()).toHaveAttribute("data-tour-card", id);
    expect(card()).toBeVisible();
    unmount();
  });
});

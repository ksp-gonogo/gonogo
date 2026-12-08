import { clearActionHandlers, dispatchAction } from "@ksp-gonogo/core";
import { act, screen, waitFor, within } from "@ksp-gonogo/test-utils";
import {
  expectNoA11yViolations,
  renderWidget,
} from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  litSide,
  litText,
  paddleMark,
  paddleOf,
} from "../test/actionGroupPaddle";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "./index";

describe("ActionGroup tiny mode", () => {
  afterEach(() => {
    clearActionHandlers();
  });

  function setup(size: { w: number; h: number }, sas = false) {
    const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    const result = renderWidget("action-group", {
      ...size,
      config: { actionGroupId: "SAS" },
      wrapper: fixture.Provider,
    });
    act(() => {
      fixture.emit("vessel.control", {
        sasMode: 0,
        throttle: 0,
        sas,
        actionGroups: [],
      });
      fixture.emit("comms.link", { connected: true });
      fixture.emit("time.warp", { paused: false });
    });
    return { fixture, ...result };
  }

  it("draws the group's name and its paddle, and nothing else", async () => {
    const { container } = setup({ w: 2, h: 2 }, true);
    await screen.findByRole("group", { name: "Toggle SAS" });
    expect(litSide("SAS")).toBe("ON");
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "ON",
      "OFF",
    ]);
    expect(document.querySelector("[data-tiny-essential]")).not.toBeNull();
    await expectNoA11yViolations(container);
  });

  it("carries the reason the toggle is unavailable as the header's status dot", async () => {
    const { fixture } = setup({ w: 3, h: 3 });
    await screen.findByRole("group", { name: "Toggle SAS" });
    expect(document.querySelector("[data-panel-status-dot]")).toBeNull();

    act(() => {
      fixture.emit("comms.link", { connected: false });
    });
    await waitFor(() =>
      expect(
        document
          .querySelector("[data-panel-status-dot]")
          ?.getAttribute("data-severity"),
      ).toBe("warn"),
    );
    expect(
      document.querySelector("[data-tooltip]")?.getAttribute("data-tooltip"),
    ).toBe("No signal");
    await act(async () => {});
  });

  it("carries a craft's missing SAS as the status dot and still sends the press", async () => {
    const user = userEvent.setup();
    const { fixture } = setup({ w: 3, h: 3 });
    await screen.findByRole("group", { name: "Toggle SAS" });
    act(() => {
      fixture.emit("vessel.control", {
        sasMode: 0,
        throttle: 0,
        sas: false,
        actionGroups: [],
        sasAvailable: false,
        sasUnavailableReason: "No SAS: needs a Pilot aboard",
      });
    });
    await waitFor(() =>
      expect(
        document
          .querySelector("[data-panel-status-dot]")
          ?.getAttribute("data-severity"),
      ).toBe("warn"),
    );
    expect(
      document
        .querySelector("[data-panel-status-dot]")
        ?.closest("[data-tooltip]")
        ?.getAttribute("data-tooltip"),
    ).toBe("No SAS");

    await user.click(
      within(paddleOf("SAS")).getByRole("button", { name: "ON" }),
    );
    await waitFor(() =>
      expect(
        fixture.transport.sentCommands.some(
          (c) => c.command === "vessel.control.setSas",
        ),
      ).toBe(true),
    );
  });

  it("sends the same delay-aware command a body press does", async () => {
    const user = userEvent.setup();
    const { fixture } = setup({ w: 3, h: 3 });
    const paddle = await screen.findByRole("group", { name: "Toggle SAS" });
    await user.click(within(paddle).getByRole("button", { name: "ON" }));
    await waitFor(() => {
      const sent = fixture.transport.sentCommands.find(
        (c) => c.command === "vessel.control.setSas",
      );
      expect(sent?.args).toEqual({ enabled: true });
    });
  });

  it("keeps its serial and keyboard binding while the body is unmounted", async () => {
    const { fixture } = setup({ w: 3, h: 3 });
    await screen.findByRole("group", { name: "Toggle SAS" });
    act(() => {
      dispatchAction("action-group-test", "toggle", {
        kind: "button",
        value: true,
      });
    });
    await waitFor(() =>
      expect(
        fixture.transport.sentCommands.some(
          (c) => c.command === "vessel.control.setSas",
        ),
      ).toBe(true),
    );
  });

  it("tells a bound device the state its press asked for, not the inverse of the held reading", async () => {
    const { fixture } = setup({ w: 3, h: 3 });
    act(() => {
      fixture.emit("comms.delay", { oneWaySeconds: 10, source: 1 });
    });
    await screen.findByRole("group", { name: "Toggle SAS" });
    const press = () =>
      dispatchAction("action-group-test", "toggle", {
        kind: "button",
        value: true,
      });
    let first: unknown;
    let second: unknown;
    await act(async () => {
      first = press();
    });
    await act(async () => {
      second = press();
    });

    expect(first).toEqual({ SAS: true });
    expect(second).toEqual({ SAS: false });
  });

  it("marks the paddle held when the group's reading is late, and the press still goes", async () => {
    const { fixture } = setup({ w: 4, h: 4 }, true);
    const toggle = await screen.findByRole("group", { name: "Toggle SAS" });
    expect(paddleMark("SAS")).toBeNull();

    act(() => {
      fixture.wall.advanceBy(120);
      fixture.emit(
        "comms.link",
        { connected: true },
        { validAt: 120, deliveredAt: 120 },
      );
    });
    await waitFor(() => expect(paddleMark("SAS")).not.toBeNull());
    expect(toggle).not.toHaveAttribute("aria-disabled");
    expect(litText("SAS")).toContain("Last reading, updates running late");
    expect(
      within(toggle).getByRole("button", { pressed: true }),
    ).toHaveAccessibleName("ON, Last reading, updates running late");
    await act(async () => {});
  });

  it("is the body from 5x4", async () => {
    setup({ w: 5, h: 4 });
    await screen.findByRole("group", { name: "Toggle SAS" });
    expect(document.querySelector("[data-tiny-essential]")).toBeNull();
  });

  it("a Stage tile shows the stage the next press fires, the same number the body draws, and fires it with no args", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    renderWidget("action-group", {
      w: 2,
      h: 2,
      config: { actionGroupId: "Stage" },
      wrapper: fixture.Provider,
    });
    act(() => {
      fixture.emit("vessel.control", {
        sasMode: 0,
        throttle: 0,
        actionGroups: [],
      });
      fixture.emit("vessel.structure", { currentStage: 2 });
      fixture.emit("comms.link", { connected: true });
      fixture.emit("time.warp", { paused: false });
    });
    expect(document.querySelector("[data-tiny-essential]")).not.toBeNull();
    const button = await screen.findByRole("button", { name: "Stage" });
    expect(button).toHaveTextContent("1");
    act(() => {
      button.click();
    });
    await waitFor(() => {
      const sent = fixture.transport.sentCommands.find(
        (c) => c.command === "vessel.control.stage",
      );
      expect(sent).toBeDefined();
      expect(sent?.args).toBeNull();
    });
  });
});

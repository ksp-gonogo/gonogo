import { act, render, screen } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FirstRunSetupHost } from "../firstRun/FirstRunSetupHost";
import {
  __resetFirstRunSetupForTests,
  markFirstRunSetupSeen,
} from "../firstRun/firstRunFlag";
import { SettingsProvider } from "../settings/SettingsContext";
import { SettingsService } from "../settings/SettingsService";
import { resetSitrepRuntimeForTests } from "../telemetry/sitrepRuntime";
import { WaitingForGame } from "./WaitingForGame";

afterEach(() => {
  vi.useRealTimers();
  resetSitrepRuntimeForTests();
  __resetFirstRunSetupForTests();
});

describe("WaitingForGame", () => {
  it("offers the game's address before any wait", () => {
    render(<WaitingForGame />);
    expect(screen.getByLabelText("Game host")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Try this address" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("No answer from the game yet.")).toBeNull();
  });

  it("reopens the setup from the keyboard once the first run is spent", async () => {
    markFirstRunSetupSeen();
    render(
      <ModalProvider>
        <SettingsProvider service={new SettingsService()}>
          <WaitingForGame />
          <FirstRunSetupHost />
        </SettingsProvider>
      </ModalProvider>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    const user = userEvent.setup();
    screen.getByRole("button", { name: "Run setup again" }).focus();
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("links to troubleshooting help, with no accessibility violations", async () => {
    const { container } = render(<WaitingForGame />);
    expect(screen.getByRole("link", { name: "Help" })).toHaveAttribute(
      "href",
      "https://github.com/ksp-gonogo/gonogo#if-something-is-not-working",
    );
    await expectNoA11yViolations(container);
  });

  it("says the game has not answered after a long wait", async () => {
    vi.useFakeTimers();
    render(<WaitingForGame longWaitMs={50} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60);
    });
    expect(screen.getByText("No answer from the game yet.")).toBeVisible();
  });
});

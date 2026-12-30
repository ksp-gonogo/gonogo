import { ScreenProvider } from "@ksp-gonogo/core";
import { SerialDeviceProvider, SerialDeviceService } from "@ksp-gonogo/serial";
import { render, screen } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { EmptyDashboardNotice } from "../components/Dashboard/EmptyDashboardNotice";
import { PeerClientProvider } from "../peer/PeerClientContext";
import { SettingsProvider, SettingsService } from "../settings";
import { SettingsFab } from "../settings/SettingsFab";
import { idlePeerClient } from "../test/peerFakes";

const SWITCH = { name: "Send anonymous logs and errors" };

/** A screen that joined another host has the link to it above everything it draws. */
function Joined({ children }: { children: ReactNode }) {
  return (
    <PeerClientProvider client={idlePeerClient() as never}>
      {children}
    </PeerClientProvider>
  );
}

function notice(seat: "main" | "pilot") {
  return (
    <ScreenProvider value={seat}>
      <EmptyDashboardNotice />
    </ScreenProvider>
  );
}

function settingsButton() {
  return (
    <ScreenProvider value="main">
      <SettingsProvider service={new SettingsService()}>
        <SerialDeviceProvider
          service={new SerialDeviceService({ screenKey: "test" })}
        >
          <ModalProvider>
            <SettingsFab />
          </ModalProvider>
        </SerialDeviceProvider>
      </SettingsProvider>
    </ScreenProvider>
  );
}

describe("the analytics switch on an empty dashboard", () => {
  it("is offered at mission control hosting the game", () => {
    render(notice("main"));
    expect(screen.getByRole("checkbox", SWITCH)).toBeInTheDocument();
  });

  it("is left off a pilot's screen, which never sends on its own setting", () => {
    render(notice("pilot"));
    expect(screen.queryByRole("checkbox", SWITCH)).toBeNull();
  });

  it("is left off a screen that joined another host, which follows the host's", () => {
    render(<Joined>{notice("main")}</Joined>);
    expect(screen.queryByRole("checkbox", SWITCH)).toBeNull();
  });
});

describe("the analytics switch in Settings", () => {
  it("is offered at mission control hosting the game", async () => {
    render(settingsButton());
    await userEvent.click(screen.getByRole("button", { name: /^Settings/ }));
    expect(await screen.findByRole("checkbox", SWITCH)).toBeInTheDocument();
  });

  it("is left out on a screen that joined another host", async () => {
    render(<Joined>{settingsButton()}</Joined>);
    await userEvent.click(screen.getByRole("button", { name: /^Settings/ }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", SWITCH)).toBeNull();
  });
});

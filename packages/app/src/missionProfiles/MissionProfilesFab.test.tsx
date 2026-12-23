import { SerialDeviceProvider, SerialDeviceService } from "@ksp-gonogo/serial";
import { act, fireEvent, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { ModalProvider } from "@ksp-gonogo/ui";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { MissionProfilesProvider } from "./MissionProfilesContext";
import { MissionProfilesFab } from "./MissionProfilesFab";
import { MissionProfilesService } from "./MissionProfilesService";
import { ProfileDashboard } from "./ProfileDashboard";

const serialService = new SerialDeviceService({
  screenKey: "layouts-fab-test",
  renderDebounceMs: 0,
});

describe("MissionProfilesFab", () => {
  it("closes Dashboard layouts on one Escape though it opened under a resting pointer", async () => {
    const user = userEvent.setup();
    const svc = new MissionProfilesService("main");
    svc.save("Launch", [], []);
    const dashboard = new ProfileDashboard(svc, () => {}, {
      items: [],
      layout: [],
    });
    render(
      <ModalProvider>
        <SerialDeviceProvider service={serialService}>
          <MissionProfilesProvider service={svc}>
            <MissionProfilesFab dashboard={dashboard} />
          </MissionProfilesProvider>
        </SerialDeviceProvider>
      </ModalProvider>,
    );
    const opener = screen.getByRole("button", { name: "Dashboard layouts" });
    opener.focus();
    await user.keyboard("{Enter}");
    const dialog = screen.getByRole("dialog", { name: "Dashboard layouts" });
    await expectNoA11yViolations(dialog);

    /* A browser fires enter, and no move, on a control drawn under a pointer that is not moving. */
    fireEvent.pointerEnter(screen.getByRole("button", { name: "Switch to" }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
    });
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });
});

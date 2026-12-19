import { fireEvent, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { describe, expect, it, vi } from "vitest";
import { SeatSwitch, SeatSwitchProvider } from "./SeatSwitch";

describe("SeatSwitch", () => {
  it("takes a station straight to the pilot seat", () => {
    const switchTo = vi.fn();
    render(
      <ModalProvider>
        <SeatSwitchProvider seat="station" switchTo={switchTo}>
          <SeatSwitch />
        </SeatSwitchProvider>
      </ModalProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Switch to pilot" }));
    expect(switchTo).toHaveBeenCalledWith("pilot");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is an icon with no visible words, named for assistive technology", () => {
    for (const [seat, name] of [
      ["main", "Switch to pilot"],
      ["pilot", "Switch to mission control"],
      ["station", "Switch to pilot"],
    ] as const) {
      const { unmount } = render(
        <ModalProvider>
          <SeatSwitchProvider seat={seat} switchTo={() => {}}>
            <SeatSwitch />
          </SeatSwitchProvider>
        </ModalProvider>,
      );
      const button = screen.getByRole("button", { name });
      const icon = button.querySelector("svg");
      expect(icon?.getAttribute("aria-hidden")).toBe("true");
      expect(button.textContent).toBe("");
      unmount();
    }
  });
});

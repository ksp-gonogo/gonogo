import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { SeatSwitch, SeatSwitchProvider } from "./SeatSwitch";

describe("SeatSwitch", () => {
  it("is an icon with no visible words, named for assistive technology", () => {
    for (const [seat, name] of [
      ["main", "Switch to pilot"],
      ["pilot", "Switch to mission control"],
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

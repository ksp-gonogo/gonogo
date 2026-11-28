import { render, screen } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { BannerPill } from "./BannerPill";
import { BannerStack, BannerStackScope } from "./BannerStack";

describe("BannerStackScope", () => {
  it("draws a stack pill and the layout's own banners in one stack, in no other place", () => {
    const { container } = render(
      <BannerStackScope>
        <BannerPill accent="red" anchor="stack">
          <span>No host answering</span>
        </BannerPill>
        <main>
          <BannerStack>
            <BannerPill accent="red">
              <span>Awaiting first signal</span>
            </BannerPill>
          </BannerStack>
        </main>
      </BannerStackScope>,
    );

    const link = screen.getByText("No host answering");
    const layout = screen.getByText("Awaiting first signal");
    const stack = link.closest("div[role=status]")?.parentElement;

    expect(stack).toBeTruthy();
    expect(layout.closest("div[role=status]")?.parentElement).toBe(stack);
    expect(container.querySelector("main")?.contains(link)).toBe(false);
    expect(container.querySelector("main")?.contains(layout)).toBe(false);
  });

  it("pins a stack pill to the top of the page where no stack is mounted", () => {
    render(
      <BannerPill accent="red" anchor="stack">
        <span>Waiting for the host</span>
      </BannerPill>,
    );

    const pill = screen
      .getByText("Waiting for the host")
      .closest("div[role=status]") as HTMLElement;

    expect(getComputedStyle(pill).position).toBe("fixed");
    expect(getComputedStyle(pill).top).toBe("12px");
  });
});

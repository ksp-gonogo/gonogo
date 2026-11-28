import { render, screen } from "@ksp-gonogo/test-utils";
import { BannerStackScope } from "@ksp-gonogo/ui";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { HostLinkBanner } from "./HostLinkBanner";

describe("HostLinkBanner", () => {
  it("names the host and draws in the screen's stack, not pinned to the top of the page", () => {
    render(
      <BannerStackScope>
        <HostLinkBanner text="No host answering on BKLSMF" onRetry={() => {}} />
      </BannerStackScope>,
    );

    const pill = screen
      .getByText("No host answering on BKLSMF")
      .closest("div[role=status]") as HTMLElement;

    expect(getComputedStyle(pill).position).not.toBe("fixed");
    expect(pill.parentElement?.childElementCount).toBe(1);
  });

  it("tries the host again, and sets the banner aside only where it is given a way to", async () => {
    const onRetry = vi.fn();
    const onDismiss = vi.fn();
    const { rerender } = render(
      <BannerStackScope>
        <HostLinkBanner text="Reaching the host" onRetry={onRetry} />
      </BannerStackScope>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();

    rerender(
      <BannerStackScope>
        <HostLinkBanner
          text="Reaching the host"
          onRetry={onRetry}
          onDismiss={onDismiss}
        />
      </BannerStackScope>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});

import { render, screen } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { BannerPill } from "./BannerPill";
import { BannerStack } from "./BannerStack";
import { FabPrompt } from "./FabPrompt";

const noop = () => {};

describe("FabPrompt", () => {
  it("stands as tall as the other banners when it sits in the banner stack", () => {
    render(
      <BannerStack>
        <BannerPill accent="red">Alarm in 4m</BannerPill>
        <FabPrompt
          label="Now in flight: switch to Ascent?"
          onAccept={noop}
          onDismiss={noop}
          autoDismissMs={0}
        />
      </BannerStack>,
    );

    const prompt = screen
      .getByRole("button", { name: "Now in flight: switch to Ascent?" })
      .closest("[role=status]") as HTMLElement;
    const pill = screen.getByText("Alarm in 4m").closest("[role=status]");

    expect(getComputedStyle(prompt).minHeight).toBe("48px");
    expect(getComputedStyle(prompt).minHeight).toBe(
      getComputedStyle(pill as HTMLElement).minHeight,
    );
  });

  it("keeps its own height where it floats beside the action button", () => {
    render(
      <FabPrompt
        bottom={24}
        label="Switch to Ascent?"
        onAccept={noop}
        onDismiss={noop}
        autoDismissMs={0}
      />,
    );

    const prompt = screen.getByRole("status");
    expect(getComputedStyle(prompt).minHeight).toBe("40px");
  });
});

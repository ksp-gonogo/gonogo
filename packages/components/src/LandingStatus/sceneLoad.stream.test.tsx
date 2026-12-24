import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acrossSceneLoad } from "../test/acrossSceneLoad";
import fixture from "./__fixtures__/suicide-burn-approaching.json";
import { LandingStatusComponent } from "./index";

describe("Landing Status while the game loads a scene", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives no burn call from held readings", () => {
    const { container, load } = acrossSceneLoad(
      <LandingStatusComponent config={{}} id="l" w={12} h={20} />,
      fixture._stream.emits,
      fixture._stream.pinnedUt,
    );
    expect(container.textContent).toContain("BURN GO IN");

    load();

    expect(container.textContent).toContain(
      "BURN TIMING NEEDS CURRENT TELEMETRY",
    );
    expect(container.textContent).not.toContain("BURN GO IN");
    expect(container.textContent).not.toContain("ignite in");
    // The best-burn figure is a dash over its caption
    expect(container.textContent).toContain(`${NULL_DISPLAY}BEST-BURN IMPACT`);
  });
});

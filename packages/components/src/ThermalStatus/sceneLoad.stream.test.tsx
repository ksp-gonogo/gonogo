import { afterEach, describe, expect, it, vi } from "vitest";
import { acrossSceneLoad } from "../test/acrossSceneLoad";
import fixture from "./__fixtures__/reentry-critical.json";
import { ThermalStatusComponent } from "./index";

describe("Thermal Status while the game loads a scene", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the temperature states it had", () => {
    const { container, load } = acrossSceneLoad(
      <ThermalStatusComponent config={{}} id="t" w={12} h={20} />,
      fixture._stream.emits,
    );
    expect(container.textContent).not.toContain("unknown");

    load();

    expect(container.textContent).toContain("critical");
    expect(container.textContent).not.toContain("unknown");
    expect(container.textContent).toMatch(/, loading/i);
  });
});

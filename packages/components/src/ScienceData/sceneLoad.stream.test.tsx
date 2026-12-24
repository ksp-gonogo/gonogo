import { afterEach, describe, expect, it, vi } from "vitest";
import { acrossSceneLoad } from "../test/acrossSceneLoad";
import fixture from "./__fixtures__/kerbin-flight-partial-science.json";
import { ScienceDataComponent } from "./index";

describe("Science Data while the game loads a scene", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the biome on the location line, marked held", () => {
    const { container, load } = acrossSceneLoad(
      <ScienceDataComponent config={{}} id="s" w={12} h={20} />,
      fixture._stream.emits,
      fixture._stream.pinnedUt,
    );
    expect(container.textContent).toContain("Flying · Grasslands");

    load();

    expect(container.textContent).toMatch(/Flying · Grasslands, loading/i);
    expect(container.textContent).not.toContain("locale held");
  });
});

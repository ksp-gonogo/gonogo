import { act } from "@ksp-gonogo/test-utils";
import { installFixedSizeResizeObserver } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acrossSceneLoad } from "../test/acrossSceneLoad";
import fixture from "./__fixtures__/approach-closing.json";
import encounter from "./__fixtures__/body-encounter.json";
import docking from "./__fixtures__/docking-off-centre.json";
import { RendezvousComponent } from "./index";

describe("Rendezvous while the game loads a scene", () => {
  let restoreSizes: () => void;
  beforeEach(() => {
    restoreSizes = installFixedSizeResizeObserver({ width: 400, height: 400 });
  });
  afterEach(() => {
    restoreSizes();
    vi.useRealTimers();
  });

  it("stays on the approach view", async () => {
    const { container, load } = acrossSceneLoad(
      <RendezvousComponent config={{}} id="r" w={12} h={20} />,
      fixture._stream.emits,
      fixture._stream.pinnedUt,
    );
    expect(container.textContent).toContain("APPROACH");

    load();
    // The load advances the timers to an ask for the paths, answered on a promise.
    await act(async () => {});

    expect(container.textContent).toContain("APPROACH");
    expect(container.textContent).not.toContain("FAR");
  });

  it("withholds the docking alignment and its steering cues", async () => {
    const emits = docking._stream.emits.map(({ channel, value }) => ({
      channel,
      value:
        channel === "vessel.dock"
          ? {
              ...(value as object),
              relativePosition: { x: 10, y: 0, z: 35 },
            }
          : value,
    }));
    const { container, load } = acrossSceneLoad(
      <RendezvousComponent config={{}} id="d" w={12} h={20} />,
      emits,
      docking._stream.pinnedUt,
    );
    expect(container.querySelector("[data-edge-cue]")).not.toBeNull();

    load();
    // The load advances the timers to an ask for the paths, answered on a promise.
    await act(async () => {});

    expect(container.textContent).toContain("DOCKING");
    expect(container.textContent).toContain("Alignment withheld");
    expect(container.querySelector("[data-edge-cue]")).toBeNull();
    for (const figure of ["top-right", "bottom-left"]) {
      const at =
        container.querySelector(`[data-figure="${figure}"]`) ??
        container.querySelector('[data-figure="top"]');
      expect(at?.textContent).toMatch(/, loading/i);
    }
  });

  it("gives no time to periapsis from a held orbit", async () => {
    const { container, load } = acrossSceneLoad(
      <RendezvousComponent config={{}} id="e" w={12} h={20} />,
      encounter._stream.emits,
      encounter._stream.pinnedUt,
    );
    const time = () =>
      container.querySelector('[data-figure="bottom-right"]')?.textContent ??
      container.textContent;
    const before = time();

    load();
    // The load advances the timers to an ask for the paths, answered on a promise.
    await act(async () => {});

    expect(before).toMatch(/\d(min|h|s)/);
    expect(time()).not.toMatch(/\d(min|h|s)/);
    expect(container.textContent).toMatch(/PE60\.0\s*km\s+kilometres, LOADING/);
    expect(
      container.querySelector(
        'svg[aria-label^="The body and your path"] [data-held-mark]',
      ),
    ).not.toBeNull();
  });
});
